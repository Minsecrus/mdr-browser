import {
  iconSvg,
  mdrBridge,
  showToast,
  type AnnotationRecord,
  type ClippingRecord,
  type GlossaryRecord,
  type PendingSelectionTranslate,
} from '@shared/index'
import {
  GLOSSARY_PRESETS,
  GLOSSARY_SCOPE_PREF_KEY,
  deleteGlossaryEntry,
  filterGlossaryByScope,
  getAvailableGlossaryDomains,
  getGlossaryDomainLabel,
  glossaryEntriesToMap,
  loadGlossaryEntries,
  loadPresetGlossaryDomain,
  normalizeGlossaryDomain,
  saveGlossaryEntry,
  type GlossaryScope,
} from '@shared/glossary'
import { dispatchPageAction, downloadTextFile, esc } from './helpers'
import { shareToMatrix } from '@shared/matrix-actions'
import {
  isBilingualPageActive,
  markBilingualPageActive,
  onBilingualPageStateChange,
  stopBilingualPageRunner,
} from './bilingual-runner'
import { sidepanelPageState } from './page-state'

export interface PanelCtx {
  body: HTMLElement
  headerActions: HTMLElement
  L: (zh: string, en: string) => string
  onCleanup: (fn: () => void) => void
  isDisposed?: () => boolean
  acceptSelectionSeq?: (seq?: number) => boolean
  registerSelectionHandler?: (fn: (payload: PendingSelectionTranslate) => void) => () => void
  takePendingSelection?: () => PendingSelectionTranslate | null
}

const COLOR_MAP: Record<string, string> = {
  yellow: '#f9ab00',
  green: '#188038',
  blue: '#1a73e8',
  pink: '#d01884',
  purple: '#8e24aa',
}

// ── 1. Annotations & Clippings ──────────────────────────────────────────────

function canShareExcerpt(link: string): boolean {
  try {
    const url = new URL(link)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  } catch {
    return false
  }
}

export async function renderAnnotationsPanel(ctx: PanelCtx) {
  const { body, headerActions, L } = ctx
  const ANN_FILTER_KEY = 'mdr.sidepanel.annotationsFilter'
  let filterKind: 'all' | 'annotations' | 'clippings' = 'all'
  let filterColor = ''
  let search = ''
  try {
    const raw = window.localStorage.getItem(ANN_FILTER_KEY)
    const parsed = raw ? (JSON.parse(raw) as { kind?: string; color?: string; search?: string } | null) : null
    if (parsed && typeof parsed === 'object') {
      if (parsed.kind === 'all' || parsed.kind === 'annotations' || parsed.kind === 'clippings') {
        filterKind = parsed.kind
      }
      if (typeof parsed.color === 'string' && (!parsed.color || parsed.color in COLOR_MAP)) {
        filterColor = parsed.color
      }
      if (typeof parsed.search === 'string') {
        search = parsed.search
      }
    }
  } catch {
    // Ignore storage failures
  }
  const persistFilter = () => {
    try {
      window.localStorage.setItem(ANN_FILTER_KEY, JSON.stringify({ kind: filterKind, color: filterColor, search }))
    } catch {
      // Ignore storage failures
    }
  }

  headerActions.innerHTML = `
    <button class="mdr-icon-btn" id="sp-exp-md" style="width:28px;height:28px" title="${L('导出 Markdown', 'Export Markdown')}" aria-label="${L('导出 Markdown', 'Export Markdown')}">${iconSvg('download', 15)}</button>
    <button class="mdr-icon-btn" id="sp-exp-bib" style="width:28px;height:28px" title="${L('导出引用', 'Export BibTeX')}" aria-label="${L('导出引用', 'Export BibTeX')}">${iconSvg('book', 15)}</button>
  `

  let annotations: AnnotationRecord[] = []
  let clippings: ClippingRecord[] = []

  const reload = async () => {
    const [a, c] = await Promise.all([mdrBridge.db.annotations.list(), mdrBridge.db.clippings.list()])
    annotations = a
    clippings = c
    draw()
  }

  const buildBibTex = (): string => {
    const entries: string[] = []
    let idx = 1
    for (const c of clippings) {
      const year = new Date(c.createdAt || Date.now()).getFullYear()
      const key = `mdr_clip_${year}_${idx++}`
      entries.push(
        `@misc{${key},\n  title = {${c.title.replace(/[{}]/g, '')}},\n  howpublished = {\\url{${c.textFragmentUrl || c.url}}},\n  year = {${year}},\n  note = {${(c.note || c.excerpt.slice(0, 80)).replace(/[{}]/g, '')}}\n}`,
      )
    }
    for (const a of annotations) {
      const year = new Date(a.createdAt || Date.now()).getFullYear()
      const key = `mdr_note_${year}_${idx++}`
      entries.push(
        `@misc{${key},\n  title = {${a.docTitle.replace(/[{}]/g, '')}},\n  howpublished = {\\url{${a.docUrl}}},\n  year = {${year}},\n  note = {${(a.note || a.quote.slice(0, 80)).replace(/[{}]/g, '')}}\n}`,
      )
    }
    return entries.join('\n\n')
  }

  headerActions.querySelector('#sp-exp-md')!.addEventListener('click', async () => {
    const annMd = await mdrBridge.db.annotations.exportMarkdown()
    const clipMd = clippings
      .map((c) => `> ${c.excerpt}\n\n${c.note ? `${c.note}\n\n` : ''}[${c.title}](${c.textFragmentUrl || c.url})`)
      .join('\n\n---\n\n')
    const out = [annMd, clipMd].filter(Boolean).join('\n\n---\n\n')
    if (!out) {
      showToast(L('暂无可导出内容', 'Nothing to export'))
      return
    }
    void mdrBridge.fs.copyText(out)
    downloadTextFile('mdr-annotations.md', out, 'text/markdown;charset=utf-8')
    showToast(L('已导出并复制 Markdown', 'Exported Markdown'))
  })

  headerActions.querySelector('#sp-exp-bib')!.addEventListener('click', () => {
    const bib = buildBibTex()
    if (!bib) {
      showToast(L('暂无可导出条目', 'Nothing to export'))
      return
    }
    void mdrBridge.fs.copyText(bib)
    downloadTextFile('mdr-citations.bib', bib)
    showToast(L('已导出并复制 BibTeX', 'Exported BibTeX'))
  })

  body.innerHTML = `
    <input class="sp-input" id="ann-search" placeholder="${L('搜索高亮、笔记或来源…', 'Filter highlights & clippings…')}" value="${esc(search)}" />
    <div class="sp-row">
      <div class="mdr-segmented" id="ann-kind">
        <button data-k="all" class="active">${L('全部', 'All')}</button>
        <button data-k="annotations">${L('批注', 'Notes')}</button>
        <button data-k="clippings">${L('剪报', 'Clips')}</button>
      </div>
      <div class="mdr-row" style="gap:4px" id="ann-colors">
        ${Object.entries(COLOR_MAP)
          .map(
            ([name, hex]) =>
              `<button type="button" class="sp-swatch" data-c="${name}" title="${name}" style="width:15px;height:15px;border-radius:50%;background:${hex};outline:none;outline-offset:1px"></button>`,
          )
          .join('')}
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px" id="ann-list"></div>
  `

  const searchEl = body.querySelector<HTMLInputElement>('#ann-search')!
  const kindEl = body.querySelector<HTMLElement>('#ann-kind')!
  const colorsEl = body.querySelector<HTMLElement>('#ann-colors')!
  const listEl = body.querySelector<HTMLElement>('#ann-list')!
  const shareLabel = L('将摘录和链接分享到 Matrix', 'Share excerpt and link to Matrix')
  let visibleItems: { quote: string; jumpUrl: string }[] = []

  const draw = () => {
    const q = search.trim().toLowerCase()
    type UnifiedItem = {
      id: string
      kind: 'annotation' | 'clipping'
      quote: string
      note: string
      title: string
      jumpUrl: string
      color: string
      createdAt: number
    }

    const items: UnifiedItem[] = []
    if (filterKind !== 'clippings') {
      for (const a of annotations) {
        if (filterColor && a.color !== filterColor) continue
        items.push({
          id: a.id,
          kind: 'annotation',
          quote: a.quote,
          note: a.note,
          title: a.docTitle || a.docUrl,
          jumpUrl: a.anchor?.startsWith('#:~:text=') ? `${a.docUrl}${a.anchor}` : a.docUrl,
          color: COLOR_MAP[a.color] || COLOR_MAP.blue,
          createdAt: a.createdAt,
        })
      }
    }
    if (filterKind !== 'annotations' && !filterColor) {
      for (const c of clippings) {
        items.push({
          id: c.id,
          kind: 'clipping',
          quote: c.excerpt,
          note: c.note || '',
          title: c.title || c.url,
          jumpUrl: c.textFragmentUrl || c.url,
          color: 'var(--md-sys-color-primary)',
          createdAt: c.createdAt,
        })
      }
    }

    const filtered = items
      .filter(
        (it) =>
          !q ||
          it.quote.toLowerCase().includes(q) ||
          it.note.toLowerCase().includes(q) ||
          it.title.toLowerCase().includes(q),
      )
      .sort((a, b) => b.createdAt - a.createdAt)

    kindEl.querySelectorAll<HTMLButtonElement>('[data-k]').forEach((b) => {
      b.classList.toggle('active', b.dataset.k === filterKind)
    })
    colorsEl.querySelectorAll<HTMLButtonElement>('[data-c]').forEach((b) => {
      b.style.outline = filterColor === b.dataset.c ? '2px solid var(--md-sys-color-on-surface)' : 'none'
    })

    visibleItems = filtered
    listEl.innerHTML = filtered.length
      ? filtered
          .map(
            (it, index) => `
              <article class="sp-note-item" style="border-left-color:${it.color}">
                <div class="sp-note-quote">${esc(it.quote)}</div>
                ${it.note ? `<div class="sp-note-text">${esc(it.note)}</div>` : ''}
                <div class="sp-note-foot">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.title)}</span>
                  <div class="mdr-row" style="gap:4px;flex:none">
                    ${canShareExcerpt(it.jumpUrl)
                      ? `<button type="button" class="sp-chip" style="height:22px;padding:0 6px" data-share-excerpt="${index}" title="${shareLabel}" aria-label="${shareLabel}">${iconSvg('send', 13)}</button>`
                      : ''}
                    <button type="button" class="sp-chip" style="height:22px;padding:0 8px;font-size:11px" data-jump="${esc(it.jumpUrl)}">${L('跳转', 'Jump')}</button>
                    <button type="button" class="sp-chip" style="height:22px;padding:0 7px;font-size:11px" data-del-kind="${it.kind}" data-del-id="${esc(it.id)}">×</button>
                  </div>
                </div>
              </article>
            `,
          )
          .join('')
      : `<div class="sp-empty">${L('暂无批注', 'No notes')}</div>`
  }

  searchEl.addEventListener('input', () => {
    search = searchEl.value
    persistFilter()
    draw()
  })

  kindEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-k]')
    if (!btn) return
    filterKind = btn.dataset.k as typeof filterKind
    persistFilter()
    draw()
  })

  colorsEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-c]')
    if (!btn) return
    filterColor = filterColor === btn.dataset.c ? '' : btn.dataset.c!
    persistFilter()
    draw()
  })

  listEl.addEventListener('click', async (e) => {
    const share = (e.target as Element).closest<HTMLButtonElement>('[data-share-excerpt]')
    if (share) {
      const item = visibleItems[Number(share.dataset.shareExcerpt)]
      // Send only the quoted source and its anchor. Keep private notes in the library.
      if (item && canShareExcerpt(item.jumpUrl)) {
        await shareToMatrix([item.quote.trim(), item.jumpUrl].filter(Boolean).join('\n\n'))
      }
      return
    }
    const jump = (e.target as Element).closest<HTMLButtonElement>('[data-jump]')
    if (jump?.dataset.jump) {
      void mdrBridge.browser.openUrl(jump.dataset.jump)
      return
    }
    const del = (e.target as Element).closest<HTMLButtonElement>('[data-del-id]')
    if (del) {
      if (del.dataset.delKind === 'annotation') await mdrBridge.db.annotations.remove(del.dataset.delId!)
      else await mdrBridge.db.clippings.remove(del.dataset.delId!)
      await reload()
    }
  })

  await reload()
}

// ── 2. Bilingual Translate ──────────────────────────────────────────────────

export async function renderTranslatePanel(ctx: PanelCtx) {
  const { body, headerActions, L, onCleanup } = ctx
  headerActions.innerHTML = ''

  let disposed = false
  let translateSeq = 0
  let unsubSelection: (() => void) | null = null
  let unsubBilingual: (() => void) | null = null
  let unsubPageState: (() => void) | null = null
  let unsubGlossary: (() => void) | null = null

  onCleanup(() => {
    disposed = true
    translateSeq++
    unsubSelection?.()
    unsubBilingual?.()
    unsubPageState?.()
    unsubGlossary?.()
  })

  let pageBilingual = sidepanelPageState.getSnapshot().translateBilingual || isBilingualPageActive()
  const [savedLang, savedScope, loadedGlossary] = await Promise.all([
    mdrBridge.db.preferences.get<string>('mdr.translate.targetLang', 'zh-CN'),
    mdrBridge.db.preferences.get<GlossaryScope>(GLOSSARY_SCOPE_PREF_KEY, 'all'),
    loadGlossaryEntries(),
  ])
  if (disposed || ctx.isDisposed?.()) return

  const TR_DRAFT_KEY = 'mdr.translate.draft'
  const TR_GLOSS_OPEN_KEY = 'mdr.translate.glossaryOpen'
  const readDraft = (): { src: string; dst: string } => {
    try {
      const raw = window.sessionStorage.getItem(TR_DRAFT_KEY)
      const parsed = raw ? (JSON.parse(raw) as { src?: string; dst?: string } | null) : null
      return {
        src: typeof parsed?.src === 'string' ? parsed.src : '',
        dst: typeof parsed?.dst === 'string' ? parsed.dst : '',
      }
    } catch {
      return { src: '', dst: '' }
    }
  }
  const saveDraft = (src: string, dst: string) => {
    try {
      window.sessionStorage.setItem(TR_DRAFT_KEY, JSON.stringify({ src, dst }))
    } catch {
      // Ignore storage failures
    }
  }
  const readGlossaryOpen = (): boolean => {
    try {
      return window.localStorage.getItem(TR_GLOSS_OPEN_KEY) === '1'
    } catch {
      return false
    }
  }

  let targetLang = savedLang || 'zh-CN'
  let glossaryScope: GlossaryScope = savedScope || 'all'
  let allGlossary: GlossaryRecord[] = loadedGlossary
  const savedDraft = readDraft()
  let sourceText = savedDraft.src
  let translatedText = savedDraft.dst
  let translating = false

  const getActiveGlossaryEntries = () => filterGlossaryByScope(allGlossary, glossaryScope)
  const getActiveGlossaryMap = () => glossaryEntriesToMap(getActiveGlossaryEntries())

  const unconfiguredNotice = () =>
    L('[未配置 AI 翻译 — 请在 mdr://ai 设置]', '[AI translator unavailable — configure in mdr://ai]')

  body.innerHTML = `
    <section class="sp-card">
      <div class="sp-row">
        <span>${L('整页双语对照', 'Bilingual Page')}</span>
        <input type="checkbox" class="mdr-switch" id="tr-page-toggle" ${pageBilingual ? 'checked' : ''} />
      </div>
      <div class="sp-row">
        <span class="sp-label">${L('目标语言', 'Target')}</span>
        <select class="mdr-select" id="tr-lang" style="height:28px;font-size:12px">
          <option value="zh-CN" ${targetLang === 'zh-CN' ? 'selected' : ''}>简体中文</option>
          <option value="en" ${targetLang === 'en' ? 'selected' : ''}>English</option>
          <option value="ja" ${targetLang === 'ja' ? 'selected' : ''}>日本語</option>
          <option value="de" ${targetLang === 'de' ? 'selected' : ''}>Deutsch</option>
          <option value="fr" ${targetLang === 'fr' ? 'selected' : ''}>Français</option>
        </select>
      </div>
    </section>

    <section class="sp-card">
      <div class="sp-row">
        <span class="sp-label">${L('划词翻译', 'Selection')}</span>
        <button class="mdr-btn mdr-btn-text mdr-btn-sm sp-action-btn" id="tr-run">${L('翻译', 'Translate')}</button>
      </div>
      <textarea class="sp-textarea" id="tr-src" placeholder="${L('粘贴文本或在页面划词…', 'Paste text or select on page…')}"></textarea>
      <div id="tr-result-slot"></div>
    </section>

    <details class="sp-card" id="tr-gloss-details" ${readGlossaryOpen() ? 'open' : ''}>
      <summary class="sp-label" id="tr-gloss-title" style="cursor:pointer;user-select:none">${L('术语表', 'Glossary')}</summary>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
        <select class="mdr-select" id="tr-gloss-scope" style="height:28px;font-size:12px" aria-label="${L('选择词库', 'Select glossary')}"></select>
        <form class="mdr-row" id="tr-gloss-form" style="gap:5px">
          <input class="sp-input" id="tr-term" placeholder="${L('术语', 'Term')}" style="flex:1" />
          <input class="sp-input" id="tr-def" placeholder="${L('译法', 'Translation')}" style="flex:1" />
          <button type="submit" class="mdr-icon-btn" style="width:30px;height:30px;color:var(--md-sys-color-primary)" title="${L('添加', 'Add')}" aria-label="${L('添加', 'Add')}">${iconSvg('plus', 18)}</button>
        </form>
        <div style="display:flex;flex-direction:column" id="tr-gloss-list"></div>
      </div>
    </details>
  `

  const srcEl = body.querySelector<HTMLTextAreaElement>('#tr-src')!
  const runBtn = body.querySelector<HTMLButtonElement>('#tr-run')!
  const resultSlot = body.querySelector<HTMLElement>('#tr-result-slot')!
  const glossTitle = body.querySelector<HTMLElement>('#tr-gloss-title')!
  const glossDetails = body.querySelector<HTMLDetailsElement>('#tr-gloss-details')!
  glossDetails.addEventListener('toggle', () => {
    try {
      window.localStorage.setItem(TR_GLOSS_OPEN_KEY, glossDetails.open ? '1' : '0')
    } catch {
      // Ignore storage failures
    }
  })
  const glossScopeEl = body.querySelector<HTMLSelectElement>('#tr-gloss-scope')!
  const glossList = body.querySelector<HTMLElement>('#tr-gloss-list')!
  const termInput = body.querySelector<HTMLInputElement>('#tr-term')!
  const defInput = body.querySelector<HTMLInputElement>('#tr-def')!

  const renderResult = () => {
    if (document.activeElement !== srcEl && srcEl.value !== sourceText) {
      srcEl.value = sourceText
    }
    runBtn.disabled = translating
    runBtn.textContent = translating ? '…' : L('翻译', 'Translate')
    if (translating && !translatedText) {
      resultSlot.innerHTML = `<div class="sp-translate-status">${L('正在翻译…', 'Translating…')}</div>`
      return
    }
    resultSlot.innerHTML = translatedText
      ? `
        <div style="padding:4px 0 4px 10px;border-left:2px solid var(--md-sys-color-primary);font-size:12.5px;line-height:1.5;white-space:pre-wrap">${esc(translatedText)}</div>
        <div class="mdr-row" style="justify-content:flex-end">
          <button class="mdr-icon-btn" id="tr-copy" style="width:28px;height:28px" title="${L('复制译文', 'Copy translation')}" aria-label="${L('复制', 'Copy')}">${iconSvg('copy', 15)}</button>
        </div>
      `
      : ''
    resultSlot.querySelector('#tr-copy')?.addEventListener('click', () => {
      void mdrBridge.fs.copyText(translatedText)
      showToast(L('已复制', 'Copied'))
    })
  }

  const renderGlossary = () => {
    const domains = getAvailableGlossaryDomains(allGlossary)
    const domainIds = new Set(domains.map((d) => d.id))
    if (glossaryScope !== 'all' && glossaryScope !== 'none' && !domainIds.has(normalizeGlossaryDomain(glossaryScope))) {
      glossaryScope = 'all'
    }

    glossScopeEl.innerHTML = [
      `<option value="all" ${glossaryScope === 'all' ? 'selected' : ''}>${L('全部词库', 'All Packs')}</option>`,
      ...domains.map(
        (d) =>
          `<option value="${esc(d.id)}" ${glossaryScope === d.id ? 'selected' : ''}>${esc(L(d.labelZh, d.labelEn))}</option>`,
      ),
      `<option value="none" ${glossaryScope === 'none' ? 'selected' : ''}>${L('停用词库', 'Off')}</option>`,
    ].join('')

    const activeEntries = getActiveGlossaryEntries()
    glossTitle.textContent = L('术语表', 'Glossary')

    if (glossaryScope === 'none') {
      glossList.innerHTML = `<div class="sp-gloss-hint">${L('已停用', 'Off')}</div>`
      return
    }

    if (activeEntries.length === 0) {
      const normalizedScope = normalizeGlossaryDomain(glossaryScope)
      const hasPreset = glossaryScope !== 'all' && Boolean(GLOSSARY_PRESETS[normalizedScope]?.length)
      glossList.innerHTML = hasPreset
        ? `
          <div class="sp-row sp-gloss-hint" style="justify-content:space-between">
            <span>${L('暂无词条', 'Empty')}</span>
            <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm sp-action-btn" id="tr-load-preset">${L('载入预设', 'Load preset')}</button>
          </div>
        `
        : `<div class="sp-gloss-hint">${L('暂无词条', 'Empty')}</div>`
      return
    }

    const showDomainBadge = glossaryScope === 'all'
    glossList.innerHTML = activeEntries
      .map(
        (item) => `
          <div class="sp-row" style="padding:5px 2px;border-bottom:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 28%,transparent)">
            <span class="sp-gloss-item">
              <strong>${esc(item.term)}</strong> → ${esc(item.translation)}
              ${showDomainBadge ? `<span class="sp-domain-tag">${esc(getGlossaryDomainLabel(item.domain, L, true))}</span>` : ''}
            </span>
            <button type="button" class="mdr-icon-btn" style="width:22px;height:22px;flex:none" data-rm-term="${esc(item.term)}">×</button>
          </div>
        `,
      )
      .join('')
  }

  const runTranslate = async () => {
    const t = sourceText.trim()
    if (!t) return
    const myReq = ++translateSeq
    translating = true
    translatedText = ''
    renderResult()
    try {
      const res = await mdrBridge.ai.translate({
        text: t,
        targetLang,
        glossary: getActiveGlossaryMap(),
      })
      if (disposed || myReq !== translateSeq) return
      translatedText = res?.translated || ''
    } catch (err) {
      if (disposed || myReq !== translateSeq) return
      const msg = err instanceof Error ? err.message : ''
      translatedText = msg && !/unavailable|no enabled|not configured/i.test(msg)
        ? `[${L('翻译失败', 'Error')}] ${msg}`
        : unconfiguredNotice()
      showToast(L('未配置 AI 翻译 — 请在 mdr://ai 设置', 'AI translator unavailable — configure in mdr://ai'))
    } finally {
      if (!disposed && myReq === translateSeq) {
        translating = false
        saveDraft(sourceText, translatedText)
        renderResult()
      }
    }
  }

  const applyIncomingSelection = (payload: PendingSelectionTranslate) => {
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!text || disposed) return
    sourceText = text
    srcEl.value = text
    translatedText = ''
    saveDraft(sourceText, '')
    renderResult()
    void runTranslate()
  }

  unsubSelection = ctx.registerSelectionHandler
    ? ctx.registerSelectionHandler(applyIncomingSelection)
    : mdrBridge.on<PendingSelectionTranslate>('selection:text', applyIncomingSelection)

  const pageToggleEl = body.querySelector<HTMLInputElement>('#tr-page-toggle')!
  unsubBilingual = onBilingualPageStateChange((nextActive) => {
    pageBilingual = nextActive
    pageToggleEl.checked = nextActive
  })
  unsubPageState = sidepanelPageState.subscribe((snap) => {
    if (disposed) return
    if (snap.synced) {
      markBilingualPageActive(snap.translateBilingual)
    }
    pageBilingual = snap.translateBilingual
    pageToggleEl.checked = snap.translateBilingual
  })
  void sidepanelPageState.syncNow()

  unsubGlossary = mdrBridge.on('glossary:changed', () => {
    void loadGlossaryEntries().then((next) => {
      if (disposed) return
      allGlossary = next
      renderGlossary()
    })
  })

  pageToggleEl.addEventListener('change', (e) => {
    const nextEnabled = (e.target as HTMLInputElement).checked
    pageBilingual = nextEnabled
    if (nextEnabled) {
      markBilingualPageActive(true)
    } else {
      stopBilingualPageRunner()
    }
    void sidepanelPageState.setOverlay('translateBilingual', 'translateBilingual', nextEnabled, {
      targetLang,
      glossary: getActiveGlossaryMap(),
    })
  })

  body.querySelector<HTMLSelectElement>('#tr-lang')!.addEventListener('change', (e) => {
    targetLang = (e.target as HTMLSelectElement).value
    void mdrBridge.db.preferences.set('mdr.translate.targetLang', targetLang)
    if (pageBilingual) {
      void dispatchPageAction('translateBilingual', {
        enabled: true,
        targetLang,
        glossary: getActiveGlossaryMap(),
      })
    }
  })

  glossScopeEl.addEventListener('change', () => {
    glossaryScope = glossScopeEl.value
    void mdrBridge.db.preferences.set(GLOSSARY_SCOPE_PREF_KEY, glossaryScope)
    renderGlossary()
    if (pageBilingual) {
      void dispatchPageAction('translateBilingual', {
        enabled: true,
        targetLang,
        glossary: getActiveGlossaryMap(),
      })
    }
  })

  srcEl.addEventListener('input', () => {
    sourceText = srcEl.value
    saveDraft(sourceText, translatedText)
  })
  srcEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      void runTranslate()
    }
  })
  runBtn.addEventListener('click', () => void runTranslate())

  body.querySelector('#tr-gloss-form')!.addEventListener('submit', async (e) => {
    e.preventDefault()
    const term = termInput.value.trim()
    const def = defInput.value.trim()
    if (!term || !def) return
    const targetDomain =
      glossaryScope === 'all' || glossaryScope === 'none' ? 'general' : normalizeGlossaryDomain(glossaryScope)
    if (glossaryScope === 'none') {
      glossaryScope = 'general'
      void mdrBridge.db.preferences.set(GLOSSARY_SCOPE_PREF_KEY, glossaryScope)
    }
    termInput.value = ''
    defInput.value = ''
    await saveGlossaryEntry(term, def, targetDomain)
    allGlossary = await loadGlossaryEntries()
    if (disposed) return
    renderGlossary()
    termInput.focus()
  })

  glossList.addEventListener('click', async (e) => {
    if ((e.target as Element).closest('#tr-load-preset')) {
      const count = await loadPresetGlossaryDomain(glossaryScope)
      if (count > 0) {
        allGlossary = await loadGlossaryEntries()
        if (!disposed) {
          renderGlossary()
          showToast(L(`已载入 ${count} 条预设术语`, `Loaded ${count} preset terms`))
        }
      }
      return
    }
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-rm-term]')
    if (!btn?.dataset.rmTerm) return
    await deleteGlossaryEntry(btn.dataset.rmTerm)
    allGlossary = await loadGlossaryEntries()
    if (disposed) return
    renderGlossary()
  })

  renderResult()
  renderGlossary()

  // Drain any pending selection captured while the panel was opening/mounting.
  const pendingSel = ctx.takePendingSelection?.()
  if (pendingSel?.text) {
    applyIncomingSelection(pendingSel)
  } else {
    let nativeSupported = true
    const nativePending = await mdrBridge.ai.consumePendingSelection().catch(() => {
      nativeSupported = false
      return null
    })
    if (!disposed && nativePending?.text && ctx.acceptSelectionSeq?.(nativePending.seq) !== false) {
      applyIncomingSelection(nativePending)
    } else if (!disposed && !nativeSupported && !sourceText) {
      // Fallback for pre-rebuild binaries lacking ai.consumePendingSelection:
      // ask the active page agent to replay a selection sent within the last 10s.
      void dispatchPageAction('replayRecentSelection', { maxAgeMs: 10000 })
    }
  }
}

// ── 5. CS Lab Quick Companion ───────────────────────────────────────────────

const LAB_MODULES = [
  { id: 'bits', zh: 'IEEE-754', en: 'IEEE-754' },
  { id: 'dsa', zh: '算法', en: 'DSA' },
  { id: 'riscv', zh: 'RISC-V', en: 'RISC-V' },
  { id: 'os', zh: 'OS/页表', en: 'OS/VM' },
  { id: 'net', zh: 'TCP/网络', en: 'TCP/Net' },
  { id: 'compiler', zh: '编译', en: 'Compiler' },
  { id: 'db', zh: 'SQL/MVCC', en: 'SQL/MVCC' },
  { id: 'dist', zh: 'Raft', en: 'Raft' },
  { id: 'crypto', zh: '密码', en: 'Crypto' },
]

export function renderLabPanel(ctx: PanelCtx) {
  const { body, headerActions, L } = ctx
  const LAB_MOD_KEY = 'mdr.sidepanel.labModule'
  let activeModule = 'bits'
  try {
    const saved = window.localStorage.getItem(LAB_MOD_KEY)
    if (saved && LAB_MODULES.some((m) => m.id === saved)) activeModule = saved
  } catch {
    // Ignore storage failures
  }

  headerActions.innerHTML = `
    <button class="mdr-icon-btn" id="sp-lab-pop" style="width:28px;height:28px" title="${L('新窗口打开', 'Open in tab')}" aria-label="${L('新窗口打开', 'Open in tab')}">${iconSvg('external', 15)}</button>
  `
  headerActions.querySelector('#sp-lab-pop')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl(`mdr://lab/?module=${activeModule}`, { split: true })
  })

  const labSrc = (mod: string) =>
    mdrBridge.isNative() ? `mdr://lab/?compact=1&module=${mod}` : `/lab.html?compact=1&module=${mod}`

  body.classList.add('sp-body-flush')
  body.innerHTML = `
    <div class="sp-frame-wrap">
      <div class="sp-chip-grid" style="padding:8px 10px;border-bottom:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 45%,transparent)" id="sp-lab-chips">
        ${LAB_MODULES.map(
          (m) => `<button class="sp-chip ${m.id === activeModule ? 'active' : ''}" data-mod="${m.id}">${L(m.zh, m.en)}</button>`,
        ).join('')}
      </div>
      <iframe class="sp-iframe" id="sp-lab-frame" src="${labSrc(activeModule)}" title="CS Lab"></iframe>
    </div>
  `

  const frame = body.querySelector<HTMLIFrameElement>('#sp-lab-frame')!
  body.querySelector('#sp-lab-chips')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-mod]')
    if (!btn) return
    activeModule = btn.dataset.mod!
    try {
      window.localStorage.setItem(LAB_MOD_KEY, activeModule)
    } catch {
      // Ignore storage failures
    }
    body.querySelectorAll('#sp-lab-chips .sp-chip').forEach((c) => c.classList.toggle('active', c === btn))
    frame.src = labSrc(activeModule)
  })
}
