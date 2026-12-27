/**
 * Minimal Chrome-like shared page bootstrapper, concise zh/en i18n, and crisp SVG icons.
 * Strictly follows ui-style.md: clean icons + 1-3 word labels + progressive disclosure, zero fluff.
 */

import './fonts.css'
import './m3-tokens.css'
import './m3-components.css'
import {
  applyMdrFonts,
  applyMdrTheme,
  resolveMdrThemeMode,
  type MdrThemeConfig,
  type MdrThemeMode,
} from './hct-theme'
import { mdrBridge, type MdrSettingsSnapshot } from './mdr-bridge'
import { iconSvg, type IconName } from './icons'

// Load canonical self-contained @font-face rules from /assets/fonts/fonts.css
if (typeof document !== 'undefined' && !document.getElementById('mdr-curated-fonts-css')) {
  const fontLink = document.createElement('link')
  fontLink.id = 'mdr-curated-fonts-css'
  fontLink.rel = 'stylesheet'
  fontLink.href = '/assets/fonts/fonts.css'
  document.head.prepend(fontLink)
}

export type MdrPageId =
  | 'home'
  | 'reader'
  | 'lab'
  | 'roadmap'
  | 'xray'
  | 'proxy'
  | 'scripts'
  | 'ai'
  | 'feeds'
  | 'bench'
  | 'tools'
  | 'hw'
  | 'focus'
  | 'pad'
  | 'arcade'
  | 'sidepanel'
  | 'settings'
  | 'overlay'
  | 'sync'
  | 'matrix'

export interface PageMeta {
  id: MdrPageId
  titleZh: string
  titleEn: string
  icon: IconName
}

export const MDR_PAGE_META: Record<MdrPageId, PageMeta> = {
  home: { id: 'home', titleZh: '主页', titleEn: 'Home', icon: 'home' },
  reader: { id: 'reader', titleZh: '阅读器', titleEn: 'Reader', icon: 'book' },
  lab: { id: 'lab', titleZh: 'CS 沙盒', titleEn: 'CS Lab', icon: 'cpu' },
  roadmap: { id: 'roadmap', titleZh: '知识图谱', titleEn: 'Roadmap', icon: 'map' },
  xray: { id: 'xray', titleZh: '网络', titleEn: 'Network', icon: 'activity' },
  proxy: { id: 'proxy', titleZh: '代理控制', titleEn: 'Proxy', icon: 'globe' },
  scripts: { id: 'scripts', titleZh: '用户脚本', titleEn: 'Scripts', icon: 'code' },
  ai: { id: 'ai', titleZh: 'AI 助手', titleEn: 'AI', icon: 'sparkles' },
  feeds: { id: 'feeds', titleZh: '订阅', titleEn: 'Feeds', icon: 'rss' },
  bench: { id: 'bench', titleZh: '基准测试', titleEn: 'Benchmark', icon: 'gauge' },
  tools: { id: 'tools', titleZh: '工具箱', titleEn: 'Tools', icon: 'wrench' },
  hw: { id: 'hw', titleZh: '硬件检测', titleEn: 'Hardware', icon: 'monitor' },
  focus: { id: 'focus', titleZh: '专注', titleEn: 'Focus', icon: 'timer' },
  pad: { id: 'pad', titleZh: '草稿纸', titleEn: 'Scratchpad', icon: 'note' },
  arcade: { id: 'arcade', titleZh: '街机', titleEn: 'Arcade', icon: 'gamepad' },
  sidepanel: { id: 'sidepanel', titleZh: '侧边栏', titleEn: 'Side Panel', icon: 'panel' },
  settings: { id: 'settings', titleZh: '设置', titleEn: 'Settings', icon: 'settings' },
  overlay: { id: 'overlay', titleZh: '命令面板', titleEn: 'Commands', icon: 'command' },
  sync: { id: 'sync', titleZh: '多端同步', titleEn: 'Sync', icon: 'sync' },
  matrix: { id: 'matrix', titleZh: 'Matrix', titleEn: 'Matrix', icon: 'send' },
}

const DICT: Record<string, { zh: string; en: string }> = {
  home: { zh: '主页', en: 'Home' },
  search: { zh: '搜索或输入网址', en: 'Search or enter URL' },
  openFile: { zh: '打开文件', en: 'Open File' },
  settings: { zh: '设置', en: 'Settings' },
  theme: { zh: '主题', en: 'Theme' },
  light: { zh: '浅色', en: 'Light' },
  dark: { zh: '深色', en: 'Dark' },
  paper: { zh: '暖纸', en: 'Paper' },
  auto: { zh: '自动', en: 'Auto' },
  fonts: { zh: '字体', en: 'Fonts' },
  save: { zh: '保存', en: 'Save' },
  reset: { zh: '重置', en: 'Reset' },
  copy: { zh: '复制', en: 'Copy' },
  close: { zh: '关闭', en: 'Close' },
  run: { zh: '运行', en: 'Run' },
  add: { zh: '添加', en: 'Add' },
  delete: { zh: '删除', en: 'Delete' },
  export: { zh: '导出', en: 'Export' },
  import: { zh: '导入', en: 'Import' },
  refresh: { zh: '刷新', en: 'Refresh' },
  commands: { zh: '命令面板', en: 'Command Palette' },
}

let currentLocale: 'zh' | 'en' = 'zh'

export function setLocale(locale: 'zh' | 'en') {
  currentLocale = locale
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
}

export function getLocale(): 'zh' | 'en' {
  return currentLocale
}

export function t(key: string, fallback?: string): string {
  const entry = DICT[key]
  if (entry) return entry[currentLocale]
  return fallback ?? key
}

// ── Unified Material Symbols Rounded icons live in ./icons.ts ───────────────
export { iconSvg, mdrLogoSvg, type IconName } from './icons'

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

export function applyMdrChromeColors(
  colors?: { toolbar?: string } | null,
  root: HTMLElement = document.documentElement,
): void {
  const toolbar = colors?.toolbar?.trim()
  if (toolbar && /^#[0-9a-f]{6}$/i.test(toolbar)) {
    root.style.setProperty('--mdr-chrome-toolbar-bg', toolbar)
  }
}

/**
 * Boots any `mdr://*` page: loads persisted Material 3 theme + 4-slot font config,
 * syncs live changes from Chromium or other tabs, and tracks system color scheme.
 */
export async function bootMdrPage(pageId: MdrPageId): Promise<MdrSettingsSnapshot> {
  // Align with Chromium 160 native Material 3 tokens when hosted inside chrome://
  // (mdr:// pages cannot load chrome://theme/* due to WebUI origin isolation and use HCT tokens directly).
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'chrome:' &&
    !document.getElementById('mdr-chrome-theme-css')
  ) {
    const link = document.createElement('link')
    link.id = 'mdr-chrome-theme-css'
    link.rel = 'stylesheet'
    link.href = 'chrome://theme/colors.css?sets=ui,chrome'
    document.head.prepend(link)
  }

  const settings = await mdrBridge.settings.getAll()
  setLocale(settings.locale)
  applyMdrTheme(normalizeThemeConfig(settings.theme))
  applyMdrChromeColors(settings.chromeColors)
  applyMdrFonts(settings.fonts)

  const meta = MDR_PAGE_META[pageId]
  document.title = `${settings.locale === 'zh' ? meta.titleZh : meta.titleEn} · mdr`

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
    if (next.locale) setLocale(next.locale)
    if (next.theme) applyMdrTheme(normalizeThemeConfig(next.theme))
    if (next.chromeColors) applyMdrChromeColors(next.chromeColors)
    if (next.fonts) applyMdrFonts(next.fonts)
  })
  mdrBridge.on<{ toolbar?: string }>('theme:chromeColors', (colors) => {
    applyMdrChromeColors(colors)
  })

  return settings
}

/**
 * Renders a minimal Chrome-like single-row Top App Bar with icon, concise title,
 * optional center slot, and theme cycle + settings quick buttons.
 */
export function createTopbar(opts: {
  pageId: MdrPageId
  title?: string
  rightHtml?: string
  showHomeLink?: boolean
}): HTMLElement {
  const meta = MDR_PAGE_META[opts.pageId]
  const title = opts.title ?? (currentLocale === 'zh' ? meta.titleZh : meta.titleEn)
  const bar = document.createElement('header')
  bar.className = 'mdr-topbar'
  bar.innerHTML = `
    <div class="mdr-topbar-group">
      ${
        opts.showHomeLink !== false && opts.pageId !== 'home'
          ? `<button class="mdr-icon-btn" data-nav="home" title="${t('home', 'Home')}">${iconSvg('home', 17)}</button>`
          : `<span class="mdr-icon-btn" style="pointer-events:none;color:var(--md-sys-color-primary)">${iconSvg(meta.icon, 18)}</span>`
      }
      <h1 class="mdr-topbar-title">${title}</h1>
    </div>
    <div class="mdr-topbar-group">
      ${opts.rightHtml ?? ''}
      ${
        opts.pageId !== 'settings'
          ? `<button class="mdr-icon-btn" data-action="cycle-theme" title="${t('theme')}">${iconSvg('contrast', 18)}</button>
             <button class="mdr-icon-btn" data-nav="settings" title="${t('settings')}">${iconSvg('settings', 17)}</button>`
          : ''
      }
    </div>
  `

  bar.addEventListener('click', (e) => {
    const target = (e.target as Element).closest<HTMLElement>('[data-nav], [data-action]')
    if (!target) return
    if (target.dataset.nav) {
      void mdrBridge.browser.openUrl(`mdr://${target.dataset.nav}`)
    } else if (target.dataset.action === 'cycle-theme') {
      void (async () => {
        const cur = await mdrBridge.settings.getTheme()
        const normalized = normalizeThemeConfig(cur)
        const resolved = resolveMdrThemeMode(normalized.mode)
        const order: MdrThemeMode[] = ['light', 'dark', 'paper']
        const idx = order.indexOf(resolved)
        const nextMode = order[(idx + 1) % order.length]
        const updated = await mdrBridge.settings.setTheme({ mode: nextMode })
        applyMdrTheme(normalizeThemeConfig(updated))
      })()
    }
  })

  return bar
}

export function showToast(message: string, durationMs = 2000): void {
  const el = document.createElement('div')
  el.className = 'mdr-toast'
  el.textContent = message
  document.body.appendChild(el)
  window.setTimeout(() => el.remove(), durationMs)
}
