#!/usr/bin/env node
/**
 * Generates the unified MDR Browser Brand Logo ("Origami Prism M") across:
 *  - Master SVG (product_logo.svg)
 *  - Multi-resolution Chromium PNGs (16, 24, 32, 48, 64, 128, 256, 176, 600)
 *  - Monochrome 22px mark & 1x/2x wordmarks
 *  - Multi-layer Windows ICO (16, 24, 32, 48, 64 BGRA DIB + 256 PNG) -> chromium.ico
 *  - Visual contact sheet preview for QA inspection
 *
 * Uses local out/Release/chrome.exe headless Skia renderer (zero external deps).
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const CHROME_EXE = path.join(ROOT, 'chromium/src/out/Release/chrome.exe')
const THEME_ROOT = path.join(ROOT, 'chromium/src/chrome/app/theme')
const PREVIEW_OUT = process.argv.includes('--preview-out')
  ? process.argv[process.argv.indexOf('--preview-out') + 1]
  : path.join(ROOT, 'dist/mdr-logo-preview.png')
const DRY_RUN = process.argv.includes('--dry-run')

/**
 * Full-color "Origami Prism M" brand logo (viewBox 0 0 256 256).
 * Optically tuned: at small sizes (<=24px) we thicken inner fold & hide micro rim
 * so 16x16 favicons stay ultra-crisp and unmistakable.
 */
export function buildColorLogoSvg(size = 256) {
  const small = size <= 24
  const pad = small ? 8 : 12
  const box = 256 - pad * 2
  const rx = small ? 58 : 56

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="20" y1="16" x2="236" y2="244" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0C1F66"/>
      <stop offset="52%" stop-color="#1A56F0"/>
      <stop offset="100%" stop-color="#0BB8D9"/>
    </linearGradient>
    <radialGradient id="glow" cx="72" cy="54" r="168" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7CC4FF" stop-opacity="0.42"/>
      <stop offset="55%" stop-color="#3B82F6" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="#091542" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="36" y1="12" x2="220" y2="244" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.34"/>
      <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.22"/>
    </linearGradient>
    <linearGradient id="leftWing" x1="56" y1="68" x2="132" y2="188" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#DDF4FF"/>
      <stop offset="100%" stop-color="#9BD4FF"/>
    </linearGradient>
    <linearGradient id="rightWing" x1="126" y1="68" x2="200" y2="190" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#EAF6FF"/>
    </linearGradient>
    <linearGradient id="foldShade" x1="118" y1="126" x2="156" y2="178" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0B226B" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#0B226B" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="spark" x1="128" y1="54" x2="128" y2="96" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#7EE8FA"/>
    </linearGradient>
    <filter id="softShadow" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="6" stdDeviation="7" flood-color="#07133B" flood-opacity="0.32"/>
    </filter>
  </defs>

  <!-- Material 3 Squircle Vessel -->
  <rect x="${pad}" y="${pad}" width="${box}" height="${box}" rx="${rx}" fill="url(#bg)"/>
  <rect x="${pad}" y="${pad}" width="${box}" height="${box}" rx="${rx}" fill="url(#glow)"/>
  ${small ? '' : `<rect x="${pad + 1.5}" y="${pad + 1.5}" width="${box - 3}" height="${box - 3}" rx="${rx - 1.5}" fill="none" stroke="url(#rim)" stroke-width="3"/>`}

  <!-- Sculptural Origami Prism "M" Mark (exact mirror-symmetric folded ribbons) -->
  <g filter="${small ? '' : 'url(#softShadow)'}">
    <!-- Left Pillar + Center-Descending Prism Facet -->
    <path d="M 56 184 V 82 C 56 69.5 70.8 63.4 79.4 72.4 L 141.5 137.4 L 128 159.5 L 86 115.6 V 184 C 86 191.5 80 197 71 197 C 62 197 56 191.5 56 184 Z" fill="url(#leftWing)"/>

    <!-- Subtle Origami Crease Shadow at Center Fold -->
    <polygon points="107.5,138.1 141.5,137.4 128,159.5" fill="url(#foldShade)"/>

    <!-- Right Pillar + Overlapping Ascending Luminous Facet (mirror-symmetric slope) -->
    <path d="M 170 184 V 115.6 L 136.4 150.7 C 131.8 155.5 124.2 155.5 119.6 150.7 L 114.5 145.4 L 176.6 72.4 C 185.2 63.4 200 69.5 200 82 V 184 C 200 191.5 194 197 185 197 C 176 197 170 191.5 170 184 Z" fill="url(#rightWing)"/>

    <!-- Optical Prism Aperture Diamond Accent -->
    ${small ? '' : `<path d="M 128 54 L 140.5 70.5 L 128 87 L 115.5 70.5 Z" fill="url(#spark)"/>`}
  </g>
</svg>`
}

/**
 * Monochrome Optical Prism "M" Mark (24x24 optical grid) for Toolbar / Hub / Mono Logo.
 */
export function buildMonoLogoSvg(size = 22, color = '#1F1F1F') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none">
  <path d="M3.5 18.2V6.6c0-1.15 1.38-1.72 2.18-.88l6.82 7.12-1.25 2.08-4.75-4.96v8.24c0 .74-.6 1.3-1.5 1.3s-1.5-.56-1.5-1.3Z" fill="${color}" opacity="0.58"/>
  <path d="M17.5 18.2V9.96l-4.68 4.88c-.46.48-1.18.48-1.64 0l-.52-.54 7.66-8.58c.8-.84 2.18-.27 2.18.88v11.6c0 .74-.6 1.3-1.5 1.3s-1.5-.56-1.5-1.3Z" fill="${color}"/>
  <path d="M12 3.2 13.7 5.3 12 7.4 10.3 5.3 Z" fill="${color}"/>
</svg>`
}

/**
 * Wordmark PNGs (97x22 at 1x, 194x44 at 2x) for Chrome About / Help pages.
 */
function buildWordmarkSvg(scale = 1, white = false) {
  const w = 97 * scale
  const h = 22 * scale
  const fg = white ? '#FFFFFF' : '#1F1F1F'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 97 22">
  <text x="2" y="16.5" fill="${fg}" font-family="'Outfit', 'Inter', 'Segoe UI', sans-serif" font-size="14.5" font-weight="600" letter-spacing="-0.02em">MDR Browser</text>
</svg>`
}

/**
 * Encodes multi-layer Windows .ico:
 *  - <= 64px layers encoded as standard 32-bit BGRA DIB (BITMAPINFOHEADER + bottom-up BGRA + AND mask)
 *  - 256px layer encoded as PNG (standard Vista+ PNG-in-ICO)
 */
function buildWindowsIco(layers) {
  // layers: [{ size, pngBuffer, rgbaBytes }]
  const count = layers.length
  const headerSize = 6 + count * 16
  const entries = []

  for (const layer of layers) {
    const { size, pngBuffer, rgbaBytes } = layer
    if (size >= 256) {
      entries.push({ size: 0, width: 256, height: 256, data: pngBuffer })
    } else {
      const dibHeader = Buffer.alloc(40)
      dibHeader.writeUInt32LE(40, 0) // biSize
      dibHeader.writeInt32LE(size, 4) // biWidth
      dibHeader.writeInt32LE(size * 2, 8) // biHeight (XOR + AND)
      dibHeader.writeUInt16LE(1, 12) // biPlanes
      dibHeader.writeUInt16LE(32, 14) // biBitCount
      dibHeader.writeUInt32LE(0, 16) // biCompression = BI_RGB
      const xorBytes = Buffer.alloc(size * size * 4)
      for (let y = 0; y < size; y++) {
        const srcRow = (size - 1 - y) * size * 4
        const dstRow = y * size * 4
        for (let x = 0; x < size; x++) {
          const si = srcRow + x * 4
          const di = dstRow + x * 4
          xorBytes[di] = rgbaBytes[si + 2] // B
          xorBytes[di + 1] = rgbaBytes[si + 1] // G
          xorBytes[di + 2] = rgbaBytes[si] // R
          xorBytes[di + 3] = rgbaBytes[si + 3] // A
        }
      }
      const andStride = Math.ceil(size / 32) * 4
      const andMask = Buffer.alloc(andStride * size)
      for (let y = 0; y < size; y++) {
        const srcRow = (size - 1 - y) * size * 4
        for (let x = 0; x < size; x++) {
          const alpha = rgbaBytes[srcRow + x * 4 + 3]
          if (alpha < 128) {
            andMask[y * andStride + (x >> 3)] |= 0x80 >> (x & 7)
          }
        }
      }
      dibHeader.writeUInt32LE(xorBytes.length + andMask.length, 20)
      entries.push({
        size,
        width: size,
        height: size,
        data: Buffer.concat([dibHeader, xorBytes, andMask]),
      })
    }
  }

  const iconDir = Buffer.alloc(headerSize)
  iconDir.writeUInt16LE(0, 0) // reserved
  iconDir.writeUInt16LE(1, 2) // type = ICO
  iconDir.writeUInt16LE(count, 4)

  let offset = headerSize
  for (let i = 0; i < count; i++) {
    const e = entries[i]
    const base = 6 + i * 16
    iconDir[base] = e.size
    iconDir[base + 1] = e.size
    iconDir[base + 2] = 0
    iconDir[base + 3] = 0
    iconDir.writeUInt16LE(1, base + 4) // planes
    iconDir.writeUInt16LE(32, base + 6) // bpp
    iconDir.writeUInt32LE(e.data.length, base + 8)
    iconDir.writeUInt32LE(offset, base + 12)
    offset += e.data.length
  }

  return Buffer.concat([iconDir, ...entries.map((e) => e.data)])
}

async function waitForCdp(port, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const list = await res.json()
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page.webSocketDebuggerUrl
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('Timed out waiting for headless Chrome CDP')
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map()
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++
          return new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        close() {
          ws.close()
        },
      })
    })
    ws.addEventListener('error', reject)
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)))
        else res(msg.result)
      }
    })
  })
}

async function rasterizeSvg(cdp, svgText, width, height, wantRgba = false) {
  const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent;}svg{display:block;width:${width}px;height:${height}px;}</style></head><body>${svgText}</body></html>`
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
    color: { r: 0, g: 0, b: 0, a: 0 },
  })
  const b64Html = Buffer.from(html, 'utf8').toString('base64')
  await cdp.send('Page.navigate', { url: `data:text/html;base64,${b64Html}` })
  await new Promise((r) => setTimeout(r, 120))
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  })
  const pngBuffer = Buffer.from(shot.data, 'base64')
  let rgbaBytes = null
  if (wantRgba) {
    const evalRes = await cdp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const img = new Image();
        img.src = 'data:image/png;base64,${shot.data}';
        await img.decode();
        const c = document.createElement('canvas');
        c.width = ${width};
        c.height = ${height};
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, ${width}, ${height});
        const d = ctx.getImageData(0, 0, ${width}, ${height}).data;
        let out = '';
        for (let i = 0; i < d.length; i++) out += String.fromCharCode(d[i]);
        return btoa(out);
      })()`,
    })
    rgbaBytes = Buffer.from(evalRes.result.value, 'base64')
  }
  return { pngBuffer, rgbaBytes }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdr-brand-'))
  const port = 9358
  const proc = spawn(
    CHROME_EXE,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${path.join(tmpDir, 'profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu-sandbox',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  try {
    const wsUrl = await waitForCdp(port)
    const cdp = await createCdpClient(wsUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')

    const rasterCache = new Map()
    const renderColor = async (sz, wantRgba = false) => {
      const key = `${sz}:${wantRgba}`
      if (!rasterCache.has(key)) {
        rasterCache.set(key, await rasterizeSvg(cdp, buildColorLogoSvg(sz), sz, sz, wantRgba))
      }
      return rasterCache.get(key)
    }

    // 1. Render all sizes needed
    const icoSizes = [16, 24, 32, 48, 64, 256]
    const icoLayers = []
    for (const sz of icoSizes) {
      const res = await renderColor(sz, sz < 256)
      icoLayers.push({ size: sz, ...res })
    }
    const png128 = await renderColor(128)
    const png176 = await renderColor(176)
    const png600 = await renderColor(600)
    const mono22 = await rasterizeSvg(cdp, buildMonoLogoSvg(22, '#1F1F1F'), 22, 22)
    const wm1xDark = await rasterizeSvg(cdp, buildWordmarkSvg(1, false), 97, 22)
    const wm1xWhite = await rasterizeSvg(cdp, buildWordmarkSvg(1, true), 97, 22)
    const wm2xDark = await rasterizeSvg(cdp, buildWordmarkSvg(2, false), 194, 44)
    const wm2xWhite = await rasterizeSvg(cdp, buildWordmarkSvg(2, true), 194, 44)

    // 2. Build contact sheet preview (Light & Dark showcase)
    const contactHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;font-family:'Segoe UI',system-ui,sans-serif;display:grid;grid-template-columns:1fr 1fr;width:1200px;height:640px;}
      .pane{padding:36px;display:flex;flex-direction:column;justify-content:space-between;}
      .light{background:#F5F7FB;color:#1A1C1E;}
      .dark{background:#111318;color:#E3E6EC;}
      h2{margin:0 0 18px;font-size:16px;font-weight:500;opacity:.75;letter-spacing:.04em;text-transform:uppercase;}
      .hero{display:flex;align-items:center;gap:28px;}
      .row{display:flex;align-items:flex-end;gap:22px;margin-top:20px;}
      .item{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:11px;opacity:.75;}
      .bar{display:flex;align-items:center;gap:14px;padding:12px 16px;border-radius:14px;background:rgba(128,128,128,.1);}
      .pill{width:32px;height:32px;border-radius:999px;display:grid;place-items:center;background:rgba(128,128,128,.12);}
      .pill-active{background:rgba(26,86,240,.22);}
    </style></head><body>
      <div class="pane light">
        <div>
          <h2>MDR Brand Logo — Light Surface</h2>
          <div class="hero">
            <img src="data:image/png;base64,${icoLayers.find((l) => l.size === 256).pngBuffer.toString('base64')}" width="180" height="180"/>
            <div>
              <div style="font-size:28px;font-weight:600;letter-spacing:-.02em">MDR Browser</div>
              <div style="font-size:13px;opacity:.6;margin-top:4px">Origami Prism M · Master Vector</div>
            </div>
          </div>
          <div class="row">
            ${[64, 48, 32, 24, 16]
              .map((sz) => {
                const b64 = icoLayers.find((l) => l.size === sz).pngBuffer.toString('base64')
                return `<div class="item"><img src="data:image/png;base64,${b64}" width="${sz}" height="${sz}"/><span>${sz}px</span></div>`
              })
              .join('')}
          </div>
        </div>
        <div class="bar">
          <span style="font-size:12px;opacity:.7">Toolbar Mono:</span>
          <div class="pill">${buildMonoLogoSvg(18, '#1F1F1F')}</div>
          <div class="pill pill-active">${buildMonoLogoSvg(18, '#1A56F0')}</div>
          <span style="margin-left:auto;font-size:12px;opacity:.7">Tab Favicon:</span>
          <img src="data:image/png;base64,${icoLayers.find((l) => l.size === 16).pngBuffer.toString('base64')}" width="16" height="16"/>
        </div>
      </div>
      <div class="pane dark">
        <div>
          <h2>MDR Brand Logo — Dark Surface</h2>
          <div class="hero">
            <img src="data:image/png;base64,${icoLayers.find((l) => l.size === 256).pngBuffer.toString('base64')}" width="180" height="180"/>
            <div>
              <div style="font-size:28px;font-weight:600;letter-spacing:-.02em">MDR Browser</div>
              <div style="font-size:13px;opacity:.6;margin-top:4px">Origami Prism M · Master Vector</div>
            </div>
          </div>
          <div class="row">
            ${[64, 48, 32, 24, 16]
              .map((sz) => {
                const b64 = icoLayers.find((l) => l.size === sz).pngBuffer.toString('base64')
                return `<div class="item"><img src="data:image/png;base64,${b64}" width="${sz}" height="${sz}"/><span>${sz}px</span></div>`
              })
              .join('')}
          </div>
        </div>
        <div class="bar">
          <span style="font-size:12px;opacity:.7">Toolbar Mono:</span>
          <div class="pill">${buildMonoLogoSvg(18, '#E3E6EC')}</div>
          <div class="pill pill-active">${buildMonoLogoSvg(18, '#7CC4FF')}</div>
          <span style="margin-left:auto;font-size:12px;opacity:.7">Tab Favicon:</span>
          <img src="data:image/png;base64,${icoLayers.find((l) => l.size === 16).pngBuffer.toString('base64')}" width="16" height="16"/>
        </div>
      </div>
    </body></html>`

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1200,
      height: 640,
      deviceScaleFactor: 2,
      mobile: false,
    })
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
      color: { r: 245, g: 247, b: 251, a: 1 },
    })
    await cdp.send('Page.navigate', {
      url: `data:text/html;base64,${Buffer.from(contactHtml, 'utf8').toString('base64')}`,
    })
    await new Promise((r) => setTimeout(r, 200))
    const previewShot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    fs.mkdirSync(path.dirname(PREVIEW_OUT), { recursive: true })
    fs.writeFileSync(PREVIEW_OUT, Buffer.from(previewShot.data, 'base64'))
    console.log('Preview written:', PREVIEW_OUT)

    if (!DRY_RUN) {
      const icoBuf = buildWindowsIco(icoLayers)
      const bySize = (sz) => icoLayers.find((l) => l.size === sz).pngBuffer
      const writes = [
        ['chromium/product_logo.svg', Buffer.from(buildColorLogoSvg(256), 'utf8')],
        ['chromium/product_logo_16.png', bySize(16)],
        ['chromium/product_logo_22_mono.png', mono22.pngBuffer],
        ['chromium/product_logo_24.png', bySize(24)],
        ['chromium/product_logo_48.png', bySize(48)],
        ['chromium/product_logo_64.png', bySize(64)],
        ['chromium/product_logo_128.png', png128.pngBuffer],
        ['chromium/product_logo_256.png', bySize(256)],
        ['chromium/win/chromium.ico', icoBuf],
        ['chromium/win/app_list.ico', icoBuf],
        ['chromium/win/tiles/Logo.png', png600.pngBuffer],
        ['chromium/win/tiles/SmallLogo.png', png176.pngBuffer],
        ['default_100_percent/chromium/product_logo_16.png', bySize(16)],
        ['default_100_percent/chromium/product_logo_32.png', bySize(32)],
        ['default_200_percent/chromium/product_logo_16.png', bySize(32)],
        ['default_200_percent/chromium/product_logo_32.png', bySize(64)],
        ['default_100_percent/chromium/product_logo_name_22.png', wm1xDark.pngBuffer],
        ['default_100_percent/chromium/product_logo_name_22_white.png', wm1xWhite.pngBuffer],
        ['default_200_percent/chromium/product_logo_name_22.png', wm2xDark.pngBuffer],
        ['default_200_percent/chromium/product_logo_name_22_white.png', wm2xWhite.pngBuffer],
      ]
      for (const [rel, buf] of writes) {
        const dest = path.join(THEME_ROOT, rel)
        fs.writeFileSync(dest, buf)
      }
      console.log(`Wrote ${writes.length} Chromium brand logo assets (chromium.ico = ${icoBuf.length} bytes, ${icoLayers.length} layers).`)
    }

    cdp.close()
  } finally {
    try {
      proc.kill('SIGKILL')
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
