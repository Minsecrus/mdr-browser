/**
 * Unified scientific raster / multidimensional array data model & CF-convention helpers.
 * Supports NetCDF-3 (Classic / 64-bit Offset), NetCDF-4 / HDF5, and GeoTIFF / TIFF.
 */

export type SciContainerKind = 'netcdf3' | 'netcdf4' | 'hdf5' | 'geotiff'

export interface SciAttribute {
  name: string
  value: unknown
  dtype?: string
  internal?: boolean
}

export interface SciDimension {
  name: string
  size: number
  unlimited?: boolean
  group?: string
}

export interface SciGeoInfo {
  crsLabel?: string
  epsg?: number
  origin?: [number, number]
  resolution?: [number, number]
  bbox?: [number, number, number, number] // [minX, minY, maxX, maxY]
  isGeographic?: boolean
  pixelIsArea?: boolean
  xUnits?: string
  yUnits?: string
}

export interface SciCoord2D {
  name: string
  lat: Float64Array
  lon: Float64Array
  rows: number
  cols: number
}

export interface SciSliceRequest {
  /** Which dimension index maps to the vertical (Y / row) axis of the 2D view */
  yDim: number
  /** Which dimension index maps to the horizontal (X / col) axis of the 2D view */
  xDim: number
  /** Fixed index for every dimension (values at yDim / xDim are ignored) */
  fixedIndices: number[]
}

export interface SciSliceRaw {
  rows: number
  cols: number
  /** Flat row-major raw values of length rows * cols */
  raw: Float64Array
  /** Optional RGB interleaved Uint8ClampedArray (length rows * cols * 4) for true-color GeoTIFF */
  rgba?: Uint8ClampedArray
}

export interface SciVariable {
  /** Full path e.g. "/cdr_seaice_conc_monthly" or "Band 1" */
  id: string
  name: string
  group: string
  shape: number[]
  dims: string[]
  dtype: string
  attributes: SciAttribute[]
  units?: string
  longName?: string
  standardName?: string
  fillValues: number[]
  scaleFactor?: number
  addOffset?: number
  validMin?: number
  validMax?: number
  validAttrIsFloat?: boolean
  flagMap: Map<number, string>
  filters?: string[]
  /** True for NetCDF-4 pure dimension placeholder datasets */
  isDimensionPlaceholder?: boolean
  /** True for 1D coordinate axis variable (name matches a dim or lat/lon/time/x/y) */
  isCoordinate?: boolean
  /** True for RGB composite GeoTIFF layer */
  isRgbComposite?: boolean
  /** True if numeric and plottable as 1D/2D */
  isNumeric: boolean
  /** Optional coordinate var names referenced by CF `coordinates` attribute */
  coordRefs?: string[]
  /** Read a 2D slice (for rank >= 2) */
  readSlice2D?: (req: SciSliceRequest) => Promise<SciSliceRaw>
  /** Read full 1D numeric values (or flattened preview for small/1D vars) */
  readValues1D?: (maxLen?: number) => Promise<Float64Array>
  /** Read raw preview string/table representation for non-numeric / scalar / string / compound datasets */
  readPreviewText?: () => Promise<string>
}

export interface SciDataset {
  kind: SciContainerKind
  formatLabel: string
  engineLabel: string
  fileName: string
  fileSize: number
  dimensions: SciDimension[]
  globalAttributes: SciAttribute[]
  groups: string[]
  variables: SciVariable[]
  geo?: SciGeoInfo
  /** Lookup 1D coordinate array by dim or variable name (lazy cached) */
  getCoord1D: (name: string) => Promise<{ values: Float64Array; units?: string; isTime?: boolean } | null>
  /** Lookup 2D auxiliary lat/lon grid matching (rows, cols) if present in dataset */
  getAuxLatLon2D: (variable: SciVariable, rows: number, cols: number) => Promise<SciCoord2D | null>
  /** Free underlying WASM/MEMFS resources */
  dispose: () => void
}

export interface SciStats {
  total: number
  valid: number
  masked: number
  flagged: number
  min: number
  max: number
  mean: number
  std: number
  p2: number
  p5: number
  p50: number
  p95: number
  p98: number
  histogram: number[]
}

export interface UnpackedSlice {
  rows: number
  cols: number
  /** Unpacked (scaled + offset) numeric values; masked entries are NaN */
  values: Float64Array
  /** Original raw packed numeric values */
  raw: Float64Array
  /** 0 = valid, 1 = fill/NaN, 2 = CF flag value, 3 = outside valid range */
  mask: Uint8Array
  stats: SciStats
  rgba?: Uint8ClampedArray
}

// ── Attribute Extraction & Formatting Helpers ───────────────────────────────

export function formatAttrValue(val: unknown, maxLen = 180): string {
  if (val === null || val === undefined) return 'null'
  if (typeof val === 'string') {
    const clean = val.replace(/\0+$/g, '')
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  }
  if (typeof val === 'number') {
    return Number.isInteger(val) ? String(val) : Number(val.toPrecision(7)).toString()
  }
  if (typeof val === 'bigint') return val.toString()
  if (typeof val === 'boolean') return val ? 'true' : 'false'
  if (ArrayBuffer.isView(val)) {
    const arr = Array.from(val as unknown as ArrayLike<number | bigint>)
    const head = arr.slice(0, 12).map((x) => (typeof x === 'number' && !Number.isInteger(x) ? Number(x.toPrecision(6)) : String(x)))
    return arr.length > 12 ? `[${head.join(', ')}, … (${arr.length})]` : `[${head.join(', ')}]`
  }
  if (Array.isArray(val)) {
    const head = val.slice(0, 12).map((v) => formatAttrValue(v, 48))
    return val.length > 12 ? `[${head.join(', ')}, … (${val.length})]` : `[${head.join(', ')}]`
  }
  try {
    const s = JSON.stringify(val)
    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
  } catch {
    return String(val)
  }
}

export function extractNumberArray(val: unknown): number[] {
  if (val === null || val === undefined) return []
  if (typeof val === 'number') return Number.isFinite(val) ? [val] : []
  if (typeof val === 'bigint') return [Number(val)]
  if (typeof val === 'string') {
    const parts = val
      .trim()
      .split(/[\s,;]+/)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n))
    return parts
  }
  if (ArrayBuffer.isView(val)) {
    const out: number[] = []
    const view = val as unknown as ArrayLike<number | bigint>
    for (let i = 0; i < view.length; i++) {
      const n = Number(view[i])
      if (Number.isFinite(n)) out.push(n)
    }
    return out
  }
  if (Array.isArray(val)) {
    return val.map((x) => Number(x)).filter((n) => Number.isFinite(n))
  }
  return []
}

export function extractStringAttr(val: unknown): string | undefined {
  if (typeof val === 'string') {
    const clean = val.replace(/\0+$/g, '').trim()
    return clean || undefined
  }
  if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'string') {
    const clean = val
      .map((s) => String(s).replace(/\0+$/g, '').trim())
      .filter(Boolean)
      .join(' ')
    return clean || undefined
  }
  return undefined
}

export function extractFirstNumber(val: unknown): number | undefined {
  const nums = extractNumberArray(val)
  return nums.length > 0 ? nums[0] : undefined
}

export function buildFlagMap(attrs: SciAttribute[]): Map<number, string> {
  const map = new Map<number, string>()
  const fvAttr = attrs.find((a) => a.name === 'flag_values')
  const fmAttr = attrs.find((a) => a.name === 'flag_meanings')
  if (!fvAttr || !fmAttr) return map
  const vals = extractNumberArray(fvAttr.value)
  const meaningsStr = extractStringAttr(fmAttr.value)
  if (!vals.length || !meaningsStr) return map
  const meanings = meaningsStr.split(/\s+/).filter(Boolean)
  for (let i = 0; i < Math.min(vals.length, meanings.length); i++) {
    map.set(vals[i], meanings[i].replace(/_/g, ' '))
  }
  return map
}

export function parseCfMetadataFromAttrs(attrs: SciAttribute[]): {
  units?: string
  longName?: string
  standardName?: string
  fillValues: number[]
  scaleFactor?: number
  addOffset?: number
  validMin?: number
  validMax?: number
  validAttrIsFloat?: boolean
  flagMap: Map<number, string>
  coordRefs?: string[]
} {
  const getAttr = (name: string) => attrs.find((a) => a.name === name)
  const get = (name: string) => getAttr(name)?.value
  const getCI = (name: string) => attrs.find((a) => a.name.toLowerCase() === name.toLowerCase())?.value

  const units = extractStringAttr(getCI('units'))
  const longName = extractStringAttr(getCI('long_name') ?? getCI('description') ?? getCI('title'))
  const standardName = extractStringAttr(getCI('standard_name'))

  const fillSet = new Set<number>()
  for (const key of ['_FillValue', 'missing_value', 'nodata', 'GDAL_NODATA', 'fill_value']) {
    for (const n of extractNumberArray(get(key))) fillSet.add(n)
  }

  const scaleFactor = extractFirstNumber(get('scale_factor'))
  const addOffset = extractFirstNumber(get('add_offset'))

  const vminAttr = getAttr('valid_min')
  const vmaxAttr = getAttr('valid_max')
  const vrangeAttr = getAttr('valid_range')
  let validMin = extractFirstNumber(vminAttr?.value)
  let validMax = extractFirstNumber(vmaxAttr?.value)
  const vr = extractNumberArray(vrangeAttr?.value)
  if (vr.length >= 2) {
    if (validMin === undefined) validMin = vr[0]
    if (validMax === undefined) validMax = vr[1]
  }
  const vDtype = vrangeAttr?.dtype ?? vmaxAttr?.dtype ?? vminAttr?.dtype ?? ''
  const validAttrIsFloat = /^(?:[<>|=]?[efd]|f\d|float|double)/i.test(vDtype)

  const flagMap = buildFlagMap(attrs)
  const coordStr = extractStringAttr(get('coordinates'))
  const coordRefs = coordStr ? coordStr.split(/\s+/).filter(Boolean) : undefined

  return {
    units,
    longName,
    standardName,
    fillValues: Array.from(fillSet),
    scaleFactor,
    addOffset,
    validMin,
    validMax,
    validAttrIsFloat,
    flagMap,
    coordRefs,
  }
}

// ── CF Time Unit Decoding ───────────────────────────────────────────────────

const UNIT_MS: Record<string, number> = {
  second: 1000,
  seconds: 1000,
  sec: 1000,
  secs: 1000,
  s: 1000,
  minute: 60_000,
  minutes: 60_000,
  min: 60_000,
  mins: 60_000,
  hour: 3_600_000,
  hours: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  h: 3_600_000,
  day: 86_400_000,
  days: 86_400_000,
  d: 86_400_000,
}

export function isCfTimeUnits(units?: string): boolean {
  if (!units) return false
  return /^\s*(seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|d)\s+since\s+\d{4}-\d{1,2}-\d{1,2}/i.test(units)
}

export function formatCfTimeValue(value: number, units?: string): string | null {
  if (!units || !Number.isFinite(value)) return null
  const m =
    /^\s*(seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|d)\s+since\s+(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/i.exec(
      units,
    )
  if (!m) return null
  const mult = UNIT_MS[m[1].toLowerCase()]
  if (!mult) return null
  const year = Number(m[2])
  const month = Number(m[3]) - 1
  const day = Number(m[4])
  const hh = Number(m[5] ?? 0)
  const mm = Number(m[6] ?? 0)
  const ss = Number(m[7] ?? 0)
  const baseMs = Date.UTC(year, month, day, hh, mm, ss)
  const dt = new Date(baseMs + value * mult)
  if (Number.isNaN(dt.getTime())) return null
  const iso = dt.toISOString()
  return mult >= 86_400_000 && iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ') + 'Z'
}

// ── CF Unpacking, Masking & Statistics ──────────────────────────────────────

function matchesFill(raw: number, fillValues: number[]): boolean {
  for (let i = 0; i < fillValues.length; i++) {
    const fv = fillValues[i]
    if (raw === fv) return true
    // Float32 fill values like 9.96921e36 often differ slightly after float64 promotion
    if (Math.abs(fv) > 1e6 && Math.abs(raw - fv) <= Math.abs(fv) * 1e-5) return true
  }
  return false
}

export function computeStats(values: Float64Array, mask: Uint8Array): SciStats {
  const total = values.length
  let valid = 0
  let masked = 0
  let flagged = 0
  let min = Infinity
  let max = -Infinity
  let sum = 0

  for (let i = 0; i < total; i++) {
    const m = mask[i]
    if (m !== 0) {
      masked++
      if (m === 2) flagged++
      continue
    }
    const v = values[i]
    if (!Number.isFinite(v)) {
      masked++
      continue
    }
    valid++
    sum += v
    if (v < min) min = v
    if (v > max) max = v
  }

  if (valid === 0) {
    return {
      total,
      valid: 0,
      masked,
      flagged,
      min: NaN,
      max: NaN,
      mean: NaN,
      std: NaN,
      p2: NaN,
      p5: NaN,
      p50: NaN,
      p95: NaN,
      p98: NaN,
      histogram: new Array(32).fill(0),
    }
  }

  const mean = sum / valid
  let varSum = 0
  const bins = 32
  const histogram = new Array<number>(bins).fill(0)
  const span = max - min

  // Subsample up to 120,000 values for fast accurate quantiles
  const stride = Math.max(1, Math.floor(valid / 120_000))
  const sample = new Float64Array(Math.ceil(valid / stride) + 2)
  let sIdx = 0
  let vSeen = 0

  for (let i = 0; i < total; i++) {
    if (mask[i] !== 0) continue
    const v = values[i]
    if (!Number.isFinite(v)) continue
    const d = v - mean
    varSum += d * d
    if (span > 0) {
      const b = Math.min(bins - 1, Math.max(0, Math.floor(((v - min) / span) * bins)))
      histogram[b]++
    } else {
      histogram[0]++
    }
    if (vSeen % stride === 0 && sIdx < sample.length) {
      sample[sIdx++] = v
    }
    vSeen++
  }

  const sorted = sample.subarray(0, sIdx).sort()
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]

  return {
    total,
    valid,
    masked,
    flagged,
    min,
    max,
    mean,
    std: Math.sqrt(varSum / valid),
    p2: q(0.02),
    p5: q(0.05),
    p50: q(0.5),
    p95: q(0.95),
    p98: q(0.98),
    histogram,
  }
}

export function unpackSlice(
  slice: SciSliceRaw,
  variable: SciVariable,
  opts: { applyCfScale?: boolean; maskFillAndFlags?: boolean } = {},
): UnpackedSlice {
  const applyScale = opts.applyCfScale !== false
  const maskSpecial = opts.maskFillAndFlags !== false
  const { rows, cols, raw, rgba } = slice
  const n = raw.length
  const values = new Float64Array(n)
  const mask = new Uint8Array(n)

  const scale = applyScale && variable.scaleFactor !== undefined ? variable.scaleFactor : 1
  const offset = applyScale && variable.addOffset !== undefined ? variable.addOffset : 0
  const hasScale = scale !== 1 || offset !== 0
  const fillValues = variable.fillValues
  const flagMap = variable.flagMap
  const hasFlags = flagMap.size > 0

  // Determine whether valid_min/valid_max apply to packed (raw) or unpacked values.
  // Per CF spec, valid_range is in packed units when dtype is integer & scale_factor exists,
  // unless valid_range itself has a floating-point attribute dtype (e.g. float [0.0, 1.0]).
  let validInPacked = false
  if (variable.validMin !== undefined || variable.validMax !== undefined) {
    const isIntDtype = /^(i|u|int|uint|byte|short|long)/i.test(variable.dtype)
    if (hasScale && isIntDtype && !variable.validAttrIsFloat) {
      const vmax = variable.validMax ?? variable.validMin ?? 0
      validInPacked = Math.abs(vmax) > 2 || Math.abs(scale) >= 0.5
    }
  }

  for (let i = 0; i < n; i++) {
    const r = raw[i]
    if (!Number.isFinite(r)) {
      mask[i] = 1
      values[i] = NaN
      continue
    }
    if (maskSpecial) {
      if (hasFlags && flagMap.has(r)) {
        mask[i] = 2
        values[i] = NaN
        continue
      }
      if (fillValues.length > 0 && matchesFill(r, fillValues)) {
        mask[i] = 1
        values[i] = NaN
        continue
      }
      if (validInPacked) {
        if ((variable.validMin !== undefined && r < variable.validMin) || (variable.validMax !== undefined && r > variable.validMax)) {
          mask[i] = 3
          values[i] = NaN
          continue
        }
      }
    }

    const v = hasScale ? r * scale + offset : r
    if (maskSpecial && !validInPacked) {
      if ((variable.validMin !== undefined && v < variable.validMin) || (variable.validMax !== undefined && v > variable.validMax)) {
        mask[i] = 3
        values[i] = NaN
        continue
      }
    }
    values[i] = v
  }

  return {
    rows,
    cols,
    values,
    raw,
    mask,
    stats: computeStats(values, mask),
    rgba,
  }
}

// ── CDL (`ncdump -h`) Header Formatter ──────────────────────────────────────

export function formatCdlHeader(ds: SciDataset): string {
  const lines: string[] = []
  lines.push(`${ds.kind} "${ds.fileName}" {`)
  if (ds.dimensions.length > 0) {
    lines.push('dimensions:')
    for (const d of ds.dimensions) {
      const grpPrefix = d.group && d.group !== '/' ? `${d.group}/` : ''
      lines.push(`  ${grpPrefix}${d.name} = ${d.unlimited ? `UNLIMITED ; // (${d.size} currently)` : `${d.size} ;`}`)
    }
  }

  if (ds.variables.length > 0) {
    lines.push('variables:')
    for (const v of ds.variables) {
      if (v.isDimensionPlaceholder) continue
      const dimList = v.dims.length > 0 ? `(${v.dims.join(', ')})` : v.shape.length > 0 ? `(${v.shape.join(', ')})` : ''
      const label = v.group && v.group !== '/' ? `${v.group}/${v.name}` : v.name
      lines.push(`  ${v.dtype} ${label}${dimList} ;`)
      for (const a of v.attributes) {
        if (a.internal) continue
        const rendered = typeof a.value === 'string' ? JSON.stringify(a.value.replace(/\0+$/g, '')) : formatAttrValue(a.value, 240)
        lines.push(`    ${v.name}:${a.name} = ${rendered} ;`)
      }
    }
  }

  const visibleGlobals = ds.globalAttributes.filter((a) => !a.internal)
  if (visibleGlobals.length > 0) {
    lines.push('')
    lines.push('// global attributes:')
    for (const a of visibleGlobals) {
      const rendered = typeof a.value === 'string' ? JSON.stringify(a.value.replace(/\0+$/g, '')) : formatAttrValue(a.value, 320)
      lines.push(`  :${a.name} = ${rendered} ;`)
    }
  }

  lines.push('}')
  return lines.join('\n')
}

// ── Smart Default Variable & Colormap Selection ─────────────────────────────

const COORD_NAME_RE =
  /^(lat|lon|latitude|longitude|x|y|z|xgrid|ygrid|time|tdim|date|level|lev|plev|depth|height|band|row|col|projection|crs|spatial_ref|grid_mapping|polar_stereographic|nv|nbnds|time_bnds|lat_bnds|lon_bnds)$/i

export function isLikelyCoordinateName(name: string): boolean {
  return COORD_NAME_RE.test(name.trim())
}

export function pickDefaultVariable(ds: SciDataset): SciVariable | null {
  const nonPlaceholder = ds.variables.filter((v) => !v.isDimensionPlaceholder)
  if (!nonPlaceholder.length) return ds.variables[0] ?? null

  // 1. RGB composite GeoTIFF if present
  const rgb = nonPlaceholder.find((v) => v.isRgbComposite)
  if (rgb) return rgb

  // 2. Numeric 2D+ primary data variable (not coordinate / lat / lon / bounds / projection)
  const scoreVar = (v: SciVariable): number => {
    if (!v.isNumeric) return -100
    const nonSingleton = v.shape.filter((s) => s > 1).length
    let s = nonSingleton >= 2 ? 100 : v.shape.length >= 2 ? 50 : v.shape.length === 1 ? 10 : 0
    if (v.isCoordinate || isLikelyCoordinateName(v.name)) s -= 60
    if (/bnds|bounds|qa|flag|stdev|std|error|mask|count|nobs/i.test(v.name)) s -= 15
    if (/seaice|sic|conc|temp|sst|t2m|precip|elev|dem|ndvi|chla|wind|rad|reflect|band\s*1/i.test(v.name)) s += 20
    return s
  }

  let best = nonPlaceholder[0]
  let bestScore = scoreVar(best)
  for (let i = 1; i < nonPlaceholder.length; i++) {
    const sc = scoreVar(nonPlaceholder[i])
    if (sc > bestScore) {
      best = nonPlaceholder[i]
      bestScore = sc
    }
  }
  return best
}

export function suggestColormapForVariable(variable: SciVariable | null, fileName: string): string {
  const hint = `${fileName} ${variable?.name ?? ''} ${variable?.standardName ?? ''} ${variable?.longName ?? ''}`.toLowerCase()
  if (/sea.?ice|ice.?conc|\bsic\b|snow|cryo|glacier/.test(hint)) return 'ice'
  if (/anom|diff|bias|delta|trend|divergence|vorticity/.test(hint)) return 'rdbu'
  if (/elev|dem|topo|bathy|height|altitude|terrain/.test(hint)) return 'terrain'
  return 'viridis'
}

export function formatSciNumber(n: number, digits = 4): string {
  if (!Number.isFinite(n)) return 'NaN'
  const abs = Math.abs(n)
  if (abs === 0) return '0'
  if (abs >= 1e5 || abs < 1e-3) return n.toExponential(Math.max(1, digits - 1))
  if (Number.isInteger(n)) return String(n)
  return Number(n.toPrecision(digits)).toString()
}
