import { mdrBridge } from '@shared/index'

export type ProxyMode = 'rule' | 'global' | 'direct'

export interface MihomoConfig {
  endpoint: string
  secret: string
  testUrl: string
  timeoutMs: number
}

export interface MihomoNode {
  name: string
  type: string
  delayMs: number // -1 = timeout/untested, 0 = untested/direct
  tested?: boolean
  udp?: boolean
}

export interface MihomoGroup {
  name: string
  type: string
  now: string
  all: string[]
}

export interface MihomoConnection {
  id: string
  host: string
  destinationIP: string
  destinationPort: string
  network: string
  type: string
  process: string
  rule: string
  rulePayload: string
  chains: string[]
  upload: number
  download: number
  start: string
}

export interface MihomoSnapshot {
  connected: boolean
  mode: ProxyMode
  version?: string
  groups: MihomoGroup[]
  nodes: Record<string, MihomoNode>
  connections: MihomoConnection[]
  uploadTotal: number
  downloadTotal: number
  uploadBps: number
  downloadBps: number
  error?: string
}

export const DEFAULT_MIHOMO_CONFIG: MihomoConfig = {
  endpoint: 'http://127.0.0.1:9090',
  secret: '',
  testUrl: 'http://www.gstatic.com/generate_204',
  timeoutMs: 4000,
}

const PREF_KEY = 'proxy.mihomoConfig'

export async function loadMihomoConfig(): Promise<MihomoConfig> {
  const saved = await mdrBridge.db.preferences.get<Partial<MihomoConfig>>(PREF_KEY, {})
  return {
    endpoint: (saved.endpoint || DEFAULT_MIHOMO_CONFIG.endpoint).replace(/\/+$/, ''),
    secret: saved.secret ?? '',
    testUrl: saved.testUrl || DEFAULT_MIHOMO_CONFIG.testUrl,
    timeoutMs: Number(saved.timeoutMs) || DEFAULT_MIHOMO_CONFIG.timeoutMs,
  }
}

export async function saveMihomoConfig(cfg: MihomoConfig): Promise<void> {
  const clean: MihomoConfig = {
    endpoint: cfg.endpoint.trim().replace(/\/+$/, '') || DEFAULT_MIHOMO_CONFIG.endpoint,
    secret: cfg.secret.trim(),
    testUrl: cfg.testUrl.trim() || DEFAULT_MIHOMO_CONFIG.testUrl,
    timeoutMs: Math.max(500, Math.min(15000, Number(cfg.timeoutMs) || 4000)),
  }
  await mdrBridge.db.preferences.set(PREF_KEY, clean)
  void mdrBridge.raw('proxy.mihomoConfig', { endpoint: clean.endpoint, secret: clean.secret }).catch(() => {})
}

/**
 * Queries independent local Mihomo REST controller via C++ browser-process RPC
 * (`proxy.request`), gracefully falling back to direct localhost fetch in dev mode.
 */
export interface MihomoRawResponse<T = unknown> {
  ok: boolean
  status: number
  data?: T
  text?: string
  error?: string
  offline?: boolean
}

export async function mihomoRawRequest<T = unknown>(
  cfg: MihomoConfig,
  method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  opts?: { allowDirectFetch?: boolean; timeoutMs?: number },
): Promise<MihomoRawResponse<T>> {
  const url = `${cfg.endpoint}${path}`
  const allowDirectFetch = Boolean(opts?.allowDirectFetch)
  const timeoutMs = opts?.timeoutMs ?? (method === 'PUT' ? 15000 : 5000)

  if (mdrBridge.isNative()) {
    try {
      const raw = await mdrBridge.raw<{
        ok?: boolean
        status?: number
        body?: unknown
        data?: unknown
        text?: string
        error?: string
      } | null>('proxy.request', {
        endpoint: cfg.endpoint,
        secret: cfg.secret || undefined,
        method,
        path,
        url,
        timeoutMs,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      if (!raw || typeof raw !== 'object') {
        return { ok: false, status: 0, offline: true, error: 'Controller unreachable' }
      }
      const status = typeof raw.status === 'number' ? raw.status : raw.ok ? 200 : 0
      const ok = raw.ok !== false && status >= 200 && status < 300
      let data: T | undefined
      if (raw.body !== undefined) {
        data = (typeof raw.body === 'string' && raw.body ? JSON.parse(raw.body) : raw.body) as T
      } else if (raw.data !== undefined) {
        data = raw.data as T
      }
      const offline = status === 0
      const errMsg =
        raw.error ||
        (data && typeof data === 'object' && 'message' in data ? String((data as { message?: unknown }).message) : '') ||
        (!ok && raw.text ? raw.text : '') ||
        (!ok && status > 0 ? `HTTP ${status}` : undefined)
      return { ok, status, data, text: raw.text, error: errMsg, offline }
    } catch (err) {
      return {
        ok: false,
        status: 0,
        offline: true,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  if (!allowDirectFetch) {
    return { ok: false, status: 0, offline: true, error: 'Controller unreachable' }
  }

  try {
    const headers: Record<string, string> = {}
    if (cfg.secret) headers['Authorization'] = `Bearer ${cfg.secret}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs)
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    window.clearTimeout(timer)
    if (res.status === 204) {
      return { ok: true, status: 204, data: {} as T, offline: false }
    }
    const text = await res.text()
    let data: T | undefined
    if (text) {
      try {
        data = JSON.parse(text) as T
      } catch {
        // non-JSON body
      }
    }
    const errMsg =
      !res.ok
        ? (data && typeof data === 'object' && 'message' in data
            ? String((data as { message?: unknown }).message)
            : text || `HTTP ${res.status}`)
        : undefined
    return { ok: res.ok, status: res.status, data, text, error: errMsg, offline: false }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      offline: true,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

async function mihomoRequest<T>(
  cfg: MihomoConfig,
  method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  allowDirectFetch = false,
): Promise<T | null> {
  const res = await mihomoRawRequest<T>(cfg, method, path, body, { allowDirectFetch })
  if (!res.ok) return null
  return (res.data !== undefined ? res.data : ({} as T))
}

const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay'])

function primarySelectorRank(group: MihomoGroup): number {
  if (group.name === 'GLOBAL') return 3
  if (group.type !== 'Selector') return 2
  const name = group.name
  const asciiTokens = name.toLowerCase().match(/[a-z0-9]+/g) ?? []
  const hasCjk = /[\u4e00-\u9fff]/.test(name)
  if (
    name.includes('节点选择') ||
    name.includes('选择节点') ||
    (!hasCjk && asciiTokens.length === 1 && (asciiTokens[0] === 'proxy' || asciiTokens[0] === 'proxies'))
  ) {
    return 0
  }
  if (
    name.includes('手动切换') ||
    name.includes('手动选择') ||
    name.includes('代理选择') ||
    name.includes('默认代理') ||
    (!hasCjk &&
      asciiTokens.length === 1 &&
      (asciiTokens[0] === 'select' || asciiTokens[0] === 'manual' || asciiTokens[0] === 'main'))
  ) {
    return 0.5
  }
  return 1
}

export async function fetchMihomoSnapshot(
  cfg: MihomoConfig,
  opts?: { allowDirectFetch?: boolean },
): Promise<MihomoSnapshot> {
  const allowDirect = Boolean(opts?.allowDirectFetch)
  const shouldQueryController = mdrBridge.isNative() || allowDirect
  const [configsRes, proxiesRes, connsRes, versionRes] = shouldQueryController
    ? await Promise.all([
        mihomoRequest<{ mode?: string }>(cfg, 'GET', '/configs', undefined, allowDirect),
        mihomoRequest<{ proxies?: Record<string, Record<string, unknown>> }>(cfg, 'GET', '/proxies', undefined, allowDirect),
        mihomoRequest<{
          uploadTotal?: number
          downloadTotal?: number
          connections?: Record<string, unknown>[]
        }>(cfg, 'GET', '/connections', undefined, allowDirect),
        mihomoRequest<{ version?: string }>(cfg, 'GET', '/version', undefined, allowDirect),
      ])
    : [null, null, null, null]

  if (proxiesRes?.proxies) {
    const rawProxies = proxiesRes.proxies
    const groups: MihomoGroup[] = []
    const nodes: Record<string, MihomoNode> = {}

    for (const [name, p] of Object.entries(rawProxies)) {
      const type = String(p.type ?? 'Unknown')
      const history = Array.isArray(p.history) ? (p.history as { delay?: number }[]) : []
      const lastDelay = history.length ? Number(history[history.length - 1]?.delay ?? -1) : -1
      nodes[name] = {
        name,
        type,
        delayMs: lastDelay,
        tested: history.length > 0,
        udp: Boolean(p.udp),
      }
      if (GROUP_TYPES.has(type) && Array.isArray(p.all)) {
        groups.push({
          name,
          type,
          now: String(p.now ?? p.all[0] ?? ''),
          all: (p.all as unknown[]).map(String),
        })
      }
    }

    // Put primary selector groups first (e.g. "🚀 节点选择" / "Proxy"), other Selectors next, GLOBAL last
    groups.sort((a, b) => {
      const ra = primarySelectorRank(a)
      const rb = primarySelectorRank(b)
      if (ra !== rb) return ra - rb
      return a.name.localeCompare(b.name)
    })

    const connections: MihomoConnection[] = Array.isArray(connsRes?.connections)
      ? connsRes.connections.map((c) => {
          const meta = (c.metadata ?? {}) as Record<string, unknown>
          return {
            id: String(c.id ?? ''),
            host: String(meta.host || meta.destinationIP || '—'),
            destinationIP: String(meta.destinationIP ?? ''),
            destinationPort: String(meta.destinationPort ?? ''),
            network: String(meta.network ?? 'tcp').toUpperCase(),
            type: String(meta.type ?? ''),
            process: String(meta.process ?? ''),
            rule: String(c.rule ?? 'MATCH'),
            rulePayload: String(c.rulePayload ?? ''),
            chains: Array.isArray(c.chains) ? c.chains.map(String) : [],
            upload: Number(c.upload ?? 0),
            download: Number(c.download ?? 0),
            start: String(c.start ?? ''),
          }
        })
      : []

    const rawMode = String(configsRes?.mode ?? 'rule').toLowerCase()
    const mode: ProxyMode = rawMode === 'global' ? 'global' : rawMode === 'direct' ? 'direct' : 'rule'

    return {
      connected: true,
      mode,
      version: versionRes?.version,
      groups,
      nodes,
      connections,
      uploadTotal: Number(connsRes?.uploadTotal ?? 0),
      downloadTotal: Number(connsRes?.downloadTotal ?? 0),
      uploadBps: 0,
      downloadBps: 0,
    }
  }

  // Fallback to typed bridge status (C++ `browser.proxy.status`)
  try {
    const st = await mdrBridge.browser.proxy.status()
    const nodes: Record<string, MihomoNode> = {}
    for (const n of st.nodes ?? []) {
      nodes[n.name] = { name: n.name, type: n.type, delayMs: n.delayMs, tested: n.delayMs > 0 }
    }
    const group: MihomoGroup = {
      name: st.activeGroup || 'Proxy',
      type: 'Selector',
      now: st.activeNode || st.nodes?.[0]?.name || 'DIRECT',
      all: (st.nodes ?? []).map((n) => n.name),
    }
    const running = Boolean(st.running)
    return {
      connected: running,
      mode: 'rule',
      groups: running && group.all.length ? [group] : [],
      nodes: running ? nodes : {},
      connections: [],
      uploadTotal: 0,
      downloadTotal: 0,
      uploadBps: st.uploadBps ?? 0,
      downloadBps: st.downloadBps ?? 0,
      error: running ? undefined : `Mihomo controller unreachable (${cfg.endpoint})`,
    }
  } catch (err) {
    return {
      connected: false,
      mode: 'rule',
      groups: [],
      nodes: {},
      connections: [],
      uploadTotal: 0,
      downloadTotal: 0,
      uploadBps: 0,
      downloadBps: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function switchMihomoMode(
  cfg: MihomoConfig,
  mode: ProxyMode,
  allowDirectFetch = false,
): Promise<boolean> {
  const res = await mihomoRequest(cfg, 'PATCH', '/configs', { mode }, allowDirectFetch)
  return res !== null
}

export async function selectMihomoNode(
  cfg: MihomoConfig,
  group: string,
  node: string,
  allowDirectFetch = false,
): Promise<boolean> {
  const res = await mihomoRequest(
    cfg,
    'PUT',
    `/proxies/${encodeURIComponent(group)}`,
    { name: node },
    allowDirectFetch,
  )
  if (res !== null) return true
  try {
    await mdrBridge.browser.proxy.selectNode(group, node)
    return true
  } catch {
    return false
  }
}

export async function testMihomoDelay(
  cfg: MihomoConfig,
  node: string,
  allowDirectFetch = false,
): Promise<number> {
  const path = `/proxies/${encodeURIComponent(node)}/delay?timeout=${cfg.timeoutMs}&url=${encodeURIComponent(cfg.testUrl)}`
  const res = await mihomoRequest<{ delay?: number }>(cfg, 'GET', path, undefined, allowDirectFetch)
  if (res && typeof res.delay === 'number') {
    return res.delay
  }
  try {
    const bridged = await mdrBridge.browser.proxy.testDelay(node)
    return typeof bridged.delayMs === 'number' ? bridged.delayMs : -1
  } catch {
    return -1
  }
}

export async function closeMihomoConnection(
  cfg: MihomoConfig,
  id?: string,
  allowDirectFetch = false,
): Promise<boolean> {
  const path = id ? `/connections/${encodeURIComponent(id)}` : '/connections'
  const res = await mihomoRequest(cfg, 'DELETE', path, undefined, allowDirectFetch)
  return res !== null
}

/**
 * Hot-reloads a complete Mihomo YAML configuration via `PUT /configs?force=true`
 * with JSON body `{ payload: yamlText }`.
 */
export async function applyMihomoConfig(
  cfg: MihomoConfig,
  yamlText: string,
  allowDirectFetch = false,
  startIfStopped = true,
): Promise<{ ok: boolean; offline: boolean; status: number; error?: string }> {
  if (mdrBridge.isNative()) {
    try {
      const res = await mdrBridge.browser.proxy.coreApplyYaml(yamlText, startIfStopped)
      return {
        ok: Boolean(res?.ok),
        offline: !res?.ok && (res?.status ?? 0) === 0,
        status: res?.status ?? 0,
        error: res?.error,
      }
    } catch (err) {
      return {
        ok: false,
        offline: true,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
  const res = await mihomoRawRequest(
    cfg,
    'PUT',
    '/configs?force=true',
    { payload: yamlText },
    { allowDirectFetch, timeoutMs: 15000 },
  )
  return {
    ok: res.ok,
    offline: Boolean(res.offline),
    status: res.status,
    error: res.error,
  }
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s'
  if (bps < 1024) return `${Math.round(bps)} B/s`
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
