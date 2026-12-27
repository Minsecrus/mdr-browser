import './overlay.css'
import { mountMdrHub } from './hub'
import { MATRIX_KEYWORDS, openMatrix, shareToMatrix } from '@shared/matrix-actions'
import {
  MDR_PAGE_META,
  bootMdrPage,
  iconSvg,
  mdrBridge,
  showToast,
  type MdrPageId,
  type MdrShaderPreset,
} from '@shared/index'

interface PaletteItem {
  id: string
  title: string
  subtitle?: string
  category: string
  shortcut?: string
  keywords?: string
  /** Returning false keeps the palette open so validation feedback stays visible. */
  run: () => void | Promise<void | boolean>
}

interface CommandChain {
  id: string
  name: string
  hotkey?: string
  steps: { commandId: string; args?: Record<string, unknown> }[]
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function fuzzyMatch(query: string, text: string): { score: number; indices: number[] } | null {
  if (!query) return { score: 0, indices: [] }
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  let qi = 0
  let score = 0
  let consecutive = 0
  const indices: number[] = []

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      indices.push(ti)
      const boundary = ti === 0 || /[\s/._:-]/.test(t[ti - 1])
      score += 10 + (boundary ? 14 : 0) + consecutive * 6
      consecutive++
      qi++
    } else {
      consecutive = 0
    }
  }
  if (qi < q.length) return null
  score -= (t.length - q.length) * 0.15
  return { score, indices }
}

function highlightText(text: string, indices: number[]): string {
  if (!indices.length) return esc(text)
  const set = new Set(indices)
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = esc(text[i])
    out += set.has(i) ? `<mark>${ch}</mark>` : ch
  }
  return out
}

function closeOverlay() {
  void mdrBridge.raw('overlay.close', {})
  window.close()
}

async function dispatchPage(action: string, payload: Record<string, unknown> = {}) {
  try {
    await mdrBridge.raw('page.executeAction', { action, payload, payloadJson: JSON.stringify(payload) })
  } catch {
    await mdrBridge.browser.runCommand('page.dispatch', { action, payload })
  }
}

async function main() {
  if (new URLSearchParams(window.location.search).get('mode') === 'hub') {
    await mountMdrHub(document.getElementById('app')!)
    return
  }

  const settings = await bootMdrPage('overlay')
  const L = (zh: string, en: string) => (settings.locale === 'zh' ? zh : en)

  const [nativeCommands, chains] = await Promise.all([
    mdrBridge.browser.commands(),
    mdrBridge.db.preferences.get<CommandChain[]>('mdr.command.chains', []),
  ])

  let batchCaptureMode = false

  const buildCommandCatalog = (): PaletteItem[] => {
    const items: PaletteItem[] = []
    const seen = new Set<string>()
    const add = (it: PaletteItem) => {
      if (seen.has(it.id)) return
      seen.add(it.id)
      items.push(it)
    }

    // Music remote controls
    for (const [act, zh, en] of [
      ['toggle', '播放 / 暂停音乐', 'Play / Pause Music'],
      ['next', '下一首', 'Next Track'],
      ['prev', '上一首', 'Previous Track'],
      ['pause', '暂停音乐', 'Pause Music'],
      ['mute', '静音切换', 'Toggle Mute'],
    ] as const) {
      add({
        id: `music.${act}`,
        title: L(zh, en),
        category: L('媒体', 'Media'),
        keywords: `/music music audio media ${act}`,
        run: () => mdrBridge.browser.runCommand('music.control', { action: act }),
      })
    }

    // Custom Command Chains
    for (const ch of chains) {
      add({
        id: `chain:${ch.id}`,
        title: ch.name,
        subtitle: `${ch.steps.length} ${L('步', 'steps')}`,
        category: L('快捷动作', 'Action'),
        shortcut: ch.hotkey || undefined,
        keywords: `chain macro ${ch.name}`,
        run: async () => {
          for (const st of ch.steps) await mdrBridge.browser.runCommand(st.commandId, st.args)
        },
      })
    }

    // Screenshots & Capture
    const catCap = L('截图录屏', 'Capture')
    const catPage = L('页面', 'Page')
    const catUx = L('检查', 'Inspect')
    const catWin = L('窗口', 'Window')
    add({
      id: 'capture.full',
      title: L('截取整页长图', 'Capture Full Page'),
      category: catCap,
      shortcut: 'Alt+Shift+1',
      keywords: 'screenshot full page png 长图',
      run: () => void mdrBridge.browser.capture('full', 'png'),
    })
    add({
      id: 'capture.visible',
      title: L('截取可见区域', 'Capture Visible Area'),
      category: catCap,
      shortcut: 'Alt+Shift+3',
      keywords: 'screenshot visible viewport',
      run: () => void mdrBridge.browser.capture('visible', 'png'),
    })
    add({
      id: 'capture.area',
      title: L('区域 / 手绘截图', 'Area / Freehand Screenshot'),
      category: catCap,
      shortcut: 'Alt+Shift+4',
      keywords: 'screenshot area lasso freehand element dom 区域 手绘 截图',
      run: () => void mdrBridge.browser.capture('area', 'png'),
    })
    add({
      id: 'record.open',
      title: L('屏幕录制', 'Screen Recorder'),
      category: catCap,
      shortcut: 'Alt+Shift+5',
      keywords: 'record screen video mp4 webm gif side sheet 录屏 录制',
      run: () => void mdrBridge.browser.capture('openRecord', 'png'),
    })
    add({
      id: 'record.region',
      title: L('区域 / 手绘录屏', 'Record Selected Area'),
      category: catCap,
      keywords: 'record area region lasso freehand 区域录屏 手绘录屏',
      run: () => void mdrBridge.browser.capture('recordArea', 'png'),
    })
    add({
      id: 'record.timelapse',
      title: L('延时录屏', 'Timelapse Recording'),
      category: catCap,
      keywords: 'record timelapse speed interval fast 超高倍速 抽帧 延时 录屏',
      run: () => void mdrBridge.browser.capture('timelapseArea', 'png'),
    })
    add({
      id: 'capture.pdf',
      title: L('导出整页为 PDF', 'Export Full Page PDF'),
      category: catCap,
      keywords: 'screenshot pdf print',
      run: () => void mdrBridge.browser.capture('full', 'pdf'),
    })
    add({
      id: 'capture.allTabs',
      title: L('截取所有标签页', 'Capture All Open Tabs'),
      category: catCap,
      keywords: 'batch screenshot all tabs',
      run: () => void mdrBridge.browser.capture('allTabs', 'png'),
    })
    add({
      id: 'capture.batchUrls',
      title: L('批量网页截图…', 'Batch Capture URLs…'),
      category: catCap,
      keywords: 'batch screenshot urls list',
      run: () => {
        batchCaptureMode = true
        renderBatchModal()
      },
    })

    // Page & Reading
    add({
      id: 'toggle.readerMode',
      title: L('阅读模式', 'Reader View'),
      category: catPage,
      shortcut: 'Alt+R',
      keywords: 'reader safari article clean',
      run: () => dispatchPage('readerView', { toggle: true }),
    })
    add({
      id: 'toggle.focusRuler',
      title: L('阅读聚焦尺', 'Reading Focus Ruler'),
      category: catPage,
      keywords: 'ruler focus mask reading',
      run: () => dispatchPage('focusRuler', { toggle: true }),
    })
    add({
      id: 'toggle.bilingual',
      title: L('双语翻译当前页', 'Bilingual Page Translation'),
      category: catPage,
      keywords: 'translate bilingual language',
      run: () => dispatchPage('translateBilingual', { toggle: true }),
    })
    add({
      id: 'page.smartCopy',
      title: L('复制 Markdown 链接或表格', 'Copy Markdown Link or Table'),
      category: catPage,
      shortcut: 'Ctrl+Shift+C',
      keywords: 'copy markdown link table tsv',
      run: () => dispatchPage('smartCopy', {}),
    })
    add({
      id: 'page.saveSingleFile',
      title: L('保存离线网页', 'Save Offline Webpage'),
      category: catPage,
      keywords: 'offline archive singlefile html',
      run: () => dispatchPage('saveSingleFile', {}),
    })
    add({
      id: 'page.assetExtractor',
      title: L('提取页面资源', 'Extract Page Assets'),
      category: catPage,
      keywords: 'assets images svg fonts video download 素材',
      run: () => dispatchPage('assetExtractor', { enabled: true }),
    })
    add({
      id: 'toggle.godMode',
      title: L('解除复制与右键限制', 'Unlock Copy & Right-Click'),
      category: catPage,
      shortcut: 'Alt+G',
      keywords: 'god mode copy unlock contextmenu 上帝模式',
      run: () => mdrBridge.browser.runCommand('toggle.godMode'),
    })
    add({
      id: 'page.distraction',
      title: L('隐藏页面元素', 'Hide Page Element'),
      category: catPage,
      keywords: 'hide ad popup modal distraction control writable web 消除干扰',
      run: () => dispatchPage('distractionPicker', { enabled: true }),
    })
    add({
      id: 'page.tearOff',
      title: L('悬浮弹出网页元素', 'Float Page Element'),
      category: catPage,
      keywords: 'pip tear off dom float window 撕下',
      run: () => dispatchPage('tearOffPicker', { enabled: true }),
    })
    add({
      id: 'page.physics',
      title: L('重力彩蛋模式', 'Gravity Playground'),
      category: catPage,
      shortcut: 'Ctrl+Alt+Shift+P',
      keywords: 'physics gravity destroy smash easter egg dom 物理',
      run: () => dispatchPage('physicsDestruction', { toggle: true }),
    })

    // UI / UX Toolbox
    add({
      id: 'ux.eyeDropper',
      title: L('屏幕取色器', 'Color Picker'),
      category: catUx,
      keywords: 'color picker eyedropper oklch hex rgb hsl',
      run: () => dispatchPage('eyeDropper', {}),
    })
    add({
      id: 'ux.tokens',
      title: L('提取页面样式', 'Extract Page Styles'),
      category: catUx,
      keywords: 'design tokens palette typography',
      run: () => dispatchPage('extractDesignTokens', { showDrawer: true }),
    })
    add({
      id: 'ux.redline',
      title: L('间距标尺', 'Spacing Ruler'),
      category: catUx,
      keywords: 'redline figma spacing box model ruler 红线',
      run: () => dispatchPage('redline', { toggle: true }),
    })
    add({
      id: 'ux.a11y',
      title: L('对比度与可访问性检查', 'Accessibility Audit'),
      category: catUx,
      keywords: 'a11y wcag apca contrast aria 无障碍',
      run: () => dispatchPage('a11yAudit', { toggle: true }),
    })
    add({
      id: 'ux.tabOrder',
      title: L('键盘焦点顺序', 'Keyboard Focus Order'),
      category: catUx,
      keywords: 'tab order focus map keyboard 焦点路径',
      run: () => dispatchPage('tabOrder', { toggle: true }),
    })
    add({
      id: 'ux.easing',
      title: L('缓动曲线编辑器', 'Easing Curve Editor'),
      category: catUx,
      keywords: 'easing cubic bezier spring motion',
      run: () => dispatchPage('easingEditor', { toggle: true }),
    })

    // Speed, Filters, Views
    for (const rate of [0.25, 0.5, 1.0, 2.0, 5.0]) {
      add({
        id: `dilation.${rate}`,
        title: `${L('页面倍速', 'Page Speed')} ${rate}×`,
        category: catPage,
        keywords: `time dilation speed slow motion 时间膨胀 ${rate}`,
        run: () => void mdrBridge.browser.setDilation(rate),
      })
    }

    const shaders: [MdrShaderPreset, string, string][] = [
      ['none', '关闭滤镜', 'Filter: Off'],
      ['eink', '滤镜：墨水屏', 'Filter: E-Ink'],
      ['crt', '滤镜：复古扫描线', 'Filter: CRT'],
      ['frosted', '滤镜：磨砂玻璃', 'Filter: Frosted Glass'],
      ['warm-paper', '滤镜：暖纸护眼', 'Filter: Warm Paper'],
      ['protanopia', '滤镜：红色盲模拟', 'Filter: Protanopia Sim'],
      ['daltonize-deutan', '滤镜：色觉辅助', 'Filter: Color Aid'],
    ]
    for (const [preset, zh, en] of shaders) {
      add({
        id: `shader.${preset}`,
        title: L(zh, en),
        category: L('滤镜', 'Filter'),
        keywords: `sksl shader filter 着色器 ${preset}`,
        run: () => mdrBridge.browser.setShader(preset, 1.0),
      })
    }

    add({
      id: 'toggle.hud',
      title: L('性能浮窗', 'Performance Overlay'),
      category: catWin,
      keywords: 'fps hud heap performance 游戏',
      run: () => mdrBridge.browser.runCommand('toggle.hud'),
    })
    add({
      id: 'toggle.splitView',
      title: L('左右分屏', 'Split View'),
      category: catWin,
      keywords: 'split view dual pane',
      run: () => mdrBridge.browser.runCommand('toggle.splitView'),
    })
    add({
      id: 'toggle.multiViewport',
      title: L('双屏同步滚动', 'Desktop & Mobile Sync'),
      category: catWin,
      keywords: 'responsive mobile desktop sync viewport 多视口',
      run: () => mdrBridge.browser.runCommand('toggle.multiViewport'),
    })
    add({
      id: 'open.glance',
      title: L('浮窗速览链接', 'Quick Link Preview'),
      category: catWin,
      keywords: 'glance preview overlay',
      run: () => mdrBridge.browser.runCommand('open.glance'),
    })
    add({
      id: 'open.containers',
      title: L('多账号分组管理', 'Manage Account Groups'),
      category: catWin,
      keywords: 'containers profile isolation cookie 容器',
      run: () => mdrBridge.browser.openUrl('mdr://settings/#containers'),
    })
    add({
      id: 'toggle.compactMode',
      title: L('紧凑模式', 'Compact Mode'),
      category: catWin,
      shortcut: 'Alt+Shift+C',
      keywords: 'compact mode immersive hide toolbar vertical tabs zen arc',
      run: () => mdrBridge.browser.runCommand('toggle.compactMode'),
    })
    add({
      id: 'toggle.verticalTabs',
      title: L('垂直标签栏', 'Vertical Tabs'),
      category: catWin,
      shortcut: 'Alt+Shift+V',
      keywords: 'vertical tabs sidebar tab strip',
      run: () => mdrBridge.browser.runCommand('toggle.verticalTabs'),
    })
    add({
      id: 'shields.toggleGlobal',
      title: L('开关广告与追踪拦截', 'Toggle Ad & Tracker Blocker'),
      category: L('隐私', 'Privacy'),
      keywords: 'shields adblock blocker tracker privacy easylist 护盾',
      run: () => mdrBridge.browser.runCommand('toggle.shields'),
    })
    add({
      id: 'shields.settings',
      title: L('拦截规则与日志', 'Blocker Rules & Log'),
      category: L('隐私', 'Privacy'),
      keywords: 'shields rules log allowlist adblock 护盾',
      run: () => mdrBridge.browser.openUrl('mdr://settings/#shields'),
    })
    add({
      id: 'memory.sleepInactive',
      title: L('休眠闲置标签页', 'Sleep Inactive Tabs'),
      category: L('性能', 'Performance'),
      keywords: 'memory saver sleep tabs discard ram',
      run: () => mdrBridge.browser.runCommand('memory.sleepInactive'),
    })
    add({
      id: 'sync.open',
      title: L('多端同步', 'Multi-Device Sync'),
      category: L('同步', 'Sync'),
      keywords: 'sync webdav github s3 r2 obsidian markdown e2ee byos',
      run: () => mdrBridge.browser.openUrl('mdr://sync'),
    })
    add({
      id: 'sync.qrHandoff',
      title: L('扫码接力到手机', 'Send to Phone via QR'),
      category: L('同步', 'Sync'),
      keywords: 'qr code mobile handoff phone share lan',
      run: () => mdrBridge.browser.openUrl('mdr://sync/#mobile'),
    })

    add({
      id: 'matrix.open',
      title: L('打开 Matrix', 'Open Matrix'),
      category: L('聊天', 'Chat'),
      keywords: MATRIX_KEYWORDS,
      run: openMatrix,
    })
    add({
      id: 'matrix.share',
      title: L('将当前网页分享到 Matrix', 'Share Page to Matrix'),
      subtitle: L('选择会话后确认发送', 'Choose a chat and confirm before sending'),
      category: L('聊天', 'Chat'),
      keywords: 'matrix share link draft 分享 链接 草稿 矩阵',
      run: () => shareToMatrix(),
    })

    // All mdr://* internal pages
    for (const id of Object.keys(MDR_PAGE_META) as MdrPageId[]) {
      if (id === 'overlay' || id === 'matrix') continue
      const meta = MDR_PAGE_META[id]
      add({
        id: `page.mdr.${id}`,
        title: `${L('打开', 'Open')} ${settings.locale === 'zh' ? meta.titleZh : meta.titleEn}`,
        category: L('页面', 'Page'),
        keywords: `mdr ${id} ${meta.titleZh} ${meta.titleEn}`,
        run: () => mdrBridge.browser.openUrl(`mdr://${id}`),
      })
    }

    // Merge extra commands advertised by native host
    for (const nc of nativeCommands) {
      add({
        id: nc.id,
        title: nc.label,
        category: nc.category,
        shortcut: nc.shortcut,
        run: () => mdrBridge.browser.runCommand(nc.id),
      })
    }

    return items
  }

  const allCommands = buildCommandCatalog()

  const app = document.getElementById('app')!
  app.className = 'ov-scrim'
  app.innerHTML = `
    <div class="ov-modal" id="ov-modal" role="dialog" aria-modal="true" aria-label="Command Palette">
      <div class="ov-input-bar">
        <span class="mdr-muted" style="display:inline-flex">${iconSvg('command', 17)}</span>
        <input id="ov-input" type="text" placeholder="${L('搜索命令、书签或标签页…', 'Search commands, bookmarks, tabs…')}" autocomplete="off" autofocus />
        <span class="mdr-kbd">Esc</span>
      </div>
      <div class="ov-filters" id="ov-filters">
        <button type="button" class="ov-pill active" data-pfx="">${L('全部', 'All')}</button>
        <button type="button" class="ov-pill" data-pfx="* ">* ${L('书签', 'Bookmarks')}</button>
        <button type="button" class="ov-pill" data-pfx="% ">% ${L('标签页', 'Tabs')}</button>
        <button type="button" class="ov-pill" data-pfx="^ ">^ ${L('历史', 'History')}</button>
        <button type="button" class="ov-pill" data-pfx="/ ">/ ${L('命令', 'Commands')}</button>
      </div>
      <div class="ov-list" id="ov-list"></div>
    </div>
  `

  const input = app.querySelector<HTMLInputElement>('#ov-input')!
  const listEl = app.querySelector<HTMLElement>('#ov-list')!
  const filtersEl = app.querySelector<HTMLElement>('#ov-filters')!

  let rendered: { item: PaletteItem; indices: number[] }[] = []
  let selected = 0
  let querySeq = 0

  const renderBatchModal = () => {
    listEl.innerHTML = `
      <div class="ov-batch-box">
        <div class="mdr-between">
          <strong style="font-size:13px">${L('批量捕获 URL 列表（每行一个网址）', 'Batch Capture URLs (one per line)')}</strong>
          <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" id="ov-batch-back">${L('返回', 'Back')}</button>
        </div>
        <textarea class="mdr-textarea mdr-mono" id="ov-batch-urls" rows="5" placeholder="https://example.com&#10;https://developer.mozilla.org"></textarea>
        <div class="mdr-row" style="justify-content:flex-end;gap:8px">
          <select class="mdr-select" id="ov-batch-fmt" style="height:32px">
            <option value="png">PNG</option>
            <option value="pdf">PDF</option>
          </select>
          <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" id="ov-batch-go">${L('开始批量截图', 'Capture All')}</button>
        </div>
      </div>
    `
    listEl.querySelector('#ov-batch-back')!.addEventListener('click', () => {
      batchCaptureMode = false
      void refresh()
      input.focus()
    })
    listEl.querySelector('#ov-batch-go')!.addEventListener('click', async () => {
      const urls = listEl
        .querySelector<HTMLTextAreaElement>('#ov-batch-urls')!
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^https?:\/\//i.test(s))
      const format = listEl.querySelector<HTMLSelectElement>('#ov-batch-fmt')!.value
      if (!urls.length) {
        showToast(L('请输入至少一个有效 URL', 'Enter at least one valid URL'))
        return
      }
      await mdrBridge.browser.runCommand('capture.batchUrls', { urls, format })
      showToast(`${L('已提交批量截图', 'Queued batch capture')} (${urls.length})`)
      closeOverlay()
    })
  }

  const paintList = () => {
    selected = Math.max(0, Math.min(selected, Math.max(0, rendered.length - 1)))
    if (!rendered.length) {
      listEl.innerHTML = `<div class="ov-empty">${L('无匹配项', 'No matching results')}</div>`
      return
    }
    listEl.innerHTML = rendered
      .map(
        ({ item, indices }, idx) => `
          <button type="button" class="ov-item ${idx === selected ? 'selected' : ''}" data-idx="${idx}">
            <span class="ov-item-main">
              <span class="ov-item-title">${highlightText(item.title, indices)}</span>
              ${item.subtitle ? `<span class="ov-item-sub">${esc(item.subtitle)}</span>` : ''}
            </span>
            <span class="ov-item-right">
              <span class="mdr-muted" style="font-size:11px">${esc(item.category)}</span>
              ${item.shortcut ? `<span class="mdr-kbd">${esc(item.shortcut)}</span>` : ''}
            </span>
          </button>
        `,
      )
      .join('')
    listEl.querySelector<HTMLElement>('.ov-item.selected')?.scrollIntoView({ block: 'nearest' })
  }

  const refresh = async () => {
    if (batchCaptureMode) return
    const seq = ++querySeq
    const raw = input.value
    const trimmed = raw.trimStart()
    const match = /^([*%^/])\s*(.*)$/.exec(trimmed)
    const mode = match ? match[1] : ''
    const q = (match ? match[2] : trimmed).trim()

    filtersEl.querySelectorAll<HTMLButtonElement>('.ov-pill').forEach((p) => {
      const pfx = p.dataset.pfx!.trim()
      p.classList.toggle('active', pfx === mode)
    })

    let candidates: PaletteItem[] = []

    if (mode === '*') {
      const bms =
        (await mdrBridge.raw<{ title: string; url: string }[] | null>('browser.bookmarks', { query: q })) ?? []
      candidates = bms.map((b, i) => ({
        id: `bm:${i}`,
        title: b.title || b.url,
        subtitle: b.url,
        category: L('书签', 'Bookmark'),
        run: () => mdrBridge.browser.openUrl(b.url),
      }))
    } else if (mode === '%') {
      const tabs = await mdrBridge.browser.tabs()
      candidates = tabs.map((t) => ({
        id: `tab:${t.id}`,
        title: t.title || t.url,
        subtitle: t.url,
        category: t.audible ? L('♪ 播放中', '♪ Playing') : t.active ? L('当前', 'Active') : L('标签页', 'Tab'),
        run: () => mdrBridge.browser.runCommand('tab.focus', { tabId: t.id }),
      }))
    } else if (mode === '^') {
      const hits = await mdrBridge.db.history.searchFts(q, 30)
      candidates = hits.map((h, i) => ({
        id: `hist:${i}`,
        title: h.title || h.url,
        subtitle: h.snippet || h.url,
        category: L('历史', 'History'),
        run: () => mdrBridge.browser.openUrl(h.url),
      }))
    } else {
      candidates = allCommands
      // Direct /music shorthand execution item
      if (mode === '/' && /^music\s+(next|prev|pause|play|toggle|mute)$/i.test(q)) {
        const act = q.split(/\s+/)[1].toLowerCase()
        candidates = [
          {
            id: `direct-music-${act}`,
            title: L('控制后台媒体', 'Control Background Media'),
            category: L('媒体', 'Media'),
            run: () => mdrBridge.browser.runCommand('music.control', { action: act }),
          },
          ...candidates,
        ]
      }
    }

    if (seq !== querySeq) return

    if (!q) {
      rendered = candidates.slice(0, 40).map((item) => ({ item, indices: [] }))
    } else {
      const scored: { item: PaletteItem; score: number; indices: number[] }[] = []
      for (const item of candidates) {
        const mTitle = fuzzyMatch(q, item.title)
        if (mTitle) {
          scored.push({ item, score: mTitle.score + 20, indices: mTitle.indices })
          continue
        }
        const mExtra = fuzzyMatch(q, `${item.category} ${item.subtitle ?? ''} ${item.keywords ?? ''}`)
        if (mExtra) {
          scored.push({ item, score: mExtra.score, indices: [] })
        }
      }
      scored.sort((a, b) => b.score - a.score)
      rendered = scored.slice(0, 40).map(({ item, indices }) => ({ item, indices }))
    }

    selected = 0
    paintList()
  }

  const executeSelected = async () => {
    const entry = rendered[selected]
    if (!entry) return
    const done = await entry.item.run()
    if (done !== false && !batchCaptureMode) closeOverlay()
  }

  input.addEventListener('input', () => {
    batchCaptureMode = false
    void refresh()
  })

  filtersEl.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-pfx]')
    if (!btn) return
    batchCaptureMode = false
    const clean = input.value.replace(/^\s*[*%^/]\s*/, '')
    input.value = `${btn.dataset.pfx!}${clean}`
    input.focus()
    void refresh()
  })

  listEl.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLButtonElement>('[data-idx]')
    if (!row) return
    selected = Number(row.dataset.idx)
    void executeSelected()
  })

  app.addEventListener('click', (e) => {
    if (e.target === app) closeOverlay()
  })

  const PREFIX_CYCLE = ['', '* ', '% ', '^ ', '/ ']
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (batchCaptureMode) {
        batchCaptureMode = false
        void refresh()
        input.focus()
      } else {
        closeOverlay()
      }
      return
    }
    if (batchCaptureMode) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (rendered.length) selected = (selected + 1) % rendered.length
      paintList()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (rendered.length) selected = (selected - 1 + rendered.length) % rendered.length
      paintList()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      void executeSelected()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const m = /^\s*([*%^/])\s*(.*)$/.exec(input.value)
      const curPfx = m ? `${m[1]} ` : ''
      const rest = m ? m[2] : input.value
      const nextPfx = PREFIX_CYCLE[(PREFIX_CYCLE.indexOf(curPfx) + 1) % PREFIX_CYCLE.length]
      input.value = `${nextPfx}${rest}`
      void refresh()
    }
  })

  await refresh()
}

void main()
