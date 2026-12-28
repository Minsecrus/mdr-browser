import './hub.css'
import { openMatrix, shareToMatrix } from '@shared/matrix-actions'
import {
  HUB_MORE_ID,
  HUB_PAGES,
  HUB_TILES,
  MDR_SHADER_IDS,
  bootMdrPage,
  iconSvg,
  mdrBridge,
  mdrLogoSvg,
  normalizeHubLayout,
  type HubTile,
  type IconName,
  type MdrShaderPreset,
} from '@shared/index'

type Locale = 'zh' | 'en'

interface HubState {
  locale: Locale
  shader: MdrShaderPreset
  shaderIntensity: number
  dilation: number
  godMode: boolean
  hud: boolean
  activeTabId: number
  activeHost: string
  compactMode: boolean
  verticalTabs: boolean
  audioGain: number
  voiceBoost: boolean
  inspect: {
    redline: boolean
    a11y: boolean
    tabOrder: boolean
  }
}

interface HubVariantItem {
  id: string
  zh: string
  en: string
  /** Optional short numeral/text rendered inside the 44px circle instead of an icon. */
  glyph?: string
  icon?: IconName
  tooltipZh?: string
  tooltipEn?: string
  isActive?: (s: HubState) => boolean
  /** Opens its own variants in the same drawer. */
  nested?: boolean
  run: () => void | Promise<void>
}

/** What a tile of the shared HUB_TILES does. The layout decides where it is. */
interface HubBehavior {
  drawerTitleZh?: string
  drawerTitleEn?: string
  drawerMeta?: (s: HubState, L: (zh: string, en: string) => string) => string
  /** False hides the tile for now. */
  available?: boolean
  tooltipZh?: string
  tooltipEn?: string
  isActive?: (s: HubState) => boolean
  badge?: (s: HubState) => string | null
  variants?: HubVariantItem[]
  run?: () => void | Promise<void>
}

interface HubActionItem extends HubBehavior, HubTile {}

const COLUMNS = 4

function presetFromId(presetId: number): MdrShaderPreset {
  for (const [key, id] of Object.entries(MDR_SHADER_IDS) as [MdrShaderPreset, number][]) {
    if (id === presetId) return key
  }
  return 'none'
}

/** Single-dispatch page action helper matching sidepanel/helpers.ts (never double-toggles). */
async function dispatchPageAction<T = unknown>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T | null> {
  try {
    const res = await mdrBridge.raw<T | null>('page.executeAction', {
      action,
      payload,
      payloadJson: JSON.stringify(payload),
    })
    return res ?? null
  } catch {
    await mdrBridge.browser.runCommand('page.dispatch', { action, payload })
    return null
  }
}

function closeHub(delayMs = 0) {
  if (delayMs > 0) {
    window.setTimeout(() => window.close(), delayMs)
  } else {
    window.close()
  }
}

function formatRate(rate: number): string {
  const rounded = Number(rate.toFixed(2))
  return `${rounded}×`
}

// ── Public Mount Function ───────────────────────────────────────────────────

export async function mountMdrHub(container: HTMLElement): Promise<void> {
  // Tag document immediately before async boot so hub styling applies with zero scrim flash
  document.documentElement.dataset.mdrMode = 'hub'

  const settings = await bootMdrPage('overlay')

  const state: HubState = {
    locale: settings.locale,
    shader: 'none',
    shaderIntensity: 1.0,
    dilation: 1.0,
    godMode: false,
    hud: false,
    activeTabId: 0,
    activeHost: '',
    compactMode: settings.shell?.compactMode ?? false,
    verticalTabs: settings.shell?.verticalTabs ?? true,
    audioGain: 1.0,
    voiceBoost: false,
    inspect: {
      redline: false,
      a11y: false,
      tabOrder: false,
    },
  }

  const L = (zh: string, en: string) => (state.locale === 'zh' ? zh : en)
  document.title = L('MDR 功能中心', 'MDR Hub')

  // Load persisted live kernel states in parallel (graceful fallback if unavailable)
  const [shaderPref, shaderIntPref, dilationPref, hudPref, godPref, voicePref, tabs] = await Promise.all([
    mdrBridge.db.preferences.get<MdrShaderPreset>('mdr.kernel.shader', 'none').catch(() => 'none' as MdrShaderPreset),
    mdrBridge.db.preferences.get<number>('mdr.kernel.shaderIntensity', 1.0).catch(() => 1.0),
    mdrBridge.db.preferences.get<number>('mdr.kernel.dilation', 1.0).catch(() => 1.0),
    mdrBridge.db.preferences.get<boolean>('mdr.kernel.hud', false).catch(() => false),
    mdrBridge.db.preferences.get<boolean>('mdr.kernel.godMode', false).catch(() => false),
    mdrBridge.db.preferences.get<boolean>('mdr.kernel.voiceBoost', false).catch(() => false),
    mdrBridge.browser.tabs().catch(() => []),
  ])

  const activeTab = tabs.find((t) => t.active) ?? tabs[0]
  state.shader = shaderPref in MDR_SHADER_IDS ? shaderPref : 'none'
  state.shaderIntensity = typeof shaderIntPref === 'number' ? shaderIntPref : 1.0
  state.dilation = typeof dilationPref === 'number' ? dilationPref : 1.0
  state.hud = Boolean(hudPref)
  state.godMode = Boolean(godPref)
  state.voiceBoost = Boolean(voicePref)
  state.activeTabId = activeTab?.id ?? 0
  state.audioGain = typeof activeTab?.volume === 'number' ? activeTab.volume : 1.0
  if (activeTab?.url) {
    try {
      const parsedUrl = new URL(activeTab.url)
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        state.activeHost = parsedUrl.hostname.toLowerCase()
      }
    } catch {
      // Ignore non-HTTP URLs
    }
  }

  // Helper setters
  const applyShader = (preset: MdrShaderPreset) => {
    state.shader = preset
    void mdrBridge.db.preferences.set('mdr.kernel.shader', preset)
    void mdrBridge.browser.setShader(preset, state.shaderIntensity)
    syncVisualState()
  }

  const applyDilation = (rate: number) => {
    state.dilation = rate
    void mdrBridge.db.preferences.set('mdr.kernel.dilation', rate)
    void mdrBridge.browser.setDilation(rate)
    syncVisualState()
  }

  const applyAudio = (gain: number, voiceBoost: boolean) => {
    state.audioGain = gain
    state.voiceBoost = voiceBoost
    void mdrBridge.db.preferences.set('mdr.kernel.voiceBoost', voiceBoost)
    void mdrBridge.browser.setAudio({
      tabId: state.activeTabId,
      volume: gain,
      voiceBoost,
      denoise: false,
    })
    syncVisualState()
  }

  const runCapture = (mode: 'area' | 'visible' | 'full' | 'allTabs' | 'recordArea' | 'timelapseArea' | 'openRecord') => {
    void mdrBridge.browser.capture(mode, 'png')
    // Flush IPC cleanly; C++ MdrHubBubble also closes & delays capture by 160ms
    closeHub(35)
  }

  const runOpenUrl = async (url: string, opts?: { split?: boolean }) => {
    try {
      await mdrBridge.browser.openUrl(url, opts)
    } finally {
      closeHub()
    }
  }

  const runCommandAndClose = async (commandId: string, args?: Record<string, unknown>) => {
    try {
      await mdrBridge.browser.runCommand(commandId, args)
    } finally {
      closeHub()
    }
  }

  const shaderLabel = (preset: MdrShaderPreset): string => {
    const map: Record<string, [string, string]> = {
      none: ['关闭', 'Off'],
      eink: ['墨水屏', 'E-Ink'],
      'warm-paper': ['暖纸', 'Paper'],
      crt: ['CRT', 'CRT'],
      frosted: ['磨砂', 'Frosted'],
      'daltonize-protan': ['色觉辅助', 'Color Aid'],
    }
    const pair = map[preset]
    return pair ? L(pair[0], pair[1]) : preset
  }

  // ── What Each Tile Does ───────────────────────────────────────────────────

  const BEHAVIORS: Record<string, HubBehavior> = {
    capture: {
      drawerTitleZh: '截图与录屏',
      drawerTitleEn: 'Capture & Record',
      variants: [
        {
          id: 'area',
          zh: '区域/手绘',
          en: 'Area',
          icon: 'crop',
          tooltipZh: '框选或手绘截图',
          tooltipEn: 'Area or freehand screenshot',
          run: () => runCapture('area'),
        },
        {
          id: 'visible',
          zh: '可见区',
          en: 'Visible',
          icon: 'camera',
          tooltipZh: '截取当前画面',
          tooltipEn: 'Capture visible area',
          run: () => runCapture('visible'),
        },
        {
          id: 'full',
          zh: '整页长图',
          en: 'Full Page',
          icon: 'screenshotFull',
          tooltipZh: '截取整个网页长图',
          tooltipEn: 'Capture full page',
          run: () => runCapture('full'),
        },
        {
          id: 'record',
          zh: '录屏',
          en: 'Record',
          icon: 'videocam',
          tooltipZh: '打开录屏面板',
          tooltipEn: 'Open screen recorder',
          run: () => runCapture('openRecord'),
        },
        {
          id: 'recordArea',
          zh: '区域录屏',
          en: 'Area Rec',
          icon: 'crop',
          tooltipZh: '选择区域录屏',
          tooltipEn: 'Record selected area',
          run: () => runCapture('recordArea'),
        },
        {
          id: 'timelapse',
          zh: '延时录屏',
          en: 'Timelapse',
          icon: 'speed',
          tooltipZh: '定时抽帧倍速录屏',
          tooltipEn: 'Timelapse screen recorder',
          run: () => runCapture('timelapseArea'),
        },
        {
          id: 'batch',
          zh: '批量标签',
          en: 'Batch',
          icon: 'layers',
          tooltipZh: '截取所有标签页',
          tooltipEn: 'Capture all open tabs',
          run: () => runCapture('allTabs'),
        },
      ],
    },
    split: {
      drawerTitleZh: '分屏与同步',
      drawerTitleEn: 'Split View',
      drawerMeta: (_s, t) => t('双窗联动', 'Dual Pane'),
      variants: [
        {
          id: 'side',
          zh: '左右分屏',
          en: 'Split',
          icon: 'splitView',
          tooltipZh: '左右分屏',
          tooltipEn: 'Toggle split view',
          run: () => runCommandAndClose('toggle.splitView'),
        },
        {
          id: 'sync',
          zh: '同步滚动',
          en: 'Sync',
          icon: 'sync',
          tooltipZh: '桌面与手机双屏同步滚动',
          tooltipEn: 'Desktop & mobile scroll sync',
          run: () => runCommandAndClose('toggle.multiViewport'),
        },
        {
          id: 'newTab',
          zh: '新标签页',
          en: 'New Tab',
          icon: 'plus',
          tooltipZh: '在右侧分屏打开主页',
          tooltipEn: 'Open home in right split pane',
          run: () => runOpenUrl('mdr://home', { split: true }),
        },
        {
          id: 'compact',
          zh: '紧凑模式',
          en: 'Compact',
          icon: 'fitScreen',
          tooltipZh: '自动隐藏工具栏',
          tooltipEn: 'Auto-hide toolbars',
          isActive: (s) => s.compactMode,
          run: async () => {
            state.compactMode = !state.compactMode
            try {
              await mdrBridge.raw('shell.toggleCompactMode', { enabled: state.compactMode })
            } catch {
              await mdrBridge.browser.runCommand('toggle.compactMode', { enabled: state.compactMode })
            }
            syncVisualState()
          },
        },
        {
          id: 'vtabs',
          zh: '垂直标签',
          en: 'Vertical',
          icon: 'sidebarLeft',
          tooltipZh: '切换垂直标签栏',
          tooltipEn: 'Toggle vertical tabs',
          isActive: (s) => s.verticalTabs,
          run: async () => {
            state.verticalTabs = !state.verticalTabs
            try {
              await mdrBridge.raw('shell.toggleVerticalTabs', { enabled: state.verticalTabs })
            } catch {
              await mdrBridge.browser.runCommand('toggle.verticalTabs', { enabled: state.verticalTabs })
            }
            syncVisualState()
          },
        },
      ],
    },
    shader: {
      drawerTitleZh: '画面滤镜',
      drawerTitleEn: 'Display Filters',
      drawerMeta: (s) => shaderLabel(s.shader),
      isActive: (s) => s.shader !== 'none',
      variants: [
        {
          id: 'none',
          zh: '关闭',
          en: 'Off',
          icon: 'block',
          tooltipZh: '关闭滤镜',
          tooltipEn: 'Disable filter',
          isActive: (s) => s.shader === 'none',
          run: () => applyShader('none'),
        },
        {
          id: 'eink',
          zh: '墨水屏',
          en: 'E-Ink',
          icon: 'paper',
          tooltipZh: '墨水屏滤镜',
          tooltipEn: 'E-Ink filter',
          isActive: (s) => s.shader === 'eink',
          run: () => applyShader('eink'),
        },
        {
          id: 'warm-paper',
          zh: '暖纸',
          en: 'Paper',
          icon: 'sun',
          tooltipZh: '暖纸护眼',
          tooltipEn: 'Warm paper',
          isActive: (s) => s.shader === 'warm-paper',
          run: () => applyShader('warm-paper'),
        },
        {
          id: 'crt',
          zh: 'CRT',
          en: 'CRT',
          icon: 'monitor',
          tooltipZh: '复古扫描线',
          tooltipEn: 'Retro scanlines',
          isActive: (s) => s.shader === 'crt',
          run: () => applyShader('crt'),
        },
        {
          id: 'frosted',
          zh: '磨砂',
          en: 'Glass',
          icon: 'blurOn',
          tooltipZh: '磨砂玻璃',
          tooltipEn: 'Frosted glass',
          isActive: (s) => s.shader === 'frosted',
          run: () => applyShader('frosted'),
        },
        {
          id: 'daltonize-protan',
          zh: '色觉辅助',
          en: 'Color',
          icon: 'eye',
          tooltipZh: '色觉辅助增强',
          tooltipEn: 'Color vision aid',
          isActive: (s) => s.shader === 'daltonize-protan',
          run: () => applyShader('daltonize-protan'),
        },
      ],
    },
    dilation: {
      drawerTitleZh: '时间流速',
      drawerTitleEn: 'Time Dilation',
      drawerMeta: (s) => formatRate(s.dilation),
      isActive: (s) => Math.abs(s.dilation - 1) > 0.01,
      badge: (s) => (Math.abs(s.dilation - 1) > 0.01 ? formatRate(s.dilation) : null),
      variants: [
        {
          id: '0.5',
          zh: '慢放',
          en: 'Slow',
          glyph: '0.5×',
          isActive: (s) => Math.abs(s.dilation - 0.5) < 0.02,
          run: () => applyDilation(0.5),
        },
        {
          id: '1',
          zh: '原速',
          en: '1×',
          glyph: '1×',
          isActive: (s) => Math.abs(s.dilation - 1) < 0.02,
          run: () => applyDilation(1),
        },
        {
          id: '1.5',
          zh: '加速',
          en: 'Fast',
          glyph: '1.5×',
          isActive: (s) => Math.abs(s.dilation - 1.5) < 0.02,
          run: () => applyDilation(1.5),
        },
        {
          id: '2',
          zh: '倍速',
          en: '2×',
          glyph: '2×',
          isActive: (s) => Math.abs(s.dilation - 2) < 0.02,
          run: () => applyDilation(2),
        },
        {
          id: '4',
          zh: '极速',
          en: 'Max',
          glyph: '4×',
          isActive: (s) => Math.abs(s.dilation - 4) < 0.02,
          run: () => applyDilation(4),
        },
      ],
    },
    godMode: {
      isActive: (s) => s.godMode,
      run: () => {
        state.godMode = !state.godMode
        void mdrBridge.db.preferences.set('mdr.kernel.godMode', state.godMode)
        void mdrBridge.browser.toggleGodMode(state.godMode)
        void dispatchPageAction('godMode', { enabled: state.godMode, spoofVisibility: true })
        syncVisualState()
      },
    },
    hud: {
      isActive: (s) => s.hud,
      run: () => {
        state.hud = !state.hud
        void mdrBridge.db.preferences.set('mdr.kernel.hud', state.hud)
        void mdrBridge.browser.setHud(state.hud)
        syncVisualState()
      },
    },
    audio: {
      drawerTitleZh: '音量增强',
      drawerTitleEn: 'Tab Audio',
      drawerMeta: (s, t) =>
        `${Math.round(s.audioGain * 100)}%${s.voiceBoost ? ` · ${t('人声', 'Voice')}` : ''}`,
      isActive: (s) => s.audioGain > 1.05 || s.voiceBoost,
      badge: (s) =>
        s.audioGain > 1.05
          ? `${Math.round(s.audioGain)}×`
          : s.voiceBoost
            ? L('声', 'V')
            : null,
      variants: [
        {
          id: '100',
          zh: '原声',
          en: 'Normal',
          glyph: '100%',
          isActive: (s) => Math.abs(s.audioGain - 1) < 0.08,
          run: () => applyAudio(1.0, state.voiceBoost),
        },
        {
          id: '200',
          zh: '增幅',
          en: 'Boost',
          glyph: '200%',
          isActive: (s) => Math.abs(s.audioGain - 2) < 0.08,
          run: () => applyAudio(2.0, state.voiceBoost),
        },
        {
          id: '400',
          zh: '澎湃',
          en: 'Max',
          glyph: '400%',
          isActive: (s) => Math.abs(s.audioGain - 4) < 0.08,
          run: () => applyAudio(4.0, state.voiceBoost),
        },
        {
          id: 'voice',
          zh: '人声增强',
          en: 'Voice',
          icon: 'graphicEq',
          tooltipZh: '切换清晰人声增强滤波',
          tooltipEn: 'Toggle vocal clarity boost',
          isActive: (s) => s.voiceBoost,
          run: () => applyAudio(state.audioGain, !state.voiceBoost),
        },
      ],
    },
    inspect: {
      drawerTitleZh: '页面检查',
      drawerTitleEn: 'Page Inspector',
      drawerMeta: (s, t) => {
        const activeCount = Number(s.inspect.redline) + Number(s.inspect.a11y) + Number(s.inspect.tabOrder)
        return activeCount > 0 ? `${activeCount} ${t('项已开启', 'active')}` : ''
      },
      isActive: (s) => s.inspect.redline || s.inspect.a11y || s.inspect.tabOrder,
      variants: [
        {
          id: 'ruler',
          zh: '间距标尺',
          en: 'Ruler',
          icon: 'ruler',
          tooltipZh: '测量元素间距',
          tooltipEn: 'Measure spacing',
          isActive: (s) => s.inspect.redline,
          run: () => {
            state.inspect.redline = !state.inspect.redline
            void dispatchPageAction('redline', { toggle: true })
            syncVisualState()
          },
        },
        {
          id: 'a11y',
          zh: '对比度',
          en: 'Contrast',
          icon: 'accessibility',
          tooltipZh: '检查文字对比度与可访问性',
          tooltipEn: 'Check contrast & accessibility',
          isActive: (s) => s.inspect.a11y,
          run: () => {
            state.inspect.a11y = !state.inspect.a11y
            void dispatchPageAction('a11yAudit', { toggle: true })
            syncVisualState()
          },
        },
        {
          id: 'focusOrder',
          zh: '焦点顺序',
          en: 'Focus',
          icon: 'tabOrder',
          tooltipZh: '查看键盘焦点顺序',
          tooltipEn: 'Show keyboard focus order',
          isActive: (s) => s.inspect.tabOrder,
          run: () => {
            state.inspect.tabOrder = !state.inspect.tabOrder
            void dispatchPageAction('tabOrder', { toggle: true })
            syncVisualState()
          },
        },
        {
          id: 'eyedropper',
          zh: '取色器',
          en: 'Picker',
          icon: 'colorize',
          tooltipZh: '吸取屏幕颜色',
          tooltipEn: 'Pick color from screen',
          run: () => {
            void dispatchPageAction('eyeDropper', {})
            closeHub(30)
          },
        },
      ],
    },

    qrHandoff: {
      tooltipZh: '手机扫码打开当前网页',
      tooltipEn: 'Scan QR to open on phone',
      run: () => runOpenUrl('mdr://sync/#mobile'),
    },
    shareToMatrix: {
      available: Boolean(state.activeHost),
      tooltipZh: '将当前网页带入 Matrix，选择会话后确认发送',
      tooltipEn: 'Draft a Matrix message with the current page',
      run: async () => {
        if (await shareToMatrix()) closeHub()
      },
    },
    matrix: {
      run: async () => {
        if (await openMatrix()) closeHub()
      },
    },
    sidepanel: {
      run: async () => {
        try {
          await mdrBridge.browser.runCommand('open.sidepanel')
        } catch {
          await mdrBridge.raw('browser.openSideSheet', {})
        } finally {
          closeHub()
        }
      },
    },
  }
  for (const id of HUB_PAGES) BEHAVIORS[id] = { run: () => runOpenUrl(`mdr://${id}`) }

  // ── Arranged by the User in mdr://settings/#hub ───────────────────────────

  const layout = normalizeHubLayout(settings.hubLayout)
  const actionById = new Map<string, HubActionItem>()
  for (const [id, tile] of HUB_TILES) {
    const behavior = BEHAVIORS[id]
    if (behavior && behavior.available !== false) actionById.set(id, { ...tile, ...behavior })
  }
  const pick = (ids: string[]) => ids.map((id) => actionById.get(id)).filter((a) => a !== undefined)

  const moreActions = pick(layout.more)
  if (moreActions.length > 0) {
    actionById.set(HUB_MORE_ID, {
      ...HUB_TILES.get(HUB_MORE_ID)!,
      isActive: (s) => moreActions.some((a) => a.isActive?.(s)),
      variants: moreActions.map((a) => ({
        id: a.id,
        zh: a.zh,
        en: a.en,
        icon: a.icon,
        tooltipZh: a.tooltipZh,
        tooltipEn: a.tooltipEn,
        isActive: a.isActive,
        nested: Boolean(a.variants),
        run: () => (a.variants ? openNested(a) : a.run?.()),
      })),
    })
  }
  const ACTIONS = pick(layout.panel)
  const rows = Array.from({ length: Math.ceil(ACTIONS.length / COLUMNS) }, (_, row) =>
    ACTIONS.slice(row * COLUMNS, (row + 1) * COLUMNS),
  )
  const rowOf = (id: string) => Math.floor(ACTIONS.findIndex((a) => a.id === id) / COLUMNS)
  const columnOf = (id: string) => ACTIONS.findIndex((a) => a.id === id) % COLUMNS

  // ── Mount Static Skeleton Once ────────────────────────────────────────────

  container.className = 'hub-shell'
  container.innerHTML = `
    <header class="hub-topbar">
      <div class="hub-brand">
        <span class="hub-mark">${mdrLogoSvg(18, 'mono')}</span>
        <span class="hub-wordmark">MDR</span>
        <span class="hub-live-dot" id="hub-live-dot" aria-hidden="true"></span>
      </div>
      <div class="hub-topbar-actions">
        <button
          type="button"
          class="hub-top-btn"
          id="hub-btn-sync"
          title="${L('同步与手机接力', 'Sync & Handoff')}"
          aria-label="${L('同步与手机接力', 'Sync & Handoff')}"
        >${iconSvg('sync', 15)}</button>
        <button
          type="button"
          class="hub-top-btn"
          id="hub-btn-palette"
          title="${L('命令面板', 'Command Palette')}"
          aria-label="${L('命令面板', 'Command Palette')}"
        >${iconSvg('command', 15)}</button>
        <button
          type="button"
          class="hub-top-btn"
          id="hub-btn-settings"
          title="${L('设置', 'Settings')}"
          aria-label="${L('设置', 'Settings')}"
        >${iconSvg('settings', 15)}</button>
      </div>
    </header>
    <main class="hub-grid" id="hub-grid" role="region" aria-label="${L('MDR 快捷功能', 'MDR Quick Actions')}">
      ${rows
        .map((rowActions, rowIdx) => {
          return `
            <section class="hub-row-group" data-row="${rowIdx}">
              <div class="hub-row">
                ${rowActions
                  .map(
                    (a) => `
                      <div class="hub-cell" data-action-id="${a.id}">
                        <div class="hub-circle-wrap">
                          <button
                            type="button"
                            class="hub-circle"
                            data-trigger="${a.id}"
                            aria-label="${L(a.zh, a.en)}"
                            ${a.variants ? 'aria-expanded="false"' : 'aria-pressed="false"'}
                          >${iconSvg(a.icon, 24)}</button>
                          <span class="hub-value-badge" data-badge="${a.id}" aria-hidden="true"></span>
                          ${
                            a.variants
                              ? `<span class="hub-chevron-badge" aria-hidden="true">${iconSvg('chevronDown', 11)}</span>`
                              : ''
                          }
                        </div>
                        <span class="hub-label" data-label="${a.id}">${L(a.zh, a.en)}</span>
                      </div>
                    `,
                  )
                  .join('')}
              </div>
              <div class="hub-drawer" data-drawer-row="${rowIdx}" aria-hidden="true">
                <div class="hub-drawer-clip">
                  <div class="hub-drawer-stage">
                    <div class="hub-drawer-notch" aria-hidden="true">
                      <svg viewBox="0 0 16 7" preserveAspectRatio="none">
                        <path class="hub-drawer-notch-fill" d="M1 7 L8 1 L15 7 Z"/>
                        <path class="hub-drawer-notch-stroke" d="M1 7 L8 1 L15 7"/>
                      </svg>
                    </div>
                    <div class="hub-drawer-surface">
                      <div class="hub-drawer-head">
                        <button type="button" class="hub-drawer-back" data-drawer-back hidden>${iconSvg('arrowBack', 14)}</button>
                        <span class="hub-drawer-title" data-drawer-title="${rowIdx}"></span>
                        <span class="hub-drawer-meta" data-drawer-meta="${rowIdx}"></span>
                        <button type="button" class="hub-drawer-arrange" data-drawer-arrange hidden></button>
                      </div>
                      <div class="hub-variants" data-drawer-variants="${rowIdx}"></div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          `
        })
        .join('')}
    </main>
  `

  const gridEl = container.querySelector<HTMLElement>('#hub-grid')!
  const liveDotEl = container.querySelector<HTMLElement>('#hub-live-dot')!
  const btnSync = container.querySelector<HTMLButtonElement>('#hub-btn-sync')!
  const btnPalette = container.querySelector<HTMLButtonElement>('#hub-btn-palette')!
  const btnSettings = container.querySelector<HTMLButtonElement>('#hub-btn-settings')!

  const drawers = new Map<number, HTMLElement>()
  const drawerTitles = new Map<number, HTMLElement>()
  const drawerMetas = new Map<number, HTMLElement>()
  const drawerVariants = new Map<number, HTMLElement>()

  for (const rowIdx of rows.keys()) {
    drawers.set(rowIdx, container.querySelector<HTMLElement>(`[data-drawer-row="${rowIdx}"]`)!)
    drawerTitles.set(rowIdx, container.querySelector<HTMLElement>(`[data-drawer-title="${rowIdx}"]`)!)
    drawerMetas.set(rowIdx, container.querySelector<HTMLElement>(`[data-drawer-meta="${rowIdx}"]`)!)
    drawerVariants.set(rowIdx, container.querySelector<HTMLElement>(`[data-drawer-variants="${rowIdx}"]`)!)
  }

  let expandedId: string | null = null
  let expandedRow: number | null = null
  // A tile inside "More tools" whose variants replace the drawer's content.
  let nestedId: string | null = null
  const drawerAction = () => actionById.get(nestedId ?? expandedId ?? '')

  // ── Variant Drawer Content Rendering (Only on Open / Action Switch) ───────

  const renderDrawerVariants = (animateSwap: boolean) => {
    const action = drawerAction()
    const variants = action?.variants
    if (!variants || expandedId === null || expandedRow === null) return
    const rowIdx = expandedRow
    const drawer = drawers.get(rowIdx)!
    const titleEl = drawerTitles.get(rowIdx)!
    const metaEl = drawerMetas.get(rowIdx)!
    const listEl = drawerVariants.get(rowIdx)!

    drawer.style.setProperty('--col', String(columnOf(expandedId)))
    const backEl = drawer.querySelector<HTMLButtonElement>('[data-drawer-back]')!
    backEl.hidden = nestedId === null
    backEl.title = L('返回更多工具', 'Back to tools')
    backEl.setAttribute('aria-label', backEl.title)
    const arrangeEl = drawer.querySelector<HTMLButtonElement>('[data-drawer-arrange]')!
    arrangeEl.hidden = action.id !== HUB_MORE_ID
    arrangeEl.textContent = L('编排', 'Arrange')
    titleEl.textContent = L(action.drawerTitleZh ?? action.zh, action.drawerTitleEn ?? action.en)
    metaEl.textContent = action.drawerMeta ? action.drawerMeta(state, L) : ''

    // "More tools" can hold any number, so it keeps the panel's columns.
    listEl.dataset.count = action.id === HUB_MORE_ID ? String(COLUMNS) : String(variants.length)
    listEl.dataset.parentId = action.id

    if (animateSwap) {
      listEl.classList.add('is-entering')
    }

    listEl.innerHTML = variants
      .map((v, i) => {
        const active = v.isActive ? v.isActive(state) : false
        const label = L(v.zh, v.en)
        const tip = L(v.tooltipZh ?? v.zh, v.tooltipEn ?? v.en)
        const inner = v.glyph
          ? `<span>${v.glyph}</span>`
          : iconSvg(v.icon ?? 'sparkles', 20)
        return `
          <div class="hub-var-item ${active ? 'is-active' : ''}" data-var-id="${v.id}" style="--i:${i}">
            <button
              type="button"
              class="hub-var-circle"
              data-variant-parent="${action.id}"
              data-variant-id="${v.id}"
              title="${tip}"
              aria-label="${label}"
              ${v.isActive ? `aria-pressed="${active ? 'true' : 'false'}"` : ''}
            >${inner}${v.nested ? `<span class="hub-chevron-badge" aria-hidden="true">${iconSvg('chevronRight', 11)}</span>` : ''}</button>
            <span class="hub-var-label">${label}</span>
          </div>
        `
      })
      .join('')

    if (animateSwap) {
      // Force single reflow so stagger entrance runs cleanly on same-row morph
      void listEl.offsetHeight
      listEl.classList.remove('is-entering')
    }
  }

  // ── In-Place State Synchronization (Never Wipes Open Drawer DOM!) ─────────

  const syncVisualState = () => {
    // 1. Top bar active dot
    const activeNotes: string[] = []
    if (state.godMode) activeNotes.push(L('解除限制', 'Unlock'))
    if (state.hud) activeNotes.push(L('性能浮窗', 'Stats'))
    if (state.shader !== 'none') activeNotes.push(shaderLabel(state.shader))
    if (Math.abs(state.dilation - 1) > 0.01) activeNotes.push(formatRate(state.dilation))
    if (state.audioGain > 1.05 || state.voiceBoost) activeNotes.push(L('音量增强', 'Audio'))
    liveDotEl.classList.toggle('is-active', activeNotes.length > 0)
    liveDotEl.title = activeNotes.length > 0 ? activeNotes.join(' · ') : ''

    // 2. Grid expanded class (recedes unselected siblings)
    gridEl.classList.toggle('has-expanded', expandedId !== null)

    // 3. Parent cells: active fill, expanded state, aria, badges, localized labels
    for (const action of ACTIONS) {
      const cell = gridEl.querySelector<HTMLElement>(`.hub-cell[data-action-id="${action.id}"]`)
      if (!cell) continue
      const btn = cell.querySelector<HTMLButtonElement>('.hub-circle')!
      const badgeEl = cell.querySelector<HTMLElement>(`[data-badge="${action.id}"]`)!
      const labelEl = cell.querySelector<HTMLElement>(`[data-label="${action.id}"]`)!

      const isExpanded = expandedId === action.id
      const isActive = action.isActive ? action.isActive(state) : false

      cell.classList.toggle('is-expanded', isExpanded)
      cell.classList.toggle('is-active', isActive)

      if (action.variants) {
        btn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false')
      } else {
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false')
      }

      const labelText = L(action.zh, action.en)
      labelEl.textContent = labelText
      btn.setAttribute('aria-label', labelText)

      const badgeText = action.badge ? action.badge(state) : null
      badgeEl.textContent = badgeText ?? ''
      badgeEl.classList.toggle('is-visible', Boolean(badgeText))
    }

    // 4. Open drawer's variant active states & live meta text (in place!)
    if (expandedId !== null && expandedRow !== null) {
      const action = drawerAction()
      if (action?.variants) {
        const titleEl = drawerTitles.get(expandedRow)!
        const metaEl = drawerMetas.get(expandedRow)!
        const listEl = drawerVariants.get(expandedRow)!
        titleEl.textContent = L(action.drawerTitleZh ?? action.zh, action.drawerTitleEn ?? action.en)
        metaEl.textContent = action.drawerMeta ? action.drawerMeta(state, L) : ''

        for (const v of action.variants) {
          const itemEl = listEl.querySelector<HTMLElement>(`.hub-var-item[data-var-id="${v.id}"]`)
          if (!itemEl) continue
          const active = v.isActive ? v.isActive(state) : false
          itemEl.classList.toggle('is-active', active)
          const vBtn = itemEl.querySelector<HTMLButtonElement>('.hub-var-circle')
          if (vBtn && v.isActive) {
            vBtn.setAttribute('aria-pressed', active ? 'true' : 'false')
          }
        }
      }
    }
  }

  // ── Row-Aware Expand / Collapse / Morph Controller ────────────────────────

  const collapseDrawer = (restoreFocus = false) => {
    const prevId = expandedId
    if (expandedRow !== null) {
      const drawer = drawers.get(expandedRow)!
      drawer.classList.remove('is-open')
      drawer.setAttribute('aria-hidden', 'true')
    }
    expandedId = null
    expandedRow = null
    nestedId = null
    syncVisualState()
    if (restoreFocus && prevId) {
      gridEl.querySelector<HTMLButtonElement>(`[data-trigger="${prevId}"]`)?.focus()
    }
  }

  /** Shows the variants of a tile in "More tools", or that list again. */
  const openNested = (action: HubActionItem | null) => {
    const previous = nestedId
    nestedId = action?.id ?? null
    renderDrawerVariants(true)
    syncVisualState()
    const listEl = expandedRow === null ? undefined : drawerVariants.get(expandedRow)
    const next = action ? '.hub-var-circle' : `[data-variant-id="${previous}"]`
    listEl?.querySelector<HTMLButtonElement>(next)?.focus({ preventScroll: true })
  }

  const toggleVariantAction = (action: HubActionItem) => {
    if (!action.variants) return

    // Click same parent -> collapse cleanly
    if (expandedId === action.id) {
      collapseDrawer()
      return
    }

    const row = rowOf(action.id)
    const sameRow = expandedRow === row
    const prevRow = expandedRow

    expandedId = action.id
    expandedRow = row
    nestedId = null

    if (sameRow) {
      // Morph cleanly inside the already-open row drawer + glide notch to new column
      renderDrawerVariants(true)
      syncVisualState()
      return
    }

    // Collapse previous row drawer if another row was open
    if (prevRow !== null) {
      const oldDrawer = drawers.get(prevRow)!
      oldDrawer.classList.remove('is-open')
      oldDrawer.setAttribute('aria-hidden', 'true')
    }

    // Populate new row drawer while closed, reflow, then expand cleanly
    const nextDrawer = drawers.get(row)!
    renderDrawerVariants(false)
    void nextDrawer.offsetHeight
    nextDrawer.classList.add('is-open')
    nextDrawer.setAttribute('aria-hidden', 'false')
    syncVisualState()
  }

  // ── Event Wiring ──────────────────────────────────────────────────────────

  btnSync.addEventListener('click', () => {
    void runOpenUrl('mdr://sync')
  })

  btnPalette.addEventListener('click', () => {
    if (!mdrBridge.isNative()) {
      window.location.search = ''
      return
    }
    void runCommandAndClose('palette.open')
  })

  btnSettings.addEventListener('click', () => {
    void runOpenUrl('mdr://settings')
  })

  gridEl.addEventListener('click', (e) => {
    const target = e.target as Element

    if (target.closest('[data-drawer-back]')) {
      openNested(null)
      return
    }
    if (target.closest('[data-drawer-arrange]')) {
      void runOpenUrl('mdr://settings/#hub')
      return
    }

    // Variant item click inside an open drawer
    const varBtn = target.closest<HTMLButtonElement>('[data-variant-id]')
    if (varBtn) {
      const parent = actionById.get(varBtn.dataset.variantParent ?? '')
      const variant = parent?.variants?.find((v) => v.id === varBtn.dataset.variantId)
      if (variant) {
        void variant.run()
      }
      return
    }

    // Parent 56px circular button click
    const triggerBtn = target.closest<HTMLButtonElement>('[data-trigger]')
    if (triggerBtn) {
      const action = actionById.get(triggerBtn.dataset.trigger ?? '')
      if (!action) return
      if (action.variants) {
        toggleVariantAction(action)
      } else {
        if (expandedId !== null) collapseDrawer()
        void action.run?.()
      }
    }
  })

  // Escape: first steps back in an open variant drawer, then closes the bubble
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (nestedId !== null) {
      e.preventDefault()
      e.stopPropagation()
      openNested(null)
    } else if (expandedId !== null) {
      e.preventDefault()
      e.stopPropagation()
      collapseDrawer(true)
    } else {
      e.preventDefault()
      closeHub()
    }
  })

  // Live host state synchronization
  mdrBridge.on<{ presetId?: number; intensity?: number }>('shader:changed', (evt) => {
    if (typeof evt?.presetId === 'number') {
      state.shader = presetFromId(evt.presetId)
    }
    if (typeof evt?.intensity === 'number') {
      state.shaderIntensity = evt.intensity
    }
    syncVisualState()
  })

  mdrBridge.on<{ enabled?: boolean }>('hud:changed', (evt) => {
    if (typeof evt?.enabled === 'boolean') {
      state.hud = evt.enabled
      syncVisualState()
    }
  })

  mdrBridge.on<{ enabled?: boolean }>('godmode:changed', (evt) => {
    if (typeof evt?.enabled === 'boolean') {
      state.godMode = evt.enabled
      syncVisualState()
    }
  })

  mdrBridge.on<{ volume?: number; gain?: number; voiceBoost?: boolean; voiceEnhance?: boolean }>(
    'audio:changed',
    (evt) => {
      if (typeof evt?.volume === 'number') state.audioGain = evt.volume
      else if (typeof evt?.gain === 'number') state.audioGain = evt.gain
      if (typeof evt?.voiceBoost === 'boolean') state.voiceBoost = evt.voiceBoost
      else if (typeof evt?.voiceEnhance === 'boolean') state.voiceBoost = evt.voiceEnhance
      syncVisualState()
    },
  )

  mdrBridge.on<{ locale?: Locale }>('settings:changed', (next) => {
    if (next?.locale && next.locale !== state.locale) {
      state.locale = next.locale
      document.title = L('MDR 功能中心', 'MDR Hub')
      btnPalette.title = L('命令面板', 'Command Palette')
      btnPalette.setAttribute('aria-label', L('命令面板', 'Command Palette'))
      btnSettings.title = L('设置', 'Settings')
      btnSettings.setAttribute('aria-label', L('设置', 'Settings'))
      renderDrawerVariants(false)
      syncVisualState()
    }
  })

  syncVisualState()
}
