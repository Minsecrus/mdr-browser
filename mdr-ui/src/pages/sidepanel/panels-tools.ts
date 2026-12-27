import {
  iconSvg,
  mdrBridge,
  showToast,
  type BrowserTabInfo,
  type MdrShaderPreset,
  type ProxyStatus,
} from '@shared/index'
import { dispatchPageAction, esc, formatSpeed, hexToColorFormats } from './helpers'
import { sidepanelPageState, type ActivePageOverlayState } from './page-state'
import type { PanelCtx } from './panels-knowledge'

interface DesignTokenResult {
  colors: string[]
  fonts: string[]
  fontSizes: string[]
  radii: string[]
  shadows: string[]
}

// ── 3. UI / UX Inspector ────────────────────────────────────────────────────

export function renderInspectorPanel(ctx: PanelCtx) {
  const { body, headerActions, L, onCleanup } = ctx
  headerActions.innerHTML = ''

  const COLOR_HIST_KEY = 'mdr.inspector.colorHistory'
  const PICKED_HEX_KEY = 'mdr.inspector.pickedHex'
  const TOKENS_CACHE_KEY = 'mdr.inspector.tokensCache'
  const DEFAULT_COLORS = ['#1A73E8', '#188038', '#D93025', '#8E24AA']
  const loadColorHistory = (): string[] => {
    try {
      const raw = window.localStorage.getItem(COLOR_HIST_KEY)
      const parsed = raw ? (JSON.parse(raw) as unknown) : null
      if (Array.isArray(parsed)) {
        const valid = parsed
          .filter((c): c is string => typeof c === 'string' && /^#[0-9A-Fa-f]{6}$/.test(c))
          .map((c) => c.toUpperCase())
        if (valid.length > 0) return valid.slice(0, 10)
      }
    } catch {
      // Ignore storage failures
    }
    return [...DEFAULT_COLORS]
  }
  const saveColorHistory = (list: string[]) => {
    try {
      window.localStorage.setItem(COLOR_HIST_KEY, JSON.stringify(list.slice(0, 10)))
    } catch {
      // Ignore storage failures
    }
  }
  const loadPickedHex = (fallback: string): string => {
    try {
      const saved = window.localStorage.getItem(PICKED_HEX_KEY)
      if (saved && /^#[0-9A-Fa-f]{6}$/.test(saved)) return saved.toUpperCase()
    } catch {
      // Ignore storage failures
    }
    return fallback
  }
  const savePickedHex = (hex: string) => {
    try {
      window.localStorage.setItem(PICKED_HEX_KEY, hex.toUpperCase())
    } catch {
      // Ignore storage failures
    }
  }
  const loadTokensForUrl = (url: string): DesignTokenResult | null => {
    if (!url) return null
    try {
      const raw = window.sessionStorage.getItem(TOKENS_CACHE_KEY)
      const parsed = raw ? (JSON.parse(raw) as { url?: string; tokens?: DesignTokenResult } | null) : null
      if (parsed?.url === url && parsed.tokens) return parsed.tokens
    } catch {
      // Ignore storage failures
    }
    return null
  }
  const saveTokensForUrl = (url: string, t: DesignTokenResult) => {
    if (!url) return
    try {
      window.sessionStorage.setItem(TOKENS_CACHE_KEY, JSON.stringify({ url, tokens: t }))
    } catch {
      // Ignore storage failures
    }
  }

  let colorHistory: string[] = loadColorHistory()
  let pickedHex = loadPickedHex(colorHistory[0] || '#1A73E8')
  const recordPickedColor = (hex: string, copyNow: boolean) => {
    const norm = hex.toUpperCase()
    pickedHex = norm
    savePickedHex(norm)
    colorHistory = [norm, ...colorHistory.filter((c) => c !== norm)].slice(0, 10)
    saveColorHistory(colorHistory)
    if (copyNow) {
      void mdrBridge.fs.copyText(norm)
      showToast(L(`已取色并复制 ${norm}`, `Picked & copied ${norm}`))
    }
    draw()
  }
  const BEZIER_KEY = 'mdr.inspector.bezier'
  const DEFAULT_BEZIER: [number, number, number, number] = [0.05, 0.7, 0.1, 1.0]
  const loadBezier = (): [number, number, number, number] => {
    try {
      const raw = window.localStorage.getItem(BEZIER_KEY)
      const parsed = raw ? (JSON.parse(raw) as unknown) : null
      if (Array.isArray(parsed) && parsed.length === 4 && parsed.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        return [
          Math.min(1, Math.max(0, parsed[0])),
          Math.min(1.6, Math.max(-0.6, parsed[1])),
          Math.min(1, Math.max(0, parsed[2])),
          Math.min(1.6, Math.max(-0.6, parsed[3])),
        ]
      }
    } catch {
      // Ignore storage failures
    }
    return [...DEFAULT_BEZIER]
  }
  const saveBezier = (b: [number, number, number, number]) => {
    try {
      window.localStorage.setItem(BEZIER_KEY, JSON.stringify(b))
    } catch {
      // Ignore storage failures
    }
  }

  let tokens: DesignTokenResult | null = loadTokensForUrl(sidepanelPageState.getSnapshot().url)
  let tokensUrl = sidepanelPageState.getSnapshot().url
  let extractingTokens = false
  let tokenTimeoutId: number | null = null
  let bezier: [number, number, number, number] = loadBezier()

  const syncOverlaySwitches = (snap: ActivePageOverlayState) => {
    const redlineEl = body.querySelector<HTMLInputElement>('#ux-redline')
    if (redlineEl) redlineEl.checked = snap.redline
    const a11yEl = body.querySelector<HTMLInputElement>('#ux-a11y')
    if (a11yEl) a11yEl.checked = snap.a11yAudit
    const tabOrderEl = body.querySelector<HTMLInputElement>('#ux-taborder')
    if (tabOrderEl) tabOrderEl.checked = snap.tabOrder
    const easeBtn = body.querySelector<HTMLButtonElement>('#ux-apply-ease')
    if (easeBtn) {
      easeBtn.classList.toggle('active', snap.easingEditor)
      easeBtn.textContent = snap.easingEditor ? L('关闭页面编辑器', 'Close Picker') : L('应用到页面', 'Page Picker')
    }
    if (snap.url && snap.url !== tokensUrl) {
      tokensUrl = snap.url
      const cached = loadTokensForUrl(snap.url)
      if (cached !== tokens) {
        tokens = cached
        draw()
      }
    }
  }

  const clearTokenTimeout = () => {
    if (tokenTimeoutId !== null) {
      window.clearTimeout(tokenTimeoutId)
      tokenTimeoutId = null
    }
  }

  const normalizeTokens = (raw: Partial<DesignTokenResult>): DesignTokenResult => ({
    colors: Array.isArray(raw.colors) ? raw.colors : [],
    fonts: Array.isArray(raw.fonts) ? raw.fonts : [],
    fontSizes: Array.isArray(raw.fontSizes) ? raw.fontSizes : [],
    radii: Array.isArray(raw.radii) ? raw.radii : [],
    shadows: Array.isArray(raw.shadows) ? raw.shadows : [],
  })

  const buildTokensCss = (t: DesignTokenResult): string => {
    const lines: string[] = [':root {']
    t.colors.slice(0, 14).forEach((c, i) => lines.push(`  --color-${i + 1}: ${c};`))
    t.fonts.slice(0, 6).forEach((f, i) => {
      const val = /[\s,]/.test(f) ? `"${f.replace(/"/g, '\\"')}"` : f
      lines.push(`  --font-${i + 1}: ${val};`)
    })
    t.fontSizes.slice(0, 8).forEach((s, i) => lines.push(`  --font-size-${i + 1}: ${s};`))
    t.radii.slice(0, 6).forEach((r, i) => lines.push(`  --radius-${i + 1}: ${r};`))
    t.shadows.slice(0, 4).forEach((sh, i) => lines.push(`  --shadow-${i + 1}: ${sh};`))
    lines.push('}')
    return lines.join('\n')
  }

  const unsub = mdrBridge.on<{ kind?: string; data?: unknown }>('agent:result', (msg) => {
    if (msg?.kind === 'designTokens' && msg.data && typeof msg.data === 'object') {
      tokens = normalizeTokens(msg.data as Partial<DesignTokenResult>)
      tokensUrl = sidepanelPageState.getSnapshot().url
      saveTokensForUrl(tokensUrl, tokens)
      extractingTokens = false
      clearTokenTimeout()
      draw()
    } else if (msg?.kind === 'eyeDropper' && typeof (msg.data as { hex?: string })?.hex === 'string') {
      const data = msg.data as { hex: string; copied?: boolean }
      recordPickedColor(data.hex, !data.copied)
      if (data.copied) {
        showToast(L(`已取色并复制 ${data.hex.toUpperCase()}`, `Picked & copied ${data.hex.toUpperCase()}`))
      }
    }
  })
  const unsubPageState = sidepanelPageState.subscribe((snap) => {
    syncOverlaySwitches(snap)
  })
  onCleanup(() => {
    unsub()
    unsubPageState()
    clearTokenTimeout()
  })

  const pickColor = async () => {
    const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } })
      .EyeDropper
    if (EyeDropperCtor) {
      try {
        const res = await new EyeDropperCtor().open()
        recordPickedColor(res.sRGBHex, true)
        return
      } catch (err) {
        // User pressed Esc / right-clicked to cancel — do not trigger fallback.
        if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
          return
        }
      }
    }
    void dispatchPageAction('eyeDropper', {})
  }

  const draw = () => {
    const pageSnap = sidepanelPageState.getSnapshot()
    const fmt = hexToColorFormats(pickedHex)
    const [x1, y1, x2, y2] = bezier
    const bx = (v: number) => 20 + v * 200
    const by = (v: number) => 120 - v * 100
    const cssCurve = `cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)})`

    body.innerHTML = `
      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('取色', 'Color Picker')}</span>
          <button class="mdr-icon-btn" id="ux-pick" style="width:28px;height:28px" title="${L('吸取屏幕颜色', 'Pick screen color')}" aria-label="${L('取色', 'Pick color')}">${iconSvg('colorize', 16)}</button>
        </div>
        <div class="mdr-row" style="gap:8px;align-items:center">
          <label style="position:relative;width:32px;height:32px;border-radius:8px;background:${fmt.hex};border:1px solid var(--md-sys-color-outline-variant);flex:none;cursor:pointer;display:inline-block" title="${L('调色', 'Adjust color')}">
            <input type="color" id="ux-color-input" value="${fmt.hex}" style="position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer" />
          </label>
          <div class="sp-swatch-grid" id="ux-hist">
            ${colorHistory
              .map(
                (hex) =>
                  `<button type="button" class="sp-swatch" data-hex="${hex}" title="${hex}" style="background:${hex}"></button>`,
              )
              .join('')}
          </div>
        </div>
        <div class="sp-chip-grid" id="ux-formats">
          ${(['hex', 'rgb', 'hsl', 'oklch'] as const)
            .map(
              (k) =>
                `<button type="button" class="sp-chip mdr-mono" style="font-size:11px" data-copy="${esc(fmt[k])}" title="${L('点击复制', 'Copy')}">${esc(fmt[k])}</button>`,
            )
            .join('')}
        </div>
      </section>

      <section class="sp-card">
        <span class="sp-label">${L('页面检查', 'Page Overlays')}</span>
        <div class="sp-row">
          <span>${L('间距标尺', 'Spacing Ruler')}</span>
          <input type="checkbox" class="mdr-switch" id="ux-redline" ${pageSnap.redline ? 'checked' : ''} />
        </div>
        <div class="sp-row">
          <span>${L('对比度检查', 'Contrast Audit')}</span>
          <input type="checkbox" class="mdr-switch" id="ux-a11y" ${pageSnap.a11yAudit ? 'checked' : ''} />
        </div>
        <div class="sp-row">
          <span>${L('焦点顺序', 'Focus Order')}</span>
          <input type="checkbox" class="mdr-switch" id="ux-taborder" ${pageSnap.tabOrder ? 'checked' : ''} />
        </div>
      </section>

      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('页面样式', 'Page Styles')}</span>
          <div class="mdr-row" style="gap:2px">
            ${
              tokens
                ? `<button type="button" class="mdr-icon-btn" id="ux-tokens-copy" style="width:26px;height:26px" title="${L('复制 CSS', 'Copy CSS')}" aria-label="${L('复制 CSS', 'Copy CSS')}">${iconSvg('copy', 14)}</button>`
                : ''
            }
            <button type="button" class="mdr-icon-btn" id="ux-tokens" style="width:26px;height:26px" title="${L('提取页面样式', 'Extract styles')}" aria-label="${L('提取', 'Extract')}" ${extractingTokens ? 'disabled' : ''}>${iconSvg('refresh', 14)}</button>
          </div>
        </div>
        ${
          tokens
            ? (() => {
                const hasAny =
                  tokens.colors.length > 0 ||
                  tokens.fonts.length > 0 ||
                  tokens.fontSizes.length > 0 ||
                  tokens.radii.length > 0 ||
                  tokens.shadows.length > 0
                if (!hasAny) {
                  return `<div style="font-size:11.5px;color:var(--md-sys-color-on-surface-variant)">${L('未检测到样式 Token', 'No style tokens detected')}</div>`
                }
                return `
                  ${
                    tokens.colors.length
                      ? `
                        <div class="sp-swatch-grid">
                          ${tokens.colors
                            .slice(0, 14)
                            .map(
                              (c) =>
                                `<button type="button" class="sp-swatch" data-copy="${esc(c)}" title="${esc(c)} (${L('点击复制', 'Click to copy')})" style="background:${esc(c)}"></button>`,
                            )
                            .join('')}
                        </div>
                      `
                      : ''
                  }
                  <div class="sp-token-list">
                    ${
                      tokens.fonts.length
                        ? `<div class="sp-token-group">
                            <span class="sp-token-key">Fonts</span>
                            <div class="sp-token-tags">
                              ${tokens.fonts
                                .slice(0, 5)
                                .map(
                                  (f) =>
                                    `<button type="button" class="sp-token-tag" data-copy="${esc(f)}" title="${L('点击复制', 'Click to copy')}">${esc(f)}</button>`,
                                )
                                .join('')}
                            </div>
                          </div>`
                        : ''
                    }
                    ${
                      tokens.fontSizes.length
                        ? `<div class="sp-token-group">
                            <span class="sp-token-key">Scale</span>
                            <div class="sp-token-tags">
                              ${tokens.fontSizes
                                .slice(0, 8)
                                .map(
                                  (s) =>
                                    `<button type="button" class="sp-token-tag mdr-mono" data-copy="${esc(s)}" title="${L('点击复制', 'Click to copy')}">${esc(s)}</button>`,
                                )
                                .join('')}
                            </div>
                          </div>`
                        : ''
                    }
                    ${
                      tokens.radii.length
                        ? `<div class="sp-token-group">
                            <span class="sp-token-key">Radius</span>
                            <div class="sp-token-tags">
                              ${tokens.radii
                                .slice(0, 6)
                                .map(
                                  (r) =>
                                    `<button type="button" class="sp-token-tag mdr-mono" data-copy="${esc(r)}" title="${L('点击复制', 'Click to copy')}">${esc(r)}</button>`,
                                )
                                .join('')}
                            </div>
                          </div>`
                        : ''
                    }
                    ${
                      tokens.shadows.length
                        ? `<div class="sp-token-group">
                            <span class="sp-token-key">Shadows</span>
                            <div class="sp-token-shadows">
                              ${tokens.shadows
                                .slice(0, 3)
                                .map(
                                  (sh) =>
                                    `<button type="button" class="sp-token-shadow mdr-mono" data-copy="${esc(sh)}" title="${esc(sh)}">${esc(sh)}</button>`,
                                )
                                .join('')}
                            </div>
                          </div>`
                        : ''
                    }
                  </div>
                `
              })()
            : ''
        }
      </section>

      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('缓动曲线', 'Easing Curve')}</span>
          <button class="mdr-btn mdr-btn-text mdr-btn-sm sp-action-btn ${pageSnap.easingEditor ? 'active' : ''}" id="ux-apply-ease">${pageSnap.easingEditor ? L('关闭页面编辑器', 'Close Picker') : L('应用到页面', 'Page Picker')}</button>
        </div>
        <svg class="sp-easing-svg" id="ux-bezier-svg" viewBox="0 0 240 140">
          <rect x="20" y="20" width="200" height="100" fill="none" stroke="var(--md-sys-color-outline-variant)" stroke-dasharray="3 3" />
          <line id="ux-line-1" x1="20" y1="120" x2="${bx(x1)}" y2="${by(y1)}" stroke="var(--md-sys-color-outline)" stroke-width="1.2" />
          <line id="ux-line-2" x1="220" y1="20" x2="${bx(x2)}" y2="${by(y2)}" stroke="var(--md-sys-color-outline)" stroke-width="1.2" />
          <path id="ux-path" d="M 20 120 C ${bx(x1)} ${by(y1)}, ${bx(x2)} ${by(y2)}, 220 20" fill="none" stroke="var(--md-sys-color-primary)" stroke-width="2.5" />
          <circle id="ux-pt-1" data-pt="1" cx="${bx(x1)}" cy="${by(y1)}" r="6" fill="var(--md-sys-color-primary)" style="cursor:grab" />
          <circle id="ux-pt-2" data-pt="2" cx="${bx(x2)}" cy="${by(y2)}" r="6" fill="var(--md-sys-color-tertiary)" style="cursor:grab" />
        </svg>
        <div class="sp-easing-track" id="ux-track"><div class="sp-easing-ball" id="ux-ball"></div></div>
        <div class="sp-row">
          <code class="mdr-mono" style="font-size:11px;cursor:pointer" id="ux-curve-code" title="${L('复制', 'Copy')}">${cssCurve}</code>
          <button class="mdr-icon-btn" id="ux-play" style="width:26px;height:26px" title="${L('播放', 'Play')}" aria-label="${L('播放', 'Play')}">${iconSvg('play', 14)}</button>
        </div>
        <div class="sp-chip-grid" id="ux-ease-presets">
          <button class="sp-chip" data-b="0.05,0.7,0.1,1">${L('缓入', 'Enter')}</button>
          <button class="sp-chip" data-b="0.2,0,0,1">${L('标准', 'Standard')}</button>
          <button class="sp-chip" data-b="0.34,1.56,0.64,1">${L('弹性', 'Spring')}</button>
          <button class="sp-chip" data-b="0.3,0,0.8,0.15">${L('缓出', 'Exit')}</button>
        </div>
      </section>
    `

    body.querySelector('#ux-pick')!.addEventListener('click', () => void pickColor())
    const colorInput = body.querySelector<HTMLInputElement>('#ux-color-input')
    if (colorInput) {
      colorInput.addEventListener('change', () => {
        if (/^#[0-9A-Fa-f]{6}$/.test(colorInput.value)) {
          recordPickedColor(colorInput.value, true)
        }
      })
    }
    body.querySelector('#ux-hist')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-hex]')
      if (!btn) return
      pickedHex = btn.dataset.hex!
      savePickedHex(pickedHex)
      draw()
    })
    body.querySelectorAll<HTMLElement>('[data-copy]').forEach((el) => {
      el.addEventListener('click', () => {
        void mdrBridge.fs.copyText(el.dataset.copy!)
        showToast(el.dataset.copy!)
      })
    })

    body.querySelector<HTMLInputElement>('#ux-redline')!.addEventListener('change', (e) => {
      void sidepanelPageState.setOverlay('redline', 'redline', (e.target as HTMLInputElement).checked)
    })
    body.querySelector<HTMLInputElement>('#ux-a11y')!.addEventListener('change', (e) => {
      void sidepanelPageState.setOverlay('a11yAudit', 'a11yAudit', (e.target as HTMLInputElement).checked)
    })
    body.querySelector<HTMLInputElement>('#ux-taborder')!.addEventListener('change', (e) => {
      void sidepanelPageState.setOverlay('tabOrder', 'tabOrder', (e.target as HTMLInputElement).checked)
    })

    body.querySelector('#ux-tokens-copy')?.addEventListener('click', () => {
      if (!tokens) return
      void mdrBridge.fs.copyText(buildTokensCss(tokens))
      showToast(L('已复制 CSS 变量', 'Copied CSS variables'))
    })

    body.querySelector('#ux-tokens')!.addEventListener('click', async () => {
      clearTokenTimeout()
      extractingTokens = true
      draw()
      tokenTimeoutId = window.setTimeout(() => {
        tokenTimeoutId = null
        if (extractingTokens) {
          extractingTokens = false
          draw()
          showToast(
            L('当前页面不支持提取（请切换到普通网页）', 'Cannot extract from this page (switch to a normal web page)'),
          )
        }
      }, 1500)

      try {
        const res = await dispatchPageAction<DesignTokenResult>('extractDesignTokens', {})
        if (res && Array.isArray(res.colors)) {
          tokens = normalizeTokens(res)
          tokensUrl = sidepanelPageState.getSnapshot().url
          saveTokensForUrl(tokensUrl, tokens)
          extractingTokens = false
          clearTokenTimeout()
          draw()
        }
      } catch {
        // Fallback timeout will clear extracting state if no agent:result arrives
      }
    })

    // Interactive Bezier Handle Drag (in-place SVG update so pointer capture is preserved)
    const svg = body.querySelector<SVGSVGElement>('#ux-bezier-svg')!
    const line1 = svg.querySelector<SVGLineElement>('#ux-line-1')!
    const line2 = svg.querySelector<SVGLineElement>('#ux-line-2')!
    const curvePath = svg.querySelector<SVGPathElement>('#ux-path')!
    const pt1 = svg.querySelector<SVGCircleElement>('#ux-pt-1')!
    const pt2 = svg.querySelector<SVGCircleElement>('#ux-pt-2')!
    const curveCodeEl = body.querySelector<HTMLElement>('#ux-curve-code')!
    const getCssCurve = () => {
      const [cx1, cy1, cx2, cy2] = bezier
      return `cubic-bezier(${cx1.toFixed(2)}, ${cy1.toFixed(2)}, ${cx2.toFixed(2)}, ${cy2.toFixed(2)})`
    }
    const syncBezierUi = () => {
      const [cx1, cy1, cx2, cy2] = bezier
      const px1 = bx(cx1)
      const py1 = by(cy1)
      const px2 = bx(cx2)
      const py2 = by(cy2)
      line1.setAttribute('x2', String(px1))
      line1.setAttribute('y2', String(py1))
      line2.setAttribute('x2', String(px2))
      line2.setAttribute('y2', String(py2))
      curvePath.setAttribute('d', `M 20 120 C ${px1} ${py1}, ${px2} ${py2}, 220 20`)
      pt1.setAttribute('cx', String(px1))
      pt1.setAttribute('cy', String(py1))
      pt2.setAttribute('cx', String(px2))
      pt2.setAttribute('cy', String(py2))
      curveCodeEl.textContent = getCssCurve()
    }
    let draggingPt: 1 | 2 | null = null
    svg.addEventListener('pointerdown', (e) => {
      const pt = (e.target as Element).getAttribute('data-pt')
      if (pt === '1' || pt === '2') {
        draggingPt = pt === '1' ? 1 : 2
        svg.setPointerCapture(e.pointerId)
      }
    })
    svg.addEventListener('pointermove', (e) => {
      if (!draggingPt) return
      const rect = svg.getBoundingClientRect()
      const sx = ((e.clientX - rect.left) / rect.width) * 240
      const sy = ((e.clientY - rect.top) / rect.height) * 140
      const nx = Math.min(1, Math.max(0, (sx - 20) / 200))
      const ny = Math.min(1.6, Math.max(-0.6, (120 - sy) / 100))
      if (draggingPt === 1) bezier = [nx, ny, bezier[2], bezier[3]]
      else bezier = [bezier[0], bezier[1], nx, ny]
      syncBezierUi()
    })
    svg.addEventListener('pointerup', () => {
      if (draggingPt) saveBezier(bezier)
      draggingPt = null
    })
    svg.addEventListener('pointercancel', () => {
      if (draggingPt) saveBezier(bezier)
      draggingPt = null
    })

    const playPreview = () => {
      const ball = body.querySelector<HTMLElement>('#ux-ball')
      const track = body.querySelector<HTMLElement>('#ux-track')
      if (!ball || !track) return
      ball.style.transition = 'none'
      ball.style.transform = 'translateX(0)'
      void ball.offsetWidth
      ball.style.transition = `transform 700ms ${getCssCurve()}`
      ball.style.transform = `translateX(${Math.max(0, track.clientWidth - 12)}px)`
    }
    body.querySelector('#ux-play')!.addEventListener('click', playPreview)
    curveCodeEl.addEventListener('click', () => {
      const cur = getCssCurve()
      void mdrBridge.fs.copyText(cur)
      showToast(cur)
    })
    body.querySelector('#ux-ease-presets')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-b]')
      if (!btn) return
      const parts = btn.dataset.b!.split(',').map(Number)
      bezier = [parts[0], parts[1], parts[2], parts[3]]
      saveBezier(bezier)
      syncBezierUi()
      playPreview()
    })
    body.querySelector('#ux-apply-ease')!.addEventListener('click', () => {
      const next = !sidepanelPageState.getSnapshot().easingEditor
      void sidepanelPageState.setOverlay('easingEditor', 'easingEditor', next, { bezier })
    })
  }

  draw()
  void sidepanelPageState.syncNow()
}

// ── 4. Kernel Controls ──────────────────────────────────────────────────────

const SHADER_PRESETS: { id: MdrShaderPreset; zh: string; en: string }[] = [
  { id: 'none', zh: '关闭', en: 'None' },
  { id: 'eink', zh: '墨水屏', en: 'E-Ink' },
  { id: 'crt', zh: 'CRT', en: 'CRT' },
  { id: 'frosted', zh: '毛玻璃', en: 'Frosted' },
  { id: 'warm-paper', zh: '暖纸', en: 'Warm Paper' },
  { id: 'protanopia', zh: '红色盲模拟', en: 'Protanopia' },
  { id: 'deuteranopia', zh: '绿色盲模拟', en: 'Deuteranopia' },
  { id: 'tritanopia', zh: '蓝色盲模拟', en: 'Tritanopia' },
  { id: 'daltonize-protan', zh: '色觉增强 P', en: 'Daltonize P' },
  { id: 'daltonize-deutan', zh: '色觉增强 D', en: 'Daltonize D' },
  { id: 'daltonize-tritan', zh: '色觉增强 T', en: 'Daltonize T' },
]

const SHADER_BY_ID: Record<number, MdrShaderPreset> = {
  0: 'none',
  1: 'eink',
  2: 'crt',
  3: 'frosted',
  4: 'protanopia',
  5: 'deuteranopia',
  6: 'tritanopia',
  7: 'daltonize-protan',
  8: 'daltonize-deutan',
  9: 'daltonize-tritan',
  10: 'warm-paper',
}

interface NativeKernelState {
  shaderPresetId?: number
  shaderIntensity?: number
  timeDilation?: number
  hudEnabled?: boolean
  godMode?: boolean
  audioGain?: number
}

interface TabAudioDspState {
  voiceBoost: boolean
  denoise: boolean
}

const TAB_AUDIO_DSP_KEY = 'mdr.kernel.tabAudioDsp'

function loadTabAudioDspMap(liveTabIds?: Set<number>): Record<string, TabAudioDspState> {
  try {
    const raw = window.localStorage.getItem(TAB_AUDIO_DSP_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, TabAudioDspState> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, Partial<TabAudioDspState>>)) {
      if (liveTabIds && liveTabIds.size > 0 && !liveTabIds.has(Number(k))) continue
      if (v && typeof v === 'object') {
        out[k] = { voiceBoost: Boolean(v.voiceBoost), denoise: Boolean(v.denoise) }
      }
    }
    if (liveTabIds && liveTabIds.size > 0) {
      window.localStorage.setItem(TAB_AUDIO_DSP_KEY, JSON.stringify(out))
    }
    return out
  } catch {
    return {}
  }
}

function saveTabAudioDspMap(map: Record<string, TabAudioDspState>) {
  try {
    window.localStorage.setItem(TAB_AUDIO_DSP_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage failures
  }
}

export async function renderKernelPanel(ctx: PanelCtx) {
  const { body, headerActions, L, onCleanup } = ctx
  headerActions.innerHTML = ''

  let disposed = false
  const unsubs: Array<() => void> = []
  onCleanup(() => {
    disposed = true
    for (const u of unsubs) {
      try {
        u()
      } catch {
        // Ignore cleanup errors
      }
    }
  })

  const [prefDilation, prefShader, prefShaderIntensity, prefHud, prefGod, prefMultiViewport, tabsList, liveKernel] =
    await Promise.all([
      mdrBridge.db.preferences.get<number>('mdr.kernel.dilation', 1.0),
      mdrBridge.db.preferences.get<MdrShaderPreset>('mdr.kernel.shader', 'none'),
      mdrBridge.db.preferences.get<number>('mdr.kernel.shaderIntensity', 1.0),
      mdrBridge.db.preferences.get<boolean>('mdr.kernel.hud', false),
      mdrBridge.db.preferences.get<boolean>('mdr.kernel.godMode', false),
      mdrBridge.db.preferences.get<boolean>('mdr.kernel.multiViewport', false),
      mdrBridge.browser.tabs(),
      mdrBridge.isNative()
        ? mdrBridge.raw<NativeKernelState | null>('browser.kernelState', {}).catch(() => null)
        : Promise.resolve(null),
    ])
  if (disposed || ctx.isDisposed?.()) return

  let dilation =
    typeof liveKernel?.timeDilation === 'number' && Number.isFinite(liveKernel.timeDilation)
      ? liveKernel.timeDilation
      : prefDilation
  let shader: MdrShaderPreset =
    typeof liveKernel?.shaderPresetId === 'number' && SHADER_BY_ID[liveKernel.shaderPresetId]
      ? SHADER_BY_ID[liveKernel.shaderPresetId]
      : prefShader
  let shaderIntensity =
    typeof liveKernel?.shaderIntensity === 'number' && Number.isFinite(liveKernel.shaderIntensity)
      ? liveKernel.shaderIntensity
      : prefShaderIntensity
  let hudEnabled = typeof liveKernel?.hudEnabled === 'boolean' ? liveKernel.hudEnabled : prefHud
  let godMode = typeof liveKernel?.godMode === 'boolean' ? liveKernel.godMode : prefGod
  let multiViewport = prefMultiViewport

  let tabs: BrowserTabInfo[] = tabsList
  const liveIds = new Set(tabs.map((t) => t.id))
  const dspMap = loadTabAudioDspMap(liveIds)
  const getTabDsp = (tabId: number): TabAudioDspState => dspMap[String(tabId)] ?? { voiceBoost: false, denoise: false }

  const activeTab = tabs.find((t) => t.active) ?? tabs[0]
  let selectedTabId = activeTab?.id ?? 1
  let audioVolume = Math.round(
    (typeof activeTab?.volume === 'number'
      ? activeTab.volume
      : typeof liveKernel?.audioGain === 'number'
        ? liveKernel.audioGain
        : 1) * 100,
  )
  let voiceBoost = getTabDsp(selectedTabId).voiceBoost
  let denoise = getTabDsp(selectedTabId).denoise

  const applyDilation = (rate: number) => {
    dilation = Math.min(10, Math.max(0.1, Number(rate.toFixed(2))))
    void mdrBridge.db.preferences.set('mdr.kernel.dilation', dilation)
    void mdrBridge.browser.setDilation(dilation)
  }

  const syncRuntimeSwitches = () => {
    if (disposed) return
    const pageSnap = sidepanelPageState.getSnapshot()
    const dilSlider = body.querySelector<HTMLInputElement>('#k-dil-slider')
    if (dilSlider && document.activeElement !== dilSlider) dilSlider.value = String(dilation)
    const dilVal = body.querySelector<HTMLElement>('#k-dil-val')
    if (dilVal) dilVal.textContent = `${dilation.toFixed(2)}×`
    body.querySelectorAll<HTMLButtonElement>('#k-dil-presets [data-rate]').forEach((b) => {
      b.classList.toggle('active', Math.abs(dilation - Number(b.dataset.rate)) < 0.03)
    })
    const hudEl = body.querySelector<HTMLInputElement>('#k-hud')
    if (hudEl) hudEl.checked = hudEnabled
    const godEl = body.querySelector<HTMLInputElement>('#k-god')
    if (godEl) godEl.checked = godMode
    const mvpEl = body.querySelector<HTMLInputElement>('#k-mvp')
    if (mvpEl) mvpEl.checked = multiViewport
    body.querySelector<HTMLButtonElement>('#k-distract')?.classList.toggle('active', pageSnap.distractionPicker)
    body.querySelector<HTMLButtonElement>('#k-tearoff')?.classList.toggle('active', pageSnap.tearOffPicker)
    body.querySelector<HTMLButtonElement>('#k-physics')?.classList.toggle('active', pageSnap.physicsDestruction)
    const voiceEl = body.querySelector<HTMLInputElement>('#k-voice')
    if (voiceEl) voiceEl.checked = voiceBoost
    const denoiseEl = body.querySelector<HTMLInputElement>('#k-denoise')
    if (denoiseEl) denoiseEl.checked = denoise
    const volSlider = body.querySelector<HTMLInputElement>('#k-vol-slider')
    if (volSlider && document.activeElement !== volSlider) volSlider.value = String(audioVolume)
    const volVal = body.querySelector<HTMLElement>('#k-vol-val')
    if (volVal) volVal.textContent = `${audioVolume}%`
  }

  let trackedActiveTabId = activeTab?.id ?? 0

  const draw = () => {
    const pageSnap = sidepanelPageState.getSnapshot()
    body.innerHTML = `
      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('页面倍速', 'Page Speed')}</span>
          <span class="mdr-num mdr-muted" style="font-size:11.5px" id="k-dil-val">${dilation.toFixed(2)}×</span>
        </div>
        <input type="range" class="sp-slider" id="k-dil-slider" min="0.1" max="10" step="0.05" value="${dilation}" />
        <div class="sp-chip-grid" id="k-dil-presets">
          ${[0.1, 0.25, 0.5, 1, 2, 5, 10]
            .map(
              (r) =>
                `<button class="sp-chip mdr-num ${Math.abs(dilation - r) < 0.03 ? 'active' : ''}" data-rate="${r}">${r}×</button>`,
            )
            .join('')}
        </div>
      </section>

      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('画面滤镜', 'Screen Filter')}</span>
          ${shader !== 'none' ? `<span class="mdr-num mdr-muted" style="font-size:11.5px" id="k-sh-val">${Math.round(shaderIntensity * 100)}%</span>` : '<span id="k-sh-val" hidden></span>'}
        </div>
        <div class="sp-chip-grid" id="k-shaders">
          ${SHADER_PRESETS.map(
            (s) => `<button class="sp-chip ${shader === s.id ? 'active' : ''}" data-shader="${s.id}">${L(s.zh, s.en)}</button>`,
          ).join('')}
        </div>
        <input type="range" class="sp-slider" id="k-sh-int" min="0" max="1" step="0.05" value="${shaderIntensity}" ${shader === 'none' ? 'hidden' : ''} />
      </section>

      <section class="sp-card">
        <div class="sp-row">
          <span>${L('性能浮窗', 'Performance Overlay')}</span>
          <input type="checkbox" class="mdr-switch" id="k-hud" ${hudEnabled ? 'checked' : ''} />
        </div>
        <div class="sp-row">
          <span>${L('解除复制限制', 'Unlock Copy')}</span>
          <input type="checkbox" class="mdr-switch" id="k-god" ${godMode ? 'checked' : ''} />
        </div>
        <div class="sp-row">
          <span>${L('双屏预览', 'Dual Preview')}</span>
          <input type="checkbox" class="mdr-switch" id="k-mvp" ${multiViewport ? 'checked' : ''} />
        </div>
        <div class="sp-chip-grid" style="padding-top:4px">
          <button class="sp-chip ${pageSnap.distractionPicker ? 'active' : ''}" id="k-distract">${L('隐藏元素', 'Hide Element')}</button>
          <button class="sp-chip ${pageSnap.tearOffPicker ? 'active' : ''}" id="k-tearoff">${L('悬浮元素', 'Float Element')}</button>
          <button class="sp-chip ${pageSnap.physicsDestruction ? 'active' : ''}" id="k-physics">${L('重力彩蛋', 'Gravity')}</button>
        </div>
      </section>

      <section class="sp-card">
        <div class="sp-row">
          <span class="sp-label">${L('标签音量', 'Tab Audio')}</span>
          <span class="mdr-num mdr-muted" style="font-size:11.5px" id="k-vol-val">${audioVolume}%</span>
        </div>
        <select class="mdr-select" id="k-tab-sel" style="height:30px;font-size:12px">
          ${tabs
            .map(
              (t) =>
                `<option value="${t.id}" ${t.id === selectedTabId ? 'selected' : ''}>${t.audible ? '♪ ' : ''}${esc(t.title || t.url)}</option>`,
            )
            .join('')}
        </select>
        <input type="range" class="sp-slider" id="k-vol-slider" min="0" max="400" step="5" value="${audioVolume}" />
        <div class="sp-row">
          <span>${L('人声增强', 'Voice Enhance')}</span>
          <input type="checkbox" class="mdr-switch" id="k-voice" ${voiceBoost ? 'checked' : ''} />
        </div>
        <div class="sp-row">
          <span>${L('降噪去底噪', 'Denoise')}</span>
          <input type="checkbox" class="mdr-switch" id="k-denoise" ${denoise ? 'checked' : ''} />
        </div>
      </section>
    `

    const dilSlider = body.querySelector<HTMLInputElement>('#k-dil-slider')!
    dilSlider.addEventListener('input', () => {
      applyDilation(Number(dilSlider.value))
      syncRuntimeSwitches()
    })
    body.querySelector('#k-dil-presets')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-rate]')
      if (!btn) return
      applyDilation(Number(btn.dataset.rate))
      draw()
    })

    body.querySelector('#k-shaders')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-shader]')
      if (!btn) return
      shader = btn.dataset.shader as MdrShaderPreset
      void mdrBridge.db.preferences.set('mdr.kernel.shader', shader)
      void mdrBridge.browser.setShader(shader, shaderIntensity)
      draw()
    })
    const shInt = body.querySelector<HTMLInputElement>('#k-sh-int')!
    const shVal = body.querySelector<HTMLElement>('#k-sh-val')!
    shInt.addEventListener('input', () => {
      shaderIntensity = Number(shInt.value)
      shVal.textContent = `${Math.round(shaderIntensity * 100)}%`
      void mdrBridge.db.preferences.set('mdr.kernel.shaderIntensity', shaderIntensity)
      void mdrBridge.browser.setShader(shader, shaderIntensity)
    })

    body.querySelector<HTMLInputElement>('#k-hud')!.addEventListener('change', (e) => {
      hudEnabled = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.kernel.hud', hudEnabled)
      void mdrBridge.browser.setHud(hudEnabled)
    })
    body.querySelector<HTMLInputElement>('#k-god')!.addEventListener('change', (e) => {
      godMode = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.kernel.godMode', godMode)
      if (mdrBridge.isNative()) {
        void mdrBridge.browser.toggleGodMode(godMode)
      } else {
        void sidepanelPageState.setOverlay('godMode', 'godMode', godMode, { spoofVisibility: true })
      }
    })
    body.querySelector<HTMLInputElement>('#k-mvp')!.addEventListener('change', (e) => {
      multiViewport = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.kernel.multiViewport', multiViewport)
      void mdrBridge.browser.runCommand('toggle.multiViewport', { enabled: multiViewport })
    })

    body.querySelector('#k-distract')!.addEventListener('click', () => {
      const next = !sidepanelPageState.getSnapshot().distractionPicker
      void sidepanelPageState.setOverlay('distractionPicker', 'distractionPicker', next)
    })
    body.querySelector('#k-tearoff')!.addEventListener('click', () => {
      const next = !sidepanelPageState.getSnapshot().tearOffPicker
      void sidepanelPageState.setOverlay('tearOffPicker', 'tearOffPicker', next)
    })
    body.querySelector('#k-physics')!.addEventListener('click', () => {
      const next = !sidepanelPageState.getSnapshot().physicsDestruction
      void sidepanelPageState.setOverlay('physicsDestruction', 'physicsDestruction', next)
    })

    const sendAudio = () => {
      dspMap[String(selectedTabId)] = { voiceBoost, denoise }
      saveTabAudioDspMap(dspMap)
      void mdrBridge.browser.setAudio({
        tabId: selectedTabId,
        volume: audioVolume / 100,
        voiceBoost,
        denoise,
      })
    }

    body.querySelector<HTMLSelectElement>('#k-tab-sel')!.addEventListener('change', (e) => {
      selectedTabId = Number((e.target as HTMLSelectElement).value)
      const tab = tabs.find((t) => t.id === selectedTabId)
      const dsp = getTabDsp(selectedTabId)
      audioVolume = Math.round((tab?.volume ?? 1) * 100)
      voiceBoost = dsp.voiceBoost
      denoise = dsp.denoise
      draw()
    })
    const volSlider = body.querySelector<HTMLInputElement>('#k-vol-slider')!
    const volVal = body.querySelector<HTMLElement>('#k-vol-val')!
    volSlider.addEventListener('input', () => {
      audioVolume = Number(volSlider.value)
      volVal.textContent = `${audioVolume}%`
      sendAudio()
    })
    body.querySelector<HTMLInputElement>('#k-voice')!.addEventListener('change', (e) => {
      voiceBoost = (e.target as HTMLInputElement).checked
      sendAudio()
    })
    body.querySelector<HTMLInputElement>('#k-denoise')!.addEventListener('change', (e) => {
      denoise = (e.target as HTMLInputElement).checked
      sendAudio()
    })
  }

  draw()

  unsubs.push(
    mdrBridge.on<{ enabled?: boolean }>('hud:changed', (evt) => {
      if (typeof evt?.enabled === 'boolean' && evt.enabled !== hudEnabled) {
        hudEnabled = evt.enabled
        syncRuntimeSwitches()
      }
    }),
    mdrBridge.on<{ presetId?: number; intensity?: number }>('shader:changed', (evt) => {
      let changed = false
      if (typeof evt?.presetId === 'number' && SHADER_BY_ID[evt.presetId] && SHADER_BY_ID[evt.presetId] !== shader) {
        shader = SHADER_BY_ID[evt.presetId]
        changed = true
      }
      if (typeof evt?.intensity === 'number' && Number.isFinite(evt.intensity) && evt.intensity !== shaderIntensity) {
        shaderIntensity = evt.intensity
        changed = true
      }
      if (changed && !disposed) draw()
    }),
    mdrBridge.on<{ enabled?: boolean }>('godmode:changed', (evt) => {
      if (typeof evt?.enabled === 'boolean' && evt.enabled !== godMode) {
        godMode = evt.enabled
        syncRuntimeSwitches()
      }
    }),
    mdrBridge.on<{ tabId?: number; volume?: number; voiceBoost?: boolean; denoise?: boolean }>('audio:changed', (evt) => {
      const tid = typeof evt?.tabId === 'number' && evt.tabId > 0 ? evt.tabId : selectedTabId
      if (typeof evt?.voiceBoost === 'boolean' || typeof evt?.denoise === 'boolean') {
        const prev = getTabDsp(tid)
        dspMap[String(tid)] = {
          voiceBoost: typeof evt.voiceBoost === 'boolean' ? evt.voiceBoost : prev.voiceBoost,
          denoise: typeof evt.denoise === 'boolean' ? evt.denoise : prev.denoise,
        }
        saveTabAudioDspMap(dspMap)
      }
      if (tid === selectedTabId) {
        if (typeof evt?.volume === 'number' && Number.isFinite(evt.volume)) {
          audioVolume = Math.round(evt.volume * 100)
        }
        const cur = getTabDsp(selectedTabId)
        voiceBoost = cur.voiceBoost
        denoise = cur.denoise
        syncRuntimeSwitches()
      }
    }),
    sidepanelPageState.subscribe((snap) => {
      if (disposed) return
      if (snap.synced && snap.godMode !== godMode) {
        godMode = snap.godMode
      }
      syncRuntimeSwitches()
      if (snap.tabId > 0 && snap.tabId !== trackedActiveTabId) {
        trackedActiveTabId = snap.tabId
        void Promise.all([
          mdrBridge.browser.tabs().catch(() => tabs),
          mdrBridge.isNative()
            ? mdrBridge.raw<NativeKernelState | null>('browser.kernelState', { tabId: snap.tabId }).catch(() => null)
            : Promise.resolve(null),
        ]).then(([nextTabs, ks]) => {
          if (disposed) return
          tabs = nextTabs
          const act = tabs.find((t) => t.id === snap.tabId) ?? tabs.find((t) => t.active) ?? tabs[0]
          if (act) {
            selectedTabId = act.id
            const dsp = getTabDsp(selectedTabId)
            audioVolume = Math.round((act.volume ?? ks?.audioGain ?? 1) * 100)
            voiceBoost = dsp.voiceBoost
            denoise = dsp.denoise
          }
          if (typeof ks?.godMode === 'boolean') godMode = ks.godMode
          draw()
        })
      }
    }),
  )
  void sidepanelPageState.syncNow()
}

// ── 6. Mihomo Mini ──────────────────────────────────────────────────────────

export async function renderProxyPanel(ctx: PanelCtx) {
  const { body, headerActions, L, onCleanup } = ctx
  headerActions.innerHTML = `
    <button class="mdr-icon-btn" id="sp-px-test" style="width:28px;height:28px" title="${L('测速', 'Ping')}" aria-label="${L('测速', 'Ping')}">${iconSvg('bolt', 16)}</button>
    <button class="mdr-icon-btn" id="sp-px-full" style="width:28px;height:28px" title="${L('打开代理页', 'Open Proxy')}" aria-label="${L('打开代理页', 'Open Proxy')}">${iconSvg('external', 15)}</button>
  `
  headerActions.querySelector('#sp-px-full')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl('mdr://proxy')
  })

  let status: ProxyStatus = await mdrBridge.browser.proxy.status()
  let alive = true
  const timer = window.setInterval(async () => {
    if (!alive) return
    status = await mdrBridge.browser.proxy.status()
    draw()
  }, 2000)
  onCleanup(() => {
    alive = false
    window.clearInterval(timer)
  })

  headerActions.querySelector('#sp-px-test')!.addEventListener('click', async () => {
    for (const node of status.nodes) {
      const r = await mdrBridge.browser.proxy.testDelay(node.name)
      node.delayMs = r.delayMs
    }
    draw()
  })

  const delayColor = (ms: number) =>
    ms <= 0 ? 'var(--md-sys-color-on-surface-variant)' : ms < 150 ? 'var(--md-sys-color-success)' : ms < 400 ? 'var(--md-sys-color-warning)' : 'var(--md-sys-color-error)'

  let renderedNodeKey = ''
  body.innerHTML = `
    <section class="sp-card">
      <div class="sp-row">
        <span class="mdr-row" id="px-status" style="gap:6px;font-size:12px">
          <span id="px-dot" style="width:7px;height:7px;border-radius:50%"></span>
          <span id="px-state-lbl"></span>
        </span>
        <span class="mdr-num" id="px-speed" style="font-size:12px"></span>
      </div>
      <div class="sp-row">
        <span class="sp-label" id="px-group"></span>
        <strong id="px-active" style="font-size:12.5px"></strong>
      </div>
    </section>
    <div style="display:flex;flex-direction:column;gap:5px" id="px-nodes"></div>
  `
  const statusEl = body.querySelector<HTMLElement>('#px-status')!
  const dotEl = body.querySelector<HTMLElement>('#px-dot')!
  const stateLblEl = body.querySelector<HTMLElement>('#px-state-lbl')!
  const speedEl = body.querySelector<HTMLElement>('#px-speed')!
  const groupEl = body.querySelector<HTMLElement>('#px-group')!
  const activeEl = body.querySelector<HTMLElement>('#px-active')!
  const nodesEl = body.querySelector<HTMLElement>('#px-nodes')!

  nodesEl.addEventListener('click', async (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-node]')
    if (!btn) return
    const name = btn.dataset.node!
    await mdrBridge.browser.proxy.selectNode(status.activeGroup, name)
    status = { ...status, activeNode: name }
    draw()
    showToast(name)
  })

  const draw = () => {
    statusEl.style.color = status.running ? 'var(--md-sys-color-success)' : 'var(--md-sys-color-on-surface-variant)'
    dotEl.style.background = status.running ? 'var(--md-sys-color-success)' : 'var(--md-sys-color-outline)'
    stateLblEl.textContent = status.running ? L('运行中', 'Online') : L('离线', 'Offline')
    speedEl.textContent = `↑ ${formatSpeed(status.uploadBps)}  ↓ ${formatSpeed(status.downloadBps)}`
    groupEl.textContent = status.activeGroup
    activeEl.textContent = status.activeNode

    const nextKey = status.nodes.map((n) => `${n.name}\0${n.type}`).join('\n')
    if (nextKey !== renderedNodeKey) {
      renderedNodeKey = nextKey
      nodesEl.innerHTML = status.nodes
        .map(
          (n) => `
            <button type="button" class="sp-list-row ${n.name === status.activeNode ? 'active' : ''}" data-node="${esc(n.name)}">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(n.name)}</span>
              <span class="mdr-num" data-delay style="font-size:11.5px;color:${delayColor(n.delayMs)}">${n.delayMs > 0 ? `${n.delayMs} ms` : '—'}</span>
            </button>
          `,
        )
        .join('')
    } else {
      const buttons = nodesEl.querySelectorAll<HTMLButtonElement>('[data-node]')
      status.nodes.forEach((n, idx) => {
        const btn = buttons[idx]
        if (!btn) return
        btn.classList.toggle('active', n.name === status.activeNode)
        const dEl = btn.querySelector<HTMLElement>('[data-delay]')
        if (dEl) {
          dEl.style.color = delayColor(n.delayMs)
          dEl.textContent = n.delayMs > 0 ? `${n.delayMs} ms` : '—'
        }
      })
    }
  }

  draw()
}
