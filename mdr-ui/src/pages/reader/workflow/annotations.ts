import { iconSvg, mdrBridge, type AnnotationRecord } from '@shared/index'
import type { ReaderFormat } from '../types'

const COLORS: { id: AnnotationRecord['color']; hex: string }[] = [
  { id: 'yellow', hex: '#facc15' },
  { id: 'green', hex: '#4ade80' },
  { id: 'blue', hex: '#60a5fa' },
  { id: 'pink', hex: '#f472b6' },
  { id: 'purple', hex: '#c084fc' },
]

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function mapFormat(fmt: ReaderFormat): AnnotationRecord['format'] {
  if (fmt === 'epub' || fmt === 'mobi') return 'epub'
  if (fmt === 'pdf') return 'pdf'
  if (fmt === 'markdown' || fmt === 'ipynb' || fmt === 'tex') return 'markdown'
  if (fmt === 'txt') return 'txt'
  return 'web'
}

export interface AnnotationsController {
  setDocument(opts: {
    docHash: string
    docUrl: string
    docTitle: string
    format: ReaderFormat
    getTextRoot: () => HTMLElement | Document | null
  }): Promise<void>
  renderList(host: HTMLElement): Promise<void>
  destroy(): void
}

export function createAnnotationsController(hooks: {
  onTranslate: (text: string) => void
  onPinText: (text: string) => void
  onSendLab: (text: string) => void
  onChanged: () => void
  toast: (msg: string) => void
}): AnnotationsController {
  let docHash = ''
  let docUrl = ''
  let docTitle = ''
  let format: ReaderFormat = 'markdown'
  let getTextRoot: () => HTMLElement | Document | null = () => null
  let currentList: AnnotationRecord[] = []

  const miniBar = document.createElement('div')
  miniBar.className = 'rdr-mini-bar'
  miniBar.hidden = true
  miniBar.innerHTML = `
    ${COLORS.map((c) => `<button data-hl="${c.id}" title="高亮"><span class="rdr-swatch-dot" style="background:${c.hex}"></span></button>`).join('')}
    <button data-act="note">笔记</button>
    <button data-act="translate">翻译</button>
    <button data-act="clip">剪报</button>
    <button data-act="lab">沙盒</button>
    <button data-act="pin">图钉</button>
  `
  document.body.appendChild(miniBar)

  let lastRange: Range | null = null
  let lastQuote = ''

  const hideMini = () => {
    miniBar.hidden = true
  }

  const makeMark = (ownerDoc: Document, color: AnnotationRecord['color'], id: string): HTMLElement => {
    const mark = ownerDoc.createElement('mark')
    mark.className = `rdr-hl rdr-hl-${color} mdr-hl-${color}`
    mark.dataset.annId = id
    return mark
  }

  const wrapTextSlice = (node: Text, start: number, end: number, color: AnnotationRecord['color'], id: string) => {
    const text = node.nodeValue ?? ''
    const s = Math.max(0, Math.min(start, text.length))
    const e = Math.max(s, Math.min(end, text.length))
    if (s >= e || !node.parentNode) return
    const ownerDoc = node.ownerDocument ?? document
    const range = ownerDoc.createRange()
    range.setStart(node, s)
    range.setEnd(node, e)
    range.surroundContents(makeMark(ownerDoc, color, id))
  }

  const wrapRange = (range: Range, color: AnnotationRecord['color'], id: string) => {
    const ownerDoc = range.startContainer.ownerDocument ?? document
    try {
      range.surroundContents(makeMark(ownerDoc, color, id))
    } catch {
      // Multi-node selection: wrap each intersecting text node slice without breaking element boundaries
      try {
        const ancestor = range.commonAncestorContainer
        const walkerRoot = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentNode ?? ancestor : ancestor
        const walker = ownerDoc.createTreeWalker(walkerRoot, NodeFilter.SHOW_TEXT)
        const slices: { node: Text; start: number; end: number }[] = []
        let n: Node | null
        while ((n = walker.nextNode())) {
          const t = n as Text
          if (!range.intersectsNode(t)) continue
          const val = t.nodeValue ?? ''
          if (!val) continue
          const start = t === range.startContainer ? range.startOffset : 0
          const end = t === range.endContainer ? range.endOffset : val.length
          if (end > start) slices.push({ node: t, start, end })
        }
        for (const sl of slices) {
          wrapTextSlice(sl.node, sl.start, sl.end, color, id)
        }
      } catch {
        // Stored safely in SQLite even if DOM range cannot be wrapped
      }
    }
  }

  const unwrapAnnotationMarks = (id: string) => {
    const root = getTextRoot()
    if (!root) return
    const container = root instanceof Document ? root.body : root
    if (!container) return
    const ownerDoc = container.ownerDocument ?? document
    const marks = Array.from(container.querySelectorAll<HTMLElement>(`mark[data-ann-id="${CSS.escape(id)}"]`))
    for (const mark of marks) {
      const parent = mark.parentNode
      if (!parent) continue
      parent.replaceChild(ownerDoc.createTextNode(mark.textContent ?? ''), mark)
      parent.normalize()
    }
  }

  const restoreHighlights = () => {
    if (!currentList.length) return
    const root = getTextRoot()
    if (!root) return
    const container = root instanceof Document ? root.body : root
    if (!container) return
    const ownerDoc = container.ownerDocument ?? document

    const isSkippable = (node: Node): boolean => {
      const parent = node.parentElement
      if (!parent) return true
      const tag = parent.tagName
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA' || tag === 'INPUT') {
        return true
      }
      return Boolean(parent.closest('mark[data-ann-id]'))
    }

    for (const ann of currentList) {
      const quote = ann.quote?.trim()
      if (!quote) continue
      if (container.querySelector(`mark[data-ann-id="${CSS.escape(ann.id)}"]`)) continue

      // Fast path: single text node match via TreeWalker
      const walker = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      let matched = false
      let node: Node | null
      while ((node = walker.nextNode())) {
        if (isSkippable(node)) continue
        const val = node.nodeValue ?? ''
        const idx = val.indexOf(quote)
        if (idx >= 0) {
          try {
            wrapTextSlice(node as Text, idx, idx + quote.length, ann.color, ann.id)
            matched = true
          } catch {
            // Fall through to multi-node path
          }
          break
        }
      }
      if (matched) continue

      // Fallback: quote spanning inline elements across adjacent text nodes
      const segments: { node: Text; start: number; end: number }[] = []
      let fullText = ''
      const walker2 = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      while ((node = walker2.nextNode())) {
        if (isSkippable(node)) continue
        const val = node.nodeValue ?? ''
        if (!val) continue
        const start = fullText.length
        fullText += val
        segments.push({ node: node as Text, start, end: fullText.length })
      }
      const matchStart = fullText.indexOf(quote)
      if (matchStart < 0) continue
      const matchEnd = matchStart + quote.length
      const hits: { node: Text; start: number; end: number }[] = []
      for (const seg of segments) {
        if (seg.end <= matchStart || seg.start >= matchEnd) continue
        hits.push({
          node: seg.node,
          start: Math.max(0, matchStart - seg.start),
          end: Math.min(seg.end - seg.start, matchEnd - seg.start),
        })
      }
      for (const hit of hits) {
        try {
          wrapTextSlice(hit.node, hit.start, hit.end, ann.color, ann.id)
        } catch {
          // Ignore individual slice wrap failure
        }
      }
    }
  }

  const saveAnnotation = async (color: AnnotationRecord['color'], note = '') => {
    if (!lastQuote || !docHash) return
    const now = Date.now()
    const rec: AnnotationRecord = {
      id: `ann_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      docHash,
      docUrl,
      docTitle,
      format: mapFormat(format),
      anchor: lastQuote.slice(0, 80),
      quote: lastQuote,
      note,
      color,
      createdAt: now,
      updatedAt: now,
    }
    if (lastRange) wrapRange(lastRange, color, rec.id)
    await mdrBridge.db.annotations.upsert(rec)
    currentList = await mdrBridge.db.annotations.list(docHash)
    hideMini()
    window.getSelection()?.removeAllRanges()
    hooks.onChanged()
    hooks.toast(note ? '已保存批注' : '已高亮')
  }

  miniBar.addEventListener('mousedown', (e) => e.preventDefault())
  miniBar.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('button')
    if (!btn) return
    if (btn.dataset.hl) {
      void saveAnnotation(btn.dataset.hl as AnnotationRecord['color'])
      return
    }
    const act = btn.dataset.act
    if (act === 'note') {
      const note = window.prompt('输入批注笔记：', '')
      if (note != null) void saveAnnotation('yellow', note.trim())
    } else if (act === 'translate') {
      hideMini()
      hooks.onTranslate(lastQuote)
    } else if (act === 'clip') {
      const frag = `#:~:text=${encodeURIComponent(lastQuote.slice(0, 120))}`
      void mdrBridge.db.clippings.add({
        id: `clip_${Date.now().toString(36)}`,
        url: docUrl,
        textFragmentUrl: `${docUrl}${frag}`,
        title: docTitle,
        excerpt: lastQuote,
        tags: [format],
        createdAt: Date.now(),
      })
      hideMini()
      hooks.toast('已收入剪报库')
    } else if (act === 'lab') {
      hideMini()
      hooks.onSendLab(lastQuote)
    } else if (act === 'pin') {
      hideMini()
      hooks.onPinText(lastQuote)
    }
  })

  const onMouseUp = () => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !docHash) {
      hideMini()
      return
    }
    const text = sel.toString().trim()
    if (text.length < 2) {
      hideMini()
      return
    }
    const range = sel.getRangeAt(0)
    const anchorEl =
      range.commonAncestorContainer instanceof Element
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement
    if (anchorEl?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .cm-editor')) {
      hideMini()
      return
    }
    const root = getTextRoot()
    if (root && root instanceof HTMLElement && !root.contains(range.commonAncestorContainer)) {
      hideMini()
      return
    }
    lastRange = range.cloneRange()
    lastQuote = text
    const rect = range.getBoundingClientRect()
    miniBar.hidden = false
    miniBar.style.left = `${Math.max(12, Math.min(window.innerWidth - 360, rect.left + rect.width / 2 - 160))}px`
    miniBar.style.top = `${Math.max(54, rect.top - 42)}px`
  }

  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) hideMini()
  })

  const jumpToQuote = (ann: AnnotationRecord) => {
    const root = getTextRoot()
    if (!root) return
    const container = root instanceof Document ? root.body : root
    const existingMark = container?.querySelector<HTMLElement>(`mark[data-ann-id="${CSS.escape(ann.id)}"]`)
    if (existingMark) {
      existingMark.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    // Text search fallback
    const needle = ann.quote.slice(0, 48).toLowerCase()
    const walker = (container?.ownerDocument ?? document).createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      if ((node.nodeValue ?? '').toLowerCase().includes(needle)) {
        node.parentElement?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        return
      }
    }
  }

  return {
    async setDocument(opts) {
      docHash = opts.docHash
      docUrl = opts.docUrl
      docTitle = opts.docTitle
      format = opts.format
      getTextRoot = opts.getTextRoot
      currentList = await mdrBridge.db.annotations.list(docHash)
      restoreHighlights()
    },

    async renderList(host: HTMLElement) {
      currentList = docHash ? await mdrBridge.db.annotations.list(docHash) : []
      host.innerHTML = `
        <div class="mdr-between" style="margin-bottom:8px">
          <span class="mdr-muted" style="font-size:12px">${currentList.length ? `${currentList.length} 条` : ''}</span>
          <button class="mdr-icon-btn" id="ann-exp" title="导出批注" aria-label="导出批注" style="width:28px;height:28px" ${currentList.length ? '' : 'disabled'}>${iconSvg('download', 15)}</button>
        </div>
        <div id="ann-items" style="display:flex;flex-direction:column;gap:8px">
          ${
            currentList.length
              ? currentList
                  .map(
                    (a) => `<div class="mdr-card" style="padding:10px" data-jump="${esc(a.id)}">
                      <div style="border-left:3px solid ${COLORS.find((c) => c.id === a.color)?.hex ?? '#facc15'};padding-left:8px;font-size:12.5px;cursor:pointer">${esc(a.quote.slice(0, 160))}</div>
                      ${a.note ? `<div style="margin-top:6px;font-size:12px;color:var(--md-sys-color-on-surface-variant)">${esc(a.note)}</div>` : ''}
                      <div class="mdr-between" style="margin-top:6px">
                        <span class="mdr-muted" style="font-size:11px">${new Date(a.createdAt).toLocaleDateString()}</span>
                        <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-del="${esc(a.id)}" style="height:22px;padding:0 6px;font-size:11px">删除</button>
                      </div>
                    </div>`,
                  )
                  .join('')
              : `<div class="mdr-muted" style="padding:20px 8px;text-align:center;font-size:12.5px">暂无批注</div>`
          }
        </div>
      `

      host.querySelector('#ann-exp')?.addEventListener('click', async () => {
        const md = await mdrBridge.db.annotations.exportMarkdown(docHash)
        void mdrBridge.fs.copyText(md)
        hooks.toast('已复制批注 Markdown')
      })

      host.querySelector('#ann-items')?.addEventListener('click', async (e) => {
        const del = (e.target as Element).closest<HTMLButtonElement>('[data-del]')
        if (del) {
          e.stopPropagation()
          const id = del.dataset.del!
          await mdrBridge.db.annotations.remove(id)
          unwrapAnnotationMarks(id)
          await this.renderList(host)
          return
        }
        const card = (e.target as Element).closest<HTMLElement>('[data-jump]')
        if (card) {
          const item = currentList.find((x) => x.id === card.dataset.jump)
          if (item) jumpToQuote(item)
        }
      })
    },

    destroy() {
      document.removeEventListener('mouseup', onMouseUp)
      miniBar.remove()
    },
  }
}
