import {
  iconSvg,
  mdrBridge,
  showToast,
  type ContainerProfile,
  type MdrSettingsSnapshot,
  type SitePreference,
} from '@shared/index'
import type { SettingsCtx } from './sections-core'

const ICON_PLUS = iconSvg('plus', 18)
const ICON_TRASH = iconSvg('trash', 17)
const ICON_PLAY = iconSvg('play', 16)

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

interface PageAgentPrefs {
  superDrag: boolean
  mouseGestures: boolean
  vimNav: boolean
  videoGestures: boolean
  miniMenu: boolean
  dwellIndex: boolean
}

const DEFAULT_AGENT_PREFS: PageAgentPrefs = {
  superDrag: true,
  mouseGestures: true,
  vimNav: true,
  videoGestures: true,
  miniMenu: true,
  dwellIndex: true,
}

// ── 3. Navigation & Productivity ────────────────────────────────────────────

export async function renderNavigationSection(ctx: SettingsCtx) {
  const { host, getSettings, setSettings, L } = ctx

  const [category, localPack, readerIntercept, autoArchive, easyFiles, agentPrefs] = await Promise.all([
    mdrBridge.db.preferences.get<string>('mdr.hitokoto.category', ''),
    mdrBridge.db.preferences.get<unknown[]>('mdr.hitokoto.localPack', []),
    mdrBridge.db.preferences.get<boolean>('mdr.reader.intercept', true),
    mdrBridge.db.preferences.get<boolean>('mdr.tabs.autoArchive24h', true),
    mdrBridge.db.preferences.get<boolean>('mdr.files.easyFiles', true),
    mdrBridge.db.preferences.get<PageAgentPrefs>('mdr.pageAgent.prefs', DEFAULT_AGENT_PREFS),
  ])

  let hitokotoCat = category
  let packCount = Array.isArray(localPack) ? localPack.length : 0
  let intercept = readerIntercept
  let archive24 = autoArchive
  let easy = easyFiles
  let agent = { ...DEFAULT_AGENT_PREFS, ...(getSettings().pageAgent ?? {}), ...agentPrefs }

  const saveAgent = async (patch: Partial<PageAgentPrefs>) => {
    agent = { ...agent, ...patch }
    await mdrBridge.db.preferences.set('mdr.pageAgent.prefs', agent)
    const next = await mdrBridge.raw<MdrSettingsSnapshot | null>('settings.setPageAgentPrefs', agent as unknown as Record<string, unknown>).catch(() => null)
    if (next && typeof next === 'object') setSettings(next)
  }

  const draw = () => {
    const settings = getSettings()
    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('主页语录', 'Home Quote')}</h2>
          <input type="checkbox" class="mdr-switch" id="n-hk-on" ${settings.hitokotoEnabled ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('来源', 'Source')}</span>
          <select class="mdr-select" id="n-hk-src">
            <option value="builtin" ${settings.hitokotoSource === 'builtin' ? 'selected' : ''}>${L('内置', 'Built-in')}</option>
            <option value="online" ${settings.hitokotoSource === 'online' ? 'selected' : ''}>${L('在线', 'Online')}</option>
            <option value="local" ${settings.hitokotoSource === 'local' ? 'selected' : ''}>${L('本地文件', 'Local File')}${packCount ? ` (${packCount})` : ''}</option>
            <option value="quotes" ${settings.hitokotoSource === 'quotes' ? 'selected' : ''}>${L('我的剪报', 'My Clippings')}</option>
          </select>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('分类', 'Category')}</span>
          <select class="mdr-select" id="n-hk-cat">
            <option value="" ${hitokotoCat === '' ? 'selected' : ''}>${L('全部', 'All')}</option>
            <option value="cs" ${hitokotoCat === 'cs' ? 'selected' : ''}>CS</option>
            <option value="classic" ${hitokotoCat === 'classic' ? 'selected' : ''}>${L('古籍诗词', 'Classic')}</option>
            <option value="d" ${hitokotoCat === 'd' ? 'selected' : ''}>${L('文学', 'Literature')}</option>
            <option value="k" ${hitokotoCat === 'k' ? 'selected' : ''}>${L('哲学', 'Philosophy')}</option>
            <option value="a" ${hitokotoCat === 'a' ? 'selected' : ''}>${L('动画（仅在线）', 'Anime (online only)')}</option>
          </select>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('刷新频率', 'Refresh')}</span>
          <div class="mdr-segmented" id="n-hk-mode">
            <button data-m="newtab" class="${settings.hitokotoMode === 'newtab' ? 'active' : ''}">${L('每次新建', 'New Tab')}</button>
            <button data-m="daily" class="${settings.hitokotoMode === 'daily' ? 'active' : ''}">${L('每日一句', 'Daily')}</button>
          </div>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('导入语录', 'Import Quotes')}</span>
          <div class="mdr-row" style="gap:6px">
            <input type="file" id="n-hk-file" accept=".json,application/json" hidden />
            <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="n-hk-import">${L('导入', 'Import')}</button>
          </div>
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('浏览与文件', 'Browsing & Files')}</h2>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('使用内置阅读器打开文档', 'Open Documents in Reader')}</span>
          <input type="checkbox" class="mdr-switch" id="n-intercept" ${intercept ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('24 小时未看标签自动归档', 'Auto-Archive 24h Tabs')}</span>
          <input type="checkbox" class="mdr-switch" id="n-archive" ${archive24 ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('上传时显示最近文件', 'Recent Files Upload Picker')}</span>
          <input type="checkbox" class="mdr-switch" id="n-easy" ${easy ? 'checked' : ''} />
        </div>
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('页面交互与手势', 'In-Page Interactions')}</h2>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('超级拖拽', 'Super Drag')}</span>
          <input type="checkbox" class="mdr-switch" id="n-drag" ${agent.superDrag ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('右键鼠标手势', 'Mouse Gestures')}</span>
          <input type="checkbox" class="mdr-switch" id="n-gest" ${agent.mouseGestures ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('Vim 键盘导航', 'Vim Navigation')}</span>
          <input type="checkbox" class="mdr-switch" id="n-vim" ${agent.vimNav ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('视频手势', 'Video Gestures')}</span>
          <input type="checkbox" class="mdr-switch" id="n-vid" ${agent.videoGestures ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('划词悬浮栏', 'Selection Toolbar')}</span>
          <input type="checkbox" class="mdr-switch" id="n-mini" ${agent.miniMenu ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('索引浏览过的网页正文', 'Index Visited Pages for Search')}</span>
          <input type="checkbox" class="mdr-switch" id="n-dwell" ${agent.dwellIndex ? 'checked' : ''} />
        </div>
      </section>
    `

    host.querySelector<HTMLInputElement>('#n-hk-on')!.addEventListener('change', async (e) => {
      setSettings(await mdrBridge.settings.update({ hitokotoEnabled: (e.target as HTMLInputElement).checked }))
    })
    host.querySelector<HTMLSelectElement>('#n-hk-src')!.addEventListener('change', async (e) => {
      setSettings(
        await mdrBridge.settings.update({
          hitokotoSource: (e.target as HTMLSelectElement).value as 'builtin' | 'online' | 'quotes' | 'local',
        }),
      )
    })
    host.querySelector<HTMLSelectElement>('#n-hk-cat')!.addEventListener('change', async (e) => {
      hitokotoCat = (e.target as HTMLSelectElement).value
      await mdrBridge.db.preferences.set('mdr.hitokoto.category', hitokotoCat)
    })
    host.querySelector('#n-hk-mode')!.addEventListener('click', async (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-m]')
      if (!btn) return
      setSettings(await mdrBridge.settings.update({ hitokotoMode: btn.dataset.m as 'newtab' | 'daily' }))
      draw()
    })

    const fileInput = host.querySelector<HTMLInputElement>('#n-hk-file')!
    host.querySelector('#n-hk-import')!.addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0]
      if (!file) return
      try {
        const parsed = JSON.parse(await file.text())
        const list: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.quotes) ? parsed.quotes : []
        const arr = list
          .map((item) => (typeof item === 'string' ? { text: item } : (item as { text?: unknown; hitokoto?: unknown } | null)))
          .filter((item) => [item?.text, item?.hitokoto].some((text) => typeof text === 'string' && text.trim()))
        if (!arr.length) throw new Error('No quotes in the file')
        await mdrBridge.db.preferences.set('mdr.hitokoto.localPack', arr)
        // Today's quote may be from the file before.
        await mdrBridge.db.preferences.set('mdr.hitokoto.dailyCache', null)
        packCount = arr.length
        setSettings(await mdrBridge.settings.update({ hitokotoSource: 'local' }))
        draw()
        showToast(`${L('已导入句库', 'Imported')} (${packCount})`)
      } catch {
        // The same file can be chosen again, once it is corrected.
        fileInput.value = ''
        showToast(L('文件中没有可用的语录', 'No quotes found in this file'))
      }
    })

    host.querySelector<HTMLInputElement>('#n-intercept')!.addEventListener('change', (e) => {
      intercept = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.reader.intercept', intercept)
    })
    host.querySelector<HTMLInputElement>('#n-archive')!.addEventListener('change', (e) => {
      archive24 = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.tabs.autoArchive24h', archive24)
    })
    host.querySelector<HTMLInputElement>('#n-easy')!.addEventListener('change', (e) => {
      easy = (e.target as HTMLInputElement).checked
      void mdrBridge.db.preferences.set('mdr.files.easyFiles', easy)
    })

    host.querySelector<HTMLInputElement>('#n-drag')!.addEventListener('change', (e) => void saveAgent({ superDrag: (e.target as HTMLInputElement).checked }))
    host.querySelector<HTMLInputElement>('#n-gest')!.addEventListener('change', (e) => void saveAgent({ mouseGestures: (e.target as HTMLInputElement).checked }))
    host.querySelector<HTMLInputElement>('#n-vim')!.addEventListener('change', (e) => void saveAgent({ vimNav: (e.target as HTMLInputElement).checked }))
    host.querySelector<HTMLInputElement>('#n-vid')!.addEventListener('change', (e) => void saveAgent({ videoGestures: (e.target as HTMLInputElement).checked }))
    host.querySelector<HTMLInputElement>('#n-mini')!.addEventListener('change', (e) => void saveAgent({ miniMenu: (e.target as HTMLInputElement).checked }))
    host.querySelector<HTMLInputElement>('#n-dwell')!.addEventListener('change', (e) => void saveAgent({ dwellIndex: (e.target as HTMLInputElement).checked }))
  }

  draw()
}

// ── 4. Command Chains (Macros) ──────────────────────────────────────────────

interface ChainStep {
  commandId: string
  label: string
  args?: Record<string, unknown>
}

interface CommandChain {
  id: string
  name: string
  hotkey: string
  steps: ChainStep[]
}

const CHAIN_ACTION_CATALOG: { commandId: string; zh: string; en: string; label: string }[] = [
  { commandId: 'toggle.readerMode', zh: '阅读模式', en: 'Reader View', label: 'Reader View' },
  { commandId: 'toggle.bilingual', zh: '双语翻译', en: 'Bilingual Translate', label: 'Bilingual Translate' },
  { commandId: 'toggle.godMode', zh: '解除限制', en: 'Unlock Copy', label: 'Unlock Copy' },
  { commandId: 'toggle.focusRuler', zh: '聚焦尺', en: 'Focus Ruler', label: 'Focus Ruler' },
  { commandId: 'toggle.redline', zh: '间距标尺', en: 'Spacing Ruler', label: 'Spacing Ruler' },
  { commandId: 'toggle.a11yAudit', zh: '对比度检查', en: 'Contrast Check', label: 'Contrast Check' },
  { commandId: 'capture.full', zh: '截取整页', en: 'Capture Full Page', label: 'Capture Full Page' },
  { commandId: 'open.sidepanel', zh: '打开侧边栏', en: 'Open Side Panel', label: 'Open Side Panel' },
  { commandId: 'open.lab', zh: '打开 CS 沙盒', en: 'Open CS Lab', label: 'Open CS Lab' },
  { commandId: 'toggle.splitView', zh: '左右分屏', en: 'Split View', label: 'Split View' },
  { commandId: 'shader.eink', zh: '滤镜：墨水屏', en: 'Filter: E-Ink', label: 'Filter: E-Ink' },
  { commandId: 'shader.none', zh: '关闭滤镜', en: 'Filter: Off', label: 'Filter: Off' },
  { commandId: 'dilation.half', zh: '页面倍速 0.5×', en: 'Page Speed 0.5×', label: 'Page Speed 0.5×' },
  { commandId: 'dilation.reset', zh: '页面倍速 1×', en: 'Page Speed 1×', label: 'Page Speed 1×' },
]

const DEFAULT_CHAINS: CommandChain[] = [
  {
    id: 'chain-study',
    name: '专注阅读',
    hotkey: 'Alt+Shift+R',
    steps: [
      { commandId: 'toggle.readerMode', label: '阅读模式' },
      { commandId: 'toggle.focusRuler', label: '聚焦尺' },
    ],
  },
]

export async function renderChainsSection(ctx: SettingsCtx) {
  const { host, L } = ctx
  let chains = await mdrBridge.db.preferences.get<CommandChain[]>('mdr.command.chains', DEFAULT_CHAINS)
  if (!Array.isArray(chains)) chains = [...DEFAULT_CHAINS]

  const persist = async () => {
    await mdrBridge.db.preferences.set('mdr.command.chains', chains)
    draw()
  }

  const draw = () => {
    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('快捷动作', 'Shortcuts')}</h2>
          <button class="mdr-icon-btn" id="ch-new" title="${L('新建', 'New')}" aria-label="${L('新建', 'New')}">${ICON_PLUS}</button>
        </div>

        <div id="ch-list">
          ${
            chains.length
              ? chains
                  .map(
                    (ch) => `
                      <div class="set-chain-card" data-cid="${esc(ch.id)}">
                        <div class="mdr-between">
                          <div class="mdr-row" style="gap:8px;flex:1">
                            <input class="mdr-input" data-ch-name="${esc(ch.id)}" value="${esc(ch.name)}" style="height:30px;max-width:200px" />
                            <input class="mdr-input mdr-mono" data-ch-key="${esc(ch.id)}" value="${esc(ch.hotkey)}" placeholder="Alt+Shift+1" style="height:30px;max-width:130px;font-size:12px" />
                          </div>
                          <div class="mdr-row" style="gap:2px">
                            <button class="mdr-icon-btn" data-ch-run="${esc(ch.id)}" title="${L('运行', 'Run')}" aria-label="${L('运行', 'Run')}">${ICON_PLAY}</button>
                            <button class="mdr-icon-btn" data-ch-del="${esc(ch.id)}" title="${L('删除', 'Delete')}" aria-label="${L('删除', 'Delete')}">${ICON_TRASH}</button>
                          </div>
                        </div>

                        <div class="mdr-row" style="flex-wrap:wrap;gap:6px">
                          ${ch.steps
                            .map((st, i) => {
                              const cat = CHAIN_ACTION_CATALOG.find((a) => a.commandId === st.commandId)
                              const stepLabel = cat ? L(cat.zh, cat.en) : st.label
                              return `
                                ${i > 0 ? '<span class="set-step-arrow">→</span>' : ''}
                                <span class="set-step-pill">
                                  <span>${esc(stepLabel)}</span>
                                  ${i > 0 ? `<button type="button" data-st-up="${esc(ch.id)}:${i}" style="border:0;background:none;cursor:pointer;padding:0;color:inherit">‹</button>` : ''}
                                  <button type="button" data-st-rm="${esc(ch.id)}:${i}" style="border:0;background:none;cursor:pointer;padding:0;color:inherit">×</button>
                                </span>
                              `
                            })
                            .join('')}
                        </div>

                        <div class="mdr-row" style="gap:6px">
                          <select class="mdr-select" data-st-sel="${esc(ch.id)}" style="height:30px;font-size:12px">
                            ${CHAIN_ACTION_CATALOG.map((a) => `<option value="${a.commandId}">${esc(L(a.zh, a.en))}</option>`).join('')}
                          </select>
                          <button class="mdr-icon-btn" data-st-add="${esc(ch.id)}" title="${L('添加步骤', 'Add step')}" aria-label="${L('添加步骤', 'Add step')}">${ICON_PLUS}</button>
                        </div>
                      </div>
                    `,
                  )
                  .join('')
              : `<div class="set-row"><span class="set-row-sub">${L('暂无', 'None')}</span></div>`
          }
        </div>
      </section>
    `

    host.querySelector('#ch-new')!.addEventListener('click', () => {
      chains = [
        ...chains,
        {
          id: `chain_${Date.now().toString(36)}`,
          name: L('新动作链', 'New Chain'),
          hotkey: '',
          steps: [{ ...CHAIN_ACTION_CATALOG[0] }],
        },
      ]
      void persist()
    })

    host.querySelectorAll<HTMLInputElement>('[data-ch-name]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const ch = chains.find((c) => c.id === inp.dataset.chName)
        if (ch) {
          ch.name = inp.value.trim() || ch.name
          void mdrBridge.db.preferences.set('mdr.command.chains', chains)
        }
      })
    })
    host.querySelectorAll<HTMLInputElement>('[data-ch-key]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const ch = chains.find((c) => c.id === inp.dataset.chKey)
        if (ch) {
          ch.hotkey = inp.value.trim()
          void mdrBridge.db.preferences.set('mdr.command.chains', chains)
        }
      })
    })

    host.querySelector('#ch-list')!.addEventListener('click', async (e) => {
      const target = e.target as Element
      const runBtn = target.closest<HTMLButtonElement>('[data-ch-run]')
      if (runBtn) {
        const ch = chains.find((c) => c.id === runBtn.dataset.chRun)
        if (!ch) return
        for (const st of ch.steps) await mdrBridge.browser.runCommand(st.commandId, st.args)
        showToast(`${L('已执行', 'Ran')} ${ch.name}`)
        return
      }
      const delBtn = target.closest<HTMLButtonElement>('[data-ch-del]')
      if (delBtn) {
        chains = chains.filter((c) => c.id !== delBtn.dataset.chDel)
        await persist()
        return
      }
      const addBtn = target.closest<HTMLButtonElement>('[data-st-add]')
      if (addBtn) {
        const id = addBtn.dataset.stAdd!
        const sel = host.querySelector<HTMLSelectElement>(`[data-st-sel="${id}"]`)
        const ch = chains.find((c) => c.id === id)
        const def = CHAIN_ACTION_CATALOG.find((a) => a.commandId === sel?.value)
        if (ch && def) {
          ch.steps.push({ ...def })
          await persist()
        }
        return
      }
      const rmBtn = target.closest<HTMLButtonElement>('[data-st-rm]')
      if (rmBtn) {
        const [id, idxStr] = rmBtn.dataset.stRm!.split(':')
        const ch = chains.find((c) => c.id === id)
        if (ch) {
          ch.steps.splice(Number(idxStr), 1)
          await persist()
        }
        return
      }
      const upBtn = target.closest<HTMLButtonElement>('[data-st-up]')
      if (upBtn) {
        const [id, idxStr] = upBtn.dataset.stUp!.split(':')
        const idx = Number(idxStr)
        const ch = chains.find((c) => c.id === id)
        if (ch && idx > 0) {
          const tmp = ch.steps[idx - 1]
          ch.steps[idx - 1] = ch.steps[idx]
          ch.steps[idx] = tmp
          await persist()
        }
      }
    })
  }

  draw()
}

// ── 5. Containers & Site Preferences ────────────────────────────────────────

const CONTAINER_COLORS = ['#1A73E8', '#188038', '#E37400', '#8E24AA', '#D93025', '#00838F']

export async function renderContainersSection(ctx: SettingsCtx) {
  const { host, L } = ctx
  let containers: ContainerProfile[] = await mdrBridge.browser.containers.list()
  let savedHosts = await mdrBridge.db.preferences.get<string[]>('mdr.sitePrefs.hosts', ['github.com'])
  let activeHost = savedHosts[0] || 'github.com'
  let sitePref: SitePreference = await mdrBridge.settings.getSitePrefs(activeHost)

  const selectHost = async (h: string) => {
    const clean = h.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]
    if (!clean) return
    activeHost = clean
    if (!savedHosts.includes(clean)) {
      savedHosts = [clean, ...savedHosts].slice(0, 30)
      await mdrBridge.db.preferences.set('mdr.sitePrefs.hosts', savedHosts)
    }
    sitePref = await mdrBridge.settings.getSitePrefs(clean)
    draw()
  }

  const savePref = async (patch: Partial<SitePreference>) => {
    sitePref = { ...sitePref, host: activeHost, ...patch }
    const saved = await mdrBridge.settings.setSitePrefs(sitePref)
    sitePref = saved
    const zoomVal = host.querySelector<HTMLElement>('#sp-zoom-val')
    if (zoomVal) zoomVal.textContent = `${Math.round((sitePref.zoom ?? 1) * 100)}%`
    const vrateVal = host.querySelector<HTMLElement>('#sp-vrate-val')
    if (vrateVal) vrateVal.textContent = `${(sitePref.videoRate ?? 1).toFixed(2)}×`
  }

  const draw = () => {
    host.innerHTML = `
      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('多账号分组', 'Account Groups')}</h2>
          <button class="mdr-icon-btn" id="ct-add" title="${L('新建分组', 'New group')}" aria-label="${L('新建分组', 'New group')}">${ICON_PLUS}</button>
        </div>
        ${containers
          .map(
            (c) => `
              <div class="set-row" data-ct-id="${esc(c.id)}">
                <div class="mdr-row" style="gap:8px;flex:1">
                  <span style="width:12px;height:12px;border-radius:50%;background:${esc(c.color)};flex:none"></span>
                  <input class="mdr-input" data-ct-name="${esc(c.id)}" value="${esc(c.name)}" style="height:30px;max-width:130px" />
                  <input class="mdr-input" data-ct-dom="${esc(c.id)}" value="${esc(c.domains.join(', '))}" placeholder="${L('自动归入域名 (逗号分隔)', 'Auto domains (a.com, b.com)')}" style="height:30px;flex:1" />
                </div>
                <div class="mdr-row" style="gap:4px">
                  <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-ct-save="${esc(c.id)}">${L('保存', 'Save')}</button>
                  ${
                    containers.length > 1
                      ? `<button type="button" class="mdr-icon-btn" data-ct-del="${esc(c.id)}" title="${L('删除容器', 'Delete container')}" aria-label="${L('删除', 'Delete')}">${ICON_TRASH}</button>`
                      : ''
                  }
                </div>
              </div>
            `,
          )
          .join('')}
      </section>

      <section class="set-card">
        <div class="set-card-head">
          <h2>${L('按站点独立偏好', 'Per-Domain Site Preferences')}</h2>
          <form class="mdr-row" id="sp-host-form" style="gap:6px">
            <input class="mdr-input" id="sp-host-input" value="${esc(activeHost)}" placeholder="example.com" style="height:30px;width:180px" />
            <button type="submit" class="mdr-btn mdr-btn-text mdr-btn-sm">${L('加载', 'Load')}</button>
          </form>
        </div>

        <div class="set-row" style="flex-wrap:wrap;gap:6px;justify-content:flex-start" id="sp-host-chips">
          ${savedHosts
            .map(
              (h) =>
                `<button type="button" class="mdr-chip ${h === activeHost ? 'selected' : ''}" data-pick-host="${esc(h)}">${esc(h)}</button>`,
            )
            .join('')}
        </div>

        <div class="set-row">
          <span class="set-row-label">${L('默认缩放', 'Default Zoom')} <span class="mdr-num mdr-muted" id="sp-zoom-val">${Math.round((sitePref.zoom ?? 1) * 100)}%</span></span>
          <input type="range" id="sp-zoom" min="0.5" max="2" step="0.05" value="${sitePref.zoom ?? 1}" style="width:160px;accent-color:var(--md-sys-color-primary)" />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('默认视频倍速', 'Default Video Rate')} <span class="mdr-num mdr-muted" id="sp-vrate-val">${(sitePref.videoRate ?? 1).toFixed(2)}×</span></span>
          <input type="range" id="sp-vrate" min="0.5" max="3" step="0.25" value="${sitePref.videoRate ?? 1}" style="width:160px;accent-color:var(--md-sys-color-primary)" />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('网页版本', 'Site Version')}</span>
          <select class="mdr-select" id="sp-ua" style="height:32px">
            <option value="default" ${(sitePref.userAgent ?? 'default') === 'default' ? 'selected' : ''}>${L('默认', 'Default')}</option>
            <option value="desktop" ${sitePref.userAgent === 'desktop' ? 'selected' : ''}>${L('桌面版', 'Desktop')}</option>
            <option value="mobile" ${sitePref.userAgent === 'mobile' ? 'selected' : ''}>${L('移动版', 'Mobile')}</option>
          </select>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('默认分组', 'Account Group')}</span>
          <select class="mdr-select" id="sp-ct" style="height:32px">
            <option value="">${L('无', 'None')}</option>
            ${containers
              .map((c) => `<option value="${esc(c.id)}" ${sitePref.containerId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('禁止自动播放', 'Block Autoplay')}</span>
          <input type="checkbox" class="mdr-switch" id="sp-autoplay" ${sitePref.blockAutoplay ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('自动阅读模式', 'Auto Reader View')}</span>
          <input type="checkbox" class="mdr-switch" id="sp-reader" ${sitePref.autoReader ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <span class="set-row-label">${L('解除复制与右键限制', 'Unlock Copy & Right-Click')}</span>
          <input type="checkbox" class="mdr-switch" id="sp-god" ${sitePref.godMode ? 'checked' : ''} />
        </div>
      </section>
    `

    host.querySelector('#ct-add')!.addEventListener('click', async () => {
      const idx = containers.length
      containers = await mdrBridge.browser.containers.upsert({
        id: `ct_${Date.now().toString(36)}`,
        name: `Container ${idx + 1}`,
        color: CONTAINER_COLORS[idx % CONTAINER_COLORS.length],
        domains: [],
      })
      draw()
    })

    host.querySelectorAll<HTMLButtonElement>('[data-ct-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.ctSave!
        const base = containers.find((c) => c.id === id)
        if (!base) return
        const name = host.querySelector<HTMLInputElement>(`[data-ct-name="${id}"]`)!.value.trim() || base.name
        const domains = host
          .querySelector<HTMLInputElement>(`[data-ct-dom="${id}"]`)!
          .value.split(/[\s,]+/)
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean)
        containers = await mdrBridge.browser.containers.upsert({ ...base, name, domains })
        draw()
        showToast(L('已保存容器', 'Container saved'))
      })
    })

    host.querySelectorAll<HTMLButtonElement>('[data-ct-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.ctDel!
        if (containers.length <= 1) return
        containers = await mdrBridge.db.containers.delete(id)
        draw()
        showToast(L('已删除容器', 'Container deleted'))
      })
    })

    host.querySelector('#sp-host-form')!.addEventListener('submit', (e) => {
      e.preventDefault()
      void selectHost(host.querySelector<HTMLInputElement>('#sp-host-input')!.value)
    })
    host.querySelector('#sp-host-chips')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-pick-host]')
      if (btn) void selectHost(btn.dataset.pickHost!)
    })

    const zoomInput = host.querySelector<HTMLInputElement>('#sp-zoom')!
    const zoomValEl = host.querySelector<HTMLElement>('#sp-zoom-val')!
    zoomInput.addEventListener('input', () => {
      zoomValEl.textContent = `${Math.round(Number(zoomInput.value) * 100)}%`
    })
    zoomInput.addEventListener('change', () => void savePref({ zoom: Number(zoomInput.value) }))

    const vrateInput = host.querySelector<HTMLInputElement>('#sp-vrate')!
    const vrateValEl = host.querySelector<HTMLElement>('#sp-vrate-val')!
    vrateInput.addEventListener('input', () => {
      vrateValEl.textContent = `${Number(vrateInput.value).toFixed(2)}×`
    })
    vrateInput.addEventListener('change', () => void savePref({ videoRate: Number(vrateInput.value) }))
    host.querySelector<HTMLSelectElement>('#sp-ua')!.addEventListener('change', (e) =>
      void savePref({ userAgent: (e.target as HTMLSelectElement).value as SitePreference['userAgent'] }),
    )
    host.querySelector<HTMLSelectElement>('#sp-ct')!.addEventListener('change', (e) =>
      void savePref({ containerId: (e.target as HTMLSelectElement).value || null }),
    )
    host.querySelector<HTMLInputElement>('#sp-autoplay')!.addEventListener('change', (e) =>
      void savePref({ blockAutoplay: (e.target as HTMLInputElement).checked }),
    )
    host.querySelector<HTMLInputElement>('#sp-reader')!.addEventListener('change', (e) =>
      void savePref({ autoReader: (e.target as HTMLInputElement).checked }),
    )
    host.querySelector<HTMLInputElement>('#sp-god')!.addEventListener('change', (e) =>
      void savePref({ godMode: (e.target as HTMLInputElement).checked }),
    )
  }

  draw()
}
