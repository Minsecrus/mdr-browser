import 'foliate-js/view.js'
import { EPUB } from 'foliate-js/epub.js'
import { MOBI, type MobiFile } from 'foliate-js/mobi.js'
import type { Book, RelocateDetail, TocItem, View } from 'foliate-js/view.js'
import { unzipSync, unzlibSync } from 'fflate'
import { mdrBridge } from '@shared/index'
import { getHiDpiRatio } from '@shared/canvas-hidpi'
import {
  ChapterOverscroll,
  DEFAULT_TUNING,
  PagedWheel,
  WheelTracker,
  bookCSS,
  maxInlineSize,
  reducedMotion,
  relativizeCSS,
  relativizeDocument,
  relativizeHTML,
  repairCJKDocument,
  resolveTheme,
  type Dir,
  type ReaderTypographySettings,
} from '@turn-reader/index'
import { decodeTextAuto } from '../file-source'
import type { FormatContext, ReaderLocation, ReaderTocItem, ViewerHandle } from '../types'

const HTML_TYPES = new Set(['application/xhtml+xml', 'text/html'])

function makeRangeMobiFile(ctx: FormatContext): MobiFile {
  const size = ctx.file.size
  const CHUNK = 256 * 1024
  let cache: Uint8Array | null = null
  let cacheStart = 0
  let cacheEnd = 0

  return {
    size,
    slice(start = 0, end = size) {
      return {
        async arrayBuffer(): Promise<ArrayBuffer> {
          const s = start < 0 ? Math.max(0, size + start) : Math.min(start, size)
          const e = end < 0 ? Math.max(0, size + end) : Math.min(end, size)
          if (s >= e) return new ArrayBuffer(0)
          if (cache && s >= cacheStart && e <= cacheEnd) {
            const sub = cache.slice(s - cacheStart, e - cacheStart)
            return sub.buffer
          }
          const fetchEnd = e - s < CHUNK ? Math.min(size, s + CHUNK) : e
          const buf = await ctx.file.readRange(s, fetchEnd)
          if (e - s < CHUNK) {
            cache = buf
            cacheStart = s
            cacheEnd = s + buf.byteLength
          }
          const copy = buf.slice(0, Math.min(e - s, buf.byteLength))
          return copy.buffer
        },
      }
    },
  }
}

async function openEpubBook(ctx: FormatContext): Promise<Book> {
  const raw = await ctx.file.readAll()
  const files = unzipSync(raw)
  const lower = new Map<string, string>()
  for (const k of Object.keys(files)) lower.set(k.toLowerCase(), k)
  const resolve = (name: string) => (name in files ? name : lower.get(name.toLowerCase()))

  return new EPUB({
    loadText: async (name: string) => {
      const k = resolve(name)
      return k ? decodeTextAuto(files[k]).text : null
    },
    loadBlob: async (name: string) => {
      const k = resolve(name)
      if (!k) return null
      const bytes = files[k]
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      return new Blob([copy])
    },
    getSize: (name: string) => {
      const k = resolve(name)
      return k ? files[k].byteLength : 0
    },
  }).init()
}

function attachTransforms(book: Book) {
  book.transformTarget?.addEventListener('load', (e) => {
    const detail = (e as CustomEvent<{ isScript: boolean; allow: boolean }>).detail
    if (detail.isScript) detail.allow = false
  })
  if (book.rendition?.layout !== 'pre-paginated') {
    book.transformTarget?.addEventListener('data', (e) => {
      const detail = (e as CustomEvent<{ type: string; data: unknown }>).detail
      const fn = detail.type === 'text/css' ? relativizeCSS : HTML_TYPES.has(detail.type) ? relativizeHTML : null
      if (fn) detail.data = Promise.resolve(detail.data).then((d) => (typeof d === 'string' ? fn(d) : d))
    })
  }
}

function flattenToc(items: TocItem[] | null | undefined, depth = 0, out: ReaderTocItem[] = []): ReaderTocItem[] {
  for (const item of items ?? []) {
    out.push({
      id: item.href || `toc-${out.length}`,
      label: item.label?.trim() || 'Untitled',
      depth,
      href: item.href,
    })
    flattenToc(item.subitems, depth + 1, out)
  }
  return out
}

async function extractCoverThumb(book: Book): Promise<string | undefined> {
  try {
    const blob = await book.getCover()
    if (!blob) return undefined
    const url = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      const targetMaxW = Math.round(220 * getHiDpiRatio(2, 2))
      const w = Math.min(targetMaxW, img.naturalWidth || targetMaxW)
      const h = Math.round(((img.naturalHeight || 300) / (img.naturalWidth || 200)) * w)
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const g = c.getContext('2d')
      if (g) {
        g.imageSmoothingEnabled = true
        g.imageSmoothingQuality = 'high'
        g.drawImage(img, 0, 0, w, h)
      }
      return c.toDataURL('image/webp', 0.85)
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return undefined
  }
}

function metaText(v: unknown): string {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(metaText).filter(Boolean).join(', ')
  if (v && typeof v === 'object') {
    if ('name' in v) return metaText((v as { name: unknown }).name)
    return Object.values(v).map(metaText).find(Boolean) ?? ''
  }
  return ''
}

export async function renderEbook(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const wrap = document.createElement('div')
  wrap.className = 'rdr-foliate-wrap'
  wrap.innerHTML = `
    <div id="ebook-host" style="width:100%;height:100%"></div>
    <div class="rdr-meter" id="ebook-meter">
      <div class="mdr-muted" id="ebook-meter-label" style="font-size:12px"></div>
      <div class="rdr-meter-track"><div class="rdr-meter-fill" id="ebook-meter-fill"></div></div>
    </div>
  `
  ctx.container.replaceChildren(wrap)

  const host = wrap.querySelector<HTMLElement>('#ebook-host')!
  const meter = wrap.querySelector<HTMLElement>('#ebook-meter')!
  const meterLabel = wrap.querySelector<HTMLElement>('#ebook-meter-label')!
  const meterFill = wrap.querySelector<HTMLElement>('#ebook-meter-fill')!

  let book: Book
  const isMobi = ctx.format === 'mobi'
  if (isMobi) {
    const mobiFile = makeRangeMobiFile(ctx)
    book = await new MOBI({ unzlib: (d) => unzlibSync(d) }).open(mobiFile)
  } else {
    book = await openEpubBook(ctx)
  }
  attachTransforms(book)

  const view = document.createElement('foliate-view') as View
  host.replaceChildren(view)

  let typo: ReaderTypographySettings = { ...ctx.typography }
  let lastCfi: string | undefined
  let lastFraction = 0
  let currentDoc: Document | null = null
  const wheelTracker = new WheelTracker()
  const pagedWheel = new PagedWheel((dir) => void turn(dir))

  const scrolled = () => !view.isFixedLayout && typo.flow === 'scrolled'

  const turn = async (dir: Dir) => {
    if (scrolled()) {
      const r = view.renderer
      const dist = Math.max(120, r.size - typo.fontSize * typo.lineHeight * 2)
      if (dir > 0) await r.next(dist)
      else await r.prev(dist)
    } else {
      if (dir > 0) await view.next()
      else await view.prev()
    }
  }

  const overscroll = new ChapterOverscroll(
    {
      atStart: () => view.renderer.start <= 1,
      atEnd: () => view.renderer.viewSize - view.renderer.end <= 2,
      hasAdjacent: (dir) => {
        const idx = view.renderer.getContents()[0]?.index ?? 0
        const next = idx + dir
        return next >= 0 && next < book.sections.length
      },
      render: (dir, p) => {
        if (!dir || p <= 0) {
          meter.classList.remove('show')
          return
        }
        meter.dataset.dir = dir > 0 ? 'next' : 'prev'
        meterLabel.textContent = dir > 0 ? '继续滚动 · 下一章' : '继续上滚 · 上一章'
        meter.style.setProperty('--p', p.toFixed(3))
        meter.classList.add('show')
        meterFill.style.transform = `scaleX(${p})`
      },
      fire: async (dir) => {
        const idx = view.renderer.getContents()[0]?.index ?? 0
        await view.renderer.goTo({ index: idx + dir, anchor: dir > 0 ? 0 : () => 1 })
      },
    },
    DEFAULT_TUNING,
  )

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return
    const s = wheelTracker.feed(e)
    if (scrolled()) {
      overscroll.feed(s)
      if (overscroll.active) e.preventDefault()
      return
    }
    e.preventDefault()
    pagedWheel.feed(s)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return
    const tag = (e.target as Element | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
      e.preventDefault()
      void turn(1)
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
      e.preventDefault()
      void turn(-1)
    }
  }

  const applyTypography = (next: ReaderTypographySettings) => {
    const rootStyle = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
    const liveMono = rootStyle?.getPropertyValue('--mdr-font-mono').trim()
    const liveLigatures = rootStyle?.getPropertyValue('--mdr-font-ligatures').trim()
    const resolvedLigatures =
      typeof next.ligatures === 'boolean'
        ? next.ligatures
        : liveLigatures
          ? !liveLigatures.includes("'liga' 0") && !liveLigatures.includes('"liga" 0')
          : ctx.settings.fonts.ligatures
    typo = {
      ...next,
      fontMono: liveMono || next.fontMono || ctx.settings.fonts.mono || 'Maple Mono',
      ligatures: resolvedLigatures,
    }
    const r = view.renderer
    if (!r) return
    if (!view.isFixedLayout) {
      r.setAttribute('max-inline-size', `${maxInlineSize(typo)}px`)
      r.setAttribute('max-column-count', '2')
      r.setAttribute('margin', '44px')
      r.setAttribute('gap', '6%')
      r.setAttribute('flow', typo.flow)
      if (reducedMotion()) r.removeAttribute('animated')
      else r.setAttribute('animated', '')
    }
    r.setStyles?.(bookCSS(typo, resolveTheme(typo.theme)))
  }

  // Minimal format toolbar: Prev / Next + Flow Toggle
  ctx.toolbarSlot.innerHTML = `
    <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="eb-prev" title="上一页">‹</button>
    <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="eb-next" title="下一页">›</button>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="eb-flow">${typo.flow === 'paginated' ? '翻页' : '滚动'}</button>
  `
  ctx.toolbarSlot.querySelector('#eb-prev')!.addEventListener('click', () => void turn(-1))
  ctx.toolbarSlot.querySelector('#eb-next')!.addEventListener('click', () => void turn(1))
  const flowBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#eb-flow')!
  flowBtn.addEventListener('click', () => {
    const nextFlow = typo.flow === 'paginated' ? 'scrolled' : 'paginated'
    flowBtn.textContent = nextFlow === 'paginated' ? '翻页' : '滚动'
    applyTypography({ ...typo, flow: nextFlow })
  })

  view.addEventListener('load', (e) => {
    const doc = (e as CustomEvent<{ doc: Document }>).detail.doc
    currentDoc = doc
    // Inject bundled fonts into chapter iframe so curated fonts render natively
    if (!doc.getElementById('mdr-ebook-fonts')) {
      const link = doc.createElement('link')
      link.id = 'mdr-ebook-fonts'
      link.rel = 'stylesheet'
      link.href = `${location.origin}/assets/fonts/fonts.css`
      doc.head?.appendChild(link)
    }
    if (!view.isFixedLayout) {
      if (isMobi) relativizeDocument(doc)
      repairCJKDocument(doc)
    }
    doc.addEventListener('wheel', onWheel, { passive: false })
    doc.addEventListener('keydown', onKey)
  })

  const bookKey = ctx.file.path || ctx.file.remoteUrl || ctx.file.name
  let bookTitle = metaText(book.metadata?.title) || ctx.file.name.replace(/\.[^.]+$/, '')
  let bookAuthor = metaText(book.metadata?.author)
  let coverCache: string | undefined

  view.addEventListener('relocate', (e) => {
    const detail = (e as CustomEvent<RelocateDetail>).detail
    lastCfi = detail.cfi
    lastFraction = detail.fraction ?? 0
    const label = detail.tocItem?.label?.trim() || ''
    ctx.onLocation({ fraction: lastFraction, label, cfi: lastCfi })
    ctx.setStatus(`${label ? `${label} · ` : ''}${Math.round(lastFraction * 100)}%`)
    void mdrBridge.db.books.upsert({
      path: bookKey,
      title: bookTitle,
      author: bookAuthor,
      format: isMobi ? 'mobi' : 'epub',
      cover: coverCache,
      cfi: lastCfi,
      fraction: lastFraction,
      lastRead: Date.now(),
    })
  })

  view.addEventListener('external-link', (e) => {
    e.preventDefault()
    const { a, href_ } = (e as CustomEvent<{ a: HTMLAnchorElement; href_: string }>).detail
    ctx.openExternalUrl(a?.href || href_)
  })

  host.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onKey)

  await view.open(book)
  applyTypography(typo)
  ctx.setToc(flattenToc(book.toc))

  // Restore saved shelf CFI if available
  const shelf = await mdrBridge.db.books.list()
  const existing = shelf.find((b) => b.path === bookKey)
  coverCache = existing?.cover ?? (await extractCoverThumb(book))
  await view.init({ lastLocation: existing?.cfi ?? null, showTextStart: true })

  return {
    applyTypography,
    getLocation: (): ReaderLocation => ({ fraction: lastFraction, cfi: lastCfi }),
    restoreLocation: async (loc: ReaderLocation) => {
      if (loc.cfi) await view.goTo(loc.cfi)
      else if (loc.fraction > 0) await view.goToFraction(loc.fraction)
    },
    navigateToc: async (item: ReaderTocItem) => {
      if (item.href) await view.goTo(item.href)
    },
    getTextRoot: () => currentDoc ?? view.renderer?.getContents?.()[0]?.doc ?? null,
    getFoliateView: () => view,
    destroy() {
      overscroll.reset()
      window.removeEventListener('keydown', onKey)
      view.close()
      book.destroy?.()
      ctx.container.classList.remove('full-bleed')
    },
  }
}
