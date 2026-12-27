/**
 * Right Side Sheet Screen Recorder Tab (`record`):
 *  - Compact 3-mode studio inside mdr://sidepanel (no extra browser tab!)
 *  - Interactive live preview canvas supporting Rectangle AND Freehand Closed Lasso
 *    drawing right inside the Side Sheet OR one-click in-page picking (Alt+Shift+4)
 *  - Normal / Custom Region / Ultra-High-Speed Timelapse + instant playback & GIF export
 */

import { mdrBridge, type RecordPendingRegion } from '@shared/mdr-bridge'
import {
  computePolygonArea,
  computePolygonBounds,
  simplifyClosedPolygon,
  type Point2D,
  type Rect2D,
} from '@shared/region-math'
import { esc, formatBytes, spIcon } from './helpers'
import type { PanelCtx } from './panels-knowledge'
import {
  computeTimelapseSpeedup,
  sharedScreenRecorder,
  type LassoBackdrop,
  type RecordFormat,
  type RecordMode,
  type RecordQuality,
  type RecorderSnapshot,
} from './record-engine'

type DrawTool = 'rect' | 'lasso'

const INTERVAL_PRESETS: { ms: number; label: string }[] = [
  { ms: 500, label: '0.5s' },
  { ms: 1000, label: '1s' },
  { ms: 5000, label: '5s' },
  { ms: 30000, label: '30s' },
]

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
}

export async function renderRecordPanel(
  ctx: PanelCtx,
  initialPendingRegion?: RecordPendingRegion | null,
): Promise<void> {
  const { body, headerActions, L, onCleanup, isDisposed } = ctx

  const DRAW_TOOL_KEY = 'mdr.recorder.drawTool'
  const PARAMS_OPEN_KEY = 'mdr.recorder.paramsOpen'
  let drawTool: DrawTool = 'rect'
  try {
    const saved = window.localStorage.getItem(DRAW_TOOL_KEY)
    if (saved === 'rect' || saved === 'lasso') drawTool = saved
  } catch {
    // Ignore storage failures
  }
  const readParamsOpen = (): boolean => {
    try {
      return window.localStorage.getItem(PARAMS_OPEN_KEY) === '1'
    } catch {
      return false
    }
  }
  let drawing = false
  let dragStart: Point2D = { x: 0, y: 0 }
  let draftRect: Rect2D | null = null
  let draftLasso: Point2D[] = []
  let previewRaf = 0

  // Header shortcut: pick area on active webpage directly
  headerActions.innerHTML = `
    <button type="button" class="mdr-icon-btn" id="sp-rec-pick-page" style="width:28px;height:28px" title="${L('在网页上框选区域', 'Pick area on page')}" aria-label="${L('在网页上框选区域', 'Pick area on page')}">
      ${spIcon('crop', 16)}
    </button>
  `
  headerActions.querySelector('#sp-rec-pick-page')?.addEventListener('click', () => {
    const snap = sharedScreenRecorder.getSnapshot()
    const intent = snap.config.mode === 'timelapse' ? 'timelapse' : 'record'
    void mdrBridge.record.pickArea(intent)
  })

  // Apply pending region if passed in or stored in Chromium core service
  if (initialPendingRegion) {
    await sharedScreenRecorder.applyPendingRegion(initialPendingRegion)
  } else {
    const fetched = await mdrBridge.record.getPendingRegion().catch(() => ({ pending: null }))
    if (fetched?.pending) {
      await sharedScreenRecorder.applyPendingRegion(fetched.pending)
    } else {
      await sharedScreenRecorder.refreshTabs()
    }
  }
  if (isDisposed?.()) return

  // Build static scaffold so live timers/canvas never destroy user input focus
  body.innerHTML = `
    <div class="sp-rec-modes" id="rec-modes" role="tablist">
      <button type="button" class="sp-rec-mode-btn" data-mode="normal">
        ${spIcon('videocam', 15)}<span>${L('正常录屏', 'Normal')}</span>
      </button>
      <button type="button" class="sp-rec-mode-btn" data-mode="region">
        ${spIcon('crop', 15)}<span>${L('区域/手绘', 'Region')}</span>
      </button>
      <button type="button" class="sp-rec-mode-btn" data-mode="timelapse">
        ${spIcon('speed', 15)}<span>${L('延时', 'Timelapse')}</span>
      </button>
    </div>

    <div class="sp-rec-stage-wrap">
      <canvas class="sp-rec-canvas" id="rec-preview-canvas"></canvas>
      <div class="sp-rec-stage-empty" id="rec-stage-empty">
        <div class="mdr-row" style="gap:6px;flex-wrap:wrap;justify-content:center">
          <button type="button" class="mdr-btn mdr-btn-tonal" id="rec-pick-stream-btn">
            ${spIcon('monitor', 14)}<span>${L('选择屏幕 / 窗口', 'Screen / Window')}</span>
          </button>
          <button type="button" class="mdr-btn mdr-btn-ghost" id="rec-use-tab-btn">
            ${spIcon('layers', 14)}<span>${L('当前标签页', 'Active Tab')}</span>
          </button>
        </div>
      </div>
      <div class="sp-rec-live-pill" id="rec-live-pill" hidden></div>
    </div>

    <div class="sp-rec-draw-bar" id="rec-draw-bar" hidden>
      <button type="button" class="sp-chip" data-draw="rect">${L('矩形', 'Rect')}</button>
      <button type="button" class="sp-chip" data-draw="lasso">${L('手绘', 'Lasso')}</button>
      <button type="button" class="sp-chip" id="rec-clear-region">${L('清除', 'Clear')}</button>
    </div>

    <div class="sp-card" id="rec-source-card">
      <div class="sp-row">
        <span class="sp-label">${L('画面源', 'Source')}</span>
        <div class="mdr-row" style="gap:4px">
          <button type="button" class="sp-chip" data-src="display">${L('屏幕/窗口', 'Screen/Win')}</button>
          <button type="button" class="sp-chip" data-src="tabDirect">${L('标签页', 'Tab')}</button>
        </div>
      </div>
      <div id="rec-display-row" class="sp-row">
        <span class="sp-rec-source-name" id="rec-display-label"></span>
        <button type="button" class="mdr-btn mdr-btn-tonal" id="rec-change-stream" style="height:26px;padding:0 10px;font-size:11.5px">
          ${L('选择', 'Select')}
        </button>
      </div>
      <div id="rec-tab-row" class="mdr-row" style="gap:6px" hidden>
        <select class="sp-input" id="rec-tab-select" style="flex:1;height:28px;font-size:12px"></select>
        <button type="button" class="mdr-btn mdr-btn-ghost" id="rec-tab-refresh" title="${L('刷新', 'Refresh')}" style="height:28px;padding:0 8px">
          ${spIcon('refresh', 14)}
        </button>
      </div>
    </div>

    <div class="sp-card" id="rec-timelapse-card" hidden>
      <div class="sp-row">
        <span class="sp-label">${L('抽帧间隔', 'Interval')}</span>
        <span class="sp-rec-speed-badge" id="rec-speed-badge">30×</span>
      </div>
      <div class="sp-chip-grid" id="rec-interval-chips">
        ${INTERVAL_PRESETS.map(
          (p) => `<button type="button" class="sp-chip" data-interval="${p.ms}">${p.label}</button>`,
        ).join('')}
      </div>
      <div class="sp-row" style="margin-top:2px">
        <span class="sp-label">${L('自定义 (秒)', 'Custom (s)')}</span>
        <input type="number" class="sp-input" id="rec-custom-interval" min="0.1" max="3600" step="0.1" style="width:92px;height:26px;font-size:12px" />
      </div>
      <label class="sp-rec-toggle">
        <input type="checkbox" id="rec-skip-static" />
        <span>${L('跳过静止画面', 'Skip static frames')}</span>
      </label>
      <label class="sp-rec-toggle">
        <input type="checkbox" id="rec-tl-use-region" />
        <span>${L('限定区域 / 手绘', 'Crop region / lasso')}</span>
      </label>
    </div>

    <div class="sp-card" id="rec-lasso-card" hidden>
      <div class="sp-row">
        <span class="sp-label">${L('区域外背景', 'Backdrop')}</span>
      </div>
      <div class="sp-chip-grid" id="rec-backdrop-chips">
        <button type="button" class="sp-chip" data-backdrop="slate">${L('暗幕', 'Slate')}</button>
        <button type="button" class="sp-chip" data-backdrop="black">${L('纯黑', 'Black')}</button>
        <button type="button" class="sp-chip" data-backdrop="white">${L('纯白', 'White')}</button>
        <button type="button" class="sp-chip" data-backdrop="blur">${L('模糊', 'Blur')}</button>
      </div>
    </div>

    <div class="sp-card" id="rec-params-card">
      <div id="rec-audio-row" style="display:flex;gap:14px;flex-wrap:wrap">
        <label class="sp-rec-toggle">
          <input type="checkbox" id="rec-sys-audio" />
          <span>${L('系统声音', 'System audio')}</span>
        </label>
        <label class="sp-rec-toggle">
          <input type="checkbox" id="rec-mic-audio" />
          <span>${L('麦克风', 'Mic')}</span>
        </label>
      </div>
      <details id="rec-params-details" style="margin-top:2px" ${readParamsOpen() ? 'open' : ''}>
        <summary class="sp-label" style="cursor:pointer;user-select:none">${L('画质与格式', 'Format & Quality')}</summary>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
          <div class="sp-row">
            <span class="sp-label">${L('格式', 'Format')}</span>
            <div class="mdr-row" style="gap:4px">
              <button type="button" class="sp-chip" data-fmt="mp4">MP4</button>
              <button type="button" class="sp-chip" data-fmt="webm">WebM</button>
            </div>
          </div>
          <div class="sp-row">
            <span class="sp-label" id="rec-fps-label">${L('帧率', 'FPS')}</span>
            <div class="mdr-row" style="gap:4px">
              <button type="button" class="sp-chip" data-fps="24">24</button>
              <button type="button" class="sp-chip" data-fps="30">30</button>
              <button type="button" class="sp-chip" data-fps="60">60</button>
            </div>
          </div>
          <div class="sp-row">
            <span class="sp-label">${L('画质', 'Quality')}</span>
            <div class="mdr-row" style="gap:4px">
              <button type="button" class="sp-chip" data-qual="standard">${L('标准', 'Std')}</button>
              <button type="button" class="sp-chip" data-qual="high">${L('高清', 'HD')}</button>
              <button type="button" class="sp-chip" data-qual="ultra">${L('超清', 'Ultra')}</button>
            </div>
          </div>
        </div>
      </details>
    </div>

    <div class="sp-rec-controls" id="rec-controls">
      <button type="button" class="sp-rec-start-btn" id="rec-start-btn">
        <span class="sp-rec-dot"></span>
        <span id="rec-start-text">${L('开始录屏', 'Start Recording')}</span>
      </button>
      <div class="sp-rec-active-bar" id="rec-active-bar" hidden>
        <button type="button" class="mdr-btn mdr-btn-tonal" id="rec-pause-btn" style="flex:1"></button>
        <button type="button" class="sp-rec-stop-btn" id="rec-stop-btn" style="flex:1.2">
          ${L('停止并保存', 'Stop & Save')}
        </button>
      </div>
    </div>

    <div class="sp-rec-notice" id="rec-notice" hidden></div>

    <div class="sp-card sp-rec-result" id="rec-result-card" hidden>
      <div class="sp-row">
        <span class="sp-label">${L('录制完成预览', 'Recording Preview')}</span>
        <span class="sp-rec-meta" id="rec-result-meta"></span>
      </div>
      <video class="sp-rec-player" id="rec-result-video" controls playsinline></video>
      <div class="sp-rec-result-actions">
        <button type="button" class="mdr-btn mdr-btn-tonal" id="rec-download-btn" style="flex:1">
          ${spIcon('download', 14)}<span>${L('保存', 'Save')}</span>
        </button>
        <button type="button" class="mdr-btn mdr-btn-tonal" id="rec-gif-btn" style="flex:1">
          ${spIcon('camera', 14)}<span id="rec-gif-text">${L('导出 GIF', 'Export GIF')}</span>
        </button>
      </div>
    </div>
  `

  const canvas = body.querySelector<HTMLCanvasElement>('#rec-preview-canvas')!
  const pctx = canvas.getContext('2d')!
  const stageEmpty = body.querySelector<HTMLElement>('#rec-stage-empty')!
  const livePill = body.querySelector<HTMLElement>('#rec-live-pill')!
  const drawBar = body.querySelector<HTMLElement>('#rec-draw-bar')!
  const displayRow = body.querySelector<HTMLElement>('#rec-display-row')!
  const displayLabelEl = body.querySelector<HTMLElement>('#rec-display-label')!
  const tabRow = body.querySelector<HTMLElement>('#rec-tab-row')!
  const tabSelect = body.querySelector<HTMLSelectElement>('#rec-tab-select')!
  const timelapseCard = body.querySelector<HTMLElement>('#rec-timelapse-card')!
  const lassoCard = body.querySelector<HTMLElement>('#rec-lasso-card')!
  const speedBadge = body.querySelector<HTMLElement>('#rec-speed-badge')!
  const customIntervalInput = body.querySelector<HTMLInputElement>('#rec-custom-interval')!
  const skipStaticChk = body.querySelector<HTMLInputElement>('#rec-skip-static')!
  const tlUseRegionChk = body.querySelector<HTMLInputElement>('#rec-tl-use-region')!
  const fpsLabel = body.querySelector<HTMLElement>('#rec-fps-label')!
  const audioRow = body.querySelector<HTMLElement>('#rec-audio-row')!
  const sysAudioChk = body.querySelector<HTMLInputElement>('#rec-sys-audio')!
  const micAudioChk = body.querySelector<HTMLInputElement>('#rec-mic-audio')!
  const startBtn = body.querySelector<HTMLButtonElement>('#rec-start-btn')!
  const startText = body.querySelector<HTMLElement>('#rec-start-text')!
  const activeBar = body.querySelector<HTMLElement>('#rec-active-bar')!
  const pauseBtn = body.querySelector<HTMLButtonElement>('#rec-pause-btn')!
  const stopBtn = body.querySelector<HTMLButtonElement>('#rec-stop-btn')!
  const noticeEl = body.querySelector<HTMLElement>('#rec-notice')!
  const resultCard = body.querySelector<HTMLElement>('#rec-result-card')!
  const resultMeta = body.querySelector<HTMLElement>('#rec-result-meta')!
  const resultVideo = body.querySelector<HTMLVideoElement>('#rec-result-video')!
  const gifBtn = body.querySelector<HTMLButtonElement>('#rec-gif-btn')!
  const gifText = body.querySelector<HTMLElement>('#rec-gif-text')!

  let lastArtifactUrl = ''

  // Computes the fitted image box inside the preview canvas (preserving aspect ratio)
  const getFitRect = (cw: number, ch: number, sw: number, sh: number): Rect2D => {
    if (sw <= 0 || sh <= 0) return { x: 0, y: 0, width: cw, height: ch }
    const scale = Math.min(cw / sw, ch / sh)
    const w = sw * scale
    const h = sh * scale
    return { x: (cw - w) / 2, y: (ch - h) / 2, width: w, height: h }
  }

  const getActiveMediaSize = (snap: RecorderSnapshot): { w: number; h: number } => {
    if (snap.config.sourceKind === 'display' && snap.hasDisplayStream) {
      const v = sharedScreenRecorder.getPreviewVideoElement()
      return { w: v.videoWidth || snap.displayDims.width, h: v.videoHeight || snap.displayDims.height }
    }
    const img = sharedScreenRecorder.getCachedTabPreviewImage()
    if (img && img.naturalWidth > 0) {
      return { w: img.naturalWidth, h: img.naturalHeight }
    }
    return { w: snap.displayDims.width, h: snap.displayDims.height }
  }

  const renderPreviewFrame = () => {
    if (isDisposed?.()) return
    const snap = sharedScreenRecorder.getSnapshot()
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const cssW = canvas.clientWidth || 368
    const cssH = canvas.clientHeight || 208
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr)
      canvas.height = Math.round(cssH * dpr)
    }
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    pctx.fillStyle = '#0d111a'
    pctx.fillRect(0, 0, cssW, cssH)

    let drawnFit: Rect2D | null = null
    if (snap.config.sourceKind === 'display' && snap.hasDisplayStream) {
      const v = sharedScreenRecorder.getPreviewVideoElement()
      if (v.readyState >= 2 && v.videoWidth > 0) {
        drawnFit = getFitRect(cssW, cssH, v.videoWidth, v.videoHeight)
        pctx.drawImage(v, drawnFit.x, drawnFit.y, drawnFit.width, drawnFit.height)
      }
    } else if (snap.config.sourceKind === 'tabDirect') {
      const img = sharedScreenRecorder.getCachedTabPreviewImage()
      if (img && img.naturalWidth > 0) {
        drawnFit = getFitRect(cssW, cssH, img.naturalWidth, img.naturalHeight)
        pctx.drawImage(img, drawnFit.x, drawnFit.y, drawnFit.width, drawnFit.height)
      }
    }

    const showRegionOverlay =
      drawnFit &&
      (snap.config.mode === 'region' || (snap.config.mode === 'timelapse' && snap.config.useRegion))

    if (showRegionOverlay && drawnFit) {
      const accent = snap.config.mode === 'timelapse' ? '#f59e0b' : '#ef4444'
      const drawOverlayPoly = (pts: Point2D[], closed: boolean) => {
        if (pts.length < 2) return
        pctx.save()
        pctx.fillStyle = 'rgba(8, 12, 22, 0.5)'
        pctx.fillRect(drawnFit!.x, drawnFit!.y, drawnFit!.width, drawnFit!.height)
        if (closed && pts.length >= 3) {
          pctx.globalCompositeOperation = 'destination-out'
          pctx.beginPath()
          pctx.moveTo(pts[0].x, pts[0].y)
          for (let i = 1; i < pts.length; i++) pctx.lineTo(pts[i].x, pts[i].y)
          pctx.closePath()
          pctx.fill()
          // Re-draw clipped video inside cutout so preview stays bright
          pctx.globalCompositeOperation = 'destination-over'
          const src =
            snap.config.sourceKind === 'display'
              ? sharedScreenRecorder.getPreviewVideoElement()
              : sharedScreenRecorder.getCachedTabPreviewImage()
          if (src) pctx.drawImage(src, drawnFit!.x, drawnFit!.y, drawnFit!.width, drawnFit!.height)
        }
        pctx.restore()

        pctx.save()
        pctx.strokeStyle = accent
        pctx.lineWidth = 2
        pctx.lineJoin = 'round'
        pctx.lineCap = 'round'
        pctx.beginPath()
        pctx.moveTo(pts[0].x, pts[0].y)
        for (let i = 1; i < pts.length; i++) pctx.lineTo(pts[i].x, pts[i].y)
        if (closed) pctx.closePath()
        pctx.stroke()
        pctx.restore()
      }

      if (drawing && drawTool === 'lasso' && draftLasso.length >= 2) {
        drawOverlayPoly(draftLasso, false)
      } else if (drawing && drawTool === 'rect' && draftRect) {
        pctx.save()
        pctx.strokeStyle = accent
        pctx.lineWidth = 2
        pctx.setLineDash([5, 3])
        pctx.strokeRect(draftRect.x, draftRect.y, draftRect.width, draftRect.height)
        pctx.restore()
      } else if (snap.region) {
        const sx = snap.region.vw > 0 ? drawnFit.width / snap.region.vw : 1
        const sy = snap.region.vh > 0 ? drawnFit.height / snap.region.vh : 1
        if (snap.region.polygon && snap.region.polygon.length >= 3) {
          const pts = snap.region.polygon.map((p) => ({
            x: drawnFit!.x + p.x * sx,
            y: drawnFit!.y + p.y * sy,
          }))
          drawOverlayPoly(pts, true)
        } else {
          const rx = drawnFit.x + snap.region.rect.x * sx
          const ry = drawnFit.y + snap.region.rect.y * sy
          const rw = snap.region.rect.width * sx
          const rh = snap.region.rect.height * sy
          pctx.save()
          pctx.fillStyle = 'rgba(8, 12, 22, 0.48)'
          pctx.fillRect(drawnFit.x, drawnFit.y, drawnFit.width, drawnFit.height)
          pctx.restore()
          const src =
            snap.config.sourceKind === 'display'
              ? sharedScreenRecorder.getPreviewVideoElement()
              : sharedScreenRecorder.getCachedTabPreviewImage()
          if (src) {
            pctx.save()
            pctx.beginPath()
            pctx.rect(rx, ry, rw, rh)
            pctx.clip()
            pctx.drawImage(src, drawnFit.x, drawnFit.y, drawnFit.width, drawnFit.height)
            pctx.restore()
          }
          pctx.save()
          pctx.strokeStyle = accent
          pctx.lineWidth = 2
          pctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1)
          pctx.restore()
        }
      }
    }

    previewRaf = requestAnimationFrame(renderPreviewFrame)
  }

  // Interactive Rect / Freehand Lasso drawing directly on preview canvas!
  const pointerToCanvas = (e: PointerEvent): Point2D => {
    const r = canvas.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
      y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const snap = sharedScreenRecorder.getSnapshot()
    if (snap.state !== 'idle') return
    const canDraw =
      snap.config.mode === 'region' || (snap.config.mode === 'timelapse' && snap.config.useRegion)
    if (!canDraw) return
    const media = getActiveMediaSize(snap)
    if (media.w < 2 || media.h < 2) return

    const pt = pointerToCanvas(e)
    drawing = true
    dragStart = pt
    draftRect = { x: pt.x, y: pt.y, width: 0, height: 0 }
    draftLasso = [pt]
    canvas.setPointerCapture(e.pointerId)
  })

  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return
    const pt = pointerToCanvas(e)
    if (drawTool === 'lasso') {
      const last = draftLasso[draftLasso.length - 1]
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
        draftLasso.push(pt)
      }
    } else {
      draftRect = {
        x: Math.min(dragStart.x, pt.x),
        y: Math.min(dragStart.y, pt.y),
        width: Math.abs(pt.x - dragStart.x),
        height: Math.abs(pt.y - dragStart.y),
      }
    }
  })

  canvas.addEventListener('pointerup', (e) => {
    if (!drawing) return
    drawing = false
    try {
      canvas.releasePointerCapture(e.pointerId)
    } catch {
      // Ignore
    }
    const snap = sharedScreenRecorder.getSnapshot()
    const media = getActiveMediaSize(snap)
    const cssW = canvas.clientWidth || 368
    const cssH = canvas.clientHeight || 208
    const fit = getFitRect(cssW, cssH, media.w, media.h)
    if (fit.width < 4 || fit.height < 4) return

    const toMediaPt = (p: Point2D): Point2D => ({
      x: Math.max(0, Math.min(media.w, ((p.x - fit.x) / fit.width) * media.w)),
      y: Math.max(0, Math.min(media.h, ((p.y - fit.y) / fit.height) * media.h)),
    })

    if (drawTool === 'lasso') {
      const mapped = draftLasso.map(toMediaPt)
      const simplified = simplifyClosedPolygon(mapped, 2.0, 180)
      const bounds = computePolygonBounds(simplified, media.w, media.h)
      if (simplified.length >= 3 && bounds.width >= 10 && bounds.height >= 10 && computePolygonArea(simplified) >= 80) {
        sharedScreenRecorder.setRegion({
          shape: 'lasso',
          rect: bounds,
          polygon: simplified,
          vw: media.w,
          vh: media.h,
        })
      }
    } else if (draftRect && draftRect.width >= 8 && draftRect.height >= 8) {
      const p1 = toMediaPt({ x: draftRect.x, y: draftRect.y })
      const p2 = toMediaPt({ x: draftRect.x + draftRect.width, y: draftRect.y + draftRect.height })
      const rw = Math.max(0, p2.x - p1.x)
      const rh = Math.max(0, p2.y - p1.y)
      if (rw >= 10 && rh >= 10) {
        sharedScreenRecorder.setRegion({
          shape: 'rect',
          rect: { x: p1.x, y: p1.y, width: rw, height: rh },
          vw: media.w,
          vh: media.h,
        })
      }
    }
    draftRect = null
    draftLasso = []
  })

  // Event wiring
  body.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sharedScreenRecorder.setConfig({ mode: btn.dataset.mode as RecordMode })
    })
  })

  body.querySelector<HTMLDetailsElement>('#rec-params-details')?.addEventListener('toggle', (e) => {
    try {
      window.localStorage.setItem(PARAMS_OPEN_KEY, (e.target as HTMLDetailsElement).open ? '1' : '0')
    } catch {
      // Ignore storage failures
    }
  })

  body.querySelectorAll<HTMLButtonElement>('[data-draw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      drawTool = btn.dataset.draw as DrawTool
      try {
        window.localStorage.setItem(DRAW_TOOL_KEY, drawTool)
      } catch {
        // Ignore storage failures
      }
      syncUi(sharedScreenRecorder.getSnapshot())
    })
  })

  body.querySelector('#rec-page-pick-inline')?.addEventListener('click', () => {
    const snap = sharedScreenRecorder.getSnapshot()
    void mdrBridge.record.pickArea(snap.config.mode === 'timelapse' ? 'timelapse' : 'record')
  })

  body.querySelector('#rec-clear-region')?.addEventListener('click', () => {
    sharedScreenRecorder.setRegion(null)
  })

  body.querySelectorAll<HTMLButtonElement>('[data-src]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const src = btn.dataset.src as 'display' | 'tabDirect'
      sharedScreenRecorder.setConfig({ sourceKind: src })
      if (src === 'tabDirect') {
        await sharedScreenRecorder.refreshTabs()
        await sharedScreenRecorder.refreshTabSnapshot()
      }
    })
  })

  body.querySelector('#rec-pick-stream-btn')?.addEventListener('click', () => {
    void sharedScreenRecorder.selectDisplayStream()
  })
  body.querySelector('#rec-change-stream')?.addEventListener('click', () => {
    void sharedScreenRecorder.selectDisplayStream()
  })
  body.querySelector('#rec-use-tab-btn')?.addEventListener('click', async () => {
    sharedScreenRecorder.setConfig({ sourceKind: 'tabDirect' })
    await sharedScreenRecorder.refreshTabs()
    await sharedScreenRecorder.refreshTabSnapshot()
  })
  tabSelect.addEventListener('change', () => {
    const tabId = Number(tabSelect.value) || 0
    sharedScreenRecorder.setConfig({ targetTabId: tabId })
    void sharedScreenRecorder.refreshTabSnapshot(tabId)
  })
  body.querySelector('#rec-tab-refresh')?.addEventListener('click', async () => {
    await sharedScreenRecorder.refreshTabs()
    await sharedScreenRecorder.refreshTabSnapshot()
  })

  body.querySelectorAll<HTMLButtonElement>('[data-interval]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ms = Number(btn.dataset.interval)
      if (ms >= 50) sharedScreenRecorder.setConfig({ intervalMs: ms })
    })
  })
  customIntervalInput.addEventListener('change', () => {
    const sec = Number(customIntervalInput.value)
    if (Number.isFinite(sec) && sec >= 0.1 && sec <= 3600) {
      sharedScreenRecorder.setConfig({ intervalMs: Math.round(sec * 1000) })
    }
  })
  skipStaticChk.addEventListener('change', () => {
    sharedScreenRecorder.setConfig({ skipStatic: skipStaticChk.checked })
  })
  tlUseRegionChk.addEventListener('change', () => {
    sharedScreenRecorder.setConfig({ useRegion: tlUseRegionChk.checked })
  })

  body.querySelectorAll<HTMLButtonElement>('[data-backdrop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sharedScreenRecorder.setConfig({ lassoBackdrop: btn.dataset.backdrop as LassoBackdrop })
    })
  })
  body.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sharedScreenRecorder.setConfig({ format: btn.dataset.fmt as RecordFormat })
    })
  })
  body.querySelectorAll<HTMLButtonElement>('[data-fps]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sharedScreenRecorder.setConfig({ fps: Number(btn.dataset.fps) as 24 | 30 | 60 })
    })
  })
  body.querySelectorAll<HTMLButtonElement>('[data-qual]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sharedScreenRecorder.setConfig({ quality: btn.dataset.qual as RecordQuality })
    })
  })
  sysAudioChk.addEventListener('change', () => {
    sharedScreenRecorder.setConfig({ captureSystemAudio: sysAudioChk.checked })
  })
  micAudioChk.addEventListener('change', () => {
    sharedScreenRecorder.setConfig({ captureMic: micAudioChk.checked })
  })

  startBtn.addEventListener('click', () => {
    void sharedScreenRecorder.start()
  })
  pauseBtn.addEventListener('click', () => {
    sharedScreenRecorder.togglePause()
  })
  stopBtn.addEventListener('click', () => {
    void sharedScreenRecorder.stop()
  })
  body.querySelector('#rec-download-btn')?.addEventListener('click', () => {
    sharedScreenRecorder.downloadArtifact()
  })
  gifBtn.addEventListener('click', () => {
    void sharedScreenRecorder.exportGif(640, 12)
  })

  const syncUi = (snap: RecorderSnapshot) => {
    if (isDisposed?.()) return
    const locked = snap.state !== 'idle'
    const isRegionActive =
      snap.config.mode === 'region' || (snap.config.mode === 'timelapse' && snap.config.useRegion)

    // Mode tabs
    body.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === snap.config.mode)
      b.disabled = locked
    })

    // Preview empty overlay
    const hasVisual =
      (snap.config.sourceKind === 'display' && snap.hasDisplayStream) ||
      (snap.config.sourceKind === 'tabDirect' && !!sharedScreenRecorder.getCachedTabPreviewImage())
    stageEmpty.hidden = hasVisual
    canvas.style.cursor = !locked && isRegionActive && hasVisual ? 'crosshair' : 'default'

    // Live recording overlay badge
    if (snap.state === 'recording' || snap.state === 'paused') {
      livePill.hidden = false
      const clock = formatClock(snap.elapsedSec)
      if (snap.config.mode === 'timelapse') {
        livePill.textContent = `${snap.state === 'paused' ? '❚❚' : '●'} ${clock}  ${snap.capturedFrames}${L('帧', 'f')} (${snap.outputDurationSec.toFixed(1)}s)`
      } else {
        livePill.textContent = `${snap.state === 'paused' ? '❚❚' : '●'} ${clock}`
      }
    } else if (snap.state === 'finalizing') {
      livePill.hidden = false
      livePill.textContent = L('保存中…', 'Saving…')
    } else {
      livePill.hidden = true
    }

    // Region drawing toolbar
    drawBar.hidden = !isRegionActive || locked
    body.querySelectorAll<HTMLButtonElement>('[data-draw]').forEach((b) => {
      b.classList.toggle('active', b.dataset.draw === drawTool)
    })

    // Source selector
    body.querySelectorAll<HTMLButtonElement>('[data-src]').forEach((b) => {
      b.classList.toggle('active', b.dataset.src === snap.config.sourceKind)
      b.disabled = locked
    })
    displayRow.hidden = snap.config.sourceKind !== 'display'
    tabRow.hidden = snap.config.sourceKind !== 'tabDirect'
    displayLabelEl.textContent = snap.hasDisplayStream
      ? snap.displayLabel
      : L('未选择画面', 'No source selected')
    const changeBtn = body.querySelector<HTMLButtonElement>('#rec-change-stream')
    if (changeBtn) changeBtn.disabled = locked

    // Sync tabs dropdown only if options changed
    const tabSig = snap.tabs.map((t) => `${t.tabId}:${t.title}`).join('|')
    if (tabSelect.dataset.sig !== tabSig) {
      tabSelect.dataset.sig = tabSig
      tabSelect.innerHTML =
        snap.tabs.length > 0
          ? snap.tabs
              .map(
                (t) =>
                  `<option value="${t.tabId}">${esc((t.active ? '★ ' : '') + (t.title || t.url || `Tab ${t.tabId}`))}</option>`,
              )
              .join('')
          : `<option value="0">${L('当前活动标签页', 'Active Tab')}</option>`
    }
    if (snap.config.targetTabId > 0) {
      tabSelect.value = String(snap.config.targetTabId)
    }
    tabSelect.disabled = locked

    // Timelapse card
    timelapseCard.hidden = snap.config.mode !== 'timelapse'
    const speedup = computeTimelapseSpeedup(snap.config.intervalMs, snap.config.fps)
    speedBadge.textContent = `${speedup}× ${L('倍速', 'speed')}`
    body.querySelectorAll<HTMLButtonElement>('[data-interval]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.interval) === snap.config.intervalMs)
      b.disabled = locked
    })
    if (document.activeElement !== customIntervalInput) {
      customIntervalInput.value = String(Math.round((snap.config.intervalMs / 1000) * 10) / 10)
    }
    customIntervalInput.disabled = locked
    skipStaticChk.checked = snap.config.skipStatic
    skipStaticChk.disabled = locked
    tlUseRegionChk.checked = snap.config.useRegion
    tlUseRegionChk.disabled = locked

    // Lasso outside fill card (visible whenever lasso tool or lasso region is selected)
    lassoCard.hidden = !(isRegionActive && (drawTool === 'lasso' || snap.region?.shape === 'lasso'))
    body.querySelectorAll<HTMLButtonElement>('[data-backdrop]').forEach((b) => {
      b.classList.toggle('active', b.dataset.backdrop === snap.config.lassoBackdrop)
      b.disabled = locked
    })

    // Encoding params
    fpsLabel.textContent =
      snap.config.mode === 'timelapse' ? L('输出播放帧率', 'Output FPS') : L('帧率', 'FPS')
    body.querySelectorAll<HTMLButtonElement>('[data-fmt]').forEach((b) => {
      b.classList.toggle('active', b.dataset.fmt === snap.config.format)
      b.disabled = locked
    })
    body.querySelectorAll<HTMLButtonElement>('[data-fps]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.fps) === snap.config.fps)
      b.disabled = locked
    })
    body.querySelectorAll<HTMLButtonElement>('[data-qual]').forEach((b) => {
      b.classList.toggle('active', b.dataset.qual === snap.config.quality)
      b.disabled = locked
    })
    audioRow.style.display = snap.config.mode === 'timelapse' ? 'none' : 'flex'
    sysAudioChk.checked = snap.config.captureSystemAudio
    sysAudioChk.disabled = locked || snap.config.sourceKind !== 'display'
    micAudioChk.checked = snap.config.captureMic
    micAudioChk.disabled = locked

    // Start / Pause / Stop buttons
    startBtn.hidden = locked
    activeBar.hidden = !locked
    startBtn.dataset.mode = snap.config.mode
    startText.textContent = L('开始录制', 'Start Recording')
    pauseBtn.textContent = snap.state === 'paused' ? L('继续', 'Resume') : L('暂停', 'Pause')
    pauseBtn.disabled = snap.state === 'finalizing'
    stopBtn.disabled = snap.state === 'finalizing'

    // Status / error notice
    if (snap.lastError) {
      noticeEl.hidden = false
      noticeEl.className = 'sp-rec-notice is-error'
      noticeEl.textContent = snap.lastError
    } else if (snap.statusNote) {
      noticeEl.hidden = false
      noticeEl.className = 'sp-rec-notice'
      noticeEl.textContent = snap.statusNote
    } else {
      noticeEl.hidden = true
    }

    // Post-record preview card
    if (snap.artifact) {
      resultCard.hidden = false
      const a = snap.artifact
      const parts = [
        `${a.durationSec.toFixed(1)}s`,
        formatBytes(a.blob.size),
      ]
      if (a.mode === 'timelapse') {
        parts.push(`${a.speedup}×`)
      }
      resultMeta.textContent = parts.join('  ')
      if (lastArtifactUrl !== a.objectUrl) {
        lastArtifactUrl = a.objectUrl
        resultVideo.src = a.objectUrl
      }
      gifBtn.disabled = snap.gifBusy
      gifText.textContent = snap.gifBusy
        ? `${L('生成 GIF', 'GIF')} ${snap.gifProgress}%`
        : L('导出 GIF', 'Export GIF')
    } else {
      resultCard.hidden = true
    }
  }

  const unsub = sharedScreenRecorder.subscribe(syncUi)
  previewRaf = requestAnimationFrame(renderPreviewFrame)

  onCleanup(() => {
    unsub()
    if (previewRaf) cancelAnimationFrame(previewRaf)
  })
}
