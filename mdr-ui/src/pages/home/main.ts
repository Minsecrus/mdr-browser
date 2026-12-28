import './home.css'
import {
  DEFAULT_FONT_CONFIG,
  DEFAULT_THEME_CONFIG,
  applyMdrFonts,
  applyMdrTheme,
  resolveMdrThemeMode,
  type MdrThemeConfig,
  type MdrThemeMode,
} from '@shared/hct-theme'
import { isWebArchive } from '@shared/file-types'
import { iconSvg } from '@shared/icons'
import { MATRIX_KEYWORDS, openMatrix } from '@shared/matrix-actions'
import {
  mdrBridge,
  type AnkiCard,
  type BookShelfEntry,
  type CourseWorkspace,
  type MdrSettingsSnapshot,
} from '@shared/mdr-bridge'
import { applyMdrChromeColors } from '@shared/appearance'
import { MDR_PAGE_META, bootMdrPage, setLocale, showToast, type MdrPageId } from '@shared/nav-shell'
import type { HitokotoFooterHandle } from '@shared/hitokoto'

const DOCK_GROUPS: readonly (readonly MdrPageId[])[] = [
  ['reader', 'lab', 'roadmap', 'feeds', 'matrix'],
  ['xray', 'proxy', 'scripts', 'ai'],
  ['tools', 'bench', 'hw', 'focus', 'pad', 'arcade'],
]

const ALL_QUICK_PAGES: readonly MdrPageId[] = [...DOCK_GROUPS.flat(), 'settings']

function openQuickPage(id: string) {
  if (id === 'matrix') void openMatrix()
  else void mdrBridge.browser.openUrl(`mdr://${id}`)
}

const PREFIX_DEFS = [
  { key: '*', zh: '书签', en: 'Bookmarks' },
  { key: '%', zh: '标签页', en: 'Tabs' },
  { key: '^', zh: '历史', en: 'History' },
  { key: '/', zh: '命令', en: 'Commands' },
] as const

const WS_COLORS = ['#1A73E8', '#188038', '#8E24AA', '#E37400', '#D93025', '#00838F']
const HOME_SNAPSHOT_KEY = 'mdr.home.snapshot.v1'

interface CachedQuote {
  text: string
  from: string
}

interface HomeSnapshot {
  v: 1
  settings: MdrSettingsSnapshot
  books: BookShelfEntry[]
  dueCards: AnkiCard[]
  workspaces: CourseWorkspace[]
  quote?: CachedQuote | null
}

interface SuggestItem {
  title: string
  sub: string
  badge?: string
  run: () => void
}

interface CommandChain {
  id: string
  name: string
  hotkey?: string
  steps: { commandId: string; args?: Record<string, unknown> }[]
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const plusSvg = iconSvg('plus', 16)
const folderSvg = iconSvg('folder', 15)
const shelfSvg = iconSvg('library', 15)
const trashSvg = iconSvg('trash', 15)
const sunOutlineSvg = iconSvg('sun', 18)
const paperThemeSvg = iconSvg('paper', 17)
const copySvg = iconSvg('copy', 15)

const ZH_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const EN_DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const EN_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

const DEFAULT_SETTINGS_SNAPSHOT: MdrSettingsSnapshot = {
  theme: { ...DEFAULT_THEME_CONFIG },
  fonts: { ...DEFAULT_FONT_CONFIG },
  locale: 'zh',
  adaptiveTopbar: true,
  stripTrackingParams: true,
  hitokotoEnabled: true,
  hitokotoMode: 'daily',
  hitokotoSource: 'builtin',
  customFonts: [],
}

function normalizeTheme(theme?: Partial<MdrThemeConfig> | null): MdrThemeConfig {
  const m = theme?.mode as string | undefined
  const mode: MdrThemeMode = m === 'light' || m === 'dark' || m === 'paper' || m === 'auto' ? m : 'auto'
  return {
    mode,
    seedColor: theme?.seedColor ?? null,
    siteAccentColor: theme?.siteAccentColor ?? null,
  }
}

function readHomeSnapshot(): HomeSnapshot | null {
  try {
    const raw = localStorage.getItem(HOME_SNAPSHOT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<HomeSnapshot>
    if (parsed?.v !== 1 || !parsed.settings || typeof parsed.settings !== 'object') return null
    return {
      v: 1,
      settings: {
        ...DEFAULT_SETTINGS_SNAPSHOT,
        ...parsed.settings,
        theme: normalizeTheme(parsed.settings.theme),
        fonts: { ...DEFAULT_FONT_CONFIG, ...(parsed.settings.fonts ?? {}) },
      },
      books: Array.isArray(parsed.books) ? parsed.books.slice(0, 6) : [],
      dueCards: Array.isArray(parsed.dueCards) ? parsed.dueCards.slice(0, 25) : [],
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces.slice(0, 8) : [],
      quote: parsed.quote && typeof parsed.quote.text === 'string' ? parsed.quote : null,
    }
  } catch {
    return null
  }
}

function writeHomeSnapshot(snapshot: HomeSnapshot): void {
  try {
    const compact: HomeSnapshot = {
      v: 1,
      settings: snapshot.settings,
      books: snapshot.books.slice(0, 6),
      dueCards: snapshot.dueCards.slice(0, 25),
      workspaces: snapshot.workspaces.slice(0, 8),
      quote: snapshot.quote ?? null,
    }
    localStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify(compact))
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function parseFileUri(uri: string): string | null {
  const line = uri
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s && !s.startsWith('#'))
  if (!line || !/^file:\/\//i.test(line)) return null
  try {
    const decoded = decodeURIComponent(line.replace(/^file:\/\//i, ''))
    if (/^\/[a-zA-Z]:\//.test(decoded)) return decoded.slice(1)
    return decoded
  } catch {
    return null
  }
}

function resolveHomeTheme(mode: string | undefined): 'light' | 'dark' | 'paper' {
  if (mode === 'light' || mode === 'dark' || mode === 'paper') return mode
  return resolveMdrThemeMode('auto')
}

function openBookInReader(bookPath: string): void {
  if (/^https?:\/\//i.test(bookPath)) {
    void mdrBridge.browser.openUrl(`mdr://reader/?remote=${encodeURIComponent(bookPath)}`)
  } else {
    void mdrBridge.browser.openUrl(`mdr://reader/?path=${encodeURIComponent(bookPath)}`)
  }
}

function scheduleIdle(cb: () => void, timeout = 250): void {
  const ric = (window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback
  if (typeof ric === 'function') {
    ric(cb, { timeout })
  } else {
    window.setTimeout(cb, 32)
  }
}

function main() {
  // ── 0ms Synchronous Hydration from Cached Snapshot (ADR-0002 D5.5) ────────
  const cached = readHomeSnapshot()
  let settings: MdrSettingsSnapshot = cached?.settings ?? { ...DEFAULT_SETTINGS_SNAPSHOT }
  let books: BookShelfEntry[] = cached?.books ?? []
  let dueCards: AnkiCard[] = cached?.dueCards ?? []
  let workspaces: CourseWorkspace[] = cached?.workspaces ?? []
  let cachedQuote: CachedQuote | null = cached?.quote ?? null

  let cardFlipped = false
  let addingCard = false
  let addingWs = false
  let selectedWsColor = WS_COLORS[0]

  const zh = () => settings.locale === 'zh'
  const L = (z: string, e: string) => (zh() ? z : e)

  // Apply theme, fonts & locale synchronously before first paint to prevent FOUC
  setLocale(settings.locale)
  applyMdrTheme(normalizeTheme(settings.theme))
  applyMdrChromeColors(settings.chromeColors)
  applyMdrFonts(settings.fonts)
  document.title = `${zh() ? MDR_PAGE_META.home.titleZh : MDR_PAGE_META.home.titleEn} · mdr`

  const persistSnapshot = () => {
    writeHomeSnapshot({ v: 1, settings, books, dueCards, workspaces, quote: cachedQuote })
  }

  const app = document.getElementById('app')!
  app.className = 'mdr-app home-stage'

  const renderDockHtml = () =>
    DOCK_GROUPS.map(
      (group, gIdx) => `
        ${gIdx > 0 ? '<span class="home-dock-divider" aria-hidden="true"></span>' : ''}
        <div class="home-dock-group">
          ${group
            .map((id) => {
              const meta = MDR_PAGE_META[id]
              const label = zh() ? meta.titleZh : meta.titleEn
              return `
                <button type="button" class="home-dock-item" data-nav="${id}">
                  <span class="home-dock-glyph">${iconSvg(meta.icon, 18)}</span>
                  <span class="home-dock-label">${esc(label)}</span>
                </button>
              `
            })
            .join('')}
        </div>
      `,
    ).join('')

  app.innerHTML = `
    <div class="home-canvas" aria-hidden="true">
      <div class="home-grid"></div>
      <div class="home-aura"></div>
    </div>

    <div class="home-corner">
      <button type="button" class="home-corner-btn" id="btn-theme-cycle"></button>
      <button type="button" class="home-corner-btn" id="btn-settings" data-nav="settings" title="${L('设置', 'Settings')}" aria-label="${L('设置', 'Settings')}">${iconSvg('settings', 16)}</button>
    </div>

    <main class="home-shell">
      <div class="home-center-stack">
        <section class="home-hero">
          <div class="home-horology" aria-label="${L('当前时间', 'Current time')}">
            <div class="home-clock">
              <span id="clock-hh">--</span><span class="home-clock-colon" aria-hidden="true">:</span><span id="clock-mm">--</span>
            </div>
            <div class="home-date-line">
              <span id="clock-date"></span>
            </div>
          </div>

          <div class="home-omnibox-wrap">
            <form class="home-omnibox" id="home-search">
              <span class="home-search-icon">${iconSvg('search', 17)}</span>
              <span class="home-prefix-badge" id="prefix-badge" hidden></span>
              <input id="home-query" type="text" placeholder="${L('搜索或输入网址', 'Search or enter URL')}" autocomplete="off" autofocus />
              <div class="home-omnibox-right">
                <div class="home-prefix-hints" id="prefix-hints" role="group" aria-label="${L('检索前缀', 'Search filters')}">
                  ${PREFIX_DEFS.map(
                    (p) =>
                      `<button type="button" class="home-prefix-hint" data-prefix="${p.key}" title="${p.key} ${esc(L(p.zh, p.en))}">${p.key}</button>`,
                  ).join('')}
                </div>
                <span class="home-omnibox-sep" aria-hidden="true"></span>
                <button type="button" class="home-palette-btn" id="btn-palette" title="${L('命令面板', 'Command Palette')}" aria-label="${L('命令面板', 'Command Palette')}">${iconSvg('command', 15)}</button>
              </div>
            </form>
            <div class="home-omnibox-dropdown" id="home-dropdown" hidden></div>
          </div>

          <nav class="home-dock" id="home-dock" aria-label="MDR Apps">
            ${renderDockHtml()}
          </nav>
        </section>

        <section class="home-index" aria-label="${L('工作台', 'Workspace')}">
          <article class="home-col" id="card-reading"></article>
          <article class="home-col" id="card-anki"></article>
          <article class="home-col" id="card-workspaces"></article>
        </section>
      </div>

      <footer class="mdr-hitokoto home-footer" id="home-hitokoto"></footer>
    </main>

    <div class="home-drop-veil" aria-hidden="true">
      <div class="home-drop-pill" id="drop-pill">${L('释放以在阅读器中打开', 'Drop to open in Reader')}</div>
    </div>
  `

  // ── Live Sculptural Clock & Date (Minute-Aligned, Zero 1Hz Wakeup) ────────
  const hhEl = app.querySelector<HTMLElement>('#clock-hh')!
  const mmEl = app.querySelector<HTMLElement>('#clock-mm')!
  const dateEl = app.querySelector<HTMLElement>('#clock-date')!
  let clockTimer: number | null = null

  const updateClock = () => {
    const now = new Date()
    const hh = String(now.getHours()).padStart(2, '0')
    const mm = String(now.getMinutes()).padStart(2, '0')
    const dateStr = zh()
      ? `${ZH_DAYS[now.getDay()]} · ${now.getMonth() + 1}月${now.getDate()}日`
      : `${EN_DAYS[now.getDay()]} · ${EN_MONTHS[now.getMonth()]} ${now.getDate()}`
    if (hhEl.textContent !== hh) hhEl.textContent = hh
    if (mmEl.textContent !== mm) mmEl.textContent = mm
    if (dateEl.textContent !== dateStr) dateEl.textContent = dateStr
  }

  const scheduleClockTick = () => {
    if (clockTimer !== null) window.clearTimeout(clockTimer)
    const msToNextMin = 60_000 - (Date.now() % 60_000) + 50
    clockTimer = window.setTimeout(() => {
      updateClock()
      scheduleClockTick()
    }, msToNextMin)
  }

  updateClock()
  scheduleClockTick()
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      updateClock()
      scheduleClockTick()
    }
  })

  // ── Quiet Top-Right Theme Quick-Cycle ─────────────────────────────────────
  const themeBtn = app.querySelector<HTMLButtonElement>('#btn-theme-cycle')!

  const updateThemeButton = () => {
    const resolved = resolveHomeTheme(settings.theme.mode)
    if (resolved === 'dark') {
      themeBtn.innerHTML = iconSvg('moon', 16)
      themeBtn.title = L('深色 · 切换暖纸', 'Dark · Switch to Paper')
    } else if (resolved === 'paper') {
      themeBtn.innerHTML = paperThemeSvg
      themeBtn.title = L('暖纸 · 切换浅色', 'Paper · Switch to Light')
    } else {
      themeBtn.innerHTML = sunOutlineSvg
      themeBtn.title = L('浅色 · 切换深色', 'Light · Switch to Dark')
    }
    themeBtn.setAttribute('aria-label', themeBtn.title)
  }

  updateThemeButton()
  themeBtn.addEventListener('click', () => {
    void (async () => {
      const cur = await mdrBridge.settings.getTheme()
      const resolved = resolveHomeTheme(cur.mode)
      const order: MdrThemeMode[] = ['light', 'dark', 'paper']
      const nextMode = order[(order.indexOf(resolved) + 1) % order.length]
      const updated = await mdrBridge.settings.setTheme({ mode: nextMode })
      settings = { ...settings, theme: updated }
      applyMdrTheme(updated)
      updateThemeButton()
      persistSnapshot()
    })()
  })

  // ── Floating Glass Command Capsule: Pointer Sheen + Omnibox (* % ^ /) ────
  const searchForm = app.querySelector<HTMLFormElement>('#home-search')!
  const queryInput = app.querySelector<HTMLInputElement>('#home-query')!
  const prefixBadge = app.querySelector<HTMLElement>('#prefix-badge')!
  const prefixHintsEl = app.querySelector<HTMLElement>('#prefix-hints')!
  const dropdown = app.querySelector<HTMLElement>('#home-dropdown')!

  searchForm.addEventListener('pointermove', (e) => {
    const rect = searchForm.getBoundingClientRect()
    searchForm.style.setProperty('--mx', `${e.clientX - rect.left}px`)
    searchForm.style.setProperty('--my', `${e.clientY - rect.top}px`)
  })

  let suggestions: SuggestItem[] = []
  let activeIdx = 0
  let userMovedSelection = false
  let suggestSeq = 0

  const syncPrefixHintState = (activeMode: string | null) => {
    prefixHintsEl.querySelectorAll<HTMLButtonElement>('[data-prefix]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.prefix === activeMode)
    })
  }

  const renderDropdown = () => {
    if (!suggestions.length) {
      dropdown.hidden = true
      dropdown.innerHTML = ''
      return
    }
    activeIdx = Math.min(activeIdx, suggestions.length - 1)
    dropdown.hidden = false
    dropdown.innerHTML = suggestions
      .map(
        (s, i) => `
          <button type="button" class="home-suggest-item ${i === activeIdx ? 'selected' : ''}" data-sidx="${i}">
            <span class="home-suggest-main">
              <span class="home-suggest-title">${esc(s.title)}</span>
              <span class="home-suggest-sub">${esc(s.sub)}</span>
            </span>
            ${s.badge ? `<span class="home-suggest-badge">${esc(s.badge)}</span>` : ''}
          </button>
        `,
      )
      .join('')
  }

  const updateSuggestions = async () => {
    const seq = ++suggestSeq
    userMovedSelection = false
    const raw = queryInput.value
    const trimmed = raw.trimStart()
    const prefixMatch = /^([*%^/])\s*(.*)$/.exec(trimmed)

    if (!trimmed) {
      prefixBadge.hidden = true
      syncPrefixHintState(null)
      suggestions = []
      renderDropdown()
      return
    }

    if (prefixMatch) {
      const mode = prefixMatch[1]
      const q = prefixMatch[2].trim().toLowerCase()
      const def = PREFIX_DEFS.find((p) => p.key === mode)
      prefixBadge.textContent = def ? L(def.zh, def.en) : mode
      prefixBadge.hidden = false
      syncPrefixHintState(mode)

      const items: SuggestItem[] = []
      if (mode === '*') {
        const bms =
          (await mdrBridge.raw<{ title: string; url: string }[] | null>('browser.bookmarks', { query: q })) ?? []
        const list = bms.filter(
          (b) => !q || b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q),
        )
        for (const b of list.slice(0, 8)) {
          items.push({ title: b.title || b.url, sub: b.url, badge: '*', run: () => void mdrBridge.browser.openUrl(b.url) })
        }
      } else if (mode === '%') {
        const tabs = await mdrBridge.browser.tabs()
        for (const tab of tabs) {
          if (q && !tab.title.toLowerCase().includes(q) && !tab.url.toLowerCase().includes(q)) continue
          items.push({
            title: tab.title || tab.url,
            sub: tab.url,
            badge: tab.active ? L('当前', 'Active') : undefined,
            run: () => void mdrBridge.browser.runCommand('tab.focus', { tabId: tab.id }),
          })
        }
      } else if (mode === '^') {
        const hits = await mdrBridge.db.history.searchFts(q, 8)
        for (const h of hits) {
          items.push({
            title: h.title || h.url,
            sub: h.snippet || h.url,
            badge: L('历史', 'History'),
            run: () => void mdrBridge.browser.openUrl(h.url),
          })
        }
      } else if (mode === '/') {
        if (q && MATRIX_KEYWORDS.includes(q)) {
          items.push({
            title: L('打开 Matrix', 'Open Matrix'),
            sub: 'mdr://matrix',
            badge: L('聊天', 'Chat'),
            run: () => void openMatrix(),
          })
        }
        const musicMatch = /^music\s*(next|prev|pause|play|toggle|mute)?$/.exec(q)
        if (musicMatch) {
          const action = musicMatch[1] || 'toggle'
          const musicLabels: Record<string, [string, string]> = {
            toggle: ['播放 / 暂停音乐', 'Play / Pause Music'],
            play: ['播放音乐', 'Play Music'],
            pause: ['暂停音乐', 'Pause Music'],
            next: ['下一首', 'Next Track'],
            prev: ['上一首', 'Previous Track'],
            mute: ['静音切换', 'Toggle Mute'],
          }
          const [mz, me] = musicLabels[action] ?? ['媒体控制', 'Media Control']
          items.push({
            title: L(mz, me),
            sub: L('后台媒体控制', 'Background media'),
            badge: L('媒体', 'Media'),
            run: () => {
              void mdrBridge.browser.runCommand('music.control', { action })
              showToast(L(mz, me))
            },
          })
        }
        const [cmds, chains] = await Promise.all([
          mdrBridge.browser.commands(),
          mdrBridge.db.preferences.get<CommandChain[]>('mdr.command.chains', []),
        ])
        for (const ch of chains) {
          if (q && !ch.name.toLowerCase().includes(q)) continue
          items.push({
            title: ch.name,
            sub: `${ch.steps.length} ${L('步', 'steps')}`,
            badge: ch.hotkey || L('快捷动作', 'Action'),
            run: async () => {
              for (const st of ch.steps) await mdrBridge.browser.runCommand(st.commandId, st.args)
              showToast(ch.name)
            },
          })
        }
        for (const c of cmds) {
          if (q && !c.label.toLowerCase().includes(q) && !c.id.toLowerCase().includes(q)) continue
          items.push({
            title: c.label,
            sub: c.category,
            badge: c.shortcut,
            run: () => void mdrBridge.browser.runCommand(c.id),
          })
        }
      }

      if (seq !== suggestSeq) return
      suggestions = items.slice(0, 8)
      activeIdx = 0
      renderDropdown()
      return
    }

    prefixBadge.hidden = true
    syncPrefixHintState(null)
    const q = trimmed.toLowerCase()
    const items: SuggestItem[] = []
    for (const id of ALL_QUICK_PAGES) {
      const meta = MDR_PAGE_META[id]
      if (
        id.includes(q) ||
        (id === 'matrix' && MATRIX_KEYWORDS.includes(q)) ||
        meta.titleZh.toLowerCase().includes(q) ||
        meta.titleEn.toLowerCase().includes(q)
      ) {
        items.push({
          title: zh() ? meta.titleZh : meta.titleEn,
          sub: '',
          badge: L('页面', 'Page'),
          run: () => openQuickPage(id),
        })
      }
    }
    if (q.length >= 2) {
      const hits = await mdrBridge.db.history.searchFts(q, 4)
      for (const h of hits) {
        items.push({
          title: h.title || h.url,
          sub: h.url,
          badge: L('历史', 'History'),
          run: () => void mdrBridge.browser.openUrl(h.url),
        })
      }
    }
    if (seq !== suggestSeq) return
    suggestions = items.slice(0, 6)
    activeIdx = 0
    renderDropdown()
  }

  prefixHintsEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-prefix]')
    if (!btn) return
    const key = btn.dataset.prefix!
    const trimmed = queryInput.value.trimStart()
    const cur = /^([*%^/])\s*(.*)$/.exec(trimmed)
    if (cur && cur[1] === key) {
      queryInput.value = cur[2]
    } else if (cur) {
      queryInput.value = `${key} ${cur[2]}`
    } else {
      queryInput.value = trimmed ? `${key} ${trimmed}` : `${key} `
    }
    queryInput.focus()
    queryInput.setSelectionRange(queryInput.value.length, queryInput.value.length)
    void updateSuggestions()
  })

  queryInput.addEventListener('input', () => void updateSuggestions())
  queryInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (dropdown.hidden || !suggestions.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      userMovedSelection = true
      activeIdx = (activeIdx + 1) % suggestions.length
      renderDropdown()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      userMovedSelection = true
      activeIdx = (activeIdx - 1 + suggestions.length) % suggestions.length
      renderDropdown()
    } else if (e.key === 'Escape') {
      dropdown.hidden = true
    } else if (e.key === 'Enter' && (/^[*%^/]/.test(queryInput.value.trimStart()) || userMovedSelection)) {
      e.preventDefault()
      suggestions[activeIdx]?.run()
      dropdown.hidden = true
    }
  })

  dropdown.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-sidx]')
    if (!btn) return
    const idx = Number(btn.dataset.sidx)
    suggestions[idx]?.run()
    dropdown.hidden = true
  })

  document.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('.home-omnibox-wrap')) dropdown.hidden = true
  })

  searchForm.addEventListener('submit', (e) => {
    e.preventDefault()
    const q = queryInput.value.trim()
    if (!q) return
    if (/^[*%^/]/.test(q) && suggestions[activeIdx]) {
      suggestions[activeIdx].run()
      dropdown.hidden = true
      return
    }
    if (/^(https?|mdr|lab|chrome|file):\/\//i.test(q)) {
      void mdrBridge.browser.openUrl(q)
    } else if (/^[\w-]+(\.[\w-]+)+(\/|$)/i.test(q) && !/\s/.test(q)) {
      void mdrBridge.browser.openUrl(`https://${q}`)
    } else {
      void mdrBridge.browser.openUrl(`https://www.google.com/search?q=${encodeURIComponent(q)}`)
    }
  })

  app.querySelector('#btn-palette')!.addEventListener('click', () => {
    void mdrBridge.browser.openUrl('mdr://overlay')
  })

  app.addEventListener('click', (e) => {
    const navBtn = (e.target as Element).closest<HTMLElement>('[data-nav]')
    if (navBtn?.dataset.nav) openQuickPage(navBtn.dataset.nav)
  })

  // ── Continue Reading ──────────────────────────────────────────────────────
  const openLocalBookDialog = async () => {
    const path = await mdrBridge.fs.openFileDialog(['epub', 'pdf', 'md', 'txt', 'cbz', 'mobi', 'azw3', 'mht', 'mhtml'])
    if (path) {
      openBookInReader(path)
    } else {
      void mdrBridge.browser.openUrl('mdr://reader')
    }
  }

  const renderReadingCard = () => {
    const host = app.querySelector<HTMLElement>('#card-reading')!
    host.innerHTML = `
      <div class="home-col-head">
        <div class="home-col-heading">
          <h2 class="home-col-title">${L('继续阅读', 'Continue Reading')}</h2>
        </div>
        <div class="home-col-actions">
          <button type="button" class="home-col-icon" id="btn-open-book" title="${L('打开本地文件', 'Open file')}" aria-label="${L('打开本地文件', 'Open file')}">${folderSvg}</button>
          <button type="button" class="home-col-icon" id="btn-shelf" title="${L('书架', 'Shelf')}" aria-label="${L('书架', 'Shelf')}">${shelfSvg}</button>
        </div>
      </div>
      <div class="home-col-body">
        ${
          books.length
            ? books
                .slice(0, 3)
                .map((b) => {
                  const pct = Math.min(100, Math.max(0, Math.round((b.fraction || 0) * 100)))
                  return `
                    <button type="button" class="home-book-row" data-book-path="${esc(b.path)}" title="${esc(b.path)}">
                      <div class="home-book-meta">
                        <span class="home-book-title">${esc(b.title)}</span>
                        <span class="home-book-stats">
                          <span class="home-book-fmt">${esc(b.format)}</span>
                          <span class="home-book-pct">${pct}%</span>
                        </span>
                      </div>
                      <div class="home-progress"><span style="width:${pct}%"></span></div>
                    </button>
                  `
                })
                .join('')
            : `
              <div class="home-empty-editorial">
                <button type="button" class="home-empty-trigger" id="btn-empty-open" title="${L('拖入文件即可打开', 'Drop a file to open')}">
                  <span class="home-empty-primary">${L('暂无', 'Empty')}</span>
                </button>
              </div>
            `
        }
      </div>
    `

    host.querySelector('#btn-shelf')!.addEventListener('click', () => void mdrBridge.browser.openUrl('mdr://reader'))
    host.querySelector('#btn-open-book')!.addEventListener('click', () => void openLocalBookDialog())
    host.querySelector('#btn-empty-open')?.addEventListener('click', () => void openLocalBookDialog())
    host.querySelectorAll<HTMLButtonElement>('[data-book-path]').forEach((btn) => {
      btn.addEventListener('click', () => openBookInReader(btn.dataset.bookPath!))
    })
  }

  // ── Today's Review (SM-2 Lightweight Anki) ────────────────────────────────
  const gradeCurrentCard = async (grade: 1 | 2 | 3 | 4) => {
    const top = dueCards[0]
    if (!top) return
    await mdrBridge.db.anki.review(top.id, grade)
    cardFlipped = false
    dueCards = await mdrBridge.db.anki.listDue(25)
    renderAnkiCard()
    persistSnapshot()
  }

  const renderAnkiCard = () => {
    const host = app.querySelector<HTMLElement>('#card-anki')!
    const top = dueCards[0]

    host.innerHTML = `
      <div class="home-col-head">
        <div class="home-col-heading">
          <h2 class="home-col-title">${L('今日复习', "Today's Review")}</h2>
          ${dueCards.length > 0 ? `<span class="home-col-count">${dueCards.length}</span>` : ''}
        </div>
        <div class="home-col-actions">
          <button type="button" class="home-col-add ${addingCard ? 'open' : ''}" id="btn-add-card" title="${L('新建卡片', 'Add card')}" aria-label="${L('新建卡片', 'Add card')}">${plusSvg}</button>
        </div>
      </div>
      <div class="home-col-body">
        ${
          addingCard
            ? `
              <form class="home-inline-form" id="form-new-card">
                <input class="mdr-input" id="anki-deck" placeholder="${L('牌组', 'Deck')}" value="CS" />
                <input class="mdr-input" id="anki-front" placeholder="${L('问题', 'Question')}" required />
                <textarea class="mdr-textarea" id="anki-back" placeholder="${L('答案', 'Answer')}" required></textarea>
                <div class="mdr-row" style="justify-content:flex-end;gap:6px">
                  <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" id="btn-cancel-card">${L('取消', 'Cancel')}</button>
                  <button type="submit" class="mdr-btn mdr-btn-filled mdr-btn-sm">${L('保存', 'Save')}</button>
                </div>
              </form>
            `
            : top
              ? `
                <div class="home-anki-card ${cardFlipped ? 'flipped' : ''}" id="anki-flip" role="button" tabindex="0">
                  <div>
                    <div class="home-anki-meta">
                      <span class="home-anki-deck">${esc(top.deck || 'CS')}</span>
                    </div>
                    <div class="home-anki-front">${esc(top.front)}</div>
                    ${cardFlipped ? `<div class="home-anki-back">${esc(top.back)}</div>` : ''}
                  </div>
                </div>
                ${
                  cardFlipped
                    ? `
                      <div class="home-anki-grades" id="anki-grades">
                        <button type="button" data-grade="1">${L('重来', 'Again')}</button>
                        <button type="button" data-grade="2">${L('困难', 'Hard')}</button>
                        <button type="button" data-grade="3">${L('良好', 'Good')}</button>
                        <button type="button" data-grade="4">${L('简单', 'Easy')}</button>
                      </div>
                    `
                    : ''
                }
              `
              : `
                <div class="home-empty-editorial">
                  <button type="button" class="home-empty-trigger" id="btn-empty-anki" title="${L('新建卡片', 'Add card')}">
                    <span class="home-empty-primary">${L('暂无', 'None')}</span>
                  </button>
                </div>
              `
        }
      </div>
    `

    host.querySelector('#btn-add-card')!.addEventListener('click', () => {
      addingCard = !addingCard
      renderAnkiCard()
      if (addingCard) host.querySelector<HTMLInputElement>('#anki-front')?.focus()
    })

    host.querySelector('#btn-empty-anki')?.addEventListener('click', () => {
      addingCard = true
      renderAnkiCard()
      host.querySelector<HTMLInputElement>('#anki-front')?.focus()
    })

    if (addingCard) {
      host.querySelector('#btn-cancel-card')!.addEventListener('click', () => {
        addingCard = false
        renderAnkiCard()
      })
      host.querySelector('#form-new-card')!.addEventListener('submit', async (e) => {
        e.preventDefault()
        const deck = host.querySelector<HTMLInputElement>('#anki-deck')!.value.trim() || 'CS'
        const front = host.querySelector<HTMLInputElement>('#anki-front')!.value.trim()
        const back = host.querySelector<HTMLTextAreaElement>('#anki-back')!.value.trim()
        if (!front || !back) return
        const card: AnkiCard = {
          id: `anki_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          deck,
          front,
          back,
          ease: 2.5,
          intervalDays: 0,
          reps: 0,
          dueAt: Date.now(),
        }
        await mdrBridge.db.anki.upsert(card)
        addingCard = false
        cardFlipped = false
        dueCards = await mdrBridge.db.anki.listDue(25)
        renderAnkiCard()
        persistSnapshot()
        showToast(L('已添加卡片', 'Card added'))
      })
    } else if (top) {
      const flipEl = host.querySelector<HTMLElement>('#anki-flip')!
      const toggleFlip = () => {
        cardFlipped = !cardFlipped
        renderAnkiCard()
      }
      flipEl.addEventListener('click', toggleFlip)
      flipEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          toggleFlip()
        }
      })

      host.querySelector('#anki-grades')?.addEventListener('click', (e) => {
        const btn = (e.target as Element).closest<HTMLButtonElement>('[data-grade]')
        if (!btn) return
        void gradeCurrentCard(Number(btn.dataset.grade) as 1 | 2 | 3 | 4)
      })
    }
  }

  // ── Course Workspaces ─────────────────────────────────────────────────────
  const renderWorkspacesCard = () => {
    const host = app.querySelector<HTMLElement>('#card-workspaces')!
    host.innerHTML = `
      <div class="home-col-head">
        <div class="home-col-heading">
          <h2 class="home-col-title">${L('课程工作区', 'Workspaces')}</h2>
          ${workspaces.length > 0 ? `<span class="home-col-count">${workspaces.length}</span>` : ''}
        </div>
        <div class="home-col-actions">
          <button type="button" class="home-col-add ${addingWs ? 'open' : ''}" id="btn-add-ws" title="${L('新建课程工作区', 'New workspace')}" aria-label="${L('新建课程工作区', 'New workspace')}">${plusSvg}</button>
        </div>
      </div>
      <div class="home-col-body">
        ${
          addingWs
            ? `
              <form class="home-inline-form" id="form-new-ws">
                <input class="mdr-input" id="ws-name" placeholder="${L('名称', 'Name')}" required />
                <div class="home-color-dots" id="ws-colors">
                  ${WS_COLORS.map(
                    (c) =>
                      `<button type="button" class="home-color-dot ${c === selectedWsColor ? 'selected' : ''}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`,
                  ).join('')}
                </div>
                <div class="mdr-row" style="justify-content:flex-end;gap:6px">
                  <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" id="btn-cancel-ws">${L('取消', 'Cancel')}</button>
                  <button type="submit" class="mdr-btn mdr-btn-filled mdr-btn-sm">${L('保存', 'Save')}</button>
                </div>
              </form>
            `
            : workspaces.length
              ? workspaces
                  .slice(0, 4)
                  .map(
                    (w) => `
                      <div class="home-ws-row" data-ws-id="${esc(w.id)}" role="button" tabindex="0">
                        <div class="home-ws-left">
                          <span class="home-ws-dot" style="background:${esc(w.color || '#1A73E8')}"></span>
                          <span class="home-ws-name">${esc(w.name)}</span>
                        </div>
                        <div class="home-ws-right">
                          <span class="home-ws-meta">${w.tabs.length} ${L('页', 'tabs')}${w.books.length ? ` · ${w.books.length} ${L('书', 'books')}` : ''}</span>
                          <button type="button" class="home-ws-del" data-ws-del="${esc(w.id)}" title="${L('删除', 'Delete')}" aria-label="${L('删除', 'Delete')}">${trashSvg}</button>
                        </div>
                      </div>
                    `,
                  )
                  .join('')
              : `
                <div class="home-empty-editorial">
                  <button type="button" class="home-empty-trigger" id="btn-empty-ws" title="${L('新建课程工作区', 'New workspace')}">
                    <span class="home-empty-primary">${L('暂无', 'None')}</span>
                  </button>
                </div>
              `
        }
      </div>
    `

    host.querySelector('#btn-add-ws')!.addEventListener('click', () => {
      addingWs = !addingWs
      renderWorkspacesCard()
      if (addingWs) host.querySelector<HTMLInputElement>('#ws-name')?.focus()
    })

    host.querySelector('#btn-empty-ws')?.addEventListener('click', () => {
      addingWs = true
      renderWorkspacesCard()
      host.querySelector<HTMLInputElement>('#ws-name')?.focus()
    })

    if (addingWs) {
      host.querySelector('#btn-cancel-ws')!.addEventListener('click', () => {
        addingWs = false
        renderWorkspacesCard()
      })
      host.querySelector('#ws-colors')!.addEventListener('click', (e) => {
        const dot = (e.target as Element).closest<HTMLButtonElement>('[data-color]')
        if (!dot) return
        selectedWsColor = dot.dataset.color!
        host.querySelectorAll('.home-color-dot').forEach((d) => d.classList.toggle('selected', d === dot))
      })
      host.querySelector('#form-new-ws')!.addEventListener('submit', async (e) => {
        e.preventDefault()
        const name = host.querySelector<HTMLInputElement>('#ws-name')!.value.trim()
        if (!name) return
        const openTabs = await mdrBridge.browser.tabs()
        const tabs = openTabs
          .filter((t) => !t.url.startsWith('mdr://home'))
          .map((t) => ({ title: t.title, url: t.url }))
        const ws: CourseWorkspace = {
          id: `ws_${Date.now().toString(36)}`,
          name,
          color: selectedWsColor,
          tabs,
          books: books.slice(0, 2).map((b) => b.path),
          updatedAt: Date.now(),
        }
        await mdrBridge.db.workspaces.save(ws)
        addingWs = false
        workspaces = [...(await mdrBridge.db.workspaces.list())].sort((a, c) => c.updatedAt - a.updatedAt)
        renderWorkspacesCard()
        persistSnapshot()
        showToast(L(`已保存 ${name}`, `Saved ${name}`))
      })
    } else {
      const activateWorkspace = async (wsId: string) => {
        const ws = workspaces.find((w) => w.id === wsId)
        if (!ws) return
        const switched = await mdrBridge.raw<{ ok?: boolean } | null>('browser.workspaces.switch', {
          id: ws.id,
          tabs: ws.tabs,
          books: ws.books,
        })
        if (!switched?.ok) {
          for (const tab of ws.tabs) void mdrBridge.browser.openUrl(tab.url, { background: true })
          for (const bookPath of ws.books) {
            void mdrBridge.browser.openUrl(`mdr://reader/?path=${encodeURIComponent(bookPath)}`, { background: true })
          }
        }
        showToast(L(`已切换工作区：${ws.name}`, `Switched to ${ws.name}`))
      }

      host.querySelectorAll<HTMLElement>('[data-ws-id]').forEach((row) => {
        row.addEventListener('click', async (e) => {
          const delBtn = (e.target as Element).closest<HTMLElement>('[data-ws-del]')
          if (delBtn) {
            e.stopPropagation()
            await mdrBridge.db.workspaces.remove(delBtn.dataset.wsDel!)
            workspaces = [...(await mdrBridge.db.workspaces.list())].sort((a, c) => c.updatedAt - a.updatedAt)
            renderWorkspacesCard()
            persistSnapshot()
            return
          }
          await activateWorkspace(row.dataset.wsId!)
        })
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            void activateWorkspace(row.dataset.wsId!)
          }
        })
      })
    }
  }

  // ── Whole-Page Drag-and-Drop to Reader ────────────────────────────────────
  let dragDepth = 0
  const hasFilePayload = (dt: DataTransfer | null) =>
    Boolean(dt && (dt.types.includes('Files') || dt.types.includes('text/uri-list')))

  window.addEventListener('dragenter', (e) => {
    if (!hasFilePayload(e.dataTransfer)) return
    e.preventDefault()
    dragDepth++
    app.classList.add('dragover')
  })

  window.addEventListener('dragover', (e) => {
    if (!hasFilePayload(e.dataTransfer)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  })

  window.addEventListener('dragleave', () => {
    if (dragDepth <= 0) return
    dragDepth--
    if (dragDepth === 0) app.classList.remove('dragover')
  })

  window.addEventListener('drop', (e) => {
    if (!hasFilePayload(e.dataTransfer)) return
    dragDepth = 0
    app.classList.remove('dragover')

    const dt = e.dataTransfer
    const file = dt?.files?.[0] as (File & { path?: string }) | undefined
    // Not handled here, so the browser opens the dropped file itself.
    if (file && isWebArchive(file.name)) return
    e.preventDefault()
    if (file?.path) {
      openBookInReader(file.path)
      return
    }
    const uriText = dt?.getData('text/uri-list') || dt?.getData('text/plain') || ''
    const localPath = parseFileUri(uriText)
    if (localPath) {
      openBookInReader(localPath)
      return
    }
    const firstHttp = uriText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => /^https?:\/\//i.test(s))
    if (firstHttp) {
      void mdrBridge.browser.openUrl(`mdr://reader/?remote=${encodeURIComponent(firstHttp)}`)
      return
    }
    if (file) {
      showToast(L(`正在打开阅读器：${file.name}`, `Opening Reader: ${file.name}`))
      void mdrBridge.browser.openUrl('mdr://reader')
    }
  })

  // ── Keyboard Shortcuts (Anki 1-4 grade when flipped) ──────────────────────
  window.addEventListener('keydown', (e) => {
    const active = document.activeElement
    const inEditable =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable)
    if (inEditable) return

    if (cardFlipped && !addingCard && dueCards.length > 0 && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault()
      void gradeCurrentCard(Number(e.key) as 1 | 2 | 3 | 4)
    }
  })

  // ── Immediate Frame-0 Paint of Cards & Cached Hitokoto ────────────────────
  renderReadingCard()
  renderAnkiCard()
  renderWorkspacesCard()

  const hitokotoEl = app.querySelector<HTMLElement>('#home-hitokoto')!
  if (settings.hitokotoEnabled && cachedQuote?.text) {
    hitokotoEl.hidden = false
    hitokotoEl.innerHTML = `
      <button type="button" class="mdr-quote-btn" data-hitokoto-cycle title="${L('点击换一句', 'Click for next quote')}">
        <span>「${esc(cachedQuote.text)}」</span>
        <span class="mdr-quote-from">— ${esc(cachedQuote.from)}</span>
      </button>
      <button type="button" class="mdr-icon-btn mdr-quote-copy" data-hitokoto-copy title="${L('复制', 'Copy')}">${copySvg}</button>
    `
  } else {
    hitokotoEl.hidden = true
  }

  let hitokotoHandle: HitokotoFooterHandle | null = null
  let hitokotoMounting = false

  const syncRenderedQuoteCache = () => {
    if (!settings.hitokotoEnabled) {
      cachedQuote = null
      persistSnapshot()
      return
    }
    const textSpan = hitokotoEl.querySelector<HTMLElement>('.mdr-quote-btn > span:first-child')
    const fromSpan = hitokotoEl.querySelector<HTMLElement>('.mdr-quote-from')
    const rawText = textSpan?.textContent?.trim() ?? ''
    const cleanText = rawText.replace(/^「|」$/g, '').trim()
    const cleanFrom = (fromSpan?.textContent ?? '').replace(/^—\s*/, '').trim()
    if (cleanText) {
      cachedQuote = { text: cleanText, from: cleanFrom }
      persistSnapshot()
    }
  }

  const mountDeferredHitokoto = async (forceCycle = false) => {
    if (hitokotoHandle || hitokotoMounting) return
    hitokotoMounting = true
    try {
      const { mountHitokotoFooter } = await import('@shared/hitokoto')
      const observer = new MutationObserver(() => syncRenderedQuoteCache())
      observer.observe(hitokotoEl, { childList: true })
      hitokotoHandle = mountHitokotoFooter(hitokotoEl, settings)
      await hitokotoHandle.ready
      if (forceCycle) await hitokotoHandle.refresh(true)
      syncRenderedQuoteCache()
    } finally {
      hitokotoMounting = false
    }
  }

  // Handle early clicks on the instant-hydrated Hitokoto footer before idle mount completes
  hitokotoEl.addEventListener('click', (e) => {
    if (hitokotoHandle) return
    const target = e.target as Element | null
    if (!target) return
    if (target.closest('[data-hitokoto-copy]') && cachedQuote) {
      void mdrBridge.fs.copyText(`「${cachedQuote.text}」— ${cachedQuote.from}`)
      showToast(L('已复制', 'Copied'))
      return
    }
    if (target.closest('[data-hitokoto-cycle]')) {
      void mountDeferredHitokoto(true)
    }
  })

  const applyLocaleDependentUi = () => {
    queryInput.placeholder = L('搜索或输入网址', 'Search or enter URL')
    const settingsBtn = app.querySelector<HTMLButtonElement>('#btn-settings')
    if (settingsBtn) {
      settingsBtn.title = L('设置', 'Settings')
      settingsBtn.setAttribute('aria-label', settingsBtn.title)
    }
    const paletteBtn = app.querySelector<HTMLButtonElement>('#btn-palette')
    if (paletteBtn) {
      paletteBtn.title = L('命令面板', 'Command Palette')
      paletteBtn.setAttribute('aria-label', L('命令面板', 'Command Palette'))
    }
    const dropPill = app.querySelector<HTMLElement>('#drop-pill')
    if (dropPill) dropPill.textContent = L('释放以在阅读器中打开', 'Drop to open in Reader')
    prefixHintsEl.querySelectorAll<HTMLButtonElement>('[data-prefix]').forEach((btn) => {
      const def = PREFIX_DEFS.find((p) => p.key === btn.dataset.prefix)
      if (def) btn.title = `${def.key} ${L(def.zh, def.en)}`
    })
    const dockEl = app.querySelector<HTMLElement>('#home-dock')
    if (dockEl) dockEl.innerHTML = renderDockHtml()
    renderReadingCard()
    if (!addingCard) renderAnkiCard()
    if (!addingWs) renderWorkspacesCard()
  }

  // ── Deferred Non-Blocking RPC Refresh After First Frame Paints ────────────
  const initialBooksKey = JSON.stringify(books.slice(0, 3))
  const initialCardsKey = JSON.stringify(dueCards.slice(0, 3))
  const initialWsKey = JSON.stringify(workspaces.slice(0, 4))

  requestAnimationFrame(() => {
    app.classList.add('home-ready')

    // Run settings boot + all 3 DB queries in parallel without blocking paint
    const bootPromise = bootMdrPage('home').then((freshSettings) => {
      const localeChanged = freshSettings.locale !== settings.locale
      settings = freshSettings
      updateThemeButton()
      updateClock()
      if (localeChanged) applyLocaleDependentUi()
      if (hitokotoHandle) void hitokotoHandle.update(freshSettings)
      persistSnapshot()
    })

    const dataPromise = Promise.all([
      mdrBridge.db.books.list(),
      mdrBridge.db.anki.listDue(25),
      mdrBridge.db.workspaces.list(),
    ]).then(([b, d, w]) => {
      const nextBooks = [...b].sort((a, c) => c.lastRead - a.lastRead)
      const nextWs = [...w].sort((a, c) => c.updatedAt - a.updatedAt)
      const booksChanged = JSON.stringify(nextBooks.slice(0, 3)) !== initialBooksKey
      const cardsChanged = JSON.stringify(d.slice(0, 3)) !== initialCardsKey
      const wsChanged = JSON.stringify(nextWs.slice(0, 4)) !== initialWsKey

      books = nextBooks
      dueCards = d
      workspaces = nextWs

      if (booksChanged) renderReadingCard()
      if (cardsChanged && !addingCard) renderAnkiCard()
      if (wsChanged && !addingWs) renderWorkspacesCard()
      persistSnapshot()
    })

    // Defer Hitokoto RPC/network fetch to idle callback after settings settle
    void Promise.allSettled([bootPromise, dataPromise]).then(() => {
      scheduleIdle(() => void mountDeferredHitokoto(), 250)
    })
  })

  // ── Live Settings Sync (Theme, Locale, Hitokoto) ──────────────────────────
  mdrBridge.on<MdrSettingsSnapshot>('settings:changed', (next) => {
    const localeChanged = next.locale !== settings.locale
    settings = next
    if (hitokotoHandle) {
      void hitokotoHandle.update(next).then(syncRenderedQuoteCache)
    } else if (!next.hitokotoEnabled) {
      hitokotoEl.hidden = true
      cachedQuote = null
    }
    updateThemeButton()
    updateClock()
    if (localeChanged) applyLocaleDependentUi()
    persistSnapshot()
  })

  mdrBridge.on<{ toolbar?: string }>('theme:chromeColors', (colors) => {
    if (colors?.toolbar) {
      settings = { ...settings, chromeColors: { ...(settings.chromeColors ?? {}), ...colors } }
      applyMdrChromeColors(colors)
      persistSnapshot()
    }
  })
}

main()
