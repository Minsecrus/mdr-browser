import 'katex/dist/katex.min.css'
import './style.css'
import { Marked } from 'marked'
import katex from 'katex'
import hljs from 'highlight.js'
import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  mountCodeEditor,
  normalizeEditorLang,
  showToast,
  type MdrEditorLang,
} from '@shared/index'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

type PadMode = 'split' | 'edit' | 'preview' | 'code'

interface PadNote {
  id: string
  title: string
  content: string
  mode: PadMode
  codeLang: string
  images: Record<string, string>
  updatedAt: number
}

const LS_KEY = 'mdr_pad_notes_v1'
const PREF_KEY = 'pad.notes.v1'

const DEFAULT_CONTENT = ''

const md = new Marked({ gfm: true, breaks: true })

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

function renderMathAndMarkdown(raw: string, images: Record<string, string>): string {
  // Replace compact local screenshot references `mdr-img:id` with real data URLs
  let src = raw.replace(/mdr-img:([a-zA-Z0-9_-]+)/g, (_, id: string) => images[id] ?? '')

  // Protect block & inline KaTeX formulas from Marked emphasis/escaping
  const slots: string[] = []
  const stash = (tex: string, displayMode: boolean) => {
    const idx = slots.length
    try {
      slots.push(katex.renderToString(tex.trim(), { displayMode, throwOnError: false }))
    } catch {
      slots.push(`<code>${escapeHtml(tex)}</code>`)
    }
    return `@@MDR_MATH_${idx}@@`
  }

  // Avoid touching fenced code blocks when extracting math
  const codeSlots: string[] = []
  src = src.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeSlots.length
    codeSlots.push(block)
    return `@@MDR_CODE_${idx}@@`
  })

  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => stash(tex, true))
  src = src.replace(/(?<!\\)\$([^\n$]+?)\$/g, (_, tex: string) => stash(tex, false))

  src = src.replace(/@@MDR_CODE_(\d+)@@/g, (_, n: string) => codeSlots[Number(n)] ?? '')

  let html = md.parse(src) as string
  html = html.replace(/@@MDR_MATH_(\d+)@@/g, (_, n: string) => slots[Number(n)] ?? '')
  return sanitizeMarkdownHtml(html)
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const ICON_COPY = iconSvg('copy', 17)
const ICON_DOWNLOAD = iconSvg('download', 17)
const ICON_PLUS = iconSvg('plus', 17)

async function main() {
  await bootMdrPage('pad')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'

  app.appendChild(
    createTopbar({
      pageId: 'pad',
      rightHtml: `
        <button class="mdr-icon-btn" id="pad-copy" title="${L('复制 Markdown', 'Copy Markdown')}" aria-label="${L('复制 Markdown', 'Copy Markdown')}">${ICON_COPY}</button>
        <button class="mdr-icon-btn" id="pad-export" title="${L('导出 .md', 'Export .md')}" aria-label="${L('导出 .md', 'Export .md')}">${ICON_DOWNLOAD}</button>
      `,
    }),
  )

  const shell = document.createElement('div')
  shell.className = 'pad-shell'
  shell.innerHTML = `
    <div class="pad-tabbar">
      <div class="pad-tabs" id="pad-tabs"></div>
      <div class="mdr-row">
        <select class="mdr-select" id="pad-lang" style="height:28px;font-size:12px" aria-label="${L('编辑器语言', 'Editor language')}">
          <option value="markdown">Markdown</option>
          <option value="javascript">JavaScript</option>
          <option value="typescript">TypeScript</option>
          <option value="python">Python</option>
          <option value="cpp">C / C++</option>
          <option value="rust">Rust</option>
          <option value="java">Java</option>
          <option value="sql">SQL</option>
          <option value="json">JSON</option>
          <option value="yaml">YAML</option>
          <option value="toml">TOML</option>
          <option value="css">CSS</option>
          <option value="html">HTML</option>
          <option value="text">Plain Text</option>
        </select>
        <div class="mdr-segmented" id="pad-modes">
          <button data-m="split">${L('分栏', 'Split')}</button>
          <button data-m="edit">${L('编辑', 'Edit')}</button>
          <button data-m="preview">${L('预览', 'Preview')}</button>
          <button data-m="code">${L('代码', 'Code')}</button>
        </div>
      </div>
    </div>
    <div class="pad-workspace" id="pad-ws">
      <div class="pad-editor-pane">
        <div id="pad-editor-mount" style="flex:1;min-height:0;display:flex;flex-direction:column"></div>
      </div>
      <article class="pad-preview mdr-prose" id="pad-prev"></article>
    </div>
  `
  app.appendChild(shell)

  // Load persisted notes (instant localStorage first, then sync with mdrBridge.db.preferences)
  const makeNote = (idx: number, content = ''): PadNote => ({
    id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: `${L('草稿', 'Note')} ${idx}`,
    content,
    mode: 'split',
    codeLang: 'typescript',
    images: {},
    updatedAt: Date.now(),
  })

  let notes: PadNote[] = []
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) notes = JSON.parse(raw) as PadNote[]
  } catch {
    notes = []
  }

  if (!notes.length) {
    const fromDb = await mdrBridge.db.preferences.get<PadNote[]>(PREF_KEY, [])
    if (Array.isArray(fromDb) && fromDb.length) notes = fromDb
  }
  if (!notes.length) notes = [makeNote(1, DEFAULT_CONTENT)]

  const ACTIVE_ID_KEY = 'mdr.pad.activeId'
  let savedActiveId = ''
  try {
    savedActiveId = localStorage.getItem(ACTIVE_ID_KEY) || ''
  } catch {
    // ignore
  }
  let activeId = notes.some((n) => n.id === savedActiveId) ? savedActiveId : notes[0].id
  let dbSaveTimer = 0
  const saveActiveId = () => {
    try {
      localStorage.setItem(ACTIVE_ID_KEY, activeId)
    } catch {
      // ignore
    }
  }

  const tabsEl = document.getElementById('pad-tabs')!
  const wsEl = document.getElementById('pad-ws')!
  const editorMount = document.getElementById('pad-editor-mount')!
  const prevEl = document.getElementById('pad-prev')!
  const langEl = document.getElementById('pad-lang') as HTMLSelectElement

  const activeNote = () => notes.find((n) => n.id === activeId) ?? notes[0]

  const resolveActiveEditorLang = (note: PadNote): MdrEditorLang =>
    note.mode === 'code' ? normalizeEditorLang(note.codeLang) : 'markdown'

  const persist = () => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(notes))
    } catch {
      // Quota guard
    }
    window.clearTimeout(dbSaveTimer)
    dbSaveTimer = window.setTimeout(() => {
      void mdrBridge.db.preferences.set(PREF_KEY, notes)
    }, 500)
  }

  const renderPreview = () => {
    const note = activeNote()
    if (note.mode === 'code') {
      const hljsLang = note.codeLang === 'text' ? 'plaintext' : note.codeLang === 'toml' ? 'ini' : note.codeLang
      try {
        const res = hljs.highlight(note.content, { language: hljsLang, ignoreIllegals: true })
        prevEl.innerHTML = `<pre><code class="hljs">${res.value}</code></pre>`
      } catch {
        prevEl.innerHTML = `<pre><code>${escapeHtml(note.content)}</code></pre>`
      }
    } else {
      prevEl.innerHTML = renderMathAndMarkdown(note.content, note.images)
      prevEl.querySelectorAll<HTMLElement>('pre code').forEach((el) => {
        try {
          hljs.highlightElement(el)
        } catch {
          // Ignore unknown language
        }
      })
    }
  }

  const renderTabs = () => {
    tabsEl.innerHTML =
      notes
        .map(
          (n) => `<button class="pad-tab ${n.id === activeId ? 'active' : ''}" data-nid="${n.id}" title="${L('双击重命名', 'Double-click to rename')}">
            <span>${escapeHtml(n.title)}</span>
            ${notes.length > 1 ? `<span class="pad-tab-x" data-close="${n.id}">×</span>` : ''}
          </button>`,
        )
        .join('') + `<button class="mdr-icon-btn" id="pad-add" style="width:28px;height:28px" title="${L('新建草稿', 'New note')}" aria-label="${L('新建草稿', 'New note')}">${ICON_PLUS}</button>`

    tabsEl.querySelectorAll<HTMLElement>('[data-nid]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const closeId = (e.target as HTMLElement).dataset.close
        if (closeId) {
          e.stopPropagation()
          notes = notes.filter((x) => x.id !== closeId)
          if (activeId === closeId) activeId = notes[0].id
          saveActiveId()
          persist()
          loadActive()
          return
        }
        activeId = btn.dataset.nid!
        saveActiveId()
        loadActive()
      })
      btn.addEventListener('dblclick', () => {
        const note = notes.find((x) => x.id === btn.dataset.nid)
        if (!note) return
        const nextTitle = window.prompt(L('重命名草稿', 'Rename note'), note.title)?.trim()
        if (nextTitle) {
          note.title = nextTitle
          persist()
          renderTabs()
        }
      })
    })

    document.getElementById('pad-add')?.addEventListener('click', () => {
      const n = makeNote(notes.length + 1, '')
      notes.push(n)
      activeId = n.id
      saveActiveId()
      persist()
      loadActive()
      editor.focus()
    })
  }

  const editor = mountCodeEditor(editorMount, {
    id: 'pad-ta',
    value: activeNote().content,
    language: resolveActiveEditorLang(activeNote()),
    height: 'calc(100vh - 100px)',
    borderless: true,
    lineWrapping: true,
    placeholder: L('开始输入…', 'Start typing…'),
    onChange: (val) => {
      const note = activeNote()
      note.content = val
      note.updatedAt = Date.now()
      persist()
      renderPreview()
    },
    domEventHandlers: {
      // Direct Ctrl+V clipboard screenshot paste!
      paste: (event, view) => {
        const e = event as ClipboardEvent
        const items = e.clipboardData?.items
        if (!items) return false
        for (const item of items) {
          if (item.type.startsWith('image/')) {
            e.preventDefault()
            const file = item.getAsFile()
            if (!file) continue
            const reader = new FileReader()
            reader.onload = () => {
              const dataUrl = String(reader.result ?? '')
              if (!dataUrl) return
              const note = activeNote()
              const imgId = `img_${Date.now().toString(36)}`
              note.images[imgId] = dataUrl
              const snippet = `\n![screenshot](mdr-img:${imgId})\n`
              view.dispatch(view.state.replaceSelection(snippet))
              showToast(L('已粘贴截图', 'Screenshot pasted'))
            }
            reader.readAsDataURL(file)
            return true
          }
        }
        return false
      },
    },
  })

  const applyModeUi = () => {
    const note = activeNote()
    wsEl.className = `pad-workspace mode-${note.mode === 'code' ? 'split' : note.mode}`
    const activeLang = resolveActiveEditorLang(note)
    langEl.value = activeLang
    langEl.style.display = note.mode === 'code' ? '' : 'none'
    editor.setLanguage(activeLang)
    if (note.mode !== 'preview') editor.view.requestMeasure()
    document.querySelectorAll<HTMLButtonElement>('#pad-modes button').forEach((b) => {
      b.classList.toggle('active', b.dataset.m === note.mode)
    })
  }

  const loadActive = () => {
    const note = activeNote()
    editor.setValue(note.content)
    renderTabs()
    applyModeUi()
    renderPreview()
  }

  document.querySelectorAll<HTMLButtonElement>('#pad-modes button').forEach((b) => {
    b.addEventListener('click', () => {
      const note = activeNote()
      note.mode = b.dataset.m as PadMode
      persist()
      applyModeUi()
      renderPreview()
    })
  })

  langEl.addEventListener('change', () => {
    const note = activeNote()
    const chosen = langEl.value as MdrEditorLang
    if (chosen === 'markdown') {
      if (note.mode === 'code') note.mode = 'split'
    } else {
      note.codeLang = chosen
      if (note.mode !== 'code') note.mode = 'code'
    }
    persist()
    applyModeUi()
    renderPreview()
  })

  const buildExportMarkdown = () => {
    const note = activeNote()
    return note.content.replace(/mdr-img:([a-zA-Z0-9_-]+)/g, (_, id: string) => note.images[id] ?? '')
  }

  document.getElementById('pad-copy')?.addEventListener('click', () => {
    void mdrBridge.fs.copyText(buildExportMarkdown())
    showToast(L('已复制 Markdown', 'Copied Markdown'))
  })

  document.getElementById('pad-export')?.addEventListener('click', () => {
    const note = activeNote()
    const mdText = buildExportMarkdown()
    const blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${note.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'scratchpad'}.md`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast(L('已导出 .md', 'Exported .md'))
  })

  loadActive()
}

void main()
