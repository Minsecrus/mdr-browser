import {
  iconSvg,
  mdrBridge,
  showToast,
  type MdrMemorySaverConfig,
  type MdrShieldsConfig,
} from '@shared/index'
import type { SettingsCtx } from './sections-core'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

interface ShieldsBlockedEntry {
  url: string
  host?: string
  rule?: string
  resourceType?: string
  timestampMs?: number
}

interface ShieldsStatusResponse {
  enabled: boolean
  cosmeticEnabled: boolean
  host?: string
  hostPaused?: boolean
  totalBlocked: number
  tabBlocked?: number
  ruleCount: number
  pausedHosts: string[]
  customRules: string
  recentBlocked?: ShieldsBlockedEntry[]
}

interface TabMemoryRow {
  id?: number
  tabId?: number
  title: string
  url: string
  host?: string
  memoryMb: number
  sleeping: boolean
  pinned?: boolean
  audible?: boolean
  active?: boolean
  allowlisted?: boolean
}

interface MemoryStatsResponse {
  totalMemoryMb: number
  sleepingCount: number
  activeCount: number
  tabs: TabMemoryRow[]
}

const DEFAULT_SHIELDS: MdrShieldsConfig = {
  enabled: true,
  cosmeticEnabled: true,
  pausedHosts: [],
  customRules: '',
}

const DEFAULT_MEMORY: MdrMemorySaverConfig = {
  enabled: true,
  idleTimeoutMinutes: 15,
  allowlistHosts: [],
  excludePinnedTabs: true,
  excludeAudibleTabs: true,
  fadeSleepingTabs: true,
}

function normalizeHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/^\.+|\.+$/g, '')
}

// ── D4: Built-in Network-Layer Shields (Adblock & Tracker Blocker) ──────────

export async function renderShieldsSection(ctx: SettingsCtx) {
  const { host, getSettings, setSettings, L } = ctx

  const baseShields = { ...DEFAULT_SHIELDS, ...(getSettings().shields ?? {}) }
  let status: ShieldsStatusResponse = {
    ...baseShields,
    totalBlocked: 0,
    ruleCount: 0,
    recentBlocked: [],
  }

  const loadStatus = async () => {
    try {
      const res = await mdrBridge.raw<Partial<ShieldsStatusResponse> | null>('shields.getStatus', {})
      if (res && typeof res === 'object') {
        status = {
          enabled: typeof res.enabled === 'boolean' ? res.enabled : baseShields.enabled,
          cosmeticEnabled:
            typeof res.cosmeticEnabled === 'boolean' ? res.cosmeticEnabled : baseShields.cosmeticEnabled,
          host: res.host,
          hostPaused: res.hostPaused,
          totalBlocked: typeof res.totalBlocked === 'number' ? res.totalBlocked : 0,
          tabBlocked: typeof res.tabBlocked === 'number' ? res.tabBlocked : 0,
          ruleCount: typeof res.ruleCount === 'number' ? res.ruleCount : 0,
          pausedHosts: Array.isArray(res.pausedHosts) ? res.pausedHosts : baseShields.pausedHosts,
          customRules: typeof res.customRules === 'string' ? res.customRules : baseShields.customRules,
          recentBlocked: Array.isArray(res.recentBlocked) ? res.recentBlocked : [],
        }
      }
    } catch {
      // Dev fallback uses snapshot state
    }
  }

  await loadStatus()

  const syncSnapshotShields = async (patch: Partial<MdrShieldsConfig>) => {
    const cur = getSettings()
    const nextShields: MdrShieldsConfig = { ...DEFAULT_SHIELDS, ...(cur.shields ?? {}), ...patch }
    const next = await mdrBridge.settings.update({ shields: nextShields })
    setSettings(next)
  }

  const draw = () => {
    const settings = getSettings()
    const recent = status.recentBlocked ?? []

    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('广告与追踪拦截', 'Shields')}</h2>
          <input type="checkbox" class="mdr-switch" id="sh-enabled" ${status.enabled ? 'checked' : ''} />
        </div>

        ${
          status.totalBlocked > 0
            ? `<div class="set-inline-summary mdr-num">${L(`已拦截 ${status.totalBlocked.toLocaleString()} 次`, `${status.totalBlocked.toLocaleString()} blocked`)}</div>`
            : ''
        }

        <div class="set-row">
          <div class="set-row-label">${L('隐藏页面广告元素', 'Hide ad elements')}</div>
          <input type="checkbox" class="mdr-switch" id="sh-cosmetic" ${status.cosmeticEnabled ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <div class="set-row-label">${L('清理链接追踪参数', 'Strip tracking params')}</div>
          <input type="checkbox" class="mdr-switch" id="sh-strip" ${settings.stripTrackingParams ? 'checked' : ''} />
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('放行白名单', 'Allowlist')}</h2>
          <form class="mdr-row" id="sh-allow-form" style="gap:6px">
            <input class="mdr-input" id="sh-allow-input" placeholder="example.com" style="height:30px;width:190px" />
            <button type="submit" class="mdr-btn mdr-btn-text mdr-btn-sm">${L('添加', 'Add')}</button>
          </form>
        </div>

        <div class="set-row" style="flex-wrap:wrap;gap:6px;justify-content:flex-start" id="sh-paused-list">
          ${
            status.pausedHosts.length
              ? status.pausedHosts
                  .map(
                    (h) => `
                      <span class="set-chip-removable">
                        <span>${esc(h)}</span>
                        <button type="button" data-sh-unpause="${esc(h)}" aria-label="${L('移除', 'Remove')}">×</button>
                      </span>
                    `,
                  )
                  .join('')
              : `<span class="set-row-sub">${L('暂无', 'None')}</span>`
          }
        </div>
      </section>

      <details class="set-details">
        <summary>${L('自定义规则与日志', 'Custom Rules & Log')}</summary>
        <div style="display:flex;flex-direction:column;gap:20px;padding-top:10px">
          <section class="set-card">
            <div class="set-card-head">
              <h2>${L('自定义过滤规则', 'Custom Rules')}</h2>
              <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" id="sh-save-rules">${L('应用', 'Apply')}</button>
            </div>
            <div style="padding:4px 0 6px;display:flex;flex-direction:column;gap:8px">
              <textarea
                class="mdr-textarea mdr-mono"
                id="sh-rules-text"
                rows="5"
                placeholder="||domain.com^  @@||allow.com^  example.com##.ad-banner"
              >${esc(status.customRules)}</textarea>
            </div>
          </section>

          <section class="set-card">
            <div class="set-card-head">
              <h2>${L('拦截日志', 'Blocked Log')}</h2>
              <div class="mdr-row" style="gap:2px">
                <button type="button" class="mdr-icon-btn" id="sh-refresh" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${iconSvg('refresh', 16)}</button>
                <button type="button" class="mdr-icon-btn" id="sh-clear" title="${L('清空', 'Clear')}" aria-label="${L('清空', 'Clear')}">${iconSvg('trash', 16)}</button>
              </div>
            </div>
            <div class="set-log-list">
              ${
                recent.length
                  ? recent
                      .slice(0, 25)
                      .map(
                        (entry) => `
                          <div class="set-log-item">
                            <span class="set-log-url mdr-mono" title="${esc(entry.url)}">${esc(entry.url)}</span>
                            <span class="set-log-meta">
                              ${entry.resourceType ? `<span class="mdr-pill" style="height:18px;font-size:10px">${esc(entry.resourceType)}</span>` : ''}
                              ${entry.rule ? `<span class="mdr-mono mdr-muted" style="font-size:11px">${esc(entry.rule)}</span>` : ''}
                            </span>
                          </div>
                        `,
                      )
                      .join('')
                  : `<div class="set-row"><span class="set-row-sub">${L('暂无', 'None')}</span></div>`
              }
            </div>
          </section>
        </div>
      </details>
    `

    host.querySelector<HTMLInputElement>('#sh-enabled')!.addEventListener('change', async (e) => {
      const enabled = (e.target as HTMLInputElement).checked
      status.enabled = enabled
      try {
        await mdrBridge.raw('shields.setEnabled', { enabled })
      } catch {
        // Fallback to settings.update
      }
      await syncSnapshotShields({ enabled })
      await loadStatus()
      draw()
    })

    host.querySelector<HTMLInputElement>('#sh-cosmetic')!.addEventListener('change', async (e) => {
      const cosmeticEnabled = (e.target as HTMLInputElement).checked
      status.cosmeticEnabled = cosmeticEnabled
      try {
        await mdrBridge.raw('shields.setCosmeticEnabled', { enabled: cosmeticEnabled })
      } catch {
        // Fallback
      }
      await syncSnapshotShields({ cosmeticEnabled })
    })

    host.querySelector<HTMLInputElement>('#sh-strip')!.addEventListener('change', async (e) => {
      setSettings(await mdrBridge.settings.update({ stripTrackingParams: (e.target as HTMLInputElement).checked }))
    })

    host.querySelector('#sh-allow-form')!.addEventListener('submit', async (e) => {
      e.preventDefault()
      const inp = host.querySelector<HTMLInputElement>('#sh-allow-input')!
      const clean = normalizeHost(inp.value)
      if (!clean) return
      inp.value = ''
      const nextPaused = Array.from(new Set([...status.pausedHosts, clean]))
      status.pausedHosts = nextPaused
      try {
        await mdrBridge.raw('shields.setHostPaused', { host: clean, paused: true })
      } catch {
        // Fallback
      }
      await syncSnapshotShields({ pausedHosts: nextPaused })
      await loadStatus()
      draw()
      showToast(`${L('已放行站点', 'Paused Shields on')} ${clean}`)
    })

    host.querySelector('#sh-paused-list')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-sh-unpause]')
      if (!btn) return
      const targetHost = btn.dataset.shUnpause!
      const nextPaused = status.pausedHosts.filter((h) => h !== targetHost)
      status.pausedHosts = nextPaused
      try {
        await mdrBridge.raw('shields.setHostPaused', { host: targetHost, paused: false })
      } catch {
        // Fallback
      }
      await syncSnapshotShields({ pausedHosts: nextPaused })
      await loadStatus()
      draw()
    })

    host.querySelector('#sh-save-rules')!.addEventListener('click', async () => {
      const rules = host.querySelector<HTMLTextAreaElement>('#sh-rules-text')!.value
      status.customRules = rules
      try {
        await mdrBridge.raw('shields.setCustomRules', { rules })
      } catch {
        // Fallback
      }
      await syncSnapshotShields({ customRules: rules })
      await loadStatus()
      draw()
      showToast(L('规则已应用', 'Rules applied'))
    })

    host.querySelector('#sh-refresh')!.addEventListener('click', async () => {
      await loadStatus()
      draw()
    })

    host.querySelector('#sh-clear')!.addEventListener('click', async () => {
      try {
        await mdrBridge.raw('shields.clearStats', {})
      } catch {
        // Ignore in dev mode
      }
      status.totalBlocked = 0
      status.recentBlocked = []
      draw()
      showToast(L('已清空护盾统计', 'Cleared Shields stats'))
    })
  }

  draw()
}

// ── D6: Sleeping Tabs & Memory Saver ────────────────────────────────────────

export async function renderPerformanceSection(ctx: SettingsCtx) {
  const { host, getSettings, setSettings, L } = ctx

  let policy: MdrMemorySaverConfig = {
    ...DEFAULT_MEMORY,
    ...(getSettings().memorySaver ?? {}),
  }
  let stats: MemoryStatsResponse = {
    totalMemoryMb: 0,
    sleepingCount: 0,
    activeCount: 0,
    tabs: [],
  }

  const refreshAll = async () => {
    try {
      const p = await mdrBridge.raw<Partial<MdrMemorySaverConfig> | null>('memory.getPolicy', {})
      if (p && typeof p === 'object') {
        policy = {
          enabled: typeof p.enabled === 'boolean' ? p.enabled : policy.enabled,
          idleTimeoutMinutes:
            typeof p.idleTimeoutMinutes === 'number' ? p.idleTimeoutMinutes : policy.idleTimeoutMinutes,
          allowlistHosts: Array.isArray(p.allowlistHosts) ? p.allowlistHosts : policy.allowlistHosts,
          excludePinnedTabs:
            typeof p.excludePinnedTabs === 'boolean' ? p.excludePinnedTabs : policy.excludePinnedTabs,
          excludeAudibleTabs:
            typeof p.excludeAudibleTabs === 'boolean' ? p.excludeAudibleTabs : policy.excludeAudibleTabs,
          fadeSleepingTabs:
            typeof p.fadeSleepingTabs === 'boolean' ? p.fadeSleepingTabs : policy.fadeSleepingTabs,
        }
      }
    } catch {
      // Dev fallback
    }
    try {
      const s = await mdrBridge.raw<Partial<MemoryStatsResponse> | null>('memory.getTabStats', {})
      if (s && typeof s === 'object') {
        stats = {
          totalMemoryMb: typeof s.totalMemoryMb === 'number' ? s.totalMemoryMb : 0,
          sleepingCount: typeof s.sleepingCount === 'number' ? s.sleepingCount : 0,
          activeCount: typeof s.activeCount === 'number' ? s.activeCount : 0,
          tabs: Array.isArray(s.tabs) ? s.tabs : [],
        }
      }
    } catch {
      const tabs = await mdrBridge.browser.tabs().catch(() => [])
      stats = {
        totalMemoryMb: 0,
        sleepingCount: 0,
        activeCount: tabs.length,
        tabs: tabs.map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          memoryMb: 0,
          sleeping: false,
          pinned: t.pinned,
          audible: t.audible,
          active: t.active,
        })),
      }
    }
  }

  await refreshAll()

  const persistPolicy = async (patch: Partial<MdrMemorySaverConfig>) => {
    policy = { ...policy, ...patch }
    try {
      await mdrBridge.raw('memory.setPolicy', { policy })
    } catch {
      // Fallback
    }
    const next = await mdrBridge.settings.update({ memorySaver: policy })
    setSettings(next)
  }

  const draw = () => {
    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('标签页休眠', 'Sleeping Tabs')}</h2>
          <input type="checkbox" class="mdr-switch" id="ms-enabled" ${policy.enabled ? 'checked' : ''} />
        </div>

        <div class="set-inline-summary mdr-num">
          ${L(`当前占用 ${stats.totalMemoryMb.toFixed(0)} MB · ${stats.activeCount} 活跃 · ${stats.sleepingCount} 休眠`, `${stats.totalMemoryMb.toFixed(0)} MB · ${stats.activeCount} active · ${stats.sleepingCount} sleeping`)}
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('空闲多久后休眠', 'Sleep After')}</span>
          <div class="mdr-segmented" id="ms-idle">
            ${[5, 15, 30, 60]
              .map(
                (m) =>
                  `<button type="button" data-min="${m}" class="${policy.idleTimeoutMinutes === m ? 'active' : ''}">${m}m</button>`,
              )
              .join('')}
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('不休眠固定标签页', 'Keep Pinned Tabs Active')}</span>
          <input type="checkbox" class="mdr-switch" id="ms-pinned" ${policy.excludePinnedTabs ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('不休眠播放音频的标签页', 'Keep Audible Tabs Active')}</span>
          <input type="checkbox" class="mdr-switch" id="ms-audible" ${policy.excludeAudibleTabs ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('淡化休眠标签图标', 'Fade Sleeping Tabs')}</span>
          <input type="checkbox" class="mdr-switch" id="ms-fade" ${policy.fadeSleepingTabs ? 'checked' : ''} />
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('永不休眠白名单', 'Never-Sleep Allowlist')}</h2>
          <form class="mdr-row" id="ms-allow-form" style="gap:6px">
            <input class="mdr-input" id="ms-allow-input" placeholder="localhost, docs.google.com" style="height:30px;width:200px" />
            <button type="submit" class="mdr-btn mdr-btn-text mdr-btn-sm">${L('添加', 'Add')}</button>
          </form>
        </div>

        <div class="set-row" style="flex-wrap:wrap;gap:6px;justify-content:flex-start" id="ms-allow-list">
          ${
            policy.allowlistHosts.length
              ? policy.allowlistHosts
                  .map(
                    (h) => `
                      <span class="set-chip-removable">
                        <span>${esc(h)}</span>
                        <button type="button" data-ms-rm="${esc(h)}" aria-label="${L('移除', 'Remove')}">×</button>
                      </span>
                    `,
                  )
                  .join('')
              : `<span class="set-row-sub">${L('暂无', 'None')}</span>`
          }
        </div>
      </section>

      <details class="set-details">
        <summary>${L('当前标签页内存', 'Open Tabs Memory')}</summary>
        <section class="set-card" style="padding-top:8px">
          <div class="set-card-head">
            <span class="set-row-sub"></span>
            <div class="mdr-row" style="gap:6px">
              <button type="button" class="mdr-icon-btn" id="ms-refresh" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${iconSvg('refresh', 16)}</button>
              <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" id="ms-sleep-now">${L('立即休眠闲置标签', 'Sleep Inactive')}</button>
            </div>
          </div>
          <div class="set-log-list" id="ms-tabs-list">
            ${
              stats.tabs.length
                ? stats.tabs
                    .map(
                      (t) => `
                        <div class="set-row" style="padding:9px 0">
                          <div style="min-width:0;flex:1">
                            <div class="set-row-label" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(t.url)}">
                              ${esc(t.title || t.url)}
                            </div>
                          </div>
                          <div class="mdr-row" style="gap:8px;flex:none">
                            <span class="mdr-num set-row-sub">${t.sleeping ? L('已休眠', 'Sleeping') : `${t.memoryMb.toFixed(1)} MB`}</span>
                            ${
                              !t.active
                                ? `<button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" data-ms-tab="${t.tabId ?? t.id ?? 0}" data-ms-sleeping="${t.sleeping ? '1' : '0'}">${
                                    t.sleeping ? L('唤醒', 'Wake') : L('休眠', 'Sleep')
                                  }</button>`
                                : `<span class="mdr-pill" style="height:20px;font-size:10.5px">${L('当前', 'Active')}</span>`
                            }
                          </div>
                        </div>
                      `,
                    )
                    .join('')
                : `<div class="set-row"><span class="set-row-sub">${L('暂无', 'None')}</span></div>`
            }
          </div>
        </section>
      </details>
    `

    host.querySelector<HTMLInputElement>('#ms-enabled')!.addEventListener('change', (e) => {
      void persistPolicy({ enabled: (e.target as HTMLInputElement).checked })
    })
    host.querySelector('#ms-idle')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-min]')
      if (!btn) return
      await persistPolicy({ idleTimeoutMinutes: Number(btn.dataset.min) })
      draw()
    })
    host.querySelector<HTMLInputElement>('#ms-pinned')!.addEventListener('change', (e) => {
      void persistPolicy({ excludePinnedTabs: (e.target as HTMLInputElement).checked })
    })
    host.querySelector<HTMLInputElement>('#ms-audible')!.addEventListener('change', (e) => {
      void persistPolicy({ excludeAudibleTabs: (e.target as HTMLInputElement).checked })
    })
    host.querySelector<HTMLInputElement>('#ms-fade')!.addEventListener('change', (e) => {
      void persistPolicy({ fadeSleepingTabs: (e.target as HTMLInputElement).checked })
    })

    host.querySelector('#ms-allow-form')!.addEventListener('submit', async (e) => {
      e.preventDefault()
      const inp = host.querySelector<HTMLInputElement>('#ms-allow-input')!
      const parts = inp.value
        .split(/[\s,]+/)
        .map(normalizeHost)
        .filter(Boolean)
      if (!parts.length) return
      inp.value = ''
      await persistPolicy({ allowlistHosts: Array.from(new Set([...policy.allowlistHosts, ...parts])) })
      draw()
    })

    host.querySelector('#ms-allow-list')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-ms-rm]')
      if (!btn) return
      const target = btn.dataset.msRm!
      await persistPolicy({ allowlistHosts: policy.allowlistHosts.filter((h) => h !== target) })
      draw()
    })

    host.querySelector('#ms-refresh')!.addEventListener('click', async () => {
      await refreshAll()
      draw()
    })

    host.querySelector('#ms-sleep-now')!.addEventListener('click', async () => {
      try {
        const res = await mdrBridge.raw<{ sleptCount?: number } | null>('memory.sleepInactiveNow', {})
        const count = res?.sleptCount ?? 0
        showToast(L(`已休眠 ${count} 个闲置标签页`, `Put ${count} inactive tab(s) to sleep`))
      } catch {
        showToast(L('已触发闲置标签休眠', 'Triggered inactive tab sleep'))
      }
      await refreshAll()
      draw()
    })

    host.querySelector('#ms-tabs-list')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-ms-tab]')
      if (!btn) return
      const tabId = Number(btn.dataset.msTab)
      const sleeping = btn.dataset.msSleeping === '1'
      try {
        await mdrBridge.raw(sleeping ? 'memory.wakeTab' : 'memory.sleepTab', { tabId })
      } catch {
        // Ignore in dev mode
      }
      await refreshAll()
      draw()
    })
  }

  draw()
}

// ── D7: Decentralized BYOS Sync & Mobile QR Handoff Quick Card ──────────────

export async function renderSyncLaunchSection(ctx: SettingsCtx) {
  const { host, L } = ctx

  let syncSummary: {
    provider?: string
    configured?: boolean
    lastSyncAt?: number
    lastStatus?: string
    vaultPath?: string
  } = {}

  try {
    const res = await mdrBridge.raw<Record<string, unknown> | null>('sync.getStatus', {})
    if (res && typeof res === 'object') {
      const pType = typeof res.providerType === 'string' ? res.providerType : typeof res.provider === 'string' ? res.provider : undefined
      syncSummary = {
        provider: pType && pType !== 'none' ? pType : undefined,
        configured: Boolean(pType && pType !== 'none'),
        lastSyncAt: typeof res.lastSyncAt === 'number' ? res.lastSyncAt : undefined,
        lastStatus: typeof res.lastSyncStatus === 'string' ? res.lastSyncStatus : typeof res.lastStatus === 'string' ? res.lastStatus : undefined,
        vaultPath: typeof res.markdownVaultPath === 'string' ? res.markdownVaultPath : typeof res.vaultPath === 'string' ? res.vaultPath : undefined,
      }
    }
  } catch {
    // Graceful fallback before sync backend is configured
  }

  const lastSyncStr =
    syncSummary.lastSyncAt && syncSummary.lastSyncAt > 0
      ? new Date(syncSummary.lastSyncAt).toLocaleString()
      : L('尚未同步', 'Never synced')

  host.innerHTML = `
    <section class="set-card">
      <div class="set-card-head">
        <h2>${L('同步与接力', 'Sync & Handoff')}</h2>
      </div>

      <div class="set-row">
        <div>
          <div class="set-row-label">${L('多端同步', 'Multi-Device Sync')}</div>
          <div class="set-row-sub">${esc(syncSummary.provider || L('未配置', 'Not configured'))}${syncSummary.lastSyncAt ? ` · ${esc(lastSyncStr)}` : ''}</div>
        </div>
        <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" id="sync-open-page">
          ${iconSvg('sync', 15)} ${L('打开同步', 'Open Sync')}
        </button>
      </div>

      <div class="set-row">
        <span class="set-row-label">${L('手机扫码接力', 'Mobile QR Handoff')}</span>
        <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="sync-open-qr">
          ${iconSvg('qrCode', 15)} ${L('扫码接力', 'QR Handoff')}
        </button>
      </div>
    </section>
  `

  host.querySelector('#sync-open-page')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl('mdr://sync')
  })
  host.querySelector('#sync-open-qr')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl('mdr://sync/#mobile')
  })
}
