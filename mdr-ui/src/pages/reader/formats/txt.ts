import { mdrBridge } from '@shared/index'
import { repairCJKDocument, type ReaderTypographySettings } from '@turn-reader/index'
import { decodeTextAuto } from '../file-source'
import type { FormatContext, ReaderLocation, ReaderTocItem, ViewerHandle } from '../types'

const CHAPTER_RE =
  /^\s*(?:第[零〇一二三四五六七八九十百千万0-9]+[章节回卷部篇](?:[\s:：、.\-—]+.{0,40}|$)|卷[零〇一二三四五六七八九十百千万0-9]+(?:[\s:：、.\-—]+.{0,40}|$)|(?:Chapter|CHAPTER|Part|PART|Section|SECTION)\s+(?:[IVXLC]+|\d+)(?:[\s:：.\-—]+.{0,48}|$)|(?:序章|楔子|前言|后记|尾声|番外|引子)(?:[\s:：、.\-—]+.{0,24}|$))$/
const PROSE_END_RE = /[。！？!?；;，,、”’"']$/
const PROSE_INNER_RE = /(?:段落|[。！？!?；;，])/

interface TxtChapter {
  id: string
  title: string
  lineStart: number
}

function parseChapters(lines: string[]): TxtChapter[] {
  const chapters: TxtChapter[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line.length > 48) continue
    if (PROSE_END_RE.test(line) || PROSE_INNER_RE.test(line)) continue
    if (CHAPTER_RE.test(line)) {
      chapters.push({ id: `ch-${chapters.length}`, title: line, lineStart: i })
    }
  }
  return chapters
}

export async function renderTxt(ctx: FormatContext): Promise<ViewerHandle> {
  const raw = await ctx.file.readAll()
  let forcedEnc = 'auto'
  let pagedMode = false
  let currentPage = 0
  let totalPages = 1
  let typo = { ...ctx.typography }

  const wrap = document.createElement('div')
  wrap.className = 'rdr-doc mdr-prose'
  ctx.container.replaceChildren(wrap)

  ctx.toolbarSlot.innerHTML = `
    <select class="mdr-select" id="txt-enc" style="height:28px;font-size:12px;padding:0 8px" title="编码">
      <option value="auto">自动编码</option>
      <option value="utf-8">UTF-8</option>
      <option value="gb18030">GB18030 / GBK</option>
      <option value="utf-16le">UTF-16 LE</option>
      <option value="shift_jis">Shift-JIS</option>
    </select>
    <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="txt-mode">滚动</button>
  `

  const encSel = ctx.toolbarSlot.querySelector<HTMLSelectElement>('#txt-enc')!
  const modeBtn = ctx.toolbarSlot.querySelector<HTMLButtonElement>('#txt-mode')!

  const applyTypography = (t: ReaderTypographySettings) => {
    typo = { ...t }
    wrap.style.fontSize = `${t.fontSize}px`
    wrap.style.lineHeight = String(t.lineHeight)
    const maxW = t.width === 'narrow' ? 640 : t.width === 'wide' ? 980 : 780
    wrap.style.maxWidth = pagedMode ? 'none' : `${maxW}px`
    if (pagedMode) {
      totalPages = Math.max(1, Math.ceil(wrap.scrollWidth / Math.max(1, wrap.clientWidth)))
      currentPage = Math.min(currentPage, totalPages - 1)
      wrap.scrollLeft = currentPage * wrap.clientWidth
    }
  }

  let chapters: TxtChapter[] = []

  const buildContent = () => {
    const { text, encoding } = decodeTextAuto(raw, forcedEnc)
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    chapters = parseChapters(lines)
    const chapterAtLine = new Map(chapters.map((c) => [c.lineStart, c]))

    const frag = document.createDocumentFragment()
    let paraBuf: string[] = []
    const flushPara = () => {
      if (!paraBuf.length) return
      const p = document.createElement('p')
      p.textContent = paraBuf.join('')
      p.style.margin = '0 0 0.9em'
      p.style.textIndent = /[\u4e00-\u9fff]/.test(p.textContent) ? '2em' : '0'
      frag.appendChild(p)
      paraBuf = []
    }

    // Cap single DOM mount for giant multi-MB txt files cleanly by rendering chunks
    const limit = Math.min(lines.length, 25000)
    for (let i = 0; i < limit; i++) {
      const ch = chapterAtLine.get(i)
      if (ch) {
        flushPara()
        const h = document.createElement('h2')
        h.id = ch.id
        h.dataset.tocId = ch.id
        h.textContent = ch.title
        h.style.cssText = 'margin:1.8em 0 0.8em;font-size:1.25em;font-weight:600;scroll-margin-top:20px'
        frag.appendChild(h)
        continue
      }
      const line = lines[i]
      if (!line.trim()) {
        flushPara()
      } else {
        // Each non-empty line in Chinese web novels is usually a paragraph
        flushPara()
        paraBuf.push(line.trim())
        flushPara()
      }
    }
    flushPara()
    if (lines.length > limit) {
      const more = document.createElement('p')
      more.className = 'mdr-muted'
      more.textContent = `已显示前 ${limit.toLocaleString()} / ${lines.length.toLocaleString()} 行`
      frag.appendChild(more)
    }

    wrap.replaceChildren(frag)
    // Run turn-reader CJK punctuation cleanup safely on an isolated fragment/wrapper
    const tmpDoc = document.implementation.createHTMLDocument()
    tmpDoc.body.innerHTML = wrap.innerHTML
    repairCJKDocument(tmpDoc)
    wrap.innerHTML = tmpDoc.body.innerHTML

    ctx.setToc(chapters.map((c) => ({ id: c.id, label: c.title, depth: 0 })))
    ctx.setStatus(`${encoding.toUpperCase()} · ${lines.length.toLocaleString()} 行 · ${chapters.length} 章`)
    applyTypography(typo)
    updateLayoutMode()
  }

  const updateLayoutMode = () => {
    modeBtn.textContent = pagedMode ? '翻页' : '滚动'
    if (pagedMode) {
      ctx.container.classList.add('full-bleed')
      const colW = Math.max(360, Math.floor((ctx.container.clientWidth - 96) / 2))
      wrap.style.cssText = `width:100%;max-width:none;margin:0;height:100%;padding:32px 48px;column-width:${colW}px;column-gap:48px;column-fill:auto;overflow:hidden;font-size:${typo.fontSize}px;line-height:${typo.lineHeight}`
      totalPages = Math.max(1, Math.ceil(wrap.scrollWidth / Math.max(1, wrap.clientWidth)))
      currentPage = Math.min(currentPage, totalPages - 1)
      wrap.scrollLeft = currentPage * wrap.clientWidth
      const frac = totalPages > 1 ? currentPage / (totalPages - 1) : 1
      ctx.onLocation({ fraction: frac, page: currentPage + 1 })
      ctx.setStatus(`第 ${currentPage + 1} / ${totalPages} 页 · ${Math.round(frac * 100)}%`)
    } else {
      ctx.container.classList.remove('full-bleed')
      wrap.style.cssText = ''
      wrap.className = 'rdr-doc mdr-prose'
      applyTypography(typo)
    }
  }

  const stepPage = (dir: 1 | -1) => {
    if (!pagedMode) return
    totalPages = Math.max(1, Math.ceil(wrap.scrollWidth / Math.max(1, wrap.clientWidth)))
    currentPage = Math.max(0, Math.min(totalPages - 1, currentPage + dir))
    wrap.scrollTo({ left: currentPage * wrap.clientWidth, behavior: 'smooth' })
    const frac = totalPages > 1 ? currentPage / (totalPages - 1) : 1
    ctx.onLocation({ fraction: frac, page: currentPage + 1 })
    ctx.setStatus(`第 ${currentPage + 1} / ${totalPages} 页 · ${Math.round(frac * 100)}%`)
  }

  const bookKey = ctx.file.path || ctx.file.remoteUrl || ctx.file.name
  let saveTimer: number | undefined
  const onScroll = () => {
    if (pagedMode) return
    const max = Math.max(1, ctx.container.scrollHeight - ctx.container.clientHeight)
    const frac = Math.min(1, Math.max(0, ctx.container.scrollTop / max))
    ctx.onLocation({ fraction: frac, scrollTop: ctx.container.scrollTop })
    clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      void mdrBridge.db.books.upsert({
        path: bookKey,
        title: ctx.file.name.replace(/\.txt$/i, ''),
        author: '',
        format: 'txt',
        fraction: frac,
        lastRead: Date.now(),
      })
    }, 500)
  }

  const onKey = (e: KeyboardEvent) => {
    if (!pagedMode || e.isComposing || e.keyCode === 229) return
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
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      e.preventDefault()
      stepPage(1)
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault()
      stepPage(-1)
    }
  }

  const onResize = () => {
    if (pagedMode) updateLayoutMode()
  }

  encSel.addEventListener('change', () => {
    forcedEnc = encSel.value
    buildContent()
  })
  modeBtn.addEventListener('click', () => {
    pagedMode = !pagedMode
    updateLayoutMode()
  })
  ctx.container.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', onResize)

  buildContent()

  // Restore saved progress
  let restoredByHost = false
  const shelf = await mdrBridge.db.books.list()
  const saved = shelf.find((b) => b.path === bookKey)
  if (saved?.fraction && !pagedMode) {
    requestAnimationFrame(() => {
      if (restoredByHost) return
      ctx.container.scrollTop = saved.fraction * (ctx.container.scrollHeight - ctx.container.clientHeight)
    })
  }

  return {
    applyTypography,
    getLocation: (): ReaderLocation => ({
      fraction: pagedMode
        ? totalPages > 1
          ? currentPage / (totalPages - 1)
          : 1
        : ctx.container.scrollTop / Math.max(1, ctx.container.scrollHeight - ctx.container.clientHeight),
      scrollTop: ctx.container.scrollTop,
      page: currentPage,
    }),
    restoreLocation: (loc: ReaderLocation) => {
      restoredByHost = true
      if (pagedMode && loc.page != null) {
        currentPage = loc.page
        wrap.scrollLeft = currentPage * wrap.clientWidth
      } else if (loc.scrollTop != null) {
        ctx.container.scrollTop = loc.scrollTop
      } else if (loc.fraction != null) {
        ctx.container.scrollTop = loc.fraction * Math.max(0, ctx.container.scrollHeight - ctx.container.clientHeight)
      }
    },
    navigateToc: (item: ReaderTocItem) => {
      const target =
        wrap.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(item.id)}"]`) ??
        wrap.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`)
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    },
    getTextRoot: () => wrap,
    destroy() {
      clearTimeout(saveTimer)
      ctx.container.removeEventListener('scroll', onScroll)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
      ctx.container.classList.remove('full-bleed')
    },
  }
}
