import type { BenchRecord } from '@shared/index'
import { resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import type { BenchTestMeta } from './data'

export interface RefreshInfo {
  hz: number
  frameMs: number
  estDisplayLatencyMs: number
}

/** Measures real display refresh rate via rAF deltas (median-filtered). */
export function startRefreshRateMonitor(onUpdate: (info: RefreshInfo) => void): () => void {
  let rafId = 0
  let last = 0
  const deltas: number[] = []
  let frameCount = 0

  const tick = (now: number) => {
    if (last > 0) {
      const dt = now - last
      if (dt > 2 && dt < 50) {
        deltas.push(dt)
        if (deltas.length > 60) deltas.shift()
        frameCount++
        if (frameCount % 20 === 0 && deltas.length >= 10) {
          const sorted = [...deltas].sort((a, b) => a - b)
          const med = sorted[Math.floor(sorted.length / 2)]
          const hz = Math.round(1000 / med)
          onUpdate({
            hz,
            frameMs: med,
            // Conservative half-to-one-frame vsync + compositor scanout estimate
            estDisplayLatencyMs: med * 1.0,
          })
        }
      }
    }
    last = now
    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(rafId)
}

interface PlotPoint {
  x: number
  y: number
  rec: BenchRecord
}

export function renderTrendChart(
  canvas: HTMLCanvasElement,
  tooltip: HTMLElement,
  records: BenchRecord[],
  meta: BenchTestMeta,
): void {
  const { ctx, width: w, height: h } = sizeHiDpiCanvas(canvas, undefined, 170, {
    minWidth: 280,
    fallbackWidth: 600,
  })

  const cs = getComputedStyle(document.documentElement)
  const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
  const muted = cs.getPropertyValue('--md-sys-color-on-surface-variant').trim() || '#555'
  const outline = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#ccc'
  const surface = cs.getPropertyValue('--md-sys-color-surface-container-low').trim() || '#f3f6fc'

  ctx.clearRect(0, 0, w, h)

  const ordered = [...records].sort((a, b) => a.createdAt - b.createdAt).slice(-40)
  if (ordered.length === 0) {
    ctx.fillStyle = muted
    ctx.font = resolveCanvasFont('ui', 13)
    ctx.textAlign = 'center'
    ctx.fillText('—', w / 2, h / 2 + 4)
    canvas.onmousemove = null
    canvas.onmouseleave = null
    return
  }

  const padL = 46
  const padR = 16
  const padT = 16
  const padB = 24
  const plotW = w - padL - padR
  const plotH = h - padT - padB

  const vals = ordered.map((r) => r.score)
  let minV = Math.min(...vals)
  let maxV = Math.max(...vals)
  if (minV === maxV) {
    minV = Math.max(0, minV - 10)
    maxV = maxV + 10
  } else {
    const span = maxV - minV
    minV = Math.max(0, minV - span * 0.12)
    maxV = maxV + span * 0.12
  }

  const yOf = (v: number) => {
    const norm = (v - minV) / (maxV - minV || 1)
    return padT + (1 - norm) * plotH
  }
  const xOf = (i: number) =>
    ordered.length === 1 ? padL + plotW / 2 : padL + (i / (ordered.length - 1)) * plotW

  // Horizontal grid lines
  ctx.strokeStyle = outline
  ctx.globalAlpha = 0.35
  ctx.lineWidth = 1
  ctx.font = resolveCanvasFont('mono', 11)
  ctx.fillStyle = muted
  ctx.textAlign = 'right'
  for (let i = 0; i <= 3; i++) {
    const v = minV + ((maxV - minV) * (3 - i)) / 3
    const y = Math.round(padT + (plotH * i) / 3) + 0.5
    ctx.beginPath()
    ctx.moveTo(padL, y)
    ctx.lineTo(w - padR, y)
    ctx.stroke()
    ctx.globalAlpha = 0.85
    ctx.fillText(Math.round(v).toString(), padL - 8, y + 4)
    ctx.globalAlpha = 0.35
  }
  ctx.globalAlpha = 1

  const pts: PlotPoint[] = ordered.map((rec, i) => ({
    x: xOf(i),
    y: yOf(rec.score),
    rec,
  }))

  // Fill gradient under curve
  if (pts.length > 1) {
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB)
    grad.addColorStop(0, `${primary}33`)
    grad.addColorStop(1, `${primary}02`)
    ctx.beginPath()
    ctx.moveTo(pts[0].x, h - padB)
    for (const p of pts) ctx.lineTo(p.x, p.y)
    ctx.lineTo(pts[pts.length - 1].x, h - padB)
    ctx.closePath()
    ctx.fillStyle = grad
    ctx.fill()

    // Polyline
    ctx.beginPath()
    ctx.moveTo(pts[0].x, pts[0].y)
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y)
    ctx.strokeStyle = primary
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.stroke()
  }

  // Points
  for (const p of pts) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2)
    ctx.fillStyle = surface
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = primary
    ctx.stroke()
  }

  // Hover tooltip
  canvas.onmousemove = (ev) => {
    const r = canvas.getBoundingClientRect()
    const mx = ev.clientX - r.left
    let nearest: PlotPoint | null = null
    let bestD = 24
    for (const p of pts) {
      const d = Math.abs(p.x - mx)
      if (d < bestD) {
        bestD = d
        nearest = p
      }
    }
    if (!nearest) {
      tooltip.style.display = 'none'
      return
    }
    const dt = new Date(nearest.rec.createdAt).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    const extra =
      nearest.rec.test === 'aim' && typeof nearest.rec.meta?.throughputBps === 'number'
        ? ` · ${(nearest.rec.meta.throughputBps as number).toFixed(2)} bits/s`
        : nearest.rec.test === 'typing' && typeof nearest.rec.meta?.accuracy === 'number'
          ? ` · ${nearest.rec.meta.accuracy}%`
          : ''
    tooltip.textContent = `${nearest.rec.score} ${meta.unit}${extra} · ${dt}`
    tooltip.style.display = 'block'
    const left = Math.min(Math.max(8, nearest.x - tooltip.offsetWidth / 2), r.width - tooltip.offsetWidth - 8)
    tooltip.style.left = `${left}px`
    tooltip.style.top = `${Math.max(4, nearest.y - 34)}px`
  }

  canvas.onmouseleave = () => {
    tooltip.style.display = 'none'
  }
}
