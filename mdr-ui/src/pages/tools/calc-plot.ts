import { getLocale, iconSvg } from '@shared/index'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { compileMathFn, evaluateSoulverSheet } from './math-engine'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function normZero(v: number): number {
  return Math.abs(v) < 1e-9 ? 0 : v
}

function fmtCoord(v: number): string {
  const s = normZero(v).toFixed(2)
  return s === '-0.00' ? '0.00' : s
}

const ICON_RESET = iconSvg('restart', 17)
const ICON_PLUS = iconSvg('plus', 18)
const ICON_MINUS = iconSvg('minus', 18)
const ICON_CLOSE = iconSvg('close', 17)

// ── 10. Natural-Language Calc (Soulver-style) ───────────────────────────────

const DEFAULT_CALC = `# Budget & Units
price = 240
tax = 13%
price + tax
15% of 800

5 km in mi
2 GiB in MB
72 F in C
sum`

export function mountCalc(root: HTMLElement): () => void {
  const saved = localStorage.getItem('mdr_tools_calc') ?? DEFAULT_CALC

  root.innerHTML = `
    <div class="mdr-row" style="justify-content:flex-end">
      <button class="mdr-icon-btn" id="calc-reset" title="${L('恢复示例', 'Load sample')}" aria-label="${L('恢复示例', 'Load sample')}">${ICON_RESET}</button>
    </div>
    <div class="calc-sheet">
      <textarea class="calc-editor" id="calc-in" spellcheck="false"></textarea>
      <div class="calc-results" id="calc-out"></div>
    </div>
  `

  const ta = root.querySelector<HTMLTextAreaElement>('#calc-in')!
  const out = root.querySelector<HTMLElement>('#calc-out')!
  ta.value = saved

  const evaluate = () => {
    localStorage.setItem('mdr_tools_calc', ta.value)
    const rows = evaluateSoulverSheet(ta.value)
    out.innerHTML = rows
      .map((r) => {
        if (!r.text) return `<div class="calc-res-line empty">.</div>`
        const safe = escHtml(r.text)
        return `<div class="calc-res-line ${r.error ? 'err' : ''}" title="${safe}">${safe}</div>`
      })
      .join('')
  }

  ta.addEventListener('input', evaluate)
  ta.addEventListener('scroll', () => {
    out.scrollTop = ta.scrollTop
  })
  root.querySelector('#calc-reset')?.addEventListener('click', () => {
    ta.value = DEFAULT_CALC
    evaluate()
  })

  evaluate()
  return () => {}
}

// ── 11. Interactive 2D Function Plotter ─────────────────────────────────────

interface PlotCurve {
  expr: string
  color: string
  fn: ((x: number) => number) | null
  err?: string
}

const COLORS = ['#1a73e8', '#d93025', '#188038', '#9334e6', '#e37400']

function bisectRoot(f: (x: number) => number, a: number, b: number): number | null {
  let fa = f(a)
  let fb = f(b)
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return null
  if (Math.abs(fa) < 1e-9) return a
  if (fa * fb > 0) return null
  let lo = a
  let hi = b
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2
    const fm = f(mid)
    if (!Number.isFinite(fm)) return null
    if (fa * fm <= 0) {
      hi = mid
      fb = fm
    } else {
      lo = mid
      fa = fm
    }
  }
  const x = (lo + hi) / 2
  // Reject vertical asymptotes where jump is huge
  return Math.abs(f(x)) < 1e-2 ? x : null
}

export function mountPlotter(root: HTMLElement): () => void {
  const curves: PlotCurve[] = [
    { expr: 'sin(x)', color: COLORS[0], fn: null },
    { expr: '0.25 * x^2 - 1', color: COLORS[1], fn: null },
  ]
  let showDeriv = false
  let showIntersections = true
  let cx = 0
  let cy = 0
  let scale = 54 // px per unit

  root.innerHTML = `
    <div class="mdr-between" style="flex-wrap:wrap">
      <div class="mdr-row">
        <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="plot-add">+ f(x)</button>
        <label class="mdr-row" style="gap:5px;font-size:12.5px"><input type="checkbox" id="plot-deriv" /> f'(x)</label>
        <label class="mdr-row" style="gap:5px;font-size:12.5px"><input type="checkbox" id="plot-inter" checked /> ${L('交点 / 零点', 'Roots & Intersections')}</label>
      </div>
      <div class="mdr-row" style="gap:4px">
        <button class="mdr-icon-btn" id="plot-zin" title="${L('放大', 'Zoom in')}" aria-label="${L('放大', 'Zoom in')}">${ICON_PLUS}</button>
        <button class="mdr-icon-btn" id="plot-zout" title="${L('缩小', 'Zoom out')}" aria-label="${L('缩小', 'Zoom out')}">${ICON_MINUS}</button>
        <button class="mdr-icon-btn" id="plot-reset" title="${L('重置视图', 'Reset view')}" aria-label="${L('重置视图', 'Reset view')}">${ICON_RESET}</button>
      </div>
    </div>
    <div class="tools-col" id="plot-exprs"></div>
    <canvas class="plot-canvas" id="plot-canvas"></canvas>
    <div class="mdr-row" id="plot-points" style="flex-wrap:wrap;gap:6px"></div>
  `

  const exprsEl = root.querySelector<HTMLElement>('#plot-exprs')!
  const canvas = root.querySelector<HTMLCanvasElement>('#plot-canvas')!
  const ptsEl = root.querySelector<HTMLElement>('#plot-points')!

  const compileAll = () => {
    for (const c of curves) {
      if (!c.expr.trim()) {
        c.fn = null
        c.err = undefined
        continue
      }
      try {
        c.fn = compileMathFn(c.expr)
        c.err = undefined
      } catch (e) {
        c.fn = null
        c.err = (e as Error).message
      }
    }
  }

  const draw = () => {
    const { ctx, width: w, height: h, dpr } = sizeHiDpiCanvas(canvas, undefined, 400, {
      minWidth: 300,
      fallbackWidth: 640,
    })

    const cs = getComputedStyle(document.documentElement)
    const onSurface = cs.getPropertyValue('--md-sys-color-on-surface').trim() || '#222'
    const outline = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#ccc'
    const bg = cs.getPropertyValue('--md-sys-color-surface-container-lowest').trim() || '#fff'

    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)

    const toPxX = (x: number) => w / 2 + (x - cx) * scale
    const toPxY = (y: number) => h / 2 - (y - cy) * scale
    const toWorldX = (px: number) => cx + (px - w / 2) / scale

    // Adaptive grid spacing
    const targetPx = 64
    const rawStep = targetPx / scale
    const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)))
    const mult = rawStep / pow10
    const step = (mult < 1.5 ? 1 : mult < 3.5 ? 2 : mult < 7.5 ? 5 : 10) * pow10

    const xMin = toWorldX(0)
    const xMax = toWorldX(w)
    const yMin = cy - h / 2 / scale
    const yMax = cy + h / 2 / scale

    // Grid
    ctx.strokeStyle = outline
    ctx.globalAlpha = 0.35
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = Math.ceil(xMin / step) * step; x <= xMax; x += step) {
      const px = toPxX(x)
      ctx.moveTo(px, 0)
      ctx.lineTo(px, h)
    }
    for (let y = Math.ceil(yMin / step) * step; y <= yMax; y += step) {
      const py = toPxY(y)
      ctx.moveTo(0, py)
      ctx.lineTo(w, py)
    }
    ctx.stroke()

    // Axes
    ctx.globalAlpha = 0.75
    ctx.strokeStyle = onSurface
    ctx.lineWidth = 1.25
    ctx.beginPath()
    const axY = toPxY(0)
    const axX = toPxX(0)
    if (axY >= 0 && axY <= h) {
      ctx.moveTo(0, axY)
      ctx.lineTo(w, axY)
    }
    if (axX >= 0 && axX <= w) {
      ctx.moveTo(axX, 0)
      ctx.lineTo(axX, h)
    }
    ctx.stroke()

    // Tick labels
    ctx.fillStyle = onSurface
    ctx.globalAlpha = 0.6
    ctx.font = resolveCanvasFont('mono', 11)
    for (let x = Math.ceil(xMin / step) * step; x <= xMax; x += step) {
      if (Math.abs(x) < step * 0.01) continue
      const px = toPxX(x)
      const labelY = Math.min(h - 6, Math.max(14, axY + 14))
      ctx.fillText(Number(x.toPrecision(4)).toString(), px + 3, labelY)
    }
    for (let y = Math.ceil(yMin / step) * step; y <= yMax; y += step) {
      if (Math.abs(y) < step * 0.01) continue
      const py = toPxY(y)
      const labelX = Math.min(w - 36, Math.max(6, axX + 5))
      ctx.fillText(Number(y.toPrecision(4)).toString(), labelX, py - 3)
    }
    ctx.globalAlpha = 1

    const plotCurve = (fn: (x: number) => number, color: string, dashed = false) => {
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = dashed ? 1.5 : 2.2
      if (dashed) ctx.setLineDash([5, 4])
      ctx.beginPath()
      let penDown = false
      let prevPy = 0
      const samples = Math.min(1800, Math.max(480, Math.round(w * dpr)))
      for (let i = 0; i <= samples; i++) {
        const px = (i / samples) * w
        const x = toWorldX(px)
        const y = fn(x)
        const py = toPxY(y)
        if (!Number.isFinite(y) || Math.abs(py) > h * 4 || (penDown && Math.abs(py - prevPy) > h * 0.85)) {
          penDown = false
          continue
        }
        if (!penDown) {
          ctx.moveTo(px, py)
          penDown = true
        } else {
          ctx.lineTo(px, py)
        }
        prevPy = py
      }
      ctx.stroke()
      ctx.restore()
    }

    const eps = Math.max(1e-5, (xMax - xMin) / 1e5)
    for (const c of curves) {
      if (!c.fn) continue
      plotCurve(c.fn, c.color, false)
      if (showDeriv) {
        const f = c.fn
        plotCurve((x) => (f(x + eps) - f(x - eps)) / (2 * eps), c.color, true)
      }
    }

    // Roots & Intersections (separate caps so >=10 roots never hide intersections)
    const roots: { kind: string; x: number; y: number }[] = []
    const intersections: { kind: string; x: number; y: number }[] = []
    if (showIntersections) {
      const scanN = 240
      const dx = (xMax - xMin) / scanN
      // Roots of each curve
      curves.forEach((c, idx) => {
        if (!c.fn) return
        for (let i = 0; i < scanN && roots.length < 18; i++) {
          const rx = bisectRoot(c.fn, xMin + i * dx, xMin + (i + 1) * dx)
          if (rx !== null) {
            const nx = normZero(rx)
            if (!roots.some((p) => Math.abs(p.x - nx) < dx && Math.abs(p.y) < 0.05)) {
              roots.push({ kind: `f${idx + 1}=0`, x: nx, y: 0 })
            }
          }
        }
      })
      // Pairwise intersections (independent cap)
      for (let a = 0; a < curves.length; a++) {
        for (let b = a + 1; b < curves.length; b++) {
          const fa = curves[a].fn
          const fb = curves[b].fn
          if (!fa || !fb) continue
          const diff = (x: number) => fa(x) - fb(x)
          for (let i = 0; i < scanN && intersections.length < 18; i++) {
            const ix = bisectRoot(diff, xMin + i * dx, xMin + (i + 1) * dx)
            if (ix !== null) {
              const iy = fa(ix)
              if (Number.isFinite(iy)) {
                const nx = normZero(ix)
                const ny = normZero(iy)
                if (!intersections.some((p) => Math.hypot(p.x - nx, p.y - ny) < dx * 1.5)) {
                  intersections.push({ kind: `f${a + 1}∩f${b + 1}`, x: nx, y: ny })
                }
              }
            }
          }
        }
      }

      for (const pt of [...roots, ...intersections]) {
        const px = toPxX(pt.x)
        const py = toPxY(pt.y)
        if (px < 0 || px > w || py < 0 || py > h) continue
        ctx.beginPath()
        ctx.arc(px, py, 4.5, 0, Math.PI * 2)
        ctx.fillStyle = onSurface
        ctx.fill()
        ctx.lineWidth = 1.5
        ctx.strokeStyle = bg
        ctx.stroke()
      }
    }

    const shownInter = intersections.slice(0, 10)
    const shownRoots = roots.slice(0, 10)
    const pills = [
      ...shownInter.map(
        (p) =>
          `<span class="mdr-pill mdr-num" style="border:1px solid color-mix(in srgb,var(--md-sys-color-primary) 45%,transparent)">${p.kind}: (${fmtCoord(p.x)}, ${fmtCoord(p.y)})</span>`,
      ),
      ...shownRoots.map((p) => `<span class="mdr-pill mdr-num">${p.kind}: (${fmtCoord(p.x)}, ${fmtCoord(p.y)})</span>`),
    ]
    ptsEl.innerHTML = pills.join('')
  }

  const renderExprRows = () => {
    exprsEl.innerHTML = curves
      .map(
        (c, i) => `
      <div class="plot-expr-row">
        <span class="plot-swatch" style="background:${c.color}"></span>
        <span class="mdr-mono" style="font-size:12.5px">f${i + 1}(x) =</span>
        <input class="mdr-input mdr-mono" data-idx="${i}" value="${c.expr.replace(/"/g, '&quot;')}" style="flex:1" />
        ${c.err ? `<span class="tools-err">${c.err}</span>` : ''}
        ${curves.length > 1 ? `<button class="mdr-icon-btn" data-del="${i}" title="${L('移除', 'Remove')}" aria-label="${L('移除', 'Remove')}">${ICON_CLOSE}</button>` : ''}
      </div>`,
      )
      .join('')

    exprsEl.querySelectorAll<HTMLInputElement>('[data-idx]').forEach((inp) => {
      inp.addEventListener('input', () => {
        curves[Number(inp.dataset.idx)].expr = inp.value
        compileAll()
        draw()
      })
    })
    exprsEl.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        curves.splice(Number(btn.dataset.del), 1)
        compileAll()
        renderExprRows()
        draw()
      })
    })
  }

  // Pan & zoom
  let dragging = false
  let lastX = 0
  let lastY = 0
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true
    lastX = e.clientX
    lastY = e.clientY
    canvas.setPointerCapture(e.pointerId)
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return
    cx -= (e.clientX - lastX) / scale
    cy += (e.clientY - lastY) / scale
    lastX = e.clientX
    lastY = e.clientY
    draw()
  })
  canvas.addEventListener('pointerup', () => {
    dragging = false
  })
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      scale = Math.min(400, Math.max(8, scale * factor))
      draw()
    },
    { passive: false },
  )

  root.querySelector('#plot-add')?.addEventListener('click', () => {
    if (curves.length >= COLORS.length) return
    curves.push({ expr: 'cos(x)', color: COLORS[curves.length % COLORS.length], fn: null })
    compileAll()
    renderExprRows()
    draw()
  })
  root.querySelector<HTMLInputElement>('#plot-deriv')?.addEventListener('change', (e) => {
    showDeriv = (e.target as HTMLInputElement).checked
    draw()
  })
  root.querySelector<HTMLInputElement>('#plot-inter')?.addEventListener('change', (e) => {
    showIntersections = (e.target as HTMLInputElement).checked
    draw()
  })
  root.querySelector('#plot-zin')?.addEventListener('click', () => {
    scale = Math.min(400, scale * 1.25)
    draw()
  })
  root.querySelector('#plot-zout')?.addEventListener('click', () => {
    scale = Math.max(8, scale / 1.25)
    draw()
  })
  root.querySelector('#plot-reset')?.addEventListener('click', () => {
    cx = 0
    cy = 0
    scale = 54
    draw()
  })

  const stopPlotObs = observeHiDpiCanvas(canvas, draw)

  compileAll()
  renderExprRows()
  draw()
  return () => stopPlotObs()
}
