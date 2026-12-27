import { mdrBridge } from '@shared/index'
import { dispatchPageAction } from './helpers'

export interface PageOverlayFlags {
  redline: boolean
  a11yAudit: boolean
  tabOrder: boolean
  easingEditor: boolean
  translateBilingual: boolean
  readerView: boolean
  focusRuler: boolean
  godMode: boolean
  distractionPicker: boolean
  tearOffPicker: boolean
  physicsDestruction: boolean
}

export type PageOverlayKey = keyof PageOverlayFlags

export interface ActivePageOverlayState extends PageOverlayFlags {
  tabId: number
  url: string
  synced: boolean
}

type Listener = (snap: ActivePageOverlayState) => void

interface IncomingPageStatePayload extends Partial<PageOverlayFlags> {
  url?: string
  reqId?: string
}

const CACHE_KEY = 'mdr.sidepanel.pageStateCache'
const MAX_CACHE_ENTRIES = 16
const QUERY_TIMEOUT_MS = 450
const TOGGLE_CONFIRM_TIMEOUT_MS = 1000
const ACTIVE_TAB_POLL_MS = 1000

const EMPTY_FLAGS: PageOverlayFlags = {
  redline: false,
  a11yAudit: false,
  tabOrder: false,
  easingEditor: false,
  translateBilingual: false,
  readerView: false,
  focusRuler: false,
  godMode: false,
  distractionPicker: false,
  tearOffPicker: false,
  physicsDestruction: false,
}

function normalizeUrl(raw: string): string {
  if (!raw) return ''
  try {
    const u = new URL(raw)
    u.hash = ''
    return u.toString()
  } catch {
    return raw.split('#')[0]
  }
}

function cacheKeyOf(tabId: number, url: string): string {
  return `${tabId}|${normalizeUrl(url)}`
}

interface CacheEntry {
  flags: PageOverlayFlags
  ts: number
}

function readCacheMap(): Record<string, CacheEntry> {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, CacheEntry>
    }
  } catch {
    // Ignore storage failures
  }
  return {}
}

function writeCacheMap(map: Record<string, CacheEntry>) {
  try {
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.ts ?? 0) - (a[1]?.ts ?? 0))
      .slice(0, MAX_CACHE_ENTRIES)
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // Ignore storage failures
  }
}

function loadCachedFlags(tabId: number, url: string): PageOverlayFlags | null {
  if (!tabId || !url) return null
  const entry = readCacheMap()[cacheKeyOf(tabId, url)]
  if (!entry?.flags) return null
  return {
    redline: Boolean(entry.flags.redline),
    a11yAudit: Boolean(entry.flags.a11yAudit),
    tabOrder: Boolean(entry.flags.tabOrder),
    easingEditor: Boolean(entry.flags.easingEditor),
    translateBilingual: Boolean(entry.flags.translateBilingual),
    readerView: Boolean(entry.flags.readerView),
    focusRuler: Boolean(entry.flags.focusRuler),
    godMode: Boolean(entry.flags.godMode),
    distractionPicker: Boolean(entry.flags.distractionPicker),
    tearOffPicker: Boolean(entry.flags.tearOffPicker),
    physicsDestruction: Boolean(entry.flags.physicsDestruction),
  }
}

function saveCachedFlags(tabId: number, url: string, flags: PageOverlayFlags) {
  if (!tabId || !url) return
  const map = readCacheMap()
  map[cacheKeyOf(tabId, url)] = { flags: { ...flags }, ts: Date.now() }
  writeCacheMap(map)
}

function extractFlags(src: Partial<PageOverlayFlags>, fallback: PageOverlayFlags): PageOverlayFlags {
  return {
    redline: typeof src.redline === 'boolean' ? src.redline : fallback.redline,
    a11yAudit: typeof src.a11yAudit === 'boolean' ? src.a11yAudit : fallback.a11yAudit,
    tabOrder: typeof src.tabOrder === 'boolean' ? src.tabOrder : fallback.tabOrder,
    easingEditor: typeof src.easingEditor === 'boolean' ? src.easingEditor : fallback.easingEditor,
    translateBilingual:
      typeof src.translateBilingual === 'boolean' ? src.translateBilingual : fallback.translateBilingual,
    readerView: typeof src.readerView === 'boolean' ? src.readerView : fallback.readerView,
    focusRuler: typeof src.focusRuler === 'boolean' ? src.focusRuler : fallback.focusRuler,
    godMode: typeof src.godMode === 'boolean' ? src.godMode : fallback.godMode,
    distractionPicker:
      typeof src.distractionPicker === 'boolean' ? src.distractionPicker : fallback.distractionPicker,
    tearOffPicker: typeof src.tearOffPicker === 'boolean' ? src.tearOffPicker : fallback.tearOffPicker,
    physicsDestruction:
      typeof src.physicsDestruction === 'boolean' ? src.physicsDestruction : fallback.physicsDestruction,
  }
}

function flagsEqual(a: PageOverlayFlags, b: PageOverlayFlags): boolean {
  return (
    a.redline === b.redline &&
    a.a11yAudit === b.a11yAudit &&
    a.tabOrder === b.tabOrder &&
    a.easingEditor === b.easingEditor &&
    a.translateBilingual === b.translateBilingual &&
    a.readerView === b.readerView &&
    a.focusRuler === b.focusRuler &&
    a.godMode === b.godMode &&
    a.distractionPicker === b.distractionPicker &&
    a.tearOffPicker === b.tearOffPicker &&
    a.physicsDestruction === b.physicsDestruction
  )
}

class SidepanelPageStateStore {
  private state: ActivePageOverlayState = {
    tabId: 0,
    url: '',
    synced: false,
    ...EMPTY_FLAGS,
  }
  private listeners = new Set<Listener>()
  private unsubAgent: (() => void) | null = null
  private pollTimer: number | null = null
  private queryTimer: number | null = null
  private confirmTimer: number | null = null
  private reqSeq = 0
  private pendingQueryReqId: string | null = null
  private pendingToggle: { reqId: string; key: PageOverlayKey; prevValue: boolean; tabId: number } | null = null
  private refreshing = false
  private visHandler: (() => void) | null = null
  private focusHandler: (() => void) | null = null

  getSnapshot(): ActivePageOverlayState {
    return { ...this.state }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    if (this.listeners.size === 1) {
      this.startWatching()
    }
    fn(this.getSnapshot())
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size === 0) {
        this.stopWatching()
      }
    }
  }

  private emit() {
    const snap = this.getSnapshot()
    for (const fn of this.listeners) {
      try {
        fn(snap)
      } catch {
        // Ignore subscriber error
      }
    }
  }

  private nextReqId(): string {
    return `ps_${++this.reqSeq}_${Date.now().toString(36)}`
  }

  private clearQueryTimer() {
    if (this.queryTimer !== null) {
      window.clearTimeout(this.queryTimer)
      this.queryTimer = null
    }
  }

  private clearConfirmTimer() {
    if (this.confirmTimer !== null) {
      window.clearTimeout(this.confirmTimer)
      this.confirmTimer = null
    }
  }

  private startWatching() {
    if (!this.unsubAgent) {
      this.unsubAgent = mdrBridge.on<{ kind?: string; data?: unknown }>('agent:result', (msg) => {
        if (msg?.kind !== 'pageState' || !msg.data || typeof msg.data !== 'object') return
        this.handleIncomingPageState(msg.data as IncomingPageStatePayload)
      })
    }

    if (!this.visHandler) {
      this.visHandler = () => {
        if (document.visibilityState === 'visible') {
          void this.syncNow()
        }
      }
      document.addEventListener('visibilitychange', this.visHandler)
    }

    if (!this.focusHandler) {
      this.focusHandler = () => {
        void this.syncNow()
      }
      window.addEventListener('focus', this.focusHandler)
    }

    if (this.pollTimer === null && mdrBridge.isNative()) {
      this.pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void this.refreshActiveTab({ forceQuery: false })
        }
      }, ACTIVE_TAB_POLL_MS)
    }
  }

  private stopWatching() {
    this.unsubAgent?.()
    this.unsubAgent = null
    if (this.visHandler) {
      document.removeEventListener('visibilitychange', this.visHandler)
      this.visHandler = null
    }
    if (this.focusHandler) {
      window.removeEventListener('focus', this.focusHandler)
      this.focusHandler = null
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.clearQueryTimer()
    this.clearConfirmTimer()
    this.pendingQueryReqId = null
    this.pendingToggle = null
  }

  private handleIncomingPageState(data: IncomingPageStatePayload) {
    const reqId = typeof data.reqId === 'string' ? data.reqId : undefined
    const incomingUrl = typeof data.url === 'string' ? data.url : ''

    const matchesQuery = Boolean(reqId && reqId === this.pendingQueryReqId)
    const matchesToggle = Boolean(reqId && this.pendingToggle && reqId === this.pendingToggle.reqId)

    if (!matchesQuery && !matchesToggle) {
      // Unsolicited push (e.g. Esc / floating close button / Command Palette / pagehide):
      // Only accept if it belongs to the currently tracked active tab URL so background tabs
      // never overwrite the active tab's switches.
      if (!incomingUrl) return
      if (!this.state.url) {
        void this.refreshActiveTab({ forceQuery: true })
        return
      }
      if (normalizeUrl(incomingUrl) !== normalizeUrl(this.state.url)) {
        return
      }
    }

    if (matchesQuery) {
      this.pendingQueryReqId = null
      this.clearQueryTimer()
    }
    if (matchesToggle) {
      this.pendingToggle = null
      this.clearConfirmTimer()
    }

    const nextFlags = extractFlags(data, EMPTY_FLAGS)
    const nextUrl = incomingUrl || this.state.url
    const changed = !this.state.synced || nextUrl !== this.state.url || !flagsEqual(this.state, nextFlags)

    this.state = {
      tabId: this.state.tabId,
      url: nextUrl,
      synced: true,
      ...nextFlags,
    }
    saveCachedFlags(this.state.tabId, this.state.url, nextFlags)

    if (changed) {
      this.emit()
    }
  }

  async syncNow(): Promise<void> {
    await this.refreshActiveTab({ forceQuery: true })
  }

  async refreshActiveTab(opts: { forceQuery: boolean }): Promise<void> {
    if (this.refreshing) return
    this.refreshing = true
    try {
      const tabs = await mdrBridge.browser.tabs().catch(() => [])
      const active = tabs.find((t) => t.active) ?? tabs[0]
      const nextTabId = active?.id ?? 0
      const nextUrl = active?.url ?? ''
      const targetChanged =
        nextTabId !== this.state.tabId || normalizeUrl(nextUrl) !== normalizeUrl(this.state.url)

      if (!targetChanged && !opts.forceQuery) {
        return
      }

      if (targetChanged) {
        this.pendingToggle = null
        this.clearConfirmTimer()
        const cached = loadCachedFlags(nextTabId, nextUrl)
        this.state = {
          tabId: nextTabId,
          url: nextUrl,
          synced: !mdrBridge.isNative(),
          ...(cached ?? EMPTY_FLAGS),
        }
        this.emit()
      } else if (!this.state.synced) {
        const cached = loadCachedFlags(nextTabId, nextUrl)
        if (cached && !flagsEqual(this.state, cached)) {
          this.state = {
            ...this.state,
            ...cached,
          }
          this.emit()
        }
      }

      if (!mdrBridge.isNative() || !nextTabId) {
        return
      }

      this.queryActivePage(nextTabId, nextUrl)
    } finally {
      this.refreshing = false
    }
  }

  private queryActivePage(tabId: number, url: string) {
    this.clearQueryTimer()
    const reqId = this.nextReqId()
    this.pendingQueryReqId = reqId

    // If the active tab is a non-scriptable page (e.g. chrome://settings, PDF, unloaded tab)
    // and never replies to queryPageState, reconcile cleanly to all-false so UI never shows
    // stale cached toggles.
    this.queryTimer = window.setTimeout(() => {
      this.queryTimer = null
      if (this.pendingQueryReqId !== reqId) return
      this.pendingQueryReqId = null
      if (this.state.tabId !== tabId || normalizeUrl(this.state.url) !== normalizeUrl(url)) return
      const changed = !this.state.synced || !flagsEqual(this.state, EMPTY_FLAGS)
      this.state = {
        tabId,
        url,
        synced: true,
        ...EMPTY_FLAGS,
      }
      saveCachedFlags(tabId, url, EMPTY_FLAGS)
      if (changed) {
        this.emit()
      }
    }, QUERY_TIMEOUT_MS)

    void dispatchPageAction('queryPageState', { reqId }, tabId)
  }

  /**
   * Unidirectional state transition: UI -> Intent -> Page Agent -> authoritative `pageState` -> UI = f(state).
   * Rolls back cleanly if the active tab cannot host the page agent (e.g. chrome:// pages).
   */
  async setOverlay(
    key: PageOverlayKey,
    action: string,
    enabled: boolean,
    extraPayload: Record<string, unknown> = {},
  ): Promise<void> {
    if (!this.state.tabId) {
      await this.refreshActiveTab({ forceQuery: false })
    }

    const prevValue = this.state[key]
    const tabId = this.state.tabId
    const reqId = this.nextReqId()

    this.state = {
      ...this.state,
      [key]: enabled,
    }
    this.emit()

    if (!mdrBridge.isNative()) {
      saveCachedFlags(this.state.tabId, this.state.url, this.state)
      return
    }

    this.clearConfirmTimer()
    this.pendingToggle = { reqId, key, prevValue, tabId }
    this.confirmTimer = window.setTimeout(() => {
      this.confirmTimer = null
      const pending = this.pendingToggle
      if (!pending || pending.reqId !== reqId) return
      this.pendingToggle = null
      if (this.state.tabId !== pending.tabId) return
      if (this.state[pending.key] !== pending.prevValue) {
        this.state = {
          ...this.state,
          [pending.key]: pending.prevValue,
        }
        saveCachedFlags(this.state.tabId, this.state.url, this.state)
        this.emit()
      }
    }, TOGGLE_CONFIRM_TIMEOUT_MS)

    await dispatchPageAction(action, { ...extraPayload, enabled, reqId }, tabId || undefined)
  }
}

export const sidepanelPageState = new SidepanelPageStateStore()
