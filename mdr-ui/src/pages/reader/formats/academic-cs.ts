import hljs from 'highlight.js'
import katex from 'katex'
import { mdrBridge } from '@shared/index'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { decodeTextAuto, formatBytes } from '../file-source'
import type { FormatContext, ReaderTocItem, ViewerHandle } from '../types'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// ── 1. DjVu IFF85 Structure & Text Chunk Viewer ─────────────────────────────

function renderDjvu(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dec = new TextDecoder('utf-8', { fatal: false })
  const chunks: { id: string; sub?: string; offset: number; size: number; info: string }[] = []
  const texts: string[] = []

  const walk = (start: number, end: number, depth: number) => {
    let pos = start
    while (pos + 8 <= end) {
      const id = dec.decode(bytes.subarray(pos, pos + 4))
      const size = dv.getUint32(pos + 4, false)
      const dataStart = pos + 8
      const dataEnd = Math.min(end, dataStart + size)
      let sub: string | undefined
      let info = ''
      if (id === 'FORM' && dataStart + 4 <= dataEnd) {
        sub = dec.decode(bytes.subarray(dataStart, dataStart + 4))
        chunks.push({ id: `${'  '.repeat(depth)}FORM:${sub}`, sub, offset: pos, size, info: 'Container' })
        walk(dataStart + 4, dataEnd, depth + 1)
      } else {
        if (id === 'INFO' && size >= 10) {
          const w = dv.getUint16(dataStart, false)
          const h = dv.getUint16(dataStart + 2, false)
          const dpi = dv.getUint16(dataStart + 6, true)
          info = `${w} × ${h} px @ ${dpi} DPI`
        } else if (id === 'TXTa' && size > 3) {
          const textLen = (bytes[dataStart] << 16) | (bytes[dataStart + 1] << 8) | bytes[dataStart + 2]
          const t = dec.decode(bytes.subarray(dataStart + 3, Math.min(dataEnd, dataStart + 3 + textLen)))
          texts.push(t)
          info = `${textLen} bytes OCR text`
        } else if (id === 'Sjbz') info = 'JB2 bi-level mask'
        else if (id === 'BG44' || id === 'FG44') info = 'IW44 wavelet layer'
        else if (id === 'DIRM') info = 'Multi-page directory'
        chunks.push({ id: `${'  '.repeat(depth)}${id}`, offset: pos, size, info })
      }
      pos = dataEnd + (size % 2)
    }
  }

  const headOff = dec.decode(bytes.subarray(0, 4)) === 'AT&T' ? 4 : 0
  walk(headOff, bytes.length, 0)

  const pages = chunks.filter((c) => c.sub === 'DJVU').length
  ctx.container.innerHTML = `
    <div class="mdr-container">
      <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Format</div><div style="font-size:18px;font-weight:600">DjVu IFF85</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Pages</div><div class="mdr-num" style="font-size:20px;font-weight:600">${pages || 1}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Chunks</div><div class="mdr-num" style="font-size:20px;font-weight:600">${chunks.length}</div></div>
      </div>
      ${
        texts.length
          ? `<div class="mdr-panel" style="margin-bottom:16px"><strong>Extracted OCR Text</strong><pre class="mdr-prose" style="white-space:pre-wrap;margin-top:8px">${esc(texts.join('\n\n'))}</pre></div>`
          : ''
      }
      <div class="mdr-panel">
        <strong style="display:block;margin-bottom:8px">IFF Chunk Structure</strong>
        <table class="mdr-table"><thead><tr><th>Chunk</th><th>Offset</th><th>Size</th><th>Detail</th></tr></thead>
        <tbody>${chunks.slice(0, 400).map((c) => `<tr><td class="mdr-mono" style="white-space:pre">${esc(c.id)}</td><td class="mdr-num">0x${c.offset.toString(16)}</td><td class="mdr-num">${formatBytes(c.size)}</td><td class="mdr-muted">${esc(c.info)}</td></tr>`).join('')}</tbody></table>
      </div>
    </div>
  `
  ctx.setStatus(`DjVu · ${pages || 1} pages · ${chunks.length} chunks`)
  return { destroy() {} }
}

// ── 2. LaTeX (.tex) Dual-Column Source + Live KaTeX Preview ─────────────────

function renderTex(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  ctx.container.classList.add('full-bleed')
  const { text } = decodeTextAuto(bytes)
  const toc: ReaderTocItem[] = []

  const bodyMatch = /\\begin\{document\}([\s\S]*?)\\end\{document\}/.exec(text)
  let body = bodyMatch ? bodyMatch[1] : text

  // Strip comments (ignoring \%)
  body = body.replace(/(?<!\\)%[^\n]*/g, '')

  const renderMath = (expr: string, display: boolean) =>
    katex.renderToString(expr.trim(), { displayMode: display, throwOnError: false })

  let secIdx = 0
  const html = body
    .replace(/\\(section|subsection|subsubsection)\*?\{([^}]+)\}/g, (_m, lvl: string, title: string) => {
      const id = `tex-s-${secIdx++}`
      const depth = lvl === 'section' ? 0 : lvl === 'subsection' ? 1 : 2
      toc.push({ id, label: title.trim(), depth })
      const tag = depth === 0 ? 'h2' : depth === 1 ? 'h3' : 'h4'
      return `<${tag} id="${id}" style="scroll-margin-top:14px">${esc(title)}</${tag}>`
    })
    .replace(/\\begin\{(equation\*?|align\*?|gather\*?)\}([\s\S]*?)\\end\{\1\}/g, (_m, env: string, expr: string) =>
      `<div class="mdr-math-block">${renderMath(env.startsWith('align') ? `\\begin{aligned}${expr}\\end{aligned}` : expr, true)}</div>`,
    )
    .replace(/\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_m, a: string, b: string) =>
      `<div class="mdr-math-block">${renderMath(a ?? b, true)}</div>`,
    )
    .replace(/\\\(([\s\S]*?)\\\)|(?<!\\)\$([^\n$]+?)\$/g, (_m, a: string, b: string) => renderMath(a ?? b, false))
    .replace(/\\textbf\{([^}]+)\}/g, '<strong>$1</strong>')
    .replace(/\\textit\{([^}]+)\}|\\emph\{([^}]+)\}/g, '<em>$1$2</em>')
    .replace(/\\texttt\{([^}]+)\}/g, '<code>$1</code>')
    .replace(/\\cite\{([^}]+)\}/g, '<span class="mdr-pill" data-cite="$1">[$1]</span>')
    .replace(/\\ref\{([^}]+)\}/g, '<span class="mdr-pill" data-ref="$1">Ref:$1</span>')
    .replace(/\\begin\{(theorem|lemma|proposition|definition|proof)\}([\s\S]*?)\\end\{\1\}/gi, (_m, env: string, inner: string) =>
      `<blockquote data-env="${env}"><strong style="text-transform:capitalize">${env}.</strong> ${inner}</blockquote>`,
    )
    .replace(/\n{2,}/g, '</p><p>')

  const highlighted = hljs.getLanguage('latex') ? hljs.highlight(text, { language: 'latex' }).value : esc(text)

  ctx.container.innerHTML = `
    <div class="rdr-split-2">
      <div class="rdr-split-pane"><pre class="mdr-mono" style="margin:0;white-space:pre-wrap">${highlighted}</pre></div>
      <div class="rdr-split-pane"><article class="rdr-doc mdr-prose" id="tex-preview" style="padding:8px 16px"><p>${html}</p></article></div>
    </div>
  `

  ctx.setToc(toc)
  ctx.setStatus(`LaTeX · ${toc.length} 节 · ${text.split('\n').length} 行`)
  return {
    navigateToc: (item) => {
      ctx.container.querySelector(`#${CSS.escape(item.id)}`)?.scrollIntoView({ behavior: 'smooth' })
    },
    getTextRoot: () => ctx.container.querySelector<HTMLElement>('#tex-preview'),
    destroy() {
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 3. BibTeX (.bib) Literature Cards + Multi-Format Citation Export ────────

interface BibEntry {
  type: string
  key: string
  fields: Record<string, string>
  raw: string
}

function parseBibtex(src: string): BibEntry[] {
  const entries: BibEntry[] = []
  const re = /@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)\n\s*\}/g
  for (const m of src.matchAll(re)) {
    const fields: Record<string, string> = {}
    const fieldRe = /(\w+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|"([^"]*)"|(\d+))/g
    for (const fm of m[3].matchAll(fieldRe)) {
      fields[fm[1].toLowerCase()] = (fm[2] ?? fm[3] ?? fm[4] ?? '').replace(/\s+/g, ' ').trim()
    }
    entries.push({ type: m[1].toLowerCase(), key: m[2], fields, raw: m[0] })
  }
  return entries
}

function formatCitation(e: BibEntry, style: 'bibtex' | 'apa' | 'ieee' | 'gbt'): string {
  if (style === 'bibtex') return e.raw
  const author = e.fields.author || 'Anonymous'
  const year = e.fields.year || 'n.d.'
  const title = (e.fields.title || '').replace(/[{}]/g, '')
  const venue = e.fields.journal || e.fields.booktitle || e.fields.publisher || ''
  if (style === 'apa') return `${author} (${year}). ${title}. ${venue}.`
  if (style === 'ieee') return `${author}, "${title}," ${venue}, ${year}.`
  return `${author}. ${title}[J]. ${venue}, ${year}.`
}

function renderBib(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  const BIB_STYLE_KEY = 'mdr_rdr_bib_style'
  const { text } = decodeTextAuto(bytes)
  const entries = parseBibtex(text)
  let style: 'bibtex' | 'apa' | 'ieee' | 'gbt' = 'gbt'
  try {
    const saved = localStorage.getItem(BIB_STYLE_KEY)
    if (saved === 'gbt' || saved === 'ieee' || saved === 'apa' || saved === 'bibtex') style = saved
  } catch {
    // ignore
  }

  ctx.toolbarSlot.innerHTML = `
    <div class="mdr-segmented" id="bib-style">
      <button data-s="gbt" class="${style === 'gbt' ? 'active' : ''}">GB/T 7714</button>
      <button data-s="ieee" class="${style === 'ieee' ? 'active' : ''}">IEEE</button>
      <button data-s="apa" class="${style === 'apa' ? 'active' : ''}">APA</button>
      <button data-s="bibtex" class="${style === 'bibtex' ? 'active' : ''}">BibTeX</button>
    </div>
  `

  const wrap = document.createElement('div')
  wrap.className = 'mdr-container'
  wrap.innerHTML = `
    <div class="mdr-row" style="margin-bottom:14px">
      <input class="mdr-input" id="bib-q" placeholder="搜索作者、标题、年份…" style="flex:1;max-width:420px" />
      <span class="mdr-pill mdr-num">${entries.length} 篇文献</span>
    </div>
    <div class="mdr-grid" id="bib-list"></div>
  `
  ctx.container.replaceChildren(wrap)

  const qInput = wrap.querySelector<HTMLInputElement>('#bib-q')!
  const listEl = wrap.querySelector<HTMLElement>('#bib-list')!

  const renderList = () => {
    const q = qInput.value.trim().toLowerCase()
    const filtered = q
      ? entries.filter((e) => e.key.toLowerCase().includes(q) || Object.values(e.fields).some((v) => v.toLowerCase().includes(q)))
      : entries
    listEl.innerHTML = filtered
      .map(
        (e, i) => `
        <div class="mdr-card">
          <div class="mdr-between" style="margin-bottom:6px">
            <div class="mdr-row"><span class="mdr-pill">${esc(e.type)}</span><strong class="mdr-mono" style="font-size:12.5px">${esc(e.key)}</strong></div>
            <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-copy="${i}">复制引用</button>
          </div>
          <div style="font-weight:600;margin-bottom:4px">${esc((e.fields.title || e.key).replace(/[{}]/g, ''))}</div>
          <div class="mdr-muted" style="font-size:12.5px;margin-bottom:8px">${esc(e.fields.author || '')} ${e.fields.year ? `· ${esc(e.fields.year)}` : ''} ${e.fields.journal || e.fields.booktitle ? `· ${esc(e.fields.journal || e.fields.booktitle)}` : ''}</div>
          <div class="mdr-mono" style="font-size:11.5px;padding:8px 10px;border-radius:8px;background:var(--md-sys-color-surface-container);white-space:pre-wrap">${esc(formatCitation(e, style))}</div>
        </div>
      `,
      )
      .join('')
  }

  ctx.toolbarSlot.querySelector('#bib-style')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-s]')
    if (!btn) return
    style = btn.dataset.s as typeof style
    try {
      localStorage.setItem(BIB_STYLE_KEY, style)
    } catch {
      // ignore
    }
    ctx.toolbarSlot.querySelectorAll('#bib-style button').forEach((b) => b.classList.toggle('active', b === btn))
    renderList()
  })
  qInput.addEventListener('input', renderList)
  listEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-copy]')
    if (!btn) return
    const entry = entries[Number(btn.dataset.copy)]
    if (entry) {
      void mdrBridge.fs.copyText(formatCitation(entry, style))
      ctx.showToast(`已复制 ${style.toUpperCase()} 引用`)
    }
  })

  renderList()
  ctx.setStatus(`BibTeX · ${entries.length} 条记录`)
  return { destroy() {} }
}

// ── 4. PCAP / PCAPNG / HAR Network Capture Dissector ────────────────────────

interface PacketRow {
  no: number
  time: number
  src: string
  dst: string
  proto: string
  len: number
  info: string
  raw: Uint8Array
}

function dissectEthFrame(raw: Uint8Array, no: number, time: number): PacketRow {
  let proto = 'RAW'
  let src = '-'
  let dst = '-'
  let info = `${raw.length} bytes`
  if (raw.length >= 14) {
    const ethType = (raw[12] << 8) | raw[13]
    if (ethType === 0x0800 && raw.length >= 34) {
      const ihl = (raw[14] & 0x0f) * 4
      const ipProto = raw[23]
      src = `${raw[26]}.${raw[27]}.${raw[28]}.${raw[29]}`
      dst = `${raw[30]}.${raw[31]}.${raw[32]}.${raw[33]}`
      const l4 = 14 + ihl
      if (ipProto === 6 && raw.length >= l4 + 20) {
        const sp = (raw[l4] << 8) | raw[l4 + 1]
        const dp = (raw[l4 + 2] << 8) | raw[l4 + 3]
        const flags = raw[l4 + 13]
        const fStr = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG'].filter((_, i) => (flags >> i) & 1).join(',')
        const dataOff = l4 + ((raw[l4 + 12] >> 4) * 4)
        const payload = raw.subarray(dataOff)
        const ascii = new TextDecoder('latin1').decode(payload.subarray(0, 64))
        proto = sp === 443 || dp === 443 ? 'TLS' : /^(GET|POST|PUT|HTTP\/)/.test(ascii) ? 'HTTP' : 'TCP'
        info = `${sp} → ${dp} [${fStr}] ${proto === 'HTTP' ? ascii.split('\r\n')[0] : `Len=${payload.length}`}`
      } else if (ipProto === 17 && raw.length >= l4 + 8) {
        const sp = (raw[l4] << 8) | raw[l4 + 1]
        const dp = (raw[l4 + 2] << 8) | raw[l4 + 3]
        proto = sp === 53 || dp === 53 ? 'DNS' : sp === 443 || dp === 443 ? 'QUIC' : 'UDP'
        info = `${sp} → ${dp} Len=${raw.length - l4 - 8}`
      } else if (ipProto === 1) {
        proto = 'ICMP'
      } else {
        proto = `IP(${ipProto})`
      }
    } else if (ethType === 0x86dd && raw.length >= 54) {
      proto = 'IPv6'
      src = 'IPv6'
      dst = 'IPv6'
    } else if (ethType === 0x0806) {
      proto = 'ARP'
    }
  }
  return { no, time, src, dst, proto, len: raw.length, info, raw }
}

function parsePcap(bytes: Uint8Array): PacketRow[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 24) return []
  const magic = dv.getUint32(0, false)
  const rows: PacketRow[] = []

  // Classic PCAP
  if (magic === 0xd4c3b2a1 || magic === 0xa1b2c3d4 || magic === 0x4d3cb2a1 || magic === 0xa1b23c4d) {
    const le = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1
    const nano = magic === 0x4d3cb2a1 || magic === 0xa1b23c4d
    let pos = 24
    let baseT = -1
    while (pos + 16 <= bytes.length && rows.length < 5000) {
      const tsSec = dv.getUint32(pos, le)
      const tsSub = dv.getUint32(pos + 4, le)
      const inclLen = dv.getUint32(pos + 8, le)
      const t = tsSec + tsSub / (nano ? 1e9 : 1e6)
      if (baseT < 0) baseT = t
      pos += 16
      const pkt = bytes.subarray(pos, Math.min(bytes.length, pos + inclLen))
      rows.push(dissectEthFrame(pkt, rows.length + 1, t - baseT))
      pos += inclLen
    }
    return rows
  }

  // PCAPNG (Section Header Block 0x0A0D0D0A)
  if (magic === 0x0a0d0d0a) {
    let pos = 0
    let baseT = -1
    while (pos + 12 <= bytes.length && rows.length < 5000) {
      const blockType = dv.getUint32(pos, true)
      const blockLen = dv.getUint32(pos + 4, true)
      if (blockLen < 12 || pos + blockLen > bytes.length) break
      if (blockType === 0x00000006 && blockLen >= 32) {
        // Enhanced Packet Block
        const tsHigh = dv.getUint32(pos + 12, true)
        const tsLow = dv.getUint32(pos + 16, true)
        const capLen = dv.getUint32(pos + 20, true)
        const t = (tsHigh * 2 ** 32 + tsLow) / 1e6
        if (baseT < 0) baseT = t
        const pkt = bytes.subarray(pos + 28, Math.min(pos + blockLen, pos + 28 + capLen))
        rows.push(dissectEthFrame(pkt, rows.length + 1, t - baseT))
      }
      pos += blockLen
    }
  }
  return rows
}

function renderPcapOrHar(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  ctx.container.classList.add('full-bleed')
  ctx.toolbarSlot.innerHTML = `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="xray-jump">在 X-Ray 打开</button>`
  ctx.toolbarSlot.querySelector('#xray-jump')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl('mdr://xray')
  })

  if (ctx.format === 'har') {
    const { text } = decodeTextAuto(bytes)
    const har = JSON.parse(text) as {
      log?: {
        entries?: {
          time: number
          request: { method: string; url: string }
          response: { status: number; content?: { size?: number; mimeType?: string } }
          timings?: Record<string, number>
        }[]
      }
    }
    const entries = har.log?.entries ?? []
    const maxTime = Math.max(1, ...entries.map((e) => e.time || 0))
    ctx.container.innerHTML = `
      <div style="height:100%;overflow:auto;padding:16px">
        <table class="mdr-table">
          <thead><tr><th>#</th><th>Method</th><th>Status</th><th>URL</th><th>Size</th><th>Time</th><th style="width:180px">Waterfall</th></tr></thead>
          <tbody>
            ${entries
              .slice(0, 1000)
              .map((e, i) => {
                const pct = Math.min(100, Math.max(2, ((e.time || 0) / maxTime) * 100))
                return `<tr>
                  <td class="mdr-num">${i + 1}</td>
                  <td><span class="mdr-pill">${esc(e.request.method)}</span></td>
                  <td class="mdr-num">${e.response.status}</td>
                  <td class="mdr-mono" style="max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.request.url)}">${esc(e.request.url)}</td>
                  <td class="mdr-num">${formatBytes(e.response.content?.size ?? 0)}</td>
                  <td class="mdr-num">${(e.time || 0).toFixed(1)} ms</td>
                  <td><div style="height:8px;border-radius:99px;background:var(--md-sys-color-surface-container-high)"><div style="height:100%;width:${pct}%;border-radius:99px;background:var(--md-sys-color-primary)"></div></div></td>
                </tr>`
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `
    ctx.setStatus(`HAR · ${entries.length} requests`)
    return {
      destroy() {
        ctx.container.classList.remove('full-bleed')
      },
    }
  }

  const packets = parsePcap(bytes)
  ctx.container.innerHTML = `
    <div style="display:grid;grid-template-rows:1fr 190px;height:100%;min-height:0">
      <div style="overflow:auto">
        <table class="mdr-table" id="pcap-tbl">
          <thead><tr><th>#</th><th>Time</th><th>Source</th><th>Dest</th><th>Proto</th><th>Len</th><th>Info</th></tr></thead>
          <tbody>
            ${packets
              .map(
                (p, i) => `<tr data-i="${i}" style="cursor:pointer">
                  <td class="mdr-num">${p.no}</td>
                  <td class="mdr-num">${p.time.toFixed(4)}s</td>
                  <td class="mdr-mono">${esc(p.src)}</td>
                  <td class="mdr-mono">${esc(p.dst)}</td>
                  <td><span class="mdr-pill">${esc(p.proto)}</span></td>
                  <td class="mdr-num">${p.len}</td>
                  <td class="mdr-mono">${esc(p.info)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <pre id="pcap-hex" class="mdr-mono" style="margin:0;padding:10px 14px;overflow:auto;background:var(--md-sys-color-surface-container-low);border-top:1px solid var(--md-sys-color-outline-variant)">点击数据包查看 Hex / ASCII</pre>
    </div>
  `
  const hexEl = ctx.container.querySelector<HTMLElement>('#pcap-hex')!
  ctx.container.querySelector('#pcap-tbl')!.addEventListener('click', (e) => {
    const tr = (e.target as Element).closest<HTMLElement>('tr[data-i]')
    if (!tr) return
    const p = packets[Number(tr.dataset.i)]
    if (!p) return
    const lines: string[] = []
    for (let i = 0; i < Math.min(p.raw.length, 512); i += 16) {
      const ch = p.raw.subarray(i, i + 16)
      lines.push(
        `${i.toString(16).padStart(4, '0')}  ${Array.from(ch).map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ')}  ${Array.from(ch).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}`,
      )
    }
    hexEl.textContent = lines.join('\n')
  })
  ctx.setStatus(`PCAP · ${packets.length} packets`)
  return {
    destroy() {
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 5. ELF / PE (EXE/DLL) / WebAssembly Binary Inspector ────────────────────

function readCString(bytes: Uint8Array, off: number, max = 128): string {
  let end = off
  while (end < bytes.length && end - off < max && bytes[end] !== 0) end++
  return new TextDecoder().decode(bytes.subarray(off, end))
}

function renderBinary(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: string[] = []

  // ELF
  if (bytes.length >= 64 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    const is64 = bytes[4] === 2
    const le = bytes[5] === 1
    const machine = dv.getUint16(18, le)
    const shoff = is64 ? Number(dv.getBigUint64(40, le)) : dv.getUint32(32, le)
    const shentsize = dv.getUint16(is64 ? 58 : 46, le)
    const shnum = dv.getUint16(is64 ? 60 : 48, le)
    const shstrndx = dv.getUint16(is64 ? 62 : 50, le)

    const strTabOff =
      shoff > 0 && shstrndx < shnum
        ? is64
          ? Number(dv.getBigUint64(shoff + shstrndx * shentsize + 24, le))
          : dv.getUint32(shoff + shstrndx * shentsize + 16, le)
        : 0

    const sections: { name: string; type: number; addr: number; off: number; size: number }[] = []
    let symSec: (typeof sections)[0] | null = null
    let symStrSec: (typeof sections)[0] | null = null

    for (let i = 0; i < shnum; i++) {
      const o = shoff + i * shentsize
      if (o + shentsize > bytes.length) break
      const nameOff = dv.getUint32(o, le)
      const type = dv.getUint32(o + 4, le)
      const addr = is64 ? Number(dv.getBigUint64(o + 16, le)) : dv.getUint32(o + 12, le)
      const off = is64 ? Number(dv.getBigUint64(o + 24, le)) : dv.getUint32(o + 16, le)
      const size = is64 ? Number(dv.getBigUint64(o + 32, le)) : dv.getUint32(o + 20, le)
      const name = strTabOff ? readCString(bytes, strTabOff + nameOff) : `sec_${i}`
      const sec = { name, type, addr, off, size }
      sections.push(sec)
      if (name === '.symtab' || (!symSec && name === '.dynsym')) symSec = sec
      if (name === '.strtab' || (!symStrSec && name === '.dynstr')) symStrSec = sec
    }

    const symbols: { name: string; value: number; size: number }[] = []
    if (symSec && symStrSec) {
      const stride = is64 ? 24 : 16
      for (let off = symSec.off; off + stride <= symSec.off + symSec.size && symbols.length < 300; off += stride) {
        const stName = dv.getUint32(off, le)
        const val = is64 ? Number(dv.getBigUint64(off + 8, le)) : dv.getUint32(off + 4, le)
        const sz = is64 ? Number(dv.getBigUint64(off + 16, le)) : dv.getUint32(off + 8, le)
        const name = readCString(bytes, symStrSec.off + stName)
        if (name) symbols.push({ name, value: val, size: sz })
      }
    }

    out.push(`
      <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Format</div><div style="font-size:18px;font-weight:600">ELF${is64 ? '64' : '32'} ${le ? 'LE' : 'BE'}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Machine</div><div class="mdr-num" style="font-size:18px;font-weight:600">0x${machine.toString(16)}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Sections / Symbols</div><div class="mdr-num" style="font-size:18px;font-weight:600">${sections.length} / ${symbols.length}</div></div>
      </div>
      <div class="mdr-panel" style="margin-bottom:16px"><strong>Sections</strong>
        <table class="mdr-table"><thead><tr><th>Name</th><th>VAddr</th><th>Offset</th><th>Size</th></tr></thead>
        <tbody>${sections.map((s) => `<tr><td class="mdr-mono">${esc(s.name)}</td><td class="mdr-num">0x${s.addr.toString(16)}</td><td class="mdr-num">0x${s.off.toString(16)}</td><td class="mdr-num">${formatBytes(s.size)}</td></tr>`).join('')}</tbody></table>
      </div>
      ${
        symbols.length
          ? `<div class="mdr-panel"><strong>Symbols (first ${symbols.length})</strong>
               <table class="mdr-table"><thead><tr><th>Name</th><th>Address</th><th>Size</th></tr></thead>
               <tbody>${symbols.map((s) => `<tr><td class="mdr-mono">${esc(s.name)}</td><td class="mdr-num">0x${s.value.toString(16)}</td><td class="mdr-num">${s.size}</td></tr>`).join('')}</tbody></table>
             </div>`
          : ''
      }
    `)
    ctx.setStatus(`ELF${is64 ? '64' : '32'} · ${sections.length} sections · ${symbols.length} symbols`)
  }
  // PE/COFF (.exe / .dll)
  else if (bytes.length >= 0x40 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    const peOff = dv.getUint32(0x3c, true)
    const isPe = peOff + 24 < bytes.length && bytes[peOff] === 0x50 && bytes[peOff + 1] === 0x45
    if (isPe) {
      const machine = dv.getUint16(peOff + 4, true)
      const numSec = dv.getUint16(peOff + 6, true)
      const optSize = dv.getUint16(peOff + 20, true)
      const optOff = peOff + 24
      const optMagic = dv.getUint16(optOff, true)
      const isPe64 = optMagic === 0x20b
      const secStart = optOff + optSize

      const sections: { name: string; vsize: number; vaddr: number; rawSize: number; rawOff: number }[] = []
      for (let i = 0; i < numSec; i++) {
        const o = secStart + i * 40
        if (o + 40 > bytes.length) break
        sections.push({
          name: readCString(bytes, o, 8),
          vsize: dv.getUint32(o + 8, true),
          vaddr: dv.getUint32(o + 12, true),
          rawSize: dv.getUint32(o + 16, true),
          rawOff: dv.getUint32(o + 20, true),
        })
      }

      const rvaToOff = (rva: number) => {
        for (const s of sections) {
          if (rva >= s.vaddr && rva < s.vaddr + Math.max(s.vsize, s.rawSize)) {
            return s.rawOff + (rva - s.vaddr)
          }
        }
        return -1
      }

      const ddOff = optOff + (isPe64 ? 112 : 96)
      const exportRva = ddOff + 8 <= bytes.length ? dv.getUint32(ddOff, true) : 0
      const importRva = ddOff + 16 <= bytes.length ? dv.getUint32(ddOff + 8, true) : 0
      const imports: string[] = []
      if (importRva) {
        let impOff = rvaToOff(importRva)
        while (impOff >= 0 && impOff + 20 <= bytes.length && imports.length < 200) {
          const nameRva = dv.getUint32(impOff + 12, true)
          if (!nameRva) break
          const noff = rvaToOff(nameRva)
          if (noff >= 0) imports.push(readCString(bytes, noff))
          impOff += 20
        }
      }
      const exports: string[] = []
      if (exportRva) {
        const expOff = rvaToOff(exportRva)
        if (expOff >= 0 && expOff + 40 <= bytes.length) {
          const numNames = Math.min(200, dv.getUint32(expOff + 24, true))
          const namesRva = dv.getUint32(expOff + 32, true)
          const namesOff = rvaToOff(namesRva)
          if (namesOff >= 0) {
            for (let i = 0; i < numNames; i++) {
              const nrva = dv.getUint32(namesOff + i * 4, true)
              const noff = rvaToOff(nrva)
              if (noff >= 0) exports.push(readCString(bytes, noff))
            }
          }
        }
      }

      out.push(`
        <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Format</div><div style="font-size:18px;font-weight:600">${isPe64 ? 'PE32+ (x64)' : 'PE32 (x86)'}</div></div>
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Machine</div><div class="mdr-num" style="font-size:18px;font-weight:600">0x${machine.toString(16)}</div></div>
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Imports / Exports</div><div class="mdr-num" style="font-size:18px;font-weight:600">${imports.length} DLL / ${exports.length}</div></div>
        </div>
        <div class="mdr-panel" style="margin-bottom:16px"><strong>PE Sections</strong>
          <table class="mdr-table"><thead><tr><th>Name</th><th>RVA</th><th>Virtual Size</th><th>Raw Size</th></tr></thead>
          <tbody>${sections.map((s) => `<tr><td class="mdr-mono">${esc(s.name)}</td><td class="mdr-num">0x${s.vaddr.toString(16)}</td><td class="mdr-num">${formatBytes(s.vsize)}</td><td class="mdr-num">${formatBytes(s.rawSize)}</td></tr>`).join('')}</tbody></table>
        </div>
        <div class="mdr-grid mdr-grid-2">
          <div class="mdr-panel"><strong>Imported DLLs (${imports.length})</strong><div class="mdr-mono" style="margin-top:8px;font-size:12px">${imports.map(esc).join('<br/>') || '<span class="mdr-muted">None</span>'}</div></div>
          <div class="mdr-panel"><strong>Exported Symbols (${exports.length})</strong><div class="mdr-mono" style="margin-top:8px;font-size:12px;max-height:300px;overflow:auto">${exports.map(esc).join('<br/>') || '<span class="mdr-muted">None</span>'}</div></div>
        </div>
      `)
      ctx.setStatus(`PE${isPe64 ? '64' : '32'} · ${sections.length} sections · ${imports.length} DLLs`)
    }
  }
  // WebAssembly (.wasm)
  else if (bytes.length >= 8 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) {
    const SEC_NAMES = ['Custom', 'Type', 'Import', 'Function', 'Table', 'Memory', 'Global', 'Export', 'Start', 'Element', 'Code', 'Data', 'DataCount']
    const readUleb = (ref: { p: number }) => {
      let res = 0
      let shift = 0
      while (ref.p < bytes.length) {
        const b = bytes[ref.p++]
        res |= (b & 0x7f) << shift
        if ((b & 0x80) === 0) break
        shift += 7
      }
      return res >>> 0
    }
    const ref = { p: 8 }
    const sections: { name: string; size: number; detail: string }[] = []
    const exports: string[] = []
    while (ref.p < bytes.length) {
      const id = bytes[ref.p++]
      const size = readUleb(ref)
      const end = Math.min(bytes.length, ref.p + size)
      let detail = ''
      if (id === 0) {
        const nlen = readUleb(ref)
        detail = new TextDecoder().decode(bytes.subarray(ref.p, ref.p + nlen))
      } else if (id === 7) {
        const count = readUleb(ref)
        for (let i = 0; i < count && ref.p < end; i++) {
          const nlen = readUleb(ref)
          const nm = new TextDecoder().decode(bytes.subarray(ref.p, ref.p + nlen))
          ref.p += nlen
          const kind = bytes[ref.p++]
          const idx = readUleb(ref)
          exports.push(`${['func', 'table', 'mem', 'global'][kind] ?? kind} ${nm} (#${idx})`)
        }
        detail = `${count} exports`
      } else {
        detail = `${readUleb({ p: ref.p })} items`
      }
      sections.push({ name: SEC_NAMES[id] ?? `Sec(${id})`, size, detail })
      ref.p = end
    }
    out.push(`
      <div class="mdr-panel" style="margin-bottom:16px"><strong>WebAssembly Sections (${sections.length})</strong>
        <table class="mdr-table"><thead><tr><th>Section</th><th>Size</th><th>Detail</th></tr></thead>
        <tbody>${sections.map((s) => `<tr><td class="mdr-mono">${esc(s.name)}</td><td class="mdr-num">${formatBytes(s.size)}</td><td class="mdr-muted">${esc(s.detail)}</td></tr>`).join('')}</tbody></table>
      </div>
      <div class="mdr-panel"><strong>Exports (${exports.length})</strong><div class="mdr-mono" style="margin-top:8px;font-size:12px">${exports.map(esc).join('<br/>') || '<span class="mdr-muted">None</span>'}</div></div>
    `)
    ctx.setStatus(`WASM · ${sections.length} sections · ${exports.length} exports`)
  } else {
    out.push(`<div class="mdr-panel">Unrecognized binary header (${formatBytes(bytes.length)})</div>`)
  }

  ctx.container.innerHTML = `<div class="mdr-container">${out.join('')}</div>`
  return { destroy() {} }
}

// ── 6. VCD Digital Circuit Waveform Viewer ──────────────────────────────────

interface VcdSignal {
  code: string
  name: string
  width: number
  changes: [number, string][]
}

function parseVcd(src: string): { timescale: string; signals: VcdSignal[]; maxTime: number } {
  let timescale = '1ns'
  const tsMatch = /\$timescale\s+([\s\S]*?)\s+\$end/.exec(src)
  if (tsMatch) timescale = tsMatch[1].trim()

  const scope: string[] = []
  const sigMap = new Map<string, VcdSignal>()
  const lines = src.split(/\r?\n/)
  let time = 0
  let maxTime = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('$scope')) {
      const p = line.split(/\s+/)
      if (p[2]) scope.push(p[2])
    } else if (line.startsWith('$upscope')) {
      scope.pop()
    } else if (line.startsWith('$var')) {
      const p = line.split(/\s+/)
      const width = Number(p[2]) || 1
      const code = p[3]
      const name = [...scope, p[4]].join('.')
      if (code && !sigMap.has(code)) sigMap.set(code, { code, name, width, changes: [] })
    } else if (line.startsWith('#')) {
      time = Number(line.slice(1)) || 0
      if (time > maxTime) maxTime = time
    } else if (/^[01xzXZ]/.test(line) && !line.startsWith('$')) {
      const val = line[0]
      const code = line.slice(1).trim()
      sigMap.get(code)?.changes.push([time, val])
    } else if ((line.startsWith('b') || line.startsWith('B')) && line.includes(' ')) {
      const [val, code] = line.slice(1).split(/\s+/)
      sigMap.get(code)?.changes.push([time, val])
    }
  }
  return { timescale, signals: Array.from(sigMap.values()), maxTime: Math.max(1, maxTime) }
}

function renderVcd(bytes: Uint8Array, ctx: FormatContext): ViewerHandle {
  ctx.container.classList.add('full-bleed')
  const { text } = decodeTextAuto(bytes)
  const vcd = parseVcd(text)

  let zoom = 1
  let panT = 0
  let cursorT = 0

  ctx.toolbarSlot.innerHTML = `
    <span class="mdr-pill mdr-mono">${esc(vcd.timescale)}</span>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="vcd-zin">+</button>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="vcd-zout">−</button>
    <span class="mdr-num mdr-muted" id="vcd-cur" style="font-size:12px">t = 0</span>
  `

  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:crosshair'
  ctx.container.replaceChildren(canvas)
  const curLabel = ctx.toolbarSlot.querySelector<HTMLElement>('#vcd-cur')!

  const draw = () => {
    const { ctx: g, width: W, height: H } = sizeHiDpiCanvas(canvas, undefined, undefined, {
      fallbackWidth: ctx.container.clientWidth || 900,
      fallbackHeight: ctx.container.clientHeight || 500,
    })

    const cs = getComputedStyle(document.documentElement)
    const bg = cs.getPropertyValue('--md-sys-color-surface').trim() || '#131314'
    const fg = cs.getPropertyValue('--md-sys-color-on-surface').trim() || '#e3e3e3'
    const muted = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#444'
    const accent = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const ok = cs.getPropertyValue('--md-sys-color-success').trim() || '#146c2e'

    g.fillStyle = bg
    g.fillRect(0, 0, W, H)

    const LABEL_W = 190
    const ROW_H = 34
    const viewSpan = vcd.maxTime / zoom
    const toX = (t: number) => LABEL_W + ((t - panT) / viewSpan) * (W - LABEL_W - 16)

    // Ruler
    g.fillStyle = muted
    g.font = resolveCanvasFont('mono', 11)
    for (let i = 0; i <= 8; i++) {
      const t = panT + (viewSpan * i) / 8
      const x = toX(t)
      g.fillRect(x, 22, 1, H - 22)
      g.fillStyle = fg
      g.fillText(`${Math.round(t)}`, x + 3, 14)
      g.fillStyle = muted
    }

    // Signals
    vcd.signals.forEach((sig, idx) => {
      const yTop = 28 + idx * ROW_H
      if (yTop > H) return
      const yMid = yTop + ROW_H / 2
      const yHi = yTop + 6
      const yLo = yTop + ROW_H - 6

      g.fillStyle = fg
      g.font = resolveCanvasFont('mono', 12)
      g.fillText(sig.name.slice(0, 22), 10, yMid + 4)

      g.strokeStyle = sig.width === 1 ? ok : accent
      g.lineWidth = 1.6
      g.beginPath()

      const ch = sig.changes
      for (let i = 0; i < ch.length; i++) {
        const [t0, val] = ch[i]
        const t1 = i + 1 < ch.length ? ch[i + 1][0] : vcd.maxTime
        const x0 = Math.max(LABEL_W, toX(t0))
        const x1 = Math.min(W, toX(t1))
        if (x1 < LABEL_W || x0 > W) continue

        if (sig.width === 1) {
          const y = val === '1' ? yHi : yLo
          if (i === 0) g.moveTo(x0, y)
          else g.lineTo(x0, y)
          g.lineTo(x1, y)
        } else {
          g.moveTo(x0, yMid)
          g.lineTo(x0 + 4, yHi)
          g.lineTo(x1 - 4, yHi)
          g.lineTo(x1, yMid)
          g.lineTo(x1 - 4, yLo)
          g.lineTo(x0 + 4, yLo)
          g.closePath()
          if (x1 - x0 > 26) {
            const hexVal = /^[01]+$/.test(val) ? '0x' + parseInt(val, 2).toString(16).toUpperCase() : val
            g.fillStyle = fg
            g.fillText(hexVal, x0 + 6, yMid + 4)
          }
        }
      }
      g.stroke()
    })

    // Cursor line
    const cx = toX(cursorT)
    if (cx >= LABEL_W) {
      g.strokeStyle = accent
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(cx, 20)
      g.lineTo(cx, H)
      g.stroke()
    }
  }

  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect()
    const x = e.clientX - r.left
    if (x < 190) return
    const viewSpan = vcd.maxTime / zoom
    cursorT = Math.max(0, Math.min(vcd.maxTime, panT + ((x - 190) / (r.width - 206)) * viewSpan))
    curLabel.textContent = `t = ${Math.round(cursorT)}`
    draw()
  })

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        zoom = Math.max(1, Math.min(64, zoom * (e.deltaY < 0 ? 1.25 : 0.8)))
      } else {
        panT = Math.max(0, Math.min(vcd.maxTime * (1 - 1 / zoom), panT + (e.deltaX / 600) * (vcd.maxTime / zoom)))
      }
      draw()
    },
    { passive: false },
  )

  ctx.toolbarSlot.querySelector('#vcd-zin')!.addEventListener('click', () => {
    zoom = Math.min(64, zoom * 1.5)
    draw()
  })
  ctx.toolbarSlot.querySelector('#vcd-zout')!.addEventListener('click', () => {
    zoom = Math.max(1, zoom / 1.5)
    draw()
  })

  const stopVcdObs = observeHiDpiCanvas(ctx.container, draw)
  draw()
  ctx.setStatus(`VCD · ${vcd.signals.length} signals · 0..${vcd.maxTime} ${vcd.timescale}`)
  return {
    destroy() {
      stopVcdObs()
      ctx.container.classList.remove('full-bleed')
    },
  }
}

export async function renderAcademicCs(ctx: FormatContext): Promise<ViewerHandle> {
  const bytes = await ctx.file.readAll()
  switch (ctx.format) {
    case 'djvu':
      return renderDjvu(bytes, ctx)
    case 'tex':
      return renderTex(bytes, ctx)
    case 'bib':
      return renderBib(bytes, ctx)
    case 'pcap':
    case 'har':
      return renderPcapOrHar(bytes, ctx)
    case 'binary':
      return renderBinary(bytes, ctx)
    case 'vcd':
      return renderVcd(bytes, ctx)
    default:
      return renderBinary(bytes, ctx)
  }
}
