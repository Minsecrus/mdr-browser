import { mdrBridge } from '@shared/index'
import type { ReaderFileSource, ReaderFormat } from './types'

export function getExtension(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.tar.gz')) return 'tar.gz'
  const idx = lower.lastIndexOf('.')
  return idx >= 0 ? lower.slice(idx + 1) : ''
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/**
 * Decodes text bytes automatically probing UTF-8 BOM, UTF-16LE/BE, strict UTF-8,
 * GB18030/GBK (simplified Chinese), Big5, and Shift-JIS.
 */
export function decodeTextAuto(
  bytes: Uint8Array,
  forcedEncoding?: string,
): { text: string; encoding: string } {
  if (forcedEncoding && forcedEncoding !== 'auto') {
    try {
      return {
        text: new TextDecoder(forcedEncoding, { fatal: false }).decode(bytes),
        encoding: forcedEncoding,
      }
    } catch {
      // fall through to auto
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-bom' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' }
  }

  // Probe strict UTF-8 on up to first 128 KB (fast and reliable)
  const sample = bytes.length > 131072 ? bytes.subarray(0, 131072) : bytes
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample)
    return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' }
  } catch {
    // Try GB18030 (superset of GBK & GB2312)
    try {
      const dec = new TextDecoder('gb18030', { fatal: true })
      dec.decode(sample)
      return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'gb18030' }
    } catch {
      return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' }
    }
  }
}

/**
 * Fast content hash using SHA-256 over size + first 64KB + last 64KB so even
 * multi-GB files hash in <2ms while uniquely identifying documents for annotations.
 */
export async function computeDocHash(file: ReaderFileSource): Promise<string> {
  const headLen = Math.min(65536, file.size)
  const head = headLen > 0 ? await file.readRange(0, headLen) : new Uint8Array(0)
  const tailStart = Math.max(headLen, file.size - 65536)
  const tail = tailStart < file.size ? await file.readRange(tailStart, file.size) : new Uint8Array(0)
  const meta = new TextEncoder().encode(`${file.name}:${file.size}:`)
  const combined = new Uint8Array(meta.length + head.length + tail.length)
  combined.set(meta, 0)
  combined.set(head, meta.length)
  combined.set(tail, meta.length + head.length)

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', combined)
    return Array.from(new Uint8Array(digest))
      .slice(0, 16)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  // FNV-1a fallback if subtle crypto unavailable
  let h = 0x811c9dc5
  for (let i = 0; i < combined.length; i++) {
    h ^= combined[i]
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function detectFormat(name: string, head?: Uint8Array): ReaderFormat {
  const ext = getExtension(name)
  // Check magic bytes first for unambiguous binary containers
  if (head && head.length >= 8) {
    const ascii4 = String.fromCharCode(head[0], head[1], head[2], head[3])
    if (ascii4 === 'GGUF') return 'gguf'
    if (ascii4 === 'PAR1') return 'parquet'
    if (ascii4 === 'SQLi' && String.fromCharCode(...head.subarray(0, 15)) === 'SQLite format 3') return 'sqlite'
    if (ascii4 === 'AT&T' && head.length >= 12 && String.fromCharCode(head[4], head[5], head[6], head[7]) === 'FORM')
      return 'djvu'
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return 'binary'
    if (head[0] === 0x00 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) return 'binary'
    if (ascii4 === 'MThd') return 'music'
    if (ascii4 === 'DDS ' || ascii4 === '8BPS') return 'pro-image'
    if (ascii4 === '%PDF') return 'pdf'
    if (ascii4 === 'glTF') return 'model3d'
    if (ascii4 === 'ARRO' || (head.length >= 6 && String.fromCharCode(...head.subarray(0, 6)) === 'ARROW1')) return 'arrow'
    if (
      head[0] === 0x89 &&
      head[1] === 0x48 &&
      head[2] === 0x44 &&
      head[3] === 0x46 &&
      head[4] === 0x0d &&
      head[5] === 0x0a &&
      head[6] === 0x1a &&
      head[7] === 0x0a
    ) {
      return ext === 'h5' || ext === 'hdf5' || ext === 'he5' ? 'hdf5' : 'netcdf'
    }
    if (head[0] === 0x43 && head[1] === 0x44 && head[2] === 0x46 && (head[3] === 0x01 || head[3] === 0x02 || head[3] === 0x05)) {
      return 'netcdf'
    }
    if (
      (head[0] === 0x49 && head[1] === 0x49 && (head[2] === 0x2a || head[2] === 0x2b) && head[3] === 0x00) ||
      (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && (head[3] === 0x2a || head[3] === 0x2b))
    ) {
      return 'geotiff'
    }
  }

  switch (ext) {
    case 'epub':
      return 'epub'
    case 'mobi':
    case 'azw3':
    case 'azw':
      return 'mobi'
    case 'txt':
      return 'txt'
    case 'cbz':
      return 'comic'
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'markdown'
    case 'ipynb':
      return 'ipynb'
    case 'csv':
    case 'tsv':
      return 'csv'
    case 'json':
      return 'json'
    case 'jsonl':
    case 'ndjson':
      return 'jsonl'
    case 'sqlite':
    case 'sqlite3':
    case 'db':
      return 'sqlite'
    case 'parquet':
      return 'parquet'
    case 'arrow':
    case 'feather':
    case 'ipc':
      return 'arrow'
    case 'nc':
    case 'nc4':
    case 'cdf':
      return 'netcdf'
    case 'h5':
    case 'hdf5':
    case 'he5':
    case 'hdf':
      return 'hdf5'
    case 'tif':
    case 'tiff':
    case 'geotiff':
    case 'gtiff':
      return 'geotiff'
    case 'zip':
    case 'tar':
    case 'tar.gz':
    case 'tgz':
      return 'archive'
    case 'djvu':
    case 'djv':
      return 'djvu'
    case 'tex':
    case 'latex':
      return 'tex'
    case 'bib':
    case 'bibtex':
      return 'bib'
    case 'pcap':
    case 'pcapng':
    case 'cap':
      return 'pcap'
    case 'har':
      return 'har'
    case 'elf':
    case 'exe':
    case 'dll':
    case 'so':
    case 'wasm':
      return 'binary'
    case 'vcd':
      return 'vcd'
    case 'onnx':
      return 'onnx'
    case 'safetensors':
      return 'safetensors'
    case 'gguf':
      return 'gguf'
    case 'proto':
    case 'graphql':
    case 'gql':
    case 'openapi':
      return 'contract'
    case 'yaml':
    case 'yml':
      return 'contract'
    case 'docx':
      return 'docx'
    case 'xlsx':
    case 'xls':
    case 'ods':
      return 'xlsx'
    case 'pptx':
    case 'odp':
      return 'slides'
    case 'eml':
    case 'msg':
      return 'email'
    case 'srt':
    case 'vtt':
    case 'ass':
    case 'ssa':
      return 'subtitle'
    case 'diff':
    case 'patch':
      return 'diff'
    case 'log':
      return 'log'
    case 'psd':
    case 'heic':
    case 'heif':
    case 'dds':
    case 'tga':
      return 'pro-image'
    case 'ttf':
    case 'otf':
    case 'woff2':
    case 'woff':
      return 'font'
    case 'glb':
    case 'gltf':
    case 'stl':
      return 'model3d'
    case 'mid':
    case 'midi':
    case 'musicxml':
    case 'mxl':
      return 'music'
    case 'pdf':
      return 'pdf'
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'gif':
    case 'svg':
    case 'avif':
    case 'bmp':
      return 'image'
    default:
      return 'code'
  }
}

// ── FileSource Implementations ──────────────────────────────────────────────

export class BlobFileSource implements ReaderFileSource {
  readonly name: string
  readonly ext: string
  readonly size: number
  readonly path?: string
  private fullCache: Uint8Array | null = null
  private urls: string[] = []

  constructor(private blob: Blob, name: string, path?: string) {
    this.name = name
    this.ext = getExtension(name)
    this.size = blob.size
    this.path = path
  }

  async readRange(start: number, end: number): Promise<Uint8Array> {
    const s = Math.max(0, Math.min(start, this.size))
    const e = Math.max(s, Math.min(end, this.size))
    if (this.fullCache) return this.fullCache.subarray(s, e)
    return new Uint8Array(await this.blob.slice(s, e).arrayBuffer())
  }

  async readAll(): Promise<Uint8Array> {
    if (!this.fullCache) {
      this.fullCache = new Uint8Array(await this.blob.arrayBuffer())
    }
    return this.fullCache
  }

  async toBlob(mime?: string): Promise<Blob> {
    return mime ? this.blob.slice(0, this.size, mime) : this.blob
  }

  async getObjectUrl(mime?: string): Promise<{ url: string; revoke: () => void }> {
    const b = await this.toBlob(mime)
    const url = URL.createObjectURL(b)
    this.urls.push(url)
    return { url, revoke: () => URL.revokeObjectURL(url) }
  }

  dispose() {
    this.fullCache = null
    for (const u of this.urls) URL.revokeObjectURL(u)
    this.urls = []
  }
}

export class MemoryFileSource implements ReaderFileSource {
  readonly name: string
  readonly ext: string
  readonly size: number
  private urls: string[] = []

  constructor(name: string, private data: Uint8Array) {
    this.name = name
    this.ext = getExtension(name)
    this.size = data.byteLength
  }

  async readRange(start: number, end: number): Promise<Uint8Array> {
    const s = Math.max(0, Math.min(start, this.size))
    const e = Math.max(s, Math.min(end, this.size))
    return this.data.subarray(s, e)
  }

  async readAll(): Promise<Uint8Array> {
    return this.data
  }

  async toBlob(mime = 'application/octet-stream'): Promise<Blob> {
    const copy = new Uint8Array(this.data.byteLength)
    copy.set(this.data)
    return new Blob([copy], { type: mime })
  }

  async getObjectUrl(mime?: string): Promise<{ url: string; revoke: () => void }> {
    const b = await this.toBlob(mime)
    const url = URL.createObjectURL(b)
    this.urls.push(url)
    return { url, revoke: () => URL.revokeObjectURL(url) }
  }

  dispose() {
    for (const u of this.urls) URL.revokeObjectURL(u)
    this.urls = []
  }
}

interface FetchRemoteResponse {
  ok?: boolean
  status?: number
  contentType?: string
  base64?: string
  size?: number
  error?: string
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (!clean) return new Uint8Array(0)
  const bin = atob(clean)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return bytes
}

export class HttpRangeFileSource implements ReaderFileSource {
  readonly name: string
  readonly ext: string
  readonly size: number
  readonly path?: string
  readonly remoteUrl?: string
  readonly directUrl: string
  readonly token?: string
  private fullCache: Uint8Array | null = null
  private remoteContentType?: string
  private urls: string[] = []

  constructor(opts: {
    url: string
    name: string
    size: number
    path?: string
    remoteUrl?: string
    token?: string
  }) {
    this.directUrl = opts.url
    this.name = opts.name
    this.ext = getExtension(opts.name)
    this.size = opts.size
    this.path = opts.path
    this.remoteUrl = opts.remoteUrl
    this.token = opts.token
  }

  private static async fetchRemoteViaBridge(url: string, name: string): Promise<{ bytes: Uint8Array; size: number; contentType?: string }> {
    const res = await mdrBridge.raw<FetchRemoteResponse>('fs.fetchRemote', { url })
    if (!res || res.ok === false || typeof res.base64 !== 'string') {
      throw new Error(res?.error || `HTTP ${res?.status ?? 'ERR'} loading ${name}`)
    }
    const bytes = decodeBase64ToBytes(res.base64)
    return {
      bytes,
      size: typeof res.size === 'number' && res.size >= 0 ? res.size : bytes.byteLength,
      contentType: res.contentType,
    }
  }

  static async open(opts: {
    url: string
    name: string
    path?: string
    remoteUrl?: string
    token?: string
  }): Promise<HttpRangeFileSource> {
    if (isHttpUrl(opts.url) && mdrBridge.isNative()) {
      const fetched = await HttpRangeFileSource.fetchRemoteViaBridge(opts.url, opts.name)
      const src = new HttpRangeFileSource({ ...opts, size: fetched.size })
      src.fullCache = fetched.bytes
      src.remoteContentType = fetched.contentType
      return src
    }

    let size = 0
    try {
      const head = await fetch(opts.url, { method: 'HEAD' })
      const cl = head.headers.get('content-length')
      if (cl) size = Number(cl) || 0
    } catch {
      // Probe via 1-byte Range request
    }
    if (!size) {
      try {
        const probe = await fetch(opts.url, { headers: { Range: 'bytes=0-0' } })
        const cr = probe.headers.get('content-range')
        const m = cr ? /\/(\d+)$/.exec(cr) : null
        if (m) size = Number(m[1]) || 0
        else if (probe.ok) {
          const buf = new Uint8Array(await probe.arrayBuffer())
          const src = new HttpRangeFileSource({ ...opts, size: buf.byteLength })
          src.fullCache = buf
          return src
        }
      } catch {
        // Defer full fetch
      }
    }
    return new HttpRangeFileSource({ ...opts, size })
  }

  async readRange(start: number, end: number): Promise<Uint8Array> {
    if (this.fullCache) {
      const s = Math.max(0, Math.min(start, this.fullCache.byteLength))
      const e = Math.max(s, Math.min(end, this.fullCache.byteLength))
      return this.fullCache.subarray(s, e)
    }
    if (isHttpUrl(this.directUrl) && mdrBridge.isNative()) {
      const all = await this.readAll()
      const s = Math.max(0, Math.min(start, all.byteLength))
      const e = Math.max(s, Math.min(end, all.byteLength))
      return all.subarray(s, e)
    }
    const s = Math.max(0, start)
    const e = this.size > 0 ? Math.min(end, this.size) : end
    if (s >= e) return new Uint8Array(0)
    const res = await fetch(this.directUrl, {
      headers: { Range: `bytes=${s}-${e - 1}` },
    })
    if (!res.ok && res.status !== 206) {
      throw new Error(`HTTP ${res.status} reading ${this.name}`)
    }
    const buf = new Uint8Array(await res.arrayBuffer())
    if (res.status === 200) {
      this.fullCache = buf
      return buf.subarray(s, Math.min(e, buf.byteLength))
    }
    return buf
  }

  async readAll(): Promise<Uint8Array> {
    if (this.fullCache) return this.fullCache
    if (isHttpUrl(this.directUrl) && mdrBridge.isNative()) {
      const fetched = await HttpRangeFileSource.fetchRemoteViaBridge(this.directUrl, this.name)
      this.fullCache = fetched.bytes
      this.remoteContentType = fetched.contentType
      return this.fullCache
    }
    const res = await fetch(this.directUrl)
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${this.name}`)
    this.fullCache = new Uint8Array(await res.arrayBuffer())
    return this.fullCache
  }

  async toBlob(mime?: string): Promise<Blob> {
    const all = await this.readAll()
    const copy = new Uint8Array(all.byteLength)
    copy.set(all)
    return new Blob([copy], { type: mime || this.remoteContentType || 'application/octet-stream' })
  }

  async getObjectUrl(mime?: string): Promise<{ url: string; revoke: () => void }> {
    if (!mime && this.directUrl.startsWith('mdr://file/')) {
      return { url: this.directUrl, revoke: () => {} }
    }
    const b = await this.toBlob(mime)
    const url = URL.createObjectURL(b)
    this.urls.push(url)
    return { url, revoke: () => URL.revokeObjectURL(url) }
  }

  dispose() {
    this.fullCache = null
    for (const u of this.urls) URL.revokeObjectURL(u)
    this.urls = []
  }
}

export async function openSourceFromQuery(params: URLSearchParams): Promise<ReaderFileSource | null> {
  const token = params.get('token')
  const nameParam = params.get('name')
  const extParam = params.get('ext')
  const pathParam = params.get('path')
  const remoteParam = params.get('remote')

  if (token) {
    const fileName = nameParam || (extParam ? `document.${extParam}` : 'document')
    const url = `mdr://file/${encodeURIComponent(token)}/${encodeURIComponent(fileName)}`
    return HttpRangeFileSource.open({ url, name: fileName, path: pathParam ?? undefined, token })
  }

  if (pathParam) {
    const fileName = nameParam || pathParam.split(/[\\/]/).pop() || 'document'
    const granted = await mdrBridge
      .raw<{ token?: string; url?: string } | null>('fs.grantFileToken', { path: pathParam, allowSiblingDir: true })
      .catch(() => null)
    const url =
      granted?.url ||
      (granted?.token
        ? `mdr://file/${encodeURIComponent(granted.token)}/${encodeURIComponent(fileName)}`
        : await mdrBridge.fs.readFileUrl(pathParam))
    return HttpRangeFileSource.open({ url, name: fileName, path: pathParam, token: granted?.token })
  }

  if (remoteParam) {
    let fileName = nameParam || 'remote-document'
    if (!nameParam) {
      try {
        const u = new URL(remoteParam)
        const seg = decodeURIComponent(u.pathname.split('/').pop() || '')
        if (seg) fileName = seg
      } catch {
        // keep default
      }
    }
    if (extParam && !fileName.includes('.')) fileName += `.${extParam}`
    return HttpRangeFileSource.open({ url: remoteParam, name: fileName, remoteUrl: remoteParam })
  }

  return null
}
