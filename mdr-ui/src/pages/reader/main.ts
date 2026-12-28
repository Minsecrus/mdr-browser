import {
  CURATED_FONTS,
  applyMdrFonts,
  applyMdrTheme,
  bootMdrPage,
  iconSvg,
  isWebArchive,
  mdrBridge,
  mountHitokotoFooter,
  showToast,
  type BookShelfEntry,
  type DirEntry,
  type HitokotoFooterHandle,
  type MdrSettingsSnapshot,
  type MdrThemeMode,
} from '@shared/index'
import { DEFAULT_READER_TYPOGRAPHY, type ReaderTypographySettings, type WidthKey } from '@turn-reader/index'
import './reader.css'
import {
  BlobFileSource,
  MemoryFileSource,
  computeDocHash,
  detectFormat,
  formatBytes,
  openSourceFromQuery,
} from './file-source'
import { createAnnotationsController } from './workflow/annotations'
import { createCitationPinController } from './workflow/citation-pin'
import { createCompanionController } from './workflow/companion'
import { createTtsRulerController } from './workflow/tts-ruler'
import type { FormatContext, ReaderFileSource, ReaderFormat, ReaderLocation, ReaderTocItem, ViewerHandle } from './types'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

async function dispatchFormat(ctx: FormatContext): Promise<ViewerHandle> {
  switch (ctx.format) {
    case 'epub':
    case 'mobi':
      return (await import('./formats/ebook')).renderEbook(ctx)
    case 'txt':
      return (await import('./formats/txt')).renderTxt(ctx)
    case 'comic':
      return (await import('./formats/comic')).renderComic(ctx)
    case 'markdown':
      return (await import('./formats/markdown')).renderMarkdown(ctx)
    case 'ipynb':
      return (await import('./formats/markdown')).renderIpynb(ctx)
    case 'csv':
    case 'json':
    case 'jsonl':
    case 'sqlite':
    case 'parquet':
    case 'arrow':
      return (await import('./formats/structured-data')).renderStructuredData(ctx)
    case 'netcdf':
    case 'hdf5':
    case 'geotiff':
      return (await import('./formats/scientific')).renderScientific(ctx)
    case 'archive':
      return (await import('./formats/archive')).renderArchive(ctx)
    case 'djvu':
    case 'tex':
    case 'bib':
    case 'pcap':
    case 'har':
    case 'binary':
    case 'vcd':
      return (await import('./formats/academic-cs')).renderAcademicCs(ctx)
    case 'onnx':
    case 'safetensors':
    case 'gguf':
    case 'contract':
      return (await import('./formats/ai-contracts')).renderAiOrContract(ctx)
    case 'docx':
    case 'xlsx':
    case 'slides':
    case 'email':
    case 'subtitle':
    case 'diff':
    case 'log':
    case 'image':
    case 'code':
      return (await import('./formats/office-text')).renderOfficeOrText(ctx)
    case 'pro-image':
    case 'font':
    case 'model3d':
    case 'music':
      return (await import('./formats/pro-media')).renderProMedia(ctx)
    case 'pdf':
      return (await import('./formats/pdf-preview')).renderPdfPreview(ctx)
  }
}

const TYPO_PREF_KEY = 'mdr.reader.typography'

function resolveShelfFormat(format: ReaderFormat, ext: string): BookShelfEntry['format'] | null {
  if (format === 'epub' || format === 'mobi') return null
  if (format === 'pdf') return 'pdf'
  if (format === 'markdown' || format === 'ipynb') return 'md'
  if (format === 'txt') return 'txt'
  if (format === 'comic') return 'cbz'
  if (format === 'csv') return 'csv' as BookShelfEntry['format']
  if (format === 'json' || format === 'jsonl') return 'json' as BookShelfEntry['format']
  if (ext === 'html' || ext === 'htm') return 'html' as BookShelfEntry['format']
  if (format === 'docx' || format === 'tex' || format === 'slides' || format === 'xlsx' || format === 'email') {
    return (ext || format) as BookShelfEntry['format']
  }
  return null
}

async function main() {
  let settings: MdrSettingsSnapshot = await bootMdrPage('reader')
  const savedTypo = await mdrBridge.db.preferences
    .get<{ lineHeight?: number; width?: WidthKey } | null>(TYPO_PREF_KEY, null)
    .catch(() => null)

  const typography: ReaderTypographySettings = {
    ...DEFAULT_READER_TYPOGRAPHY,
    theme: settings.theme.mode,
    fontEn: settings.fonts.readingEn,
    fontZh: settings.fonts.readingZh,
    fontMono: settings.fonts.mono,
    ligatures: settings.fonts.ligatures,
    fontSize: settings.fonts.readingSize || 18,
    lineHeight:
      typeof savedTypo?.lineHeight === 'number' && savedTypo.lineHeight >= 1.2 && savedTypo.lineHeight <= 2.6
        ? savedTypo.lineHeight
        : DEFAULT_READER_TYPOGRAPHY.lineHeight,
    width:
      savedTypo?.width === 'narrow' || savedTypo?.width === 'medium' || savedTypo?.width === 'wide'
        ? savedTypo.width
        : DEFAULT_READER_TYPOGRAPHY.width,
  }

  const app = document.getElementById('app')!
  app.className = 'rdr-shell'
  app.innerHTML = `
    <header class="rdr-bar">
      <div class="rdr-bar-group">
        <button class="mdr-icon-btn" id="btn-home" title="主页">${iconSvg('home', 18)}</button>
        <button class="mdr-icon-btn" id="btn-shelf" title="书架">${iconSvg('library', 18)}</button>
        <button class="mdr-icon-btn" id="btn-left" title="目录与同目录文件">${iconSvg('sidebarLeft', 18)}</button>
        <span class="rdr-title" id="rdr-title">阅读器</span>
      </div>
      <div class="rdr-bar-group">
        <div class="rdr-fmt-slot" id="rdr-fmt-slot"></div>
        <div class="mdr-row" id="rdr-remote-bar" hidden style="gap:2px">
          <button class="mdr-icon-btn" id="btn-save-shelf" title="收入书架" aria-label="收入书架">${iconSvg('bookmark', 17)}</button>
          <button class="mdr-icon-btn" id="btn-download" title="下载" aria-label="下载">${iconSvg('download', 17)}</button>
        </div>
        <button class="mdr-icon-btn" id="btn-tts" title="语音朗读" aria-label="语音朗读">${iconSvg('volume', 18)}</button>
        <button class="mdr-icon-btn" id="btn-ruler" title="聚焦尺" aria-label="聚焦尺">${iconSvg('ruler', 18)}</button>
        <button class="mdr-icon-btn" id="btn-right" title="批注与对照" aria-label="批注与对照">${iconSvg('sidebarRight', 18)}</button>
        <button class="mdr-icon-btn" id="btn-typo" title="排版与主题" aria-label="排版与主题">${iconSvg('textFormat', 18)}</button>
        <button class="mdr-icon-btn" id="btn-open" title="打开文件" aria-label="打开文件">${iconSvg('folder', 18)}</button>
        <input type="file" id="file-picker" multiple hidden />
      </div>
    </header>

    <div class="rdr-body">
      <aside class="rdr-drawer" id="left-drawer" hidden>
        <div class="rdr-drawer-head">
          <div class="mdr-segmented" id="left-tabs" style="padding:2px">
            <button data-lt="toc" class="active" style="height:24px;padding:0 10px;font-size:12px">大纲</button>
            <button data-lt="dir" style="height:24px;padding:0 10px;font-size:12px">同文件夹</button>
          </div>
          <div class="mdr-row" style="gap:2px">
            <button class="mdr-icon-btn" id="left-find-toggle" style="width:26px;height:26px" title="文内搜索" aria-label="文内搜索">${iconSvg('search', 15)}</button>
            <button class="mdr-icon-btn" id="left-close" style="width:26px;height:26px" aria-label="关闭">${iconSvg('close', 16)}</button>
          </div>
        </div>
        <div class="rdr-find-bar" id="rdr-find-bar" hidden>
          <input class="mdr-input" id="rdr-find" type="search" placeholder="文内搜索" style="flex:1;min-width:0;height:28px;font-size:12px;padding:0 8px" />
          <span class="mdr-num mdr-muted" id="rdr-find-count" style="font-size:11px;min-width:34px;text-align:center;flex:none"></span>
          <button class="mdr-icon-btn" id="rdr-find-prev" title="上一个" aria-label="上一个" style="width:24px;height:24px;flex:none">${iconSvg('chevronUp', 16)}</button>
          <button class="mdr-icon-btn" id="rdr-find-next" title="下一个" aria-label="下一个" style="width:24px;height:24px;flex:none">${iconSvg('chevronDown', 16)}</button>
        </div>
        <div class="rdr-drawer-body" id="left-body"></div>
      </aside>

      <main class="rdr-stage" id="rdr-stage"></main>

      <aside class="rdr-drawer right" id="right-drawer" hidden></aside>
    </div>

    <div class="rdr-popover" id="typo-pop" hidden></div>
  `

  const stage = app.querySelector<HTMLElement>('#rdr-stage')!
  const titleEl = app.querySelector<HTMLElement>('#rdr-title')!
  const fmtSlot = app.querySelector<HTMLElement>('#rdr-fmt-slot')!
  const remoteBar = app.querySelector<HTMLElement>('#rdr-remote-bar')!
  const leftDrawer = app.querySelector<HTMLElement>('#left-drawer')!
  const leftBody = app.querySelector<HTMLElement>('#left-body')!
  const leftFindToggle = app.querySelector<HTMLButtonElement>('#left-find-toggle')!
  const findBar = app.querySelector<HTMLElement>('#rdr-find-bar')!
  const findInput = app.querySelector<HTMLInputElement>('#rdr-find')!
  const findCountEl = app.querySelector<HTMLElement>('#rdr-find-count')!
  const findPrevBtn = app.querySelector<HTMLButtonElement>('#rdr-find-prev')!
  const findNextBtn = app.querySelector<HTMLButtonElement>('#rdr-find-next')!
  const rightDrawer = app.querySelector<HTMLElement>('#right-drawer')!
  const btnTypo = app.querySelector<HTMLButtonElement>('#btn-typo')!
  const typoPop = app.querySelector<HTMLElement>('#typo-pop')!
  const filePicker = app.querySelector<HTMLInputElement>('#file-picker')!

  let currentFile: ReaderFileSource | null = null
  let currentExtraFiles: ReaderFileSource[] = []
  let currentViewer: ViewerHandle | null = null
  let currentFormat: ReaderFormat | null = null
  let currentWatchId: string | null = null
  let currentToc: ReaderTocItem[] = []
  let siblingFiles: DirEntry[] = []
  let leftTab: 'toc' | 'dir' = 'toc'
  let shelfHitokoto: HitokotoFooterHandle | null = null
  let shelfUpsertTimer: number | undefined
  let findMarks: HTMLElement[] = []
  let findIndex = -1
  let lastFindQuery = ''
  let findDebounce: number | undefined

  const clearFindMarks = () => {
    for (const mark of findMarks) {
      const parent = mark.parentNode
      if (!parent) continue
      const ownerDoc = mark.ownerDocument ?? document
      parent.replaceChild(ownerDoc.createTextNode(mark.textContent ?? ''), mark)
      parent.normalize()
    }
    findMarks = []
    findIndex = -1
  }

  const paintActiveFindMark = (mark: HTMLElement, active: boolean) => {
    mark.style.background = active ? 'rgba(249, 115, 22, 0.72)' : 'rgba(250, 204, 21, 0.45)'
    mark.style.outline = active ? '1.5px solid var(--md-sys-color-primary)' : 'none'
  }

  const jumpFind = (delta: number) => {
    const q = findInput.value.trim()
    if (!q) {
      clearFindMarks()
      lastFindQuery = ''
      findCountEl.textContent = ''
      return
    }
    if (q !== lastFindQuery || !findMarks.length) {
      runFind(q, true)
      return
    }
    if (findIndex >= 0 && findMarks[findIndex]) paintActiveFindMark(findMarks[findIndex], false)
    findIndex = (findIndex + delta + findMarks.length) % findMarks.length
    const cur = findMarks[findIndex]
    paintActiveFindMark(cur, true)
    cur.scrollIntoView({ behavior: 'smooth', block: 'center' })
    findCountEl.textContent = `${findIndex + 1}/${findMarks.length}`
  }

  const runFind = (query: string, jumpFirst = true) => {
    clearFindMarks()
    const q = query.trim()
    lastFindQuery = q
    if (!q) {
      findCountEl.textContent = ''
      return
    }
    const root = currentViewer?.getTextRoot?.() ?? stage
    const container = root instanceof Document ? root.body : root
    if (!container) {
      findCountEl.textContent = '0/0'
      return
    }
    const ownerDoc = container.ownerDocument ?? document
    const needle = q.toLowerCase()
    const hits: { node: Text; starts: number[] }[] = []
    let total = 0
    const MAX_MATCHES = 500
    const walker = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = walker.nextNode()) && total < MAX_MATCHES) {
      const parent = n.parentElement
      if (!parent) continue
      const tag = parent.tagName
      if (
        tag === 'SCRIPT' ||
        tag === 'STYLE' ||
        tag === 'NOSCRIPT' ||
        tag === 'TEXTAREA' ||
        tag === 'INPUT' ||
        parent.isContentEditable ||
        parent.closest('.cm-editor, [contenteditable="true"], [contenteditable=""]')
      ) {
        continue
      }
      const val = n.nodeValue ?? ''
      if (!val) continue
      const lower = val.toLowerCase()
      const starts: number[] = []
      let pos = 0
      while (total < MAX_MATCHES) {
        const idx = lower.indexOf(needle, pos)
        if (idx < 0) break
        starts.push(idx)
        total++
        pos = idx + needle.length
      }
      if (starts.length) hits.push({ node: n as Text, starts })
    }

    for (const hit of hits) {
      const val = hit.node.nodeValue ?? ''
      const frag = ownerDoc.createDocumentFragment()
      let cursor = 0
      for (const s of hit.starts) {
        if (s > cursor) frag.appendChild(ownerDoc.createTextNode(val.slice(cursor, s)))
        const mark = ownerDoc.createElement('mark')
        mark.dataset.rdrFind = '1'
        mark.style.cssText = 'background:rgba(250,204,21,0.45);color:inherit;border-radius:2px;padding:0 1px'
        mark.textContent = val.slice(s, s + q.length)
        frag.appendChild(mark)
        findMarks.push(mark)
        cursor = s + q.length
      }
      if (cursor < val.length) frag.appendChild(ownerDoc.createTextNode(val.slice(cursor)))
      hit.node.parentNode?.replaceChild(frag, hit.node)
    }

    if (!findMarks.length) {
      findCountEl.textContent = '0/0'
      return
    }
    if (jumpFirst) {
      findIndex = 0
      paintActiveFindMark(findMarks[0], true)
      findMarks[0].scrollIntoView({ behavior: 'smooth', block: 'center' })
      findCountEl.textContent = `1/${findMarks.length}`
    } else {
      findCountEl.textContent = `0/${findMarks.length}`
    }
  }

  findInput.addEventListener('input', () => {
    window.clearTimeout(findDebounce)
    findDebounce = window.setTimeout(() => runFind(findInput.value, true), 120)
  })
  findInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      window.clearTimeout(findDebounce)
      if (findInput.value.trim() !== lastFindQuery) runFind(findInput.value, true)
      else jumpFind(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Escape') {
      findInput.value = ''
      clearFindMarks()
      lastFindQuery = ''
      findCountEl.textContent = ''
      findBar.hidden = true
      leftFindToggle.classList.remove('active')
    }
  })
  leftFindToggle.addEventListener('click', () => {
    const nextOpen = findBar.hidden
    findBar.hidden = !nextOpen
    leftFindToggle.classList.toggle('active', nextOpen)
    if (nextOpen) {
      findInput.focus()
      findInput.select()
    } else {
      findInput.value = ''
      clearFindMarks()
      lastFindQuery = ''
      findCountEl.textContent = ''
    }
  })
  findPrevBtn.addEventListener('click', () => jumpFind(-1))
  findNextBtn.addEventListener('click', () => jumpFind(1))

  // Workflow controllers
  const citationPin = createCitationPinController()
  const ttsRuler = createTtsRulerController(showToast)
  const annotations = createAnnotationsController({
    onTranslate: (txt) => void companion.translateSelection(txt),
    onPinText: (txt) => citationPin.pinElement('摘录图钉', txt),
    onSendLab: (txt) => void mdrBridge.browser.openUrl(`mdr://lab?input=${encodeURIComponent(txt.slice(0, 500))}`),
    onChanged: () => void companion.refreshAnnotations(),
    toast: showToast,
  })
  const companion = createCompanionController(rightDrawer, annotations, showToast)

  // ── Left Drawer (Outline + Same-Folder Sibling Files) ────────────────────
  const renderLeftDrawer = () => {
    const isPdf = currentFormat === 'pdf'
    const tocBtn = leftDrawer.querySelector<HTMLButtonElement>('#left-tabs button[data-lt="toc"]')
    if (tocBtn) tocBtn.hidden = isPdf
    leftFindToggle.hidden = isPdf
    if (isPdf) {
      findBar.hidden = true
      leftFindToggle.classList.remove('active')
      leftTab = 'dir'
    } else if (leftTab === 'toc' && currentToc.length === 0 && siblingFiles.length > 0) {
      leftTab = 'dir'
    }

    leftDrawer.querySelectorAll<HTMLButtonElement>('#left-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.lt === leftTab)
    })
    if (leftTab === 'toc') {
      leftBody.innerHTML = currentToc.length
        ? currentToc
            .map(
              (item, idx) =>
                `<button class="rdr-list-item" data-toc="${idx}" style="padding-left:${10 + item.depth * 14}px">
                   <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.label)}</span>
                 </button>`,
            )
            .join('')
        : `<div class="mdr-muted" style="padding:18px 10px;font-size:12.5px">无大纲</div>`
    } else {
      leftBody.innerHTML = siblingFiles.length
        ? siblingFiles
            .filter((f) => !f.isDir)
            .map(
              (f) =>
                `<button class="rdr-list-item ${currentFile?.path === f.path ? 'active' : ''}" data-sib="${esc(f.path)}">
                   <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</span>
                   <span class="mdr-num mdr-muted" style="font-size:11px">${formatBytes(f.size)}</span>
                 </button>`,
            )
            .join('')
        : `<div class="mdr-muted" style="padding:18px 10px;font-size:12.5px">暂无</div>`
    }
  }

  leftDrawer.querySelector('#left-tabs')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-lt]')
    if (!btn) return
    leftTab = btn.dataset.lt as 'toc' | 'dir'
    renderLeftDrawer()
  })
  leftDrawer.querySelector('#left-close')!.addEventListener('click', () => {
    leftDrawer.hidden = true
  })
  leftBody.addEventListener('click', (e) => {
    const tocBtn = (e.target as Element).closest<HTMLButtonElement>('[data-toc]')
    if (tocBtn) {
      const item = currentToc[Number(tocBtn.dataset.toc)]
      if (item) {
        if (currentViewer?.navigateToc) {
          void currentViewer.navigateToc(item)
        } else {
          const target =
            stage.querySelector<HTMLElement>(`[data-toc-id="${CSS.escape(item.id)}"]`) ??
            stage.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`)
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      }
      return
    }
    const sibBtn = (e.target as Element).closest<HTMLButtonElement>('[data-sib]')
    if (sibBtn?.dataset.sib) {
      const params = new URLSearchParams({ path: sibBtn.dataset.sib })
      void openSourceFromQuery(params).then((src) => src && openDocument(src))
    }
  })

  // ── Typography & Theme Popover ───────────────────────────────────────────
  let typoPopMounted = false
  let tpSzVal: HTMLElement | null = null
  let tpLhVal: HTMLElement | null = null
  let tpThemeBtns: HTMLButtonElement[] = []
  let tpWidthBtns: HTMLButtonElement[] = []
  let tpZhSel: HTMLSelectElement | null = null
  let tpEnSel: HTMLSelectElement | null = null

  const updateTypoPopover = () => {
    if (!typoPopMounted) return
    if (tpSzVal) tpSzVal.textContent = `${typography.fontSize}px`
    if (tpLhVal) tpLhVal.textContent = typography.lineHeight.toFixed(1)
    for (const btn of tpThemeBtns) {
      btn.classList.toggle('active', btn.dataset.m === typography.theme)
    }
    for (const btn of tpWidthBtns) {
      btn.classList.toggle('active', btn.dataset.w === typography.width)
    }
    if (tpZhSel && Array.from(tpZhSel.options).some((o) => o.value === typography.fontZh)) {
      tpZhSel.value = typography.fontZh
    }
    if (tpEnSel && Array.from(tpEnSel.options).some((o) => o.value === typography.fontEn)) {
      tpEnSel.value = typography.fontEn
    }
  }

  const syncTypo = () => {
    currentViewer?.applyTypography?.(typography)
    const nextFonts = {
      ...settings.fonts,
      readingEn: typography.fontEn,
      readingZh: typography.fontZh,
      readingSize: typography.fontSize,
    }
    settings = { ...settings, fonts: nextFonts }
    void mdrBridge.settings.setFonts({
      readingEn: typography.fontEn,
      readingZh: typography.fontZh,
      readingSize: typography.fontSize,
    })
    void mdrBridge.db.preferences.set(TYPO_PREF_KEY, {
      lineHeight: typography.lineHeight,
      width: typography.width,
    })
    applyMdrFonts(nextFonts)
    updateTypoPopover()
  }

  const ensureTypoPopoverMounted = () => {
    if (typoPopMounted) return
    typoPopMounted = true

    const enFonts = CURATED_FONTS.filter((f) => f.category === 'sans-en')
    const cjkFonts = CURATED_FONTS.filter((f) => f.category === 'cjk')
    typoPop.innerHTML = `
      <div class="mdr-between">
        <span style="font-size:12.5px">主题</span>
        <div class="mdr-segmented" id="tp-theme">
          ${(['light', 'paper', 'dark'] as MdrThemeMode[])
            .map(
              (m) =>
                `<button type="button" data-m="${m}">${
                  m === 'light' ? '浅色' : m === 'paper' ? '暖纸' : '深色'
                }</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="mdr-between">
        <span style="font-size:12.5px">字号 <strong class="mdr-num" id="tp-sz-val"></strong></span>
        <div class="mdr-row" style="gap:4px">
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="tp-sz-m">A−</button>
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="tp-sz-p">A+</button>
        </div>
      </div>
      <div class="mdr-between">
        <span style="font-size:12.5px">行距 <strong class="mdr-num" id="tp-lh-val"></strong></span>
        <div class="mdr-row" style="gap:4px">
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="tp-lh-m">−</button>
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="tp-lh-p">+</button>
        </div>
      </div>
      <div class="mdr-between">
        <span style="font-size:12.5px">栏宽</span>
        <div class="mdr-segmented" id="tp-w">
          ${(['narrow', 'medium', 'wide'] as WidthKey[])
            .map(
              (w) =>
                `<button type="button" data-w="${w}">${
                  w === 'narrow' ? '窄' : w === 'medium' ? '中' : '宽'
                }</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="mdr-between">
        <span style="font-size:12.5px">中文</span>
        <select class="mdr-select" id="tp-zh" style="height:30px;font-size:12.5px">
          ${cjkFonts.map((f) => `<option value="${esc(f.cssFamily)}">${esc(f.labelZh)}</option>`).join('')}
        </select>
      </div>
      <div class="mdr-between">
        <span style="font-size:12.5px">西文</span>
        <select class="mdr-select" id="tp-en" style="height:30px;font-size:12.5px">
          ${enFonts.map((f) => `<option value="${esc(f.cssFamily)}">${esc(f.label)}</option>`).join('')}
        </select>
      </div>
    `

    tpSzVal = typoPop.querySelector<HTMLElement>('#tp-sz-val')
    tpLhVal = typoPop.querySelector<HTMLElement>('#tp-lh-val')
    tpThemeBtns = Array.from(typoPop.querySelectorAll<HTMLButtonElement>('#tp-theme [data-m]'))
    tpWidthBtns = Array.from(typoPop.querySelectorAll<HTMLButtonElement>('#tp-w [data-w]'))
    tpZhSel = typoPop.querySelector<HTMLSelectElement>('#tp-zh')
    tpEnSel = typoPop.querySelector<HTMLSelectElement>('#tp-en')

    typoPop.addEventListener('click', (e) => e.stopPropagation())

    typoPop.querySelector('#tp-theme')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-m]')
      if (!btn) return
      const mode = btn.dataset.m as MdrThemeMode
      typography.theme = mode
      updateTypoPopover()
      const next = await mdrBridge.settings.setTheme({ mode })
      settings = { ...settings, theme: next }
      applyMdrTheme(next)
      currentViewer?.applyTypography?.(typography)
      updateTypoPopover()
    })
    typoPop.querySelector('#tp-sz-m')!.addEventListener('click', () => {
      typography.fontSize = Math.max(13, typography.fontSize - 1)
      syncTypo()
    })
    typoPop.querySelector('#tp-sz-p')!.addEventListener('click', () => {
      typography.fontSize = Math.min(30, typography.fontSize + 1)
      syncTypo()
    })
    typoPop.querySelector('#tp-lh-m')!.addEventListener('click', () => {
      typography.lineHeight = Math.max(1.3, Number((typography.lineHeight - 0.1).toFixed(1)))
      syncTypo()
    })
    typoPop.querySelector('#tp-lh-p')!.addEventListener('click', () => {
      typography.lineHeight = Math.min(2.4, Number((typography.lineHeight + 0.1).toFixed(1)))
      syncTypo()
    })
    typoPop.querySelector('#tp-w')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-w]')
      if (!btn) return
      typography.width = btn.dataset.w as WidthKey
      syncTypo()
    })
    tpZhSel!.addEventListener('change', (e) => {
      typography.fontZh = (e.target as HTMLSelectElement).value
      syncTypo()
    })
    tpEnSel!.addEventListener('change', (e) => {
      typography.fontEn = (e.target as HTMLSelectElement).value
      syncTypo()
    })
  }

  // ── Bookshelf / Empty Home ───────────────────────────────────────────────
  const closeCurrent = () => {
    clearTimeout(shelfUpsertTimer)
    clearTimeout(findDebounce)
    clearFindMarks()
    findInput.value = ''
    findCountEl.textContent = ''
    lastFindQuery = ''
    findBar.hidden = true
    leftFindToggle.classList.remove('active')
    shelfHitokoto?.destroy()
    shelfHitokoto = null
    ttsRuler.stopTts()
    currentViewer?.destroy()
    currentViewer = null
    for (const ef of currentExtraFiles) {
      if (ef !== currentFile) ef.dispose()
    }
    currentExtraFiles = []
    currentFile?.dispose()
    currentFile = null
    currentFormat = null
    currentToc = []
    if (currentWatchId) {
      void mdrBridge.fs.unwatchFile(currentWatchId)
      currentWatchId = null
    }
    fmtSlot.innerHTML = ''
    remoteBar.hidden = true
    delete app.dataset.format
    stage.classList.remove('full-bleed')
  }

  const showShelf = async () => {
    closeCurrent()
    app.dataset.view = 'shelf'
    leftDrawer.hidden = true
    rightDrawer.hidden = true
    titleEl.textContent = '阅读器'
    renderLeftDrawer()

    const books = await mdrBridge.db.books.list()

    const shelf = document.createElement('div')
    shelf.className = 'rdr-shelf'
    shelf.innerHTML = `
      ${
        books.length
          ? `<section>
               <div class="mdr-between" style="margin-bottom:14px">
                 <strong style="font-size:15px">书架</strong>
               </div>
               <div class="rdr-shelf-grid" id="shelf-grid">
                 ${books
                   .map(
                     (b: BookShelfEntry, i: number) => `
                     <div class="rdr-book-card" data-bk="${i}">
                       <div class="rdr-book-cover">
                         <span class="rdr-book-badge">${esc(b.format)}</span>
                         <button class="rdr-book-remove" data-rm="${esc(b.path)}" title="移除">✕</button>
                         ${b.cover ? `<img src="${b.cover}" alt="" />` : `<div style="font-family:var(--mdr-font-reading);font-size:14px;font-weight:600;line-height:1.35">${esc(b.title.slice(0, 32))}</div>`}
                       </div>
                       <div class="rdr-book-title">${esc(b.title)}</div>
                       <div class="rdr-progress-bar"><i style="width:${Math.round((b.fraction || 0) * 100)}%"></i></div>
                     </div>
                   `,
                   )
                   .join('')}
               </div>
             </section>`
          : `<div class="rdr-dropzone" id="shelf-drop">
               <div style="font-size:14px;color:var(--md-sys-color-on-surface-variant)">拖入文件即可打开</div>
               <button class="mdr-btn mdr-btn-tonal" id="shelf-pick">${iconSvg('folder', 16)} 选择文件</button>
             </div>`
      }

      <footer class="mdr-hitokoto" id="reader-hitokoto"></footer>
    `
    stage.replaceChildren(shelf)
    shelfHitokoto = mountHitokotoFooter(shelf.querySelector<HTMLElement>('#reader-hitokoto')!, settings)

    shelf.querySelector('#shelf-pick')?.addEventListener('click', () => void triggerFileOpen())
    shelf.querySelector('#shelf-grid')?.addEventListener('click', async (e) => {
      const rm = (e.target as Element).closest<HTMLButtonElement>('[data-rm]')
      if (rm) {
        e.stopPropagation()
        await mdrBridge.db.books.remove(rm.dataset.rm!)
        await showShelf()
        return
      }
      const card = (e.target as Element).closest<HTMLElement>('[data-bk]')
      if (!card) return
      const book = books[Number(card.dataset.bk)]
      if (!book) return
      const params = book.path.startsWith('http')
        ? new URLSearchParams({ remote: book.path, name: `${book.title}.${book.format}` })
        : new URLSearchParams({ path: book.path })
      const src = await openSourceFromQuery(params)
      if (src) await openDocument(src)
      else showToast('请通过「打开」重新选择本地文件')
    })
  }

  const scheduleShelfUpsert = (
    source: ReaderFileSource,
    format: ReaderFormat,
    fraction: number,
    immediate = false,
    preserveExistingFraction = false,
  ) => {
    const shelfFmt = resolveShelfFormat(format, source.ext)
    if (!shelfFmt) return
    const bookKey = source.path || source.remoteUrl || source.name
    const title = source.name.replace(/\.[^.]+$/, '') || source.name
    const write = async () => {
      if (currentFile !== source) return
      let frac = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0))
      if (preserveExistingFraction && frac === 0) {
        const shelf = await mdrBridge.db.books.list().catch(() => [])
        const existing = shelf.find((b) => b.path === bookKey)
        if (existing?.fraction && existing.fraction > 0) frac = existing.fraction
      }
      if (currentFile !== source) return
      await mdrBridge.db.books.upsert({
        path: bookKey,
        title,
        author: '',
        format: shelfFmt,
        fraction: frac,
        lastRead: Date.now(),
      })
    }
    clearTimeout(shelfUpsertTimer)
    if (immediate) void write()
    else shelfUpsertTimer = window.setTimeout(() => void write(), 500)
  }

  // ── Core Open Document Pipeline ──────────────────────────────────────────
  const openDocument = async (
    source: ReaderFileSource,
    restoreLoc?: ReaderLocation,
    isReload = false,
    extraFiles?: ReaderFileSource[],
  ) => {
    closeCurrent()
    delete app.dataset.view
    currentFile = source
    currentExtraFiles = extraFiles ?? []
    titleEl.textContent = source.name

    try {
      const siblingPromise: Promise<DirEntry[]> = (() => {
        if (!source.path) return Promise.resolve([])
        const sepIdx = Math.max(source.path.lastIndexOf('\\'), source.path.lastIndexOf('/'))
        if (sepIdx <= 0) return Promise.resolve([])
        return mdrBridge.fs
          .listDir(source.path.slice(0, sepIdx))
          .then((list) => {
            if (currentFile === source) {
              siblingFiles = list
              renderLeftDrawer()
            }
            return list
          })
          .catch(() => [])
      })()

      const head = await source.readRange(0, Math.min(64, source.size || 64)).catch(() => new Uint8Array(0))
      const format = detectFormat(source.name, head)
      currentFormat = format
      app.dataset.format = format
      remoteBar.hidden = !source.remoteUrl

      const docHash = await computeDocHash(source)
      const ctx: FormatContext = {
        container: stage,
        toolbarSlot: fmtSlot,
        file: source,
        format,
        docHash,
        settings,
        typography,
        setToc: (items) => {
          currentToc = items
          if (items.length > 0) leftTab = 'toc'
          renderLeftDrawer()
        },
        setStatus: () => {
          // Footer removed intentionally to keep the reader surface distraction-free
        },
        onLocation: (loc) => {
          companion.syncScrollFraction(loc.fraction || 0)
          scheduleShelfUpsert(source, format, loc.fraction || 0, false)
        },
        openSubFile: async (name, data) => {
          await openDocument(new MemoryFileSource(name, data))
        },
        openExternalUrl: (url) => {
          void mdrBridge.browser.openUrl(url)
        },
        pinElement: (title, node) => citationPin.pinElement(title, node),
        sendToLab: (mod, input) => {
          void mdrBridge.browser.openUrl(`mdr://lab?module=${encodeURIComponent(mod)}&input=${encodeURIComponent(input)}`)
        },
        showToast,
        extraFiles: currentExtraFiles.length > 1 ? currentExtraFiles : undefined,
        getSiblingFiles: () => siblingPromise,
        readSiblingFile: (path) => openSourceFromQuery(new URLSearchParams({ path })),
        onTitleChange: (name) => {
          titleEl.textContent = name
        },
      }

      const viewer = await dispatchFormat(ctx)
      currentViewer = viewer
      if (restoreLoc) await viewer.restoreLocation?.(restoreLoc)
      scheduleShelfUpsert(source, format, viewer.getLocation?.().fraction ?? 0, true, !restoreLoc)

      const getRoot = () => viewer.getTextRoot?.() ?? stage
      const getCurrentLabel = () => {
        const root = getRoot()
        const el = root instanceof Document ? root.body : root
        if (!el) return ''
        const stageTop = stage.getBoundingClientRect().top + 48
        let best = ''
        el.querySelectorAll<HTMLElement>('h1, h2, h3, h4').forEach((h) => {
          if (h.getBoundingClientRect().top <= stageTop) {
            const t = h.textContent?.trim()
            if (t) best = t
          }
        })
        return best
      }
      citationPin.attach(getRoot)
      await annotations.setDocument({
        docHash,
        docUrl: source.remoteUrl || source.path || `mdr://reader?name=${encodeURIComponent(source.name)}`,
        docTitle: source.name,
        format,
        getTextRoot: getRoot,
      })
      await companion.setDocument({
        docHash,
        title: source.name,
        isReload,
        getTextRoot: getRoot,
        getLocation: () =>
          viewer.getLocation?.() ?? {
            fraction: stage.scrollTop / Math.max(1, stage.scrollHeight - stage.clientHeight),
            scrollTop: stage.scrollTop,
          },
        restoreLocation: async (loc) => {
          if (viewer.restoreLocation) {
            await viewer.restoreLocation(loc)
          } else if (loc.scrollTop != null) {
            stage.scrollTop = loc.scrollTop
          } else if (loc.fraction != null) {
            stage.scrollTop = loc.fraction * Math.max(0, stage.scrollHeight - stage.clientHeight)
          }
        },
        getCurrentLabel,
      })

      // Same-directory sibling file tree + live file watcher
      if (source.path) {
        await siblingPromise
        const watched = await mdrBridge.fs.watchFile(source.path).catch(() => null)
        currentWatchId = watched?.watchId ?? null
      }
    } catch (err) {
      stage.innerHTML = `<div class="mdr-container"><div class="mdr-panel" style="border-color:var(--md-sys-color-error)"><strong>打开失败</strong><pre class="mdr-mono" style="margin-top:8px;white-space:pre-wrap">${esc(String(err))}</pre></div></div>`
    }
  }

  // Live reload preserving exact scroll / page / CFI
  mdrBridge.on<{ path?: string; watchId?: string }>('fileChanged', async (evt) => {
    if (!currentFile?.path) return
    if (evt.watchId && currentWatchId && evt.watchId !== currentWatchId) return
    if (evt.path && evt.path.toLowerCase() !== currentFile.path.toLowerCase()) return
    const loc = currentViewer?.getLocation?.()
    const refreshed = await openSourceFromQuery(new URLSearchParams({ path: currentFile.path, name: currentFile.name }))
    if (refreshed) {
      await openDocument(refreshed, loc, true)
      showToast('文件已更新')
    }
  })

  // ── Topbar & Global Drag-Drop Wiring ─────────────────────────────────────
  const triggerFileOpen = async () => {
    if (mdrBridge.isNative()) {
      const picked = await mdrBridge.fs.openFileDialog()
      if (picked && isWebArchive(picked)) {
        window.location.assign(`mdr://reader/?path=${encodeURIComponent(picked)}`)
        return
      }
      if (picked) {
        const src = await openSourceFromQuery(new URLSearchParams({ path: picked }))
        if (src) await openDocument(src)
        return
      }
    }
    filePicker.value = ''
    filePicker.click()
  }

  filePicker.addEventListener('change', () => {
    const files = Array.from(filePicker.files ?? [])
    if (files.length === 0) return
    const sources = files.map((f) => new BlobFileSource(f, f.name))
    void openDocument(sources[0], undefined, false, sources.length > 1 ? sources : undefined)
  })

  app.querySelector('#btn-home')!.addEventListener('click', () => void mdrBridge.browser.openUrl('mdr://home'))
  app.querySelector('#btn-shelf')!.addEventListener('click', () => void showShelf())
  app.querySelector('#btn-open')!.addEventListener('click', () => void triggerFileOpen())
  app.querySelector('#btn-left')!.addEventListener('click', () => {
    leftDrawer.hidden = !leftDrawer.hidden
    if (!leftDrawer.hidden) renderLeftDrawer()
  })
  app.querySelector('#btn-right')!.addEventListener('click', () => {
    if (rightDrawer.hidden) companion.openTab('annotations')
    else rightDrawer.hidden = true
  })
  app.querySelector('#btn-tts')!.addEventListener('click', () => {
    ttsRuler.toggleTts(() => currentViewer?.getTextRoot?.() ?? stage)
  })
  app.querySelector('#btn-ruler')!.addEventListener('click', (e) => {
    const active = ttsRuler.toggleRuler()
    ;(e.currentTarget as HTMLElement).classList.toggle('active', active)
  })
  btnTypo.addEventListener('click', (e) => {
    e.stopPropagation()
    typoPop.hidden = !typoPop.hidden
    if (!typoPop.hidden) {
      ensureTypoPopoverMounted()
      updateTypoPopover()
    }
  })
  document.addEventListener('click', (e) => {
    if (typoPop.hidden) return
    const path = e.composedPath()
    if (!path.includes(typoPop) && !path.includes(btnTypo) && !typoPop.contains(e.target as Node)) {
      typoPop.hidden = true
    }
  })

  // Online "Preview Before Save" actions
  app.querySelector('#btn-save-shelf')!.addEventListener('click', async () => {
    if (!currentFile?.remoteUrl) return
    const fmt: BookShelfEntry['format'] =
      currentFormat === 'comic'
        ? 'cbz'
        : currentFormat === 'epub' || currentFormat === 'mobi' || currentFormat === 'pdf' || currentFormat === 'txt'
          ? currentFormat
          : 'md'
    await mdrBridge.db.books.upsert({
      path: currentFile.remoteUrl,
      title: currentFile.name.replace(/\.[^.]+$/, ''),
      author: '',
      format: fmt,
      fraction: currentViewer?.getLocation?.().fraction ?? 0,
      lastRead: Date.now(),
    })
    void mdrBridge.raw('fs.saveToShelf', { url: currentFile.remoteUrl, name: currentFile.name }).catch(() => {})
    showToast('已收入本地书架')
  })
  app.querySelector('#btn-download')!.addEventListener('click', async () => {
    if (!currentFile) return
    const { url, revoke } = await currentFile.getObjectUrl()
    const a = document.createElement('a')
    a.href = url
    a.download = currentFile.name
    a.click()
    window.setTimeout(revoke, 2000)
  })

  // Window-wide Drag & Drop
  window.addEventListener('dragover', (e) => {
    e.preventDefault()
    stage.querySelector('#shelf-drop')?.classList.add('dragover')
  })
  window.addEventListener('dragleave', () => {
    stage.querySelector('#shelf-drop')?.classList.remove('dragover')
  })
  window.addEventListener('drop', (e) => {
    stage.querySelector('#shelf-drop')?.classList.remove('dragover')
    const files = Array.from(e.dataTransfer?.files ?? [])
    // Not handled here, so the browser opens the dropped file itself.
    if (files[0] && isWebArchive(files[0].name)) return
    e.preventDefault()
    if (files.length === 0) return
    const sources = files.map((f) => new BlobFileSource(f, f.name))
    void openDocument(sources[0], undefined, false, sources.length > 1 ? sources : undefined)
  })

  mdrBridge.on<MdrSettingsSnapshot>('settings:changed', (next) => {
    settings = next
    typography.theme = next.theme.mode
    typography.fontEn = next.fonts.readingEn
    typography.fontZh = next.fonts.readingZh
    typography.fontMono = next.fonts.mono
    typography.ligatures = next.fonts.ligatures
    typography.fontSize = next.fonts.readingSize || typography.fontSize
    currentViewer?.applyTypography?.(typography)
    updateTypoPopover()
    void shelfHitokoto?.update(next)
  })

  // Boot from URL query (`?token=...`, `?path=...`, `?remote=...`) or show Bookshelf
  const initialSource = await openSourceFromQuery(new URLSearchParams(window.location.search))
  if (initialSource) {
    await openDocument(initialSource)
  } else {
    await showShelf()
  }
}

void main()
