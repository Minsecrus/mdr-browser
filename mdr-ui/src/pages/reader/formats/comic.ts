import { makeComicBook } from 'foliate-js/comic-book.js'
import { unzipSync } from 'fflate'
import type { FormatContext, ReaderLocation, ReaderTocItem, ViewerHandle } from '../types'

const IMG_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg', '.avif']

function guessImgMime(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.avif')) return 'image/avif'
  return 'image/jpeg'
}

/** Auto-detects solid white/near-white margins on a comic page and draws cropped canvas. */
function cropWhitespaceCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const w = img.naturalWidth
  const h = img.naturalHeight
  const src = document.createElement('canvas')
  src.width = w
  src.height = h
  const sctx = src.getContext('2d', { willReadFrequently: true })!
  sctx.drawImage(img, 0, 0)
  const data = sctx.getImageData(0, 0, w, h).data

  const isBg = (x: number, y: number) => {
    const i = (y * w + x) * 4
    return data[i + 3] < 20 || (data[i] > 242 && data[i + 1] > 242 && data[i + 2] > 242)
  }

  let top = 0
  let bottom = h - 1
  let left = 0
  let right = w - 1
  const step = Math.max(1, Math.floor(Math.min(w, h) / 200))

  outerTop: for (; top < h * 0.25; top += step) {
    for (let x = 0; x < w; x += step) if (!isBg(x, top)) break outerTop
  }
  outerBot: for (; bottom > h * 0.75; bottom -= step) {
    for (let x = 0; x < w; x += step) if (!isBg(x, bottom)) break outerBot
  }
  outerLeft: for (; left < w * 0.25; left += step) {
    for (let y = top; y <= bottom; y += step) if (!isBg(left, y)) break outerLeft
  }
  outerRight: for (; right > w * 0.75; right -= step) {
    for (let y = top; y <= bottom; y += step) if (!isBg(right, y)) break outerRight
  }

  const cw = Math.max(1, right - left + 1)
  const ch = Math.max(1, bottom - top + 1)
  const out = document.createElement('canvas')
  out.width = cw
  out.height = ch
  const octx = out.getContext('2d')!
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'
  octx.drawImage(src, left, top, cw, ch, 0, 0, cw, ch)
  out.style.width = 'auto'
  out.style.height = 'auto'
  out.style.aspectRatio = `${cw} / ${ch}`
  return out
}

export async function renderComic(ctx: FormatContext): Promise<ViewerHandle> {
  const raw = await ctx.file.readAll()
  const files = unzipSync(raw)
  const entries = Object.keys(files)
    .filter((n) => !n.startsWith('__MACOSX/') && IMG_EXTS.some((ext) => n.toLowerCase().endsWith(ext)))
    .sort(new Intl.Collator([], { numeric: true }).compare)

  // Validate compatibility with foliate-js/comic-book.js structure
  const comicBook = makeComicBook(
    {
      entries: entries.map((filename) => ({ filename })),
      loadBlob: async (name: string) => {
        const bytes = files[name]
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        return new Blob([copy], { type: guessImgMime(name) })
      },
      getSize: (name: string) => files[name]?.byteLength ?? 0,
    },
    { name: ctx.file.name },
  )

  const pageNames = comicBook.sections.map((s) => String(s.id))
  const blobUrls = new Map<string, string>()

  const getPageUrl = (name: string) => {
    let url = blobUrls.get(name)
    if (!url) {
      const bytes = files[name]
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      url = URL.createObjectURL(new Blob([copy], { type: guessImgMime(name) }))
      blobUrls.set(name, url)
    }
    return url
  }

  const COMIC_PREF_KEY = 'mdr_rdr_comic_prefs'
  let index = 0
  let mode: 'single' | 'spread' | 'strip' = 'single'
  let rtl = false
  let crop = false
  let zoomPct = 100
  try {
    const raw = localStorage.getItem(COMIC_PREF_KEY)
    if (raw) {
      const p = JSON.parse(raw) as { mode?: unknown; rtl?: unknown; crop?: unknown }
      if (p.mode === 'single' || p.mode === 'spread' || p.mode === 'strip') mode = p.mode
      if (typeof p.rtl === 'boolean') rtl = p.rtl
      if (typeof p.crop === 'boolean') crop = p.crop
    }
  } catch {
    // ignore
  }
  const saveComicPrefs = () => {
    try {
      localStorage.setItem(COMIC_PREF_KEY, JSON.stringify({ mode, rtl, crop }))
    } catch {
      // ignore
    }
  }

  ctx.toolbarSlot.innerHTML = `
    <div class="mdr-segmented" id="cm-mode">
      <button data-m="single" class="${mode === 'single' ? 'active' : ''}">单页</button>
      <button data-m="spread" class="${mode === 'spread' ? 'active' : ''}">双页</button>
      <button data-m="strip" class="${mode === 'strip' ? 'active' : ''}">条漫</button>
    </div>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm ${rtl ? 'mdr-btn-tonal' : ''}" id="cm-rtl">${rtl ? '右开' : '左开'}</button>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm ${crop ? 'mdr-btn-tonal' : ''}" id="cm-crop">裁白边</button>
    <button class="mdr-icon-btn" id="cm-prev" title="上一页" aria-label="上一页" style="width:28px;height:28px">‹</button>
    <span class="mdr-num mdr-muted" id="cm-idx" style="font-size:12px">1 / ${pageNames.length}</span>
    <button class="mdr-icon-btn" id="cm-next" title="下一页" aria-label="下一页" style="width:28px;height:28px">›</button>
  `

  const stage = document.createElement('div')
  stage.className = 'rdr-comic-stage'
  ctx.container.replaceChildren(stage)

  const idxSpan = ctx.toolbarSlot.querySelector<HTMLElement>('#cm-idx')!
  const rtlBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#cm-rtl')!
  const cropBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#cm-crop')!

  const makePageEl = async (name: string): Promise<HTMLElement> => {
    const img = new Image()
    img.src = getPageUrl(name)
    img.alt = name
    img.style.maxHeight = zoomPct === 100 ? 'calc(100vh - 108px)' : `${zoomPct}%`
    if (crop) {
      await img.decode().catch(() => {})
      if (img.naturalWidth > 0) {
        const c = cropWhitespaceCanvas(img)
        c.style.maxHeight = img.style.maxHeight
        return c
      }
    }
    return img
  }

  const render = async () => {
    idxSpan.textContent = `${index + 1} / ${pageNames.length}`
    const frac = pageNames.length > 1 ? index / (pageNames.length - 1) : 1
    ctx.onLocation({ fraction: frac, page: index + 1, label: pageNames[index] })
    ctx.setStatus(`${pageNames[index] ?? ''} · ${index + 1}/${pageNames.length}`)

    if (mode === 'strip') {
      stage.style.flexDirection = 'column'
      stage.style.alignItems = 'center'
      stage.style.justifyContent = 'flex-start'
      stage.replaceChildren()
      for (const name of pageNames) {
        const img = document.createElement('img')
        img.loading = 'lazy'
        img.src = getPageUrl(name)
        img.style.cssText = `max-height:none;width:${Math.min(100, zoomPct)}%;max-width:960px;display:block;margin-bottom:6px`
        stage.appendChild(img)
      }
      return
    }

    stage.style.flexDirection = rtl ? 'row-reverse' : 'row'
    stage.style.alignItems = 'center'
    stage.style.justifyContent = 'center'

    const toShow =
      mode === 'spread' && index + 1 < pageNames.length
        ? [pageNames[index], pageNames[index + 1]]
        : [pageNames[index]]
    const nodes = await Promise.all(toShow.filter(Boolean).map(makePageEl))
    stage.replaceChildren(...nodes)
  }

  const step = (dir: 1 | -1) => {
    const delta = (mode === 'spread' ? 2 : 1) * dir
    const next = Math.max(0, Math.min(pageNames.length - 1, index + delta))
    if (next !== index) {
      index = next
      void render()
    }
  }

  ctx.toolbarSlot.querySelector('#cm-mode')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-m]')
    if (!btn) return
    mode = btn.dataset.m as typeof mode
    saveComicPrefs()
    ctx.toolbarSlot.querySelectorAll('#cm-mode button').forEach((b) => b.classList.toggle('active', b === btn))
    void render()
  })
  rtlBtn.addEventListener('click', () => {
    rtl = !rtl
    saveComicPrefs()
    rtlBtn.textContent = rtl ? '右开' : '左开'
    rtlBtn.classList.toggle('mdr-btn-tonal', rtl)
    void render()
  })
  cropBtn.addEventListener('click', () => {
    crop = !crop
    saveComicPrefs()
    cropBtn.classList.toggle('mdr-btn-tonal', crop)
    void render()
  })
  ctx.toolbarSlot.querySelector('#cm-prev')!.addEventListener('click', () => step(-1))
  ctx.toolbarSlot.querySelector('#cm-next')!.addEventListener('click', () => step(1))

  const onKey = (e: KeyboardEvent) => {
    if (mode === 'strip' || e.isComposing || e.keyCode === 229) return
    const target = (e.target instanceof HTMLElement ? e.target : document.activeElement) as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        target.closest('.cm-editor'))
    ) {
      return
    }
    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault()
      step(rtl ? -1 : 1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      step(rtl ? 1 : -1)
    }
  }
  window.addEventListener('keydown', onKey)

  ctx.setToc(pageNames.map((n, i) => ({ id: String(i), label: n.split('/').pop() || n, depth: 0 })))
  await render()

  return {
    getLocation: (): ReaderLocation => ({
      fraction: pageNames.length > 1 ? index / (pageNames.length - 1) : 1,
      page: index,
    }),
    restoreLocation: (loc: ReaderLocation) => {
      if (loc.page != null) {
        index = Math.max(0, Math.min(pageNames.length - 1, loc.page))
        void render()
      }
    },
    navigateToc: (item: ReaderTocItem) => {
      index = Number(item.id) || 0
      void render()
    },
    zoom: (delta: number) => {
      zoomPct = Math.max(50, Math.min(240, zoomPct + delta * 15))
      void render()
    },
    destroy() {
      window.removeEventListener('keydown', onKey)
      comicBook.destroy?.()
      for (const u of blobUrls.values()) URL.revokeObjectURL(u)
      blobUrls.clear()
    },
  }
}
