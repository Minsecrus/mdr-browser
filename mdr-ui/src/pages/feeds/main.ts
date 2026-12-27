import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  showToast,
  type FeedItem,
  type FeedRecord,
} from '@shared/index'
import {
  FEED_CATEGORIES,
  createStarterSeed,
  exportOpml,
  inferCategoryFromUrl,
  parseFeedXml,
  parseOpml,
  sanitizeFeedHtml,
  stableId,
  stripHtmlToText,
  type CachedFeedItem,
} from './parser'
import './feeds.css'

const CACHE_KEY = 'feeds.cache.v1'
const MAX_CACHED_ITEMS = 400

interface FeedsCacheV1 {
  seeded: boolean
  items: CachedFeedItem[]
  readOverrides: Record<string, boolean>
  updatedAt: number
}

type ManagedFeedRecord = FeedRecord & { autoTitle?: boolean }

type FilterMode =
  | { kind: 'all' }
  | { kind: 'unread' }
  | { kind: 'category'; category: string }
  | { kind: 'feed'; feedId: string }

const state: {
  feeds: ManagedFeedRecord[]
  items: CachedFeedItem[]
  readOverrides: Record<string, boolean>
  seeded: boolean
  filter: FilterMode
  search: string
  onlyUnreadInList: boolean
  selectedItemId: string | null
  refreshing: boolean
} = {
  feeds: [],
  items: [],
  readOverrides: {},
  seeded: false,
  filter: { kind: 'all' },
  search: '',
  onlyUnreadInList: false,
  selectedItemId: null,
  refreshing: false,
}

const ui = {
  sidebarScroll: null as HTMLElement | null,
  listScroll: null as HTMLElement | null,
  searchInput: null as HTMLInputElement | null,
  unreadChip: null as HTMLButtonElement | null,
  readerPane: null as HTMLElement | null,
  refreshBtn: null as HTMLButtonElement | null,
  modalBackdrop: null as HTMLElement | null,
  modalBox: null as HTMLElement | null,
}

function tr(zh: string, en: string): string {
  return getLocale() === 'zh' ? zh : en
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatRelTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return tr('刚刚', 'now')
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function formatFullDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString(getLocale() === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return new Date(ts).toISOString().slice(0, 16)
  }
}

async function persistCache(): Promise<void> {
  const trimmed = [...state.items]
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, MAX_CACHED_ITEMS)
  state.items = trimmed
  const payload: FeedsCacheV1 = {
    seeded: state.seeded,
    items: trimmed,
    readOverrides: state.readOverrides,
    updatedAt: Date.now(),
  }
  await mdrBridge.db.preferences.set(CACHE_KEY, payload)
}

function extractXmlResponse(res: unknown): string | null {
  if (typeof res === 'string' && res.trim()) return res
  if (res && typeof res === 'object') {
    const obj = res as Record<string, unknown>
    for (const key of ['xml', 'body', 'content', 'text', 'data']) {
      if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
        return obj[key] as string
      }
    }
  }
  return null
}

function hostFallbackForUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

async function fetchFeedXmlLive(url: string, feedId?: string): Promise<string | null> {
  try {
    const raw = await mdrBridge.raw<unknown>('rss.fetchFeed', feedId ? { url, feedId } : { url })
    const extracted = extractXmlResponse(raw)
    if (extracted) return extracted
  } catch {
    // Native bridge unavailable or offline; fallback below
  }

  // Dev browser fallback when not running in Chromium WebUI
  if (!mdrBridge.isNative()) {
    try {
      const resp = await fetch(url)
      if (resp.ok) {
        const text = await resp.text()
        if (text.trim()) return text
      }
    } catch {
      // Expected under CORS or offline dev mode
    }
  }
  return null
}

function mergeParsedItems(feedId: string, parsedItems: Omit<CachedFeedItem, 'feedId' | 'read'>[]): number {
  const existing = new Map(state.items.map((i) => [i.id, i]))
  let added = 0
  for (const item of parsedItems) {
    const cur = existing.get(item.id)
    if (cur) {
      cur.title = item.title || cur.title
      cur.link = item.link || cur.link
      cur.summary = item.summary || cur.summary
      cur.contentHtml = item.contentHtml || cur.contentHtml
      cur.author = item.author || cur.author
      cur.publishedAt = item.publishedAt || cur.publishedAt
    } else {
      const next: CachedFeedItem = {
        ...item,
        feedId,
        read: Boolean(state.readOverrides[item.id]),
      }
      state.items.push(next)
      existing.set(next.id, next)
      added++
    }
  }
  state.items.sort((a, b) => b.publishedAt - a.publishedAt)
  return added
}

async function refreshSingleFeed(
  feed: ManagedFeedRecord,
  opts?: { preferParsedTitle?: boolean },
): Promise<{ ok: boolean; added: number }> {
  const xml = await fetchFeedXmlLive(feed.url, feed.id)
  if (!xml) return { ok: false, added: 0 }
  try {
    const parsed = parseFeedXml(xml, feed.url)
    const added = mergeParsedItems(feed.id, parsed.items)
    const fallbackHost = hostFallbackForUrl(feed.url)
    const shouldAutoTitle = Boolean(
      opts?.preferParsedTitle ||
        feed.autoTitle ||
        !feed.title ||
        feed.title === feed.url ||
        (feed.lastFetchedAt === 0 && feed.title === fallbackHost),
    )
    const hasDetectedTitle = Boolean(parsed.title && parsed.title !== feed.url)
    const resolvedTitle =
      shouldAutoTitle && hasDetectedTitle
        ? parsed.title
        : feed.title || (hasDetectedTitle ? parsed.title : fallbackHost)
    const updatedFeed: ManagedFeedRecord = {
      id: feed.id,
      url: feed.url,
      title: resolvedTitle,
      category: feed.category,
      lastFetchedAt: Date.now(),
      autoTitle: shouldAutoTitle && !hasDetectedTitle,
    }
    state.feeds = state.feeds.map((f) => (f.id === feed.id ? updatedFeed : f))
    await mdrBridge.db.feeds.addFeed({
      id: updatedFeed.id,
      url: updatedFeed.url,
      title: updatedFeed.title,
      category: updatedFeed.category,
      lastFetchedAt: updatedFeed.lastFetchedAt,
    })
    return { ok: true, added }
  } catch {
    return { ok: false, added: 0 }
  }
}

async function refreshAllFeeds(): Promise<void> {
  if (state.refreshing || state.feeds.length === 0) return
  state.refreshing = true
  ui.refreshBtn?.classList.add('fd-spin')

  let okCount = 0
  let totalAdded = 0
  const targets =
    state.filter.kind === 'feed'
      ? state.feeds.filter((f) => f.id === (state.filter as { kind: 'feed'; feedId: string }).feedId)
      : state.feeds

  await Promise.all(
    targets.map(async (feed) => {
      const res = await refreshSingleFeed(feed)
      if (res.ok) {
        okCount++
        totalAdded += res.added
      }
    }),
  )

  await persistCache()
  state.refreshing = false
  ui.refreshBtn?.classList.remove('fd-spin')
  renderAll()

  if (okCount === 0) {
    showToast(tr('离线模式 · 显示本地缓存', 'Offline · showing cached items'))
  } else {
    showToast(
      tr(
        `已刷新 ${okCount} 个源，新增 ${totalAdded} 篇`,
        `Refreshed ${okCount} feeds · ${totalAdded} new`,
      ),
    )
  }
}

function getFilteredItems(): CachedFeedItem[] {
  const feedById = new Map(state.feeds.map((f) => [f.id, f]))
  const q = state.search.trim().toLowerCase()

  return state.items.filter((item) => {
    const feed = feedById.get(item.feedId)
    if (!feed) return false

    if (state.filter.kind === 'unread' && item.read) return false
    if (state.filter.kind === 'category' && feed.category !== state.filter.category) return false
    if (state.filter.kind === 'feed' && item.feedId !== state.filter.feedId) return false
    if (state.onlyUnreadInList && item.read) return false

    if (q) {
      const hay = `${item.title} ${item.summary} ${feed.title} ${item.author ?? ''}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

async function setItemRead(itemId: string, read: boolean): Promise<void> {
  const item = state.items.find((i) => i.id === itemId)
  if (!item || item.read === read) return
  item.read = read
  state.readOverrides[itemId] = read
  renderSidebar()
  renderArticleList({ preserveSelection: true })
  if (state.selectedItemId === itemId) renderReader()
  await Promise.all([
    mdrBridge.db.feeds.markRead(itemId, read).catch(() => {}),
    persistCache(),
  ])
}

async function markVisibleAllRead(): Promise<void> {
  const visible = getFilteredItems().filter((i) => !i.read)
  if (visible.length === 0) return
  for (const item of visible) {
    item.read = true
    state.readOverrides[item.id] = true
  }
  renderAll()
  await Promise.all([
    ...visible.map((i) => mdrBridge.db.feeds.markRead(i.id, true).catch(() => {})),
    persistCache(),
  ])
  showToast(tr(`已全部标为已读 (${visible.length})`, `Marked ${visible.length} read`))
}

async function clipArticle(item: CachedFeedItem): Promise<void> {
  const feed = state.feeds.find((f) => f.id === item.feedId)
  const plain = item.contentHtml ? stripHtmlToText(item.contentHtml, 420) : item.summary
  const tags = ['rss']
  if (feed?.category) tags.push(feed.category.toLowerCase().replace(/\s+/g, '-'))

  await mdrBridge.db.clippings.add({
    id: `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    url: item.link,
    textFragmentUrl: item.link,
    title: item.title,
    excerpt: plain || item.title,
    note: feed ? `Feed: ${feed.title}` : undefined,
    tags,
    createdAt: Date.now(),
  })
  showToast(tr('已剪藏至知识库', 'Clipped to library'))
}

async function removeFeedById(feedId: string): Promise<void> {
  state.feeds = state.feeds.filter((f) => f.id !== feedId)
  state.items = state.items.filter((i) => i.feedId !== feedId)
  if (state.filter.kind === 'feed' && state.filter.feedId === feedId) {
    state.filter = { kind: 'all' }
  }
  if (state.selectedItemId && !state.items.some((i) => i.id === state.selectedItemId)) {
    state.selectedItemId = null
  }
  renderAll()
  await Promise.all([mdrBridge.db.feeds.removeFeed(feedId), persistCache()])
  showToast(tr('已移除订阅源', 'Feed removed'))
}

function renderSidebar(): void {
  const el = ui.sidebarScroll
  if (!el) return

  const activeFeedIds = new Set(state.feeds.map((f) => f.id))
  const validItems = state.items.filter((i) => activeFeedIds.has(i.feedId))
  const totalUnread = validItems.filter((i) => !i.read).length

  const unreadByFeed = new Map<string, number>()
  const unreadByCat = new Map<string, number>()
  const feedById = new Map(state.feeds.map((f) => [f.id, f]))

  for (const item of validItems) {
    if (item.read) continue
    unreadByFeed.set(item.feedId, (unreadByFeed.get(item.feedId) ?? 0) + 1)
    const cat = feedById.get(item.feedId)?.category ?? 'Tech Blogs'
    unreadByCat.set(cat, (unreadByCat.get(cat) ?? 0) + 1)
  }

  // Collect builtin + any extra categories from OPML/user feeds
  const categories: string[] = [...FEED_CATEGORIES]
  for (const f of state.feeds) {
    if (f.category && !categories.includes(f.category)) categories.push(f.category)
  }

  const isAll = state.filter.kind === 'all'
  const isUnread = state.filter.kind === 'unread'

  const catIcons: Record<string, string> = {
    'Tech Blogs': iconSvg('code', 15),
    arXiv: iconSvg('book', 15),
    'GitHub Releases': iconSvg('sparkles', 15),
  }

  const catHtml = categories
    .map((cat) => {
      const active = state.filter.kind === 'category' && state.filter.category === cat
      const cnt = unreadByCat.get(cat) ?? 0
      return `
        <button type="button" class="fd-nav-item ${active ? 'active' : ''}" data-filter-cat="${esc(cat)}">
          ${catIcons[cat] ?? iconSvg('folder', 15)}
          <span class="fd-nav-label">${esc(cat)}</span>
          ${cnt > 0 ? `<span class="fd-badge">${cnt}</span>` : ''}
        </button>
      `
    })
    .join('')

  const feedsHtml = state.feeds
    .map((feed) => {
      const active = state.filter.kind === 'feed' && state.filter.feedId === feed.id
      const cnt = unreadByFeed.get(feed.id) ?? 0
      return `
        <div class="fd-feed-row">
          <button type="button" class="fd-nav-item ${active ? 'active' : ''}" data-filter-feed="${esc(feed.id)}" title="${esc(feed.url)}">
            <span class="fd-feed-dot"></span>
            <span class="fd-nav-label">${esc(feed.title)}</span>
            ${cnt > 0 ? `<span class="fd-badge">${cnt}</span>` : ''}
          </button>
          <button type="button" class="fd-feed-del" data-remove-feed="${esc(feed.id)}" title="${tr('删除', 'Remove')}">${iconSvg('close', 12)}</button>
        </div>
      `
    })
    .join('')

  el.innerHTML = `
    <button type="button" class="fd-nav-item ${isAll ? 'active' : ''}" data-filter-special="all">
      ${iconSvg('rss', 15)}
      <span class="fd-nav-label">${tr('全部', 'All')}</span>
    </button>
    <button type="button" class="fd-nav-item ${isUnread ? 'active' : ''}" data-filter-special="unread">
      ${iconSvg('activity', 15)}
      <span class="fd-nav-label">${tr('未读', 'Unread')}</span>
      ${totalUnread > 0 ? `<span class="fd-badge">${totalUnread}</span>` : ''}
    </button>
    <div class="fd-side-sep"></div>
    ${catHtml}
    <div class="fd-side-sep"></div>
    <div class="fd-side-section">
      <span>${tr('订阅源', 'Feeds')}</span>
    </div>
    ${feedsHtml || `<div class="fd-empty" style="padding:12px">${tr('无订阅源', 'No feeds')}</div>`}
  `
}

function renderArticleList(opts?: { preserveSelection?: boolean }): void {
  const el = ui.listScroll
  if (!el) return

  const items = getFilteredItems()
  const feedById = new Map(state.feeds.map((f) => [f.id, f]))

  if (items.length === 0) {
    if (!opts?.preserveSelection) {
      state.selectedItemId = null
    }
    el.innerHTML = `
      <div class="fd-empty">
        ${iconSvg('rss', 22)}
        <span>${tr('无匹配文章', 'No articles')}</span>
      </div>
    `
    return
  }

  if (!opts?.preserveSelection && (!state.selectedItemId || !items.some((it) => it.id === state.selectedItemId))) {
    state.selectedItemId = items[0]?.id ?? null
  }

  el.innerHTML = items
    .map((item) => {
      const feed = feedById.get(item.feedId)
      const active = item.id === state.selectedItemId
      return `
        <button type="button" class="fd-item ${item.read ? 'read' : ''} ${active ? 'active' : ''}" data-select-item="${esc(item.id)}">
          <div class="fd-item-top">
            <span class="fd-item-feed">
              <span class="fd-unread-dot"></span>
              ${esc(feed?.title ?? '')}
            </span>
            <span class="fd-item-date">${esc(formatRelTime(item.publishedAt))}</span>
          </div>
          <div class="fd-item-title">${esc(item.title)}</div>
          ${item.summary ? `<div class="fd-item-snippet">${esc(item.summary)}</div>` : ''}
        </button>
      `
    })
    .join('')
}

function renderReader(): void {
  const el = ui.readerPane
  if (!el) return

  const item = state.selectedItemId ? state.items.find((i) => i.id === state.selectedItemId) : null
  if (!item) {
    el.innerHTML = `
      <div class="fd-empty">
        ${iconSvg('book', 24)}
        <span>${tr('选择一篇文章开始阅读', 'Select an article')}</span>
      </div>
    `
    return
  }

  const feed = state.feeds.find((f) => f.id === item.feedId)
  const sanitized = item.contentHtml
    ? sanitizeFeedHtml(item.contentHtml, item.link)
    : `<p>${esc(item.summary || '')}</p>`

  el.innerHTML = `
    <div class="fd-reader-bar">
      <div class="fd-reader-actions">
        <button type="button" class="mdr-icon-btn" data-reader-action="toggle-read" title="${item.read ? tr('标为未读', 'Mark unread') : tr('标为已读', 'Mark read')}" aria-label="${item.read ? tr('标为未读', 'Mark unread') : tr('标为已读', 'Mark read')}">
          ${iconSvg(item.read ? 'eyeOff' : 'check', 17)}
        </button>
        <button type="button" class="mdr-icon-btn" data-reader-action="clip" title="${tr('剪藏', 'Clip')}" aria-label="${tr('剪藏', 'Clip')}">
          ${iconSvg('bookmark', 17)}
        </button>
        <button type="button" class="mdr-icon-btn" data-reader-action="open-link" title="${tr('打开原文', 'Open original')}" aria-label="${tr('打开原文', 'Open original')}">
          ${iconSvg('external', 17)}
        </button>
      </div>
    </div>
    <div class="fd-reader-scroll">
      <article class="fd-article">
        <h1 class="fd-article-title">${esc(item.title)}</h1>
        <div class="fd-article-byline">
          <span>${esc(feed?.title ?? '')}</span>
          ${item.author ? `<span>·</span><span>${esc(item.author)}</span>` : ''}
          <span>·</span>
          <span class="mdr-num">${esc(formatFullDate(item.publishedAt))}</span>
        </div>
        <div class="fd-article-body mdr-prose">${sanitized}</div>
      </article>
    </div>
  `
}

function renderAll(): void {
  renderSidebar()
  renderArticleList()
  renderReader()
}

function closeModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  ui.modalBackdrop.classList.add('hidden')
  ui.modalBox.innerHTML = ''
}

function openAddFeedModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  const catOpts = FEED_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')

  ui.modalBox.innerHTML = `
    <div class="fd-modal-head">
      <h3 class="fd-modal-title">${tr('添加 RSS / Atom 订阅', 'Add Feed URL')}</h3>
      <button type="button" class="mdr-icon-btn" data-modal-close>${iconSvg('close', 16)}</button>
    </div>
    <div class="fd-field">
      <span class="fd-label">Feed URL</span>
      <input type="url" class="mdr-input" id="fd-add-url" placeholder="https://example.com/rss.xml" autofocus />
    </div>
    <div class="fd-field">
      <span class="fd-label">${tr('名称（可选）', 'Title (optional)')}</span>
      <input type="text" class="mdr-input" id="fd-add-title" placeholder="${tr('留空自动解析', 'Auto-detect')}" />
    </div>
    <div class="fd-field">
      <span class="fd-label">${tr('分类', 'Category')}</span>
      <select class="mdr-select" id="fd-add-cat">${catOpts}</select>
    </div>
    <div class="fd-modal-actions">
      <button type="button" class="mdr-btn mdr-btn-text" data-modal-close>${tr('取消', 'Cancel')}</button>
      <button type="button" class="mdr-btn mdr-btn-filled" id="fd-add-submit">${tr('订阅', 'Subscribe')}</button>
    </div>
  `
  ui.modalBackdrop.classList.remove('hidden')

  const urlInput = ui.modalBox.querySelector<HTMLInputElement>('#fd-add-url')
  const catSelect = ui.modalBox.querySelector<HTMLSelectElement>('#fd-add-cat')
  urlInput?.focus()
  urlInput?.addEventListener('input', () => {
    if (catSelect && urlInput.value.trim()) {
      const guessed = inferCategoryFromUrl(urlInput.value.trim())
      if ([...FEED_CATEGORIES].includes(guessed as (typeof FEED_CATEGORIES)[number])) {
        catSelect.value = guessed
      }
    }
  })

  const submit = async () => {
    const rawUrl = urlInput?.value.trim() ?? ''
    if (!rawUrl) return
    const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
    const titleInput = ui.modalBox!.querySelector<HTMLInputElement>('#fd-add-title')?.value.trim() ?? ''
    const category = catSelect?.value || inferCategoryFromUrl(normalizedUrl)

    const existing = state.feeds.find((f) => f.url === normalizedUrl)
    if (existing) {
      closeModal()
      state.filter = { kind: 'feed', feedId: existing.id }
      state.selectedItemId = null
      renderAll()
      showToast(tr('该订阅源已存在', 'Feed already subscribed'))
      return
    }

    const autoTitle = !titleInput
    const feed: ManagedFeedRecord = {
      id: stableId('feed', normalizedUrl),
      url: normalizedUrl,
      title: titleInput || hostFallbackForUrl(normalizedUrl),
      category,
      lastFetchedAt: 0,
      autoTitle,
    }

    closeModal()
    state.feeds = [feed, ...state.feeds]
    state.filter = { kind: 'feed', feedId: feed.id }
    state.selectedItemId = null
    await mdrBridge.db.feeds.addFeed({
      id: feed.id,
      url: feed.url,
      title: feed.title,
      category: feed.category,
      lastFetchedAt: feed.lastFetchedAt,
    })
    renderAll()

    const res = await refreshSingleFeed(feed, { preferParsedTitle: autoTitle })
    await persistCache()
    renderAll()
    if (res.ok) {
      showToast(tr(`已订阅 · 获取 ${res.added} 篇`, `Subscribed · ${res.added} items`))
    } else {
      showToast(tr('已添加订阅（离线待抓取）', 'Subscribed (offline)'))
    }
  }

  ui.modalBox.querySelector('#fd-add-submit')?.addEventListener('click', () => void submit())
  urlInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) void submit()
  })
}

function openImportOpmlModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  ui.modalBox.innerHTML = `
    <div class="fd-modal-head">
      <h3 class="fd-modal-title">${tr('导入 OPML', 'Import OPML')}</h3>
      <button type="button" class="mdr-icon-btn" data-modal-close>${iconSvg('close', 16)}</button>
    </div>
    <div>
      <label class="mdr-btn mdr-btn-tonal mdr-btn-sm">
        ${iconSvg('folder', 14)} ${tr('选择 .opml / .xml 文件', 'Choose .opml / .xml')}
        <input type="file" accept=".opml,.xml,text/xml,application/xml" id="fd-opml-file" style="display:none" />
      </label>
    </div>
    <textarea class="mdr-textarea mdr-mono" id="fd-opml-text" rows="7" placeholder="<opml version='2.0'>...</opml>"></textarea>
    <div class="fd-modal-actions">
      <button type="button" class="mdr-btn mdr-btn-text" data-modal-close>${tr('取消', 'Cancel')}</button>
      <button type="button" class="mdr-btn mdr-btn-filled" id="fd-opml-submit">${tr('导入', 'Import')}</button>
    </div>
  `
  ui.modalBackdrop.classList.remove('hidden')

  const fileInput = ui.modalBox.querySelector<HTMLInputElement>('#fd-opml-file')
  const textarea = ui.modalBox.querySelector<HTMLTextAreaElement>('#fd-opml-text')
  textarea?.focus()
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (!file) return
    void file.text().then((txt) => {
      if (textarea) textarea.value = txt
    })
  })

  ui.modalBox.querySelector('#fd-opml-submit')?.addEventListener('click', () => {
    const xml = textarea?.value.trim()
    if (!xml) return
    const entries = parseOpml(xml)
    if (entries.length === 0) {
      showToast(tr('未找到有效 OPML 订阅源', 'No valid feeds in OPML'))
      return
    }
    const existingUrls = new Set(state.feeds.map((f) => f.url))
    const addedFeeds: FeedRecord[] = []
    for (const entry of entries) {
      if (existingUrls.has(entry.url)) continue
      existingUrls.add(entry.url)
      addedFeeds.push({
        id: stableId('feed', entry.url),
        url: entry.url,
        title: entry.title,
        category: entry.category,
        lastFetchedAt: 0,
      })
    }
    closeModal()
    if (addedFeeds.length === 0) {
      showToast(tr('订阅源均已存在', 'All feeds already exist'))
      return
    }
    state.feeds = [...addedFeeds, ...state.feeds]
    renderAll()
    void Promise.all(addedFeeds.map((f) => mdrBridge.db.feeds.addFeed(f))).then(() => {
      showToast(tr(`已导入 ${addedFeeds.length} 个订阅源`, `Imported ${addedFeeds.length} feeds`))
    })
  })
}

function handleExportOpml(): void {
  const xml = exportOpml(state.feeds)
  const blob = new Blob([xml], { type: 'text/x-opml+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'mdr-feeds.opml'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  showToast(tr('已导出 OPML', 'Exported OPML'))
}

async function hydrateFeeds(): Promise<void> {
  const [dbFeeds, dbItems, cache] = await Promise.all([
    mdrBridge.db.feeds.listFeeds().catch(() => [] as FeedRecord[]),
    mdrBridge.db.feeds.listItems().catch(() => [] as FeedItem[]),
    mdrBridge.db.preferences
      .get<FeedsCacheV1>(CACHE_KEY, {
        seeded: false,
        items: [],
        readOverrides: {},
        updatedAt: 0,
      })
      .catch(
        (): FeedsCacheV1 => ({
          seeded: false,
          items: [],
          readOverrides: {},
          updatedAt: 0,
        }),
      ),
  ])

  state.readOverrides = { ...(cache?.readOverrides ?? {}) }
  state.seeded = Boolean(cache?.seeded)

  if (dbFeeds.length === 0 && !state.seeded) {
    const seed = createStarterSeed()
    state.feeds = seed.feeds
    state.items = seed.items
    state.seeded = true
    await Promise.all([
      ...seed.feeds.map((f) => mdrBridge.db.feeds.addFeed(f)),
      persistCache(),
    ])
    return
  }

  state.feeds = dbFeeds

  // Merge SQLite items + cached parsed articles (preserving rich contentHtml & read status)
  const merged = new Map<string, CachedFeedItem>()
  for (const c of cache?.items ?? []) {
    merged.set(c.id, {
      ...c,
      read: state.readOverrides[c.id] ?? c.read,
    })
  }
  for (const s of dbItems) {
    const prev = merged.get(s.id)
    const readVal = state.readOverrides[s.id] ?? (prev ? prev.read || s.read : s.read)
    merged.set(s.id, {
      ...(prev ?? {}),
      ...s,
      read: readVal,
    })
  }

  const validFeedIds = new Set(state.feeds.map((f) => f.id))
  state.items = [...merged.values()]
    .filter((i) => validFeedIds.has(i.feedId))
    .sort((a, b) => b.publishedAt - a.publishedAt)
}

async function main() {
  await bootMdrPage('feeds')

  const app = document.getElementById('app')!
  app.className = 'mdr-app'

  const topbar = createTopbar({
    pageId: 'feeds',
    rightHtml: `
      <button type="button" class="mdr-icon-btn" data-page-action="refresh" title="${tr('刷新订阅', 'Refresh feeds')}" aria-label="${tr('刷新', 'Refresh')}">
        ${iconSvg('refresh', 18)}
      </button>
      <button type="button" class="mdr-icon-btn" data-page-action="add-url" title="${tr('添加订阅', 'Add feed URL')}" aria-label="${tr('添加订阅', 'Add feed URL')}">
        ${iconSvg('plus', 19)}
      </button>
    `,
  })
  app.appendChild(topbar)

  const shell = document.createElement('div')
  shell.className = 'fd-shell'
  shell.innerHTML = `
    <aside class="fd-sidebar">
      <div class="fd-side-scroll" data-fd-sidebar></div>
      <div class="fd-side-foot">
        <button type="button" class="mdr-icon-btn" data-fd-action="import-opml" title="${tr('导入订阅', 'Import OPML')}" aria-label="${tr('导入订阅', 'Import OPML')}">${iconSvg('upload', 16)}</button>
        <button type="button" class="mdr-icon-btn" data-fd-action="export-opml" title="${tr('导出订阅', 'Export OPML')}" aria-label="${tr('导出订阅', 'Export OPML')}">${iconSvg('download', 16)}</button>
      </div>
    </aside>

    <section class="fd-workspace">
      <div class="fd-list-pane">
        <div class="fd-list-bar">
          <div class="fd-search">
            <span class="fd-search-ico">${iconSvg('search', 14)}</span>
            <input type="text" data-fd-search placeholder="${tr('搜索文章…', 'Filter articles…')}" />
          </div>
          <button type="button" class="mdr-chip" data-fd-unread-chip style="height:30px;padding:0 10px;font-size:12px">${tr('未读', 'Unread')}</button>
          <button type="button" class="mdr-icon-btn" data-fd-action="mark-all-read" title="${tr('全部已读', 'Mark all read')}">
            ${iconSvg('doneAll', 18)}
          </button>
        </div>
        <div class="fd-list-scroll" data-fd-list></div>
      </div>

      <main class="fd-reader-pane" data-fd-reader></main>
    </section>

    <div class="fd-modal-backdrop hidden" data-fd-modal-backdrop>
      <div class="fd-modal" data-fd-modal></div>
    </div>
  `
  app.appendChild(shell)

  ui.sidebarScroll = shell.querySelector('[data-fd-sidebar]')
  ui.listScroll = shell.querySelector('[data-fd-list]')
  ui.searchInput = shell.querySelector('[data-fd-search]')
  ui.unreadChip = shell.querySelector('[data-fd-unread-chip]')
  ui.readerPane = shell.querySelector('[data-fd-reader]')
  ui.refreshBtn = topbar.querySelector('[data-page-action="refresh"]')
  ui.modalBackdrop = shell.querySelector('[data-fd-modal-backdrop]')
  ui.modalBox = shell.querySelector('[data-fd-modal]')

  // Topbar clicks
  topbar.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-page-action]')
    if (!btn) return
    if (btn.dataset.pageAction === 'add-url') openAddFeedModal()
    else if (btn.dataset.pageAction === 'refresh') void refreshAllFeeds()
  })

  // Sidebar interactions
  ui.sidebarScroll?.addEventListener('click', (e) => {
    const delBtn = (e.target as Element).closest<HTMLElement>('[data-remove-feed]')
    if (delBtn) {
      e.stopPropagation()
      void removeFeedById(delBtn.dataset.removeFeed!)
      return
    }
    const special = (e.target as Element).closest<HTMLElement>('[data-filter-special]')
    if (special) {
      state.filter = special.dataset.filterSpecial === 'unread' ? { kind: 'unread' } : { kind: 'all' }
      state.selectedItemId = null
      renderAll()
      return
    }
    const cat = (e.target as Element).closest<HTMLElement>('[data-filter-cat]')
    if (cat) {
      state.filter = { kind: 'category', category: cat.dataset.filterCat! }
      state.selectedItemId = null
      renderAll()
      return
    }
    const feed = (e.target as Element).closest<HTMLElement>('[data-filter-feed]')
    if (feed) {
      state.filter = { kind: 'feed', feedId: feed.dataset.filterFeed! }
      state.selectedItemId = null
      renderAll()
    }
  })

  // OPML + Mark-all-read buttons
  shell.addEventListener('click', (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-fd-action]')
    if (!act) return
    const type = act.dataset.fdAction
    if (type === 'import-opml') openImportOpmlModal()
    else if (type === 'export-opml') handleExportOpml()
    else if (type === 'mark-all-read') void markVisibleAllRead()
    else if (type === 'add-url') openAddFeedModal()
  })

  // Search + unread chip
  ui.searchInput?.addEventListener('input', () => {
    state.search = ui.searchInput!.value
    renderArticleList()
    renderReader()
  })

  ui.unreadChip?.addEventListener('click', () => {
    state.onlyUnreadInList = !state.onlyUnreadInList
    ui.unreadChip!.classList.toggle('selected', state.onlyUnreadInList)
    renderArticleList()
    renderReader()
  })

  // Article selection (auto-marks read)
  ui.listScroll?.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('[data-select-item]')
    if (!row) return
    const id = row.dataset.selectItem!
    state.selectedItemId = id
    renderArticleList()
    renderReader()
    void setItemRead(id, true)
  })

  // Reader actions + external link interception
  ui.readerPane?.addEventListener('click', (e) => {
    const extLink = (e.target as Element).closest<HTMLAnchorElement>('a[data-external-link]')
    if (extLink) {
      e.preventDefault()
      const href = extLink.getAttribute('data-external-link')
      if (href) void mdrBridge.browser.openUrl(href)
      return
    }
    const btn = (e.target as Element).closest<HTMLElement>('[data-reader-action]')
    if (!btn) return
    const item = state.selectedItemId ? state.items.find((i) => i.id === state.selectedItemId) : null
    if (!item) return
    const act = btn.dataset.readerAction
    if (act === 'toggle-read') {
      void setItemRead(item.id, !item.read)
    } else if (act === 'clip') {
      void clipArticle(item)
    } else if (act === 'open-link') {
      void mdrBridge.browser.openUrl(item.link)
    }
  })

  // Modal backdrop close
  ui.modalBackdrop?.addEventListener('click', (e) => {
    if (e.target === ui.modalBackdrop || (e.target as Element).closest('[data-modal-close]')) {
      closeModal()
    }
  })

  // Keyboard navigation: j/k next/prev article, m toggle read, r refresh, Escape closes modal
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const active = document.activeElement as HTMLElement | null
    const targetEl = e.target as HTMLElement | null
    const tag = (targetEl?.tagName || active?.tagName) ?? ''
    const editing =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      Boolean(targetEl?.isContentEditable || active?.isContentEditable)
    if (e.key === 'Escape') {
      if (tag === 'SELECT') return
      closeModal()
      return
    }
    if (editing) return
    if (e.key === 'j' || e.key === 'k') {
      const list = getFilteredItems()
      if (list.length === 0) return
      const curIdx = list.findIndex((i) => i.id === state.selectedItemId)
      const nextIdx =
        e.key === 'j'
          ? Math.min(list.length - 1, curIdx + 1)
          : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)
      const next = list[nextIdx]
      if (next) {
        state.selectedItemId = next.id
        renderArticleList()
        renderReader()
        void setItemRead(next.id, true)
      }
    } else if (e.key === 'm' && state.selectedItemId) {
      const item = state.items.find((i) => i.id === state.selectedItemId)
      if (item) void setItemRead(item.id, !item.read)
    } else if (e.key === 'r' && !e.ctrlKey && !e.metaKey) {
      void refreshAllFeeds()
    }
  })

  await hydrateFeeds()
  renderAll()
}

void main()
