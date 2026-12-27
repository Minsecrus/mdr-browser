import './sidepanel.css'
import {
  bootMdrPage,
  mdrBridge,
  type MdrSettingsSnapshot,
  type PendingSelectionTranslate,
  type RecordPendingRegion,
} from '@shared/index'
import { SIDE_TABS, spIcon, type SideTabId } from './helpers'
import { enqueueBilingualBatch, setBilingualTranslatorLocale } from './bilingual-runner'
import { renderAnnotationsPanel, renderLabPanel, renderTranslatePanel, type PanelCtx } from './panels-knowledge'
import { renderInspectorPanel, renderKernelPanel, renderProxyPanel } from './panels-tools'
import { renderFilesPanel, renderHistoryPanel, renderWebPanelsPanel } from './panels-nav'
import { renderRecordPanel } from './panels-record'
import { sharedScreenRecorder } from './record-engine'

async function main() {
  // Register live event listeners synchronously BEFORE awaiting bootMdrPage so
  // selection:text / sidepanel:tab events sent right after opening are never dropped.
  let pendingSelection: PendingSelectionTranslate | null = null
  let pendingRecordRegion: RecordPendingRegion | null = null
  let lastHandledSelectionSeq = 0
  let activeSelectionHandler: ((payload: PendingSelectionTranslate) => void) | null = null
  let requestedTab: SideTabId | null = null
  let mountTabFn: ((id: SideTabId, opts?: { force?: boolean }) => Promise<void>) | null = null

  const acceptSelectionSeq = (seq?: number): boolean => {
    if (typeof seq === 'number' && seq > 0) {
      if (seq <= lastHandledSelectionSeq) return false
      lastHandledSelectionSeq = seq
    }
    return true
  }

  mdrBridge.on<PendingSelectionTranslate>('selection:text', (payload) => {
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!text) return
    if (!acceptSelectionSeq(payload?.seq)) return
    // Clear the browser-side pending slot now that the live event has been received.
    void mdrBridge.ai.consumePendingSelection().catch(() => null)
    const normalized: PendingSelectionTranslate = { ...payload, text }
    if (activeSelectionHandler) {
      activeSelectionHandler(normalized)
      return
    }
    pendingSelection = normalized
    requestedTab = 'translate'
    if (mountTabFn) {
      void mountTabFn('translate')
    }
  })

  mdrBridge.on<{ kind?: string; data?: unknown }>('agent:result', (msg) => {
    if (msg?.kind === 'translateBatch') {
      void enqueueBilingualBatch(msg.data)
      return
    }
    if (msg?.kind === 'selectionTranslateReplay') {
      const data = msg.data as PendingSelectionTranslate | undefined
      const text = typeof data?.text === 'string' ? data.text.trim() : ''
      if (!text) return
      const normalized: PendingSelectionTranslate = { text, url: data?.url }
      if (activeSelectionHandler) {
        activeSelectionHandler(normalized)
      } else {
        pendingSelection = normalized
      }
    }
  })

  mdrBridge.on<{ tab?: SideTabId }>('sidepanel:tab', (payload) => {
    if (!payload?.tab || !SIDE_TABS.some((t) => t.id === payload.tab)) return
    requestedTab = payload.tab
    if (mountTabFn) {
      void mountTabFn(payload.tab)
    }
  })

  mdrBridge.on<RecordPendingRegion>('record:region', (payload) => {
    if (!payload?.rect) return
    pendingRecordRegion = payload
    requestedTab = 'record'
    void mdrBridge.record.getPendingRegion().catch(() => null)
    if (mountTabFn) {
      if (mountedTab === 'record') {
        void sharedScreenRecorder.applyPendingRegion(payload)
        pendingRecordRegion = null
      } else {
        void mountTabFn('record')
      }
    }
  })

  mdrBridge.on('record:stop', () => {
    void sharedScreenRecorder.stop()
  })

  let settings: MdrSettingsSnapshot = await bootMdrPage('sidepanel')
  const L = (zh: string, en: string) => (settings.locale === 'zh' ? zh : en)
  setBilingualTranslatorLocale(L)

  const ACTIVE_TAB_KEY = 'mdr.sidepanel.activeTab'
  const LAST_URL_TAB_KEY = 'mdr.sidepanel.lastUrlTab'
  const readSavedTab = (): SideTabId | null => {
    try {
      const saved = window.localStorage.getItem(ACTIVE_TAB_KEY) as SideTabId | null
      return saved && SIDE_TABS.some((t) => t.id === saved) ? saved : null
    } catch {
      return null
    }
  }
  const readLastUrlTab = (): SideTabId | null => {
    try {
      const saved = window.sessionStorage.getItem(LAST_URL_TAB_KEY) as SideTabId | null
      return saved && SIDE_TABS.some((t) => t.id === saved) ? saved : null
    } catch {
      return null
    }
  }
  const saveActiveTab = (id: SideTabId) => {
    try {
      window.localStorage.setItem(ACTIVE_TAB_KEY, id)
    } catch {
      // Ignore storage failures
    }
  }
  const saveLastUrlTab = (id: SideTabId | null) => {
    try {
      if (id) window.sessionStorage.setItem(LAST_URL_TAB_KEY, id)
      else window.sessionStorage.removeItem(LAST_URL_TAB_KEY)
    } catch {
      // Ignore storage failures
    }
  }

  const rawUrlTab = new URLSearchParams(window.location.search).get('tab') as SideTabId | null
  const validUrlTab = rawUrlTab && SIDE_TABS.some((t) => t.id === rawUrlTab) ? rawUrlTab : null
  const savedTab = readSavedTab()
  // Only honor ?tab=... when it differs from the previously consumed ?tab=... (prevents
  // a stale C++ pending_tab_ from overriding the tab the user manually switched to).
  const freshUrlTab = validUrlTab && validUrlTab !== readLastUrlTab() ? validUrlTab : null
  if (validUrlTab) {
    saveLastUrlTab(validUrlTab)
  } else {
    saveLastUrlTab(null)
  }
  let activeTab: SideTabId = requestedTab ?? freshUrlTab ?? savedTab ?? 'annotations'
  let mountedTab: SideTabId | null = null
  let mountingTab: SideTabId | null = null
  let mountGen = 0
  let cleanups: (() => void)[] = []

  const app = document.getElementById('app')!
  app.className = 'sp-shell'
  app.innerHTML = `
    <nav class="sp-tabbar" id="sp-tabbar" role="tablist"></nav>
    <header class="sp-header">
      <h1 class="sp-title" id="sp-title"></h1>
      <div class="mdr-row" id="sp-actions" style="gap:4px"></div>
    </header>
    <main class="sp-body" id="sp-body"></main>
  `

  const tabbar = app.querySelector<HTMLElement>('#sp-tabbar')!
  const titleEl = app.querySelector<HTMLElement>('#sp-title')!
  const headerActions = app.querySelector<HTMLElement>('#sp-actions')!
  const body = app.querySelector<HTMLElement>('#sp-body')!

  const renderTabbar = () => {
    tabbar.innerHTML = SIDE_TABS.map(
      (t) => `
        <button
          type="button"
          role="tab"
          aria-selected="${t.id === activeTab}"
          class="sp-tab-btn ${t.id === activeTab ? 'active' : ''}"
          data-tab="${t.id}"
          title="${L(t.titleZh, t.titleEn)}"
        >${spIcon(t.icon, 16)}</button>
      `,
    ).join('')
  }

  const mountTab = async (id: SideTabId, opts?: { force?: boolean }) => {
    // Keep the currently active/mounting tab alive so incoming sidepanel:tab
    // broadcasts do not tear down listeners or discard in-flight state.
    if (!opts?.force && (mountedTab === id || mountingTab === id)) {
      return
    }
    const myGen = ++mountGen
    mountedTab = null
    mountingTab = id

    for (const fn of cleanups) {
      try {
        fn()
      } catch {
        // Ignore cleanup errors
      }
    }
    cleanups = []
    activeTab = id
    saveActiveTab(id)
    renderTabbar()

    const meta = SIDE_TABS.find((t) => t.id === id) ?? SIDE_TABS[0]
    titleEl.textContent = L(meta.titleZh, meta.titleEn)
    body.className = 'sp-body'
    body.innerHTML = ''
    headerActions.innerHTML = ''

    const ctx: PanelCtx = {
      body,
      headerActions,
      L,
      onCleanup: (fn) => cleanups.push(fn),
      isDisposed: () => myGen !== mountGen,
      acceptSelectionSeq,
      registerSelectionHandler: (fn) => {
        activeSelectionHandler = fn
        return () => {
          if (activeSelectionHandler === fn) activeSelectionHandler = null
        }
      },
      takePendingSelection: () => {
        const cur = pendingSelection
        pendingSelection = null
        return cur
      },
    }

    switch (id) {
      case 'annotations':
        await renderAnnotationsPanel(ctx)
        break
      case 'translate':
        await renderTranslatePanel(ctx)
        break
      case 'record': {
        const pending = pendingRecordRegion
        pendingRecordRegion = null
        await renderRecordPanel(ctx, pending)
        break
      }
      case 'inspector':
        renderInspectorPanel(ctx)
        break
      case 'kernel':
        await renderKernelPanel(ctx)
        break
      case 'lab':
        renderLabPanel(ctx)
        break
      case 'proxy':
        await renderProxyPanel(ctx)
        break
      case 'webpanels':
        await renderWebPanelsPanel(ctx)
        break
      case 'history':
        await renderHistoryPanel(ctx)
        break
      case 'files':
        await renderFilesPanel(ctx)
        break
    }

    if (myGen === mountGen) {
      mountedTab = id
      mountingTab = null
    }
  }

  mountTabFn = mountTab

  tabbar.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-tab]')
    if (!btn) return
    void mountTab(btn.dataset.tab as SideTabId)
  })

  mdrBridge.on<MdrSettingsSnapshot>('settings:changed', (next) => {
    settings = next
    renderTabbar()
    const meta = SIDE_TABS.find((t) => t.id === activeTab)
    if (meta) titleEl.textContent = L(meta.titleZh, meta.titleEn)
  })

  await mountTab(activeTab, { force: true })
}

void main()
