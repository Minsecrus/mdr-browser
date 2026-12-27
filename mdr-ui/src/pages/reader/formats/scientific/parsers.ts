/**
 * Real parsers for:
 *  - NetCDF-3 (Classic & 64-bit Offset) via `netcdfjs`
 *  - NetCDF-4 & HDF5 via `h5wasm` (libhdf5 WASM: DEFLATE/Shuffle/chunked/groups/scales)
 *  - GeoTIFF & Scientific TIFF / BigTIFF via `geotiff`
 */

import {
  formatAttrValue,
  isCfTimeUnits,
  isLikelyCoordinateName,
  parseCfMetadataFromAttrs,
  type SciAttribute,
  type SciCoord2D,
  type SciDataset,
  type SciDimension,
  type SciGeoInfo,
  type SciSliceRaw,
  type SciSliceRequest,
  type SciVariable,
} from './model'

// ── Magic Byte Detection ────────────────────────────────────────────────────

export type DetectedSciMagic = 'hdf5' | 'netcdf3' | 'netcdf3-cdf5' | 'geotiff' | 'hdf4' | 'unknown'

export function detectSciMagic(bytes: Uint8Array): DetectedSciMagic {
  if (bytes.length >= 8) {
    // HDF5 / NetCDF-4: \x89 H D F \r \n \x1a \n
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x48 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'hdf5'
    }
  }
  if (bytes.length >= 4) {
    // NetCDF-3: C D F \x01 | \x02 | \x05
    if (bytes[0] === 0x43 && bytes[1] === 0x44 && bytes[2] === 0x46) {
      if (bytes[3] === 0x01 || bytes[3] === 0x02) return 'netcdf3'
      if (bytes[3] === 0x05) return 'netcdf3-cdf5'
    }
    // TIFF / GeoTIFF / BigTIFF: II*\0, MM\0*, II+\0, MM\0+
    const leClassic = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00
    const beClassic = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a
    const leBig = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2b && bytes[3] === 0x00
    const beBig = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2b
    if (leClassic || beClassic || leBig || beBig) return 'geotiff'
    // HDF4: \x0e \x03 \x13 \x01
    if (bytes[0] === 0x0e && bytes[1] === 0x03 && bytes[2] === 0x13 && bytes[3] === 0x01) return 'hdf4'
  }
  return 'unknown'
}

// ── Numeric Coercion Helpers ────────────────────────────────────────────────

function toFloat64Array(raw: unknown): Float64Array {
  if (raw instanceof Float64Array) return raw
  if (ArrayBuffer.isView(raw)) {
    const view = raw as unknown as ArrayLike<number | bigint>
    const out = new Float64Array(view.length)
    for (let i = 0; i < view.length; i++) out[i] = Number(view[i])
    return out
  }
  if (Array.isArray(raw)) {
    // Flatten nested arrays if needed
    const flat: number[] = []
    const walk = (x: unknown) => {
      if (Array.isArray(x)) {
        for (let i = 0; i < x.length; i++) walk(x[i])
      } else if (ArrayBuffer.isView(x)) {
        const view = x as unknown as ArrayLike<number | bigint>
        for (let i = 0; i < view.length; i++) flat.push(Number(view[i]))
      } else {
        flat.push(Number(x))
      }
    }
    walk(raw)
    return Float64Array.from(flat)
  }
  if (typeof raw === 'number' || typeof raw === 'bigint') {
    return Float64Array.of(Number(raw))
  }
  return new Float64Array(0)
}

function extractFlatSlice2D(flat: Float64Array, shape: number[], req: SciSliceRequest): SciSliceRaw {
  const rank = shape.length
  const rows = shape[req.yDim] ?? 1
  const cols = shape[req.xDim] ?? 1
  const out = new Float64Array(rows * cols)

  // Fast path: 2D standard orientation (yDim=0, xDim=1)
  if (rank === 2 && req.yDim === 0 && req.xDim === 1 && flat.length >= rows * cols) {
    out.set(flat.subarray(0, rows * cols))
    return { rows, cols, raw: out }
  }

  // Compute row-major strides for each axis
  const strides = new Array<number>(rank)
  let acc = 1
  for (let d = rank - 1; d >= 0; d--) {
    strides[d] = acc
    acc *= shape[d]
  }

  let baseOffset = 0
  for (let d = 0; d < rank; d++) {
    if (d === req.yDim || d === req.xDim) continue
    const idx = Math.max(0, Math.min(shape[d] - 1, req.fixedIndices[d] ?? 0))
    baseOffset += idx * strides[d]
  }

  const yStride = strides[req.yDim]
  const xStride = strides[req.xDim]

  // Fast path when xStride === 1
  if (xStride === 1) {
    for (let r = 0; r < rows; r++) {
      const srcOff = baseOffset + r * yStride
      if (srcOff + cols <= flat.length) {
        out.set(flat.subarray(srcOff, srcOff + cols), r * cols)
      }
    }
  } else {
    for (let r = 0; r < rows; r++) {
      const rowBase = baseOffset + r * yStride
      const dstBase = r * cols
      for (let c = 0; c < cols; c++) {
        out[dstBase + c] = flat[rowBase + c * xStride] ?? NaN
      }
    }
  }
  return { rows, cols, raw: out }
}

// Shared helper to find auxiliary 2D lat/lon coordinate grids matching (rows, cols)
function createAuxLatLonResolver(getVariables: () => SciVariable[]) {
  const cache = new Map<string, SciCoord2D | null>()

  return async (variable: SciVariable, rows: number, cols: number): Promise<SciCoord2D | null> => {
    const key = `${variable.group}|${variable.coordRefs?.join(',') ?? ''}|${rows}x${cols}`
    if (cache.has(key)) return cache.get(key) ?? null

    const vars = getVariables()
    const matchShape = (v: SciVariable) =>
      v.isNumeric && v.shape.length === 2 && v.shape[0] === rows && v.shape[1] === cols && v.readSlice2D

    const findVar = (names: string[], regex: RegExp): SciVariable | undefined => {
      // 1. Referenced explicitly in CF `coordinates` attribute
      if (variable.coordRefs?.length) {
        for (const ref of variable.coordRefs) {
          const hit = vars.find(
            (v) =>
              (v.name === ref || v.id === ref || v.id.endsWith(`/${ref}`)) &&
              regex.test(v.name) &&
              matchShape(v),
          )
          if (hit) return hit
        }
      }
      // 2. Same group match by exact name or regex
      const sameGroup = vars.filter((v) => v.group === variable.group && matchShape(v))
      for (const n of names) {
        const hit = sameGroup.find((v) => v.name.toLowerCase() === n)
        if (hit) return hit
      }
      const byRe = sameGroup.find((v) => regex.test(v.name))
      if (byRe) return byRe
      // 3. Any group fallback
      return vars.find((v) => regex.test(v.name) && matchShape(v))
    }

    const latVar = findVar(['latitude', 'lat', 'nav_lat', 'xlat', 'lat2d'], /^(nav_)?x?lat(itude)?(2d)?$/i)
    const lonVar = findVar(['longitude', 'lon', 'nav_lon', 'xlong', 'xlon', 'lon2d'], /^(nav_)?x?lon(g|gitude)?(2d)?$/i)

    if (!latVar || !lonVar || !latVar.readSlice2D || !lonVar.readSlice2D) {
      cache.set(key, null)
      return null
    }

    try {
      const [latS, lonS] = await Promise.all([
        latVar.readSlice2D({ yDim: 0, xDim: 1, fixedIndices: [0, 0] }),
        lonVar.readSlice2D({ yDim: 0, xDim: 1, fixedIndices: [0, 0] }),
      ])
      const res: SciCoord2D = {
        name: `${latVar.name}/${lonVar.name}`,
        lat: latS.raw,
        lon: lonS.raw,
        rows,
        cols,
      }
      cache.set(key, res)
      return res
    } catch {
      cache.set(key, null)
      return null
    }
  }
}

// ── 1. NetCDF-3 Parser (`netcdfjs`) ─────────────────────────────────────────

async function parseNetCdf3(bytes: Uint8Array, fileName: string): Promise<SciDataset> {
  const { NetCDFReader } = await import('netcdfjs')
  const reader = new NetCDFReader(bytes)

  const recordDimId = reader.recordDimension?.id
  const dimensions: SciDimension[] = reader.dimensions.map((d, i) => ({
    name: d.name,
    size: d.size === 0 && i === recordDimId ? reader.recordDimension.length : d.size,
    unlimited: i === recordDimId,
    group: '/',
  }))

  const globalAttributes: SciAttribute[] = (reader.globalAttributes ?? []).map((a) => ({
    name: a.name,
    value: a.value,
    dtype: a.type,
  }))

  const dataCache = new Map<string, Float64Array>()
  const variables: SciVariable[] = []

  const dimNameSet = new Set(dimensions.map((d) => d.name))

  for (const v of reader.variables) {
    const rawAttrs = (v.attributes as unknown as Array<{ name: string; type: string; value: unknown }>) ?? []
    const attrs: SciAttribute[] = rawAttrs.map((a) => ({
      name: a.name,
      value: a.value,
      dtype: a.type,
    }))
    const cf = parseCfMetadataFromAttrs(attrs)
    const dims = v.dimensions.map((di) => dimensions[di]?.name ?? `dim_${di}`)
    const shape = v.dimensions.map((di) => dimensions[di]?.size ?? 0)
    const isChar = v.type === 'char'
    const isNumeric = !isChar

    const loadFlat = (): Float64Array => {
      const hit = dataCache.get(v.name)
      if (hit) return hit
      const vals = reader.getDataVariable(v)
      const flat = toFloat64Array(vals)
      dataCache.set(v.name, flat)
      return flat
    }

    const sciVar: SciVariable = {
      id: `/${v.name}`,
      name: v.name,
      group: '/',
      shape,
      dims,
      dtype: v.type,
      attributes: attrs,
      ...cf,
      isNumeric,
      isCoordinate: shape.length === 1 && (dimNameSet.has(v.name) || isLikelyCoordinateName(v.name)),
      readSlice2D:
        isNumeric && shape.length >= 2
          ? async (req) => extractFlatSlice2D(loadFlat(), shape, req)
          : undefined,
      readValues1D: isNumeric
        ? async (maxLen = 200_000) => {
            const flat = loadFlat()
            return flat.length > maxLen ? flat.subarray(0, maxLen) : flat
          }
        : undefined,
      readPreviewText: async () => {
        if (isChar) {
          return reader.getDataVariableAsString(v.name) ?? ''
        }
        const flat = loadFlat()
        const head = Array.from(flat.subarray(0, 64))
        return `[${head.join(', ')}${flat.length > 64 ? `, … (${flat.length} items)` : ''}]`
      },
    }
    variables.push(sciVar)
  }

  const coordCache = new Map<string, { values: Float64Array; units?: string; isTime?: boolean } | null>()
  const getCoord1D = async (name: string) => {
    if (coordCache.has(name)) return coordCache.get(name) ?? null
    const v =
      variables.find((x) => x.isNumeric && x.shape.length === 1 && x.name === name) ??
      variables.find((x) => x.isNumeric && x.shape.length === 1 && x.dims[0] === name && (x.isCoordinate || isLikelyCoordinateName(x.name))) ??
      variables.find((x) => x.isNumeric && x.shape.length === 1 && x.dims[0] === name)
    if (!v || !v.readValues1D) {
      coordCache.set(name, null)
      return null
    }
    try {
      const values = await v.readValues1D()
      const res = { values, units: v.units, isTime: isCfTimeUnits(v.units) || /^time/i.test(v.name) }
      coordCache.set(name, res)
      return res
    } catch {
      coordCache.set(name, null)
      return null
    }
  }

  return {
    kind: 'netcdf3',
    formatLabel: `NetCDF-3 (${reader.version})`,
    engineLabel: 'netcdfjs',
    fileName,
    fileSize: bytes.byteLength,
    dimensions,
    globalAttributes,
    groups: ['/'],
    variables,
    getCoord1D,
    getAuxLatLon2D: createAuxLatLonResolver(() => variables),
    dispose: () => {
      dataCache.clear()
      coordCache.clear()
    },
  }
}

// ── 2. NetCDF-4 / HDF5 Parser (`h5wasm`) ────────────────────────────────────

const INTERNAL_HDF5_ATTRS = new Set([
  'DIMENSION_LIST',
  'REFERENCE_LIST',
  'CLASS',
  'NAME',
  '_Netcdf4Dimid',
  '_Netcdf4Coordinates',
  '_NCProperties',
  'DIMENSION_LABELS',
])

let h5ModPromise: Promise<typeof import('h5wasm')> | null = null
let h5FileCounter = 0

async function loadH5Wasm() {
  if (!h5ModPromise) {
    h5ModPromise = (async () => {
      const mod = await import('h5wasm')
      await mod.ready
      return mod
    })()
  }
  return h5ModPromise
}

function readH5Attrs(entity: { attrs: Record<string, { value: unknown; dtype: unknown }> }): SciAttribute[] {
  const out: SciAttribute[] = []
  let attrsObj: Record<string, { value: unknown; dtype: unknown }>
  try {
    attrsObj = entity.attrs
  } catch {
    return out
  }
  for (const [name, attr] of Object.entries(attrsObj)) {
    let val: unknown
    try {
      val = attr.value
    } catch {
      val = '<unreadable>'
    }
    out.push({
      name,
      value: val,
      dtype: typeof attr.dtype === 'string' ? attr.dtype : undefined,
      internal: INTERNAL_HDF5_ATTRS.has(name),
    })
  }
  return out
}

function formatH5Dtype(
  dtype: unknown,
  metadata?: { type?: number; size?: number; signed?: boolean; enum_type?: { type?: number } },
): { label: string; isNumeric: boolean } {
  if (typeof dtype === 'string') {
    const clean = dtype.replace(/^[<>|=]/, '')
    const map: Record<string, string> = {
      // h5wasm Python struct codes (returned by metadata_to_dtype)
      b: 'int8',
      B: 'uint8',
      h: 'int16',
      H: 'uint16',
      i: 'int32',
      I: 'uint32',
      q: 'int64',
      Q: 'uint64',
      e: 'float16',
      f: 'float32',
      d: 'float64',
      // NumPy-style codes
      f2: 'float16',
      f4: 'float32',
      f8: 'float64',
      i1: 'int8',
      u1: 'uint8',
      i2: 'int16',
      u2: 'uint16',
      i4: 'int32',
      u4: 'uint32',
      i8: 'int64',
      u8: 'uint64',
      b1: 'bool',
    }
    if (map[clean]) return { label: map[clean], isNumeric: true }
    if (clean === 'c8') return { label: 'complex64', isNumeric: false }
    if (clean === 'c16') return { label: 'complex128', isNumeric: false }
    if (/^[ASUV]\d*$/i.test(clean)) return { label: 'string', isNumeric: false }
    if (dtype === 'Reference' || dtype === 'RegionReference') return { label: dtype, isNumeric: false }
    if (metadata?.enum_type) return { label: `enum(${metadata.size ?? 1}B)`, isNumeric: true }
    return { label: dtype, isNumeric: /^[fiu]\d/i.test(clean) }
  }
  if (Array.isArray(dtype)) {
    return { label: 'compound', isNumeric: false }
  }
  if (dtype && typeof dtype === 'object') {
    if ('compound_type' in dtype) return { label: 'compound', isNumeric: false }
    if ('array_type' in dtype) return { label: 'array', isNumeric: false }
  }
  if (metadata?.enum_type) return { label: `enum(${metadata.size ?? 1}B)`, isNumeric: true }
  return { label: 'opaque', isNumeric: false }
}

async function parseHdf5OrNetCdf4(bytes: Uint8Array, fileName: string): Promise<SciDataset> {
  const h5 = await loadH5Wasm()
  const fs = h5.FS
  if (!fs) throw new Error('h5wasm virtual filesystem failed to initialize')

  const memPath = `/mdr_sci_${++h5FileCounter}_${Date.now()}.h5`
  fs.writeFile(memPath, bytes)

  let file: InstanceType<typeof h5.File>
  try {
    file = new h5.File(memPath, 'r')
  } catch (err) {
    try {
      fs.unlink(memPath)
    } catch {
      // ignore
    }
    throw err
  }

  let closed = false
  const dispose = () => {
    if (closed) return
    closed = true
    try {
      file.close()
    } catch {
      // ignore
    }
    try {
      fs.unlink(memPath)
    } catch {
      // ignore
    }
  }

  try {
    const globalAttributes = readH5Attrs(file)
    const groups: string[] = ['/']
    const variables: SciVariable[] = []
    const dimMap = new Map<string, SciDimension>()
    let sawNetcdfSignals =
      globalAttributes.some((a) => a.name === '_NCProperties' || a.name.toLowerCase() === 'conventions') ||
      /\.(nc|nc4|cdf)$/i.test(fileName)

    const recordDim = (name: string, size: number, group: string) => {
      const key = `${group}|${name}`
      const existing = dimMap.get(key)
      if (!existing || size > existing.size) {
        dimMap.set(key, { name, size, group })
      }
    }

    // Recursively walk groups & datasets
    const walkGroup = (grp: InstanceType<typeof h5.Group>, groupPath: string) => {
      let keys: string[] = []
      try {
        keys = grp.keys()
      } catch {
        return
      }
      for (const key of keys) {
        let entity: unknown
        try {
          entity = grp.get(key)
        } catch {
          continue
        }
        if (!entity || typeof entity !== 'object') continue
        const obj = entity as { type?: string }
        if (obj.type === 'Group') {
          const subPath = groupPath === '/' ? `/${key}` : `${groupPath}/${key}`
          groups.push(subPath)
          walkGroup(entity as InstanceType<typeof h5.Group>, subPath)
        } else if (obj.type === 'Dataset') {
          const ds = entity as InstanceType<typeof h5.Dataset>
          const fullPath = groupPath === '/' ? `/${key}` : `${groupPath}/${key}`
          const shape = (ds.shape ?? []).map(Number)
          const attrs = readH5Attrs(ds)
          const cf = parseCfMetadataFromAttrs(attrs)
          const dtypeInfo = formatH5Dtype(ds.dtype, ds.metadata as { type?: number; size?: number; signed?: boolean; enum_type?: { type?: number } })

          // Detect NetCDF-4 pure dimension scale placeholder
          const classAttr = attrs.find((a) => a.name === 'CLASS')?.value
          const nameAttr = attrs.find((a) => a.name === 'NAME')?.value
          const isDimScale = String(classAttr ?? '').replace(/\0/g, '') === 'DIMENSION_SCALE'
          const isDimensionPlaceholder =
            typeof nameAttr === 'string' && nameAttr.startsWith('This is a netCDF dimension but not a netCDF variable')

          if (isDimScale || isDimensionPlaceholder || attrs.some((a) => a.name === 'DIMENSION_LIST' || a.name === '_Netcdf4Dimid')) {
            sawNetcdfSignals = true
          }

          if (isDimScale && shape.length === 1) {
            recordDim(key, shape[0], groupPath)
          }

          // Resolve dimension labels via HDF5 dimension scales
          let dimLabels: (string | null)[] = []
          try {
            dimLabels = ds.get_dimension_labels() ?? []
          } catch {
            dimLabels = []
          }

          const dims: string[] = shape.map((dimSize, axisIdx) => {
            const lbl = dimLabels[axisIdx]
            if (lbl && lbl.trim()) {
              recordDim(lbl.trim(), dimSize, groupPath)
              return lbl.trim()
            }
            try {
              const attached = ds.get_attached_scales(axisIdx)
              if (attached && attached.length > 0) {
                const scaleName = attached[0].split('/').filter(Boolean).pop()
                if (scaleName) {
                  recordDim(scaleName, dimSize, groupPath)
                  return scaleName
                }
              }
            } catch {
              // ignore
            }
            if (isDimScale && shape.length === 1) return key
            return `dim_${axisIdx}`
          })

          let filters: string[] | undefined
          try {
            const fl = ds.filters
            if (fl && fl.length > 0) {
              filters = fl.map((f) => f.name || `filter#${f.id}`)
            }
          } catch {
            // ignore
          }

          const readSlice2D =
            dtypeInfo.isNumeric && shape.length >= 2
              ? async (req: SciSliceRequest): Promise<SciSliceRaw> => {
                  if (closed) throw new Error('Dataset already disposed')
                  const ranges: ([] | [number, number])[] = shape.map((s, d) => {
                    if (d === req.yDim || d === req.xDim) return []
                    const idx = Math.max(0, Math.min(s - 1, req.fixedIndices[d] ?? 0))
                    return [idx, idx + 1]
                  })
                  const sliced = ds.slice(ranges)
                  const flat = toFloat64Array(sliced)
                  const rows = shape[req.yDim]
                  const cols = shape[req.xDim]
                  if (req.yDim < req.xDim && flat.length >= rows * cols) {
                    return { rows, cols, raw: flat.length === rows * cols ? flat : flat.subarray(0, rows * cols) }
                  }
                  // Transposed (yDim > xDim): HDF5 returned [cols, rows] in ascending axis order
                  const transposed = new Float64Array(rows * cols)
                  for (let r = 0; r < rows; r++) {
                    for (let c = 0; c < cols; c++) {
                      transposed[r * cols + c] = flat[c * rows + r] ?? NaN
                    }
                  }
                  return { rows, cols, raw: transposed }
                }
              : undefined

          const readValues1D = dtypeInfo.isNumeric
            ? async (maxLen = 200_000): Promise<Float64Array> => {
                if (closed) throw new Error('Dataset already disposed')
                if (shape.length === 0) {
                  return toFloat64Array(ds.value)
                }
                if (shape.length === 1) {
                  const limit = Math.min(shape[0], maxLen)
                  const data = limit < shape[0] ? ds.slice([[0, limit]]) : ds.value
                  return toFloat64Array(data)
                }
                const total = shape.reduce((a, b) => a * b, 1)
                if (total <= maxLen) {
                  return toFloat64Array(ds.value)
                }
                // Slice first block for huge ND array preview
                const ranges: [number, number][] = shape.map((s, i) => (i < shape.length - 1 ? [0, 1] : [0, Math.min(s, maxLen)]))
                return toFloat64Array(ds.slice(ranges))
              }
            : undefined

          const readPreviewText = async (): Promise<string> => {
            if (closed) return ''
            const total = shape.reduce((a, b) => a * b, 1)
            const val = total > 256 && shape.length === 1 ? ds.slice([[0, 256]]) : total > 256 ? null : ds.value
            if (val === null) return `(${dtypeInfo.label} dataset, shape [${shape.join(' × ')}])`
            return formatAttrValue(val, 4000)
          }

          variables.push({
            id: fullPath,
            name: key,
            group: groupPath,
            shape,
            dims,
            dtype: dtypeInfo.label,
            attributes: attrs,
            ...cf,
            filters,
            isDimensionPlaceholder,
            isCoordinate: !isDimensionPlaceholder && shape.length === 1 && (isDimScale || isLikelyCoordinateName(key)),
            isNumeric: dtypeInfo.isNumeric,
            readSlice2D,
            readValues1D,
            readPreviewText,
          })
        }
      }
    }

    walkGroup(file, '/')

    const dimensions = Array.from(dimMap.values())
    const coordCache = new Map<string, { values: Float64Array; units?: string; isTime?: boolean } | null>()
    const getCoord1D = async (name: string) => {
      if (coordCache.has(name)) return coordCache.get(name) ?? null
      const v =
        variables.find(
          (x) => !x.isDimensionPlaceholder && x.isNumeric && x.shape.length === 1 && (x.name === name || x.id === name),
        ) ??
        variables.find(
          (x) =>
            !x.isDimensionPlaceholder &&
            x.isNumeric &&
            x.shape.length === 1 &&
            x.dims[0] === name &&
            (x.isCoordinate || isLikelyCoordinateName(x.name)),
        ) ??
        variables.find(
          (x) => !x.isDimensionPlaceholder && x.isNumeric && x.shape.length === 1 && x.dims[0] === name,
        )
      if (!v || !v.readValues1D) {
        coordCache.set(name, null)
        return null
      }
      try {
        const values = await v.readValues1D()
        const res = { values, units: v.units, isTime: isCfTimeUnits(v.units) || /^time/i.test(v.name) }
        coordCache.set(name, res)
        return res
      } catch {
        coordCache.set(name, null)
        return null
      }
    }

    const kind = sawNetcdfSignals ? 'netcdf4' : 'hdf5'
    let libver = ''
    try {
      const lv = file.libver
      if (lv) libver = ` · ${lv[0]}`
    } catch {
      // ignore
    }

    return {
      kind,
      formatLabel: kind === 'netcdf4' ? `NetCDF-4 / HDF5${libver}` : `HDF5${libver}`,
      engineLabel: 'h5wasm (libhdf5)',
      fileName,
      fileSize: bytes.byteLength,
      dimensions,
      globalAttributes,
      groups,
      variables,
      getCoord1D,
      getAuxLatLon2D: createAuxLatLonResolver(() => variables),
      dispose: () => {
        coordCache.clear()
        dispose()
      },
    }
  } catch (err) {
    dispose()
    throw err
  }
}

// ── 3. GeoTIFF / Scientific TIFF Parser (`geotiff`) ─────────────────────────

function sampleFormatLabel(sampleFormat: number, bits: number): string {
  if (sampleFormat === 3) return `float${bits}`
  if (sampleFormat === 2) return `int${bits}`
  return `uint${bits}`
}

async function parseGeoTiff(bytes: Uint8Array, fileName: string): Promise<SciDataset> {
  const { fromArrayBuffer } = await import('geotiff')
  const ab = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : bytes.slice().buffer

  const tiff = await fromArrayBuffer(ab)
  const imageCount = await tiff.getImageCount()
  if (imageCount <= 0) throw new Error('GeoTIFF contains no image directories')

  const primary = await tiff.getImage(0)
  const width = primary.getWidth()
  const height = primary.getHeight()
  const samples = primary.getSamplesPerPixel()
  const geoKeys = primary.getGeoKeys() ?? {}
  const fileDir = primary.getFileDirectory()
  const gdalNoData = primary.getGDALNoData()
  const gdalMeta = await primary.getGDALMetadata(null).catch(() => null)

  let origin: [number, number] | undefined
  let resolution: [number, number] | undefined
  let bbox: [number, number, number, number] | undefined
  try {
    const o = primary.getOrigin()
    if (o && o.length >= 2) origin = [o[0], o[1]]
  } catch {
    // non-georeferenced TIFF
  }
  try {
    const r = primary.getResolution()
    if (r && r.length >= 2) resolution = [r[0], r[1]]
  } catch {
    // ignore
  }
  try {
    const b = primary.getBoundingBox()
    if (b && b.length >= 4) bbox = [b[0], b[1], b[2], b[3]]
  } catch {
    // ignore
  }

  const epsgRaw = geoKeys.ProjectedCSTypeGeoKey || geoKeys.GeographicTypeGeoKey
  const epsg = typeof epsgRaw === 'number' && epsgRaw > 0 && epsgRaw !== 32767 ? epsgRaw : undefined
  const isGeographic =
    geoKeys.GTModelTypeGeoKey === 2 ||
    (!!geoKeys.GeographicTypeGeoKey && !geoKeys.ProjectedCSTypeGeoKey) ||
    (bbox ? Math.abs(bbox[0]) <= 180 && Math.abs(bbox[2]) <= 180 && Math.abs(bbox[1]) <= 90 && Math.abs(bbox[3]) <= 90 : false)
  const crsCitation = geoKeys.GTCitationGeoKey || geoKeys.PCSCitationGeoKey || geoKeys.GeogCitationGeoKey
  const crsLabel = epsg
    ? `EPSG:${epsg}${crsCitation ? ` (${String(crsCitation).replace(/\|+$/, '')})` : ''}`
    : crsCitation
      ? String(crsCitation).replace(/\|+$/, '')
      : undefined

  const geo: SciGeoInfo | undefined =
    origin || bbox || crsLabel
      ? {
          crsLabel,
          epsg,
          origin,
          resolution,
          bbox,
          isGeographic,
          pixelIsArea: primary.pixelIsArea(),
          xUnits: isGeographic ? '°E' : 'm',
          yUnits: isGeographic ? '°N' : 'm',
        }
      : undefined

  // Build global attributes from TIFF FileDirectory + GeoKeys + GDAL metadata
  const globalAttributes: SciAttribute[] = [
    { name: 'ImageWidth', value: width },
    { name: 'ImageLength', value: height },
    { name: 'SamplesPerPixel', value: samples },
    { name: 'IFDCount', value: imageCount },
  ]
  if (crsLabel) globalAttributes.push({ name: 'CRS', value: crsLabel })
  if (bbox) globalAttributes.push({ name: 'BoundingBox', value: bbox })
  if (origin) globalAttributes.push({ name: 'Origin', value: origin })
  if (resolution) globalAttributes.push({ name: 'PixelResolution', value: resolution })
  if (gdalNoData !== null) globalAttributes.push({ name: 'GDAL_NODATA', value: gdalNoData })

  for (const [k, v] of Object.entries(geoKeys)) {
    if (v !== undefined && v !== null) {
      globalAttributes.push({ name: `GeoKey:${k}`, value: v })
    }
  }
  const interestingTags = [
    'BitsPerSample',
    'Compression',
    'PhotometricInterpretation',
    'SampleFormat',
    'PlanarConfiguration',
    'Software',
    'DateTime',
    'ImageDescription',
    'Artist',
  ]
  const fdRec = fileDir as unknown as Record<string, unknown>
  for (const tag of interestingTags) {
    if (fdRec[tag] !== undefined) {
      globalAttributes.push({ name: `TIFF:${tag}`, value: fdRec[tag] })
    }
  }
  if (gdalMeta) {
    for (const [k, v] of Object.entries(gdalMeta)) {
      globalAttributes.push({ name: `GDAL:${k}`, value: v })
    }
  }

  const dimensions: SciDimension[] = [
    { name: isGeographic ? 'lat' : 'y', size: height, group: '/' },
    { name: isGeographic ? 'lon' : 'x', size: width, group: '/' },
  ]
  if (samples > 1) dimensions.push({ name: 'band', size: samples, group: '/' })

  const yDimName = isGeographic ? 'lat' : 'y'
  const xDimName = isGeographic ? 'lon' : 'x'

  // Lazy coordinate arrays derived from affine GeoTransform
  const buildXCoords = (): Float64Array => {
    const arr = new Float64Array(width)
    if (origin && resolution) {
      const half = primary.pixelIsArea() ? 0.5 : 0
      for (let c = 0; c < width; c++) arr[c] = origin[0] + (c + half) * resolution[0]
    } else if (bbox) {
      const step = (bbox[2] - bbox[0]) / Math.max(1, width)
      for (let c = 0; c < width; c++) arr[c] = bbox[0] + (c + 0.5) * step
    } else {
      for (let c = 0; c < width; c++) arr[c] = c
    }
    return arr
  }

  const buildYCoords = (): Float64Array => {
    const arr = new Float64Array(height)
    if (origin && resolution) {
      const half = primary.pixelIsArea() ? 0.5 : 0
      for (let r = 0; r < height; r++) arr[r] = origin[1] + (r + half) * resolution[1]
    } else if (bbox) {
      const step = (bbox[1] - bbox[3]) / Math.max(1, height)
      for (let r = 0; r < height; r++) arr[r] = bbox[3] + (r + 0.5) * step
    } else {
      for (let r = 0; r < height; r++) arr[r] = r
    }
    return arr
  }

  const variables: SciVariable[] = []
  const bandCache = new Map<string, Float64Array>()

  // Add individual IFDs (primary = IFD 0, plus extra sub-images if multi-page TIFF)
  const maxIfds = Math.min(imageCount, 12)
  for (let ifdIdx = 0; ifdIdx < maxIfds; ifdIdx++) {
    const img = ifdIdx === 0 ? primary : await tiff.getImage(ifdIdx)
    const w = img.getWidth()
    const h = img.getHeight()
    const spp = img.getSamplesPerPixel()
    const grp = ifdIdx === 0 ? '/' : `/IFD_${ifdIdx}`
    const nd = img.getGDALNoData()
    const photo = Number((img.getFileDirectory() as unknown as Record<string, unknown>).PhotometricInterpretation ?? 1)
    const bits0 = img.getBitsPerSample(0) || 8
    const sf0 = img.getSampleFormat(0) || 1

    // Add true-color RGB composite layer when image is 3+ band uint8/RGB
    if (spp >= 3 && (photo === 2 || (bits0 === 8 && sf0 === 1))) {
      variables.push({
        id: `${grp === '/' ? '' : grp}/RGB_Composite`,
        name: ifdIdx === 0 ? 'RGB Composite' : `IFD ${ifdIdx} RGB`,
        group: grp,
        shape: [h, w],
        dims: [yDimName, xDimName],
        dtype: `rgb(${bits0}-bit)`,
        attributes: [
          { name: 'Bands', value: spp },
          { name: 'PhotometricInterpretation', value: photo },
        ],
        fillValues: [],
        flagMap: new Map(),
        isNumeric: true,
        isRgbComposite: true,
        readSlice2D: async () => {
          const rasters = await img.readRasters({ samples: [0, 1, 2] })
          const rBand = rasters[0]
          const gBand = rasters[1]
          const bBand = rasters[2]
          const rgba = new Uint8ClampedArray(w * h * 4)
          const raw = new Float64Array(w * h)
          // Auto-normalize non-8bit RGB channels
          let scale = 1
          if (bits0 > 8) {
            let maxV = 1
            for (let i = 0; i < rBand.length; i += Math.max(1, Math.floor(rBand.length / 4096))) {
              if (rBand[i] > maxV) maxV = rBand[i]
              if (gBand[i] > maxV) maxV = gBand[i]
              if (bBand[i] > maxV) maxV = bBand[i]
            }
            scale = 255 / maxV
          }
          for (let i = 0; i < w * h; i++) {
            const r = Math.min(255, Math.max(0, Math.round(rBand[i] * scale)))
            const g = Math.min(255, Math.max(0, Math.round(gBand[i] * scale)))
            const b = Math.min(255, Math.max(0, Math.round(bBand[i] * scale)))
            rgba[i * 4] = r
            rgba[i * 4 + 1] = g
            rgba[i * 4 + 2] = b
            rgba[i * 4 + 3] = 255
            raw[i] = 0.299 * r + 0.587 * g + 0.114 * b
          }
          return { rows: h, cols: w, raw, rgba }
        },
      })
    }

    for (let s = 0; s < spp; s++) {
      const bits = img.getBitsPerSample(s) || bits0
      const sf = img.getSampleFormat(s) || sf0
      const dtype = sampleFormatLabel(sf, bits)
      const bandMeta = await img.getGDALMetadata(s).catch(() => null)
      const bandAttrs: SciAttribute[] = [
        { name: 'BandIndex', value: s + 1 },
        { name: 'BitsPerSample', value: bits },
        { name: 'SampleFormat', value: dtype },
      ]
      if (nd !== null) bandAttrs.push({ name: 'GDAL_NODATA', value: nd })
      if (bandMeta) {
        for (const [k, v] of Object.entries(bandMeta)) bandAttrs.push({ name: k, value: v })
      }
      const cf = parseCfMetadataFromAttrs(bandAttrs)
      const cacheKey = `${ifdIdx}:${s}`
      const bandName = spp === 1 && ifdIdx === 0 ? 'Band 1' : ifdIdx === 0 ? `Band ${s + 1}` : `IFD ${ifdIdx} · Band ${s + 1}`

      variables.push({
        id: `${grp === '/' ? '' : grp}/band_${s + 1}`,
        name: bandName,
        group: grp,
        shape: [h, w],
        dims: [yDimName, xDimName],
        dtype,
        attributes: bandAttrs,
        ...cf,
        fillValues: nd !== null ? Array.from(new Set([...cf.fillValues, nd])) : cf.fillValues,
        isNumeric: true,
        readSlice2D: async (req) => {
          let flat = bandCache.get(cacheKey)
          if (!flat) {
            const rasters = await img.readRasters({ samples: [s] })
            flat = toFloat64Array(rasters[0])
            bandCache.set(cacheKey, flat)
          }
          if (req.yDim === 0 && req.xDim === 1) {
            return { rows: h, cols: w, raw: flat }
          }
          return extractFlatSlice2D(flat, [h, w], req)
        },
      })
    }
  }

  let xCache: Float64Array | null = null
  let yCache: Float64Array | null = null
  const getCoord1D = async (name: string) => {
    if (name === xDimName || name === 'x' || name === 'lon') {
      if (!xCache) xCache = buildXCoords()
      return { values: xCache, units: geo?.xUnits }
    }
    if (name === yDimName || name === 'y' || name === 'lat') {
      if (!yCache) yCache = buildYCoords()
      return { values: yCache, units: geo?.yUnits }
    }
    return null
  }

  const groups = Array.from(new Set(variables.map((v) => v.group)))

  return {
    kind: 'geotiff',
    formatLabel: geo?.crsLabel ? `GeoTIFF · ${geo.crsLabel}` : geo ? 'GeoTIFF' : 'Scientific TIFF',
    engineLabel: 'geotiff.js',
    fileName,
    fileSize: bytes.byteLength,
    dimensions,
    globalAttributes,
    groups,
    variables,
    geo,
    getCoord1D,
    getAuxLatLon2D: async () => null,
    dispose: () => {
      bandCache.clear()
      xCache = null
      yCache = null
    },
  }
}

// ── Unified Entrypoint ──────────────────────────────────────────────────────

export async function parseScientificDataset(bytes: Uint8Array, fileName: string): Promise<SciDataset> {
  const magic = detectSciMagic(bytes)
  if (magic === 'hdf5') {
    return parseHdf5OrNetCdf4(bytes, fileName)
  }
  if (magic === 'netcdf3') {
    return parseNetCdf3(bytes, fileName)
  }
  if (magic === 'geotiff') {
    return parseGeoTiff(bytes, fileName)
  }
  if (magic === 'netcdf3-cdf5') {
    throw new Error(
      '检测到 NetCDF-3 64-bit Data (CDF-5) 格式。当前浏览器纯 JS 解析器支持 NetCDF-3 Classic / 64-bit Offset 以及 NetCDF-4 / HDF5；可用 nccopy -k nc4 转为 NetCDF-4 后秒开。',
    )
  }
  if (magic === 'hdf4') {
    throw new Error(
      '检测到旧版 HDF4 格式（魔数 0E 03 13 01）。目前原生支持 NetCDF-3、NetCDF-4 / HDF5 与 GeoTIFF；建议使用 h4toh5 或 gdal_translate 转换为 HDF5 / NetCDF-4 / GeoTIFF 后打开。',
    )
  }

  // Fallback by extension if magic wasn't recognized cleanly (e.g., HDF5 with user-block offset at 512/1024/2048 bytes)
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  if (ext === 'tif' || ext === 'tiff' || ext === 'geotiff' || ext === 'gtiff') {
    return parseGeoTiff(bytes, fileName)
  }
  if (ext === 'nc' || ext === 'nc4' || ext === 'h5' || ext === 'hdf5' || ext === 'he5' || ext === 'cdf') {
    // HDF5 spec allows an optional user block of 512 * 2^k bytes before the superblock signature
    for (let off = 512; off <= Math.min(bytes.length - 8, 65536); off *= 2) {
      if (detectSciMagic(bytes.subarray(off, off + 8)) === 'hdf5') {
        return parseHdf5OrNetCdf4(bytes, fileName)
      }
    }
    throw new Error(`无法识别的科学数据文件头（前 8 字节: ${Array.from(bytes.subarray(0, 8)).map((b) => b.toString(16).padStart(2, '0')).join(' ')}）。请确认文件未损坏且为 NetCDF-3 / NetCDF-4 / HDF5 / GeoTIFF。`)
  }
  throw new Error(`不支持的科学数据格式：${fileName}`)
}
