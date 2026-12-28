/**
 * Interaction and perception (mdr://lab?module=ux)
 * - Fitts's law: targets to click, and the line through the times
 * - Hick's law: 2, 4 or 8 choices to react to, and the line through the times
 * - Gestalt: one picture and one slider for each law
 * - Colour spaces: the luminance of all hues, in OKLCH and in HSL
 */

import { getCanvasPointerPos } from '@shared/canvas-hidpi'
import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
  type ThemePalette,
} from '../shared'
import { L, button, choice, facts, field, form, gap, heading, note, panel, picture, slider, split, status, toggle } from '../ui'
import './ux.css'

type UxSubTab = 'fitts' | 'hick' | 'gestalt' | 'oklch'

// ── Straight Line through Points (Least Squares) ────────────────────────────

type Point = readonly [x: number, y: number]

interface Line {
  a: number
  b: number
  r2: number
}

function fitLine(points: readonly Point[]): Line | null {
  const n = points.length
  if (n < 2) return null
  const meanX = points.reduce((sum, [x]) => sum + x, 0) / n
  const meanY = points.reduce((sum, [, y]) => sum + y, 0) / n
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (const [x, y] of points) {
    sxx += (x - meanX) ** 2
    sxy += (x - meanX) * (y - meanY)
    syy += (y - meanY) ** 2
  }
  if (sxx < 1e-9) return null
  const b = sxy / sxx
  return { a: meanY - b * meanX, b, r2: syy > 1e-9 ? (b * sxy) / syy : 1 }
}

// ── Plot of Time against Information ────────────────────────────────────────

interface Plot {
  dots: readonly Point[]
  /** Drawn on top, larger than the dots. */
  means?: readonly Point[]
  line: Line | null
  maxX: number
  ticks: readonly (readonly [x: number, label: string])[]
  nameX: string
  /** Shown instead of empty axes. */
  empty: string
}

function dot(c: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  c.beginPath()
  c.arc(x, y, radius, 0, Math.PI * 2)
  c.fill()
}

function paintPlot(c: CanvasRenderingContext2D, w: number, h: number, plot: Plot): void {
  const p = getThemePalette()
  c.clearRect(0, 0, w, h)
  c.textBaseline = 'middle'
  c.textAlign = 'center'
  if (!plot.dots.length) {
    c.fillStyle = p.onSurface
    c.font = resolveCanvasFont('ui', 17, 600)
    c.fillText(plot.empty, w / 2, h / 2, w - 24)
    return
  }

  const [left, right, top, bottom] = [52, w - 20, 44, h - 56]
  const highest = Math.max(600, ...plot.dots.map(([, y]) => y * 1.1))
  const step = [100, 200, 500, 1000, 2000, 5000].find((size) => highest / size <= 6) ?? highest / 5
  const maxY = Math.ceil(highest / step) * step
  const at = ([x, y]: Point): Point => [left + (x / plot.maxX) * (right - left), bottom - (y / maxY) * (bottom - top)]

  c.font = resolveCanvasFont('ui', 13, 400)
  c.fillStyle = p.onSurfaceVariant
  c.fillText(plot.nameX, (left + right) / 2, h - 16, right - left)
  c.textAlign = 'left'
  c.fillText(L('时间（毫秒）', 'Time (ms)'), 12, 20)
  c.font = resolveCanvasFont('mono', 12, 400)
  c.strokeStyle = p.outlineVariant
  c.lineWidth = 1
  c.textAlign = 'right'
  for (let y = 0; y <= maxY; y += step) {
    const [, line] = at([0, y])
    c.globalAlpha = y ? 0.5 : 1
    c.beginPath()
    c.moveTo(left, line)
    c.lineTo(right, line)
    c.stroke()
    c.globalAlpha = 1
    c.fillText(String(y), left - 8, line)
  }
  c.textAlign = 'center'
  for (const [x, label] of plot.ticks) c.fillText(label, at([x, 0])[0], bottom + 16)

  if (plot.line) {
    // Where the line leaves the plot it is cut off, and not bent.
    c.save()
    c.beginPath()
    c.rect(left, top, right - left, bottom - top)
    c.clip()
    c.strokeStyle = p.primary
    c.lineWidth = 2
    c.beginPath()
    c.moveTo(...at([0, plot.line.a]))
    c.lineTo(...at([plot.maxX, plot.line.a + plot.line.b * plot.maxX]))
    c.stroke()
    c.restore()
  }
  c.fillStyle = p.tertiary
  c.globalAlpha = plot.means ? 0.45 : 1
  for (const point of plot.dots) dot(c, ...at(point), plot.means ? 4 : 5)
  c.globalAlpha = 1
  c.fillStyle = p.primary
  for (const point of plot.means ?? []) dot(c, ...at(point), 7)
}

const minus = (value: number | string) => String(value).replace('-', '−')
const lineText = ({ a, b }: Line, x: string) => `${minus(Math.round(a))} ${b < 0 ? '−' : '+'} ${Math.abs(Math.round(b))} × ${x}`

// ── Gestalt: What Makes the Eye See a Group ─────────────────────────────────

interface GestaltLaw {
  id: 'proximity' | 'similarity' | 'region' | 'closure' | 'continuity'
  name: string
  /** What the slider changes, from 0 to 1. */
  control: string
  paint(c: CanvasRenderingContext2D, w: number, h: number, f: number, p: ThemePalette): void
}

const GESTALT_START: Record<GestaltLaw['id'], number> = { proximity: 75, similarity: 80, region: 75, closure: 100, continuity: 80 }

/** Each picture changes only its own clue: the rest stays the same, so that nothing else makes groups. */
const gestaltLaws = (): GestaltLaw[] => [
  {
    id: 'proximity',
    name: L('接近', 'Proximity'),
    control: L('间隔', 'Gap'),
    paint(c, w, h, f, p) {
      const k = Math.min(w, h) / 94
      const step = (18 - f * 4) * k
      const half = (9 + f * 12) * k
      c.fillStyle = p.primary
      const at = [-half - step, -half, half, half + step]
      for (const x of at) for (const y of at) dot(c, w / 2 + x, h / 2 + y, 5.5 * k)
    },
  },
  {
    id: 'similarity',
    name: L('相似', 'Similarity'),
    control: L('差别', 'Difference'),
    paint(c, w, h, f, p) {
      const step = Math.min(w / 8, h / 5.6)
      const size = step * 0.62
      for (let row = 0; row < 5; row++) {
        const other = row % 2 ? f : 0
        c.fillStyle = `color-mix(in oklab, ${p.tertiary} ${other * 100}%, ${p.primary})`
        for (let col = 0; col < 7; col++) {
          c.beginPath()
          c.roundRect(w / 2 + (col - 3) * step - size / 2, h / 2 + (row - 2) * step - size / 2, size, size, (size / 2) * (1 - other * 0.85))
          c.fill()
        }
      }
    },
  },
  {
    id: 'region',
    name: L('共同区域', 'Common region'),
    control: L('边框', 'Frame'),
    paint(c, w, h, f, p) {
      const step = Math.min(w / 6.8, h / 3.8)
      c.globalAlpha = f
      c.fillStyle = p.primaryContainer
      c.strokeStyle = p.primary
      c.lineWidth = 1.5
      for (let i = -1; i <= 1; i++) {
        c.beginPath()
        c.roundRect(w / 2 + (i * 2 - 0.92) * step, h / 2 - 1.5 * step, 1.84 * step, 3 * step, step * 0.3)
        c.fill()
        c.stroke()
      }
      c.globalAlpha = 1
      c.fillStyle = p.onSurface
      for (let row = -1; row <= 1; row++) for (let col = -2.5; col <= 2.5; col++) dot(c, w / 2 + col * step, h / 2 + row * step, step * 0.17)
    },
  },
  {
    id: 'closure',
    name: L('闭合', 'Closure'),
    control: L('缺口对齐', 'Alignment'),
    paint(c, w, h, f, p) {
      const r = Math.min(w / 2.57, h / 2.34) * 0.88
      const cy = h / 2 + r / 4
      c.fillStyle = p.primary
      for (const corner of [-90, 30, 150]) {
        const angle = (corner * Math.PI) / 180
        const [x, y] = [w / 2 + r * Math.cos(angle), cy + r * Math.sin(angle)]
        const mouth = angle + Math.PI + (1 - f) * 1.4
        c.beginPath()
        c.moveTo(x, y)
        // Half of the 60° in the corner of a triangle, so that the edges meet in line.
        c.arc(x, y, r * 0.42, mouth + Math.PI / 6, mouth - Math.PI / 6 + Math.PI * 2)
        c.fill()
      }
    },
  },
  {
    id: 'continuity',
    name: L('连续', 'Continuity'),
    control: L('平滑', 'Smoothness'),
    paint(c, w, h, f, p) {
      const count = Math.max(12, Math.round(w / 22))
      const step = (w - 48) / (count - 1)
      const y = (smooth: number, rough: number) => h / 2 + (smooth * f + rough * (1 - f)) * h * 0.36
      c.fillStyle = p.primary
      for (let i = 0; i < count; i++) {
        const u = i / (count - 1)
        const x = 24 + i * step
        dot(c, x, y(Math.sin(u * Math.PI * 1.6 - 0.4), Math.sin(i * 4.3)), 4.8)
        dot(c, x, y((u - 0.5) * 1.8, Math.cos(i * 3.7)), 4.8)
      }
    },
  },
]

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

/** A chroma that most hues reach on a screen. */
const MAX_CHROMA = 0.19
const START_RADIUS = 32
const TARGET_WIDTHS = [18, 26, 36, 48, 62]
/** Distance and width, from easy to hard. */
const SAMPLE_TARGETS: readonly Point[] = [
  [60, 56], [85, 52], [110, 48], [130, 42], [95, 34], [140, 36],
  [120, 26], [160, 30], [150, 22], [185, 24], [190, 18], [210, 18],
]

const HICK_CHOICES = [2, 4, 8] as const
const bits = (choices: number) => Math.log2(choices + 1)

export const uxModule: LabModuleDefinition = {
  id: 'ux',
  titleEn: 'UX & Perception',
  titleZh: '交互感知',
  aliases: ['ux', 'fitts', 'hick', 'gestalt', 'oklch', 'color'],

  mount(ctx: LabContext): LabModuleInstance {
    const body = ctx.container
    const wanted = ctx.initialSub ?? ctx.initialInput ?? ''
    let activeSub: UxSubTab = 'fitts'
    if (/hick/i.test(wanted)) activeSub = 'hick'
    else if (/gestalt/i.test(wanted)) activeSub = 'gestalt'
    else if (/oklch|hsl|color|^#/i.test(wanted)) activeSub = 'oklch'

    let fittsTrials: { id: number; mt: number }[]
    let fittsMisses: number
    let hickN: (typeof HICK_CHOICES)[number]
    let hickTrials: { n: typeof hickN; rt: number }[]
    let gestalt: typeof GESTALT_START
    let lightness: number
    let vivid: number
    let grey: boolean
    const setDefaults = () => {
      fittsTrials = []
      fittsMisses = 0
      hickN = 4
      hickTrials = []
      gestalt = { ...GESTALT_START }
      lightness = 0.68
      vivid = 75
      grey = false
    }
    setDefaults()

    /** Ends what the open experiment has started. */
    let leave = () => {}

    // ── 1. Fitts's Law ──────────────────────────────────────────────────────
    const renderFitts = () => {
      let from = { x: 0, y: 0 }
      let target: { x: number; y: number; d: number; w: number } | null = null
      let shownAt = 0
      let arena = { w: 0, h: 0 }
      const hello = [L('点圆圈，目标就会出现', 'Click the circle, and a target appears'), '']
      let said = hello

      const practice = picture(L('点击练习区', 'Practice area'), 320, (c, w, h) => {
        const p = getThemePalette()
        // The target may be out of reach once the window has another size.
        if (target && (arena.w !== w || arena.h !== h)) {
          target = null
          said = hello
        }
        arena = { w, h }
        c.clearRect(0, 0, w, h)
        const x = w / 2
        const y = h / 2
        c.textAlign = 'center'
        c.textBaseline = 'middle'

        c.fillStyle = p.onSurface
        c.font = resolveCanvasFont('ui', 17, 600)
        c.fillText(said[0], x, y + 72, w - 24)
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('ui', 14, 400)
        c.fillText(said[1], x, y + 98, w - 24)

        if (!target) {
          c.fillStyle = p.primary
          dot(c, x, y, START_RADIUS)
          c.fillStyle = p.onPrimary
          c.font = resolveCanvasFont('ui', 15, 600)
          c.fillText(L('开始', 'Start'), x, y)
          return
        }
        c.strokeStyle = p.outline
        c.setLineDash([4, 5])
        c.beginPath()
        c.moveTo(from.x, from.y)
        c.lineTo(target.x, target.y)
        c.stroke()
        c.setLineDash([])
        c.fillStyle = p.outline
        dot(c, from.x, from.y, 4)
        c.fillStyle = p.primary
        dot(c, target.x, target.y, target.w / 2)
      })
      practice.node.classList.add('lab-ux-arena')

      const plot = picture(L('时间与难度的关系', 'Time against difficulty'), 240, (c, w, h) => {
        const maxX = Math.max(5, ...fittsTrials.map((t) => t.id + 0.3))
        paintPlot(c, w, h, {
          dots: fittsTrials.map((t) => [t.id, t.mt]),
          line: fitLine(fittsTrials.map((t) => [t.id, t.mt])),
          maxX,
          ticks: Array.from({ length: Math.floor(maxX) + 1 }, (_, i) => [i, String(i)]),
          nameX: L('难度 ID（位）', 'Difficulty ID (bits)'),
          empty: L('没有数据', 'No data'),
        })
      })
      const results = el('div', { class: 'lab-ux-results' })

      const showResults = () => {
        plot.draw()
        const n = fittsTrials.length
        const fit = fitLine(fittsTrials.map((t) => [t.id, t.mt]))
        const rate = fittsTrials.reduce((sum, t) => sum + t.id / (t.mt / 1000), 0) / n
        results.replaceChildren(
          facts([
            { name: L('点中', 'Hits'), value: L(`${n} 次`, String(n)), note: L(`没点中 ${fittsMisses} 次`, `${fittsMisses} missed`) },
            {
              name: L('时间', 'Time'),
              value: fit ? lineText(fit, 'ID') : '–',
            },
            {
              name: 'R²',
              value: fit && n > 2 ? fit.r2.toFixed(3) : '–',
            },
            { name: L('吞吐量', 'Throughput'), value: n ? L(`${rate.toFixed(2)} 位/秒`, `${rate.toFixed(2)} bits/s`) : '–' },
          ]),
        )
      }

      practice.canvas.addEventListener('pointerdown', (e) => {
        const { x, y } = getCanvasPointerPos(practice.canvas, e)
        if (!target) {
          if (Math.hypot(x - arena.w / 2, y - arena.h / 2) > START_RADIUS + 4) return
          // The way begins at the pointer, which is not always in the middle of the circle.
          from = { x, y }
          const w = TARGET_WIDTHS[Math.floor(Math.random() * TARGET_WIDTHS.length)]
          const far = Math.max(60, Math.min(x, y, arena.w - x, arena.h - y) - w / 2 - 14)
          const near = Math.min(far - 10, 48)
          const d = near + Math.random() * (far - near)
          const angle = Math.random() * Math.PI * 2
          target = { x: x + Math.cos(angle) * d, y: y + Math.sin(angle) * d, d, w }
          said = ['', '']
          shownAt = performance.now()
        } else if (Math.hypot(x - target.x, y - target.y) <= target.w / 2 + 2) {
          const mt = performance.now() - shownAt
          const id = Math.log2(target.d / target.w + 1)
          fittsTrials.push({ id, mt })
          said = [
            L(`${Math.round(mt)} 毫秒`, `${Math.round(mt)} ms`),
            L(`距离 ${Math.round(target.d)}，宽 ${target.w}，难度 ${id.toFixed(2)} 位。再点圆圈继续`, `Distance ${Math.round(target.d)}, width ${target.w}, ${id.toFixed(2)} bits. Click the circle to go on`),
          ]
          target = null
          showResults()
        } else {
          fittsMisses++
          said = [L('没点中', 'Missed'), L('再点一次目标', 'Click the target again')]
          showResults()
        }
        practice.draw()
      })

      body.replaceChildren(
        form(
          button(L('填入示例数据', 'Fill in sample data'), () => {
            fittsTrials = SAMPLE_TARGETS.map(([d, w], i) => {
              const id = Math.log2(d / w + 1)
              return { id, mt: 110 + 135 * id + (((i * 73) % 19) - 9) * 4.5 }
            })
            fittsMisses = 0
            showResults()
          }),
          gap(),
          button(L('清空数据', 'Clear data'), () => {
            fittsTrials = []
            fittsMisses = 0
            showResults()
          }),
        ),
        split(
          panel(practice.node),
          panel(plot.node, results),
        ),
      )
      showResults()
    }

    // ── 2. Hick's Law ───────────────────────────────────────────────────────
    const renderHick = () => {
      let state: 'idle' | 'wait' | 'go' = 'idle'
      let lit = -1
      let litAt = 0
      let timer = 0

      const message = el('div', { class: 'lab-ux-say' })
      const pads = el('div', { class: 'lab-ux-pads' })
      const start = button(L('开始', 'Start'), () => begin(), 'filled')
      const again = L('按空格键再来一次', 'Press space to go again')

      const setState = (next: typeof state, text: string, more: string, tone?: 'good' | 'bad') => {
        state = next
        window.clearTimeout(timer)
        start.disabled = state !== 'idle'
        message.replaceChildren(status(text, tone), note(more))
        ;[...pads.children].forEach((pad, i) => pad.classList.toggle('is-lit', state === 'go' && i === lit))
      }
      const begin = () => {
        start.focus({ preventScroll: true })
        setState('wait', L('等一等……', 'Wait …'), L('马上有一个方块亮起来', 'One of the squares is about to light up'))
        timer = window.setTimeout(() => {
          lit = Math.floor(Math.random() * hickN)
          setState('go', L('按亮着的方块', 'Press the lit square'), L(`点它，或按数字键 1 到 ${hickN}`, `Click it, or use the keys 1 to ${hickN}`))
          litAt = performance.now()
        }, 380 + Math.random() * 580)
      }
      const press = (i: number) => {
        if (state === 'wait') setState('idle', L('太早了', 'Too early'), L('要等方块亮起来。按空格键重来', 'Wait for the light. Press space to go again'), 'bad')
        else if (state === 'go' && i !== lit) setState('go', L('按错了', 'Wrong one'), L('要按亮着的方块', 'Press the one that is lit'), 'bad')
        else if (state === 'go') {
          const rt = performance.now() - litAt
          hickTrials.push({ n: hickN, rt })
          setState('idle', L(`${Math.round(rt)} 毫秒`, `${Math.round(rt)} ms`), again, 'good')
          showResults()
        }
        // A disabled button loses the focus: the keyboard goes on from here.
        if (state === 'idle' && document.activeElement === document.body) start.focus({ preventScroll: true })
      }
      const setChoices = (n: typeof hickN) => {
        hickN = n
        pads.className = `lab-ux-pads of-${n}`
        pads.replaceChildren(
          ...Array.from({ length: n }, (_, i) => {
            const pad = el('button', { type: 'button', class: 'lab-ux-pad', text: String(i + 1) })
            pad.addEventListener('click', () => press(i))
            return pad
          }),
        )
        setState('idle', L('按空格键，或点“开始”', 'Press space, or click Start'), L('方块亮起来后，尽快按它', 'When a square lights up, press it at once'))
      }

      const means = () =>
        HICK_CHOICES.map((n) => {
          const times = hickTrials.filter((t) => t.n === n).map((t) => t.rt)
          return { n, count: times.length, mean: times.reduce((sum, rt) => sum + rt, 0) / times.length }
        })
      const plot = picture(L('反应时间与选项数的关系', 'Reaction time against the number of choices'), 240, (c, w, h) =>
        paintPlot(c, w, h, {
          dots: hickTrials.map((t) => [bits(t.n), t.rt]),
          means: means().filter((m) => m.count).map((m) => [bits(m.n), m.mean]),
          line: fitLine(hickTrials.map((t) => [bits(t.n), t.rt])),
          maxX: 3.5,
          ticks: HICK_CHOICES.map((n) => [bits(n), `${bits(n).toFixed(2)}`]),
          nameX: L('信息量 H（位），对应 2、4、8 个选项', 'Information H (bits), for 2, 4 and 8 choices'),
          empty: L('没有数据', 'No data'),
        }),
      )
      const results = el('div', { class: 'lab-ux-results' })
      const showResults = () => {
        plot.draw()
        const fit = fitLine(hickTrials.map((t) => [bits(t.n), t.rt]))
        results.replaceChildren(
          facts([
            ...means().map(({ n, count, mean }) => ({
              name: L(`${n} 个选项`, `${n} choices`),
              value: count ? L(`${Math.round(mean)} 毫秒`, `${Math.round(mean)} ms`) : '–',
            })),
            {
              name: L('时间', 'Time'),
              value: fit ? lineText(fit, 'H') : '–',
            },
          ]),
        )
      }

      // The keys belong to the experiment, unless they type a text, press a button or are a shortcut.
      const onKey = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement
        if (e.ctrlKey || e.altKey || e.metaKey || target.closest?.('input, textarea, select, [contenteditable]')) return
        if (e.key === ' ') {
          const pressed = target.closest?.('a, button')
          const pad = pressed?.matches('.lab-ux-pad')
          // After a click on a tab or on the number of choices the focus is still there, and pressing it again does nothing.
          if (pressed && pressed !== start && !pad && !pressed.matches('[aria-selected=true], [aria-checked=true]')) return
          if (pad && state !== 'idle') return
          e.preventDefault()
          if (state === 'idle' && !e.repeat) begin()
        } else if (/^[1-8]$/.test(e.key) && Number(e.key) <= hickN && !e.repeat) press(Number(e.key) - 1)
      }
      window.addEventListener('keydown', onKey)
      leave = () => {
        window.removeEventListener('keydown', onKey)
        window.clearTimeout(timer)
      }

      const setData = (trials: typeof hickTrials) => {
        hickTrials = trials
        showResults()
        // The space key is for the next round, and not for this button once more.
        start.focus({ preventScroll: true })
      }
      body.replaceChildren(
        form(
          field(L('选项数', 'Choices'), choice(L('选项数', 'Choices'), [['2', '2'], ['4', '4'], ['8', '8']], String(hickN) as '2' | '4' | '8', (n) => setChoices(Number(n) as typeof hickN))),
          button(L('填入示例数据', 'Fill in sample data'), () =>
            setData(HICK_CHOICES.flatMap((n) => [-27, -9, 9, 27].map((off) => ({ n, rt: 180 + 150 * bits(n) + off })))),
          ),
          gap(),
          button(L('清空数据', 'Clear data'), () => setData([])),
        ),
        split(
          panel(
            el('div', { class: 'lab-ux-game' }, [message, pads, start]),
          ),
          panel(plot.node, results),
        ),
      )
      setChoices(hickN)
      showResults()
    }

    // ── 3. Gestalt ──────────────────────────────────────────────────────────
    const renderGestalt = () => {
      body.replaceChildren(
        el(
          'div',
          { class: 'lab-ux-tiles' },
          gestaltLaws().map((law) => {
            const scene = picture(law.name, 170, (c, w, h) => {
              c.clearRect(0, 0, w, h)
              law.paint(c, w, h, gestalt[law.id] / 100, getThemePalette())
            })
            return panel(
              heading(law.name),
              scene.node,
              slider(law.control, { min: 0, max: 100 }, gestalt[law.id], (value) => `${value}%`, (value) => {
                gestalt[law.id] = value
                scene.draw()
              }),
            )
          }),
        ),
      )
    }

    // ── 4. OKLCH and HSL ────────────────────────────────────────────────────
    const renderOklch = () => {
      const results = el('div')
      const spaces = () => {
        const chroma = MAX_CHROMA * (vivid / 100)
        return [
          { name: 'OKLCH', at: `L = ${lightness.toFixed(2)}`, mark: 'is-exp', dash: [], colour: (hue: number) => oklchToSrgb(lightness, chroma, hue) },
          { name: 'HSL', at: `L = ${Math.round(lightness * 100)}%`, mark: 'is-sign', dash: [6, 5], colour: (hue: number) => hslToSrgb(hue, vivid / 100, lightness) },
        ]
      }

      // The colours and the curves share the axis of the hue: a curve is right below its colour.
      const scene = picture(L('各种色相的颜色和相对亮度', 'Colours and relative luminance of all hues'), 480, (c, w, h) => {
        const p = getThemePalette()
        const [left, right] = [48, w - 20]
        const strip = Math.max(40, Math.min(84, h * 0.13))
        const [top, bottom] = [2 * strip + 124, h - 52]
        const xOf = (hue: number) => left + (hue / 360) * (right - left)
        const yOf = (luminance: number) => bottom - luminance * (bottom - top)
        const every = w < 620 ? 60 : 30
        const ui = resolveCanvasFont('ui', 13, 400)
        const mono = resolveCanvasFont('mono', 12, 400)
        c.clearRect(0, 0, w, h)
        c.textBaseline = 'middle'
        c.lineWidth = 1

        c.strokeStyle = p.outlineVariant
        c.fillStyle = p.onSurfaceVariant
        c.font = mono
        c.textAlign = 'right'
        for (const luminance of [0, 0.25, 0.5, 0.75, 1]) {
          c.globalAlpha = luminance ? 0.5 : 1
          c.beginPath()
          c.moveTo(left, yOf(luminance))
          c.lineTo(right, yOf(luminance))
          c.stroke()
          c.globalAlpha = 1
          c.fillText(luminance.toFixed(2), left - 8, yOf(luminance))
        }
        c.textAlign = 'center'
        for (let hue = 0; hue <= 360; hue += every) c.fillText(`${hue}°`, xOf(hue), bottom + 16)
        c.font = ui
        c.fillText(L('色相', 'Hue'), (left + right) / 2, h - 14)
        c.textAlign = 'left'
        c.fillText(L('相对亮度 Y', 'Relative luminance Y'), 12, top - 22)

        spaces().forEach(({ name, at, mark, dash, colour }, i) => {
          const y = 34 + i * (strip + 40)
          c.fillStyle = p.onSurface
          c.font = resolveCanvasFont('ui', 13, 600)
          c.textAlign = 'left'
          c.fillText(`${name}  ${at}`, left, y - 14)
          for (let x = left; x < right; x++) {
            c.fillStyle = rgbToCss(colour(((x - left) / (right - left)) * 360), grey)
            c.fillRect(x, y, 1.5, strip)
          }
          c.font = mono
          c.textAlign = 'center'
          const line = mark === 'is-exp' ? p.primary : p.error
          for (let hue = every; hue < 360; hue += every) {
            const luminance = wcagLuminance(colour(hue))
            // Black and white have the same contrast to a luminance of 0.18.
            c.fillStyle = luminance > 0.18 ? '#000' : '#fff'
            c.fillText(luminance.toFixed(2), xOf(hue), y + strip / 2)
            c.fillStyle = line
            dot(c, xOf(hue), yOf(luminance), 3.5)
          }
          c.strokeStyle = line
          c.lineWidth = 2.5
          c.setLineDash(dash)
          c.beginPath()
          for (let hue = 0; hue <= 360; hue += 2) c.lineTo(xOf(hue), yOf(wcagLuminance(colour(hue))))
          c.stroke()
          c.setLineDash([])
        })
      })

      const show = () => {
        scene.draw()
        results.replaceChildren(
          facts([
            ...spaces().map(({ name, mark, colour }) => {
              const all = Array.from({ length: 360 }, (_, hue) => wcagLuminance(colour(hue)))
              const [low, high] = [Math.min(...all), Math.max(...all)]
              return {
                name: L(`${name} 的相对亮度`, `Relative luminance in ${name}`),
                mark,
                value: L(`${low.toFixed(3)} 到 ${high.toFixed(3)}`, `${low.toFixed(3)} to ${high.toFixed(3)}`),
              }
            }),
            { name: L('OKLCH 的彩度 C', 'Chroma C in OKLCH'), value: (MAX_CHROMA * (vivid / 100)).toFixed(3) },
            { name: L('HSL 的饱和度 S', 'Saturation S in HSL'), value: `${vivid}%` },
          ]),
        )
      }

      body.replaceChildren(
        form(
          slider(L('亮度 L', 'Lightness L'), { min: 25, max: 85 }, Math.round(lightness * 100), (value) => (value / 100).toFixed(2), (value) => {
            lightness = value / 100
            show()
          }),
          slider(L('鲜艳程度', 'Vividness'), { min: 0, max: 100 }, vivid, (value) => `${value}%`, (value) => {
            vivid = value
            show()
          }),
          gap(),
          toggle(L('只看明暗（灰度）', 'Only light and dark (grey)'), grey, (on) => {
            grey = on
            show()
          }),
        ),
        panel(scene.node, results),
      )
      show()
    }

    const render = () => {
      leave()
      leave = () => {}
      ctx.timeline.clear()
      ;({ fitts: renderFitts, hick: renderHick, gestalt: renderGestalt, oklch: renderOklch })[activeSub]()
    }

    // ── Tabs ────────────────────────────────────────────────────────────────
    ctx.showTabs<UxSubTab>(
      [
        { id: 'fitts', title: L('菲茨定律', 'Fitts\'s law'), hint: L('先点中间的圆，再点出现的目标。目标越远、越小，花的时间越长。', 'Click the circle in the middle, then the target. Far and small targets take longer.') },
        { id: 'hick', title: L('希克定律', 'Hick\'s law'), hint: L('选项越多，反应越慢。多做几次，就能看到自己的曲线。', 'The more choices, the slower the answer. A few rounds show your own curve.') },
        { id: 'gestalt', title: L('格式塔', 'Gestalt'), hint: L('拖动滑块，看接近、相似、闭合这些线索怎样让眼睛自动分组。', 'Drag the sliders, and see how nearness, likeness and closure make groups.') },
        { id: 'oklch', title: L('色彩空间', 'Colour spaces'), hint: L('亮度数值相同，OKLCH 看起来一样亮，HSL 却忽明忽暗。', 'With the same lightness, colours look equally bright in OKLCH, but not in HSL.') },
      ],
      activeSub,
      (id) => {
        activeSub = id
        render()
      },
    )
    render()

    return {
      destroy() {
        leave()
      },
      reset() {
        setDefaults()
        render()
      },
    }
  },
}
