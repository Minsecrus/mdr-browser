import type { DirEntry, MdrSettingsSnapshot } from '@shared/index'
import type { ReaderTypographySettings } from '@turn-reader/index'

export type ReaderFormat =
  | 'epub'
  | 'mobi'
  | 'txt'
  | 'comic'
  | 'markdown'
  | 'ipynb'
  | 'csv'
  | 'json'
  | 'jsonl'
  | 'sqlite'
  | 'parquet'
  | 'arrow'
  | 'netcdf'
  | 'hdf5'
  | 'geotiff'
  | 'archive'
  | 'djvu'
  | 'tex'
  | 'bib'
  | 'pcap'
  | 'har'
  | 'binary'
  | 'vcd'
  | 'onnx'
  | 'safetensors'
  | 'gguf'
  | 'contract'
  | 'docx'
  | 'xlsx'
  | 'slides'
  | 'email'
  | 'subtitle'
  | 'diff'
  | 'log'
  | 'pro-image'
  | 'font'
  | 'model3d'
  | 'music'
  | 'pdf'
  | 'image'
  | 'code'

export interface ReaderFileSource {
  readonly name: string
  readonly ext: string
  readonly size: number
  readonly path?: string
  readonly remoteUrl?: string
  readonly directUrl?: string
  readonly token?: string
  /** Reads exact byte slice [start, end) — uses HTTP Range for large local files! */
  readRange(start: number, end: number): Promise<Uint8Array>
  /** Reads entire file buffer (cached once loaded). */
  readAll(): Promise<Uint8Array>
  /** Returns a Blob (or fetches full buffer into a Blob). */
  toBlob(mime?: string): Promise<Blob>
  /** Returns an Object URL or direct mdr://file/ URL; call cleanup when done. */
  getObjectUrl(mime?: string): Promise<{ url: string; revoke: () => void }>
  /** Releases any internal caches/URLs. */
  dispose(): void
}

export interface ReaderTocItem {
  id: string
  label: string
  depth: number
  href?: string
}

export interface ReaderLocation {
  fraction: number
  label?: string
  scrollTop?: number
  cfi?: string
  page?: number
}

export interface ViewerHandle {
  destroy(): void
  applyTypography?(t: ReaderTypographySettings): void
  getLocation?(): ReaderLocation
  restoreLocation?(loc: ReaderLocation): Promise<void> | void
  navigateToc?(item: ReaderTocItem): Promise<void> | void
  getTextRoot?(): HTMLElement | Document | null
  getFoliateView?(): unknown
  zoom?(delta: number): void
}

export interface FormatContext {
  container: HTMLElement
  toolbarSlot: HTMLElement
  file: ReaderFileSource
  format: ReaderFormat
  docHash: string
  settings: MdrSettingsSnapshot
  typography: ReaderTypographySettings
  setToc(items: ReaderTocItem[]): void
  setStatus(text: string): void
  onLocation(loc: ReaderLocation): void
  openSubFile(name: string, data: Uint8Array): Promise<void>
  openExternalUrl(url: string): void
  pinElement(title: string, htmlOrNode: string | HTMLElement): void
  sendToLab(module: string, input: string): void
  showToast(msg: string): void
  extraFiles?: ReaderFileSource[]
  getSiblingFiles?: () => Promise<DirEntry[]>
  readSiblingFile?: (path: string) => Promise<ReaderFileSource | null>
  onTitleChange?: (title: string) => void
}
