import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  mountCodeEditor,
  showToast,
  type ContainerProfile,
  type MdrCodeEditorHandle,
  type SitePreference,
  type UserScriptRecord,
  type WebPatchRecord,
} from '@shared/index'
import './scripts.css'
import {
  SCRIPT_TEMPLATES,
  escapeHtml,
  highlightJs,
  parseUserScriptHeader,
  scriptFromCode,
  type ScriptTemplateId,
} from './userscript-parser'

type HubTab = 'userscripts' | 'patches' | 'sites'
type PatchFilter = 'all' | 'hide' | 'css' | 'dom'

const SITE_HOSTS_PREF = 'scripts.siteHosts'
const SITE_HOSTS_DISMISSED_PREF = 'scripts.dismissedSiteHosts'
const CONTAINER_COLORS = ['#1A73E8', '#188038', '#E37400', '#A142F4', '#D93025', '#00838F']
const ZOOM_OPTIONS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
const RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]

const SVG = {
  plus: iconSvg('plus', 15),
  upload: iconSvg('upload', 15),
  download: iconSvg('download', 15),
  trash: iconSvg('trash', 15),
  save: iconSvg('save', 15),
  eye: iconSvg('eye', 15),
  edit: iconSvg('edit', 15),
}

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const state = {
  tab: 'userscripts' as HubTab,

  // UserScripts
  scripts: [] as UserScriptRecord[],
  scriptQuery: '',
  selectedScriptId: null as string | null,
  draftCode: '',
  dirty: false,
  showSyntaxPreview: false,
  gmValues: {} as Record<string, string>,
  showKvInspector: false,

  // Writable Web Patches
  patches: [] as WebPatchRecord[],
  patchQuery: '',
  patchFilter: 'all' as PatchFilter,
  editingPatchId: null as string | null,
  patchDraftPayload: '',

  // Per-Site Prefs & Containers
  containers: [] as ContainerProfile[],
  newContainerColor: CONTAINER_COLORS[0],
  sitePrefs: [] as SitePreference[],
  dismissedSiteHosts: [] as string[],
}

async function loadGmValues(scriptId: string): Promise<Record<string, string>> {
  try {
    const raw = await mdrBridge.raw<Record<string, unknown> | null>('db.scripts.getValues', { scriptId })
    if (raw && typeof raw === 'object') {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw)) {
        out[k] = typeof v === 'string' ? v : JSON.stringify(v)
      }
      return out
    }
  } catch {
    // fallback to preferences store in dev mode
  }
  return await mdrBridge.db.preferences.get<Record<string, string>>(`gm_kv:${scriptId}`, {})
}

async function saveGmValue(scriptId: string, key: string, value: string): Promise<void> {
  state.gmValues = { ...state.gmValues, [key]: value }
  await mdrBridge.db.preferences.set(`gm_kv:${scriptId}`, state.gmValues)
  void mdrBridge.raw('db.scripts.setValue', { scriptId, key, value }).catch(() => {})
}

async function deleteGmValue(scriptId: string, key: string): Promise<void> {
  const next = { ...state.gmValues }
  delete next[key]
  state.gmValues = next
  await mdrBridge.db.preferences.set(`gm_kv:${scriptId}`, state.gmValues)
  void mdrBridge.raw('db.scripts.deleteValue', { scriptId, key }).catch(() => {})
}

async function loadAllData() {
  const [scripts, patches, containers, savedHosts, dismissedHosts, tabs] = await Promise.all([
    mdrBridge.db.scripts.list(),
    mdrBridge.db.patches.list(),
    mdrBridge.browser.containers.list(),
    mdrBridge.db.preferences.get<string[]>(SITE_HOSTS_PREF, []),
    mdrBridge.db.preferences.get<string[]>(SITE_HOSTS_DISMISSED_PREF, []),
    mdrBridge.browser.tabs().catch(() => []),
  ])

  state.scripts = scripts
  state.patches = patches
  state.containers = containers
  state.dismissedSiteHosts = Array.from(
    new Set(
      (Array.isArray(dismissedHosts) ? dismissedHosts : [])
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  )

  if (scripts.length && !state.selectedScriptId) {
    state.selectedScriptId = scripts[0].id
    state.draftCode = scripts[0].code
    state.dirty = false
    state.gmValues = await loadGmValues(scripts[0].id)
  }

  // Merge configured hosts, container domains, and active web tab hosts
  // (excluding hosts the user explicitly deleted while a tab may still be open).
  const dismissedSet = new Set<string>(state.dismissedSiteHosts)
  const hostSet = new Set<string>(
    (Array.isArray(savedHosts) ? savedHosts : [])
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  )
  for (const c of containers) {
    for (const d of c.domains) {
      const clean = d.trim().toLowerCase()
      if (clean && !dismissedSet.has(clean)) hostSet.add(clean)
    }
  }
  for (const t of tabs) {
    try {
      const u = new URL(t.url)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) {
        const tabHost = u.hostname.toLowerCase()
        if (!dismissedSet.has(tabHost)) {
          hostSet.add(tabHost)
        }
      }
    } catch {
      // ignore mdr://
    }
  }

  const hosts = Array.from(hostSet).sort()
  state.sitePrefs = await Promise.all(hosts.map((h) => mdrBridge.settings.getSitePrefs(h)))
}

async function persistHostList() {
  const hosts = Array.from(new Set(state.sitePrefs.map((s) => s.host.toLowerCase()))).sort()
  await mdrBridge.db.preferences.set(SITE_HOSTS_PREF, hosts)
}

async function persistDismissedHosts() {
  const hosts = Array.from(new Set(state.dismissedSiteHosts.map((h) => h.toLowerCase()))).sort()
  state.dismissedSiteHosts = hosts
  await mdrBridge.db.preferences.set(SITE_HOSTS_DISMISSED_PREF, hosts)
}

function renderScriptListHtml(): string {
  const q = state.scriptQuery.trim().toLowerCase()
  const list = state.scripts.filter(
    (s) =>
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.matches.some((m) => m.toLowerCase().includes(q)),
  )
  return list.length
    ? list
        .map(
          (s) => `
        <div class="scr-item ${s.id === state.selectedScriptId ? 'active' : ''} ${s.enabled ? '' : 'disabled'}" data-select-script="${escapeHtml(s.id)}">
          <div class="mdr-between" style="gap:6px">
            <strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.name)}</strong>
            <input type="checkbox" class="mdr-switch" style="transform:scale(0.84)" data-toggle-script="${escapeHtml(s.id)}" ${s.enabled ? 'checked' : ''} />
          </div>
        </div>`,
        )
        .join('')
    : `<div class="mdr-muted" style="text-align:center;padding:20px;font-size:12.5px">${L('暂无用户脚本', 'No UserScripts')}</div>`
}

function renderUserScriptsTab(): string {
  const selected = state.scripts.find((s) => s.id === state.selectedScriptId) ?? null
  const parsed = selected ? parseUserScriptHeader(state.draftCode, selected.name) : null
  const kvEntries = Object.entries(state.gmValues)

  return `
    <div class="scr-split">
      <aside class="scr-sidebar" id="script-dropzone">
        ${state.scripts.length >= 5 ? `<input class="mdr-input" id="script-search" value="${escapeHtml(state.scriptQuery)}" placeholder="${L('搜索脚本…', 'Filter scripts…')}" style="height:32px;width:100%" />` : ''}

        <div class="scr-list" id="script-list">
          ${renderScriptListHtml()}
        </div>
      </aside>

      <section class="scr-main">
        ${
          selected && parsed
            ? `
          <div class="scr-meta-bar">
            <div class="mdr-row" style="gap:8px;flex-wrap:wrap">
              <strong style="font-size:15px">${escapeHtml(parsed.name)}</strong>
              <span class="mdr-pill" id="script-dirty-badge" style="background:var(--md-sys-color-warning-container);color:var(--md-sys-color-warning)" ${state.dirty ? '' : 'hidden'}>${L('未保存', 'Unsaved')}</span>
            </div>

            <div class="mdr-row" style="gap:6px;flex-wrap:wrap">
              <select class="mdr-select" id="template-picker" style="height:30px;font-size:12px">
                <option value="">${L('插入模板…', 'Template…')}</option>
                ${SCRIPT_TEMPLATES.map((tpl) => `<option value="${tpl.id}">${escapeHtml(tpl.label)}</option>`).join('')}
              </select>
              <button class="mdr-icon-btn" style="width:30px;height:30px" data-action="export-script" title="${L('导出脚本', 'Export .user.js')}" aria-label="${L('导出', 'Export')}">${SVG.download}</button>
              <button class="mdr-btn mdr-btn-filled mdr-btn-sm" data-action="save-script">${SVG.save} ${L('保存', 'Save')}</button>
              <button class="mdr-icon-btn" style="width:30px;height:30px" data-action="delete-script" title="${L('删除脚本', 'Delete')}">${SVG.trash}</button>
            </div>
          </div>

          <div class="scr-editor-grid">
            <div id="script-editor-mount"></div>
          </div>

          <div class="mdr-panel" style="padding:12px 14px">
            <div class="mdr-between" style="margin-bottom:${state.showKvInspector ? '10px' : '0'}">
              <strong style="font-size:13px">${L('脚本存储', 'Script Storage')}</strong>
              <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-action="toggle-kv">
                ${state.showKvInspector ? L('收起', 'Hide') : L('展开', 'Show')}
              </button>
            </div>
            ${
              state.showKvInspector
                ? `
              <form class="scr-kv-add" id="gm-kv-form">
                <input class="mdr-input mdr-mono" name="key" placeholder="key" style="height:32px" required />
                <input class="mdr-input mdr-mono" name="value" placeholder='value (string / JSON)' style="height:32px" />
                <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" type="submit">${SVG.plus} Set</button>
              </form>
              <table class="mdr-table">
                <thead>
                  <tr>
                    <th style="width:28%">Key</th>
                    <th>Value</th>
                    <th style="width:40px"></th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    kvEntries.length
                      ? kvEntries
                          .map(
                            ([k, v]) => `
                          <tr>
                            <td class="mdr-mono">${escapeHtml(k)}</td>
                            <td class="mdr-mono" style="word-break:break-all;font-size:12px">${escapeHtml(v)}</td>
                            <td><button class="mdr-icon-btn" style="width:26px;height:26px" data-del-kv="${escapeHtml(k)}">${SVG.trash}</button></td>
                          </tr>`,
                          )
                          .join('')
                      : `<tr><td colspan="3" class="mdr-muted" style="text-align:center">${L('此脚本暂无 GM 存储键值', 'No GM storage keys')}</td></tr>`
                  }
                </tbody>
              </table>`
                : ''
            }
          </div>
          `
            : `
          <div class="mdr-panel mdr-between" style="margin:auto;max-width:520px;width:100%">
            <span class="mdr-muted">${L('选择脚本或从模板新建', 'Select a script or create from template')}</span>
            <div class="mdr-row">
              <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="create-tpl" data-tpl="gm-style">GM_addStyle</button>
              <button class="mdr-btn mdr-btn-filled mdr-btn-sm" data-action="create-tpl" data-tpl="blank">${SVG.plus} ${L('新建脚本', 'New Script')}</button>
            </div>
          </div>`
        }
      </section>
    </div>
  `
}

function renderPatchRowsHtml(): { tbodyHtml: string; count: number } {
  const q = state.patchQuery.trim().toLowerCase()
  const list = state.patches.filter((p) => {
    if (state.patchFilter !== 'all' && p.kind !== state.patchFilter) return false
    if (q) {
      const hay = `${p.hostPattern} ${p.selector ?? ''} ${p.payload}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  const kindLabel: Record<WebPatchRecord['kind'], string> = {
    hide: L('隐藏干扰元素', 'Hide Element'),
    css: L('CSS 样式补丁', 'CSS Patch'),
    dom: L('DOM 补丁', 'DOM Patch'),
  }
  const tbodyHtml = list.length
    ? list
        .map(
          (p) => `
        <tr>
          <td><input type="checkbox" class="mdr-switch" data-toggle-patch="${escapeHtml(p.id)}" ${p.enabled ? 'checked' : ''} /></td>
          <td class="mdr-mono">${escapeHtml(p.hostPattern)}</td>
          <td><span class="scr-tag ${p.kind === 'hide' ? 'grant' : 'start'}">${kindLabel[p.kind]}</span></td>
          <td class="mdr-mono" style="font-size:12px;word-break:break-all">
            ${p.selector ? `<div><strong>${escapeHtml(p.selector)}</strong></div>` : ''}
            <div class="mdr-muted">${escapeHtml(p.payload)}</div>
          </td>
          <td>
            <div class="mdr-row" style="gap:2px">
              <button class="mdr-icon-btn" style="width:28px;height:28px" data-edit-patch="${escapeHtml(p.id)}">${SVG.edit}</button>
              <button class="mdr-icon-btn" style="width:28px;height:28px" data-del-patch="${escapeHtml(p.id)}">${SVG.trash}</button>
            </div>
          </td>
        </tr>`,
        )
        .join('')
    : `<tr><td colspan="5" class="mdr-muted" style="text-align:center;padding:24px">${L('暂无持久化 DOM / CSS 补丁', 'No persisted patches')}</td></tr>`
  return { tbodyHtml, count: list.length }
}

function renderPatchesTab(): string {
  const { tbodyHtml, count } = renderPatchRowsHtml()
  const editing = state.patches.find((p) => p.id === state.editingPatchId) ?? null
  const kindLabel: Record<WebPatchRecord['kind'], string> = {
    hide: L('隐藏干扰元素', 'Hide Element'),
    css: L('CSS 样式补丁', 'CSS Patch'),
    dom: L('DOM 补丁', 'DOM Patch'),
  }

  return `
    <div class="scr-page-pad">
      <section class="mdr-panel">
        <div class="mdr-between" style="margin-bottom:10px">
          <strong style="font-size:14px">${editing ? L('编辑网页持久化补丁', 'Edit Web Patch') : L('新建可写网页 / 干扰消除规则', 'Add Writable Web / Distraction Rule')}</strong>
        </div>
        <form class="scr-patch-form" id="patch-form" style="display:flex;flex-direction:column;gap:10px;align-items:stretch">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <input class="mdr-input mdr-mono" name="hostPattern" value="${escapeHtml(editing?.hostPattern ?? '')}" placeholder="*.zhihu.com" style="flex:1 1 160px;min-width:140px" required />
            <select class="mdr-select" name="kind" id="patch-kind-select" style="flex:0 0 136px">
              <option value="hide" ${editing?.kind === 'hide' ? 'selected' : ''}>${kindLabel.hide}</option>
              <option value="css" ${editing?.kind === 'css' ? 'selected' : ''}>${kindLabel.css}</option>
              <option value="dom" ${editing?.kind === 'dom' ? 'selected' : ''}>${kindLabel.dom}</option>
            </select>
            <input class="mdr-input mdr-mono" name="selector" value="${escapeHtml(editing?.selector ?? '')}" placeholder=".Modal-wrapper, .ads-banner" style="flex:2 1 200px;min-width:160px" />
            <div class="mdr-row" style="gap:6px;flex:0 0 auto">
              <button class="mdr-btn mdr-btn-filled" type="submit">${editing ? L('更新', 'Update') : `${SVG.plus} ${L('添加', 'Add')}`}</button>
              ${editing ? `<button class="mdr-btn mdr-btn-outlined" type="button" data-action="cancel-patch-edit">${L('取消', 'Cancel')}</button>` : ''}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <div class="mdr-between" style="font-size:12px">
              <span class="mdr-muted">${L('补丁代码 (CSS / DOM JS · Ctrl+Enter 提交)', 'Patch Code (CSS / DOM JS · Ctrl+Enter to submit)')}</span>
              <span class="scr-tag mdr-mono" id="patch-lang-pill">${editing?.kind === 'dom' ? 'JavaScript' : 'CSS'}</span>
            </div>
            <div id="patch-payload-mount"></div>
          </div>
        </form>
      </section>

      <section class="mdr-panel">
        <div class="mdr-between" style="margin-bottom:12px;flex-wrap:wrap">
          <div class="mdr-row" style="gap:8px;flex-wrap:wrap">
            <input class="mdr-input" id="patch-search" value="${escapeHtml(state.patchQuery)}" placeholder="${L('筛选域名 / 选择器…', 'Filter host or selector…')}" style="height:30px;width:230px" />
            ${(
              [
                ['all', L('全部', 'All')],
                ['hide', L('干扰消除', 'Hide')],
                ['css', 'CSS'],
                ['dom', 'DOM'],
              ] as [PatchFilter, string][]
            )
              .map(
                ([k, lbl]) =>
                  `<button class="mdr-chip ${state.patchFilter === k ? 'selected' : ''}" style="height:28px;font-size:12px" data-patch-filter="${k}">${lbl}</button>`,
              )
              .join('')}
          </div>
          <span class="mdr-pill mdr-num" id="patch-count">${count} ${L('条规则', 'rules')}</span>
        </div>

        <table class="mdr-table">
          <thead>
            <tr>
              <th style="width:54px">${L('开关', 'On')}</th>
              <th style="width:170px">${L('域名匹配', 'Host')}</th>
              <th style="width:120px">${L('类型', 'Kind')}</th>
              <th>${L('选择器 / 补丁内容', 'Selector & Payload')}</th>
              <th style="width:76px"></th>
            </tr>
          </thead>
          <tbody id="patch-tbody">
            ${tbodyHtml}
          </tbody>
        </table>
      </section>
    </div>
  `
}

function renderSitesTab(): string {
  return `
    <div class="scr-page-pad">
      <section class="mdr-panel" style="display:flex;flex-direction:column;gap:14px">
        <div class="mdr-between" style="flex-wrap:wrap">
          <div class="mdr-row" style="gap:8px">
            <strong style="font-size:14px">${L('多容器标签隔离 (Containers)', 'Multi-Account Containers')}</strong>
            <span class="mdr-pill mdr-num">${state.containers.length}</span>
          </div>
          <form class="mdr-row" id="container-add-form" style="gap:8px;flex-wrap:wrap">
            <div class="mdr-row" style="gap:4px">
              ${CONTAINER_COLORS.map(
                (hex) =>
                  `<button type="button" class="mdr-icon-btn" data-pick-color="${hex}" style="width:20px;height:20px;background:${hex};border:2px solid ${
                    state.newContainerColor === hex ? 'var(--md-sys-color-on-surface)' : 'transparent'
                  }"></button>`,
              ).join('')}
            </div>
            <input class="mdr-input" name="name" placeholder="${L('新容器名称…', 'Container name…')}" style="height:30px;width:150px" required />
            <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" type="submit">${SVG.plus} ${L('创建', 'Add')}</button>
          </form>
        </div>

        <div class="scr-container-grid">
          ${state.containers
            .map(
              (c) => `
            <div class="scr-container-card">
              <div class="mdr-between">
                <div class="mdr-row" style="gap:8px">
                  <span class="scr-color-dot" style="background:${escapeHtml(c.color)}"></span>
                  <strong style="font-size:13.5px">${escapeHtml(c.name)}</strong>
                </div>
                <span class="mdr-pill mdr-num">${c.domains.length} ${L('域名', 'domains')}</span>
              </div>
              <div class="scr-chips">
                ${
                  c.domains.length
                    ? c.domains
                        .map(
                          (d) => `
                        <button class="mdr-chip selected mdr-mono" style="height:24px;font-size:11px;padding:0 9px" data-rm-c-domain="${escapeHtml(c.id)}|${escapeHtml(d)}" title="${L('点击移除', 'Remove')}">
                          ${escapeHtml(d)} ×
                        </button>`,
                        )
                        .join('')
                    : `<span class="mdr-muted" style="font-size:11.5px">${L('未绑定自动归类域名', 'No auto-assigned domains')}</span>`
                }
              </div>
              <form class="mdr-row" data-add-c-domain="${escapeHtml(c.id)}" style="gap:6px">
                <input class="mdr-input mdr-mono" name="domain" placeholder="github.com" style="height:28px;font-size:12px;flex:1" />
                <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" style="height:28px" type="submit">${SVG.plus}</button>
              </form>
            </div>`,
            )
            .join('')}
        </div>
      </section>

      <section class="mdr-panel" style="display:flex;flex-direction:column;gap:12px">
        <div class="mdr-between" style="flex-wrap:wrap">
          <strong style="font-size:14px">${L('按站点独立偏好记忆', 'Per-Site Preferences')}</strong>
          <form class="mdr-row" id="site-add-form" style="gap:8px">
            <input class="mdr-input mdr-mono" name="host" placeholder="bilibili.com / arxiv.org" style="height:30px;width:220px" required />
            <button class="mdr-btn mdr-btn-filled mdr-btn-sm" type="submit">${SVG.plus} ${L('添加站点', 'Add Site')}</button>
          </form>
        </div>

        <div class="scr-site-table-wrap">
          <table class="mdr-table scr-site-table">
            <thead>
              <tr>
                <th>${L('域名', 'Host')}</th>
                <th style="width:94px">${L('缩放', 'Zoom')}</th>
                <th style="width:94px">${L('倍速', 'Video')}</th>
                <th style="width:110px">UA</th>
                <th style="width:74px">${L('禁播', 'No Auto')}</th>
                <th style="width:74px">${L('阅读', 'Reader')}</th>
                <th style="width:74px">${L('上帝', 'God')}</th>
                <th style="width:130px">${L('容器', 'Container')}</th>
                <th style="width:38px"></th>
              </tr>
            </thead>
            <tbody>
              ${
                state.sitePrefs.length
                  ? state.sitePrefs
                      .map((sp) => {
                        const zoom = sp.zoom ?? 1
                        const rate = sp.videoRate ?? 1
                        const ua = sp.userAgent ?? 'default'
                        return `
                        <tr data-site-host="${escapeHtml(sp.host)}">
                          <td class="mdr-mono"><strong>${escapeHtml(sp.host)}</strong></td>
                          <td>
                            <select class="mdr-select mdr-num" data-site-field="zoom">
                              ${ZOOM_OPTIONS.map((z) => `<option value="${z}" ${Math.abs(zoom - z) < 0.01 ? 'selected' : ''}>${Math.round(z * 100)}%</option>`).join('')}
                            </select>
                          </td>
                          <td>
                            <select class="mdr-select mdr-num" data-site-field="videoRate">
                              ${RATE_OPTIONS.map((r) => `<option value="${r}" ${Math.abs(rate - r) < 0.01 ? 'selected' : ''}>${r}x</option>`).join('')}
                            </select>
                          </td>
                          <td>
                            <select class="mdr-select" data-site-field="userAgent">
                              <option value="default" ${ua === 'default' ? 'selected' : ''}>${L('默认', 'Default')}</option>
                              <option value="desktop" ${ua === 'desktop' ? 'selected' : ''}>${L('桌面', 'Desktop')}</option>
                              <option value="mobile" ${ua === 'mobile' ? 'selected' : ''}>${L('手机', 'Mobile')}</option>
                            </select>
                          </td>
                          <td><input type="checkbox" class="mdr-switch" style="transform:scale(0.84)" data-site-field="blockAutoplay" ${sp.blockAutoplay ? 'checked' : ''} /></td>
                          <td><input type="checkbox" class="mdr-switch" style="transform:scale(0.84)" data-site-field="autoReader" ${sp.autoReader ? 'checked' : ''} /></td>
                          <td><input type="checkbox" class="mdr-switch" style="transform:scale(0.84)" data-site-field="godMode" ${sp.godMode ? 'checked' : ''} /></td>
                          <td>
                            <select class="mdr-select" data-site-field="containerId">
                              <option value="">${L('默认', 'None')}</option>
                              ${state.containers
                                .map(
                                  (c) =>
                                    `<option value="${escapeHtml(c.id)}" ${sp.containerId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`,
                                )
                                .join('')}
                            </select>
                          </td>
                          <td><button class="mdr-icon-btn" style="width:26px;height:26px" data-del-site="${escapeHtml(sp.host)}">${SVG.trash}</button></td>
                        </tr>`
                      })
                      .join('')
                  : `<tr><td colspan="9" class="mdr-muted" style="text-align:center;padding:24px">${L('暂无站点规则', 'No site rules')}</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `
}

async function main() {
  await bootMdrPage('scripts')
  await loadAllData()

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  const topbar = createTopbar({
    pageId: 'scripts',
    rightHtml: `
      <button class="mdr-icon-btn" data-page-action="import" title="${L('导入脚本', 'Import .user.js')}" aria-label="${L('导入脚本', 'Import .user.js')}">${SVG.upload}</button>
      <button class="mdr-icon-btn" data-page-action="new" title="${L('新建脚本', 'New Script')}" aria-label="${L('新建脚本', 'New Script')}">${SVG.plus}</button>
    `,
  })
  app.appendChild(topbar)

  const shell = document.createElement('main')
  shell.className = 'scr-shell'
  app.appendChild(shell)

  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.js,.user.js'
  fileInput.hidden = true
  app.appendChild(fileInput)

  let activeScriptEditor: MdrCodeEditorHandle | null = null
  let activePatchEditor: MdrCodeEditorHandle | null = null

  const destroyActiveEditors = () => {
    activeScriptEditor?.destroy()
    activeScriptEditor = null
    activePatchEditor?.destroy()
    activePatchEditor = null
  }

  const mountActiveEditors = () => {
    if (state.tab === 'userscripts') {
      const mountEl = shell.querySelector<HTMLElement>('#script-editor-mount')
      if (!mountEl) return
      activeScriptEditor = mountCodeEditor(mountEl, {
        id: 'script-editor',
        value: state.draftCode,
        language: 'javascript',
        height: '390px',
        onChange: (val) => {
          state.draftCode = val
          if (!state.dirty) {
            state.dirty = true
            const badge = shell.querySelector<HTMLElement>('#script-dirty-badge')
            if (badge) badge.hidden = false
          }
          const prev = shell.querySelector<HTMLElement>('#script-preview')
          if (prev) prev.innerHTML = highlightJs(val)
        },
        onCtrlS: () => {
          void saveCurrentScript()
        },
        onCtrlEnter: () => {
          void saveCurrentScript()
        },
      })
    } else if (state.tab === 'patches') {
      const mountEl = shell.querySelector<HTMLElement>('#patch-payload-mount')
      if (!mountEl) return
      const editing = state.patches.find((p) => p.id === state.editingPatchId) ?? null
      const kindSelect = shell.querySelector<HTMLSelectElement>('#patch-kind-select')
      const initKind = (kindSelect?.value ?? editing?.kind ?? 'hide') as WebPatchRecord['kind']
      activePatchEditor = mountCodeEditor(mountEl, {
        id: 'patch-payload-editor',
        value: state.patchDraftPayload || editing?.payload || '',
        language: initKind === 'dom' ? 'javascript' : 'css',
        compact: true,
        minHeight: '78px',
        maxHeight: '220px',
        lineWrapping: true,
        placeholder:
          initKind === 'dom'
            ? "document.querySelector('.banner')?.remove()"
            : 'display: none !important;',
        onChange: (val) => {
          state.patchDraftPayload = val
        },
        onCtrlEnter: () => {
          shell.querySelector<HTMLFormElement>('#patch-form')?.requestSubmit()
        },
      })
    }
  }

  const render = () => {
    destroyActiveEditors()
    shell.innerHTML = `
      <div class="scr-subbar">
        <div class="mdr-tabs" role="tablist">
          <button class="mdr-tab ${state.tab === 'userscripts' ? 'active' : ''}" data-hub-tab="userscripts">${L('用户脚本', 'UserScripts')} (${state.scripts.length})</button>
          <button class="mdr-tab ${state.tab === 'patches' ? 'active' : ''}" data-hub-tab="patches">${L('可写网页与干扰消除', 'Writable Web & Patches')} (${state.patches.length})</button>
          <button class="mdr-tab ${state.tab === 'sites' ? 'active' : ''}" data-hub-tab="sites">${L('站点偏好与多容器', 'Site Prefs & Containers')}</button>
        </div>
      </div>
      ${
        state.tab === 'userscripts'
          ? renderUserScriptsTab()
          : state.tab === 'patches'
            ? renderPatchesTab()
            : renderSitesTab()
      }
    `
    mountActiveEditors()
  }

  const createScriptFromTemplate = async (tplId: ScriptTemplateId) => {
    const tpl = SCRIPT_TEMPLATES.find((t) => t.id === tplId) ?? SCRIPT_TEMPLATES[0]
    const record = scriptFromCode(tpl.code)
    const saved = await mdrBridge.db.scripts.upsert(record)
    state.scripts = [saved, ...state.scripts.filter((s) => s.id !== saved.id)]
    state.selectedScriptId = saved.id
    state.draftCode = saved.code
    state.dirty = false
    state.gmValues = await loadGmValues(saved.id)
    state.tab = 'userscripts'
    showToast(`${L('已创建', 'Created')} ${saved.name}`)
    render()
  }

  const saveCurrentScript = async () => {
    const current = state.scripts.find((s) => s.id === state.selectedScriptId)
    if (!current) return
    const updated = scriptFromCode(state.draftCode, current)
    const saved = await mdrBridge.db.scripts.upsert(updated)
    state.scripts = state.scripts.map((s) => (s.id === saved.id ? saved : s))
    state.dirty = false
    showToast(`${L('已保存', 'Saved')} ${saved.name}`)
    render()
  }

  const importScriptText = async (fileName: string, code: string) => {
    const fallbackName = fileName.replace(/\.user\.js$|\.js$/i, '')
    const record = scriptFromCode(code, undefined, fallbackName)
    const saved = await mdrBridge.db.scripts.upsert(record)
    state.scripts = [saved, ...state.scripts.filter((s) => s.id !== saved.id)]
    state.selectedScriptId = saved.id
    state.draftCode = saved.code
    state.dirty = false
    state.gmValues = await loadGmValues(saved.id)
    state.tab = 'userscripts'
    showToast(`${L('已导入脚本', 'Imported')} ${saved.name}`)
    render()
  }

  // Topbar actions
  topbar.addEventListener('click', (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-page-action]')?.dataset.pageAction
    if (act === 'new') {
      void createScriptFromTemplate('blank')
    } else if (act === 'import') {
      fileInput.click()
    }
  })

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file) await importScriptText(file.name, await file.text())
  })

  // Drag-and-drop .user.js installation
  shell.addEventListener('dragover', (e) => {
    e.preventDefault()
    shell.querySelector('#script-dropzone')?.classList.add('dragover')
  })
  shell.addEventListener('dragleave', () => {
    shell.querySelector('#script-dropzone')?.classList.remove('dragover')
  })
  shell.addEventListener('drop', async (e) => {
    e.preventDefault()
    shell.querySelector('#script-dropzone')?.classList.remove('dragover')
    const file = e.dataTransfer?.files?.[0]
    if (file) await importScriptText(file.name, await file.text())
  })

  // Click delegation
  shell.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement

    const hubTab = target.closest<HTMLButtonElement>('[data-hub-tab]')
    if (hubTab) {
      state.tab = hubTab.dataset.hubTab as HubTab
      render()
      return
    }

    // Prevent script item click when clicking the switch inside it
    if (target.matches('[data-toggle-script]')) return

    const scriptItem = target.closest<HTMLElement>('[data-select-script]')
    if (scriptItem) {
      const id = scriptItem.dataset.selectScript!
      const found = state.scripts.find((s) => s.id === id)
      if (found) {
        state.selectedScriptId = found.id
        state.draftCode = found.code
        state.dirty = false
        state.gmValues = await loadGmValues(found.id)
        render()
      }
      return
    }

    const delKv = target.closest<HTMLElement>('[data-del-kv]')
    if (delKv && state.selectedScriptId) {
      await deleteGmValue(state.selectedScriptId, delKv.dataset.delKv!)
      render()
      return
    }

    const patchFilter = target.closest<HTMLButtonElement>('[data-patch-filter]')
    if (patchFilter) {
      state.patchFilter = patchFilter.dataset.patchFilter as PatchFilter
      render()
      return
    }

    const editPatch = target.closest<HTMLElement>('[data-edit-patch]')
    if (editPatch) {
      state.editingPatchId = editPatch.dataset.editPatch!
      state.patchDraftPayload = state.patches.find((p) => p.id === state.editingPatchId)?.payload ?? ''
      render()
      return
    }

    const delPatch = target.closest<HTMLElement>('[data-del-patch]')
    if (delPatch) {
      const id = delPatch.dataset.delPatch!
      await mdrBridge.db.patches.remove(id)
      state.patches = state.patches.filter((p) => p.id !== id)
      if (state.editingPatchId === id) state.editingPatchId = null
      showToast(L('已删除补丁', 'Patch deleted'))
      render()
      return
    }

    const pickColor = target.closest<HTMLElement>('[data-pick-color]')
    if (pickColor) {
      state.newContainerColor = pickColor.dataset.pickColor!
      shell.querySelectorAll<HTMLElement>('[data-pick-color]').forEach((el) => {
        el.style.borderColor =
          el.dataset.pickColor === state.newContainerColor ? 'var(--md-sys-color-on-surface)' : 'transparent'
      })
      return
    }

    const rmCDomain = target.closest<HTMLElement>('[data-rm-c-domain]')
    if (rmCDomain) {
      const [cid, domain] = rmCDomain.dataset.rmCDomain!.split('|')
      const profile = state.containers.find((c) => c.id === cid)
      if (profile) {
        const updated: ContainerProfile = {
          ...profile,
          domains: profile.domains.filter((d) => d !== domain),
        }
        state.containers = await mdrBridge.browser.containers.upsert(updated)
        render()
      }
      return
    }

    const delSite = target.closest<HTMLElement>('[data-del-site]')
    if (delSite) {
      const rawHost = delSite.dataset.delSite!
      const normHost = rawHost.trim().toLowerCase()
      state.sitePrefs = state.sitePrefs.filter((s) => s.host.toLowerCase() !== normHost)
      if (normHost && !state.dismissedSiteHosts.includes(normHost)) {
        state.dismissedSiteHosts = [...state.dismissedSiteHosts, normHost]
      }

      let deletedInDb = false
      if (mdrBridge.isNative()) {
        try {
          await mdrBridge.raw('db.sitePrefs.delete', { host: normHost })
          if (rawHost !== normHost) {
            await mdrBridge.raw('db.sitePrefs.delete', { host: rawHost }).catch(() => {})
          }
          deletedInDb = true
        } catch {
          deletedInDb = false
        }
      }
      if (!deletedInDb) {
        await mdrBridge.settings
          .setSitePrefs({
            host: normHost,
            zoom: 1,
            videoRate: 1,
            userAgent: 'default',
            blockAutoplay: false,
            autoReader: false,
            godMode: false,
            containerId: null,
          })
          .catch(() => {})
      }

      await Promise.all([persistHostList(), persistDismissedHosts()])
      showToast(`${normHost} ${L('已清除偏好', 'preferences cleared')}`)
      render()
      return
    }

    const actBtn = target.closest<HTMLElement>('[data-action]')
    if (!actBtn) return
    const action = actBtn.dataset.action

    if (action === 'save-script') {
      await saveCurrentScript()
    } else if (action === 'toggle-preview') {
      state.showSyntaxPreview = !state.showSyntaxPreview
      render()
    } else if (action === 'toggle-kv') {
      state.showKvInspector = !state.showKvInspector
      render()
    } else if (action === 'create-tpl') {
      await createScriptFromTemplate((actBtn.dataset.tpl as ScriptTemplateId) ?? 'blank')
    } else if (action === 'export-script') {
      const current = state.scripts.find((s) => s.id === state.selectedScriptId)
      if (!current) return
      const blob = new Blob([state.draftCode], { type: 'application/javascript;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${current.name.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase()}.user.js`
      a.click()
      URL.revokeObjectURL(url)
    } else if (action === 'delete-script') {
      const id = state.selectedScriptId
      if (!id) return
      await mdrBridge.db.scripts.remove(id)
      state.scripts = state.scripts.filter((s) => s.id !== id)
      const next = state.scripts[0] ?? null
      state.selectedScriptId = next?.id ?? null
      state.draftCode = next?.code ?? ''
      state.dirty = false
      state.gmValues = next ? await loadGmValues(next.id) : {}
      showToast(L('已删除脚本', 'Script deleted'))
      render()
    } else if (action === 'cancel-patch-edit') {
      state.editingPatchId = null
      state.patchDraftPayload = ''
      render()
    }
  })

  // Change events (toggles, template select, per-site prefs)
  shell.addEventListener('change', async (e) => {
    const target = e.target as HTMLElement

    if (target.matches('[data-toggle-script]')) {
      const input = target as HTMLInputElement
      const id = input.dataset.toggleScript!
      await mdrBridge.db.scripts.toggle(id, input.checked)
      state.scripts = state.scripts.map((s) => (s.id === id ? { ...s, enabled: input.checked } : s))
      render()
    } else if (target.id === 'template-picker') {
      const sel = target as HTMLSelectElement
      const tpl = SCRIPT_TEMPLATES.find((t) => t.id === sel.value)
      if (tpl) {
        state.draftCode = tpl.code
        state.dirty = true
        render()
      }
    } else if (target.id === 'patch-kind-select') {
      const kind = (target as HTMLSelectElement).value as WebPatchRecord['kind']
      activePatchEditor?.setLanguage(kind === 'dom' ? 'javascript' : 'css')
      const pill = shell.querySelector<HTMLElement>('#patch-lang-pill')
      if (pill) pill.textContent = kind === 'dom' ? 'JavaScript' : 'CSS'
    } else if (target.matches('[data-toggle-patch]')) {
      const input = target as HTMLInputElement
      const found = state.patches.find((p) => p.id === input.dataset.togglePatch)
      if (!found) return
      const saved = await mdrBridge.db.patches.upsert({ ...found, enabled: input.checked, updatedAt: Date.now() })
      state.patches = state.patches.map((p) => (p.id === saved.id ? saved : p))
      render()
    } else if (target.matches('[data-site-field]')) {
      const row = target.closest<HTMLTableRowElement>('tr[data-site-host]')
      if (!row) return
      const host = row.dataset.siteHost!
      const field = target.dataset.siteField as keyof SitePreference
      const existing = state.sitePrefs.find((s) => s.host === host) ?? { host }
      const next: SitePreference = { ...existing }

      if (field === 'zoom' || field === 'videoRate') {
        next[field] = Number((target as HTMLSelectElement).value)
      } else if (field === 'userAgent') {
        next.userAgent = (target as HTMLSelectElement).value as SitePreference['userAgent']
      } else if (field === 'containerId') {
        next.containerId = (target as HTMLSelectElement).value || null
      } else if (field === 'blockAutoplay' || field === 'autoReader' || field === 'godMode') {
        next[field] = (target as HTMLInputElement).checked
      }

      const saved = await mdrBridge.settings.setSitePrefs(next)
      state.sitePrefs = state.sitePrefs.map((s) => (s.host === host ? saved : s))
      const normHost = host.toLowerCase()
      if (state.dismissedSiteHosts.includes(normHost)) {
        state.dismissedSiteHosts = state.dismissedSiteHosts.filter((h) => h !== normHost)
        await persistDismissedHosts()
      }
      await persistHostList()
      showToast(`${host} ${L('已保存', 'saved')}`)
    }
  })

  // Search inputs (in-place list update so CodeMirror, forms, and IME composition stay intact)
  shell.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement
    if (target.id === 'script-search') {
      state.scriptQuery = target.value
      const listEl = shell.querySelector<HTMLElement>('#script-list')
      if (listEl) listEl.innerHTML = renderScriptListHtml()
    } else if (target.id === 'patch-search') {
      state.patchQuery = target.value
      const { tbodyHtml, count } = renderPatchRowsHtml()
      const tbody = shell.querySelector<HTMLElement>('#patch-tbody')
      if (tbody) tbody.innerHTML = tbodyHtml
      const countEl = shell.querySelector<HTMLElement>('#patch-count')
      if (countEl) countEl.textContent = `${count} ${L('条规则', 'rules')}`
    }
  })

  // Form submissions
  shell.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement

    if (form.id === 'gm-kv-form' && state.selectedScriptId) {
      e.preventDefault()
      const fd = new FormData(form)
      const key = String(fd.get('key') ?? '').trim()
      const val = String(fd.get('value') ?? '')
      if (!key) return
      await saveGmValue(state.selectedScriptId, key, val)
      showToast(`GM_setValue("${key}")`)
      render()
    } else if (form.id === 'patch-form') {
      e.preventDefault()
      const fd = new FormData(form)
      const hostPattern = String(fd.get('hostPattern') ?? '').trim()
      const kind = String(fd.get('kind') ?? 'hide') as WebPatchRecord['kind']
      const selector = String(fd.get('selector') ?? '').trim()
      let payload = (activePatchEditor?.getValue() ?? '').trim()
      if (!payload && kind === 'hide' && selector) {
        payload = `${selector} { display: none !important; }`
      }
      if (!hostPattern) return
      const existing = state.patches.find((p) => p.id === state.editingPatchId)
      const patch: WebPatchRecord = {
        id: existing?.id ?? `patch_${Date.now().toString(36)}`,
        hostPattern,
        kind,
        selector: selector || undefined,
        payload,
        enabled: existing?.enabled ?? true,
        updatedAt: Date.now(),
      }
      const saved = await mdrBridge.db.patches.upsert(patch)
      state.patches = [saved, ...state.patches.filter((p) => p.id !== saved.id)]
      state.editingPatchId = null
      state.patchDraftPayload = ''
      showToast(L('补丁已保存', 'Patch saved'))
      render()
    } else if (form.id === 'container-add-form') {
      e.preventDefault()
      const fd = new FormData(form)
      const name = String(fd.get('name') ?? '').trim()
      if (!name) return
      const profile: ContainerProfile = {
        id: `c_${Date.now().toString(36)}`,
        name,
        color: state.newContainerColor,
        domains: [],
      }
      state.containers = await mdrBridge.browser.containers.upsert(profile)
      showToast(`${L('已创建容器', 'Container added')}: ${name}`)
      render()
    } else if (form.dataset.addCDomain) {
      e.preventDefault()
      const cid = form.dataset.addCDomain
      const fd = new FormData(form)
      const domain = String(fd.get('domain') ?? '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split('/')[0]
      if (!domain) return
      const profile = state.containers.find((c) => c.id === cid)
      if (!profile) return
      const domains = Array.from(new Set([...profile.domains, domain]))
      state.containers = await mdrBridge.browser.containers.upsert({ ...profile, domains })
      if (state.dismissedSiteHosts.includes(domain)) {
        state.dismissedSiteHosts = state.dismissedSiteHosts.filter((h) => h !== domain)
        await persistDismissedHosts()
      }
      render()
    } else if (form.id === 'site-add-form') {
      e.preventDefault()
      const fd = new FormData(form)
      const host = String(fd.get('host') ?? '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split('/')[0]
      if (!host) return
      if (state.dismissedSiteHosts.includes(host)) {
        state.dismissedSiteHosts = state.dismissedSiteHosts.filter((h) => h !== host)
        await persistDismissedHosts()
      }
      if (!state.sitePrefs.some((s) => s.host.toLowerCase() === host)) {
        const pref = await mdrBridge.settings.setSitePrefs({
          host,
          zoom: 1,
          videoRate: 1,
          userAgent: 'default',
          blockAutoplay: false,
          autoReader: false,
          godMode: false,
          containerId: null,
        })
        state.sitePrefs = [pref, ...state.sitePrefs]
        await persistHostList()
      }
      render()
    }
  })

  render()
}

void main()
