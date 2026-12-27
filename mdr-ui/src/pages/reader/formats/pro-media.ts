import { unzipSync } from 'fflate'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { observeHiDpiCanvas, resizeCanvasForDpr, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { decodeTextAuto, formatBytes } from '../file-source'
import type { FormatContext, ViewerHandle } from '../types'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// ── 1. Pro Image Decoders: TGA / DDS (BC1/BC2/BC3/RGBA) / PSD / HEIC ────────

function decodeTga(bytes: Uint8Array): ImageData {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const idLen = bytes[0]
  const imgType = bytes[2]
  const w = dv.getUint16(12, true)
  const h = dv.getUint16(14, true)
  const bpp = bytes[16]
  const desc = bytes[17]
  const topOrigin = (desc & 0x20) !== 0
  const ch = bpp >> 3
  const rgba = new Uint8ClampedArray(w * h * 4)

  let pos = 18 + idLen
  let px = 0
  const total = w * h

  const writePx = (idx: number, b: number, g: number, r: number, a: number) => {
    const row = Math.floor(idx / w)
    const col = idx % w
    const dstRow = topOrigin ? row : h - 1 - row
    const o = (dstRow * w + col) * 4
    rgba[o] = r
    rgba[o + 1] = g
    rgba[o + 2] = b
    rgba[o + 3] = a
  }

  const readPixel = (): [number, number, number, number] => {
    if (ch === 1) {
      const v = bytes[pos++] ?? 0
      return [v, v, v, 255]
    }
    const b = bytes[pos++] ?? 0
    const g = bytes[pos++] ?? 0
    const r = bytes[pos++] ?? 0
    const a = ch === 4 ? (bytes[pos++] ?? 255) : 255
    return [b, g, r, a]
  }

  if (imgType === 2 || imgType === 3) {
    for (; px < total && pos < bytes.length; px++) {
      const [b, g, r, a] = readPixel()
      writePx(px, b, g, r, a)
    }
  } else if (imgType === 10 || imgType === 11) {
    while (px < total && pos < bytes.length) {
      const hdr = bytes[pos++]
      const count = (hdr & 0x7f) + 1
      if (hdr & 0x80) {
        const [b, g, r, a] = readPixel()
        for (let i = 0; i < count && px < total; i++) writePx(px++, b, g, r, a)
      } else {
        for (let i = 0; i < count && px < total; i++) {
          const [b, g, r, a] = readPixel()
          writePx(px++, b, g, r, a)
        }
      }
    }
  }
  return new ImageData(rgba, w, h)
}

function rgb565(c: number): [number, number, number] {
  return [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31]
}

function decodeDds(bytes: Uint8Array): { image: ImageData; format: string } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const h = dv.getUint32(12, true)
  const w = dv.getUint32(16, true)
  const fourCC = String.fromCharCode(bytes[84], bytes[85], bytes[86], bytes[87])
  const rgba = new Uint8ClampedArray(w * h * 4)

  if (fourCC === 'DXT1' || fourCC === 'DXT3' || fourCC === 'DXT5') {
    const bw = Math.ceil(w / 4)
    const bh = Math.ceil(h / 4)
    let pos = 128
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let aBlockOff = -1
        if (fourCC === 'DXT3' || fourCC === 'DXT5') {
          aBlockOff = pos
          pos += 8
        }
        const c0 = dv.getUint16(pos, true)
        const c1 = dv.getUint16(pos + 2, true)
        const bits = dv.getUint32(pos + 4, true)
        pos += 8

        const p0 = rgb565(c0)
        const p1 = rgb565(c1)
        const pal: [number, number, number, number][] = [
          [p0[0], p0[1], p0[2], 255],
          [p1[0], p1[1], p1[2], 255],
          c0 > c1 || fourCC !== 'DXT1'
            ? [(2 * p0[0] + p1[0]) / 3, (2 * p0[1] + p1[1]) / 3, (2 * p0[2] + p1[2]) / 3, 255]
            : [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2, 255],
          c0 > c1 || fourCC !== 'DXT1'
            ? [(p0[0] + 2 * p1[0]) / 3, (p0[1] + 2 * p1[1]) / 3, (p0[2] + 2 * p1[2]) / 3, 255]
            : [0, 0, 0, 0],
        ]

        // DXT5 alpha palette
        const aPal = new Uint8Array(8)
        let aBits = 0n
        if (fourCC === 'DXT5' && aBlockOff >= 0) {
          aPal[0] = bytes[aBlockOff]
          aPal[1] = bytes[aBlockOff + 1]
          for (let i = 0; i < 6; i++) aBits |= BigInt(bytes[aBlockOff + 2 + i]) << BigInt(i * 8)
          for (let i = 2; i < 8; i++) {
            aPal[i] =
              aPal[0] > aPal[1]
                ? Math.round(((8 - i) * aPal[0] + (i - 1) * aPal[1]) / 7)
                : i < 6
                  ? Math.round(((6 - i) * aPal[0] + (i - 1) * aPal[1]) / 5)
                  : i === 6
                    ? 0
                    : 255
          }
        }

        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            const x = bx * 4 + px
            const y = by * 4 + py
            if (x >= w || y >= h) continue
            const i = py * 4 + px
            const c = pal[(bits >>> (i * 2)) & 3]
            let alpha = c[3]
            if (fourCC === 'DXT3' && aBlockOff >= 0) {
              const b = bytes[aBlockOff + (i >> 1)]
              alpha = ((i & 1 ? b >> 4 : b & 15) * 17) & 255
            } else if (fourCC === 'DXT5') {
              alpha = aPal[Number((aBits >> BigInt(i * 3)) & 7n)]
            }
            const o = (y * w + x) * 4
            rgba[o] = c[0]
            rgba[o + 1] = c[1]
            rgba[o + 2] = c[2]
            rgba[o + 3] = alpha
          }
        }
      }
    }
    return { image: new ImageData(rgba, w, h), format: fourCC }
  }

  // Uncompressed RGBA/BGRA
  const bpp = dv.getUint32(88, true) || 32
  const stride = bpp >> 3
  let pos = 128
  for (let i = 0; i < w * h && pos + stride <= bytes.length; i++) {
    rgba[i * 4] = bytes[pos + 2] ?? bytes[pos]
    rgba[i * 4 + 1] = bytes[pos + 1] ?? bytes[pos]
    rgba[i * 4 + 2] = bytes[pos]
    rgba[i * 4 + 3] = stride >= 4 ? bytes[pos + 3] : 255
    pos += stride
  }
  return { image: new ImageData(rgba, w, h), format: `RAW-${bpp}bit` }
}

function decodePsd(bytes: Uint8Array): { image: ImageData | null; w: number; h: number; channels: number; depth: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const channels = dv.getUint16(12, false)
  const h = dv.getUint32(14, false)
  const w = dv.getUint32(18, false)
  const depth = dv.getUint16(22, false)

  // Skip Color Mode Data, Image Resources, Layer & Mask Info -> Composite Image Data
  let pos = 26
  pos += 4 + dv.getUint32(pos, false)
  pos += 4 + dv.getUint32(pos, false)
  pos += 4 + dv.getUint32(pos, false)
  if (pos + 2 > bytes.length || depth !== 8 || w > 8192 || h > 8192) {
    return { image: null, w, h, channels, depth }
  }

  const compression = dv.getUint16(pos, false)
  pos += 2
  const planeLen = w * h
  const planes: Uint8Array[] = []

  if (compression === 0) {
    for (let c = 0; c < Math.min(channels, 4); c++) {
      planes.push(bytes.subarray(pos, pos + planeLen))
      pos += planeLen
    }
  } else if (compression === 1) {
    // PackBits RLE
    const rowCounts = new Uint16Array(channels * h)
    for (let i = 0; i < rowCounts.length; i++) {
      rowCounts[i] = dv.getUint16(pos, false)
      pos += 2
    }
    for (let c = 0; c < channels; c++) {
      const plane = new Uint8Array(planeLen)
      let out = 0
      for (let y = 0; y < h; y++) {
        const end = pos + rowCounts[c * h + y]
        while (pos < end && out < planeLen) {
          const n = dv.getInt8(pos++)
          if (n >= 0) {
            for (let k = 0; k <= n && out < planeLen; k++) plane[out++] = bytes[pos++]
          } else if (n !== -128) {
            const v = bytes[pos++]
            for (let k = 0; k < 1 - n && out < planeLen; k++) plane[out++] = v
          }
        }
      }
      if (c < 4) planes.push(plane)
    }
  } else {
    return { image: null, w, h, channels, depth }
  }

  const rgba = new Uint8ClampedArray(planeLen * 4)
  for (let i = 0; i < planeLen; i++) {
    rgba[i * 4] = planes[0]?.[i] ?? 0
    rgba[i * 4 + 1] = planes[1]?.[i] ?? planes[0]?.[i] ?? 0
    rgba[i * 4 + 2] = planes[2]?.[i] ?? planes[0]?.[i] ?? 0
    rgba[i * 4 + 3] = planes[3]?.[i] ?? 255
  }
  return { image: new ImageData(rgba, w, h), w, h, channels, depth }
}

async function renderProImage(ctx: FormatContext): Promise<ViewerHandle> {
  const bytes = await ctx.file.readAll()
  const ext = ctx.file.ext

  if (ext === 'heic' || ext === 'heif') {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const boxes: string[] = []
    let pos = 0
    while (pos + 8 <= bytes.length && boxes.length < 40) {
      const sz = dv.getUint32(pos, false)
      const tag = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7])
      boxes.push(`${tag} (${formatBytes(sz)})`)
      if (sz < 8) break
      pos += sz
    }
    const { url, revoke } = await ctx.file.getObjectUrl('image/heic')
    ctx.container.innerHTML = `
      <div class="mdr-container" style="text-align:center">
        <img src="${url}" style="max-width:100%;max-height:78vh;border-radius:8px" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'mdr-muted',style:'padding:32px',textContent:'当前系统不支持显示此图片格式'}))" />
      </div>
    `
    ctx.setStatus(`HEIC · ${formatBytes(bytes.length)}`)
    return { destroy: revoke }
  }

  let imgData: ImageData | null = null
  let label = ext.toUpperCase()
  if (ext === 'tga') imgData = decodeTga(bytes)
  else if (ext === 'dds') {
    const r = decodeDds(bytes)
    imgData = r.image
    label = `DDS (${r.format})`
  } else if (ext === 'psd') {
    const r = decodePsd(bytes)
    imgData = r.image
    label = `PSD ${r.w}×${r.h} ${r.channels}ch ${r.depth}bit`
  }

  if (!imgData) {
    ctx.container.innerHTML = `<div class="mdr-container"><div class="mdr-panel">${esc(label)} · 无法直接解码像素数据</div></div>`
    return { destroy() {} }
  }

  const cv = document.createElement('canvas')
  cv.width = imgData.width
  cv.height = imgData.height
  cv.getContext('2d')!.putImageData(imgData, 0, 0)
  const pixelated = Math.max(imgData.width, imgData.height) <= 128 ? 'image-rendering:pixelated;' : ''
  cv.style.cssText = `width:auto;height:auto;aspect-ratio:${imgData.width}/${imgData.height};max-width:100%;max-height:82vh;object-fit:contain;border-radius:8px;box-shadow:var(--md-sys-elevation-2);background:repeating-conic-gradient(#8882 0% 25%, transparent 0% 50%) 50%/16px 16px;${pixelated}`

  const box = document.createElement('div')
  box.style.cssText = 'display:grid;place-items:center;min-height:100%;padding:20px'
  box.appendChild(cv)
  ctx.container.replaceChildren(box)
  ctx.setStatus(`${label} · ${imgData.width} × ${imgData.height}`)
  return { destroy() {} }
}

// ── 2. Font Specimen Viewer (.ttf / .otf / .woff2) ──────────────────────────

async function renderFontSpecimen(ctx: FormatContext): Promise<ViewerHandle> {
  const bytes = await ctx.file.readAll()
  const familyName = `MdrSpecimen_${Date.now()}`
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const face = new FontFace(familyName, ab)
  await face.load()
  document.fonts.add(face)

  const sizes = [14, 18, 24, 32, 44, 60]
  const sample = '永和九年岁在癸丑 · The quick brown fox jumps 0123456789 != >= => ->'
  let lig = true

  ctx.toolbarSlot.innerHTML = `<button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="fn-lig">连字: 开</button>`
  const ligBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#fn-lig')!

  const wrap = document.createElement('div')
  wrap.className = 'mdr-container'
  wrap.innerHTML = `
    <input class="mdr-input" id="fn-sample" value="${esc(sample)}" style="width:100%;margin-bottom:16px" />
    <div class="mdr-panel" id="fn-waterfall" style="margin-bottom:16px"></div>
    <div class="mdr-panel">
      <strong style="display:block;margin-bottom:10px">ASCII &amp; Symbol Glyphs</strong>
      <div id="fn-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(44px,1fr));gap:6px"></div>
    </div>
  `
  ctx.container.replaceChildren(wrap)

  const input = wrap.querySelector<HTMLInputElement>('#fn-sample')!
  const waterfall = wrap.querySelector<HTMLElement>('#fn-waterfall')!
  const grid = wrap.querySelector<HTMLElement>('#fn-grid')!

  const render = () => {
    const feat = lig ? `'liga' 1, 'calt' 1` : `'liga' 0, 'calt' 0`
    waterfall.innerHTML = sizes
      .map(
        (sz) => `<div style="display:flex;align-items:baseline;gap:14px;padding:6px 0;border-bottom:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 35%,transparent)">
          <span class="mdr-num mdr-muted" style="width:38px;font-size:11.5px;flex:none">${sz}px</span>
          <div style="font-family:'${familyName}',sans-serif;font-size:${sz}px;font-feature-settings:${feat};line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(input.value)}</div>
        </div>`,
      )
      .join('')
    let ghtml = ''
    for (let cp = 33; cp <= 126; cp++) {
      ghtml += `<div style="height:44px;display:grid;place-items:center;border-radius:8px;background:var(--md-sys-color-surface-container);font-family:'${familyName}',sans-serif;font-size:20px" title="U+${cp.toString(16).toUpperCase().padStart(4, '0')}">${esc(String.fromCharCode(cp))}</div>`
    }
    grid.innerHTML = ghtml
  }

  ligBtn.addEventListener('click', () => {
    lig = !lig
    ligBtn.textContent = lig ? '连字: 开' : '连字: 关'
    render()
  })
  input.addEventListener('input', render)
  render()
  ctx.setStatus(`Font · ${ctx.file.ext.toUpperCase()} · ${formatBytes(bytes.length)}`)

  return {
    destroy() {
      document.fonts.delete(face)
    },
  }
}

// ── 3. Three.js 3D Model Viewer (.glb / .gltf / .stl) ───────────────────────

async function renderModel3d(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const host = document.createElement('div')
  host.className = 'rdr-canvas-box'
  ctx.container.replaceChildren(host)

  let wireframe = false
  ctx.toolbarSlot.innerHTML = `<button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="m3d-wire">线框</button>`
  const wireBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#m3d-wire')!

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, (host.clientWidth || 800) / (host.clientHeight || 600), 0.01, 5000)
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  resizeCanvasForDpr(renderer, host.clientWidth || 800, host.clientHeight || 600, 2)
  host.appendChild(renderer.domElement)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true

  scene.add(new THREE.AmbientLight(0xffffff, 0.7))
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.1)
  dirLight.position.set(5, 8, 6)
  scene.add(dirLight)
  const grid = new THREE.GridHelper(10, 20, 0x888888, 0x444444)
  scene.add(grid)

  const bytes = await ctx.file.readAll()
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  let rootObj: THREE.Object3D
  let triangles = 0

  if (ctx.file.ext === 'stl') {
    const geom = new STLLoader().parse(ab)
    geom.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({ color: 0x4f8ef7, metalness: 0.15, roughness: 0.55 })
    rootObj = new THREE.Mesh(geom, mat)
  } else {
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      new GLTFLoader().parse(ab, '', resolve, reject)
    })
    rootObj = gltf.scene
  }

  scene.add(rootObj)
  rootObj.traverse((o) => {
    if (o instanceof THREE.Mesh && o.geometry) {
      const idx = o.geometry.index
      triangles += idx ? idx.count / 3 : (o.geometry.attributes.position?.count ?? 0) / 3
    }
  })

  // Auto-frame bounding box
  const box = new THREE.Box3().setFromObject(rootObj)
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())
  const maxDim = Math.max(size.x, size.y, size.z, 0.1)
  rootObj.position.sub(center)
  camera.position.set(maxDim * 1.4, maxDim * 1.1, maxDim * 1.6)
  controls.target.set(0, 0, 0)
  controls.update()

  wireBtn.addEventListener('click', () => {
    wireframe = !wireframe
    wireBtn.classList.toggle('mdr-btn-tonal', wireframe)
    rootObj.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material]
        mats.forEach((m) => {
          if ('wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = wireframe
        })
      }
    })
  })

  let rafId = 0
  const animate = () => {
    rafId = requestAnimationFrame(animate)
    controls.update()
    renderer.render(scene, camera)
  }
  animate()

  const sync3dSize = () => {
    const w = host.clientWidth || 800
    const h = host.clientHeight || 600
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    resizeCanvasForDpr(renderer, w, h, 2)
  }
  const stop3dObs = observeHiDpiCanvas(host, sync3dSize, { observeTheme: false, observeFonts: false })
  ctx.setStatus(`3D ${ctx.file.ext.toUpperCase()} · ${Math.round(triangles).toLocaleString()} tris`)

  return {
    destroy() {
      cancelAnimationFrame(rafId)
      stop3dObs()
      controls.dispose()
      renderer.dispose()
      ctx.container.classList.remove('full-bleed')
    },
  }
}

// ── 4. MIDI / MusicXML Piano-Roll + WebAudio Synthesizer ────────────────────

interface NoteEvent {
  pitch: number // MIDI note 0..127
  start: number // seconds
  duration: number
  velocity: number
}

function parseMidi(bytes: Uint8Array): { notes: NoteEvent[]; duration: number; tracks: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 14 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'MThd') {
    return { notes: [], duration: 0, tracks: 0 }
  }
  const nTracks = dv.getUint16(10, false)
  const division = dv.getUint16(12, false) || 480
  let pos = 14
  let usPerBeat = 500_000
  const notes: NoteEvent[] = []

  const readVlq = () => {
    let v = 0
    while (pos < bytes.length) {
      const b = bytes[pos++]
      v = (v << 7) | (b & 0x7f)
      if ((b & 0x80) === 0) break
    }
    return v
  }

  for (let tr = 0; tr < nTracks && pos + 8 <= bytes.length; tr++) {
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4))
    const len = dv.getUint32(pos + 4, false)
    pos += 8
    const end = Math.min(bytes.length, pos + len)
    if (tag !== 'MTrk') {
      pos = end
      continue
    }
    let tick = 0
    let running = 0
    const active = new Map<number, { start: number; vel: number }>()
    while (pos < end) {
      tick += readVlq()
      let status = bytes[pos]
      if (status & 0x80) {
        running = status
        pos++
      } else {
        status = running
      }
      const timeSec = (tick / division) * (usPerBeat / 1e6)
      const type = status & 0xf0
      if (type === 0x90 || type === 0x80) {
        const pitch = bytes[pos++]
        const vel = bytes[pos++]
        if (type === 0x90 && vel > 0) {
          active.set(pitch, { start: timeSec, vel: vel / 127 })
        } else {
          const on = active.get(pitch)
          if (on) {
            notes.push({ pitch, start: on.start, duration: Math.max(0.05, timeSec - on.start), velocity: on.vel })
            active.delete(pitch)
          }
        }
      } else if (type === 0xa0 || type === 0xb0 || type === 0xe0) {
        pos += 2
      } else if (type === 0xc0 || type === 0xd0) {
        pos += 1
      } else if (status === 0xff) {
        const metaType = bytes[pos++]
        const mlen = readVlq()
        if (metaType === 0x51 && mlen === 3) {
          usPerBeat = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2]
        }
        pos += mlen
      } else if (status === 0xf0 || status === 0xf7) {
        pos += readVlq()
      } else {
        break
      }
    }
    pos = end
  }
  const duration = notes.reduce((m, n) => Math.max(m, n.start + n.duration), 1)
  return { notes, duration, tracks: nTracks }
}

function parseMusicXml(xmlText: string): { notes: NoteEvent[]; duration: number; tracks: number } {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml')
  const stepMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
  const notes: NoteEvent[] = []
  let t = 0
  let divisions = 1

  for (const note of Array.from(doc.getElementsByTagName('note'))) {
    const divEl = note.parentElement?.querySelector('attributes > divisions')
    if (divEl?.textContent) divisions = Math.max(1, Number(divEl.textContent) || 1)
    const durBeats = (Number(note.querySelector('duration')?.textContent) || divisions) / divisions
    const durSec = durBeats * 0.5
    const isChord = Boolean(note.querySelector('chord'))
    const start = isChord ? Math.max(0, t - durSec) : t
    if (!note.querySelector('rest')) {
      const step = note.querySelector('pitch > step')?.textContent ?? 'C'
      const oct = Number(note.querySelector('pitch > octave')?.textContent ?? 4)
      const alter = Number(note.querySelector('pitch > alter')?.textContent ?? 0)
      const pitch = (oct + 1) * 12 + (stepMap[step] ?? 0) + alter
      notes.push({ pitch, start, duration: Math.max(0.08, durSec), velocity: 0.7 })
    }
    if (!isChord) t += durSec
  }
  return { notes, duration: Math.max(1, t), tracks: 1 }
}

async function renderMusic(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const bytes = await ctx.file.readAll()
  let parsed: { notes: NoteEvent[]; duration: number; tracks: number }

  if (ctx.file.ext === 'mid' || ctx.file.ext === 'midi') {
    parsed = parseMidi(bytes)
  } else if (ctx.file.ext === 'mxl') {
    const z = unzipSync(bytes)
    const xmlKey = Object.keys(z).find((k) => k.endsWith('.xml') && !k.includes('META-INF'))
    parsed = xmlKey ? parseMusicXml(decodeTextAuto(z[xmlKey]).text) : { notes: [], duration: 1, tracks: 0 }
  } else {
    parsed = parseMusicXml(decodeTextAuto(bytes).text)
  }

  let audioCtx: AudioContext | null = null
  let playing = false
  let playStartAt = 0
  let playHead = 0
  let rafId = 0

  ctx.toolbarSlot.innerHTML = `
    <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="mu-play">播放</button>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="mu-stop">停止</button>
    <span class="mdr-num mdr-muted" id="mu-time" style="font-size:12px">0.0s / ${parsed.duration.toFixed(1)}s</span>
  `

  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'width:100%;height:100%;display:block'
  ctx.container.replaceChildren(canvas)

  const playBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#mu-play')!
  const timeEl = ctx.toolbarSlot.querySelector<HTMLElement>('#mu-time')!

  const draw = () => {
    const { ctx: g, width: W, height: H } = sizeHiDpiCanvas(canvas, undefined, undefined, {
      fallbackWidth: ctx.container.clientWidth || 900,
      fallbackHeight: ctx.container.clientHeight || 480,
    })

    const cs = getComputedStyle(document.documentElement)
    const bg = cs.getPropertyValue('--md-sys-color-surface').trim() || '#131314'
    const gridCol = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#444'
    const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const fg = cs.getPropertyValue('--md-sys-color-on-surface').trim() || '#eee'

    g.fillStyle = bg
    g.fillRect(0, 0, W, H)

    const minP = 36
    const maxP = 96
    const pxPerSec = Math.max(40, (W - 60) / Math.min(parsed.duration, 30))
    const scrollX = Math.max(0, playHead * pxPerSec - W * 0.3)

    // Staff / Piano lines
    g.strokeStyle = gridCol
    g.globalAlpha = 0.3
    for (let p = minP; p <= maxP; p++) {
      const y = H - ((p - minP) / (maxP - minP)) * (H - 40) - 20
      if (p % 12 === 0) {
        g.beginPath()
        g.moveTo(0, y)
        g.lineTo(W, y)
        g.stroke()
      }
    }
    g.globalAlpha = 1

    const rowH = Math.max(5, (H - 40) / (maxP - minP))
    for (const n of parsed.notes) {
      const x = 40 + n.start * pxPerSec - scrollX
      const w = Math.max(4, n.duration * pxPerSec)
      if (x + w < 0 || x > W) continue
      const y = H - ((n.pitch - minP) / (maxP - minP)) * (H - 40) - 20
      const active = playing && playHead >= n.start && playHead <= n.start + n.duration
      g.fillStyle = active ? fg : primary
      g.beginPath()
      g.roundRect(x, y - rowH / 2, w, rowH - 1, 3)
      g.fill()
    }

    // Playhead
    const hx = 40 + playHead * pxPerSec - scrollX
    g.strokeStyle = fg
    g.lineWidth = 1.5
    g.beginPath()
    g.moveTo(hx, 0)
    g.lineTo(hx, H)
    g.stroke()
  }

  const stop = () => {
    playing = false
    playHead = 0
    playBtn.textContent = '播放'
    cancelAnimationFrame(rafId)
    void audioCtx?.close()
    audioCtx = null
    timeEl.textContent = `0.0s / ${parsed.duration.toFixed(1)}s`
    draw()
  }

  const start = () => {
    stop()
    audioCtx = new AudioContext()
    const now = audioCtx.currentTime + 0.05
    playStartAt = now
    playing = true
    playBtn.textContent = '暂停'

    const maxNotes = parsed.notes.slice(0, 1500)
    for (const n of maxNotes) {
      const osc = audioCtx.createOscillator()
      const gain = audioCtx.createGain()
      osc.type = 'triangle'
      osc.frequency.value = 440 * 2 ** ((n.pitch - 69) / 12)
      const t0 = now + n.start
      const t1 = t0 + n.duration
      gain.gain.setValueAtTime(0.0001, t0)
      gain.gain.linearRampToValueAtTime(0.08 * n.velocity, t0 + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.03)
      osc.connect(gain)
      gain.connect(audioCtx.destination)
      osc.start(t0)
      osc.stop(t1 + 0.05)
    }

    const tick = () => {
      if (!playing || !audioCtx) return
      playHead = Math.max(0, audioCtx.currentTime - playStartAt)
      timeEl.textContent = `${playHead.toFixed(1)}s / ${parsed.duration.toFixed(1)}s`
      draw()
      if (playHead >= parsed.duration + 0.2) stop()
      else rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
  }

  playBtn.addEventListener('click', () => (playing ? stop() : start()))
  ctx.toolbarSlot.querySelector('#mu-stop')!.addEventListener('click', stop)

  const stopMusicObs = observeHiDpiCanvas(ctx.container, draw)
  draw()
  ctx.setStatus(`Music · ${parsed.notes.length} notes · ${parsed.duration.toFixed(1)}s`)

  return {
    destroy() {
      stop()
      stopMusicObs()
      ctx.container.classList.remove('full-bleed')
    },
  }
}

export async function renderProMedia(ctx: FormatContext): Promise<ViewerHandle> {
  switch (ctx.format) {
    case 'pro-image':
      return renderProImage(ctx)
    case 'font':
      return renderFontSpecimen(ctx)
    case 'model3d':
      return renderModel3d(ctx)
    case 'music':
      return renderMusic(ctx)
    default:
      return renderProImage(ctx)
  }
}
