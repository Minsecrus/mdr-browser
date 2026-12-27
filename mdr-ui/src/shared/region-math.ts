/**
 * Shared geometry & coordinate utilities for custom rectangle and freehand
 * closed-lasso region selection (used by both the in-page CaptureAreaPicker
 * and the mdr://record Studio live preview).
 */

export interface Point2D {
  x: number
  y: number
}

export interface Rect2D {
  x: number
  y: number
  width: number
  height: number
}

export type RegionShape = 'rect' | 'lasso' | 'element'

export interface SerializedRegionSelection {
  shape: RegionShape
  rect: Rect2D
  /** Closed polygon vertices in the same coordinate space as vw/vh (only for lasso). */
  polygon?: [number, number][]
  vw: number
  vh: number
  mode?: 'screenshot' | 'region' | 'timelapse'
  tabId?: number
  sourceUrl?: string
  sourceTitle?: string
}

/** Rounds a positive dimension to the nearest even integer >= 2 (required by H.264 / YUV420). */
export function alignEvenDim(value: number, maxLimit?: number): number {
  let even = Math.max(2, Math.round(value / 2) * 2)
  if (typeof maxLimit === 'number' && maxLimit >= 2) {
    const maxEven = Math.max(2, Math.floor(maxLimit / 2) * 2)
    even = Math.min(even, maxEven)
  }
  return even
}

/** Squared perpendicular distance from point p to segment a-b. */
function pointToSegmentDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-9) {
    const px = p.x - a.x
    const py = p.y - a.y
    return px * px + py * py
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const projX = a.x + t * dx
  const projY = a.y + t * dy
  const ex = p.x - projX
  const ey = p.y - projY
  return ex * ex + ey * ey
}

/**
 * Douglas-Peucker polyline simplification to keep freehand lasso paths smooth
 * and compact without losing shape fidelity.
 */
export function simplifyPolyline(points: readonly Point2D[], tolerance = 1.6): Point2D[] {
  if (points.length <= 3) return points.map((p) => ({ x: p.x, y: p.y }))
  const tolSq = tolerance * tolerance
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1

  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [first, last] = stack.pop()!
    let maxDistSq = 0
    let index = -1
    const a = points[first]
    const b = points[last]
    for (let i = first + 1; i < last; i++) {
      const dSq = pointToSegmentDistSq(points[i], a, b)
      if (dSq > maxDistSq) {
        maxDistSq = dSq
        index = i
      }
    }
    if (maxDistSq > tolSq && index !== -1) {
      keep[index] = 1
      stack.push([first, index], [index, last])
    }
  }

  const out: Point2D[] = []
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push({ x: points[i].x, y: points[i].y })
  }
  return out
}

/**
 * Cleans and simplifies a freehand polygon while preserving at least 3 distinct
 * vertices and removing trailing duplicate closing point.
 */
export function simplifyClosedPolygon(
  rawPoints: readonly Point2D[],
  tolerance = 1.8,
  maxVertices = 256,
): Point2D[] {
  if (rawPoints.length < 3) return []
  // Deduplicate adjacent near-identical points
  const dedup: Point2D[] = [rawPoints[0]]
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = dedup[dedup.length - 1]
    const cur = rawPoints[i]
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y) >= 1.25) {
      dedup.push({ x: cur.x, y: cur.y })
    }
  }
  if (dedup.length >= 2) {
    const first = dedup[0]
    const last = dedup[dedup.length - 1]
    if (Math.hypot(last.x - first.x, last.y - first.y) < 1.25) {
      dedup.pop()
    }
  }
  if (dedup.length < 3) return []

  let tol = tolerance
  let simplified = simplifyPolyline(dedup, tol)
  while (simplified.length > maxVertices && tol < 24) {
    tol *= 1.35
    simplified = simplifyPolyline(dedup, tol)
  }
  return simplified.length >= 3 ? simplified : dedup.slice(0, maxVertices)
}

/** Computes the clamped axis-aligned bounding box of a set of points. */
export function computePolygonBounds(
  points: readonly Point2D[],
  maxW?: number,
  maxH?: number,
): Rect2D {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  const clampW = typeof maxW === 'number' && maxW > 0 ? maxW : Infinity
  const clampH = typeof maxH === 'number' && maxH > 0 ? maxH : Infinity
  const x = Math.max(0, Math.min(clampW, minX))
  const y = Math.max(0, Math.min(clampH, minY))
  const r = Math.max(x, Math.min(clampW, maxX))
  const b = Math.max(y, Math.min(clampH, maxY))
  return { x, y, width: r - x, height: b - y }
}

/** Shoelace polygon area in square pixels (used to reject accidental 1px clicks). */
export function computePolygonArea(points: readonly Point2D[]): number {
  if (points.length < 3) return 0
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) * 0.5
}

/**
 * Scales a region from viewport/preview coordinates (`vw x vh`) into target
 * pixel dimensions (`targetW x targetH`) with even output bounding dimensions
 * suitable for hardware video encoders.
 */
export function scaleRegionToTarget(
  region: { rect: Rect2D; polygon?: readonly Point2D[] | readonly [number, number][]; vw: number; vh: number },
  targetW: number,
  targetH: number,
  evenDims = true,
): { rect: Rect2D; localPolygon?: Point2D[] } {
  const sx = region.vw > 0 ? targetW / region.vw : 1
  const sy = region.vh > 0 ? targetH / region.vh : 1

  const rawX = Math.max(0, Math.min(targetW - 2, Math.floor(region.rect.x * sx)))
  const rawY = Math.max(0, Math.min(targetH - 2, Math.floor(region.rect.y * sy)))
  const rawW = Math.max(2, Math.min(targetW - rawX, Math.ceil(region.rect.width * sx)))
  const rawH = Math.max(2, Math.min(targetH - rawY, Math.ceil(region.rect.height * sy)))

  const width = evenDims ? alignEvenDim(rawW, targetW - rawX) : rawW
  const height = evenDims ? alignEvenDim(rawH, targetH - rawY) : rawH
  const rect: Rect2D = { x: rawX, y: rawY, width, height }

  if (!region.polygon || region.polygon.length < 3) {
    return { rect }
  }

  const localPolygon: Point2D[] = region.polygon.map((pt) => {
    const px = Array.isArray(pt) ? pt[0] : pt.x
    const py = Array.isArray(pt) ? pt[1] : pt.y
    return {
      x: px * sx - rect.x,
      y: py * sy - rect.y,
    }
  })

  return { rect, localPolygon }
}

/** Builds a smooth closed canvas Path2D from local polygon points. */
export function buildClosedPath2D(points: readonly Point2D[]): Path2D {
  const path = new Path2D()
  if (points.length < 3) return path
  path.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) {
    path.lineTo(points[i].x, points[i].y)
  }
  path.closePath()
  return path
}
