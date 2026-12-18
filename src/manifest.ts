export const manifestFile = 'cdt-manifest.json'
export const immutable = 'public, max-age=31536000, immutable'

export interface DictionaryVariant {
  file: string
  size: number
  dictionarySha256: string
}

export interface ChunkEntry {
  file: string
  match: string
  immutable: boolean
  raw: number
  br: number
  sha256: string
  dcb?: DictionaryVariant & { dictionary: string }
  prevDcb?: DictionaryVariant
}

export interface CdtManifest {
  version: 1
  chunks: Record<string, ChunkEntry>
  totals: { raw: number; br: number; dcb: number; prevDcb: number }
}

// Chunk names and paths come from the build, never from request headers.
export function useAsDictionary(name: string, entry: ChunkEntry) {
  return `match="${entry.match}", match-dest=("script"), id="${name}"`
}
