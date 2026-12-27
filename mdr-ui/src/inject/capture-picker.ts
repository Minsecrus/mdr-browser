/**
 * Unified Interactive Region Selection Overlay (CaptureAreaPicker):
 *  - Rectangle drag selection with post-drag move & 8-handle resize
 *  - Freehand closed lasso selection (draw with mouse/pen -> auto-closes into
 *    a smooth polygon for transparent-cutout screenshot OR masked region video)
 *  - DOM element hover snap
 *  - Floating action bar: Screenshot (Copy + Save), Record Region, Timelapse
 *
 * Lives in the lazy `advanced` page-agent module so the core stub stays < 6 KB.
 */

import {
  computePolygonArea,
  computePolygonBounds,
  simplifyClosedPolygon,
  type Point2D,
  type Rect2D,
  type RegionShape,
} from '../shared/region-math'
import { createShadowOverlay, isMdrUiNode, sendToHost, type ShadowOverlayHandle } from './bridge'

export type PickerIntent = 'screenshot' | 'record' | 'timelapse'
type PickerTool = 'rect' | 'lasso' | 'element'
type DragHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

interface PickerArgs {
  enabled?: boolean
  intent?: PickerIntent
  tool?: PickerTool
}

const MIN_RECT_SIZE = 8
const HANDLE_RADIUS = 7

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function accentForIntent(intent: PickerIntent): { stroke: string; glow: string; bg: string } {
  if (intent === 'record') {
    return { stroke: '#ef4444', glow: 'rgba(239,68,68,0.28)', bg: '#dc2626' }
  }
  if (intent === 'timelapse') {
    return { stroke: '#f59e0b', glow: 'rgba(245,158,11,0.28)', bg: '#d97706' }
  }
  return { stroke: '#3b82f6', glow: 'rgba(59,130,246,0.28)', bg: '#2563eb' }
}

const PICKER_STYLES = `
:host, * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
.stage {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: auto;
  cursor: crosshair;
  font-family: Inter, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
}
.stage[data-tool="lasso"] { cursor: crosshair; }
.stage[data-tool="element"] { cursor: pointer; }
.stage[data-locked="1"] { cursor: default; }
canvas.mask {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: block;
}
.topbar {
  position: fixed;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 7px;
  border-radius: 999px;
  background: rgba(18, 22, 31, 0.9);
  color: #f1f5f9;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.36);
  z-index: 4;
}
.tool-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #cbd5e1;
  font: 500 12.5px/1 Inter, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  padding: 7px 12px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
  white-space: nowrap;
}
.tool-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
.tool-btn.active { background: #2563eb; color: #fff; }
.tool-btn[data-intent="record"].active { background: #dc2626; }
.tool-btn[data-intent="timelapse"].active { background: #d97706; }
.tool-btn svg { width: 15px; height: 15px; flex: 0 0 auto; }
.sep { width: 1px; height: 18px; background: rgba(255, 255, 255, 0.14); margin: 0 2px; }
.dims {
  position: fixed;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  font: 600 11.5px/1.25 ui-monospace, "Cascadia Mono", Consolas, monospace;
  border: 1px solid rgba(255, 255, 255, 0.14);
  pointer-events: none;
  white-space: nowrap;
  z-index: 4;
  display: none;
}
.actions {
  position: fixed;
  display: none;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 12px;
  background: rgba(18, 22, 31, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.15);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  z-index: 5;
}
.act-btn {
  appearance: none;
  border: 0;
  background: rgba(255, 255, 255, 0.08);
  color: #f1f5f9;
  font: 500 12.5px/1 Inter, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  padding: 8px 12px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, transform 80ms ease;
}
.act-btn:hover { background: rgba(255, 255, 255, 0.16); }
.act-btn:active { transform: scale(0.98); }
.act-btn.primary { background: #2563eb; color: #fff; font-weight: 600; }
.act-btn.primary:hover { background: #1d4ed8; }
.act-btn.primary-record { background: #dc2626; color: #fff; font-weight: 600; }
.act-btn.primary-record:hover { background: #b91c1c; }
.act-btn.primary-timelapse { background: #d97706; color: #fff; font-weight: 600; }
.act-btn.primary-timelapse:hover { background: #b45309; }
.act-btn.ghost { background: transparent; color: #94a3b8; padding: 8px 9px; }
.act-btn.ghost:hover { background: rgba(255, 255, 255, 0.09); color: #f8fafc; }
.act-btn svg { width: 15px; height: 15px; flex: 0 0 auto; }
`

export class CaptureAreaPicker {
  private overlay: ShadowOverlayHandle | null = null
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private stage: HTMLDivElement | null = null
  private dimsEl: HTMLDivElement | null = null
  private actionsEl: HTMLDivElement | null = null
  private toolBtns: Partial<Record<PickerTool, HTMLButtonElement>> = {}

  private intent: PickerIntent = 'screenshot'
  private tool: PickerTool = 'rect'
  private locked = false

  // Active selection state
  private rect: Rect2D | null = null
  private rawLasso: Point2D[] = []
  private lassoPoly: Point2D[] = []
  private hoveredRect: Rect2D | null = null

  // Pointer drag state
  private dragging = false
  private dragStart: Point2D = { x: 0, y: 0 }
  private activeHandle: DragHandle | null = null
  private origRect: Rect2D | null = null
  private dashOffset = 0
  private animRaf = 0

  isActive(): boolean {
    return this.overlay !== null
  }

  open(args: PickerArgs = {}): boolean {
    if (args.enabled === false) {
      this.close()
      return false
    }
    this.close()

    this.intent =
      args.intent === 'record' || args.intent === 'timelapse' ? args.intent : 'screenshot'
    this.tool =
      args.tool === 'lasso' || args.tool === 'element' ? args.tool : 'rect'
    this.locked = false
    this.rect = null
    this.rawLasso = []
    this.lassoPoly = []
    this.hoveredRect = null

    const ov = createShadowOverlay('mdr-capture-area-picker', PICKER_STYLES, 'auto')
    this.overlay = ov

    const stage = document.createElement('div')
    stage.className = 'stage'
    stage.dataset.tool = this.tool
    this.stage = stage

    const canvas = document.createElement('canvas')
    canvas.className = 'mask'
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    stage.appendChild(canvas)

    // Mode toolbar
    const topbar = document.createElement('div')
    topbar.className = 'topbar'
    topbar.addEventListener('pointerdown', (e) => e.stopPropagation())
    const makeToolBtn = (id: PickerTool, label: string, svgPath: string) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'tool-btn'
      btn.dataset.intent = this.intent
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg><span>${label}</span>`
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.setTool(id)
      })
      this.toolBtns[id] = btn
      return btn
    }

    topbar.appendChild(
      makeToolBtn('rect', '矩形', '<rect x="4" y="5" width="16" height="14" rx="2" stroke-dasharray="3 2"/>'),
    )
    topbar.appendChild(
      makeToolBtn(
        'lasso',
        '手绘',
        '<path d="M5 14c-1-5 3-9 8-9 5 0 7 3 6 7-1 3-3 5-7 6-4 1-6-1-7-4Z"/><circle cx="5" cy="14" r="1.5" fill="currentColor"/>',
      ),
    )
    topbar.appendChild(
      makeToolBtn(
        'element',
        '元素',
        '<path d="M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
      ),
    )

    const sep = document.createElement('div')
    sep.className = 'sep'
    topbar.appendChild(sep)

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'tool-btn'
    closeBtn.title = '取消'
    closeBtn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.close()
    })
    topbar.appendChild(closeBtn)
    stage.appendChild(topbar)

    // Dimensions pill
    const dims = document.createElement('div')
    dims.className = 'dims'
    this.dimsEl = dims
    stage.appendChild(dims)

    // Floating action bar
    const actions = document.createElement('div')
    actions.className = 'actions'
    actions.addEventListener('pointerdown', (e) => e.stopPropagation())
    this.actionsEl = actions
    this.buildActionButtons(actions)
    stage.appendChild(actions)

    ov.shadow.appendChild(stage)

    // Attach listeners
    canvas.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointermove', this.onPointerMove, true)
    window.addEventListener('pointerup', this.onPointerUp, true)
    window.addEventListener('keydown', this.onKeyDown, true)
    window.addEventListener('resize', this.onResize)

    this.resizeCanvas()
    this.syncToolbarUi()
    this.startAnimLoop()
    return true
  }

  close(): void {
    if (this.animRaf) {
      cancelAnimationFrame(this.animRaf)
      this.animRaf = 0
    }
    window.removeEventListener('pointermove', this.onPointerMove, true)
    window.removeEventListener('pointerup', this.onPointerUp, true)
    window.removeEventListener('keydown', this.onKeyDown, true)
    window.removeEventListener('resize', this.onResize)
    if (this.overlay) {
      this.overlay.destroy()
      this.overlay = null
    }
    this.canvas = null
    this.ctx = null
    this.stage = null
    this.dimsEl = null
    this.actionsEl = null
    this.toolBtns = {}
    this.dragging = false
    this.activeHandle = null
  }

  private buildActionButtons(container: HTMLDivElement): void {
    container.innerHTML = ''
    const makeBtn = (
      cls: string,
      label: string,
      svgPath: string,
      onClick: () => void,
    ) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `act-btn ${cls}`
      b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg><span>${label}</span>`
      b.addEventListener('click', (e) => {
        e.stopPropagation()
        onClick()
      })
      return b
    }

    const shotBtn = makeBtn(
      this.intent === 'screenshot' ? 'primary' : '',
      '截图',
      '<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"/><circle cx="12" cy="13" r="3.5"/>',
      () => this.commit('screenshot'),
    )
    const recBtn = makeBtn(
      this.intent === 'record' ? 'primary-record' : '',
      '录屏',
      '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3"/>',
      () => this.commit('record'),
    )
    const tlBtn = makeBtn(
      this.intent === 'timelapse' ? 'primary-timelapse' : '',
      '倍速录屏',
      '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/>',
      () => this.commit('timelapse'),
    )
    const retryBtn = makeBtn(
      'ghost',
      '重选',
      '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
      () => this.clearSelection(),
    )
    const cancelBtn = makeBtn(
      'ghost',
      '',
      '<path d="M6 6l12 12M18 6L6 18"/>',
      () => this.close(),
    )
    cancelBtn.title = '取消'

    if (this.intent === 'record') {
      container.append(recBtn, shotBtn, retryBtn, cancelBtn)
    } else if (this.intent === 'timelapse') {
      container.append(tlBtn, recBtn, shotBtn, retryBtn, cancelBtn)
    } else {
      container.append(shotBtn, recBtn, retryBtn, cancelBtn)
    }
  }

  private setTool(tool: PickerTool): void {
    this.tool = tool
    this.clearSelection()
    this.syncToolbarUi()
  }

  private clearSelection(): void {
    this.locked = false
    this.rect = null
    this.rawLasso = []
    this.lassoPoly = []
    this.hoveredRect = null
    this.dragging = false
    this.activeHandle = null
    if (this.stage) this.stage.dataset.locked = '0'
    if (this.actionsEl) this.actionsEl.style.display = 'none'
    if (this.dimsEl) this.dimsEl.style.display = 'none'
    this.syncToolbarUi()
    this.render()
  }

  private syncToolbarUi(): void {
    if (this.stage) {
      this.stage.dataset.tool = this.tool
      this.stage.dataset.locked = this.locked ? '1' : '0'
    }
    for (const key of ['rect', 'lasso', 'element'] as const) {
      const btn = this.toolBtns[key]
      if (btn) btn.classList.toggle('active', this.tool === key)
    }
  }

  private resizeCanvas = (): void => {
    if (!this.canvas) return
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const w = window.innerWidth
    const h = window.innerHeight
    this.canvas.width = Math.round(w * dpr)
    this.canvas.height = Math.round(h * dpr)
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    this.render()
  }

  private onResize = (): void => {
    this.resizeCanvas()
    this.positionFloatingControls()
  }

  private startAnimLoop(): void {
    const step = () => {
      if (!this.overlay) return
      if (this.locked || this.dragging || this.hoveredRect) {
        this.dashOffset = (this.dashOffset + 0.5) % 24
        this.render()
      }
      this.animRaf = requestAnimationFrame(step)
    }
    this.animRaf = requestAnimationFrame(step)
  }

  private hitTestHandle(pt: Point2D): DragHandle | null {
    if (!this.locked || !this.rect || this.tool === 'lasso') return null
    const r = this.rect
    const mx = r.x + r.width / 2
    const my = r.y + r.height / 2
    const handles: [DragHandle, number, number][] = [
      ['nw', r.x, r.y],
      ['n', mx, r.y],
      ['ne', r.x + r.width, r.y],
      ['e', r.x + r.width, my],
      ['se', r.x + r.width, r.y + r.height],
      ['s', mx, r.y + r.height],
      ['sw', r.x, r.y + r.height],
      ['w', r.x, my],
    ]
    for (const [name, hx, hy] of handles) {
      if (Math.hypot(pt.x - hx, pt.y - hy) <= HANDLE_RADIUS + 4) return name
    }
    if (pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height) {
      return 'move'
    }
    return null
  }

  private updateCursorForHover(pt: Point2D): void {
    if (!this.stage || !this.locked || this.tool === 'lasso') return
    const h = this.hitTestHandle(pt)
    const map: Record<DragHandle, string> = {
      move: 'move',
      nw: 'nwse-resize',
      se: 'nwse-resize',
      ne: 'nesw-resize',
      sw: 'nesw-resize',
      n: 'ns-resize',
      s: 'ns-resize',
      e: 'ew-resize',
      w: 'ew-resize',
    }
    this.stage.style.cursor = h ? map[h] : 'crosshair'
  }

  private pickElementAt(clientX: number, clientY: number): { rect: Rect2D } | null {
    if (!this.overlay) return null
    const host = this.overlay.host
    const prevVisibility = host.style.visibility
    host.style.visibility = 'hidden'
    let el: Element | null = null
    try {
      el = document.elementFromPoint(clientX, clientY)
    } finally {
      host.style.visibility = prevVisibility
    }
    if (!el || isMdrUiNode(el)) return null
    const box = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const x = clamp(box.left, 0, vw)
    const y = clamp(box.top, 0, vh)
    const r = clamp(box.right, 0, vw)
    const b = clamp(box.bottom, 0, vh)
    if (r - x < MIN_RECT_SIZE || b - y < MIN_RECT_SIZE) return null
    return {
      rect: { x, y, width: r - x, height: b - y },
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const pt: Point2D = { x: e.clientX, y: e.clientY }

    if (this.tool === 'element' && !this.locked) {
      const picked = this.pickElementAt(pt.x, pt.y)
      if (picked) {
        this.rect = picked.rect
        this.lassoPoly = []
        this.locked = true
        this.syncToolbarUi()
        this.positionFloatingControls()
        this.render()
      }
      return
    }

    if (this.locked && this.tool !== 'lasso') {
      const handle = this.hitTestHandle(pt)
      if (handle && this.rect) {
        this.dragging = true
        this.activeHandle = handle
        this.dragStart = pt
        this.origRect = { ...this.rect }
        if (this.actionsEl) this.actionsEl.style.display = 'none'
        return
      }
      // Clicked outside locked rect -> start fresh selection
      this.clearSelection()
    } else if (this.locked && this.tool === 'lasso') {
      this.clearSelection()
    }

    this.dragging = true
    this.activeHandle = null
    this.dragStart = pt

    if (this.tool === 'lasso') {
      this.rawLasso = [pt]
      this.lassoPoly = []
      this.rect = null
    } else {
      this.rect = { x: pt.x, y: pt.y, width: 0, height: 0 }
      this.lassoPoly = []
    }
    this.render()
  }

  private onPointerMove = (e: PointerEvent): void => {
    const pt: Point2D = {
      x: clamp(e.clientX, 0, window.innerWidth),
      y: clamp(e.clientY, 0, window.innerHeight),
    }

    if (!this.dragging) {
      if (this.tool === 'element' && !this.locked) {
        const picked = this.pickElementAt(pt.x, pt.y)
        this.hoveredRect = picked?.rect ?? null
        this.positionDimsBadge(this.hoveredRect)
        this.render()
      } else {
        this.updateCursorForHover(pt)
      }
      return
    }

    e.preventDefault()

    if (this.activeHandle && this.origRect) {
      const dx = pt.x - this.dragStart.x
      const dy = pt.y - this.dragStart.y
      const vw = window.innerWidth
      const vh = window.innerHeight
      const o = this.origRect
      let x1 = o.x
      let y1 = o.y
      let x2 = o.x + o.width
      let y2 = o.y + o.height

      if (this.activeHandle === 'move') {
        const nx = clamp(o.x + dx, 0, vw - o.width)
        const ny = clamp(o.y + dy, 0, vh - o.height)
        this.rect = { x: nx, y: ny, width: o.width, height: o.height }
      } else {
        if (this.activeHandle.includes('w')) x1 = clamp(o.x + dx, 0, x2 - MIN_RECT_SIZE)
        if (this.activeHandle.includes('e')) x2 = clamp(o.x + o.width + dx, x1 + MIN_RECT_SIZE, vw)
        if (this.activeHandle.includes('n')) y1 = clamp(o.y + dy, 0, y2 - MIN_RECT_SIZE)
        if (this.activeHandle.includes('s')) y2 = clamp(o.y + o.height + dy, y1 + MIN_RECT_SIZE, vh)
        this.rect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
      }
      this.positionDimsBadge(this.rect)
      this.render()
      return
    }

    if (this.tool === 'lasso') {
      const last = this.rawLasso[this.rawLasso.length - 1]
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2.2) {
        this.rawLasso.push(pt)
        this.rect = computePolygonBounds(this.rawLasso, window.innerWidth, window.innerHeight)
        this.positionDimsBadge(this.rect)
        this.render()
      }
    } else {
      const x = Math.min(this.dragStart.x, pt.x)
      const y = Math.min(this.dragStart.y, pt.y)
      const w = Math.abs(pt.x - this.dragStart.x)
      const h = Math.abs(pt.y - this.dragStart.y)
      this.rect = { x, y, width: w, height: h }
      this.positionDimsBadge(this.rect)
      this.render()
    }
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.dragging) return
    e.preventDefault()
    this.dragging = false
    this.activeHandle = null
    this.origRect = null

    if (this.tool === 'lasso') {
      const simplified = simplifyClosedPolygon(this.rawLasso, 1.6, 220)
      const bounds = computePolygonBounds(simplified, window.innerWidth, window.innerHeight)
      const area = computePolygonArea(simplified)
      if (
        simplified.length >= 3 &&
        bounds.width >= MIN_RECT_SIZE &&
        bounds.height >= MIN_RECT_SIZE &&
        area >= 64
      ) {
        this.lassoPoly = simplified
        this.rect = bounds
        this.locked = true
      } else {
        this.clearSelection()
        return
      }
    } else {
      if (!this.rect || this.rect.width < MIN_RECT_SIZE || this.rect.height < MIN_RECT_SIZE) {
        this.clearSelection()
        return
      }
      this.locked = true
    }

    this.syncToolbarUi()
    this.positionFloatingControls()
    this.render()
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.overlay) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      this.close()
      return
    }
    if (e.key === 'Enter' && this.locked && this.rect) {
      e.preventDefault()
      e.stopPropagation()
      this.commit(this.intent)
      return
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && this.locked) {
      e.preventDefault()
      e.stopPropagation()
      this.clearSelection()
      return
    }
    if (!e.ctrlKey && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase()
      if (k === 'r' || k === '1') {
        e.preventDefault()
        this.setTool('rect')
      } else if (k === 'l' || k === '2') {
        e.preventDefault()
        this.setTool('lasso')
      } else if (k === 'e' || k === '3') {
        e.preventDefault()
        this.setTool('element')
      }
    }
  }

  private positionDimsBadge(rect: Rect2D | null, _extra?: string): void {
    if (!this.dimsEl) return
    if (!rect || rect.width < 2 || rect.height < 2) {
      this.dimsEl.style.display = 'none'
      return
    }
    const dpr = window.devicePixelRatio || 1
    const physW = Math.round(rect.width * dpr)
    const physH = Math.round(rect.height * dpr)
    this.dimsEl.textContent = `${physW} × ${physH}`
    this.dimsEl.style.display = 'block'

    const badgeW = this.dimsEl.offsetWidth || 90
    const left = clamp(rect.x, 8, Math.max(8, window.innerWidth - badgeW - 8))
    const top = rect.y > 36 ? rect.y - 28 : rect.y + 8
    this.dimsEl.style.left = `${Math.round(left)}px`
    this.dimsEl.style.top = `${Math.round(top)}px`
  }

  private positionFloatingControls(): void {
    if (!this.rect || !this.locked) return
    if (this.dimsEl) this.dimsEl.style.display = 'none'
    if (!this.actionsEl) return
    this.actionsEl.style.display = 'flex'
    const barW = this.actionsEl.offsetWidth || 320
    const barH = this.actionsEl.offsetHeight || 44
    const vw = window.innerWidth
    const vh = window.innerHeight

    let left = this.rect.x + this.rect.width / 2 - barW / 2
    left = clamp(left, 12, Math.max(12, vw - barW - 12))

    let top = this.rect.y + this.rect.height + 12
    if (top + barH > vh - 16) {
      top = this.rect.y - barH - 12
    }
    if (top < 64) {
      top = clamp(this.rect.y + this.rect.height - barH - 12, 64, vh - barH - 16)
    }

    this.actionsEl.style.left = `${Math.round(left)}px`
    this.actionsEl.style.top = `${Math.round(top)}px`
  }

  private render(): void {
    const ctx = this.ctx
    if (!ctx) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const palette = accentForIntent(this.intent)

    ctx.clearRect(0, 0, vw, vh)

    // Dim entire viewport
    ctx.fillStyle = 'rgba(11, 15, 25, 0.44)'
    ctx.fillRect(0, 0, vw, vh)

    const activeLasso = this.lassoPoly.length >= 3 ? this.lassoPoly : this.rawLasso
    const activeRect = this.rect || this.hoveredRect

    if (this.tool === 'lasso' && activeLasso.length >= 2) {
      // Punch out closed interior when 3+ points exist
      if (activeLasso.length >= 3) {
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.beginPath()
        ctx.moveTo(activeLasso[0].x, activeLasso[0].y)
        for (let i = 1; i < activeLasso.length; i++) {
          ctx.lineTo(activeLasso[i].x, activeLasso[i].y)
        }
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }

      // Draw outer glow + crisp stroke
      ctx.save()
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(activeLasso[0].x, activeLasso[0].y)
      for (let i = 1; i < activeLasso.length; i++) {
        ctx.lineTo(activeLasso[i].x, activeLasso[i].y)
      }
      if (this.locked || activeLasso.length >= 3) {
        ctx.closePath()
      }
      ctx.strokeStyle = palette.glow
      ctx.lineWidth = 6
      ctx.stroke()

      ctx.strokeStyle = palette.stroke
      ctx.lineWidth = 2.2
      if (this.locked) {
        ctx.setLineDash([7, 4])
        ctx.lineDashOffset = -this.dashOffset
      }
      ctx.stroke()

      // Closing guide line while actively drawing
      if (!this.locked && activeLasso.length >= 3) {
        const first = activeLasso[0]
        const last = activeLasso[activeLasso.length - 1]
        ctx.beginPath()
        ctx.setLineDash([4, 4])
        ctx.strokeStyle = 'rgba(255,255,255,0.72)'
        ctx.lineWidth = 1.4
        ctx.moveTo(last.x, last.y)
        ctx.lineTo(first.x, first.y)
        ctx.stroke()
        // Start anchor dot
        ctx.setLineDash([])
        ctx.fillStyle = '#fff'
        ctx.beginPath()
        ctx.arc(first.x, first.y, 4.5, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = palette.stroke
        ctx.lineWidth = 2
        ctx.stroke()
      }

      ctx.restore()
      return
    }

    if (activeRect && activeRect.width >= 2 && activeRect.height >= 2) {
      const r = activeRect
      // Punch out rectangle interior
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillRect(r.x, r.y, r.width, r.height)
      ctx.restore()

      // Crisp border
      ctx.save()
      ctx.strokeStyle = palette.glow
      ctx.lineWidth = 5
      ctx.strokeRect(r.x, r.y, r.width, r.height)

      ctx.strokeStyle = palette.stroke
      ctx.lineWidth = 2
      if (!this.locked && this.tool === 'element') {
        ctx.setLineDash([6, 4])
        ctx.lineDashOffset = -this.dashOffset
      }
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.width - 1, r.height - 1)

      // 8 resize handles when locked
      if (this.locked) {
        const mx = r.x + r.width / 2
        const my = r.y + r.height / 2
        const pts: [number, number][] = [
          [r.x, r.y],
          [mx, r.y],
          [r.x + r.width, r.y],
          [r.x + r.width, my],
          [r.x + r.width, r.y + r.height],
          [mx, r.y + r.height],
          [r.x, r.y + r.height],
          [r.x, my],
        ]
        ctx.setLineDash([])
        for (const [hx, hy] of pts) {
          ctx.beginPath()
          ctx.arc(hx, hy, 4.5, 0, Math.PI * 2)
          ctx.fillStyle = '#ffffff'
          ctx.fill()
          ctx.lineWidth = 2
          ctx.strokeStyle = palette.stroke
          ctx.stroke()
        }
      }
      ctx.restore()
    }
  }

  private commit(action: PickerIntent): void {
    if (!this.rect) return
    const shape: RegionShape =
      this.lassoPoly.length >= 3 ? 'lasso' : this.tool === 'element' ? 'element' : 'rect'
    const payload = {
      shape,
      rect: {
        x: Math.round(this.rect.x * 100) / 100,
        y: Math.round(this.rect.y * 100) / 100,
        width: Math.round(this.rect.width * 100) / 100,
        height: Math.round(this.rect.height * 100) / 100,
      },
      polygon:
        shape === 'lasso'
          ? this.lassoPoly.map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100])
          : undefined,
      vw: window.innerWidth,
      vh: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      sourceUrl: window.location.href,
      sourceTitle: document.title || '',
    }

    // Remove overlay cleanly BEFORE waiting 2 animation frames so Chromium
    // presents a clean pixel frame without any dimmed scrim.
    this.close()

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (action === 'screenshot') {
          sendToHost('agentResult', {
            kind: 'captureRegionScreenshot',
            data: payload,
          })
        } else {
          sendToHost('agentResult', {
            kind: 'startRegionRecord',
            data: {
              ...payload,
              mode: action === 'timelapse' ? 'timelapse' : 'region',
            },
          })
        }
      })
    })
  }
}
