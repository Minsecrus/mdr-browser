import {
  MDR_UI_ATTR,
  copyClipboard,
  createShadowOverlay,
  escHtml,
  isMdrUiNode,
  showPageToast,
  type ShadowOverlayHandle,
} from './bridge'

// ── 1. Tear-Off DOM Selector (Document PiP / Floating Window) ───────────────

export class TearOffDomController {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null

  isPickerActive(): boolean {
    return this.overlay !== null
  }

  picker(enabled: boolean) {
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return

    this.overlay = createShadowOverlay(
      'mdr-tearoff-picker',
      `
        .box {
          position: fixed;
          border: 2px solid #8e24aa;
          background: rgba(142, 36, 170, 0.14);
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
          background: #8e24aa;
          color: #fff;
          font: 600 11px/1.4 ui-monospace, monospace;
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
        tag.textContent = '点击浮窗弹出'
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
        this.picker(false)
        window.__mdrReportState?.()
        void this.tearOffNode(target)
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          this.picker(false)
          window.__mdrReportState?.()
        }
      },
      { capture: true, signal: this.abort.signal },
    )
  }

  async tearOffSelector(selector?: string): Promise<boolean> {
    if (!selector) {
      this.picker(true)
      return true
    }
    const el = document.querySelector<HTMLElement>(selector)
    if (!el) return false
    return this.tearOffNode(el)
  }

  private async tearOffNode(el: HTMLElement): Promise<boolean> {
    const rect = el.getBoundingClientRect()
    const width = Math.max(300, Math.min(900, Math.round(rect.width + 24)))
    const height = Math.max(220, Math.min(720, Math.round(rect.height + 24)))

    type DocPip = { requestWindow: (opts: { width: number; height: number }) => Promise<Window> }
    const docPip = (window as unknown as { documentPictureInPicture?: DocPip }).documentPictureInPicture

    let pipWin: Window | null = null
    try {
      if (docPip?.requestWindow) {
        pipWin = await docPip.requestWindow({ width, height })
      } else {
        pipWin = window.open('', '_blank', `popup,width=${width},height=${height}`)
      }
    } catch {
      pipWin = window.open('', '_blank', `popup,width=${width},height=${height}`)
    }

    if (!pipWin) {
      showPageToast('浮窗被拦截')
      return false
    }

    // Clone stylesheets into floating window
    for (const sheet of Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))) {
      if (sheet.id?.startsWith('mdr-')) continue
      try {
        pipWin.document.head.appendChild(sheet.cloneNode(true))
      } catch {
        // Ignore cross-origin clone errors
      }
    }
    pipWin.document.title = `PiP · ${document.title}`
    pipWin.document.body.style.cssText = 'margin:0;padding:8px;overflow:auto;'

    const parent = el.parentNode
    const placeholder = document.createComment('mdr-tearoff-placeholder')
    if (parent) parent.insertBefore(placeholder, el)

    pipWin.document.body.appendChild(el)

    let restored = false
    const restore = () => {
      if (restored) return
      restored = true
      if (placeholder.parentNode) {
        placeholder.parentNode.insertBefore(el, placeholder)
        placeholder.remove()
      }
    }
    pipWin.addEventListener('pagehide', restore)
    pipWin.addEventListener('beforeunload', restore)
    return true
  }
}

// ── 2. Single-File Offline Saver & Asset Extractor ──────────────────────────

async function imageToDataUrl(img: HTMLImageElement): Promise<string | null> {
  try {
    if (!img.complete || img.naturalWidth === 0) return null
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

export async function saveSingleFileOffline(): Promise<void> {
  showPageToast('正在打包离线页面…')
  const clone = document.documentElement.cloneNode(true) as HTMLElement
  clone.querySelectorAll(`[${MDR_UI_ATTR}], script`).forEach((n) => n.remove())

  // Inline accessible stylesheets
  const inlinedCss: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n')
      if (rules) inlinedCss.push(rules)
    } catch {
      // Cross-origin stylesheet remains linked
    }
  }
  if (inlinedCss.length) {
    const style = document.createElement('style')
    style.textContent = inlinedCss.join('\n')
    clone.querySelector('head')?.appendChild(style)
  }

  // Inline same-origin images
  const liveImgs = Array.from(document.querySelectorAll<HTMLImageElement>('img'))
  const cloneImgs = Array.from(clone.querySelectorAll<HTMLImageElement>('img'))
  const count = Math.min(liveImgs.length, cloneImgs.length, 60)
  for (let i = 0; i < count; i++) {
    const dataUrl = await imageToDataUrl(liveImgs[i])
    if (dataUrl) {
      cloneImgs[i].src = dataUrl
      cloneImgs[i].removeAttribute('srcset')
    }
  }

  const html = `<!doctype html>\n${clone.outerHTML}`
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const safeName = (document.title || location.hostname).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
  a.href = url
  a.download = `${safeName}.html`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
  showPageToast('已保存离线页面')
}

interface ExtractedAsset {
  kind: 'images' | 'svg' | 'fonts' | 'media'
  label: string
  url: string
  preview?: string
}

export class AssetExtractorDrawer {
  private overlay: ShadowOverlayHandle | null = null
  private tab: ExtractedAsset['kind'] = 'images'

  set(enabled: boolean) {
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return

    const assets = this.collectAssets()
    this.overlay = createShadowOverlay(
      'mdr-asset-extractor',
      `
        .drawer {
          position: fixed;
          top: 14px;
          right: 14px;
          bottom: 14px;
          width: min(360px, 92vw);
          pointer-events: auto;
          border-radius: 18px;
          background: #1f2023;
          color: #e8eaed;
          border: 1px solid rgba(255,255,255,0.14);
          box-shadow: 0 14px 36px rgba(0,0,0,0.45);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          font-size: 12.5px;
        }
        .head { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,0.1); }
        .tabs { display: flex; gap: 4px; padding: 8px 12px; border-bottom: 1px solid rgba(255,255,255,0.08); }
        .tab { border: 0; height: 26px; padding: 0 10px; border-radius: 999px; background: transparent; color: #9aa0a6; font-size: 11.5px; cursor: pointer; }
        .tab.active { background: #0842a0; color: #d3e3fd; font-weight: 600; }
        .body { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
        .item { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 10px; background: #282a2d; }
        .thumb { width: 42px; height: 42px; object-fit: contain; border-radius: 6px; background: #131314; flex: none; }
        .meta { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .btn { height: 24px; padding: 0 9px; border-radius: 999px; border: 0; background: #0b57d0; color: #fff; font-size: 11px; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
        .x { border: 0; background: none; color: #9aa0a6; font-size: 18px; cursor: pointer; }
      `,
      'none',
    )

    const render = () => {
      if (!this.overlay) return
      const filtered = assets.filter((a) => a.kind === this.tab)
      const countOf = (k: ExtractedAsset['kind']) => assets.filter((a) => a.kind === k).length
      const tabLabel: Record<ExtractedAsset['kind'], string> = {
        images: '图片',
        svg: 'SVG',
        fonts: '字体',
        media: '媒体',
      }
      this.overlay.root.innerHTML = `
        <div class="drawer">
          <div class="head">
            <strong>页面资源 (${assets.length})</strong>
            <div style="display:flex;gap:6px;align-items:center">
              <button class="btn" data-save-html="1">保存离线页</button>
              <button class="x" data-close="1">×</button>
            </div>
          </div>
          <div class="tabs">
            ${(['images', 'svg', 'fonts', 'media'] as const)
              .map(
                (k) => `<button class="tab ${this.tab === k ? 'active' : ''}" data-t="${k}">${tabLabel[k]} (${countOf(k)})</button>`,
              )
              .join('')}
          </div>
          <div class="body">
            ${
              filtered.length
                ? filtered
                    .map(
                      (a, idx) => `
                        <div class="item">
                          ${a.preview ? `<img class="thumb" src="${escHtml(a.preview)}" />` : ''}
                          <div class="meta" title="${escHtml(a.url)}">${escHtml(a.label)}</div>
                          <button class="btn" data-dl="${idx}">↓</button>
                        </div>
                      `,
                    )
                    .join('')
                : `<div style="text-align:center;opacity:.6;padding:24px">暂无资源</div>`
            }
          </div>
        </div>
      `

      const root = this.overlay.root
      root.querySelector('[data-close]')!.addEventListener('click', () => this.set(false))
      root.querySelector('[data-save-html]')!.addEventListener('click', () => void saveSingleFileOffline())
      root.querySelectorAll<HTMLButtonElement>('[data-t]').forEach((b) => {
        b.addEventListener('click', () => {
          this.tab = b.dataset.t as ExtractedAsset['kind']
          render()
        })
      })
      root.querySelectorAll<HTMLButtonElement>('[data-dl]').forEach((b) => {
        b.addEventListener('click', () => {
          const item = filtered[Number(b.dataset.dl)]
          if (!item) return
          const a = document.createElement('a')
          a.href = item.url
          a.download = item.label.replace(/[\\/:*?"<>|]/g, '_')
          a.target = '_blank'
          a.click()
          void copyClipboard(item.url)
        })
      })
    }

    render()
  }

  private collectAssets(): ExtractedAsset[] {
    const out: ExtractedAsset[] = []
    const seen = new Set<string>()
    const push = (item: ExtractedAsset) => {
      if (seen.has(item.url)) return
      seen.add(item.url)
      out.push(item)
    }

    // Images
    document.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (isMdrUiNode(img)) return
      const src = img.currentSrc || img.src
      if (!src) return
      const name = src.split('/').pop()?.split('?')[0] || `image-${img.naturalWidth}x${img.naturalHeight}.png`
      push({ kind: 'images', label: `${name} (${img.naturalWidth}×${img.naturalHeight})`, url: src, preview: src })
    })

    // Background images
    for (const el of Array.from(document.querySelectorAll('*')).slice(0, 350)) {
      if (isMdrUiNode(el)) continue
      const bg = getComputedStyle(el).backgroundImage
      const m = /url\(["']?(https?:\/\/[^"')]+)["']?\)/.exec(bg)
      if (m) push({ kind: 'images', label: m[1].split('/').pop()?.split('?')[0] || 'bg-image', url: m[1], preview: m[1] })
    }

    // Inline SVGs
    document.querySelectorAll<SVGSVGElement>('svg').forEach((svg, idx) => {
      if (isMdrUiNode(svg)) return
      const r = svg.getBoundingClientRect()
      if (r.width < 10 || r.height < 10) return
      const xml = new XMLSerializer().serializeToString(svg)
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
      push({ kind: 'svg', label: `icon-${idx + 1}.svg (${Math.round(r.width)}×${Math.round(r.height)})`, url: dataUrl, preview: dataUrl })
    })

    // Fonts from @font-face rules
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          if (rule instanceof CSSFontFaceRule) {
            const src = rule.style.getPropertyValue('src')
            const m = /url\(["']?([^"')]+)["']?\)/.exec(src)
            if (m) {
              const abs = new URL(m[1], sheet.href || location.href).toString()
              const fam = rule.style.getPropertyValue('font-family').replace(/["']/g, '') || 'font'
              push({ kind: 'fonts', label: `${fam} (${abs.split('/').pop()?.split('?')[0] || 'font'})`, url: abs })
            }
          }
        }
      } catch {
        // Ignore cross-origin stylesheet
      }
    }

    // Video / Audio media
    document.querySelectorAll<HTMLMediaElement>('video, audio, video source, audio source').forEach((el, idx) => {
      const src = (el as HTMLMediaElement).currentSrc || el.getAttribute('src')
      if (!src) return
      const abs = new URL(src, location.href).toString()
      push({ kind: 'media', label: abs.split('/').pop()?.split('?')[0] || `media-${idx + 1}`, url: abs })
    })

    return out
  }
}

// ── 3. DOM Physics Destruction Mode (2D Gravity + Drag & Smash) ─────────────

interface PhysicsBody {
  el: HTMLElement
  origStyle: string
  x: number
  y: number
  w: number
  h: number
  vx: number
  vy: number
  angle: number
  omega: number
  mass: number
}

export class DomPhysicsDestruction {
  private active = false
  private bodies: PhysicsBody[] = []
  private rafId: number | null = null
  private abort: AbortController | null = null
  private hud: ShadowOverlayHandle | null = null
  private dragged: PhysicsBody | null = null
  private dragOffset = { x: 0, y: 0 }
  private lastPointer = { x: 0, y: 0, t: 0 }

  isActive(): boolean {
    return this.active
  }

  toggle(force?: boolean) {
    const next = force === undefined ? !this.active : force
    if (next) this.start()
    else this.stop()
  }

  private start() {
    if (this.active) return
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>('img, button, h1, h2, h3, p, article, section, aside, li, blockquote, pre, iframe, video, .card'),
    ).filter((el) => {
      if (isMdrUiNode(el)) return false
      const r = el.getBoundingClientRect()
      return (
        r.width >= 32 &&
        r.height >= 20 &&
        r.width <= window.innerWidth * 0.85 &&
        r.height <= window.innerHeight * 0.65 &&
        r.bottom > 0 &&
        r.top < window.innerHeight &&
        r.right > 0 &&
        r.left < window.innerWidth
      )
    })

    // Pick non-overlapping leaf-ish blocks capped at 48 for smooth 60fps
    const chosen: HTMLElement[] = []
    for (const el of candidates) {
      if (chosen.some((p) => p.contains(el) || el.contains(p))) continue
      chosen.push(el)
      if (chosen.length >= 48) break
    }
    if (!chosen.length) {
      showPageToast('当前视口无可操作元素')
      return
    }

    this.active = true
    const rects = chosen.map((el) => el.getBoundingClientRect())
    this.bodies = chosen.map((el, i) => {
      const r = rects[i]
      const origStyle = el.getAttribute('style') ?? ''
      el.style.position = 'fixed'
      el.style.left = '0'
      el.style.top = '0'
      el.style.width = `${r.width}px`
      el.style.height = `${r.height}px`
      el.style.margin = '0'
      el.style.zIndex = '2147483640'
      el.style.cursor = 'grab'
      el.style.userSelect = 'none'
      el.style.willChange = 'transform'
      return {
        el,
        origStyle,
        x: r.left,
        y: r.top,
        w: r.width,
        h: r.height,
        vx: (Math.random() - 0.5) * 4,
        vy: -Math.random() * 2,
        angle: 0,
        omega: (Math.random() - 0.5) * 0.04,
        mass: Math.max(1, (r.width * r.height) / 10000),
      }
    })

    this.hud = createShadowOverlay(
      'mdr-physics-hud',
      `
        .pill {
          position: fixed;
          top: 14px;
          left: 50%;
          transform: translateX(-50%);
          pointer-events: auto;
          padding: 7px 14px;
          border-radius: 999px;
          background: rgba(24,26,30,0.92);
          color: #fff;
          font-size: 12px;
          display: inline-flex;
          align-items: center;
          gap: 10px;
          box-shadow: 0 6px 20px rgba(0,0,0,0.35);
        }
        button {
          border: 0;
          height: 24px;
          padding: 0 10px;
          border-radius: 999px;
          background: #0b57d0;
          color: #fff;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
        }
      `,
      'none',
    )
    this.hud.root.innerHTML = `<div class="pill"><button id="phys-rst">还原 (Esc)</button></div>`
    this.hud.root.querySelector('#phys-rst')!.addEventListener('click', () => {
      this.stop()
      window.__mdrReportState?.()
    })

    this.abort = new AbortController()
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (isMdrUiNode(e.target as Node)) return
        const hit = this.bodies.find((b) => b.el === e.target || b.el.contains(e.target as Node))
        if (!hit) return
        e.preventDefault()
        this.dragged = hit
        this.dragOffset = { x: e.clientX - hit.x, y: e.clientY - hit.y }
        this.lastPointer = { x: e.clientX, y: e.clientY, t: performance.now() }
        hit.vx = 0
        hit.vy = 0
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'pointermove',
      (e) => {
        if (!this.dragged) return
        const now = performance.now()
        const dt = Math.max(8, now - this.lastPointer.t)
        this.dragged.x = e.clientX - this.dragOffset.x
        this.dragged.y = e.clientY - this.dragOffset.y
        this.dragged.vx = ((e.clientX - this.lastPointer.x) / dt) * 16
        this.dragged.vy = ((e.clientY - this.lastPointer.y) / dt) * 16
        this.lastPointer = { x: e.clientX, y: e.clientY, t: now }
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'pointerup',
      () => {
        this.dragged = null
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          this.stop()
          window.__mdrReportState?.()
        }
      },
      { capture: true, signal: this.abort.signal },
    )

    const step = () => {
      if (!this.active) return
      const W = window.innerWidth
      const H = window.innerHeight
      const gravity = 0.58
      const restitution = 0.52

      for (const b of this.bodies) {
        if (b !== this.dragged) {
          b.vy += gravity
          b.vx *= 0.992
          b.x += b.vx
          b.y += b.vy
          b.angle += b.omega
          b.omega *= 0.97
        }

        // Floor / ceiling / wall collisions
        if (b.y + b.h > H) {
          b.y = H - b.h
          b.vy = -Math.abs(b.vy) * restitution
          b.vx *= 0.88
          b.omega *= 0.85
          if (Math.abs(b.vy) < 0.7) b.vy = 0
        }
        if (b.y < 0) {
          b.y = 0
          b.vy = Math.abs(b.vy) * restitution
        }
        if (b.x < 0) {
          b.x = 0
          b.vx = Math.abs(b.vx) * restitution
        }
        if (b.x + b.w > W) {
          b.x = W - b.w
          b.vx = -Math.abs(b.vx) * restitution
        }
      }

      // Pairwise AABB impulse collision
      for (let i = 0; i < this.bodies.length; i++) {
        const a = this.bodies[i]
        for (let j = i + 1; j < this.bodies.length; j++) {
          const b = this.bodies[j]
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
          if (ox <= 0 || oy <= 0) continue

          const totalMass = a.mass + b.mass
          if (ox < oy) {
            const sign = a.x + a.w / 2 < b.x + b.w / 2 ? -1 : 1
            if (a !== this.dragged) a.x += sign * ox * (b.mass / totalMass)
            if (b !== this.dragged) b.x -= sign * ox * (a.mass / totalMass)
            const relVx = a.vx - b.vx
            const imp = (relVx * (1 + restitution)) / (1 / a.mass + 1 / b.mass)
            if (a !== this.dragged) a.vx -= imp / a.mass
            if (b !== this.dragged) b.vx += imp / b.mass
            a.omega += sign * 0.008
            b.omega -= sign * 0.008
          } else {
            const sign = a.y + a.h / 2 < b.y + b.h / 2 ? -1 : 1
            if (a !== this.dragged) a.y += sign * oy * (b.mass / totalMass)
            if (b !== this.dragged) b.y -= sign * oy * (a.mass / totalMass)
            const relVy = a.vy - b.vy
            const imp = (relVy * (1 + restitution)) / (1 / a.mass + 1 / b.mass)
            if (a !== this.dragged) a.vy -= imp / a.mass
            if (b !== this.dragged) b.vy += imp / b.mass
          }
        }
      }

      for (const b of this.bodies) {
        b.el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px, 0) rotate(${b.angle.toFixed(3)}rad)`
      }

      this.rafId = requestAnimationFrame(step)
    }

    this.rafId = requestAnimationFrame(step)
  }

  stop() {
    this.active = false
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.abort?.abort()
    this.abort = null
    this.hud?.destroy()
    this.hud = null
    this.dragged = null
    for (const b of this.bodies) {
      if (b.origStyle) b.el.setAttribute('style', b.origStyle)
      else b.el.removeAttribute('style')
    }
    this.bodies = []
  }
}
