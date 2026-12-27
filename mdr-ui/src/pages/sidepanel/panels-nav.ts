import { iconSvg, mdrBridge, showToast, type BrowserTabInfo, type DirEntry } from '@shared/index'
import { openMatrix } from '@shared/matrix-actions'
import { esc, formatBytes } from './helpers'
import { sidepanelPageState } from './page-state'
import type { PanelCtx } from './panels-knowledge'

const ICON_PLUS = iconSvg('plus', 17)
const ICON_REFRESH = iconSvg('refresh', 17)
const ICON_TRASH = iconSvg('trash', 16)

interface WebPanelItem {
  id: string
  title: string
  url: string
  mobileUa: boolean
}

const DEFAULT_WEBPANELS: WebPanelItem[] = [
  { id: 'dict', title: 'Dictionary', url: 'https://www.bing.com/dict', mobileUa: true },
  { id: 'ai', title: 'AI', url: 'mdr://ai', mobileUa: true },
  { id: 'notes', title: 'Notes', url: 'mdr://pad', mobileUa: true },
]

// ── 7. Web Panels (Persistent Mobile-UA Side Views) ─────────────────────────

// A saved Matrix shortcut targets the profile's window, never an embedded client.
function isMatrixShortcut(url: string): boolean {
  return /^mdr:\/\/matrix(?:[/?#]|$)/i.test(url)
}

export async function renderWebPanelsPanel(ctx: PanelCtx) {
  const { body, headerActions, L } = ctx
  const ACTIVE_WP_KEY = 'mdr.sidepanel.activeWebPanel'
  const DEFAULT_MOBILE_KEY = 'mdr.webpanels.defaultMobileUa'
  const storedPanels = await mdrBridge.db.preferences.get<WebPanelItem[] | null>('mdr.webpanels', null)
  let panels: WebPanelItem[] = Array.isArray(storedPanels) ? storedPanels : [...DEFAULT_WEBPANELS]
  let savedActiveId: string | null = null
  let defaultMobileUa = true
  try {
    savedActiveId = window.localStorage.getItem(ACTIVE_WP_KEY)
    const mob = window.localStorage.getItem(DEFAULT_MOBILE_KEY)
    if (mob === '0') defaultMobileUa = false
  } catch {
    // Ignore storage failures
  }
  let activeId =
    savedActiveId && panels.some((p) => p.id === savedActiveId) ? savedActiveId : (panels[0]?.id ?? '')
  let adding = false

  headerActions.innerHTML = `
    <button class="mdr-icon-btn" id="sp-wp-add" title="${L('添加面板', 'Add web panel')}" aria-label="${L('添加面板', 'Add web panel')}">${ICON_PLUS}</button>
  `
  headerActions.querySelector('#sp-wp-add')!.addEventListener('click', () => {
    adding = !adding
    draw()
  })

  const resolveSrc = (url: string) => {
    if (!mdrBridge.isNative() && url.startsWith('mdr://')) {
      return `/${url.slice('mdr://'.length).split('/')[0]}.html`
    }
    return url
  }

  const persistActiveId = (id: string) => {
    try {
      if (id) window.localStorage.setItem(ACTIVE_WP_KEY, id)
      else window.localStorage.removeItem(ACTIVE_WP_KEY)
    } catch {
      // Ignore storage failures
    }
  }

  const openPanel = (p: WebPanelItem) => {
    activeId = p.id
    persistActiveId(activeId)
    if (isMatrixShortcut(p.url)) void openMatrix()
    else void mdrBridge.raw('browser.webPanels.open', { id: p.id, url: p.url, mobileUa: p.mobileUa })
    draw()
  }

  const draw = () => {
    const cur = panels.find((p) => p.id === activeId) ?? panels[0] ?? null
    body.classList.add('sp-body-flush')
    const showTopBar = panels.length > 0 || adding
    body.innerHTML = `
      <div class="sp-frame-wrap">
        ${
          showTopBar
            ? `
              <div style="padding:8px 10px;border-bottom:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 45%,transparent);display:flex;flex-direction:column;gap:8px">
                ${
                  panels.length > 0
                    ? `
                      <div class="sp-chip-grid" id="wp-chips">
                        ${panels
                          .map(
                            (p) => `
                              <button class="sp-chip ${cur && p.id === cur.id ? 'active' : ''}" data-wp="${esc(p.id)}">
                                <span>${esc(p.title)}</span>
                                <span data-wp-del="${esc(p.id)}" style="opacity:.65;margin-left:2px">×</span>
                              </button>
                            `,
                          )
                          .join('')}
                      </div>
                    `
                    : ''
                }
                ${
                  adding
                    ? `
                      <form class="mdr-grid" style="gap:6px" id="wp-form">
                        <input class="sp-input" id="wp-title" placeholder="${L('名称', 'Title')}" required />
                        <input class="sp-input" id="wp-url" placeholder="https://..." required />
                        <div class="sp-row">
                          <label class="mdr-row" style="gap:6px;font-size:12px">
                            <input type="checkbox" class="mdr-switch" id="wp-mobile" ${defaultMobileUa ? 'checked' : ''} />
                            <span>${L('手机视图', 'Mobile view')}</span>
                          </label>
                          <button type="submit" class="mdr-btn mdr-btn-filled mdr-btn-sm">${L('保存', 'Save')}</button>
                        </div>
                      </form>
                    `
                    : ''
                }
              </div>
            `
            : ''
        }
        ${
          !cur
            ? `<div class="sp-empty">${L('暂无网页面板，点右上角 + 添加', 'No web panels yet — click + to add one')}</div>`
            : isMatrixShortcut(cur.url)
              ? `<div class="sp-empty"><button type="button" id="wp-ext" class="mdr-btn mdr-btn-tonal">${iconSvg('external', 15)} ${L('打开 Matrix 独立窗口', 'Open Matrix window')}</button></div>`
              : `<iframe class="sp-iframe" src="${esc(resolveSrc(cur.url))}" title="${esc(cur.title)}"></iframe>`
        }
      </div>
    `

    body.querySelector('#wp-chips')?.addEventListener('click', async (e) => {
      const del = (e.target as Element).closest<HTMLElement>('[data-wp-del]')
      if (del) {
        e.stopPropagation()
        panels = panels.filter((p) => p.id !== del.dataset.wpDel)
        await mdrBridge.db.preferences.set('mdr.webpanels', panels)
        if (activeId === del.dataset.wpDel) {
          activeId = panels[0]?.id ?? ''
          persistActiveId(activeId)
        }
        draw()
        return
      }
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-wp]')
      const target = panels.find((p) => p.id === btn?.dataset.wp)
      if (target) openPanel(target)
    })

    body.querySelector('#wp-ext')?.addEventListener('click', () => {
      void openMatrix()
    })

    body.querySelector('#wp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault()
      const title = body.querySelector<HTMLInputElement>('#wp-title')!.value.trim()
      let url = body.querySelector<HTMLInputElement>('#wp-url')!.value.trim()
      const mobileUa = body.querySelector<HTMLInputElement>('#wp-mobile')!.checked
      defaultMobileUa = mobileUa
      try {
        window.localStorage.setItem(DEFAULT_MOBILE_KEY, mobileUa ? '1' : '0')
      } catch {
        // Ignore storage failures
      }
      if (!title || !url) return
      if (!/^(https?|mdr):\/\//i.test(url)) url = `https://${url}`
      const item: WebPanelItem = { id: `wp_${Date.now().toString(36)}`, title, url, mobileUa }
      panels = [...panels, item]
      await mdrBridge.db.preferences.set('mdr.webpanels', panels)
      adding = false
      openPanel(item)
    })
  }

  draw()
}

// ── 8. Branching History DAG & Tab Trail / Archived Tabs ────────────────────

interface BranchNode {
  id: string
  parentId?: string | null
  title: string
  url: string
  current?: boolean
  visitedAt?: number
}

interface ArchivedTab {
  title: string
  url: string
  archivedAt: number
}

export async function renderHistoryPanel(ctx: PanelCtx) {
  const { body, headerActions, L, onCleanup } = ctx
  headerActions.innerHTML = `<button class="mdr-icon-btn" id="sp-hist-ref" title="${L('刷新', 'Refresh')}" aria-label="${L('刷新', 'Refresh')}">${ICON_REFRESH}</button>`
  let disposed = false
  let lastTabKey = ''
  const unsub = sidepanelPageState.subscribe((snap) => {
    if (disposed || !snap.tabId) return
    const key = `${snap.tabId}|${snap.url}`
    if (lastTabKey && key !== lastTabKey) {
      lastTabKey = key
      void loadAndDraw()
    } else if (!lastTabKey) {
      lastTabKey = key
    }
  })
  onCleanup(() => {
    disposed = true
    unsub()
  })

  const loadAndDraw = async () => {
    const [branchA, branchB, tabs, ftsHistory, archived] = await Promise.all([
      mdrBridge.raw<BranchNode[] | null>('browser.branchHistory', {}).catch(() => null),
      mdrBridge.raw<BranchNode[] | null>('browser.history.branchTree', {}).catch(() => null),
      mdrBridge.browser.tabs(),
      mdrBridge.db.history.searchFts('', 16),
      mdrBridge.db.preferences.get<ArchivedTab[]>('mdr.tabs.archived', []),
    ])
    const nativeBranches = branchA && branchA.length ? branchA : branchB

    let nodes: BranchNode[] = nativeBranches && nativeBranches.length ? nativeBranches : []
    if (!nodes.length) {
      const byUrl = new Map<string, string>()
      nodes = ftsHistory.map((h, i) => {
        const id = `h_${i}`
        byUrl.set(h.url, id)
        return {
          id,
          parentId: h.parentUrl ? byUrl.get(h.parentUrl) ?? null : i > 0 ? `h_${i - 1}` : null,
          title: h.title || h.url,
          url: h.url,
          current: i === 0,
          visitedAt: h.visitedAt,
        }
      })
    }

    const renderBranchTree = (list: BranchNode[]): string => {
      if (!list.length) return `<div class="sp-empty">${L('暂无分叉浏览记录', 'No branch history yet')}</div>`
      const children = new Map<string | null, BranchNode[]>()
      const idSet = new Set(list.map((n) => n.id))
      for (const n of list) {
        const p = n.parentId && idSet.has(n.parentId) ? n.parentId : null
        const arr = children.get(p) ?? []
        arr.push(n)
        children.set(p, arr)
      }
      const out: string[] = []
      const walk = (parentId: string | null, depth: number) => {
        const kids = children.get(parentId) ?? []
        for (const node of kids) {
          out.push(`
            <div class="sp-dag-node ${node.current ? 'current' : ''}" data-open-url="${esc(node.url)}" style="padding-left:${8 + Math.min(depth, 5) * 14}px">
              ${depth > 0 ? '<span class="mdr-muted" style="font-size:11px">↳</span>' : ''}
              <span class="sp-dag-dot"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(node.title)}</span>
            </div>
          `)
          walk(node.id, depth + 1)
        }
      }
      walk(null, 0)
      return out.join('')
    }

    const renderTabTrail = (tabList: BrowserTabInfo[]): string => {
      const idSet = new Set(tabList.map((t) => t.id))
      const kids = new Map<number | null, BrowserTabInfo[]>()
      for (const t of tabList) {
        const p = t.parentId && idSet.has(t.parentId) ? t.parentId : null
        const arr = kids.get(p) ?? []
        arr.push(t)
        kids.set(p, arr)
      }
      const out: string[] = []
      const walk = (pid: number | null, depth: number) => {
        for (const t of kids.get(pid) ?? []) {
          out.push(`
            <div class="sp-dag-node ${t.active ? 'current' : ''}" data-tab-focus="${t.id}" style="padding-left:${8 + Math.min(depth, 4) * 14}px">
              ${depth > 0 ? '<span class="mdr-muted" style="font-size:11px">└</span>' : ''}
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${esc(t.title || t.url)}</span>
              <button type="button" class="mdr-icon-btn" style="width:22px;height:22px" data-archive-tab="${t.id}" title="${L('归档', 'Archive')}">${iconSvg('archive', 14)}</button>
            </div>
          `)
          walk(t.id, depth + 1)
        }
      }
      walk(null, 0)
      return out.join('')
    }

    body.innerHTML = `
      <section class="sp-card">
        <span class="sp-label">${L('浏览历史', 'History')}</span>
        <div id="hist-dag">${renderBranchTree(nodes)}</div>
      </section>

      <section class="sp-card">
        <span class="sp-label">${L('当前标签页', 'Open Tabs')}</span>
        <div id="hist-trail">${renderTabTrail(tabs)}</div>
      </section>

      ${
        archived.length
          ? `<section class="sp-card">
              <div class="sp-row">
                <span class="sp-label">${L('已归档', 'Archived')}</span>
                <button class="mdr-icon-btn" id="hist-clear-arch" style="width:26px;height:26px" title="${L('清空', 'Clear')}" aria-label="${L('清空', 'Clear')}">${ICON_TRASH}</button>
              </div>
              <div id="hist-archived" style="display:flex;flex-direction:column;gap:4px">
                ${archived
                  .map(
                    (a, idx) => `
                      <div class="sp-list-row" data-restore-idx="${idx}" title="${L('点击恢复', 'Click to restore')}">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.title || a.url)}</span>
                      </div>
                    `,
                  )
                  .join('')}
              </div>
            </section>`
          : ''
      }
    `

    body.querySelectorAll<HTMLElement>('[data-open-url]').forEach((el) => {
      el.addEventListener('click', () => void mdrBridge.browser.openUrl(el.dataset.openUrl!))
    })
    body.querySelectorAll<HTMLElement>('[data-tab-focus]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        const archBtn = (e.target as Element).closest<HTMLElement>('[data-archive-tab]')
        if (archBtn) {
          e.stopPropagation()
          const id = Number(archBtn.dataset.archiveTab)
          const tab = tabs.find((t) => t.id === id)
          if (tab) {
            const nextArch = [{ title: tab.title, url: tab.url, archivedAt: Date.now() }, ...archived].slice(0, 50)
            await mdrBridge.db.preferences.set('mdr.tabs.archived', nextArch)
            void mdrBridge.browser.runCommand('tab.archive', { tabId: id })
            showToast(L('已归档', 'Archived'))
            await loadAndDraw()
          }
          return
        }
        void mdrBridge.browser.runCommand('tab.focus', { tabId: Number(el.dataset.tabFocus) })
      })
    })
    body.querySelectorAll<HTMLElement>('[data-restore-idx]').forEach((el) => {
      el.addEventListener('click', async () => {
        const idx = Number(el.dataset.restoreIdx)
        const item = archived[idx]
        if (!item) return
        void mdrBridge.browser.openUrl(item.url)
        const nextArch = archived.filter((_, i) => i !== idx)
        await mdrBridge.db.preferences.set('mdr.tabs.archived', nextArch)
        await loadAndDraw()
      })
    })
    body.querySelector('#hist-clear-arch')?.addEventListener('click', async () => {
      await mdrBridge.db.preferences.set('mdr.tabs.archived', [])
      await loadAndDraw()
    })
  }

  headerActions.querySelector('#sp-hist-ref')!.addEventListener('click', () => void loadAndDraw())
  await loadAndDraw()
}

// ── 9. Same-Dir File Tree ───────────────────────────────────────────────────

function dirnameOf(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  return idx > 0 ? filePath.slice(0, idx) : filePath
}

export async function renderFilesPanel(ctx: PanelCtx) {
  const { body, headerActions, L } = ctx
  const FILES_DIR_KEY = 'mdr.sidepanel.filesDir'
  headerActions.innerHTML = `<button class="mdr-icon-btn" id="sp-fs-pick" style="width:28px;height:28px" title="${L('选择文件', 'Browse')}" aria-label="${L('选择文件', 'Browse')}">${iconSvg('folder', 16)}</button>`

  let currentDir = new URLSearchParams(window.location.search).get('dir') || ''
  if (!currentDir) {
    const tabs = await mdrBridge.browser.tabs()
    const active = tabs.find((t) => t.active)
    if (active?.url) {
      const m = /[?&]path=([^&]+)/.exec(active.url)
      if (m) currentDir = dirnameOf(decodeURIComponent(m[1]))
      else if (active.url.startsWith('file:///')) {
        currentDir = dirnameOf(decodeURIComponent(active.url.slice('file:///'.length)))
      }
    }
  }
  if (!currentDir) {
    try {
      currentDir = window.localStorage.getItem(FILES_DIR_KEY) || ''
    } catch {
      // Ignore storage failures
    }
  }

  let filter = ''
  let entries: DirEntry[] = []

  const loadDir = async (dir: string) => {
    currentDir = dir
    try {
      if (dir) window.localStorage.setItem(FILES_DIR_KEY, dir)
    } catch {
      // Ignore storage failures
    }
    entries = dir ? await mdrBridge.fs.listDir(dir) : []
    entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
    draw()
  }

  headerActions.querySelector('#sp-fs-pick')!.addEventListener('click', async () => {
    const picked = await mdrBridge.fs.openFileDialog()
    if (picked) await loadDir(dirnameOf(picked))
  })

  const renderList = () => {
    const listEl = body.querySelector<HTMLElement>('#fs-list')
    if (!listEl) return
    const q = filter.trim().toLowerCase()
    const list = q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries
    listEl.innerHTML = list.length
      ? list
          .map(
            (e) => `
              <button type="button" class="sp-list-row" data-path="${esc(e.path)}" data-isdir="${e.isDir ? '1' : '0'}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e.isDir ? '📁 ' : ''}${esc(e.name)}</span>
                <span class="mdr-muted mdr-num" style="font-size:11px;flex:none">${e.isDir ? '' : formatBytes(e.size)}</span>
              </button>
            `,
          )
          .join('')
      : `<div class="sp-empty">${L('暂无文件', 'No files')}</div>`
  }

  const draw = () => {
    body.innerHTML = `
      <div class="mdr-row" style="gap:6px">
        <button class="mdr-icon-btn" id="fs-up" style="width:28px;height:28px;flex:none" title="${L('上一级', 'Up')}" aria-label="${L('上一级', 'Up')}" ${!currentDir ? 'disabled' : ''}>${iconSvg('chevronUp', 16)}</button>
        <input class="sp-input" id="fs-dir" value="${esc(currentDir)}" placeholder="${L('目录路径…', 'Directory path…')}" />
      </div>
      <input class="sp-input" id="fs-filter" value="${esc(filter)}" placeholder="${L('筛选…', 'Filter…')}" ${entries.length ? '' : 'hidden'} />
      <div style="display:flex;flex-direction:column;gap:4px" id="fs-list"></div>
    `

    const dirInput = body.querySelector<HTMLInputElement>('#fs-dir')!
    dirInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) void loadDir(dirInput.value.trim())
    })
    body.querySelector('#fs-up')!.addEventListener('click', () => {
      if (currentDir) void loadDir(dirnameOf(currentDir))
    })
    const filterEl = body.querySelector<HTMLInputElement>('#fs-filter')!
    filterEl.addEventListener('input', () => {
      filter = filterEl.value
      renderList()
    })
    body.querySelector('#fs-list')!.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-path]')
      if (!btn) return
      if (btn.dataset.isdir === '1') {
        void loadDir(btn.dataset.path!)
      } else {
        void mdrBridge.browser.openUrl(`mdr://reader/?path=${encodeURIComponent(btn.dataset.path!)}`)
      }
    })
    renderList()
  }

  await loadDir(currentDir)
}
