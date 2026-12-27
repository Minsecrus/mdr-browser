import { gunzipSync, unzipSync } from 'fflate'
import hljs from 'highlight.js'
import { marked } from 'marked'
import { decodeTextAuto, formatBytes, getExtension } from '../file-source'
import { renderComic } from './comic'
import type { FormatContext, ViewerHandle } from '../types'

interface ArchiveEntry {
  path: string
  data: Uint8Array
  size: number
}

function parseTar(bytes: Uint8Array): ArchiveEntry[] {
  const entries: ArchiveEntry[] = []
  let offset = 0
  const dec = new TextDecoder()

  while (offset + 512 <= bytes.length) {
    const hdr = bytes.subarray(offset, offset + 512)
    if (hdr.every((b) => b === 0)) break
    const nameRaw = dec.decode(hdr.subarray(0, 100)).replace(/\0.*$/, '')
    const prefix = dec.decode(hdr.subarray(345, 500)).replace(/\0.*$/, '')
    const sizeStr = dec.decode(hdr.subarray(124, 136)).replace(/\0.*$/, '').trim()
    const typeFlag = hdr[156]
    const size = parseInt(sizeStr, 8) || 0
    offset += 512
    const fullName = prefix ? `${prefix}/${nameRaw}` : nameRaw
    if ((typeFlag === 0 || typeFlag === 48) && fullName && !fullName.endsWith('/')) {
      const data = bytes.subarray(offset, offset + size)
      entries.push({ path: fullName, data, size })
    }
    offset += Math.ceil(size / 512) * 512
  }
  return entries
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'avif'])
const TEXT_EXTS = new Set([
  'txt', 'md', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'html', 'css', 'js', 'ts', 'tsx', 'jsx',
  'py', 'rs', 'go', 'c', 'h', 'cpp', 'hpp', 'java', 'sh', 'sql', 'csv', 'tsv', 'ini', 'cfg', 'log', 'proto', 'graphql',
])

export async function renderArchive(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const raw = await ctx.file.readAll()

  let entries: ArchiveEntry[] = []
  if (ctx.file.ext === 'tar.gz' || ctx.file.ext === 'tgz') {
    entries = parseTar(gunzipSync(raw))
  } else if (ctx.file.ext === 'tar') {
    entries = parseTar(raw)
  } else {
    const unzipped = unzipSync(raw)
    entries = Object.entries(unzipped)
      .filter(([name]) => !name.endsWith('/') && !name.startsWith('__MACOSX/'))
      .map(([name, data]) => ({ path: name, data, size: data.byteLength }))
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))

  // Offer instant Comic Mode button if archive is predominantly images
  const imgCount = entries.filter((e) => IMG_EXTS.has(getExtension(e.path))).length
  let comicDelegate: ViewerHandle | null = null
  if (ctx.file.ext === 'zip' && entries.length > 0 && imgCount / entries.length >= 0.75) {
    ctx.toolbarSlot.innerHTML = `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="ar-comic">漫画模式 (${imgCount}P)</button>`
    ctx.toolbarSlot.querySelector('#ar-comic')!.addEventListener('click', async () => {
      ctx.toolbarSlot.innerHTML = ''
      comicDelegate = await renderComic(ctx)
    })
  }

  const urls: string[] = []
  ctx.container.innerHTML = `
    <div style="display:grid;grid-template-columns:300px 1fr;height:100%;min-height:0">
      <div style="display:flex;flex-direction:column;border-right:1px solid var(--md-sys-color-outline-variant);background:var(--md-sys-color-surface-container-low);min-height:0">
        <div style="padding:8px">
          <input class="mdr-input" id="ar-filter" placeholder="筛选包内文件 (${entries.length})…" style="width:100%;height:30px;font-size:12.5px" />
        </div>
        <div id="ar-list" style="flex:1;overflow:auto;padding:0 6px 12px"></div>
      </div>
      <div style="display:flex;flex-direction:column;min-width:0;min-height:0">
        <div class="mdr-between" id="ar-head" style="padding:8px 14px;border-bottom:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 45%,transparent);min-height:42px">
          <span class="mdr-mono mdr-muted" id="ar-cur" style="font-size:12.5px">选择左侧文件预览</span>
          <div class="mdr-row">
            <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="ar-open-full" hidden>全屏打开</button>
            <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="ar-dl" hidden>提取</button>
          </div>
        </div>
        <div id="ar-preview" style="flex:1;overflow:auto;padding:16px"></div>
      </div>
    </div>
  `

  const listEl = ctx.container.querySelector<HTMLElement>('#ar-list')!
  const filterEl = ctx.container.querySelector<HTMLInputElement>('#ar-filter')!
  const curEl = ctx.container.querySelector<HTMLElement>('#ar-cur')!
  const previewEl = ctx.container.querySelector<HTMLElement>('#ar-preview')!
  const openBtn = ctx.container.querySelector<HTMLButtonElement>('#ar-open-full')!
  const dlBtn = ctx.container.querySelector<HTMLButtonElement>('#ar-dl')!

  let selected: ArchiveEntry | null = null

  const previewEntry = async (entry: ArchiveEntry) => {
    selected = entry
    curEl.textContent = `${entry.path} · ${formatBytes(entry.size)}`
    openBtn.hidden = false
    dlBtn.hidden = false

    const ext = getExtension(entry.path)
    if (IMG_EXTS.has(ext)) {
      const copy = new Uint8Array(entry.data.byteLength)
      copy.set(entry.data)
      const url = URL.createObjectURL(new Blob([copy], { type: ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}` }))
      urls.push(url)
      previewEl.innerHTML = `<div style="display:grid;place-items:center;min-height:100%"><img src="${url}" style="max-width:100%;max-height:78vh;border-radius:8px" /></div>`
      return
    }
    if (ext === 'pdf') {
      const copy = new Uint8Array(entry.data.byteLength)
      copy.set(entry.data)
      const url = URL.createObjectURL(new Blob([copy], { type: 'application/pdf' }))
      urls.push(url)
      previewEl.innerHTML = `<iframe src="${url}" style="width:100%;height:100%;min-height:76vh;border:0;border-radius:8px"></iframe>`
      return
    }
    if (ext === 'md' || ext === 'markdown') {
      const { text } = decodeTextAuto(entry.data)
      previewEl.innerHTML = `<div class="rdr-doc mdr-prose" style="padding:8px 16px">${await marked.parse(text)}</div>`
      return
    }
    if (TEXT_EXTS.has(ext) || entry.size < 256 * 1024) {
      const { text } = decodeTextAuto(entry.data.subarray(0, 512 * 1024))
      const isBinary = text.includes('\u0000')
      if (!isBinary) {
        const html = hljs.getLanguage(ext) ? hljs.highlight(text, { language: ext }).value : esc(text)
        previewEl.innerHTML = `<pre class="mdr-mono" style="margin:0;white-space:pre-wrap;word-break:break-word">${html}</pre>`
        return
      }
    }
    // Hex preview for arbitrary binary entry
    const slice = entry.data.subarray(0, 1024)
    const lines: string[] = []
    for (let i = 0; i < slice.length; i += 16) {
      const chunk = slice.subarray(i, i + 16)
      const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ')
      const asc = Array.from(chunk).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')
      lines.push(`${i.toString(16).padStart(6, '0')}  ${hex}  ${asc}`)
    }
    previewEl.innerHTML = `<pre class="mdr-mono" style="margin:0">${esc(lines.join('\n'))}</pre>`
  }

  const renderList = () => {
    const q = filterEl.value.trim().toLowerCase()
    const visible = q ? entries.filter((e) => e.path.toLowerCase().includes(q)) : entries
    listEl.innerHTML = visible
      .slice(0, 1500)
      .map(
        (e) =>
          `<button class="rdr-list-item ${selected === e ? 'active' : ''}" data-p="${esc(e.path)}">
             <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.path)}">${esc(e.path)}</span>
             <span class="mdr-num mdr-muted" style="font-size:11px;flex:none">${formatBytes(e.size)}</span>
           </button>`,
      )
      .join('')
  }

  listEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-p]')
    if (!btn) return
    const entry = entries.find((x) => x.path === btn.dataset.p)
    if (entry) {
      void previewEntry(entry)
      renderList()
    }
  })
  filterEl.addEventListener('input', renderList)

  openBtn.addEventListener('click', () => {
    if (selected) void ctx.openSubFile(selected.path.split('/').pop() || selected.path, selected.data)
  })
  dlBtn.addEventListener('click', () => {
    if (!selected) return
    const copy = new Uint8Array(selected.data.byteLength)
    copy.set(selected.data)
    const url = URL.createObjectURL(new Blob([copy]))
    const a = document.createElement('a')
    a.href = url
    a.download = selected.path.split('/').pop() || 'file'
    a.click()
    URL.revokeObjectURL(url)
  })

  renderList()
  if (entries[0]) void previewEntry(entries[0])
  ctx.setStatus(`Archive · ${entries.length} 文件 · ${formatBytes(ctx.file.size)}`)

  return {
    destroy() {
      comicDelegate?.destroy()
      for (const u of urls) URL.revokeObjectURL(u)
      ctx.container.classList.remove('full-bleed')
    },
  }
}
