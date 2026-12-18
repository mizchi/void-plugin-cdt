import type { ChunkEntry } from './manifest.js'

export interface Offer {
  acceptEncoding?: string | null
  availableDictionary?: string | null
  dictionaryId?: string | null
}

export function parseAvailableDictionary(header: string | null | undefined) {
  const match = /^:([A-Za-z0-9+/]{43}=?):$/.exec(header?.trim() ?? '')
  if (!match) return null
  return btoa(atob(match[1]))
}

export function sha256BytesToBase64(hexDigest: string) {
  if (!/^[0-9a-f]{64}$/i.test(hexDigest)) return null

  let bytes = ''
  for (let offset = 0; offset < hexDigest.length; offset += 2) {
    bytes += String.fromCharCode(Number.parseInt(hexDigest.slice(offset, offset + 2), 16))
  }
  return btoa(bytes)
}

function acceptsDcb(acceptEncoding: string | null | undefined) {
  if (!acceptEncoding) return false

  const encodings = acceptEncoding.split(',').map(value => value.trim())
  const dcb = encodings.filter(value => /^dcb(?:\s*;|$)/i.test(value))
  return dcb.length > 0 && dcb.every(value => {
    const match = /^dcb(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(value)
    return match !== null && (match[1] === undefined || Number(match[1]) > 0)
  })
}

export function selectVariant(name: string, chunk: ChunkEntry, offer: Offer) {
  if (!acceptsDcb(offer.acceptEncoding)) return
  const digest = parseAvailableDictionary(offer.availableDictionary)
  if (!digest) return
  const id = offer.dictionaryId?.trim()
  const matches = (expected: string, hash: string) =>
    (id === undefined || id === expected || id === JSON.stringify(expected))
    && digest === sha256BytesToBase64(hash)
  if (chunk.prevDcb && matches(name, chunk.prevDcb.dictionarySha256)) return chunk.prevDcb
  if (chunk.dcb && matches(chunk.dcb.dictionary, chunk.dcb.dictionarySha256)) return chunk.dcb
}
