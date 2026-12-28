/**
 * Shared HiDPI / Retina Canvas utility for MDR Browser.
 *
 * Guarantees crisp physical-pixel rendering across 100% / 125% / 150% / 200% / 300%
 * Windows scaling without CSS upscaling blur, backing-buffer thrashing, or
 * pointer-coordinate drift.
 */

export interface HiDpiCanvasMetrics {
  ctx: CanvasRenderingContext2D
  /** Logical CSS width in pixels. */
  width: number
  /** Logical CSS height in pixels. */
  height: number
  /** Effective backing-store pixel ratio (>= minDpr). */
  dpr: number
}

export interface SizeHiDpiOptions {
  /** Minimum logical CSS width when element is hidden/unlaid-out (default 1). */
  minWidth?: number
  /** Minimum logical CSS height when element is hidden/unlaid-out (default 1). */
  minHeight?: number
  /** Fallback logical width if layout width is 0 (default: initial attribute or 600). */
  fallbackWidth?: number
  /** Fallback logical height if layout height is 0 (default: initial attribute or 300). */
  fallbackHeight?: number
  /**
   * Controls whether inline `canvas.style.width` / `canvas.style.height` are locked
   * to the logical dimensions.
   * - Defaults to `true` for an axis when an explicit `cssWidth`/`cssHeight` is passed.
   * - Defaults to `false` for an axis when measured from CSS layout so `width: 100%`
   *   responsive canvases continue to shrink/expand naturally.
   */
  lockCssSize?: boolean
  /** Minimum DPR floor (default 2 for super-sampled anti-aliased curves & text). */
  minDpr?: number
  /** Maximum DPR cap (default 3 to protect GPU memory). */
  maxDpr?: number
  /** Optional 2D context creation settings. */
  contextAttributes?: CanvasRenderingContext2DSettings
}

export interface ObserveHiDpiOptions {
  /** Also invoke `onDraw` when `data-theme` / inline theme tokens change (default true). */
  observeTheme?: boolean
  /** Also invoke `onDraw` once bundled web fonts finish loading (default true). */
  observeFonts?: boolean
}

export interface WebGLRendererLike {
  setPixelRatio(value: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
}

/**
 * Computes the effective backing-store scale ratio.
 * Defaults to at least 2x (supersampled crisp text/curves even on 100% displays)
 * and tracks native physical pixels up to 3x on high-DPI monitors.
 */
export function getHiDpiRatio(minDpr = 2, maxDpr = 3): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  return Math.min(maxDpr, Math.max(minDpr, raw))
}

function captureInitialAttrSize(canvas: HTMLCanvasElement): { w: number; h: number } {
  if (!canvas.dataset.mdrHiDpiInit) {
    canvas.dataset.mdrHiDpiInit = '1'
    const attrW = Number(canvas.getAttribute('width'))
    const attrH = Number(canvas.getAttribute('height'))
    if (Number.isFinite(attrW) && attrW > 0) canvas.dataset.mdrLogicalW = String(attrW)
    if (Number.isFinite(attrH) && attrH > 0) canvas.dataset.mdrLogicalH = String(attrH)
  }
  return {
    w: Number(canvas.dataset.mdrLogicalW) || 0,
    h: Number(canvas.dataset.mdrLogicalH) || 0,
  }
}

/**
 * Sizes a 2D `<canvas>` backing store for crisp HiDPI rendering and applies
 * a fresh logical-pixel transform (`ctx.setTransform(...)`).
 *
 * All subsequent drawing calls (`clearRect`, `fillRect`, arcs, text, hit-testing)
 * operate in logical CSS pixels `[0..width] × [0..height]`.
 */
export function sizeHiDpiCanvas(
  canvas: HTMLCanvasElement,
  cssWidth?: number,
  cssHeight?: number,
  opts: SizeHiDpiOptions = {},
): HiDpiCanvasMetrics {
  const initial = captureInitialAttrSize(canvas)
  const minW = Math.max(1, opts.minWidth ?? 1)
  const minH = Math.max(1, opts.minHeight ?? 1)
  const dpr = getHiDpiRatio(opts.minDpr ?? 2, opts.maxDpr ?? 3)

  let measuredRect: DOMRect | null = null
  const getRect = () => {
    if (!measuredRect) measuredRect = canvas.getBoundingClientRect()
    return measuredRect
  }

  let rawW: number
  if (cssWidth !== undefined && Number.isFinite(cssWidth) && cssWidth > 0) {
    rawW = cssWidth
  } else {
    const r = getRect()
    rawW = r.width || canvas.clientWidth || initial.w || opts.fallbackWidth || 600
  }

  let rawH: number
  if (cssHeight !== undefined && Number.isFinite(cssHeight) && cssHeight > 0) {
    rawH = cssHeight
  } else {
    const r = getRect()
    rawH = r.height || canvas.clientHeight || initial.h || opts.fallbackHeight || 300
  }

  const width = Math.max(minW, Math.round(rawW))
  const height = Math.max(minH, Math.round(rawH))

  const backingW = Math.max(1, Math.round(width * dpr))
  const backingH = Math.max(1, Math.round(height * dpr))

  if (canvas.width !== backingW || canvas.height !== backingH) {
    canvas.width = backingW
    canvas.height = backingH
  }

  const lockW = opts.lockCssSize ?? (cssWidth !== undefined)
  const lockH = opts.lockCssSize ?? (cssHeight !== undefined)
  if (lockW && canvas.style.width !== `${width}px`) {
    canvas.style.width = `${width}px`
  }
  if (lockH && canvas.style.height !== `${height}px`) {
    canvas.style.height = `${height}px`
  }

  const ctx = canvas.getContext('2d', opts.contextAttributes)
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context for HiDPI canvas')
  }

  // Exact scale maps logical [0..width] × [0..height] cleanly onto integer backing pixels.
  ctx.setTransform(backingW / width, 0, 0, backingH / height, 0, 0)
  return { ctx, width, height, dpr }
}

/**
 * Resizes a Three.js WebGLRenderer or raw WebGL `<canvas>` for crisp DPR rendering.
 * Caps WebGL pixel ratio at `maxDpr` (default 2) for smooth frame pacing.
 */
export function resizeCanvasForDpr(
  target: HTMLCanvasElement | WebGLRendererLike,
  cssWidth?: number,
  cssHeight?: number,
  maxDpr = 2,
): { width: number; height: number; dpr: number } {
  const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const dpr = Math.min(maxDpr, Math.max(1, rawDpr))

  if ('setPixelRatio' in target && typeof target.setPixelRatio === 'function') {
    const width = Math.max(1, Math.round(cssWidth ?? 800))
    const height = Math.max(1, Math.round(cssHeight ?? 600))
    target.setPixelRatio(dpr)
    target.setSize(width, height)
    return { width, height, dpr }
  }

  const canvas = target as HTMLCanvasElement
  const initial = captureInitialAttrSize(canvas)
  const rect = canvas.getBoundingClientRect()
  const width = Math.max(1, Math.round(cssWidth ?? (rect.width || canvas.clientWidth || initial.w || 600)))
  const height = Math.max(1, Math.round(cssHeight ?? (rect.height || canvas.clientHeight || initial.h || 300)))
  const backingW = Math.max(1, Math.round(width * dpr))
  const backingH = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== backingW || canvas.height !== backingH) {
    canvas.width = backingW
    canvas.height = backingH
  }
  if (cssWidth !== undefined) canvas.style.width = `${width}px`
  if (cssHeight !== undefined) canvas.style.height = `${height}px`
  return { width, height, dpr }
}

/**
 * Observes container/canvas layout resizes (`ResizeObserver`), monitor DPR changes
 * (`matchMedia` resolution query), theme changes, and web-font readiness, invoking
 * `onDraw` coalesced to one redraw per animation frame.
 *
 * Returns a cleanup function that tears down all observers and timers.
 */
export function observeHiDpiCanvas(
  target: HTMLElement,
  onDraw: () => void,
  opts: ObserveHiDpiOptions = {},
): () => void {
  let disposed = false
  let rafId = 0

  const schedule = () => {
    if (disposed || rafId) return
    rafId = requestAnimationFrame(() => {
      rafId = 0
      if (!disposed) onDraw()
    })
  }

  const ro = new ResizeObserver(schedule)
  ro.observe(target)

  // Track monitor DPR changes across displays (e.g. moving window 100% <-> 150%/200%)
  let dprMedia: MediaQueryList | null = null
  const onDprChange = () => {
    armDprListener()
    schedule()
  }
  const armDprListener = () => {
    if (dprMedia) {
      dprMedia.removeEventListener('change', onDprChange)
      dprMedia = null
    }
    if (disposed || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const cur = window.devicePixelRatio || 1
    dprMedia = window.matchMedia(`(resolution: ${cur}dppx)`)
    dprMedia.addEventListener('change', onDprChange, { once: true })
  }
  armDprListener()

  // Track theme / palette switches so canvas colors update immediately
  let themeMo: MutationObserver | null = null
  if (opts.observeTheme !== false && typeof document !== 'undefined') {
    themeMo = new MutationObserver(schedule)
    themeMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style'],
    })
  }

  // A font starts to load when a canvas first draws with it. `fonts.ready` may
  // be over by then, so each font that arrives counts.
  const fonts = opts.observeFonts !== false && typeof document !== 'undefined' ? document.fonts : undefined
  fonts?.addEventListener('loadingdone', schedule)

  return () => {
    disposed = true
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    ro.disconnect()
    if (dprMedia) {
      dprMedia.removeEventListener('change', onDprChange)
      dprMedia = null
    }
    themeMo?.disconnect()
    fonts?.removeEventListener('loadingdone', schedule)
  }
}

/**
 * Resolves MDR CSS font variables into a concrete font string accepted by Canvas 2D `ctx.font`
 * (since Canvas 2D does not expand `var(--...)` custom properties).
 */
export function resolveCanvasFont(
  kind: 'ui' | 'mono',
  sizePx: number,
  weight: number | string = 400,
): string {
  const fallbackMono = "'Maple Mono', 'Fira Code', 'JetBrains Mono', ui-monospace, monospace"
  const fallbackUi = "'Inter', 'Source Han Sans SC', 'Segoe UI Variable Text', 'Microsoft YaHei UI', sans-serif"

  let family = kind === 'mono' ? fallbackMono : fallbackUi
  if (typeof document !== 'undefined') {
    if (kind === 'mono') {
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--mdr-font-mono').trim()
      if (raw && !raw.includes('var(')) family = raw
    } else {
      const bodyFam = getComputedStyle(document.body).fontFamily.trim()
      if (bodyFam && !bodyFam.includes('var(')) family = bodyFam
    }
  }
  return `${weight} ${sizePx}px ${family}`
}

/**
 * Converts pointer client coordinates into CSS logical canvas coordinates.
 * When `logicalWidth` / `logicalHeight` are provided (e.g. a fixed-coordinate board
 * constrained by `max-width: 100%`), scales cleanly into that logical coordinate space.
 */
export function getCanvasPointerPos(
  canvas: HTMLCanvasElement,
  ev: { clientX: number; clientY: number },
  logicalWidth?: number,
  logicalHeight?: number,
): { x: number; y: number; width: number; height: number } {
  const rect = canvas.getBoundingClientRect()
  const cssW = rect.width || 1
  const cssH = rect.height || 1
  const targetW = logicalWidth ?? cssW
  const targetH = logicalHeight ?? cssH
  return {
    x: ((ev.clientX - rect.left) / cssW) * targetW,
    y: ((ev.clientY - rect.top) / cssH) * targetH,
    width: targetW,
    height: targetH,
  }
}
