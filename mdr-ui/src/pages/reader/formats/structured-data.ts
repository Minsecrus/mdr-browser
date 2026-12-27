import Papa from 'papaparse'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import { mountCodeEditor, type MdrCodeEditorHandle } from '@shared/code-editor'
import { decodeTextAuto, formatBytes } from '../file-source'
import type { FormatContext, ViewerHandle } from '../types'

let sqlPromise: Promise<SqlJsStatic> | null = null
export function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({ locateFile: () => '/assets/wasm/sql-wasm.wasm' })
  }
  return sqlPromise
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface VirtualTableHandle {
  update(columns: string[], rows: unknown[][]): void
  destroy(): void
}

/**
 * High-performance 60fps virtual-scrolling table with sort, filter, and optional
 * SQLite WASM query drawer. Reused across CSV/TSV/JSONL/SQLite/XLSX/Parquet.
 */
export function mountVirtualTable(
  host: HTMLElement,
  initColumns: string[],
  initRows: unknown[][],
  opts: { enableSql?: boolean; extraBarHtml?: string; onStatus?: (s: string) => void } = {},
): VirtualTableHandle {
  let columns = initColumns
  let rawRows = initRows
  let filteredRows = initRows
  let sortCol = -1
  let sortAsc = true
  let queryText = ''
  let memDb: Database | null = null
  let sqlEditor: MdrCodeEditorHandle | null = null
  const ROW_H = 30

  host.innerHTML = `
    <div class="rdr-vtable-wrap">
      <div class="rdr-vtable-bar">
        <input class="mdr-input" id="vt-filter" placeholder="筛选行…" style="height:28px;width:220px;font-size:12.5px" />
        <span class="mdr-pill mdr-num" id="vt-count"></span>
        ${opts.enableSql ? `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="vt-sql-toggle">SQL 查询</button>` : ''}
        ${opts.extraBarHtml ?? ''}
      </div>
      <div id="vt-sql-drawer" hidden style="padding:10px 12px;background:var(--md-sys-color-surface-container);border-bottom:1px solid var(--md-sys-color-outline-variant)">
        <div class="mdr-row" style="margin-bottom:6px;align-items:flex-start">
          <div id="vt-sql-mount" style="flex:1;min-width:0"></div>
          <button class="mdr-btn mdr-btn-filled mdr-btn-sm" id="vt-sql-run">执行</button>
          <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="vt-sql-reset">还原</button>
        </div>
        <div id="vt-sql-err" style="color:var(--md-sys-color-error);font-size:12px"></div>
      </div>
      <div class="rdr-vtable-scroll" id="vt-scroll">
        <div class="rdr-vtable-header" id="vt-header"></div>
        <div id="vt-spacer" style="position:relative"></div>
      </div>
    </div>
  `

  const filterInput = host.querySelector<HTMLInputElement>('#vt-filter')!
  const countPill = host.querySelector<HTMLElement>('#vt-count')!
  const scrollEl = host.querySelector<HTMLElement>('#vt-scroll')!
  const headerEl = host.querySelector<HTMLElement>('#vt-header')!
  const spacerEl = host.querySelector<HTMLElement>('#vt-spacer')!

  const colWidth = (c: string) => Math.max(110, Math.min(260, c.length * 10 + 48))

  const recompute = () => {
    const q = queryText.trim().toLowerCase()
    filteredRows = q
      ? rawRows.filter((row) => row.some((v) => String(v ?? '').toLowerCase().includes(q)))
      : rawRows.slice()

    if (sortCol >= 0) {
      filteredRows.sort((a, b) => {
        const av = a[sortCol]
        const bv = b[sortCol]
        const an = Number(av)
        const bn = Number(bv)
        const cmp =
          Number.isFinite(an) && Number.isFinite(bn) && av !== '' && bv !== ''
            ? an - bn
            : String(av ?? '').localeCompare(String(bv ?? ''))
        return sortAsc ? cmp : -cmp
      })
    }

    const widths = columns.map(colWidth)
    const totalW = 54 + widths.reduce((s, w) => s + w, 0)
    headerEl.style.width = `${totalW}px`
    headerEl.innerHTML =
      `<div class="rdr-vcell mdr-num mdr-muted" style="width:54px">#</div>` +
      columns
        .map(
          (c, i) =>
            `<div class="rdr-vcell" data-col="${i}" style="width:${widths[i]}px;cursor:pointer" title="${esc(c)}">${esc(c)}${
              sortCol === i ? (sortAsc ? ' ▲' : ' ▼') : ''
            }</div>`,
        )
        .join('')

    spacerEl.style.width = `${totalW}px`
    spacerEl.style.height = `${filteredRows.length * ROW_H}px`
    countPill.textContent = `${filteredRows.length.toLocaleString()} × ${columns.length}`
    opts.onStatus?.(`${filteredRows.length.toLocaleString()} 行 · ${columns.length} 列`)
    renderVisible()
  }

  const renderVisible = () => {
    const widths = columns.map(colWidth)
    const top = scrollEl.scrollTop
    const viewH = scrollEl.clientHeight || 600
    const start = Math.max(0, Math.floor(top / ROW_H) - 10)
    const end = Math.min(filteredRows.length, Math.ceil((top + viewH) / ROW_H) + 12)

    const frag = document.createDocumentFragment()
    for (let i = start; i < end; i++) {
      const row = filteredRows[i]
      const el = document.createElement('div')
      el.className = 'rdr-vtable-row'
      el.style.top = `${i * ROW_H}px`
      let html = `<div class="rdr-vcell mdr-num mdr-muted" style="width:54px">${i + 1}</div>`
      for (let c = 0; c < columns.length; c++) {
        const val = row[c] == null ? '' : typeof row[c] === 'object' ? JSON.stringify(row[c]) : String(row[c])
        html += `<div class="rdr-vcell" style="width:${widths[c]}px" title="${esc(val)}">${esc(val)}</div>`
      }
      el.innerHTML = html
      frag.appendChild(el)
    }
    spacerEl.replaceChildren(frag)
  }

  headerEl.addEventListener('click', (e) => {
    const cell = (e.target as Element).closest<HTMLElement>('[data-col]')
    if (!cell) return
    const idx = Number(cell.dataset.col)
    if (sortCol === idx) sortAsc = !sortAsc
    else {
      sortCol = idx
      sortAsc = true
    }
    recompute()
  })

  filterInput.addEventListener('input', () => {
    queryText = filterInput.value
    scrollEl.scrollTop = 0
    recompute()
  })
  scrollEl.addEventListener('scroll', renderVisible, { passive: true })

  if (opts.enableSql) {
    const drawer = host.querySelector<HTMLElement>('#vt-sql-drawer')!
    const sqlMount = host.querySelector<HTMLElement>('#vt-sql-mount')!
    const errEl = host.querySelector<HTMLElement>('#vt-sql-err')!
    const origCols = () => initColumns
    const origRows = () => initRows

    const runVirtualSql = async () => {
      errEl.textContent = ''
      try {
        if (!memDb) {
          const SQL = await getSqlJs()
          memDb = new SQL.Database()
          const safeCols = initColumns.map((c, i) => `"${(c || `col_${i}`).replace(/"/g, '""')}"`)
          memDb.run(`CREATE TABLE data (${safeCols.join(', ')});`)
          const placeholders = safeCols.map(() => '?').join(', ')
          const stmt = memDb.prepare(`INSERT INTO data VALUES (${placeholders});`)
          memDb.run('BEGIN TRANSACTION;')
          const maxImport = Math.min(initRows.length, 50000)
          for (let i = 0; i < maxImport; i++) {
            const row = initRows[i]
            stmt.run(
              initColumns.map((_, ci) => {
                const v = row[ci]
                if (v == null) return null
                if (typeof v === 'number' || typeof v === 'string') return v
                if (typeof v === 'boolean') return v ? 1 : 0
                return JSON.stringify(v)
              }),
            )
          }
          stmt.free()
          memDb.run('COMMIT;')
        }
        const res = memDb.exec(sqlEditor?.getValue() ?? '')
        if (!res.length) {
          columns = ['Result']
          rawRows = [['(0 rows)']]
        } else {
          columns = res[0].columns
          rawRows = res[0].values
        }
        sortCol = -1
        recompute()
      } catch (e) {
        errEl.textContent = String(e)
      }
    }

    sqlEditor = mountCodeEditor(sqlMount, {
      id: 'vt-sql-input',
      value: 'SELECT * FROM data LIMIT 100;',
      language: 'sql',
      compact: true,
      minHeight: '60px',
      maxHeight: '180px',
      lineWrapping: true,
      onCtrlEnter: () => {
        void runVirtualSql()
      },
    })

    host.querySelector('#vt-sql-toggle')!.addEventListener('click', () => {
      drawer.hidden = !drawer.hidden
      if (!drawer.hidden) {
        sqlEditor?.view.requestMeasure()
        sqlEditor?.focus()
      }
    })
    host.querySelector('#vt-sql-reset')!.addEventListener('click', () => {
      columns = origCols()
      rawRows = origRows()
      sortCol = -1
      errEl.textContent = ''
      recompute()
    })
    host.querySelector('#vt-sql-run')!.addEventListener('click', () => {
      void runVirtualSql()
    })
  }

  recompute()

  return {
    update(nextCols, nextRows) {
      columns = nextCols
      rawRows = nextRows
      sortCol = -1
      recompute()
    },
    destroy() {
      sqlEditor?.destroy()
      sqlEditor = null
      memDb?.close()
      memDb = null
    },
  }
}

// ── Collapsible JSON Tree ───────────────────────────────────────────────────

function buildJsonNode(key: string | null, value: unknown, depth: number): HTMLElement {
  const wrap = document.createElement('div')
  wrap.style.paddingLeft = depth > 0 ? '16px' : '0'
  wrap.className = 'mdr-mono'
  wrap.style.lineHeight = '1.6'

  const keyHtml = key != null ? `<span style="color:var(--md-sys-color-primary)">"${esc(key)}"</span>: ` : ''

  if (value === null || typeof value !== 'object') {
    const color =
      typeof value === 'string'
        ? 'var(--md-sys-color-success)'
        : typeof value === 'number'
          ? 'var(--md-sys-color-tertiary)'
          : 'var(--md-sys-color-warning)'
    wrap.innerHTML = `${keyHtml}<span style="color:${color}">${esc(JSON.stringify(value))}</span>`
    return wrap
  }

  const isArr = Array.isArray(value)
  const entries = isArr ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>)
  const details = document.createElement('details')
  details.open = depth < 2 && entries.length <= 40

  const summary = document.createElement('summary')
  summary.style.cursor = 'pointer'
  summary.innerHTML = `${keyHtml}<span class="mdr-muted">${isArr ? `[${entries.length}]` : `{${entries.length}}`}</span>`
  details.appendChild(summary)

  let loaded = false
  const populate = () => {
    if (loaded) return
    loaded = true
    const max = Math.min(entries.length, 300)
    for (let i = 0; i < max; i++) {
      details.appendChild(buildJsonNode(entries[i][0], entries[i][1], depth + 1))
    }
    if (entries.length > max) {
      const more = document.createElement('div')
      more.className = 'mdr-muted'
      more.style.paddingLeft = '16px'
      more.textContent = `… ${entries.length - max} more entries`
      details.appendChild(more)
    }
  }
  if (details.open) populate()
  details.addEventListener('toggle', () => {
    if (details.open) populate()
  })
  wrap.appendChild(details)
  return wrap
}

// ── Parquet Thrift Compact Protocol Footer Parser ───────────────────────────

interface ParquetMeta {
  version: number
  numRows: number
  createdBy: string
  columns: { name: string; type: string; repetition: string }[]
  rowGroups: { numRows: number; totalByteSize: number; codecs: string[] }[]
}

const PQ_TYPES = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY']
const PQ_REP = ['REQUIRED', 'OPTIONAL', 'REPEATED']
const PQ_CODECS = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'LZO', 'BROTLI', 'LZ4', 'ZSTD', 'LZ4_RAW']

class ThriftCompactReader {
  pos = 0
  constructor(private buf: Uint8Array) {}
  u8() {
    return this.buf[this.pos++] ?? 0
  }
  varint(): number {
    let shift = 0
    let res = 0
    while (this.pos < this.buf.length) {
      const b = this.buf[this.pos++]
      res += (b & 0x7f) * 2 ** shift
      if ((b & 0x80) === 0) break
      shift += 7
    }
    return res
  }
  zigzag(): number {
    const n = this.varint()
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2
  }
  str(): string {
    const len = this.varint()
    const out = new TextDecoder().decode(this.buf.subarray(this.pos, this.pos + len))
    this.pos += len
    return out
  }
  skip(type: number): void {
    switch (type) {
      case 1:
      case 2:
        return
      case 3:
        this.pos += 1
        return
      case 4:
      case 5:
      case 6:
        this.varint()
        return
      case 7:
        this.pos += 8
        return
      case 8: {
        const len = this.varint()
        this.pos += len
        return
      }
      case 9:
      case 10: {
        const h = this.u8()
        let size = (h >> 4) & 0x0f
        if (size === 15) size = this.varint()
        const elemType = h & 0x0f
        for (let i = 0; i < size; i++) this.skip(elemType)
        return
      }
      case 11: {
        const size = this.varint()
        if (size === 0) return
        const kv = this.u8()
        const kt = (kv >> 4) & 0x0f
        const vt = kv & 0x0f
        for (let i = 0; i < size; i++) {
          this.skip(kt)
          this.skip(vt)
        }
        return
      }
      case 12:
        this.readStruct(() => false)
        return
    }
  }
  readStruct(onField: (fieldId: number, type: number) => boolean) {
    let lastId = 0
    while (this.pos < this.buf.length) {
      const b = this.u8()
      if (b === 0) break
      const delta = (b >> 4) & 0x0f
      const type = b & 0x0f
      const id = delta === 0 ? this.zigzag() : lastId + delta
      lastId = id
      if (!onField(id, type)) this.skip(type)
    }
  }
  readListHeader(): { size: number; elemType: number } {
    const h = this.u8()
    let size = (h >> 4) & 0x0f
    if (size === 15) size = this.varint()
    return { size, elemType: h & 0x0f }
  }
}

function parseParquetFooter(footerBytes: Uint8Array): ParquetMeta {
  const r = new ThriftCompactReader(footerBytes)
  const meta: ParquetMeta = { version: 0, numRows: 0, createdBy: '', columns: [], rowGroups: [] }
  r.readStruct((id, type) => {
    if (id === 1 && type === 5) {
      meta.version = r.zigzag()
      return true
    }
    if (id === 2 && type === 9) {
      const { size } = r.readListHeader()
      for (let i = 0; i < size; i++) {
        let name = ''
        let ptype = -1
        let rep = -1
        r.readStruct((fid, ft) => {
          if (fid === 1 && ft === 5) {
            ptype = r.zigzag()
            return true
          }
          if (fid === 3 && ft === 5) {
            rep = r.zigzag()
            return true
          }
          if (fid === 4 && ft === 8) {
            name = r.str()
            return true
          }
          return false
        })
        if (ptype >= 0) {
          meta.columns.push({ name, type: PQ_TYPES[ptype] ?? `T${ptype}`, repetition: PQ_REP[rep] ?? '' })
        }
      }
      return true
    }
    if (id === 3 && type === 6) {
      meta.numRows = r.zigzag()
      return true
    }
    if (id === 4 && type === 9) {
      const { size } = r.readListHeader()
      for (let i = 0; i < size; i++) {
        let totalByteSize = 0
        let numRows = 0
        const codecs = new Set<string>()
        r.readStruct((fid, ft) => {
          if (fid === 1 && ft === 9) {
            const { size: cs } = r.readListHeader()
            for (let c = 0; c < cs; c++) {
              r.readStruct((cfid, cft) => {
                if (cfid === 3 && cft === 12) {
                  r.readStruct((mfid, mft) => {
                    if (mfid === 4 && mft === 5) {
                      const code = r.zigzag()
                      codecs.add(PQ_CODECS[code] ?? `C${code}`)
                      return true
                    }
                    return false
                  })
                  return true
                }
                return false
              })
            }
            return true
          }
          if (fid === 2 && ft === 6) {
            totalByteSize = r.zigzag()
            return true
          }
          if (fid === 3 && ft === 6) {
            numRows = r.zigzag()
            return true
          }
          return false
        })
        meta.rowGroups.push({ numRows, totalByteSize, codecs: Array.from(codecs) })
      }
      return true
    }
    if (id === 6 && type === 8) {
      meta.createdBy = r.str()
      return true
    }
    return false
  })
  return meta
}

// ── Arrow / Feather IPC Flatbuffer Footer Parser ────────────────────────────

function parseArrowFooter(bytes: Uint8Array): { version: number; fields: { name: string; nullable: boolean }[]; batches: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fields: { name: string; nullable: boolean }[] = []
  let version = 0
  let batches = 0
  // Locate footer: ARROW1 (6 bytes) at end, preceded by 4-byte LE footer length
  if (bytes.length > 16) {
    const tailMagic = String.fromCharCode(...bytes.subarray(bytes.length - 6))
    if (tailMagic === 'ARROW1') {
      const footerLen = dv.getInt32(bytes.length - 10, true)
      const fStart = bytes.length - 10 - footerLen
      if (fStart >= 0 && footerLen > 0) {
        const fdv = new DataView(bytes.buffer, bytes.byteOffset + fStart, footerLen)
        const readVtable = (tableOff: number, slot: number) => {
          const vtableOff = tableOff - fdv.getInt32(tableOff, true)
          const vtableLen = fdv.getUint16(vtableOff, true)
          const fieldOff = 4 + slot * 2
          if (fieldOff >= vtableLen) return 0
          const rel = fdv.getUint16(vtableOff + fieldOff, true)
          return rel ? tableOff + rel : 0
        }
        const readStr = (off: number) => {
          const sOff = off + fdv.getUint32(off, true)
          const len = fdv.getUint32(sOff, true)
          return new TextDecoder().decode(bytes.subarray(fStart + sOff + 4, fStart + sOff + 4 + len))
        }
        const root = fdv.getUint32(0, true)
        const vOff = readVtable(root, 0)
        if (vOff) version = fdv.getInt16(vOff, true)
        const schemaRef = readVtable(root, 1)
        if (schemaRef) {
          const schemaOff = schemaRef + fdv.getUint32(schemaRef, true)
          const fieldsRef = readVtable(schemaOff, 1)
          if (fieldsRef) {
            const vecOff = fieldsRef + fdv.getUint32(fieldsRef, true)
            const count = fdv.getUint32(vecOff, true)
            for (let i = 0; i < count; i++) {
              const elemRef = vecOff + 4 + i * 4
              const fieldOff = elemRef + fdv.getUint32(elemRef, true)
              const nameOff = readVtable(fieldOff, 0)
              const nullOff = readVtable(fieldOff, 1)
              fields.push({
                name: nameOff ? readStr(nameOff) : `field_${i}`,
                nullable: nullOff ? fdv.getUint8(nullOff) !== 0 : true,
              })
            }
          }
        }
        const batchRef = readVtable(root, 3)
        if (batchRef) {
          const vecOff = batchRef + fdv.getUint32(batchRef, true)
          batches = fdv.getUint32(vecOff, true)
        }
      }
    }
  }
  return { version, fields, batches }
}

// ── Public Format Entrypoints ───────────────────────────────────────────────

export async function renderStructuredData(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')

  if (ctx.format === 'csv') {
    const { text } = decodeTextAuto(await ctx.file.readAll())
    const parsed = Papa.parse<string[]>(text, {
      delimiter: ctx.file.ext === 'tsv' ? '\t' : undefined,
      skipEmptyLines: true,
    })
    const allRows = parsed.data
    const cols = allRows[0] ?? ['col_0']
    const dataRows = allRows.slice(1)
    const vt = mountVirtualTable(ctx.container, cols, dataRows, {
      enableSql: true,
      onStatus: (s) => ctx.setStatus(`${ctx.file.ext.toUpperCase()} · ${s}`),
    })
    return {
      destroy() {
        vt.destroy()
        ctx.container.classList.remove('full-bleed')
      },
    }
  }

  if (ctx.format === 'json' || ctx.format === 'jsonl') {
    const { text } = decodeTextAuto(await ctx.file.readAll())
    const data: unknown =
      ctx.format === 'jsonl'
        ? text
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : JSON.parse(text)

    const isTabular =
      Array.isArray(data) && data.length > 0 && data.every((x) => x && typeof x === 'object' && !Array.isArray(x))

    let mode: 'tree' | 'table' = isTabular && ctx.format === 'jsonl' ? 'table' : 'tree'
    let vt: VirtualTableHandle | null = null

    ctx.toolbarSlot.innerHTML = isTabular
      ? `<div class="mdr-segmented" id="js-mode">
           <button data-m="tree" class="${mode === 'tree' ? 'active' : ''}">树状</button>
           <button data-m="table" class="${mode === 'table' ? 'active' : ''}">表格 / SQL</button>
         </div>`
      : ''

    const render = () => {
      vt?.destroy()
      vt = null
      if (mode === 'table' && isTabular) {
        const arr = data as Record<string, unknown>[]
        const keySet = new Set<string>()
        for (const r of arr.slice(0, 200)) Object.keys(r).forEach((k) => keySet.add(k))
        const cols = Array.from(keySet)
        const rows = arr.map((r) => cols.map((c) => r[c]))
        vt = mountVirtualTable(ctx.container, cols, rows, {
          enableSql: true,
          onStatus: (s) => ctx.setStatus(`${ctx.format.toUpperCase()} · ${s}`),
        })
      } else {
        const box = document.createElement('div')
        box.style.cssText = 'height:100%;overflow:auto;padding:18px 24px'
        box.appendChild(buildJsonNode(null, data, 0))
        ctx.container.replaceChildren(box)
        ctx.setStatus(`${ctx.format.toUpperCase()} · ${formatBytes(ctx.file.size)}`)
      }
    }

    ctx.toolbarSlot.querySelector('#js-mode')?.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-m]')
      if (!btn) return
      mode = btn.dataset.m as 'tree' | 'table'
      ctx.toolbarSlot.querySelectorAll('#js-mode button').forEach((b) => b.classList.toggle('active', b === btn))
      render()
    })

    render()
    return {
      destroy() {
        vt?.destroy()
        ctx.container.classList.remove('full-bleed')
      },
    }
  }

  if (ctx.format === 'sqlite') {
    const SQL = await getSqlJs()
    const bytes = await ctx.file.readAll()
    const db = new SQL.Database(bytes)

    const tablesRes = db.exec(`SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name;`)
    const tables = (tablesRes[0]?.values ?? []).map((r) => ({
      name: String(r[0]),
      type: String(r[1]),
      sql: String(r[2] ?? ''),
    }))

    ctx.container.innerHTML = `
      <div class="rdr-vtable-wrap">
        <div class="rdr-vtable-bar" id="sq-tables" style="gap:6px">
          ${tables
            .map(
              (t, i) =>
                `<button class="mdr-chip ${i === 0 ? 'selected' : ''}" data-t="${esc(t.name)}">${esc(t.name)}</button>`,
            )
            .join('')}
        </div>
        <div style="padding:10px 12px;background:var(--md-sys-color-surface-container);border-bottom:1px solid var(--md-sys-color-outline-variant)">
          <div class="mdr-row" style="align-items:flex-start">
            <div id="sq-query-mount" style="flex:1;min-width:0"></div>
            <button class="mdr-btn mdr-btn-filled mdr-btn-sm" id="sq-run">执行 SQL</button>
          </div>
          <div id="sq-err" style="color:var(--md-sys-color-error);font-size:12px;margin-top:4px"></div>
        </div>
        <div id="sq-result" style="flex:1;min-height:0"></div>
      </div>
    `

    const sqMount = ctx.container.querySelector<HTMLElement>('#sq-query-mount')!
    const errEl = ctx.container.querySelector<HTMLElement>('#sq-err')!
    const resultHost = ctx.container.querySelector<HTMLElement>('#sq-result')!
    let vt: VirtualTableHandle | null = null

    const runSql = (sql: string) => {
      errEl.textContent = ''
      try {
        const res = db.exec(sql)
        const cols = res[0]?.columns ?? ['Result']
        const rows = res[0]?.values ?? [['(0 rows)']]
        if (!vt) {
          vt = mountVirtualTable(resultHost, cols, rows, {
            onStatus: (s) => ctx.setStatus(`SQLite · ${tables.length} 表 · ${s}`),
          })
        } else {
          vt.update(cols, rows)
        }
      } catch (e) {
        errEl.textContent = String(e)
      }
    }

    const initialSql = tables[0] ? `SELECT * FROM "${tables[0].name}" LIMIT 500;` : 'SELECT name FROM sqlite_master;'
    const sqEditor = mountCodeEditor(sqMount, {
      id: 'sq-query',
      value: initialSql,
      language: 'sql',
      compact: true,
      minHeight: '64px',
      maxHeight: '180px',
      lineWrapping: true,
      onCtrlEnter: (sql) => runSql(sql),
    })

    ctx.container.querySelector('#sq-tables')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-t]')
      if (!btn) return
      ctx.container.querySelectorAll('#sq-tables button').forEach((b) => b.classList.toggle('selected', b === btn))
      const q = `SELECT * FROM "${btn.dataset.t}" LIMIT 500;`
      sqEditor.setValue(q)
      runSql(q)
    })
    ctx.container.querySelector('#sq-run')!.addEventListener('click', () => runSql(sqEditor.getValue()))
    ctx.setToc(tables.map((t) => ({ id: t.name, label: `${t.name} (${t.type})`, depth: 0 })))
    runSql(sqEditor.getValue())

    return {
      navigateToc: (item) => {
        const q = `SELECT * FROM "${item.id}" LIMIT 500;`
        sqEditor.setValue(q)
        runSql(q)
      },
      destroy() {
        sqEditor.destroy()
        vt?.destroy()
        db.close()
        ctx.container.classList.remove('full-bleed')
      },
    }
  }

  // Parquet / Arrow / Feather (Range-friendly binary metadata + schema inspector)
  if (ctx.format === 'parquet') {
    const tail = await ctx.file.readRange(Math.max(0, ctx.file.size - 8), ctx.file.size)
    const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
    const footerLen = tail.length >= 8 ? dv.getUint32(0, true) : 0
    const magic = tail.length >= 8 ? String.fromCharCode(tail[4], tail[5], tail[6], tail[7]) : ''
    let meta: ParquetMeta | null = null
    if (magic === 'PAR1' && footerLen > 0 && footerLen < ctx.file.size) {
      const footerBytes = await ctx.file.readRange(ctx.file.size - 8 - footerLen, ctx.file.size - 8)
      meta = parseParquetFooter(footerBytes)
    }

    const panel = document.createElement('div')
    panel.className = 'mdr-container'
    panel.style.overflow = 'auto'
    panel.innerHTML = meta
      ? `
        <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Rows</div><div class="mdr-num" style="font-size:20px;font-weight:600">${meta.numRows.toLocaleString()}</div></div>
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Columns</div><div class="mdr-num" style="font-size:20px;font-weight:600">${meta.columns.length}</div></div>
          <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Row Groups</div><div class="mdr-num" style="font-size:20px;font-weight:600">${meta.rowGroups.length}</div></div>
        </div>
        <div class="mdr-panel" style="margin-bottom:16px">
          <div class="mdr-between" style="margin-bottom:10px"><strong>Schema</strong><span class="mdr-muted" style="font-size:12px">${esc(meta.createdBy)}</span></div>
          <table class="mdr-table"><thead><tr><th>Column</th><th>Physical Type</th><th>Repetition</th></tr></thead>
          <tbody>${meta.columns.map((c) => `<tr><td class="mdr-mono">${esc(c.name)}</td><td><span class="mdr-pill">${esc(c.type)}</span></td><td class="mdr-muted">${esc(c.repetition)}</td></tr>`).join('')}</tbody></table>
        </div>
        <div class="mdr-panel">
          <strong style="display:block;margin-bottom:10px">Row Groups</strong>
          <table class="mdr-table"><thead><tr><th>#</th><th>Rows</th><th>Uncompressed Size</th><th>Codecs</th></tr></thead>
          <tbody>${meta.rowGroups.map((g, i) => `<tr><td class="mdr-num">${i}</td><td class="mdr-num">${g.numRows.toLocaleString()}</td><td class="mdr-num">${formatBytes(g.totalByteSize)}</td><td>${esc(g.codecs.join(', '))}</td></tr>`).join('')}</tbody></table>
        </div>
      `
      : `<div class="mdr-panel">Invalid Parquet footer (magic: ${esc(magic)})</div>`
    ctx.container.replaceChildren(panel)
    ctx.setStatus(`Parquet · ${meta ? `${meta.numRows.toLocaleString()} rows · ${meta.columns.length} cols` : formatBytes(ctx.file.size)}`)
    return {
      destroy() {
        ctx.container.classList.remove('full-bleed')
      },
    }
  }

  // Arrow / Feather
  const bytes = await ctx.file.readAll()
  const arrow = parseArrowFooter(bytes)
  const panel = document.createElement('div')
  panel.className = 'mdr-container'
  panel.style.overflow = 'auto'
  panel.innerHTML = `
    <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
      <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Format</div><div style="font-size:18px;font-weight:600">Arrow IPC v${arrow.version}</div></div>
      <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Fields</div><div class="mdr-num" style="font-size:20px;font-weight:600">${arrow.fields.length}</div></div>
      <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Record Batches</div><div class="mdr-num" style="font-size:20px;font-weight:600">${arrow.batches}</div></div>
    </div>
    <div class="mdr-panel">
      <strong style="display:block;margin-bottom:10px">Arrow Schema</strong>
      <table class="mdr-table"><thead><tr><th>#</th><th>Field</th><th>Nullable</th></tr></thead>
      <tbody>${arrow.fields.map((f, i) => `<tr><td class="mdr-num">${i}</td><td class="mdr-mono">${esc(f.name)}</td><td>${f.nullable ? 'yes' : 'no'}</td></tr>`).join('')}</tbody></table>
    </div>
  `
  ctx.container.replaceChildren(panel)
  ctx.setStatus(`Arrow/Feather · ${arrow.fields.length} fields · ${arrow.batches} batches`)
  return {
    destroy() {
      ctx.container.classList.remove('full-bleed')
    },
  }
}
