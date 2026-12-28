import {
  CURATED_FONTS,
  applyMdrFonts,
  applyMdrTheme,
  iconSvg,
  mdrBridge,
  setLocale,
  showToast,
  type MdrFontConfig,
  type MdrSettingsSnapshot,
  type MdrShellConfig,
  type MdrThemeMode,
} from '@shared/index'

export interface SettingsCtx {
  host: HTMLElement
  getSettings: () => MdrSettingsSnapshot
  setSettings: (next: MdrSettingsSnapshot) => void
  onLocaleChanged: () => void
  L: (zh: string, en: string) => string
}

const ICON_RESET = iconSvg('restart', 18)

const PRESET_SEEDS = ['#1A73E8', '#188038', '#8E24AA', '#D93025', '#E37400', '#00838F', '#8A5A2B', '#5E35B1']

export interface ToolbarSlotItem {
  id: string
  kind: 'button' | 'omnibox' | 'spacer'
  label: string
}

const TB_LABEL_MAP: Record<string, [string, string]> = {
  nav: ['前进 / 后退', 'Back / Fwd'],
  reload: ['刷新', 'Reload'],
  omnibox: ['地址栏', 'Address Bar'],
  proxy: ['代理', 'Proxy'],
  sidepanel: ['侧边栏', 'Side Panel'],
  extensions: ['扩展', 'Extensions'],
  pinned: ['固定项', 'Pinned'],
  avatar: ['账号', 'Profile'],
  menu: ['菜单', 'Menu'],
  home: ['主页', 'Home'],
  reader: ['阅读器', 'Reader'],
  capture: ['截图', 'Capture'],
  downloads: ['下载', 'Downloads'],
  god: ['解除限制', 'Unlock'],
  spacer: ['间隔', 'Spacer'],
}

const DEFAULT_TOOLBAR_LAYOUT: ToolbarSlotItem[] = [
  { id: 'nav', kind: 'button', label: 'Back / Fwd' },
  { id: 'reload', kind: 'button', label: 'Reload' },
  { id: 'omnibox', kind: 'omnibox', label: 'Address Bar' },
  { id: 'proxy', kind: 'button', label: 'Proxy' },
  { id: 'sidepanel', kind: 'button', label: 'Side Panel' },
  { id: 'extensions', kind: 'button', label: 'Extensions' },
  { id: 'pinned', kind: 'button', label: 'Pinned' },
  { id: 'avatar', kind: 'button', label: 'Profile' },
  { id: 'menu', kind: 'button', label: 'Menu' },
]

const LEGACY_SETTINGS_TOOLBAR_IDS = [
  'nav',
  'reload',
  'spacer-l',
  'omnibox',
  'spacer-r',
  'proxy',
  'god',
  'sidepanel',
]

const OPTIONAL_TB_BUTTONS: ToolbarSlotItem[] = [
  { id: 'home', kind: 'button', label: 'Home' },
  { id: 'reader', kind: 'button', label: 'Reader' },
  { id: 'capture', kind: 'button', label: 'Capture' },
  { id: 'downloads', kind: 'button', label: 'Downloads' },
  { id: 'proxy', kind: 'button', label: 'Proxy' },
  { id: 'god', kind: 'button', label: 'Unlock' },
  { id: 'sidepanel', kind: 'button', label: 'Side Panel' },
  { id: 'extensions', kind: 'button', label: 'Extensions' },
  { id: 'pinned', kind: 'button', label: 'Pinned' },
  { id: 'avatar', kind: 'button', label: 'Profile' },
]

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

let activePendingSeedFlush: (() => void) | null = null
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => activePendingSeedFlush?.())
}

// ── 1. Appearance & Theme + Toolbar Layout ──────────────────────────────────

export async function renderAppearanceSection(ctx: SettingsCtx) {
  const { host, getSettings, setSettings, onLocaleChanged, L } = ctx
  let seedReqSeq = 0
  let pendingPickerSeed: string | null = null
  activePendingSeedFlush = () => {
    if (pendingPickerSeed !== null) {
      const toSave = pendingPickerSeed
      pendingPickerSeed = null
      void mdrBridge.settings.setTheme({ seedColor: toSave })
    }
  }
  let layout = await mdrBridge.db.preferences.get<ToolbarSlotItem[]>('mdr.toolbar.layout', DEFAULT_TOOLBAR_LAYOUT)
  const isLegacySettingsDefault =
    Array.isArray(layout) &&
    layout.length === LEGACY_SETTINGS_TOOLBAR_IDS.length &&
    layout.every((item, idx) => item && typeof item === 'object' && item.id === LEGACY_SETTINGS_TOOLBAR_IDS[idx])
  if (!Array.isArray(layout) || !layout.length || isLegacySettingsDefault) {
    layout = DEFAULT_TOOLBAR_LAYOUT.map((item) => ({ ...item }))
  }

  const persistLayout = async (next: ToolbarSlotItem[]) => {
    layout = next
    await mdrBridge.db.preferences.set('mdr.toolbar.layout', layout)
    void mdrBridge.raw('settings.setToolbarLayout', { layout })
    draw()
  }

  const DEFAULT_SHELL: MdrShellConfig = {
    micaMode: 'mica',
    roundedViewport: true,
    overlayScrollbar: true,
    verticalTabs: true,
    compactMode: false,
    declutterContextMenu: true,
  }

  const updateShell = async (patch: Partial<MdrShellConfig>) => {
    const cur = getSettings()
    const nextShell: MdrShellConfig = { ...DEFAULT_SHELL, ...(cur.shell ?? {}), ...patch }
    try {
      await mdrBridge.raw('shell.update', nextShell as unknown as Record<string, unknown>)
    } catch {
      // Fallback to settings.update
    }
    const next = await mdrBridge.settings.update({ shell: nextShell })
    setSettings(next)
  }

  const draw = () => {
    const settings = getSettings()
    const shell: MdrShellConfig = { ...DEFAULT_SHELL, ...(settings.shell ?? {}) }
    const presentIds = new Set(layout.map((i) => i.id))

    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('主题与动态色', 'Theme & Dynamic Color')}</h2>
          <div class="mdr-segmented" id="s-locale">
            <button data-loc="zh" class="${settings.locale === 'zh' ? 'active' : ''}">中文</button>
            <button data-loc="en" class="${settings.locale === 'en' ? 'active' : ''}">EN</button>
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('色彩预设', 'Theme Preset')}</span>
          <div class="mdr-segmented" id="s-mode">
            ${(['auto', 'light', 'dark', 'paper'] as MdrThemeMode[])
              .map((m) => {
                const isActive =
                  m === 'auto'
                    ? settings.theme.mode === 'auto' || (settings.theme.mode as string) === 'system'
                    : settings.theme.mode === m
                return `<button data-mode="${m}" class="${isActive ? 'active' : ''}">${
                  m === 'auto'
                    ? L('自动', 'Auto')
                    : m === 'light'
                      ? L('浅色', 'Light')
                      : m === 'dark'
                        ? L('深色', 'Dark')
                        : L('暖纸', 'Warm Paper')
                }</button>`
              })
              .join('')}
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('主题色', 'Accent Color')}</span>
          <div class="mdr-row" style="gap:7px;flex-wrap:wrap;justify-content:flex-end">
            <button class="mdr-chip ${!settings.theme.seedColor ? 'selected' : ''}" id="s-seed-default">${L('默认', 'Default')}</button>
            ${PRESET_SEEDS.map(
              (hex) =>
                `<button type="button" class="set-swatch-dot ${settings.theme.seedColor?.toLowerCase() === hex.toLowerCase() ? 'selected' : ''}" data-seed="${hex}" title="${hex}" style="background:${hex}"></button>`,
            ).join('')}
            <input type="color" id="s-seed-picker" value="${settings.theme.seedColor ?? '#1A73E8'}" style="width:26px;height:26px;border:0;background:none;cursor:pointer" />
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('顶栏跟随网页配色', 'Match Page Color')}</span>
          <input type="checkbox" class="mdr-switch" id="s-adaptive" ${settings.adaptiveTopbar ? 'checked' : ''} />
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('窗口与界面', 'Window & Interface')}</h2>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('窗口材质', 'Window Material')}</span>
          <div class="mdr-segmented" id="s-mica">
            ${(
              [
                ['mica', '柔和', 'Soft'],
                ['mica_alt', '深透', 'Deep'],
                ['off', '关闭', 'Off'],
              ] as const
            )
              .map(
                ([val, zh, en]) =>
                  `<button type="button" data-mica="${val}" class="${shell.micaMode === val ? 'active' : ''}">${L(zh, en)}</button>`,
              )
              .join('')}
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('网页圆角边框', 'Rounded Page Frame')}</span>
          <input type="checkbox" class="mdr-switch" id="s-rounded-vp" ${shell.roundedViewport ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('悬浮滚动条', 'Overlay Scrollbars')}</span>
          <input type="checkbox" class="mdr-switch" id="s-overlay-sb" ${shell.overlayScrollbar ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('垂直标签栏', 'Vertical Tabs')}</span>
          <input type="checkbox" class="mdr-switch" id="s-vtabs" ${shell.verticalTabs ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('紧凑模式', 'Compact Mode')}</span>
          <input type="checkbox" class="mdr-switch" id="s-compact" ${shell.compactMode ? 'checked' : ''} />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('关闭窗口后在托盘继续运行', 'Keep Running in Tray')}<small class="mdr-muted" style="display:block">${L('Matrix、代理、专注计时、扫码接力', 'Matrix, proxy, focus timer, phone handoff')}</small></span>
          <input type="checkbox" class="mdr-switch" id="s-keep-alive" disabled />
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('精简右键菜单', 'Clean Context Menu')}</span>
          <input type="checkbox" class="mdr-switch" id="s-declutter-cm" ${shell.declutterContextMenu ? 'checked' : ''} />
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('工具栏', 'Toolbar')}</h2>
          <div class="mdr-row" style="gap:4px">
            <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="tb-add-spacer">+ ${L('间隔', 'Spacer')}</button>
            <button class="mdr-icon-btn" id="tb-reset" title="${L('恢复默认布局', 'Reset layout')}" aria-label="${L('重置', 'Reset')}">${ICON_RESET}</button>
          </div>
        </div>

        <div style="padding:6px 0 0;display:flex;flex-direction:column;gap:12px">
          <div class="set-toolbar-strip" id="tb-strip">
            ${layout
              .map((item, idx) => {
                const pair = TB_LABEL_MAP[item.kind === 'spacer' ? 'spacer' : item.id]
                const text = pair ? L(pair[0], pair[1]) : item.label
                return `
                  <div class="set-tb-item ${item.kind}" draggable="true" data-tb-idx="${idx}">
                    <span>${esc(text)}</span>
                    ${
                      item.kind !== 'omnibox' && item.id !== 'nav' && item.id !== 'menu'
                        ? `<button type="button" data-tb-rm="${idx}" style="border:0;background:none;color:inherit;cursor:pointer;padding:0;font-size:13px;opacity:.65">×</button>`
                        : ''
                    }
                  </div>
                `
              })
              .join('')}
          </div>

          <div class="mdr-row" style="flex-wrap:wrap;gap:6px" id="tb-palette">
            ${OPTIONAL_TB_BUTTONS.map((b) => {
              const pair = TB_LABEL_MAP[b.id]
              const text = pair ? L(pair[0], pair[1]) : b.label
              return `
                <button type="button" class="mdr-chip ${presentIds.has(b.id) ? 'selected' : ''}" data-tb-toggle="${b.id}">
                  ${presentIds.has(b.id) ? '✓ ' : '+ '}${esc(text)}
                </button>
              `
            }).join('')}
          </div>
        </div>
      </section>
    `

    host.querySelector('#s-locale')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-loc]')
      if (!btn) return
      const locale = btn.dataset.loc as 'zh' | 'en'
      const next = await mdrBridge.settings.update({ locale })
      setLocale(locale)
      setSettings(next)
      onLocaleChanged()
    })

    const syncModeUi = (mode: MdrThemeMode) => {
      host.querySelectorAll<HTMLButtonElement>('#s-mode [data-mode]').forEach((b) => {
        const m = b.dataset.mode as MdrThemeMode
        const isActive = m === 'auto' ? mode === 'auto' || (mode as string) === 'system' : mode === m
        b.classList.toggle('active', isActive)
      })
    }

    const syncSeedUi = (seedColor: string | null, updatePickerValue: boolean) => {
      host.querySelector('#s-seed-default')?.classList.toggle('selected', !seedColor)
      host.querySelectorAll<HTMLButtonElement>('[data-seed]').forEach((b) => {
        b.classList.toggle(
          'selected',
          Boolean(seedColor && b.dataset.seed?.toLowerCase() === seedColor.toLowerCase()),
        )
      })
      if (updatePickerValue) {
        const picker = host.querySelector<HTMLInputElement>('#s-seed-picker')
        const nextVal = seedColor ?? '#1A73E8'
        if (picker && picker.value.toLowerCase() !== nextVal.toLowerCase()) {
          picker.value = nextVal
        }
      }
    }

    host.querySelector('#s-mode')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-mode]')
      if (!btn) return
      const mode = btn.dataset.mode as MdrThemeMode
      syncModeUi(mode)
      const nextTheme = await mdrBridge.settings.setTheme({ mode })
      setSettings({ ...getSettings(), theme: nextTheme })
      applyMdrTheme(nextTheme)
      syncModeUi(nextTheme.mode)
    })

    const commitSeed = async (seedColor: string | null, updatePickerValue: boolean) => {
      pendingPickerSeed = null
      const seq = ++seedReqSeq
      const cur = getSettings()
      const optimisticTheme = { ...cur.theme, seedColor }
      setSettings({ ...cur, theme: optimisticTheme })
      applyMdrTheme(optimisticTheme)
      syncSeedUi(seedColor, updatePickerValue)

      const nextTheme = await mdrBridge.settings.setTheme({ seedColor })
      if (seq !== seedReqSeq) return
      setSettings({ ...getSettings(), theme: nextTheme })
      applyMdrTheme(nextTheme)
      syncSeedUi(nextTheme.seedColor, updatePickerValue)
    }
    host.querySelector('#s-seed-default')!.addEventListener('click', () => void commitSeed(null, true))
    host.querySelectorAll<HTMLButtonElement>('[data-seed]').forEach((b) => {
      b.addEventListener('click', () => void commitSeed(b.dataset.seed!, true))
    })
    const seedPicker = host.querySelector<HTMLInputElement>('#s-seed-picker')!
    seedPicker.addEventListener('input', () => {
      const value = seedPicker.value
      pendingPickerSeed = value
      const cur = getSettings()
      const optimisticTheme = { ...cur.theme, seedColor: value }
      setSettings({ ...cur, theme: optimisticTheme })
      applyMdrTheme(optimisticTheme)
      syncSeedUi(value, false)
    })
    seedPicker.addEventListener('change', () => {
      void commitSeed(seedPicker.value, false)
    })

    host.querySelector<HTMLInputElement>('#s-adaptive')!.addEventListener('change', async (e) => {
      const next = await mdrBridge.settings.update({ adaptiveTopbar: (e.target as HTMLInputElement).checked })
      setSettings(next)
    })

    host.querySelector('#s-mica')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-mica]')
      if (!btn) return
      await updateShell({ micaMode: btn.dataset.mica as MdrShellConfig['micaMode'] })
      draw()
    })
    host.querySelector<HTMLInputElement>('#s-rounded-vp')!.addEventListener('change', (e) => {
      void updateShell({ roundedViewport: (e.target as HTMLInputElement).checked })
    })
    host.querySelector<HTMLInputElement>('#s-overlay-sb')!.addEventListener('change', (e) => {
      void updateShell({ overlayScrollbar: (e.target as HTMLInputElement).checked })
      showToast(L('悬浮滚动条设置已更新', 'Overlay scrollbar preference updated'))
    })
    host.querySelector<HTMLInputElement>('#s-vtabs')!.addEventListener('change', (e) => {
      void updateShell({ verticalTabs: (e.target as HTMLInputElement).checked })
    })
    host.querySelector<HTMLInputElement>('#s-compact')!.addEventListener('change', (e) => {
      void updateShell({ compactMode: (e.target as HTMLInputElement).checked })
    })
    // One switch for everything that may outlive the windows, stored with Mihomo.
    const keepAlive = host.querySelector<HTMLInputElement>('#s-keep-alive')!
    void mdrBridge.browser.proxy.coreStatus().then((core) => {
      keepAlive.checked = core.keepAlive
      keepAlive.disabled = false
    })
    keepAlive.addEventListener('change', () => {
      void mdrBridge.browser.proxy.coreUpdateSettings({ keepAlive: keepAlive.checked })
    })
    host.querySelector<HTMLInputElement>('#s-declutter-cm')!.addEventListener('change', (e) => {
      void updateShell({ declutterContextMenu: (e.target as HTMLInputElement).checked })
    })

    // Toolbar drag-and-drop reorder
    let dragFrom = -1
    const strip = host.querySelector<HTMLElement>('#tb-strip')!
    strip.addEventListener('dragstart', (e) => {
      const item = (e.target as Element).closest<HTMLElement>('[data-tb-idx]')
      if (!item) return
      dragFrom = Number(item.dataset.tbIdx)
      item.classList.add('dragging')
      e.dataTransfer?.setData('text/plain', String(dragFrom))
    })
    strip.addEventListener('dragend', () => {
      dragFrom = -1
      strip.querySelectorAll('.dragging,.drag-over').forEach((el) => el.classList.remove('dragging', 'drag-over'))
    })
    strip.addEventListener('dragover', (e) => {
      e.preventDefault()
      const item = (e.target as Element).closest<HTMLElement>('[data-tb-idx]')
      strip.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'))
      item?.classList.add('drag-over')
    })
    strip.addEventListener('drop', (e) => {
      e.preventDefault()
      const target = (e.target as Element).closest<HTMLElement>('[data-tb-idx]')
      if (!target || dragFrom < 0) return
      const to = Number(target.dataset.tbIdx)
      if (to === dragFrom) return
      const copy = [...layout]
      const [moved] = copy.splice(dragFrom, 1)
      copy.splice(to, 0, moved)
      void persistLayout(copy)
    })
    strip.addEventListener('click', (e) => {
      const rm = (e.target as Element).closest<HTMLButtonElement>('[data-tb-rm]')
      if (!rm) return
      const idx = Number(rm.dataset.tbRm)
      void persistLayout(layout.filter((_, i) => i !== idx))
    })

    host.querySelector('#tb-add-spacer')!.addEventListener('click', () => {
      void persistLayout([...layout, { id: `spacer-${Date.now().toString(36)}`, kind: 'spacer', label: 'Spacer' }])
    })
    host.querySelector('#tb-reset')!.addEventListener('click', () => {
      void persistLayout(DEFAULT_TOOLBAR_LAYOUT.map((item) => ({ ...item })))
      showToast(L('已恢复默认布局', 'Reset toolbar layout'))
    })
    host.querySelector('#tb-palette')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-tb-toggle]')
      if (!btn) return
      const id = btn.dataset.tbToggle!
      if (presentIds.has(id)) {
        void persistLayout(layout.filter((i) => i.id !== id))
      } else {
        const def = OPTIONAL_TB_BUTTONS.find((b) => b.id === id)
        if (def) {
          const menuIdx = layout.findIndex((i) => i.id === 'menu')
          const next = [...layout]
          if (menuIdx >= 0) {
            next.splice(menuIdx, 0, { ...def })
          } else {
            next.push({ ...def })
          }
          void persistLayout(next)
        }
      }
    })
  }

  draw()
}

// ── 2. Typography (4-Slot Fonts + 9 Bundled Fonts + Import Local Font) ──────

export function renderTypographySection(ctx: SettingsCtx) {
  const { host, getSettings, setSettings, L } = ctx

  const enFonts = CURATED_FONTS.filter((f) => f.category === 'sans-en')
  const monoFonts = CURATED_FONTS.filter((f) => f.category === 'mono')
  const cjkFonts = CURATED_FONTS.filter((f) => f.category === 'cjk')

  const updateFont = async (patch: Partial<MdrFontConfig>) => {
    const nextFonts = await mdrBridge.settings.setFonts(patch)
    setSettings({ ...getSettings(), fonts: nextFonts })
    applyMdrFonts(nextFonts)
  }

  const draw = () => {
    const settings = getSettings()
    const customOpts = settings.customFonts.map((f) => ({ cssFamily: f.name, label: f.name, labelZh: f.name }))
    const optsHtml = (list: readonly { cssFamily: string; label: string; labelZh: string }[], selected: string) =>
      [...list, ...customOpts]
        .map(
          (f) =>
            `<option value="${esc(f.cssFamily)}" ${f.cssFamily === selected ? 'selected' : ''}>${
              f.labelZh === f.label ? esc(f.label) : `${esc(f.labelZh)} (${esc(f.label)})`
            }</option>`,
        )
        .join('')

    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('字体', 'Fonts')}</h2>
          <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="btn-import-font">${L('导入字体', 'Import Font')}</button>
        </div>

        <div class="set-row">
          <div>
            <div class="set-row-label">${L('界面', 'Interface')}</div>
            <div class="set-row-sub mdr-num" id="f-ui-size-val">${settings.fonts.uiSize}px</div>
          </div>
          <div class="mdr-row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
            <select class="mdr-select" id="f-ui-en">${optsHtml(enFonts, settings.fonts.uiEn)}</select>
            <select class="mdr-select" id="f-ui-zh">${optsHtml(cjkFonts, settings.fonts.uiZh)}</select>
            <input type="range" id="f-ui-size" min="12" max="16" step="0.5" value="${settings.fonts.uiSize}" style="width:76px;accent-color:var(--md-sys-color-primary)" />
          </div>
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('数字', 'Numeric')}</span>
          <select class="mdr-select" id="f-numeric">${optsHtml([...enFonts, ...monoFonts], settings.fonts.numeric)}</select>
        </div>

        <div class="set-row">
          <div>
            <div class="set-row-label">${L('阅读', 'Reading')}</div>
            <div class="set-row-sub mdr-num" id="f-read-size-val">${settings.fonts.readingSize}px</div>
          </div>
          <div class="mdr-row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
            <select class="mdr-select" id="f-read-en">${optsHtml(enFonts, settings.fonts.readingEn)}</select>
            <select class="mdr-select" id="f-read-zh">${optsHtml(cjkFonts, settings.fonts.readingZh)}</select>
            <input type="range" id="f-read-size" min="14" max="24" step="1" value="${settings.fonts.readingSize}" style="width:76px;accent-color:var(--md-sys-color-primary)" />
          </div>
        </div>

        <div class="set-row">
          <div>
            <div class="set-row-label">${L('代码', 'Code')}</div>
            <div class="set-row-sub mdr-num" id="f-mono-size-val">${settings.fonts.monoSize}px</div>
          </div>
          <div class="mdr-row" style="gap:8px;flex-wrap:wrap;justify-content:flex-end">
            <select class="mdr-select" id="f-mono">${optsHtml(monoFonts, settings.fonts.mono)}</select>
            <input type="range" id="f-mono-size" min="11" max="17" step="0.5" value="${settings.fonts.monoSize}" style="width:68px;accent-color:var(--md-sys-color-primary)" />
            <label class="mdr-row" style="gap:5px;cursor:pointer;font-size:12.5px">
              <input type="checkbox" class="mdr-switch" id="f-ligatures" ${settings.fonts.ligatures ? 'checked' : ''} />
              <span>${L('连字', 'Ligatures')}</span>
            </label>
          </div>
        </div>

        <div class="set-font-preview">
          <div class="mdr-prose" style="margin:0">${L('他山之石，可以攻玉。The quick brown fox jumps over the lazy dog.', 'The quick brown fox jumps over the lazy dog. 0123456789')}</div>
          <pre class="mdr-mono" style="margin:0;padding:8px 0;background:transparent;overflow:auto">const solve = (x: number, y: number) => x !== y && x >= 0 ? x -> y : 0;</pre>
        </div>

        ${
          settings.customFonts.length
            ? `
              <div class="set-row">
                <span class="set-row-sub">${L('已导入字体', 'Imported Fonts')}: ${settings.customFonts.map((f) => esc(f.name)).join(', ')}</span>
              </div>
            `
            : ''
        }
      </section>
    `

    const uiSizeVal = host.querySelector<HTMLElement>('#f-ui-size-val')!
    const readSizeVal = host.querySelector<HTMLElement>('#f-read-size-val')!
    const monoSizeVal = host.querySelector<HTMLElement>('#f-mono-size-val')!

    host.querySelector<HTMLSelectElement>('#f-ui-en')!.addEventListener('change', (e) => void updateFont({ uiEn: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLSelectElement>('#f-ui-zh')!.addEventListener('change', (e) => void updateFont({ uiZh: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLInputElement>('#f-ui-size')!.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value)
      uiSizeVal.textContent = `${val}px`
      void updateFont({ uiSize: val })
    })
    host.querySelector<HTMLSelectElement>('#f-numeric')!.addEventListener('change', (e) => void updateFont({ numeric: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLSelectElement>('#f-read-en')!.addEventListener('change', (e) => void updateFont({ readingEn: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLSelectElement>('#f-read-zh')!.addEventListener('change', (e) => void updateFont({ readingZh: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLInputElement>('#f-read-size')!.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value)
      readSizeVal.textContent = `${val}px`
      void updateFont({ readingSize: val })
    })
    host.querySelector<HTMLSelectElement>('#f-mono')!.addEventListener('change', (e) => void updateFont({ mono: (e.target as HTMLSelectElement).value }))
    host.querySelector<HTMLInputElement>('#f-mono-size')!.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value)
      monoSizeVal.textContent = `${val}px`
      void updateFont({ monoSize: val })
    })
    host.querySelector<HTMLInputElement>('#f-ligatures')!.addEventListener('change', (e) => void updateFont({ ligatures: (e.target as HTMLInputElement).checked }))

    host.querySelector('#btn-import-font')!.addEventListener('click', async () => {
      const added = await mdrBridge.settings.importCustomFont()
      if (added) {
        const cur = getSettings()
        const next = await mdrBridge.settings.update({
          customFonts: [...cur.customFonts.filter((f) => f.name !== added.name), added],
        })
        setSettings(next)
        draw()
        showToast(`${L('已导入', 'Imported')} ${added.name}`)
      } else {
        showToast(L('请选择本地字体文件', 'Select a local font file'))
      }
    })
  }

  draw()
}
