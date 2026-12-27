import './style.css'
import { bootMdrPage, createTopbar, getLocale } from '@shared/index'
import { mountDisplayTest, mountKeyboardTest } from './display-kbd'
import { mountAvCheck, mountGamepadTest, mountMouseTest } from './input-av'

const isZh = () => getLocale() === 'zh'

const TABS = [
  { id: 'display', zh: '屏幕', en: 'Display', mount: mountDisplayTest },
  { id: 'keyboard', zh: '键盘', en: 'Keyboard', mount: mountKeyboardTest },
  { id: 'mouse', zh: '鼠标', en: 'Mouse', mount: mountMouseTest },
  { id: 'gamepad', zh: '手柄', en: 'Gamepad', mount: mountGamepadTest },
  { id: 'av', zh: '音视频', en: 'A/V', mount: mountAvCheck },
] as const

async function main() {
  await bootMdrPage('hw')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  app.appendChild(createTopbar({ pageId: 'hw' }))

  const mainEl = document.createElement('main')
  mainEl.className = 'mdr-container'
  mainEl.innerHTML = `
    <div class="mdr-tabs" id="hw-tabs" style="margin-bottom:16px"></div>
    <div id="hw-body"></div>
  `
  app.appendChild(mainEl)

  const tabsEl = document.getElementById('hw-tabs')!
  const bodyEl = document.getElementById('hw-body')!
  const HW_TAB_KEY = 'mdr_hw_tab'
  let savedTab = ''
  try {
    savedTab = localStorage.getItem(HW_TAB_KEY) || ''
  } catch {
    // ignore
  }
  let active: string = TABS.find((t) => t.id === savedTab)?.id ?? 'display'
  let cleanup: (() => void) | null = null

  function select(id: string) {
    cleanup?.()
    cleanup = null
    active = id
    try {
      localStorage.setItem(HW_TAB_KEY, id)
    } catch {
      // ignore
    }
    renderTabs()
    bodyEl.innerHTML = ''
    const tab = TABS.find((t) => t.id === id) ?? TABS[0]
    cleanup = tab.mount(bodyEl)
  }

  function renderTabs() {
    tabsEl.innerHTML = TABS.map(
      (t) => `<button class="mdr-tab ${t.id === active ? 'active' : ''}" data-t="${t.id}">${isZh() ? t.zh : t.en}</button>`,
    ).join('')
    tabsEl.querySelectorAll<HTMLButtonElement>('[data-t]').forEach((b) => {
      b.addEventListener('click', () => select(b.dataset.t!))
    })
  }

  select(active)
}

void main()
