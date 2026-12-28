/**
 * Typed RPC Bridge for mdr-browser WebUI <-> Chromium C++ Browser Process.
 *
 * Self-contained Chromium WebUI transport (zero dependency on chrome://resources/js/cr.js):
 * 1. Registers `window.cr.webUIResponse` & `window.cr.webUIListenerCallback` on `mdr://`
 *    and sends `chrome.send('mdr.rpc', [callbackId, method, params])` matching
 *    `MdrMessageHandler` (`ResolveJavascriptCallback` / `RejectJavascriptCallback` /
 *    `FireWebUIListener('mdr.event', payload)`).
 * 2. Transparently falls back to `localStorage` + dev mocks when running in `vite dev`.
 */

import {
  DEFAULT_FONT_CONFIG,
  DEFAULT_THEME_CONFIG,
  normalizeMdrFonts,
  type MdrFontConfig,
  type MdrThemeConfig,
  type MdrThemeMode,
} from './hct-theme'
import type { HubLayout } from './hub-layout'

// ── Chromium WebUI Global Declarations ──────────────────────────────────────

interface CrGlobal {
  sendWithPromise?: <T = unknown>(methodName: string, ...args: unknown[]) => Promise<T>
  webUIResponse?: (id: string, isSuccess: boolean, response: unknown) => void
  webUIListenerCallback?: (eventName: string, ...args: unknown[]) => void
  addWebUiListener?: (eventName: string, callback: (...args: unknown[]) => void) => { eventName: string; uid: number }
  removeWebUiListener?: (listener: { eventName: string; uid: number }) => boolean
}

declare global {
  interface Window {
    chrome?: {
      send?: (message: string, args?: unknown[]) => void
    }
    cr?: CrGlobal
  }
}

// ── Shared Data Contracts ───────────────────────────────────────────────────

export interface SitePreference {
  host: string
  zoom?: number
  videoRate?: number
  userAgent?: 'default' | 'desktop' | 'mobile'
  blockAutoplay?: boolean
  autoReader?: boolean
  containerId?: string | null
  godMode?: boolean
}

export interface MdrShieldsConfig {
  enabled: boolean
  cosmeticEnabled: boolean
  pausedHosts: string[]
  customRules: string
}

export interface MdrShellConfig {
  micaMode: 'mica' | 'mica_alt' | 'off'
  roundedViewport: boolean
  overlayScrollbar: boolean
  verticalTabs: boolean
  compactMode: boolean
  declutterContextMenu: boolean
}

export interface MdrMemorySaverConfig {
  enabled: boolean
  idleTimeoutMinutes: number
  allowlistHosts: string[]
  excludePinnedTabs: boolean
  excludeAudibleTabs: boolean
  fadeSleepingTabs: boolean
}

export interface MdrPageAgentConfig {
  superDrag: boolean
  mouseGestures: boolean
  vimNav: boolean
  videoGestures: boolean
  miniMenu: boolean
  dwellIndex: boolean
}

export interface MdrSettingsSnapshot {
  theme: MdrThemeConfig
  fonts: MdrFontConfig
  pageAgent?: MdrPageAgentConfig
  shields?: MdrShieldsConfig
  shell?: MdrShellConfig
  memorySaver?: MdrMemorySaverConfig
  locale: 'zh' | 'en'
  adaptiveTopbar: boolean
  stripTrackingParams: boolean
  hitokotoEnabled: boolean
  hitokotoMode: 'newtab' | 'daily'
  hitokotoSource: 'builtin' | 'online' | 'quotes' | 'local'
  customFonts: { name: string; path: string }[]
  chromeColors?: { toolbar?: string }
  hubLayout?: HubLayout
}

export interface AnnotationRecord {
  id: string
  docHash: string
  docUrl: string
  docTitle: string
  format: 'pdf' | 'epub' | 'markdown' | 'web' | 'txt'
  anchor: string
  quote: string
  note: string
  color: 'yellow' | 'green' | 'blue' | 'pink' | 'purple'
  createdAt: number
  updatedAt: number
}

export interface HistoryHit {
  url: string
  title: string
  snippet: string
  visitedAt: number
  parentUrl?: string | null
}

export interface WebPatchRecord {
  id: string
  hostPattern: string
  kind: 'css' | 'hide' | 'dom'
  selector?: string
  payload: string
  enabled: boolean
  updatedAt: number
}

export interface UserScriptRecord {
  id: string
  name: string
  namespace: string
  version: string
  matches: string[]
  runAt: 'document-start' | 'document-end' | 'document-idle'
  grants: string[]
  code: string
  enabled: boolean
  updatedAt: number
}

export interface ClippingRecord {
  id: string
  url: string
  textFragmentUrl: string
  title: string
  excerpt: string
  note?: string
  tags: string[]
  screenshotDataUrl?: string
  createdAt: number
}

export interface AnkiCard {
  id: string
  front: string
  back: string
  deck: string
  sourceUrl?: string
  ease: number
  intervalDays: number
  reps: number
  dueAt: number
}

export interface FeedRecord {
  id: string
  url: string
  title: string
  category: string
  lastFetchedAt: number
}

export interface FeedItem {
  id: string
  feedId: string
  title: string
  link: string
  summary: string
  publishedAt: number
  read: boolean
}

export interface BenchRecord {
  id: string
  test: 'reaction' | 'number' | 'verbal' | 'visual' | 'sequence' | 'chimp' | 'aim' | 'typing'
  score: number
  unit: string
  meta?: Record<string, unknown>
  createdAt: number
}

export interface CourseWorkspace {
  id: string
  name: string
  color: string
  tabs: { title: string; url: string }[]
  books: string[]
  updatedAt: number
}

export interface RoadmapNode {
  id: string
  domain: string
  title: string
  status: 'todo' | 'learning' | 'done'
  labId?: string
  bookRef?: string
  note?: string
  deps: string[]
}

export interface BookShelfEntry {
  path: string
  title: string
  author: string
  format: 'epub' | 'mobi' | 'azw3' | 'pdf' | 'md' | 'txt' | 'cbz'
  cover?: string
  cfi?: string
  fraction: number
  lastRead: number
}

export interface QuoteEntry {
  id: string
  text: string
  from: string
  category: string
  source: 'builtin' | 'user' | 'clipping'
}

export interface GlossaryRecord {
  term: string
  translation: string
  domain: string
  updatedAt?: number
}

export interface PendingSelectionTranslate {
  text?: string
  url?: string
  seq?: number
  timestampMs?: number
}

export interface AiProviderConfig {
  id: string
  name: string
  kind: 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'ollama' | 'custom'
  baseUrl: string
  model: string
  hasKey: boolean
  enabled: boolean
}

export interface AiRoutingConfig {
  translate: string
  reasoning: string
  summary: string
  cards: string
  fallback: string[]
}

export interface AiUsageSummary {
  totalPromptTokens: number
  totalCompletionTokens: number
  byProvider: Record<string, { requests: number; promptTokens: number; completionTokens: number }>
}

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mtimeMs: number
  ext: string
}

export interface CodeRunResult {
  stdout: string
  stderr: string
  exitCode: number
  durationMs: number
  engine: 'wasm' | 'native'
}

export interface BrowserTabInfo {
  id: number
  parentId?: number | null
  title: string
  url: string
  active: boolean
  pinned: boolean
  containerId?: string | null
  volume?: number
  audible?: boolean
  lastActiveAt: number
}

export interface XrayTraceSnapshot {
  url: string
  protocol: string
  dnsMs: number
  tcpMs: number
  tlsMs: number
  ttfbMs: number
  domInteractiveMs: number
  layoutPaintMs: number
  headers: Record<string, string>
  corsNotes: string[]
  cspNotes: string[]
  cacheNote: string
}

export interface ProxyStatus {
  running: boolean
  endpoint: string
  activeGroup: string
  activeNode: string
  uploadBps: number
  downloadBps: number
  nodes: { name: string; type: string; delayMs: number }[]
}

export interface MihomoCoreStatus {
  coreMode: 'builtin' | 'external'
  binaryFound: boolean
  wintunFound: boolean
  binaryPath: string
  homeDir: string
  running: boolean
  starting: boolean
  connected: boolean
  elevated: boolean
  pid: number
  version: string
  mode: 'rule' | 'global' | 'direct'
  mixedPort: number
  controllerPort: number
  endpoint: string
  browserProxy: boolean
  systemProxy: boolean
  tunEnabled: boolean
  allowLan: boolean
  ipv6: boolean
  autoStart: boolean
  keepAlive: boolean
  activeGroup: string
  activeNode: string
  activeNodeDelayMs: number
  uploadBps: number
  downloadBps: number
  uploadTotal: number
  downloadTotal: number
  connectionCount: number
  lastError?: string
}

export interface MihomoCoreSettingsPatch {
  coreMode?: 'builtin' | 'external'
  endpoint?: string
  secret?: string
  mixedPort?: number
  controllerPort?: number
  browserProxy?: boolean
  systemProxy?: boolean
  tunEnabled?: boolean
  allowLan?: boolean
  ipv6?: boolean
  autoStart?: boolean
  keepAlive?: boolean
}

export interface ContainerProfile {
  id: string
  name: string
  color: string
  domains: string[]
}

// ── Runtime Detection & Self-Contained Chromium WebUI Transport ─────────────

const isMdrScheme = (): boolean =>
  typeof window !== 'undefined' &&
  (window.location.protocol === 'mdr:' ||
    window.location.protocol === 'lab:' ||
    window.location.protocol === 'chrome:')

const isEmbeddedSubframe = (): boolean => {
  if (typeof window === 'undefined') return false
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}

export const isChromiumWebUI = (): boolean =>
  isMdrScheme() &&
  (typeof window.chrome?.send === 'function' || isEmbeddedSubframe())

function normalizeThemeConfig(theme?: Partial<MdrThemeConfig> | null): MdrThemeConfig {
  const rawMode = theme?.mode as string | undefined
  const mode: MdrThemeMode =
    rawMode === 'light' || rawMode === 'dark' || rawMode === 'paper' || rawMode === 'auto'
      ? rawMode
      : 'auto'
  return {
    ...DEFAULT_THEME_CONFIG,
    ...(theme ?? {}),
    mode,
  }
}

function normalizeSettingsSnapshot(res?: Partial<MdrSettingsSnapshot> | null): MdrSettingsSnapshot {
  return {
    ...DEFAULT_SETTINGS_SNAPSHOT,
    ...(res ?? {}),
    theme: normalizeThemeConfig(res?.theme),
    fonts: normalizeMdrFonts(res?.fonts),
    customFonts: Array.isArray(res?.customFonts) ? res.customFonts : DEFAULT_SETTINGS_SNAPSHOT.customFonts,
  }
}

type EventCallback = (payload: unknown) => void
const eventListeners = new Map<string, Set<EventCallback>>()
const pendingCallbacks = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
let rpcSeq = 0
let nativeBridgeInitialized = false

function forwardEventToChildIframes(channel: string, payload: unknown) {
  if (typeof document === 'undefined' || isEmbeddedSubframe()) return
  const frames = document.querySelectorAll('iframe')
  for (const frame of frames) {
    const src = frame.src || frame.getAttribute('src') || ''
    if (!src.startsWith('mdr://') && !src.startsWith('lab://')) continue
    try {
      frame.contentWindow?.postMessage({ __mdrIframeEvent: true, channel, payload }, '*')
    } catch {
      // Ignore detached or cross-origin frames
    }
  }
}

function dispatchLocalEvent(channel: string, payload: unknown) {
  const normalizedPayload =
    channel === 'settings:changed' && payload && typeof payload === 'object'
      ? normalizeSettingsSnapshot(payload as Partial<MdrSettingsSnapshot>)
      : payload

  const set = eventListeners.get(channel)
  if (set) {
    for (const fn of set) {
      try {
        fn(normalizedPayload)
      } catch (err) {
        console.error(`[mdr-bridge] listener error on ${channel}:`, err)
      }
    }
  }

  forwardEventToChildIframes(channel, normalizedPayload)
}

function ensureNativeBridge() {
  if (nativeBridgeInitialized || typeof window === 'undefined') return
  nativeBridgeInitialized = true

  window.addEventListener('mdr:event', (e: Event) => {
    const detail = (e as CustomEvent<{ channel?: string; payload?: unknown }>).detail
    if (detail?.channel) dispatchLocalEvent(detail.channel, detail.payload)
  })

  if (isEmbeddedSubframe()) {
    // Subframe inside an mdr:// parent (e.g. mdr://lab/?compact=1 inside mdr://sidepanel/):
    // receive proxied RPC responses and live event broadcasts from the top-level frame.
    window.addEventListener('message', (e: MessageEvent) => {
      const data = e.data
      if (!data || typeof data !== 'object') return
      const origin = typeof e.origin === 'string' ? e.origin : ''
      if (origin && !origin.startsWith('mdr://') && !origin.startsWith('lab://') && !origin.startsWith('chrome://')) {
        return
      }
      if (data.__mdrIframeRpcRes === true && typeof data.id === 'string') {
        const entry = pendingCallbacks.get(data.id)
        if (!entry) return
        pendingCallbacks.delete(data.id)
        if (data.ok) {
          entry.resolve(data.result)
        } else {
          entry.reject(new Error(typeof data.error === 'string' ? data.error : 'Iframe RPC failed'))
        }
      } else if (data.__mdrIframeEvent === true && typeof data.channel === 'string') {
        dispatchLocalEvent(data.channel, data.payload)
      }
    })
    return
  }

  // Ensure window.cr implements Chromium's WebUIMessageHandler callback hooks
  // even when mdr://* pages do not import chrome://resources/js/cr.js.
  const cr: CrGlobal = (window.cr = window.cr ?? {})
  const prevResponse = cr.webUIResponse
  cr.webUIResponse = (id: string, isSuccess: boolean, response: unknown) => {
    const entry = pendingCallbacks.get(id)
    if (entry) {
      pendingCallbacks.delete(id)
      if (isSuccess) entry.resolve(response)
      else entry.reject(typeof response === 'string' ? new Error(response) : response)
      return
    }
    prevResponse?.(id, isSuccess, response)
  }

  const prevListener = cr.webUIListenerCallback
  cr.webUIListenerCallback = (eventName: string, ...args: unknown[]) => {
    if (eventName === 'mdr.event' || eventName === 'mdr-event') {
      const evt = args[0] as { channel?: string; type?: string; payload?: unknown }
      const ch = evt?.channel ?? evt?.type
      if (ch) dispatchLocalEvent(ch, evt?.payload ?? evt)
    }
    prevListener?.(eventName, ...args)
  }

  // Top-level mdr:// frame: proxy RPC calls from embedded mdr:// / lab:// child iframes
  // because Chromium's WebUI::ResolveJavascriptCallback dispatches cr.webUIResponse only here.
  window.addEventListener('message', (e: MessageEvent) => {
    const data = e.data
    if (!data || typeof data !== 'object' || data.__mdrIframeRpc !== true) return
    const origin = typeof e.origin === 'string' ? e.origin : ''
    if (!origin.startsWith('mdr://') && !origin.startsWith('lab://')) return
    const source = e.source as Window | null
    if (!source || source === window || typeof data.id !== 'string' || typeof data.method !== 'string') return

    const id = data.id
    const method = data.method
    const params =
      data.params && typeof data.params === 'object' && !Array.isArray(data.params)
        ? (data.params as Record<string, unknown>)
        : {}

    void mdrBridge
      .raw(method, params)
      .then((result) => {
        try {
          source.postMessage({ __mdrIframeRpcRes: true, id, ok: true, result }, '*')
        } catch {
          // Child iframe navigated or detached
        }
      })
      .catch((err) => {
        try {
          source.postMessage(
            {
              __mdrIframeRpcRes: true,
              id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            '*',
          )
        } catch {
          // Child iframe navigated or detached
        }
      })
  })
}

export function onMdrEvent<T = unknown>(channel: string, cb: (payload: T) => void): () => void {
  ensureNativeBridge()
  let set = eventListeners.get(channel)
  if (!set) {
    set = new Set()
    eventListeners.set(channel, set)
  }
  const wrapped = cb as EventCallback
  set.add(wrapped)
  return () => {
    set?.delete(wrapped)
  }
}

function sendChromiumRpc<T>(method: string, params: Record<string, unknown>): Promise<T> {
  ensureNativeBridge()
  const callbackId = `mdr_rpc_${++rpcSeq}_${Date.now().toString(36)}`
  if (isEmbeddedSubframe()) {
    return new Promise<T>((resolve, reject) => {
      pendingCallbacks.set(callbackId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      })
      try {
        window.parent.postMessage({ __mdrIframeRpc: true, id: callbackId, method, params }, '*')
      } catch (err) {
        pendingCallbacks.delete(callbackId)
        reject(err)
      }
    })
  }
  return new Promise<T>((resolve, reject) => {
    pendingCallbacks.set(callbackId, {
      resolve: resolve as (v: unknown) => void,
      reject,
    })
    window.chrome!.send!('mdr.rpc', [callbackId, method, params])
  })
}

// ── Local Dev Storage Fallback ──────────────────────────────────────────────

const STORAGE_PREFIX = 'mdr_dev_v1:'

function readMock<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeMock<T>(key: string, value: T): T {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
  } catch {
    // Ignore storage quota errors in dev mode
  }
  return value
}

const DEFAULT_SETTINGS_SNAPSHOT: MdrSettingsSnapshot = {
  theme: DEFAULT_THEME_CONFIG,
  fonts: DEFAULT_FONT_CONFIG,
  locale: 'zh',
  adaptiveTopbar: true,
  stripTrackingParams: true,
  hitokotoEnabled: true,
  hitokotoMode: 'newtab',
  hitokotoSource: 'builtin',
  customFonts: [],
}

const BUILTIN_QUOTES: QuoteEntry[] = [
  { id: 'q1', text: 'Programs must be written for people to read, and only incidentally for machines to execute.', from: 'SICP', category: 'cs', source: 'builtin' },
  { id: 'q2', text: 'Simplicity is prerequisite for reliability.', from: 'Edsger W. Dijkstra', category: 'cs', source: 'builtin' },
  { id: 'q3', text: '他山之石，可以攻玉。', from: '诗经 · 小雅', category: 'classic', source: 'builtin' },
  { id: 'q4', text: 'Premature optimization is the root of all evil.', from: 'Donald Knuth', category: 'cs', source: 'builtin' },
  { id: 'q5', text: '知之为知之，不知为不知，是知也。', from: '论语', category: 'classic', source: 'builtin' },
]

const DEFAULT_ROADMAP: RoadmapNode[] = [
  { id: 'cs-bits', domain: 'Data Representation', title: 'IEEE-754 & Struct Alignment', status: 'learning', labId: 'bits', deps: [] },
  { id: 'cs-dsa', domain: 'Algorithms', title: 'Trees, Graphs & DP', status: 'todo', labId: 'dsa', deps: ['cs-bits'] },
  { id: 'cs-arch', domain: 'Computer Architecture', title: 'RV32I Pipeline & Cache', status: 'todo', labId: 'riscv', deps: ['cs-bits'] },
  { id: 'cs-os', domain: 'Operating Systems', title: 'Page Tables, TLB & Scheduling', status: 'todo', labId: 'os', deps: ['cs-arch'] },
  { id: 'cs-net', domain: 'Networking', title: 'TCP Congestion & CIDR', status: 'todo', labId: 'net', deps: ['cs-os'] },
  { id: 'cs-comp', domain: 'Compilers', title: 'Regex -> NFA -> DFA & AST', status: 'todo', labId: 'compiler', deps: ['cs-dsa'] },
  { id: 'cs-db', domain: 'Databases', title: 'B+ Tree & MVCC Isolation', status: 'todo', labId: 'db', deps: ['cs-dsa', 'cs-os'] },
  { id: 'cs-dist', domain: 'Distributed Systems', title: 'Raft & Consistent Hashing', status: 'todo', labId: 'dist', deps: ['cs-net'] },
]

async function invoke<T>(method: string, params: Record<string, unknown>, mockFn: () => T | Promise<T>): Promise<T> {
  if (isChromiumWebUI()) {
    return sendChromiumRpc<T>(method, params)
  }
  return await mockFn()
}

export type MdrShaderPreset =
  | 'none'
  | 'eink'
  | 'crt'
  | 'frosted'
  | 'protanopia'
  | 'deuteranopia'
  | 'tritanopia'
  | 'daltonize-protan'
  | 'daltonize-deutan'
  | 'daltonize-tritan'
  | 'warm-paper'

export const MDR_SHADER_IDS: Record<MdrShaderPreset, number> = {
  none: 0,
  eink: 1,
  crt: 2,
  frosted: 3,
  protanopia: 4,
  deuteranopia: 5,
  tritanopia: 6,
  'daltonize-protan': 7,
  'daltonize-deutan': 8,
  'daltonize-tritan': 9,
  'warm-paper': 10,
}

// ── Public Typed Bridge API ─────────────────────────────────────────────────

export interface RecordPendingRegion {
  shape: 'rect' | 'lasso' | 'element'
  rect: { x: number; y: number; width: number; height: number }
  polygon?: [number, number][]
  vw: number
  vh: number
  mode?: 'region' | 'timelapse'
  tabId?: number
  sourceUrl?: string
  sourceTitle?: string
  seq?: number
}

export interface RecordStatusPayload {
  active: boolean
  paused?: boolean
  elapsedSec?: number
  mode?: 'normal' | 'region' | 'timelapse'
  frames?: number
  badge?: string
}

export interface RecordTabInfo {
  tabId: number
  title: string
  url: string
  active: boolean
}

export interface RecordSaveResult {
  ok: boolean
  path?: string
  filename?: string
  sizeBytes?: number
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

export const mdrBridge = {
  isNative: isChromiumWebUI,
  on: onMdrEvent,

  /** Raw low-level send for custom native hooks. */
  raw<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>(method, params, () => null as T)
  },

  // ── 1. settings ──────────────────────────────────────────────────────────
  settings: {
    async getAll(): Promise<MdrSettingsSnapshot> {
      const res = await invoke<Partial<MdrSettingsSnapshot>>('settings.getAll', {}, () =>
        readMock<Partial<MdrSettingsSnapshot>>('settings', {}),
      )
      return normalizeSettingsSnapshot(res)
    },
    async update(patch: Partial<MdrSettingsSnapshot>): Promise<MdrSettingsSnapshot> {
      const res = await invoke<Partial<MdrSettingsSnapshot>>('settings.update', { patch }, async () => {
        const cur = await mdrBridge.settings.getAll()
        const next: MdrSettingsSnapshot = {
          ...cur,
          ...patch,
          theme: normalizeThemeConfig({ ...cur.theme, ...patch.theme }),
          fonts: normalizeMdrFonts({ ...cur.fonts, ...patch.fonts }),
        }
        writeMock('settings', next)
        dispatchLocalEvent('settings:changed', next)
        return next
      })
      return normalizeSettingsSnapshot(res)
    },
    async getTheme(): Promise<MdrThemeConfig> {
      const res = await invoke<Partial<MdrThemeConfig>>(
        'settings.getTheme',
        {},
        async () => (await mdrBridge.settings.getAll()).theme,
      )
      return normalizeThemeConfig(res)
    },
    async setTheme(theme: Partial<MdrThemeConfig>): Promise<MdrThemeConfig> {
      const res = await invoke<Partial<MdrThemeConfig>>('settings.setTheme', { theme }, async () => {
        const cur = await mdrBridge.settings.getAll()
        const next = normalizeThemeConfig({ ...cur.theme, ...theme })
        await mdrBridge.settings.update({ theme: next })
        return next
      })
      return normalizeThemeConfig(res)
    },
    async getFonts(): Promise<MdrFontConfig> {
      const res = await invoke<Partial<MdrFontConfig>>(
        'settings.getFonts',
        {},
        async () => (await mdrBridge.settings.getAll()).fonts,
      )
      return normalizeMdrFonts(res)
    },
    async setFonts(fonts: Partial<MdrFontConfig>): Promise<MdrFontConfig> {
      const res = await invoke<Partial<MdrFontConfig>>('settings.setFonts', { fonts }, async () => {
        const cur = await mdrBridge.settings.getAll()
        const next = normalizeMdrFonts({ ...cur.fonts, ...fonts })
        await mdrBridge.settings.update({ fonts: next })
        return next
      })
      return normalizeMdrFonts(res)
    },
    importCustomFont(): Promise<{ name: string; path: string } | null> {
      return invoke('settings.importCustomFont', {}, () => null)
    },
    getSitePrefs(host: string): Promise<SitePreference> {
      return invoke('settings.getSitePrefs', { host }, () => {
        const all = readMock<Record<string, SitePreference>>('sitePrefs', {})
        return all[host] ?? { host }
      })
    },
    setSitePrefs(pref: SitePreference): Promise<SitePreference> {
      return invoke('settings.setSitePrefs', { pref }, () => {
        const all = readMock<Record<string, SitePreference>>('sitePrefs', {})
        all[pref.host] = { ...all[pref.host], ...pref }
        writeMock('sitePrefs', all)
        return all[pref.host]
      })
    },
  },

  // ── 2. db (Local SQLite-backed knowledge & browser store) ────────────────
  db: {
    annotations: {
      list(docHash?: string): Promise<AnnotationRecord[]> {
        return invoke('db.annotations.list', { docHash }, () => {
          const items = readMock<AnnotationRecord[]>('annotations', [])
          return docHash ? items.filter((a) => a.docHash === docHash) : items
        })
      },
      upsert(item: AnnotationRecord): Promise<AnnotationRecord> {
        return invoke('db.annotations.upsert', { item }, () => {
          const items = readMock<AnnotationRecord[]>('annotations', [])
          const next = [item, ...items.filter((a) => a.id !== item.id)]
          writeMock('annotations', next)
          return item
        })
      },
      remove(id: string): Promise<void> {
        return invoke('db.annotations.remove', { id }, () => {
          writeMock('annotations', readMock<AnnotationRecord[]>('annotations', []).filter((a) => a.id !== id))
        })
      },
      exportMarkdown(docHash?: string): Promise<string> {
        return invoke('db.annotations.exportMarkdown', { docHash }, async () => {
          const list = await mdrBridge.db.annotations.list(docHash)
          return list.map((a) => `> ${a.quote}\n\n${a.note ? `${a.note}\n\n` : ''}— ${a.docTitle}`).join('\n\n---\n\n')
        })
      },
    },

    history: {
      searchFts(query: string, limit = 30): Promise<HistoryHit[]> {
        return invoke('db.history.searchFts', { query, limit }, () => {
          const q = query.trim().toLowerCase()
          const items = readMock<HistoryHit[]>('history', [])
          if (!q) return items.slice(0, limit)
          return items
            .filter((h) => h.title.toLowerCase().includes(q) || h.snippet.toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
            .slice(0, limit)
        })
      },
      indexPage(entry: HistoryHit): Promise<void> {
        return invoke('db.history.indexPage', { entry }, () => {
          const items = readMock<HistoryHit[]>('history', []).filter((h) => h.url !== entry.url)
          writeMock('history', [entry, ...items].slice(0, 500))
        })
      },
    },

    patches: {
      list(host?: string): Promise<WebPatchRecord[]> {
        return invoke('db.patches.list', { host }, () => {
          const items = readMock<WebPatchRecord[]>('patches', [])
          return host ? items.filter((p) => p.hostPattern === host || p.hostPattern === '*') : items
        })
      },
      upsert(patch: WebPatchRecord): Promise<WebPatchRecord> {
        return invoke('db.patches.upsert', { patch }, () => {
          const items = readMock<WebPatchRecord[]>('patches', []).filter((p) => p.id !== patch.id)
          writeMock('patches', [patch, ...items])
          return patch
        })
      },
      remove(id: string): Promise<void> {
        return invoke('db.patches.remove', { id }, () => {
          writeMock('patches', readMock<WebPatchRecord[]>('patches', []).filter((p) => p.id !== id))
        })
      },
    },

    scripts: {
      list(): Promise<UserScriptRecord[]> {
        return invoke('db.scripts.list', {}, () => readMock<UserScriptRecord[]>('scripts', []))
      },
      upsert(script: UserScriptRecord): Promise<UserScriptRecord> {
        return invoke('db.scripts.upsert', { script }, () => {
          const items = readMock<UserScriptRecord[]>('scripts', []).filter((s) => s.id !== script.id)
          writeMock('scripts', [script, ...items])
          return script
        })
      },
      remove(id: string): Promise<void> {
        return invoke('db.scripts.remove', { id }, () => {
          writeMock('scripts', readMock<UserScriptRecord[]>('scripts', []).filter((s) => s.id !== id))
        })
      },
      toggle(id: string, enabled: boolean): Promise<void> {
        return invoke('db.scripts.toggle', { id, enabled }, () => {
          const items = readMock<UserScriptRecord[]>('scripts', []).map((s) => (s.id === id ? { ...s, enabled } : s))
          writeMock('scripts', items)
        })
      },
    },

    clippings: {
      list(): Promise<ClippingRecord[]> {
        return invoke('db.clippings.list', {}, () => readMock<ClippingRecord[]>('clippings', []))
      },
      add(clip: ClippingRecord): Promise<ClippingRecord> {
        return invoke('db.clippings.add', { clip }, () => {
          const items = readMock<ClippingRecord[]>('clippings', [])
          writeMock('clippings', [clip, ...items])
          return clip
        })
      },
      remove(id: string): Promise<void> {
        return invoke('db.clippings.remove', { id }, () => {
          writeMock('clippings', readMock<ClippingRecord[]>('clippings', []).filter((c) => c.id !== id))
        })
      },
    },

    anki: {
      listDue(limit = 20): Promise<AnkiCard[]> {
        return invoke('db.anki.listDue', { limit }, () => {
          const now = Date.now()
          return readMock<AnkiCard[]>('anki', []).filter((c) => c.dueAt <= now).slice(0, limit)
        })
      },
      listAll(): Promise<AnkiCard[]> {
        return invoke('db.anki.listAll', {}, () => readMock<AnkiCard[]>('anki', []))
      },
      upsert(card: AnkiCard): Promise<AnkiCard> {
        return invoke('db.anki.upsert', { card }, () => {
          const items = readMock<AnkiCard[]>('anki', []).filter((c) => c.id !== card.id)
          writeMock('anki', [card, ...items])
          return card
        })
      },
      review(id: string, grade: 1 | 2 | 3 | 4): Promise<AnkiCard | null> {
        return invoke('db.anki.review', { id, grade }, () => {
          const items = readMock<AnkiCard[]>('anki', [])
          const card = items.find((c) => c.id === id)
          if (!card) return null
          const nextEase = Math.max(1.3, card.ease + (0.1 - (4 - grade) * (0.08 + (4 - grade) * 0.02)))
          const nextInterval = grade === 1 ? 1 : card.reps === 0 ? 1 : card.reps === 1 ? 6 : Math.round(card.intervalDays * nextEase)
          const updated: AnkiCard = {
            ...card,
            ease: nextEase,
            intervalDays: nextInterval,
            reps: grade === 1 ? 0 : card.reps + 1,
            dueAt: Date.now() + nextInterval * 86_400_000,
          }
          writeMock('anki', items.map((c) => (c.id === id ? updated : c)))
          return updated
        })
      },
    },

    feeds: {
      listFeeds(): Promise<FeedRecord[]> {
        return invoke('db.feeds.listFeeds', {}, () => readMock<FeedRecord[]>('feeds', []))
      },
      addFeed(feed: FeedRecord): Promise<FeedRecord> {
        return invoke('db.feeds.addFeed', { feed }, () => {
          const items = readMock<FeedRecord[]>('feeds', []).filter((f) => f.id !== feed.id)
          writeMock('feeds', [feed, ...items])
          return feed
        })
      },
      removeFeed(id: string): Promise<void> {
        return invoke('db.feeds.removeFeed', { id }, () => {
          writeMock('feeds', readMock<FeedRecord[]>('feeds', []).filter((f) => f.id !== id))
        })
      },
      listItems(feedId?: string): Promise<FeedItem[]> {
        return invoke('db.feeds.listItems', { feedId }, () => {
          const items = readMock<FeedItem[]>('feedItems', [])
          return feedId ? items.filter((i) => i.feedId === feedId) : items
        })
      },
      markRead(id: string, read = true): Promise<void> {
        return invoke('db.feeds.markRead', { id, read }, () => {
          writeMock('feedItems', readMock<FeedItem[]>('feedItems', []).map((i) => (i.id === id ? { ...i, read } : i)))
        })
      },
    },

    bench: {
      record(entry: BenchRecord): Promise<BenchRecord> {
        return invoke('db.bench.record', { entry }, () => {
          const items = readMock<BenchRecord[]>('bench', [])
          writeMock('bench', [entry, ...items].slice(0, 1000))
          return entry
        })
      },
      history(test?: BenchRecord['test']): Promise<BenchRecord[]> {
        return invoke('db.bench.history', { test }, () => {
          const items = readMock<BenchRecord[]>('bench', [])
          return test ? items.filter((b) => b.test === test) : items
        })
      },
    },

    workspaces: {
      list(): Promise<CourseWorkspace[]> {
        return invoke('db.workspaces.list', {}, () => readMock<CourseWorkspace[]>('workspaces', []))
      },
      save(ws: CourseWorkspace): Promise<CourseWorkspace> {
        return invoke('db.workspaces.save', { ws }, () => {
          const items = readMock<CourseWorkspace[]>('workspaces', []).filter((w) => w.id !== ws.id)
          writeMock('workspaces', [ws, ...items])
          return ws
        })
      },
      remove(id: string): Promise<void> {
        return invoke('db.workspaces.remove', { id }, () => {
          writeMock('workspaces', readMock<CourseWorkspace[]>('workspaces', []).filter((w) => w.id !== id))
        })
      },
    },

    roadmap: {
      getGraph(): Promise<RoadmapNode[]> {
        return invoke('db.roadmap.getGraph', {}, () => readMock<RoadmapNode[]>('roadmap', DEFAULT_ROADMAP))
      },
      setNodeStatus(id: string, status: RoadmapNode['status']): Promise<RoadmapNode[]> {
        return invoke('db.roadmap.setNodeStatus', { id, status }, () => {
          const items = readMock<RoadmapNode[]>('roadmap', DEFAULT_ROADMAP).map((n) => (n.id === id ? { ...n, status } : n))
          return writeMock('roadmap', items)
        })
      },
      upsertNode(node: RoadmapNode): Promise<RoadmapNode[]> {
        return invoke('db.roadmap.upsertNode', { node }, () => {
          const items = readMock<RoadmapNode[]>('roadmap', DEFAULT_ROADMAP)
          const exists = items.some((n) => n.id === node.id)
          const next = exists ? items.map((n) => (n.id === node.id ? node : n)) : [...items, node]
          return writeMock('roadmap', next)
        })
      },
    },

    books: {
      list(): Promise<BookShelfEntry[]> {
        return invoke('db.books.list', {}, () => readMock<BookShelfEntry[]>('books', []))
      },
      upsert(book: BookShelfEntry): Promise<BookShelfEntry> {
        return invoke('db.books.upsert', { book }, () => {
          const items = readMock<BookShelfEntry[]>('books', []).filter((b) => b.path !== book.path)
          writeMock('books', [book, ...items].slice(0, 100))
          return book
        })
      },
      remove(path: string): Promise<void> {
        return invoke('db.books.remove', { path }, () => {
          writeMock('books', readMock<BookShelfEntry[]>('books', []).filter((b) => b.path !== path))
        })
      },
    },

    quotes: {
      list(): Promise<QuoteEntry[]> {
        return invoke('db.quotes.list', {}, () => readMock<QuoteEntry[]>('quotes', BUILTIN_QUOTES))
      },
      add(quote: QuoteEntry): Promise<QuoteEntry> {
        return invoke('db.quotes.add', { quote }, () => {
          const items = readMock<QuoteEntry[]>('quotes', BUILTIN_QUOTES)
          writeMock('quotes', [quote, ...items])
          return quote
        })
      },
      random(): Promise<QuoteEntry> {
        return invoke('db.quotes.random', {}, () => {
          const items = readMock<QuoteEntry[]>('quotes', BUILTIN_QUOTES)
          return items[Math.floor(Math.random() * items.length)] ?? BUILTIN_QUOTES[0]
        })
      },
    },

    glossary: {
      list(): Promise<GlossaryRecord[]> {
        return invoke('db.glossary.list', {}, () => readMock<GlossaryRecord[]>('glossary', []))
      },
      upsert(entry: { term: string; translation: string; domain?: string }): Promise<GlossaryRecord> {
        const normalized = {
          term: entry.term.trim(),
          translation: entry.translation.trim(),
          domain: (entry.domain || 'general').trim() || 'general',
        }
        return invoke('db.glossary.upsert', { entry: normalized }, () => {
          const items = readMock<GlossaryRecord[]>('glossary', []).filter(
            (g) => g.term.toLowerCase() !== normalized.term.toLowerCase(),
          )
          const saved: GlossaryRecord = { ...normalized, updatedAt: Date.now() }
          writeMock('glossary', [...items, saved].sort((a, b) => a.term.localeCompare(b.term)))
          dispatchLocalEvent('glossary:changed', {})
          return saved
        })
      },
      remove(term: string): Promise<void> {
        return invoke('db.glossary.remove', { term }, () => {
          writeMock(
            'glossary',
            readMock<GlossaryRecord[]>('glossary', []).filter((g) => g.term !== term),
          )
          dispatchLocalEvent('glossary:changed', {})
        })
      },
    },

    preferences: {
      async get<T = unknown>(key: string, fallback: T): Promise<T> {
        const res = await invoke<T | null | undefined>('db.preferences.get', { key }, () =>
          readMock<T>(`pref:${key}`, fallback),
        )
        return res ?? fallback
      },
      set<T = unknown>(key: string, value: T): Promise<void> {
        return invoke('db.preferences.set', { key, value }, () => {
          writeMock(`pref:${key}`, value)
        })
      },
    },

    sitePrefs: {
      get(host: string): Promise<SitePreference> {
        return mdrBridge.settings.getSitePrefs(host)
      },
      set(pref: SitePreference): Promise<SitePreference> {
        return mdrBridge.settings.setSitePrefs(pref)
      },
      async delete(host: string): Promise<void> {
        if (isChromiumWebUI()) {
          try {
            await sendChromiumRpc('db.sitePrefs.delete', { host })
            return
          } catch {
            // Safe fallback to neutral defaults if backend lacks db.sitePrefs.delete
            await mdrBridge.settings.setSitePrefs({
              host,
              zoom: 1,
              videoRate: 1,
              userAgent: 'default',
              blockAutoplay: false,
              autoReader: false,
              containerId: null,
              godMode: false,
            })
            return
          }
        }
        const all = readMock<Record<string, SitePreference>>('sitePrefs', {})
        delete all[host]
        writeMock('sitePrefs', all)
      },
    },

    containers: {
      list(): Promise<ContainerProfile[]> {
        return mdrBridge.browser.containers.list()
      },
      upsert(profile: ContainerProfile): Promise<ContainerProfile[]> {
        return mdrBridge.browser.containers.upsert(profile)
      },
      delete(id: string): Promise<ContainerProfile[]> {
        return mdrBridge.browser.containers.delete(id)
      },
    },
  },

  // ── 3. ai (BYOK encrypted provider gateway & streaming) ──────────────────
  ai: {
    listProviders(): Promise<AiProviderConfig[]> {
      return invoke('ai.listProviders', {}, () =>
        readMock<AiProviderConfig[]>('aiProviders', [
          {
            id: 'ollama-local',
            name: 'Local Ollama',
            kind: 'ollama',
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'qwen2.5:7b',
            hasKey: false,
            enabled: true,
          },
        ]),
      )
    },
    saveProvider(provider: AiProviderConfig, apiKey?: string): Promise<AiProviderConfig> {
      return invoke('ai.saveProvider', { provider, apiKey }, () => {
        const saved: AiProviderConfig = { ...provider, hasKey: Boolean(apiKey || provider.hasKey) }
        const items = readMock<AiProviderConfig[]>('aiProviders', []).filter((p) => p.id !== saved.id)
        writeMock('aiProviders', [saved, ...items])
        return saved
      })
    },
    removeProvider(id: string): Promise<void> {
      return invoke('ai.removeProvider', { id }, () => {
        writeMock('aiProviders', readMock<AiProviderConfig[]>('aiProviders', []).filter((p) => p.id !== id))
      })
    },
    getRouting(): Promise<AiRoutingConfig> {
      return invoke('ai.getRouting', {}, () =>
        readMock<AiRoutingConfig>('aiRouting', {
          translate: 'ollama-local',
          reasoning: 'ollama-local',
          summary: 'ollama-local',
          cards: 'ollama-local',
          fallback: [],
        }),
      )
    },
    setRouting(routing: AiRoutingConfig): Promise<AiRoutingConfig> {
      return invoke('ai.setRouting', { routing }, () => writeMock('aiRouting', routing))
    },
    getUsage(): Promise<AiUsageSummary> {
      return invoke('ai.getUsage', {}, () =>
        readMock<AiUsageSummary>('aiUsage', { totalPromptTokens: 0, totalCompletionTokens: 0, byProvider: {} }),
      )
    },
    chat(req: {
      task?: keyof Omit<AiRoutingConfig, 'fallback'>
      providerId?: string
      messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
      streamId?: string
    }): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
      return invoke('ai.chat', req, () => ({
        text: '[mdr dev mock] Connect a provider in mdr://ai or run inside mdr-browser.',
        promptTokens: 0,
        completionTokens: 0,
      }))
    },
    translate(req: {
      text: string
      targetLang?: string
      glossary?: Record<string, string>
    }): Promise<{ translated: string; cached: boolean }> {
      return invoke('ai.translate', req, () => ({ translated: req.text, cached: false }))
    },
    consumePendingSelection(): Promise<PendingSelectionTranslate | null> {
      return invoke('ai.consumePendingSelection', {}, () => null)
    },
  },

  // ── 4. fs (Local filesystem, watcher, compiler runner, clipboard) ────────
  fs: {
    listDir(dirPath: string): Promise<DirEntry[]> {
      return invoke('fs.listDir', { dirPath }, () => [])
    },
    watchFile(filePath: string): Promise<{ watchId: string }> {
      return invoke('fs.watchFile', { filePath }, () => ({ watchId: `mock:${filePath}` }))
    },
    unwatchFile(watchId: string): Promise<void> {
      return invoke('fs.unwatchFile', { watchId }, () => {})
    },
    readFileUrl(filePath: string): Promise<string> {
      return invoke('fs.readFileUrl', { filePath }, () => filePath)
    },
    readText(filePath: string, encoding?: string): Promise<{ text: string; detectedEncoding: string }> {
      return invoke('fs.readText', { filePath, encoding }, () => ({ text: '', detectedEncoding: 'utf-8' }))
    },
    openFileDialog(filters?: string[]): Promise<string | null> {
      return invoke('fs.openFileDialog', { filters }, () => null)
    },
    runCode(req: { language: string; code: string; stdin?: string }): Promise<CodeRunResult> {
      return invoke('fs.runCode', req, () => ({
        stdout: '',
        stderr: 'Native compiler runner requires mdr-browser host process.',
        exitCode: 1,
        durationMs: 0,
        engine: 'native',
      }))
    },
    recentFiles(limit = 5): Promise<DirEntry[]> {
      return invoke('fs.recentFiles', { limit }, () => [])
    },
    clipboard(): Promise<{ text?: string; imageDataUrl?: string }> {
      return invoke('fs.clipboard', {}, async () => {
        try {
          return { text: await navigator.clipboard.readText() }
        } catch {
          return {}
        }
      })
    },
    copyText(text: string): Promise<void> {
      return invoke('fs.copyText', { text }, async () => {
        await navigator.clipboard?.writeText(text).catch(() => {})
      })
    },
    fetchRemote(
      url: string,
      opts?: { userAgent?: string; headers?: Record<string, string>; timeoutMs?: number },
    ): Promise<{
      ok: boolean
      status: number
      contentType: string
      headers?: Record<string, string>
      base64: string
      size: number
      error?: string
    }> {
      return invoke('fs.fetchRemote', { url, ...(opts ?? {}) }, async () => {
        try {
          const reqHeaders: Record<string, string> = { ...(opts?.headers ?? {}) }
          if (opts?.userAgent) reqHeaders['User-Agent'] = opts.userAgent
          const res = await fetch(url, { headers: reqHeaders })
          const buf = new Uint8Array(await res.arrayBuffer())
          let bin = ''
          for (let i = 0; i < buf.length; i += 0x8000) {
            bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
          }
          const respHeaders: Record<string, string> = {}
          res.headers.forEach((v, k) => {
            respHeaders[k.toLowerCase()] = v
          })
          return {
            ok: res.ok,
            status: res.status,
            contentType: res.headers.get('content-type') || 'application/octet-stream',
            headers: respHeaders,
            base64: btoa(bin),
            size: buf.byteLength,
          }
        } catch (err) {
          return {
            ok: false,
            status: 0,
            contentType: '',
            headers: {},
            base64: '',
            size: 0,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      })
    },
  },

  // ── 5. browser (Chromium kernel, tabs, xray, proxy, dilation, shaders) ───
  browser: {
    tabs(): Promise<BrowserTabInfo[]> {
      return invoke('browser.tabs', {}, () => [
        { id: 1, title: 'mdr://home', url: 'mdr://home', active: true, pinned: false, lastActiveAt: Date.now() },
      ])
    },
    openUrl(url: string, opts?: { background?: boolean; glance?: boolean; split?: boolean }): Promise<void> {
      return invoke('browser.openUrl', { url, ...opts }, () => {
        if (url.startsWith('mdr://')) {
          const page = url.slice('mdr://'.length).split('/')[0]
          window.location.href = `/${page}.html`
        } else {
          window.open(url, '_blank', 'noopener')
        }
      })
    },
    commands(): Promise<{ id: string; label: string; shortcut?: string; category: string }[]> {
      return invoke('browser.commands', {}, () => [
        { id: 'open.reader', label: 'Open Reader', shortcut: 'Ctrl+O', category: 'Navigation' },
        { id: 'open.lab', label: 'Open CS Lab', category: 'Study' },
        { id: 'toggle.readerMode', label: 'Toggle Reader View', shortcut: 'Alt+R', category: 'Page' },
        { id: 'toggle.godMode', label: 'Toggle God Mode', shortcut: 'Alt+G', category: 'Page' },
        { id: 'capture.full', label: 'Capture Full Page', shortcut: 'Alt+Shift+1', category: 'Capture' },
        { id: 'capture.visible', label: 'Capture Visible Area', shortcut: 'Alt+Shift+3', category: 'Capture' },
        { id: 'capture.area', label: 'Capture Area / DOM', shortcut: 'Alt+Shift+4', category: 'Capture' },
      ])
    },
    runCommand(commandId: string, args?: Record<string, unknown>): Promise<void> {
      return invoke('browser.runCommand', { commandId, args }, () => {
        dispatchLocalEvent('browser:command', { commandId, args })
      })
    },
    capture(
      mode: 'full' | 'visible' | 'area' | 'allTabs' | 'recordArea' | 'timelapseArea' | 'openRecord',
      format: 'png' | 'pdf' = 'png',
    ): Promise<{ ok: boolean; path?: string; pending?: boolean }> {
      return invoke('browser.capture', { mode, format }, () => ({ ok: false }))
    },
    xray(tabId?: number): Promise<XrayTraceSnapshot> {
      return invoke('browser.xray', { tabId }, () => ({
        url: window.location.href,
        protocol: 'mdr/local',
        dnsMs: 0,
        tcpMs: 0,
        tlsMs: 0,
        ttfbMs: 1.2,
        domInteractiveMs: 14.5,
        layoutPaintMs: 6.8,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        corsNotes: ['Same-origin mdr:// internal resource'],
        cspNotes: ['Self-contained WebUI CSP active'],
        cacheNote: 'Served from mdr_assets.zip memory cache',
      }))
    },
    proxy: {
      status(): Promise<ProxyStatus> {
        return invoke('browser.proxy.status', {}, () => ({
          running: false,
          endpoint: 'http://127.0.0.1:9090',
          activeGroup: 'Proxy',
          activeNode: 'DIRECT',
          uploadBps: 0,
          downloadBps: 0,
          nodes: [{ name: 'DIRECT', type: 'Direct', delayMs: 0 }],
        }))
      },
      selectNode(group: string, node: string): Promise<void> {
        return invoke('browser.proxy.selectNode', { group, node }, () => {})
      },
      testDelay(node: string): Promise<{ delayMs: number }> {
        return invoke('browser.proxy.testDelay', { node }, () => ({ delayMs: -1 }))
      },
      coreStatus(): Promise<MihomoCoreStatus> {
        return invoke('proxy.core.status', {}, () => ({
          coreMode: 'builtin',
          binaryFound: false,
          wintunFound: false,
          binaryPath: '',
          homeDir: '',
          running: false,
          starting: false,
          connected: false,
          elevated: false,
          pid: 0,
          version: '',
          mode: 'rule',
          mixedPort: 17890,
          controllerPort: 19090,
          endpoint: 'http://127.0.0.1:19090',
          browserProxy: true,
          systemProxy: false,
          tunEnabled: false,
          allowLan: false,
          ipv6: false,
          autoStart: false,
          keepAlive: true,
          activeGroup: 'Proxy',
          activeNode: 'DIRECT',
          activeNodeDelayMs: -1,
          uploadBps: 0,
          downloadBps: 0,
          uploadTotal: 0,
          downloadTotal: 0,
          connectionCount: 0,
        }))
      },
      coreStart(opts?: { yaml?: string; tun?: boolean }): Promise<MihomoCoreStatus> {
        return invoke('proxy.core.start', opts ?? {}, () => mdrBridge.browser.proxy.coreStatus())
      },
      coreStop(): Promise<MihomoCoreStatus> {
        return invoke('proxy.core.stop', {}, () => mdrBridge.browser.proxy.coreStatus())
      },
      coreRestart(): Promise<MihomoCoreStatus> {
        return invoke('proxy.core.restart', {}, () => mdrBridge.browser.proxy.coreStatus())
      },
      coreApplyYaml(
        yaml: string,
        startIfStopped = true,
      ): Promise<{ ok: boolean; status: number; error?: string; coreStatus?: MihomoCoreStatus }> {
        return invoke('proxy.core.applyYaml', { yaml, startIfStopped }, () => ({
          ok: false,
          status: 0,
          error: 'Dev mode: native Mihomo core unavailable',
        }))
      },
      coreUpdateSettings(patch: MihomoCoreSettingsPatch): Promise<MihomoCoreStatus> {
        return invoke('proxy.core.updateSettings', patch as Record<string, unknown>, () =>
          mdrBridge.browser.proxy.coreStatus(),
        )
      },
      coreLogs(): Promise<{ logs: string }> {
        return invoke('proxy.core.logs', {}, () => ({ logs: '' }))
      },
      coreCopyEnv(shell: 'powershell' | 'cmd' | 'bash' = 'powershell'): Promise<{ command: string }> {
        return invoke('proxy.core.copyEnv', { shell }, () => ({ command: '' }))
      },
    },
    setDilation(rate: number): Promise<{ rate: number }> {
      return invoke('browser.setDilation', { rate }, () => ({ rate }))
    },
    setShader(preset: MdrShaderPreset, intensity = 1.0): Promise<void> {
      return invoke('browser.setShader', { preset, presetId: MDR_SHADER_IDS[preset], intensity }, () => {})
    },
    setHud(enabled: boolean): Promise<void> {
      return invoke('browser.setHud', { enabled }, () => {})
    },
    setAudio(req: { tabId: number; volume: number; voiceBoost?: boolean; denoise?: boolean }): Promise<void> {
      return invoke('browser.setAudio', req, () => {})
    },
    containers: {
      list(): Promise<ContainerProfile[]> {
        return invoke('browser.containers.list', {}, () =>
          readMock<ContainerProfile[]>('containers', [
            { id: 'personal', name: 'Personal', color: '#1A73E8', domains: [] },
            { id: 'study', name: 'Study', color: '#188038', domains: [] },
            { id: 'work', name: 'Work', color: '#E37400', domains: [] },
          ]),
        )
      },
      upsert(profile: ContainerProfile): Promise<ContainerProfile[]> {
        return invoke('browser.containers.upsert', { profile }, () => {
          const items = readMock<ContainerProfile[]>('containers', []).filter((c) => c.id !== profile.id)
          return writeMock('containers', [...items, profile])
        })
      },
      async delete(id: string): Promise<ContainerProfile[]> {
        if (isChromiumWebUI()) {
          try {
            const list = await sendChromiumRpc<ContainerProfile[]>('browser.containers.delete', { id })
            if (Array.isArray(list)) return list
          } catch {
            try {
              const list = await sendChromiumRpc<ContainerProfile[]>('db.containers.delete', { id })
              if (Array.isArray(list)) return list
            } catch {
              // Fall through to refresh current list
            }
          }
          return mdrBridge.browser.containers.list()
        }
        const items = readMock<ContainerProfile[]>('containers', [
          { id: 'personal', name: 'Personal', color: '#1A73E8', domains: [] },
          { id: 'study', name: 'Study', color: '#188038', domains: [] },
          { id: 'work', name: 'Work', color: '#E37400', domains: [] },
        ]).filter((c) => c.id !== id)
        return writeMock('containers', items)
      },
    },
    openPipDom(selector?: string): Promise<void> {
      return invoke('browser.openPipDom', { selector }, () => {})
    },
    toggleGodMode(enabled: boolean): Promise<void> {
      return invoke('browser.toggleGodMode', { enabled }, () => {})
    },
  },

  record: {
    getPendingRegion(): Promise<{ pending?: RecordPendingRegion | null }> {
      return invoke('record.getPendingRegion', {}, () => ({ pending: null }))
    },
    getStatus(): Promise<RecordStatusPayload> {
      return invoke('record.getStatus', {}, () => ({ active: false }))
    },
    setStatus(status: RecordStatusPayload): Promise<boolean> {
      return invoke('record.setStatus', status as unknown as Record<string, unknown>, () => {
        dispatchLocalEvent('record:status', status)
        return true
      })
    },
    open(): Promise<boolean> {
      return invoke('record.open', {}, () => true)
    },
    pickArea(intent: 'screenshot' | 'record' | 'timelapse' = 'record', tabId?: number): Promise<boolean> {
      return invoke('record.pickArea', { intent, tabId }, () => false)
    },
    listTabs(): Promise<RecordTabInfo[]> {
      return invoke('record.listTabs', {}, () => [])
    },
    grabTabFrame(opts?: {
      tabId?: number
      format?: 'jpeg' | 'png'
      quality?: number
    }): Promise<{ ok: boolean; dataUrl?: string; width?: number; height?: number; timestampMs?: number; reason?: string }> {
      return invoke('record.grabTabFrame', opts ?? {}, () => ({ ok: false, reason: 'mock' }))
    },
    async saveBlob(blob: Blob, prefix = 'mdr-record', ext: 'mp4' | 'webm' | 'gif' = 'mp4'): Promise<RecordSaveResult> {
      if (!isChromiumWebUI()) {
        return { ok: false }
      }
      const begin = await invoke<{ ok: boolean; sessionId?: string }>('record.saveBegin', { prefix, ext }, () => ({
        ok: false,
      }))
      if (!begin.ok || !begin.sessionId) {
        return { ok: false }
      }
      const buf = new Uint8Array(await blob.arrayBuffer())
      const CHUNK_BYTES = 384 * 1024 // 384 KB raw -> ~512 KB base64 per IPC message
      for (let offset = 0; offset < buf.length; offset += CHUNK_BYTES) {
        const slice = buf.subarray(offset, Math.min(buf.length, offset + CHUNK_BYTES))
        const res = await invoke<{ ok: boolean }>('record.saveChunk', {
          sessionId: begin.sessionId,
          dataBase64: bytesToBase64(slice),
        }, () => ({ ok: false }))
        if (!res.ok) return { ok: false }
      }
      return invoke<RecordSaveResult>('record.saveFinish', { sessionId: begin.sessionId }, () => ({ ok: false }))
    },
  },
}

export type MdrBridge = typeof mdrBridge

if (typeof window !== 'undefined' && isChromiumWebUI()) {
  ensureNativeBridge()
}
