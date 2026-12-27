/**
 * Zero-FFmpeg Chromium-Native 3-Mode Screen Recorder Engine:
 *  - Mode 1 ('normal')    : Full-frame screen / window / tab recording (30/60fps, optional system + mic audio)
 *  - Mode 2 ('region')    : Custom Rectangle OR Freehand Closed Lasso polygon masked recording
 *                           (supports dark / black / white / frosted-blur outside fill)
 *  - Mode 3 ('timelapse') : True interval frame-sampling recording (0.1s..60s/frame -> smooth 24/30/60fps),
 *                           combinable with Rect/Lasso crop, Skip Static Frames, and zero-popup Direct Tab Grab!
 *
 * Encodes hardware-accelerated H.264 MP4 (mp4-muxer) or VP9/VP8 WebM (webm-muxer) via WebCodecs
 * VideoEncoder + AudioEncoder (with automatic MediaRecorder fallback), and exports optimized GIFs via gifenc.
 */

import { ArrayBufferTarget as Mp4Target, Muxer as Mp4Muxer } from 'mp4-muxer'
import { ArrayBufferTarget as WebmTarget, Muxer as WebmMuxer } from 'webm-muxer'
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import { mdrBridge, type RecordPendingRegion, type RecordTabInfo } from '@shared/mdr-bridge'
import {
  alignEvenDim,
  buildClosedPath2D,
  scaleRegionToTarget,
  type Point2D,
  type Rect2D,
  type RegionShape,
} from '@shared/region-math'

declare class MediaStreamTrackProcessor<T = AudioData> {
  constructor(init: { track: MediaStreamTrack })
  readonly readable: ReadableStream<T>
}

export type RecordMode = 'normal' | 'region' | 'timelapse'
export type RecordFormat = 'mp4' | 'webm'
export type RecordSourceKind = 'display' | 'tabDirect'
export type LassoBackdrop = 'slate' | 'black' | 'white' | 'blur'
export type RecordQuality = 'standard' | 'high' | 'ultra'

export interface ActiveRegionSpec {
  shape: RegionShape
  rect: Rect2D
  polygon?: Point2D[]
  vw: number
  vh: number
  sourceTabId?: number
  sourceTitle?: string
}

export interface RecorderConfig {
  mode: RecordMode
  sourceKind: RecordSourceKind
  targetTabId: number
  format: RecordFormat
  fps: 24 | 30 | 60
  quality: RecordQuality
  captureSystemAudio: boolean
  captureMic: boolean
  /** Applies custom rect/lasso crop (always true in 'region'; optional in 'timelapse'). */
  useRegion: boolean
  lassoBackdrop: LassoBackdrop
  /** Timelapse capture interval in milliseconds (e.g. 500, 1000, 5000, 10000). */
  intervalMs: number
  /** Timelapse static frame skip toggle. */
  skipStatic: boolean
}

export interface RecordedArtifact {
  blob: Blob
  objectUrl: string
  format: RecordFormat
  width: number
  height: number
  frames: number
  skippedFrames: number
  durationSec: number
  realElapsedSec: number
  speedup: number
  mode: RecordMode
  savedPath?: string
  savedFilename?: string
}

export interface RecorderSnapshot {
  state: 'idle' | 'recording' | 'paused' | 'finalizing'
  config: RecorderConfig
  region: ActiveRegionSpec | null
  hasDisplayStream: boolean
  displayLabel: string
  displayDims: { width: number; height: number }
  elapsedSec: number
  capturedFrames: number
  skippedFrames: number
  outputDurationSec: number
  lastError: string | null
  artifact: RecordedArtifact | null
  gifBusy: boolean
  gifProgress: number
  tabs: RecordTabInfo[]
  statusNote: string
}

type Listener = (snap: RecorderSnapshot) => void

interface ProbedVideoCodec {
  webCodecs: string
  mp4Codec: 'avc' | 'vp9'
  webmCodec: 'V_VP9' | 'V_VP8'
  hardwareAcceleration: HardwareAcceleration
}

const QUALITY_BITRATE: Record<RecordQuality, number> = {
  standard: 4_000_000,
  high: 8_000_000,
  ultra: 14_000_000,
}

const RECORDER_CONFIG_KEY = 'mdr.recorder.config'
const RECORDER_REGION_KEY = 'mdr.recorder.region'

function loadPersistedRegion(): ActiveRegionSpec | null {
  try {
    const raw = window.sessionStorage.getItem(RECORDER_REGION_KEY)
    const parsed = raw ? (JSON.parse(raw) as ActiveRegionSpec | null) : null
    if (
      parsed &&
      (parsed.shape === 'rect' || parsed.shape === 'lasso') &&
      parsed.rect &&
      typeof parsed.rect.width === 'number' &&
      parsed.rect.width >= 10 &&
      typeof parsed.rect.height === 'number' &&
      parsed.rect.height >= 10
    ) {
      return parsed
    }
  } catch {
    // Ignore storage failures
  }
  return null
}

function savePersistedRegion(region: ActiveRegionSpec | null): void {
  try {
    if (region) window.sessionStorage.setItem(RECORDER_REGION_KEY, JSON.stringify(region))
    else window.sessionStorage.removeItem(RECORDER_REGION_KEY)
  } catch {
    // Ignore storage failures
  }
}

function loadPersistedRecorderConfig(defaults: RecorderConfig): RecorderConfig {
  try {
    const raw = window.localStorage.getItem(RECORDER_CONFIG_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<RecorderConfig> | null) : null
    if (!parsed || typeof parsed !== 'object') return { ...defaults }
    const mode: RecordMode =
      parsed.mode === 'normal' || parsed.mode === 'region' || parsed.mode === 'timelapse'
        ? parsed.mode
        : defaults.mode
    const sourceKind: RecordSourceKind =
      parsed.sourceKind === 'display' || parsed.sourceKind === 'tabDirect'
        ? parsed.sourceKind
        : defaults.sourceKind
    const format: RecordFormat = parsed.format === 'mp4' || parsed.format === 'webm' ? parsed.format : defaults.format
    const fps: 24 | 30 | 60 = parsed.fps === 24 || parsed.fps === 30 || parsed.fps === 60 ? parsed.fps : defaults.fps
    const quality: RecordQuality =
      parsed.quality === 'standard' || parsed.quality === 'high' || parsed.quality === 'ultra'
        ? parsed.quality
        : defaults.quality
    const lassoBackdrop: LassoBackdrop =
      parsed.lassoBackdrop === 'slate' ||
      parsed.lassoBackdrop === 'black' ||
      parsed.lassoBackdrop === 'white' ||
      parsed.lassoBackdrop === 'blur'
        ? parsed.lassoBackdrop
        : defaults.lassoBackdrop
    const intervalMs =
      typeof parsed.intervalMs === 'number' && Number.isFinite(parsed.intervalMs) && parsed.intervalMs >= 50
        ? Math.min(3_600_000, Math.round(parsed.intervalMs))
        : defaults.intervalMs
    return {
      ...defaults,
      mode,
      sourceKind,
      format,
      fps,
      quality,
      captureSystemAudio:
        typeof parsed.captureSystemAudio === 'boolean' ? parsed.captureSystemAudio : defaults.captureSystemAudio,
      captureMic: typeof parsed.captureMic === 'boolean' ? parsed.captureMic : defaults.captureMic,
      useRegion: mode === 'region' ? true : mode === 'normal' ? false : Boolean(parsed.useRegion),
      lassoBackdrop,
      intervalMs,
      skipStatic: typeof parsed.skipStatic === 'boolean' ? parsed.skipStatic : defaults.skipStatic,
    }
  } catch {
    return { ...defaults }
  }
}

function savePersistedRecorderConfig(cfg: RecorderConfig): void {
  try {
    const { targetTabId: _ephemeral, ...rest } = cfg
    window.localStorage.setItem(RECORDER_CONFIG_KEY, JSON.stringify(rest))
  } catch {
    // Ignore storage failures
  }
}

function selectH264Candidates(width: number, height: number): string[] {
  const pixels = width * height
  if (pixels > 2_097_152) {
    // >1080p (up to 4K): Level 5.1 / 5.2
    return ['avc1.640033', 'avc1.640034', 'avc1.4d0033', 'avc1.420033']
  }
  // <=1080p: High 4.0/4.2 -> Main 4.2 -> Baseline 3.1/4.0
  return ['avc1.640028', 'avc1.64002a', 'avc1.4d002a', 'avc1.420028', 'avc1.42001f']
}

async function probeVideoCodec(
  format: RecordFormat,
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<ProbedVideoCodec | null> {
  if (typeof VideoEncoder === 'undefined') return null
  const accelList: HardwareAcceleration[] = ['prefer-hardware', 'prefer-software']

  if (format === 'mp4') {
    const h264List = selectH264Candidates(width, height)
    for (const hardwareAcceleration of accelList) {
      for (const codec of h264List) {
        try {
          const support = await VideoEncoder.isConfigSupported({
            codec,
            width,
            height,
            bitrate,
            framerate: fps,
            hardwareAcceleration,
            avc: { format: 'avc' },
          })
          if (support.supported) {
            return {
              webCodecs: codec,
              mp4Codec: 'avc',
              webmCodec: 'V_VP9',
              hardwareAcceleration,
            }
          }
        } catch {
          // Try next codec
        }
      }
    }
  }

  // WebM or fallback
  const webmCandidates: [string, 'V_VP9' | 'V_VP8'][] = [
    ['vp09.00.10.08', 'V_VP9'],
    ['vp8', 'V_VP8'],
  ]
  for (const hardwareAcceleration of accelList) {
    for (const [codec, webmCodec] of webmCandidates) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          hardwareAcceleration,
        })
        if (support.supported) {
          return {
            webCodecs: codec,
            mp4Codec: 'vp9',
            webmCodec,
            hardwareAcceleration,
          }
        }
      } catch {
        // Try next
      }
    }
  }
  return null
}

/** Computes effective speedup factor for timelapse mode. */
export function computeTimelapseSpeedup(intervalMs: number, outputFps: number): number {
  const safeInterval = Math.max(50, intervalMs)
  return Math.max(1, Math.round(((safeInterval / 1000) * outputFps) * 10) / 10)
}

/** Downsampled 64x36 grayscale luminance MAD for fast static-frame skipping. */
class StaticFrameDetector {
  private readonly w = 64
  private readonly h = 36
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private prevLuma: Uint8Array | null = null

  constructor() {
    this.canvas = document.createElement('canvas')
    this.canvas.width = this.w
    this.canvas.height = this.h
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })
  }

  reset(): void {
    this.prevLuma = null
  }

  /** Returns true if frame changed enough (>= threshold out of 255) to keep. */
  hasChanged(source: CanvasImageSource, threshold = 2.1): boolean {
    if (!this.ctx) return true
    this.ctx.drawImage(source, 0, 0, this.w, this.h)
    const data = this.ctx.getImageData(0, 0, this.w, this.h).data
    const count = this.w * this.h
    const cur = new Uint8Array(count)
    for (let i = 0; i < count; i++) {
      const p = i * 4
      cur[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8
    }
    if (!this.prevLuma) {
      this.prevLuma = cur
      return true
    }
    let diffSum = 0
    for (let i = 0; i < count; i++) {
      diffSum += Math.abs(cur[i] - this.prevLuma[i])
    }
    const mad = diffSum / count
    if (mad >= threshold) {
      this.prevLuma = cur
      return true
    }
    return false
  }
}

export class MdrScreenRecorder {
  private listeners = new Set<Listener>()
  private state: RecorderSnapshot['state'] = 'idle'
  private config: RecorderConfig = {
    mode: 'normal',
    sourceKind: 'display',
    targetTabId: 0,
    format: 'mp4',
    fps: 30,
    quality: 'high',
    captureSystemAudio: true,
    captureMic: false,
    useRegion: false,
    lassoBackdrop: 'slate',
    intervalMs: 1000,
    skipStatic: false,
  }
  private region: ActiveRegionSpec | null = null
  private tabs: RecordTabInfo[] = []

  // Live capture media
  private displayStream: MediaStream | null = null
  private micStream: MediaStream | null = null
  private previewVideo: HTMLVideoElement
  private displayLabel = ''
  private displayDims = { width: 0, height: 0 }

  // Active encoding pipeline
  private audioCtx: AudioContext | null = null
  private audioReader: ReadableStreamDefaultReader<AudioData> | null = null
  private audioEncoder: AudioEncoder | null = null
  private videoEncoder: VideoEncoder | null = null
  private mp4Muxer: Mp4Muxer<Mp4Target> | null = null
  private mp4Target: Mp4Target | null = null
  private webmMuxer: WebmMuxer<WebmTarget> | null = null
  private webmTarget: WebmTarget | null = null
  private activeFormat: RecordFormat = 'mp4'
  private mediaRecorder: MediaRecorder | null = null
  private mrChunks: Blob[] = []

  // Compositing canvas for region/lasso/timelapse
  private workCanvas: HTMLCanvasElement
  private workCtx: CanvasRenderingContext2D | null
  private blurCanvas: HTMLCanvasElement
  private blurCtx: CanvasRenderingContext2D | null
  private staticDetector = new StaticFrameDetector()
  private encodeWidth = 0
  private encodeHeight = 0

  // Timers & counters
  private loopTimer = 0
  private statusTimer = 0
  private rafHandle = 0
  private grabbingFrame = false
  private startedAtMs = 0
  private pausedAccumMs = 0
  private pauseStartedMs = 0
  private elapsedSec = 0
  private capturedFrames = 0
  private skippedFrames = 0
  private outputDurationSec = 0
  private lastError: string | null = null
  private statusNote = ''
  private artifact: RecordedArtifact | null = null
  private gifBusy = false
  private gifProgress = 0
  private cachedTabPreviewImg: HTMLImageElement | null = null

  constructor() {
    this.config = loadPersistedRecorderConfig(this.config)
    this.region = loadPersistedRegion()
    this.previewVideo = document.createElement('video')
    this.previewVideo.muted = true
    this.previewVideo.playsInline = true
    this.previewVideo.autoplay = true

    this.workCanvas = document.createElement('canvas')
    this.workCtx = this.workCanvas.getContext('2d', { alpha: false })
    this.blurCanvas = document.createElement('canvas')
    this.blurCtx = this.blurCanvas.getContext('2d')
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    fn(this.getSnapshot())
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const fn of this.listeners) {
      try {
        fn(snap)
      } catch {
        // Ignore subscriber error
      }
    }
  }

  getSnapshot(): RecorderSnapshot {
    return {
      state: this.state,
      config: { ...this.config },
      region: this.region
        ? {
            ...this.region,
            rect: { ...this.region.rect },
            polygon: this.region.polygon?.map((p) => ({ ...p })),
          }
        : null,
      hasDisplayStream: this.hasActiveDisplayTrack(),
      displayLabel: this.displayLabel,
      displayDims: { ...this.displayDims },
      elapsedSec: this.elapsedSec,
      capturedFrames: this.capturedFrames,
      skippedFrames: this.skippedFrames,
      outputDurationSec: this.outputDurationSec,
      lastError: this.lastError,
      artifact: this.artifact,
      gifBusy: this.gifBusy,
      gifProgress: this.gifProgress,
      tabs: this.tabs,
      statusNote: this.statusNote,
    }
  }

  getPreviewVideoElement(): HTMLVideoElement {
    return this.previewVideo
  }

  getCachedTabPreviewImage(): HTMLImageElement | null {
    return this.cachedTabPreviewImg
  }

  hasActiveDisplayTrack(): boolean {
    const track = this.displayStream?.getVideoTracks()[0]
    return !!track && track.readyState === 'live'
  }

  setConfig(patch: Partial<RecorderConfig>): void {
    if (this.state !== 'idle') return
    this.config = { ...this.config, ...patch }
    if (patch.mode === 'region') {
      this.config.useRegion = true
    } else if (patch.mode === 'normal') {
      this.config.useRegion = false
    }
    savePersistedRecorderConfig(this.config)
    this.lastError = null
    this.emit()
  }

  setRegion(region: ActiveRegionSpec | null): void {
    this.region = region
    savePersistedRegion(region)
    if (region) {
      this.config.useRegion = true
      if (this.config.mode === 'normal') {
        this.config.mode = 'region'
      }
      savePersistedRecorderConfig(this.config)
    }
    this.emit()
  }

  async refreshTabs(): Promise<RecordTabInfo[]> {
    try {
      const list = await mdrBridge.record.listTabs()
      this.tabs = Array.isArray(list) ? list : []
      if (!this.config.targetTabId || !this.tabs.some((t) => t.tabId === this.config.targetTabId)) {
        const active = this.tabs.find((t) => t.active) ?? this.tabs[0]
        if (active) this.config.targetTabId = active.tabId
      }
    } catch {
      this.tabs = []
    }
    this.emit()
    return this.tabs
  }

  async refreshTabSnapshot(tabId?: number): Promise<HTMLImageElement | null> {
    const id = tabId ?? this.config.targetTabId
    try {
      const frame = await mdrBridge.record.grabTabFrame({
        tabId: id,
        format: 'jpeg',
        quality: 82,
      })
      if (!frame.ok || !frame.dataUrl) return null
      const img = await this.decodeImage(frame.dataUrl)
      this.cachedTabPreviewImg = img
      this.displayDims = { width: frame.width || img.naturalWidth, height: frame.height || img.naturalHeight }
      this.emit()
      return img
    } catch {
      return null
    }
  }

  async applyPendingRegion(raw: RecordPendingRegion): Promise<void> {
    if (!raw?.rect || !(raw.rect.width >= 2 && raw.rect.height >= 2)) return
    const polygon: Point2D[] | undefined =
      Array.isArray(raw.polygon) && raw.polygon.length >= 3
        ? raw.polygon.map((pt) => ({ x: pt[0], y: pt[1] }))
        : undefined
    const mode: RecordMode = raw.mode === 'timelapse' ? 'timelapse' : 'region'
    this.config = {
      ...this.config,
      mode,
      useRegion: true,
      sourceKind: raw.tabId ? 'tabDirect' : this.config.sourceKind,
      targetTabId: raw.tabId ?? this.config.targetTabId,
    }
    this.region = {
      shape: polygon ? 'lasso' : raw.shape === 'element' ? 'element' : 'rect',
      rect: { ...raw.rect },
      polygon,
      vw: raw.vw || 1,
      vh: raw.vh || 1,
      sourceTabId: raw.tabId,
      sourceTitle: raw.sourceTitle,
    }
    this.lastError = null
    this.statusNote = polygon
      ? `已导入网页手绘封闭区域 (${Math.round(raw.rect.width)}×${Math.round(raw.rect.height)})`
      : `已导入网页框选区域 (${Math.round(raw.rect.width)}×${Math.round(raw.rect.height)})`
    await this.refreshTabs()
    if (raw.tabId) {
      await this.refreshTabSnapshot(raw.tabId)
    } else {
      this.emit()
    }
  }

  async selectDisplayStream(): Promise<boolean> {
    this.lastError = null
    try {
      const wantAudio = this.config.mode !== 'timelapse' && this.config.captureSystemAudio
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: this.config.fps, max: 60 },
        },
        audio: wantAudio,
        // Chromium display-media hints
        ...({
          selfBrowserSurface: 'exclude',
          systemAudio: wantAudio ? 'include' : 'exclude',
        } as Record<string, unknown>),
      } as DisplayMediaStreamOptions)

      this.stopDisplayStream()
      this.displayStream = stream
      const track = stream.getVideoTracks()[0]
      this.displayLabel = track?.label || '屏幕 / 窗口画面'
      this.previewVideo.srcObject = stream
      await this.previewVideo.play().catch(() => {})

      // Wait briefly for intrinsic video dimensions
      await this.waitForVideoDims(this.previewVideo)
      this.displayDims = {
        width: this.previewVideo.videoWidth || track?.getSettings().width || 1280,
        height: this.previewVideo.videoHeight || track?.getSettings().height || 720,
      }
      this.config.sourceKind = 'display'

      track?.addEventListener('ended', () => {
        if (this.state === 'recording' || this.state === 'paused') {
          void this.stop()
        } else {
          this.stopDisplayStream()
          this.emit()
        }
      })

      this.statusNote = `画面源已就绪 (${this.displayDims.width}×${this.displayDims.height})`
      this.emit()
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!/cancel|abort|permission denied/i.test(msg)) {
        this.lastError = `选择画面源失败：${msg}`
      }
      this.emit()
      return false
    }
  }

  stopDisplayStream(): void {
    if (this.displayStream) {
      for (const t of this.displayStream.getTracks()) {
        try {
          t.stop()
        } catch {
          // Ignore
        }
      }
      this.displayStream = null
    }
    this.previewVideo.srcObject = null
    this.displayLabel = ''
    if (this.config.sourceKind === 'display') {
      this.displayDims = { width: 0, height: 0 }
    }
  }

  private async waitForVideoDims(video: HTMLVideoElement): Promise<void> {
    if (video.videoWidth > 0 && video.videoHeight > 0) return
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      video.addEventListener('loadedmetadata', finish, { once: true })
      window.setTimeout(finish, 900)
    })
  }

  private decodeImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('decode failed'))
      img.src = dataUrl
    })
  }

  private clearArtifact(): void {
    if (this.artifact?.objectUrl) {
      URL.revokeObjectURL(this.artifact.objectUrl)
    }
    this.artifact = null
  }

  private pushTopbarStatus(): void {
    const active = this.state === 'recording' || this.state === 'paused'
    let badge = ''
    if (active) {
      if (this.config.mode === 'timelapse') {
        const spd = computeTimelapseSpeedup(this.config.intervalMs, this.config.fps)
        badge = `${spd}×`
      } else if (this.config.mode === 'region') {
        badge = this.region?.shape === 'lasso' ? '手绘' : '区域'
      }
    }
    void mdrBridge.record.setStatus({
      active,
      paused: this.state === 'paused',
      elapsedSec: Math.floor(this.elapsedSec),
      mode: this.config.mode,
      frames: this.capturedFrames,
      badge,
    })
  }

  async start(): Promise<boolean> {
    if (this.state !== 'idle') return false
    this.lastError = null
    this.statusNote = ''
    this.clearArtifact()

    // Ensure capture source is available
    if (this.config.sourceKind === 'display') {
      if (!this.hasActiveDisplayTrack()) {
        const picked = await this.selectDisplayStream()
        if (!picked) return false
      }
    } else {
      // Direct tab grab mode
      await this.refreshTabs()
      const probe = await this.refreshTabSnapshot(this.config.targetTabId)
      if (!probe) {
        this.lastError = '无法直采该标签页（请确保目标标签页在前台可见，或切换为「屏幕/窗口流」）'
        this.emit()
        return false
      }
    }

    if (this.config.mode === 'region' && !this.region) {
      this.lastError = '请先在预览画面或网页上框选矩形 / 手绘封闭区域'
      this.emit()
      return false
    }

    const srcW =
      this.config.sourceKind === 'display'
        ? this.previewVideo.videoWidth || this.displayDims.width || 1280
        : this.cachedTabPreviewImg?.naturalWidth || this.displayDims.width || 1280
    const srcH =
      this.config.sourceKind === 'display'
        ? this.previewVideo.videoHeight || this.displayDims.height || 720
        : this.cachedTabPreviewImg?.naturalHeight || this.displayDims.height || 720

    const useCrop = (this.config.mode === 'region' || this.config.useRegion) && !!this.region
    let outW = alignEvenDim(srcW)
    let outH = alignEvenDim(srcH)
    if (useCrop && this.region) {
      const scaled = scaleRegionToTarget(this.region, srcW, srcH, true)
      outW = scaled.rect.width
      outH = scaled.rect.height
    }

    this.encodeWidth = outW
    this.encodeHeight = outH
    this.workCanvas.width = outW
    this.workCanvas.height = outH
    this.blurCanvas.width = Math.max(2, Math.round(outW / 4))
    this.blurCanvas.height = Math.max(2, Math.round(outH / 4))
    this.staticDetector.reset()

    // Optional mic stream (non-timelapse only)
    let mixedAudioTrack: MediaStreamTrack | null = null
    if (this.config.mode !== 'timelapse') {
      mixedAudioTrack = await this.prepareAudioTrack()
    }

    // Fast path: Normal full-frame display recording with audio -> try WebCodecs or MediaRecorder
    const wantWebCodecs = true
    let initializedWebCodecs = false
    if (wantWebCodecs) {
      initializedWebCodecs = await this.initWebCodecsPipeline(outW, outH, mixedAudioTrack)
    }

    if (!initializedWebCodecs) {
      // Graceful fallback to native MediaRecorder (zero FFmpeg!)
      const fallbackOk = this.initMediaRecorderFallback(mixedAudioTrack)
      if (!fallbackOk) {
        this.cleanupAudio()
        this.lastError = '当前环境不支持视频编码器，请尝试切换 WebM 格式'
        this.emit()
        return false
      }
    }

    this.state = 'recording'
    this.startedAtMs = performance.now()
    this.pausedAccumMs = 0
    this.pauseStartedMs = 0
    this.elapsedSec = 0
    this.capturedFrames = 0
    this.skippedFrames = 0
    this.outputDurationSec = 0

    this.pushTopbarStatus()
    this.startCaptureLoop()
    this.statusTimer = window.setInterval(() => {
      if (this.state === 'recording') {
        this.elapsedSec = (performance.now() - this.startedAtMs - this.pausedAccumMs) / 1000
        this.pushTopbarStatus()
        this.emit()
      }
    }, 500)

    this.emit()
    return true
  }

  private async prepareAudioTrack(): Promise<MediaStreamTrack | null> {
    const sysTrack =
      this.config.sourceKind === 'display' && this.config.captureSystemAudio
        ? this.displayStream?.getAudioTracks()[0] ?? null
        : null
    let micTrack: MediaStreamTrack | null = null
    if (this.config.captureMic) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true })
        micTrack = this.micStream.getAudioTracks()[0] ?? null
      } catch {
        this.statusNote = '麦克风不可用，已继续录制画面'
      }
    }
    if (!sysTrack && !micTrack) return null
    if (sysTrack && !micTrack) return sysTrack
    if (micTrack && !sysTrack) return micTrack

    // Mix system audio + mic cleanly via Web Audio API
    try {
      const ctx = new AudioContext({ sampleRate: 48000 })
      this.audioCtx = ctx
      const dest = ctx.createMediaStreamDestination()
      if (sysTrack) {
        ctx.createMediaStreamSource(new MediaStream([sysTrack])).connect(dest)
      }
      if (micTrack) {
        ctx.createMediaStreamSource(new MediaStream([micTrack])).connect(dest)
      }
      return dest.stream.getAudioTracks()[0] ?? sysTrack ?? micTrack
    } catch {
      return sysTrack ?? micTrack
    }
  }

  private async initWebCodecsPipeline(
    width: number,
    height: number,
    audioTrack: MediaStreamTrack | null,
  ): Promise<boolean> {
    const bitrate = QUALITY_BITRATE[this.config.quality]
    const probed = await probeVideoCodec(this.config.format, width, height, this.config.fps, bitrate)
    if (!probed) return false

    const useMp4 = this.config.format === 'mp4' && probed.mp4Codec === 'avc'
    this.activeFormat = useMp4 ? 'mp4' : 'webm'

    // Check audio encoder capability if an audio track is requested
    let audioCfg: { codec: string; muxerCodec: 'aac' | 'opus'; sampleRate: number; channels: number } | null = null
    if (audioTrack && typeof AudioEncoder !== 'undefined' && typeof MediaStreamTrackProcessor !== 'undefined') {
      const settings = audioTrack.getSettings()
      const sampleRate = settings.sampleRate || 48000
      const channels = Math.min(2, Math.max(1, settings.channelCount || 2))
      const candidate = useMp4
        ? { codec: 'mp4a.40.2', muxerCodec: 'aac' as const }
        : { codec: 'opus', muxerCodec: 'opus' as const }
      try {
        const sup = await AudioEncoder.isConfigSupported({
          codec: candidate.codec,
          sampleRate,
          numberOfChannels: channels,
          bitrate: 128_000,
        })
        if (sup.supported) {
          audioCfg = { ...candidate, sampleRate, channels }
        }
      } catch {
        audioCfg = null
      }
    }

    if (useMp4) {
      this.mp4Target = new Mp4Target()
      this.mp4Muxer = new Mp4Muxer({
        target: this.mp4Target,
        video: {
          codec: 'avc',
          width,
          height,
          frameRate: this.config.fps,
        },
        audio: audioCfg
          ? {
              codec: audioCfg.muxerCodec,
              numberOfChannels: audioCfg.channels,
              sampleRate: audioCfg.sampleRate,
            }
          : undefined,
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      })
      this.webmMuxer = null
      this.webmTarget = null
    } else {
      this.webmTarget = new WebmTarget()
      this.webmMuxer = new WebmMuxer({
        target: this.webmTarget,
        video: {
          codec: probed.webmCodec,
          width,
          height,
          frameRate: this.config.fps,
        },
        audio: audioCfg
          ? {
              codec: 'A_OPUS',
              numberOfChannels: audioCfg.channels,
              sampleRate: audioCfg.sampleRate,
            }
          : undefined,
        firstTimestampBehavior: 'offset',
      })
      this.mp4Muxer = null
      this.mp4Target = null
    }

    this.videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (this.mp4Muxer) {
          this.mp4Muxer.addVideoChunk(chunk, meta)
        } else if (this.webmMuxer) {
          this.webmMuxer.addVideoChunk(chunk, meta)
        }
      },
      error: (err) => {
        this.lastError = `视频编码错误：${err.message}`
      },
    })

    const videoCfg: VideoEncoderConfig = {
      codec: probed.webCodecs,
      width,
      height,
      bitrate,
      framerate: this.config.fps,
      hardwareAcceleration: probed.hardwareAcceleration,
    }
    if (useMp4) {
      videoCfg.avc = { format: 'avc' }
    }
    this.videoEncoder.configure(videoCfg)

    if (audioTrack && audioCfg) {
      this.startAudioEncoding(audioTrack, audioCfg)
    }

    return true
  }

  private startAudioEncoding(
    track: MediaStreamTrack,
    cfg: { codec: string; sampleRate: number; channels: number },
  ): void {
    try {
      this.audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          if (this.mp4Muxer) {
            this.mp4Muxer.addAudioChunk(chunk, meta)
          } else if (this.webmMuxer) {
            this.webmMuxer.addAudioChunk(chunk, meta)
          }
        },
        error: () => {
          // Non-fatal: continue video encoding
        },
      })
      this.audioEncoder.configure({
        codec: cfg.codec,
        sampleRate: cfg.sampleRate,
        numberOfChannels: cfg.channels,
        bitrate: 128_000,
      })

      const processor = new MediaStreamTrackProcessor({ track })
      const reader = processor.readable.getReader()
      this.audioReader = reader
      const pump = async () => {
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done || !value) break
            if (this.state === 'recording' && this.audioEncoder?.state === 'configured') {
              this.audioEncoder.encode(value)
            }
            value.close()
          }
        } catch {
          // Stream closed
        }
      }
      void pump()
    } catch {
      this.audioEncoder = null
    }
  }

  private initMediaRecorderFallback(audioTrack: MediaStreamTrack | null): boolean {
    if (typeof MediaRecorder === 'undefined') return false
    const stream = this.workCanvas.captureStream(this.config.fps)
    if (audioTrack) stream.addTrack(audioTrack)

    const mimeCandidates =
      this.config.format === 'mp4'
        ? ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
        : ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m))
    if (!mimeType) return false

    this.activeFormat = mimeType.includes('mp4') ? 'mp4' : 'webm'
    this.mrChunks = []
    this.mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: QUALITY_BITRATE[this.config.quality],
    })
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.mrChunks.push(e.data)
    }
    this.mediaRecorder.start(500)
    return true
  }

  private startCaptureLoop(): void {
    const isTimelapse = this.config.mode === 'timelapse'

    if (isTimelapse) {
      // Sample 1 frame immediately, then every intervalMs
      const sampleTick = () => {
        if (this.state !== 'recording') return
        void this.captureAndEncodeOneFrame(true)
      }
      sampleTick()
      this.loopTimer = window.setInterval(sampleTick, Math.max(50, this.config.intervalMs))
      return
    }

    // Real-time recording loop (Normal or Custom Region/Lasso)
    if (this.config.sourceKind === 'tabDirect') {
      // Direct CopyFromSurface capture for browser tabs (zero dialog, ~15fps smooth)
      const periodMs = Math.max(50, Math.round(1000 / Math.min(20, this.config.fps)))
      const tick = () => {
        if (this.state !== 'recording') return
        void this.captureAndEncodeOneFrame(false)
      }
      tick()
      this.loopTimer = window.setInterval(tick, periodMs)
    } else {
      const frameIntervalMs = 1000 / this.config.fps
      let lastTick = 0
      const step = (now: number) => {
        if (this.state === 'idle' || this.state === 'finalizing') return
        if (this.state === 'recording' && now - lastTick >= frameIntervalMs * 0.92) {
          lastTick = now
          void this.captureAndEncodeOneFrame(false)
        }
        this.rafHandle = requestAnimationFrame(step)
      }
      this.rafHandle = requestAnimationFrame(step)
    }
  }

  private drawSourceToWorkCanvas(source: CanvasImageSource, srcW: number, srcH: number): void {
    const ctx = this.workCtx
    if (!ctx) return
    const outW = this.encodeWidth
    const outH = this.encodeHeight
    const useCrop = (this.config.mode === 'region' || this.config.useRegion) && !!this.region

    if (!useCrop || !this.region) {
      ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, outW, outH)
      return
    }

    const { rect, localPolygon } = scaleRegionToTarget(this.region, srcW, srcH, true)

    if (!localPolygon || localPolygon.length < 3) {
      ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, outW, outH)
      return
    }

    // Custom freehand closed lasso: render outside fill first, then anti-aliased Path2D clip!
    if (this.config.lassoBackdrop === 'blur' && this.blurCtx) {
      this.blurCtx.save()
      this.blurCtx.filter = 'blur(8px) brightness(0.45)'
      this.blurCtx.drawImage(
        source,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        0,
        0,
        this.blurCanvas.width,
        this.blurCanvas.height,
      )
      this.blurCtx.restore()
      ctx.drawImage(this.blurCanvas, 0, 0, outW, outH)
    } else {
      ctx.fillStyle =
        this.config.lassoBackdrop === 'white'
          ? '#ffffff'
          : this.config.lassoBackdrop === 'black'
            ? '#000000'
            : '#0f172a'
      ctx.fillRect(0, 0, outW, outH)
    }

    const clipPath = buildClosedPath2D(localPolygon)
    ctx.save()
    ctx.clip(clipPath)
    ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, outW, outH)
    ctx.restore()
  }

  private async captureAndEncodeOneFrame(isTimelapse: boolean): Promise<void> {
    if (this.grabbingFrame || this.state !== 'recording') return
    if (this.videoEncoder && this.videoEncoder.encodeQueueSize > 8) {
      // Backpressure guard so memory stays flat
      return
    }
    this.grabbingFrame = true
    try {
      let source: CanvasImageSource | null = null
      let srcW = 0
      let srcH = 0

      if (this.config.sourceKind === 'tabDirect') {
        const frame = await mdrBridge.record.grabTabFrame({
          tabId: this.config.targetTabId,
          format: 'jpeg',
          quality: 88,
        })
        if (!frame.ok || !frame.dataUrl || this.state !== 'recording') return
        const img = await this.decodeImage(frame.dataUrl)
        this.cachedTabPreviewImg = img
        source = img
        srcW = img.naturalWidth
        srcH = img.naturalHeight
      } else {
        if (this.previewVideo.readyState < 2 || this.previewVideo.videoWidth <= 0) return
        source = this.previewVideo
        srcW = this.previewVideo.videoWidth
        srcH = this.previewVideo.videoHeight
      }

      if (!source || srcW < 2 || srcH < 2) return

      this.drawSourceToWorkCanvas(source, srcW, srcH)

      if (isTimelapse && this.config.skipStatic) {
        if (!this.staticDetector.hasChanged(this.workCanvas)) {
          this.skippedFrames += 1
          this.emit()
          return
        }
      }

      if (this.videoEncoder && this.videoEncoder.state === 'configured') {
        const frameDurationUs = Math.round(1_000_000 / this.config.fps)
        const timestampUs = isTimelapse
          ? this.capturedFrames * frameDurationUs
          : Math.round((performance.now() - this.startedAtMs - this.pausedAccumMs) * 1000)

        const vframe = new VideoFrame(this.workCanvas, {
          timestamp: Math.max(0, timestampUs),
          duration: frameDurationUs,
        })
        const keyFrame =
          this.capturedFrames === 0 ||
          this.capturedFrames % Math.max(15, this.config.fps * 2) === 0
        this.videoEncoder.encode(vframe, { keyFrame })
        vframe.close()
      }

      this.capturedFrames += 1
      this.outputDurationSec = isTimelapse
        ? this.capturedFrames / this.config.fps
        : (performance.now() - this.startedAtMs - this.pausedAccumMs) / 1000
      if (isTimelapse) {
        this.emit()
      }
    } catch {
      // Skip transient frame failure cleanly
    } finally {
      this.grabbingFrame = false
    }
  }

  togglePause(): void {
    if (this.state === 'recording') {
      this.state = 'paused'
      this.pauseStartedMs = performance.now()
      if (this.mediaRecorder?.state === 'recording') {
        this.mediaRecorder.pause()
      }
      this.pushTopbarStatus()
      this.emit()
    } else if (this.state === 'paused') {
      this.pausedAccumMs += performance.now() - this.pauseStartedMs
      this.pauseStartedMs = 0
      this.state = 'recording'
      if (this.mediaRecorder?.state === 'paused') {
        this.mediaRecorder.resume()
      }
      this.pushTopbarStatus()
      this.emit()
    }
  }

  private cleanupAudio(): void {
    if (this.audioReader) {
      try {
        void this.audioReader.cancel()
      } catch {
        // Ignore
      }
      this.audioReader = null
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close()
      } catch {
        // Ignore
      }
      this.audioCtx = null
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        try {
          t.stop()
        } catch {
          // Ignore
        }
      }
      this.micStream = null
    }
  }

  async stop(): Promise<RecordedArtifact | null> {
    if (this.state !== 'recording' && this.state !== 'paused') return null
    const realElapsedSec =
      this.state === 'paused'
        ? (this.pauseStartedMs - this.startedAtMs - this.pausedAccumMs) / 1000
        : (performance.now() - this.startedAtMs - this.pausedAccumMs) / 1000

    this.state = 'finalizing'
    window.clearInterval(this.loopTimer)
    window.clearInterval(this.statusTimer)
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle)
    this.loopTimer = 0
    this.statusTimer = 0
    this.rafHandle = 0
    this.pushTopbarStatus()
    this.emit()

    // Wait for any in-flight frame encode to settle
    let guard = 0
    while (this.grabbingFrame && guard < 40) {
      await new Promise((r) => setTimeout(r, 25))
      guard += 1
    }

    let blob: Blob | null = null
    try {
      if (this.videoEncoder) {
        if (this.videoEncoder.state === 'configured') {
          await this.videoEncoder.flush()
        }
        this.videoEncoder.close()
        this.videoEncoder = null

        if (this.audioEncoder) {
          if (this.audioEncoder.state === 'configured') {
            await this.audioEncoder.flush()
          }
          this.audioEncoder.close()
          this.audioEncoder = null
        }

        if (this.mp4Muxer && this.mp4Target) {
          this.mp4Muxer.finalize()
          blob = new Blob([this.mp4Target.buffer], { type: 'video/mp4' })
          this.mp4Muxer = null
          this.mp4Target = null
        } else if (this.webmMuxer && this.webmTarget) {
          this.webmMuxer.finalize()
          blob = new Blob([this.webmTarget.buffer], { type: 'video/webm' })
          this.webmMuxer = null
          this.webmTarget = null
        }
      } else if (this.mediaRecorder) {
        const mr = this.mediaRecorder
        this.mediaRecorder = null
        await new Promise<void>((resolve) => {
          mr.onstop = () => resolve()
          if (mr.state !== 'inactive') mr.stop()
          else resolve()
        })
        blob = new Blob(this.mrChunks, {
          type: this.activeFormat === 'mp4' ? 'video/mp4' : 'video/webm',
        })
        this.mrChunks = []
      }
    } catch (err) {
      this.lastError = `封装视频失败：${err instanceof Error ? err.message : String(err)}`
    } finally {
      this.cleanupAudio()
    }

    this.state = 'idle'
    this.pushTopbarStatus()

    if (!blob || blob.size === 0) {
      if (!this.lastError) this.lastError = '未录制到有效画面帧'
      this.emit()
      return null
    }

    const durationSec =
      this.config.mode === 'timelapse'
        ? Math.max(0.1, this.capturedFrames / this.config.fps)
        : Math.max(0.1, realElapsedSec)
    const speedup =
      this.config.mode === 'timelapse'
        ? computeTimelapseSpeedup(this.config.intervalMs, this.config.fps)
        : 1

    const artifact: RecordedArtifact = {
      blob,
      objectUrl: URL.createObjectURL(blob),
      format: this.activeFormat,
      width: this.encodeWidth,
      height: this.encodeHeight,
      frames: this.capturedFrames,
      skippedFrames: this.skippedFrames,
      durationSec,
      realElapsedSec: Math.max(0.1, realElapsedSec),
      speedup,
      mode: this.config.mode,
    }
    this.artifact = artifact
    this.statusNote = '正在保存到 下载/MDR Recordings/ …'
    this.emit()

    // Auto-save cleanly to Downloads/MDR Recordings/ & register in Easy Files
    const prefix =
      this.config.mode === 'timelapse'
        ? 'mdr-timelapse'
        : this.config.mode === 'region'
          ? this.region?.shape === 'lasso'
            ? 'mdr-lasso-rec'
            : 'mdr-region-rec'
          : 'mdr-record'
    try {
      const saved = await mdrBridge.record.saveBlob(blob, prefix, this.activeFormat)
      if (saved.ok && saved.path) {
        artifact.savedPath = saved.path
        artifact.savedFilename = saved.filename
        this.statusNote = `已保存到 下载/MDR Recordings/${saved.filename || ''}`
      } else {
        this.statusNote = '录制完成（点击「另存为」下载到本地）'
      }
    } catch {
      this.statusNote = '录制完成（点击「另存为」下载到本地）'
    }

    this.emit()
    return artifact
  }

  downloadArtifact(): void {
    if (!this.artifact) return
    const a = document.createElement('a')
    a.href = this.artifact.objectUrl
    a.download =
      this.artifact.savedFilename ||
      `mdr-${this.artifact.mode}-${Date.now()}.${this.artifact.format}`
    a.click()
  }

  /** Converts the current recorded video into an optimized GIF via gifenc (zero FFmpeg!). */
  async exportGif(maxWidth = 640, gifFps = 12): Promise<string | null> {
    if (!this.artifact || this.gifBusy) return null
    this.gifBusy = true
    this.gifProgress = 0
    this.lastError = null
    this.emit()

    try {
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.src = this.artifact.objectUrl
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error('无法解码录屏视频'))
      })

      const duration =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : this.artifact.durationSec
      const clampedDuration = Math.min(duration, 25) // Cap GIF at 25s so memory stays crisp
      const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth))
      const w = Math.max(2, Math.round(video.videoWidth * scale))
      const h = Math.max(2, Math.round(video.videoHeight * scale))
      const totalFrames = Math.max(1, Math.min(240, Math.round(clampedDuration * gifFps)))
      const delayMs = Math.round(1000 / gifFps)

      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const gif = GIFEncoder()

      for (let i = 0; i < totalFrames; i++) {
        const targetTime = Math.min(clampedDuration - 0.01, (i / totalFrames) * clampedDuration)
        await new Promise<void>((resolve) => {
          const onSeeked = () => resolve()
          video.addEventListener('seeked', onSeeked, { once: true })
          video.currentTime = Math.max(0, targetTime)
        })
        ctx.drawImage(video, 0, 0, w, h)
        const rgba = ctx.getImageData(0, 0, w, h).data
        const palette = quantize(rgba, 256, { format: 'rgb565' })
        const index = applyPalette(rgba, palette, 'rgb565')
        gif.writeFrame(index, w, h, { palette, delay: delayMs, repeat: 0 })
        this.gifProgress = Math.round(((i + 1) / totalFrames) * 100)
        this.emit()
      }

      gif.finish()
      const gifBytes = gif.bytes()
      const gifCopy = new Uint8Array(gifBytes.byteLength)
      gifCopy.set(gifBytes)
      const gifBlob = new Blob([gifCopy], { type: 'image/gif' })
      const saved = await mdrBridge.record.saveBlob(gifBlob, 'mdr-record', 'gif')
      if (saved.ok && saved.filename) {
        this.statusNote = `GIF 已导出到 下载/MDR Recordings/${saved.filename}`
        return saved.path ?? saved.filename
      }
      // Browser download fallback
      const url = URL.createObjectURL(gifBlob)
      const a = document.createElement('a')
      a.href = url
      a.download = `mdr-record-${Date.now()}.gif`
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1500)
      this.statusNote = 'GIF 导出完成'
      return a.download
    } catch (err) {
      this.lastError = `导出 GIF 失败：${err instanceof Error ? err.message : String(err)}`
      return null
    } finally {
      this.gifBusy = false
      this.gifProgress = 0
      this.emit()
    }
  }
}

export const sharedScreenRecorder = new MdrScreenRecorder()
