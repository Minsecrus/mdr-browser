import type { IconName } from '../../shared/icons'
import type { Message } from './model'
import './expand.css'

type Attachment = NonNullable<Message['file']>
type Kind = 'prose' | 'code' | 'table' | 'pdf' | 'audio' | 'video' | 'image'

const MB = 1024 * 1024
const extensions: Record<Kind, string> = {
  prose: 'txt text md markdown log srt vtt lrc tex rst readme license eml',
  code:
    'json jsonl json5 yaml yml toml ini cfg conf env properties xml html htm xhtml css scss less js mjs cjs jsx ts tsx vue svelte ' +
    'py ipynb rb php java kt kts scala go rs c h cc cpp cxx hpp cs swift m mm dart lua pl r jl hs ex erl clj sql graphql proto ' +
    'sh bash zsh fish ps1 bat cmd dockerfile makefile cmake gn gradle diff patch lock gitignore editorconfig',
  table: 'csv tsv',
  pdf: 'pdf',
  audio: 'mp3 m4a aac ogg oga opus wav flac weba',
  video: 'mp4 m4v webm mov ogv',
  image: 'svg bmp ico',
}
const byExtension = new Map(
  Object.entries(extensions).flatMap(([kind, list]) => list.split(' ').map((ext) => [ext, kind as Kind] as const)),
)
const byType: [RegExp, Kind][] = [
  [/^text\/(csv|tab-separated-values)\b/i, 'table'],
  [/^application\/pdf\b/i, 'pdf'],
  [/^audio\//i, 'audio'],
  [/^video\//i, 'video'],
  [/^(application\/(json|xml|javascript|x-sh|toml|yaml)|text\/(html|css|xml|javascript))\b/i, 'code'],
  [/^text\//i, 'prose'],
]
const limits: Record<Kind, number> = {
  prose: 8 * MB,
  code: 8 * MB,
  table: 8 * MB,
  image: 8 * MB,
  pdf: 32 * MB,
  audio: 32 * MB,
  video: 32 * MB,
}
const icons: Record<Kind, IconName> = {
  prose: 'paper',
  code: 'fileCode',
  table: 'list',
  pdf: 'book',
  audio: 'play',
  video: 'videocam',
  image: 'image',
}

const extensionOf = (name: string) => name.toLowerCase().split('.').pop()!

/** What an attachment can be shown as in the chat, if at all. Names say more than types here. */
export function kindOf({ name, type, size }: Pick<Attachment, 'name' | 'type' | 'size'>) {
  const kind = (/^audio\//i.test(type) && 'audio') || byExtension.get(extensionOf(name)) || byType.find(([pattern]) => pattern.test(type))?.[1]
  return kind && size <= limits[kind] ? kind : undefined
}
export const attachmentIcon = (file: Attachment): IconName => {
  const kind = kindOf(file)
  return kind ? icons[kind] : file.type.startsWith('image/') ? 'image' : 'file'
}

const MAX_TEXT = 200_000
const MAX_ROWS = 500
const MAX_COLUMNS = 60

function decode(bytes: Uint8Array) {
  const [a, b] = bytes
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  if (bytes.subarray(0, 8192).includes(0)) throw new Error('这不是文本文件')
  for (const encoding of ['utf-8', 'gb18030']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch {}
  }
  return new TextDecoder('windows-1252').decode(bytes)
}

function parseTable(text: string, separator: string) {
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length && rows.length <= MAX_ROWS; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') cell += ch
      else if (text[i + 1] === '"') cell += text[i++]
      else quoted = false
    } else if (ch === '"' && !cell) quoted = true
    else if (ch === separator || ch === '\n') {
      rows.at(-1)!.push(cell.replace(/\r$/, ''))
      cell = ''
      if (ch === '\n') rows.push([])
    } else cell += ch
  }
  if (cell) rows.at(-1)!.push(cell)
  return rows.filter((row) => row.some(Boolean))
}

// Everything below builds nodes from plain text. No file becomes markup here.
function textView(text: string, kind: Kind, name: string) {
  const pre = document.createElement('pre')
  pre.tabIndex = 0
  pre.className = kind === 'code' ? 'as-code' : ''
  if (extensionOf(name) === 'json' && !text.trim().includes('\n')) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2)
    } catch {}
  }
  pre.textContent = text.slice(0, MAX_TEXT)
  return { view: pre, cut: text.length > MAX_TEXT }
}
function tableView(text: string, name: string) {
  const separator = extensionOf(name) === 'tsv' ? '\t' : [',', ';', '\t'].find((c) => text.split('\n', 1)[0].includes(c))
  const rows = parseTable(text, separator ?? ',')
  const table = document.createElement('table')
  rows.slice(0, MAX_ROWS).forEach((row, i) => {
    const line = table.insertRow()
    for (const value of row.slice(0, MAX_COLUMNS)) {
      const cell = document.createElement(i ? 'td' : 'th')
      cell.textContent = value
      line.append(cell)
    }
  })
  const view = document.createElement('div')
  view.className = 'as-table'
  view.tabIndex = 0
  view.append(table)
  return { view, cut: rows.length > MAX_ROWS || rows.some((row) => row.length > MAX_COLUMNS) }
}

const mediaTypes: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  weba: 'audio/webm',
  webm: 'video/webm',
  ogv: 'video/ogg',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
}
const defaults: Partial<Record<Kind, string>> = {
  audio: 'audio/ogg',
  video: 'video/mp4',
  image: 'image/svg+xml',
  pdf: 'application/pdf',
}

/** An attachment opened inside its message. The element survives new messages around it. */
export class Expanded {
  readonly element = document.createElement('div')
  private url = ''
  private closed = false

  constructor(file: Attachment, load: () => Promise<Blob>) {
    this.element.className = 'expanded'
    this.element.innerHTML = '<div class="busy" role="status" aria-label="正在打开"></div>'
    this.ready = this.open(file, load).catch((err) => this.fail(err instanceof Error ? err.message : ''))
  }
  readonly ready: Promise<void>

  private fail(message: string) {
    if (this.closed) return
    const issue = document.createElement('p')
    issue.className = 'issue'
    issue.textContent = /[\u3400-\u9fff]/.test(message) ? message : '无法打开这个文件，可以下载后查看'
    this.element.replaceChildren(issue)
  }

  private async open(file: Attachment, load: () => Promise<Blob>) {
    const kind = kindOf(file)!
    const blob = await load()
    if (this.closed) return
    if (kind === 'prose' || kind === 'code' || kind === 'table') {
      const text = decode(new Uint8Array(await blob.arrayBuffer())).replace(/^\ufeff/, '')
      if (this.closed) return
      const { view, cut } = kind === 'table' ? tableView(text, file.name) : textView(text, kind, file.name)
      this.element.replaceChildren(view)
      if (cut) this.element.append(Object.assign(document.createElement('small'), { textContent: '文件较长，只显示开头' }))
      return
    }
    const stated = /^audio\/[\w.+-]+/i.exec(file.type)?.[0] ?? mediaTypes[extensionOf(file.name)]
    const type = stated?.startsWith(kind + '/') ? stated : defaults[kind]
    this.url = URL.createObjectURL(blob.slice(0, blob.size, type))
    if (kind === 'pdf') {
      // Chromium's own viewer, in a process of its own.
      const frame = document.createElement('iframe')
      frame.title = file.name
      frame.src = this.url + '#navpanes=0&view=FitH'
      this.element.replaceChildren(frame)
      return
    }
    if (kind === 'image') {
      const image = new Image()
      image.alt = file.name
      image.src = this.url
      await image.decode()
      if (!this.closed) this.element.replaceChildren(image)
      return
    }
    const player = document.createElement(kind as 'audio' | 'video')
    player.controls = true
    player.disableRemotePlayback = true
    player.setAttribute('controlslist', 'nodownload noremoteplayback')
    player.onerror = () => this.fail('无法播放，文件可能损坏或编码不受支持')
    player.src = this.url
    this.element.replaceChildren(player)
    if (!document.hidden) await player.play().catch(() => {})
  }

  close() {
    this.closed = true
    this.element.querySelector<HTMLMediaElement>('audio,video')?.pause()
    this.element.remove()
    if (this.url) URL.revokeObjectURL(this.url)
  }
}
