import QRCode from 'qrcode'
import jsQR from 'jsqr'
import { PDFDocument, degrees } from 'pdf-lib'
import { getLocale, iconSvg, mdrBridge, showToast } from '@shared/index'
import { getHiDpiRatio, observeHiDpiCanvas } from '@shared/canvas-hidpi'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const ICON_COPY = iconSvg('copy', 16)
const ICON_TRASH = iconSvg('trash', 16)
const ICON_UP = iconSvg('chevronUp', 17)
const ICON_DOWN = iconSvg('chevronDown', 17)
const ICON_CLOSE = iconSvg('close', 17)

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

// ── 7. QR Code Generate & Decode ────────────────────────────────────────────

export function mountQr(root: HTMLElement): () => void {
  root.innerHTML = `
    <div class="tools-pane-grid">
      <section class="mdr-card-tonal tools-col">
        <div class="mdr-between">
          <span class="tools-label">${L('生成二维码', 'Generate QR')}</span>
          <select class="mdr-select" id="qr-ec" style="height:28px;font-size:12px">
            <option value="L">EC: L (7%)</option>
            <option value="M" selected>EC: M (15%)</option>
            <option value="Q">EC: Q (25%)</option>
            <option value="H">EC: H (30%)</option>
          </select>
        </div>
        <textarea class="mdr-textarea tools-ta" id="qr-in" style="min-height:84px">https://mdr-browser.local</textarea>
        <div class="qr-preview"><canvas id="qr-canvas"></canvas></div>
        <div class="mdr-row">
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="qr-dl-png">${L('下载 PNG', 'PNG')}</button>
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="qr-dl-svg">${L('下载 SVG', 'SVG')}</button>
        </div>
      </section>

      <section class="mdr-card-tonal tools-col">
        <span class="tools-label">${L('识别二维码', 'Decode QR')}</span>
        <div class="tools-drop" id="qr-drop">
          <div>${L('点击选择、拖放图片或 Ctrl+V 粘贴截图', 'Drop image, click to upload, or Ctrl+V paste')}</div>
          <input type="file" id="qr-file" accept="image/*" hidden />
        </div>
        <div class="mdr-between">
          <span class="tools-label">${L('识别结果', 'Result')}</span>
          <button class="mdr-icon-btn" id="qr-copy" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
        </div>
        <pre class="tools-pre" id="qr-out" style="min-height:160px">—</pre>
      </section>
    </div>
  `

  const inEl = root.querySelector<HTMLTextAreaElement>('#qr-in')!
  const ecEl = root.querySelector<HTMLSelectElement>('#qr-ec')!
  const canvas = root.querySelector<HTMLCanvasElement>('#qr-canvas')!
  const dropEl = root.querySelector<HTMLElement>('#qr-drop')!
  const fileIn = root.querySelector<HTMLInputElement>('#qr-file')!
  const outEl = root.querySelector<HTMLElement>('#qr-out')!

  const renderQr = async () => {
    const val = inEl.value || ' '
    const cssSize = 200
    const dpr = getHiDpiRatio(2, 3)
    try {
      await QRCode.toCanvas(canvas, val, {
        width: Math.round(cssSize * dpr),
        margin: 2,
        errorCorrectionLevel: ecEl.value as 'L' | 'M' | 'Q' | 'H',
      })
      canvas.style.width = `${cssSize}px`
      canvas.style.height = `${cssSize}px`
      canvas.style.imageRendering = 'pixelated'
    } catch {
      // Ignore oversized text
    }
  }

  const decodeImageFile = (file: Blob) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const imgData = ctx.getImageData(0, 0, c.width, c.height)
      const code = jsQR(imgData.data, imgData.width, imgData.height)
      outEl.textContent = code ? code.data : L('未检测到二维码', 'No QR code detected')
      URL.revokeObjectURL(url)
    }
    img.src = url
  }

  const onPaste = (e: ClipboardEvent) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const it of items) {
      if (it.type.startsWith('image/')) {
        const f = it.getAsFile()
        if (f) decodeImageFile(f)
      }
    }
  }

  inEl.addEventListener('input', () => void renderQr())
  ecEl.addEventListener('change', () => void renderQr())
  root.querySelector('#qr-dl-png')?.addEventListener('click', () => {
    canvas.toBlob((b) => b && downloadBlob(b, 'qrcode.png'))
  })
  root.querySelector('#qr-dl-svg')?.addEventListener('click', async () => {
    const svg = await QRCode.toString(inEl.value || ' ', {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: ecEl.value as 'L' | 'M' | 'Q' | 'H',
    })
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'qrcode.svg')
  })
  dropEl.addEventListener('click', () => fileIn.click())
  dropEl.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropEl.classList.add('over')
  })
  dropEl.addEventListener('dragleave', () => dropEl.classList.remove('over'))
  dropEl.addEventListener('drop', (e) => {
    e.preventDefault()
    dropEl.classList.remove('over')
    const f = e.dataTransfer?.files[0]
    if (f) decodeImageFile(f)
  })
  fileIn.addEventListener('change', () => {
    const f = fileIn.files?.[0]
    if (f) decodeImageFile(f)
  })
  root.querySelector('#qr-copy')?.addEventListener('click', () => {
    void mdrBridge.fs.copyText(outEl.textContent ?? '')
    showToast(L('已复制', 'Copied'))
  })
  window.addEventListener('paste', onPaste)

  const stopQrObs = observeHiDpiCanvas(canvas, () => void renderQr(), {
    observeTheme: false,
    observeFonts: false,
  })
  void renderQr()
  return () => {
    stopQrObs()
    window.removeEventListener('paste', onPaste)
  }
}

// ── 8. Local PDF Toolkit (pdf-lib: Merge / Split / Rotate) ──────────────────

function parsePageRanges(spec: string, totalPages: number): number[] {
  const s = spec.trim().toLowerCase()
  if (!s || s === 'all' || s === '*') {
    return Array.from({ length: totalPages }, (_, i) => i)
  }
  const indices: number[] = []
  for (const part of s.split(',')) {
    const t = part.trim()
    if (!t) continue
    if (t.includes('-')) {
      const [aStr, bStr] = t.split('-')
      const a = Math.max(1, parseInt(aStr, 10))
      const b = Math.min(totalPages, parseInt(bStr, 10))
      if (Number.isInteger(a) && Number.isInteger(b) && a <= b) {
        for (let p = a; p <= b; p++) indices.push(p - 1)
      }
    } else {
      const p = parseInt(t, 10)
      if (Number.isInteger(p) && p >= 1 && p <= totalPages) indices.push(p - 1)
    }
  }
  return indices
}

export function mountPdf(root: HTMLElement): () => void {
  type PdfMode = 'merge' | 'split' | 'rotate'
  let mode: PdfMode = 'merge'
  let mergeFiles: { name: string; bytes: Uint8Array; pages: number }[] = []
  let singlePdf: { name: string; bytes: Uint8Array; pages: number } | null = null

  const render = () => {
    root.innerHTML = `
      <div class="mdr-between">
        <div class="mdr-segmented" data-pdf-mode>
          <button class="${mode === 'merge' ? 'active' : ''}" data-m="merge">${L('合并 PDF', 'Merge')}</button>
          <button class="${mode === 'split' ? 'active' : ''}" data-m="split">${L('拆分 / 抽页', 'Split / Extract')}</button>
          <button class="${mode === 'rotate' ? 'active' : ''}" data-m="rotate">${L('旋转页面', 'Rotate')}</button>
        </div>
      </div>
      <div id="pdf-body" class="tools-col"></div>
    `

    root.querySelectorAll<HTMLButtonElement>('[data-pdf-mode] button').forEach((b) => {
      b.addEventListener('click', () => {
        mode = b.dataset.m as PdfMode
        render()
      })
    })

    const body = root.querySelector<HTMLElement>('#pdf-body')!

    if (mode === 'merge') {
      body.innerHTML = `
        <div class="tools-drop" id="pdf-drop">
          <div>${L('点击或拖放多个 PDF 文件', 'Click or drop multiple PDF files')}</div>
          <input type="file" id="pdf-files" accept="application/pdf" multiple hidden />
        </div>
        <div class="tools-col" id="pdf-list"></div>
        <div class="mdr-row">
          <button class="mdr-btn mdr-btn-filled" id="pdf-go" ${mergeFiles.length < 2 ? 'disabled' : ''}>${L('合并并下载', 'Merge & Download')}</button>
          <button class="mdr-icon-btn" id="pdf-clear" title="${L('清空', 'Clear')}" aria-label="${L('清空', 'Clear')}">${ICON_TRASH}</button>
        </div>
      `
      const list = body.querySelector<HTMLElement>('#pdf-list')!
      list.innerHTML = mergeFiles
        .map(
          (f, i) => `
        <div class="pdf-item">
          <span>${f.name} <span class="mdr-muted mdr-num">(${f.pages} p)</span></span>
          <div class="mdr-row" style="gap:2px">
            <button class="mdr-icon-btn" data-up="${i}" title="${L('上移', 'Move up')}" aria-label="${L('上移', 'Move up')}">${ICON_UP}</button>
            <button class="mdr-icon-btn" data-dn="${i}" title="${L('下移', 'Move down')}" aria-label="${L('下移', 'Move down')}">${ICON_DOWN}</button>
            <button class="mdr-icon-btn" data-rm="${i}" title="${L('移除', 'Remove')}" aria-label="${L('移除', 'Remove')}">${ICON_CLOSE}</button>
          </div>
        </div>`,
        )
        .join('')

      list.querySelectorAll<HTMLButtonElement>('[data-up]').forEach((b) => {
        b.addEventListener('click', () => {
          const i = Number(b.dataset.up)
          if (i > 0) {
            ;[mergeFiles[i - 1], mergeFiles[i]] = [mergeFiles[i], mergeFiles[i - 1]]
            render()
          }
        })
      })
      list.querySelectorAll<HTMLButtonElement>('[data-dn]').forEach((b) => {
        b.addEventListener('click', () => {
          const i = Number(b.dataset.dn)
          if (i < mergeFiles.length - 1) {
            ;[mergeFiles[i + 1], mergeFiles[i]] = [mergeFiles[i], mergeFiles[i + 1]]
            render()
          }
        })
      })
      list.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => {
        b.addEventListener('click', () => {
          mergeFiles.splice(Number(b.dataset.rm), 1)
          render()
        })
      })

      const addFiles = async (files: FileList | null) => {
        if (!files) return
        for (const f of Array.from(files)) {
          try {
            const bytes = new Uint8Array(await f.arrayBuffer())
            const doc = await PDFDocument.load(bytes)
            mergeFiles.push({ name: f.name, bytes, pages: doc.getPageCount() })
          } catch {
            showToast(`${L('无法读取', 'Failed')}: ${f.name}`)
          }
        }
        render()
      }

      const drop = body.querySelector<HTMLElement>('#pdf-drop')!
      const fin = body.querySelector<HTMLInputElement>('#pdf-files')!
      drop.addEventListener('click', () => fin.click())
      drop.addEventListener('dragover', (e) => {
        e.preventDefault()
        drop.classList.add('over')
      })
      drop.addEventListener('dragleave', () => drop.classList.remove('over'))
      drop.addEventListener('drop', (e) => {
        e.preventDefault()
        drop.classList.remove('over')
        void addFiles(e.dataTransfer?.files ?? null)
      })
      fin.addEventListener('change', () => void addFiles(fin.files))
      body.querySelector('#pdf-clear')?.addEventListener('click', () => {
        mergeFiles = []
        render()
      })
      body.querySelector('#pdf-go')?.addEventListener('click', async () => {
        const merged = await PDFDocument.create()
        for (const f of mergeFiles) {
          const src = await PDFDocument.load(f.bytes)
          const copied = await merged.copyPages(src, src.getPageIndices())
          copied.forEach((p) => merged.addPage(p))
        }
        const out = await merged.save()
        downloadBlob(new Blob([new Uint8Array(out)], { type: 'application/pdf' }), 'merged.pdf')
        showToast(L('已导出 merged.pdf', 'Exported merged.pdf'))
      })
    } else {
      body.innerHTML = `
        <div class="tools-drop" id="pdf-drop-1">
          <div>${singlePdf ? `${singlePdf.name} (${singlePdf.pages} ${L('页', 'pages')})` : L('点击或拖放单个 PDF 文件', 'Click or drop a PDF file')}</div>
          <input type="file" id="pdf-file-1" accept="application/pdf" hidden />
        </div>
        <div class="mdr-row" style="flex-wrap:wrap">
          <input class="mdr-input mdr-mono" id="pdf-range" style="flex:1;min-width:200px" value="${singlePdf ? `1-${singlePdf.pages}` : '1-3, 5'}" placeholder="1-3, 5, 8-10 / all" />
          ${
            mode === 'rotate'
              ? `<select class="mdr-select" id="pdf-deg">
                  <option value="90">90° CW</option>
                  <option value="180">180°</option>
                  <option value="270">270° (90° CCW)</option>
                </select>`
              : ''
          }
          <button class="mdr-btn mdr-btn-filled" id="pdf-run" ${singlePdf ? '' : 'disabled'}>${mode === 'split' ? L('提取并下载', 'Extract PDF') : L('旋转并下载', 'Rotate PDF')}</button>
        </div>
      `
      const loadOne = async (f: File) => {
        try {
          const bytes = new Uint8Array(await f.arrayBuffer())
          const doc = await PDFDocument.load(bytes)
          singlePdf = { name: f.name, bytes, pages: doc.getPageCount() }
          render()
        } catch {
          showToast(L('无效 PDF', 'Invalid PDF'))
        }
      }
      const drop = body.querySelector<HTMLElement>('#pdf-drop-1')!
      const fin = body.querySelector<HTMLInputElement>('#pdf-file-1')!
      drop.addEventListener('click', () => fin.click())
      drop.addEventListener('dragover', (e) => {
        e.preventDefault()
        drop.classList.add('over')
      })
      drop.addEventListener('dragleave', () => drop.classList.remove('over'))
      drop.addEventListener('drop', (e) => {
        e.preventDefault()
        drop.classList.remove('over')
        const f = e.dataTransfer?.files[0]
        if (f) void loadOne(f)
      })
      fin.addEventListener('change', () => {
        const f = fin.files?.[0]
        if (f) void loadOne(f)
      })

      body.querySelector('#pdf-run')?.addEventListener('click', async () => {
        if (!singlePdf) return
        const spec = body.querySelector<HTMLInputElement>('#pdf-range')!.value
        const indices = parsePageRanges(spec, singlePdf.pages)
        if (!indices.length) {
          showToast(L('页码范围无效', 'Empty page range'))
          return
        }
        if (mode === 'split') {
          const src = await PDFDocument.load(singlePdf.bytes)
          const dst = await PDFDocument.create()
          const copied = await dst.copyPages(src, indices)
          copied.forEach((p) => dst.addPage(p))
          const out = await dst.save()
          downloadBlob(new Blob([new Uint8Array(out)], { type: 'application/pdf' }), `extract-${singlePdf.name}`)
        } else {
          const deg = Number(body.querySelector<HTMLSelectElement>('#pdf-deg')!.value)
          const doc = await PDFDocument.load(singlePdf.bytes)
          const set = new Set(indices)
          doc.getPages().forEach((p, idx) => {
            if (set.has(idx)) p.setRotation(degrees((p.getRotation().angle + deg) % 360))
          })
          const out = await doc.save()
          downloadBlob(new Blob([new Uint8Array(out)], { type: 'application/pdf' }), `rotated-${singlePdf.name}`)
        }
        showToast(L('已导出 PDF', 'PDF exported'))
      })
    }
  }

  render()
  return () => {}
}

// ── 9. Image Convert & Compress ─────────────────────────────────────────────

export function mountImageConvert(root: HTMLElement): () => void {
  let srcImg: HTMLImageElement | null = null
  let srcFile: File | null = null
  let outBlob: Blob | null = null
  let aspect = 1

  root.innerHTML = `
    <div class="tools-drop" id="img-drop">
      <div id="img-lbl">${L('点击或拖放图片 (PNG / JPEG / WebP / BMP)', 'Click or drop an image')}</div>
      <input type="file" id="img-in" accept="image/*" hidden />
    </div>
    <div class="mdr-card-tonal mdr-row" style="flex-wrap:wrap">
      <label class="tools-label">W</label>
      <input class="mdr-input mdr-num" id="img-w" type="number" style="width:92px" />
      <label class="tools-label">H</label>
      <input class="mdr-input mdr-num" id="img-h" type="number" style="width:92px" />
      <label class="mdr-row" style="gap:5px;font-size:12px"><input type="checkbox" id="img-lock" checked /> ${L('锁定比例', 'Lock')}</label>
      <select class="mdr-select" id="img-fmt">
        <option value="image/webp">WebP</option>
        <option value="image/jpeg">JPEG</option>
        <option value="image/png">PNG</option>
      </select>
      <label class="tools-label mdr-num" id="img-q-lbl">Q: 82%</label>
      <input type="range" id="img-q" min="10" max="100" value="82" style="width:110px" />
      <button class="mdr-btn mdr-btn-filled mdr-btn-sm" id="img-dl" disabled>${L('下载', 'Download')}</button>
    </div>
    <div class="mdr-between">
      <span class="mdr-pill mdr-num" id="img-before">${L('原始', 'Before')}: —</span>
      <span class="mdr-pill mdr-num" id="img-after">${L('压缩后', 'After')}: —</span>
    </div>
    <div class="img-preview-box" id="img-preview"><span class="mdr-muted">—</span></div>
  `

  const drop = root.querySelector<HTMLElement>('#img-drop')!
  const fin = root.querySelector<HTMLInputElement>('#img-in')!
  const lbl = root.querySelector<HTMLElement>('#img-lbl')!
  const wIn = root.querySelector<HTMLInputElement>('#img-w')!
  const hIn = root.querySelector<HTMLInputElement>('#img-h')!
  const lockIn = root.querySelector<HTMLInputElement>('#img-lock')!
  const fmtIn = root.querySelector<HTMLSelectElement>('#img-fmt')!
  const qIn = root.querySelector<HTMLInputElement>('#img-q')!
  const qLbl = root.querySelector<HTMLElement>('#img-q-lbl')!
  const dlBtn = root.querySelector<HTMLButtonElement>('#img-dl')!
  const beforeEl = root.querySelector<HTMLElement>('#img-before')!
  const afterEl = root.querySelector<HTMLElement>('#img-after')!
  const prevBox = root.querySelector<HTMLElement>('#img-preview')!

  const reencode = () => {
    if (!srcImg || !srcFile) return
    const w = Math.max(1, parseInt(wIn.value, 10) || srcImg.naturalWidth)
    const h = Math.max(1, parseInt(hIn.value, 10) || srcImg.naturalHeight)
    const fmt = fmtIn.value
    const q = Number(qIn.value) / 100
    qLbl.textContent = `Q: ${qIn.value}%`

    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')!
    if (fmt === 'image/jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, w, h)
    }
    ctx.drawImage(srcImg, 0, 0, w, h)
    c.toBlob(
      (blob) => {
        if (!blob || !srcFile) return
        outBlob = blob
        dlBtn.disabled = false
        const pct = Math.round((1 - blob.size / Math.max(1, srcFile.size)) * 100)
        const sign = pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`
        afterEl.textContent = `${L('压缩后', 'After')}: ${fmtBytes(blob.size)} (${sign})`
        const url = URL.createObjectURL(blob)
        prevBox.innerHTML = ''
        const img = document.createElement('img')
        img.src = url
        img.onload = () => URL.revokeObjectURL(url)
        prevBox.appendChild(img)
      },
      fmt,
      fmt === 'image/png' ? undefined : q,
    )
  }

  const loadFile = (f: File) => {
    srcFile = f
    lbl.textContent = `${f.name} · ${fmtBytes(f.size)}`
    beforeEl.textContent = `${L('原始', 'Before')}: ${fmtBytes(f.size)}`
    const url = URL.createObjectURL(f)
    const img = new Image()
    img.onload = () => {
      srcImg = img
      aspect = img.naturalWidth / Math.max(1, img.naturalHeight)
      wIn.value = String(img.naturalWidth)
      hIn.value = String(img.naturalHeight)
      URL.revokeObjectURL(url)
      reencode()
    }
    img.src = url
  }

  drop.addEventListener('click', () => fin.click())
  drop.addEventListener('dragover', (e) => {
    e.preventDefault()
    drop.classList.add('over')
  })
  drop.addEventListener('dragleave', () => drop.classList.remove('over'))
  drop.addEventListener('drop', (e) => {
    e.preventDefault()
    drop.classList.remove('over')
    const f = e.dataTransfer?.files[0]
    if (f) loadFile(f)
  })
  fin.addEventListener('change', () => {
    const f = fin.files?.[0]
    if (f) loadFile(f)
  })

  wIn.addEventListener('input', () => {
    if (lockIn.checked && srcImg) {
      const w = parseInt(wIn.value, 10)
      if (w > 0) hIn.value = String(Math.max(1, Math.round(w / aspect)))
    }
    reencode()
  })
  hIn.addEventListener('input', () => {
    if (lockIn.checked && srcImg) {
      const h = parseInt(hIn.value, 10)
      if (h > 0) wIn.value = String(Math.max(1, Math.round(h * aspect)))
    }
    reencode()
  })
  fmtIn.addEventListener('change', reencode)
  qIn.addEventListener('input', reencode)
  dlBtn.addEventListener('click', () => {
    if (!outBlob || !srcFile) return
    const ext = fmtIn.value.split('/')[1]
    const base = srcFile.name.replace(/\.[^.]+$/, '')
    downloadBlob(outBlob, `${base}.${ext}`)
  })

  return () => {}
}
