import {
  buildSelector,
  cleanUrl,
  createShadowOverlay,
  escHtml,
  isMdrUiNode,
  sendToHost,
  showPageToast,
  type ShadowOverlayHandle,
} from './bridge'
import type { MdrPatch } from './types'

// ── 1. God Mode ─────────────────────────────────────────────────────────────

export class GodModeController {
  private active = false
  private styleEl: HTMLStyleElement | null = null
  private abort: AbortController | null = null

  isActive(): boolean {
    return this.active
  }

  set(enabled: boolean, spoofVisibility = true) {
    this.abort?.abort()
    this.abort = null
    this.styleEl?.remove()
    this.styleEl = null
    this.active = enabled
    if (!enabled) return

    this.styleEl = document.createElement('style')
    this.styleEl.id = 'mdr-god-mode-style'
    this.styleEl.textContent = '* { user-select: text !important; -webkit-user-select: text !important; }'
    document.documentElement.appendChild(this.styleEl)

    this.abort = new AbortController()
    const stop = (e: Event) => e.stopPropagation()
    for (const evt of ['copy', 'cut', 'paste', 'contextmenu', 'selectstart', 'dragstart']) {
      window.addEventListener(evt, stop, { capture: true, signal: this.abort.signal })
    }

    // Clear inline DOM0 blockers on body/document
    for (const target of [document, document.body] as (Document | HTMLElement | null)[]) {
      if (!target) continue
      ;(target as unknown as Record<string, unknown>).oncopy = null
      ;(target as unknown as Record<string, unknown>).oncut = null
      ;(target as unknown as Record<string, unknown>).oncontextmenu = null
      ;(target as unknown as Record<string, unknown>).onselectstart = null
    }

    if (spoofVisibility) {
      try {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      } catch {
        // Ignore if non-configurable
      }
      window.addEventListener('visibilitychange', stop, { capture: true, signal: this.abort.signal })
    }
    showPageToast('已解除复制限制')
  }
}

// ── 2. Distraction Control & Writable Web Patches ───────────────────────────

export function applyPatches(patches: MdrPatch[]) {
  const rules: string[] = []
  for (const p of patches) {
    if (p.kind === 'hide' && p.selector) rules.push(`${p.selector} { display: none !important; }`)
    else if (p.kind === 'css' && p.payload) rules.push(p.payload)
    else if ((p.kind === 'dom' || !p.kind) && p.selector) {
      try {
        document.querySelectorAll(p.selector).forEach((el) => {
          if (p.payload) el.textContent = p.payload
          else el.remove()
        })
      } catch {
        // Ignore invalid DOM selector
      }
    }
  }
  if (!rules.length) return
  let style = document.getElementById('mdr-user-patches') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = 'mdr-user-patches'
    document.documentElement.appendChild(style)
  }
  style.textContent = rules.join('\n')
}

export class DistractionPicker {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null

  isActive(): boolean {
    return this.overlay !== null
  }

  set(enabled: boolean) {
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return

    this.overlay = createShadowOverlay(
      'mdr-distraction-picker',
      `
        .box {
          position: fixed;
          border: 2px solid #0b57d0;
          background: rgba(11, 87, 208, 0.14);
          border-radius: 8px;
          pointer-events: none;
          transition: all 55ms ease;
        }
        .tag {
          position: absolute;
          top: -24px;
          left: 0;
          padding: 2px 8px;
          border-radius: 6px;
          background: #0b57d0;
          color: #fff;
          font: 600 11px/1.4 ui-monospace, monospace;
          white-space: nowrap;
        }
      `,
      'none',
    )
    const box = document.createElement('div')
    box.className = 'box'
    const tag = document.createElement('span')
    tag.className = 'tag'
    box.appendChild(tag)
    this.overlay.root.appendChild(box)

    let current: HTMLElement | null = null
    this.abort = new AbortController()
    window.addEventListener(
      'mousemove',
      (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
        if (!el || isMdrUiNode(el)) return
        current = el
        const r = el.getBoundingClientRect()
        box.style.left = `${r.left}px`
        box.style.top = `${r.top}px`
        box.style.width = `${r.width}px`
        box.style.height = `${r.height}px`
        tag.textContent = '点击隐藏'
      },
      { capture: true, signal: this.abort.signal },
    )

    window.addEventListener(
      'click',
      (e) => {
        if (!current) return
        e.preventDefault()
        e.stopPropagation()
        const target = current
        const selector = buildSelector(target)
        this.set(false)
        window.__mdrReportState?.()

        // Subtle dissolve animation before hiding permanently
        target.style.transition = 'opacity 180ms ease, transform 180ms ease, filter 180ms ease'
        target.style.opacity = '0'
        target.style.transform = 'scale(0.96)'
        target.style.filter = 'blur(4px)'
        window.setTimeout(() => {
          target.style.setProperty('display', 'none', 'important')
        }, 180)

        sendToHost('saveDomPatch', {
          host: location.hostname,
          kind: 'hide',
          selector,
          payload: `${selector} { display: none !important; }`,
        })
        showPageToast('已隐藏元素')
      },
      { capture: true, signal: this.abort.signal },
    )

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          this.set(false)
          window.__mdrReportState?.()
        }
      },
      { capture: true, signal: this.abort.signal },
    )
  }
}

// ── 3. Video Gestures (Double-click ±10s + Press-and-Hold 2x Speed) ─────────

export class VideoGestureController {
  private enabled = true
  private bound = false
  private osd: ShadowOverlayHandle | null = null
  private osdTimer: number | null = null
  private holdTimer: number | null = null
  private activeVideo: HTMLVideoElement | null = null
  private prevRate = 1
  private boosting = false

  constructor() {
    this.bind()
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!enabled) this.endBoost()
  }

  seekAtPoint(clientX: number, clientY: number) {
    if (!this.enabled) return
    const el = document.elementFromPoint(clientX, clientY)
    const video = el?.closest?.('video') as HTMLVideoElement | null
    if (!video) return
    const r = video.getBoundingClientRect()
    const leftHalf = clientX < r.left + r.width / 2
    const delta = leftHalf ? -10 : 10
    video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta))
    this.showOsd(video, leftHalf ? '-10s' : '+10s', 750)
  }

  private bind() {
    if (this.bound) return
    this.bound = true

    document.addEventListener(
      'dblclick',
      (e) => {
        if (!this.enabled) return
        const video = (e.target as Element | null)?.closest?.('video') as HTMLVideoElement | null
        if (!video) return
        const r = video.getBoundingClientRect()
        const leftHalf = e.clientX < r.left + r.width / 2
        const delta = leftHalf ? -10 : 10
        video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta))
        this.showOsd(video, leftHalf ? '-10s' : '+10s', 750)
      },
      { capture: true },
    )

    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.enabled || e.button !== 0) return
        const video = (e.target as Element | null)?.closest?.('video') as HTMLVideoElement | null
        if (!video || video.paused) return
        this.activeVideo = video
        this.prevRate = video.playbackRate
        this.holdTimer = window.setTimeout(() => {
          if (!this.activeVideo) return
          this.boosting = true
          this.activeVideo.playbackRate = 2.0
          this.showOsd(this.activeVideo, '2×', 0)
        }, 320)
      },
      { capture: true },
    )

    const release = () => this.endBoost()
    window.addEventListener('pointerup', release, { capture: true })
    window.addEventListener('pointercancel', release, { capture: true })
  }

  private endBoost() {
    if (this.holdTimer) {
      window.clearTimeout(this.holdTimer)
      this.holdTimer = null
    }
    if (this.boosting && this.activeVideo) {
      this.activeVideo.playbackRate = this.prevRate || 1
      this.boosting = false
      this.osd?.destroy()
      this.osd = null
    }
    this.activeVideo = null
  }

  private showOsd(video: HTMLVideoElement, text: string, ttlMs: number) {
    if (this.osdTimer) window.clearTimeout(this.osdTimer)
    const r = video.getBoundingClientRect()
    if (!this.osd) {
      this.osd = createShadowOverlay(
        'mdr-video-osd',
        `
          .badge {
            position: fixed;
            transform: translate(-50%, -50%);
            padding: 6px 14px;
            border-radius: 999px;
            background: rgba(20, 22, 26, 0.84);
            color: #fff;
            font: 600 13px/1.2 Inter, system-ui, sans-serif;
            pointer-events: none;
          }
        `,
        'none',
      )
    }
    this.osd.root.innerHTML = `<div class="badge" style="left:${r.left + r.width / 2}px;top:${r.top + Math.min(46, r.height * 0.25)}px">${escHtml(text)}</div>`
    if (ttlMs > 0) {
      this.osdTimer = window.setTimeout(() => {
        this.osd?.destroy()
        this.osd = null
      }, ttlMs)
    }
  }
}

// ── 4. Webpage Code Block Runner (Hover Run Chip) ───────────────────────────

function detectCodeLang(codeEl: HTMLElement): string {
  const cls = `${codeEl.className} ${codeEl.parentElement?.className ?? ''}`.toLowerCase()
  const m = /(?:language|lang)-([a-z0-9+#]+)/.exec(cls)
  if (m) return m[1]
  const text = codeEl.textContent ?? ''
  if (/#include\s*</.test(text)) return 'cpp'
  if (/\bfn\s+main\s*\(/.test(text)) return 'rust'
  if (/\bdef\s+\w+\s*\(/.test(text)) return 'python'
  if (/\bSELECT\b.+\bFROM\b/i.test(text)) return 'sql'
  return 'js'
}

export class CodeBlockRunner {
  private enabled = false
  private overlay: ShadowOverlayHandle | null = null
  private hoveredPre: HTMLElement | null = null
  private bound = false

  constructor() {
    this.bind()
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!enabled) this.hideChip()
  }

  inspectHovered() {
    if (!this.enabled) return
    const pre = document.querySelector<HTMLElement>('pre:hover')
    const code = pre?.querySelector('code') as HTMLElement | null
    if (!pre || !code || (code.textContent?.trim().length ?? 0) < 8) return
    if (pre === this.hoveredPre) return
    this.hoveredPre = pre
    this.showChip(pre, code)
  }

  private bind() {
    if (this.bound) return
    this.bound = true
    document.addEventListener(
      'mouseover',
      (e) => {
        if (!this.enabled) return
        const target = e.target as Element | null
        if (isMdrUiNode(target)) return
        const pre = target?.closest?.('pre') as HTMLElement | null
        const code = pre?.querySelector('code') as HTMLElement | null
        if (!pre || !code || (code.textContent?.trim().length ?? 0) < 8) return
        if (pre === this.hoveredPre) return
        this.hoveredPre = pre
        this.showChip(pre, code)
      },
      { passive: true },
    )
    window.addEventListener('scroll', () => this.hideChip(), { passive: true })
  }

  private showChip(pre: HTMLElement, codeEl: HTMLElement) {
    this.hideChip()
    const r = pre.getBoundingClientRect()
    if (r.width < 120 || r.height < 28) return
    const lang = detectCodeLang(codeEl)
    const isJs = lang === 'js' || lang === 'javascript' || lang === 'ts' || lang === 'typescript'

    this.overlay = createShadowOverlay(
      'mdr-code-runner',
      `
        .bar {
          position: fixed;
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .chip {
          height: 24px;
          padding: 0 10px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.16);
          background: rgba(24, 26, 30, 0.9);
          color: #a8c7fa;
          font: 600 11px/1 Inter, system-ui, sans-serif;
          cursor: pointer;
        }
        .chip:hover { background: #0b57d0; color: #fff; }
        .out {
          position: fixed;
          pointer-events: auto;
          max-width: min(520px, 90vw);
          max-height: 180px;
          overflow: auto;
          padding: 8px 12px;
          border-radius: 10px;
          background: #1b1c1e;
          color: #e3e3e3;
          border: 1px solid rgba(255,255,255,0.14);
          font: 12px/1.45 ui-monospace, monospace;
          white-space: pre-wrap;
          box-shadow: 0 8px 24px rgba(0,0,0,0.34);
        }
      `,
      'none',
    )

    const bar = document.createElement('div')
    bar.className = 'bar'
    bar.style.top = `${Math.max(6, r.top + 6)}px`
    bar.style.left = `${Math.max(8, r.right - 110)}px`
    bar.innerHTML = `<button class="chip" data-run="1">▶ Run ${escHtml(lang)}</button>`
    this.overlay.root.appendChild(bar)

    bar.querySelector('[data-run]')!.addEventListener('click', () => {
      const code = codeEl.textContent ?? ''
      if (isJs) {
        void this.runSandboxedJs(code, r)
      } else {
        // Explicit-click native compiler or CS Lab dispatch
        sendToHost('runCode', { language: lang, code })
        sendToHost('sendToLab', { language: lang, code })
        showPageToast('已发送至代码实验室')
      }
    })
  }

  private async runSandboxedJs(code: string, anchorRect: DOMRect) {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.style.display = 'none'
    const token = `mdr_run_${Date.now().toString(36)}`
    const stripped = code.replace(/:\s*(number|string|boolean|any|unknown|void)\b/g, '')

    const resultPromise = new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => {
        window.removeEventListener('message', onMsg)
        resolve('(timeout 2s)')
      }, 2000)
      const onMsg = (ev: MessageEvent) => {
        if (ev.data?.token !== token) return
        window.clearTimeout(timer)
        window.removeEventListener('message', onMsg)
        resolve(String(ev.data.output ?? ''))
      }
      window.addEventListener('message', onMsg)
    })

    iframe.srcdoc = `<script>
      const logs = [];
      const fmt = (v) => typeof v === 'object' ? JSON.stringify(v) : String(v);
      console.log = (...a) => logs.push(a.map(fmt).join(' '));
      console.error = (...a) => logs.push('ERR: ' + a.map(fmt).join(' '));
      try {
        const res = (0, eval)(${JSON.stringify(stripped)});
        if (res !== undefined) logs.push(fmt(res));
      } catch (err) {
        logs.push('Error: ' + (err && err.message ? err.message : String(err)));
      }
      parent.postMessage({ token: ${JSON.stringify(token)}, output: logs.join('\\n') || '(no output)' }, '*');
    <\/script>`

    document.documentElement.appendChild(iframe)
    const output = await resultPromise
    iframe.remove()

    if (!this.overlay) return
    const prevOut = this.overlay.root.querySelector('.out')
    prevOut?.remove()
    const out = document.createElement('div')
    out.className = 'out'
    out.style.left = `${Math.max(12, anchorRect.left)}px`
    out.style.top = `${Math.min(window.innerHeight - 120, anchorRect.bottom + 6)}px`
    out.textContent = output
    out.title = 'Click to dismiss'
    out.addEventListener('click', () => out.remove())
    this.overlay.root.appendChild(out)
  }

  private hideChip() {
    this.hoveredPre = null
    this.overlay?.destroy()
    this.overlay = null
  }
}

// ── 5. 10s Active Dwell Full-Text Extractor (SQLite FTS5) ───────────────────

export class DwellTextExtractor {
  private enabled = true
  private dwellMs = 0
  private lastUrl = ''
  private sentUrls = new Set<string>()
  private timer: number | null = null

  constructor() {
    this.start()
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
  }

  private start() {
    if (this.timer) return
    this.lastUrl = cleanUrl(location.href)
    this.timer = window.setInterval(() => {
      if (!this.enabled) return
      const curUrl = cleanUrl(location.href)
      if (curUrl !== this.lastUrl) {
        this.lastUrl = curUrl
        this.dwellMs = 0
      }
      if (this.sentUrls.has(curUrl)) return
      if (document.visibilityState !== 'visible') return

      this.dwellMs += 1000
      if (this.dwellMs >= 10_000) {
        this.sentUrls.add(curUrl)
        const snippet = this.extractCleanBodyText(16_384)
        if (snippet.length >= 40) {
          sendToHost('reportDwellText', {
            url: curUrl,
            title: document.title || location.hostname,
            snippet,
          })
        }
      }
    }, 1000)
  }

  extractCleanBodyText(maxBytes = 16_384): string {
    const root = document.querySelector('article, main, [role="main"]') || document.body
    if (!root) return ''
    const raw = (root as HTMLElement).innerText || root.textContent || ''
    return raw.replace(/\s+/g, ' ').trim().slice(0, maxBytes)
  }
}
