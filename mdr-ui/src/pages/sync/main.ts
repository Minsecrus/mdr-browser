import {
  applyMdrChromeColors,
  applyMdrFonts,
  applyMdrTheme,
  getLocale,
  iconSvg,
  mdrBridge,
  normalizeMdrFonts,
  resolveMdrThemeMode,
  setLocale,
  showToast,
  t,
  type BrowserTabInfo,
  type IconName,
  type MdrSettingsSnapshot,
  type MdrThemeConfig,
  type MdrThemeMode,
} from '@shared/index'
import './sync.css'
import { renderQrSvg } from './qr-svg'
import {
  syncApi,
  type LanHandoffStatus,
  type SyncConfigPatch,
  type SyncEntitiesConfig,
  type SyncProviderType,
  type SyncStatusSnapshot,
  type SyncTestResult,
  type VaultSyncResult,
} from './sync-api'

type SyncTab = 'sync' | 'mobile' | 'history'

const SVG = {
  sync: iconSvg('sync', 18),
  syncSm: iconSvg('sync', 15),
  shield: iconSvg('shield', 16),
  lock: iconSvg('lock', 15),
  key: iconSvg('key', 15),
  warning: iconSvg('warning', 16),
  check: iconSvg('checkCircle', 15),
  folder: iconSvg('folder', 15),
  globe: iconSvg('globe', 15),
  branch: iconSvg('branch', 15),
  database: iconSvg('database', 15),
  qr: iconSvg('qrCode', 16),
  wifi: iconSvg('wifi', 15),
  download: iconSvg('download', 15),
  upload: iconSvg('upload', 15),
  copy: iconSvg('copy', 15),
  trash: iconSvg('trash', 15),
  stop: iconSvg('stop', 15),
  play: iconSvg('play', 15),
  bolt: iconSvg('bolt', 15),
  history: iconSvg('history', 15),
  info: iconSvg('info', 15),
  home: iconSvg('home', 17),
  contrast: iconSvg('contrast', 18),
  settings: iconSvg('settings', 17),
}

interface EntityMeta {
  key: keyof SyncEntitiesConfig
  icon: IconName
  zh: string
  en: string
}

const ENTITY_LIST: EntityMeta[] = [
  { key: 'bookmarks', icon: 'bookmark', zh: '书签', en: 'Bookmarks' },
  { key: 'settings', icon: 'settings', zh: '设置与外观', en: 'Settings' },
  { key: 'workspaces', icon: 'layers', zh: '工作区', en: 'Workspaces' },
  { key: 'userscripts', icon: 'code', zh: '用户脚本', en: 'UserScripts' },
  { key: 'readingProgress', icon: 'book', zh: '阅读进度', en: 'Reading Progress' },
  { key: 'annotations', icon: 'highlight', zh: '划词批注', en: 'Annotations' },
  { key: 'clippings', icon: 'note', zh: '网页剪报', en: 'Clippings' },
]

const state = {
  tab: 'sync' as SyncTab,
  status: null as SyncStatusSnapshot | null,
  selectedProvider: 'webdav' as SyncProviderType,
  testing: false,
  testResult: null as SyncTestResult | null,
  syncBusy: false,
  vaultBusy: false,
  vaultDirection: 'bidirectional' as 'bidirectional' | 'export' | 'import',
  vaultResult: null as VaultSyncResult | null,
  handoffBusy: false,
  handoffUrlInput: '',
  handoffTitleInput: '',
  handoffContentInput: '',
  handoffTtl: 300,
  handoffLoopbackOnly: false,
  selectedLanIp: '',
  openTabs: [] as BrowserTabInfo[],
  importMode: 'merge' as 'merge' | 'replace',
}

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatTime(ms: number): string {
  if (!ms || ms <= 0) return L('从未同步', 'Never')
  try {
    return new Date(ms).toLocaleString(isZh() ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return String(ms)
  }
}

function formatCountdown(expiresAt: number): string {
  const sec = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function providerDisplayName(p: string): string {
  switch (p) {
    case 'webdav':
      return 'WebDAV'
    case 'github':
      return L('GitHub 私有仓库', 'GitHub Repo')
    case 's3':
      return 'S3 / Cloudflare R2'
    case 'local':
      return L('本地同步盘', 'Local Folder')
    default:
      return L('未配置', 'Not Configured')
  }
}

function normalizeThemeConfig(theme?: Partial<MdrThemeConfig> | null): MdrThemeConfig {
  const rawMode = theme?.mode as string | undefined
  const mode: MdrThemeMode =
    rawMode === 'light' || rawMode === 'dark' || rawMode === 'paper' || rawMode === 'auto'
      ? rawMode
      : 'auto'
  return {
    mode,
    seedColor: theme?.seedColor ?? null,
    siteAccentColor: theme?.siteAccentColor ?? null,
  }
}

async function bootSyncPage(): Promise<MdrSettingsSnapshot> {
  const settings = await mdrBridge.settings.getAll()
  setLocale(settings.locale)
  applyMdrTheme(normalizeThemeConfig(settings.theme))
  applyMdrChromeColors(settings.chromeColors)
  applyMdrFonts(settings.fonts)
  document.title = `${settings.locale === 'zh' ? '同步与接力' : 'Sync'} · mdr`

  const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
  mq?.addEventListener('change', () => {
    void mdrBridge.settings.getTheme().then((th) => {
      const rawMode = th?.mode as string | undefined
      if (!rawMode || rawMode === 'auto' || rawMode === 'system') {
        applyMdrTheme(normalizeThemeConfig(th))
      }
    })
  })

  mdrBridge.on<MdrSettingsSnapshot>('settings:changed', (next) => {
    if (!next || typeof next !== 'object') return
    if (next.locale) {
      setLocale(next.locale)
      document.title = `${next.locale === 'zh' ? '同步与接力' : 'Sync'} · mdr`
    }
    if (next.theme) applyMdrTheme(normalizeThemeConfig(next.theme))
    if (next.chromeColors) applyMdrChromeColors(next.chromeColors)
    if (next.fonts) applyMdrFonts(normalizeMdrFonts(next.fonts))
  })
  mdrBridge.on<{ toolbar?: string }>('theme:chromeColors', (colors) => {
    applyMdrChromeColors(colors)
  })

  return settings
}

function createSyncTopbar(): HTMLElement {
  const bar = document.createElement('header')
  bar.className = 'mdr-topbar sync-topbar'
  bar.innerHTML = `
    <div class="mdr-topbar-group">
      <button class="mdr-icon-btn" data-nav="home" title="${t('home', 'Home')}">${SVG.home}</button>
      <h1 class="mdr-topbar-title">${L('同步与接力', 'Sync & Handoff')}</h1>
    </div>
    <div class="mdr-topbar-group">
      <button class="mdr-btn mdr-btn-filled mdr-btn-sm" data-top-action="sync-now">
        ${SVG.syncSm} ${L('立即同步', 'Sync Now')}
      </button>
      <button class="mdr-icon-btn" data-top-action="cycle-theme" title="${t('theme')}">${SVG.contrast}</button>
      <button class="mdr-icon-btn" data-nav="settings" title="${t('settings')}">${SVG.settings}</button>
    </div>
  `
  bar.addEventListener('click', (e) => {
    const target = (e.target as Element).closest<HTMLElement>('[data-nav], [data-top-action]')
    if (!target) return
    if (target.dataset.nav) {
      void mdrBridge.browser.openUrl(`mdr://${target.dataset.nav}`)
    } else if (target.dataset.topAction === 'cycle-theme') {
      void (async () => {
        const cur = await mdrBridge.settings.getTheme()
        const normalized = normalizeThemeConfig(cur)
        const resolved = resolveMdrThemeMode(normalized.mode)
        const order: MdrThemeMode[] = ['light', 'dark', 'paper']
        const nextMode = order[(order.indexOf(resolved) + 1) % order.length]
        const updated = await mdrBridge.settings.setTheme({ mode: nextMode })
        applyMdrTheme(normalizeThemeConfig(updated))
      })()
    }
  })
  return bar
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function activeHandoffUrl(h: LanHandoffStatus): string {
  if (!h.active || !h.port || !h.token) return ''
  const ip = state.selectedLanIp && h.candidateIps.includes(state.selectedLanIp) ? state.selectedLanIp : h.ip
  return `http://${ip}:${h.port}/handoff/${h.token}`
}

function renderStatusMeta(st: SyncStatusSnapshot): string {
  const autoVal = st.enabled ? st.autoSyncIntervalMinutes : 0
  const parts: string[] = []
  if (st.providerType !== 'none') {
    parts.push(providerDisplayName(st.providerType))
  }
  if (st.lastSyncAt > 0) {
    parts.push(`${L('上次', 'Last')} ${escapeHtml(formatTime(st.lastSyncAt))}`)
  }
  let statusPill = ''
  if (st.syncInProgress || state.syncBusy) {
    statusPill = `<span class="sync-badge sync-badge-primary"><span class="sync-spin" style="display:inline-flex">${SVG.syncSm}</span> ${L('同步中', 'Syncing')}</span>`
  } else if (st.lastSyncStatus === 'error') {
    statusPill = `<span class="sync-badge sync-badge-err" title="${escapeHtml(st.lastSyncMessage)}">${SVG.warning} ${L('同步失败', 'Error')}</span>`
  }
  return `
    <div class="sync-inline-meta">
      ${parts.length ? `<span class="mdr-muted mdr-num" style="font-size:12px">${parts.join(' · ')}</span>` : ''}
      ${statusPill}
      ${
        state.tab === 'sync'
          ? `<select class="mdr-select" id="auto-sync-select" style="height:30px;font-size:12px" title="${L('同步频率', 'Sync schedule')}">
              <option value="0" ${autoVal === 0 ? 'selected' : ''}>${L('手动同步', 'Manual')}</option>
              <option value="5" ${autoVal === 5 ? 'selected' : ''}>${L('每 5 分钟', 'Every 5m')}</option>
              <option value="15" ${autoVal === 15 ? 'selected' : ''}>${L('每 15 分钟', 'Every 15m')}</option>
              <option value="30" ${autoVal === 30 ? 'selected' : ''}>${L('每 30 分钟', 'Every 30m')}</option>
              <option value="60" ${autoVal === 60 ? 'selected' : ''}>${L('每 60 分钟', 'Every 60m')}</option>
            </select>`
          : ''
      }
    </div>
  `
}

function renderProviderFields(st: SyncStatusSnapshot, provider: SyncProviderType): string {
  if (provider === 'webdav') {
    return `
      <div class="sync-form-grid">
        <div class="sync-field full">
          <label>${L('WebDAV 地址', 'WebDAV URL')}</label>
          <input class="mdr-input mdr-mono" name="webdavUrl" type="url" value="${escapeHtml(st.webdavUrl)}" placeholder="https://dav.jianguoyun.com/dav/mdr/" />
        </div>
        <div class="sync-field">
          <label>${L('用户名', 'Username')}</label>
          <input class="mdr-input" name="webdavUsername" value="${escapeHtml(st.webdavUsername)}" placeholder="you@example.com" autocomplete="off" />
        </div>
        <div class="sync-field">
          <label>
            <span>${L('应用密码', 'App Password')}</span>
            ${st.hasWebdavPassword ? `<span class="sync-badge sync-badge-ok">${L('已保存', 'Saved')}</span>` : ''}
          </label>
          <input class="mdr-input mdr-mono" name="webdavPassword" type="password" autocomplete="off" placeholder="${st.hasWebdavPassword ? L('留空保持不变', 'Leave blank to keep') : L('输入密码', 'Enter password')}" />
        </div>
        <details class="sync-field full sync-adv">
          <summary>${L('高级选项', 'Advanced')}</summary>
          <div class="sync-field" style="margin-top:8px">
            <label>${L('远程文件名', 'Remote File')}</label>
            <input class="mdr-input mdr-mono" name="webdavRemotePath" value="${escapeHtml(st.webdavRemotePath || 'mdr-sync-v1.enc.json')}" />
          </div>
        </details>
      </div>
    `
  }

  if (provider === 'github') {
    return `
      <div class="sync-form-grid">
        <div class="sync-field">
          <label>${L('用户名', 'Owner')}</label>
          <input class="mdr-input mdr-mono" name="githubOwner" value="${escapeHtml(st.githubOwner)}" placeholder="username" />
        </div>
        <div class="sync-field">
          <label>${L('仓库名', 'Repository')}</label>
          <input class="mdr-input mdr-mono" name="githubRepo" value="${escapeHtml(st.githubRepo)}" placeholder="mdr-sync" />
        </div>
        <div class="sync-field full">
          <label>
            <span>${L('访问令牌', 'Access Token')}</span>
            ${st.hasGithubToken ? `<span class="sync-badge sync-badge-ok">${L('已保存', 'Saved')}</span>` : ''}
          </label>
          <input class="mdr-input mdr-mono" name="githubToken" type="password" autocomplete="off" placeholder="${st.hasGithubToken ? L('留空保持不变', 'Leave blank to keep') : 'github_pat_...'}" />
        </div>
        <details class="sync-field full sync-adv">
          <summary>${L('高级选项', 'Advanced')}</summary>
          <div class="sync-form-grid" style="margin-top:8px">
            <div class="sync-field">
              <label>${L('分支', 'Branch')}</label>
              <input class="mdr-input mdr-mono" name="githubBranch" value="${escapeHtml(st.githubBranch || 'main')}" />
            </div>
            <div class="sync-field">
              <label>${L('文件路径', 'File Path')}</label>
              <input class="mdr-input mdr-mono" name="githubPath" value="${escapeHtml(st.githubPath || 'mdr-sync-v1.enc.json')}" />
            </div>
            <div class="sync-field full">
              <label>${L('API 地址', 'API Base URL')}</label>
              <input class="mdr-input mdr-mono" name="githubApiBase" type="url" value="${escapeHtml(st.githubApiBase || 'https://api.github.com')}" />
            </div>
          </div>
        </details>
      </div>
    `
  }

  if (provider === 's3') {
    return `
      <div class="sync-form-grid">
        <div class="sync-field full">
          <label>${L('服务地址', 'Endpoint URL')}</label>
          <input class="mdr-input mdr-mono" name="s3Endpoint" type="url" value="${escapeHtml(st.s3Endpoint)}" placeholder="https://<account>.r2.cloudflarestorage.com" />
        </div>
        <div class="sync-field">
          <label>${L('存储桶', 'Bucket')}</label>
          <input class="mdr-input mdr-mono" name="s3Bucket" value="${escapeHtml(st.s3Bucket)}" placeholder="mdr-sync" />
        </div>
        <div class="sync-field">
          <label>${L('区域', 'Region')}</label>
          <input class="mdr-input mdr-mono" name="s3Region" value="${escapeHtml(st.s3Region || 'auto')}" placeholder="auto" />
        </div>
        <div class="sync-field">
          <label>${L('访问密钥 ID', 'Access Key ID')}</label>
          <input class="mdr-input mdr-mono" name="s3AccessKeyId" value="${escapeHtml(st.s3AccessKeyId)}" autocomplete="off" />
        </div>
        <div class="sync-field">
          <label>
            <span>${L('私有密钥', 'Secret Key')}</span>
            ${st.hasS3SecretKey ? `<span class="sync-badge sync-badge-ok">${L('已保存', 'Saved')}</span>` : ''}
          </label>
          <input class="mdr-input mdr-mono" name="s3SecretAccessKey" type="password" autocomplete="off" placeholder="${st.hasS3SecretKey ? L('留空保持不变', 'Leave blank to keep') : ''}" />
        </div>
        <details class="sync-field full sync-adv">
          <summary>${L('高级选项', 'Advanced')}</summary>
          <div class="sync-form-grid" style="margin-top:8px">
            <div class="sync-field">
              <label>${L('对象路径', 'Object Key')}</label>
              <input class="mdr-input mdr-mono" name="s3ObjectKey" value="${escapeHtml(st.s3ObjectKey || 'mdr-sync-v1.enc.json')}" />
            </div>
            <div class="sync-field" style="justify-content:flex-end">
              <label class="mdr-row" style="gap:8px;cursor:pointer;height:36px">
                <input type="checkbox" class="mdr-switch" name="s3PathStyle" ${st.s3PathStyle ? 'checked' : ''} />
                <span style="color:var(--md-sys-color-on-surface)">${L('路径风格 URL', 'Path-Style URL')}</span>
              </label>
            </div>
          </div>
        </details>
      </div>
    `
  }

  return `
    <div class="sync-form-grid">
      <div class="sync-field full">
        <label>${L('本地文件夹', 'Local Folder')}</label>
        <div class="sync-input-row">
          <input class="mdr-input mdr-mono" id="local-folder-input" name="localFolderPath" value="${escapeHtml(st.localFolderPath)}" placeholder="C:\\Users\\You\\OneDrive\\MDRSync" />
          <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="browse-local">${SVG.folder} ${L('浏览', 'Browse')}</button>
        </div>
      </div>
      <details class="sync-field full sync-adv">
        <summary>${L('高级选项', 'Advanced')}</summary>
        <div class="sync-field" style="margin-top:8px">
          <label>${L('文件名', 'File Name')}</label>
          <input class="mdr-input mdr-mono" name="localFileName" value="${escapeHtml(st.localFileName || 'mdr-sync-v1.enc.json')}" />
        </div>
      </details>
    </div>
  `
}

function renderSyncTab(st: SyncStatusSnapshot): string {
  const provider = state.selectedProvider === 'none' ? 'webdav' : state.selectedProvider
  const providerTiles: { id: SyncProviderType; title: string; sub: string; icon: string }[] = [
    { id: 'webdav', title: 'WebDAV', sub: L('坚果云 / NAS', 'Nextcloud / NAS'), icon: SVG.globe },
    { id: 'github', title: 'GitHub', sub: L('私有仓库', 'Private Repo'), icon: SVG.branch },
    { id: 's3', title: 'S3 / R2', sub: 'R2 / MinIO', icon: SVG.database },
    { id: 'local', title: L('本地文件夹', 'Local Folder'), sub: 'OneDrive / iCloud', icon: SVG.folder },
  ]

  let testBanner = ''
  if (state.testResult) {
    const tr = state.testResult
    testBanner = `
      <div class="sync-alert ${tr.ok ? 'sync-alert-ok' : 'sync-alert-err'}">
        ${tr.ok ? SVG.check : SVG.warning}
        <div>
          <strong>${tr.ok ? L('连接测试通过', 'Connection Verified') : L('连接测试失败', 'Connection Failed')}</strong>
          ${tr.latencyMs !== undefined ? `<span class="mdr-num"> · ${tr.latencyMs} ms</span>` : ''}
          <div>${escapeHtml(tr.message)}</div>
        </div>
      </div>
    `
  }

  return `
    <div class="sync-grid-2">
      <!-- Provider Configuration Card -->
      <form class="sync-card" id="provider-form">
        <div class="sync-card-head">
          <h3 class="sync-card-title">${SVG.globe} ${L('存储服务', 'Storage')}</h3>
        </div>

        <div class="sync-provider-grid">
          ${providerTiles
            .map(
              (tile) => `
            <button type="button" class="sync-provider-tile ${provider === tile.id ? 'active' : ''}" data-select-provider="${tile.id}">
              <strong>${tile.icon} ${tile.title}</strong>
              <span>${tile.sub}</span>
            </button>`,
            )
            .join('')}
        </div>

        ${renderProviderFields(st, provider)}
        ${testBanner}

        <div class="sync-footer-row">
          <button type="button" class="mdr-btn mdr-btn-tonal" data-action="test-conn" ${state.testing ? 'disabled' : ''}>
            ${SVG.bolt} ${state.testing ? L('测试中…', 'Testing…') : L('测试连接', 'Test')}
          </button>
          <button type="submit" class="mdr-btn mdr-btn-filled">${L('保存', 'Save')}</button>
        </div>
      </form>

      <!-- E2EE Passphrase & Recovery Backup Card -->
      <section class="sync-card">
        <div class="sync-card-head">
          <h3 class="sync-card-title">${SVG.shield} ${L('加密密码与备份', 'Passphrase & Backup')}</h3>
          <span class="sync-badge ${st.passphraseUnlocked ? 'sync-badge-ok' : 'sync-badge-warn'}">
            ${st.passphraseUnlocked ? L('已解锁', 'Unlocked') : L('已锁定', 'Locked')}
          </span>
        </div>

        <form id="passphrase-form" style="display:flex;flex-direction:column;gap:10px">
          <div class="sync-field">
            <label>${L('同步密码', 'Sync Password')}</label>
            <input class="mdr-input mdr-mono" id="e2ee-passphrase" name="passphrase" type="password" autocomplete="off" minlength="8" placeholder="${st.passphraseUnlocked ? L('已解锁，输入新密码可更换', 'Unlocked, enter new to change') : L('至少 8 位，遗忘无法找回', 'Min 8 chars, cannot be recovered')}" />
          </div>

          <label class="mdr-row" style="gap:8px;cursor:pointer;font-size:12.5px">
            <input type="checkbox" class="mdr-switch" id="remember-pass-check" name="remember" ${st.rememberPassphrase ? 'checked' : ''} />
            <span>${L('本机记住密码', 'Remember on this device')}</span>
          </label>

          <div class="sync-btn-row">
            <button type="submit" class="mdr-btn mdr-btn-filled mdr-btn-sm">${SVG.key} ${L('解锁 / 设置', 'Unlock / Set')}</button>
            ${
              st.passphraseUnlocked
                ? `<button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="lock-pass">${SVG.lock} ${L('锁定', 'Lock')}</button>`
                : ''
            }
            ${
              st.hasRememberedPassphrase
                ? `<button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" data-action="forget-pass">${L('清除已记住', 'Forget')}</button>`
                : ''
            }
          </div>
        </form>

        <details class="sync-backup-box">
          <summary style="cursor:pointer;font-size:13px;font-weight:550">${L('本地备份与导入', 'Local Backup & Import')}</summary>
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">
            <div class="sync-btn-row">
              <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="export-enc">
                ${SVG.download} ${L('导出加密备份', 'Export Encrypted')}
              </button>
              <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="export-plain">
                ${SVG.download} ${L('导出 JSON', 'Export JSON')}
              </button>
              <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="import-backup">
                ${SVG.upload} ${L('导入', 'Import')}
              </button>
              <select class="mdr-select" id="backup-import-mode" style="height:28px;font-size:12px">
                <option value="merge" ${state.importMode === 'merge' ? 'selected' : ''}>${L('合并', 'Merge')}</option>
                <option value="replace" ${state.importMode === 'replace' ? 'selected' : ''}>${L('覆盖', 'Replace')}</option>
              </select>
            </div>
          </div>
        </details>
      </section>
    </div>

    <!-- Scoped Sync Entities Card -->
    <section class="sync-card">
      <div class="sync-card-head">
        <h3 class="sync-card-title">${SVG.syncSm} ${L('同步内容', 'Sync Items')}</h3>
      </div>
      <div class="sync-entity-grid">
        ${ENTITY_LIST.map(
          (ent) => `
          <label class="sync-entity-item" style="cursor:pointer">
            <span class="sync-entity-name">${iconSvg(ent.icon, 15)} ${isZh() ? ent.zh : ent.en}</span>
            <input type="checkbox" class="mdr-switch" data-entity-toggle="${ent.key}" ${st.entities[ent.key] ? 'checked' : ''} />
          </label>`,
        ).join('')}
      </div>
    </section>
  `
}

function renderMobileTab(st: SyncStatusSnapshot): string {
  const h = st.handoff
  const qrUrl = activeHandoffUrl(h)
  let qrSvgMarkup = ''
  if (h.active && qrUrl) {
    try {
      qrSvgMarkup = renderQrSvg(qrUrl, { pixelSize: 210 })
    } catch {
      qrSvgMarkup = `<div class="mdr-muted">QR encode failed</div>`
    }
  }

  const httpTabs = state.openTabs.filter(
    (tab) => tab.url.startsWith('http://') || tab.url.startsWith('https://'),
  )

  return `
    <!-- LAN QR Handoff Card -->
    <section class="sync-card">
      <div class="sync-card-head">
        <h3 class="sync-card-title">${SVG.qr} ${L('手机扫码接力', 'Mobile QR Handoff')}</h3>
        ${
          h.active
            ? `<span class="sync-badge sync-badge-ok">${SVG.wifi} <span id="qr-countdown" class="mdr-num">${formatCountdown(h.expiresAt)}</span></span>`
            : ''
        }
      </div>

      <div class="sync-qr-layout">
        <form id="handoff-form" style="display:flex;flex-direction:column;gap:11px">
          ${
            httpTabs.length > 0
              ? `<div class="sync-field">
                  <label>${L('从已打开标签页选择', 'Open Tab')}</label>
                  <select class="mdr-select" id="handoff-tab-picker">
                    <option value="">${L('选择标签页…', 'Pick a tab…')}</option>
                    ${httpTabs
                      .map(
                        (tab) =>
                          `<option value="${escapeHtml(tab.url)}" data-title="${escapeHtml(tab.title)}">${escapeHtml(tab.title || tab.url)}</option>`,
                      )
                      .join('')}
                  </select>
                </div>`
              : ''
          }
          <div class="sync-field">
            <label>${L('网址', 'URL')}</label>
            <input class="mdr-input mdr-mono" id="handoff-url" name="url" value="${escapeHtml(state.handoffUrlInput)}" placeholder="https://..." />
          </div>
          <div class="sync-field">
            <label>${L('标题', 'Title')}</label>
            <input class="mdr-input" id="handoff-title" name="title" value="${escapeHtml(state.handoffTitleInput)}" placeholder="${L('页面标题', 'Title')}" />
          </div>
          <div class="sync-field">
            <label>${L('正文 / 摘录（可选）', 'Excerpt (optional)')}</label>
            <textarea class="mdr-textarea" id="handoff-content" name="content" rows="3" placeholder="${L('粘贴文字，手机扫码即可离线阅读…', 'Paste text for mobile reading…')}">${escapeHtml(state.handoffContentInput)}</textarea>
          </div>
          <div class="sync-field" style="max-width:220px">
            <label>${L('有效时长', 'Expires in')}</label>
            <select class="mdr-select" id="handoff-ttl" name="ttlSeconds">
              <option value="120" ${state.handoffTtl === 120 ? 'selected' : ''}>2 ${L('分钟', 'min')}</option>
              <option value="300" ${state.handoffTtl === 300 ? 'selected' : ''}>5 ${L('分钟', 'min')}</option>
              <option value="600" ${state.handoffTtl === 600 ? 'selected' : ''}>10 ${L('分钟', 'min')}</option>
              <option value="900" ${state.handoffTtl === 900 ? 'selected' : ''}>15 ${L('分钟', 'min')}</option>
            </select>
          </div>

          <div class="sync-btn-row">
            <button type="submit" class="mdr-btn mdr-btn-filled" ${state.handoffBusy ? 'disabled' : ''}>
              ${SVG.play} ${h.active ? L('刷新二维码', 'Refresh QR') : L('生成二维码', 'Generate QR')}
            </button>
            ${
              h.active
                ? `<button type="button" class="mdr-btn mdr-btn-outlined" data-action="stop-handoff">${SVG.stop} ${L('停止', 'Stop')}</button>`
                : ''
            }
          </div>
        </form>

        <div class="sync-qr-stage">
          ${
            h.active && qrUrl
              ? `
                <div class="sync-qr-frame">${qrSvgMarkup}</div>
                ${
                  h.candidateIps.length > 1
                    ? `<div class="sync-ip-chips">
                        ${h.candidateIps
                          .map((ip) => {
                            const activeIp = (state.selectedLanIp || h.ip) === ip
                            return `<button type="button" class="mdr-chip ${activeIp ? 'selected' : ''}" data-pick-ip="${escapeHtml(ip)}">${escapeHtml(ip)}</button>`
                          })
                          .join('')}
                      </div>`
                    : ''
                }
                <div class="sync-btn-row">
                  <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="copy-handoff-url">${SVG.copy} ${L('复制链接', 'Copy Link')}</button>
                </div>
                <span class="mdr-muted" style="font-size:11.5px">
                  ${L('同一 Wi-Fi 下扫码即开', 'Scan on the same Wi-Fi')}
                </span>
              `
              : `
                <div style="opacity:0.32">${iconSvg('qrCode', 48)}</div>
              `
          }
        </div>
      </div>
    </section>

    <!-- Markdown Vault Bidirectional Sync Card -->
    <section class="sync-card">
      <div class="sync-card-head">
        <h3 class="sync-card-title">${SVG.folder} ${L('笔记目录同步', 'Notes Folder Sync')}</h3>
        ${st.lastVaultSyncAt > 0 ? `<span class="mdr-muted mdr-num" style="font-size:12px">${escapeHtml(formatTime(st.lastVaultSyncAt))}</span>` : ''}
      </div>

      <form id="vault-form" class="sync-form-grid">
        <div class="sync-field full">
          <label>${L('笔记目录', 'Notes Folder')}</label>
          <div class="sync-input-row">
            <input class="mdr-input mdr-mono" id="vault-path-input" name="vaultPath" value="${escapeHtml(st.markdownVaultPath)}" placeholder="D:\\Obsidian\\MDR-Knowledge" />
            <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="browse-vault">${SVG.folder} ${L('浏览', 'Browse')}</button>
          </div>
        </div>
        <div class="sync-field">
          <label>${L('方向', 'Direction')}</label>
          <select class="mdr-select" id="vault-direction">
            <option value="bidirectional" ${state.vaultDirection === 'bidirectional' ? 'selected' : ''}>${L('双向合并', 'Bidirectional')}</option>
            <option value="export" ${state.vaultDirection === 'export' ? 'selected' : ''}>${L('仅导出', 'Export Only')}</option>
            <option value="import" ${state.vaultDirection === 'import' ? 'selected' : ''}>${L('仅导入', 'Import Only')}</option>
          </select>
        </div>
        <div class="sync-field" style="justify-content:flex-end">
          <button type="submit" class="mdr-btn mdr-btn-filled" ${state.vaultBusy ? 'disabled' : ''}>
            ${SVG.syncSm} ${state.vaultBusy ? L('同步中…', 'Syncing…') : L('同步目录', 'Sync Folder')}
          </button>
        </div>
      </form>

      ${
        state.vaultResult
          ? state.vaultResult.ok
            ? `<div class="sync-kpi-row">
                <div class="sync-kpi"><span>${L('导出批注', 'Exported Ann.')}</span><strong class="mdr-num">${state.vaultResult.exportedAnnotations ?? 0}</strong></div>
                <div class="sync-kpi"><span>${L('导入批注', 'Imported Ann.')}</span><strong class="mdr-num">${state.vaultResult.importedAnnotations ?? 0}</strong></div>
                <div class="sync-kpi"><span>${L('导出剪报', 'Exported Clips')}</span><strong class="mdr-num">${state.vaultResult.exportedClippings ?? 0}</strong></div>
                <div class="sync-kpi"><span>${L('导入剪报', 'Imported Clips')}</span><strong class="mdr-num">${state.vaultResult.importedClippings ?? 0}</strong></div>
              </div>`
            : `<div class="sync-alert sync-alert-err">${SVG.warning}<div>${escapeHtml(state.vaultResult.error || 'Vault sync failed')}</div></div>`
          : ''
      }
    </section>
  `
}

function renderHistoryTab(st: SyncStatusSnapshot): string {
  const rows = st.history ?? []
  return `
    <section class="sync-card">
      <div class="sync-card-head">
        <div class="mdr-row" style="gap:8px">
          <h3 class="sync-card-title">${SVG.history} ${L('同步历史与冲突日志', 'Sync History & Conflict Log')}</h3>
          <span class="mdr-pill mdr-num">${rows.length}</span>
        </div>
        ${
          rows.length
            ? `<button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="clear-history">${SVG.trash} ${L('清空日志', 'Clear Log')}</button>`
            : ''
        }
      </div>

      ${
        rows.length
          ? `<div class="sync-history-wrap">
              <table class="mdr-table">
                <thead>
                  <tr>
                    <th>${L('时间', 'Time')}</th>
                    <th>${L('类型', 'Type')}</th>
                    <th>${L('存储端', 'Provider')}</th>
                    <th>${L('状态', 'Status')}</th>
                    <th>${L('冲突', 'Conflicts')}</th>
                    <th>${L('摘要', 'Summary')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .map((r) => {
                      const kindMap: Record<string, [string, string]> = {
                        sync: ['同步', 'Sync'],
                        'auto-sync': ['自动同步', 'Auto'],
                        'backup-import': ['导入', 'Import'],
                        'backup-export': ['导出', 'Export'],
                        vault: ['笔记', 'Notes'],
                      }
                      const [kz, ke] = kindMap[r.kind] ?? [r.kind, r.kind]
                      return `
                    <tr>
                      <td class="mdr-num" style="white-space:nowrap">${escapeHtml(formatTime(r.timestamp))}</td>
                      <td><span class="mdr-pill">${escapeHtml(L(kz, ke))}</span></td>
                      <td>${escapeHtml(providerDisplayName(r.provider))}</td>
                      <td>
                        <span class="sync-badge ${r.ok ? 'sync-badge-ok' : 'sync-badge-err'}">
                          ${r.ok ? L('成功', 'OK') : L('失败', 'Error')}
                        </span>
                      </td>
                      <td class="mdr-num">${r.conflicts > 0 ? `<span class="sync-badge sync-badge-warn">${r.conflicts}</span>` : '0'}</td>
                      <td>${escapeHtml(r.summary)}</td>
                    </tr>`
                    })
                    .join('')}
                </tbody>
              </table>
            </div>`
          : `<div class="mdr-muted" style="font-size:12.5px;padding:12px 2px">${L('暂无同步记录', 'No sync history yet')}</div>`
      }
    </section>
  `
}

function readProviderFormPatch(form: HTMLFormElement): SyncConfigPatch {
  const fd = new FormData(form)
  const str = (k: string) => String(fd.get(k) ?? '').trim()
  const patch: SyncConfigPatch = { providerType: state.selectedProvider }

  if (state.selectedProvider === 'webdav') {
    patch.webdavUrl = str('webdavUrl')
    patch.webdavUsername = str('webdavUsername')
    patch.webdavRemotePath = str('webdavRemotePath') || 'mdr-sync-v1.enc.json'
    const pw = str('webdavPassword')
    if (pw) patch.webdavPassword = pw
  } else if (state.selectedProvider === 'github') {
    patch.githubOwner = str('githubOwner')
    patch.githubRepo = str('githubRepo')
    patch.githubBranch = str('githubBranch') || 'main'
    patch.githubPath = str('githubPath') || 'mdr-sync-v1.enc.json'
    patch.githubApiBase = str('githubApiBase') || 'https://api.github.com'
    const tok = str('githubToken')
    if (tok) patch.githubToken = tok
  } else if (state.selectedProvider === 's3') {
    patch.s3Endpoint = str('s3Endpoint')
    patch.s3Bucket = str('s3Bucket')
    patch.s3Region = str('s3Region') || 'auto'
    patch.s3ObjectKey = str('s3ObjectKey') || 'mdr-sync-v1.enc.json'
    patch.s3AccessKeyId = str('s3AccessKeyId')
    patch.s3PathStyle = Boolean(form.querySelector<HTMLInputElement>('input[name="s3PathStyle"]')?.checked)
    const sk = str('s3SecretAccessKey')
    if (sk) patch.s3SecretAccessKey = sk
  } else if (state.selectedProvider === 'local') {
    patch.localFolderPath = str('localFolderPath')
    patch.localFileName = str('localFileName') || 'mdr-sync-v1.enc.json'
  }
  return patch
}

async function main() {
  await bootSyncPage()

  const [status, tabs] = await Promise.all([
    syncApi.getStatus(),
    mdrBridge.browser.tabs().catch(() => [] as BrowserTabInfo[]),
  ])
  state.status = status
  state.selectedProvider = status.providerType === 'none' ? 'webdav' : status.providerType
  state.openTabs = Array.isArray(tabs) ? tabs : []
  if (status.handoff.active) {
    state.selectedLanIp = status.handoff.ip
    state.handoffUrlInput = status.handoff.targetUrl
    state.handoffTitleInput = status.handoff.title
  } else {
    const firstHttp = state.openTabs.find(
      (tab) => tab.url.startsWith('http://') || tab.url.startsWith('https://'),
    )
    if (firstHttp) {
      state.handoffUrlInput = firstHttp.url
      state.handoffTitleInput = firstHttp.title
    }
  }

  // Deep-link support (e.g. mdr://sync/#mobile or mdr://sync/#handoff from Hub/Settings)
  const hash = window.location.hash.replace(/^#/, '').toLowerCase()
  if (hash === 'mobile' || hash === 'handoff' || hash === 'qr' || hash === 'vault') {
    state.tab = 'mobile'
  } else if (hash === 'history') {
    state.tab = 'history'
  }

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  const topbar = createSyncTopbar()
  app.appendChild(topbar)

  const shell = document.createElement('main')
  shell.className = 'sync-shell'
  app.appendChild(shell)

  const backupFileInput = document.createElement('input')
  backupFileInput.type = 'file'
  backupFileInput.accept = '.json,.enc.json'
  backupFileInput.hidden = true
  app.appendChild(backupFileInput)

  const render = () => {
    const st = state.status
    if (!st) return
    const topSyncBtn = topbar.querySelector<HTMLButtonElement>('[data-top-action="sync-now"]')
    if (topSyncBtn) {
      topSyncBtn.disabled = Boolean(st.syncInProgress || state.syncBusy)
    }
    shell.innerHTML = `
      <div class="sync-tabs-row">
        <div class="mdr-tabs" role="tablist">
          <button class="mdr-tab ${state.tab === 'sync' ? 'active' : ''}" data-tab="sync">
            ${L('云同步', 'Cloud Sync')}
          </button>
          <button class="mdr-tab ${state.tab === 'mobile' ? 'active' : ''}" data-tab="mobile">
            ${L('手机接力', 'Mobile')}
          </button>
          <button class="mdr-tab ${state.tab === 'history' ? 'active' : ''}" data-tab="history">
            ${L('历史', 'History')}${st.history.length ? ` (${st.history.length})` : ''}
          </button>
        </div>
        ${renderStatusMeta(st)}
      </div>
      ${
        state.tab === 'sync'
          ? renderSyncTab(st)
          : state.tab === 'mobile'
            ? renderMobileTab(st)
            : renderHistoryTab(st)
      }
    `
  }

  const triggerSync = async (dryRun = false) => {
    if (state.syncBusy) return
    state.syncBusy = true
    render()
    try {
      const passInput = shell.querySelector<HTMLInputElement>('#e2ee-passphrase')?.value.trim()
      const res = await syncApi.runNow({
        ...(passInput ? { passphrase: passInput } : {}),
        dryRun,
      })
      if (res.status) {
        state.status = res.status
      } else {
        state.status = await syncApi.getStatus()
      }
      if (res.ok) {
        showToast(res.message || L('同步完成', 'Sync complete'), 2800)
      } else {
        showToast(res.error || L('同步失败', 'Sync failed'), 3800)
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 3800)
    } finally {
      state.syncBusy = false
      render()
    }
  }

  // Live push events from MdrSyncService
  mdrBridge.on<SyncStatusSnapshot>('sync:state', (next) => {
    if (next && typeof next === 'object') {
      state.status = next
      if (!state.syncBusy) render()
    }
  })
  mdrBridge.on<LanHandoffStatus>('sync:handoff', (handoff) => {
    if (state.status && handoff && typeof handoff === 'object') {
      state.status.handoff = handoff
      if (handoff.active && !state.selectedLanIp) {
        state.selectedLanIp = handoff.ip
      }
      if (state.tab === 'mobile') render()
    }
  })

  // Live 1s countdown tick for active LAN QR Handoff without re-rendering full DOM
  window.setInterval(() => {
    const h = state.status?.handoff
    if (!h?.active) return
    const el = shell.querySelector<HTMLElement>('#qr-countdown')
    if (el) {
      el.textContent = formatCountdown(h.expiresAt)
    }
    if (Date.now() >= h.expiresAt + 1500) {
      void syncApi.getHandoffStatus().then((fresh) => {
        if (state.status) {
          state.status.handoff = fresh
          if (state.tab === 'mobile') render()
        }
      })
    }
  }, 1000)

  topbar.addEventListener('click', (e) => {
    if ((e.target as Element).closest('[data-top-action="sync-now"]')) {
      void triggerSync(false)
    }
  })

  // Backup import file chooser
  backupFileInput.addEventListener('change', async () => {
    const file = backupFileInput.files?.[0]
    backupFileInput.value = ''
    if (!file) return
    try {
      const content = await file.text()
      let pass = shell.querySelector<HTMLInputElement>('#e2ee-passphrase')?.value.trim() || ''
      if (content.includes('"mdr-byos-e2ee"') && !state.status?.passphraseUnlocked && !pass) {
        pass = window.prompt(L('请输入解密该备份文件所需的主密码：', 'Enter master passphrase to decrypt backup:')) ?? ''
        if (!pass) return
      }
      const res = await syncApi.importBackup({
        content,
        passphrase: pass || undefined,
        mode: state.importMode,
      })
      state.status = await syncApi.getStatus()
      if (res.ok) {
        showToast(L('恢复备份导入成功', 'Recovery backup imported'), 2800)
      } else {
        showToast(res.error || L('备份导入失败', 'Backup import failed'), 3800)
      }
      render()
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 3500)
    }
  })

  // Delegated click handlers
  shell.addEventListener('click', async (e) => {
    const target = e.target as Element

    const tabBtn = target.closest<HTMLButtonElement>('[data-tab]')
    if (tabBtn) {
      state.tab = tabBtn.dataset.tab as SyncTab
      window.history.replaceState(null, '', `#${state.tab}`)
      render()
      return
    }

    const provTile = target.closest<HTMLButtonElement>('[data-select-provider]')
    if (provTile) {
      state.selectedProvider = provTile.dataset.selectProvider as SyncProviderType
      state.testResult = null
      render()
      return
    }

    const ipChip = target.closest<HTMLButtonElement>('[data-pick-ip]')
    if (ipChip && ipChip.dataset.pickIp) {
      state.selectedLanIp = ipChip.dataset.pickIp
      render()
      return
    }

    const actionBtn = target.closest<HTMLElement>('[data-action]')
    if (!actionBtn) return
    const action = actionBtn.dataset.action

    if (action === 'sync-now') {
      await triggerSync(false)
    } else if (action === 'sync-dryrun') {
      await triggerSync(true)
    } else if (action === 'test-conn') {
      const form = shell.querySelector<HTMLFormElement>('#provider-form')
      if (!form) return
      state.testing = true
      state.testResult = null
      render()
      try {
        const patch = readProviderFormPatch(form)
        state.testResult = await syncApi.testConnection(patch)
      } catch (err) {
        state.testResult = {
          ok: false,
          provider: state.selectedProvider,
          message: err instanceof Error ? err.message : String(err),
        }
      } finally {
        state.testing = false
        render()
      }
    } else if (action === 'browse-local') {
      const picked = await syncApi.pickFolder(L('选择本地同步文件夹', 'Select Local Sync Folder'))
      if (picked) {
        const input = shell.querySelector<HTMLInputElement>('#local-folder-input')
        if (input) input.value = picked
      } else {
        showToast(L('请直接粘贴绝对目录路径', 'Paste an absolute folder path directly'))
      }
    } else if (action === 'browse-vault') {
      const picked = await syncApi.pickFolder(L('选择 Markdown Vault 目录', 'Select Markdown Vault Folder'))
      if (picked) {
        const input = shell.querySelector<HTMLInputElement>('#vault-path-input')
        if (input) input.value = picked
      } else {
        showToast(L('请直接粘贴绝对目录路径', 'Paste an absolute folder path directly'))
      }
    } else if (action === 'lock-pass') {
      await syncApi.lockPassphrase()
      state.status = await syncApi.getStatus()
      showToast(L('已锁定', 'Locked'))
      render()
    } else if (action === 'forget-pass') {
      await syncApi.setPassphrase({ clearRemembered: true })
      state.status = await syncApi.getStatus()
      showToast(L('已清除本机保存的口令', 'Cleared remembered passphrase'))
      render()
    } else if (action === 'export-enc' || action === 'export-plain') {
      const encrypted = action === 'export-enc'
      if (!encrypted) {
        const confirmed = window.confirm(
          L(
            '确定导出明文 JSON 恢复包吗？文件未加密，请仅保存在离线可信介质上。',
            'Export unencrypted plaintext recovery backup? Store it only on trusted offline media.',
          ),
        )
        if (!confirmed) return
      }
      const passInput = shell.querySelector<HTMLInputElement>('#e2ee-passphrase')?.value.trim()
      const res = await syncApi.exportBackup({
        encrypted,
        ...(passInput ? { passphrase: passInput } : {}),
      })
      if (res.ok && res.content) {
        downloadTextFile(res.filename, res.content)
        showToast(L(`已导出 ${res.filename}`, `Exported ${res.filename}`), 2600)
      } else {
        showToast(res.error || L('导出失败', 'Export failed'), 3500)
      }
    } else if (action === 'import-backup') {
      backupFileInput.click()
    } else if (action === 'stop-handoff') {
      const res = await syncApi.stopHandoff()
      if (state.status) state.status.handoff = res
      showToast(L('局域网接力服务已关闭', 'LAN handoff stopped'))
      render()
    } else if (action === 'copy-handoff-url') {
      const url = state.status ? activeHandoffUrl(state.status.handoff) : ''
      if (url) {
        await mdrBridge.fs.copyText(url)
        showToast(L('已复制局域网接力链接', 'Copied LAN handoff URL'))
      }
    } else if (action === 'clear-history') {
      await syncApi.clearHistory()
      state.status = await syncApi.getStatus()
      render()
    }
  })

  // Delegated change handlers
  shell.addEventListener('change', async (e) => {
    const el = e.target as HTMLElement

    if (el.id === 'auto-sync-select') {
      const mins = Number((el as HTMLSelectElement).value) || 0
      state.status = await syncApi.saveConfig({
        autoSyncIntervalMinutes: mins,
        enabled: mins > 0,
      })
      render()
      return
    }

    if (el.id === 'backup-import-mode') {
      state.importMode = (el as HTMLSelectElement).value === 'replace' ? 'replace' : 'merge'
      return
    }

    if (el.id === 'vault-direction') {
      state.vaultDirection = (el as HTMLSelectElement).value as 'bidirectional' | 'export' | 'import'
      return
    }

    if (el.id === 'handoff-tab-picker') {
      const sel = el as HTMLSelectElement
      const opt = sel.selectedOptions[0]
      if (sel.value) {
        state.handoffUrlInput = sel.value
        state.handoffTitleInput = opt?.dataset.title || ''
        const urlIn = shell.querySelector<HTMLInputElement>('#handoff-url')
        const titleIn = shell.querySelector<HTMLInputElement>('#handoff-title')
        if (urlIn) urlIn.value = state.handoffUrlInput
        if (titleIn) titleIn.value = state.handoffTitleInput
      }
      return
    }

    if (el.id === 'handoff-ttl') {
      state.handoffTtl = Number((el as HTMLSelectElement).value) || 300
      return
    }

    if (el.id === 'handoff-loopback') {
      state.handoffLoopbackOnly = (el as HTMLInputElement).checked
      return
    }

    const entityKey = el.dataset.entityToggle as keyof SyncEntitiesConfig | undefined
    if (entityKey) {
      const checked = (el as HTMLInputElement).checked
      state.status = await syncApi.saveConfig({
        entities: { [entityKey]: checked },
      })
      return
    }
  })

  // Track controlled text inputs in mobile tab across re-renders
  shell.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement | HTMLTextAreaElement
    if (el.id === 'handoff-url') state.handoffUrlInput = el.value
    else if (el.id === 'handoff-title') state.handoffTitleInput = el.value
    else if (el.id === 'handoff-content') state.handoffContentInput = el.value
  })

  // Delegated submit handlers
  shell.addEventListener('submit', async (e) => {
    e.preventDefault()
    const form = e.target as HTMLFormElement

    if (form.id === 'provider-form') {
      const patch = readProviderFormPatch(form)
      state.status = await syncApi.saveConfig(patch)
      showToast(L('同步配置已保存', 'Sync config saved'))
      render()
      return
    }

    if (form.id === 'passphrase-form') {
      const pass = form.querySelector<HTMLInputElement>('#e2ee-passphrase')?.value ?? ''
      const remember = Boolean(form.querySelector<HTMLInputElement>('#remember-pass-check')?.checked)
      const res = await syncApi.setPassphrase({ passphrase: pass, remember })
      state.status = await syncApi.getStatus()
      if (res.ok) {
        showToast(L('已解锁', 'Unlocked'))
      } else {
        showToast(res.error || L('设置失败', 'Failed to set passphrase'), 3500)
      }
      render()
      return
    }

    if (form.id === 'handoff-form') {
      state.handoffBusy = true
      render()
      try {
        const res = await syncApi.startHandoff({
          url: state.handoffUrlInput.trim(),
          title: state.handoffTitleInput.trim(),
          content: state.handoffContentInput,
          ttlSeconds: state.handoffTtl,
          loopbackOnly: state.handoffLoopbackOnly,
        })
        if (state.status) state.status.handoff = res
        if (res.ok && res.active) {
          state.selectedLanIp = res.ip
          showToast(L('局域网扫码接力已就绪', 'LAN QR Handoff ready'))
        } else {
          showToast(res.error || L('启动接力失败', 'Failed to start handoff'), 3500)
        }
      } finally {
        state.handoffBusy = false
        render()
      }
      return
    }

    if (form.id === 'vault-form') {
      const vaultPath = form.querySelector<HTMLInputElement>('#vault-path-input')?.value.trim() ?? ''
      state.vaultBusy = true
      state.vaultResult = null
      render()
      try {
        const res = await syncApi.syncVault({
          vaultPath,
          direction: state.vaultDirection,
        })
        state.vaultResult = res
        state.status = await syncApi.getStatus()
        if (res.ok) {
          showToast(L('Markdown 知识库同步完成', 'Markdown Vault synced'))
        } else {
          showToast(res.error || L('知识库同步失败', 'Vault sync failed'), 3500)
        }
      } finally {
        state.vaultBusy = false
        render()
      }
    }
  })

  render()
}

void main()
