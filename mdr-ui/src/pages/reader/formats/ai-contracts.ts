import yaml from 'js-yaml'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { decodeTextAuto, formatBytes } from '../file-source'
import type { FormatContext, ViewerHandle } from '../types'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function fmtParams(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(n)
}

// ── 1. SafeTensors Header-Only Range Parser ─────────────────────────────────

async function renderSafetensors(ctx: FormatContext): Promise<ViewerHandle> {
  const lenBuf = await ctx.file.readRange(0, 8)
  const dv = new DataView(lenBuf.buffer, lenBuf.byteOffset, lenBuf.byteLength)
  const headerLen = Number(dv.getBigUint64(0, true))
  if (headerLen <= 0 || headerLen > 64 * 1024 * 1024) {
    ctx.container.innerHTML = `<div class="mdr-container"><div class="mdr-panel">Invalid safetensors header length: ${headerLen}</div></div>`
    return { destroy() {} }
  }
  const headerBytes = await ctx.file.readRange(8, 8 + headerLen)
  const header = JSON.parse(new TextDecoder().decode(headerBytes)) as Record<
    string,
    { dtype?: string; shape?: number[]; data_offsets?: [number, number] } | Record<string, string>
  >

  const metadata = (header.__metadata__ ?? {}) as Record<string, string>
  const tensors: { name: string; dtype: string; shape: number[]; params: number; bytes: number }[] = []
  let totalParams = 0
  const dtypeCounts = new Map<string, number>()

  for (const [k, v] of Object.entries(header)) {
    if (k === '__metadata__') continue
    const t = v as { dtype?: string; shape?: number[]; data_offsets?: [number, number] }
    const shape = t.shape ?? []
    const params = shape.reduce((a, b) => a * b, 1)
    const bytes = t.data_offsets ? t.data_offsets[1] - t.data_offsets[0] : 0
    totalParams += params
    dtypeCounts.set(t.dtype ?? '?', (dtypeCounts.get(t.dtype ?? '?') ?? 0) + 1)
    tensors.push({ name: k, dtype: t.dtype ?? '?', shape, params, bytes })
  }

  ctx.container.innerHTML = `
    <div class="mdr-container">
      <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Parameters</div><div class="mdr-num" style="font-size:22px;font-weight:600">${fmtParams(totalParams)}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Tensors</div><div class="mdr-num" style="font-size:22px;font-weight:600">${tensors.length}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Header / File</div><div class="mdr-num" style="font-size:16px;font-weight:600">${formatBytes(headerLen)} / ${formatBytes(ctx.file.size)}</div></div>
      </div>
      <div class="mdr-row" style="margin-bottom:14px;flex-wrap:wrap">
        ${Array.from(dtypeCounts.entries()).map(([dt, cnt]) => `<span class="mdr-pill">${esc(dt)}: ${cnt}</span>`).join('')}
        ${Object.entries(metadata).map(([k, v]) => `<span class="mdr-pill">${esc(k)}=${esc(String(v).slice(0, 40))}</span>`).join('')}
      </div>
      <div class="mdr-panel">
        <input class="mdr-input" id="st-q" placeholder="筛选 Tensor 名称…" style="width:280px;height:30px;margin-bottom:10px" />
        <table class="mdr-table" id="st-tbl"><thead><tr><th>Tensor</th><th>DType</th><th>Shape</th><th>Params</th><th>Size</th></tr></thead><tbody></tbody></table>
      </div>
    </div>
  `
  const tbody = ctx.container.querySelector<HTMLElement>('#st-tbl tbody')!
  const qEl = ctx.container.querySelector<HTMLInputElement>('#st-q')!
  const renderRows = () => {
    const q = qEl.value.trim().toLowerCase()
    const list = q ? tensors.filter((t) => t.name.toLowerCase().includes(q)) : tensors
    tbody.innerHTML = list
      .slice(0, 500)
      .map(
        (t) =>
          `<tr><td class="mdr-mono">${esc(t.name)}</td><td><span class="mdr-pill">${esc(t.dtype)}</span></td><td class="mdr-mono">[${t.shape.join(', ')}]</td><td class="mdr-num">${fmtParams(t.params)}</td><td class="mdr-num">${formatBytes(t.bytes)}</td></tr>`,
      )
      .join('')
  }
  qEl.addEventListener('input', renderRows)
  renderRows()
  ctx.setStatus(`SafeTensors (header-only) · ${fmtParams(totalParams)} params · ${tensors.length} tensors`)
  return { destroy() {} }
}

// ── 2. GGUF Header-Only Range Parser ────────────────────────────────────────

const GGML_TYPES = [
  'F32', 'F16', 'Q4_0', 'Q4_1', 'Q4_2', 'Q4_3', 'Q5_0', 'Q5_1', 'Q8_0', 'Q8_1',
  'Q2_K', 'Q3_K', 'Q4_K', 'Q5_K', 'Q6_K', 'Q8_K', 'IQ2_XXS', 'IQ2_XS', 'IQ3_XXS',
  'IQ1_S', 'IQ4_NL', 'IQ3_S', 'IQ2_S', 'IQ4_XS', 'I8', 'I16', 'I32', 'I64', 'F64', 'IQ1_M', 'BF16',
]

async function renderGguf(ctx: FormatContext): Promise<ViewerHandle> {
  // Read first 4 MB (covers even huge tokenizer vocab headers without touching multi-GB weights)
  const probeSize = Math.min(ctx.file.size, 4 * 1024 * 1024)
  const buf = await ctx.file.readRange(0, probeSize)
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const dec = new TextDecoder()

  let pos = 0
  const magic = dec.decode(buf.subarray(0, 4))
  pos += 4
  const version = dv.getUint32(pos, true)
  pos += 4
  const tensorCount = Number(dv.getBigUint64(pos, true))
  pos += 8
  const kvCount = Number(dv.getBigUint64(pos, true))
  pos += 8

  const readStr = () => {
    const len = Number(dv.getBigUint64(pos, true))
    pos += 8
    const s = dec.decode(buf.subarray(pos, pos + Math.min(len, 512)))
    pos += len
    return len > 512 ? `${s}… (${len} bytes)` : s
  }

  const readVal = (vtype: number): unknown => {
    switch (vtype) {
      case 0: return buf[pos++]
      case 1: return dv.getInt8(pos++)
      case 2: { const v = dv.getUint16(pos, true); pos += 2; return v }
      case 3: { const v = dv.getInt16(pos, true); pos += 2; return v }
      case 4: { const v = dv.getUint32(pos, true); pos += 4; return v }
      case 5: { const v = dv.getInt32(pos, true); pos += 4; return v }
      case 6: { const v = dv.getFloat32(pos, true); pos += 4; return Number(v.toFixed(4)) }
      case 7: return buf[pos++] !== 0
      case 8: return readStr()
      case 9: {
        const etype = dv.getUint32(pos, true)
        pos += 4
        const len = Number(dv.getBigUint64(pos, true))
        pos += 8
        const sample: unknown[] = []
        for (let i = 0; i < len && pos < buf.length; i++) {
          const v = readVal(etype)
          if (i < 6) sample.push(v)
        }
        return `[Array(${len}): ${sample.join(', ')}${len > 6 ? ', …' : ''}]`
      }
      case 10: { const v = Number(dv.getBigUint64(pos, true)); pos += 8; return v }
      case 11: { const v = Number(dv.getBigInt64(pos, true)); pos += 8; return v }
      case 12: { const v = dv.getFloat64(pos, true); pos += 8; return v }
      default: return '?'
    }
  }

  const kvs: [string, string][] = []
  try {
    for (let i = 0; i < kvCount && pos < buf.length - 8; i++) {
      const k = readStr()
      const vt = dv.getUint32(pos, true)
      pos += 4
      const v = readVal(vt)
      kvs.push([k, String(v)])
    }
  } catch {
    // Header exceeded 4MB probe window
  }

  const tensors: { name: string; dims: number[]; type: string; params: number }[] = []
  let totalParams = 0
  try {
    for (let i = 0; i < tensorCount && pos < buf.length - 24; i++) {
      const name = readStr()
      const ndims = dv.getUint32(pos, true)
      pos += 4
      const dims: number[] = []
      for (let d = 0; d < ndims; d++) {
        dims.push(Number(dv.getBigUint64(pos, true)))
        pos += 8
      }
      const gtype = dv.getUint32(pos, true)
      pos += 4
      pos += 8 // offset
      const params = dims.reduce((a, b) => a * b, 1)
      totalParams += params
      tensors.push({ name, dims, type: GGML_TYPES[gtype] ?? `T${gtype}`, params })
    }
  } catch {
    // partial tensor table
  }

  ctx.container.innerHTML = `
    <div class="mdr-container">
      <div class="mdr-grid mdr-grid-3" style="margin-bottom:16px">
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">GGUF</div><div style="font-size:20px;font-weight:600">${esc(magic)} v${version}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">Tensors / Params</div><div class="mdr-num" style="font-size:20px;font-weight:600">${tensorCount} · ${totalParams ? fmtParams(totalParams) : formatBytes(ctx.file.size)}</div></div>
        <div class="mdr-card-tonal"><div class="mdr-muted" style="font-size:12px">KV Metadata</div><div class="mdr-num" style="font-size:20px;font-weight:600">${kvCount} keys</div></div>
      </div>
      <div class="mdr-panel" style="margin-bottom:16px"><strong>Metadata KV</strong>
        <table class="mdr-table"><thead><tr><th>Key</th><th>Value</th></tr></thead>
        <tbody>${kvs.filter(([k]) => !k.includes('tokenizer.ggml.tokens') && !k.includes('merges')).map(([k, v]) => `<tr><td class="mdr-mono">${esc(k)}</td><td class="mdr-mono" style="word-break:break-all">${esc(v)}</td></tr>`).join('')}</tbody></table>
      </div>
      ${
        tensors.length
          ? `<div class="mdr-panel"><strong>Tensors (${tensors.length} / ${tensorCount})</strong>
               <table class="mdr-table"><thead><tr><th>Name</th><th>Quant</th><th>Shape</th><th>Params</th></tr></thead>
               <tbody>${tensors.slice(0, 400).map((t) => `<tr><td class="mdr-mono">${esc(t.name)}</td><td><span class="mdr-pill">${esc(t.type)}</span></td><td class="mdr-mono">[${t.dims.join(', ')}]</td><td class="mdr-num">${fmtParams(t.params)}</td></tr>`).join('')}</tbody></table>
             </div>`
          : ''
      }
    </div>
  `
  ctx.setStatus(`GGUF v${version} (header-only) · ${tensorCount} tensors · ${kvCount} KV`)
  return { destroy() {} }
}

// ── 3. ONNX Protobuf Wire Decoder + Interactive Computation Graph Canvas ────

interface OnnxNode {
  name: string
  opType: string
  inputs: string[]
  outputs: string[]
  attrs: string[]
}

function readPbVarint(buf: Uint8Array, ref: { p: number }): number {
  let res = 0
  let shift = 0
  while (ref.p < buf.length) {
    const b = buf[ref.p++]
    res += (b & 0x7f) * 2 ** shift
    if ((b & 0x80) === 0) break
    shift += 7
  }
  return res
}

function walkProto(buf: Uint8Array, onField: (field: number, wire: number, slice: Uint8Array | number) => void) {
  const ref = { p: 0 }
  while (ref.p < buf.length) {
    const tag = readPbVarint(buf, ref)
    const field = tag >>> 3
    const wire = tag & 7
    if (wire === 0) onField(field, wire, readPbVarint(buf, ref))
    else if (wire === 1) {
      ref.p += 8
    } else if (wire === 2) {
      const len = readPbVarint(buf, ref)
      const sub = buf.subarray(ref.p, ref.p + len)
      ref.p += len
      onField(field, wire, sub)
    } else if (wire === 5) {
      ref.p += 4
    } else break
  }
}

function parseOnnx(bytes: Uint8Array) {
  const dec = new TextDecoder()
  let producer = ''
  let irVersion = 0
  let graphName = ''
  const nodes: OnnxNode[] = []
  const inputs: string[] = []
  const outputs: string[] = []

  walkProto(bytes, (field, wire, val) => {
    if (field === 1 && wire === 0) irVersion = val as number
    else if (field === 2 && wire === 2) producer = dec.decode(val as Uint8Array)
    else if (field === 7 && wire === 2) {
      // GraphProto
      walkProto(val as Uint8Array, (gf, gw, gv) => {
        if (gf === 2 && gw === 2) graphName = dec.decode(gv as Uint8Array)
        else if (gf === 1 && gw === 2) {
          const n: OnnxNode = { name: '', opType: '', inputs: [], outputs: [], attrs: [] }
          walkProto(gv as Uint8Array, (nf, nw, nv) => {
            if (nf === 1 && nw === 2) n.inputs.push(dec.decode(nv as Uint8Array))
            else if (nf === 2 && nw === 2) n.outputs.push(dec.decode(nv as Uint8Array))
            else if (nf === 3 && nw === 2) n.name = dec.decode(nv as Uint8Array)
            else if (nf === 4 && nw === 2) n.opType = dec.decode(nv as Uint8Array)
            else if (nf === 5 && nw === 2) {
              let aname = ''
              walkProto(nv as Uint8Array, (af, aw, av) => {
                if (af === 1 && aw === 2) aname = dec.decode(av as Uint8Array)
              })
              if (aname) n.attrs.push(aname)
            }
          })
          nodes.push(n)
        } else if ((gf === 11 || gf === 12) && gw === 2) {
          walkProto(gv as Uint8Array, (vf, vw, vv) => {
            if (vf === 1 && vw === 2) {
              const s = dec.decode(vv as Uint8Array)
              if (gf === 11) inputs.push(s)
              else outputs.push(s)
            }
          })
        }
      })
    }
  })

  return { irVersion, producer, graphName, nodes, inputs, outputs }
}

async function renderOnnx(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const model = parseOnnx(await ctx.file.readAll())

  // Compute topological layers for interactive Canvas DAG
  const producerMap = new Map<string, number>()
  model.nodes.forEach((n, idx) => n.outputs.forEach((o) => producerMap.set(o, idx)))
  const layers = new Int32Array(model.nodes.length)
  for (let i = 0; i < model.nodes.length; i++) {
    let maxL = 0
    for (const inp of model.nodes[i].inputs) {
      const p = producerMap.get(inp)
      if (p != null && p < i) maxL = Math.max(maxL, layers[p] + 1)
    }
    layers[i] = maxL
  }

  const byLayer = new Map<number, number[]>()
  layers.forEach((l, i) => {
    const arr = byLayer.get(l) ?? []
    arr.push(i)
    byLayer.set(l, arr)
  })

  const pos = model.nodes.map(() => ({ x: 0, y: 0, w: 148, h: 38 }))
  for (const [layer, ids] of byLayer.entries()) {
    ids.forEach((id, col) => {
      pos[id] = { x: 40 + col * 184, y: 36 + layer * 78, w: 150, h: 38 }
    })
  }

  ctx.container.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 290px;height:100%;min-height:0">
      <div class="rdr-canvas-box"><canvas id="onnx-cv" style="width:100%;height:100%;display:block;cursor:grab"></canvas></div>
      <div style="border-left:1px solid var(--md-sys-color-outline-variant);background:var(--md-sys-color-surface-container-low);padding:14px;overflow:auto">
        <div class="mdr-muted" style="font-size:11.5px;margin-bottom:4px">ONNX IR v${model.irVersion} · ${esc(model.producer)}</div>
        <strong style="display:block;margin-bottom:12px">${esc(model.graphName || ctx.file.name)}</strong>
        <div class="mdr-row" style="flex-wrap:wrap;margin-bottom:14px">
          <span class="mdr-pill">${model.nodes.length} ops</span>
          <span class="mdr-pill">${model.inputs.length} in</span>
          <span class="mdr-pill">${model.outputs.length} out</span>
        </div>
        <div id="onnx-detail" class="mdr-muted" style="font-size:12.5px">点击图中算子节点查看详情</div>
      </div>
    </div>
  `

  const canvas = ctx.container.querySelector<HTMLCanvasElement>('#onnx-cv')!
  const detailEl = ctx.container.querySelector<HTMLElement>('#onnx-detail')!
  let ox = 20
  let oy = 20
  let scale = 1
  let selectedIdx = -1
  let drag: { x: number; y: number } | null = null

  const draw = () => {
    const { ctx: g, width: W, height: H } = sizeHiDpiCanvas(canvas, undefined, undefined, {
      fallbackWidth: 700,
      fallbackHeight: 500,
    })

    const cs = getComputedStyle(document.documentElement)
    const bg = cs.getPropertyValue('--md-sys-color-surface-container-lowest').trim() || '#fff'
    const card = cs.getPropertyValue('--md-sys-color-surface-container').trim() || '#eee'
    const fg = cs.getPropertyValue('--md-sys-color-on-surface').trim() || '#222'
    const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const outline = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#999'

    g.fillStyle = bg
    g.fillRect(0, 0, W, H)
    g.save()
    g.translate(ox, oy)
    g.scale(scale, scale)

    // Edges
    g.strokeStyle = outline
    g.lineWidth = 1.4
    model.nodes.forEach((n, i) => {
      for (const inp of n.inputs) {
        const p = producerMap.get(inp)
        if (p == null) continue
        const a = pos[p]
        const b = pos[i]
        g.beginPath()
        g.moveTo(a.x + a.w / 2, a.y + a.h)
        g.bezierCurveTo(a.x + a.w / 2, a.y + a.h + 24, b.x + b.w / 2, b.y - 24, b.x + b.w / 2, b.y)
        g.stroke()
      }
    })

    // Nodes
    model.nodes.forEach((n, i) => {
      const p = pos[i]
      g.fillStyle = i === selectedIdx ? primary : card
      g.strokeStyle = i === selectedIdx ? primary : outline
      g.lineWidth = 1.2
      g.beginPath()
      g.roundRect(p.x, p.y, p.w, p.h, 10)
      g.fill()
      g.stroke()
      g.fillStyle = i === selectedIdx ? '#fff' : fg
      g.font = resolveCanvasFont('ui', 12, 600)
      g.fillText(n.opType.slice(0, 18), p.x + 10, p.y + 17)
      g.font = resolveCanvasFont('mono', 10.5)
      g.globalAlpha = 0.72
      g.fillText((n.name || `#${i}`).slice(0, 20), p.x + 10, p.y + 31)
      g.globalAlpha = 1
    })
    g.restore()
  }

  const onMouseUp = () => {
    drag = null
  }
  canvas.addEventListener('mousedown', (e) => {
    drag = { x: e.clientX - ox, y: e.clientY - oy }
  })
  window.addEventListener('mouseup', onMouseUp)
  canvas.addEventListener('mousemove', (e) => {
    if (!drag) return
    ox = e.clientX - drag.x
    oy = e.clientY - drag.y
    draw()
  })
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect()
    const x = (e.clientX - r.left - ox) / scale
    const y = (e.clientY - r.top - oy) / scale
    const hit = pos.findIndex((p) => x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h)
    if (hit >= 0) {
      selectedIdx = hit
      const n = model.nodes[hit]
      detailEl.innerHTML = `
        <div class="mdr-card" style="padding:12px">
          <span class="mdr-pill" style="margin-bottom:6px">${esc(n.opType)}</span>
          <div class="mdr-mono" style="font-size:12px;margin-bottom:8px">${esc(n.name || `node_${hit}`)}</div>
          <div class="mdr-muted" style="font-size:11px">Inputs</div>
          <div class="mdr-mono" style="font-size:11.5px;margin-bottom:8px">${n.inputs.map(esc).join('<br/>') || '-'}</div>
          <div class="mdr-muted" style="font-size:11px">Outputs</div>
          <div class="mdr-mono" style="font-size:11.5px;margin-bottom:8px">${n.outputs.map(esc).join('<br/>') || '-'}</div>
          ${n.attrs.length ? `<div class="mdr-muted" style="font-size:11px">Attributes</div><div class="mdr-mono" style="font-size:11.5px">${n.attrs.map(esc).join(', ')}</div>` : ''}
        </div>
      `
      draw()
    }
  })
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      scale = Math.max(0.25, Math.min(3, scale * (e.deltaY < 0 ? 1.12 : 0.89)))
      draw()
    },
    { passive: false },
  )

  const stopOnnxObs = observeHiDpiCanvas(canvas, draw)
  draw()
  ctx.setStatus(`ONNX · ${model.nodes.length} ops · IR v${model.irVersion}`)
  return {
    destroy() {
      stopOnnxObs()
      window.removeEventListener('mouseup', onMouseUp)
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 4. OpenAPI / Protobuf (.proto) / GraphQL (.graphql) Contract Explorer ───

async function renderContract(ctx: FormatContext): Promise<ViewerHandle> {
  const { text } = decodeTextAuto(await ctx.file.readAll())
  const ext = ctx.file.ext

  // OpenAPI YAML/JSON
  if (ext === 'yaml' || ext === 'yml' || ext === 'openapi' || ext === 'json') {
    const parsed = (ext === 'json' ? JSON.parse(text) : yaml.load(text)) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && ('openapi' in parsed || 'swagger' in parsed)) {
      const info = (parsed.info ?? {}) as { title?: string; version?: string; description?: string }
      const paths = (parsed.paths ?? {}) as Record<string, Record<string, { summary?: string; tags?: string[] }>>
      const endpoints: { method: string; path: string; summary: string }[] = []
      for (const [p, ops] of Object.entries(paths)) {
        for (const [m, op] of Object.entries(ops ?? {})) {
          if (['get', 'post', 'put', 'delete', 'patch', 'head', 'options'].includes(m.toLowerCase())) {
            endpoints.push({ method: m.toUpperCase(), path: p, summary: op?.summary ?? '' })
          }
        }
      }
      ctx.container.innerHTML = `
        <div class="mdr-container">
          <div class="mdr-between" style="margin-bottom:14px">
            <h2 style="margin:0;font-size:18px">${esc(info.title || ctx.file.name)} <span class="mdr-pill">${esc(info.version || '')}</span></h2>
            <span class="mdr-pill mdr-num">${endpoints.length} endpoints</span>
          </div>
          <div class="mdr-grid" style="gap:8px">
            ${endpoints
              .map(
                (ep) => `<div class="mdr-card mdr-between" style="padding:10px 14px">
                  <div class="mdr-row"><span class="mdr-pill mdr-mono">${esc(ep.method)}</span><span class="mdr-mono">${esc(ep.path)}</span></div>
                  <span class="mdr-muted" style="font-size:12.5px">${esc(ep.summary)}</span>
                </div>`,
              )
              .join('')}
          </div>
        </div>
      `
      ctx.setStatus(`OpenAPI · ${endpoints.length} endpoints`)
      return { destroy() {} }
    }
    // Generic YAML fallback
    ctx.container.innerHTML = `<div class="mdr-container"><pre class="mdr-mono mdr-panel" style="white-space:pre-wrap">${esc(text)}</pre></div>`
    ctx.setStatus(`YAML · ${text.split('\n').length} lines`)
    return { destroy() {} }
  }

  // .proto
  if (ext === 'proto') {
    const services = Array.from(text.matchAll(/service\s+(\w+)\s*\{([\s\S]*?)\}/g)).map((m) => ({
      name: m[1],
      rpcs: Array.from(m[2].matchAll(/rpc\s+(\w+)\s*\(([^)]+)\)\s*returns\s*\(([^)]+)\)/g)).map((r) => `${r[1]}(${r[2].trim()}) -> ${r[3].trim()}`),
    }))
    const messages = Array.from(text.matchAll(/message\s+(\w+)\s*\{([\s\S]*?)\}/g)).map((m) => ({
      name: m[1],
      body: m[2].trim(),
    }))
    ctx.container.innerHTML = `
      <div class="mdr-container">
        <div class="mdr-grid mdr-grid-2">
          ${services.map((s) => `<div class="mdr-panel"><span class="mdr-pill">service</span> <strong class="mdr-mono">${esc(s.name)}</strong><pre class="mdr-mono" style="margin:8px 0 0;font-size:12px">${esc(s.rpcs.join('\n'))}</pre></div>`).join('')}
          ${messages.map((m) => `<div class="mdr-card"><span class="mdr-pill">message</span> <strong class="mdr-mono">${esc(m.name)}</strong><pre class="mdr-mono" style="margin:8px 0 0;font-size:12px;white-space:pre-wrap">${esc(m.body)}</pre></div>`).join('')}
        </div>
      </div>
    `
    ctx.setToc([
      ...services.map((s) => ({ id: s.name, label: `svc ${s.name}`, depth: 0 })),
      ...messages.map((m) => ({ id: m.name, label: `msg ${m.name}`, depth: 0 })),
    ])
    ctx.setStatus(`Protobuf · ${services.length} services · ${messages.length} messages`)
    return { destroy() {} }
  }

  // .graphql / .gql
  const defs = Array.from(text.matchAll(/(type|input|interface|enum|scalar)\s+(\w+)[^{]*(\{[\s\S]*?\})?/g)).map((m) => ({
    kind: m[1],
    name: m[2],
    body: m[3] ?? '',
  }))
  ctx.container.innerHTML = `
    <div class="mdr-container">
      <div class="mdr-grid mdr-grid-2">
        ${defs.map((d) => `<div class="mdr-card"><span class="mdr-pill">${esc(d.kind)}</span> <strong class="mdr-mono">${esc(d.name)}</strong><pre class="mdr-mono" style="margin:8px 0 0;font-size:12px;white-space:pre-wrap">${esc(d.body)}</pre></div>`).join('')}
      </div>
    </div>
  `
  ctx.setStatus(`GraphQL · ${defs.length} definitions`)
  return { destroy() {} }
}

export async function renderAiOrContract(ctx: FormatContext): Promise<ViewerHandle> {
  if (ctx.format === 'safetensors') return renderSafetensors(ctx)
  if (ctx.format === 'gguf') return renderGguf(ctx)
  if (ctx.format === 'onnx') return renderOnnx(ctx)
  return renderContract(ctx)
}
