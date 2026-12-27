import {
  createShadowOverlay,
  deepActiveElement,
  deepQuerySelectorAll,
  isEditableTarget,
  sendToHost,
  type ShadowOverlayHandle,
} from './bridge'

const HINT_KEYS = 'asdfghjklqwertyuiopzxcvbnm'
const CLICKABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [role="button"], [role="link"], [role="tab"], [tabindex]:not([tabindex="-1"])'

export class VimNavigator {
  private enabled = true
  private hintOverlay: ShadowOverlayHandle | null = null
  private hintAbort: AbortController | null = null
  private hintBgMode = false
  private lastGTime = 0
  private bound = false

  constructor() {
    this.bind()
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!enabled) this.setHints(false)
  }

  private bind() {
    if (this.bound || window.__mdrRegisterModule) return
    this.bound = true
    window.addEventListener('keydown', (e) => this.onKeyDown(e), { capture: true })
    window.addEventListener('keydown', (e) => this.onEscapeBubble(e))
  }

  private onEscapeBubble(e: KeyboardEvent) {
    if (!this.enabled || this.hintOverlay) return
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const active = deepActiveElement() as HTMLElement | null
    if (active && active.tagName !== 'SELECT' && isEditableTarget(active)) {
      active.blur()
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (!this.enabled) return
    if (this.hintOverlay) return // Hints listener owns keys while active
    if (e.isComposing || e.keyCode === 229) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Escape') return

    if (isEditableTarget(e.target)) return

    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault()
      e.stopPropagation()
      this.setHints(true, e.key === 'F')
      return
    }

    if (e.key === 'j') {
      e.preventDefault()
      window.scrollBy({ top: 110, behavior: 'smooth' })
    } else if (e.key === 'k') {
      e.preventDefault()
      window.scrollBy({ top: -110, behavior: 'smooth' })
    } else if (e.key === 'H') {
      e.preventDefault()
      history.back()
    } else if (e.key === 'L') {
      e.preventDefault()
      history.forward()
    } else if (e.key === 'G') {
      e.preventDefault()
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })
    } else if (e.key === 'g') {
      const now = Date.now()
      if (now - this.lastGTime < 400) {
        e.preventDefault()
        this.lastGTime = 0
        window.scrollTo({ top: 0, behavior: 'smooth' })
      } else {
        this.lastGTime = now
      }
    }
  }

  private generateLabels(count: number): string[] {
    const labels: string[] = []
    const n = HINT_KEYS.length
    if (count <= n) {
      for (let i = 0; i < count; i++) labels.push(HINT_KEYS[i])
      return labels
    }
    for (let i = 0; i < count && labels.length < 260; i++) {
      const a = HINT_KEYS[Math.floor(i / n) % n]
      const b = HINT_KEYS[i % n]
      labels.push(a + b)
    }
    return labels
  }

  setHints(active: boolean, openInBackground = false) {
    this.hintAbort?.abort()
    this.hintAbort = null
    this.hintOverlay?.destroy()
    this.hintOverlay = null
    if (!active) return

    this.hintBgMode = openInBackground
    const all = deepQuerySelectorAll<HTMLElement>(CLICKABLE_SELECTOR)
    const visible = all.filter((el) => {
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) return false
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return false
      const cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
    })

    if (!visible.length) return

    const targets = visible.slice(0, 180)
    const labels = this.generateLabels(targets.length)
    const map = new Map<string, { el: HTMLElement; badge: HTMLSpanElement }>()

    this.hintOverlay = createShadowOverlay(
      'mdr-vim-hints',
      `
        .hint {
          position: fixed;
          padding: 1px 5px;
          border-radius: 5px;
          background: #ffdf9e;
          color: #1f1f1f;
          border: 1px solid #9a5b00;
          box-shadow: 0 1px 4px rgba(0,0,0,0.22);
          font: 700 11px/1.35 var(--mdr-font-mono, monospace);
          letter-spacing: 0.04em;
          text-transform: uppercase;
        }
        .hint.dim { opacity: 0.14; }
        .hint .typed { color: #9a5b00; opacity: 0.55; }
      `,
      'none',
    )

    targets.forEach((el, idx) => {
      const label = labels[idx]
      const r = el.getBoundingClientRect()
      const badge = document.createElement('span')
      badge.className = 'hint'
      badge.textContent = label
      badge.style.left = `${Math.max(2, Math.min(window.innerWidth - 28, r.left))}px`
      badge.style.top = `${Math.max(2, Math.min(window.innerHeight - 20, r.top))}px`
      this.hintOverlay!.root.appendChild(badge)
      map.set(label, { el, badge })
    })

    let buf = ''
    this.hintAbort = new AbortController()
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          this.setHints(false)
          return
        }
        if (e.key === 'Backspace') {
          e.preventDefault()
          e.stopPropagation()
          buf = buf.slice(0, -1)
          updateVisuals()
          return
        }
        if (e.key.length === 1 && /^[a-z]$/i.test(e.key)) {
          e.preventDefault()
          e.stopPropagation()
          buf += e.key.toLowerCase()
          const exact = map.get(buf)
          if (exact) {
            const target = exact.el
            const bg = this.hintBgMode
            this.setHints(false)
            this.activateElement(target, bg)
            return
          }
          const anyMatch = Array.from(map.keys()).some((k) => k.startsWith(buf))
          if (!anyMatch) {
            this.setHints(false)
          } else {
            updateVisuals()
          }
        }
      },
      { capture: true, signal: this.hintAbort.signal },
    )

    const updateVisuals = () => {
      for (const [label, entry] of map) {
        if (label.startsWith(buf)) {
          entry.badge.classList.remove('dim')
          entry.badge.innerHTML = `<span class="typed">${buf}</span>${label.slice(buf.length)}`
        } else {
          entry.badge.classList.add('dim')
        }
      }
    }
  }

  private activateElement(el: HTMLElement, background: boolean) {
    const link = el.closest('a[href]') as HTMLAnchorElement | null
    if (background && link?.href) {
      sendToHost('superDrag', { kind: 'link', text: link.textContent?.trim() ?? '', url: link.href, direction: 'U' })
      return
    }
    el.focus()
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return
    el.click()
  }
}
