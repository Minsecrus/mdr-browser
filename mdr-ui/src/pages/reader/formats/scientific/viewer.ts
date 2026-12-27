/**
 * Interactive Scientific Raster & Multidimensional Array Viewer for mdr://reader.
 * Features:
 *  - NetCDF-3 / NetCDF-4 / HDF5 / GeoTIFF unified inspector (Panoply / ncdump -h style)
 *  - HiDPI 2D Pseudocolor Heatmap & RGB Composite Canvas with zoom/pan, flip, 8 colormaps, log scale
 *  - CF-convention scale_factor/add_offset/_FillValue/flag_meanings + 1D/2D Lat-Lon & GeoTransform hover probe
 *  - Multi-dimensional hyperslab slice sliders + axis swap + slice animation
 *  - Click-to-inspect Row/Col 1D cross-section profile + dedicated 1D Line Plot mode
 *  - Paginated Data Table + Variable/Global Attributes + ncdump -h CDL header
 *  - Same-directory / multi-file Series Playback across hundreds of files (e.g. 576 monthly NSIDC .nc files)
 *  - Export PNG (with colorbar legend), Export CSV, and Pin Figure integration
 */

import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { formatBytes } from '../../file-source'
import type { FormatContext, ReaderFileSource, ReaderTocItem, ViewerHandle } from '../../types'
import { SCI_COLORMAPS, colormapGradientCss, getColormap } from './colormaps'
import {
  computeStats,
  formatAttrValue,
  formatCdlHeader,
  formatCfTimeValue,
  formatSciNumber,
  pickDefaultVariable,
  suggestColormapForVariable,
  unpackSlice,
  type SciCoord2D,
  type SciDataset,
  type SciVariable,
  type UnpackedSlice,
} from './model'
import { parseScientificDataset } from './parsers'
import './scientific.css'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const SCI_EXT_RE = /\.(nc|nc4|cdf|h5|hdf5|he5|tif|tiff|geotiff|gtiff)$/i

function extractDateHint(name: string): string | null {
  // Match YYYYMM or YYYYMMDD or YYYY-MM-DD in common earth-science filenames (e.g. sic_psn25_197811_n07_v06r00.nc)
  const ymd = /(?:^|[^0-9])((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/.exec(name)
  if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`
  const ym = /(?:^|[^0-9])((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])(?:[^0-9]|$)/.exec(name)
  if (ym) return `${ym[1]}-${ym[2]}`
  return null
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 3000)
}

function downloadText(text: string, filename: string, mime = 'text/csv;charset=utf-8') {
  downloadBlob(new Blob([text], { type: mime }), filename)
}

interface SeriesEntry {
  name: string
  path?: string
  source?: ReaderFileSource
  size?: number
}

type ViewTab = 'map' | 'plot1d' | 'table' | 'cdl'
type RangeMode = 'auto' | 'p2-98' | 'manual'

export async function renderScientific(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  ctx.setStatus(`正在解析 ${ctx.file.name}…`)
  ctx.container.innerHTML = `<div class="mdr-container" style="padding:32px;text-align:center"><div class="mdr-muted">正在打开 ${esc(ctx.file.name)}…</div></div>`

  let destroyed = false
  let dataset: SciDataset | null = null
  let activeSource: ReaderFileSource = ctx.file

  const initialBytes = await ctx.file.readAll()
  if (destroyed) return { destroy() {} }
  dataset = await parseScientificDataset(initialBytes, ctx.file.name)
  if (destroyed) {
    dataset.dispose()
    return { destroy() {} }
  }

  // ── Viewer State ──────────────────────────────────────────────────────────
  let selectedVar: SciVariable | null = pickDefaultVariable(dataset)
  let viewTab: ViewTab = selectedVar && selectedVar.shape.length >= 2 && selectedVar.isNumeric ? 'map' : selectedVar?.shape.length === 1 && selectedVar.isNumeric ? 'plot1d' : 'table'
  let searchQuery = ''
  let showInternalAttrs = false

  // Visualization controls
  let cmapId = suggestColormapForVariable(selectedVar, dataset.fileName)
  let invertCmap = false
  let rangeMode: RangeMode = 'p2-98'
  let manualMin = 0
  let manualMax = 1
  let logScale = false
  let applyCfScale = true
  let maskFillAndFlags = true
  let smoothInterp = false
  let flipY = false
  let flipX = false
  let userTouchedFlipY = false
  let lockRangeAcrossSeries = false

  // Slice & axis state for selected variable
  let yDim = 0
  let xDim = 1
  let fixedIndices: number[] = []
  let sliceAnimTimer: number | null = null
  let sliceAnimDim = -1

  // Loaded data cache for active variable
  let currentUnpacked: UnpackedSlice | null = null
  let current1DValues: Float64Array | null = null
  let current1DCoord: { values: Float64Array; units?: string; isTime?: boolean } | null = null
  let currentYCoord: { values: Float64Array; units?: string; isTime?: boolean } | null = null
  let currentXCoord: { values: Float64Array; units?: string; isTime?: boolean } | null = null
  let currentAuxLatLon: SciCoord2D | null = null
  let loadSeq = 0

  // Canvas zoom / pan / offscreen raster cache
  let zoom = 1
  let panX = 0
  let panY = 0
  let offscreenCanvas: HTMLCanvasElement | null = null
  let hoverRC: [number, number] | null = null
  let pinnedRC: [number, number] | null = null
  let showProfileDrawer = false
  let profileAxis: 'row' | 'col' = 'row'

  // Table pagination offset (for large 2D slices)
  let tblRowOffset = 0
  let tblColOffset = 0
  const TBL_PAGE_ROWS = 80
  const TBL_PAGE_COLS = 24

  // Sibling / multi-file series state
  let seriesEntries: SeriesEntry[] = []
  let seriesIndex = -1
  let seriesPlayTimer: number | null = null
  let seriesFps = 4
  let seriesLoading = false
  const seriesCache = new Map<number, Uint8Array>()

  const buildSeriesList = async () => {
    const extLower = activeSource.ext.toLowerCase()
    const isHdfFamily = /^(nc|nc4|cdf|h5|hdf5|he5)$/.test(extLower)
    const isTiffFamily = /^(tif|tiff|geotiff|gtiff)$/.test(extLower)

    if (ctx.extraFiles && ctx.extraFiles.length > 1) {
      const matched = ctx.extraFiles
        .filter((f) => SCI_EXT_RE.test(f.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      if (matched.length > 1) {
        seriesEntries = matched.map((f) => ({ name: f.name, path: f.path, source: f, size: f.size }))
        seriesIndex = Math.max(
          0,
          seriesEntries.findIndex((e) => e.name === activeSource.name),
        )
        return
      }
    }

    const sibs = (await ctx.getSiblingFiles?.().catch(() => [])) ?? []
    const filtered = sibs
      .filter((f) => {
        if (f.isDir || !SCI_EXT_RE.test(f.name)) return false
        const fe = f.name.toLowerCase().split('.').pop() ?? ''
        if (isHdfFamily) return /^(nc|nc4|cdf|h5|hdf5|he5)$/.test(fe)
        if (isTiffFamily) return /^(tif|tiff|geotiff|gtiff)$/.test(fe)
        return true
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))

    if (filtered.length > 1) {
      seriesEntries = filtered.map((f) => ({ name: f.name, path: f.path, size: f.size }))
      seriesIndex = seriesEntries.findIndex(
        (e) =>
          (activeSource.path && e.path?.toLowerCase() === activeSource.path.toLowerCase()) ||
          e.name.toLowerCase() === activeSource.name.toLowerCase(),
      )
      if (seriesIndex < 0) seriesIndex = 0
    } else {
      seriesEntries = []
      seriesIndex = -1
    }
  }

  // ── Root Layout & Top Format Toolbar ─────────────────────────────────────
  ctx.toolbarSlot.innerHTML = `
    <div class="mdr-segmented" id="sci-view-tabs" style="padding:2px">
      <button type="button" data-vt="map" style="height:24px;padding:0 9px;font-size:12px">热力图</button>
      <button type="button" data-vt="plot1d" style="height:24px;padding:0 9px;font-size:12px">曲线</button>
      <button type="button" data-vt="table" style="height:24px;padding:0 9px;font-size:12px">数据/属性</button>
      <button type="button" data-vt="cdl" style="height:24px;padding:0 9px;font-size:12px">元信息</button>
    </div>
    <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="sci-btn-png" title="导出当前视图为 PNG">导出 PNG</button>
    <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="sci-btn-csv" title="导出当前切片/数组为 CSV">导出 CSV</button>
    <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="sci-btn-pin" title="钉住当前图像以便跨页对照">图钉</button>
  `

  ctx.container.innerHTML = `
    <div class="sci-root">
      <aside class="sci-side">
        <div class="sci-side-head">
          <div class="sci-summary-badges" id="sci-badges"></div>
          <input class="mdr-input" id="sci-search" type="search" placeholder="筛选变量 / 维度…" style="height:28px;font-size:12px;padding:0 8px" />
        </div>
        <div class="sci-side-body" id="sci-side-body"></div>
      </aside>
      <section class="sci-main">
        <div class="sci-bar series" id="sci-series-bar" hidden></div>
        <div class="sci-bar" id="sci-slice-bar" hidden></div>
        <div class="sci-bar" id="sci-ctrl-bar" hidden></div>
        <div class="sci-viewport" id="sci-viewport"></div>
        <div class="sci-stats-bar" id="sci-stats-bar" hidden></div>
      </section>
    </div>
  `

  const badgesEl = ctx.container.querySelector<HTMLElement>('#sci-badges')!
  const searchInput = ctx.container.querySelector<HTMLInputElement>('#sci-search')!
  const sideBodyEl = ctx.container.querySelector<HTMLElement>('#sci-side-body')!
  const seriesBarEl = ctx.container.querySelector<HTMLElement>('#sci-series-bar')!
  const sliceBarEl = ctx.container.querySelector<HTMLElement>('#sci-slice-bar')!
  const ctrlBarEl = ctx.container.querySelector<HTMLElement>('#sci-ctrl-bar')!
  const viewportEl = ctx.container.querySelector<HTMLElement>('#sci-viewport')!
  const statsBarEl = ctx.container.querySelector<HTMLElement>('#sci-stats-bar')!

  const cleanupCanvasObservers: (() => void)[] = []
  const clearCanvasObservers = () => {
    while (cleanupCanvasObservers.length) cleanupCanvasObservers.pop()?.()
  }

  // ── Helper: Active Min/Max Color Scale ────────────────────────────────────
  const getEffectiveRange = (u: UnpackedSlice): [number, number] => {
    let lo: number
    let hi: number
    if (rangeMode === 'manual') {
      lo = manualMin
      hi = manualMax
    } else if (rangeMode === 'p2-98' && Number.isFinite(u.stats.p2) && Number.isFinite(u.stats.p98) && u.stats.p98 > u.stats.p2) {
      lo = u.stats.p2
      hi = u.stats.p98
    } else {
      lo = u.stats.min
      hi = u.stats.max
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
    if (lo === hi) return [lo - 0.5, hi + 0.5]
    if (lo > hi) return [hi, lo]
    return [lo, hi]
  }

  // ── Helper: Configure Default Slice Axes for Variable ────────────────────
  const initAxesForVar = (v: SciVariable | null) => {
    stopSliceAnim()
    if (!v || v.shape.length < 2) {
      yDim = 0
      xDim = 1
      fixedIndices = []
      return
    }
    const rank = v.shape.length
    // Pick last two non-singleton dims if possible, otherwise last two dims
    const nonSingle = v.shape.map((s, i) => (s > 1 ? i : -1)).filter((i) => i >= 0)
    if (nonSingle.length >= 2) {
      yDim = nonSingle[nonSingle.length - 2]
      xDim = nonSingle[nonSingle.length - 1]
    } else {
      yDim = rank - 2
      xDim = rank - 1
    }
    fixedIndices = v.shape.map(() => 0)
    tblRowOffset = 0
    tblColOffset = 0
  }

  const stopSliceAnim = () => {
    if (sliceAnimTimer !== null) {
      window.clearInterval(sliceAnimTimer)
      sliceAnimTimer = null
      sliceAnimDim = -1
    }
  }

  const stopSeriesPlay = () => {
    if (seriesPlayTimer !== null) {
      window.clearInterval(seriesPlayTimer)
      seriesPlayTimer = null
    }
  }

  // ── Update TOC & Left Inspector ──────────────────────────────────────────
  const syncToc = () => {
    if (!dataset) return
    const toc: ReaderTocItem[] = [
      { id: 'sci:cdl', label: `概览 / ncdump -h (${dataset.formatLabel})`, depth: 0 },
    ]
    for (const v of dataset.variables) {
      if (v.isDimensionPlaceholder) continue
      const shapeTxt = v.shape.length ? `[${v.shape.join('×')}]` : 'scalar'
      toc.push({
        id: `sci:var:${v.id}`,
        label: `${v.name} ${shapeTxt}`,
        depth: v.isCoordinate ? 1 : 0,
      })
    }
    ctx.setToc(toc)
  }

  const renderSidebar = () => {
    if (!dataset) return
    const dataVars = dataset.variables.filter((v) => !v.isDimensionPlaceholder && !v.isCoordinate)
    const coordVars = dataset.variables.filter((v) => !v.isDimensionPlaceholder && v.isCoordinate)

    badgesEl.innerHTML = `
      <span class="sci-badge accent">${esc(dataset.formatLabel)}</span>
      <span class="sci-badge mdr-num">${formatBytes(dataset.fileSize)}</span>
      <span class="sci-badge mdr-num">${dataVars.length + coordVars.length} 变量 · ${dataset.dimensions.length} 维度</span>
      ${dataset.geo?.epsg ? `<span class="sci-badge mdr-num">EPSG:${dataset.geo.epsg}</span>` : ''}
    `

    const q = searchQuery.trim().toLowerCase()
    const matchVar = (v: SciVariable) =>
      !q ||
      v.name.toLowerCase().includes(q) ||
      v.id.toLowerCase().includes(q) ||
      (v.longName?.toLowerCase().includes(q) ?? false) ||
      (v.standardName?.toLowerCase().includes(q) ?? false)

    const renderVarBtn = (v: SciVariable) => {
      const active = selectedVar?.id === v.id
      const rankTag = v.isRgbComposite ? 'RGB' : v.shape.length >= 2 ? `${v.shape.length}D` : v.shape.length === 1 ? '1D' : '0D'
      const shapeStr = v.shape.length ? `[${v.shape.join(' × ')}]` : 'scalar'
      const groupPrefix = v.group && v.group !== '/' ? `${v.group}/` : ''
      return `
        <button type="button" class="sci-var-item ${active ? 'active' : ''}" data-var="${esc(v.id)}" title="${esc(v.longName || v.id)}">
          <div class="sci-var-top">
            <span class="sci-var-name">${esc(groupPrefix + v.name)}</span>
            <span class="sci-var-tag mdr-num">${rankTag}</span>
          </div>
          <div class="sci-var-sub">
            <span class="mdr-mono">${esc(v.dtype)} ${shapeStr}</span>
            ${v.units ? `<span>· ${esc(v.units)}</span>` : ''}
          </div>
        </button>
      `
    }

    const filteredData = dataVars.filter(matchVar)
    const filteredCoords = coordVars.filter(matchVar)
    const filteredDims = dataset.dimensions.filter((d) => !q || d.name.toLowerCase().includes(q))

    // Selected variable quick metadata summary
    const selAttrs = (selectedVar?.attributes ?? []).filter((a) => showInternalAttrs || !a.internal)

    sideBodyEl.innerHTML = `
      ${
        filteredData.length
          ? `<div>
               <div class="sci-section-title"><span>数据变量</span><span class="mdr-num">${filteredData.length}</span></div>
               <div class="sci-var-list">${filteredData.map(renderVarBtn).join('')}</div>
             </div>`
          : ''
      }
      ${
        filteredCoords.length
          ? `<div>
               <div class="sci-section-title"><span>坐标 / 辅助变量</span><span class="mdr-num">${filteredCoords.length}</span></div>
               <div class="sci-var-list">${filteredCoords.map(renderVarBtn).join('')}</div>
             </div>`
          : ''
      }
      ${
        filteredDims.length
          ? `<div>
               <div class="sci-section-title"><span>维度 (Dimensions)</span><span class="mdr-num">${filteredDims.length}</span></div>
               <div class="sci-dim-chips">
                 ${filteredDims
                   .map(
                     (d) =>
                       `<span class="sci-dim-chip">${esc(d.name)} = ${d.size}${d.unlimited ? ' ∞' : ''}</span>`,
                   )
                   .join('')}
               </div>
             </div>`
          : ''
      }
      ${
        selectedVar && selAttrs.length
          ? `<div>
               <div class="sci-section-title"><span>当前变量属性</span><span class="mdr-num">${selAttrs.length}</span></div>
               <div class="sci-attr-mini">
                 ${selAttrs
                   .slice(0, 14)
                   .map(
                     (a) =>
                       `<div class="sci-attr-row"><span class="sci-attr-k">${esc(a.name)}</span><span class="sci-attr-v">${esc(formatAttrValue(a.value, 140))}</span></div>`,
                   )
                   .join('')}
                 ${selAttrs.length > 14 ? `<div class="mdr-muted" style="font-size:11px;padding-top:2px">另有 ${selAttrs.length - 14} 项属性，见「数据/属性」页</div>` : ''}
               </div>
             </div>`
          : ''
      }
    `
  }

  // ── Build Offscreen Raster ImageData for 2D Slice ────────────────────────
  const rebuildOffscreenRaster = () => {
    const u = currentUnpacked
    if (!u) {
      offscreenCanvas = null
      return
    }
    const { rows, cols, values, mask, rgba } = u
    const canvas = document.createElement('canvas')
    canvas.width = cols
    canvas.height = rows
    const c2d = canvas.getContext('2d')!
    const imgData = c2d.createImageData(cols, rows)
    const dst = imgData.data

    if (rgba && rgba.length === cols * rows * 4) {
      dst.set(rgba)
      c2d.putImageData(imgData, 0, 0)
      offscreenCanvas = canvas
      return
    }

    const lut = getColormap(cmapId).lut
    const [lo, hi] = getEffectiveRange(u)
    const useLog = logScale && hi > 0
    const logLo = useLog ? Math.log10(Math.max(1e-12, lo > 0 ? lo : hi * 1e-6)) : 0
    const logHi = useLog ? Math.log10(Math.max(1e-12, hi)) : 1
    const invSpan = useLog
      ? logHi > logLo
        ? 1 / (logHi - logLo)
        : 0
      : hi > lo
        ? 1 / (hi - lo)
        : 0

    for (let i = 0; i < rows * cols; i++) {
      const o = i * 4
      const m = mask[i]
      if (m === 2) {
        // CF Flag pixel (e.g., land / pole hole / coastline): clean muted slate tone
        dst[o] = 112
        dst[o + 1] = 120
        dst[o + 2] = 132
        dst[o + 3] = 225
        continue
      }
      if (m !== 0 || !Number.isFinite(values[i])) {
        // Fill / NaN: transparent so subtle checkerboard shows through
        dst[o] = 0
        dst[o + 1] = 0
        dst[o + 2] = 0
        dst[o + 3] = 0
        continue
      }

      let t: number
      if (useLog) {
        const v = values[i]
        t = v > 0 ? (Math.log10(v) - logLo) * invSpan : 0
      } else {
        t = (values[i] - lo) * invSpan
      }
      if (t < 0) t = 0
      else if (t > 1) t = 1
      if (invertCmap) t = 1 - t
      const idx = Math.round(t * 255) * 3
      dst[o] = lut[idx]
      dst[o + 1] = lut[idx + 1]
      dst[o + 2] = lut[idx + 2]
      dst[o + 3] = 255
    }

    c2d.putImageData(imgData, 0, 0)
    offscreenCanvas = canvas
  }

  // ── Draw 2D Canvas Stage ─────────────────────────────────────────────────
  let activeMapCanvas: HTMLCanvasElement | null = null
  let activeProbeEl: HTMLElement | null = null
  let activeCbarEl: HTMLElement | null = null
  let activeProfileCanvas: HTMLCanvasElement | null = null

  const getMapDrawRect = (cssW: number, cssH: number) => {
    const u = currentUnpacked
    if (!u || cssW <= 0 || cssH <= 0) return { dx: 0, dy: 0, dw: 1, dh: 1 }
    const pad = 28
    const availW = Math.max(32, cssW - pad * 2)
    const availH = Math.max(32, cssH - pad * 2)
    const baseScale = Math.min(availW / u.cols, availH / u.rows)
    const dw = u.cols * baseScale * zoom
    const dh = u.rows * baseScale * zoom
    const dx = (cssW - dw) / 2 + panX
    const dy = (cssH - dh) / 2 + panY
    return { dx, dy, dw, dh }
  }

  const clientToDataRC = (canvas: HTMLCanvasElement, clientX: number, clientY: number): [number, number] | null => {
    const u = currentUnpacked
    if (!u) return null
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    const { dx, dy, dw, dh } = getMapDrawRect(rect.width, rect.height)
    const nx = (x - dx) / dw
    const ny = (y - dy) / dh
    if (nx < 0 || nx >= 1 || ny < 0 || ny >= 1) return null
    const col = Math.min(u.cols - 1, Math.max(0, Math.floor((flipX ? 1 - nx : nx) * u.cols)))
    const row = Math.min(u.rows - 1, Math.max(0, Math.floor((flipY ? 1 - ny : ny) * u.rows)))
    return [row, col]
  }

  const formatCoordReadout = (r: number, c: number): string => {
    const parts: string[] = [`[r=${r}, c=${c}]`]
    if (currentAuxLatLon && r < currentAuxLatLon.rows && c < currentAuxLatLon.cols) {
      const idx = r * currentAuxLatLon.cols + c
      const lat = currentAuxLatLon.lat[idx]
      const lon = currentAuxLatLon.lon[idx]
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const latS = `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? 'N' : 'S'}`
        const lonS = `${Math.abs(lon).toFixed(3)}°${lon >= 0 ? 'E' : 'W'}`
        parts.push(`${latS}, ${lonS}`)
      }
    }
    const yName = selectedVar?.dims[yDim] ?? 'y'
    const xName = selectedVar?.dims[xDim] ?? 'x'
    if (currentYCoord && r < currentYCoord.values.length) {
      const yv = currentYCoord.values[r]
      const fmtY = currentYCoord.isTime ? formatCfTimeValue(yv, currentYCoord.units) ?? formatSciNumber(yv, 5) : formatSciNumber(yv, 5)
      parts.push(`${yName}=${fmtY}${currentYCoord.units && !currentYCoord.isTime ? ` ${currentYCoord.units}` : ''}`)
    }
    if (currentXCoord && c < currentXCoord.values.length) {
      const xv = currentXCoord.values[c]
      const fmtX = currentXCoord.isTime ? formatCfTimeValue(xv, currentXCoord.units) ?? formatSciNumber(xv, 5) : formatSciNumber(xv, 5)
      parts.push(`${xName}=${fmtX}${currentXCoord.units && !currentXCoord.isTime ? ` ${currentXCoord.units}` : ''}`)
    }
    return parts.join('  ·  ')
  }

  const updateProbeHud = () => {
    if (!activeProbeEl || !currentUnpacked || !selectedVar) return
    const target = hoverRC ?? pinnedRC
    if (!target) {
      activeProbeEl.hidden = true
      activeProbeEl.innerHTML = ''
      return
    }
    activeProbeEl.hidden = false
    const [r, c] = target
    const idx = r * currentUnpacked.cols + c
    const raw = currentUnpacked.raw[idx]
    const val = currentUnpacked.values[idx]
    const m = currentUnpacked.mask[idx]
    const pinPrefix = !hoverRC && pinnedRC ? '📌 ' : ''

    let valLine = ''
    if (currentUnpacked.rgba) {
      const o = idx * 4
      valLine = `RGB(${currentUnpacked.rgba[o]}, ${currentUnpacked.rgba[o + 1]}, ${currentUnpacked.rgba[o + 2]})`
    } else if (m === 2) {
      const meaning = selectedVar.flagMap.get(raw) ?? 'Flag'
      valLine = `🏷 ${meaning} (flag=${formatSciNumber(raw, 5)})`
    } else if (m === 1) {
      valLine = `NoData / Fill (raw=${formatSciNumber(raw, 5)})`
    } else if (m === 3) {
      valLine = `超出有效范围 (raw=${formatSciNumber(raw, 5)})`
    } else {
      const unitStr = selectedVar.units ? ` ${selectedVar.units}` : ''
      const rawNote =
        selectedVar.scaleFactor !== undefined || selectedVar.addOffset !== undefined
          ? `  (raw: ${formatSciNumber(raw, 5)})`
          : ''
      valLine = `${formatSciNumber(val, 6)}${unitStr}${rawNote}`
    }

    activeProbeEl.innerHTML = `
      <div class="sci-probe-val">${pinPrefix}${esc(valLine)}</div>
      <div class="sci-probe-meta">${esc(formatCoordReadout(r, c))}</div>
    `
  }

  const updateColorbarHud = () => {
    if (!activeCbarEl || !currentUnpacked || !selectedVar) return
    if (currentUnpacked.rgba) {
      activeCbarEl.hidden = true
      return
    }
    activeCbarEl.hidden = false
    const [lo, hi] = getEffectiveRange(currentUnpacked)
    const mid = logScale && hi > 0 ? Math.sqrt(Math.max(1e-12, lo > 0 ? lo : hi * 1e-6) * hi) : (lo + hi) / 2
    const unit = selectedVar.units ? `(${selectedVar.units})` : ''
    activeCbarEl.innerHTML = `
      <div class="sci-cbar-title">
        <span>${esc(getColormap(cmapId).label)}${logScale ? ' · Log' : ''}</span>
        <span class="mdr-mono">${esc(unit)}</span>
      </div>
      <div class="sci-cbar-grad" style="background:${colormapGradientCss(cmapId, invertCmap)}"></div>
      <div class="sci-cbar-ticks">
        <span>${esc(formatSciNumber(lo, 4))}</span>
        <span>${esc(formatSciNumber(mid, 4))}</span>
        <span>${esc(formatSciNumber(hi, 4))}</span>
      </div>
    `
  }

  const drawMapCanvas = () => {
    const canvas = activeMapCanvas
    const u = currentUnpacked
    if (!canvas || !u || !offscreenCanvas) return
    const { ctx: c2d, width: cssW, height: cssH } = sizeHiDpiCanvas(canvas)
    c2d.clearRect(0, 0, cssW, cssH)

    const { dx, dy, dw, dh } = getMapDrawRect(cssW, cssH)
    c2d.save()
    c2d.imageSmoothingEnabled = smoothInterp
    c2d.translate(dx + (flipX ? dw : 0), dy + (flipY ? dh : 0))
    c2d.scale(flipX ? -1 : 1, flipY ? -1 : 1)
    c2d.drawImage(offscreenCanvas, 0, 0, dw, dh)
    c2d.restore()

    // Subtle crisp frame around raster extent
    c2d.strokeStyle = 'rgba(128,128,140,0.45)'
    c2d.lineWidth = 1
    c2d.strokeRect(Math.round(dx) + 0.5, Math.round(dy) + 0.5, Math.round(dw), Math.round(dh))

    // Draw pinned crosshair (and profile highlight line)
    if (pinnedRC) {
      const [pr, pc] = pinnedRC
      const fx = flipX ? (u.cols - 0.5 - pc) / u.cols : (pc + 0.5) / u.cols
      const fy = flipY ? (u.rows - 0.5 - pr) / u.rows : (pr + 0.5) / u.rows
      const px = dx + fx * dw
      const py = dy + fy * dh
      c2d.save()
      c2d.strokeStyle = 'rgba(255, 92, 56, 0.92)'
      c2d.lineWidth = 1.25
      if (showProfileDrawer) {
        c2d.setLineDash([4, 3])
        c2d.beginPath()
        if (profileAxis === 'row') {
          c2d.moveTo(dx, py)
          c2d.lineTo(dx + dw, py)
        } else {
          c2d.moveTo(px, dy)
          c2d.lineTo(px, dy + dh)
        }
        c2d.stroke()
        c2d.setLineDash([])
      }
      c2d.beginPath()
      c2d.arc(px, py, 5, 0, Math.PI * 2)
      c2d.stroke()
      c2d.restore()
    }
  }

  // ── Draw 1D Line Plot (shared by 1D view & 2D Cross-Section Drawer) ──────
  const draw1DChart = (
    canvas: HTMLCanvasElement,
    ys: Float64Array,
    xs?: Float64Array | null,
    opts: {
      xLabel?: string
      yLabel?: string
      xIsTime?: boolean
      xUnits?: string
      hoverIdx?: number | null
    } = {},
  ) => {
    const { ctx: c2d, width: w, height: h } = sizeHiDpiCanvas(canvas)
    c2d.clearRect(0, 0, w, h)
    if (w < 40 || h < 40 || ys.length === 0) return

    const style = getComputedStyle(canvas)
    const primaryColor = style.getPropertyValue('--md-sys-color-primary').trim() || '#2563eb'
    const textColor = style.getPropertyValue('--md-sys-color-on-surface-variant').trim() || '#64748b'
    const gridColor = 'rgba(128,128,140,0.22)'

    const padL = 58
    const padR = 16
    const padT = 14
    const padB = 28
    const plotW = Math.max(10, w - padL - padR)
    const plotH = Math.max(10, h - padT - padB)

    let yMin = Infinity
    let yMax = -Infinity
    let validCount = 0
    for (let i = 0; i < ys.length; i++) {
      const v = ys[i]
      if (Number.isFinite(v)) {
        validCount++
        if (v < yMin) yMin = v
        if (v > yMax) yMax = v
      }
    }
    if (validCount === 0) {
      c2d.fillStyle = textColor
      c2d.font = resolveCanvasFont('ui', 12)
      c2d.fillText('当前剖面无有效数值（全为缺测/标志值）', padL, padT + 24)
      return
    }
    if (yMin === yMax) {
      yMin -= 0.5
      yMax += 0.5
    }
    const ySpan = yMax - yMin

    // Gridlines & Y ticks
    c2d.font = resolveCanvasFont('mono', 11)
    c2d.textAlign = 'right'
    c2d.textBaseline = 'middle'
    const yTicks = 4
    for (let t = 0; t <= yTicks; t++) {
      const frac = t / yTicks
      const py = padT + plotH * (1 - frac)
      c2d.strokeStyle = gridColor
      c2d.lineWidth = 1
      c2d.beginPath()
      c2d.moveTo(padL, py)
      c2d.lineTo(padL + plotW, py)
      c2d.stroke()
      c2d.fillStyle = textColor
      c2d.fillText(formatSciNumber(yMin + frac * ySpan, 4), padL - 6, py)
    }

    // X ticks
    c2d.textAlign = 'center'
    c2d.textBaseline = 'top'
    const xTicks = Math.min(5, Math.max(2, ys.length - 1))
    for (let t = 0; t <= xTicks; t++) {
      const frac = t / xTicks
      const idx = Math.min(ys.length - 1, Math.round(frac * (ys.length - 1)))
      const px = padL + frac * plotW
      const rawX = xs && idx < xs.length ? xs[idx] : idx
      const lbl = opts.xIsTime ? formatCfTimeValue(rawX, opts.xUnits) ?? formatSciNumber(rawX, 4) : formatSciNumber(rawX, 4)
      c2d.fillStyle = textColor
      c2d.fillText(lbl, px, padT + plotH + 6)
    }

    // Decimate if > 2400 points for crisp 60fps
    const step = Math.max(1, Math.floor(ys.length / 2400))
    c2d.strokeStyle = primaryColor
    c2d.lineWidth = 1.6
    c2d.beginPath()
    let penDown = false
    for (let i = 0; i < ys.length; i += step) {
      const v = ys[i]
      if (!Number.isFinite(v)) {
        penDown = false
        continue
      }
      const px = padL + (ys.length > 1 ? (i / (ys.length - 1)) * plotW : plotW / 2)
      const py = padT + (1 - (v - yMin) / ySpan) * plotH
      if (!penDown) {
        c2d.moveTo(px, py)
        penDown = true
      } else {
        c2d.lineTo(px, py)
      }
    }
    c2d.stroke()

    // Hover crosshair
    if (opts.hoverIdx != null && opts.hoverIdx >= 0 && opts.hoverIdx < ys.length) {
      const i = opts.hoverIdx
      const px = padL + (ys.length > 1 ? (i / (ys.length - 1)) * plotW : plotW / 2)
      c2d.strokeStyle = 'rgba(255, 92, 56, 0.75)'
      c2d.lineWidth = 1
      c2d.beginPath()
      c2d.moveTo(px, padT)
      c2d.lineTo(px, padT + plotH)
      c2d.stroke()
      const v = ys[i]
      if (Number.isFinite(v)) {
        const py = padT + (1 - (v - yMin) / ySpan) * plotH
        c2d.fillStyle = 'rgba(255, 92, 56, 0.95)'
        c2d.beginPath()
        c2d.arc(px, py, 3.5, 0, Math.PI * 2)
        c2d.fill()
      }
    }
  }

  const drawCrossSectionDrawer = () => {
    if (!activeProfileCanvas || !currentUnpacked || !pinnedRC || !showProfileDrawer) return
    const [pr, pc] = pinnedRC
    const { rows, cols, values } = currentUnpacked
    let ys: Float64Array
    let xs: Float64Array | null = null
    let xUnits: string | undefined
    let xIsTime = false
    if (profileAxis === 'row') {
      ys = values.subarray(pr * cols, (pr + 1) * cols)
      xs = currentXCoord?.values ?? null
      xUnits = currentXCoord?.units
      xIsTime = !!currentXCoord?.isTime
    } else {
      ys = new Float64Array(rows)
      for (let r = 0; r < rows; r++) ys[r] = values[r * cols + pc]
      xs = currentYCoord?.values ?? null
      xUnits = currentYCoord?.units
      xIsTime = !!currentYCoord?.isTime
    }
    draw1DChart(activeProfileCanvas, ys, xs, { xUnits, xIsTime })
  }

  // ── Render Stats & Histogram Bar ─────────────────────────────────────────
  const renderStatsBar = () => {
    if (!selectedVar) {
      statsBarEl.hidden = true
      return
    }
    if (viewTab === 'map' && currentUnpacked) {
      const s = currentUnpacked.stats
      statsBarEl.hidden = false
      const maxBin = Math.max(1, ...s.histogram)
      const lut = getColormap(cmapId).lut
      const bars = s.histogram
        .map((cnt, i) => {
          const bh = Math.max(1, Math.round((cnt / maxBin) * 22))
          const ci = Math.round(((invertCmap ? 31 - i : i) / 31) * 255) * 3
          const fill = currentUnpacked?.rgba
            ? 'var(--md-sys-color-primary)'
            : `rgb(${lut[ci]},${lut[ci + 1]},${lut[ci + 2]})`
          return `<rect x="${(i * 4.6).toFixed(1)}" y="${24 - bh}" width="3.8" height="${bh}" rx="1" fill="${fill}" />`
        })
        .join('')

      statsBarEl.innerHTML = `
        <div class="sci-stat-items">
          <span class="sci-stat-kv"><span>网格</span><strong>${currentUnpacked.rows} × ${currentUnpacked.cols}</strong></span>
          <span class="sci-stat-kv"><span>有效</span><strong>${s.valid.toLocaleString()}</strong></span>
          ${s.masked > 0 ? `<span class="sci-stat-kv"><span>缺测/标志</span><strong>${s.masked.toLocaleString()}</strong></span>` : ''}
          <span class="sci-stat-kv"><span>Min</span><strong>${esc(formatSciNumber(s.min, 4))}</strong></span>
          <span class="sci-stat-kv"><span>P50</span><strong>${esc(formatSciNumber(s.p50, 4))}</strong></span>
          <span class="sci-stat-kv"><span>Mean</span><strong>${esc(formatSciNumber(s.mean, 4))} ± ${esc(formatSciNumber(s.std, 3))}</strong></span>
          <span class="sci-stat-kv"><span>Max</span><strong>${esc(formatSciNumber(s.max, 4))}</strong></span>
        </div>
        <svg class="sci-hist-svg" viewBox="0 0 148 24" aria-label="数值分布直方图">${bars}</svg>
      `
    } else if (viewTab === 'plot1d' && current1DValues) {
      const dummyMask = new Uint8Array(current1DValues.length)
      const s = computeStats(current1DValues, dummyMask)
      statsBarEl.hidden = false
      statsBarEl.innerHTML = `
        <div class="sci-stat-items">
          <span class="sci-stat-kv"><span>长度</span><strong>${current1DValues.length.toLocaleString()}</strong></span>
          <span class="sci-stat-kv"><span>Min</span><strong>${esc(formatSciNumber(s.min, 5))}</strong></span>
          <span class="sci-stat-kv"><span>Mean</span><strong>${esc(formatSciNumber(s.mean, 5))}</strong></span>
          <span class="sci-stat-kv"><span>Max</span><strong>${esc(formatSciNumber(s.max, 5))}</strong></span>
        </div>
      `
    } else {
      statsBarEl.hidden = true
    }
  }

  // ── Render Sibling / Multi-File Series Bar ───────────────────────────────
  const renderSeriesBar = () => {
    if (seriesEntries.length <= 1) {
      seriesBarEl.hidden = true
      return
    }
    seriesBarEl.hidden = false
    const cur = seriesEntries[seriesIndex]
    const dateHint = cur ? extractDateHint(cur.name) : null
    seriesBarEl.innerHTML = `
      <strong style="font-size:12px;color:var(--md-sys-color-primary)">同目录序列</strong>
      <button type="button" class="sci-toggle-btn" id="sci-ser-prev" title="上一个文件 ( [ )">◀</button>
      <button type="button" class="sci-toggle-btn ${seriesPlayTimer !== null ? 'active' : ''}" id="sci-ser-play">${seriesPlayTimer !== null ? '⏸ 暂停' : '▶ 播放'}</button>
      <button type="button" class="sci-toggle-btn" id="sci-ser-next" title="下一个文件 ( ] )">▶</button>
      <input type="range" id="sci-ser-slider" min="0" max="${seriesEntries.length - 1}" value="${Math.max(0, seriesIndex)}" style="width:180px" />
      <span class="mdr-pill mdr-num">${seriesIndex + 1} / ${seriesEntries.length}</span>
      ${dateHint ? `<span class="sci-badge accent mdr-num">${esc(dateHint)}</span>` : ''}
      <span class="mdr-mono mdr-muted" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(cur?.name ?? '')}">${esc(cur?.name ?? '')}</span>
      <label style="margin-left:auto">
        <input type="checkbox" id="sci-ser-lock" ${lockRangeAcrossSeries ? 'checked' : ''} /> 锁定色标范围
      </label>
      <select id="sci-ser-fps" title="播放帧率">
        ${[1, 2, 4, 8, 12].map((f) => `<option value="${f}" ${f === seriesFps ? 'selected' : ''}>${f} fps</option>`).join('')}
      </select>
    `

    seriesBarEl.querySelector('#sci-ser-prev')!.addEventListener('click', () => void stepSeries(-1))
    seriesBarEl.querySelector('#sci-ser-next')!.addEventListener('click', () => void stepSeries(1))
    seriesBarEl.querySelector('#sci-ser-play')!.addEventListener('click', () => toggleSeriesPlay())
    seriesBarEl.querySelector<HTMLInputElement>('#sci-ser-slider')!.addEventListener('change', (e) => {
      void loadSeriesAt(Number((e.target as HTMLInputElement).value))
    })
    seriesBarEl.querySelector<HTMLInputElement>('#sci-ser-lock')!.addEventListener('change', (e) => {
      lockRangeAcrossSeries = (e.target as HTMLInputElement).checked
      if (lockRangeAcrossSeries && currentUnpacked && rangeMode !== 'manual') {
        const [lo, hi] = getEffectiveRange(currentUnpacked)
        manualMin = lo
        manualMax = hi
        rangeMode = 'manual'
        renderControlBar()
      }
    })
    seriesBarEl.querySelector<HTMLSelectElement>('#sci-ser-fps')!.addEventListener('change', (e) => {
      seriesFps = Number((e.target as HTMLSelectElement).value) || 4
      if (seriesPlayTimer !== null) {
        stopSeriesPlay()
        toggleSeriesPlay()
      }
    })
  }

  const loadSeriesAt = async (idx: number) => {
    if (seriesLoading || idx < 0 || idx >= seriesEntries.length || idx === seriesIndex) return
    seriesLoading = true
    const entry = seriesEntries[idx]
    const prevVarId = selectedVar?.id
    const prevVarName = selectedVar?.name
    try {
      ctx.setStatus(`切换序列 (${idx + 1}/${seriesEntries.length}): ${entry.name}…`)
      let bytes = seriesCache.get(idx)
      if (!bytes) {
        let src: ReaderFileSource | null = entry.source ?? null
        if (!src && entry.path && ctx.readSiblingFile) {
          src = await ctx.readSiblingFile(entry.path)
        }
        if (!src) throw new Error(`无法读取同目录文件：${entry.name}`)
        bytes = await src.readAll()
        if (!entry.source) src.dispose()
        // Keep bounded LRU cache (up to 24 files in RAM for instant replay)
        if (seriesCache.size >= 24) {
          const oldestKey = seriesCache.keys().next().value
          if (oldestKey !== undefined) seriesCache.delete(oldestKey)
        }
        seriesCache.set(idx, bytes)
      }

      const nextDs = await parseScientificDataset(bytes, entry.name)
      if (destroyed) {
        nextDs.dispose()
        return
      }
      dataset?.dispose()
      dataset = nextDs
      seriesIndex = idx
      ctx.onTitleChange?.(entry.name)

      // Preserve the same variable by id or name across sibling files
      const matchedVar =
        dataset.variables.find((v) => v.id === prevVarId) ??
        dataset.variables.find((v) => v.name === prevVarName) ??
        pickDefaultVariable(dataset)
      const sameShape =
        matchedVar && selectedVar && matchedVar.shape.length === selectedVar.shape.length && matchedVar.shape.every((s, i) => s === selectedVar!.shape[i])
      selectedVar = matchedVar
      if (!sameShape) initAxesForVar(selectedVar)

      syncToc()
      renderSidebar()
      renderSeriesBar()
      await loadActiveVariableData(false)
    } catch (err) {
      stopSeriesPlay()
      ctx.showToast(`切换失败：${String(err)}`)
      renderSeriesBar()
    } finally {
      seriesLoading = false
    }
  }

  const stepSeries = async (delta: number) => {
    if (seriesEntries.length <= 1) return
    const next = (seriesIndex + delta + seriesEntries.length) % seriesEntries.length
    await loadSeriesAt(next)
  }

  const toggleSeriesPlay = () => {
    if (seriesPlayTimer !== null) {
      stopSeriesPlay()
      renderSeriesBar()
      return
    }
    if (lockRangeAcrossSeries && currentUnpacked && rangeMode !== 'manual') {
      const [lo, hi] = getEffectiveRange(currentUnpacked)
      manualMin = lo
      manualMax = hi
      rangeMode = 'manual'
      renderControlBar()
    }
    seriesPlayTimer = window.setInterval(() => {
      if (!seriesLoading) void stepSeries(1)
    }, Math.max(80, Math.round(1000 / seriesFps)))
    renderSeriesBar()
  }

  // ── Render Multi-Dim Slice Bar ───────────────────────────────────────────
  const renderSliceBar = async () => {
    const v = selectedVar
    if (!dataset || !v || v.shape.length < 2 || (viewTab !== 'map' && viewTab !== 'table')) {
      sliceBarEl.hidden = true
      return
    }
    const fixedDims = v.shape.map((s, i) => ({ dim: i, size: s, name: v.dims[i] ?? `dim_${i}` })).filter((d) => d.dim !== yDim && d.dim !== xDim)
    if (v.shape.length <= 2 && fixedDims.length === 0) {
      sliceBarEl.hidden = true
      return
    }
    sliceBarEl.hidden = false

    const axisOptions = v.shape.map((s, i) => `<option value="${i}">${esc(v.dims[i] ?? `dim_${i}`)} (${s})</option>`).join('')
    const fixedHtmlParts = await Promise.all(
      fixedDims.map(async (d) => {
        const curIdx = fixedIndices[d.dim] ?? 0
        const coord = await dataset!.getCoord1D(d.name)
        let labelVal = String(curIdx)
        if (coord && curIdx < coord.values.length) {
          const cv = coord.values[curIdx]
          labelVal = coord.isTime
            ? formatCfTimeValue(cv, coord.units) ?? `${formatSciNumber(cv, 5)}`
            : `${formatSciNumber(cv, 5)}${coord.units ? ` ${coord.units}` : ''}`
        }
        const canSlide = d.size > 1
        return `
          <div class="mdr-row" style="gap:5px">
            <span class="sci-badge">${esc(d.name)}</span>
            ${
              canSlide
                ? `<button type="button" class="sci-toggle-btn" data-sstep="${d.dim}:-1">◀</button>
                   <input type="range" data-sslider="${d.dim}" min="0" max="${d.size - 1}" value="${curIdx}" style="width:120px" />
                   <button type="button" class="sci-toggle-btn" data-sstep="${d.dim}:1">▶</button>
                   <button type="button" class="sci-toggle-btn ${sliceAnimDim === d.dim ? 'active' : ''}" data-splay="${d.dim}">${sliceAnimDim === d.dim ? '⏸' : '▶'}</button>`
                : ''
            }
            <span class="mdr-mono" style="font-size:11.5px">${curIdx + 1}/${d.size} · ${esc(labelVal)}</span>
          </div>
        `
      }),
    )

    sliceBarEl.innerHTML = `
      <label>Y 轴 <select id="sci-ydim">${axisOptions}</select></label>
      <label>X 轴 <select id="sci-xdim">${axisOptions}</select></label>
      <div class="sci-sep"></div>
      ${fixedHtmlParts.join('<div class="sci-sep"></div>')}
    `
    sliceBarEl.querySelector<HTMLSelectElement>('#sci-ydim')!.value = String(yDim)
    sliceBarEl.querySelector<HTMLSelectElement>('#sci-xdim')!.value = String(xDim)

    sliceBarEl.querySelector('#sci-ydim')!.addEventListener('change', (e) => {
      const nextY = Number((e.target as HTMLSelectElement).value)
      if (nextY === xDim) xDim = yDim
      yDim = nextY
      userTouchedFlipY = false
      void loadActiveVariableData(true)
    })
    sliceBarEl.querySelector('#sci-xdim')!.addEventListener('change', (e) => {
      const nextX = Number((e.target as HTMLSelectElement).value)
      if (nextX === yDim) yDim = xDim
      xDim = nextX
      void loadActiveVariableData(true)
    })
    sliceBarEl.querySelectorAll<HTMLInputElement>('[data-sslider]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const d = Number(inp.dataset.sslider)
        fixedIndices[d] = Number(inp.value)
        void loadActiveVariableData(false)
      })
    })
    sliceBarEl.querySelectorAll<HTMLButtonElement>('[data-sstep]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [dStr, deltaStr] = btn.dataset.sstep!.split(':')
        const d = Number(dStr)
        const sz = v.shape[d]
        fixedIndices[d] = ((fixedIndices[d] ?? 0) + Number(deltaStr) + sz) % sz
        void loadActiveVariableData(false)
      })
    })
    sliceBarEl.querySelectorAll<HTMLButtonElement>('[data-splay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.splay)
        if (sliceAnimDim === d) {
          stopSliceAnim()
          void renderSliceBar()
        } else {
          stopSliceAnim()
          sliceAnimDim = d
          sliceAnimTimer = window.setInterval(() => {
            const sz = selectedVar?.shape[d] ?? 1
            fixedIndices[d] = ((fixedIndices[d] ?? 0) + 1) % sz
            void loadActiveVariableData(false)
          }, 260)
          void renderSliceBar()
        }
      })
    })
  }

  // ── Render Visualization Control Bar (Heatmap Mode) ──────────────────────
  const renderControlBar = () => {
    const v = selectedVar
    if (!v || viewTab !== 'map' || !v.isNumeric || v.shape.length < 2) {
      ctrlBarEl.hidden = true
      return
    }
    ctrlBarEl.hidden = false
    const isRgb = !!v.isRgbComposite
    const [effLo, effHi] = currentUnpacked ? getEffectiveRange(currentUnpacked) : [manualMin, manualMax]

    ctrlBarEl.innerHTML = `
      ${
        !isRgb
          ? `<label>色标
               <select id="sci-cmap">
                 ${SCI_COLORMAPS.map((c) => `<option value="${c.id}" ${c.id === cmapId ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
               </select>
             </label>
             <button type="button" class="sci-toggle-btn ${invertCmap ? 'active' : ''}" id="sci-inv">反转</button>
             <div class="sci-sep"></div>
             <label>范围
               <select id="sci-rmode">
                 <option value="p2-98" ${rangeMode === 'p2-98' ? 'selected' : ''}>P2–P98</option>
                 <option value="auto" ${rangeMode === 'auto' ? 'selected' : ''}>Min–Max</option>
                 <option value="manual" ${rangeMode === 'manual' ? 'selected' : ''}>手动</option>
               </select>
             </label>
             <input type="number" step="any" id="sci-min" value="${Number(effLo.toPrecision(5))}" title="最小值" />
             <span class="mdr-muted">~</span>
             <input type="number" step="any" id="sci-max" value="${Number(effHi.toPrecision(5))}" title="最大值" />
             <button type="button" class="sci-toggle-btn ${logScale ? 'active' : ''}" id="sci-log">Log</button>
             <div class="sci-sep"></div>
             <button type="button" class="sci-toggle-btn ${maskFillAndFlags ? 'active' : ''}" id="sci-mask" title="遮罩 _FillValue / NoData / CF flag_values">遮罩缺测</button>
             ${v.scaleFactor !== undefined || v.addOffset !== undefined ? `<button type="button" class="sci-toggle-btn ${applyCfScale ? 'active' : ''}" id="sci-cfscale" title="应用 CF scale_factor / add_offset">CF 缩放</button>` : ''}`
          : `<span class="sci-badge accent">真彩色 RGB 合成</span>`
      }
      <div class="sci-sep"></div>
      <button type="button" class="sci-toggle-btn ${flipY ? 'active' : ''}" id="sci-flipy" title="垂直翻转 (南北方向)">↕ 翻转Y</button>
      <button type="button" class="sci-toggle-btn ${flipX ? 'active' : ''}" id="sci-flipx" title="水平翻转">↔ 翻转X</button>
      <button type="button" class="sci-toggle-btn ${smoothInterp ? 'active' : ''}" id="sci-smooth" title="切换最近邻像素块 / 平滑插值">${smoothInterp ? '平滑' : '像素'}</button>
      <button type="button" class="sci-toggle-btn ${showProfileDrawer ? 'active' : ''}" id="sci-prof-toggle" title="显示点击位置的 1D 行/列剖面图">剖面图</button>
      <button type="button" class="sci-toggle-btn" id="sci-fit" title="重置缩放和平移">适配</button>
    `

    const recolorAndDraw = () => {
      rebuildOffscreenRaster()
      drawMapCanvas()
      updateColorbarHud()
      renderStatsBar()
    }

    ctrlBarEl.querySelector('#sci-cmap')?.addEventListener('change', (e) => {
      cmapId = (e.target as HTMLSelectElement).value
      recolorAndDraw()
    })
    ctrlBarEl.querySelector('#sci-inv')?.addEventListener('click', () => {
      invertCmap = !invertCmap
      renderControlBar()
      recolorAndDraw()
    })
    ctrlBarEl.querySelector('#sci-rmode')?.addEventListener('change', (e) => {
      rangeMode = (e.target as HTMLSelectElement).value as RangeMode
      if (rangeMode === 'manual' && currentUnpacked) {
        const [lo, hi] = getEffectiveRange({ ...currentUnpacked })
        manualMin = lo
        manualMax = hi
      }
      renderControlBar()
      recolorAndDraw()
    })
    const onManualEdit = () => {
      const lo = Number(ctrlBarEl.querySelector<HTMLInputElement>('#sci-min')?.value)
      const hi = Number(ctrlBarEl.querySelector<HTMLInputElement>('#sci-max')?.value)
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        rangeMode = 'manual'
        manualMin = lo
        manualMax = hi
        const sel = ctrlBarEl.querySelector<HTMLSelectElement>('#sci-rmode')
        if (sel) sel.value = 'manual'
        recolorAndDraw()
      }
    }
    ctrlBarEl.querySelector('#sci-min')?.addEventListener('change', onManualEdit)
    ctrlBarEl.querySelector('#sci-max')?.addEventListener('change', onManualEdit)
    ctrlBarEl.querySelector('#sci-log')?.addEventListener('click', () => {
      logScale = !logScale
      renderControlBar()
      recolorAndDraw()
    })
    ctrlBarEl.querySelector('#sci-mask')?.addEventListener('click', () => {
      maskFillAndFlags = !maskFillAndFlags
      void loadActiveVariableData(false)
    })
    ctrlBarEl.querySelector('#sci-cfscale')?.addEventListener('click', () => {
      applyCfScale = !applyCfScale
      void loadActiveVariableData(false)
    })
    ctrlBarEl.querySelector('#sci-flipy')?.addEventListener('click', () => {
      flipY = !flipY
      userTouchedFlipY = true
      renderControlBar()
      drawMapCanvas()
    })
    ctrlBarEl.querySelector('#sci-flipx')?.addEventListener('click', () => {
      flipX = !flipX
      renderControlBar()
      drawMapCanvas()
    })
    ctrlBarEl.querySelector('#sci-smooth')?.addEventListener('click', () => {
      smoothInterp = !smoothInterp
      renderControlBar()
      drawMapCanvas()
    })
    ctrlBarEl.querySelector('#sci-prof-toggle')?.addEventListener('click', () => {
      showProfileDrawer = !showProfileDrawer
      if (showProfileDrawer && !pinnedRC && currentUnpacked) {
        pinnedRC = [Math.floor(currentUnpacked.rows / 2), Math.floor(currentUnpacked.cols / 2)]
      }
      renderControlBar()
      renderMainViewport()
    })
    ctrlBarEl.querySelector('#sci-fit')?.addEventListener('click', () => {
      zoom = 1
      panX = 0
      panY = 0
      drawMapCanvas()
    })
  }

  // ── Render Main Viewport (4 View Modes) ──────────────────────────────────
  const syncViewTabButtons = () => {
    ctx.toolbarSlot.querySelectorAll<HTMLButtonElement>('#sci-view-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.vt === viewTab)
    })
  }

  const renderMainViewport = () => {
    clearCanvasObservers()
    activeMapCanvas = null
    activeProbeEl = null
    activeCbarEl = null
    activeProfileCanvas = null
    syncViewTabButtons()
    renderControlBar()
    renderStatsBar()

    if (!dataset) return

    // 1. CDL (`ncdump -h`) View
    if (viewTab === 'cdl') {
      const cdlText = formatCdlHeader(dataset)
      const visGlobals = dataset.globalAttributes.filter((a) => showInternalAttrs || !a.internal)
      viewportEl.innerHTML = `
        <div class="sci-scroll-panel">
          <div class="mdr-between" style="margin-bottom:12px">
            <div>
              <strong style="font-size:15px">ncdump -h 头部结构与全局属性</strong>
              <span class="mdr-muted" style="font-size:12px;margin-left:8px">${esc(dataset.formatLabel)} · ${esc(dataset.engineLabel)}</span>
            </div>
            <div class="mdr-row" style="gap:6px">
              <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px">
                <input type="checkbox" id="sci-show-int" ${showInternalAttrs ? 'checked' : ''} /> 显示 HDF5 内部属性
              </label>
              <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="sci-copy-cdl">复制 CDL</button>
            </div>
          </div>
          <pre class="sci-cdl-pre">${esc(cdlText)}</pre>
          ${
            visGlobals.length
              ? `<h3 style="font-size:14px;margin:20px 0 8px">全局属性 (${visGlobals.length})</h3>
                 <table class="mdr-table">
                   <thead><tr><th style="width:240px">Attribute</th><th>Value</th></tr></thead>
                   <tbody>
                     ${visGlobals.map((a) => `<tr><td class="mdr-mono" style="font-weight:600">${esc(a.name)}</td><td style="word-break:break-word">${esc(formatAttrValue(a.value, 600))}</td></tr>`).join('')}
                   </tbody>
                 </table>`
              : ''
          }
        </div>
      `
      viewportEl.querySelector('#sci-copy-cdl')!.addEventListener('click', () => {
        void navigator.clipboard.writeText(cdlText)
        ctx.showToast('已复制 ncdump -h CDL 头部')
      })
      viewportEl.querySelector('#sci-show-int')!.addEventListener('change', (e) => {
        showInternalAttrs = (e.target as HTMLInputElement).checked
        renderSidebar()
        renderMainViewport()
      })
      return
    }

    if (!selectedVar) {
      viewportEl.innerHTML = `<div class="mdr-container" style="padding:32px"><div class="mdr-muted">此文件不包含可预览的变量</div></div>`
      return
    }

    // 2. Heatmap / 2D Raster View
    if (viewTab === 'map') {
      if (!selectedVar.isNumeric || selectedVar.shape.length < 2 || !currentUnpacked) {
        viewportEl.innerHTML = `
          <div class="mdr-container" style="padding:32px;text-align:center">
            <div style="font-size:14px;font-weight:600;margin-bottom:6px">${esc(selectedVar.name)} 为 ${selectedVar.shape.length}D ${esc(selectedVar.dtype)} 变量</div>
            <div class="mdr-muted" style="margin-bottom:14px">热力图适用于 2D 及以上数值网格变量，可切换到「曲线」或「数据/属性」查看。</div>
            <div class="mdr-row" style="justify-content:center;gap:8px">
              ${selectedVar.isNumeric ? `<button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="sci-go-1d">查看 1D 曲线</button>` : ''}
              <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="sci-go-tbl">查看数据与属性</button>
            </div>
          </div>
        `
        viewportEl.querySelector('#sci-go-1d')?.addEventListener('click', () => {
          viewTab = 'plot1d'
          void loadActiveVariableData(false)
        })
        viewportEl.querySelector('#sci-go-tbl')?.addEventListener('click', () => {
          viewTab = 'table'
          renderMainViewport()
        })
        return
      }

      const titleDesc = selectedVar.longName ? `${selectedVar.name} — ${selectedVar.longName}` : selectedVar.name
      viewportEl.innerHTML = `
        <div class="sci-canvas-stage" id="sci-stage">
          <canvas id="sci-map-canvas"></canvas>
          <div class="sci-hud-title">${esc(titleDesc)}${selectedVar.units ? ` <span class="mdr-muted">[${esc(selectedVar.units)}]</span>` : ''}</div>
          <div class="sci-hud-probe" id="sci-probe"></div>
          <div class="sci-hud-cbar" id="sci-cbar"></div>
        </div>
        ${
          showProfileDrawer
            ? `<div class="sci-profile-drawer">
                 <div class="sci-profile-head">
                   <div class="mdr-row" style="gap:8px">
                     <strong id="sci-prof-title">剖面曲线</strong>
                     <div class="mdr-segmented" id="sci-prof-axis" style="padding:1px">
                       <button type="button" data-pa="row" class="${profileAxis === 'row' ? 'active' : ''}" style="height:20px;padding:0 8px;font-size:11px">行剖面 (Row)</button>
                       <button type="button" data-pa="col" class="${profileAxis === 'col' ? 'active' : ''}" style="height:20px;padding:0 8px;font-size:11px">列剖面 (Col)</button>
                     </div>
                   </div>
                   <button type="button" class="sci-toggle-btn" id="sci-prof-close" style="height:22px;padding:0 7px">关闭</button>
                 </div>
                 <div class="sci-profile-canvas-wrap"><canvas id="sci-prof-canvas"></canvas></div>
               </div>`
            : ''
        }
      `

      const stageEl = viewportEl.querySelector<HTMLElement>('#sci-stage')!
      activeMapCanvas = viewportEl.querySelector<HTMLCanvasElement>('#sci-map-canvas')!
      activeProbeEl = viewportEl.querySelector<HTMLElement>('#sci-probe')!
      activeCbarEl = viewportEl.querySelector<HTMLElement>('#sci-cbar')!

      rebuildOffscreenRaster()
      updateColorbarHud()
      updateProbeHud()

      cleanupCanvasObservers.push(observeHiDpiCanvas(activeMapCanvas, drawMapCanvas))

      // Pan & Zoom & Hover Probe
      let dragging = false
      let moved = false
      let dragStartX = 0
      let dragStartY = 0
      let panStartX = 0
      let panStartY = 0

      stageEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return
        dragging = true
        moved = false
        dragStartX = e.clientX
        dragStartY = e.clientY
        panStartX = panX
        panStartY = panY
        stageEl.classList.add('dragging')
      })

      const onWinMove = (e: MouseEvent) => {
        if (!dragging) return
        const dx = e.clientX - dragStartX
        const dy = e.clientY - dragStartY
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true
        panX = panStartX + dx
        panY = panStartY + dy
        drawMapCanvas()
      }

      const onWinUp = () => {
        if (!dragging) return
        dragging = false
        stageEl.classList.remove('dragging')
      }

      window.addEventListener('mousemove', onWinMove)
      window.addEventListener('mouseup', onWinUp)
      cleanupCanvasObservers.push(() => {
        window.removeEventListener('mousemove', onWinMove)
        window.removeEventListener('mouseup', onWinUp)
      })

      stageEl.addEventListener('mousemove', (e) => {
        if (!activeMapCanvas || dragging) return
        hoverRC = clientToDataRC(activeMapCanvas, e.clientX, e.clientY)
        updateProbeHud()
      })
      stageEl.addEventListener('mouseleave', () => {
        hoverRC = null
        updateProbeHud()
      })
      stageEl.addEventListener('click', (e) => {
        if (moved || !activeMapCanvas) return
        const rc = clientToDataRC(activeMapCanvas, e.clientX, e.clientY)
        if (!rc) return
        pinnedRC = rc
        updateProbeHud()
        drawMapCanvas()
        if (showProfileDrawer) {
          const tEl = viewportEl.querySelector<HTMLElement>('#sci-prof-title')
          if (tEl) tEl.textContent = profileAxis === 'row' ? `第 ${rc[0]} 行剖面` : `第 ${rc[1]} 列剖面`
          drawCrossSectionDrawer()
        }
      })
      stageEl.addEventListener('dblclick', () => {
        zoom = 1
        panX = 0
        panY = 0
        drawMapCanvas()
      })
      stageEl.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault()
          if (!activeMapCanvas) return
          const rect = activeMapCanvas.getBoundingClientRect()
          const cx = e.clientX - rect.left - rect.width / 2
          const cy = e.clientY - rect.top - rect.height / 2
          const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
          const nextZoom = Math.min(40, Math.max(0.25, zoom * factor))
          const ratio = nextZoom / zoom
          panX = cx - (cx - panX) * ratio
          panY = cy - (cy - panY) * ratio
          zoom = nextZoom
          drawMapCanvas()
        },
        { passive: false },
      )

      if (showProfileDrawer) {
        activeProfileCanvas = viewportEl.querySelector<HTMLCanvasElement>('#sci-prof-canvas')
        const tEl = viewportEl.querySelector<HTMLElement>('#sci-prof-title')
        if (tEl && pinnedRC) {
          tEl.textContent = profileAxis === 'row' ? `第 ${pinnedRC[0]} 行剖面` : `第 ${pinnedRC[1]} 列剖面`
        }
        if (activeProfileCanvas) {
          cleanupCanvasObservers.push(observeHiDpiCanvas(activeProfileCanvas, drawCrossSectionDrawer))
        }
        viewportEl.querySelector('#sci-prof-axis')?.addEventListener('click', (e) => {
          const btn = (e.target as Element).closest<HTMLButtonElement>('[data-pa]')
          if (!btn) return
          profileAxis = btn.dataset.pa as 'row' | 'col'
          renderMainViewport()
        })
        viewportEl.querySelector('#sci-prof-close')?.addEventListener('click', () => {
          showProfileDrawer = false
          renderControlBar()
          renderMainViewport()
        })
      }
      return
    }

    // 3. 1D Line Plot View
    if (viewTab === 'plot1d') {
      let ys: Float64Array | null = null
      let xs: Float64Array | null = null
      let xUnits: string | undefined
      let xIsTime = false
      let subtitle = ''

      if (selectedVar.shape.length <= 1 && current1DValues) {
        ys = current1DValues
        xs = current1DCoord?.values ?? null
        xUnits = current1DCoord?.units
        xIsTime = !!current1DCoord?.isTime
        subtitle = `${selectedVar.name} (${ys.length} points)`
      } else if (currentUnpacked) {
        const [pr, pc] = pinnedRC ?? [Math.floor(currentUnpacked.rows / 2), Math.floor(currentUnpacked.cols / 2)]
        if (profileAxis === 'row') {
          ys = currentUnpacked.values.subarray(pr * currentUnpacked.cols, (pr + 1) * currentUnpacked.cols)
          xs = currentXCoord?.values ?? null
          xUnits = currentXCoord?.units
          xIsTime = !!currentXCoord?.isTime
          subtitle = `${selectedVar.name} · 第 ${pr} 行剖面 (${ys.length} 点)`
        } else {
          ys = new Float64Array(currentUnpacked.rows)
          for (let r = 0; r < currentUnpacked.rows; r++) ys[r] = currentUnpacked.values[r * currentUnpacked.cols + pc]
          xs = currentYCoord?.values ?? null
          xUnits = currentYCoord?.units
          xIsTime = !!currentYCoord?.isTime
          subtitle = `${selectedVar.name} · 第 ${pc} 列剖面 (${ys.length} 点)`
        }
      }

      if (!ys || ys.length === 0) {
        viewportEl.innerHTML = `<div class="mdr-container" style="padding:32px"><div class="mdr-muted">当前变量无可绘制的 1D 数值序列</div></div>`
        return
      }

      const finalYs = ys
      const finalXs = xs
      viewportEl.innerHTML = `
        <div class="sci-chart-wrap">
          <div class="mdr-between">
            <div>
              <strong>${esc(subtitle)}</strong>
              ${selectedVar.units ? `<span class="mdr-muted" style="margin-left:8px">[${esc(selectedVar.units)}]</span>` : ''}
            </div>
            <div class="mdr-row" style="gap:8px">
              ${
                currentUnpacked && selectedVar.shape.length >= 2
                  ? `<div class="mdr-segmented" id="sci-1d-axis" style="padding:2px">
                       <button type="button" data-pa="row" class="${profileAxis === 'row' ? 'active' : ''}" style="height:22px;padding:0 9px;font-size:11.5px">行剖面</button>
                       <button type="button" data-pa="col" class="${profileAxis === 'col' ? 'active' : ''}" style="height:22px;padding:0 9px;font-size:11.5px">列剖面</button>
                     </div>`
                  : ''
              }
              <span class="mdr-mono mdr-muted" id="sci-1d-probe" style="font-size:12px">悬停查看数值</span>
            </div>
          </div>
          <div class="sci-chart-box"><canvas id="sci-1d-canvas"></canvas></div>
        </div>
      `

      const chartCanvas = viewportEl.querySelector<HTMLCanvasElement>('#sci-1d-canvas')!
      const probeSpan = viewportEl.querySelector<HTMLElement>('#sci-1d-probe')!
      let hoverIdx: number | null = null
      const redraw = () => draw1DChart(chartCanvas, finalYs, finalXs, { xUnits, xIsTime, hoverIdx })
      cleanupCanvasObservers.push(observeHiDpiCanvas(chartCanvas, redraw))

      chartCanvas.addEventListener('mousemove', (e) => {
        const rect = chartCanvas.getBoundingClientRect()
        const plotW = Math.max(10, rect.width - 74)
        const f = Math.min(1, Math.max(0, (e.clientX - rect.left - 58) / plotW))
        hoverIdx = Math.round(f * Math.max(0, finalYs.length - 1))
        const xv = finalXs && hoverIdx < finalXs.length ? finalXs[hoverIdx] : hoverIdx
        const xStr = xIsTime ? formatCfTimeValue(xv, xUnits) ?? formatSciNumber(xv, 5) : formatSciNumber(xv, 5)
        const yv = finalYs[hoverIdx]
        probeSpan.textContent = `[${hoverIdx}] x=${xStr} → ${Number.isFinite(yv) ? formatSciNumber(yv, 6) : 'NaN'}${selectedVar?.units ? ` ${selectedVar.units}` : ''}`
        redraw()
      })
      chartCanvas.addEventListener('mouseleave', () => {
        hoverIdx = null
        probeSpan.textContent = '悬停查看数值'
        redraw()
      })
      viewportEl.querySelector('#sci-1d-axis')?.addEventListener('click', (e) => {
        const btn = (e.target as Element).closest<HTMLButtonElement>('[data-pa]')
        if (!btn) return
        profileAxis = btn.dataset.pa as 'row' | 'col'
        renderMainViewport()
      })
      return
    }

    // 4. Data Table & Variable Attributes View
    const v = selectedVar
    const visAttrs = v.attributes.filter((a) => showInternalAttrs || !a.internal)
    let dataSectionHtml = ''

    if (currentUnpacked && v.shape.length >= 2) {
      const { rows, cols, values, raw, mask } = currentUnpacked
      tblRowOffset = Math.max(0, Math.min(Math.max(0, rows - 1), tblRowOffset))
      tblColOffset = Math.max(0, Math.min(Math.max(0, cols - 1), tblColOffset))
      const rEnd = Math.min(rows, tblRowOffset + TBL_PAGE_ROWS)
      const cEnd = Math.min(cols, tblColOffset + TBL_PAGE_COLS)

      const colHeaders: string[] = []
      for (let c = tblColOffset; c < cEnd; c++) {
        const cv = currentXCoord && c < currentXCoord.values.length ? ` (${formatSciNumber(currentXCoord.values[c], 3)})` : ''
        colHeaders.push(`<th title="col ${c}${cv}">${c}</th>`)
      }
      const bodyRows: string[] = []
      for (let r = tblRowOffset; r < rEnd; r++) {
        const cells: string[] = [`<td class="row-hdr">${r}</td>`]
        for (let c = tblColOffset; c < cEnd; c++) {
          const i = r * cols + c
          const m = mask[i]
          if (m === 2) {
            const flagName = v.flagMap.get(raw[i]) ?? `flag:${raw[i]}`
            cells.push(`<td class="masked" title="raw=${raw[i]}">${esc(flagName)}</td>`)
          } else if (m !== 0 || !Number.isFinite(values[i])) {
            cells.push(`<td class="masked">—</td>`)
          } else {
            cells.push(`<td>${esc(formatSciNumber(values[i], 5))}</td>`)
          }
        }
        bodyRows.push(`<tr>${cells.join('')}</tr>`)
      }

      dataSectionHtml = `
        <div class="mdr-between" style="margin:18px 0 8px;flex-wrap:wrap;gap:8px">
          <strong style="font-size:14px">2D 切片数值矩阵 (${rows} × ${cols})</strong>
          <div class="mdr-row" style="gap:6px;font-size:12px">
            <label>起始行 <input type="number" id="sci-tbl-r" min="0" max="${Math.max(0, rows - 1)}" value="${tblRowOffset}" style="width:72px;height:26px" /></label>
            <label>起始列 <input type="number" id="sci-tbl-c" min="0" max="${Math.max(0, cols - 1)}" value="${tblColOffset}" style="width:72px;height:26px" /></label>
            <span class="mdr-muted mdr-num">显示行 ${tblRowOffset}–${rEnd - 1}，列 ${tblColOffset}–${cEnd - 1}</span>
          </div>
        </div>
        <div class="sci-matrix-wrap">
          <table class="sci-matrix-table">
            <thead><tr><th>r \\ c</th>${colHeaders.join('')}</tr></thead>
            <tbody>${bodyRows.join('')}</tbody>
          </table>
        </div>
      `
    } else if (current1DValues && current1DValues.length > 0) {
      const limit = Math.min(current1DValues.length, 500)
      const isTime = !!current1DCoord?.isTime || /^time/i.test(v.name)
      const rowsHtml: string[] = []
      for (let i = 0; i < limit; i++) {
        const val = current1DValues[i]
        const extra = isTime ? formatCfTimeValue(val, v.units) : null
        rowsHtml.push(
          `<tr><td class="mdr-num mdr-muted">${i}</td><td class="mdr-mono">${esc(formatSciNumber(val, 8))}</td>${extra ? `<td class="mdr-mono">${esc(extra)}</td>` : ''}</tr>`,
        )
      }
      dataSectionHtml = `
        <h3 style="font-size:14px;margin:18px 0 8px">1D 数值预览 (${limit} / ${current1DValues.length.toLocaleString()})</h3>
        <div class="sci-matrix-wrap">
          <table class="mdr-table">
            <thead><tr><th style="width:80px">Index</th><th>Value${v.units ? ` (${esc(v.units)})` : ''}</th>${isTime ? '<th>UTC Time</th>' : ''}</tr></thead>
            <tbody>${rowsHtml.join('')}</tbody>
          </table>
        </div>
      `
    } else {
      dataSectionHtml = `<div id="sci-nonnum-preview" class="mdr-muted" style="margin-top:16px">正在读取内容预览…</div>`
    }

    viewportEl.innerHTML = `
      <div class="sci-scroll-panel">
        <div class="mdr-between" style="margin-bottom:10px;flex-wrap:wrap;gap:8px">
          <div>
            <strong style="font-size:15px" class="mdr-mono">${esc(v.id)}</strong>
            <span class="sci-badge" style="margin-left:8px">${esc(v.dtype)}</span>
            <span class="sci-badge mdr-num">${v.shape.length ? `[${v.shape.join(' × ')}]` : 'scalar'}</span>
            ${v.dims.length ? `<span class="sci-badge">(${esc(v.dims.join(', '))})</span>` : ''}
            ${v.filters?.length ? `<span class="sci-badge">${esc(v.filters.join(' + '))}</span>` : ''}
          </div>
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px">
            <input type="checkbox" id="sci-tbl-int" ${showInternalAttrs ? 'checked' : ''} /> 显示 HDF5 内部属性
          </label>
        </div>

        ${
          visAttrs.length
            ? `<table class="mdr-table" style="margin-bottom:14px">
                 <thead><tr><th style="width:220px">属性名</th><th>值</th></tr></thead>
                 <tbody>
                   ${visAttrs.map((a) => `<tr><td class="mdr-mono" style="font-weight:600">${esc(a.name)}</td><td style="word-break:break-word">${esc(formatAttrValue(a.value, 500))}</td></tr>`).join('')}
                 </tbody>
               </table>`
            : `<div class="mdr-muted" style="font-size:12.5px;margin-bottom:12px">无附加变量属性</div>`
        }

        ${dataSectionHtml}
      </div>
    `

    viewportEl.querySelector('#sci-tbl-int')?.addEventListener('change', (e) => {
      showInternalAttrs = (e.target as HTMLInputElement).checked
      renderSidebar()
      renderMainViewport()
    })
    viewportEl.querySelector('#sci-tbl-r')?.addEventListener('change', (e) => {
      tblRowOffset = Number((e.target as HTMLInputElement).value) || 0
      renderMainViewport()
    })
    viewportEl.querySelector('#sci-tbl-c')?.addEventListener('change', (e) => {
      tblColOffset = Number((e.target as HTMLInputElement).value) || 0
      renderMainViewport()
    })

    const nonNumBox = viewportEl.querySelector<HTMLElement>('#sci-nonnum-preview')
    if (nonNumBox && v.readPreviewText) {
      void v.readPreviewText().then((txt) => {
        if (!destroyed && nonNumBox.isConnected) {
          nonNumBox.outerHTML = `<h3 style="font-size:14px;margin:18px 0 8px">原始值预览</h3><pre class="sci-cdl-pre" style="max-height:360px">${esc(txt)}</pre>`
        }
      })
    }
  }

  // ── Load Active Variable Slice / 1D Array ────────────────────────────────
  const loadActiveVariableData = async (resetView: boolean) => {
    const mySeq = ++loadSeq
    const v = selectedVar
    if (!dataset || !v) {
      currentUnpacked = null
      current1DValues = null
      renderMainViewport()
      return
    }

    ctx.setStatus(`读取 ${v.name} [${v.shape.join('×')}]…`)
    try {
      if (v.isNumeric && v.shape.length >= 2 && v.readSlice2D) {
        const rawSlice = await v.readSlice2D({ yDim, xDim, fixedIndices })
        if (destroyed || mySeq !== loadSeq) return
        currentUnpacked = unpackSlice(rawSlice, v, { applyCfScale, maskFillAndFlags })
        current1DValues = null

        const yName = v.dims[yDim] ?? ''
        const xName = v.dims[xDim] ?? ''
        const [yc, xc, aux] = await Promise.all([
          yName ? dataset.getCoord1D(yName) : Promise.resolve(null),
          xName ? dataset.getCoord1D(xName) : Promise.resolve(null),
          dataset.getAuxLatLon2D(v, rawSlice.rows, rawSlice.cols),
        ])
        if (destroyed || mySeq !== loadSeq) return
        currentYCoord = yc
        currentXCoord = xc
        currentAuxLatLon = aux

        // Auto-detect South-to-North ascending latitude/y coordinate so North is up by default
        if (!userTouchedFlipY && yc && yc.values.length >= 2 && /^(lat|latitude|y|ygrid)$/i.test(yName)) {
          const first = yc.values[0]
          const last = yc.values[yc.values.length - 1]
          if (Number.isFinite(first) && Number.isFinite(last)) {
            flipY = first < last
          }
        }

        if (resetView) {
          zoom = 1
          panX = 0
          panY = 0
          pinnedRC = null
          hoverRC = null
        }

        await renderSliceBar()
        renderMainViewport()
        ctx.setStatus(
          `${dataset.formatLabel} · ${v.name} [${v.shape.join('×')}] · ${currentUnpacked.stats.valid.toLocaleString()} 有效像元`,
        )
      } else if (v.isNumeric && v.readValues1D) {
        const vals = await v.readValues1D(200_000)
        if (destroyed || mySeq !== loadSeq) return
        currentUnpacked = null
        current1DValues = vals
        const dimName = v.dims[0]
        current1DCoord = dimName && dimName !== v.name ? await dataset.getCoord1D(dimName) : null
        if (destroyed || mySeq !== loadSeq) return
        sliceBarEl.hidden = true
        renderMainViewport()
        ctx.setStatus(`${dataset.formatLabel} · ${v.name} [${v.shape.join('×') || 'scalar'}]`)
      } else {
        currentUnpacked = null
        current1DValues = null
        sliceBarEl.hidden = true
        renderMainViewport()
        ctx.setStatus(`${dataset.formatLabel} · ${v.name} (${v.dtype})`)
      }
    } catch (err) {
      if (destroyed || mySeq !== loadSeq) return
      viewportEl.innerHTML = `<div class="mdr-container" style="padding:24px"><div class="mdr-panel" style="border-color:var(--md-sys-color-error)"><strong>读取变量 ${esc(v.name)} 失败</strong><pre class="mdr-mono" style="margin-top:8px;white-space:pre-wrap">${esc(String(err))}</pre></div></div>`
      ctx.setStatus(`读取 ${v.name} 失败`)
    }
  }

  // ── Export PNG (with Colorbar) / Export CSV / Pin Figure ─────────────────
  const renderExportSnapshotCanvas = (): HTMLCanvasElement | null => {
    if (viewTab === 'map' && currentUnpacked && offscreenCanvas && selectedVar) {
      const u = currentUnpacked
      const scale = u.cols < 512 && u.rows < 512 ? Math.min(3, Math.ceil(600 / Math.max(u.cols, u.rows))) : 1
      const imgW = u.cols * scale
      const imgH = u.rows * scale
      const pad = 20
      const legendH = u.rgba ? 28 : 66
      const out = document.createElement('canvas')
      out.width = imgW + pad * 2
      out.height = imgH + pad * 2 + legendH
      const c2d = out.getContext('2d')!
      c2d.fillStyle = '#0f172a'
      c2d.fillRect(0, 0, out.width, out.height)

      // Title
      c2d.fillStyle = '#f8fafc'
      c2d.font = '600 14px system-ui, sans-serif'
      const label = `${dataset?.fileName ?? ''} · ${selectedVar.name}${selectedVar.units ? ` [${selectedVar.units}]` : ''}`
      c2d.fillText(label, pad, 16)

      // Heatmap image
      c2d.save()
      c2d.imageSmoothingEnabled = smoothInterp
      c2d.translate(pad + (flipX ? imgW : 0), pad + 10 + (flipY ? imgH : 0))
      c2d.scale(flipX ? -1 : 1, flipY ? -1 : 1)
      c2d.drawImage(offscreenCanvas, 0, 0, imgW, imgH)
      c2d.restore()

      // Colorbar legend
      if (!u.rgba) {
        const barY = pad + 10 + imgH + 14
        const barW = Math.min(360, imgW)
        const barX = pad
        const lut = getColormap(cmapId).lut
        for (let x = 0; x < barW; x++) {
          const f = x / Math.max(1, barW - 1)
          const idx = Math.round((invertCmap ? 1 - f : f) * 255) * 3
          c2d.fillStyle = `rgb(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]})`
          c2d.fillRect(barX + x, barY, 1, 14)
        }
        const [lo, hi] = getEffectiveRange(u)
        const mid = (lo + hi) / 2
        c2d.fillStyle = '#cbd5e1'
        c2d.font = '12px monospace'
        c2d.textAlign = 'left'
        c2d.fillText(formatSciNumber(lo, 4), barX, barY + 30)
        c2d.textAlign = 'center'
        c2d.fillText(formatSciNumber(mid, 4), barX + barW / 2, barY + 30)
        c2d.textAlign = 'right'
        c2d.fillText(formatSciNumber(hi, 4), barX + barW, barY + 30)
      }
      return out
    }
    const visibleCanvas = viewportEl.querySelector<HTMLCanvasElement>('canvas')
    return visibleCanvas
  }

  const exportPng = () => {
    const snap = renderExportSnapshotCanvas()
    if (!snap) {
      ctx.showToast('当前视图无可导出的图像')
      return
    }
    const base = (dataset?.fileName ?? 'scientific').replace(/\.[^.]+$/, '')
    const vname = selectedVar?.name.replace(/[^a-zA-Z0-9_-]+/g, '_') ?? 'view'
    snap.toBlob((blob) => {
      if (blob) {
        downloadBlob(blob, `${base}_${vname}.png`)
        ctx.showToast('已导出 PNG 图像')
      }
    }, 'image/png')
  }

  const exportCsv = () => {
    if (!selectedVar) return
    const base = (dataset?.fileName ?? 'scientific').replace(/\.[^.]+$/, '')
    const vname = selectedVar.name.replace(/[^a-zA-Z0-9_-]+/g, '_')

    if (currentUnpacked && selectedVar.shape.length >= 2) {
      const { rows, cols, values, mask } = currentUnpacked
      const lines: string[] = []
      const header = ['row_or_y']
      for (let c = 0; c < cols; c++) {
        header.push(currentXCoord && c < currentXCoord.values.length ? String(currentXCoord.values[c]) : `c${c}`)
      }
      lines.push(header.join(','))
      for (let r = 0; r < rows; r++) {
        const yHdr = currentYCoord && r < currentYCoord.values.length ? String(currentYCoord.values[r]) : `r${r}`
        const rowVals = [yHdr]
        const baseOff = r * cols
        for (let c = 0; c < cols; c++) {
          const i = baseOff + c
          rowVals.push(mask[i] === 0 && Number.isFinite(values[i]) ? String(values[i]) : '')
        }
        lines.push(rowVals.join(','))
      }
      downloadText(lines.join('\n'), `${base}_${vname}.csv`)
      ctx.showToast(`已导出 ${rows} × ${cols} CSV`)
      return
    }

    if (current1DValues && current1DValues.length > 0) {
      const lines = [`index,${vname}`]
      for (let i = 0; i < current1DValues.length; i++) {
        lines.push(`${i},${Number.isFinite(current1DValues[i]) ? current1DValues[i] : ''}`)
      }
      downloadText(lines.join('\n'), `${base}_${vname}.csv`)
      ctx.showToast(`已导出 ${current1DValues.length} 行 CSV`)
      return
    }

    ctx.showToast('当前变量无可导出的数值')
  }

  // ── Event Wiring ──────────────────────────────────────────────────────────
  ctx.toolbarSlot.querySelector('#sci-view-tabs')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-vt]')
    if (!btn) return
    viewTab = btn.dataset.vt as ViewTab
    renderMainViewport()
    void renderSliceBar()
  })
  ctx.toolbarSlot.querySelector('#sci-btn-png')!.addEventListener('click', exportPng)
  ctx.toolbarSlot.querySelector('#sci-btn-csv')!.addEventListener('click', exportCsv)
  ctx.toolbarSlot.querySelector('#sci-btn-pin')!.addEventListener('click', () => {
    const snap = renderExportSnapshotCanvas()
    if (!snap) {
      ctx.showToast('请先切换到热力图或曲线视图')
      return
    }
    const img = document.createElement('img')
    img.src = snap.toDataURL('image/png')
    img.style.width = '100%'
    img.style.borderRadius = '8px'
    ctx.pinElement(`${selectedVar?.name ?? dataset?.fileName ?? '科学图像'}`, img)
  })

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value
    renderSidebar()
  })

  sideBodyEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-var]')
    if (!btn || !dataset) return
    const nextVar = dataset.variables.find((v) => v.id === btn.dataset.var)
    if (!nextVar) return
    selectedVar = nextVar
    userTouchedFlipY = false
    initAxesForVar(selectedVar)
    cmapId = suggestColormapForVariable(selectedVar, dataset.fileName)
    if (viewTab === 'cdl' || (viewTab === 'map' && (!selectedVar.isNumeric || selectedVar.shape.length < 2))) {
      viewTab = selectedVar.isNumeric && selectedVar.shape.length >= 2 ? 'map' : selectedVar.isNumeric && selectedVar.shape.length === 1 ? 'plot1d' : 'table'
    }
    renderSidebar()
    void loadActiveVariableData(true)
  })

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return
    if (e.key === '[' && seriesEntries.length > 1) {
      e.preventDefault()
      void stepSeries(-1)
    } else if (e.key === ']' && seriesEntries.length > 1) {
      e.preventDefault()
      void stepSeries(1)
    }
  }
  window.addEventListener('keydown', onKeyDown)

  // ── Boot Initial View ────────────────────────────────────────────────────
  initAxesForVar(selectedVar)
  syncToc()
  renderSidebar()
  await buildSeriesList()
  if (destroyed) {
    dataset?.dispose()
    return { destroy() {} }
  }
  renderSeriesBar()
  await loadActiveVariableData(true)

  return {
    destroy() {
      destroyed = true
      stopSliceAnim()
      stopSeriesPlay()
      clearCanvasObservers()
      window.removeEventListener('keydown', onKeyDown)
      seriesCache.clear()
      dataset?.dispose()
      dataset = null
    },
    navigateToc(item) {
      if (item.id === 'sci:cdl') {
        viewTab = 'cdl'
        renderMainViewport()
        return
      }
      if (item.id.startsWith('sci:var:') && dataset) {
        const targetId = item.id.slice('sci:var:'.length)
        const v = dataset.variables.find((x) => x.id === targetId)
        if (v) {
          selectedVar = v
          userTouchedFlipY = false
          initAxesForVar(v)
          cmapId = suggestColormapForVariable(v, dataset.fileName)
          viewTab = v.isNumeric && v.shape.length >= 2 ? 'map' : v.isNumeric && v.shape.length === 1 ? 'plot1d' : 'table'
          renderSidebar()
          void loadActiveVariableData(true)
        }
      }
    },
    zoom(delta) {
      zoom = Math.min(40, Math.max(0.25, zoom * (delta > 0 ? 1.2 : 1 / 1.2)))
      drawMapCanvas()
    },
  }
}
