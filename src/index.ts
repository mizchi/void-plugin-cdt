import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { OutgoingHttpHeader, OutgoingHttpHeaders } from 'node:http'
import { resolve } from 'node:path'
import { brotliCompressSync, constants, type BrotliOptions } from 'node:zlib'
import type { Plugin } from 'vite'
import { immutable, manifestFile, useAsDictionary, type CdtManifest, type ChunkEntry, type DictionaryVariant } from './manifest.js'

export interface CdtOptions {
  /** Previous build's assets directory containing cdt-manifest.json and assets/. */
  previousDir?: string
  /** Logical name of the shared dictionary chunk. Defaults to "shared". */
  shared?: string | false
  /** Opt in only for a public SPA with no page or asset middleware. */
  routing?: 'preserve' | 'public-spa'
}

const dcbMagic = Buffer.from([0xff, 0x44, 0x43, 0x42])
const brotliParams = { [constants.BROTLI_PARAM_QUALITY]: 11 }
type ResponseHeaders = OutgoingHttpHeaders | OutgoingHttpHeader[]

function negotiates(chunk: ChunkEntry) {
  return !!(chunk.dcb || chunk.prevDcb)
}

function sha256(data: Buffer) {
  return createHash('sha256').update(data).digest('hex')
}

const assetPath = /^assets\/[\w.-]+(?:\/[\w.-]+)*\.js$/

function staticHeaders(chunks: CdtManifest['chunks'], styles: string[]) {
  const lines: string[] = []
  for (const [name, chunk] of Object.entries(chunks)) {
    if (negotiates(chunk)) continue
    lines.push('/' + chunk.file, '  Use-As-Dictionary: ' + useAsDictionary(name, chunk))
    if (chunk.immutable) lines.push('  Cache-Control: ' + immutable)
  }
  for (const file of styles) lines.push('/' + file, '  Cache-Control: ' + immutable)
  if (lines.filter(line => line.startsWith('/')).length > 100 || lines.some(line => line.length > 2000)) {
    throw new Error('CDT exceeds Cloudflare _headers limits. Use routing: "preserve".')
  }
  return lines.join('\n') + '\n'
}

function previousBuild(dir: string): CdtManifest {
  const data = JSON.parse(readFileSync(resolve(dir, manifestFile), 'utf8'))
  if (data?.version !== 1 || !data.chunks) throw new Error('Invalid previous CDT manifest in ' + dir)
  return data
}

export function cdtPlugin({
  previousDir = process.env.CDT_PREVIOUS_DIR,
  shared = 'shared',
  routing = 'preserve',
}: CdtOptions = {}): Plugin {
  return {
    name: 'void-plugin-cdt',
    enforce: 'post',
    apply: (_, env) => env.command === 'build' || env.isPreview === true,
    // Void emits a catch-all for global middleware. Narrow both outputs after
    // Void has finished writing the Cloudflare build and Vite preview config.
    buildApp: {
      order: 'post',
      async handler({ config }) {
        if (routing !== 'public-spa') return
        const worker = resolve(config.root, '.cloudflare/output/v1/workers/default')
        const manifest: CdtManifest = JSON.parse(readFileSync(resolve(worker, 'assets', manifestFile), 'utf8'))
        const paths = Object.values(manifest.chunks).filter(negotiates).map(chunk => '/' + chunk.file)
        const rules = ['/api', '/api/*', '/__void', '/__void/*', ...paths]
        if (rules.length > 100) throw new Error('Too many run_worker_first rules. Use routing: "preserve".')
        for (const [path, key] of [
          [resolve(worker, 'worker.config.json'), 'runWorkerFirst'],
          [resolve(config.root, 'dist/ssr/wrangler.json'), 'run_worker_first'],
        ] as const) {
          const output = JSON.parse(readFileSync(path, 'utf8'))
          if (JSON.stringify(output.assets[key]) !== '["/**"]') {
            throw new Error('Unexpected Void routing rules in ' + path)
          }
          output.assets[key] = rules
          writeFileSync(path, JSON.stringify(output, null, 2) + '\n')
        }
      },
    },
    configurePreviewServer: {
      order: 'pre',
      handler(server) {
        // Miniflare dispatchFetch strips Content-Encoding even for untouched dcb bytes.
        server.middlewares.use('/assets', (_req, res, next) => {
          const writeHead = res.writeHead.bind(res)
          res.writeHead = (status: number, message?: string | ResponseHeaders, fields?: ResponseHeaders) => {
            const headers = typeof message === 'object' ? message : fields
            if (headers && !Array.isArray(headers) && headers['mf-content-encoding'] === 'dcb') {
              delete headers['mf-content-encoding']
              headers['content-encoding'] = 'dcb'
            }
            return typeof message === 'object' ? writeHead(status, message) : writeHead(status, message, fields)
          }
          next()
        })
      },
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        if (this.environment.name !== 'client') return

        const { config } = this.environment
        if (config.base !== '/') this.error('CDT requires Vite base "/"')
        const previous = previousDir ? previousBuild(previousDir) : undefined
        const chunks: CdtManifest['chunks'] = Object.create(null)
        const rawChunks = new Map<string, Buffer>()
        const lazy = new Set<string>()
        const styles: string[] = []
        const totals = { raw: 0, br: 0, dcb: 0, prevDcb: 0 }

        for (const output of Object.values(bundle)) {
          const style = /^assets\/([\w.-]+)[.-][\w-]{8}\.css$/.exec(output.fileName)
          if (output.type === 'asset' && style && output.names.includes(style[1] + '.css')) {
            styles.push(output.fileName)
          }
          if (output.type !== 'chunk' || !output.fileName.endsWith('.js')) continue
          const { name, fileName: file, preliminaryFileName } = output
          if (!assetPath.test(file) || !/^[\w.-]+$/.test(name)) {
            this.error('Expected a URL-safe JS chunk under assets/: ' + file)
          }
          if (rawChunks.has(name)) this.error('Duplicate CDT chunk name: ' + name)
          const raw = Buffer.from(output.code, 'utf8')
          rawChunks.set(name, raw)
          if (output.isDynamicEntry) lazy.add(name)
          // Vite/Rolldown keeps the hash placeholder here. Fixed URLs must revalidate.
          const pattern = preliminaryFileName.replace(/!~\{[\w$]+\}~/g, '*')
          const hashed = pattern !== preliminaryFileName
          const match = name === shared ? '/assets/*' : '/' + (hashed ? pattern : file)
          const br = brotliCompressSync(raw, { params: brotliParams }).length
          chunks[name] = { file, match, immutable: hashed, raw: raw.length, br, sha256: sha256(raw) }
          totals.raw += raw.length
          totals.br += br
        }

        const emit = (entry: ChunkEntry, raw: Buffer, dictionary: Buffer, suffix: string):
          DictionaryVariant | undefined => {
          const options: BrotliOptions & { dictionary: Buffer } = { params: brotliParams, dictionary }
          const body = brotliCompressSync(raw, options)
          const dictionarySha256 = sha256(dictionary)
          const source = Buffer.concat([dcbMagic, Buffer.from(dictionarySha256, 'hex'), body])
          // Include the 36-byte DCB header when deciding if a Worker request is worthwhile.
          if (source.length >= entry.br) return
          const file = entry.file + suffix
          this.emitFile({ type: 'asset', fileName: file, source })
          return { file, size: source.length, dictionarySha256 }
        }

        for (const [name, raw] of rawChunks) {
          const entry = chunks[name]
          const dictionary = shared && rawChunks.get(shared)
          if (shared && dictionary && name !== shared && lazy.has(name)) {
            const variant = emit(entry, raw, dictionary, '.dcb')
            if (variant) {
              entry.dcb = { ...variant, dictionary: shared }
              totals.dcb += variant.size
            }
          }

          const old = previous && Object.hasOwn(previous.chunks, name) && previous.chunks[name]
          if (!previousDir || !old || entry.sha256 === old.sha256) continue
          if (!assetPath.test(old.file) || old.file.split('/').includes('..')) {
            this.error('Invalid previous CDT asset path: ' + old.file)
          }
          const oldRaw = readFileSync(resolve(previousDir, old.file))
          if (sha256(oldRaw) !== old.sha256) this.error('Previous CDT hash mismatch: ' + old.file)
          entry.prevDcb = emit(entry, raw, oldRaw, '.prev.dcb')
          totals.prevDcb += entry.prevDcb?.size ?? 0
        }

        if (routing === 'public-spa') {
          if (bundle._headers || (config.publicDir && existsSync(resolve(config.publicDir, '_headers')))) {
            this.error('CDT public-spa would overwrite _headers. Use routing: "preserve".')
          }
          this.emitFile({ type: 'asset', fileName: '_headers', source: staticHeaders(chunks, styles) })
        }
        this.emitFile({
          type: 'asset',
          fileName: manifestFile,
          source: JSON.stringify({ version: 1, chunks, totals } satisfies CdtManifest, null, 2) + '\n',
        })
      },
    },
  }
}
