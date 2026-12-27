/**
 * UX & Visual Perception Lab Module (mdr://lab?module=ux)
 * 1. Fitts's Law — playable timed target test + live OLS regression (MT = a + b·ID, R², bits/s)
 * 2. Hick's Law — playable 2 / 4 / 8 choice reaction test (click or keys 1-8) + log2(n+1) plot
 * 3. Gestalt Playground — interactive Canvas with Proximity, Similarity, Common Region, Closure, Continuity sliders
 * 4. OKLCH vs HSL — constant-L gradients, 12 hue swatches, exact WCAG Y luminance chart & Grayscale Proof
 */

import {
  createSubTabs,
  el,
  getThemePalette,
  observeHiDpiCanvas,
  resolveCanvasFont,
  setupCanvas,
  sizeHiDpiCanvas,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'

type UxSubTab = 'fitts' | 'hick' | 'gestalt' | 'oklch'

// ── OLS Linear Regression Helper ────────────────────────────────────────────

interface RegressionResult {
  a: number
  b: number
  r2: number
}

function fitLinearOls(xs: number[], ys: number[]): RegressionResult | null {
  const n = xs.length
  if (n < 2) return null
  const meanX = xs.reduce((s, v) => s + v, 0) / n
  const meanY = ys.reduce((s, v) => s + v, 0) / n
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }
  if (sxx < 1e-9) return null
  const b = sxy / sxx
  const a = meanY - b * meanX
  let ssRes = 0
  for (let i = 0; i < n; i++) {
    const pred = a + b * xs[i]
    ssRes += (ys[i] - pred) ** 2
  }
  const r2 = syy > 1e-9 ? Math.max(0, 1 - ssRes / syy) : 1
  return { a, b, r2 }
}

// ── Exact OKLCH / HSL / WCAG Luminance Color Math ───────────────────────────

interface Rgb01 {
  r: number
  g: number
  b: number
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function linearToSrgb(c: number): number {
  const v = clamp01(c)
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}

function srgbToLinear(c: number): number {
  const v = clamp01(c)
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

function oklchToSrgbRaw(L: number, C: number, hDeg: number): { r: number; g: number; b: number; inGamut: boolean } {
  const hRad = (hDeg * Math.PI) / 180
  const a = C * Math.cos(hRad)
  const b = C * Math.sin(hRad)

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  const rl = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s

  const inGamut = rl >= -0.001 && rl <= 1.001 && gl >= -0.001 && gl <= 1.001 && bl >= -0.001 && bl <= 1.001
  return {
    r: linearToSrgb(rl),
    g: linearToSrgb(gl),
    b: linearToSrgb(bl),
    inGamut,
  }
}

/** Gamut-mapped OKLCH -> sRGB via binary search on Chroma to preserve exact L & hue. */
function oklchToSrgb(L: number, C: number, hDeg: number): Rgb01 {
  const direct = oklchToSrgbRaw(L, C, hDeg)
  if (direct.inGamut) return { r: direct.r, g: direct.g, b: direct.b }
  let lo = 0
  let hi = C
  let best = oklchToSrgbRaw(L, 0, hDeg)
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5
    const probe = oklchToSrgbRaw(L, mid, hDeg)
    if (probe.inGamut) {
      best = probe
      lo = mid
    } else {
      hi = mid
    }
  }
  return { r: best.r, g: best.g, b: best.b }
}

function hslToSrgb(hDeg: number, s: number, l: number): Rgb01 {
  const h = ((hDeg % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) { r = c; g = x }
  else if (h < 120) { r = x; g = c }
  else if (h < 180) { g = c; b = x }
  else if (h < 240) { g = x; b = c }
  else if (h < 300) { r = x; b = c }
  else { r = c; b = x }
  return { r: clamp01(r + m), g: clamp01(g + m), b: clamp01(b + m) }
}

function wcagLuminance(rgb: Rgb01): number {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b)
}

function rgbToCss(rgb: Rgb01, grayscaleProof: boolean): string {
  if (grayscaleProof) {
    const Y = wcagLuminance(rgb)
    const g = Math.round(linearToSrgb(Y) * 255)
    return `rgb(${g},${g},${g})`
  }
  return `rgb(${Math.round(rgb.r * 255)},${Math.round(rgb.g * 255)},${Math.round(rgb.b * 255)})`
}

// ── Module Definition ───────────────────────────────────────────────────────

const UX_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/></svg>`

interface FittsTrial {
  d: number
  w: number
  id: number
  mt: number
}

export const uxModule: LabModuleDefinition = {
  id: 'ux',
  titleEn: 'UX & Perception',
  titleZh: '交互感知',
  iconSvg: UX_ICON,
  aliases: ['ux', 'fitts', 'hick', 'gestalt', 'oklch', 'color'],

  mount(ctx: LabContext): LabModuleInstance {
    const root = ctx.container
    root.innerHTML = ''

    let activeSub: UxSubTab = 'fitts'
    if (ctx.initialSub) {
      if (/hick/i.test(ctx.initialSub)) activeSub = 'hick'
      else if (/gestalt/i.test(ctx.initialSub)) activeSub = 'gestalt'
      else if (/oklch|hsl|color/i.test(ctx.initialSub)) activeSub = 'oklch'
    }

    const cleanups: (() => void)[] = []
    let subCleanups: (() => void)[] = []
    let activeRedraw: (() => void) | null = null

    const themeObs = new MutationObserver(() => activeRedraw?.())
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    cleanups.push(() => themeObs.disconnect())

    function clearSubCleanups() {
      for (const fn of subCleanups) fn()
      subCleanups = []
      activeRedraw = null
    }

    // Persistent states across sub-tab switches
    let fittsTrials: FittsTrial[] = []
    let fittsMisses = 0

    let hickN: 2 | 4 | 8 = 4
    let hickTrials: { n: 2 | 4 | 8; rt: number }[] = []

    const gestaltState = {
      proximity: 75,
      similarity: 80,
      region: 75,
      closure: 75,
      continuity: 80,
    }

    let colorL = 0.68
    let colorChromaPct = 75
    let grayscaleProof = false

    const subBar = el('div', { class: 'lab-subbar' })
    const tabsEl = createSubTabs<UxSubTab>(
      [
        { id: 'fitts', label: "Fitts's Law" },
        { id: 'hick', label: "Hick's Law" },
        { id: 'gestalt', label: 'Gestalt' },
        { id: 'oklch', label: 'OKLCH vs HSL' },
      ],
      activeSub,
      (id) => {
        activeSub = id
        renderSub()
      },
    )
    subBar.appendChild(tabsEl)
    const body = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    root.append(subBar, body)

    // ── Sub-tab 1: Fitts's Law ──────────────────────────────────────────────

    function renderFittsTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const demoBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Seed 12 Demo' })
      const clearBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Clear' })
      const arenaTag = el('span', { class: 'lab-tag pri', text: 'Click Center Start' })

      const arenaWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:310px;cursor:crosshair;' })
      const arenaCanvas = el('canvas', { class: 'lab-canvas' })
      arenaWrap.appendChild(arenaCanvas)

      const plotWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:230px;' })
      const plotCanvas = el('canvas', { class: 'lab-canvas' })
      plotWrap.appendChild(plotCanvas)

      const kvGrid = el('div', { class: 'lab-kv-grid' })

      const leftBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Target Arena · MT = a + b·log₂(D/W + 1)' }),
          arenaTag,
        ]),
        arenaWrap,
      ])

      const rightBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'OLS Linear Regression' }),
          el('div', { class: 'lab-toolbar' }, [demoBtn, clearBtn]),
        ]),
        plotWrap,
        kvGrid,
      ])

      body.appendChild(el('div', { class: 'lab-grid-2' }, [leftBox, rightBox]))

      let phase: 'idle' | 'active' = 'idle'
      let target = { x: 0, y: 0, w: 36, d: 100 }
      let tStart = 0
      let arenaW = 460
      const arenaH = 310

      function spawnTarget() {
        const cx = arenaW / 2
        const cy = arenaH / 2
        const widths = [18, 26, 36, 48, 62]
        const tw = widths[Math.floor(Math.random() * widths.length)]
        const maxR = Math.max(60, Math.min(cx, cy) - tw / 2 - 14)
        const minR = Math.min(maxR - 10, 48)
        const dist = minR + Math.random() * Math.max(10, maxR - minR)
        const angle = Math.random() * Math.PI * 2
        target = {
          x: cx + Math.cos(angle) * dist,
          y: cy + Math.sin(angle) * dist,
          w: tw,
          d: dist,
        }
        phase = 'active'
        tStart = performance.now()
        arenaTag.textContent = `D=${Math.round(dist)}px · W=${tw}px`
        arenaTag.className = 'lab-tag warn'
      }

      function drawArena() {
        const p = getThemePalette()
        arenaW = Math.max(280, arenaWrap.clientWidth || 460)
        const c = setupCanvas(arenaCanvas, arenaW, arenaH)
        c.clearRect(0, 0, arenaW, arenaH)

        const cx = arenaW / 2
        const cy = arenaH / 2

        // Subtle crosshair
        c.strokeStyle = p.outlineVariant
        c.globalAlpha = 0.25
        c.lineWidth = 1
        c.beginPath()
        c.moveTo(cx, 12)
        c.lineTo(cx, arenaH - 12)
        c.moveTo(12, cy)
        c.lineTo(arenaW - 12, cy)
        c.stroke()
        c.globalAlpha = 1

        if (phase === 'idle') {
          c.fillStyle = p.primaryContainer
          c.strokeStyle = p.primary
          c.lineWidth = 2.2
          c.beginPath()
          c.arc(cx, cy, 24, 0, Math.PI * 2)
          c.fill()
          c.stroke()

          c.fillStyle = p.onPrimaryContainer
          c.font = resolveCanvasFont('ui', 11, 700)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText('START', cx, cy)
        } else {
          // Guide line from center to target
          c.save()
          c.strokeStyle = p.outlineVariant
          c.setLineDash([4, 4])
          c.beginPath()
          c.moveTo(cx, cy)
          c.lineTo(target.x, target.y)
          c.stroke()
          c.restore()

          // Center dot
          c.fillStyle = p.outlineVariant
          c.beginPath()
          c.arc(cx, cy, 4, 0, Math.PI * 2)
          c.fill()

          // Target circle
          c.fillStyle = p.primary
          c.strokeStyle = p.onPrimary
          c.lineWidth = 2
          c.beginPath()
          c.arc(target.x, target.y, target.w / 2, 0, Math.PI * 2)
          c.fill()
          c.stroke()

          // Bullseye center
          c.fillStyle = p.onPrimary
          c.beginPath()
          c.arc(target.x, target.y, 2.5, 0, Math.PI * 2)
          c.fill()
        }
      }

      function drawPlot() {
        const p = getThemePalette()
        const w = Math.max(280, plotWrap.clientWidth || 460)
        const h = 230
        const c = setupCanvas(plotCanvas, w, h)
        c.clearRect(0, 0, w, h)

        const padL = 44
        const padR = 16
        const padT = 16
        const padB = 30
        const pw = w - padL - padR
        const ph = h - padT - padB

        const maxId = Math.max(5.5, ...fittsTrials.map((t) => t.id + 0.5))
        const maxMt = Math.max(700, ...fittsTrials.map((t) => t.mt * 1.15))

        // Axes
        c.strokeStyle = p.outlineVariant
        c.lineWidth = 1
        c.beginPath()
        c.moveTo(padL, padT)
        c.lineTo(padL, h - padB)
        c.lineTo(w - padR, h - padB)
        c.stroke()

        // Grid & axis labels
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 10, 500)
        c.textAlign = 'center'
        c.textBaseline = 'top'
        for (let id = 0; id <= Math.floor(maxId); id++) {
          const x = padL + (id / maxId) * pw
          c.fillText(String(id), x, h - padB + 6)
        }
        c.fillText('ID = log₂(D/W + 1)  [bits]', padL + pw / 2, h - 13)

        c.textAlign = 'right'
        c.textBaseline = 'middle'
        for (let i = 0; i <= 4; i++) {
          const mtVal = Math.round((maxMt * i) / 4)
          const y = h - padB - (i / 4) * ph
          c.fillText(`${mtVal}`, padL - 6, y)
        }

        const xs = fittsTrials.map((t) => t.id)
        const ys = fittsTrials.map((t) => t.mt)
        const reg = fitLinearOls(xs, ys)

        // Regression line
        if (reg) {
          const x0 = 0
          const x1 = maxId
          const y0 = reg.a + reg.b * x0
          const y1 = reg.a + reg.b * x1
          c.strokeStyle = p.primary
          c.lineWidth = 2
          c.beginPath()
          c.moveTo(padL + (x0 / maxId) * pw, h - padB - (Math.max(0, y0) / maxMt) * ph)
          c.lineTo(padL + (x1 / maxId) * pw, h - padB - (Math.min(maxMt, Math.max(0, y1)) / maxMt) * ph)
          c.stroke()
        }

        // Scatter points
        for (const t of fittsTrials) {
          const x = padL + (t.id / maxId) * pw
          const y = h - padB - (Math.min(maxMt, t.mt) / maxMt) * ph
          c.fillStyle = p.tertiary
          c.beginPath()
          c.arc(x, y, 4.2, 0, Math.PI * 2)
          c.fill()
        }

        const throughput =
          fittsTrials.length > 0
            ? fittsTrials.reduce((s, t) => s + t.id / (Math.max(20, t.mt) / 1000), 0) / fittsTrials.length
            : 0

        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Trials / Miss</span><span class="lab-kv-val">${fittsTrials.length} / ${fittsMisses}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">a + b·ID</span><span class="lab-kv-val">${reg ? `${reg.a.toFixed(0)} + ${reg.b.toFixed(0)}·ID` : 'Need ≥2'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">R²</span><span class="lab-kv-val">${reg ? reg.r2.toFixed(3) : '—'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Throughput</span><span class="lab-kv-val">${throughput > 0 ? `${throughput.toFixed(2)} bits/s` : '—'}</span></div>
        `
      }

      arenaCanvas.addEventListener('pointerdown', (e) => {
        const rect = arenaCanvas.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        const cx = arenaW / 2
        const cy = arenaH / 2

        if (phase === 'idle') {
          if (Math.hypot(mx - cx, my - cy) <= 28) {
            spawnTarget()
            drawArena()
          }
        } else {
          if (Math.hypot(mx - target.x, my - target.y) <= target.w / 2 + 2) {
            const mt = performance.now() - tStart
            const id = Math.log2(target.d / target.w + 1)
            fittsTrials.push({ d: target.d, w: target.w, id, mt })
            phase = 'idle'
            arenaTag.textContent = `${Math.round(mt)} ms · ID ${id.toFixed(2)}`
            arenaTag.className = 'lab-tag ok'
            drawArena()
            drawPlot()
          } else {
            fittsMisses++
            arenaTag.textContent = `Miss (${fittsMisses})`
            arenaTag.className = 'lab-tag err'
            drawPlot()
          }
        }
      })

      demoBtn.addEventListener('click', () => {
        // Realistic human Fitts samples: a≈110ms, b≈135ms/bit + small jitter
        const pairs: [number, number][] = [
          [60, 56], [85, 52], [110, 48], [130, 42], [95, 34], [140, 36],
          [120, 26], [160, 30], [150, 22], [185, 24], [190, 18], [210, 18],
        ]
        fittsTrials = pairs.map(([d, w], i) => {
          const id = Math.log2(d / w + 1)
          const noise = (((i * 73) % 19) - 9) * 4.5
          return { d, w, id, mt: Math.max(120, 110 + 135 * id + noise) }
        })
        fittsMisses = 0
        drawPlot()
      })

      clearBtn.addEventListener('click', () => {
        fittsTrials = []
        fittsMisses = 0
        phase = 'idle'
        arenaTag.textContent = 'Click Center Start'
        arenaTag.className = 'lab-tag pri'
        drawArena()
        drawPlot()
      })

      const redrawAll = () => {
        drawArena()
        drawPlot()
      }
      activeRedraw = redrawAll
      subCleanups.push(
        observeHiDpiCanvas(arenaWrap, redrawAll, { observeTheme: false }),
        observeHiDpiCanvas(plotWrap, redrawAll, { observeTheme: false }),
      )
      redrawAll()
    }

    // ── Sub-tab 2: Hick's Law ───────────────────────────────────────────────

    function renderHickTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      let hickState: 'idle' | 'wait' | 'go' = 'idle'
      let activeIdx = -1
      let goTime = 0
      let waitTimer: number | null = null

      const nSeg = createSubTabs<'2' | '4' | '8'>(
        [
          { id: '2', label: '2 Choices' },
          { id: '4', label: '4 Choices' },
          { id: '8', label: '8 Choices' },
        ],
        String(hickN) as '2' | '4' | '8',
        (v) => {
          hickN = Number(v) as 2 | 4 | 8
          cancelPending()
          buildChoiceButtons()
        },
      )

      const startBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Start Trial' })
      const demoBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Seed Demo' })
      const clearBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Clear' })
      const statusTag = el('span', { class: 'lab-tag', text: 'Click Start or Keys 1–8' })

      const padGrid = el('div', {
        style: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;min-height:170px;align-content:center;',
      })

      const plotWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:230px;' })
      const plotCanvas = el('canvas', { class: 'lab-canvas' })
      plotWrap.appendChild(plotCanvas)
      const kvGrid = el('div', { class: 'lab-kv-grid' })

      const leftBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [nSeg, statusTag]),
        padGrid,
        el('div', { class: 'lab-toolbar' }, [startBtn, el('span', { class: 'lab-field-label', text: 'Shortcuts: 1–8 · Space=Start' })]),
      ])

      const rightBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'RT vs log₂(n + 1)' }),
          el('div', { class: 'lab-toolbar' }, [demoBtn, clearBtn]),
        ]),
        plotWrap,
        kvGrid,
      ])

      body.appendChild(el('div', { class: 'lab-grid-2' }, [leftBox, rightBox]))

      const choiceBtns: HTMLButtonElement[] = []

      function cancelPending() {
        if (waitTimer !== null) {
          window.clearTimeout(waitTimer)
          waitTimer = null
        }
        hickState = 'idle'
        activeIdx = -1
        updateButtonStyles()
      }

      function updateButtonStyles() {
        choiceBtns.forEach((btn, idx) => {
          const lit = hickState === 'go' && idx === activeIdx
          btn.style.background = lit
            ? 'var(--md-sys-color-primary)'
            : 'var(--md-sys-color-surface-container)'
          btn.style.color = lit
            ? 'var(--md-sys-color-on-primary)'
            : 'var(--md-sys-color-on-surface)'
          btn.style.borderColor = lit
            ? 'var(--md-sys-color-primary)'
            : 'var(--md-sys-color-outline-variant)'
          btn.style.transform = lit ? 'scale(1.03)' : ''
        })
      }

      function handleChoice(idx: number) {
        if (hickState === 'wait') {
          cancelPending()
          statusTag.textContent = 'Too early!'
          statusTag.className = 'lab-tag err'
          return
        }
        if (hickState !== 'go') return
        if (idx === activeIdx) {
          const rt = performance.now() - goTime
          hickTrials.push({ n: hickN, rt })
          hickState = 'idle'
          activeIdx = -1
          updateButtonStyles()
          statusTag.textContent = `${Math.round(rt)} ms (n=${hickN})`
          statusTag.className = 'lab-tag ok'
          drawHickPlot()
        } else {
          statusTag.textContent = `Wrong key #${idx + 1}`
          statusTag.className = 'lab-tag err'
        }
      }

      function buildChoiceButtons() {
        padGrid.innerHTML = ''
        choiceBtns.length = 0
        padGrid.style.gridTemplateColumns = hickN === 2 ? 'repeat(2,minmax(0,1fr))' : 'repeat(4,minmax(0,1fr))'
        for (let i = 0; i < hickN; i++) {
          const btn = el('button', {
            type: 'button',
            text: String(i + 1),
            style: 'height:74px;border-radius:14px;border:1.5px solid var(--md-sys-color-outline-variant);font-family:var(--mdr-font-mono);font-size:20px;font-weight:700;cursor:pointer;transition:transform 90ms ease, background-color 90ms ease;',
          })
          btn.addEventListener('click', () => handleChoice(i))
          choiceBtns.push(btn)
          padGrid.appendChild(btn)
        }
        updateButtonStyles()
      }

      function startTrial() {
        cancelPending()
        hickState = 'wait'
        statusTag.textContent = 'Wait...'
        statusTag.className = 'lab-tag warn'
        const delay = 380 + Math.random() * 580
        waitTimer = window.setTimeout(() => {
          waitTimer = null
          activeIdx = Math.floor(Math.random() * hickN)
          hickState = 'go'
          goTime = performance.now()
          statusTag.textContent = `GO! Press #${activeIdx + 1}`
          statusTag.className = 'lab-tag pri'
          updateButtonStyles()
        }, delay)
      }

      function drawHickPlot() {
        const p = getThemePalette()
        const w = Math.max(280, plotWrap.clientWidth || 460)
        const h = 230
        const c = setupCanvas(plotCanvas, w, h)
        c.clearRect(0, 0, w, h)

        const padL = 44
        const padR = 16
        const padT = 16
        const padB = 30
        const pw = w - padL - padR
        const ph = h - padT - padB

        const maxX = 3.5 // log2(8+1) = 3.17
        const maxY = Math.max(700, ...hickTrials.map((t) => t.rt * 1.15))

        // Axes
        c.strokeStyle = p.outlineVariant
        c.lineWidth = 1
        c.beginPath()
        c.moveTo(padL, padT)
        c.lineTo(padL, h - padB)
        c.lineTo(w - padR, h - padB)
        c.stroke()

        const ns: (2 | 4 | 8)[] = [2, 4, 8]
        const means: { n: 2 | 4 | 8; x: number; mean: number | null; count: number }[] = ns.map((n) => {
          const list = hickTrials.filter((t) => t.n === n)
          const mean = list.length ? list.reduce((s, t) => s + t.rt, 0) / list.length : null
          return { n, x: Math.log2(n + 1), mean, count: list.length }
        })

        // X ticks for n=2, 4, 8
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 10, 500)
        c.textAlign = 'center'
        c.textBaseline = 'top'
        for (const m of means) {
          const x = padL + (m.x / maxX) * pw
          c.fillText(`n=${m.n} (${m.x.toFixed(2)})`, x, h - padB + 5)
        }
        c.textAlign = 'right'
        c.textBaseline = 'middle'
        for (let i = 0; i <= 4; i++) {
          const yv = Math.round((maxY * i) / 4)
          const y = h - padB - (i / 4) * ph
          c.fillText(`${yv}`, padL - 6, y)
        }

        // Fit OLS across all individual trials
        const reg = fitLinearOls(
          hickTrials.map((t) => Math.log2(t.n + 1)),
          hickTrials.map((t) => t.rt),
        )
        if (reg) {
          c.strokeStyle = p.primary
          c.lineWidth = 2
          c.beginPath()
          const y0 = Math.max(0, Math.min(maxY, reg.a + reg.b * 1.0))
          const y1 = Math.max(0, Math.min(maxY, reg.a + reg.b * 3.3))
          c.moveTo(padL + (1.0 / maxX) * pw, h - padB - (y0 / maxY) * ph)
          c.lineTo(padL + (3.3 / maxX) * pw, h - padB - (y1 / maxY) * ph)
          c.stroke()
        }

        // Individual dots
        for (const t of hickTrials) {
          const x = padL + (Math.log2(t.n + 1) / maxX) * pw
          const y = h - padB - (Math.min(maxY, t.rt) / maxY) * ph
          c.fillStyle = p.tertiary
          c.globalAlpha = 0.45
          c.beginPath()
          c.arc(x, y, 3.5, 0, Math.PI * 2)
          c.fill()
        }
        c.globalAlpha = 1

        // Mean points
        for (const m of means) {
          if (m.mean === null) continue
          const x = padL + (m.x / maxX) * pw
          const y = h - padB - (Math.min(maxY, m.mean) / maxY) * ph
          c.fillStyle = p.primary
          c.strokeStyle = p.surface
          c.lineWidth = 2
          c.beginPath()
          c.arc(x, y, 6, 0, Math.PI * 2)
          c.fill()
          c.stroke()
        }

        const fmt = (m: number | null) => (m !== null ? `${Math.round(m)} ms` : '—')
        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">2 Choices</span><span class="lab-kv-val">${fmt(means[0].mean)}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">4 Choices</span><span class="lab-kv-val">${fmt(means[1].mean)}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">8 Choices</span><span class="lab-kv-val">${fmt(means[2].mean)}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Slope b</span><span class="lab-kv-val">${reg ? `${reg.b.toFixed(0)} ms/bit` : '—'}</span></div>
        `
      }

      const onKey = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        if (e.key === ' ') {
          e.preventDefault()
          startTrial()
          return
        }
        const num = Number(e.key)
        if (num >= 1 && num <= hickN) {
          handleChoice(num - 1)
        }
      }
      window.addEventListener('keydown', onKey)
      subCleanups.push(() => {
        window.removeEventListener('keydown', onKey)
        cancelPending()
      })

      startBtn.addEventListener('click', startTrial)
      demoBtn.addEventListener('click', () => {
        // Realistic Hick-Hyman RT ≈ 180 + 150 * log2(n+1)
        hickTrials = []
        for (const n of [2, 4, 8] as (2 | 4 | 8)[]) {
          const base = 180 + 150 * Math.log2(n + 1)
          for (let i = 0; i < 4; i++) {
            hickTrials.push({ n, rt: base + (i - 1.5) * 18 })
          }
        }
        drawHickPlot()
      })
      clearBtn.addEventListener('click', () => {
        hickTrials = []
        drawHickPlot()
      })

      activeRedraw = drawHickPlot
      subCleanups.push(observeHiDpiCanvas(plotWrap, drawHickPlot, { observeTheme: false }))

      buildChoiceButtons()
      drawHickPlot()
    }

    // ── Sub-tab 3: Gestalt Playground ───────────────────────────────────────

    function renderGestaltTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const sliders: { key: keyof typeof gestaltState; label: string }[] = [
        { key: 'proximity', label: 'Proximity' },
        { key: 'similarity', label: 'Similarity' },
        { key: 'region', label: 'Common Region' },
        { key: 'closure', label: 'Closure' },
        { key: 'continuity', label: 'Continuity' },
      ]

      const sliderRow = el('div', { class: 'lab-toolbar', style: 'gap:14px;' })
      for (const s of sliders) {
        const valSpan = el('span', { class: 'lab-tag pri', text: `${gestaltState[s.key]}%` })
        const inp = el('input', {
          type: 'range',
          min: 0,
          max: 100,
          value: gestaltState[s.key],
          style: 'width:92px;',
        })
        inp.addEventListener('input', () => {
          gestaltState[s.key] = Number(inp.value)
          valSpan.textContent = `${gestaltState[s.key]}%`
          drawGestalt()
        })
        sliderRow.appendChild(
          el('label', { class: 'lab-field-label' }, [s.label, inp, valSpan]),
        )
      }

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:340px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)

      body.appendChild(
        el('div', { class: 'lab-box' }, [
          el('div', { class: 'lab-box-head' }, [sliderRow]),
          canvasWrap,
        ]),
      )

      function drawGestalt() {
        const p = getThemePalette()
        const w = Math.max(360, canvasWrap.clientWidth || 720)
        const h = 340
        const c = setupCanvas(canvas, w, h)
        c.clearRect(0, 0, w, h)

        const pad = 12
        const gap = 10
        const topW = (w - pad * 2 - gap * 2) / 3
        const botW = (w - pad * 2 - gap) / 2
        const tileH = (h - pad * 2 - gap) / 2

        const tiles = [
          { x: pad, y: pad, w: topW, h: tileH, title: `Proximity (${gestaltState.proximity}%)` },
          { x: pad + topW + gap, y: pad, w: topW, h: tileH, title: `Similarity (${gestaltState.similarity}%)` },
          { x: pad + (topW + gap) * 2, y: pad, w: topW, h: tileH, title: `Common Region (${gestaltState.region}%)` },
          { x: pad, y: pad + tileH + gap, w: botW, h: tileH, title: `Closure (${gestaltState.closure}%)` },
          { x: pad + botW + gap, y: pad + tileH + gap, w: botW, h: tileH, title: `Continuity (${gestaltState.continuity}%)` },
        ]

        // Tile frames
        for (const t of tiles) {
          c.fillStyle = p.surfaceLow
          c.strokeStyle = p.outlineVariant
          c.lineWidth = 1
          c.beginPath()
          c.roundRect(t.x, t.y, t.w, t.h, 10)
          c.fill()
          c.stroke()

          c.fillStyle = p.onSurfaceVariant
          c.font = resolveCanvasFont('ui', 11, 600)
          c.textAlign = 'left'
          c.textBaseline = 'top'
          c.fillText(t.title, t.x + 10, t.y + 8)
        }

        // 1. Proximity: 4x4 grid splits into 2x2 clusters as slider rises
        {
          const t = tiles[0]
          const f = gestaltState.proximity / 100
          const cx = t.x + t.w / 2
          const cy = t.y + t.h / 2 + 8
          const innerStep = 18 - f * 4
          const clusterGap = 18 + f * 24
          for (let gy = 0; gy < 2; gy++) {
            for (let gx = 0; gx < 2; gx++) {
              const bx = cx + (gx === 0 ? -clusterGap / 2 - innerStep : clusterGap / 2)
              const by = cy + (gy === 0 ? -clusterGap / 2 - innerStep : clusterGap / 2)
              for (let r = 0; r < 2; r++) {
                for (let col = 0; col < 2; col++) {
                  c.fillStyle = p.primary
                  c.beginPath()
                  c.arc(bx + col * innerStep, by + r * innerStep, 5.5, 0, Math.PI * 2)
                  c.fill()
                }
              }
            }
          }
        }

        // 2. Similarity: alternating rows morph from identical circles to colored squares
        {
          const t = tiles[1]
          const f = gestaltState.similarity / 100
          const cols = 5
          const rows = 4
          const stepX = Math.min(26, (t.w - 40) / (cols - 1))
          const stepY = 22
          const ox = t.x + t.w / 2 - ((cols - 1) * stepX) / 2
          const oy = t.y + t.h / 2 + 8 - ((rows - 1) * stepY) / 2
          for (let r = 0; r < rows; r++) {
            const alt = r % 2 === 1
            for (let col = 0; col < cols; col++) {
              const x = ox + col * stepX
              const y = oy + r * stepY
              c.fillStyle = alt && f > 0.2 ? p.tertiary : p.primary
              c.globalAlpha = alt ? 0.45 + 0.55 * f : 1
              const rad = 6 * (1 - (alt ? f * 0.85 : 0))
              c.beginPath()
              c.roundRect(x - 6, y - 6, 12, 12, Math.max(1, rad))
              c.fill()
            }
          }
          c.globalAlpha = 1
        }

        // 3. Common Region: enclosing rounded cards bind mixed dots
        {
          const t = tiles[2]
          const f = gestaltState.region / 100
          const cx = t.x + t.w / 2
          const cy = t.y + t.h / 2 + 10
          const rw = Math.min(72, t.w * 0.38)
          const rh = 78
          const leftRx = cx - rw - 6
          const rightRx = cx + 6

          if (f > 0.02) {
            c.save()
            c.globalAlpha = f
            c.fillStyle = p.primaryContainer
            c.strokeStyle = p.primary
            c.lineWidth = 1.6
            c.beginPath()
            c.roundRect(leftRx, cy - rh / 2, rw, rh, 12)
            c.fill()
            c.stroke()

            c.fillStyle = p.tertiaryContainer
            c.strokeStyle = p.tertiary
            c.beginPath()
            c.roundRect(rightRx, cy - rh / 2, rw, rh, 12)
            c.fill()
            c.stroke()
            c.restore()
          }

          const pts: [number, number][] = [
            [leftRx + rw * 0.35, cy - 16], [leftRx + rw * 0.68, cy - 12],
            [leftRx + rw * 0.32, cy + 16], [leftRx + rw * 0.68, cy + 14],
            [rightRx + rw * 0.35, cy - 15], [rightRx + rw * 0.68, cy - 13],
            [rightRx + rw * 0.33, cy + 15], [rightRx + rw * 0.68, cy + 16],
          ]
          for (const [px, py] of pts) {
            c.fillStyle = p.onSurface
            c.beginPath()
            c.arc(px, py, 5.2, 0, Math.PI * 2)
            c.fill()
          }
        }

        // 4. Closure: Kanizsa illusory triangle formed by 3 notched circles
        {
          const t = tiles[3]
          const f = gestaltState.closure / 100
          const cx = t.x + t.w / 2
          const cy = t.y + t.h / 2 + 14
          const R = 42
          const verts = [
            { x: cx, y: cy - R },
            { x: cx - R * 0.92, y: cy + R * 0.62 },
            { x: cx + R * 0.92, y: cy + R * 0.62 },
          ]
          // Draw 3 Pacman inducers
          for (let i = 0; i < 3; i++) {
            const v = verts[i]
            const rotOffset = (1 - f) * 1.4 // rotates notches away from triangle when closure=0
            const toCenter = Math.atan2(cy - v.y, cx - v.x) + rotOffset
            c.fillStyle = p.primary
            c.beginPath()
            c.moveTo(v.x, v.y)
            c.arc(v.x, v.y, 17, toCenter + 0.52, toCenter + Math.PI * 2 - 0.52)
            c.closePath()
            c.fill()
          }
          // Subtle dashed hint fades away as closure approaches 100%
          if (f > 0.15) {
            c.save()
            c.strokeStyle = p.onSurfaceVariant
            c.globalAlpha = 0.14 * f
            c.setLineDash([4, 6])
            c.beginPath()
            c.moveTo(verts[0].x, verts[0].y)
            c.lineTo(verts[1].x, verts[1].y)
            c.lineTo(verts[2].x, verts[2].y)
            c.closePath()
            c.stroke()
            c.restore()
          }
        }

        // 5. Continuity: two intersecting smooth dot curves vs noisy scatter
        {
          const t = tiles[4]
          const f = gestaltState.continuity / 100
          const x0 = t.x + 28
          const x1 = t.x + t.w - 28
          const cy = t.y + t.h / 2 + 10
          const N = 13
          for (let i = 0; i < N; i++) {
            const u = i / (N - 1)
            const x = x0 + u * (x1 - x0)
            const jitterA = Math.sin(i * 4.3) * 18 * (1 - f)
            const jitterB = Math.cos(i * 3.7) * 18 * (1 - f)
            // Curve A: smooth sine wave
            const yA = cy + Math.sin(u * Math.PI * 1.6 - 0.4) * 34 + jitterA
            // Curve B: smooth diagonal line crossing Curve A
            const yB = cy + (u - 0.5) * 64 + jitterB

            c.fillStyle = p.primary
            c.beginPath()
            c.arc(x, yA, 4.8, 0, Math.PI * 2)
            c.fill()

            c.fillStyle = p.tertiary
            c.beginPath()
            c.arc(x, yB, 4.8, 0, Math.PI * 2)
            c.fill()
          }
        }
      }

      activeRedraw = drawGestalt
      subCleanups.push(observeHiDpiCanvas(canvasWrap, drawGestalt, { observeTheme: false }))
      drawGestalt()
    }

    // ── Sub-tab 4: OKLCH vs HSL ─────────────────────────────────────────────

    function renderOklchTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const lSlider = el('input', { type: 'range', min: 25, max: 85, value: Math.round(colorL * 100), style: 'width:110px;' })
      const lVal = el('span', { class: 'lab-tag pri', text: `L=${colorL.toFixed(2)}` })
      const cSlider = el('input', { type: 'range', min: 0, max: 100, value: colorChromaPct, style: 'width:110px;' })
      const cVal = el('span', { class: 'lab-tag pri', text: `C/S=${colorChromaPct}%` })
      const grayChk = el('input', { type: 'checkbox', class: 'mdr-switch' })
      grayChk.checked = grayscaleProof

      const oklchGrad = el('canvas', { class: 'lab-canvas', style: 'height:44px;border-radius:8px;' })
      const hslGrad = el('canvas', { class: 'lab-canvas', style: 'height:44px;border-radius:8px;' })
      const oklchSwatches = el('div', { style: 'display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;' })
      const hslSwatches = el('div', { style: 'display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;' })
      const oklchDeltaTag = el('span', { class: 'lab-tag ok', text: 'ΔY' })
      const hslDeltaTag = el('span', { class: 'lab-tag err', text: 'ΔY' })

      const chartWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:175px;' })
      const chartCanvas = el('canvas', { class: 'lab-canvas' })
      chartWrap.appendChild(chartCanvas)

      const ctrlBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('div', { class: 'lab-toolbar' }, [
            el('span', { class: 'lab-field-label', text: 'Lightness L' }), lSlider, lVal,
            el('span', { class: 'lab-field-label', text: 'Chroma / Sat' }), cSlider, cVal,
          ]),
          el('label', { class: 'lab-field-label', style: 'cursor:pointer;' }, [
            grayChk,
            'Grayscale Luminance Proof',
          ]),
        ]),
      ])

      const oklchBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'OKLCH (Uniform Perceived Lightness)' }),
          oklchDeltaTag,
        ]),
        oklchGrad,
        oklchSwatches,
      ])

      const hslBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'HSL (Non-Uniform Luminance)' }),
          hslDeltaTag,
        ]),
        hslGrad,
        hslSwatches,
      ])

      const chartBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'WCAG 2.x Relative Luminance Y(hue) · 0°..360°' }),
          el('span', { class: 'lab-tag', text: 'Solid = OKLCH · Dashed = HSL' }),
        ]),
        chartWrap,
      ])

      body.append(ctrlBox, el('div', { class: 'lab-grid-2' }, [oklchBox, hslBox]), chartBox)

      function drawColorLab() {
        const chroma = (colorChromaPct / 100) * 0.19 // realistic display-safe chroma
        const sat = colorChromaPct / 100

        // 1. Gradients
        const drawGrad = (cv: HTMLCanvasElement, mode: 'oklch' | 'hsl') => {
          const fallbackW = cv.parentElement?.clientWidth ? Math.max(160, cv.parentElement.clientWidth - 28) : 420
          const { ctx: c, width: w, height: h } = sizeHiDpiCanvas(cv, undefined, 44, {
            minWidth: 160,
            fallbackWidth: fallbackW,
          })
          for (let x = 0; x < w; x++) {
            const hue = (x / w) * 360
            const rgb = mode === 'oklch' ? oklchToSrgb(colorL, chroma, hue) : hslToSrgb(hue, sat, colorL)
            c.fillStyle = rgbToCss(rgb, grayscaleProof)
            c.fillRect(x, 0, 1.5, h)
          }
        }
        drawGrad(oklchGrad, 'oklch')
        drawGrad(hslGrad, 'hsl')

        // 2. 12 Hue Swatches
        oklchSwatches.innerHTML = ''
        hslSwatches.innerHTML = ''
        let okMin = 1
        let okMax = 0
        let hslMin = 1
        let hslMax = 0

        for (let i = 0; i < 12; i++) {
          const hue = i * 30
          const okRgb = oklchToSrgb(colorL, chroma, hue)
          const okY = wcagLuminance(okRgb)
          okMin = Math.min(okMin, okY)
          okMax = Math.max(okMax, okY)

          const hslRgb = hslToSrgb(hue, sat, colorL)
          const hslY = wcagLuminance(hslRgb)
          hslMin = Math.min(hslMin, hslY)
          hslMax = Math.max(hslMax, hslY)

          const makeSw = (rgb: Rgb01, yVal: number) =>
            el('div', {
              style: `height:44px;border-radius:8px;background:${rgbToCss(rgb, grayscaleProof)};color:${yVal > 0.36 ? '#111' : '#fff'};display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:var(--mdr-font-mono);font-size:10px;font-weight:700;`,
              html: `<span>${hue}°</span><span style="opacity:0.85;">Y=${yVal.toFixed(2)}</span>`,
            })

          oklchSwatches.appendChild(makeSw(okRgb, okY))
          hslSwatches.appendChild(makeSw(hslRgb, hslY))
        }

        const okDelta = okMax - okMin
        const hslDelta = hslMax - hslMin
        oklchDeltaTag.textContent = `ΔY = ${okDelta.toFixed(3)}`
        oklchDeltaTag.className = `lab-tag ${okDelta < 0.08 ? 'ok' : 'warn'}`
        hslDeltaTag.textContent = `ΔY = ${hslDelta.toFixed(3)}`
        hslDeltaTag.className = `lab-tag ${hslDelta > 0.2 ? 'err' : 'warn'}`

        // 3. WCAG Y(hue) Chart
        const p = getThemePalette()
        const cw = Math.max(300, chartWrap.clientWidth || 640)
        const ch = 175
        const c = setupCanvas(chartCanvas, cw, ch)
        c.clearRect(0, 0, cw, ch)

        const padL = 38
        const padR = 14
        const padT = 14
        const padB = 24
        const pw = cw - padL - padR
        const ph = ch - padT - padB

        // Horizontal guides
        c.strokeStyle = p.outlineVariant
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 10, 500)
        c.textAlign = 'right'
        c.textBaseline = 'middle'
        for (const yv of [0, 0.25, 0.5, 0.75, 1.0]) {
          const y = padT + (1 - yv) * ph
          c.globalAlpha = yv === 0 ? 1 : 0.35
          c.beginPath()
          c.moveTo(padL, y)
          c.lineTo(cw - padR, y)
          c.stroke()
          c.globalAlpha = 1
          c.fillText(yv.toFixed(2), padL - 6, y)
        }

        // X ticks
        c.textAlign = 'center'
        c.textBaseline = 'top'
        for (const deg of [0, 60, 120, 180, 240, 300, 360]) {
          const x = padL + (deg / 360) * pw
          const lbl = deg === 60 ? '60° Y' : deg === 240 ? '240° B' : `${deg}°`
          c.fillText(lbl, x, ch - padB + 5)
        }

        // HSL curve (dashed error/warning)
        c.save()
        c.strokeStyle = p.error
        c.lineWidth = 2.2
        c.setLineDash([5, 4])
        c.beginPath()
        for (let i = 0; i <= 180; i++) {
          const hue = i * 2
          const yv = wcagLuminance(hslToSrgb(hue, sat, colorL))
          const x = padL + (hue / 360) * pw
          const y = padT + (1 - yv) * ph
          if (i === 0) c.moveTo(x, y)
          else c.lineTo(x, y)
        }
        c.stroke()
        c.restore()

        // OKLCH curve (solid primary)
        c.strokeStyle = p.primary
        c.lineWidth = 2.6
        c.beginPath()
        for (let i = 0; i <= 180; i++) {
          const hue = i * 2
          const yv = wcagLuminance(oklchToSrgb(colorL, chroma, hue))
          const x = padL + (hue / 360) * pw
          const y = padT + (1 - yv) * ph
          if (i === 0) c.moveTo(x, y)
          else c.lineTo(x, y)
        }
        c.stroke()
      }

      lSlider.addEventListener('input', () => {
        colorL = Number(lSlider.value) / 100
        lVal.textContent = `L=${colorL.toFixed(2)}`
        drawColorLab()
      })
      cSlider.addEventListener('input', () => {
        colorChromaPct = Number(cSlider.value)
        cVal.textContent = `C/S=${colorChromaPct}%`
        drawColorLab()
      })
      grayChk.addEventListener('change', () => {
        grayscaleProof = grayChk.checked
        drawColorLab()
      })

      activeRedraw = drawColorLab
      subCleanups.push(
        observeHiDpiCanvas(chartWrap, drawColorLab, { observeTheme: false }),
        observeHiDpiCanvas(oklchBox, drawColorLab, { observeTheme: false }),
        observeHiDpiCanvas(hslBox, drawColorLab, { observeTheme: false }),
      )
      drawColorLab()
    }

    function renderSub() {
      ctx.timeline.pause()
      ctx.timeline.setWhatIf(null)
      if (activeSub === 'fitts') renderFittsTab()
      else if (activeSub === 'hick') renderHickTab()
      else if (activeSub === 'gestalt') renderGestaltTab()
      else renderOklchTab()
    }

    renderSub()

    return {
      destroy() {
        clearSubCleanups()
        for (const fn of cleanups) fn()
        ctx.timeline.clear()
      },
      reset() {
        fittsTrials = []
        fittsMisses = 0
        hickTrials = []
        gestaltState.proximity = 75
        gestaltState.similarity = 80
        gestaltState.region = 75
        gestaltState.closure = 75
        gestaltState.continuity = 80
        colorL = 0.68
        colorChromaPct = 75
        grayscaleProof = false
        renderSub()
      },
    }
  },
}
