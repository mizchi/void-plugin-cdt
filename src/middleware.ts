import { defineMiddleware } from 'void'
import { immutable, manifestFile, useAsDictionary, type CdtManifest, type DictionaryVariant } from './manifest.js'
import { selectVariant } from './negotiate.js'

const vary = 'Accept-Encoding, Available-Dictionary, Dictionary-ID'

type AssetBinding = { fetch(request: Request): Promise<Response> }
type WorkerRequest = Request & { cf?: { clientAcceptEncoding?: string | null } }

function matchesVariant(bytes: ArrayBuffer, variant: DictionaryVariant) {
  if (bytes.byteLength !== variant.size || bytes.byteLength <= 36) return false
  if (new DataView(bytes).getUint32(0) !== 0xff444342) return false
  const digest = new Uint8Array(bytes, 4, 32)
  return digest.every((byte, i) => byte === parseInt(variant.dictionarySha256.slice(2 * i, 2 * i + 2), 16))
}

function varyWithCdt(current: string | null) {
  const existing = (current ?? '').split(',').map(name => name.trim()).filter(Boolean)
  const normalized = existing.map(name => name.toLowerCase())
  if (normalized.includes('*')) return '*'

  return [...existing, ...vary.split(', ').filter(name => !normalized.includes(name.toLowerCase()))].join(', ')
}

// One immutable asset set per binding. Never retain failed loads or request objects.
const manifests = new WeakMap<AssetBinding, CdtManifest>()

async function loadManifest(assets: AssetBinding, url: string) {
  const cached = manifests.get(assets)
  if (cached) return cached
  const response = await assets.fetch(new Request(new URL('/' + manifestFile, url)))
  if (!response.ok) return
  const manifest = await response.json() as CdtManifest | null
  if (manifest?.version !== 1 || !manifest.chunks) return
  manifests.set(assets, manifest)
  return manifest
}

const middleware: ReturnType<typeof defineMiddleware> = defineMiddleware(async (c, next) => {
  const request = c.req.raw as WorkerRequest
  const path = c.req.path
  const assets = c.env?.ASSETS as AssetBinding | undefined
  if (!assets || request.method !== 'GET' || !path.startsWith('/assets/') || !path.endsWith('.js')
      || request.headers.has('Range')) return next()

  try {
    const manifest = await loadManifest(assets, request.url)
    const found = manifest && Object.entries(manifest.chunks).find(([, chunk]) => '/' + chunk.file === path)
    if (found) {
      const [name, chunk] = found
      const dictionary = useAsDictionary(name, chunk)
      const cacheControl = chunk.immutable ? immutable : 'public, max-age=0, must-revalidate'
      const variant = selectVariant(name, chunk, {
        // Cloudflare can rewrite Accept-Encoding to "br, gzip" before dispatch.
        acceptEncoding: request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding'),
        availableDictionary: request.headers.get('Available-Dictionary'),
        dictionaryId: request.headers.get('Dictionary-ID'),
      })

      if (variant) {
        const response = await assets.fetch(new Request(new URL('/' + variant.file, request.url)))
        if (response.status === 200) {
          // A missing sidecar may resolve to the SPA's HTML fallback with status 200.
          const bytes = await response.arrayBuffer()
          if (matchesVariant(bytes, variant)) {
            const init: ResponseInit & { encodeBody: 'manual' } = {
              encodeBody: 'manual',
              headers: {
                'Content-Encoding': 'dcb',
                'Content-Type': 'text/javascript; charset=utf-8',
                'Use-As-Dictionary': dictionary,
                'Vary': vary,
                'Cache-Control': cacheControl,
              },
            }
            return new Response(bytes, init)
          }
        }
      }
      // Void substitutes the static asset after middleware returns. Fetch it here
      // to set headers on the actual JS response.
      const asset = await assets.fetch(request)
      if (asset.status !== 200 && asset.status !== 304) return asset
      const response = new Response(asset.body, asset)
      response.headers.set('Use-As-Dictionary', dictionary)
      if (chunk.dcb || chunk.prevDcb) response.headers.set('Vary', varyWithCdt(asset.headers.get('Vary')))
      response.headers.set('Cache-Control', cacheControl)
      return response
    }
  } catch {
    // Leave normal Void delivery available during dev or after an asset lookup failure.
  }
  return next()
})

export default middleware
