import { unzipSync } from 'fflate'
import hljs from 'highlight.js'
import mammoth from 'mammoth'
import * as XLSX from 'xlsx'
import { mdrBridge } from '@shared/index'
import { decodeTextAuto, formatBytes } from '../file-source'
import { mountVirtualTable, type VirtualTableHandle } from './structured-data'
import type { FormatContext, ReaderTocItem, ViewerHandle } from '../types'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// ── 1. DOCX (mammoth) ───────────────────────────────────────────────────────

async function renderDocx(ctx: FormatContext): Promise<ViewerHandle> {
  const bytes = await ctx.file.readAll()
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const result = await mammoth.convertToHtml({ arrayBuffer: ab })
  const doc = document.createElement('article')
  doc.className = 'rdr-doc mdr-prose'
  doc.innerHTML = result.value
  ctx.container.replaceChildren(doc)

  const toc: ReaderTocItem[] = []
  doc.querySelectorAll<HTMLElement>('h1, h2, h3, h4').forEach((h, i) => {
    h.id = `docx-h-${i}`
    toc.push({ id: h.id, label: h.textContent?.trim() || '', depth: Number(h.tagName[1]) - 1 })
  })
  ctx.setToc(toc)
  ctx.setStatus(`DOCX · ${toc.length} 标题 · ${formatBytes(ctx.file.size)}`)
  return {
    navigateToc: (item) => {
      doc.querySelector(`#${CSS.escape(item.id)}`)?.scrollIntoView({ behavior: 'smooth' })
    },
    getTextRoot: () => doc,
    destroy() {},
  }
}

// ── 2. XLSX / XLS (SheetJS + VirtualTable + SQLite) ─────────────────────────

async function renderXlsx(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const bytes = await ctx.file.readAll()
  const wb = XLSX.read(bytes, { type: 'array' })
  const names = wb.SheetNames
  let curSheet = names[0] ?? ''
  let vt: VirtualTableHandle | null = null

  ctx.toolbarSlot.innerHTML = names
    .map(
      (n, i) =>
        `<button class="mdr-chip ${i === 0 ? 'selected' : ''}" data-sh="${esc(n)}" style="height:26px;font-size:12px">${esc(n)}</button>`,
    )
    .join('')

  const loadSheet = (name: string) => {
    curSheet = name
    vt?.destroy()
    const sheet = wb.Sheets[name]
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
    const maxCols = Math.max(1, ...rows.slice(0, 100).map((r) => r.length))
    const cols =
      rows.length > 0 && rows[0].some((x) => String(x).trim())
        ? Array.from({ length: maxCols }, (_, i) => String(rows[0][i] || `Col ${i + 1}`))
        : Array.from({ length: maxCols }, (_, i) => `Col ${i + 1}`)
    const data = rows.slice(1)
    vt = mountVirtualTable(ctx.container, cols, data, {
      enableSql: true,
      onStatus: (s) => ctx.setStatus(`XLSX · ${curSheet} · ${s}`),
    })
  }

  ctx.toolbarSlot.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-sh]')
    if (!btn) return
    ctx.toolbarSlot.querySelectorAll('[data-sh]').forEach((b) => b.classList.toggle('selected', b === btn))
    loadSheet(btn.dataset.sh!)
  })

  ctx.setToc(names.map((n) => ({ id: n, label: n, depth: 0 })))
  if (curSheet) loadSheet(curSheet)

  return {
    navigateToc: (item) => loadSheet(item.id),
    destroy() {
      vt?.destroy()
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 3. PPTX / ODP Slide Viewer & Outline ────────────────────────────────────

async function renderSlides(ctx: FormatContext): Promise<ViewerHandle> {
  const files = unzipSync(await ctx.file.readAll())
  const dec = new TextDecoder()
  const parser = new DOMParser()
  const slides: { id: string; title: string; lines: string[]; imgs: string[] }[] = []
  const urls: string[] = []

  if (ctx.file.ext === 'odp' && files['content.xml']) {
    const xml = parser.parseFromString(dec.decode(files['content.xml']), 'application/xml')
    Array.from(xml.getElementsByTagName('draw:page')).forEach((page, i) => {
      const paras = Array.from(page.getElementsByTagName('text:p'))
        .map((p) => p.textContent?.trim() ?? '')
        .filter(Boolean)
      slides.push({
        id: `sl-${i}`,
        title: paras[0] || `Slide ${i + 1}`,
        lines: paras.slice(1),
        imgs: [],
      })
    })
  } else {
    const slideKeys = Object.keys(files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => Number(a.match(/\d+/)?.[0]) - Number(b.match(/\d+/)?.[0]))

    for (let i = 0; i < slideKeys.length; i++) {
      const key = slideKeys[i]
      const xml = parser.parseFromString(dec.decode(files[key]), 'application/xml')
      const paras: string[] = []
      for (const p of Array.from(xml.getElementsByTagName('a:p'))) {
        const txt = Array.from(p.getElementsByTagName('a:t'))
          .map((t) => t.textContent ?? '')
          .join('')
          .trim()
        if (txt) paras.push(txt)
      }
      // Resolve slide images via _rels
      const relKey = key.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels'
      const imgs: string[] = []
      if (files[relKey]) {
        const rxml = parser.parseFromString(dec.decode(files[relKey]), 'application/xml')
        for (const rel of Array.from(rxml.getElementsByTagName('Relationship'))) {
          const target = rel.getAttribute('Target') ?? ''
          if (/media\/.+\.(png|jpg|jpeg|webp|gif|svg)$/i.test(target)) {
            const mediaPath = 'ppt/' + target.replace(/^\.\.\//, '')
            if (files[mediaPath]) {
              const copy = new Uint8Array(files[mediaPath].byteLength)
              copy.set(files[mediaPath])
              const url = URL.createObjectURL(new Blob([copy]))
              urls.push(url)
              imgs.push(url)
            }
          }
        }
      }
      slides.push({ id: `sl-${i}`, title: paras[0] || `Slide ${i + 1}`, lines: paras.slice(1), imgs })
    }
  }

  const wrap = document.createElement('div')
  wrap.className = 'mdr-container mdr-container-narrow'
  wrap.innerHTML = slides
    .map(
      (s, i) => `
      <section class="mdr-panel" id="${s.id}" style="margin-bottom:18px;scroll-margin-top:16px">
        <div class="mdr-between" style="margin-bottom:10px">
          <strong style="font-size:16px">${esc(s.title)}</strong>
          <span class="mdr-pill mdr-num">${i + 1} / ${slides.length}</span>
        </div>
        ${s.lines.map((l) => `<p style="margin:6px 0">${esc(l)}</p>`).join('')}
        ${s.imgs.length ? `<div class="mdr-row" style="flex-wrap:wrap;margin-top:10px">${s.imgs.map((u) => `<img src="${u}" style="max-height:220px;border-radius:8px" />`).join('')}</div>` : ''}
      </section>
    `,
    )
    .join('')
  ctx.container.replaceChildren(wrap)
  ctx.setToc(slides.map((s, i) => ({ id: s.id, label: `${i + 1}. ${s.title.slice(0, 36)}`, depth: 0 })))
  ctx.setStatus(`${ctx.file.ext.toUpperCase()} · ${slides.length} slides`)
  return {
    navigateToc: (item) => {
      wrap.querySelector(`#${CSS.escape(item.id)}`)?.scrollIntoView({ behavior: 'smooth' })
    },
    getTextRoot: () => wrap,
    destroy() {
      for (const u of urls) URL.revokeObjectURL(u)
    },
  }
}

// ── 4. EML / MSG Local Email Viewer ─────────────────────────────────────────

function decodeQp(s: string): string {
  const joined = s.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < joined.length; i++) {
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff)
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function decodeMimeHeader(v: string): string {
  return v.replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_m, charset: string, enc: string, payload: string) => {
    try {
      let bytes: Uint8Array
      if (enc.toUpperCase() === 'B') {
        const bin = atob(payload)
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      } else {
        const qp = decodeQp(payload.replace(/_/g, ' '))
        return qp
      }
      return new TextDecoder(charset, { fatal: false }).decode(bytes)
    } catch {
      return payload
    }
  })
}

async function renderEmail(ctx: FormatContext): Promise<ViewerHandle> {
  const bytes = await ctx.file.readAll()

  if (ctx.file.ext === 'msg') {
    // Extract readable UTF-16LE and ASCII text runs from Outlook OLE2 .msg compound binary
    const u16 = new TextDecoder('utf-16le', { fatal: false }).decode(bytes)
    const runs = (u16.match(/[\u0020-\u007e\u4e00-\u9fff\r\n]{8,}/g) ?? [])
      .filter((r) => !r.includes('Root Entry') && !r.includes('__substg'))
      .slice(0, 60)
    ctx.container.innerHTML = `
      <div class="mdr-container mdr-container-narrow">
        <div class="mdr-panel">
          <div class="mdr-between" style="margin-bottom:10px"><strong>Outlook MSG</strong><span class="mdr-pill">${formatBytes(bytes.length)}</span></div>
          <pre class="mdr-prose" style="white-space:pre-wrap;margin:0">${esc(runs.join('\n\n'))}</pre>
        </div>
      </div>
    `
    ctx.setStatus(`MSG · ${formatBytes(bytes.length)}`)
    return { destroy() {} }
  }

  const { text } = decodeTextAuto(bytes)
  const sep = text.indexOf('\r\n\r\n') >= 0 ? '\r\n\r\n' : '\n\n'
  const splitIdx = text.indexOf(sep)
  const rawHead = splitIdx >= 0 ? text.slice(0, splitIdx) : text
  const rawBody = splitIdx >= 0 ? text.slice(splitIdx + sep.length) : ''

  const headers: Record<string, string> = {}
  rawHead.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach((line) => {
    const colon = line.indexOf(':')
    if (colon > 0) {
      headers[line.slice(0, colon).toLowerCase()] = decodeMimeHeader(line.slice(colon + 1).trim())
    }
  })

  const ct = headers['content-type'] ?? 'text/plain'
  const boundaryMatch = /boundary="?([^";\s]+)"?/i.exec(ct)
  let htmlPart = ''
  let textPart = ''

  const decodePart = (partRaw: string) => {
    const pSep = partRaw.indexOf('\r\n\r\n') >= 0 ? '\r\n\r\n' : '\n\n'
    const idx = partRaw.indexOf(pSep)
    const ph = idx >= 0 ? partRaw.slice(0, idx).toLowerCase() : ''
    let pb = idx >= 0 ? partRaw.slice(idx + pSep.length) : partRaw
    if (ph.includes('quoted-printable')) pb = decodeQp(pb)
    else if (ph.includes('base64')) {
      try {
        const bin = atob(pb.replace(/\s+/g, ''))
        pb = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
      } catch {
        // leave raw
      }
    }
    if (ph.includes('text/html') && !htmlPart) htmlPart = pb
    else if (ph.includes('text/plain') && !textPart) textPart = pb
  }

  if (boundaryMatch) {
    rawBody.split(`--${boundaryMatch[1]}`).slice(1).forEach((p) => {
      if (!p.startsWith('--')) decodePart(p.trim())
    })
  } else {
    decodePart(`content-type: ${ct}\ncontent-transfer-encoding: ${headers['content-transfer-encoding'] ?? ''}\n\n${rawBody}`)
  }

  ctx.container.innerHTML = `
    <div class="mdr-container mdr-container-narrow">
      <div class="mdr-panel" style="margin-bottom:14px">
        <h2 style="margin:0 0 10px;font-size:17px">${esc(headers.subject || ctx.file.name)}</h2>
        <div class="mdr-muted" style="font-size:12.5px">From: ${esc(headers.from || '-')} · To: ${esc(headers.to || '-')} · ${esc(headers.date || '')}</div>
      </div>
      <div class="mdr-panel" id="eml-body"></div>
    </div>
  `
  const bodyHost = ctx.container.querySelector<HTMLElement>('#eml-body')!
  if (htmlPart) {
    const iframe = document.createElement('iframe')
    iframe.sandbox.add('allow-same-origin')
    iframe.srcdoc = htmlPart
    iframe.style.cssText = 'width:100%;min-height:65vh;border:0;background:var(--md-sys-color-surface);border-radius:8px'
    bodyHost.replaceChildren(iframe)
  } else {
    bodyHost.innerHTML = `<pre class="mdr-prose" style="white-space:pre-wrap;margin:0">${esc(textPart || rawBody)}</pre>`
  }
  ctx.setStatus(`EML · ${headers.subject || ctx.file.name}`)
  return { getTextRoot: () => bodyHost, destroy() {} }
}

// ── 5. Subtitles (.srt / .vtt / .ass) Timeline + Transcript Export ──────────

interface SubCue {
  start: string
  end: string
  text: string
}

function parseSubtitles(src: string, ext: string): SubCue[] {
  const cues: SubCue[] = []
  if (ext === 'ass' || ext === 'ssa') {
    for (const line of src.split(/\r?\n/)) {
      if (!line.startsWith('Dialogue:')) continue
      const parts = line.slice(9).split(',')
      if (parts.length < 10) continue
      const txt = parts
        .slice(9)
        .join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/g, '\n')
        .trim()
      cues.push({ start: parts[1].trim(), end: parts[2].trim(), text: txt })
    }
    return cues
  }

  const blocks = src.replace(/\r\n?/g, '\n').split(/\n{2,}/)
  for (const b of blocks) {
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean)
    const timeIdx = lines.findIndex((l) => l.includes('-->'))
    if (timeIdx < 0) continue
    const [start, end] = lines[timeIdx].split('-->').map((s) => s.trim().split(' ')[0])
    const text = lines.slice(timeIdx + 1).join('\n').replace(/<[^>]+>/g, '')
    cues.push({ start, end, text })
  }
  return cues
}

async function renderSubtitle(ctx: FormatContext): Promise<ViewerHandle> {
  const { text } = decodeTextAuto(await ctx.file.readAll())
  const cues = parseSubtitles(text, ctx.file.ext)

  ctx.toolbarSlot.innerHTML = `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="sub-export">导出纯文稿</button>`
  ctx.toolbarSlot.querySelector('#sub-export')!.addEventListener('click', () => {
    const plain = cues.map((c) => c.text).join('\n')
    void mdrBridge.fs.copyText(plain)
    ctx.showToast(`已复制 ${cues.length} 条字幕纯文稿`)
  })

  const wrap = document.createElement('div')
  wrap.className = 'mdr-container mdr-container-narrow'
  wrap.innerHTML = `
    <input class="mdr-input" id="sub-q" placeholder="搜索字幕内容…" style="width:100%;max-width:360px;margin-bottom:14px" />
    <div id="sub-list" class="mdr-grid" style="gap:6px"></div>
  `
  ctx.container.replaceChildren(wrap)
  const qEl = wrap.querySelector<HTMLInputElement>('#sub-q')!
  const listEl = wrap.querySelector<HTMLElement>('#sub-list')!

  const render = () => {
    const q = qEl.value.trim().toLowerCase()
    const visible = q ? cues.filter((c) => c.text.toLowerCase().includes(q)) : cues
    listEl.innerHTML = visible
      .slice(0, 2000)
      .map(
        (c) =>
          `<div class="mdr-card" style="padding:8px 12px;display:grid;grid-template-columns:150px 1fr;gap:12px;align-items:baseline">
             <span class="mdr-mono mdr-muted" style="font-size:11.5px">${esc(c.start)} → ${esc(c.end)}</span>
             <div>${esc(c.text).replace(/\n/g, '<br/>')}</div>
           </div>`,
      )
      .join('')
  }
  qEl.addEventListener('input', render)
  render()
  ctx.setStatus(`${ctx.file.ext.toUpperCase()} · ${cues.length} cues`)
  return { getTextRoot: () => listEl, destroy() {} }
}

// ── 6. Unified Diff / Patch Side-by-Side Viewer ─────────────────────────────

async function renderDiff(ctx: FormatContext): Promise<ViewerHandle> {
  const { text } = decodeTextAuto(await ctx.file.readAll())
  const lines = text.replace(/\r\n?/g, '\n').split('\n')

  interface DiffFile {
    title: string
    rows: { lno: string; left: string; lcls: string; rno: string; right: string; rcls: string }[]
  }
  const files: DiffFile[] = []
  let cur: DiffFile | null = null
  let ln = 0
  let rn = 0

  for (const line of lines) {
    if (line.startsWith('diff --git ') || line.startsWith('+++ ')) {
      if (line.startsWith('diff --git ')) {
        cur = { title: line.replace(/^diff --git a\/(\S+).*$/, '$1'), rows: [] }
        files.push(cur)
      } else if (!cur) {
        cur = { title: line.slice(4).trim(), rows: [] }
        files.push(cur)
      }
      continue
    }
    if (!cur) {
      cur = { title: ctx.file.name, rows: [] }
      files.push(cur)
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      ln = Number(hunk[1])
      rn = Number(hunk[2])
      cur.rows.push({ lno: '@@', left: line, lcls: 'hunk', rno: '@@', right: '', rcls: 'hunk' })
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cur.rows.push({ lno: String(ln++), left: line.slice(1), lcls: 'del', rno: '', right: '', rcls: '' })
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      // Pair adjacent deletion with addition for true side-by-side readability
      const prev = cur.rows[cur.rows.length - 1]
      if (prev && prev.lcls === 'del' && !prev.rno) {
        prev.rno = String(rn++)
        prev.right = line.slice(1)
        prev.rcls = 'add'
      } else {
        cur.rows.push({ lno: '', left: '', lcls: '', rno: String(rn++), right: line.slice(1), rcls: 'add' })
      }
    } else if (line.startsWith(' ')) {
      cur.rows.push({ lno: String(ln++), left: line.slice(1), lcls: '', rno: String(rn++), right: line.slice(1), rcls: '' })
    }
  }

  const bgFor = (cls: string) =>
    cls === 'add'
      ? 'color-mix(in srgb,var(--md-sys-color-success) 16%,transparent)'
      : cls === 'del'
        ? 'color-mix(in srgb,var(--md-sys-color-error) 16%,transparent)'
        : cls === 'hunk'
          ? 'var(--md-sys-color-surface-container-high)'
          : 'transparent'

  ctx.container.innerHTML = `
    <div class="mdr-container" style="max-width:1360px">
      ${files
        .map(
          (f, fi) => `
          <div class="mdr-panel" id="df-${fi}" style="padding:0;overflow:hidden;margin-bottom:16px">
            <div style="padding:8px 14px;background:var(--md-sys-color-surface-container);font-weight:600" class="mdr-mono">${esc(f.title)}</div>
            <div style="overflow:auto">
              <table class="mdr-table mdr-mono" style="font-size:12px">
                <tbody>
                  ${f.rows
                    .map(
                      (r) => `<tr>
                        <td class="mdr-num mdr-muted" style="width:44px;padding:2px 6px">${r.lno}</td>
                        <td style="padding:2px 8px;white-space:pre;background:${bgFor(r.lcls)};width:50%">${esc(r.left)}</td>
                        <td class="mdr-num mdr-muted" style="width:44px;padding:2px 6px;border-left:1px solid var(--md-sys-color-outline-variant)">${r.rno}</td>
                        <td style="padding:2px 8px;white-space:pre;background:${bgFor(r.rcls)};width:50%">${esc(r.right)}</td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        `,
        )
        .join('')}
    </div>
  `
  ctx.setToc(files.map((f, i) => ({ id: `df-${i}`, label: f.title, depth: 0 })))
  ctx.setStatus(`Diff · ${files.length} files · ${lines.length} lines`)
  return {
    navigateToc: (item) => {
      ctx.container.querySelector(`#${CSS.escape(item.id)}`)?.scrollIntoView({ behavior: 'smooth' })
    },
    destroy() {},
  }
}

// ── 7. Large Log Viewer (Virtual Scroll + Level Filter + Regex) ─────────────

async function renderLog(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const { text } = decodeTextAuto(await ctx.file.readAll())
  const allLines = text.replace(/\r\n?/g, '\n').split('\n')

  const detectLevel = (l: string): 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' => {
    if (/\b(ERROR|FATAL|CRITICAL|EXCEPTION|ERR)\b/i.test(l)) return 'ERROR'
    if (/\b(WARN|WARNING)\b/i.test(l)) return 'WARN'
    if (/\b(DEBUG|TRACE)\b/i.test(l)) return 'DEBUG'
    return 'INFO'
  }

  const indexed = allLines.map((line, i) => ({ no: i + 1, line, level: detectLevel(line) }))
  const activeLevels = new Set(['ERROR', 'WARN', 'INFO', 'DEBUG'])
  let filtered = indexed
  const ROW_H = 24

  ctx.container.innerHTML = `
    <div class="rdr-vtable-wrap">
      <div class="rdr-vtable-bar">
        <input class="mdr-input mdr-mono" id="lg-re" placeholder="正则筛选…" style="height:28px;width:260px;font-size:12px" />
        ${['ERROR', 'WARN', 'INFO', 'DEBUG'].map((lv) => `<button class="mdr-chip selected" data-lv="${lv}" style="height:26px;font-size:11.5px">${lv}</button>`).join('')}
        <span class="mdr-pill mdr-num" id="lg-cnt"></span>
      </div>
      <div class="rdr-vtable-scroll" id="lg-scroll"><div id="lg-spacer" style="position:relative"></div></div>
    </div>
  `

  const reInput = ctx.container.querySelector<HTMLInputElement>('#lg-re')!
  const cntEl = ctx.container.querySelector<HTMLElement>('#lg-cnt')!
  const scrollEl = ctx.container.querySelector<HTMLElement>('#lg-scroll')!
  const spacerEl = ctx.container.querySelector<HTMLElement>('#lg-spacer')!

  const renderVisible = () => {
    const top = scrollEl.scrollTop
    const h = scrollEl.clientHeight || 600
    const start = Math.max(0, Math.floor(top / ROW_H) - 10)
    const end = Math.min(filtered.length, Math.ceil((top + h) / ROW_H) + 12)
    const frag = document.createDocumentFragment()
    for (let i = start; i < end; i++) {
      const item = filtered[i]
      const row = document.createElement('div')
      row.className = 'mdr-mono'
      const color =
        item.level === 'ERROR'
          ? 'var(--md-sys-color-error)'
          : item.level === 'WARN'
            ? 'var(--md-sys-color-warning)'
            : item.level === 'DEBUG'
              ? 'var(--md-sys-color-on-surface-variant)'
              : 'var(--md-sys-color-on-surface)'
      row.style.cssText = `position:absolute;top:${i * ROW_H}px;left:0;right:0;height:${ROW_H}px;line-height:${ROW_H}px;padding:0 12px;white-space:pre;font-size:12px;color:${color}`
      row.textContent = `${String(item.no).padStart(6, ' ')}  ${item.line}`
      frag.appendChild(row)
    }
    spacerEl.replaceChildren(frag)
  }

  const refilter = () => {
    let re: RegExp | null = null
    if (reInput.value.trim()) {
      try {
        re = new RegExp(reInput.value.trim(), 'i')
      } catch {
        re = null
      }
    }
    filtered = indexed.filter((x) => activeLevels.has(x.level) && (!re || re.test(x.line)))
    spacerEl.style.height = `${filtered.length * ROW_H}px`
    cntEl.textContent = `${filtered.length.toLocaleString()} / ${indexed.length.toLocaleString()}`
    ctx.setStatus(`LOG · ${filtered.length.toLocaleString()} 行`)
    renderVisible()
  }

  ctx.container.querySelectorAll<HTMLButtonElement>('[data-lv]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lv = btn.dataset.lv!
      if (activeLevels.has(lv)) activeLevels.delete(lv)
      else activeLevels.add(lv)
      btn.classList.toggle('selected', activeLevels.has(lv))
      refilter()
    })
  })
  reInput.addEventListener('input', refilter)
  scrollEl.addEventListener('scroll', renderVisible, { passive: true })
  refilter()

  return {
    destroy() {
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 8. Generic Code & Image Viewer ──────────────────────────────────────────

async function renderCodeOrImage(ctx: FormatContext): Promise<ViewerHandle> {
  if (ctx.format === 'image') {
    const { url, revoke } = await ctx.file.getObjectUrl()
    ctx.container.innerHTML = `<div style="display:grid;place-items:center;min-height:100%;padding:20px"><img src="${url}" alt="${esc(ctx.file.name)}" style="max-width:100%;max-height:84vh;border-radius:8px;box-shadow:var(--md-sys-elevation-2)" /></div>`
    ctx.setStatus(`Image · ${formatBytes(ctx.file.size)}`)
    return { destroy: revoke }
  }

  const { text, encoding } = decodeTextAuto(await ctx.file.readAll())
  const lang = ctx.file.ext
  const html = hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang }).value : esc(text)
  ctx.container.innerHTML = `<div class="mdr-container"><pre class="mdr-mono mdr-panel" style="margin:0;white-space:pre-wrap;overflow:auto">${html}</pre></div>`
  ctx.setStatus(`${lang.toUpperCase() || 'TEXT'} · ${encoding} · ${text.split('\n').length} lines`)
  return { getTextRoot: () => ctx.container.querySelector('pre'), destroy() {} }
}

export async function renderOfficeOrText(ctx: FormatContext): Promise<ViewerHandle> {
  switch (ctx.format) {
    case 'docx':
      return renderDocx(ctx)
    case 'xlsx':
      return renderXlsx(ctx)
    case 'slides':
      return renderSlides(ctx)
    case 'email':
      return renderEmail(ctx)
    case 'subtitle':
      return renderSubtitle(ctx)
    case 'diff':
      return renderDiff(ctx)
    case 'log':
      return renderLog(ctx)
    default:
      return renderCodeOrImage(ctx)
  }
}
