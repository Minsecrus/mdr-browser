import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  showToast,
  type BrowserTabInfo,
  type MihomoCoreStatus,
} from '@shared/index'
import { observeHiDpiCanvas, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import './proxy.css'
import {
  DEFAULT_MIHOMO_CONFIG,
  applyMihomoConfig,
  closeMihomoConnection,
  escapeHtml,
  fetchMihomoSnapshot,
  formatBytes,
  formatSpeed,
  loadMihomoConfig,
  saveMihomoConfig,
  selectMihomoNode,
  switchMihomoMode,
  testMihomoDelay,
  type MihomoConfig,
  type MihomoConnection,
  type MihomoGroup,
  type MihomoNode,
  type MihomoSnapshot,
  type ProxyMode,
} from './mihomo-client'
import {
  fetchSubscriptionFromUrl,
  formatProfileTime,
  importProfileFromFile,
  loadProfilesState,
  openQrImportModal,
  openUrlImportModal,
  openYamlEditorModal,
  renderQuotaHtml,
  saveActiveProfileId,
  saveProfilesList,
  sourceBadgeLabel,
  type ProxyProfile,
} from './profiles'

type ProxyTab = 'nodes' | 'profiles' | 'connections'
type NodeSort = 'default' | 'latency' | 'name'
type ConnFilter = 'all' | 'tabs' | 'proxy' | 'direct'

const SPARK_LEN = 60
const SELECTED_GROUP_STORAGE_KEY = 'mdr.proxy.selectedGroup'
const NODE_SORT_STORAGE_KEY = 'mdr.proxy.nodeSort'
const GROUPS_EXPANDED_STORAGE_KEY = 'mdr.proxy.groupsExpanded'

function loadSavedSelectedGroup(): string {
  try {
    return window.localStorage.getItem(SELECTED_GROUP_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function saveSelectedGroup(group: string): void {
  try {
    if (group) window.localStorage.setItem(SELECTED_GROUP_STORAGE_KEY, group)
    else window.localStorage.removeItem(SELECTED_GROUP_STORAGE_KEY)
  } catch {
    // ignore storage errors
  }
}

function loadSavedNodeSort(): NodeSort {
  try {
    const raw = window.localStorage.getItem(NODE_SORT_STORAGE_KEY)
    if (raw === 'latency' || raw === 'name') return raw
  } catch {
    // ignore
  }
  return 'default'
}

function saveNodeSort(sort: NodeSort): void {
  try {
    window.localStorage.setItem(NODE_SORT_STORAGE_KEY, sort)
  } catch {
    // ignore
  }
}

function loadSavedGroupsExpanded(): boolean {
  try {
    return window.localStorage.getItem(GROUPS_EXPANDED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function saveGroupsExpanded(expanded: boolean): void {
  try {
    window.localStorage.setItem(GROUPS_EXPANDED_STORAGE_KEY, expanded ? '1' : '0')
  } catch {
    // ignore
  }
}

const SVG = {
  refresh: iconSvg('refresh', 17),
  zap: iconSvg('bolt', 17),
  search: iconSvg('search', 17),
  sliders: iconSvg('sliders', 17),
  plus: iconSvg('plus', 18),
  chevronDown: iconSvg('chevronDown', 16),
  check: iconSvg('check', 14),
  qr: iconSvg('qrCode', 18),
  file: iconSvg('upload', 18),
  link: iconSvg('cloudDownload', 18),
  code: iconSvg('code', 16),
  trash: iconSvg('trash', 16),
  activity: iconSvg('activity', 14),
  close: iconSvg('close', 15),
  start: iconSvg('play', 16),
  stop: iconSvg('stop', 16),
  terminal: iconSvg('terminal', 17),
  logs: iconSvg('list', 17),
}

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const DEFAULT_CORE_STATUS: MihomoCoreStatus = {
  coreMode: 'builtin',
  binaryFound: true,
  wintunFound: true,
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
}

const state = {
  config: { ...DEFAULT_MIHOMO_CONFIG } as MihomoConfig,
  core: { ...DEFAULT_CORE_STATUS } as MihomoCoreStatus,
  coreBusy: false,
  showConfig: false,
  showLogs: false,
  logsText: '',
  tab: 'nodes' as ProxyTab,
  snapshot: {
    connected: false,
    mode: 'rule' as ProxyMode,
    groups: [],
    nodes: {},
    connections: [],
    uploadTotal: 0,
    downloadTotal: 0,
    uploadBps: 0,
    downloadBps: 0,
  } as MihomoSnapshot,
  selectedGroup: loadSavedSelectedGroup(),
  groupsExpanded: loadSavedGroupsExpanded(),
  showNodeSearch: false,
  nodeQuery: '',
  nodeSort: loadSavedNodeSort(),
  testingNodes: new Set<string>(),
  batchTesting: false,

  // Profiles state
  profiles: [] as ProxyProfile[],
  activeProfileId: '',
  addMenuOpen: false,
  refreshingProfiles: new Set<string>(),
  activatingProfileId: '',

  // Connections state
  connQuery: '',
  connFilter: 'all' as ConnFilter,
  browserTabs: [] as BrowserTabInfo[],

  // 60s traffic history (bytes/sec)
  upHistory: new Array<number>(SPARK_LEN).fill(0),
  downHistory: new Array<number>(SPARK_LEN).fill(0),
  lastUploadTotal: -1,
  lastDownloadTotal: -1,
  lastPollTs: 0,
}

function getTabHosts(): Map<string, BrowserTabInfo> {
  const map = new Map<string, BrowserTabInfo>()
  for (const t of state.browserTabs) {
    try {
      const u = new URL(t.url)
      if (u.hostname) map.set(u.hostname.toLowerCase(), t)
    } catch {
      // ignore internal non-standard URLs
    }
  }
  return map
}

function matchTabForConn(conn: MihomoConnection, tabHosts: Map<string, BrowserTabInfo>): BrowserTabInfo | undefined {
  const host = conn.host.toLowerCase()
  if (!host || host === '—') return undefined
  if (tabHosts.has(host)) return tabHosts.get(host)
  for (const [th, tab] of tabHosts.entries()) {
    if (host.endsWith(`.${th}`) || th.endsWith(`.${host}`)) return tab
  }
  return undefined
}

function latencyBadge(delayMs: number, tested?: boolean): { cls: string; text: string } {
  if (!tested && delayMs <= 0) return { cls: 'idle', text: '—' }
  if (delayMs <= 0) return { cls: 'slow', text: L('失败', 'Timeout') }
  if (delayMs < 180) return { cls: 'fast', text: `${delayMs} ms` }
  if (delayMs <= 400) return { cls: 'med', text: `${delayMs} ms` }
  return { cls: 'slow', text: `${delayMs} ms` }
}

function pushTrafficSample(upBps: number, downBps: number) {
  state.snapshot.uploadBps = Math.max(0, upBps)
  state.snapshot.downloadBps = Math.max(0, downBps)
  state.upHistory.push(state.snapshot.uploadBps)
  state.downHistory.push(state.snapshot.downloadBps)
  if (state.upHistory.length > SPARK_LEN) state.upHistory.shift()
  if (state.downHistory.length > SPARK_LEN) state.downHistory.shift()
}

function drawSparkline(canvas: HTMLCanvasElement | null) {
  if (!canvas) return
  const { ctx, width: w, height: h } = sizeHiDpiCanvas(canvas, undefined, undefined, {
    minWidth: 120,
    minHeight: 34,
    fallbackWidth: 260,
    fallbackHeight: 38,
  })
  ctx.clearRect(0, 0, w, h)

  const styles = getComputedStyle(document.documentElement)
  const primary = styles.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
  const tertiary = styles.getPropertyValue('--md-sys-color-tertiary').trim() || '#65558f'
  const gridColor = styles.getPropertyValue('--md-sys-color-outline-variant').trim() || '#c4c7c5'

  const maxVal = Math.max(1024, ...state.downHistory, ...state.upHistory)
  const stepX = w / (SPARK_LEN - 1)
  const padTop = 4
  const padBot = 2
  const plotH = h - padTop - padBot

  ctx.strokeStyle = gridColor
  ctx.globalAlpha = 0.28
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(0, padTop + plotH * 0.5)
  ctx.lineTo(w, padTop + plotH * 0.5)
  ctx.stroke()
  ctx.globalAlpha = 1

  const drawSeries = (series: number[], color: string, fillAlpha: number) => {
    ctx.beginPath()
    for (let i = 0; i < series.length; i++) {
      const x = i * stepX
      const y = padTop + plotH - (Math.min(series[i], maxVal) / maxVal) * plotH
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.strokeStyle = color
    ctx.lineWidth = 1.6
    ctx.lineJoin = 'round'
    ctx.stroke()

    ctx.lineTo((series.length - 1) * stepX, h - padBot)
    ctx.lineTo(0, h - padBot)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.globalAlpha = fillAlpha
    ctx.fill()
    ctx.globalAlpha = 1
  }

  drawSeries(state.downHistory, primary, 0.16)
  drawSeries(state.upHistory, tertiary, 0.1)
}

function renderHeaderBar(): string {
  const { connected, mode, version, connections } = state.snapshot
  const core = state.core
  const isBuiltin = core.coreMode !== 'external'
  const effectiveConnected = connected || core.connected
  const isStarting = isBuiltin && core.starting && !effectiveConnected
  const chipCls = isStarting ? 'starting' : effectiveConnected ? 'online' : 'offline'
  const chipLabel = isBuiltin
    ? isStarting
      ? L('启动中…', 'Starting…')
      : effectiveConnected
        ? core.tunEnabled
          ? L('全局 TUN', 'TUN')
          : L('已连接', 'Connected')
        : core.running
          ? L('连接中…', 'Connecting…')
          : L('未开启', 'Off')
    : effectiveConnected
      ? L('已连接', 'Connected')
      : L('未连接', 'Offline')

  const verText = version || core.version
  const statusTip = verText
    ? `${isBuiltin ? `Built-in Mihomo · ${core.endpoint}` : state.config.endpoint} · ${verText}`
    : isBuiltin
      ? core.endpoint
      : state.config.endpoint

  return `
    <header class="proxy-header-bar">
      <div class="proxy-header-left">
        <div class="proxy-nav-pills" role="tablist">
          <button type="button" role="tab" aria-selected="${state.tab === 'nodes'}" class="proxy-nav-pill ${state.tab === 'nodes' ? 'active' : ''}" data-proxy-tab="nodes"><span class="proxy-nav-label">${L('节点', 'Nodes')}</span></button>
          <button type="button" role="tab" aria-selected="${state.tab === 'profiles'}" class="proxy-nav-pill ${state.tab === 'profiles' ? 'active' : ''}" data-proxy-tab="profiles"><span class="proxy-nav-label">${L('配置', 'Profiles')}${state.profiles.length ? `<span class="proxy-nav-count mdr-num">${state.profiles.length}</span>` : ''}</span></button>
          <button type="button" role="tab" aria-selected="${state.tab === 'connections'}" class="proxy-nav-pill ${state.tab === 'connections' ? 'active' : ''}" data-proxy-tab="connections"><span class="proxy-nav-label">${L('连接', 'Connections')}${connections.length ? `<span class="proxy-nav-count mdr-num">${connections.length}</span>` : ''}</span></button>
        </div>

        <button type="button" class="proxy-status-chip ${chipCls}" data-action="toggle-cfg" title="${escapeHtml(statusTip)}">
          <span class="proxy-status-dot"></span>
          <span class="mdr-num">${escapeHtml(chipLabel)}</span>
        </button>

        <div class="mdr-segmented proxy-mode-seg" id="proxy-mode" role="group" aria-label="${L('代理模式', 'Proxy Mode')}">
          ${(['rule', 'global', 'direct'] as ProxyMode[])
            .map(
              (m) =>
                `<button type="button" data-mode="${m}" class="${mode === m ? 'active' : ''}">${
                  m === 'rule' ? L('规则', 'Rule') : m === 'global' ? L('全局', 'Global') : L('直连', 'Direct')
                }</button>`,
            )
            .join('')}
        </div>
      </div>

      <div class="proxy-header-right">
        ${
          isBuiltin
            ? core.running || core.starting
              ? `<button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="core-stop" ${state.coreBusy ? 'disabled' : ''}>${SVG.stop} ${L('关闭', 'Stop')}</button>`
              : `<button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" data-action="core-start" ${state.coreBusy || !core.binaryFound ? 'disabled' : ''}>${SVG.start} ${L('开启', 'Start')}</button>`
            : ''
        }
        ${
          state.tab === 'nodes'
            ? `
          <button type="button" class="mdr-icon-btn ${state.showNodeSearch || state.nodeQuery ? 'active' : ''}" data-action="toggle-node-search" title="${L('搜索节点', 'Search nodes')}" aria-label="${L('搜索节点', 'Search nodes')}">${SVG.search}</button>
          <button type="button" class="mdr-icon-btn ${state.batchTesting ? 'is-busy' : ''}" data-action="test-all" ${state.batchTesting || !connected ? 'disabled' : ''} title="${L('当前组一键测速', 'Test group latency')}" aria-label="${L('测速', 'Test latency')}">${SVG.zap}</button>
        `
            : ''
        }
        ${
          state.tab === 'profiles'
            ? `
          <div class="proxy-add-anchor">
            <button
              type="button"
              id="proxy-add-btn"
              class="mdr-icon-btn proxy-add-trigger ${state.addMenuOpen ? 'active' : ''}"
              data-action="toggle-add-menu"
              aria-haspopup="menu"
              aria-expanded="${state.addMenuOpen}"
              title="${L('新建配置', 'Add profile')}"
              aria-label="${L('新建配置', 'Add profile')}"
            >${SVG.plus}</button>
            ${
              state.addMenuOpen
                ? `
              <div class="proxy-add-menu" id="proxy-add-menu" role="menu">
                <button type="button" class="proxy-add-menu-item" role="menuitem" data-add-mode="qr">
                  <span class="proxy-add-menu-icon">${SVG.qr}</span>
                  <span>${L('二维码', 'QR Code')}</span>
                </button>
                <button type="button" class="proxy-add-menu-item" role="menuitem" data-add-mode="file">
                  <span class="proxy-add-menu-icon">${SVG.file}</span>
                  <span>${L('文件', 'File')}</span>
                </button>
                <button type="button" class="proxy-add-menu-item" role="menuitem" data-add-mode="url">
                  <span class="proxy-add-menu-icon">${SVG.link}</span>
                  <span>${L('链接', 'URL')}</span>
                </button>
              </div>
            `
                : ''
            }
          </div>
        `
            : ''
        }
        ${
          isBuiltin
            ? `
          <button type="button" class="mdr-icon-btn" data-action="copy-env" title="${L('复制终端代理命令 (PowerShell)', 'Copy terminal proxy command')}" aria-label="${L('复制代理命令', 'Copy proxy env')}">${SVG.terminal}</button>
          <button type="button" class="mdr-icon-btn ${state.showLogs ? 'active' : ''}" data-action="toggle-logs" title="${L('内置内核日志', 'Core logs')}" aria-label="${L('内核日志', 'Core logs')}">${SVG.logs}</button>
        `
            : ''
        }
        <button type="button" class="mdr-icon-btn" data-action="refresh" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${SVG.refresh}</button>
        <button type="button" class="mdr-icon-btn ${state.showConfig ? 'active' : ''}" data-action="toggle-cfg" title="${L('内核与端点设置', 'Core & endpoint settings')}" aria-label="${L('设置', 'Settings')}">${SVG.sliders}</button>
      </div>
    </header>
  `
}

function renderCoreControlBar(): string {
  const core = state.core
  if (core.coreMode === 'external') return ''

  const errHtml = core.lastError
    ? `<div class="proxy-core-error"><span>${escapeHtml(core.lastError)}</span><button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="toggle-logs">${L('查看日志', 'Logs')}</button></div>`
    : ''

  if (!core.running && !core.starting) {
    return errHtml
  }

  return `
    ${errHtml}
    <section class="proxy-core-bar">
      <div class="proxy-core-toggles">
        <button type="button" class="proxy-toggle-chip ${core.browserProxy ? 'active' : ''}" data-core-toggle="browserProxy" ${state.coreBusy ? 'disabled' : ''} title="${L('仅代理浏览器流量', 'Browser traffic only')}">
          <span class="proxy-toggle-dot"></span>
          <span>${L('浏览器代理', 'Browser Proxy')}</span>
        </button>
        <button type="button" class="proxy-toggle-chip ${core.systemProxy ? 'active' : ''}" data-core-toggle="systemProxy" ${state.coreBusy ? 'disabled' : ''} title="${L('设置系统代理', 'System Proxy')}">
          <span class="proxy-toggle-dot"></span>
          <span>${L('系统代理', 'System Proxy')}</span>
        </button>
        <button type="button" class="proxy-toggle-chip tun ${core.tunEnabled ? 'active' : ''}" data-core-toggle="tunEnabled" ${state.coreBusy || !core.wintunFound ? 'disabled' : ''} title="${L('全局代理（需管理员权限）', 'Global TUN (Admin)')}">
          <span class="proxy-toggle-dot"></span>
          <span>${L('TUN 全局', 'TUN Mode')}</span>
        </button>
      </div>
      <div class="proxy-core-meta">
        <button type="button" class="mdr-icon-btn" style="width:28px;height:28px" data-action="core-restart" ${state.coreBusy ? 'disabled' : ''} title="${L('重启代理', 'Restart')}" aria-label="${L('重启', 'Restart')}">${SVG.refresh}</button>
      </div>
    </section>
  `
}

function renderLogsDrawer(): string {
  if (!state.showLogs) return ''
  return `
    <section class="proxy-logs-drawer">
      <div class="mdr-between">
        <strong style="font-size:13px">${L('运行日志', 'Logs')}</strong>
        <div class="mdr-row" style="gap:4px">
          <button type="button" class="mdr-icon-btn" style="width:28px;height:28px" data-action="refresh-logs" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${SVG.refresh}</button>
          <button type="button" class="mdr-icon-btn" style="width:28px;height:28px" data-action="toggle-logs" title="${L('关闭', 'Close')}">${SVG.close}</button>
        </div>
      </div>
      <pre class="proxy-logs-pre mdr-mono">${escapeHtml(state.logsText || L('暂无日志', 'No logs yet'))}</pre>
    </section>
  `
}

function renderConfigDrawer(): string {
  if (!state.showConfig) return ''
  const core = state.core
  const isBuiltin = core.coreMode !== 'external'
  return `
    <section class="proxy-cfg-drawer">
      <div class="proxy-cfg-mode-row">
        <div class="mdr-segmented" role="group" aria-label="${L('运行方式', 'Mode')}">
          <button type="button" data-set-core-mode="builtin" class="${isBuiltin ? 'active' : ''}">${L('内置代理', 'Built-in')}</button>
          <button type="button" data-set-core-mode="external" class="${!isBuiltin ? 'active' : ''}">${L('外部服务', 'External')}</button>
        </div>
        <span class="mdr-muted" style="font-size:11.5px">${
          isBuiltin
            ? core.binaryFound
              ? L('已就绪', 'Ready')
              : L('未就绪', 'Unavailable')
            : escapeHtml(state.config.endpoint)
        }</span>
      </div>

      ${
        isBuiltin
          ? `
        <form class="proxy-cfg-grid" id="mihomo-builtin-form">
          <div class="proxy-field">
            <label>${L('代理端口', 'Proxy Port')}</label>
            <input class="mdr-input mdr-num" name="mixedPort" type="number" min="1024" max="65500" value="${core.mixedPort}" required />
          </div>
          <div class="proxy-field">
            <label>${L('控制端口', 'Control Port')}</label>
            <input class="mdr-input mdr-num" name="controllerPort" type="number" min="1024" max="65500" value="${core.controllerPort}" required />
          </div>
          <div class="proxy-field">
            <label>${L('延迟测速 URL', 'Latency Test URL')}</label>
            <input class="mdr-input mdr-mono" name="testUrl" value="${escapeHtml(state.config.testUrl)}" />
          </div>
          <div class="proxy-field">
            <label>Timeout (ms)</label>
            <input class="mdr-input mdr-num" name="timeoutMs" type="number" min="500" max="15000" value="${state.config.timeoutMs}" />
          </div>
          <button class="mdr-btn mdr-btn-filled" type="submit">${L('保存设置', 'Save')}</button>
        </form>
        <div class="proxy-cfg-checks">
          <label><input type="checkbox" data-core-pref="autoStart" ${core.autoStart ? 'checked' : ''} /> ${L('启动浏览器时自动开启内置 Mihomo', 'Auto-start core on browser launch')}</label>
          <label><input type="checkbox" data-core-pref="keepAlive" ${core.keepAlive ? 'checked' : ''} /> ${L('关闭窗口时保留在托盘后台运行（与 Matrix 等功能共用）', 'Keep running in tray when windows close (shared with Matrix and others)')}</label>
          <label><input type="checkbox" data-core-pref="allowLan" ${core.allowLan ? 'checked' : ''} /> ${L('允许局域网设备连接 (allow-lan)', 'Allow LAN connections')}</label>
          <label><input type="checkbox" data-core-pref="ipv6" ${core.ipv6 ? 'checked' : ''} /> ${L('启用 IPv6 代理（关闭可避免地区误判与泄露）', 'Enable IPv6 proxy (off avoids region/leak issues)')}</label>
        </div>
      `
          : `
        <form class="proxy-cfg-grid" id="mihomo-cfg-form">
          <div class="proxy-field">
            <label>${L('外部 Mihomo REST 地址', 'External Endpoint')}</label>
            <input class="mdr-input mdr-mono" name="endpoint" value="${escapeHtml(state.config.endpoint)}" placeholder="http://127.0.0.1:9090" required />
          </div>
          <div class="proxy-field">
            <label>Bearer Secret (${L('留空可清除', 'Optional')})</label>
            <input class="mdr-input mdr-mono" name="secret" type="password" value="${escapeHtml(state.config.secret)}" autocomplete="off" />
          </div>
          <div class="proxy-field">
            <label>${L('延迟测速 URL', 'Latency Test URL')}</label>
            <input class="mdr-input mdr-mono" name="testUrl" value="${escapeHtml(state.config.testUrl)}" />
          </div>
          <div class="proxy-field">
            <label>Timeout (ms)</label>
            <input class="mdr-input mdr-num" name="timeoutMs" type="number" min="500" max="15000" value="${state.config.timeoutMs}" />
          </div>
          <button class="mdr-btn mdr-btn-filled" type="submit">${L('保存并连接', 'Connect')}</button>
        </form>
      `
      }
    </section>
  `
}

function getFilteredNodes() {
  const { groups, nodes, connected } = state.snapshot
  if (!connected || !groups.length) return { activeGroup: null, groupLookup: new Map<string, MihomoGroup>(), list: [] as MihomoNode[] }
  const activeGroup =
    groups.find((g) => g.name === state.selectedGroup) ??
    groups.find((g) => g.name === state.core.activeGroup) ??
    groups[0]
  state.selectedGroup = activeGroup.name
  const groupLookup = new Map(groups.map((g) => [g.name, g]))

  const q = state.nodeQuery.trim().toLowerCase()
  const list = activeGroup.all
    .map((name) => nodes[name] ?? { name, type: 'Proxy', delayMs: -1, tested: false })
    .filter((n) => !q || n.name.toLowerCase().includes(q) || n.type.toLowerCase().includes(q))

  if (state.nodeSort === 'latency') {
    list.sort((a, b) => {
      const da = a.delayMs > 0 ? a.delayMs : 999999
      const db = b.delayMs > 0 ? b.delayMs : 999999
      return da - db
    })
  } else if (state.nodeSort === 'name') {
    list.sort((a, b) => a.name.localeCompare(b.name))
  }
  return { activeGroup, groupLookup, list }
}

function renderNodeCardsHtml(
  activeGroup: MihomoGroup,
  groupLookup: Map<string, MihomoGroup>,
  list: MihomoNode[],
): string {
  return list
    .map((n) => {
      const isSelected = activeGroup.now === n.name
      const testing = state.testingNodes.has(n.name)
      const badge = testing ? { cls: 'idle', text: '…' } : latencyBadge(n.delayMs, n.tested)
      const subGroup = groupLookup.get(n.name)
      const protoText = subGroup && subGroup.now ? `${n.type}(${subGroup.now})` : n.type
      return `
        <div class="proxy-node-card ${isSelected ? 'active' : ''}" data-pick-node="${escapeHtml(n.name)}" role="button" tabindex="0">
          <div class="proxy-node-head">
            <div class="proxy-node-name" title="${escapeHtml(n.name)}">${escapeHtml(n.name)}</div>
            ${isSelected ? `<span class="proxy-node-check" aria-label="${L('当前节点', 'Selected')}">${SVG.check}</span>` : ''}
          </div>
          <div class="proxy-node-foot">
            <span class="proxy-node-proto" title="${escapeHtml(protoText)}">${escapeHtml(protoText)}</span>
            <button
              type="button"
              class="proxy-latency mdr-num ${badge.cls}"
              data-test-node="${escapeHtml(n.name)}"
              title="${L('单节点测速', 'Test latency')}"
            >${badge.text}</button>
          </div>
        </div>`
    })
    .join('')
}

function renderNodesTab(): string {
  const { groups, connected, error } = state.snapshot
  const core = state.core
  const isBuiltin = core.coreMode !== 'external'

  if (!connected || !groups.length) {
    if (isBuiltin) {
      const title = core.starting
        ? L('正在启动…', 'Starting…')
        : core.running
          ? L('连接中…', 'Connecting…')
          : L('代理未开启', 'Proxy Off')
      const sub = core.lastError
        ? core.lastError
        : !core.binaryFound
          ? L('未找到代理组件', 'Proxy component missing')
          : ''
      return `
        <div class="proxy-offline-plain">
          <span class="proxy-offline-title">${escapeHtml(title)}</span>
          ${sub ? `<div class="mdr-muted proxy-offline-sub">${escapeHtml(sub)}</div>` : ''}
        </div>
      `
    }

    return `
      <section class="proxy-offline-card">
        <div>
          <strong class="proxy-offline-title">${L('外部 Mihomo 服务未响应', 'External Mihomo Controller Offline')}</strong>
          <div class="mdr-muted mdr-mono proxy-offline-sub">${escapeHtml(error || state.config.endpoint)}</div>
        </div>
        <div class="mdr-row" style="gap:8px;flex-wrap:wrap">
          <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" data-set-core-mode="builtin">${SVG.start} ${L('切换回内置内核', 'Use Built-in Core')}</button>
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="toggle-cfg">${SVG.sliders} ${L('配置端点', 'Configure')}</button>
          <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="refresh">${SVG.refresh} ${L('重试连接', 'Reconnect')}</button>
        </div>
      </section>
    `
  }

  const { activeGroup, groupLookup, list } = getFilteredNodes()
  if (!activeGroup) return ''

  return `
    <section class="proxy-nodes-section">
      <div class="proxy-group-bar-wrap">
        <div class="proxy-group-bar ${state.groupsExpanded ? 'expanded' : ''}" id="proxy-group-bar">
          ${groups
            .map(
              (g) => `
            <button type="button" class="proxy-group-pill ${g.name === activeGroup.name ? 'active' : ''}" data-select-group="${escapeHtml(g.name)}">${escapeHtml(g.name)}</button>`,
            )
            .join('')}
        </div>
        <button
          type="button"
          class="mdr-icon-btn proxy-group-expand ${state.groupsExpanded ? 'expanded' : ''}"
          data-action="toggle-groups-expand"
          title="${state.groupsExpanded ? L('收起策略组', 'Collapse groups') : L('展开全部策略组', 'Expand all groups')}"
          aria-label="${L('展开策略组', 'Toggle groups')}"
        >${SVG.chevronDown}</button>
      </div>

      ${
        state.showNodeSearch || state.nodeQuery
          ? `
        <div class="proxy-search-strip">
          <input class="mdr-input proxy-search-input" id="node-search" value="${escapeHtml(state.nodeQuery)}" placeholder="${L('筛选节点名称或协议…', 'Filter node name or protocol…')}" />
          <div class="mdr-segmented" id="node-sort">
            <button type="button" data-sort="default" class="${state.nodeSort === 'default' ? 'active' : ''}">${L('默认', 'Default')}</button>
            <button type="button" data-sort="latency" class="${state.nodeSort === 'latency' ? 'active' : ''}">${L('延迟', 'Latency')}</button>
            <button type="button" data-sort="name" class="${state.nodeSort === 'name' ? 'active' : ''}">${L('名称', 'Name')}</button>
          </div>
          <span class="mdr-pill mdr-num" id="proxy-node-count">${list.length}</span>
          <button type="button" class="mdr-icon-btn" style="width:28px;height:28px" data-action="close-node-search" title="${L('关闭搜索', 'Close search')}">${SVG.close}</button>
        </div>
      `
          : ''
      }

      <div class="proxy-node-grid" id="proxy-node-grid">
        ${renderNodeCardsHtml(activeGroup, groupLookup, list)}
      </div>
    </section>
  `
}

function renderProfilesTab(): string {
  const { profiles, activeProfileId } = state

  if (!profiles.length) {
    return `
      <section class="proxy-profiles-section" id="profiles-dropzone">
        <div class="proxy-profiles-empty">
          <div class="proxy-profiles-empty-icon">${SVG.file}</div>
          <div class="proxy-profiles-empty-title">${L('暂无配置', 'No profiles')}</div>
          <div class="proxy-profiles-empty-sub">${L('拖入配置文件或点击右上角 + 添加', 'Drop a file or click + above')}</div>
        </div>
      </section>
    `
  }

  return `
    <section class="proxy-profiles-section" id="profiles-dropzone">
      <div class="proxy-profile-grid">
        ${profiles
          .map((p) => {
            const isActive = p.id === activeProfileId
            const isRefreshing = state.refreshingProfiles.has(p.id)
            const isActivating = state.activatingProfileId === p.id
            let hostText = ''
            if (p.url) {
              try {
                hostText = new URL(p.url).host
              } catch {
                hostText = p.url
              }
            }

            return `
              <article class="proxy-profile-card ${isActive ? 'active' : ''}" data-activate-profile="${escapeHtml(p.id)}" role="button" tabindex="0">
                <div class="proxy-profile-head">
                  <div class="proxy-profile-title-wrap">
                    <div class="proxy-profile-name" title="${escapeHtml(p.url || p.name)}">${escapeHtml(p.name)}</div>
                  </div>
                  ${isActive ? `<span class="proxy-node-check" aria-label="${L('当前配置', 'Active')}">${SVG.check}</span>` : ''}
                </div>

                <div class="proxy-profile-meta mdr-num">
                  <span>${p.proxyCount} ${L('节点', 'nodes')}</span>
                  <span>${escapeHtml(formatProfileTime(p.updatedAt))}</span>
                </div>

                ${renderQuotaHtml(p.subscriptionInfo)}

                <div class="proxy-profile-foot">
                  <span class="mdr-muted" style="font-size:11.5px">${isActivating ? L('切换中…', 'Switching…') : ''}</span>

                  <div class="proxy-profile-actions">
                    ${
                      p.url
                        ? `<button type="button" class="mdr-icon-btn ${isRefreshing ? 'is-spinning' : ''}" data-refresh-profile="${escapeHtml(p.id)}" ${isRefreshing ? 'disabled' : ''} title="${L('更新订阅', 'Update subscription')}" aria-label="${L('更新订阅', 'Update')}">${SVG.refresh}</button>`
                        : ''
                    }
                    <button type="button" class="mdr-icon-btn" data-edit-profile="${escapeHtml(p.id)}" title="${L('编辑 YAML', 'Edit YAML')}" aria-label="${L('编辑', 'Edit')}">${SVG.code}</button>
                    <button type="button" class="mdr-icon-btn proxy-del-btn" data-delete-profile="${escapeHtml(p.id)}" title="${L('删除配置', 'Delete profile')}" aria-label="${L('删除', 'Delete')}">${SVG.trash}</button>
                  </div>
                </div>
              </article>
            `
          })
          .join('')}
      </div>
    </section>
  `
}

function renderConnRowsHtml(): { tbodyHtml: string; totalCount: number; tabHitCount: number } {
  const tabHosts = getTabHosts()
  const q = state.connQuery.trim().toLowerCase()
  const rows = state.snapshot.connections.filter((c) => {
    const tabMatch = matchTabForConn(c, tabHosts)
    const isDirect = c.chains.some((ch) => ch.toUpperCase() === 'DIRECT')
    if (state.connFilter === 'tabs' && !tabMatch) return false
    if (state.connFilter === 'direct' && !isDirect) return false
    if (state.connFilter === 'proxy' && isDirect) return false
    if (q) {
      const hay = `${c.host} ${c.destinationIP} ${c.rule} ${c.rulePayload} ${c.chains.join(' ')} ${c.process}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const tabHitCount = state.snapshot.connections.filter((c) => Boolean(matchTabForConn(c, tabHosts))).length
  const tbodyHtml = rows.length
    ? rows
        .map((c) => {
          const tab = matchTabForConn(c, tabHosts)
          const ruleText = c.rulePayload ? `${c.rule},${c.rulePayload}` : c.rule
          return `
          <tr>
            <td>
              <div class="mdr-row" style="gap:6px">
                <span class="mdr-mono" style="font-size:12.5px">${escapeHtml(c.host)}${c.destinationPort ? `:${escapeHtml(c.destinationPort)}` : ''}</span>
                ${tab ? `<span class="proxy-tab-hit" title="${escapeHtml(tab.title)}">Tab</span>` : ''}
              </div>
              ${c.process ? `<div class="mdr-muted" style="font-size:11px">${escapeHtml(c.process)} · ${escapeHtml(c.network)}</div>` : ''}
            </td>
            <td><span class="proxy-rule-pill mdr-mono">${escapeHtml(ruleText)}</span></td>
            <td style="font-size:12px">${escapeHtml(c.chains.slice().reverse().join(' → ') || 'DIRECT')}</td>
            <td class="mdr-num">${formatBytes(c.upload)}</td>
            <td class="mdr-num">${formatBytes(c.download)}</td>
            <td>
              <div class="mdr-row" style="gap:4px">
                <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" style="height:24px;padding:0 8px;font-size:11px" data-open-xray="${escapeHtml(c.host)}">
                  ${SVG.activity} X-Ray
                </button>
                <button type="button" class="mdr-icon-btn" style="width:24px;height:24px" data-close-conn="${escapeHtml(c.id)}" title="${L('断开', 'Close')}">${SVG.close}</button>
              </div>
            </td>
          </tr>`
        })
        .join('')
    : `<tr><td colspan="6" class="mdr-muted" style="text-align:center;padding:28px">${L('暂无匹配的活动连接', 'No active connections')}</td></tr>`
  return { tbodyHtml, totalCount: state.snapshot.connections.length, tabHitCount }
}

function renderConnectionsTab(): string {
  const { uploadBps, downloadBps, uploadTotal, downloadTotal } = state.snapshot
  const peak = Math.max(0, ...state.downHistory, ...state.upHistory)
  const { tbodyHtml, totalCount, tabHitCount } = renderConnRowsHtml()

  return `
    <section class="proxy-conns-section">
      <div class="proxy-traffic-bar">
        <div class="proxy-speeds">
          <div class="proxy-speed-item">
            <span class="proxy-speed-lbl">↓ ${L('下载', 'Down')}</span>
            <span class="proxy-speed-val mdr-num" id="speed-down" style="color:var(--md-sys-color-primary)">${formatSpeed(downloadBps)}</span>
          </div>
          <div class="proxy-speed-item">
            <span class="proxy-speed-lbl">↑ ${L('上传', 'Up')}</span>
            <span class="proxy-speed-val mdr-num" id="speed-up" style="color:var(--md-sys-color-tertiary)">${formatSpeed(uploadBps)}</span>
          </div>
          <div class="proxy-speed-item">
            <span class="proxy-speed-lbl">${L('累计流量', 'Total')}</span>
            <span class="proxy-speed-val mdr-num" id="speed-total" style="font-size:13px">↑ ${formatBytes(uploadTotal)} · ↓ ${formatBytes(downloadTotal)}</span>
          </div>
        </div>

        <div class="proxy-spark-wrap">
          <canvas id="proxy-sparkline"></canvas>
          <span class="proxy-spark-peak mdr-num" id="spark-peak">${peak > 0 ? `${formatSpeed(peak)} · 60s` : '60s'}</span>
        </div>
      </div>

      <div class="mdr-between" style="flex-wrap:wrap">
        <div class="mdr-row" style="gap:8px;flex-wrap:wrap">
          <input class="mdr-input" id="conn-search" value="${escapeHtml(state.connQuery)}" placeholder="${L('过滤域名 / 规则 / 节点…', 'Filter host, rule, chain…')}" style="height:30px;width:240px" />
          ${(
            [
              ['all', `${L('全部', 'All')} (${totalCount})`],
              ['tabs', `${L('当前标签命中', 'Tab Hits')} (${tabHitCount})`],
              ['proxy', L('代理', 'Proxy')],
              ['direct', L('直连', 'Direct')],
            ] as [ConnFilter, string][]
          )
            .map(
              ([id, label]) =>
                `<button type="button" class="mdr-chip ${state.connFilter === id ? 'selected' : ''}" style="height:28px;font-size:12px" data-conn-filter="${id}">${label}</button>`,
            )
            .join('')}
        </div>
        <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" id="proxy-close-all-conns" data-action="close-all-conns" ${!totalCount ? 'disabled' : ''}>${L('断开全部', 'Close All')}</button>
      </div>

      <div class="proxy-conn-scroll">
        <table class="mdr-table">
          <thead>
            <tr>
              <th>${L('主机 / 标签页', 'Host / Tab')}</th>
              <th>${L('命中规则', 'Matched Rule')}</th>
              <th>${L('链路节点', 'Chain')}</th>
              <th style="width:88px">↑ ${L('上传', 'Up')}</th>
              <th style="width:88px">↓ ${L('下载', 'Down')}</th>
              <th style="width:128px">${L('操作', 'Action')}</th>
            </tr>
          </thead>
          <tbody id="proxy-conn-tbody">
            ${tbodyHtml}
          </tbody>
        </table>
      </div>
    </section>
  `
}

async function main() {
  await bootMdrPage('proxy')
  const [cfg, profState, coreStatus] = await Promise.all([
    loadMihomoConfig(),
    loadProfilesState(),
    mdrBridge.browser.proxy.coreStatus().catch(() => ({ ...DEFAULT_CORE_STATUS })),
  ])
  state.config = cfg
  state.core = { ...DEFAULT_CORE_STATUS, ...coreStatus }
  state.profiles = profState.profiles
  state.activeProfileId = profState.activeProfileId

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  const topbar = createTopbar({ pageId: 'proxy' })
  app.appendChild(topbar)

  const shell = document.createElement('main')
  shell.className = 'proxy-shell'
  app.appendChild(shell)

  // Dedicated roots outside `shell` so background re-renders never disrupt modals or file pickers
  const modalRoot = document.createElement('div')
  modalRoot.id = 'proxy-modal-root'
  app.appendChild(modalRoot)

  const profileFileInput = document.createElement('input')
  profileFileInput.type = 'file'
  profileFileInput.id = 'profile-file-input'
  profileFileInput.accept = '.yaml,.yml,.txt'
  profileFileInput.hidden = true
  app.appendChild(profileFileInput)

  const render = () => {
    const bodyHtml =
      state.tab === 'nodes'
        ? renderNodesTab()
        : state.tab === 'profiles'
          ? renderProfilesTab()
          : renderConnectionsTab()

    shell.innerHTML = `
      ${renderHeaderBar()}
      ${renderCoreControlBar()}
      ${renderConfigDrawer()}
      ${renderLogsDrawer()}
      ${bodyHtml}
    `
    if (state.tab === 'connections') {
      drawSparkline(shell.querySelector<HTMLCanvasElement>('#proxy-sparkline'))
    }
  }

  const isEditingInShell = () => {
    const ae = document.activeElement
    if (!ae || !shell.contains(ae)) return false
    const tag = ae.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ae as HTMLElement).isContentEditable
  }

  const updateNodesGridInPlace = () => {
    const grid = shell.querySelector<HTMLElement>('#proxy-node-grid')
    if (!grid) return
    const { activeGroup, groupLookup, list } = getFilteredNodes()
    if (!activeGroup) return
    grid.innerHTML = renderNodeCardsHtml(activeGroup, groupLookup, list)
    const cnt = shell.querySelector<HTMLElement>('#proxy-node-count')
    if (cnt) cnt.textContent = String(list.length)
  }

  const updateConnsInPlace = () => {
    const tbody = shell.querySelector<HTMLElement>('#proxy-conn-tbody')
    if (!tbody) return
    const { tbodyHtml, totalCount, tabHitCount } = renderConnRowsHtml()
    tbody.innerHTML = tbodyHtml
    const allChip = shell.querySelector<HTMLElement>('[data-conn-filter="all"]')
    if (allChip) allChip.textContent = `${L('全部', 'All')} (${totalCount})`
    const tabsChip = shell.querySelector<HTMLElement>('[data-conn-filter="tabs"]')
    if (tabsChip) tabsChip.textContent = `${L('当前标签命中', 'Tab Hits')} (${tabHitCount})`
    const closeAllBtn = shell.querySelector<HTMLButtonElement>('#proxy-close-all-conns')
    if (closeAllBtn) closeAllBtn.disabled = !totalCount
  }

  const updateSpeedUiOnly = () => {
    const downEl = shell.querySelector('#speed-down')
    const upEl = shell.querySelector('#speed-up')
    const totalEl = shell.querySelector('#speed-total')
    const peakEl = shell.querySelector('#spark-peak')
    if (downEl) downEl.textContent = formatSpeed(state.snapshot.downloadBps)
    if (upEl) upEl.textContent = formatSpeed(state.snapshot.uploadBps)
    if (totalEl) {
      totalEl.textContent = `↑ ${formatBytes(state.snapshot.uploadTotal)} · ↓ ${formatBytes(state.snapshot.downloadTotal)}`
    }
    const peak = Math.max(0, ...state.downHistory, ...state.upHistory)
    if (peakEl) peakEl.textContent = peak > 0 ? `${formatSpeed(peak)} · 60s` : '60s'
    drawSparkline(shell.querySelector<HTMLCanvasElement>('#proxy-sparkline'))
  }

  const refreshAll = async (silent = false, allowDirectFetch = false) => {
    const now = Date.now()
    const [coreSt, tabs] = await Promise.all([
      mdrBridge.browser.proxy.coreStatus().catch(() => state.core),
      mdrBridge.browser.tabs().catch(() => [] as BrowserTabInfo[]),
    ])
    state.core = { ...DEFAULT_CORE_STATUS, ...coreSt }
    state.browserTabs = tabs

    // Avoid redundant HTTP probes while built-in core is intentionally stopped
    const shouldFetchSnap =
      state.core.coreMode === 'external' || state.core.running || state.core.connected
    const snap: MihomoSnapshot = shouldFetchSnap
      ? await fetchMihomoSnapshot(state.config, { allowDirectFetch })
      : {
          connected: false,
          mode: state.core.mode,
          version: state.core.version,
          groups: [],
          nodes: {},
          connections: [],
          uploadTotal: 0,
          downloadTotal: 0,
          uploadBps: 0,
          downloadBps: 0,
        }

    if (snap.connected && state.lastPollTs > 0 && state.lastDownloadTotal >= 0) {
      const dtSec = Math.max(0.5, (now - state.lastPollTs) / 1000)
      const upDelta = Math.max(0, snap.uploadTotal - state.lastUploadTotal)
      const downDelta = Math.max(0, snap.downloadTotal - state.lastDownloadTotal)
      pushTrafficSample(snap.uploadBps || upDelta / dtSec, snap.downloadBps || downDelta / dtSec)
    } else if (snap.uploadBps || snap.downloadBps) {
      pushTrafficSample(snap.uploadBps, snap.downloadBps)
    } else {
      pushTrafficSample(0, 0)
    }

    if (snap.connected) {
      state.lastUploadTotal = snap.uploadTotal
      state.lastDownloadTotal = snap.downloadTotal
      state.lastPollTs = now
    }

    for (const [name, prevNode] of Object.entries(state.snapshot.nodes)) {
      const nextNode = snap.nodes[name]
      if (nextNode && !nextNode.tested && prevNode.tested) {
        snap.nodes[name] = { ...nextNode, delayMs: prevNode.delayMs, tested: true }
      }
    }

    state.snapshot = {
      ...snap,
      uploadBps: state.snapshot.uploadBps,
      downloadBps: state.snapshot.downloadBps,
    }
    const editing = isEditingInShell()
    if (!silent && !editing) render()
    else if (state.tab === 'connections') {
      updateSpeedUiOnly()
      updateConnsInPlace()
    } else updateSpeedUiOnly()
  }

  const addImportedProfile = async (profile: ProxyProfile) => {
    state.profiles = [profile, ...state.profiles]
    await saveProfilesList(state.profiles)
    state.tab = 'profiles'
    state.addMenuOpen = false
    render()
    showToast(`${L('已导入配置', 'Imported')}: ${profile.name}`)
  }

  const activateProfile = async (profileId: string) => {
    const profile = state.profiles.find((p) => p.id === profileId)
    if (!profile || state.activatingProfileId === profileId) return
    state.activatingProfileId = profileId
    state.activeProfileId = profileId
    await saveActiveProfileId(profileId)
    render()

    try {
      const res = await applyMihomoConfig(
        state.config,
        profile.yaml,
        !mdrBridge.isNative(),
        state.core.coreMode !== 'external',
      )
      state.activatingProfileId = ''
      if (res.ok) {
        await new Promise((r) => window.setTimeout(r, 300))
        await refreshAll(false, true)
        showToast(`${L('已启用配置', 'Activated')}: ${profile.name}`)
      } else if (res.offline || res.status === 0) {
        render()
        showToast(
          res.error
            ? `${L('配置启用失败', 'Apply failed')}: ${res.error}`
            : L(
                '已设为当前配置（Mihomo 未连接，启动后点击启用生效）',
                'Selected profile (Mihomo offline — click Enable once running)',
              ),
        )
      } else {
        render()
        showToast(`${L('配置启用失败', 'Apply failed')} (HTTP ${res.status})${res.error ? `: ${res.error}` : ''}`)
      }
    } catch {
      state.activatingProfileId = ''
      render()
      showToast(
        L(
          '已设为当前配置（Mihomo 未连接，启动后点击启用生效）',
          'Selected profile (Mihomo offline — click Enable once running)',
        ),
      )
    }
  }

  const refreshProfile = async (profileId: string) => {
    const profile = state.profiles.find((p) => p.id === profileId)
    if (!profile?.url || state.refreshingProfiles.has(profileId)) return
    state.refreshingProfiles.add(profileId)
    render()
    try {
      const res = await fetchSubscriptionFromUrl(profile.url, {
        explicitName: profile.name,
        source: profile.source,
      })
      if (!res.ok || !res.yaml) {
        showToast(`${L('更新失败', 'Update failed')}: ${res.error || ''}`)
        return
      }
      const updated: ProxyProfile = {
        ...profile,
        yaml: res.yaml,
        proxyCount: res.proxyCount ?? profile.proxyCount,
        ruleCount: res.ruleCount ?? profile.ruleCount,
        subscriptionInfo: res.subscriptionInfo ?? profile.subscriptionInfo,
        updatedAt: Date.now(),
      }
      state.profiles = state.profiles.map((p) => (p.id === profileId ? updated : p))
      await saveProfilesList(state.profiles)
      if (state.activeProfileId === profileId && state.snapshot.connected) {
        const applied = await applyMihomoConfig(state.config, updated.yaml, !mdrBridge.isNative())
        if (applied.ok) {
          await refreshAll(false, true)
          showToast(`${L('已更新并热重载', 'Updated & reloaded')}: ${updated.name}`)
          return
        }
      }
      showToast(`${L('已更新配置', 'Updated')}: ${updated.name}`)
    } finally {
      state.refreshingProfiles.delete(profileId)
      render()
    }
  }

  const editProfile = (profileId: string) => {
    const profile = state.profiles.find((p) => p.id === profileId)
    if (!profile) return
    openYamlEditorModal(modalRoot, profile, async (edited) => {
      const next: ProxyProfile = {
        ...profile,
        name: edited.name,
        yaml: edited.yaml,
        proxyCount: edited.proxyCount,
        ruleCount: edited.ruleCount,
        updatedAt: Date.now(),
      }
      state.profiles = state.profiles.map((p) => (p.id === profileId ? next : p))
      await saveProfilesList(state.profiles)
      if (state.activeProfileId === profileId && state.snapshot.connected) {
        const applied = await applyMihomoConfig(state.config, next.yaml, !mdrBridge.isNative())
        if (applied.ok) {
          await refreshAll(false, true)
          showToast(`${L('已保存并热重载', 'Saved & reloaded')}: ${next.name}`)
          return
        }
      }
      render()
      showToast(`${L('已保存配置', 'Saved')}: ${next.name}`)
    })
  }

  const deleteProfile = async (profileId: string) => {
    const profile = state.profiles.find((p) => p.id === profileId)
    if (!profile) return
    state.profiles = state.profiles.filter((p) => p.id !== profileId)
    await saveProfilesList(state.profiles)
    if (state.activeProfileId === profileId) {
      state.activeProfileId = ''
      await saveActiveProfileId('')
    }
    render()
    showToast(`${L('已删除配置', 'Deleted')}: ${profile.name}`)
  }

  const handleLocalFileImport = async (file: File) => {
    const res = await importProfileFromFile(file)
    if (!res.ok) {
      showToast(`${L('导入失败', 'Import failed')}: ${res.error}`)
      return
    }
    await addImportedProfile(res.profile)
  }

  profileFileInput.addEventListener('change', () => {
    const file = profileFileInput.files?.[0]
    profileFileInput.value = ''
    if (file) void handleLocalFileImport(file)
  })

  const runBatchDelayTest = async () => {
    const group = state.snapshot.groups.find((g) => g.name === state.selectedGroup) ?? state.snapshot.groups[0]
    if (!group || state.batchTesting) return
    state.batchTesting = true
    const targets = [...group.all]
    for (const name of targets) state.testingNodes.add(name)
    render()

    const CONCURRENCY = 6
    let cursor = 0
    const worker = async () => {
      while (cursor < targets.length) {
        const name = targets[cursor++]
        const delayMs = await testMihomoDelay(state.config, name, state.snapshot.connected)
        state.testingNodes.delete(name)
        const existing = state.snapshot.nodes[name] ?? { name, type: 'Proxy', delayMs: -1 }
        state.snapshot.nodes[name] = { ...existing, delayMs, tested: true }
        if (state.tab === 'nodes') {
          if (state.nodeSort === 'latency') {
            updateNodesGridInPlace()
          } else {
            const badge = latencyBadge(delayMs, true)
            shell.querySelectorAll<HTMLButtonElement>('[data-test-node]').forEach((btn) => {
              if (btn.dataset.testNode === name) {
                btn.className = `proxy-latency mdr-num ${badge.cls}`
                btn.textContent = badge.text
              }
            })
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker))
    state.batchTesting = false
    showToast(L('延迟测速完成', 'Latency test complete'))
    if (isEditingInShell()) {
      if (state.tab === 'nodes') updateNodesGridInPlace()
    } else {
      render()
    }
  }

  const loadCoreLogs = async () => {
    try {
      const res = await mdrBridge.browser.proxy.coreLogs()
      state.logsText = res?.logs ?? ''
    } catch {
      state.logsText = ''
    }
  }

  const startBuiltinCore = async () => {
    if (state.coreBusy) return
    state.coreBusy = true
    render()
    try {
      const activeProf = state.profiles.find((p) => p.id === state.activeProfileId)
      const st = await mdrBridge.browser.proxy.coreStart(
        activeProf?.yaml ? { yaml: activeProf.yaml } : undefined,
      )
      state.core = { ...DEFAULT_CORE_STATUS, ...st }
      if (st.lastError) {
        showToast(st.lastError)
      } else {
        showToast(L('内置 Mihomo 已启动，托盘控制已激活', 'Built-in Mihomo started'))
      }
      window.setTimeout(() => void refreshAll(false, true), 450)
    } finally {
      state.coreBusy = false
      render()
    }
  }

  const stopBuiltinCore = async () => {
    if (state.coreBusy) return
    state.coreBusy = true
    render()
    try {
      const st = await mdrBridge.browser.proxy.coreStop()
      state.core = { ...DEFAULT_CORE_STATUS, ...st }
      state.snapshot.connected = false
      state.snapshot.groups = []
      state.snapshot.nodes = {}
      state.snapshot.connections = []
      showToast(L('内置 Mihomo 已停止，已清理代理设置', 'Built-in Mihomo stopped'))
    } finally {
      state.coreBusy = false
      render()
    }
  }

  const restartBuiltinCore = async () => {
    if (state.coreBusy) return
    state.coreBusy = true
    render()
    try {
      const st = await mdrBridge.browser.proxy.coreRestart()
      state.core = { ...DEFAULT_CORE_STATUS, ...st }
      showToast(st.lastError || L('正在重启内置 Mihomo…', 'Restarting Mihomo…'))
      window.setTimeout(() => void refreshAll(false, true), 500)
    } finally {
      state.coreBusy = false
      render()
    }
  }

  // Listen for native pushed core state & traffic telemetry (stays live with Tray!)
  mdrBridge.on<MihomoCoreStatus>('proxy:state', (st) => {
    if (!st || typeof st !== 'object') return
    const prevConnected = state.core.connected
    const prevMode = state.core.mode
    const prevNode = state.core.activeNode
    state.core = { ...DEFAULT_CORE_STATUS, ...st }
    if (st.mode) state.snapshot.mode = st.mode
    if (st.connected !== prevConnected || st.mode !== prevMode || st.activeNode !== prevNode) {
      void refreshAll(isEditingInShell(), true)
    } else if (!isEditingInShell() && (!document.activeElement || document.activeElement === document.body)) {
      render()
    }
  })

  mdrBridge.on<{ uploadBps?: number; downloadBps?: number; activeNode?: string }>('proxy:traffic', (evt) => {
    if (!evt) return
    pushTrafficSample(Number(evt.uploadBps ?? 0), Number(evt.downloadBps ?? 0))
    updateSpeedUiOnly()
  })

  // Close floating `+` add menu on outside click or Escape
  const onDocClick = (e: MouseEvent) => {
    if (!state.addMenuOpen) return
    const target = e.target as Element
    if (target.closest('.proxy-add-anchor') || target.closest('[data-action="open-add-menu"]')) return
    state.addMenuOpen = false
    render()
  }
  const onWinKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && state.addMenuOpen && !modalRoot.childElementCount) {
      state.addMenuOpen = false
      render()
    }
  }
  document.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onWinKeyDown)

  // Drag-and-drop local YAML files directly onto Profiles panel
  shell.addEventListener('dragover', (e) => {
    if (state.tab !== 'profiles') return
    const zone = shell.querySelector('#profiles-dropzone')
    if (!zone) return
    e.preventDefault()
    zone.classList.add('dragover')
  })
  shell.addEventListener('dragleave', (e) => {
    if (state.tab !== 'profiles') return
    const zone = shell.querySelector('#profiles-dropzone')
    if (!zone) return
    if (!zone.contains(e.relatedTarget as Node | null)) {
      zone.classList.remove('dragover')
    }
  })
  shell.addEventListener('drop', (e) => {
    if (state.tab !== 'profiles') return
    const zone = shell.querySelector('#profiles-dropzone')
    zone?.classList.remove('dragover')
    const file = e.dataTransfer?.files?.[0]
    if (!file) return
    e.preventDefault()
    void handleLocalFileImport(file)
  })

  // Main UI events
  shell.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement

    // 1. Add Menu Items (`二维码` / `文件` / `链接`)
    const addModeBtn = target.closest<HTMLButtonElement>('[data-add-mode]')
    if (addModeBtn) {
      const mode = addModeBtn.dataset.addMode
      state.addMenuOpen = false
      render()
      if (mode === 'url') {
        openUrlImportModal(modalRoot, addImportedProfile)
      } else if (mode === 'qr') {
        openQrImportModal(modalRoot, addImportedProfile)
      } else if (mode === 'file') {
        profileFileInput.click()
      }
      return
    }

    // 2. Profile row action buttons (must come before card activate!)
    const refreshProfBtn = target.closest<HTMLButtonElement>('[data-refresh-profile]')
    if (refreshProfBtn) {
      e.stopPropagation()
      await refreshProfile(refreshProfBtn.dataset.refreshProfile!)
      return
    }

    const editProfBtn = target.closest<HTMLButtonElement>('[data-edit-profile]')
    if (editProfBtn) {
      e.stopPropagation()
      editProfile(editProfBtn.dataset.editProfile!)
      return
    }

    const deleteProfBtn = target.closest<HTMLButtonElement>('[data-delete-profile]')
    if (deleteProfBtn) {
      e.stopPropagation()
      await deleteProfile(deleteProfBtn.dataset.deleteProfile!)
      return
    }

    const activateProfEl = target.closest<HTMLElement>('[data-activate-profile]')
    if (activateProfEl) {
      e.stopPropagation()
      await activateProfile(activateProfEl.dataset.activateProfile!)
      return
    }

    // 3. Sub-tabs
    const tabBtn = target.closest<HTMLButtonElement>('[data-proxy-tab]')
    if (tabBtn) {
      state.tab = tabBtn.dataset.proxyTab as ProxyTab
      state.addMenuOpen = false
      render()
      return
    }

    // 4. Proxy mode switch (honest revert on offline)
    const modeBtn = target.closest<HTMLButtonElement>('#proxy-mode [data-mode]')
    if (modeBtn) {
      const mode = modeBtn.dataset.mode as ProxyMode
      const prevMode = state.snapshot.mode
      state.snapshot.mode = mode
      render()
      const ok = await switchMihomoMode(state.config, mode, state.snapshot.connected)
      if (!ok) {
        state.snapshot.mode = prevMode
        render()
      }
      showToast(ok ? `${L('模式切换为', 'Mode')}: ${mode.toUpperCase()}` : L('Mihomo 未连接', 'Controller unreachable'))
      return
    }

    // 5. Proxy group chip
    const groupBtn = target.closest<HTMLButtonElement>('[data-select-group]')
    if (groupBtn) {
      state.selectedGroup = groupBtn.dataset.selectGroup!
      saveSelectedGroup(state.selectedGroup)
      render()
      return
    }

    // 6. Sort & connection filters
    const sortBtn = target.closest<HTMLButtonElement>('#node-sort [data-sort]')
    if (sortBtn) {
      state.nodeSort = sortBtn.dataset.sort as NodeSort
      saveNodeSort(state.nodeSort)
      render()
      return
    }

    const connFilterBtn = target.closest<HTMLButtonElement>('[data-conn-filter]')
    if (connFilterBtn) {
      state.connFilter = connFilterBtn.dataset.connFilter as ConnFilter
      render()
      return
    }

    // 7. Single-node latency test
    const testNodeBtn = target.closest<HTMLButtonElement>('[data-test-node]')
    if (testNodeBtn) {
      e.stopPropagation()
      const name = testNodeBtn.dataset.testNode!
      state.testingNodes.add(name)
      render()
      const delayMs = await testMihomoDelay(state.config, name, state.snapshot.connected)
      state.testingNodes.delete(name)
      const existing = state.snapshot.nodes[name] ?? { name, type: 'Proxy', delayMs: -1 }
      state.snapshot.nodes[name] = { ...existing, delayMs, tested: true }
      render()
      return
    }

    // 8. Select node
    const nodeCard = target.closest<HTMLElement>('[data-pick-node]')
    if (nodeCard) {
      const nodeName = nodeCard.dataset.pickNode!
      const group = state.snapshot.groups.find((g) => g.name === state.selectedGroup)
      if (!group) return
      group.now = nodeName
      render()
      const ok = await selectMihomoNode(state.config, group.name, nodeName, state.snapshot.connected)
      showToast(ok ? `${group.name} → ${nodeName}` : L('切换失败', 'Switch failed'))
      return
    }

    // 9. Connections actions
    const xrayBtn = target.closest<HTMLElement>('[data-open-xray]')
    if (xrayBtn) {
      const host = xrayBtn.dataset.openXray!
      void mdrBridge.browser.openUrl(`mdr://xray?host=${encodeURIComponent(host)}`)
      return
    }

    const closeConnBtn = target.closest<HTMLElement>('[data-close-conn]')
    if (closeConnBtn) {
      const id = closeConnBtn.dataset.closeConn!
      await closeMihomoConnection(state.config, id, state.snapshot.connected)
      state.snapshot.connections = state.snapshot.connections.filter((c) => c.id !== id)
      render()
      return
    }

    // 9b. Built-in Core Mode switcher & Quick Takeover Toggles
    const setCoreModeBtn = target.closest<HTMLElement>('[data-set-core-mode]')
    if (setCoreModeBtn) {
      const targetMode = setCoreModeBtn.dataset.setCoreMode as 'builtin' | 'external'
      if (targetMode !== state.core.coreMode) {
        state.coreBusy = true
        render()
        try {
          const st = await mdrBridge.browser.proxy.coreUpdateSettings({ coreMode: targetMode })
          state.core = { ...DEFAULT_CORE_STATUS, ...st }
          await refreshAll(false, true)
          showToast(
            targetMode === 'builtin'
              ? L('已切换为内置 Mihomo 内核', 'Switched to Built-in Mihomo')
              : L('已切换为外部控制器模式', 'Switched to External Controller'),
          )
        } finally {
          state.coreBusy = false
          render()
        }
      }
      return
    }

    const coreToggleBtn = target.closest<HTMLElement>('[data-core-toggle]')
    if (coreToggleBtn && !state.coreBusy) {
      const key = coreToggleBtn.dataset.coreToggle as 'browserProxy' | 'systemProxy' | 'tunEnabled'
      const nextVal = !state.core[key]
      state.coreBusy = true
      render()
      try {
        const st = await mdrBridge.browser.proxy.coreUpdateSettings({ [key]: nextVal })
        state.core = { ...DEFAULT_CORE_STATUS, ...st }
        if (st.lastError) {
          showToast(st.lastError)
        } else {
          const names: Record<typeof key, [string, string]> = {
            browserProxy: ['浏览器代理', 'Browser Proxy'],
            systemProxy: ['Windows 系统代理', 'Windows System Proxy'],
            tunEnabled: ['TUN 全局模式', 'TUN Mode'],
          }
          showToast(`${L(names[key][0], names[key][1])}: ${st[key] ? L('已开启', 'ON') : L('已关闭', 'OFF')}`)
        }
        if (key === 'tunEnabled') {
          window.setTimeout(() => void refreshAll(false, true), 500)
        }
      } finally {
        state.coreBusy = false
        render()
      }
      return
    }

    // 10. Generic actions
    const actBtn = target.closest<HTMLElement>('[data-action]')
    if (!actBtn) return
    const act = actBtn.dataset.action
    if (act === 'core-start') {
      await startBuiltinCore()
    } else if (act === 'core-stop') {
      await stopBuiltinCore()
    } else if (act === 'core-restart') {
      await restartBuiltinCore()
    } else if (act === 'copy-env') {
      const res = await mdrBridge.browser.proxy.coreCopyEnv('powershell')
      showToast(
        res?.command
          ? L('已复制 PowerShell 代理环境变量命令', 'Copied PowerShell proxy env')
          : L('复制失败', 'Copy failed'),
      )
    } else if (act === 'toggle-logs') {
      state.showLogs = !state.showLogs
      if (state.showLogs) {
        await loadCoreLogs()
      }
      render()
    } else if (act === 'refresh-logs') {
      await loadCoreLogs()
      render()
    } else if (act === 'toggle-cfg') {
      state.showConfig = !state.showConfig
      render()
    } else if (act === 'refresh') {
      await refreshAll(false, true)
      showToast(L('已刷新代理状态', 'Proxy refreshed'))
    } else if (act === 'test-all') {
      await runBatchDelayTest()
    } else if (act === 'toggle-node-search') {
      state.showNodeSearch = !state.showNodeSearch
      if (!state.showNodeSearch) state.nodeQuery = ''
      render()
      if (state.showNodeSearch) {
        shell.querySelector<HTMLInputElement>('#node-search')?.focus()
      }
    } else if (act === 'close-node-search') {
      state.showNodeSearch = false
      state.nodeQuery = ''
      render()
    } else if (act === 'toggle-groups-expand') {
      state.groupsExpanded = !state.groupsExpanded
      saveGroupsExpanded(state.groupsExpanded)
      render()
    } else if (act === 'toggle-add-menu') {
      e.stopPropagation()
      state.addMenuOpen = !state.addMenuOpen
      render()
    } else if (act === 'open-add-menu') {
      e.stopPropagation()
      state.addMenuOpen = true
      render()
    } else if (act === 'close-all-conns') {
      await closeMihomoConnection(state.config, undefined, state.snapshot.connected)
      state.snapshot.connections = []
      showToast(L('已断开全部连接', 'All connections closed'))
      render()
    }
  })

  shell.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement
    if (target.id === 'node-search') {
      state.nodeQuery = target.value
      updateNodesGridInPlace()
    } else if (target.id === 'conn-search') {
      state.connQuery = target.value
      updateConnsInPlace()
    }
  })

  shell.addEventListener('change', async (e) => {
    const target = e.target as HTMLInputElement
    const prefKey = target.dataset.corePref as 'autoStart' | 'keepAlive' | 'allowLan' | 'ipv6' | undefined
    if (!prefKey) return
    const st = await mdrBridge.browser.proxy.coreUpdateSettings({ [prefKey]: target.checked })
    state.core = { ...DEFAULT_CORE_STATUS, ...st }
    render()
    showToast(L('已更新内核偏好', 'Core preference saved'))
  })

  shell.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement
    if (form.id === 'mihomo-builtin-form') {
      e.preventDefault()
      const fd = new FormData(form)
      const mixedPort = Number(fd.get('mixedPort') ?? 17890) || 17890
      const controllerPort = Number(fd.get('controllerPort') ?? 19090) || 19090
      state.config = {
        ...state.config,
        testUrl: String(fd.get('testUrl') ?? DEFAULT_MIHOMO_CONFIG.testUrl).trim(),
        timeoutMs: Number(fd.get('timeoutMs') ?? 4000) || 4000,
      }
      await saveMihomoConfig(state.config)
      const st = await mdrBridge.browser.proxy.coreUpdateSettings({
        coreMode: 'builtin',
        mixedPort,
        controllerPort,
      })
      state.core = { ...DEFAULT_CORE_STATUS, ...st }
      state.showConfig = false
      render()
      showToast(L('内置内核配置已保存', 'Built-in core settings saved'))
      window.setTimeout(() => void refreshAll(false, true), 400)
      return
    }
    if (form.id !== 'mihomo-cfg-form') return
    e.preventDefault()
    const fd = new FormData(form)
    state.config = {
      endpoint: String(fd.get('endpoint') ?? DEFAULT_MIHOMO_CONFIG.endpoint).trim().replace(/\/+$/, ''),
      secret: String(fd.get('secret') ?? '').trim(),
      testUrl: String(fd.get('testUrl') ?? DEFAULT_MIHOMO_CONFIG.testUrl).trim(),
      timeoutMs: Number(fd.get('timeoutMs') ?? 4000) || 4000,
    }
    await saveMihomoConfig(state.config)
    const st = await mdrBridge.browser.proxy.coreUpdateSettings({
      coreMode: 'external',
      endpoint: state.config.endpoint,
      secret: state.config.secret,
    })
    state.core = { ...DEFAULT_CORE_STATUS, ...st }
    state.showConfig = false
    state.lastPollTs = 0
    await refreshAll(false, true)
    showToast(
      state.snapshot.connected
        ? L('外部 Mihomo 已连接', 'Connected to external Mihomo')
        : L('端点已保存 (等待服务启动)', 'Saved (controller offline)'),
    )
  })

  const stopSparkObs = observeHiDpiCanvas(shell, () =>
    drawSparkline(shell.querySelector<HTMLCanvasElement>('#proxy-sparkline')),
  )

  await refreshAll(false, false)

  // Live 1.5s polling loop for sparkline & connections only when running/connected
  const timer = window.setInterval(() => {
    const shouldPoll =
      state.core.coreMode === 'external'
        ? mdrBridge.isNative() || state.snapshot.connected
        : state.core.running || state.core.connected
    if (document.visibilityState === 'visible' && shouldPoll) {
      void refreshAll(true, state.snapshot.connected)
    }
  }, 1500)
  window.addEventListener('beforeunload', () => {
    document.removeEventListener('click', onDocClick)
    window.removeEventListener('keydown', onWinKeyDown)
    stopSparkObs()
    window.clearInterval(timer)
  })
}

void main()
