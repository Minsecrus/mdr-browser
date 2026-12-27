import {
  createShadowOverlay,
  deepActiveElement,
  escHtml,
  isEditableTarget,
  sendToHost,
  showPageToast,
  type ShadowOverlayHandle,
} from './bridge'

// ── 1. Clean Article Extractor + In-Place Safari-style Reader View ──────────

export function extractArticle(): { title: string; html: string; text: string } {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('article, main, [role="main"], .post-content, .article-content, .markdown-body'),
  )
  let best: HTMLElement = document.body
  let bestScore = -1

  for (const el of candidates) {
    const textLen = (el.innerText || el.textContent || '').trim().length
    const pCount = el.querySelectorAll('p').length
    const score = textLen + pCount * 120
    if (score > bestScore && textLen > 120) {
      bestScore = score
      best = el
    }
  }

  if (best === document.body) {
    // Fallback: pick parent with highest paragraph density
    const parents = new Map<HTMLElement, number>()
    document.querySelectorAll('p').forEach((p) => {
      const len = (p.textContent || '').trim().length
      if (len < 30 || !p.parentElement) return
      parents.set(p.parentElement, (parents.get(p.parentElement) ?? 0) + len)
    })
    for (const [parent, score] of parents) {
      if (score > bestScore) {
        bestScore = score
        best = parent
      }
    }
  }

  const clone = best.cloneNode(true) as HTMLElement
  clone
    .querySelectorAll(
      'script, style, noscript, nav, aside, footer, form, iframe, [aria-hidden="true"], .ad, .ads, .advertisement, .sidebar, .share, .comments',
    )
    .forEach((n) => n.remove())

  // Strip inline width/height clutter that breaks reading reflow
  clone.querySelectorAll<HTMLElement>('*').forEach((el) => {
    if (el.tagName !== 'IMG' && el.tagName !== 'SVG') {
      el.removeAttribute('style')
    }
  })

  return {
    title: (document.querySelector('h1')?.textContent?.trim() || document.title || location.hostname).trim(),
    html: clone.innerHTML,
    text: (clone.textContent || '').replace(/\s+/g, ' ').trim(),
  }
}

export class ReaderViewController {
  private overlay: ShadowOverlayHandle | null = null
  private theme: 'light' | 'dark' | 'paper' = 'paper'
  private fontSize = 18
  private fontStyle: 'serif' | 'sans' = 'serif'
  private monoFont: string | null = null
  private fontLigatures: boolean | null = null
  private autoDomain = false
  private prevOverflow = ''
  private repaint: (() => void) | null = null

  setFonts(opts: { monoFont?: string | null; fontLigatures?: boolean | null }) {
    if (opts.monoFont !== undefined) {
      const cleaned = opts.monoFont?.trim() || null
      this.monoFont = cleaned
    }
    if (typeof opts.fontLigatures === 'boolean') {
      this.fontLigatures = opts.fontLigatures
    }
    this.repaint?.()
  }

  private applyMonoVars(target: HTMLElement): void {
    const rawMono = (this.monoFont ?? window.__mdrConfig?.monoFont ?? '').trim()
    const sanitized = rawMono.replace(/['";]/g, '').trim()
    if (sanitized) {
      target.style.setProperty('--mdr-font-mono', `'${sanitized}', monospace`)
    } else {
      target.style.removeProperty('--mdr-font-mono')
    }
    const lig =
      this.fontLigatures ??
      (typeof window.__mdrConfig?.fontLigatures === 'boolean' ? window.__mdrConfig.fontLigatures : null)
    if (lig !== null) {
      target.style.setProperty('--mdr-font-ligatures', lig ? "'liga' 1, 'calt' 1" : "'liga' 0, 'calt' 0")
    } else {
      target.style.removeProperty('--mdr-font-ligatures')
    }
  }

  isActive(): boolean {
    return this.overlay !== null
  }

  toggle(force?: boolean) {
    const next = force === undefined ? !this.isActive() : force
    if (next) this.open()
    else this.close()
  }

  private open() {
    this.close()
    const active = deepActiveElement() as HTMLElement | null
    if (active && isEditableTarget(active)) active.blur()

    const article = extractArticle()
    this.prevOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'

    this.overlay = createShadowOverlay(
      'mdr-reader-view',
      `
        .wrap {
          position: fixed;
          inset: 0;
          overflow-y: auto;
          background: var(--bg);
          color: var(--fg);
          transition: background-color 180ms ease, color 180ms ease;
        }
        .wrap[data-theme='light'] { --bg: #fafbff; --fg: #1f1f1f; --muted: #5f6368; --bar: #edf2fa; --accent: #0b57d0; --code: #f1f3f4; }
        .wrap[data-theme='dark']  { --bg: #1b1c1e; --fg: #e3e3e3; --muted: #9aa0a6; --bar: #282a2d; --accent: #a8c7fa; --code: #232528; }
        .wrap[data-theme='paper'] { --bg: #faf8f3; --fg: #2f2a24; --muted: #696156; --bar: #f3f0e8; --accent: #825224; --code: #f2eee6; }
        .bar {
          position: sticky;
          top: 0;
          z-index: 10;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 18px;
          background: color-mix(in srgb, var(--bar) 92%, transparent);
          backdrop-filter: blur(10px);
          border-bottom: 0;
        }
        .grp { display: inline-flex; align-items: center; gap: 6px; }
        .btn {
          height: 28px;
          padding: 0 11px;
          border-radius: 999px;
          border: 1px solid color-mix(in srgb, var(--muted) 30%, transparent);
          background: transparent;
          color: var(--fg);
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
        }
        .btn.active, .btn:hover { background: var(--accent); color: #fff; border-color: transparent; }
        .doc {
          max-width: 720px;
          margin: 0 auto;
          padding: 36px 24px 96px;
          line-height: 1.82;
          font-size: var(--sz, 18px);
          font-family: var(--ff);
        }
        .doc h1 { font-size: 1.75em; line-height: 1.3; margin: 0 0 10px; }
        .meta { font-size: 12.5px; color: var(--muted); margin-bottom: 26px; }
        .doc img { max-width: 100%; height: auto; border-radius: 10px; margin: 14px 0; }
        .doc pre, .doc code, .doc kbd, .doc samp {
          font-family: var(--mdr-font-mono, monospace);
          font-feature-settings: var(--mdr-font-ligatures, 'liga' 1, 'calt' 1);
          background: var(--code);
          border-radius: 6px;
        }
        .doc pre { padding: 12px 14px; overflow-x: auto; font-size: 0.82em; }
        .doc code { padding: 1px 5px; font-size: 0.88em; }
        .doc pre code {
          font-family: inherit;
          font-feature-settings: inherit;
          padding: 0;
          background: transparent;
          font-size: 1em;
        }
        .doc a { color: var(--accent); }
        .doc blockquote {
          margin: 16px 0;
          padding: 6px 14px;
          border-left: 3px solid var(--accent);
          color: var(--muted);
        }
        .doc table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 0.9em; }
        .doc th, .doc td { border: 1px solid color-mix(in srgb, var(--muted) 30%, transparent); padding: 6px 10px; }
      `,
      'auto',
    )

    this.overlay.root.innerHTML = `
      <div class="wrap" tabindex="-1" data-theme="${this.theme}">
        <header class="bar">
          <div class="grp">
            <button class="btn" data-th="light">浅色</button>
            <button class="btn" data-th="paper">暖纸</button>
            <button class="btn" data-th="dark">深色</button>
          </div>
          <div class="grp">
            <button class="btn" data-sz="-1">A-</button>
            <button class="btn" data-sz="1">A+</button>
            <button class="btn" data-ff="1"></button>
            <button class="btn" data-auto="1" title="在此站点自动开启阅读模式">自动</button>
            <button class="btn" data-close="1">退出</button>
          </div>
        </header>
        <article class="doc">
          <h1>${escHtml(article.title)}</h1>
          <div class="meta">${escHtml(location.hostname)}</div>
          <div>${article.html}</div>
        </article>
      </div>
    `

    const wrap = this.overlay.root.querySelector<HTMLElement>('.wrap')!
    const themeBtns = Array.from(this.overlay.root.querySelectorAll<HTMLButtonElement>('[data-th]'))
    const ffBtn = this.overlay.root.querySelector<HTMLButtonElement>('[data-ff]')!
    const autoBtn = this.overlay.root.querySelector<HTMLButtonElement>('[data-auto]')!

    const syncView = () => {
      const ff =
        this.fontStyle === 'serif'
          ? "'LXGW WenKai', Georgia, 'Source Han Serif SC', serif"
          : "Inter, 'Source Han Sans SC', system-ui, sans-serif"
      wrap.dataset.theme = this.theme
      wrap.style.setProperty('--sz', `${this.fontSize}px`)
      wrap.style.setProperty('--ff', ff)
      this.applyMonoVars(wrap)
      themeBtns.forEach((b) => b.classList.toggle('active', b.dataset.th === this.theme))
      ffBtn.textContent = this.fontStyle === 'serif' ? '衬线' : '无衬线'
      autoBtn.classList.toggle('active', this.autoDomain)
    }

    themeBtns.forEach((b) => {
      b.addEventListener('click', () => {
        this.theme = b.dataset.th as typeof this.theme
        syncView()
      })
    })
    this.overlay.root.querySelectorAll<HTMLButtonElement>('[data-sz]').forEach((b) => {
      b.addEventListener('click', () => {
        this.fontSize = Math.min(28, Math.max(14, this.fontSize + Number(b.dataset.sz) * 2))
        syncView()
      })
    })
    ffBtn.addEventListener('click', () => {
      this.fontStyle = this.fontStyle === 'serif' ? 'sans' : 'serif'
      syncView()
    })
    autoBtn.addEventListener('click', () => {
      this.autoDomain = !this.autoDomain
      sendToHost('setSitePref', { host: location.hostname, autoReader: this.autoDomain })
      showPageToast(this.autoDomain ? '已开启自动阅读模式' : '已关闭自动阅读模式')
      syncView()
    })
    this.overlay.root.querySelector('[data-close]')!.addEventListener('click', () => {
      this.close()
      window.__mdrReportState?.()
    })

    this.repaint = syncView
    syncView()
    wrap.focus({ preventScroll: true })
    window.addEventListener('keydown', this.onEsc, { capture: true })
  }

  private onEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      this.close()
      window.__mdrReportState?.()
    }
  }

  close() {
    window.removeEventListener('keydown', this.onEsc, { capture: true })
    this.repaint = null
    if (this.overlay) {
      this.overlay.destroy()
      this.overlay = null
      document.documentElement.style.overflow = this.prevOverflow
    }
  }
}

// ── 2. Reading Focus Ruler / Mask ───────────────────────────────────────────

export class FocusRulerController {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null
  private centerY = Math.round(window.innerHeight * 0.42)
  private bandHeight = 112

  isActive(): boolean {
    return this.overlay !== null
  }

  toggle(force?: boolean) {
    const next = force === undefined ? !this.isActive() : force
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!next) return

    this.overlay = createShadowOverlay(
      'mdr-focus-ruler',
      `
        .veil {
          position: fixed;
          left: 0;
          right: 0;
          background: rgba(12, 14, 18, 0.54);
          pointer-events: none;
          transition: height 45ms linear, top 45ms linear;
        }
        .band {
          position: fixed;
          left: 0;
          right: 0;
          border-top: 1px solid rgba(168, 199, 250, 0.45);
          border-bottom: 1px solid rgba(168, 199, 250, 0.45);
          pointer-events: none;
        }
      `,
      'none',
    )

    const topVeil = document.createElement('div')
    topVeil.className = 'veil'
    topVeil.style.top = '0'
    const botVeil = document.createElement('div')
    botVeil.className = 'veil'
    botVeil.style.bottom = '0'
    const band = document.createElement('div')
    band.className = 'band'
    this.overlay.root.append(topVeil, band, botVeil)

    const sync = () => {
      const half = this.bandHeight / 2
      const top = Math.max(0, Math.min(window.innerHeight - this.bandHeight, this.centerY - half))
      topVeil.style.height = `${top}px`
      band.style.top = `${top}px`
      band.style.height = `${this.bandHeight}px`
      botVeil.style.top = `${top + this.bandHeight}px`
      botVeil.style.height = `${Math.max(0, window.innerHeight - top - this.bandHeight)}px`
    }
    sync()

    this.abort = new AbortController()
    window.addEventListener(
      'mousemove',
      (e) => {
        this.centerY = e.clientY
        sync()
      },
      { passive: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (!e.altKey) return
        e.preventDefault()
        this.bandHeight = Math.min(340, Math.max(48, this.bandHeight + (e.deltaY > 0 ? 14 : -14)))
        sync()
      },
      { passive: false, signal: this.abort.signal },
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape') {
          if (isEditableTarget(e.target)) return
          this.toggle(false)
          window.__mdrReportState?.()
        } else if (!isEditableTarget(e.target) && (e.key === 'j' || e.key === 'k')) {
          this.centerY = Math.max(30, Math.min(window.innerHeight - 30, this.centerY + (e.key === 'j' ? 32 : -32)))
          sync()
        }
      },
      { capture: true, signal: this.abort.signal },
    )
  }
}

// ── 3. Bilingual In-Page Translation ────────────────────────────────────────

const SKIP_TAGS = new Set(['CODE', 'PRE', 'MATH', 'NAV', 'HEADER', 'FOOTER', 'ASIDE', 'SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT'])

const BILINGUAL_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption, dt, dd, summary, td, th'
const BILINGUAL_NESTED_BLOCK_SELECTOR = 'p, blockquote, article, li, h1, h2, h3, h4, h5, h6, table, pre'
const BILINGUAL_DIV_CHILD_BLOCK_SELECTOR =
  'p, div, li, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, pre, table, section, article, main, aside, nav, header, footer, form, details'
const BILINGUAL_SKIP_ANCESTOR =
  'code, pre, kbd, samp, script, style, noscript, svg, canvas, textarea, input, select, button, [contenteditable="true"], [contenteditable=""], .katex, .MathJax, math, nav, header, footer, aside:not([role="dialog"]):not([aria-modal="true"]), [role="menu"], [role="menubar"], [role="toolbar"], [role="tablist"], [role="tab"], [role="button"], [role="navigation"], [aria-hidden="true"], [data-mdr-agent-ui], .mdr-bilingual-line'

export class BilingualTranslator {
  private active = false
  private styleEl: HTMLStyleElement | null = null
  private nodeMap = new Map<string, HTMLElement>()
  private elMeta = new WeakMap<HTMLElement, { id: string; text: string }>()
  private idSeq = 0
  private sessionToken = 0
  private applyingCount = 0
  private opts: { targetLang?: string; glossary?: Record<string, string> } = {}
  private observer: MutationObserver | null = null
  private rescanTimer: number | null = null
  private maxWaitTimer: number | null = null
  private scrollTimer: number | null = null
  private scrollHandler: (() => void) | null = null

  isActive(): boolean {
    return this.active
  }

  toggle(force?: boolean, opts: { targetLang?: string; glossary?: Record<string, string> } = {}) {
    const next = force === undefined ? !this.active : force
    if (!next) {
      this.clear()
      return
    }
    this.clear()
    this.active = true
    this.sessionToken++
    this.opts = {
      targetLang: opts.targetLang,
      glossary: opts.glossary,
    }
    this.ensureStyle()
    this.startObservers()

    const queued = this.scanAndDispatch({ reset: true })
    showPageToast(queued > 0 ? '正在翻译…' : '双语翻译已开启')
  }

  applyTranslations(items: { id: string; text: string }[], session?: number) {
    if (!this.active) return
    if (session !== undefined && session !== this.sessionToken) return
    this.applyingCount++
    try {
      for (const item of items) {
        const host = this.nodeMap.get(item.id)
        if (!host || !host.isConnected) {
          this.nodeMap.delete(item.id)
          continue
        }
        const meta = this.elMeta.get(host)
        if (meta && meta.id !== item.id) continue
        const out = host.querySelector<HTMLElement>(`:scope > [data-mdr-tr-out="${item.id}"]`)
        if (out) {
          out.classList.remove('mdr-bilingual-pending')
          out.textContent = item.text
        }
      }
    } finally {
      this.applyingCount--
    }
  }

  private startObservers() {
    this.stopObservers()
    const root = document.body || document.documentElement
    if (!root) return

    this.observer = new MutationObserver((mutations) => {
      if (!this.active || this.applyingCount > 0) return
      if (!this.hasRelevantMutation(mutations)) return
      this.scheduleRescan()
    })
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-hidden', 'aria-expanded'],
    })

    this.scrollHandler = () => {
      if (!this.active) return
      if (this.scrollTimer !== null) window.clearTimeout(this.scrollTimer)
      this.scrollTimer = window.setTimeout(() => {
        this.scrollTimer = null
        if (this.active) this.scanAndDispatch({ reset: false })
      }, 320)
    }
    window.addEventListener('scroll', this.scrollHandler, { passive: true, capture: true })
    window.addEventListener('resize', this.scrollHandler, { passive: true })
  }

  private stopObservers() {
    this.observer?.disconnect()
    this.observer = null
    if (this.rescanTimer !== null) {
      window.clearTimeout(this.rescanTimer)
      this.rescanTimer = null
    }
    if (this.maxWaitTimer !== null) {
      window.clearTimeout(this.maxWaitTimer)
      this.maxWaitTimer = null
    }
    if (this.scrollTimer !== null) {
      window.clearTimeout(this.scrollTimer)
      this.scrollTimer = null
    }
    if (this.scrollHandler) {
      window.removeEventListener('scroll', this.scrollHandler, true)
      window.removeEventListener('resize', this.scrollHandler)
      this.scrollHandler = null
    }
  }

  private isOwnNode(node: Node | null): boolean {
    let cur: Node | null = node
    while (cur) {
      if (cur instanceof Element) {
        if (
          cur.classList.contains('mdr-bilingual-line') ||
          cur.id === 'mdr-bilingual-style' ||
          cur.hasAttribute('data-mdr-agent-ui')
        ) {
          return true
        }
      }
      cur = cur.parentNode
    }
    return false
  }

  private hasRelevantMutation(mutations: MutationRecord[]): boolean {
    for (const m of mutations) {
      if (this.isOwnNode(m.target)) continue
      if (m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (this.isOwnNode(n)) continue
          if (n.nodeType === Node.ELEMENT_NODE) return true
          if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0) return true
        }
        // Framework reconciliation removed our companion span from a still-connected block
        for (const n of m.removedNodes) {
          if (n instanceof Element && n.classList.contains('mdr-bilingual-line')) return true
        }
      } else if (m.type === 'characterData') {
        const parent = m.target.parentElement
        if (parent && (SKIP_TAGS.has(parent.tagName) || parent.closest(BILINGUAL_SKIP_ANCESTOR))) continue
        if ((m.target.textContent ?? '').trim().length > 0) return true
      } else if (m.type === 'attributes') {
        if (m.target instanceof Element && !m.target.closest(BILINGUAL_SKIP_ANCESTOR)) {
          return true
        }
      }
    }
    return false
  }

  private scheduleRescan() {
    if (this.rescanTimer !== null) window.clearTimeout(this.rescanTimer)
    this.rescanTimer = window.setTimeout(() => {
      this.flushRescan()
    }, 360)
    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = window.setTimeout(() => {
        this.flushRescan()
      }, 1200)
    }
  }

  private flushRescan() {
    if (this.rescanTimer !== null) {
      window.clearTimeout(this.rescanTimer)
      this.rescanTimer = null
    }
    if (this.maxWaitTimer !== null) {
      window.clearTimeout(this.maxWaitTimer)
      this.maxWaitTimer = null
    }
    if (!this.active) return
    this.scanAndDispatch({ reset: false })
  }

  private pruneDisconnected() {
    for (const [id, el] of this.nodeMap) {
      if (!el.isConnected) this.nodeMap.delete(id)
    }
  }

  private scanAndDispatch(cfg: { reset: boolean }): number {
    if (!this.active) return 0
    this.pruneDisconnected()

    const candidates = this.collectPendingBlocks()
    if (!candidates.length) return 0

    const batch: { id: string; text: string }[] = []
    this.applyingCount++
    try {
      for (const { el, text } of candidates) {
        const prev = this.elMeta.get(el)
        if (prev) {
          this.nodeMap.delete(prev.id)
        }
        el.querySelectorAll(':scope > .mdr-bilingual-line').forEach((n) => n.remove())

        const id = `mdr_tr_${++this.idSeq}`
        this.nodeMap.set(id, el)
        this.elMeta.set(el, { id, text })
        el.setAttribute('data-mdr-tr-id', id)

        const companion = document.createElement('span')
        companion.className = 'mdr-bilingual-line mdr-bilingual-pending'
        companion.setAttribute('data-mdr-tr-out', id)
        companion.textContent = '…'
        el.appendChild(companion)
        batch.push({ id, text })
      }
    } finally {
      this.applyingCount--
    }

    if (!batch.length) return 0

    const CHUNK_SIZE = 60
    for (let i = 0; i < batch.length; i += CHUNK_SIZE) {
      const payload: Record<string, unknown> = {
        session: this.sessionToken,
        reset: cfg.reset && i === 0,
        items: batch.slice(i, i + CHUNK_SIZE),
      }
      if (this.opts.targetLang) payload.targetLang = this.opts.targetLang
      if (this.opts.glossary !== undefined) payload.glossary = this.opts.glossary
      sendToHost('translateBatch', payload)
    }
    return batch.length
  }

  private collectPendingBlocks(): { el: HTMLElement; text: string }[] {
    const out: { el: HTMLElement; text: string; inBand: boolean }[] = []
    const seen = new Set<HTMLElement>()
    const vh = window.innerHeight || 900

    const tryCollect = (el: HTMLElement, minLen: number) => {
      if (seen.has(el) || this.shouldSkip(el)) return
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return
      const text = this.extractCleanText(el)
      if (text.length < minLen || !this.hasTranslatableContent(text)) return

      const meta = this.elMeta.get(el)
      if (meta && meta.text === text) {
        const existingSpan = el.querySelector(`:scope > [data-mdr-tr-out="${meta.id}"]`)
        if (existingSpan) return
      }

      seen.add(el)
      const inBand = r.bottom >= -600 && r.top <= vh + 1400
      out.push({ el, text, inBand })
    }

    const blocks = document.querySelectorAll<HTMLElement>(BILINGUAL_BLOCK_SELECTOR)
    for (const el of blocks) {
      if (el.querySelector(BILINGUAL_NESTED_BLOCK_SELECTOR)) continue
      const tag = el.tagName
      const minLen =
        tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6'
          ? 4
          : tag === 'LI' || tag === 'DT' || tag === 'DD' || tag === 'SUMMARY'
            ? 8
            : 10
      tryCollect(el, minLen)
    }

    // Also pick up SPA leaf text <div> containers (e.g. React drawers, cards, feeds)
    // that directly hold text without wrapping paragraphs in <p>.
    const divs = document.querySelectorAll<HTMLElement>('div')
    for (const el of divs) {
      if (seen.has(el)) continue
      if (!this.hasDirectMeaningfulText(el)) continue
      if (el.querySelector(BILINGUAL_DIV_CHILD_BLOCK_SELECTOR)) continue
      tryCollect(el, 16)
    }

    // On short pages translate everything at once; on very long pages prioritize
    // viewport + nearby paragraphs first, and let scroll observer pick up the rest.
    const prioritized = out.length > 80 ? out.filter((item) => item.inBand) : out
    const selected = prioritized.length > 0 ? prioritized : out.slice(0, 80)
    return selected.slice(0, 120).map(({ el, text }) => ({ el, text }))
  }

  private hasDirectMeaningfulText(el: HTMLElement): boolean {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length >= 4) {
        return true
      }
    }
    return false
  }

  private hasTranslatableContent(text: string): boolean {
    if (!/[\p{L}]/u.test(text)) return false
    // Skip bare URLs or single file-path-like tokens without spaces
    if (/^https?:\/\/\S+$/i.test(text)) return false
    return true
  }

  private shouldSkip(el: Element): boolean {
    if (el.closest(BILINGUAL_SKIP_ANCESTOR)) return true
    return false
  }

  private extractCleanText(el: HTMLElement): string {
    let acc = ''
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        acc += node.textContent ?? ''
      } else if (node instanceof Element) {
        if (
          SKIP_TAGS.has(node.tagName) ||
          node.classList.contains('katex') ||
          node.classList.contains('mdr-bilingual-line') ||
          node.hasAttribute('data-mdr-agent-ui')
        ) {
          return
        }
        node.childNodes.forEach(walk)
      }
    }
    walk(el)
    return acc.replace(/\s+/g, ' ').trim()
  }

  private ensureStyle() {
    if (this.styleEl) return
    this.styleEl = document.createElement('style')
    this.styleEl.id = 'mdr-bilingual-style'
    this.styleEl.textContent = `
      .mdr-bilingual-line {
        display: block;
        margin-top: 4px;
        padding-left: 8px;
        border-left: 2px solid rgba(11, 87, 208, 0.35);
        font-size: 0.92em;
        opacity: 0.82;
        line-height: 1.65;
      }
      .mdr-bilingual-pending { opacity: 0.4; }
    `
    document.documentElement.appendChild(this.styleEl)
  }

  clear() {
    this.active = false
    this.sessionToken++
    this.stopObservers()
    this.applyingCount++
    try {
      document.querySelectorAll('.mdr-bilingual-line').forEach((n) => n.remove())
      document.querySelectorAll('[data-mdr-tr-id]').forEach((n) => n.removeAttribute('data-mdr-tr-id'))
      this.nodeMap.clear()
      this.elMeta = new WeakMap()
      this.styleEl?.remove()
      this.styleEl = null
    } finally {
      this.applyingCount--
    }
  }
}
