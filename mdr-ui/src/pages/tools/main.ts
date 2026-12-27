import './style.css'
import { bootMdrPage, createTopbar, getLocale } from '@shared/index'
import { mountCronTimestamp, mountDiff, mountEncoders, mountFormat, mountHash, mountJwt } from './dev-tools'
import { mountImageConvert, mountPdf, mountQr } from './media-tools'
import { mountCalc, mountPlotter } from './calc-plot'

const isZh = () => getLocale() === 'zh'

interface ToolDef {
  id: string
  zh: string
  en: string
  mount: (root: HTMLElement) => () => void
}

const TOOLS: ToolDef[] = [
  { id: 'encoders', zh: '编解码', en: 'Encoders', mount: mountEncoders },
  { id: 'jwt', zh: 'JWT 解析', en: 'JWT', mount: mountJwt },
  { id: 'format', zh: 'JSON/YAML/TOML', en: 'Format', mount: mountFormat },
  { id: 'cron', zh: 'Cron & 时间戳', en: 'Cron & Time', mount: mountCronTimestamp },
  { id: 'diff', zh: '文本 Diff', en: 'Text Diff', mount: mountDiff },
  { id: 'hash', zh: '哈希校验', en: 'Hash', mount: mountHash },
  { id: 'qr', zh: '二维码', en: 'QR Code', mount: mountQr },
  { id: 'pdf', zh: 'PDF', en: 'PDF', mount: mountPdf },
  { id: 'image', zh: '图片', en: 'Image', mount: mountImageConvert },
  { id: 'calc', zh: '算草本', en: 'Calc Pad', mount: mountCalc },
  { id: 'plot', zh: '函数绘图', en: 'Plotter', mount: mountPlotter },
]

async function main() {
  await bootMdrPage('tools')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  app.appendChild(createTopbar({ pageId: 'tools' }))

  const mainEl = document.createElement('main')
  mainEl.className = 'mdr-container'
  mainEl.innerHTML = `
    <div class="tools-shell">
      <nav class="tools-nav" id="tools-nav"></nav>
      <section class="mdr-panel tools-work" id="tools-work"></section>
    </div>
  `
  app.appendChild(mainEl)

  const navEl = document.getElementById('tools-nav')!
  const workEl = document.getElementById('tools-work')!
  const TOOL_KEY = 'mdr_tools_active'
  let savedTool = ''
  try {
    savedTool = localStorage.getItem(TOOL_KEY) || ''
  } catch {
    // ignore
  }
  let activeId = TOOLS.find((t) => t.id === savedTool)?.id ?? TOOLS[0].id
  let cleanup: (() => void) | null = null

  function selectTool(id: string) {
    cleanup?.()
    cleanup = null
    activeId = id
    try {
      localStorage.setItem(TOOL_KEY, id)
    } catch {
      // ignore
    }
    renderNav()
    const def = TOOLS.find((t) => t.id === id) ?? TOOLS[0]
    workEl.innerHTML = ''
    cleanup = def.mount(workEl)
  }

  function renderNav() {
    navEl.innerHTML = TOOLS.map(
      (t) => `<button class="tools-nav-btn ${t.id === activeId ? 'active' : ''}" data-tid="${t.id}">${isZh() ? t.zh : t.en}</button>`,
    ).join('')
    navEl.querySelectorAll<HTMLButtonElement>('[data-tid]').forEach((b) => {
      b.addEventListener('click', () => selectTool(b.dataset.tid!))
    })
  }

  selectTool(activeId)
}

void main()
