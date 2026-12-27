import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  mountCodeEditor,
  showToast,
  type BrowserTabInfo,
  type MdrCodeEditorHandle,
} from '@shared/index'
import './xray.css'
import {
  DEFAULT_TRACKING_PARAMS,
  PHASE_DEFS,
  analyzeCache,
  analyzeCors,
  escapeHtml,
  formatBytes,
  formatMs,
  fromLiveEvent,
  fromTraceSnapshot,
  parseCsp,
  parseHarOrPcapJson,
  parseSetCookies,
  stripTrackingUrl,
  sumPhases,
  type MockRule,
  type XrayRequest,
} from './parsers'

type XrayTab = 'waterfall' | 'interceptor' | 'tracking'
type DrawerTab = 'timing' | 'cors' | 'csp' | 'cookies' | 'cache' | 'headers'
type FilterChip = 'all' | 'document' | 'fetch' | 'assets' | 'h3' | 'cache' | 'mock' | 'error'

const MOCK_RULES_PREF = 'xray.mockRules'
const TRACKING_PARAMS_PREF = 'xray.trackingParams'

const SVG = {
  refresh: iconSvg('refresh', 15),
  upload: iconSvg('upload', 15),
  trash: iconSvg('trash', 15),
  close: iconSvg('close', 17),
  plus: iconSvg('plus', 15),
  copy: iconSvg('copy', 15),
}

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function createDevSampleTrace(): XrayRequest[] {
  const base = Date.now() - 1200
  const mk = (
    id: string,
    offsetMs: number,
    method: string,
    url: string,
    status: number,
    protocol: string,
    resourceType: XrayRequest['resourceType'],
    sizeBytes: number,
    phases: XrayRequest['phases'],
    extra: Partial<XrayRequest>,
  ): XrayRequest => {
    const u = new URL(url)
    return {
      id,
      startedAt: base + offsetMs,
      offsetMs,
      method,
      url,
      host: u.host,
      path: `${u.pathname}${u.search}`,
      status,
      protocol,
      tlsVersion: 'TLS 1.3',
      resourceType,
      sizeBytes,
      fromCache: false,
      phases,
      totalMs: sumPhases(phases),
      requestHeaders: {},
      responseHeaders: {},
      setCookies: [],
      corsNotes: [],
      cspNotes: [],
      cacheNote: '',
      ...extra,
    }
  }

  return [
    mk(
      'sample_doc',
      0,
      'GET',
      'https://docs.mdr.dev/architecture/network-stack',
      200,
      'H3',
      'document',
      28400,
      { dnsMs: 14, tcpMs: 0, tlsMs: 18, h2h3Ms: 4, ttfbMs: 42, downloadMs: 16, domCssomMs: 38, layoutPaintMs: 19 },
      {
        proxyRule: 'DOMAIN-SUFFIX,mdr.dev',
        requestHeaders: { accept: 'text/html', 'accept-encoding': 'br, zstd' },
        responseHeaders: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=300, stale-while-revalidate=60',
          etag: '"v4-98f2a1"',
          'content-security-policy':
            "default-src 'self'; script-src 'self' https://cdn.mdr.dev 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.mdr.dev; frame-ancestors 'none'",
        },
        setCookies: [
          'mdr_sid=9a8c7f12e4b0; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400',
          'theme_pref=dark; Path=/; SameSite=None; Partitioned; Secure',
        ],
        cspBlocked: ['https://tracker.example.net'],
        cacheNote: 'Fresh (max-age=300s)',
      },
    ),
    mk(
      'sample_opt',
      64,
      'OPTIONS',
      'https://api.mdr.dev/v1/telemetry/query',
      204,
      'H2',
      'fetch',
      0,
      { dnsMs: 8, tcpMs: 12, tlsMs: 16, h2h3Ms: 3, ttfbMs: 24, downloadMs: 0, domCssomMs: 0, layoutPaintMs: 0 },
      {
        proxyRule: 'DOMAIN-SUFFIX,mdr.dev',
        requestHeaders: {
          origin: 'https://docs.mdr.dev',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization, content-type',
        },
        responseHeaders: {
          'access-control-allow-origin': 'https://docs.mdr.dev',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-credentials': 'true',
          'access-control-max-age': '600',
          vary: 'Origin',
        },
      },
    ),
    mk(
      'sample_api',
      128,
      'POST',
      'https://api.mdr.dev/v1/telemetry/query',
      200,
      'H2',
      'fetch',
      6420,
      { dnsMs: 0, tcpMs: 0, tlsMs: 0, h2h3Ms: 2, ttfbMs: 56, downloadMs: 14, domCssomMs: 0, layoutPaintMs: 0 },
      {
        proxyRule: 'DOMAIN-SUFFIX,mdr.dev',
        requestHeaders: {
          origin: 'https://docs.mdr.dev',
          'content-type': 'application/json',
        },
        responseHeaders: {
          'content-type': 'application/json; charset=utf-8',
          'access-control-allow-origin': 'https://docs.mdr.dev',
          'access-control-allow-credentials': 'true',
          'cache-control': 'no-store',
          vary: 'Origin',
        },
      },
    ),
    mk(
      'sample_css',
      98,
      'GET',
      'https://cdn.mdr.dev/assets/ui.css',
      304,
      'H3',
      'style',
      0,
      { dnsMs: 0, tcpMs: 0, tlsMs: 0, h2h3Ms: 1, ttfbMs: 11, downloadMs: 0, domCssomMs: 14, layoutPaintMs: 8 },
      {
        fromCache: true,
        cacheStatus: '304 Revalidated',
        proxyRule: 'DIRECT',
        requestHeaders: { 'if-none-match': 'W/"css-412"' },
        responseHeaders: {
          'cache-control': 'public, max-age=3600, must-revalidate',
          etag: 'W/"css-412"',
          age: '184',
        },
        cacheNote: '304 Not Modified (ETag revalidated)',
      },
    ),
    mk(
      'sample_cors_fail',
      170,
      'GET',
      'https://thirdparty.example.org/metrics.json',
      403,
      'HTTP/1.1',
      'fetch',
      320,
      { dnsMs: 19, tcpMs: 24, tlsMs: 28, h2h3Ms: 0, ttfbMs: 62, downloadMs: 4, domCssomMs: 0, layoutPaintMs: 0 },
      {
        proxyRule: 'MATCH',
        requestHeaders: { origin: 'https://docs.mdr.dev' },
        responseHeaders: {
          'content-type': 'application/json',
          'cache-control': 'no-cache',
        },
      },
    ),
  ]
}

const state = {
  tab: 'waterfall' as XrayTab,
  tabsList: [] as BrowserTabInfo[],
  selectedTabId: undefined as number | undefined,
  recording: true,
  requests: [] as XrayRequest[],
  selectedId: null as string | null,
  drawerTab: 'timing' as DrawerTab,
  filterQuery: '',
  filterChip: 'all' as FilterChip,
  baseTimeMs: Date.now(),

  mockRules: [] as MockRule[],
  mockDraftPattern: '',
  mockDraftKind: 'inline-json' as MockRule['kind'],
  mockDraftTarget: '',
  mockDraftStatus: 200,
  mockDraftJson: '{\n  "ok": true,\n  "data": []\n}',
  stripEnabled: true,
  trackingParams: [...DEFAULT_TRACKING_PARAMS],
  testDirtyUrl: 'https://example.com/article?id=42&utm_source=twitter&utm_medium=social&spm=1001.2&vd_source=abc&fbclid=xyz',
}

function getFilteredRequests(): XrayRequest[] {
  const q = state.filterQuery.trim().toLowerCase()
  return state.requests.filter((r) => {
    if (q) {
      const hay = `${r.url} ${r.host} ${r.method} ${r.status} ${r.protocol} ${r.proxyRule ?? ''}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    switch (state.filterChip) {
      case 'document':
        return r.resourceType === 'document'
      case 'fetch':
        return r.resourceType === 'fetch' || r.method === 'OPTIONS'
      case 'assets':
        return r.resourceType === 'script' || r.resourceType === 'style' || r.resourceType === 'image' || r.resourceType === 'font'
      case 'h3':
        return r.protocol === 'H3'
      case 'cache':
        return r.fromCache || r.status === 304
      case 'mock':
        return Boolean(r.mocked)
      case 'error':
        return r.status >= 400
      default:
        return true
    }
  })
}

let prevBypassHosts = new Set<string>()

function isBypassKind(kind: MockRule['kind']): boolean {
  return kind === 'cors-bypass' || kind === 'csp-bypass'
}

function isInlineJsonKind(kind: string): boolean {
  return kind === 'inline-json' || kind === 'mock-json' || kind === 'mock'
}

function extractBypassHost(pattern: string): string {
  const trimmed = pattern.trim()
  if (!trimmed) return ''
  const withoutScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
  const hostPort = withoutScheme.split('/')[0] ?? ''
  const host = hostPort.startsWith('[')
    ? hostPort.replace(/\]:\d+\*?$/, ']')
    : hostPort.replace(/:\d+\*?$/, '')
  return host.trim().toLowerCase()
}

function toBridgeMockRule(rule: MockRule) {
  const isJson = isInlineJsonKind(rule.kind)
  const isRedirect = rule.kind === 'redirect'
  return {
    id: rule.id,
    enabled: rule.enabled,
    pattern: rule.pattern,
    urlPattern: rule.pattern,
    kind: rule.kind,
    target: rule.target,
    body: isJson ? rule.target : '',
    redirectUrl: isRedirect ? rule.target : '',
    headers: isJson ? { 'Content-Type': 'application/json; charset=utf-8' } : {},
    statusCode: rule.statusCode,
  }
}

async function syncMockRules() {
  await mdrBridge.db.preferences.set(MOCK_RULES_PREF, state.mockRules)

  const mockRulesPayload = state.mockRules
    .filter((r) => !isBypassKind(r.kind))
    .map(toBridgeMockRule)
  await mdrBridge.raw('net.setMockRules', { rules: mockRulesPayload }).catch(() => {})
  for (const rule of mockRulesPayload) {
    await mdrBridge.raw('net.mock.upsert', { rule }).catch(() => {})
  }

  const nextBypassHosts = new Set<string>()
  const disabledBypassHosts = new Set<string>()
  for (const rule of state.mockRules) {
    if (!isBypassKind(rule.kind)) continue
    const host = extractBypassHost(rule.pattern)
    if (!host) continue
    if (rule.enabled) nextBypassHosts.add(host)
    else disabledBypassHosts.add(host)
  }

  const toDisable = new Set<string>()
  for (const host of prevBypassHosts) {
    if (!nextBypassHosts.has(host)) toDisable.add(host)
  }
  for (const host of disabledBypassHosts) {
    if (!nextBypassHosts.has(host)) toDisable.add(host)
  }

  await Promise.all([
    ...[...toDisable].map((host) =>
      mdrBridge.raw('net.corsBypass.set', { host, enabled: false }).catch(() => {}),
    ),
    ...[...nextBypassHosts].map((host) =>
      mdrBridge.raw('net.corsBypass.set', { host, enabled: true }).catch(() => {}),
    ),
  ])
  prevBypassHosts = nextBypassHosts
}

function isXrayTab(tab: BrowserTabInfo): boolean {
  return (tab.url ?? '').trim().toLowerCase().startsWith('mdr://xray')
}

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

function getInspectableTabs(tabs: BrowserTabInfo[]): BrowserTabInfo[] {
  const visible = tabs.filter((t) => !isXrayTab(t))
  const webTabs = visible.filter((t) => isWebUrl(t.url ?? ''))
  const internalTabs = visible.filter((t) => !isWebUrl(t.url ?? ''))
  return [...webTabs, ...internalTabs]
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = text.trim()
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

function formatTabOptionLabel(tab: BrowserTabInfo): string {
  const rawUrl = (tab.url ?? '').trim()
  const cleanTitle = (tab.title ?? '')
    .trim()
    .replace(/\s*[·\-—|]\s*mdr(?:\s+browser)?$/i, '')
    .trim()

  if (isWebUrl(rawUrl)) {
    let host = ''
    try {
      host = new URL(rawUrl).hostname.replace(/^www\./i, '')
    } catch {
      host = ''
    }
    if (!cleanTitle) return truncateLabel(host || rawUrl, 34)
    if (host && !cleanTitle.toLowerCase().includes(host.toLowerCase())) {
      return `${truncateLabel(cleanTitle, 20)} · ${host}`
    }
    return truncateLabel(cleanTitle, 34)
  }

  if (rawUrl.toLowerCase().startsWith('mdr://')) {
    let page = ''
    try {
      page = new URL(rawUrl).host
    } catch {
      page = rawUrl.slice('mdr://'.length).replace(/\/.*$/, '')
    }
    const shortMdr = page ? `mdr://${page}` : 'mdr://'
    if (!cleanTitle || cleanTitle.toLowerCase() === shortMdr.toLowerCase()) {
      return shortMdr
    }
    return `${truncateLabel(cleanTitle, 18)} · ${shortMdr}`
  }

  return truncateLabel(cleanTitle || rawUrl || L('未命名标签页', 'Untitled Tab'), 34)
}

async function loadSnapshot() {
  const tabs = await mdrBridge.browser.tabs().catch(() => [] as BrowserTabInfo[])
  state.tabsList = tabs
  if (
    state.selectedTabId !== undefined &&
    !getInspectableTabs(tabs).some((t) => t.id === state.selectedTabId)
  ) {
    state.selectedTabId = undefined
  }

  const listParams: Record<string, unknown> =
    state.selectedTabId !== undefined ? { tabId: state.selectedTabId, limit: 200 } : { limit: 200 }
  const [rawList, snap] = await Promise.all([
    mdrBridge.raw<Record<string, unknown>[] | null>('net.xray.list', listParams).catch(() => null),
    mdrBridge.browser.xray(state.selectedTabId).catch(() => null),
  ])

  const collected: XrayRequest[] = []
  if (Array.isArray(rawList) && rawList.length > 0) {
    const minStart = Math.min(
      ...rawList.map((r) => Number(r.startedAt ?? r.timestampMs ?? r.timestamp ?? Date.now())),
    )
    state.baseTimeMs = minStart
    for (const item of rawList) {
      const startedAt = item.startedAt ?? item.timestampMs ?? item.timestamp
      collected.push(fromLiveEvent(startedAt !== undefined ? { ...item, startedAt } : item, minStart))
    }
  } else if (state.selectedTabId === undefined && snap && snap.url) {
    collected.push(fromTraceSnapshot(snap, 'snap'))
    if (!mdrBridge.isNative() && state.requests.length === 0) {
      collected.push(...createDevSampleTrace())
    }
  } else if (!mdrBridge.isNative() && snap && snap.url) {
    collected.push(fromTraceSnapshot(snap, 'snap'))
    if (state.requests.length === 0) {
      collected.push(...createDevSampleTrace())
    }
  }

  if (collected.length > 0) {
    state.requests = collected
    if (!state.selectedId || !collected.some((r) => r.id === state.selectedId)) {
      state.selectedId = collected[0].id
    }
  } else if (Array.isArray(rawList)) {
    state.requests = []
    state.selectedId = null
  }
}

function statusClass(status: number): string {
  if (status >= 500) return 'xray-s-5xx'
  if (status >= 400) return 'xray-s-4xx'
  if (status >= 300) return 'xray-s-3xx'
  return 'xray-s-2xx'
}

function renderWaterfallRow(req: XrayRequest, spanMs: number): string {
  const selected = req.id === state.selectedId
  const leftPct = Math.min(96, (req.offsetMs / spanMs) * 100)
  const widthPct = Math.max(1.2, Math.min(100 - leftPct, (req.totalMs / spanMs) * 100))
  const totalPhase = Math.max(0.1, sumPhases(req.phases))

  const segs = PHASE_DEFS.map((pd) => {
    const val = req.phases[pd.key]
    if (val <= 0) return ''
    const pct = (val / totalPhase) * 100
    return `<span class="xray-wf-seg" style="width:${pct.toFixed(2)}%;background:${pd.color}" title="${pd.label}: ${formatMs(val)}"></span>`
  }).join('')

  const protoCls = req.protocol === 'H3' ? 'h3' : req.protocol === 'H2' ? 'h2' : ''
  const badges = [
    `<span class="xray-badge ${protoCls}">${escapeHtml(req.protocol)}</span>`,
    req.fromCache ? `<span class="xray-badge cache">${escapeHtml(req.cacheStatus || 'Cache')}</span>` : '',
    req.proxyRule ? `<span class="xray-badge proxy" title="${L('代理规则', 'Proxy Rule')}">${escapeHtml(req.proxyRule)}</span>` : '',
    req.mocked ? `<span class="xray-badge mock">Mock</span>` : '',
  ]
    .filter(Boolean)
    .join('')

  return `
    <tr class="${selected ? 'selected' : ''}" data-req-id="${escapeHtml(req.id)}">
      <td>
        <div class="mdr-row" style="gap:5px">
          <span class="xray-status mdr-num ${statusClass(req.status)}">${req.status}</span>
          <span class="mdr-mono" style="font-size:11px;font-weight:600">${escapeHtml(req.method)}</span>
        </div>
      </td>
      <td class="xray-url-cell" title="${escapeHtml(req.url)}">
        <div style="overflow:hidden;text-overflow:ellipsis">${escapeHtml(req.path)}</div>
        <div class="xray-host">${escapeHtml(req.host)}</div>
      </td>
      <td><div class="xray-badges">${badges}</div></td>
      <td class="mdr-num">${formatBytes(req.sizeBytes)}</td>
      <td class="mdr-num">${formatMs(req.totalMs)}</td>
      <td>
        <div class="xray-wf-track" title="${escapeHtml(req.url)} · ${formatMs(req.totalMs)}">
          <div class="xray-wf-bar" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%">${segs}</div>
        </div>
      </td>
    </tr>
  `
}

function renderDrawer(req: XrayRequest): string {
  let bodyHtml = ''

  if (state.drawerTab === 'timing') {
    const maxPhase = Math.max(1, ...PHASE_DEFS.map((p) => req.phases[p.key]))
    const total = Math.max(0.1, sumPhases(req.phases))
    bodyHtml = `
      <div class="mdr-card-tonal">
        <div class="mdr-between" style="margin-bottom:8px">
          <strong style="font-size:12.5px">${L('全链路阶段耗时', 'Pipeline Phases')}</strong>
          <span class="mdr-pill mdr-num">${formatMs(req.totalMs)}</span>
        </div>
        <div class="mdr-grid" style="gap:7px">
          ${PHASE_DEFS.map((pd) => {
            const val = req.phases[pd.key]
            const w = val > 0 ? Math.max(3, (val / maxPhase) * 100) : 0
            const pct = Math.round((val / total) * 100)
            return `
              <div class="xray-phase-row">
                <span class="mdr-row" style="gap:6px"><i class="xray-dot" style="background:${pd.color}"></i>${pd.label}</span>
                <div class="xray-phase-track"><div class="xray-phase-fill" style="width:${w.toFixed(1)}%;background:${pd.color}"></div></div>
                <span class="mdr-num" style="text-align:right">${formatMs(val)} <span class="mdr-muted">${val > 0 ? `${pct}%` : ''}</span></span>
              </div>`
          }).join('')}
        </div>
      </div>
      <div class="mdr-card">
        <table class="mdr-table">
          <tbody>
            <tr><td class="mdr-muted">Protocol</td><td class="mdr-mono">${escapeHtml(req.protocol)} ${req.tlsVersion ? `· ${escapeHtml(req.tlsVersion)}` : ''}</td></tr>
            <tr><td class="mdr-muted">Proxy Rule</td><td class="mdr-mono">${escapeHtml(req.proxyRule ?? 'DIRECT')}</td></tr>
            <tr><td class="mdr-muted">Transfer</td><td class="mdr-num">${formatBytes(req.sizeBytes)}</td></tr>
            <tr><td class="mdr-muted">Start Offset</td><td class="mdr-num">+${formatMs(req.offsetMs)}</td></tr>
          </tbody>
        </table>
      </div>
    `
  } else if (state.drawerTab === 'cors') {
    const diag = analyzeCors(req, state.requests)
    const badgeCls =
      diag.overall === 'fail'
        ? 'xray-s-5xx'
        : diag.overall === 'warn'
          ? 'xray-s-4xx'
          : 'xray-s-2xx'
    const labelMap = {
      pass: L('CORS 通过', 'CORS Pass'),
      warn: L('CORS 警告', 'CORS Warn'),
      fail: L('CORS 拦截', 'CORS Fail'),
      'same-origin': L('同源请求', 'Same-Origin'),
    }
    bodyHtml = `
      <div class="mdr-between">
        <span class="xray-status ${badgeCls}" style="height:24px;padding:0 10px">${labelMap[diag.overall]}</span>
        ${
          diag.preflightMatch
            ? `<button class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-select-req="${escapeHtml(diag.preflightMatch.id)}">OPTIONS #${diag.preflightMatch.status}</button>`
            : diag.isPreflight
              ? `<span class="mdr-pill">Preflight OPTIONS</span>`
              : ''
        }
      </div>
      <table class="mdr-table">
        <thead><tr><th>${L('检查项', 'Check')}</th><th>${L('实际值', 'Actual')}</th><th>${L('状态', 'State')}</th></tr></thead>
        <tbody>
          ${diag.rows
            .map(
              (row) => `
            <tr>
              <td><strong>${escapeHtml(row.check)}</strong><div class="mdr-muted mdr-mono" style="font-size:11px">${escapeHtml(row.expected)}</div></td>
              <td class="mdr-mono" style="font-size:11.5px;word-break:break-all">${escapeHtml(row.actual)}</td>
              <td class="xray-check-${row.status}">${row.status.toUpperCase()}</td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
      ${
        req.corsNotes.length
          ? `<div class="mdr-card-tonal">${req.corsNotes.map((n) => `<div style="font-size:12px">${escapeHtml(n)}</div>`).join('')}</div>`
          : ''
      }
    `
  } else if (state.drawerTab === 'csp') {
    const csp = parseCsp(req)
    bodyHtml = `
      <div class="mdr-between">
        <strong style="font-size:12.5px">Content-Security-Policy</strong>
        <span class="mdr-pill">${!csp.raw ? L('未设置', 'None') : csp.reportOnly ? 'Report-Only' : 'Enforced'}</span>
      </div>
      ${
        req.cspBlocked?.length
          ? `<div class="mdr-card" style="background:var(--md-sys-color-error-container);color:var(--md-sys-color-on-error-container);padding:10px 12px">
              <strong style="font-size:12px">${L('已阻断来源', 'Blocked Sources')}</strong>
              <div class="xray-csp-tokens" style="margin-top:6px">
                ${req.cspBlocked.map((b) => `<span class="xray-csp-tok blocked mdr-mono">${escapeHtml(b)}</span>`).join('')}
              </div>
            </div>`
          : ''
      }
      ${
        csp.directives.length
          ? csp.directives
              .map(
                (d) => `
            <div class="xray-csp-dir">
              <strong class="mdr-mono" style="font-size:12px;color:var(--md-sys-color-primary)">${escapeHtml(d.name)}</strong>
              <div class="xray-csp-tokens">
                ${d.sources.map((s) => `<span class="xray-csp-tok mdr-mono ${s.level === 'ok' ? '' : s.level}">${escapeHtml(s.token)}</span>`).join('')}
              </div>
            </div>`,
              )
              .join('')
          : `<div class="mdr-card-tonal mdr-muted" style="font-size:12.5px">${L('响应头未包含 CSP 策略', 'No Content-Security-Policy header')}</div>`
      }
    `
  } else if (state.drawerTab === 'cookies') {
    const cookies = parseSetCookies(req)
    bodyHtml = cookies.length
      ? cookies
          .map(
            (c) => `
          <div class="mdr-card" style="padding:10px 12px;display:flex;flex-direction:column;gap:6px">
            <div class="mdr-between">
              <strong class="mdr-mono" style="font-size:12.5px">${escapeHtml(c.name)}</strong>
              <span class="mdr-muted mdr-mono" style="font-size:11px">${escapeHtml(c.maxAge)}</span>
            </div>
            <div class="xray-badges">
              <span class="xray-badge ${c.sameSite.toLowerCase() === 'strict' ? 'cache' : c.sameSite.toLowerCase() === 'none' ? 'proxy' : ''}">SameSite=${escapeHtml(c.sameSite)}</span>
              <span class="xray-badge ${c.httpOnly ? 'cache' : ''}">HttpOnly: ${c.httpOnly ? '✓' : '×'}</span>
              <span class="xray-badge ${c.secure ? 'cache' : ''}">Secure: ${c.secure ? '✓' : '×'}</span>
              <span class="xray-badge ${c.partitioned ? 'h3' : ''}">Partitioned: ${c.partitioned ? '✓' : '×'}</span>
            </div>
            <div class="mdr-muted mdr-mono" style="font-size:11px">${escapeHtml(c.domain)}${escapeHtml(c.path)}</div>
            ${
              c.issues.length
                ? `<div style="color:var(--md-sys-color-error);font-size:11.5px">${c.issues.map((i) => `• ${escapeHtml(i)}`).join('<br/>')}</div>`
                : ''
            }
          </div>`,
          )
          .join('')
      : `<div class="mdr-card-tonal mdr-muted" style="font-size:12.5px">${L('无 Set-Cookie 响应头', 'No Set-Cookie headers')}</div>`
  } else if (state.drawerTab === 'cache') {
    const cache = analyzeCache(req)
    const stateLabel: Record<typeof cache.revalidationState, string> = {
      fresh: L('新鲜缓存命中', 'Fresh / Cacheable'),
      'revalidated-304': '304 Not Modified',
      'no-store': 'No-Store (Bypass)',
      'must-revalidate': 'Revalidate Required',
      heuristic: L('启发式 / 默认', 'Heuristic'),
    }
    bodyHtml = `
      <div class="mdr-between">
        <span class="xray-status ${cache.is304 || cache.fromCache ? 'xray-s-2xx' : 'xray-s-3xx'}" style="height:24px;padding:0 10px">${stateLabel[cache.revalidationState]}</span>
        <span class="mdr-pill">ETag: ${cache.etagStrength}</span>
      </div>
      ${
        cache.directives.length
          ? `<div class="xray-csp-tokens">${cache.directives.map((d) => `<span class="xray-csp-tok mdr-mono">${escapeHtml(d)}</span>`).join('')}</div>`
          : ''
      }
      <table class="mdr-table">
        <tbody>
          <tr><td class="mdr-muted">Cache-Control</td><td class="mdr-mono" style="font-size:11.5px;word-break:break-all">${escapeHtml(cache.cacheControl)}</td></tr>
          <tr><td class="mdr-muted">ETag</td><td class="mdr-mono" style="font-size:11.5px">${escapeHtml(cache.etag)}</td></tr>
          <tr><td class="mdr-muted">Last-Modified</td><td class="mdr-mono" style="font-size:11.5px">${escapeHtml(cache.lastModified)}</td></tr>
          <tr><td class="mdr-muted">Age / Expires</td><td class="mdr-mono" style="font-size:11.5px">${escapeHtml(cache.age)} / ${escapeHtml(cache.expires)}</td></tr>
          ${cache.note ? `<tr><td class="mdr-muted">Note</td><td style="font-size:12px">${escapeHtml(cache.note)}</td></tr>` : ''}
        </tbody>
      </table>
    `
  } else {
    const renderHdrTable = (title: string, hdrs: Record<string, string>) => {
      const entries = Object.entries(hdrs)
      return `
        <div>
          <strong style="font-size:12px;display:block;margin-bottom:6px">${title} (${entries.length})</strong>
          ${
            entries.length
              ? `<table class="mdr-table"><tbody>${entries
                  .map(
                    ([k, v]) =>
                      `<tr><td class="mdr-mono mdr-muted" style="width:42%;word-break:break-word">${escapeHtml(k)}</td><td class="mdr-mono" style="word-break:break-all;font-size:11.5px">${escapeHtml(v)}</td></tr>`,
                  )
                  .join('')}</tbody></table>`
              : `<div class="mdr-muted" style="font-size:12px">—</div>`
          }
        </div>
      `
    }
    bodyHtml =
      renderHdrTable(L('响应头', 'Response Headers'), req.responseHeaders) +
      renderHdrTable(L('请求头', 'Request Headers'), req.requestHeaders)
  }

  return `
    <aside class="xray-drawer">
      <div class="xray-drawer-head">
        <div class="mdr-between">
          <div class="mdr-row" style="gap:6px;min-width:0">
            <span class="xray-status mdr-num ${statusClass(req.status)}">${req.status}</span>
            <strong class="mdr-mono" style="font-size:12px">${escapeHtml(req.method)}</strong>
            <span class="mdr-muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(req.url)}">${escapeHtml(req.host)}</span>
          </div>
          <button class="mdr-icon-btn" style="width:28px;height:28px" data-action="close-drawer">${SVG.close}</button>
        </div>
        <div class="mdr-mono mdr-muted" style="font-size:11px;word-break:break-all;max-height:34px;overflow:hidden">${escapeHtml(req.url)}</div>
        <div class="mdr-tabs" style="margin:2px -14px -12px;padding:0 10px">
          ${(
            [
              ['timing', L('耗时', 'Timing')],
              ['cors', 'CORS'],
              ['csp', 'CSP'],
              ['cookies', 'Cookie'],
              ['cache', L('缓存', 'Cache')],
              ['headers', L('头信息', 'Headers')],
            ] as [DrawerTab, string][]
          )
            .map(
              ([id, label]) =>
                `<button class="mdr-tab ${state.drawerTab === id ? 'active' : ''}" style="height:32px;padding:0 10px;font-size:12px" data-drawer-tab="${id}">${label}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="xray-drawer-body">${bodyHtml}</div>
    </aside>
  `
}

function renderWaterfallView(): string {
  const list = getFilteredRequests()
  const totalBytes = list.reduce((s, r) => s + r.sizeBytes, 0)
  const maxEnd = Math.max(10, ...list.map((r) => r.offsetMs + r.totalMs))
  const h2h3Count = list.filter((r) => r.protocol === 'H3' || r.protocol === 'H2').length
  const cacheCount = list.filter((r) => r.fromCache || r.status === 304).length
  const selected = state.requests.find((r) => r.id === state.selectedId) ?? null

  const chips: [FilterChip, string][] = [
    ['all', L('全部', 'All')],
    ['document', L('文档', 'Doc')],
    ['fetch', L('接口', 'API')],
    ['assets', L('资源', 'Assets')],
    ['error', L('错误', 'Errors')],
  ]

  return `
    <div class="xray-filter-bar">
      <input class="mdr-input" id="xray-search" value="${escapeHtml(state.filterQuery)}" placeholder="${L('筛选网址或域名…', 'Filter URL or host…')}" style="height:30px;width:240px" />
      ${chips
        .map(
          ([k, label]) =>
            `<button class="mdr-chip ${state.filterChip === k ? 'selected' : ''}" style="height:28px;font-size:12px" data-filter-chip="${k}">${label}</button>`,
        )
        .join('')}
      <span class="mdr-muted mdr-num" style="margin-left:auto;font-size:12px">
        <span id="xray-kpi-req">${list.length}</span> · <span id="xray-kpi-bytes">${formatBytes(totalBytes)}</span> · <span id="xray-kpi-time">${formatMs(maxEnd)}</span>
      </span>
    </div>

    <div class="xray-workspace">
      <div class="xray-table-wrap">
        <table class="xray-table">
          <thead>
            <tr>
              <th style="width:106px">${L('状态', 'Status')}</th>
              <th style="width:30%">${L('资源', 'Resource')}</th>
              <th style="width:20%">${L('协议', 'Protocol')}</th>
              <th style="width:76px">${L('大小', 'Size')}</th>
              <th style="width:76px">${L('耗时', 'Time')}</th>
              <th>${L('时间轴', 'Waterfall')} <span class="mdr-num mdr-muted" id="xray-max-end">(${formatMs(maxEnd)})</span></th>
            </tr>
          </thead>
          <tbody id="xray-waterfall-tbody">
            ${
              list.length
                ? list.map((r) => renderWaterfallRow(r, maxEnd)).join('')
                : `<tr><td colspan="6" class="mdr-muted" style="text-align:center;padding:32px">${L('暂无请求', 'No requests')}</td></tr>`
            }
          </tbody>
        </table>
      </div>
      ${selected ? renderDrawer(selected) : ''}
    </div>
  `
}

function renderInterceptorView(): string {
  const kindLabels: Record<MockRule['kind'], string> = {
    redirect: L('重定向至本地 Mock', 'Local Mock Redirect'),
    'inline-json': L('内联 JSON Mock', 'Inline JSON Mock'),
    'cors-bypass': L('CORS 放行', 'CORS Bypass'),
    'csp-bypass': L('CSP 绕过', 'CSP Bypass'),
  }

  return `
    <div class="xray-page-pad">
      <section class="mdr-panel">
        <div class="mdr-between" style="margin-bottom:12px">
          <strong style="font-size:14px">${L('新建网络拦截 / Mock / 绕过规则', 'Add Interceptor / Mock Rule')}</strong>
        </div>
        <form class="xray-rule-form" id="mock-rule-form">
          <input class="mdr-input mdr-mono" name="pattern" id="mock-pattern-input" value="${escapeHtml(state.mockDraftPattern)}" placeholder="https://api.example.com/v1/*" required />
          <select class="mdr-select" name="kind" id="mock-kind-select">
            <option value="redirect" ${state.mockDraftKind === 'redirect' ? 'selected' : ''}>${kindLabels.redirect}</option>
            <option value="inline-json" ${state.mockDraftKind === 'inline-json' ? 'selected' : ''}>${kindLabels['inline-json']}</option>
            <option value="cors-bypass" ${state.mockDraftKind === 'cors-bypass' ? 'selected' : ''}>${kindLabels['cors-bypass']}</option>
            <option value="csp-bypass" ${state.mockDraftKind === 'csp-bypass' ? 'selected' : ''}>${kindLabels['csp-bypass']}</option>
          </select>
          <input class="mdr-input mdr-mono" name="target" id="mock-target-input" value="${escapeHtml(state.mockDraftTarget)}" placeholder="${state.mockDraftKind === 'inline-json' ? L('使用下方 JSON 响应体编辑器', 'Using JSON body editor below') : 'http://127.0.0.1:3000/mock'}" ${state.mockDraftKind === 'inline-json' ? 'disabled' : ''} />
          <input class="mdr-input mdr-num" name="statusCode" id="mock-status-input" type="number" value="${state.mockDraftStatus}" min="100" max="599" />
          <button class="mdr-btn mdr-btn-filled" type="submit">${SVG.plus} ${L('添加', 'Add')}</button>
          <div id="mock-json-row" style="grid-column:1 / -1;display:${state.mockDraftKind === 'inline-json' ? 'flex' : 'none'};flex-direction:column;gap:6px;margin-top:4px">
            <div class="mdr-between" style="font-size:12px">
              <div class="mdr-row" style="gap:8px">
                <span class="mdr-muted">${L('JSON 响应体 (Ctrl+Enter 添加规则)', 'JSON Response Body (Ctrl+Enter to add)')}</span>
                <span class="xray-badge cache" id="mock-json-valid">Valid JSON</span>
              </div>
              <button class="mdr-btn mdr-btn-text mdr-btn-sm" type="button" data-action="format-mock-json">${L('格式化 JSON', 'Format JSON')}</button>
            </div>
            <div id="mock-json-mount"></div>
          </div>
        </form>
      </section>

      <section class="mdr-panel">
        <div class="mdr-between" style="margin-bottom:10px">
          <strong style="font-size:14px">${L('生效规则列表', 'Active Rules')}</strong>
          <span class="mdr-pill mdr-num">${state.mockRules.filter((r) => r.enabled).length} / ${state.mockRules.length}</span>
        </div>
        <table class="mdr-table">
          <thead>
            <tr>
              <th style="width:54px">${L('开关', 'On')}</th>
              <th>${L('URL 匹配模式', 'URL Pattern')}</th>
              <th style="width:155px">${L('动作', 'Action')}</th>
              <th>${L('目标 / 响应体', 'Target / Payload')}</th>
              <th style="width:64px">HTTP</th>
              <th style="width:44px"></th>
            </tr>
          </thead>
          <tbody>
            ${
              state.mockRules.length
                ? state.mockRules
                    .map(
                      (r) => `
                  <tr>
                    <td><input type="checkbox" class="mdr-switch" data-toggle-rule="${escapeHtml(r.id)}" ${r.enabled ? 'checked' : ''} /></td>
                    <td class="mdr-mono" style="word-break:break-all">${escapeHtml(r.pattern)}</td>
                    <td><span class="xray-badge ${r.kind.includes('bypass') ? 'proxy' : 'h2'}">${kindLabels[r.kind]}</span></td>
                    <td class="mdr-mono" style="font-size:12px;word-break:break-all">${escapeHtml(r.target || '—')}</td>
                    <td class="mdr-num">${r.statusCode}</td>
                    <td><button class="mdr-icon-btn" style="width:28px;height:28px" data-del-rule="${escapeHtml(r.id)}">${SVG.trash}</button></td>
                  </tr>`,
                    )
                    .join('')
                : `<tr><td colspan="6" class="mdr-muted" style="text-align:center;padding:24px">${L('暂无拦截规则', 'No mock or bypass rules')}</td></tr>`
            }
          </tbody>
        </table>
      </section>
    </div>
  `
}

function renderTrackingView(): string {
  const { cleaned, removed } = stripTrackingUrl(state.testDirtyUrl, state.trackingParams)
  return `
    <div class="xray-page-pad">
      <section class="mdr-panel">
        <div class="mdr-between">
          <strong style="font-size:14px">${L('自动移除追踪参数', 'Strip Tracking Params')}</strong>
          <input type="checkbox" class="mdr-switch" id="strip-master" ${state.stripEnabled ? 'checked' : ''} />
        </div>

        <form class="mdr-row" id="tracking-add-form" style="margin:14px 0 10px">
          <input class="mdr-input mdr-mono" id="tracking-new-param" placeholder="${L('添加参数，如 utm_*', 'Add param, e.g. utm_*')}" style="max-width:340px;flex:1" />
          <button class="mdr-icon-btn" type="submit" title="${L('添加', 'Add')}" aria-label="${L('添加', 'Add')}">${SVG.plus}</button>
          <button class="mdr-icon-btn" type="button" data-action="reset-tracking" title="${L('恢复默认', 'Reset')}" aria-label="${L('恢复默认', 'Reset')}">${SVG.refresh}</button>
        </form>

        <div class="xray-param-chips">
          ${state.trackingParams
            .map(
              (p) => `
            <button class="mdr-chip selected mdr-mono" style="height:26px;font-size:11.5px" data-rm-param="${escapeHtml(p)}" title="${L('点击移除', 'Remove')}">
              ${escapeHtml(p)} ×
            </button>`,
            )
            .join('')}
        </div>
      </section>

      <details class="mdr-panel" style="padding:14px 18px">
        <summary style="cursor:pointer;font-size:13.5px;font-weight:550;user-select:none">${L('测试链接净化', 'Test URL')}</summary>
        <div class="mdr-grid" style="gap:10px;margin-top:10px">
          <input class="mdr-input mdr-mono" id="strip-test-input" value="${escapeHtml(state.testDirtyUrl)}" style="width:100%" />
          <div class="mdr-card-tonal mdr-between" style="padding:10px 12px">
            <code class="mdr-mono" id="strip-cleaned-out" style="word-break:break-all">${escapeHtml(cleaned)}</code>
            <button class="mdr-icon-btn" data-action="copy-cleaned" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${SVG.copy}</button>
          </div>
        </div>
      </details>
    </div>
  `
}

async function main() {
  const settings = await bootMdrPage('xray')
  state.stripEnabled = settings.stripTrackingParams

  const params = new URLSearchParams(window.location.search)
  const initialHost = params.get('host') ?? params.get('url')
  if (initialHost) state.filterQuery = initialHost

  const [savedRules, savedTrack, activeBypassHosts] = await Promise.all([
    mdrBridge.db.preferences.get<MockRule[]>(MOCK_RULES_PREF, []),
    mdrBridge.db.preferences.get<string[] | null>(TRACKING_PARAMS_PREF, null),
    mdrBridge.raw<string[] | null>('net.corsBypass.list').catch(() => null),
  ])
  state.mockRules = Array.isArray(savedRules) ? savedRules : []
  if (Array.isArray(savedTrack) && savedTrack.length) state.trackingParams = savedTrack

  prevBypassHosts = new Set<string>()
  if (Array.isArray(activeBypassHosts)) {
    for (const h of activeBypassHosts) {
      if (typeof h === 'string' && h.trim()) prevBypassHosts.add(h.trim().toLowerCase())
    }
  }
  for (const r of state.mockRules) {
    if (isBypassKind(r.kind) && r.enabled) {
      const host = extractBypassHost(r.pattern)
      if (host) prevBypassHosts.add(host)
    }
  }

  await loadSnapshot()

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  const topbar = createTopbar({
    pageId: 'xray',
    rightHtml: `
      <select class="mdr-select" id="xray-tab-select" title="${L('选择抓包监听的标签页', 'Select target tab to inspect')}" aria-label="${L('选择抓包监听的标签页', 'Select target tab to inspect')}" style="height:30px;font-size:12px;max-width:240px"></select>
      <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-page-action="toggle-rec">
        <span class="xray-rec-dot" id="xray-rec-dot"></span>
        <span id="xray-rec-label">${L('录制中', 'Live')}</span>
      </button>
      <button class="mdr-icon-btn" data-page-action="import" title="${L('导入抓包 (.har/.json)', 'Import HAR / JSON')}" aria-label="${L('导入', 'Import')}">${SVG.upload}</button>
      <button class="mdr-icon-btn" data-page-action="refresh" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${SVG.refresh}</button>
      <button class="mdr-icon-btn" data-page-action="clear" title="${L('清空', 'Clear')}" aria-label="${L('清空', 'Clear')}">${SVG.trash}</button>
    `,
  })
  app.appendChild(topbar)

  const shell = document.createElement('main')
  shell.className = 'xray-shell'
  app.appendChild(shell)

  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.har,.json'
  fileInput.hidden = true
  app.appendChild(fileInput)

  const syncTabSelect = () => {
    const sel = topbar.querySelector<HTMLSelectElement>('#xray-tab-select')
    if (!sel) return
    const label = L('选择抓包监听的标签页', 'Select target tab to inspect')
    sel.title = label
    sel.setAttribute('aria-label', label)
    const tabs = getInspectableTabs(state.tabsList)
    const allOpt = `<option value="" ${state.selectedTabId === undefined ? 'selected' : ''}>${L('全部网页', 'All Tabs')}</option>`
    const tabOpts = tabs
      .map(
        (t) =>
          `<option value="${t.id}" ${t.id === state.selectedTabId ? 'selected' : ''} title="${escapeHtml(t.url || t.title)}">${escapeHtml(formatTabOptionLabel(t))}</option>`,
      )
      .join('')
    const nextHtml = allOpt + tabOpts
    let isPickerOpen = false
    try {
      isPickerOpen = sel.matches(':open')
    } catch {
      isPickerOpen = false
    }
    if (!isPickerOpen && sel.dataset.renderedHtml !== nextHtml) {
      sel.innerHTML = nextHtml
      sel.dataset.renderedHtml = nextHtml
    }
    const expectedVal = state.selectedTabId !== undefined ? String(state.selectedTabId) : ''
    if (sel.value !== expectedVal) {
      sel.value = expectedVal
    }
  }

  let activeMockJsonEditor: MdrCodeEditorHandle | null = null

  const updateMockJsonBadge = (raw: string) => {
    const badge = shell.querySelector<HTMLElement>('#mock-json-valid')
    if (!badge) return
    try {
      JSON.parse(raw)
      badge.textContent = 'Valid JSON'
      badge.className = 'xray-badge cache'
    } catch (err) {
      badge.textContent = err instanceof Error ? err.message : 'Invalid JSON'
      badge.className = 'xray-badge mock'
    }
  }

  const mountMockJsonEditor = () => {
    if (state.tab !== 'interceptor') return
    const mountEl = shell.querySelector<HTMLElement>('#mock-json-mount')
    if (!mountEl) return
    activeMockJsonEditor = mountCodeEditor(mountEl, {
      id: 'mock-json-editor',
      value: state.mockDraftJson,
      language: 'json',
      compact: true,
      minHeight: '112px',
      maxHeight: '260px',
      lineWrapping: true,
      onChange: (val) => {
        state.mockDraftJson = val
        updateMockJsonBadge(val)
      },
      onCtrlEnter: () => {
        shell.querySelector<HTMLFormElement>('#mock-rule-form')?.requestSubmit()
      },
    })
    updateMockJsonBadge(state.mockDraftJson)
  }

  const render = () => {
    activeMockJsonEditor?.destroy()
    activeMockJsonEditor = null

    const activeEl = document.activeElement as HTMLInputElement | null
    const restoreId =
      activeEl && (activeEl.id === 'xray-search' || activeEl.id === 'strip-test-input') ? activeEl.id : null
    const selStart = restoreId ? activeEl?.selectionStart ?? null : null
    const selEnd = restoreId ? activeEl?.selectionEnd ?? null : null

    syncTabSelect()
    const recDot = topbar.querySelector('#xray-rec-dot')
    const recLbl = topbar.querySelector('#xray-rec-label')
    recDot?.classList.toggle('paused', !state.recording)
    if (recLbl) recLbl.textContent = state.recording ? L('录制中', 'Live') : L('已暂停', 'Paused')

    shell.innerHTML = `
      <div class="xray-subbar">
        <div class="mdr-tabs" role="tablist">
          <button class="mdr-tab ${state.tab === 'waterfall' ? 'active' : ''}" data-xray-tab="waterfall">${L('请求', 'Requests')}</button>
          <button class="mdr-tab ${state.tab === 'interceptor' ? 'active' : ''}" data-xray-tab="interceptor">${L('拦截规则', 'Rules')}</button>
          <button class="mdr-tab ${state.tab === 'tracking' ? 'active' : ''}" data-xray-tab="tracking">${L('链接净化', 'URL Clean')}</button>
        </div>
      </div>
      ${
        state.tab === 'waterfall'
          ? renderWaterfallView()
          : state.tab === 'interceptor'
            ? renderInterceptorView()
            : renderTrackingView()
      }
    `

    mountMockJsonEditor()

    if (restoreId) {
      const nextEl = shell.querySelector<HTMLInputElement>(`#${restoreId}`)
      if (nextEl) {
        nextEl.focus()
        if (selStart !== null && selEnd !== null) nextEl.setSelectionRange(selStart, selEnd)
      }
    }
  }

  const updateWaterfallInPlace = () => {
    const tbody = shell.querySelector<HTMLElement>('#xray-waterfall-tbody')
    if (!tbody) return false
    const list = getFilteredRequests()
    const totalBytes = list.reduce((s, r) => s + r.sizeBytes, 0)
    const maxEnd = Math.max(10, ...list.map((r) => r.offsetMs + r.totalMs))
    const h2h3Count = list.filter((r) => r.protocol === 'H3' || r.protocol === 'H2').length
    const cacheCount = list.filter((r) => r.fromCache || r.status === 304).length

    const setText = (sel: string, text: string) => {
      const el = shell.querySelector<HTMLElement>(sel)
      if (el) el.textContent = text
    }
    setText('#xray-kpi-req', `${list.length} req`)
    setText('#xray-kpi-bytes', formatBytes(totalBytes))
    setText('#xray-kpi-time', formatMs(maxEnd))
    setText('#xray-kpi-proto', `H2/H3 ${list.length ? Math.round((h2h3Count / list.length) * 100) : 0}%`)
    setText('#xray-kpi-cache', `Cache ${list.length ? Math.round((cacheCount / list.length) * 100) : 0}%`)
    setText('#xray-max-end', `(${formatMs(maxEnd)})`)

    tbody.innerHTML = list.length
      ? list.map((r) => renderWaterfallRow(r, maxEnd)).join('')
      : `<tr><td colspan="6" class="mdr-muted" style="text-align:center;padding:32px">${L('暂无抓包记录，可刷新快照或拖入 .har / .pcap JSON', 'No requests captured. Refresh or drop a .har / .pcap JSON file.')}</td></tr>`
    return true
  }

  // Real-time stream listener (in-place update so #xray-search IME and open controls never blur)
  mdrBridge.on<Record<string, unknown>>('xray:event', (payload) => {
    if (!state.recording || !payload) return
    if (state.selectedTabId !== undefined && Number(payload.tabId) !== state.selectedTabId) return
    const ts = Number(payload.startedAt ?? payload.timestampMs ?? payload.timestamp ?? Date.now())
    if (state.requests.length === 0) state.baseTimeMs = ts
    const req = fromLiveEvent({ ...payload, startedAt: ts }, state.baseTimeMs)
    state.requests.push(req)
    if (state.requests.length > 500) state.requests.shift()
    if (state.tab === 'waterfall') {
      if (!updateWaterfallInPlace()) render()
    }
  })

  // Topbar events
  topbar.addEventListener('click', async (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-page-action]')?.dataset.pageAction
    if (!act) return
    if (act === 'refresh') {
      await loadSnapshot()
      render()
    } else if (act === 'toggle-rec') {
      state.recording = !state.recording
      render()
    } else if (act === 'import') {
      fileInput.click()
    } else if (act === 'clear') {
      state.requests = []
      state.selectedId = null
      const clearParams: Record<string, unknown> =
        state.selectedTabId !== undefined ? { tabId: state.selectedTabId } : {}
      void mdrBridge.raw('net.xray.clear', clearParams).catch(() => {})
      render()
    }
  })

  topbar.querySelector('#xray-tab-select')?.addEventListener('change', async (e) => {
    const val = (e.target as HTMLSelectElement).value
    state.selectedTabId = val ? Number(val) : undefined
    await loadSnapshot()
    render()
  })

  // Import HAR / PCAP JSON via file dialog or drag-and-drop
  const importText = (name: string, text: string) => {
    try {
      const items = parseHarOrPcapJson(text)
      state.requests = items
      state.selectedId = items[0]?.id ?? null
      state.tab = 'waterfall'
      showToast(`${L('已导入', 'Imported')} ${items.length} · ${name}`)
      render()
    } catch (err) {
      showToast(err instanceof Error ? err.message : L('导入失败', 'Import failed'))
    }
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    importText(file.name, await file.text())
  })

  shell.addEventListener('dragover', (e) => {
    e.preventDefault()
  })
  shell.addEventListener('drop', async (e) => {
    e.preventDefault()
    const file = e.dataTransfer?.files?.[0]
    if (file) importText(file.name, await file.text())
  })

  // Shell clicks
  shell.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement

    const tabBtn = target.closest<HTMLButtonElement>('[data-xray-tab]')
    if (tabBtn) {
      state.tab = tabBtn.dataset.xrayTab as XrayTab
      render()
      return
    }

    const chipBtn = target.closest<HTMLButtonElement>('[data-filter-chip]')
    if (chipBtn) {
      state.filterChip = chipBtn.dataset.filterChip as FilterChip
      render()
      return
    }

    const drawerTabBtn = target.closest<HTMLButtonElement>('[data-drawer-tab]')
    if (drawerTabBtn) {
      state.drawerTab = drawerTabBtn.dataset.drawerTab as DrawerTab
      render()
      return
    }

    const jumpBtn = target.closest<HTMLElement>('[data-select-req]')
    if (jumpBtn) {
      state.selectedId = jumpBtn.dataset.selectReq!
      render()
      return
    }

    const row = target.closest<HTMLTableRowElement>('tr[data-req-id]')
    if (row) {
      state.selectedId = row.dataset.reqId!
      render()
      return
    }

    const delRule = target.closest<HTMLElement>('[data-del-rule]')
    if (delRule) {
      const id = delRule.dataset.delRule!
      const removed = state.mockRules.find((r) => r.id === id)
      state.mockRules = state.mockRules.filter((r) => r.id !== id)
      await syncMockRules()
      if (!removed || !isBypassKind(removed.kind)) {
        void mdrBridge.raw('net.mock.remove', { id }).catch(() => {})
      }
      render()
      return
    }

    const rmParam = target.closest<HTMLElement>('[data-rm-param]')
    if (rmParam) {
      const p = rmParam.dataset.rmParam!
      state.trackingParams = state.trackingParams.filter((x) => x !== p)
      await mdrBridge.db.preferences.set(TRACKING_PARAMS_PREF, state.trackingParams)
      render()
      return
    }

    const actBtn = target.closest<HTMLElement>('[data-action]')
    if (!actBtn) return
    const action = actBtn.dataset.action
    if (action === 'close-drawer') {
      state.selectedId = null
      render()
    } else if (action === 'reset-tracking') {
      state.trackingParams = [...DEFAULT_TRACKING_PARAMS]
      await mdrBridge.db.preferences.set(TRACKING_PARAMS_PREF, state.trackingParams)
      showToast(L('已恢复默认参数', 'Defaults restored'))
      render()
    } else if (action === 'copy-cleaned') {
      const { cleaned } = stripTrackingUrl(state.testDirtyUrl, state.trackingParams)
      await mdrBridge.fs.copyText(cleaned)
      showToast(L('已复制净化链接', 'Cleaned URL copied'))
    } else if (action === 'format-mock-json' && activeMockJsonEditor) {
      try {
        const pretty = JSON.stringify(JSON.parse(activeMockJsonEditor.getValue()), null, 2)
        state.mockDraftJson = pretty
        activeMockJsonEditor.setValue(pretty)
        updateMockJsonBadge(pretty)
      } catch (err) {
        showToast(err instanceof Error ? err.message : L('JSON 格式错误', 'Invalid JSON'))
      }
    }
  })

  shell.addEventListener('change', async (e) => {
    const target = e.target as HTMLInputElement
    if (target.id === 'mock-kind-select') {
      state.mockDraftKind = (target as unknown as HTMLSelectElement).value as MockRule['kind']
      const isInlineJson = state.mockDraftKind === 'inline-json'
      const jsonRow = shell.querySelector<HTMLElement>('#mock-json-row')
      const targetInput = shell.querySelector<HTMLInputElement>('#mock-target-input')
      if (jsonRow) jsonRow.style.display = isInlineJson ? 'flex' : 'none'
      if (isInlineJson) activeMockJsonEditor?.view.requestMeasure()
      if (targetInput) {
        targetInput.disabled = isInlineJson
        targetInput.placeholder = isInlineJson
          ? L('使用下方 JSON 响应体编辑器', 'Using JSON body editor below')
          : 'http://127.0.0.1:3000/mock'
      }
    } else if (target.dataset.toggleRule) {
      const id = target.dataset.toggleRule
      state.mockRules = state.mockRules.map((r) => (r.id === id ? { ...r, enabled: target.checked } : r))
      await syncMockRules()
      render()
    } else if (target.id === 'strip-master') {
      state.stripEnabled = target.checked
      await mdrBridge.settings.update({ stripTrackingParams: state.stripEnabled })
      void mdrBridge.raw('net.trackingStripToggle', { enabled: state.stripEnabled }).catch(() => {})
      showToast(state.stripEnabled ? L('已启用追踪参数剥离', 'Tracking stripper ON') : L('已关闭追踪参数剥离', 'Tracking stripper OFF'))
    }
  })

  shell.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement
    if (target.id === 'xray-search') {
      state.filterQuery = target.value
      updateWaterfallInPlace()
    } else if (target.id === 'mock-pattern-input') {
      state.mockDraftPattern = target.value
    } else if (target.id === 'mock-target-input') {
      state.mockDraftTarget = target.value
    } else if (target.id === 'mock-status-input') {
      state.mockDraftStatus = Number(target.value) || 200
    } else if (target.id === 'strip-test-input') {
      state.testDirtyUrl = target.value
      const { cleaned, removed } = stripTrackingUrl(state.testDirtyUrl, state.trackingParams)
      const cntEl = shell.querySelector<HTMLElement>('#strip-removed-count')
      if (cntEl) cntEl.textContent = `-${removed.length} params`
      const outEl = shell.querySelector<HTMLElement>('#strip-cleaned-out')
      if (outEl) outEl.textContent = cleaned
    }
  })

  shell.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement
    if (form.id === 'mock-rule-form') {
      e.preventDefault()
      const fd = new FormData(form)
      const pattern = String(fd.get('pattern') ?? '').trim()
      if (!pattern) return
      const kind = String(fd.get('kind') ?? state.mockDraftKind) as MockRule['kind']
      const targetVal =
        kind === 'inline-json'
          ? (activeMockJsonEditor?.getValue() ?? state.mockDraftJson).trim()
          : String(fd.get('target') ?? '').trim()
      const rule: MockRule = {
        id: `rule_${Date.now().toString(36)}`,
        enabled: true,
        pattern,
        kind,
        target: targetVal,
        statusCode: Number(fd.get('statusCode') ?? 200) || 200,
      }
      state.mockRules = [rule, ...state.mockRules]
      state.mockDraftPattern = ''
      state.mockDraftTarget = ''
      await syncMockRules()
      showToast(L('规则已生效', 'Rule added'))
      render()
    } else if (form.id === 'tracking-add-form') {
      e.preventDefault()
      const input = form.querySelector<HTMLInputElement>('#tracking-new-param')!
      const val = input.value.trim()
      if (!val) return
      if (!state.trackingParams.includes(val)) {
        state.trackingParams = [...state.trackingParams, val]
        await mdrBridge.db.preferences.set(TRACKING_PARAMS_PREF, state.trackingParams)
      }
      render()
    }
  })

  render()
}

void main()
