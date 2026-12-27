import {
  copyClipboard,
  createShadowOverlay,
  deepQuerySelectorAll,
  escHtml,
  isMdrUiNode,
  sendToHost,
  showPageToast,
  type ShadowOverlayHandle,
} from './bridge'
import { apcaContrast, formatColorAll, parseCssRgb, rgbToHex, wcagContrast } from './color-math'
import type { DesignTokenSnapshot } from './types'

// ── 1. Native EyeDropper (HEX / RGB / HSL / OKLCH) ──────────────────────────

let colorChipHandle: ShadowOverlayHandle | null = null

export async function runEyeDropper(): Promise<string | null> {
  const Ctor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } })
    .EyeDropper
  if (!Ctor) {
    showPageToast('当前页面不支持取色')
    return null
  }
  try {
    const res = await new Ctor().open()
    const fmt = formatColorAll(res.sRGBHex)
    sendToHost('agentResult', { kind: 'eyeDropper', data: fmt })
    showColorResultChip(fmt)
    return fmt.hex
  } catch {
    return null
  }
}

function showColorResultChip(fmt: { hex: string; rgb: string; hsl: string; oklch: string }) {
  colorChipHandle?.destroy()
  colorChipHandle = createShadowOverlay(
    'mdr-eyedropper-chip',
    `
      .card {
        position: fixed;
        right: 18px;
        bottom: 18px;
        pointer-events: auto;
        width: 268px;
        padding: 12px;
        border-radius: 14px;
        background: #1f2023;
        color: #e8eaed;
        border: 1px solid rgba(255,255,255,0.14);
        box-shadow: 0 10px 28px rgba(0,0,0,0.38);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sw { width: 28px; height: 28px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); }
      .row {
        width: 100%;
        border: 0;
        border-radius: 8px;
        padding: 5px 8px;
        background: rgba(255,255,255,0.06);
        color: #e8eaed;
        font: 11.5px/1.3 ui-monospace, monospace;
        text-align: left;
        cursor: pointer;
      }
      .row:hover { background: rgba(168,199,250,0.2); }
      .x { border: 0; background: none; color: #9aa0a6; font-size: 16px; cursor: pointer; }
    `,
    'none',
  )

  colorChipHandle.root.innerHTML = `
    <div class="card">
      <div class="top">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="sw" style="background:${fmt.hex}"></span>
          <strong style="font-size:13px">${fmt.hex}</strong>
        </div>
        <button class="x" data-close="1">×</button>
      </div>
      <button class="row" data-cp="${escHtml(fmt.hex)}">${escHtml(fmt.hex)}</button>
      <button class="row" data-cp="${escHtml(fmt.rgb)}">${escHtml(fmt.rgb)}</button>
      <button class="row" data-cp="${escHtml(fmt.hsl)}">${escHtml(fmt.hsl)}</button>
      <button class="row" data-cp="${escHtml(fmt.oklch)}">${escHtml(fmt.oklch)}</button>
    </div>
  `
  colorChipHandle.root.addEventListener('click', (e) => {
    const t = e.target as Element
    if (t.closest('[data-close]')) {
      colorChipHandle?.destroy()
      colorChipHandle = null
      return
    }
    const cp = t.closest<HTMLElement>('[data-cp]')
    if (cp) {
      void copyClipboard(cp.dataset.cp!)
      showPageToast('已复制')
    }
  })
}

// ── 2. Design Token Extractor ───────────────────────────────────────────────

let tokenDrawerHandle: ShadowOverlayHandle | null = null

export function extractDesignTokens(showDrawer = false): DesignTokenSnapshot {
  const colorCounts = new Map<string, number>()
  const fontCounts = new Map<string, number>()
  const sizeSet = new Set<number>()
  const radiusSet = new Set<string>()
  const shadowSet = new Set<string>()

  const els = Array.from(document.querySelectorAll('*')).slice(0, 600)
  for (const el of els) {
    if (isMdrUiNode(el)) continue
    const cs = getComputedStyle(el)
    for (const c of [cs.color, cs.backgroundColor, cs.borderColor]) {
      const parsed = parseCssRgb(c)
      if (!parsed || parsed[3] < 0.1) continue
      const hex = rgbToHex(parsed[0], parsed[1], parsed[2])
      colorCounts.set(hex, (colorCounts.get(hex) ?? 0) + 1)
    }
    const primaryFont = cs.fontFamily.split(',')[0]?.replace(/["']/g, '').trim()
    if (primaryFont) fontCounts.set(primaryFont, (fontCounts.get(primaryFont) ?? 0) + 1)
    const fs = Math.round(parseFloat(cs.fontSize))
    if (fs >= 10 && fs <= 72) sizeSet.add(fs)
    if (cs.borderRadius && cs.borderRadius !== '0px') radiusSet.add(cs.borderRadius)
    if (cs.boxShadow && cs.boxShadow !== 'none') shadowSet.add(cs.boxShadow)
  }

  const snapshot: DesignTokenSnapshot = {
    colors: Array.from(colorCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([c]) => c),
    fonts: Array.from(fontCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([f]) => f),
    fontSizes: Array.from(sizeSet)
      .sort((a, b) => a - b)
      .map((n) => `${n}px`),
    radii: Array.from(radiusSet).slice(0, 10),
    shadows: Array.from(shadowSet).slice(0, 6),
  }

  sendToHost('agentResult', { kind: 'designTokens', data: snapshot })

  if (showDrawer) {
    tokenDrawerHandle?.destroy()
    tokenDrawerHandle = createShadowOverlay(
      'mdr-design-tokens',
      `
        .panel {
          position: fixed;
          top: 16px;
          right: 16px;
          width: 310px;
          max-height: 82vh;
          overflow-y: auto;
          pointer-events: auto;
          padding: 14px;
          border-radius: 16px;
          background: #1f2023;
          color: #e8eaed;
          border: 1px solid rgba(255,255,255,0.14);
          box-shadow: 0 12px 32px rgba(0,0,0,0.42);
          display: flex;
          flex-direction: column;
          gap: 10px;
          font-size: 12px;
        }
        .head { display: flex; justify-content: space-between; align-items: center; }
        .sws { display: flex; flex-wrap: wrap; gap: 6px; }
        .sw { width: 24px; height: 24px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.2); cursor: pointer; }
        .pill { display: inline-block; padding: 2px 7px; border-radius: 999px; background: rgba(255,255,255,0.08); margin: 2px; font-family: ui-monospace, monospace; font-size: 11px; }
        .x { border: 0; background: none; color: #9aa0a6; font-size: 16px; cursor: pointer; }
      `,
      'none',
    )
    tokenDrawerHandle.root.innerHTML = `
      <div class="panel">
        <div class="head"><strong>Design Tokens</strong><button class="x" data-close="1">×</button></div>
        <div><div style="opacity:.7;margin-bottom:4px">Colors</div><div class="sws">${snapshot.colors.map((c) => `<span class="sw" data-cp="${c}" title="${c}" style="background:${c}"></span>`).join('')}</div></div>
        <div><div style="opacity:.7;margin-bottom:4px">Fonts</div>${snapshot.fonts.map((f) => `<span class="pill">${escHtml(f)}</span>`).join('')}</div>
        <div><div style="opacity:.7;margin-bottom:4px">Type Scale</div>${snapshot.fontSizes.map((s) => `<span class="pill">${s}</span>`).join('')}</div>
        <div><div style="opacity:.7;margin-bottom:4px">Radii</div>${snapshot.radii.map((r) => `<span class="pill">${escHtml(r)}</span>`).join('')}</div>
      </div>
    `
    tokenDrawerHandle.root.addEventListener('click', (e) => {
      const t = e.target as Element
      if (t.closest('[data-close]')) {
        tokenDrawerHandle?.destroy()
        tokenDrawerHandle = null
      }
      const cp = t.closest<HTMLElement>('[data-cp]')
      if (cp) {
        void copyClipboard(cp.dataset.cp!)
        showPageToast('已复制')
      }
    })
  }

  return snapshot
}

// ── 3. Figma-style Redline Spacing & Box-Model Inspector ────────────────────

export class RedlineInspector {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null
  private pinnedEl: Element | null = null
  private lastEl: Element | null = null
  private rafId = 0

  isActive(): boolean {
    return this.overlay !== null
  }

  set(enabled: boolean) {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    this.pinnedEl = null
    this.lastEl = null
    if (!enabled) return

    this.overlay = createShadowOverlay(
      'mdr-redline-inspector',
      `
        svg { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; }
        .pill {
          position: fixed;
          padding: 3px 8px;
          border-radius: 6px;
          background: #d93025;
          color: #fff;
          font: 600 11px/1.35 ui-monospace, monospace;
          white-space: nowrap;
          pointer-events: none;
          box-shadow: 0 2px 8px rgba(0,0,0,0.25);
        }
      `,
      'none',
    )

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const pill = document.createElement('div')
    pill.className = 'pill'
    pill.style.display = 'none'
    this.overlay.root.append(svg, pill)

    const drawElement = (el: Element) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const mt = parseFloat(cs.marginTop) || 0
      const mr = parseFloat(cs.marginRight) || 0
      const mb = parseFloat(cs.marginBottom) || 0
      const ml = parseFloat(cs.marginLeft) || 0
      const pt = parseFloat(cs.paddingTop) || 0
      const pr = parseFloat(cs.paddingRight) || 0
      const pb = parseFloat(cs.paddingBottom) || 0
      const pl = parseFloat(cs.paddingLeft) || 0

      const parts: string[] = []
      // Margin box (orange)
      parts.push(
        `<rect x="${r.left - ml}" y="${r.top - mt}" width="${r.width + ml + mr}" height="${r.height + mt + mb}" fill="rgba(249,171,0,0.16)" stroke="#f9ab00" stroke-dasharray="3 2" stroke-width="1" />`,
      )
      // Element border box (redline)
      parts.push(
        `<rect x="${r.left}" y="${r.top}" width="${r.width}" height="${r.height}" fill="rgba(26,115,232,0.08)" stroke="#d93025" stroke-width="1.5" />`,
      )
      // Content box (green padding visual)
      parts.push(
        `<rect x="${r.left + pl}" y="${r.top + pt}" width="${Math.max(0, r.width - pl - pr)}" height="${Math.max(0, r.height - pt - pb)}" fill="rgba(24,128,56,0.1)" stroke="#188038" stroke-dasharray="2 2" stroke-width="1" />`,
      )

      // Flex/Grid indicator overlay
      if (cs.display.includes('flex') || cs.display.includes('grid')) {
        parts.push(
          `<rect x="${r.left}" y="${r.top}" width="${r.width}" height="${r.height}" fill="none" stroke="#8e24aa" stroke-width="1.5" stroke-dasharray="5 3" />`,
        )
      }

      // Distance redlines to pinned element OR parent element
      const refEl =
        this.pinnedEl && this.pinnedEl.isConnected && this.pinnedEl !== el ? this.pinnedEl : el.parentElement
      const ref = refEl?.getBoundingClientRect()
      if (ref) {
        const line = (x1: number, y1: number, x2: number, y2: number, dist: number) => {
          if (dist < 2) return
          const mx = (x1 + x2) / 2
          const my = (y1 + y2) / 2
          parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#d93025" stroke-width="1.2" />`)
          parts.push(
            `<rect x="${mx - 14}" y="${my - 8}" width="28" height="15" rx="4" fill="#d93025" /><text x="${mx}" y="${my + 3}" text-anchor="middle" fill="#fff" font-size="10" font-family="monospace">${Math.round(dist)}</text>`,
          )
        }
        const midX = r.left + r.width / 2
        const midY = r.top + r.height / 2
        if (r.top >= ref.top) line(midX, ref.top, midX, r.top, r.top - ref.top)
        if (r.left >= ref.left) line(ref.left, midY, r.left, midY, r.left - ref.left)
        if (ref.right >= r.right) line(r.right, midY, ref.right, midY, ref.right - r.right)
        if (ref.bottom >= r.bottom) line(midX, r.bottom, midX, ref.bottom, ref.bottom - r.bottom)
      }

      svg.setAttribute('viewBox', `0 0 ${window.innerWidth} ${window.innerHeight}`)
      svg.innerHTML = parts.join('')

      const layoutTag = cs.display.includes('grid') ? ' grid' : cs.display.includes('flex') ? ' flex' : ''
      pill.style.display = ''
      pill.textContent = `${el.tagName.toLowerCase()}${layoutTag} ${Math.round(r.width)}×${Math.round(r.height)} | p:${Math.round(pt)}/${Math.round(pr)} m:${Math.round(mt)}/${Math.round(ml)}`
      pill.style.left = `${Math.max(4, Math.min(window.innerWidth - 260, r.left))}px`
      pill.style.top = `${r.top > 28 ? r.top - 24 : r.bottom + 6}px`
    }

    const scheduleRedraw = () => {
      if (this.rafId || !this.lastEl) return
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0
        if (!this.overlay || !this.lastEl) return
        if (!this.lastEl.isConnected) {
          this.lastEl = null
          svg.innerHTML = ''
          pill.style.display = 'none'
          return
        }
        drawElement(this.lastEl)
      })
    }

    this.abort = new AbortController()
    window.addEventListener(
      'mousemove',
      (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY)
        if (!el || isMdrUiNode(el)) return
        this.lastEl = el
        drawElement(el)
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener(
      'click',
      (e) => {
        const el = document.elementFromPoint(e.clientX, e.clientY)
        if (!el || isMdrUiNode(el)) return
        e.preventDefault()
        e.stopPropagation()
        this.pinnedEl = this.pinnedEl === el ? null : el
        this.lastEl = el
        drawElement(el)
        showPageToast(this.pinnedEl ? '已固定参考元素' : '已取消固定')
      },
      { capture: true, signal: this.abort.signal },
    )
    window.addEventListener('scroll', scheduleRedraw, { capture: true, passive: true, signal: this.abort.signal })
    window.addEventListener('resize', scheduleRedraw, { passive: true, signal: this.abort.signal })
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

// ── 4. Live a11y Audit (WCAG 2.1 + APCA + <44px Tap + Missing ARIA) ─────────

function parseHexToken(hex: string): [number, number, number, number] | null {
  const h = hex.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(h)) {
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1]
  }
  if (/^[0-9a-f]{6}$/i.test(h)) {
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]
  }
  if (/^[0-9a-f]{8}$/i.test(h)) {
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
      parseInt(h.slice(6, 8), 16) / 255,
    ]
  }
  return null
}

function parseColorToken(token: string): [number, number, number, number] | null {
  if (token.startsWith('#')) return parseHexToken(token)
  const direct = parseCssRgb(token)
  if (direct) return direct
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)/i.exec(token)
  if (m) {
    const rawA = m[4] === undefined ? 1 : Number(m[4])
    const alpha = m[5] === '%' ? rawA / 100 : rawA
    return [Number(m[1]), Number(m[2]), Number(m[3]), alpha]
  }
  return null
}

function extractGradientColor(bgImage: string): [number, number, number] | null {
  if (!bgImage || bgImage === 'none' || !/(?:linear|radial|conic)-gradient\(/i.test(bgImage)) {
    return null
  }
  const colorRe = /rgba?\(\s*[\d.]+[\s,]+[\d.]+[\s,]+[\d.]+(?:[\s,/]+[\d.]+%?)?\s*\)|#[0-9a-f]{3,8}\b/gi
  let match: RegExpExecArray | null
  while ((match = colorRe.exec(bgImage)) !== null) {
    const parsed = parseColorToken(match[0])
    if (parsed && parsed[3] > 0.15) {
      return [parsed[0], parsed[1], parsed[2]]
    }
  }
  return null
}

function resolveOpaqueBg(el: Element): [number, number, number] {
  let cur: Element | null = el
  while (cur) {
    const cs = getComputedStyle(cur)
    const parsed = parseCssRgb(cs.backgroundColor)
    if (parsed && parsed[3] > 0.15) return [parsed[0], parsed[1], parsed[2]]
    const grad = extractGradientColor(cs.backgroundImage)
    if (grad) return grad
    cur =
      cur.parentElement ??
      (cur.getRootNode() instanceof ShadowRoot ? (cur.getRootNode() as ShadowRoot).host : null)
  }
  return [255, 255, 255]
}

export class A11yAuditor {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null
  private rafId = 0

  isActive(): boolean {
    return this.overlay !== null
  }

  set(enabled: boolean) {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return

    this.overlay = createShadowOverlay(
      'mdr-a11y-audit',
      `
        .badges {
          position: fixed;
          inset: 0;
          pointer-events: none;
        }
        .badge {
          position: fixed;
          padding: 1px 5px;
          border-radius: 4px;
          font: 700 10px/1.35 ui-monospace, monospace;
          color: #fff;
          white-space: nowrap;
          pointer-events: none;
          box-shadow: 0 1px 4px rgba(0,0,0,0.28);
        }
        .fail { background: #c5221f; }
        .warn { background: #b06000; }
        .pass { background: #137333; }
        .bar {
          position: fixed;
          top: 12px;
          left: 50%;
          transform: translateX(-50%);
          z-index: 1;
          pointer-events: auto;
          padding: 7px 14px;
          border-radius: 999px;
          background: #1f2023;
          color: #f2f2f2;
          border: 1px solid rgba(255,255,255,0.15);
          font-size: 12px;
          display: inline-flex;
          align-items: center;
          gap: 12px;
          box-shadow: 0 6px 20px rgba(0,0,0,0.34);
        }
        .x { border: 0; background: none; color: #a8c7fa; cursor: pointer; font-weight: 600; }
      `,
      'none',
    )

    const badgesLayer = document.createElement('div')
    badgesLayer.className = 'badges'

    const bar = document.createElement('div')
    bar.className = 'bar'
    bar.innerHTML = `
      <strong>无障碍检测</strong>
      <span>对比度 <b data-stat="contrast">0</b></span>
      <span>触控区 <b data-stat="tap">0</b></span>
      <span>缺标注 <b data-stat="aria">0</b></span>
      <button class="x" data-close="1">关闭</button>
    `
    bar.querySelector('[data-close]')!.addEventListener('click', () => {
      this.set(false)
      window.__mdrReportState?.()
    })
    this.overlay.root.append(badgesLayer, bar)

    const contrastEl = bar.querySelector<HTMLElement>('[data-stat="contrast"]')!
    const tapEl = bar.querySelector<HTMLElement>('[data-stat="tap"]')!
    const ariaEl = bar.querySelector<HTMLElement>('[data-stat="aria"]')!

    const renderAudit = () => {
      let contrastFails = 0
      let smallTaps = 0
      let missingAria = 0
      let badgeCount = 0

      const vw = window.innerWidth
      const vh = window.innerHeight
      const frag = document.createDocumentFragment()
      const BADGE_H = 16
      const GAP = 3
      const placed: Array<{ left: number; top: number; right: number; bottom: number }> = []

      const overlapsAny = (x: number, y: number, w: number, h: number): boolean =>
        placed.some((p) => x < p.right + 2 && x + w + 2 > p.left && y < p.bottom + 2 && y + h + 2 > p.top)

      const addBadge = (rect: DOMRect, text: string, cls: 'fail' | 'warn' | 'pass') => {
        if (badgeCount >= 90) return
        const estW = Math.max(46, Math.ceil(text.length * 6.4 + 12))
        const baseX = Math.max(2, Math.min(vw - estW - 2, rect.left))
        const baseY = Math.max(2, Math.min(vh - BADGE_H - 2, rect.top))

        let x = baseX
        let y = baseY

        if (overlapsAny(x, y, estW, BADGE_H)) {
          const candidates: Array<[number, number]> = []
          for (const p of placed) {
            if (Math.abs(p.top - baseY) < BADGE_H) {
              candidates.push([p.right + 4, baseY])
            }
          }
          candidates.push(
            [baseX, baseY + BADGE_H + GAP],
            [baseX, baseY - BADGE_H - GAP],
            [baseX + 86, baseY],
            [baseX, baseY + (BADGE_H + GAP) * 2],
            [baseX + 86, baseY + BADGE_H + GAP],
          )

          let placedOk = false
          for (const [cx, cy] of candidates) {
            const clampedX = Math.max(2, Math.min(vw - estW - 2, cx))
            const clampedY = Math.max(2, Math.min(vh - BADGE_H - 2, cy))
            if (!overlapsAny(clampedX, clampedY, estW, BADGE_H)) {
              x = clampedX
              y = clampedY
              placedOk = true
              break
            }
          }
          if (!placedOk) {
            let lowest = baseY
            for (const p of placed) {
              if (x < p.right + 2 && x + estW + 2 > p.left && p.bottom > lowest) {
                lowest = p.bottom
              }
            }
            y = Math.max(2, Math.min(vh - BADGE_H - 2, lowest + GAP))
          }
        }

        placed.push({ left: x, top: y, right: x + estW, bottom: y + BADGE_H })
        badgeCount++
        const span = document.createElement('span')
        span.className = `badge ${cls}`
        span.textContent = text
        span.style.left = `${Math.round(x)}px`
        span.style.top = `${Math.round(y)}px`
        frag.appendChild(span)
      }

      const els = deepQuerySelectorAll<HTMLElement>('p, h1, h2, h3, h4, a, button, input, img, label, span')
      for (const el of els) {
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue

        if (el.tagName === 'IMG' && !el.hasAttribute('alt')) {
          missingAria++
          addBadge(r, 'No alt', 'fail')
          continue
        }

        if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'INPUT') {
          const hasName = Boolean(
            el.textContent?.trim() || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder'),
          )
          if (!hasName) {
            missingAria++
            addBadge(r, 'No ARIA', 'fail')
          } else if (r.width < 44 || r.height < 44) {
            smallTaps++
            addBadge(r, `${Math.round(r.width)}×${Math.round(r.height)} <44`, 'warn')
          }
        }

        const directText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent?.trim().length ?? 0) > 2)
        if (directText) {
          const cs = getComputedStyle(el)
          const fg = parseCssRgb(cs.color)
          if (!fg) continue
          const bg = resolveOpaqueBg(el)
          const ratio = wcagContrast([fg[0], fg[1], fg[2]], bg)
          const lc = Math.round(Math.abs(apcaContrast([fg[0], fg[1], fg[2]], bg)))
          const large = parseFloat(cs.fontSize) >= 18.5
          const pass = ratio >= (large ? 3.0 : 4.5)
          if (!pass) {
            contrastFails++
            addBadge(r, `${ratio.toFixed(1)} Lc${lc}`, 'fail')
          }
        }
      }

      badgesLayer.replaceChildren(frag)
      contrastEl.textContent = String(contrastFails)
      tapEl.textContent = String(smallTaps)
      ariaEl.textContent = String(missingAria)
    }

    renderAudit()

    const scheduleRender = () => {
      if (this.rafId) return
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0
        if (!this.overlay) return
        renderAudit()
      })
    }

    this.abort = new AbortController()
    window.addEventListener('scroll', scheduleRender, { capture: true, passive: true, signal: this.abort.signal })
    window.addEventListener('resize', scheduleRender, { passive: true, signal: this.abort.signal })
  }
}

// ── 5. Full-Page Numbered SVG Tab Order Map ─────────────────────────────────

export class TabOrderMap {
  private overlay: ShadowOverlayHandle | null = null
  private abort: AbortController | null = null
  private rafId = 0

  isActive(): boolean {
    return this.overlay !== null
  }

  set(enabled: boolean) {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.abort?.abort()
    this.abort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return

    const selector =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const raw = deepQuerySelectorAll<HTMLElement>(selector).filter((el) => {
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return false
      const cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none'
    })

    // Exact HTML spec focus order: positive tabindex ascending first, then 0/natural DOM order
    const ordered = raw
      .map((el, domIdx) => ({ el, domIdx, ti: el.tabIndex > 0 ? el.tabIndex : 0 }))
      .sort((a, b) => {
        if (a.ti > 0 && b.ti > 0) return a.ti - b.ti || a.domIdx - b.domIdx
        if (a.ti > 0) return -1
        if (b.ti > 0) return 1
        return a.domIdx - b.domIdx
      })
      .slice(0, 120)

    this.overlay = createShadowOverlay(
      'mdr-tab-order',
      `svg { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; }`,
      'none',
    )

    this.overlay.root.innerHTML = `
      <svg viewBox="0 0 ${window.innerWidth} ${window.innerHeight}">
        <defs>
          <marker id="mdr-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#0b57d0" />
          </marker>
        </defs>
        <g class="edges"></g>
        <g class="nodes"></g>
      </svg>
    `

    const svg = this.overlay.root.querySelector<SVGSVGElement>('svg')!
    const edgesG = svg.querySelector<SVGGElement>('.edges')!
    const nodesG = svg.querySelector<SVGGElement>('.nodes')!

    const redraw = () => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`)

      const pts: Array<{ x: number; y: number; idx: number; inView: boolean }> = []
      for (const { el } of ordered) {
        if (!el.isConnected) continue
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) continue
        const x = r.left + Math.min(10, r.width / 2)
        const y = r.top + Math.min(10, r.height / 2)
        const inView = x >= -24 && x <= vw + 24 && y >= -24 && y <= vh + 24
        pts.push({ x, y, idx: pts.length + 1, inView })
      }

      const paths: string[] = []
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        if (!a.inView && !b.inView) continue
        const cx = (a.x + b.x) / 2
        const cy = (a.y + b.y) / 2 - 14
        paths.push(
          `<path d="M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}" fill="none" stroke="#0b57d0" stroke-width="1.6" stroke-dasharray="4 3" opacity="0.72" marker-end="url(#mdr-arrow)" />`,
        )
      }

      const nodes: string[] = []
      for (const p of pts) {
        if (!p.inView) continue
        nodes.push(
          `<g><circle cx="${p.x}" cy="${p.y}" r="10" fill="#0b57d0" stroke="#fff" stroke-width="1.5" /><text x="${p.x}" y="${p.y + 3.5}" text-anchor="middle" fill="#fff" font-size="10" font-weight="700" font-family="monospace">${p.idx}</text></g>`,
        )
      }

      edgesG.innerHTML = paths.join('')
      nodesG.innerHTML = nodes.join('')
    }

    redraw()

    const scheduleRedraw = () => {
      if (this.rafId) return
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0
        if (!this.overlay) return
        redraw()
      })
    }

    this.abort = new AbortController()
    window.addEventListener('scroll', scheduleRedraw, { capture: true, passive: true, signal: this.abort.signal })
    window.addEventListener('resize', scheduleRedraw, { passive: true, signal: this.abort.signal })
  }
}

// ── 6. Live Easing Curve Editor (Cubic-Bezier + Spring Applied to Element) ──

export class EasingCurveEditor {
  private overlay: ShadowOverlayHandle | null = null
  private bezier: [number, number, number, number] = [0.05, 0.7, 0.1, 1.0]
  private mode: 'bezier' | 'spring' = 'bezier'
  private stiffness = 260
  private damping = 20
  private pickedTarget: HTMLElement | null = null
  private pickAbort: AbortController | null = null

  isActive(): boolean {
    return this.overlay !== null
  }

  set(enabled: boolean, initialBezier?: [number, number, number, number]) {
    this.pickAbort?.abort()
    this.pickAbort = null
    this.overlay?.destroy()
    this.overlay = null
    if (!enabled) return
    if (initialBezier && initialBezier.length === 4) this.bezier = [...initialBezier]

    this.overlay = createShadowOverlay(
      'mdr-easing-editor',
      `
        .card {
          position: fixed;
          right: 18px;
          bottom: 18px;
          width: 288px;
          pointer-events: auto;
          padding: 13px;
          border-radius: 16px;
          background: #1f2023;
          color: #e8eaed;
          border: 1px solid rgba(255,255,255,0.14);
          box-shadow: 0 12px 30px rgba(0,0,0,0.42);
          display: flex;
          flex-direction: column;
          gap: 10px;
          font-size: 12px;
        }
        .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        svg { width: 100%; height: 144px; border-radius: 10px; background: #131314; touch-action: none; }
        .btn {
          height: 26px;
          padding: 0 10px;
          border-radius: 999px;
          border: 1px solid rgba(255,255,255,0.16);
          background: rgba(255,255,255,0.06);
          color: #e8eaed;
          font-size: 11.5px;
          cursor: pointer;
        }
        .btn.active, .btn:hover { background: #0b57d0; border-color: transparent; color: #fff; }
        .track { position: relative; height: 20px; border-radius: 999px; background: #2c2e33; }
        .ball { position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: #a8c7fa; }
        input[type=range] { width: 100%; accent-color: #a8c7fa; }
      `,
      'none',
    )

    this.render()
  }

  private computeSpringLinear(): string {
    // Generate CSS linear() spring approximation
    const steps = 20
    const w0 = Math.sqrt(this.stiffness)
    const zeta = this.damping / (2 * w0)
    const vals: string[] = []
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * 1.1
      let y = 1
      if (zeta < 1) {
        const wd = w0 * Math.sqrt(1 - zeta * zeta)
        y = 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t))
      } else {
        y = 1 - Math.exp(-w0 * t) * (1 + w0 * t)
      }
      vals.push(y.toFixed(3))
    }
    return `linear(${vals.join(', ')})`
  }

  private activeTimingFn(): string {
    if (this.mode === 'spring') return this.computeSpringLinear()
    const [x1, y1, x2, y2] = this.bezier
    return `cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)})`
  }

  private render() {
    if (!this.overlay) return
    const [x1, y1, x2, y2] = this.bezier
    const bx = (v: number) => 24 + v * 200
    const by = (v: number) => 122 - v * 100

    this.overlay.root.innerHTML = `
      <div class="card">
        <div class="row">
          <strong>缓动曲线</strong>
          <div style="display:flex;gap:4px">
            <button class="btn ${this.mode === 'bezier' ? 'active' : ''}" data-m="bezier">贝塞尔</button>
            <button class="btn ${this.mode === 'spring' ? 'active' : ''}" data-m="spring">弹簧</button>
            <button class="btn" data-close="1">×</button>
          </div>
        </div>
        ${
          this.mode === 'bezier'
            ? `
              <svg id="ease-svg" viewBox="0 0 248 144">
                <rect x="24" y="22" width="200" height="100" fill="none" stroke="rgba(255,255,255,0.14)" stroke-dasharray="3 3" />
                <line id="ease-line-1" x1="24" y1="122" x2="${bx(x1)}" y2="${by(y1)}" stroke="#8e918f" stroke-width="1.2" />
                <line id="ease-line-2" x1="224" y1="22" x2="${bx(x2)}" y2="${by(y2)}" stroke="#8e918f" stroke-width="1.2" />
                <path id="ease-path" d="M 24 122 C ${bx(x1)} ${by(y1)}, ${bx(x2)} ${by(y2)}, 224 22" fill="none" stroke="#a8c7fa" stroke-width="2.5" />
                <circle id="ease-pt-1" data-pt="1" cx="${bx(x1)}" cy="${by(y1)}" r="6" fill="#a8c7fa" style="cursor:grab" />
                <circle id="ease-pt-2" data-pt="2" cx="${bx(x2)}" cy="${by(y2)}" r="6" fill="#d0bcff" style="cursor:grab" />
              </svg>
            `
            : `
              <div>
                <div class="row"><span>Stiffness</span><span id="sp-k-val">${this.stiffness}</span></div>
                <input type="range" id="sp-k" min="80" max="600" value="${this.stiffness}" />
                <div class="row"><span>Damping</span><span id="sp-d-val">${this.damping}</span></div>
                <input type="range" id="sp-d" min="5" max="60" value="${this.damping}" />
              </div>
            `
        }
        <div class="track" id="ease-track"><div class="ball" id="ease-ball"></div></div>
        <div class="row">
          <button class="btn" data-pick="1">${this.pickedTarget ? '已选元素' : '选择元素'}</button>
          <button class="btn active" data-play="1">预览</button>
          <button class="btn" data-copy="1">复制</button>
        </div>
      </div>
    `

    const root = this.overlay.root
    root.querySelector('[data-close]')!.addEventListener('click', () => {
      this.set(false)
      window.__mdrReportState?.()
    })
    root.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) => {
      b.addEventListener('click', () => {
        this.mode = b.dataset.m as 'bezier' | 'spring'
        this.render()
      })
    })
    root.querySelector<HTMLInputElement>('#sp-k')?.addEventListener('input', (e) => {
      this.stiffness = Number((e.target as HTMLInputElement).value)
      const valEl = root.querySelector('#sp-k-val')
      if (valEl) valEl.textContent = String(this.stiffness)
    })
    root.querySelector<HTMLInputElement>('#sp-d')?.addEventListener('input', (e) => {
      this.damping = Number((e.target as HTMLInputElement).value)
      const valEl = root.querySelector('#sp-d-val')
      if (valEl) valEl.textContent = String(this.damping)
    })

    const svg = root.querySelector<SVGSVGElement>('#ease-svg')
    if (svg) {
      const line1 = svg.querySelector('#ease-line-1')
      const line2 = svg.querySelector('#ease-line-2')
      const path = svg.querySelector('#ease-path')
      const pt1 = svg.querySelector('#ease-pt-1')
      const pt2 = svg.querySelector('#ease-pt-2')
      const syncBezierSvg = () => {
        const [cx1, cy1, cx2, cy2] = this.bezier
        const px1 = String(bx(cx1))
        const py1 = String(by(cy1))
        const px2 = String(bx(cx2))
        const py2 = String(by(cy2))
        line1?.setAttribute('x2', px1)
        line1?.setAttribute('y2', py1)
        line2?.setAttribute('x2', px2)
        line2?.setAttribute('y2', py2)
        path?.setAttribute('d', `M 24 122 C ${px1} ${py1}, ${px2} ${py2}, 224 22`)
        pt1?.setAttribute('cx', px1)
        pt1?.setAttribute('cy', py1)
        pt2?.setAttribute('cx', px2)
        pt2?.setAttribute('cy', py2)
      }

      let dragPt: 1 | 2 | null = null
      svg.addEventListener('pointerdown', (e) => {
        const pt = (e.target as Element).getAttribute('data-pt')
        if (pt === '1' || pt === '2') {
          dragPt = pt === '1' ? 1 : 2
          svg.setPointerCapture(e.pointerId)
        }
      })
      svg.addEventListener('pointermove', (e) => {
        if (!dragPt) return
        const r = svg.getBoundingClientRect()
        const sx = ((e.clientX - r.left) / r.width) * 248
        const sy = ((e.clientY - r.top) / r.height) * 144
        const nx = Math.min(1, Math.max(0, (sx - 24) / 200))
        const ny = Math.min(1.6, Math.max(-0.6, (122 - sy) / 100))
        if (dragPt === 1) this.bezier = [nx, ny, this.bezier[2], this.bezier[3]]
        else this.bezier = [this.bezier[0], this.bezier[1], nx, ny]
        syncBezierSvg()
      })
      const endDrag = () => {
        dragPt = null
      }
      svg.addEventListener('pointerup', endDrag)
      svg.addEventListener('pointercancel', endDrag)
    }

    root.querySelector('[data-play]')!.addEventListener('click', () => {
      const timing = this.activeTimingFn()
      const ball = root.querySelector<HTMLElement>('#ease-ball')!
      const track = root.querySelector<HTMLElement>('#ease-track')!
      ball.style.transition = 'none'
      ball.style.transform = 'translateX(0)'
      void ball.offsetWidth
      ball.style.transition = `transform 750ms ${timing}`
      ball.style.transform = `translateX(${Math.max(0, track.clientWidth - 20)}px)`

      if (this.pickedTarget) {
        const prevT = this.pickedTarget.style.transition
        const prevTr = this.pickedTarget.style.transform
        this.pickedTarget.style.transition = `transform 750ms ${timing}`
        this.pickedTarget.style.transform = 'translateY(-14px) scale(1.03)'
        window.setTimeout(() => {
          if (this.pickedTarget) {
            this.pickedTarget.style.transform = prevTr || ''
            window.setTimeout(() => {
              if (this.pickedTarget) this.pickedTarget.style.transition = prevT
            }, 800)
          }
        }, 780)
      }
    })

    root.querySelector('[data-copy]')!.addEventListener('click', () => {
      void copyClipboard(this.activeTimingFn())
      showPageToast('已复制缓动函数')
    })

    root.querySelector('[data-pick]')!.addEventListener('click', () => {
      this.pickAbort?.abort()
      this.pickAbort = new AbortController()
      showPageToast('点击页面元素进行预览')
      window.addEventListener(
        'click',
        (e) => {
          const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
          if (!el || isMdrUiNode(el)) return
          e.preventDefault()
          e.stopPropagation()
          this.pickedTarget = el
          this.pickAbort?.abort()
          this.pickAbort = null
          this.render()
        },
        { capture: true, signal: this.pickAbort.signal },
      )
    })
  }
}
