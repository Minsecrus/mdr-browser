import { createShadowOverlay, sendToHost, type ShadowOverlayHandle } from './bridge'

const GESTURE_LABELS: Record<string, string> = {
  L: '后退',
  R: '前进',
  U: '顶部',
  D: '底部',
  DR: '关闭标签页',
  DU: '刷新',
  UD: '恢复关闭',
  UL: '上一标签页',
  UR: '下一标签页',
  DL: '新建标签页',
}

export interface SuperDragPayload {
  kind: 'link' | 'text' | 'image'
  text: string
  url: string
}

export class MouseGestureAndSuperDrag {
  private gesturesEnabled = true
  private superDragEnabled = true
  private bound = false

  private tracking = false
  private suppressContext = false
  private points: { x: number; y: number }[] = []
  private dirs: string[] = []
  private lastAnchor = { x: 0, y: 0 }
  private overlay: ShadowOverlayHandle | null = null

  private dragStart = { x: 0, y: 0 }
  private dragPayload: SuperDragPayload | null = null

  constructor() {
    this.bind()
  }

  setGesturesEnabled(enabled: boolean) {
    this.gesturesEnabled = enabled
    if (!enabled) {
      this.tracking = false
      this.clearGestureUi()
    }
  }

  setSuperDragEnabled(enabled: boolean) {
    this.superDragEnabled = enabled
    if (!enabled) this.dragPayload = null
  }

  /** Seeds a right-button gesture initiated right before this lazy module finished loading. */
  seedGesture(x: number, y: number) {
    if (!this.gesturesEnabled) return
    this.tracking = true
    this.suppressContext = false
    this.points = [{ x, y }]
    this.dirs = []
    this.lastAnchor = { x, y }
  }

  /** Seeds a super-drag initiated right before this lazy module finished loading. */
  seedSuperDrag(x: number, y: number, payload: SuperDragPayload) {
    if (!this.superDragEnabled) return
    this.dragStart = { x, y }
    this.dragPayload = payload
  }

  private bind() {
    if (this.bound) return
    this.bound = true

    window.addEventListener(
      'mousedown',
      (e) => {
        if (!this.gesturesEnabled || e.button !== 2) return
        this.seedGesture(e.clientX, e.clientY)
      },
      { capture: true },
    )

    window.addEventListener(
      'mousemove',
      (e) => {
        if (!this.tracking) return
        if ((e.buttons & 2) === 0) {
          this.tracking = false
          this.clearGestureUi()
          return
        }
        const dx = e.clientX - this.lastAnchor.x
        const dy = e.clientY - this.lastAnchor.y
        if (Math.hypot(dx, dy) < 18) return

        this.points.push({ x: e.clientX, y: e.clientY })
        this.lastAnchor = { x: e.clientX, y: e.clientY }

        const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'R' : 'L') : dy > 0 ? 'D' : 'U'
        if (this.dirs[this.dirs.length - 1] !== dir && this.dirs.length < 4) {
          this.dirs.push(dir)
        }
        if (this.dirs.length > 0) {
          this.suppressContext = true
          this.drawGestureOverlay()
        }
      },
      { capture: true },
    )

    window.addEventListener(
      'mouseup',
      (e) => {
        if (!this.tracking || e.button !== 2) return
        this.tracking = false
        const gesture = this.dirs.join('')
        this.clearGestureUi()
        if (gesture) this.dispatchGesture(gesture)
      },
      { capture: true },
    )

    window.addEventListener(
      'contextmenu',
      (e) => {
        if (this.suppressContext) {
          e.preventDefault()
          e.stopPropagation()
          this.suppressContext = false
        }
      },
      { capture: true },
    )

    window.addEventListener(
      'dragstart',
      (e) => {
        if (!this.superDragEnabled) return
        this.dragStart = { x: e.clientX, y: e.clientY }
        this.dragPayload = null

        const target = e.target as Element | null
        const img = target?.closest?.('img') as HTMLImageElement | null
        const link = target?.closest?.('a[href]') as HTMLAnchorElement | null
        const selText = window.getSelection()?.toString().trim() ?? ''

        if (img && img.src && !selText) {
          this.dragPayload = { kind: 'image', text: img.alt || '', url: img.currentSrc || img.src }
        } else if (link && link.href && !selText) {
          this.dragPayload = { kind: 'link', text: link.textContent?.trim() || '', url: link.href }
        } else if (selText) {
          this.dragPayload = { kind: 'text', text: selText, url: '' }
        }
      },
      { capture: true },
    )

    window.addEventListener('dragover', (e) => {
      if (this.superDragEnabled && this.dragPayload) {
        const target = e.target as HTMLElement | null
        if (!target?.closest?.('input, textarea, [contenteditable="true"]')) {
          e.preventDefault()
        }
      }
    })

    window.addEventListener('drop', (e) => {
      if (!this.superDragEnabled || !this.dragPayload) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) {
        this.dragPayload = null
        return
      }
      const dx = e.clientX - this.dragStart.x
      const dy = e.clientY - this.dragStart.y
      if (Math.hypot(dx, dy) < 28) {
        this.dragPayload = null
        return
      }
      e.preventDefault()
      const direction = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'R' : 'L') : dy > 0 ? 'D' : 'U'
      const payload = this.dragPayload
      this.dragPayload = null
      sendToHost('superDrag', { ...payload, direction })

      if (!window.__mdrHost) {
        if (payload.kind === 'link') window.open(payload.url, '_blank', 'noopener')
        else if (payload.kind === 'text')
          window.open(`https://www.google.com/search?q=${encodeURIComponent(payload.text)}`, '_blank', 'noopener')
        else if (payload.kind === 'image') window.open(payload.url, '_blank', 'noopener')
      }
    })

    window.addEventListener('dragend', () => {
      this.dragPayload = null
    })
  }

  private drawGestureOverlay() {
    if (!this.overlay) {
      this.overlay = createShadowOverlay(
        'mdr-mouse-gesture',
        `
          svg { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; }
          .pill {
            position: fixed;
            left: 50%;
            top: 42%;
            transform: translate(-50%, -50%);
            padding: 8px 16px;
            border-radius: 999px;
            background: rgba(24, 26, 30, 0.88);
            color: #f3f6fc;
            font-size: 13px;
            font-weight: 600;
            letter-spacing: 0.04em;
            box-shadow: 0 6px 20px rgba(0,0,0,0.28);
            display: inline-flex;
            align-items: center;
          }
        `,
        'none',
      )
    }

    const d = this.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
    const code = this.dirs.join('')
    const label = GESTURE_LABELS[code] || ''
    this.overlay.root.innerHTML = `
      <svg viewBox="0 0 ${window.innerWidth} ${window.innerHeight}">
        <path d="${d}" fill="none" stroke="#1a73e8" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" />
      </svg>
      ${label ? `<div class="pill"><span>${label}</span></div>` : ''}
    `
  }

  private clearGestureUi() {
    this.overlay?.destroy()
    this.overlay = null
  }

  private dispatchGesture(gesture: string) {
    sendToHost('mouseGesture', { gesture })
    if (gesture === 'L') history.back()
    else if (gesture === 'R') history.forward()
    else if (gesture === 'U') window.scrollTo({ top: 0, behavior: 'smooth' })
    else if (gesture === 'D') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })
    else if (gesture === 'DU') location.reload()
  }
}
