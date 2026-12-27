import { marked } from 'marked'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import hljs from 'highlight.js'
import mermaid from 'mermaid'
import { instance as vizInstance } from '@viz-js/viz'
import initSqlJs from 'sql.js'
import { mdrBridge } from '@shared/index'
import { decodeTextAuto } from '../file-source'
import type { FormatContext, ReaderLocation, ReaderTocItem, ViewerHandle } from '../types'

let mermaidSeq = 0

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const BLOCKED_HTML_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'meta',
  'style',
  'form',
  'input',
  'textarea',
  'button',
  'select',
  'option',
  'optgroup',
  'fieldset',
  'noscript',
  'noembed',
  'noframes',
  'template',
  'frame',
  'frameset',
  'portal',
  'title',
  'head',
  'html',
  'body',
  'xmp',
  'plaintext',
  'marquee',
  'bgsound',
  'isindex',
  'keygen',
  'dialog',
  'audio',
  'video',
  'source',
  'track',
  'foreignobject',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
  'feimage',
  'handler',
  'listener',
  'maction',
  'annotation-xml',
  'mglyph',
])

const SAFE_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'line',
  'rect',
  'circle',
  'ellipse',
  'polygon',
  'polyline',
  'text',
  'tspan',
  'defs',
  'clippath',
  'mask',
  'marker',
  'lineargradient',
  'radialgradient',
  'stop',
  'pattern',
  'symbol',
  'use',
  'desc',
])

const SAFE_MATHML_TAGS = new Set([
  'math',
  'semantics',
  'mrow',
  'mi',
  'mn',
  'mo',
  'mtext',
  'mspace',
  'ms',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'merror',
  'mpadded',
  'mphantom',
  'mfenced',
  'menclose',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mmultiscripts',
  'mprescripts',
  'none',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
  'annotation',
])

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'data', 'codebase', 'cite', 'longdesc'])
const BLOCKED_ATTRS = new Set([
  'srcdoc',
  'srcset',
  'formaction',
  'action',
  'background',
  'dynsrc',
  'lowsrc',
  'ping',
  'poster',
  'autofocus',
  'contenteditable',
])
const SAFE_DATA_IMG_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);/i
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|livescript|mocha):|^data:text\/html/i
const SAFE_LINK_SCHEME_RE = /^(?:https?|mailto|tel|mdr):/i
const SAFE_IMG_SCHEME_RE = /^(?:https?|blob|mdr):/i
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i

function isUnsafeUrl(tag: string, attrName: string, rawVal: string): boolean {
  const norm = rawVal.replace(/[\u0000-\u0020\u007f]+/g, '')
  if (!norm) return false
  if (DANGEROUS_SCHEME_RE.test(norm)) return true
  if (tag === 'use') return !norm.startsWith('#')
  if (!HAS_SCHEME_RE.test(norm)) return false
  if (attrName === 'src' && tag === 'img') {
    return !(SAFE_IMG_SCHEME_RE.test(norm) || SAFE_DATA_IMG_RE.test(norm))
  }
  if (attrName === 'href' || attrName === 'xlink:href') {
    return !SAFE_LINK_SCHEME_RE.test(norm)
  }
  return !SAFE_IMG_SCHEME_RE.test(norm)
}

function isUnsafeStyle(rawStyle: string): boolean {
  const stripped = rawStyle
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, '$1')
  return /(?:expression\s*\(|url\s*\(|@import|behavior\s*:|-moz-binding|javascript\s*:)/i.test(stripped)
}

function sanitizeMarkdownHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.parentNode?.removeChild(child)
        continue
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const el = child as Element
      const tag = el.tagName.toLowerCase()
      if (BLOCKED_HTML_TAGS.has(tag)) {
        el.remove()
        continue
      }
      if (el.namespaceURI === 'http://www.w3.org/2000/svg' && !SAFE_SVG_TAGS.has(tag)) {
        el.remove()
        continue
      }
      if (el.namespaceURI === 'http://www.w3.org/1998/Math/MathML' && !SAFE_MATHML_TAGS.has(tag)) {
        el.remove()
        continue
      }
      if (tag === 'use') {
        const ref =
          el.getAttribute('href') ??
          el.getAttribute('xlink:href') ??
          el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
          ''
        if (!ref.trim().startsWith('#')) {
          el.remove()
          continue
        }
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase()
        const local = attr.localName.toLowerCase()
        if (name.startsWith('on') || BLOCKED_ATTRS.has(name)) {
          el.removeAttribute(attr.name)
          continue
        }
        if ((URL_ATTRS.has(name) || local === 'href') && isUnsafeUrl(tag, name, attr.value)) {
          el.removeAttribute(attr.name)
          continue
        }
        if (name === 'style' && isUnsafeStyle(attr.value)) {
          el.removeAttribute(attr.name)
        }
      }
      if (tag === 'a' && el.getAttribute('target') === '_blank') {
        el.setAttribute('rel', 'noopener noreferrer')
      }
      walk(el)
    }
  }
  walk(doc.body)
  return doc.body.innerHTML
}

function renderLatexInMarkdown(md: string): string {
  // Preserve fenced code blocks and inline code before math substitution
  const holds: string[] = []
  const stash = (s: string) => {
    const id = holds.push(s) - 1
    return `\u0000CODE${id}\u0000`
  }

  let out = md.replace(/```[\s\S]*?```/g, stash).replace(/`[^`\n]+`/g, stash)

  // Block math $$...$$
  out = out.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    try {
      return `\n<div class="mdr-math-block">${katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false })}</div>\n`
    } catch {
      return `<code>${escapeHtml(expr)}</code>`
    }
  })

  // Inline math $...$
  out = out.replace(/(?<!\\)\$([^\n$]+?)\$/g, (_m, expr: string) => {
    try {
      return katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false })
    } catch {
      return `<code>${escapeHtml(expr)}</code>`
    }
  })

  return out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => holds[Number(i)])
}

function ansiToHtml(input: string): string {
  const colors: Record<string, string> = {
    '31': '#e05252',
    '32': '#2f9e44',
    '33': '#d97706',
    '34': '#2563eb',
    '35': '#9333ea',
    '36': '#0891b2',
    '90': '#71717a',
  }
  let open = false
  const escaped = escapeHtml(input)
  const html = escaped.replace(/\x1b\[([0-9;]*)m/g, (_m, codes: string) => {
    const parts = codes.split(';')
    if (!codes || parts.includes('0')) {
      const close = open ? '</span>' : ''
      open = false
      return close
    }
    const fg = parts.find((p) => p in colors)
    const bold = parts.includes('1')
    const close = open ? '</span>' : ''
    open = true
    return `${close}<span style="${fg ? `color:${colors[fg]};` : ''}${bold ? 'font-weight:600;' : ''}">`
  })
  return open ? `${html}</span>` : html
}

async function runCodeSnippet(lang: string, code: string): Promise<string> {
  const l = lang.toLowerCase()
  if (l === 'js' || l === 'javascript' || l === 'ts' || l === 'typescript') {
    const logs: string[] = []
    const mockConsole = {
      log: (...args: unknown[]) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a))).join(' ')),
      error: (...args: unknown[]) => logs.push('ERR: ' + args.map(String).join(' ')),
      warn: (...args: unknown[]) => logs.push('WARN: ' + args.map(String).join(' ')),
    }
    try {
      const fn = new Function('console', code)
      const ret = fn(mockConsole)
      if (ret !== undefined) logs.push(typeof ret === 'object' ? JSON.stringify(ret, null, 2) : String(ret))
      return logs.join('\n') || '(ok)'
    } catch (err) {
      return String(err)
    }
  }

  if (l === 'sql' || l === 'sqlite') {
    const SQL = await initSqlJs({ locateFile: () => '/assets/wasm/sql-wasm.wasm' })
    const db = new SQL.Database()
    try {
      const results = db.exec(code)
      if (!results.length) return '(query executed, 0 rows)'
      return results
        .map((r) => [r.columns.join(' | '), r.columns.map(() => '---').join(' | '), ...r.values.map((row) => row.join(' | '))].join('\n'))
        .join('\n\n')
    } finally {
      db.close()
    }
  }

  // Native compiler runner via Chromium host on explicit user click
  const res = await mdrBridge.fs.runCode({ language: l || 'python', code })
  return [res.stdout, res.stderr].filter(Boolean).join('\n') || `(exit ${res.exitCode}, ${res.durationMs}ms)`
}

async function enhanceRenderedDoc(root: HTMLElement, ctx: FormatContext) {
  const isDark = document.documentElement.dataset.theme === 'dark'
  mermaid.initialize({ startOnLoad: false, theme: isDark ? 'dark' : 'neutral', securityLevel: 'strict' })

  const codeBlocks = Array.from(root.querySelectorAll<HTMLElement>('pre > code'))
  for (const codeEl of codeBlocks) {
    const pre = codeEl.parentElement!
    const rawCode = codeEl.textContent ?? ''
    const langMatch = /language-([\w+-]+)/.exec(codeEl.className)
    const lang = langMatch ? langMatch[1].toLowerCase() : ''

    if (lang === 'mermaid') {
      const box = document.createElement('div')
      box.style.cssText = 'margin:16px 0;padding:12px;border-radius:12px;background:var(--md-sys-color-surface-container-low);overflow:auto;text-align:center'
      try {
        const { svg } = await mermaid.render(`mdr-mmd-${++mermaidSeq}`, rawCode)
        box.innerHTML = svg
      } catch (err) {
        box.innerHTML = `<pre class="mdr-mono">${escapeHtml(String(err))}</pre>`
      }
      pre.replaceWith(box)
      continue
    }

    if (lang === 'dot' || lang === 'graphviz') {
      const box = document.createElement('div')
      box.style.cssText = 'margin:16px 0;padding:12px;border-radius:12px;background:var(--md-sys-color-surface-container-low);overflow:auto;text-align:center'
      try {
        const viz = await vizInstance()
        box.appendChild(viz.renderSVGElement(rawCode))
      } catch (err) {
        box.innerHTML = `<pre class="mdr-mono">${escapeHtml(String(err))}</pre>`
      }
      pre.replaceWith(box)
      continue
    }

    if (lang && hljs.getLanguage(lang)) {
      codeEl.innerHTML = hljs.highlight(rawCode, { language: lang }).value
    } else if (rawCode.trim()) {
      codeEl.innerHTML = hljs.highlightAuto(rawCode).value
    }

    const runnable = ['js', 'javascript', 'ts', 'typescript', 'sql', 'sqlite', 'python', 'py', 'c', 'cpp', 'c++', 'rust', 'rs'].includes(lang)
    const head = document.createElement('div')
    head.className = 'rdr-code-head'
    head.innerHTML = `
      <span class="mdr-mono" style="font-size:11px">${lang || 'text'}</span>
      <div class="mdr-row" style="gap:4px">
        ${runnable ? `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-run style="height:22px;padding:0 8px">运行</button>` : ''}
        <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-copy style="height:22px;padding:0 8px">复制</button>
      </div>
    `
    pre.before(head)

    head.querySelector('[data-copy]')?.addEventListener('click', () => {
      void mdrBridge.fs.copyText(rawCode)
      ctx.showToast('已复制代码')
    })

    head.querySelector('[data-run]')?.addEventListener('click', async () => {
      let out = pre.nextElementSibling?.classList.contains('rdr-code-out')
        ? (pre.nextElementSibling as HTMLElement)
        : null
      if (!out) {
        out = document.createElement('div')
        out.className = 'rdr-code-out'
        pre.after(out)
      }
      out.textContent = 'Running…'
      out.textContent = await runCodeSnippet(lang, rawCode)
    })
  }
}

export async function renderMarkdown(ctx: FormatContext): Promise<ViewerHandle> {
  const rawBytes = await ctx.file.readAll()
  const { text } = decodeTextAuto(rawBytes)

  const doc = document.createElement('article')
  doc.className = 'rdr-doc mdr-prose'
  const prepared = renderLatexInMarkdown(text)
  const rawHtml = await marked.parse(prepared, { gfm: true, breaks: false })
  doc.innerHTML = sanitizeMarkdownHtml(rawHtml)
  ctx.container.replaceChildren(doc)

  const applyTypography = (t = ctx.typography) => {
    doc.style.fontSize = `${t.fontSize}px`
    doc.style.lineHeight = String(t.lineHeight)
    doc.style.maxWidth = t.width === 'narrow' ? '660px' : t.width === 'wide' ? '1080px' : '820px'
  }
  applyTypography(ctx.typography)

  // Extract heading TOC (attach data-toc-id so early clicks resolve immediately even during Mermaid render)
  const toc: ReaderTocItem[] = []
  doc.querySelectorAll<HTMLElement>('h1, h2, h3, h4').forEach((h, i) => {
    const id = h.id || `md-h-${i}`
    h.id = id
    h.dataset.tocId = id
    h.style.scrollMarginTop = '16px'
    toc.push({ id, label: h.textContent?.trim() || `Section ${i + 1}`, depth: Number(h.tagName[1]) - 1 })
  })
  ctx.setToc(toc)
  ctx.setStatus(`Markdown · ${text.length.toLocaleString()} 字 · ${toc.length} 节`)

  await enhanceRenderedDoc(doc, ctx)

  const bookKey = ctx.file.path || ctx.file.remoteUrl || ctx.file.name
  const bookTitle = ctx.file.name.replace(/\.(?:md|mdx|markdown)$/i, '') || ctx.file.name
  const upsertShelf = (fraction: number) => {
    void mdrBridge.db.books.upsert({
      path: bookKey,
      title: bookTitle,
      author: '',
      format: 'md',
      fraction: Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0)),
      lastRead: Date.now(),
    })
  }

  let restoredByHost = false
  const shelf = await mdrBridge.db.books.list().catch(() => [])
  const existing = shelf.find((b) => b.path === bookKey)
  upsertShelf(existing?.fraction ?? 0)
  if (existing?.fraction && existing.fraction > 0) {
    requestAnimationFrame(() => {
      if (restoredByHost) return
      const max = Math.max(0, ctx.container.scrollHeight - ctx.container.clientHeight)
      if (max > 0) ctx.container.scrollTop = existing.fraction * max
    })
  }

  let saveTimer: number | undefined
  const onScroll = () => {
    const max = Math.max(1, ctx.container.scrollHeight - ctx.container.clientHeight)
    const frac = Math.min(1, Math.max(0, ctx.container.scrollTop / max))
    ctx.onLocation({ fraction: frac, scrollTop: ctx.container.scrollTop })
    clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => upsertShelf(frac), 500)
  }
  ctx.container.addEventListener('scroll', onScroll, { passive: true })

  return {
    applyTypography,
    getLocation: (): ReaderLocation => ({
      fraction: ctx.container.scrollTop / Math.max(1, ctx.container.scrollHeight - ctx.container.clientHeight),
      scrollTop: ctx.container.scrollTop,
    }),
    restoreLocation: (loc: ReaderLocation) => {
      restoredByHost = true
      if (loc.scrollTop != null) {
        ctx.container.scrollTop = loc.scrollTop
      } else if (loc.fraction != null) {
        const max = Math.max(0, ctx.container.scrollHeight - ctx.container.clientHeight)
        ctx.container.scrollTop = loc.fraction * max
      }
    },
    navigateToc: (item: ReaderTocItem) => {
      const target =
        doc.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(item.id)}"]`) ??
        doc.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`)
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    },
    getTextRoot: () => doc,
    destroy() {
      clearTimeout(saveTimer)
      ctx.container.removeEventListener('scroll', onScroll)
    },
  }
}

interface NbCell {
  cell_type: 'markdown' | 'code' | 'raw'
  source: string | string[]
  execution_count?: number | null
  outputs?: {
    output_type: string
    text?: string | string[]
    data?: Record<string, string | string[]>
    ename?: string
    evalue?: string
    traceback?: string[]
  }[]
}

const joinSrc = (s?: string | string[]) => (Array.isArray(s) ? s.join('') : s ?? '')

export async function renderIpynb(ctx: FormatContext): Promise<ViewerHandle> {
  const { text } = decodeTextAuto(await ctx.file.readAll())
  const nb = JSON.parse(text) as { cells?: NbCell[]; metadata?: { kernelspec?: { language?: string; display_name?: string } } }
  const lang = nb.metadata?.kernelspec?.language || 'python'
  const cells = nb.cells ?? []

  const root = document.createElement('article')
  root.className = 'rdr-doc'
  ctx.container.replaceChildren(root)

  const toc: ReaderTocItem[] = []
  let hIdx = 0

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]
    const src = joinSrc(cell.source)
    const block = document.createElement('section')
    block.style.marginBottom = '16px'

    if (cell.cell_type === 'markdown') {
      block.className = 'mdr-prose'
      block.innerHTML = sanitizeMarkdownHtml(await marked.parse(renderLatexInMarkdown(src), { gfm: true }))
      block.querySelectorAll<HTMLElement>('h1, h2, h3').forEach((h) => {
        h.id = `nb-h-${hIdx++}`
        h.dataset.tocId = h.id
        toc.push({ id: h.id, label: h.textContent?.trim() || '', depth: Number(h.tagName[1]) - 1 })
      })
    } else if (cell.cell_type === 'code') {
      const count = cell.execution_count != null ? `[${cell.execution_count}]` : '[ ]'
      const highlighted = hljs.getLanguage(lang)
        ? hljs.highlight(src, { language: lang }).value
        : escapeHtml(src)
      block.innerHTML = `
        <div class="rdr-code-head">
          <span class="mdr-mono">In ${count} · ${escapeHtml(lang)}</span>
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-run style="height:22px;padding:0 8px">运行</button>
        </div>
        <pre><code class="language-${escapeHtml(lang)}">${highlighted}</code></pre>
      `
      const outBox = document.createElement('div')
      for (const out of cell.outputs ?? []) {
        const item = document.createElement('div')
        item.className = 'rdr-code-out'
        if (out.output_type === 'stream') {
          item.innerHTML = ansiToHtml(joinSrc(out.text))
        } else if (out.output_type === 'error') {
          item.style.borderColor = 'var(--md-sys-color-error)'
          item.innerHTML = ansiToHtml((out.traceback ?? [`${out.ename}: ${out.evalue}`]).join('\n'))
        } else if (out.data) {
          if (out.data['image/png']) {
            const img = document.createElement('img')
            img.src = `data:image/png;base64,${joinSrc(out.data['image/png']).replace(/\s+/g, '')}`
            img.style.maxWidth = '100%'
            item.replaceChildren(img)
          } else if (out.data['image/svg+xml']) {
            item.innerHTML = sanitizeMarkdownHtml(joinSrc(out.data['image/svg+xml']))
          } else if (out.data['text/html']) {
            item.innerHTML = sanitizeMarkdownHtml(joinSrc(out.data['text/html']))
          } else if (out.data['text/latex']) {
            const texRaw = joinSrc(out.data['text/latex']).replace(/^\$\$|\$\$$/g, '')
            try {
              item.innerHTML = sanitizeMarkdownHtml(
                katex.renderToString(texRaw, {
                  displayMode: true,
                  throwOnError: false,
                }),
              )
            } catch {
              item.innerHTML = `<code>${escapeHtml(texRaw)}</code>`
            }
          } else {
            item.innerHTML = ansiToHtml(joinSrc(out.data['text/plain']))
          }
        }
        outBox.appendChild(item)
      }
      if (outBox.childElementCount) block.appendChild(outBox)

      block.querySelector('[data-run]')?.addEventListener('click', async () => {
        const live = document.createElement('div')
        live.className = 'rdr-code-out'
        live.textContent = 'Running…'
        block.appendChild(live)
        live.textContent = await runCodeSnippet(lang, src)
      })
    } else {
      block.innerHTML = `<pre class="mdr-mono">${escapeHtml(src)}</pre>`
    }

    root.appendChild(block)
  }

  const applyNbTypography = (t = ctx.typography) => {
    root.style.fontSize = `${t.fontSize}px`
    root.style.lineHeight = String(t.lineHeight)
    root.style.maxWidth = t.width === 'narrow' ? '660px' : t.width === 'wide' ? '1080px' : '820px'
  }
  applyNbTypography(ctx.typography)

  ctx.setToc(toc)
  ctx.setStatus(`Notebook · ${cells.length} cells · ${nb.metadata?.kernelspec?.display_name ?? lang}`)

  return {
    applyTypography: applyNbTypography,
    getLocation: (): ReaderLocation => ({
      fraction: ctx.container.scrollTop / Math.max(1, ctx.container.scrollHeight - ctx.container.clientHeight),
      scrollTop: ctx.container.scrollTop,
    }),
    restoreLocation: (loc) => {
      if (loc.scrollTop != null) ctx.container.scrollTop = loc.scrollTop
    },
    navigateToc: (item) => {
      const target =
        root.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(item.id)}"]`) ??
        root.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`)
      target?.scrollIntoView({ behavior: 'smooth' })
    },
    getTextRoot: () => root,
    destroy() {},
  }
}
