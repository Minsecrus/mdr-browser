import type { XrayTraceSnapshot } from '@shared/index'

export interface XrayPhases {
  dnsMs: number
  tcpMs: number
  tlsMs: number
  h2h3Ms: number
  ttfbMs: number
  downloadMs: number
  domCssomMs: number
  layoutPaintMs: number
}

export interface XrayRequest {
  id: string
  startedAt: number
  offsetMs: number
  method: string
  url: string
  host: string
  path: string
  status: number
  protocol: string
  tlsVersion?: string
  resourceType: 'document' | 'fetch' | 'script' | 'style' | 'image' | 'font' | 'other'
  sizeBytes: number
  fromCache: boolean
  cacheStatus?: string
  proxyRule?: string
  mocked?: boolean
  phases: XrayPhases
  totalMs: number
  requestHeaders: Record<string, string>
  responseHeaders: Record<string, string>
  setCookies: string[]
  corsNotes: string[]
  cspNotes: string[]
  cspBlocked?: string[]
  cacheNote: string
}

export interface MockRule {
  id: string
  enabled: boolean
  pattern: string
  kind: 'redirect' | 'inline-json' | 'cors-bypass' | 'csp-bypass'
  target: string
  statusCode: number
}

export interface CorsCheckRow {
  check: string
  expected: string
  actual: string
  status: 'pass' | 'warn' | 'fail' | 'info'
}

export interface CorsDiagnosis {
  isCrossOrigin: boolean
  isPreflight: boolean
  preflightMatch?: XrayRequest
  overall: 'pass' | 'warn' | 'fail' | 'same-origin'
  rows: CorsCheckRow[]
}

export interface CspDirective {
  name: string
  sources: { token: string; level: 'ok' | 'warn' | 'blocked' }[]
}

export interface CookieAuditItem {
  name: string
  valuePreview: string
  domain: string
  path: string
  sameSite: string
  httpOnly: boolean
  secure: boolean
  partitioned: boolean
  maxAge: string
  issues: string[]
}

export interface CacheInspection {
  status: number
  is304: boolean
  fromCache: boolean
  cacheControl: string
  directives: string[]
  etag: string
  etagStrength: 'strong' | 'weak' | 'none'
  lastModified: string
  age: string
  expires: string
  revalidationState: 'fresh' | 'revalidated-304' | 'no-store' | 'must-revalidate' | 'heuristic'
  note: string
}

export const PHASE_DEFS: { key: keyof XrayPhases; label: string; color: string }[] = [
  { key: 'dnsMs', label: 'DNS', color: '#4285f4' },
  { key: 'tcpMs', label: 'TCP', color: '#fbbc04' },
  { key: 'tlsMs', label: 'TLS', color: '#a142f4' },
  { key: 'h2h3Ms', label: 'H2/H3', color: '#24c1e0' },
  { key: 'ttfbMs', label: 'TTFB', color: '#34a853' },
  { key: 'downloadMs', label: 'Download', color: '#1a73e8' },
  { key: 'domCssomMs', label: 'DOM/CSSOM', color: '#fa7b17' },
  { key: 'layoutPaintMs', label: 'Layout/Paint', color: '#e91e63' },
]

export const DEFAULT_TRACKING_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'spm',
  'vd_source',
  'fbclid',
  'gclid',
  'yclid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'si',
  'ref_src',
]

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 ms'
  if (ms < 10) return `${ms.toFixed(1)} ms`
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

function parseUrlParts(rawUrl: string): { host: string; path: string } {
  try {
    const u = new URL(rawUrl)
    return { host: u.host || u.protocol.replace(':', ''), path: `${u.pathname}${u.search}` || '/' }
  } catch {
    return { host: 'local', path: rawUrl }
  }
}

function normalizeHeaders(raw?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const [k, v] of Object.entries(raw)) {
    out[k.toLowerCase()] = String(v)
  }
  return out
}

function inferResourceType(url: string, mime?: string): XrayRequest['resourceType'] {
  const m = (mime ?? '').toLowerCase()
  if (m.includes('html')) return 'document'
  if (m.includes('json') || m.includes('xml') || m.includes('event-stream')) return 'fetch'
  if (m.includes('javascript') || m.includes('ecmascript')) return 'script'
  if (m.includes('css')) return 'style'
  if (m.includes('image')) return 'image'
  if (m.includes('font')) return 'font'
  const clean = url.split('?')[0].toLowerCase()
  if (clean.endsWith('.js') || clean.endsWith('.mjs')) return 'script'
  if (clean.endsWith('.css')) return 'style'
  if (/\.(png|jpe?g|webp|svg|avif|gif|ico)$/.test(clean)) return 'image'
  if (/\.(woff2?|ttf|otf)$/.test(clean)) return 'font'
  if (clean.includes('/api/') || clean.endsWith('.json')) return 'fetch'
  return 'document'
}

export function normalizeProtocol(proto: string): string {
  const p = (proto || 'h2').toLowerCase()
  if (p.includes('h3') || p.includes('http/3') || p.includes('quic')) return 'H3'
  if (p.includes('h2') || p.includes('http/2')) return 'H2'
  if (p.includes('1.1')) return 'HTTP/1.1'
  if (p.includes('mdr')) return 'mdr/local'
  return proto.toUpperCase()
}

export function sumPhases(p: XrayPhases): number {
  return (
    Math.max(0, p.dnsMs) +
    Math.max(0, p.tcpMs) +
    Math.max(0, p.tlsMs) +
    Math.max(0, p.h2h3Ms) +
    Math.max(0, p.ttfbMs) +
    Math.max(0, p.downloadMs) +
    Math.max(0, p.domCssomMs) +
    Math.max(0, p.layoutPaintMs)
  )
}

export function fromTraceSnapshot(snap: XrayTraceSnapshot, idPrefix = 'snap'): XrayRequest {
  const headers = normalizeHeaders(snap.headers)
  const { host, path } = parseUrlParts(snap.url)
  const proto = normalizeProtocol(snap.protocol)
  const phases: XrayPhases = {
    dnsMs: Math.max(0, snap.dnsMs || 0),
    tcpMs: Math.max(0, snap.tcpMs || 0),
    tlsMs: Math.max(0, snap.tlsMs || 0),
    h2h3Ms: proto === 'H3' || proto === 'H2' ? Math.max(0, (snap.tlsMs || 0) * 0.15) : 0,
    ttfbMs: Math.max(0, snap.ttfbMs || 0),
    downloadMs: Math.max(0, (snap.ttfbMs || 0) * 0.35),
    domCssomMs: Math.max(0, snap.domInteractiveMs || 0),
    layoutPaintMs: Math.max(0, snap.layoutPaintMs || 0),
  }
  const setCookieHeader = headers['set-cookie']
  return {
    id: `${idPrefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    startedAt: Date.now(),
    offsetMs: 0,
    method: 'GET',
    url: snap.url,
    host,
    path,
    status: 200,
    protocol: proto,
    tlsVersion: snap.url.startsWith('https://') ? 'TLS 1.3' : undefined,
    resourceType: inferResourceType(snap.url, headers['content-type']),
    sizeBytes: Number(headers['content-length'] ?? 0) || 4096,
    fromCache: /cache|304|memory|disk/i.test(snap.cacheNote || ''),
    cacheStatus: /memory/i.test(snap.cacheNote || '') ? 'Memory' : /disk/i.test(snap.cacheNote || '') ? 'Disk' : undefined,
    phases,
    totalMs: sumPhases(phases),
    requestHeaders: {},
    responseHeaders: headers,
    setCookies: setCookieHeader ? setCookieHeader.split(/\r?\n|,(?=\s*[a-zA-Z0-9_-]+=)/) : [],
    corsNotes: snap.corsNotes ?? [],
    cspNotes: snap.cspNotes ?? [],
    cacheNote: snap.cacheNote ?? '',
  }
}

export function fromLiveEvent(raw: Record<string, unknown>, baseTimeMs: number): XrayRequest {
  const url = String(raw.url ?? 'https://unknown/')
  const { host, path } = parseUrlParts(url)
  const reqHeaders = normalizeHeaders(raw.requestHeaders as Record<string, string> | undefined)
  const resHeaders = normalizeHeaders(
    (raw.responseHeaders ?? raw.headers) as Record<string, string> | undefined,
  )
  const proto = normalizeProtocol(String(raw.protocol ?? raw.alpn ?? 'h2'))
  const phases: XrayPhases = {
    dnsMs: Number(raw.dnsMs ?? 0) || 0,
    tcpMs: Number(raw.tcpMs ?? 0) || 0,
    tlsMs: Number(raw.tlsMs ?? 0) || 0,
    h2h3Ms: Number(raw.h2h3Ms ?? raw.negotiationMs ?? 0) || 0,
    ttfbMs: Number(raw.ttfbMs ?? 0) || 0,
    downloadMs: Number(raw.downloadMs ?? raw.receiveMs ?? 0) || 0,
    domCssomMs: Number(raw.domInteractiveMs ?? raw.domCssomMs ?? 0) || 0,
    layoutPaintMs: Number(raw.layoutPaintMs ?? 0) || 0,
  }
  const startedAt = Number(raw.startedAt ?? raw.timestamp ?? Date.now())
  const rawSetCookies = Array.isArray(raw.setCookies)
    ? raw.setCookies.map(String)
    : resHeaders['set-cookie']
      ? [resHeaders['set-cookie']]
      : []

  return {
    id: String(raw.id ?? `evt_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
    startedAt,
    offsetMs: Math.max(0, startedAt - baseTimeMs),
    method: String(raw.method ?? 'GET').toUpperCase(),
    url,
    host,
    path,
    status: Number(raw.status ?? raw.statusCode ?? 200),
    protocol: proto,
    tlsVersion: raw.tlsVersion ? String(raw.tlsVersion) : url.startsWith('https://') ? 'TLS 1.3' : undefined,
    resourceType: inferResourceType(url, resHeaders['content-type'] ?? String(raw.mimeType ?? '')),
    sizeBytes: Number(raw.sizeBytes ?? raw.encodedDataLength ?? resHeaders['content-length'] ?? 0),
    fromCache: Boolean(raw.fromCache || raw.wasCached || Number(raw.status) === 304),
    cacheStatus: raw.cacheStatus ? String(raw.cacheStatus) : undefined,
    proxyRule: raw.proxyRule ? String(raw.proxyRule) : undefined,
    mocked: Boolean(raw.mocked),
    phases,
    totalMs: Number(raw.totalMs) || sumPhases(phases),
    requestHeaders: reqHeaders,
    responseHeaders: resHeaders,
    setCookies: rawSetCookies,
    corsNotes: Array.isArray(raw.corsNotes) ? raw.corsNotes.map(String) : [],
    cspNotes: Array.isArray(raw.cspNotes) ? raw.cspNotes.map(String) : [],
    cspBlocked: Array.isArray(raw.cspBlocked) ? raw.cspBlocked.map(String) : undefined,
    cacheNote: String(raw.cacheNote ?? ''),
  }
}

// ── .HAR 1.2 & .PCAP JSON Importers ─────────────────────────────────────────

export function parseHarOrPcapJson(jsonText: string): XrayRequest[] {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>

  // 1. Standard HAR 1.2 format
  const harLog = parsed.log as { entries?: Record<string, unknown>[] } | undefined
  if (harLog && Array.isArray(harLog.entries)) {
    const entries = harLog.entries
    const firstTs = entries.length
      ? Date.parse(String(entries[0].startedDateTime ?? '')) || Date.now()
      : Date.now()

    return entries.map((entry, idx) => {
      const req = (entry.request ?? {}) as Record<string, unknown>
      const res = (entry.response ?? {}) as Record<string, unknown>
      const timings = (entry.timings ?? {}) as Record<string, number>
      const url = String(req.url ?? 'https://example.com/')
      const { host, path } = parseUrlParts(url)

      const reqHeaders: Record<string, string> = {}
      if (Array.isArray(req.headers)) {
        for (const h of req.headers as { name?: string; value?: string }[]) {
          if (h?.name) reqHeaders[h.name.toLowerCase()] = String(h.value ?? '')
        }
      }

      const resHeaders: Record<string, string> = {}
      const setCookies: string[] = []
      if (Array.isArray(res.headers)) {
        for (const h of res.headers as { name?: string; value?: string }[]) {
          if (!h?.name) continue
          const k = h.name.toLowerCase()
          const v = String(h.value ?? '')
          if (k === 'set-cookie') setCookies.push(v)
          resHeaders[k] = resHeaders[k] ? `${resHeaders[k]}, ${v}` : v
        }
      }

      const pos = (n?: number) => (typeof n === 'number' && n > 0 ? n : 0)
      const ssl = pos(timings.ssl)
      const connect = pos(timings.connect)
      const tcpMs = connect > ssl && ssl > 0 ? connect - ssl : connect
      const proto = normalizeProtocol(String(res.httpVersion ?? req.httpVersion ?? 'h2'))
      const mime = String(((res.content as Record<string, unknown> | undefined)?.mimeType) ?? resHeaders['content-type'] ?? '')
      const resourceType = inferResourceType(url, mime)

      const phases: XrayPhases = {
        dnsMs: pos(timings.dns),
        tcpMs,
        tlsMs: ssl,
        h2h3Ms: pos(timings.send),
        ttfbMs: pos(timings.wait),
        downloadMs: pos(timings.receive),
        domCssomMs: resourceType === 'document' ? Number(entry._domInteractiveMs ?? 0) : 0,
        layoutPaintMs: resourceType === 'document' ? Number(entry._layoutPaintMs ?? 0) : 0,
      }

      const startedAt = Date.parse(String(entry.startedDateTime ?? '')) || firstTs + idx * 10
      const content = (res.content ?? {}) as Record<string, unknown>
      const sizeBytes = Number(res._transferSize ?? res.bodySize ?? content.size ?? 0)
      const status = Number(res.status ?? 200)
      const fromCache = Boolean(
        entry._fromCache ||
          status === 304 ||
          (sizeBytes === 0 && status === 200 && phases.ttfbMs < 3),
      )

      return {
        id: `har_${idx}_${Date.now().toString(36)}`,
        startedAt,
        offsetMs: Math.max(0, startedAt - firstTs),
        method: String(req.method ?? 'GET').toUpperCase(),
        url,
        host,
        path,
        status,
        protocol: proto,
        tlsVersion: url.startsWith('https://') ? 'TLS 1.3' : undefined,
        resourceType,
        sizeBytes: Math.max(0, sizeBytes),
        fromCache,
        cacheStatus: entry._fromCache ? String(entry._fromCache) : status === 304 ? '304 Revalidated' : undefined,
        proxyRule: entry._proxyRule ? String(entry._proxyRule) : undefined,
        phases,
        totalMs: pos(Number(entry.time)) || sumPhases(phases),
        requestHeaders: reqHeaders,
        responseHeaders: resHeaders,
        setCookies,
        corsNotes: [],
        cspNotes: [],
        cacheNote: resHeaders['cache-control'] ?? '',
      }
    })
  }

  // 2. Direct array of Xray events or Wireshark/tshark PCAP JSON packets
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.packets)
      ? parsed.packets
      : Array.isArray(parsed.requests)
        ? parsed.requests
        : null

  if (list) {
    const baseTime = Date.now()
    return (list as Record<string, unknown>[]).map((item, idx) => {
      // Wireshark tshark -T json structure: { _source: { layers: { frame, ip, tcp, http, dns, tls } } }
      const source = item._source as { layers?: Record<string, Record<string, unknown>> } | undefined
      if (source?.layers) {
        const layers = source.layers
        const http = layers.http ?? {}
        const dns = layers.dns ?? {}
        const tls = layers.tls ?? {}
        const ip = layers.ip ?? layers.ipv6 ?? {}
        const frame = layers.frame ?? {}
        const host = String(
          http['http.host'] ?? dns['dns.qry.name'] ?? ip['ip.dst'] ?? ip['ipv6.dst'] ?? 'packet',
        )
        const uri = String(http['http.request.uri'] ?? '/')
        const proto = layers.quic ? 'H3' : layers.http2 ? 'H2' : layers.http ? 'HTTP/1.1' : layers.dns ? 'DNS' : 'TCP'
        const relSec = Number(frame['frame.time_relative'] ?? idx * 0.01)
        const len = Number(frame['frame.len'] ?? 0)
        const isDns = Boolean(layers.dns)
        const isTls = Boolean(layers.tls)
        const phases: XrayPhases = {
          dnsMs: isDns ? 12 : 0,
          tcpMs: !isDns && !isTls ? 8 : 0,
          tlsMs: isTls ? 22 : 0,
          h2h3Ms: layers.http2 || layers.quic ? 4 : 0,
          ttfbMs: layers.http ? 18 : 0,
          downloadMs: Math.max(1, len / 1200),
          domCssomMs: 0,
          layoutPaintMs: 0,
        }
        return {
          id: `pcap_${idx}_${Date.now().toString(36)}`,
          startedAt: baseTime + Math.round(relSec * 1000),
          offsetMs: Math.round(relSec * 1000),
          method: String(http['http.request.method'] ?? (isDns ? 'DNS' : 'PKT')).toUpperCase(),
          url: `${isTls ? 'https' : 'http'}://${host}${uri}`,
          host,
          path: uri,
          status: Number(http['http.response.code'] ?? 200),
          protocol: proto,
          tlsVersion: isTls ? 'TLS 1.3' : undefined,
          resourceType: layers.http ? 'fetch' : 'other',
          sizeBytes: len,
          fromCache: false,
          phases,
          totalMs: sumPhases(phases),
          requestHeaders: {},
          responseHeaders: { 'x-pcap-frame': String(frame['frame.number'] ?? idx + 1) },
          setCookies: [],
          corsNotes: [],
          cspNotes: [],
          cacheNote: 'Imported from PCAP JSON',
        }
      }
      return fromLiveEvent(item, baseTime)
    })
  }

  throw new Error('Unsupported HAR / PCAP JSON structure')
}

// ── Web Mechanism Explainers ────────────────────────────────────────────────

export function analyzeCors(req: XrayRequest, allRequests: XrayRequest[]): CorsDiagnosis {
  const origin = req.requestHeaders['origin'] ?? ''
  const acao = req.responseHeaders['access-control-allow-origin'] ?? ''
  const acac = req.responseHeaders['access-control-allow-credentials'] ?? ''
  const acam = req.responseHeaders['access-control-allow-methods'] ?? ''
  const acah = req.responseHeaders['access-control-allow-headers'] ?? ''
  const vary = req.responseHeaders['vary'] ?? ''

  let reqOrigin = ''
  try {
    reqOrigin = new URL(req.url).origin
  } catch {
    reqOrigin = ''
  }

  const isPreflight = req.method === 'OPTIONS' && Boolean(req.requestHeaders['access-control-request-method'])
  const isCrossOrigin = Boolean(origin && reqOrigin && origin !== reqOrigin) || Boolean(acao) || isPreflight

  const preflightMatch = !isPreflight
    ? allRequests.find(
        (r) =>
          r.method === 'OPTIONS' &&
          r.url === req.url &&
          r.id !== req.id,
      )
    : undefined

  if (!isCrossOrigin) {
    return {
      isCrossOrigin: false,
      isPreflight: false,
      overall: 'same-origin',
      rows: [
        {
          check: 'Origin Policy',
          expected: reqOrigin || 'Same-Origin',
          actual: origin || 'Same-Origin (no Origin header)',
          status: 'pass',
        },
      ],
    }
  }

  const rows: CorsCheckRow[] = []
  let hasFail = false
  let hasWarn = false

  // 1. Origin vs ACAO
  const acaoMatches = acao === '*' || (Boolean(origin) && acao === origin)
  if (!acao) {
    hasFail = true
    rows.push({
      check: 'Access-Control-Allow-Origin',
      expected: origin || '*',
      actual: 'Missing (Blocked by browser)',
      status: 'fail',
    })
  } else if (acao === '*' && acac.toLowerCase() === 'true') {
    hasFail = true
    rows.push({
      check: 'ACAO + Credentials',
      expected: `Explicit origin (${origin || 'https://...'})`,
      actual: 'ACAO: * with Credentials: true (Invalid)',
      status: 'fail',
    })
  } else if (!acaoMatches && origin) {
    hasFail = true
    rows.push({
      check: 'Access-Control-Allow-Origin',
      expected: origin,
      actual: acao,
      status: 'fail',
    })
  } else {
    rows.push({
      check: 'Access-Control-Allow-Origin',
      expected: origin || '*',
      actual: acao,
      status: 'pass',
    })
  }

  // 2. Credentials
  rows.push({
    check: 'Access-Control-Allow-Credentials',
    expected: acac ? 'true' : 'Optional',
    actual: acac || 'Not set',
    status: acac.toLowerCase() === 'true' ? (acao === '*' ? 'fail' : 'pass') : 'info',
  })

  // 3. Preflight / Methods
  const acrm = req.requestHeaders['access-control-request-method'] ?? preflightMatch?.requestHeaders['access-control-request-method']
  const effectiveAcam = acam || preflightMatch?.responseHeaders['access-control-allow-methods'] || ''
  if (isPreflight || preflightMatch) {
    const methodOk = !acrm || effectiveAcam.toUpperCase().includes(acrm.toUpperCase()) || effectiveAcam.includes('*')
    if (!methodOk) hasFail = true
    rows.push({
      check: 'Preflight OPTIONS',
      expected: acrm || req.method,
      actual: effectiveAcam || 'Missing Allow-Methods',
      status: methodOk ? 'pass' : 'fail',
    })
  }

  // 4. Headers
  const acrh = req.requestHeaders['access-control-request-headers']
  const effectiveAcah = acah || preflightMatch?.responseHeaders['access-control-allow-headers'] || ''
  if (acrh || effectiveAcah) {
    rows.push({
      check: 'Allow-Headers',
      expected: acrh || 'Configured',
      actual: effectiveAcah || 'Missing',
      status: effectiveAcah ? 'pass' : 'warn',
    })
    if (!effectiveAcah) hasWarn = true
  }

  // 5. Vary: Origin check
  if (acao && acao !== '*' && !vary.toLowerCase().includes('origin')) {
    hasWarn = true
    rows.push({
      check: 'Vary: Origin',
      expected: 'Vary: Origin (CDN cache safety)',
      actual: vary || 'Missing',
      status: 'warn',
    })
  }

  return {
    isCrossOrigin: true,
    isPreflight,
    preflightMatch,
    overall: hasFail ? 'fail' : hasWarn ? 'warn' : 'pass',
    rows,
  }
}

export function parseCsp(req: XrayRequest): { reportOnly: boolean; directives: CspDirective[]; raw: string } {
  const enforce = req.responseHeaders['content-security-policy'] ?? ''
  const reportOnlyRaw = req.responseHeaders['content-security-policy-report-only'] ?? ''
  const raw = enforce || reportOnlyRaw
  const reportOnly = !enforce && Boolean(reportOnlyRaw)

  if (!raw.trim()) {
    return { reportOnly: false, directives: [], raw: '' }
  }

  const blockedSet = new Set((req.cspBlocked ?? []).map((b) => b.toLowerCase()))
  const directives: CspDirective[] = raw
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const tokens = part.split(/\s+/).filter(Boolean)
      const name = tokens[0] ?? ''
      const sources = tokens.slice(1).map((token) => {
        const lower = token.toLowerCase()
        let level: 'ok' | 'warn' | 'blocked' = 'ok'
        if (blockedSet.has(name.toLowerCase()) || blockedSet.has(lower)) {
          level = 'blocked'
        } else if (
          lower === "'unsafe-inline'" ||
          lower === "'unsafe-eval'" ||
          lower === '*' ||
          lower === 'http:' ||
          lower === 'data:'
        ) {
          level = 'warn'
        }
        return { token, level }
      })
      return { name, sources }
    })

  return { reportOnly, directives, raw }
}

export function parseSetCookies(req: XrayRequest): CookieAuditItem[] {
  const rawList = req.setCookies.length
    ? req.setCookies
    : req.responseHeaders['set-cookie']
      ? [req.responseHeaders['set-cookie']]
      : []

  return rawList
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(';').map((s) => s.trim()).filter(Boolean)
      const first = parts[0] ?? ''
      const eqIdx = first.indexOf('=')
      const name = eqIdx > 0 ? first.slice(0, eqIdx).trim() : first
      const val = eqIdx > 0 ? first.slice(eqIdx + 1).trim() : ''
      let domain = req.host
      let path = '/'
      let sameSite = 'Unset (Lax)'
      let httpOnly = false
      let secure = false
      let partitioned = false
      let maxAge = 'Session'

      for (const attr of parts.slice(1)) {
        const [kRaw, ...vRest] = attr.split('=')
        const k = kRaw.trim().toLowerCase()
        const v = vRest.join('=').trim()
        if (k === 'domain') domain = v
        else if (k === 'path') path = v
        else if (k === 'samesite') sameSite = v || 'None'
        else if (k === 'httponly') httpOnly = true
        else if (k === 'secure') secure = true
        else if (k === 'partitioned') partitioned = true
        else if (k === 'max-age') maxAge = `${v}s`
        else if (k === 'expires' && maxAge === 'Session') maxAge = v
      }

      const issues: string[] = []
      if (sameSite.toLowerCase() === 'none' && !secure) issues.push('SameSite=None requires Secure')
      if (partitioned && !secure) issues.push('Partitioned requires Secure')
      if (!httpOnly && /session|token|auth|sid/i.test(name)) issues.push('Auth cookie missing HttpOnly')
      if (!secure && req.url.startsWith('https://')) issues.push('Missing Secure flag')

      return {
        name,
        valuePreview: val.length > 18 ? `${val.slice(0, 15)}…` : val,
        domain,
        path,
        sameSite,
        httpOnly,
        secure,
        partitioned,
        maxAge,
        issues,
      }
    })
}

export function analyzeCache(req: XrayRequest): CacheInspection {
  const cc = req.responseHeaders['cache-control'] ?? ''
  const directives = cc
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const lower = cc.toLowerCase()
  const etag = req.responseHeaders['etag'] ?? ''
  const etagStrength: CacheInspection['etagStrength'] = !etag
    ? 'none'
    : etag.startsWith('W/')
      ? 'weak'
      : 'strong'
  const lastModified = req.responseHeaders['last-modified'] ?? ''
  const age = req.responseHeaders['age'] ?? ''
  const expires = req.responseHeaders['expires'] ?? ''
  const is304 = req.status === 304

  let revalidationState: CacheInspection['revalidationState'] = 'heuristic'
  if (is304) revalidationState = 'revalidated-304'
  else if (lower.includes('no-store')) revalidationState = 'no-store'
  else if (lower.includes('no-cache') || lower.includes('must-revalidate')) revalidationState = 'must-revalidate'
  else if (lower.includes('max-age=') || lower.includes('immutable') || req.fromCache) revalidationState = 'fresh'

  return {
    status: req.status,
    is304,
    fromCache: req.fromCache,
    cacheControl: cc || '—',
    directives,
    etag: etag || '—',
    etagStrength,
    lastModified: lastModified || '—',
    age: age ? `${age}s` : '—',
    expires: expires || '—',
    revalidationState,
    note: req.cacheNote || (is304 ? '304 Not Modified (ETag validated)' : req.fromCache ? 'Served from cache' : ''),
  }
}

export function stripTrackingUrl(rawUrl: string, params: string[]): { cleaned: string; removed: string[] } {
  try {
    const u = new URL(rawUrl)
    const removed: string[] = []
    const rules = params.map((p) => p.trim().toLowerCase()).filter(Boolean)
    const keys = Array.from(u.searchParams.keys())
    for (const key of keys) {
      const lk = key.toLowerCase()
      const matched = rules.some((r) => (r.endsWith('*') ? lk.startsWith(r.slice(0, -1)) : lk === r))
      if (matched) {
        u.searchParams.delete(key)
        removed.push(key)
      }
    }
    return { cleaned: u.toString(), removed }
  } catch {
    return { cleaned: rawUrl, removed: [] }
  }
}
