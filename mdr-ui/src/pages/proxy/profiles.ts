import jsQR from 'jsqr'
import yaml from 'js-yaml'
import {
  getLocale,
  iconSvg,
  mdrBridge,
  mountCodeEditor,
  type MdrCodeEditorHandle,
} from '@shared/index'
import { escapeHtml, formatBytes } from './mihomo-client'

export type ProfileSource = 'url' | 'file' | 'qr'

export interface SubscriptionInfo {
  upload: number
  download: number
  total: number
  expire?: number // Unix seconds
}

export interface ProxyProfile {
  id: string
  name: string
  source: ProfileSource
  url?: string
  yaml: string
  proxyCount: number
  ruleCount: number
  updatedAt: number
  subscriptionInfo?: SubscriptionInfo
}

export interface ParsedYamlInfo {
  ok: boolean
  proxyCount: number
  ruleCount: number
  hasMihomoKeys: boolean
  error?: string
}

const PROFILES_PREF_KEY = 'mdr.proxy.profiles.v1'
const ACTIVE_PROFILE_PREF_KEY = 'mdr.proxy.activeProfileId'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const MIHOMO_TOP_KEYS = new Set([
  'proxies',
  'proxy-groups',
  'proxy-providers',
  'rules',
  'rule-providers',
  'port',
  'socks-port',
  'mixed-port',
  'redir-port',
  'tproxy-port',
  'allow-lan',
  'mode',
  'dns',
  'tun',
  'external-controller',
  'hosts',
])

const NODE_URI_PREFIX_RE = /^(?:ss|vmess|vless|trojan|hysteria2|hy2):\/\//i

function makeProfileId(): string {
  return `prof_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

// ── SQLite Persistence (mdrBridge.db.preferences) ───────────────────────────

export async function loadProfilesState(): Promise<{
  profiles: ProxyProfile[]
  activeProfileId: string
}> {
  const [rawList, rawActive] = await Promise.all([
    mdrBridge.db.preferences.get<ProxyProfile[]>(PROFILES_PREF_KEY, []),
    mdrBridge.db.preferences.get<string>(ACTIVE_PROFILE_PREF_KEY, ''),
  ])
  const profiles = Array.isArray(rawList)
    ? rawList.filter((p) => p && typeof p.id === 'string' && typeof p.yaml === 'string')
    : []
  const activeProfileId = typeof rawActive === 'string' ? rawActive : ''
  return { profiles, activeProfileId }
}

export async function saveProfilesList(profiles: ProxyProfile[]): Promise<void> {
  await mdrBridge.db.preferences.set(PROFILES_PREF_KEY, profiles)
}

export async function saveActiveProfileId(id: string): Promise<void> {
  await mdrBridge.db.preferences.set(ACTIVE_PROFILE_PREF_KEY, id)
}

// ── UTF-8 Base64 & Header Helpers ───────────────────────────────────────────

export function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = cleaned.length % 4 === 0 ? cleaned : cleaned + '='.repeat(4 - (cleaned.length % 4))
  const bin = atob(padded)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

export function parseSubscriptionUserinfo(raw?: string): SubscriptionInfo | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const map: Record<string, number> = {}
  for (const part of raw.split(/[;,\s]+/)) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const k = part.slice(0, eq).trim().toLowerCase()
    const v = Number(part.slice(eq + 1).trim())
    if (Number.isFinite(v) && v >= 0) {
      map[k] = v
    }
  }
  if (
    map.upload === undefined &&
    map.download === undefined &&
    map.total === undefined &&
    map.expire === undefined
  ) {
    return undefined
  }
  let expire = map.expire
  if (expire !== undefined && expire > 1e12) {
    expire = Math.floor(expire / 1000)
  }
  return {
    upload: map.upload ?? 0,
    download: map.download ?? 0,
    total: map.total ?? 0,
    expire: expire && expire > 0 ? expire : undefined,
  }
}

function stripConfigExt(name: string): string {
  return name.trim().replace(/\.(?:ya?ml|txt|conf|clash)$/i, '').trim()
}

export function extractFilenameFromDisposition(disposition?: string): string {
  if (!disposition) return ''
  // RFC 5987 filename*=UTF-8''...
  const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i.exec(disposition)
  if (starMatch?.[1]) {
    const raw = starMatch[1].trim().replace(/^["']|["']$/g, '')
    try {
      const decoded = decodeURIComponent(raw)
      const cleaned = stripConfigExt(decoded)
      if (cleaned) return cleaned
    } catch {
      const cleaned = stripConfigExt(raw)
      if (cleaned) return cleaned
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\r\n]+))/i.exec(disposition)
  const raw = plainMatch?.[1] || plainMatch?.[2] || plainMatch?.[3] || ''
  if (!raw) return ''
  try {
    return stripConfigExt(decodeURIComponent(raw.trim()))
  } catch {
    return stripConfigExt(raw.trim())
  }
}

export function deriveProfileName(opts: {
  explicitName?: string
  disposition?: string
  url?: string
  fileName?: string
}): string {
  if (opts.explicitName && opts.explicitName.trim()) {
    return opts.explicitName.trim()
  }
  const fromDisp = extractFilenameFromDisposition(opts.disposition)
  if (fromDisp) return fromDisp

  if (opts.fileName) {
    const fromFile = stripConfigExt(opts.fileName)
    if (fromFile) return fromFile
  }

  if (opts.url) {
    try {
      const u = new URL(opts.url)
      const qName = u.searchParams.get('name') || u.searchParams.get('filename')
      if (qName && qName.trim()) {
        return stripConfigExt(qName)
      }
      const segs = u.pathname.split('/').filter(Boolean)
      const last = segs[segs.length - 1]
      if (last) {
        const cleaned = stripConfigExt(decodeURIComponent(last))
        const generic = new Set(['sub', 'subscribe', 'link', 'api', 'v1', 'v2', 'config', 'get'])
        if (cleaned && !generic.has(cleaned.toLowerCase())) {
          return cleaned
        }
      }
      if (u.hostname) return u.hostname
    } catch {
      // ignore invalid URL
    }
  }
  return L('未命名配置', 'Mihomo Profile')
}

export function unwrapInstallConfigUrl(raw: string): { url: string; name?: string } | null {
  const trimmed = raw.trim()
  const match = /^(?:clash|clashmeta|clash-verge|mihomo|flclash):\/\/install-config(?:\/)?(?:\?(.*))?$/i.exec(trimmed)
  if (!match) return null
  const qs = match[1] ?? ''
  const params = new URLSearchParams(qs)
  const targetUrl = params.get('url')?.trim()
  if (!targetUrl) return null
  const name = params.get('name')?.trim() || undefined
  return { url: targetUrl, name }
}

// ── YAML Validation & Node URI -> Mihomo YAML Conversion ────────────────────

export function validateMihomoYaml(text: string): ParsedYamlInfo {
  const trimmed = text.trim()
  if (!trimmed) {
    return { ok: false, proxyCount: 0, ruleCount: 0, hasMihomoKeys: false, error: L('配置内容为空', 'YAML is empty') }
  }
  try {
    const doc = yaml.load(trimmed)
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      return {
        ok: false,
        proxyCount: 0,
        ruleCount: 0,
        hasMihomoKeys: false,
        error: L('顶层必须为 YAML 映射对象', 'Top-level YAML must be a mapping object'),
      }
    }
    const obj = doc as Record<string, unknown>
    const keys = Object.keys(obj)
    const hasMihomoKeys = keys.some((k) => MIHOMO_TOP_KEYS.has(k))
    const proxyCount = Array.isArray(obj.proxies) ? obj.proxies.length : 0
    const ruleCount = Array.isArray(obj.rules) ? obj.rules.length : 0
    return { ok: true, proxyCount, ruleCount, hasMihomoKeys }
  } catch (err) {
    return {
      ok: false,
      proxyCount: 0,
      ruleCount: 0,
      hasMihomoKeys: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function parseSingleNodeUri(uri: string, index: number): Record<string, unknown> | null {
  const line = uri.trim()
  if (!line || !NODE_URI_PREFIX_RE.test(line)) return null

  const lower = line.toLowerCase()

  // 1. vmess:// (V2RayN base64 JSON)
  if (lower.startsWith('vmess://')) {
    try {
      const payload = line.slice('vmess://'.length).split('#')[0]
      const jsonStr = decodeBase64Utf8(payload)
      const v = JSON.parse(jsonStr) as Record<string, unknown>
      const server = String(v.add ?? '').trim()
      const port = Number(v.port)
      const uuid = String(v.id ?? '').trim()
      if (!server || !Number.isFinite(port) || port <= 0 || !uuid) return null
      const proxy: Record<string, unknown> = {
        name: String(v.ps ?? '').trim() || `VMess-${index + 1}`,
        type: 'vmess',
        server,
        port,
        uuid,
        alterId: Number(v.aid ?? 0) || 0,
        cipher: String(v.scy ?? 'auto') || 'auto',
        udp: true,
      }
      if (String(v.tls ?? '').toLowerCase() === 'tls') {
        proxy.tls = true
        if (v.sni || v.host) proxy.servername = String(v.sni || v.host)
        if (v.fp) proxy['client-fingerprint'] = String(v.fp)
      }
      const net = String(v.net ?? 'tcp').toLowerCase()
      if (net === 'ws') {
        proxy.network = 'ws'
        const wsOpts: Record<string, unknown> = { path: String(v.path || '/') }
        if (v.host) wsOpts.headers = { Host: String(v.host) }
        proxy['ws-opts'] = wsOpts
      } else if (net === 'grpc') {
        proxy.network = 'grpc'
        proxy['grpc-opts'] = { 'grpc-service-name': String(v.path || '') }
      }
      return proxy
    } catch {
      return null
    }
  }

  // 2. ss:// (SIP002 & legacy base64)
  if (lower.startsWith('ss://')) {
    try {
      const hashIdx = line.indexOf('#')
      const name = hashIdx >= 0 ? safeDecode(line.slice(hashIdx + 1)).trim() : ''
      const bodyWithQuery = (hashIdx >= 0 ? line.slice(5, hashIdx) : line.slice(5)).trim()
      const qIdx = bodyWithQuery.indexOf('?')
      const mainPart = qIdx >= 0 ? bodyWithQuery.slice(0, qIdx) : bodyWithQuery

      let cipher = ''
      let password = ''
      let server = ''
      let port = 0

      if (mainPart.includes('@')) {
        const atIdx = mainPart.lastIndexOf('@')
        const userInfoRaw = mainPart.slice(0, atIdx)
        const hostPort = mainPart.slice(atIdx + 1)
        const decodedUser = userInfoRaw.includes(':')
          ? safeDecode(userInfoRaw)
          : decodeBase64Utf8(userInfoRaw)
        const colonIdx = decodedUser.indexOf(':')
        if (colonIdx <= 0) return null
        cipher = decodedUser.slice(0, colonIdx)
        password = decodedUser.slice(colonIdx + 1)
        const fakeUrl = new URL(`http://${hostPort}`)
        server = fakeUrl.hostname.replace(/^\[|\]$/g, '')
        port = Number(fakeUrl.port)
      } else {
        const decoded = decodeBase64Utf8(mainPart)
        const atIdx = decoded.lastIndexOf('@')
        if (atIdx <= 0) return null
        const cred = decoded.slice(0, atIdx)
        const hostPort = decoded.slice(atIdx + 1)
        const colonIdx = cred.indexOf(':')
        if (colonIdx <= 0) return null
        cipher = cred.slice(0, colonIdx)
        password = cred.slice(colonIdx + 1)
        const fakeUrl = new URL(`http://${hostPort}`)
        server = fakeUrl.hostname.replace(/^\[|\]$/g, '')
        port = Number(fakeUrl.port)
      }

      if (!server || !Number.isFinite(port) || port <= 0 || !cipher) return null
      return {
        name: name || `SS-${index + 1}`,
        type: 'ss',
        server,
        port,
        cipher,
        password,
        udp: true,
      }
    } catch {
      return null
    }
  }

  // 3. vless://
  if (lower.startsWith('vless://')) {
    try {
      const u = new URL(line.replace(/^vless:\/\//i, 'https://'))
      const server = u.hostname.replace(/^\[|\]$/g, '')
      const port = Number(u.port) || 443
      const uuid = safeDecode(u.username)
      if (!server || !uuid) return null
      const p = u.searchParams
      const name = safeDecode(u.hash.replace(/^#/, '')).trim() || `VLESS-${index + 1}`
      const security = (p.get('security') || '').toLowerCase()
      const proxy: Record<string, unknown> = {
        name,
        type: 'vless',
        server,
        port,
        uuid,
        udp: true,
      }
      if (security === 'tls' || security === 'reality') {
        proxy.tls = true
        if (p.get('sni')) proxy.servername = p.get('sni')
        if (p.get('fp')) proxy['client-fingerprint'] = p.get('fp')
        if (p.get('alpn')) proxy.alpn = p.get('alpn')!.split(',').map((s) => s.trim()).filter(Boolean)
        if (p.get('allowInsecure') === '1' || p.get('insecure') === '1') {
          proxy['skip-cert-verify'] = true
        }
        if (security === 'reality' && p.get('pbk')) {
          const ro: Record<string, string> = { 'public-key': p.get('pbk')! }
          if (p.get('sid')) ro['short-id'] = p.get('sid')!
          proxy['reality-opts'] = ro
        }
      }
      if (p.get('flow')) proxy.flow = p.get('flow')
      const net = (p.get('type') || 'tcp').toLowerCase()
      if (net === 'ws') {
        proxy.network = 'ws'
        const wsOpts: Record<string, unknown> = { path: p.get('path') || '/' }
        if (p.get('host')) wsOpts.headers = { Host: p.get('host') }
        proxy['ws-opts'] = wsOpts
      } else if (net === 'grpc') {
        proxy.network = 'grpc'
        proxy['grpc-opts'] = { 'grpc-service-name': p.get('serviceName') || '' }
      }
      return proxy
    } catch {
      return null
    }
  }

  // 4. trojan://
  if (lower.startsWith('trojan://')) {
    try {
      const u = new URL(line.replace(/^trojan:\/\//i, 'https://'))
      const server = u.hostname.replace(/^\[|\]$/g, '')
      const port = Number(u.port) || 443
      const password = safeDecode(u.username)
      if (!server || !password) return null
      const p = u.searchParams
      const name = safeDecode(u.hash.replace(/^#/, '')).trim() || `Trojan-${index + 1}`
      const proxy: Record<string, unknown> = {
        name,
        type: 'trojan',
        server,
        port,
        password,
        udp: true,
      }
      if (p.get('sni')) proxy.sni = p.get('sni')
      if (p.get('allowInsecure') === '1' || p.get('insecure') === '1') {
        proxy['skip-cert-verify'] = true
      }
      const net = (p.get('type') || 'tcp').toLowerCase()
      if (net === 'ws') {
        proxy.network = 'ws'
        const wsOpts: Record<string, unknown> = { path: p.get('path') || '/' }
        if (p.get('host')) wsOpts.headers = { Host: p.get('host') }
        proxy['ws-opts'] = wsOpts
      } else if (net === 'grpc') {
        proxy.network = 'grpc'
        proxy['grpc-opts'] = { 'grpc-service-name': p.get('serviceName') || '' }
      }
      return proxy
    } catch {
      return null
    }
  }

  // 5. hysteria2:// & hy2://
  if (lower.startsWith('hysteria2://') || lower.startsWith('hy2://')) {
    try {
      const u = new URL(line.replace(/^(?:hysteria2|hy2):\/\//i, 'https://'))
      const server = u.hostname.replace(/^\[|\]$/g, '')
      const port = Number(u.port) || 443
      const password = safeDecode(u.username)
      if (!server || !password) return null
      const p = u.searchParams
      const name = safeDecode(u.hash.replace(/^#/, '')).trim() || `Hysteria2-${index + 1}`
      const proxy: Record<string, unknown> = {
        name,
        type: 'hysteria2',
        server,
        port,
        password,
      }
      if (p.get('sni')) proxy.sni = p.get('sni')
      if (p.get('insecure') === '1' || p.get('allowInsecure') === '1') {
        proxy['skip-cert-verify'] = true
      }
      if (p.get('obfs')) proxy.obfs = p.get('obfs')
      if (p.get('obfs-password')) proxy['obfs-password'] = p.get('obfs-password')
      if (p.get('alpn')) proxy.alpn = p.get('alpn')!.split(',').map((s) => s.trim()).filter(Boolean)
      return proxy
    } catch {
      return null
    }
  }

  return null
}

export function convertNodeUrisToMihomoYaml(rawText: string): {
  yamlText: string
  proxyCount: number
  ruleCount: number
} | null {
  let candidateText = rawText.trim()
  if (!candidateText) return null

  const extractLines = (txt: string) =>
    txt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => NODE_URI_PREFIX_RE.test(l))

  let uriLines = extractLines(candidateText)

  // Try base64-decoded URI list if no raw URI lines found
  if (uriLines.length === 0 && !candidateText.includes(': ') && /^[A-Za-z0-9+/_=\-\s]+$/.test(candidateText)) {
    try {
      const decoded = decodeBase64Utf8(candidateText)
      uriLines = extractLines(decoded)
    } catch {
      // not base64
    }
  }

  if (uriLines.length === 0) return null

  const proxies: Record<string, unknown>[] = []
  const usedNames = new Set<string>()
  for (let i = 0; i < uriLines.length; i++) {
    const parsed = parseSingleNodeUri(uriLines[i], i)
    if (!parsed) continue
    let baseName = String(parsed.name || `Node-${i + 1}`)
    let uniqueName = baseName
    let suffix = 2
    while (usedNames.has(uniqueName)) {
      uniqueName = `${baseName} #${suffix++}`
    }
    usedNames.add(uniqueName)
    parsed.name = uniqueName
    proxies.push(parsed)
  }

  if (proxies.length === 0) return null

  const proxyNames = proxies.map((p) => String(p.name))
  const rules = ['GEOIP,LAN,DIRECT', 'GEOIP,CN,DIRECT', 'MATCH,Proxy']

  const configObj = {
    'mixed-port': 7890,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    proxies,
    'proxy-groups': [
      {
        name: 'Proxy',
        type: 'select',
        proxies: ['Auto', ...proxyNames, 'DIRECT'],
      },
      {
        name: 'Auto',
        type: 'url-test',
        url: 'http://www.gstatic.com/generate_204',
        interval: 300,
        proxies: proxyNames,
      },
    ],
    rules,
  }

  const yamlText = yaml.dump(configObj, { lineWidth: 120, noRefs: true })
  return { yamlText, proxyCount: proxies.length, ruleCount: rules.length }
}

/**
 * Normalizes raw profile payload (Mihomo YAML OR raw/Base64 node URI list) into
 * validated Mihomo YAML + counts.
 */
export function normalizeProfilePayload(rawText: string): {
  ok: true
  yaml: string
  proxyCount: number
  ruleCount: number
} | {
  ok: false
  error: string
} {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, error: L('配置内容为空', 'Profile content is empty') }
  }

  // 1. Check direct Mihomo YAML first
  const directYaml = validateMihomoYaml(trimmed)
  if (directYaml.ok && directYaml.hasMihomoKeys) {
    return {
      ok: true,
      yaml: trimmed,
      proxyCount: directYaml.proxyCount,
      ruleCount: directYaml.ruleCount,
    }
  }

  // 2. Try node URI list / Base64 node subscription
  const converted = convertNodeUrisToMihomoYaml(trimmed)
  if (converted) {
    return {
      ok: true,
      yaml: converted.yamlText,
      proxyCount: converted.proxyCount,
      ruleCount: converted.ruleCount,
    }
  }

  // 3. Fallback: accept any valid YAML mapping (e.g. minimal custom Mihomo config)
  if (directYaml.ok) {
    return {
      ok: true,
      yaml: trimmed,
      proxyCount: directYaml.proxyCount,
      ruleCount: directYaml.ruleCount,
    }
  }

  return {
    ok: false,
    error: directYaml.error || L('无法识别有效的 Mihomo YAML 或节点订阅格式', 'Invalid Mihomo YAML or node subscription'),
  }
}

// ── Remote Subscription Fetch (via C++ fs.fetchRemote) ──────────────────────

export interface FetchSubscriptionResult {
  ok: boolean
  profile?: ProxyProfile
  yaml?: string
  proxyCount?: number
  ruleCount?: number
  subscriptionInfo?: SubscriptionInfo
  disposition?: string
  error?: string
}

export async function fetchSubscriptionFromUrl(
  rawUrl: string,
  opts?: { explicitName?: string; source?: ProfileSource },
): Promise<FetchSubscriptionResult> {
  let targetUrl = rawUrl.trim()
  let unwrappedName = opts?.explicitName?.trim() || ''

  const unwrapped = unwrapInstallConfigUrl(targetUrl)
  if (unwrapped) {
    targetUrl = unwrapped.url
    if (!unwrappedName && unwrapped.name) {
      unwrappedName = unwrapped.name
    }
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    return { ok: false, error: L('请输入有效的 http:// 或 https:// 订阅链接', 'Please enter a valid http:// or https:// URL') }
  }

  const res = mdrBridge.isNative()
    ? await mdrBridge.raw<{
        ok?: boolean
        status?: number
        contentType?: string
        headers?: Record<string, string>
        base64?: string
        size?: number
        error?: string
      }>('fs.fetchRemote', { url: targetUrl, userAgent: 'clash.meta' })
    : await mdrBridge.fs.fetchRemote(targetUrl, { userAgent: 'clash.meta' })

  if (!res || !res.ok || !res.base64) {
    return {
      ok: false,
      error: res?.error || (res?.status ? `HTTP ${res.status}` : L('下载订阅失败', 'Failed to fetch subscription')),
    }
  }

  let decodedText = ''
  try {
    decodedText = decodeBase64Utf8(res.base64)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : L('响应解码失败', 'Failed to decode response') }
  }

  const normalized = normalizeProfilePayload(decodedText)
  if (!normalized.ok) {
    return { ok: false, error: normalized.error }
  }

  const headers = res.headers ?? {}
  const lowerHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === 'string') lowerHeaders[k.toLowerCase()] = v
  }

  const disposition = lowerHeaders['content-disposition']
  const subscriptionInfo = parseSubscriptionUserinfo(lowerHeaders['subscription-userinfo'])
  const name = deriveProfileName({
    explicitName: unwrappedName,
    disposition,
    url: targetUrl,
  })

  const profile: ProxyProfile = {
    id: makeProfileId(),
    name,
    source: opts?.source ?? 'url',
    url: targetUrl,
    yaml: normalized.yaml,
    proxyCount: normalized.proxyCount,
    ruleCount: normalized.ruleCount,
    updatedAt: Date.now(),
    subscriptionInfo,
  }

  return {
    ok: true,
    profile,
    yaml: normalized.yaml,
    proxyCount: normalized.proxyCount,
    ruleCount: normalized.ruleCount,
    subscriptionInfo,
    disposition,
  }
}

export async function importProfileFromFile(file: File): Promise<{
  ok: true
  profile: ProxyProfile
} | {
  ok: false
  error: string
}> {
  try {
    const text = await file.text()
    const normalized = normalizeProfilePayload(text)
    if (!normalized.ok) {
      return { ok: false, error: normalized.error }
    }
    const profile: ProxyProfile = {
      id: makeProfileId(),
      name: deriveProfileName({ fileName: file.name }),
      source: 'file',
      yaml: normalized.yaml,
      proxyCount: normalized.proxyCount,
      ruleCount: normalized.ruleCount,
      updatedAt: Date.now(),
    }
    return { ok: true, profile }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// ── Offline QR Decoding (jsqr) ──────────────────────────────────────────────

function scanImageElementWithJsQr(img: HTMLImageElement | ImageBitmap): string | null {
  const natW = 'naturalWidth' in img ? img.naturalWidth : img.width
  const natH = 'naturalHeight' in img ? img.naturalHeight : img.height
  if (!natW || !natH) return null

  const maxDim = 1600
  const scale = Math.min(1, maxDim / Math.max(natW, natH))
  const w = Math.max(1, Math.round(natW * scale))
  const h = Math.max(1, Math.round(natH * scale))

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  // Pass 1: direct image
  canvas.width = w
  canvas.height = h
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  let imageData = ctx.getImageData(0, 0, w, h)
  let code = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' })
  if (code?.data) return code.data

  // Pass 2: add quiet-zone white border for tightly cropped QR screenshots
  const pad = 28
  canvas.width = w + pad * 2
  canvas.height = h + pad * 2
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, pad, pad, w, h)
  imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  code = jsQR(imageData.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' })
  return code?.data ?? null
}

function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image decode failed'))
    img.src = dataUrl
  })
}

export async function decodeQrFromBlob(blob: Blob): Promise<string | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob)
      try {
        const res = scanImageElementWithJsQr(bmp)
        if (res) return res
      } finally {
        bmp.close()
      }
    } catch {
      // fallback to FileReader + Image
    }
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('FileReader failed'))
    reader.readAsDataURL(blob)
  })
  return decodeQrFromDataUrl(dataUrl)
}

export async function decodeQrFromDataUrl(dataUrl: string): Promise<string | null> {
  if (!dataUrl.startsWith('data:image/')) return null
  try {
    const img = await loadImageFromDataUrl(dataUrl)
    return scanImageElementWithJsQr(img)
  } catch {
    return null
  }
}

export async function importProfileFromQrPayload(payload: string): Promise<{
  ok: true
  profile: ProxyProfile
} | {
  ok: false
  error: string
}> {
  const trimmed = payload.trim()
  if (!trimmed) {
    return { ok: false, error: L('二维码内容为空', 'QR code payload is empty') }
  }

  // 1. clash://install-config?url=...&name=...
  const unwrapped = unwrapInstallConfigUrl(trimmed)
  if (unwrapped) {
    const res = await fetchSubscriptionFromUrl(unwrapped.url, {
      explicitName: unwrapped.name,
      source: 'qr',
    })
    if (res.ok && res.profile) return { ok: true, profile: res.profile }
    return { ok: false, error: res.error || L('订阅下载失败', 'Subscription download failed') }
  }

  // 2. Direct http:// or https:// URL
  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetchSubscriptionFromUrl(trimmed, { source: 'qr' })
    if (res.ok && res.profile) return { ok: true, profile: res.profile }
    return { ok: false, error: res.error || L('订阅下载失败', 'Subscription download failed') }
  }

  // 3. Single/multi-line node URIs, base64 URI list, or direct YAML
  const normalized = normalizeProfilePayload(trimmed)
  if (normalized.ok) {
    let suggestedName = L('二维码导入配置', 'QR Profile')
    const firstHashIdx = trimmed.indexOf('#')
    if (NODE_URI_PREFIX_RE.test(trimmed) && firstHashIdx > 0 && !trimmed.includes('\n')) {
      const frag = safeDecode(trimmed.slice(firstHashIdx + 1)).trim()
      if (frag) suggestedName = frag
    }
    const profile: ProxyProfile = {
      id: makeProfileId(),
      name: suggestedName,
      source: 'qr',
      yaml: normalized.yaml,
      proxyCount: normalized.proxyCount,
      ruleCount: normalized.ruleCount,
      updatedAt: Date.now(),
    }
    return { ok: true, profile }
  }

  return {
    ok: false,
    error: L('无法识别二维码内容（支持订阅链接、clash://、节点分享链接或 YAML）', 'Unsupported QR payload'),
  }
}

// ── Formatting Helpers ──────────────────────────────────────────────────────

export function formatProfileTime(ts: number): string {
  if (!ts) return ''
  const diffSec = Math.floor((Date.now() - ts) / 1000)
  if (diffSec < 60) return L('刚刚', 'Just now')
  if (diffSec < 3600) return L(`${Math.floor(diffSec / 60)} 分钟前`, `${Math.floor(diffSec / 60)}m ago`)
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatExpireDate(unixSec?: number): string {
  if (!unixSec || unixSec <= 0) return L('长期有效', 'No expiry')
  const d = new Date(unixSec * 1000)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function sourceBadgeLabel(source: ProfileSource): string {
  if (source === 'url') return L('链接', 'URL')
  if (source === 'file') return L('文件', 'File')
  return L('二维码', 'QR')
}

export function renderQuotaHtml(info?: SubscriptionInfo): string {
  if (!info) return ''
  const used = Math.max(0, (info.upload || 0) + (info.download || 0))
  const total = Math.max(0, info.total || 0)
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  const tone = pct >= 95 ? 'danger' : pct >= 80 ? 'warn' : 'ok'
  const expireStr = formatExpireDate(info.expire)

  return `
    <div class="proxy-quota">
      ${
        total > 0
          ? `<div class="proxy-quota-track"><div class="proxy-quota-fill ${tone}" style="width:${pct}%"></div></div>`
          : ''
      }
      <div class="proxy-quota-meta mdr-num">
        <span>${total > 0 ? `${formatBytes(used)} / ${formatBytes(total)}` : formatBytes(used)}</span>
        <span>${escapeHtml(expireStr)}</span>
      </div>
    </div>
  `
}

// ── Modals (URL Import, QR Import, CodeMirror 6 YAML Editor) ────────────────

const MODAL_CLOSE_SVG = iconSvg('close', 18)
const CAMERA_SVG = iconSvg('camera', 16)
const CLIPBOARD_SVG = iconSvg('paste', 16)
const UPLOAD_SVG = iconSvg('qrScan', 28)

export function openUrlImportModal(
  modalRoot: HTMLElement,
  onImported: (profile: ProxyProfile) => Promise<void> | void,
): void {
  modalRoot.innerHTML = ''
  const backdrop = document.createElement('div')
  backdrop.className = 'proxy-modal-backdrop'
  backdrop.dataset.modal = 'url'
  backdrop.innerHTML = `
    <div class="proxy-modal" role="dialog" aria-modal="true" aria-labelledby="proxy-url-modal-title">
      <div class="proxy-modal-head">
        <h2 class="proxy-modal-title" id="proxy-url-modal-title">${L('通过链接导入', 'Import from URL')}</h2>
        <button type="button" class="mdr-icon-btn" data-close-modal aria-label="${L('关闭', 'Close')}">${MODAL_CLOSE_SVG}</button>
      </div>
      <form class="proxy-modal-body" id="proxy-url-import-form">
        <div class="proxy-field">
          <label for="sub-url-input">${L('订阅链接', 'Subscription URL')}</label>
          <input class="mdr-input mdr-mono" id="sub-url-input" name="url" type="text" placeholder="https://example.com/subscribe.yaml" autocomplete="off" required />
        </div>
        <div class="proxy-field">
          <label for="sub-name-input">${L('配置名称（留空自动识别）', 'Profile Name (optional)')}</label>
          <input class="mdr-input" id="sub-name-input" name="name" type="text" placeholder="${L('自动从响应头或域名提取', 'Auto-detect from header or host')}" autocomplete="off" />
        </div>
        <div class="proxy-modal-error" id="sub-url-error" hidden></div>
        <div class="proxy-modal-foot">
          <button type="button" class="mdr-btn mdr-btn-text" data-close-modal>${L('取消', 'Cancel')}</button>
          <button type="submit" class="mdr-btn mdr-btn-filled" id="sub-url-submit">${L('导入', 'Import')}</button>
        </div>
      </form>
    </div>
  `
  modalRoot.appendChild(backdrop)

  let busy = false
  const close = () => {
    window.removeEventListener('keydown', onKeyDown)
    backdrop.remove()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) close()
  }
  window.addEventListener('keydown', onKeyDown)

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !busy) close()
    if ((e.target as Element).closest('[data-close-modal]') && !busy) close()
  })

  const urlInput = backdrop.querySelector<HTMLInputElement>('#sub-url-input')!
  const nameInput = backdrop.querySelector<HTMLInputElement>('#sub-name-input')!
  const errBox = backdrop.querySelector<HTMLElement>('#sub-url-error')!
  const submitBtn = backdrop.querySelector<HTMLButtonElement>('#sub-url-submit')!
  const form = backdrop.querySelector<HTMLFormElement>('#proxy-url-import-form')!

  urlInput.focus()

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (busy) return
    const rawUrl = urlInput.value.trim()
    if (!rawUrl) return
    busy = true
    errBox.hidden = true
    submitBtn.disabled = true
    submitBtn.textContent = L('导入中…', 'Importing…')
    try {
      const res = await fetchSubscriptionFromUrl(rawUrl, {
        explicitName: nameInput.value.trim() || undefined,
        source: 'url',
      })
      if (!res.ok || !res.profile) {
        errBox.textContent = res.error || L('导入失败', 'Import failed')
        errBox.hidden = false
        return
      }
      await onImported(res.profile)
      close()
    } catch (err) {
      errBox.textContent = err instanceof Error ? err.message : String(err)
      errBox.hidden = false
    } finally {
      busy = false
      submitBtn.disabled = false
      submitBtn.textContent = L('导入', 'Import')
    }
  })
}

export function openQrImportModal(
  modalRoot: HTMLElement,
  onImported: (profile: ProxyProfile) => Promise<void> | void,
): void {
  modalRoot.innerHTML = ''
  const backdrop = document.createElement('div')
  backdrop.className = 'proxy-modal-backdrop'
  backdrop.dataset.modal = 'qr'
  backdrop.innerHTML = `
    <div class="proxy-modal" role="dialog" aria-modal="true" aria-labelledby="proxy-qr-modal-title">
      <div class="proxy-modal-head">
        <h2 class="proxy-modal-title" id="proxy-qr-modal-title">${L('通过二维码导入', 'Import from QR Code')}</h2>
        <button type="button" class="mdr-icon-btn" data-close-modal aria-label="${L('关闭', 'Close')}">${MODAL_CLOSE_SVG}</button>
      </div>
      <div class="proxy-modal-body">
        <div class="proxy-qr-dropzone" id="qr-dropzone" role="button" tabindex="0">
          <div class="proxy-qr-drop-icon">${UPLOAD_SVG}</div>
          <div class="proxy-qr-drop-title">${L('点击选择或拖放二维码图片', 'Click or drop a QR code image')}</div>
          <div class="proxy-qr-drop-hint">${L('支持按 Ctrl+V 直接粘贴截图', 'Or press Ctrl+V to paste a screenshot')}</div>
          <input type="file" id="qr-file-input" accept="image/*" hidden />
        </div>

        <div class="proxy-qr-camera-wrap" id="qr-camera-wrap" hidden>
          <video id="qr-camera-video" playsinline muted></video>
        </div>

        <div class="proxy-qr-actions">
          <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="qr-paste-btn">${CLIPBOARD_SVG} ${L('粘贴剪贴板', 'Paste Clipboard')}</button>
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="qr-camera-btn">${CAMERA_SVG} <span id="qr-camera-lbl">${L('摄像头扫描', 'Camera Scan')}</span></button>
        </div>

        <div class="proxy-modal-status" id="qr-status" hidden></div>
        <div class="proxy-modal-error" id="qr-error" hidden></div>
      </div>
    </div>
  `
  modalRoot.appendChild(backdrop)

  let busy = false
  let closed = false
  let stream: MediaStream | null = null
  let scanTimer: number | null = null

  const dropzone = backdrop.querySelector<HTMLElement>('#qr-dropzone')!
  const fileInput = backdrop.querySelector<HTMLInputElement>('#qr-file-input')!
  const pasteBtn = backdrop.querySelector<HTMLButtonElement>('#qr-paste-btn')!
  const cameraBtn = backdrop.querySelector<HTMLButtonElement>('#qr-camera-btn')!
  const cameraLbl = backdrop.querySelector<HTMLElement>('#qr-camera-lbl')!
  const cameraWrap = backdrop.querySelector<HTMLElement>('#qr-camera-wrap')!
  const videoEl = backdrop.querySelector<HTMLVideoElement>('#qr-camera-video')!
  const statusEl = backdrop.querySelector<HTMLElement>('#qr-status')!
  const errorEl = backdrop.querySelector<HTMLElement>('#qr-error')!

  const setStatus = (msg: string) => {
    statusEl.textContent = msg
    statusEl.hidden = !msg
  }
  const setError = (msg: string) => {
    errorEl.textContent = msg
    errorEl.hidden = !msg
  }

  const stopCamera = () => {
    if (scanTimer !== null) {
      window.clearInterval(scanTimer)
      scanTimer = null
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
      stream = null
    }
    videoEl.srcObject = null
    cameraWrap.hidden = true
    cameraLbl.textContent = L('摄像头扫描', 'Camera Scan')
  }

  const close = () => {
    closed = true
    stopCamera()
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('paste', onPaste)
    backdrop.remove()
  }

  const handleDecodedText = async (decoded: string) => {
    if (busy || closed) return
    busy = true
    stopCamera()
    setError('')
    setStatus(L('已识别二维码，正在解析配置…', 'QR decoded, importing profile…'))
    try {
      const res = await importProfileFromQrPayload(decoded)
      if (!res.ok) {
        setStatus('')
        setError(res.error)
        return
      }
      await onImported(res.profile)
      close()
    } catch (err) {
      setStatus('')
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      busy = false
    }
  }

  const handleImageBlob = async (blob: Blob) => {
    if (busy || closed) return
    setError('')
    setStatus(L('正在识别二维码…', 'Decoding QR code…'))
    const decoded = await decodeQrFromBlob(blob)
    if (!decoded) {
      setStatus('')
      setError(L('未在图片中识别到有效二维码', 'No valid QR code found in image'))
      return
    }
    await handleDecodedText(decoded)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) close()
  }

  const onPaste = (e: ClipboardEvent) => {
    if (busy || closed) return
    const items = e.clipboardData?.items
    if (items) {
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            e.preventDefault()
            void handleImageBlob(file)
            return
          }
        }
      }
    }
    // Fallback to native clipboard image (Windows screenshot)
    void (async () => {
      const clip = await mdrBridge.fs.clipboard().catch(() => ({} as { text?: string; imageDataUrl?: string }))
      if (clip.imageDataUrl) {
        setError('')
        setStatus(L('正在识别剪贴板截图…', 'Decoding clipboard image…'))
        const decoded = await decodeQrFromDataUrl(clip.imageDataUrl)
        if (decoded) {
          await handleDecodedText(decoded)
        } else {
          setStatus('')
          setError(L('未在剪贴板图片中识别到有效二维码', 'No valid QR code found in clipboard image'))
        }
      }
    })()
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('paste', onPaste)

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !busy) close()
    if ((e.target as Element).closest('[data-close-modal]') && !busy) close()
  })

  dropzone.addEventListener('click', () => {
    if (!busy) fileInput.click()
  })
  dropzone.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !busy) {
      e.preventDefault()
      fileInput.click()
    }
  })

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropzone.classList.add('dragover')
  })
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover')
  })
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault()
    dropzone.classList.remove('dragover')
    const file = e.dataTransfer?.files?.[0]
    if (file) void handleImageBlob(file)
  })

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file) void handleImageBlob(file)
  })

  pasteBtn.addEventListener('click', async () => {
    if (busy) return
    setError('')
    const clip = await mdrBridge.fs.clipboard().catch(() => ({} as { text?: string; imageDataUrl?: string }))
    if (clip.imageDataUrl) {
      setStatus(L('正在识别剪贴板图片…', 'Decoding clipboard image…'))
      const decoded = await decodeQrFromDataUrl(clip.imageDataUrl)
      if (!decoded) {
        setStatus('')
        setError(L('未在剪贴板图片中识别到有效二维码', 'No valid QR code found in clipboard image'))
        return
      }
      await handleDecodedText(decoded)
      return
    }
    if (clip.text?.trim()) {
      await handleDecodedText(clip.text.trim())
      return
    }
    setError(L('剪贴板中没有图片或配置链接', 'Clipboard has no image or profile link'))
  })

  cameraBtn.addEventListener('click', async () => {
    if (stream) {
      stopCamera()
      return
    }
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(L('当前设备不支持摄像头扫描', 'Camera scanning unavailable on this device'))
      return
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })
      if (closed) {
        stopCamera()
        return
      }
      videoEl.srcObject = stream
      await videoEl.play().catch(() => {})
      cameraWrap.hidden = false
      cameraLbl.textContent = L('停止扫描', 'Stop Camera')

      const offCanvas = document.createElement('canvas')
      const offCtx = offCanvas.getContext('2d', { willReadFrequently: true })
      scanTimer = window.setInterval(() => {
        if (closed || busy || !offCtx || videoEl.readyState < 2 || !videoEl.videoWidth) return
        offCanvas.width = videoEl.videoWidth
        offCanvas.height = videoEl.videoHeight
        offCtx.drawImage(videoEl, 0, 0, offCanvas.width, offCanvas.height)
        const imgData = offCtx.getImageData(0, 0, offCanvas.width, offCanvas.height)
        const code = jsQR(imgData.data, offCanvas.width, offCanvas.height, {
          inversionAttempts: 'attemptBoth',
        })
        if (code?.data) {
          void handleDecodedText(code.data)
        }
      }, 220)
    } catch {
      stopCamera()
      setError(L('无法访问摄像头（未检测到设备或权限被拒绝）', 'Camera unavailable or permission denied'))
    }
  })
}

export function openYamlEditorModal(
  modalRoot: HTMLElement,
  profile: ProxyProfile,
  onSave: (updated: { name: string; yaml: string; proxyCount: number; ruleCount: number }) => Promise<void> | void,
): void {
  modalRoot.innerHTML = ''
  const backdrop = document.createElement('div')
  backdrop.className = 'proxy-modal-backdrop'
  backdrop.dataset.modal = 'editor'
  backdrop.innerHTML = `
    <div class="proxy-modal proxy-modal-wide" role="dialog" aria-modal="true" aria-labelledby="proxy-edit-modal-title">
      <div class="proxy-modal-head">
        <div class="proxy-edit-head-left">
          <h2 class="proxy-modal-title" id="proxy-edit-modal-title">${L('编辑配置', 'Edit Profile')}</h2>
          <input class="mdr-input proxy-edit-name" id="edit-profile-name" type="text" value="${escapeHtml(profile.name)}" placeholder="${L('配置名称', 'Profile Name')}" />
        </div>
        <button type="button" class="mdr-icon-btn" data-close-modal aria-label="${L('关闭', 'Close')}">${MODAL_CLOSE_SVG}</button>
      </div>
      <div class="proxy-modal-body proxy-edit-body">
        <div class="proxy-yaml-status valid" id="edit-yaml-status"></div>
        <div class="proxy-cm-wrap" id="edit-profile-cm-host"></div>
      </div>
      <div class="proxy-modal-foot proxy-edit-foot">
        <span class="mdr-muted mdr-mono" style="font-size:11.5px">Ctrl+S ${L('保存', 'Save')}</span>
        <div class="mdr-row" style="gap:8px">
          <button type="button" class="mdr-btn mdr-btn-text" data-close-modal>${L('取消', 'Cancel')}</button>
          <button type="button" class="mdr-btn mdr-btn-filled" id="edit-profile-save">${L('保存', 'Save')}</button>
        </div>
      </div>
    </div>
  `
  modalRoot.appendChild(backdrop)

  const nameInput = backdrop.querySelector<HTMLInputElement>('#edit-profile-name')!
  const statusBadge = backdrop.querySelector<HTMLElement>('#edit-yaml-status')!
  const cmHost = backdrop.querySelector<HTMLElement>('#edit-profile-cm-host')!
  const saveBtn = backdrop.querySelector<HTMLButtonElement>('#edit-profile-save')!

  let latestValidation = validateMihomoYaml(profile.yaml)
  let editorHandle: MdrCodeEditorHandle | null = null
  let saving = false

  const updateValidationUi = (text: string) => {
    latestValidation = validateMihomoYaml(text)
    if (latestValidation.ok) {
      statusBadge.className = 'proxy-yaml-status valid mdr-num'
      statusBadge.textContent = L(
        `YAML 语法有效 · ${latestValidation.proxyCount} 节点 · ${latestValidation.ruleCount} 规则`,
        `Valid YAML · ${latestValidation.proxyCount} proxies · ${latestValidation.ruleCount} rules`,
      )
      saveBtn.disabled = false
    } else {
      statusBadge.className = 'proxy-yaml-status invalid'
      statusBadge.textContent = `${L('语法错误', 'Syntax Error')}: ${latestValidation.error ?? ''}`
      saveBtn.disabled = true
    }
  }

  const close = () => {
    window.removeEventListener('keydown', onKeyDown)
    editorHandle?.destroy()
    editorHandle = null
    backdrop.remove()
  }

  const commitSave = async () => {
    if (saving || !editorHandle) return
    const currentYaml = editorHandle.getValue()
    updateValidationUi(currentYaml)
    if (!latestValidation.ok) return
    saving = true
    saveBtn.disabled = true
    saveBtn.textContent = L('保存中…', 'Saving…')
    try {
      await onSave({
        name: nameInput.value.trim() || profile.name,
        yaml: currentYaml,
        proxyCount: latestValidation.proxyCount,
        ruleCount: latestValidation.ruleCount,
      })
      close()
    } finally {
      saving = false
      saveBtn.disabled = false
      saveBtn.textContent = L('保存', 'Save')
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !saving) close()
  }
  window.addEventListener('keydown', onKeyDown)

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !saving) close()
    if ((e.target as Element).closest('[data-close-modal]') && !saving) close()
  })

  saveBtn.addEventListener('click', () => {
    void commitSave()
  })

  updateValidationUi(profile.yaml)

  editorHandle = mountCodeEditor(cmHost, {
    id: 'proxy-yaml-cm',
    value: profile.yaml,
    language: 'yaml',
    height: '440px',
    foldGutter: true,
    lineWrapping: false,
    onChange: (val) => updateValidationUi(val),
    onCtrlS: () => {
      void commitSave()
    },
  })
}
