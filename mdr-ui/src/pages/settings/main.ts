import './settings.css'
import {
  bootMdrPage,
  createTopbar,
  iconSvg,
  mdrBridge,
  normalizeMdrFonts,
  type IconName,
  type MdrSettingsSnapshot,
  type MdrThemeMode,
} from '@shared/index'
import { renderAppearanceSection, renderTypographySection, type SettingsCtx } from './sections-core'
import { renderHubSection } from './sections-hub'
import { renderPerformanceSection, renderShieldsSection, renderSyncLaunchSection } from './sections-modern'
import { renderChainsSection, renderContainersSection, renderNavigationSection } from './sections-power'

type SectionId =
  | 'appearance'
  | 'hub'
  | 'shields'
  | 'performance'
  | 'sync'
  | 'typography'
  | 'navigation'
  | 'chains'
  | 'containers'

const SECTIONS: { id: SectionId; zh: string; en: string; icon: IconName }[] = [
  { id: 'appearance', zh: '外观', en: 'Appearance', icon: 'sun' },
  { id: 'hub', zh: '面板编排', en: 'Panel Layout', icon: 'grid' },
  { id: 'shields', zh: '隐私与拦截', en: 'Privacy & Shields', icon: 'shield' },
  { id: 'performance', zh: '性能', en: 'Performance', icon: 'gauge' },
  { id: 'sync', zh: '同步与接力', en: 'Sync & Handoff', icon: 'sync' },
  { id: 'typography', zh: '字体', en: 'Fonts', icon: 'book' },
  { id: 'navigation', zh: '浏览与手势', en: 'Browsing', icon: 'globe' },
  { id: 'chains', zh: '快捷动作', en: 'Shortcuts', icon: 'command' },
  { id: 'containers', zh: '身份与站点', en: 'Profiles & Sites', icon: 'panel' },
]

async function main() {
  let settings: MdrSettingsSnapshot = await bootMdrPage('settings')
  const L = (zh: string, en: string) => (settings.locale === 'zh' ? zh : en)

  const resolveHashSection = (): SectionId => {
    const raw = window.location.hash.replace(/^#/, '').toLowerCase()
    const mapped = (raw === 'fonts' ? 'typography' : raw) as SectionId
    return SECTIONS.some((s) => s.id === mapped) ? mapped : 'appearance'
  }
  let activeSection: SectionId = resolveHashSection()

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  app.appendChild(createTopbar({ pageId: 'settings' }))

  const layout = document.createElement('div')
  layout.className = 'set-layout'
  layout.innerHTML = `
    <nav class="set-nav" id="set-nav" aria-label="Settings"></nav>
    <main class="set-content">
      <div class="set-column" id="set-column"></div>
    </main>
  `
  app.appendChild(layout)

  const navEl = layout.querySelector<HTMLElement>('#set-nav')!
  const columnEl = layout.querySelector<HTMLElement>('#set-column')!

  const renderNav = () => {
    navEl.innerHTML = SECTIONS.map(
      (s) => `
        <button type="button" class="set-nav-item ${s.id === activeSection ? 'active' : ''}" data-sec="${s.id}">
          ${iconSvg(s.icon, 16)}
          <span>${L(s.zh, s.en)}</span>
        </button>
      `,
    ).join('')
  }

  const mountSection = async (id: SectionId) => {
    activeSection = id
    window.history.replaceState(null, '', `#${id}`)
    renderNav()
    columnEl.innerHTML = ''

    const ctx: SettingsCtx = {
      host: columnEl,
      getSettings: () => settings,
      setSettings: (next) => {
        settings = next
      },
      onLocaleChanged: () => {
        renderNav()
        void mountSection(activeSection)
      },
      L,
    }

    switch (id) {
      case 'appearance':
        await renderAppearanceSection(ctx)
        break
      case 'hub':
        renderHubSection(ctx)
        break
      case 'shields':
        await renderShieldsSection(ctx)
        break
      case 'performance':
        await renderPerformanceSection(ctx)
        break
      case 'sync':
        await renderSyncLaunchSection(ctx)
        break
      case 'typography':
        renderTypographySection(ctx)
        break
      case 'navigation':
        await renderNavigationSection(ctx)
        break
      case 'chains':
        await renderChainsSection(ctx)
        break
      case 'containers':
        await renderContainersSection(ctx)
        break
    }
  }

  navEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-sec]')
    if (btn) void mountSection(btn.dataset.sec as SectionId)
  })

  window.addEventListener('hashchange', () => {
    const nextSec = resolveHashSection()
    if (nextSec !== activeSection) {
      void mountSection(nextSec)
    }
  })

  mdrBridge.on<MdrSettingsSnapshot>('settings:changed', (next) => {
    if (!next || typeof next !== 'object') return
    const rawMode = next.theme?.mode as string | undefined
    const mode: MdrThemeMode =
      rawMode === 'light' || rawMode === 'dark' || rawMode === 'paper' || rawMode === 'auto'
        ? rawMode
        : 'auto'
    settings = {
      ...settings,
      ...next,
      theme: { ...settings.theme, ...(next.theme ?? {}), mode },
      fonts: normalizeMdrFonts(next.fonts),
      customFonts: Array.isArray(next.customFonts) ? next.customFonts : settings.customFonts,
    }
  })

  await mountSection(activeSection)
}

void main()
