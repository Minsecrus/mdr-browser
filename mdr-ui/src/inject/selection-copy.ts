import {
  cleanUrl,
  copyClipboard,
  createShadowOverlay,
  isEditableTarget,
  isMdrUiNode,
  sendToHost,
  showPageToast,
  type ShadowOverlayHandle,
} from './bridge'

function buildTextFragmentUrl(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const base = cleanUrl(location.href).split('#')[0]
  if (!clean) return base
  const words = clean.split(' ')
  if (words.length <= 10 && clean.length <= 90) {
    return `${base}#:~:text=${encodeURIComponent(clean)}`
  }
  const start = words.slice(0, 4).join(' ')
  const end = words.slice(-4).join(' ')
  return `${base}#:~:text=${encodeURIComponent(start)},${encodeURIComponent(end)}`
}

export function tableToFormatted(table: HTMLTableElement, asTsv = false): string {
  const rows: string[][] = []
  table.querySelectorAll('tr').forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
      (cell.textContent ?? '').replace(/\s+/g, ' ').trim(),
    )
    if (cells.length) rows.push(cells)
  })
  if (!rows.length) return ''
  if (asTsv) {
    return rows.map((r) => r.map((c) => c.replace(/\t/g, ' ')).join('\t')).join('\n')
  }
  const cols = Math.max(...rows.map((r) => r.length))
  const padRow = (r: string[]) =>
    `| ${Array.from({ length: cols }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`
  return [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)].join('\n')
}

export function smartCopy(asTsv = false): string {
  const sel = window.getSelection()
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    const range = sel.getRangeAt(0)
    const common = range.commonAncestorContainer
    const el = common instanceof Element ? common : common.parentElement
    const table = el?.closest('table') || (el?.querySelector('table') as HTMLTableElement | null)
    if (table) {
      const formatted = tableToFormatted(table, asTsv)
      if (formatted) {
        void copyClipboard(formatted)
        showPageToast(asTsv ? '已复制表格 (TSV)' : '已复制表格')
        return formatted
      }
    }
  }
  return smartCopyMarkdownLink()
}

export function smartCopyMarkdownLink(): string {
  const title = (document.title || location.hostname).replace(/[\[\]]/g, '').trim()
  const md = `[${title}](${cleanUrl(location.href)})`
  void copyClipboard(md)
  showPageToast('已复制链接')
  return md
}

// Material Symbols Rounded 24x24 filled paths (kept minimal for zero-bloat page-agent.js)
const MINI_ICONS = {
  copy: '<path d="M9 18q-.825 0-1.412-.587T7 16V4q0-.825.588-1.412T9 2h9q.825 0 1.413.588T20 4v12q0 .825-.587 1.413T18 18zm0-2h9V4H9zm-4 6q-.825 0-1.412-.587T3 20V7q0-.425.288-.712T4 6t.713.288T5 7v13h10q.425 0 .713.288T16 21t-.288.713T15 22zm4-6V4z"/>',
  search: '<path d="M9.5 16q-2.725 0-4.612-1.888T3 9.5t1.888-4.612T9.5 3t4.613 1.888T16 9.5q0 1.1-.35 2.075T14.7 13.3l5.6 5.6q.275.275.275.7t-.275.7t-.7.275t-.7-.275l-5.6-5.6q-.75.6-1.725.95T9.5 16m0-2q1.875 0 3.188-1.312T14 9.5t-1.312-3.187T9.5 5T6.313 6.313T5 9.5t1.313 3.188T9.5 14"/>',
  translate: '<path d="m15.075 18.95l-.85 2.425q-.1.275-.35.45t-.55.175q-.5 0-.812-.413t-.113-.912l3.8-10.05q.125-.275.375-.45t.55-.175h.75q.3 0 .55.175t.375.45L22.6 20.7q.2.475-.1.888t-.8.412q-.325 0-.562-.175t-.363-.475l-.85-2.4zM9.05 13.975L4.7 18.3q-.275.275-.687.288T3.3 18.3q-.275-.275-.275-.7t.275-.7l4.35-4.35q-.875-.875-1.588-2T4.75 8h2.1q.5.975 1 1.7t1.2 1.45q.825-.825 1.713-2.313T12.1 6H2q-.425 0-.712-.288T1 5t.288-.712T2 4h6V3q0-.425.288-.712T9 2t.713.288T10 3v1h6q.425 0 .713.288T17 5t-.288.713T16 6h-1.9q-.525 1.8-1.575 3.7t-2.075 2.9l2.4 2.45l-.75 2.05zM15.7 17.2h3.6l-1.8-5.1z"/>',
  annotate: '<path d="M13.6 14L11 11.4l-5 5L8.6 19zm-1.175-4.025l2.6 2.6L20 7.6L17.4 5zm-2.1-.7l5.4 5.4L10 20.4q-.6.6-1.4.6t-1.4-.6l-.05-.05l-.075.075q-.275.275-.638.425t-.762.15H2.7q-.35 0-.475-.3t.125-.55l2.3-2.3l-.05-.05q-.6-.6-.6-1.4t.6-1.4zm0 0L16 3.6q.6-.6 1.4-.6t1.4.6l2.6 2.6q.6.6.6 1.4T21.4 9l-5.675 5.675z"/>',
} as const

export class SelectionMiniMenu {
  private enabled = true
  private overlay: ShadowOverlayHandle | null = null
  private currentText = ''
  private bound = false
  private lastTranslateRequest: { text: string; url: string; ts: number; replayed: boolean } | null = null

  constructor() {
    this.bind()
  }

  replayRecentTranslate(maxAgeMs = 10000): boolean {
    const req = this.lastTranslateRequest
    if (!req || req.replayed || Date.now() - req.ts > maxAgeMs) return false
    req.replayed = true
    sendToHost('agentResult', {
      kind: 'selectionTranslateReplay',
      data: { text: req.text, url: req.url, ts: req.ts },
    })
    return true
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!enabled) this.hide()
  }

  private bind() {
    if (this.bound) return
    this.bound = true

    // Smart Copy shortcut: Ctrl+Shift+C (Alt+Ctrl+Shift+C for TSV table)
    // Skip duplicate binding when micro core stub already handles this hotkey.
    if (!window.__mdrRegisterModule) {
      window.addEventListener(
        'keydown',
        (e) => {
          if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
            if (isEditableTarget(e.target)) return
            e.preventDefault()
            e.stopPropagation()
            smartCopy(e.altKey)
          }
        },
        { capture: true },
      )
    }

    document.addEventListener('mouseup', (e) => {
      if (!this.enabled || e.button !== 0) return
      if (isMdrUiNode(e.target as Node)) return
      window.setTimeout(() => this.checkSelection(), 10)
    })

    document.addEventListener('mousedown', (e) => {
      if (this.overlay && !isMdrUiNode(e.target as Node)) {
        this.hide()
      }
    })

    window.addEventListener('scroll', () => this.hide(), { passive: true })
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hide()
    })
  }

  checkSelection() {
    const sel = window.getSelection()
    const text = sel?.toString().trim() ?? ''
    if (!sel || sel.isCollapsed || text.length < 2) {
      this.hide()
      return
    }
    const anchorEl = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
    if (anchorEl && isEditableTarget(anchorEl)) {
      this.hide()
      return
    }

    const rect = sel.getRangeAt(0).getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      this.hide()
      return
    }
    this.currentText = text
    this.showAt(rect)
  }

  private showAt(rect: DOMRect) {
    this.hide()
    this.overlay = createShadowOverlay(
      'mdr-selection-menu',
      `
        .pill {
          position: fixed;
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 4px 6px;
          border-radius: 999px;
          background: #1f2023;
          color: #e8eaed;
          border: 0;
          box-shadow: 0 6px 20px rgba(0,0,0,0.3);
          animation: pop 140ms cubic-bezier(0.05, 0.7, 0.1, 1);
        }
        @keyframes pop {
          from { opacity: 0; transform: translate(-50%, 4px) scale(0.96); }
          to { opacity: 1; transform: translate(-50%, 0) scale(1); }
        }
        button {
          width: 30px;
          height: 28px;
          border: 0;
          border-radius: 999px;
          background: transparent;
          color: inherit;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }
        button:hover { background: rgba(168, 199, 250, 0.18); color: #a8c7fa; }
      `,
      'none',
    )

    const cx = Math.min(window.innerWidth - 130, Math.max(130, rect.left + rect.width / 2))
    const top = rect.top > 52 ? rect.top - 42 : rect.bottom + 8
    const actions: { id: keyof typeof MINI_ICONS; title: string }[] = [
      { id: 'copy', title: '复制' },
      { id: 'search', title: '搜索' },
      { id: 'translate', title: '翻译' },
      { id: 'annotate', title: '高亮摘录' },
    ]

    const pill = document.createElement('div')
    pill.className = 'pill'
    pill.style.left = `${cx}px`
    pill.style.top = `${top}px`
    pill.style.transform = 'translateX(-50%)'
    pill.innerHTML = actions
      .map(
        (a) =>
          `<button type="button" data-act="${a.id}" title="${a.title}"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${MINI_ICONS[a.id]}</svg></button>`,
      )
      .join('')

    pill.addEventListener('mousedown', (e) => e.preventDefault())
    pill.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-act]')
      if (!btn) return
      this.runAction(btn.dataset.act!)
    })
    this.overlay.root.appendChild(pill)
  }

  private runAction(act: string) {
    const text = this.currentText
    if (!text) return
    const url = cleanUrl(location.href)
    const fragUrl = buildTextFragmentUrl(text)

    switch (act) {
      case 'copy':
        void copyClipboard(text)
        showPageToast('已复制')
        break
      case 'search':
        sendToHost('superDrag', { kind: 'text', text, url: '', direction: 'R' })
        if (!window.__mdrHost) window.open(`https://www.google.com/search?q=${encodeURIComponent(text)}`, '_blank')
        break
      case 'translate':
        this.lastTranslateRequest = { text, url, ts: Date.now(), replayed: false }
        sendToHost('selectionTranslate', { text, url })
        break
      case 'annotate': {
        this.highlightSelection()
        const anchor = fragUrl.includes('#:~:text=') ? fragUrl.slice(fragUrl.indexOf('#:~:text=')) : ''
        sendToHost('saveAnnotation', {
          docUrl: url,
          docTitle: document.title || location.hostname,
          anchor,
          quote: text,
          note: '',
          color: 'yellow',
        })
        showPageToast('已保存摘录')
        break
      }
    }
    this.hide()
  }

  private highlightSelection() {
    try {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      const mark = document.createElement('mark')
      mark.style.cssText = 'background:rgba(255,223,112,0.55);color:inherit;border-radius:3px;padding:0 1px'
      range.surroundContents(mark)
    } catch {
      // Cross-element range; still persisted to SQLite
    }
  }

  hide() {
    this.overlay?.destroy()
    this.overlay = null
  }
}
