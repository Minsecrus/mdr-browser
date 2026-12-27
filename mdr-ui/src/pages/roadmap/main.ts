import { marked } from 'marked'
import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  showToast,
  type BookShelfEntry,
  type RoadmapNode,
} from '@shared/index'
import {
  BUILTIN_NODE_IDS,
  CS_TRUNKS,
  LAB_MODULE_OPTIONS,
  NODE_HEIGHT,
  NODE_WIDTH,
  createDefaultGraph,
  emptyGraphPrefs,
  exportToRoadmapShJson,
  getColumnHeaderX,
  getTrunkForDomain,
  hydrateGraph,
  parseRoadmapShJson,
  type DomainId,
  type GraphDocument,
  type GraphNode,
  type RoadmapGraphPrefs,
  type TrunkId,
} from './data'
import './roadmap.css'

const PREFS_KEY = 'roadmap.graph.v1'
const SVG_NS = 'http://www.w3.org/2000/svg'

interface Viewport {
  x: number
  y: number
  scale: number
}

const state: {
  doc: GraphDocument
  prefs: RoadmapGraphPrefs
  books: BookShelfEntry[]
  selectedId: string | null
  hoveredId: string | null
  activeTrunk: TrunkId | 'all'
  statusFilter: 'all' | 'todo' | 'learning' | 'done'
  search: string
  view: Viewport
  notePreview: boolean
  ankiOpen: boolean
} = {
  doc: createDefaultGraph(),
  prefs: emptyGraphPrefs(),
  books: [],
  selectedId: null,
  hoveredId: null,
  activeTrunk: 'all',
  statusFilter: 'all',
  search: '',
  view: { x: 24, y: 20, scale: 0.72 },
  notePreview: false,
  ankiOpen: false,
}

const ui = {
  progressText: null as HTMLElement | null,
  progressFill: null as HTMLElement | null,
  chipsWrap: null as HTMLElement | null,
  searchInput: null as HTMLInputElement | null,
  searchClear: null as HTMLButtonElement | null,
  stage: null as HTMLElement | null,
  svg: null as SVGSVGElement | null,
  vpGroup: null as SVGGElement | null,
  headersLayer: null as SVGGElement | null,
  edgesLayer: null as SVGGElement | null,
  nodesLayer: null as SVGGElement | null,
  zoomLabel: null as HTMLButtonElement | null,
  inspector: null as HTMLElement | null,
  modalBackdrop: null as HTMLElement | null,
  modalBox: null as HTMLElement | null,
}

let noteSaveTimer: number | null = null

function tr(zh: string, en: string): string {
  return getLocale() === 'zh' ? zh : en
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isDarkTheme(): boolean {
  return document.documentElement.getAttribute('data-theme') === 'dark'
}

function trunkAccent(domain: string): string {
  const trunk = getTrunkForDomain(domain)
  return isDarkTheme() ? trunk.colorDark : trunk.colorLight
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v))
    }
  }
  return node
}

function sanitizeMarkdownHtml(md: string): string {
  const rawHtml = marked.parse(md, { async: false }) as string
  const parser = new DOMParser()
  const doc = parser.parseFromString(rawHtml, 'text/html')
  doc.querySelectorAll('script,style,iframe,object,embed,form,meta,link').forEach((el) => el.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase()
      const val = attr.value.trim().toLowerCase()
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name)
      } else if ((name === 'href' || name === 'src') && (val.startsWith('javascript:') || val.startsWith('vbscript:'))) {
        el.removeAttribute(attr.name)
      }
    }
  })
  return doc.body.innerHTML
}

function toBridgeNode(n: GraphNode): RoadmapNode {
  return {
    id: n.id,
    domain: n.domain,
    title: n.title,
    status: n.status,
    labId: n.labId || undefined,
    bookRef: n.bookRef || undefined,
    note: n.note || undefined,
    deps: [...n.deps],
  }
}

async function persistGraphPrefs(): Promise<void> {
  const positions: Record<string, { x: number; y: number }> = {}
  const labInputs: Record<string, string> = {}
  const customNodes: GraphNode[] = []
  for (const n of state.doc.nodes) {
    positions[n.id] = { x: Math.round(n.x), y: Math.round(n.y) }
    if (n.labInput) labInputs[n.id] = n.labInput
    if (state.prefs.importedMode || n.custom || !BUILTIN_NODE_IDS.has(n.id)) {
      customNodes.push({ ...n, deps: [...n.deps] })
    }
  }
  state.prefs = {
    ...state.prefs,
    version: 1,
    title: state.doc.title,
    positions,
    labInputs,
    customNodes,
    extraEdges: state.doc.edges.filter((e) => {
      const target = state.doc.nodes.find((n) => n.id === e.target)
      return !target || !target.deps.includes(e.source)
    }),
  }
  await mdrBridge.db.preferences.set(PREFS_KEY, state.prefs)
}

async function saveNode(node: GraphNode): Promise<void> {
  await mdrBridge.db.roadmap.upsertNode(toBridgeNode(node))
  await persistGraphPrefs()
}

async function updateNodeStatus(id: string, status: RoadmapNode['status']): Promise<void> {
  const node = state.doc.nodes.find((n) => n.id === id)
  if (!node) return
  node.status = status
  renderProgress()
  renderGraph()
  if (state.selectedId === id) updateInspectorStatusInPlace(node)
  await mdrBridge.db.roadmap.setNodeStatus(id, status)
  // Ensure node also exists in DB if it hasn't been upserted yet
  await mdrBridge.db.roadmap.upsertNode(toBridgeNode(node))
  await persistGraphPrefs()
}

function cycleStatus(s: RoadmapNode['status']): RoadmapNode['status'] {
  if (s === 'todo') return 'learning'
  if (s === 'learning') return 'done'
  return 'todo'
}

function matchesFilter(node: GraphNode): boolean {
  if (state.activeTrunk !== 'all') {
    const trunk = getTrunkForDomain(node.domain)
    if (trunk.id !== state.activeTrunk) return false
  }
  if (state.statusFilter !== 'all' && node.status !== state.statusFilter) return false
  const q = state.search.trim().toLowerCase()
  if (q) {
    const hay = `${node.title} ${node.domain} ${node.id} ${node.note ?? ''} ${node.labId ?? ''}`.toLowerCase()
    if (!hay.includes(q)) return false
  }
  return true
}

function syncViewportTransform(): void {
  if (!ui.vpGroup) return
  ui.vpGroup.setAttribute(
    'transform',
    `translate(${state.view.x.toFixed(1)}, ${state.view.y.toFixed(1)}) scale(${state.view.scale.toFixed(4)})`,
  )
  if (ui.zoomLabel) {
    ui.zoomLabel.textContent = `${Math.round(state.view.scale * 100)}%`
  }
}

function fitView(): void {
  if (!ui.stage || state.doc.nodes.length === 0) return
  const rect = ui.stage.getBoundingClientRect()
  if (rect.width < 40 || rect.height < 40) return

  const visible = state.doc.nodes.filter(matchesFilter)
  const list = visible.length > 0 ? visible : state.doc.nodes

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of list) {
    if (n.x < minX) minX = n.x
    if (n.y < minY) minY = n.y
    if (n.x + NODE_WIDTH > maxX) maxX = n.x + NODE_WIDTH
    if (n.y + NODE_HEIGHT > maxY) maxY = n.y + NODE_HEIGHT
  }
  // Include column headers when showing default layout
  if (!state.prefs.importedMode && minY > 40) minY = 26

  const pad = 42
  const contentW = Math.max(220, maxX - minX)
  const contentH = Math.max(180, maxY - minY)
  const scale = Math.min(1.15, Math.max(0.32, Math.min((rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH)))

  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  state.view.scale = scale
  state.view.x = rect.width / 2 - cx * scale
  state.view.y = rect.height / 2 - cy * scale
  syncViewportTransform()
}

function zoomAt(factor: number, clientX?: number, clientY?: number): void {
  if (!ui.stage) return
  const rect = ui.stage.getBoundingClientRect()
  const px = clientX !== undefined ? clientX - rect.left : rect.width / 2
  const py = clientY !== undefined ? clientY - rect.top : rect.height / 2
  const nextScale = Math.min(2.2, Math.max(0.28, state.view.scale * factor))
  const ratio = nextScale / state.view.scale
  state.view.x = px - (px - state.view.x) * ratio
  state.view.y = py - (py - state.view.y) * ratio
  state.view.scale = nextScale
  syncViewportTransform()
}

function renderProgress(): void {
  const total = state.doc.nodes.length
  const done = state.doc.nodes.filter((n) => n.status === 'done').length
  if (ui.progressText) ui.progressText.textContent = `${done}/${total}`
  if (ui.progressFill) ui.progressFill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`
}

function renderFilterChips(): void {
  if (!ui.chipsWrap) return
  const dark = isDarkTheme()
  const chips: string[] = [
    `<button type="button" class="mdr-chip rm-chip ${state.activeTrunk === 'all' ? 'selected' : ''}" data-trunk="all">${tr('全部', 'All')}</button>`,
  ]
  for (const trunk of CS_TRUNKS) {
    const color = dark ? trunk.colorDark : trunk.colorLight
    const label = getLocale() === 'zh' ? trunk.shortZh : trunk.shortEn
    chips.push(
      `<button type="button" class="mdr-chip rm-chip ${state.activeTrunk === trunk.id ? 'selected' : ''}" data-trunk="${trunk.id}">
        <span class="rm-chip-dot" style="background:${color}"></span>${esc(label)}
      </button>`,
    )
  }
  ui.chipsWrap.innerHTML = chips.join('')
}

function edgePath(src: GraphNode, dst: GraphNode): { d: string; isCross: boolean } {
  const sameCol = Math.abs(src.x - dst.x) < 40
  if (sameCol && dst.y >= src.y) {
    const x1 = src.x + NODE_WIDTH / 2
    const y1 = src.y + NODE_HEIGHT
    const x2 = dst.x + NODE_WIDTH / 2
    const y2 = dst.y
    const dy = Math.max(24, (y2 - y1) * 0.45)
    return {
      d: `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`,
      isCross: false,
    }
  }
  // Cross-trunk or horizontal connection: exit nearest horizontal edge
  const goingRight = dst.x >= src.x
  const x1 = goingRight ? src.x + NODE_WIDTH : src.x
  const y1 = src.y + NODE_HEIGHT / 2
  const x2 = goingRight ? dst.x : dst.x + NODE_WIDTH
  const y2 = dst.y + NODE_HEIGHT / 2
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.42)
  const c1x = goingRight ? x1 + dx : x1 - dx
  const c2x = goingRight ? x2 - dx : x2 + dx
  return {
    d: `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`,
    isCross: !sameCol,
  }
}

function renderGraph(): void {
  if (!ui.headersLayer || !ui.edgesLayer || !ui.nodesLayer) return
  ui.headersLayer.innerHTML = ''
  ui.edgesLayer.innerHTML = ''
  ui.nodesLayer.innerHTML = ''

  const focusId = state.hoveredId ?? state.selectedId
  const hasFilter = state.activeTrunk !== 'all' || state.statusFilter !== 'all' || state.search.trim().length > 0
  const searchQuery = state.search.trim().toLowerCase()
  const nodeMap = new Map(state.doc.nodes.map((n) => [n.id, n]))

  // 1. Trunk column headers (for standard 8-trunk graph)
  if (!state.prefs.importedMode) {
    CS_TRUNKS.forEach((trunk, idx) => {
      const trunkNodes = state.doc.nodes.filter((n) => getTrunkForDomain(n.domain).id === trunk.id)
      const doneCnt = trunkNodes.filter((n) => n.status === 'done').length
      const hx = getColumnHeaderX(idx)
      const g = svgEl('g', {
        class: 'rm-trunk-header',
        transform: `translate(${hx}, 26)`,
        'data-trunk-header': trunk.id,
      })
      const color = isDarkTheme() ? trunk.colorDark : trunk.colorLight
      g.appendChild(svgEl('rect', { width: NODE_WIDTH, height: 36, rx: 10 }))
      g.appendChild(svgEl('circle', { cx: 14, cy: 18, r: 4.5, fill: color }))
      const label = svgEl('text', { x: 26, y: 22 })
      label.textContent = getLocale() === 'zh' ? trunk.labelZh : trunk.labelEn
      g.appendChild(label)
      const cnt = svgEl('text', {
        class: 'rm-trunk-count',
        x: NODE_WIDTH - 10,
        y: 22,
        'text-anchor': 'end',
      })
      cnt.textContent = `${doneCnt}/${trunkNodes.length}`
      g.appendChild(cnt)
      ui.headersLayer!.appendChild(g)
    })
  }

  // 2. Edges
  const upstreamIds = new Set<string>()
  const downstreamIds = new Set<string>()
  if (focusId) {
    for (const e of state.doc.edges) {
      if (e.target === focusId) upstreamIds.add(e.source)
      if (e.source === focusId) downstreamIds.add(e.target)
    }
  }

  for (const edge of state.doc.edges) {
    const src = nodeMap.get(edge.source)
    const dst = nodeMap.get(edge.target)
    if (!src || !dst) continue

    const { d, isCross } = edgePath(src, dst)
    const srcVis = matchesFilter(src)
    const dstVis = matchesFilter(dst)
    const cls = ['rm-edge']
    let marker = 'url(#rm-arrow)'

    if (isCross) cls.push('cross')
    if (focusId) {
      if (edge.target === focusId) {
        cls.push('upstream')
        marker = 'url(#rm-arrow-up)'
      } else if (edge.source === focusId) {
        cls.push('downstream')
        marker = 'url(#rm-arrow-down)'
      } else {
        cls.push('dim')
      }
    } else if (hasFilter && (!srcVis || !dstVis)) {
      cls.push('dim')
    }

    const path = svgEl('path', {
      class: cls.join(' '),
      d,
      'marker-end': marker,
      'data-edge-source': edge.source,
      'data-edge-target': edge.target,
    })
    ui.edgesLayer.appendChild(path)
  }

  // 3. Nodes
  for (const node of state.doc.nodes) {
    const vis = matchesFilter(node)
    const cls = ['rm-node', `status-${node.status}`]
    if (state.selectedId === node.id) cls.push('selected')
    if (searchQuery && vis) cls.push('search-hit')
    if (hasFilter && !vis) cls.push('dim')
    else if (focusId && focusId !== node.id && !upstreamIds.has(node.id) && !downstreamIds.has(node.id)) {
      cls.push('dim')
    }

    const g = svgEl('g', {
      class: cls.join(' '),
      transform: `translate(${node.x}, ${node.y})`,
      'data-node-id': node.id,
    })

    g.appendChild(
      svgEl('rect', {
        class: 'rm-node-card',
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        rx: 12,
      }),
    )

    // Left domain accent bar
    g.appendChild(
      svgEl('rect', {
        x: 6,
        y: 11,
        width: 3.5,
        height: NODE_HEIGHT - 22,
        rx: 2,
        fill: trunkAccent(node.domain),
      }),
    )

    // Title
    const titleEl = svgEl('text', { class: 'rm-node-title', x: 18, y: 24 })
    titleEl.textContent = node.title.length > 22 ? `${node.title.slice(0, 21)}…` : node.title
    g.appendChild(titleEl)

    // Compact metadata subtitle (lab tag + note/book indicator)
    const metaParts: string[] = []
    if (node.labId) metaParts.push(`lab:${node.labId}`)
    if (node.bookRef) metaParts.push('book')
    if (node.note && node.note.trim()) metaParts.push('note')
    const metaEl = svgEl('text', { class: 'rm-node-meta', x: 18, y: 42 })
    metaEl.textContent = metaParts.join(' · ') || node.domain
    g.appendChild(metaEl)

    // Right status indicator dot / check
    if (node.status === 'done') {
      g.appendChild(svgEl('circle', { cx: NODE_WIDTH - 17, cy: 19, r: 7, class: 'rm-status-dot-done' }))
      g.appendChild(
        svgEl('path', {
          d: `M ${NODE_WIDTH - 20.5} 19 L ${NODE_WIDTH - 18} 21.5 L ${NODE_WIDTH - 13.5} 16.5`,
          fill: 'none',
          stroke: 'var(--md-sys-color-on-primary)',
          'stroke-width': 1.8,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      )
    } else {
      g.appendChild(
        svgEl('circle', {
          cx: NODE_WIDTH - 17,
          cy: 19,
          r: 5,
          class: node.status === 'learning' ? 'rm-status-dot-learning' : 'rm-status-dot-todo',
        }),
      )
    }

    ui.nodesLayer.appendChild(g)
  }

  syncViewportTransform()
}

function updateDraggedNodeInPlace(node: GraphNode, nodeEl: SVGGElement): void {
  nodeEl.setAttribute('transform', `translate(${node.x}, ${node.y})`)
  if (!ui.edgesLayer) return
  const nodeMap = new Map(state.doc.nodes.map((n) => [n.id, n]))
  const escapedId = CSS.escape(node.id)
  const relatedPaths = ui.edgesLayer.querySelectorAll<SVGPathElement>(
    `path[data-edge-source="${escapedId}"], path[data-edge-target="${escapedId}"]`,
  )
  for (const path of relatedPaths) {
    const srcId = path.getAttribute('data-edge-source')
    const dstId = path.getAttribute('data-edge-target')
    const src = srcId ? nodeMap.get(srcId) : undefined
    const dst = dstId ? nodeMap.get(dstId) : undefined
    if (!src || !dst) continue
    const { d, isCross } = edgePath(src, dst)
    path.setAttribute('d', d)
    path.classList.toggle('cross', isCross)
  }
}

function buildLabUrl(node: GraphNode): string {
  const params = new URLSearchParams()
  if (node.labId) params.set('module', node.labId)
  if (node.labInput) params.set('input', node.labInput)
  return `mdr://lab?${params.toString()}`
}

function buildReaderUrl(bookRef: string): string {
  const trimmed = bookRef.trim()
  const hashIdx = trimmed.lastIndexOf('#')
  if (hashIdx > 0) {
    const pathPart = trimmed.slice(0, hashIdx).trim()
    const anchor = trimmed.slice(hashIdx + 1).trim().replace(/^p(?:age)?=/i, '')
    const params = new URLSearchParams({ path: pathPart })
    if (anchor) params.set('page', anchor)
    return `mdr://reader?${params.toString()}`
  }
  return `mdr://reader?path=${encodeURIComponent(trimmed)}`
}

function buildDepChipsHtml(node: GraphNode): string {
  const chips = node.deps
    .map((depId) => {
      const target = state.doc.nodes.find((n) => n.id === depId)
      const label = target ? target.title : depId
      return `<span class="rm-dep-tag">${esc(label)}<button type="button" data-rm-dep="${esc(depId)}" title="${tr('移除', 'Remove')}">×</button></span>`
    })
    .join('')
  return chips || `<span class="mdr-muted" style="font-size:11.5px">${tr('无', 'None')}</span>`
}

function buildDepCandidateOptionsHtml(node: GraphNode): string {
  const depCandidates = state.doc.nodes.filter((n) => n.id !== node.id && !node.deps.includes(n.id))
  return [
    `<option value="">${tr('+ 添加前置节点…', '+ Add prerequisite…')}</option>`,
    ...depCandidates.map((c) => `<option value="${esc(c.id)}">${esc(c.title)} (${esc(c.domain)})</option>`),
  ].join('')
}

function buildNotePaneHtml(node: GraphNode): string {
  return state.notePreview
    ? `<div class="rm-note-preview">${
        node.note?.trim()
          ? sanitizeMarkdownHtml(node.note)
          : `<span class="mdr-muted">${tr('暂无笔记', 'No notes')}</span>`
      }</div>`
    : `<textarea class="mdr-textarea rm-note-area" data-insp-note placeholder="${tr('记录要点、公式或代码片段…', 'Key points, formulas, snippets…')}">${esc(node.note ?? '')}</textarea>`
}

function updateInspectorStatusInPlace(node: GraphNode): void {
  const el = ui.inspector
  if (!el || el.classList.contains('hidden')) return
  el.querySelectorAll<HTMLButtonElement>('[data-set-status]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setStatus === node.status)
  })
}

function updateInspectorNotePaneInPlace(node: GraphNode): void {
  const el = ui.inspector
  if (!el || el.classList.contains('hidden')) return
  el.querySelectorAll<HTMLButtonElement>('[data-note-mode]').forEach((btn) => {
    const isPreviewBtn = btn.dataset.noteMode === 'preview'
    btn.classList.toggle('active', isPreviewBtn === state.notePreview)
  })
  const pane = el.querySelector<HTMLElement>('[data-note-pane]')
  if (pane) pane.innerHTML = buildNotePaneHtml(node)
}

function updateInspectorDepsInPlace(node: GraphNode): void {
  const el = ui.inspector
  if (!el || el.classList.contains('hidden')) return
  const chipsEl = el.querySelector<HTMLElement>('.rm-dep-chips')
  if (chipsEl) chipsEl.innerHTML = buildDepChipsHtml(node)
  const addSel = el.querySelector<HTMLSelectElement>('[data-prop-add-dep]')
  if (addSel) {
    addSel.innerHTML = buildDepCandidateOptionsHtml(node)
    addSel.value = ''
  }
}

function renderInspector(): void {
  const el = ui.inspector
  if (!el) return
  const node = state.selectedId ? state.doc.nodes.find((n) => n.id === state.selectedId) : null
  if (!node) {
    el.classList.add('hidden')
    el.innerHTML = ''
    return
  }

  el.classList.remove('hidden')
  const trunk = getTrunkForDomain(node.domain)
  const accent = trunkAccent(node.domain)
  const bookOptions = [
    `<option value="">${tr('选择书架书籍…', 'Select book…')}</option>`,
    ...state.books.map(
      (b) =>
        `<option value="${esc(b.path)}" ${node.bookRef?.startsWith(b.path) ? 'selected' : ''}>${esc(b.title)} (${b.format.toUpperCase()})</option>`,
    ),
  ].join('')

  const domainOptions = [
    ...CS_TRUNKS.map((t) => `<option value="${t.id}" ${node.domain === t.id ? 'selected' : ''}>${esc(getLocale() === 'zh' ? t.labelZh : t.labelEn)}</option>`),
    `<option value="ux" ${node.domain === 'ux' ? 'selected' : ''}>UI / UX</option>`,
  ].join('')

  const labOptions = LAB_MODULE_OPTIONS.map(
    (opt) => `<option value="${opt.id}" ${(node.labId ?? '') === opt.id ? 'selected' : ''}>${esc(opt.label)}</option>`,
  ).join('')

  const defaultBack =
    node.note && node.note.trim()
      ? node.note.trim()
      : `${getLocale() === 'zh' ? trunk.labelZh : trunk.labelEn}${node.deps.length ? ` · Prereqs: ${node.deps.join(', ')}` : ''}`

  el.innerHTML = `
    <div class="rm-insp-head">
      <div class="rm-insp-title-wrap">
        <span class="rm-insp-domain-pill">
          <span class="rm-chip-dot" data-insp-accent-dot style="background:${accent}"></span>
          ${esc(getLocale() === 'zh' ? trunk.shortZh : trunk.shortEn)} · ${esc(node.id)}
        </span>
        <h2 class="rm-insp-title">${esc(node.title)}</h2>
      </div>
      <button type="button" class="mdr-icon-btn" data-insp="close" title="${tr('关闭', 'Close')}">${iconSvg('close', 16)}</button>
    </div>

    <div class="rm-insp-body">
      <div class="rm-section">
        <span class="rm-label">${tr('进度状态', 'Status')}</span>
        <div class="mdr-segmented rm-status-seg">
          <button type="button" data-set-status="todo" class="${node.status === 'todo' ? 'active' : ''}">${tr('待学', 'Todo')}</button>
          <button type="button" data-set-status="learning" class="${node.status === 'learning' ? 'active' : ''}">${tr('学习中', 'Learning')}</button>
          <button type="button" data-set-status="done" class="${node.status === 'done' ? 'active' : ''}">${tr('已掌握', 'Done')}</button>
        </div>
      </div>

      <div class="rm-actions-row">
        ${
          node.labId
            ? `<button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-insp="open-lab">${iconSvg('cpu', 14)} ${tr('打开沙盒', 'Open Lab')}</button>`
            : ''
        }
        <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-insp="toggle-anki">${iconSvg('sparkles', 14)} + ${tr('Anki 卡片', 'Anki Card')}</button>
      </div>

      <div class="rm-anki-box ${state.ankiOpen ? '' : 'hidden'}" data-anki-box>
        <div class="rm-section-head">
          <span class="rm-label">${tr('新建 Anki 卡片', 'New Anki Card')}</span>
          <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" data-insp="save-anki">${tr('保存卡片', 'Save Card')}</button>
        </div>
        <input type="text" class="mdr-input" data-anki-front value="${esc(node.title)}" placeholder="${tr('正面问题', 'Front')}" style="height:32px;font-size:12.5px" />
        <textarea class="mdr-textarea" data-anki-back rows="3" placeholder="${tr('背面答案', 'Back')}" style="font-size:12.5px">${esc(defaultBack)}</textarea>
      </div>

      <div class="rm-section">
        <span class="rm-label">${tr('关联书籍', 'Book Reference')}</span>
        <div class="rm-book-row">
          <select class="mdr-select" data-insp-book-select>${bookOptions}</select>
        </div>
        <div class="rm-book-row">
          <input type="text" class="mdr-input" data-insp-book-input value="${esc(node.bookRef ?? '')}" placeholder="${tr('路径或 path#页码', 'Path or path#page')}" />
          <button type="button" class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-insp="open-book" ${node.bookRef?.trim() ? '' : 'disabled'}>${iconSvg('book', 14)} ${tr('打开', 'Open')}</button>
        </div>
      </div>

      <div class="rm-section">
        <div class="rm-section-head">
          <span class="rm-label">${tr('Markdown 笔记', 'Notes (Markdown)')}</span>
          <div class="mdr-segmented" style="padding:2px">
            <button type="button" data-note-mode="edit" class="${!state.notePreview ? 'active' : ''}" style="height:22px;padding:0 9px;font-size:11.5px">${tr('编辑', 'Edit')}</button>
            <button type="button" data-note-mode="preview" class="${state.notePreview ? 'active' : ''}" style="height:22px;padding:0 9px;font-size:11.5px">${tr('预览', 'Preview')}</button>
          </div>
        </div>
        <div data-note-pane>${buildNotePaneHtml(node)}</div>
      </div>

      <details class="rm-details">
        <summary>${tr('节点属性', 'Node Properties')}</summary>
        <div class="rm-details-body">
          <div class="rm-field">
            <span class="rm-label">${tr('标题', 'Title')}</span>
            <input type="text" class="mdr-input" data-prop-title value="${esc(node.title)}" />
          </div>
          <div class="rm-field-grid">
            <div class="rm-field">
              <span class="rm-label">${tr('领域', 'Domain')}</span>
              <select class="mdr-select" data-prop-domain>${domainOptions}</select>
            </div>
            <div class="rm-field">
              <span class="rm-label">Lab ID</span>
              <select class="mdr-select" data-prop-lab>${labOptions}</select>
            </div>
          </div>
          <div class="rm-field">
            <span class="rm-label">Lab Input</span>
            <input type="text" class="mdr-input mdr-mono" data-prop-lab-input value="${esc(node.labInput ?? '')}" placeholder="e.g. 0.1+0.2" />
          </div>
          <div class="rm-field">
            <span class="rm-label">${tr('前置依赖', 'Prerequisites')}</span>
            <div class="rm-dep-chips">${buildDepChipsHtml(node)}</div>
            <div class="rm-book-row" style="margin-top:4px">
              <select class="mdr-select" data-prop-add-dep>${buildDepCandidateOptionsHtml(node)}</select>
            </div>
          </div>
          <div class="mdr-between" style="margin-top:4px">
            <button type="button" class="mdr-btn mdr-btn-outlined mdr-btn-sm rm-btn-danger" data-insp="delete-node">${tr('删除节点', 'Delete Node')}</button>
            <button type="button" class="mdr-btn mdr-btn-filled mdr-btn-sm" data-insp="save-props">${tr('应用修改', 'Apply')}</button>
          </div>
        </div>
      </details>
    </div>
  `
}

function bindInspectorEvents(): void {
  const el = ui.inspector
  if (!el) return

  el.addEventListener('click', (e) => {
    const target = (e.target as Element).closest<HTMLElement>('[data-insp], [data-set-status], [data-note-mode], [data-rm-dep]')
    if (!target) return
    const node = state.selectedId ? state.doc.nodes.find((n) => n.id === state.selectedId) : null
    if (!node) return

    if (target.dataset.setStatus) {
      const next = target.dataset.setStatus as RoadmapNode['status']
      void updateNodeStatus(node.id, next)
      return
    }

    if (target.dataset.noteMode) {
      state.notePreview = target.dataset.noteMode === 'preview'
      updateInspectorNotePaneInPlace(node)
      return
    }

    if (target.dataset.rmDep) {
      const depId = target.dataset.rmDep
      const edgeId = `e:${depId}->${node.id}`
      node.deps = node.deps.filter((d) => d !== depId)
      state.doc.edges = state.doc.edges.filter((ed) => !(ed.source === depId && ed.target === node.id))
      if (!state.prefs.removedEdges.includes(edgeId)) state.prefs.removedEdges.push(edgeId)
      renderGraph()
      updateInspectorDepsInPlace(node)
      void saveNode(node)
      return
    }

    const action = target.dataset.insp
    if (action === 'close') {
      state.selectedId = null
      state.ankiOpen = false
      renderGraph()
      renderInspector()
    } else if (action === 'open-lab' && node.labId) {
      void mdrBridge.browser.openUrl(buildLabUrl(node))
    } else if (action === 'toggle-anki') {
      state.ankiOpen = !state.ankiOpen
      el.querySelector('[data-anki-box]')?.classList.toggle('hidden', !state.ankiOpen)
    } else if (action === 'save-anki') {
      const frontInput = el.querySelector<HTMLInputElement>('[data-anki-front]')
      const backInput = el.querySelector<HTMLTextAreaElement>('[data-anki-back]')
      const front = frontInput?.value.trim() || node.title
      const back = backInput?.value.trim() || node.title
      const trunk = getTrunkForDomain(node.domain)
      void mdrBridge.db.anki
        .upsert({
          id: `rm_${node.id}_${Date.now().toString(36)}`,
          front,
          back,
          deck: `CS / ${trunk.shortEn}`,
          sourceUrl: `mdr://roadmap#${node.id}`,
          ease: 2.5,
          intervalDays: 0,
          reps: 0,
          dueAt: Date.now(),
        })
        .then(() => {
          state.ankiOpen = false
          el.querySelector('[data-anki-box]')?.classList.add('hidden')
          showToast(tr('已加入 Anki 复习牌组', 'Added Anki card'))
        })
    } else if (action === 'open-book') {
      const ref = node.bookRef?.trim()
      if (ref) void mdrBridge.browser.openUrl(buildReaderUrl(ref))
    } else if (action === 'save-props') {
      const titleVal = el.querySelector<HTMLInputElement>('[data-prop-title]')?.value.trim()
      const domainVal = el.querySelector<HTMLSelectElement>('[data-prop-domain]')?.value
      const labVal = el.querySelector<HTMLSelectElement>('[data-prop-lab]')?.value
      const labInVal = el.querySelector<HTMLInputElement>('[data-prop-lab-input]')?.value.trim() ?? ''
      if (titleVal) node.title = titleVal
      if (domainVal) node.domain = domainVal
      node.labId = labVal || undefined
      node.labInput = labInVal
      renderGraph()
      renderInspector()
      void saveNode(node).then(() => showToast(tr('节点已更新', 'Node updated')))
    } else if (action === 'delete-node') {
      const idToRemove = node.id
      state.doc.nodes = state.doc.nodes.filter((n) => n.id !== idToRemove)
      for (const n of state.doc.nodes) {
        n.deps = n.deps.filter((d) => d !== idToRemove)
      }
      state.doc.edges = state.doc.edges.filter((ed) => ed.source !== idToRemove && ed.target !== idToRemove)
      if (!state.prefs.deletedIds.includes(idToRemove)) {
        state.prefs.deletedIds.push(idToRemove)
      }
      state.selectedId = null
      state.ankiOpen = false
      renderProgress()
      renderGraph()
      renderInspector()
      void persistGraphPrefs().then(() => showToast(tr('已删除节点', 'Node deleted')))
    }
  })

  el.addEventListener('change', (e) => {
    const node = state.selectedId ? state.doc.nodes.find((n) => n.id === state.selectedId) : null
    if (!node) return
    const t = e.target as HTMLElement
    if (t.matches('[data-insp-book-select]')) {
      const val = (t as HTMLSelectElement).value
      if (val) {
        node.bookRef = val
        const inp = el.querySelector<HTMLInputElement>('[data-insp-book-input]')
        if (inp) inp.value = val
        const btn = el.querySelector<HTMLButtonElement>('[data-insp="open-book"]')
        if (btn) btn.disabled = false
        renderGraph()
        void saveNode(node)
      }
    } else if (t.matches('[data-prop-add-dep]')) {
      const depId = (t as HTMLSelectElement).value
      if (depId && !node.deps.includes(depId)) {
        node.deps.push(depId)
        const key = `${depId}->${node.id}`
        const edgeId = `e:${key}`
        state.prefs.removedEdges = state.prefs.removedEdges.filter((id) => id !== edgeId)
        if (!state.doc.edges.some((ed) => ed.source === depId && ed.target === node.id)) {
          state.doc.edges.push({ id: edgeId, source: depId, target: node.id })
        }
        renderGraph()
        updateInspectorDepsInPlace(node)
        void saveNode(node)
      }
    }
  })

  el.addEventListener('input', (e) => {
    const node = state.selectedId ? state.doc.nodes.find((n) => n.id === state.selectedId) : null
    if (!node) return
    const t = e.target as HTMLElement
    if (t.matches('[data-insp-book-input]')) {
      node.bookRef = (t as HTMLInputElement).value
      const btn = el.querySelector<HTMLButtonElement>('[data-insp="open-book"]')
      if (btn) btn.disabled = !node.bookRef.trim()
      scheduleNodeSave(node)
    } else if (t.matches('[data-insp-note]')) {
      node.note = (t as HTMLTextAreaElement).value
      scheduleNodeSave(node)
    }
  })
}

function scheduleNodeSave(node: GraphNode): void {
  if (noteSaveTimer !== null) window.clearTimeout(noteSaveTimer)
  noteSaveTimer = window.setTimeout(() => {
    noteSaveTimer = null
    renderGraph()
    void saveNode(node)
  }, 380)
}

function closeModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  ui.modalBackdrop.classList.add('hidden')
  ui.modalBox.innerHTML = ''
}

function openAddNodeModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  const domainOpts = [
    ...CS_TRUNKS.map((t) => `<option value="${t.id}">${esc(getLocale() === 'zh' ? t.labelZh : t.labelEn)}</option>`),
    `<option value="ux">UI / UX</option>`,
  ].join('')
  const depOpts = [
    `<option value="">${tr('无前置依赖', 'None')}</option>`,
    ...state.doc.nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.title)} (${esc(n.domain)})</option>`),
  ].join('')

  ui.modalBox.innerHTML = `
    <div class="rm-modal-head">
      <h3 class="rm-modal-title">${tr('新增知识节点', 'Add Node')}</h3>
      <button type="button" class="mdr-icon-btn" data-modal-close>${iconSvg('close', 16)}</button>
    </div>
    <div class="rm-field">
      <span class="rm-label">${tr('节点标题', 'Title')}</span>
      <input type="text" class="mdr-input" id="rm-new-title" placeholder="e.g. Paxos Consensus" autofocus />
    </div>
    <div class="rm-field-grid">
      <div class="rm-field">
        <span class="rm-label">${tr('所属领域', 'Domain')}</span>
        <select class="mdr-select" id="rm-new-domain">${domainOpts}</select>
      </div>
      <div class="rm-field">
        <span class="rm-label">Lab ID</span>
        <select class="mdr-select" id="rm-new-lab">
          ${LAB_MODULE_OPTIONS.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="rm-field">
      <span class="rm-label">${tr('前置节点', 'Prerequisite')}</span>
      <select class="mdr-select" id="rm-new-dep">${depOpts}</select>
    </div>
    <div class="rm-modal-actions">
      <button type="button" class="mdr-btn mdr-btn-text" data-modal-close>${tr('取消', 'Cancel')}</button>
      <button type="button" class="mdr-btn mdr-btn-filled" id="rm-new-submit">${tr('添加', 'Add')}</button>
    </div>
  `
  ui.modalBackdrop.classList.remove('hidden')
  ui.modalBox.querySelector<HTMLInputElement>('#rm-new-title')?.focus()

  const domainSel = ui.modalBox.querySelector<HTMLSelectElement>('#rm-new-domain')
  const labSel = ui.modalBox.querySelector<HTMLSelectElement>('#rm-new-lab')
  if (domainSel && labSel) {
    labSel.value = 'bits'
    domainSel.addEventListener('change', () => {
      const v = domainSel.value
      labSel.value = v === 'ux' ? 'ux' : getTrunkForDomain(v).defaultLabId
    })
  }

  ui.modalBox.querySelector('#rm-new-submit')?.addEventListener('click', () => {
    const title = ui.modalBox!.querySelector<HTMLInputElement>('#rm-new-title')?.value.trim()
    if (!title) return
    const domain = (domainSel?.value || 'dsa') as DomainId
    const labId = labSel?.value || ''
    const depId = ui.modalBox!.querySelector<HTMLSelectElement>('#rm-new-dep')?.value || ''
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24)
    const id = `${domain}-${slug || 'node'}-${Date.now().toString(36).slice(-3)}`

    // Place near prerequisite or bottom of domain column
    const trunkIdx = CS_TRUNKS.findIndex((t) => t.id === getTrunkForDomain(domain).id)
    const depNode = depId ? state.doc.nodes.find((n) => n.id === depId) : null
    const colNodes = state.doc.nodes.filter((n) => getTrunkForDomain(n.domain).id === getTrunkForDomain(domain).id)
    const maxColY = colNodes.reduce((m, n) => Math.max(m, n.y), 0)

    const newNode: GraphNode = {
      id,
      domain,
      title,
      status: 'todo',
      labId: labId || undefined,
      labInput: '',
      bookRef: '',
      note: '',
      deps: depId ? [depId] : [],
      x: depNode ? depNode.x + 28 : getColumnHeaderX(Math.max(0, trunkIdx)),
      y: depNode ? depNode.y + 104 : maxColY > 0 ? maxColY + 104 : 88,
      custom: true,
    }
    state.doc.nodes.push(newNode)
    if (depId) {
      state.doc.edges.push({ id: `e:${depId}->${id}`, source: depId, target: id })
    }
    state.selectedId = id
    closeModal()
    renderProgress()
    renderGraph()
    renderInspector()
    void saveNode(newNode).then(() => showToast(tr('已添加节点', 'Node added')))
  })
}

function openImportModal(): void {
  if (!ui.modalBackdrop || !ui.modalBox) return
  ui.modalBox.innerHTML = `
    <div class="rm-modal-head">
      <h3 class="rm-modal-title">${tr('导入 roadmap.sh JSON', 'Import roadmap.sh JSON')}</h3>
      <button type="button" class="mdr-icon-btn" data-modal-close>${iconSvg('close', 16)}</button>
    </div>
    <div class="mdr-between">
      <label class="mdr-btn mdr-btn-tonal mdr-btn-sm">
        ${iconSvg('folder', 14)} ${tr('选择 .json 文件', 'Choose .json file')}
        <input type="file" accept=".json,application/json" id="rm-import-file" style="display:none" />
      </label>
      <div class="mdr-segmented" id="rm-import-mode">
        <button type="button" data-mode="replace" class="active">${tr('替换', 'Replace')}</button>
        <button type="button" data-mode="merge">${tr('合并', 'Merge')}</button>
      </div>
    </div>
    <textarea class="mdr-textarea mdr-mono" id="rm-import-text" rows="8" placeholder='{"title":"...","nodes":[...],"edges":[...]}'></textarea>
    <div class="rm-modal-actions">
      <button type="button" class="mdr-btn mdr-btn-text" data-modal-close>${tr('取消', 'Cancel')}</button>
      <button type="button" class="mdr-btn mdr-btn-filled" id="rm-import-submit">${tr('导入', 'Import')}</button>
    </div>
  `
  ui.modalBackdrop.classList.remove('hidden')

  let mode: 'replace' | 'merge' = 'replace'
  const modeSeg = ui.modalBox.querySelector('#rm-import-mode')
  modeSeg?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('button[data-mode]')
    if (!btn) return
    mode = btn.dataset.mode as 'replace' | 'merge'
    modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn))
  })

  const fileInput = ui.modalBox.querySelector<HTMLInputElement>('#rm-import-file')
  const textarea = ui.modalBox.querySelector<HTMLTextAreaElement>('#rm-import-text')
  textarea?.focus()
  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (!file) return
    void file.text().then((txt) => {
      if (textarea) textarea.value = txt
    })
  })

  ui.modalBox.querySelector('#rm-import-submit')?.addEventListener('click', () => {
    const rawText = textarea?.value.trim()
    if (!rawText) return
    try {
      const parsedJson = JSON.parse(rawText) as unknown
      const imported = parseRoadmapShJson(parsedJson)

      if (mode === 'replace') {
        state.doc = imported
        state.prefs = {
          ...emptyGraphPrefs(),
          title: imported.title,
          importedMode: true,
        }
      } else {
        const existing = new Map(state.doc.nodes.map((n) => [n.id, n]))
        for (const n of imported.nodes) {
          if (existing.has(n.id)) {
            const cur = existing.get(n.id)!
            Object.assign(cur, n)
          } else {
            state.doc.nodes.push(n)
          }
        }
        const edgeKeys = new Set(state.doc.edges.map((e) => `${e.source}->${e.target}`))
        for (const e of imported.edges) {
          const k = `${e.source}->${e.target}`
          if (!edgeKeys.has(k)) {
            state.doc.edges.push(e)
            edgeKeys.add(k)
          }
        }
      }

      state.selectedId = null
      state.activeTrunk = 'all'
      state.statusFilter = 'all'
      closeModal()
      renderFilterChips()
      renderProgress()
      renderGraph()
      renderInspector()
      fitView()

      void Promise.all([
        persistGraphPrefs(),
        ...imported.nodes.map((n) => mdrBridge.db.roadmap.upsertNode(toBridgeNode(n))),
      ]).then(() => showToast(tr(`已导入 ${imported.nodes.length} 个节点`, `Imported ${imported.nodes.length} nodes`)))
    } catch (err) {
      showToast(err instanceof Error ? err.message : tr('JSON 解析失败', 'Invalid JSON'))
    }
  })
}

function handleExportJson(): void {
  const payload = exportToRoadmapShJson(state.doc)
  const json = JSON.stringify(payload, null, 2)
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${state.doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'cs-roadmap'}.roadmap.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  showToast(tr('已导出 roadmap.sh JSON', 'Exported roadmap.sh JSON'))
}

async function handleResetGraph(): Promise<void> {
  const fresh = createDefaultGraph()
  state.doc = fresh
  state.prefs = emptyGraphPrefs()
  state.selectedId = null
  state.activeTrunk = 'all'
  state.statusFilter = 'all'
  state.search = ''
  if (ui.searchInput) ui.searchInput.value = ''
  if (ui.searchClear) ui.searchClear.style.display = 'none'
  renderFilterChips()
  renderProgress()
  renderGraph()
  renderInspector()
  fitView()
  await mdrBridge.db.preferences.set(PREFS_KEY, state.prefs)
  await Promise.all(fresh.nodes.map((n) => mdrBridge.db.roadmap.upsertNode(toBridgeNode(n))))
  showToast(tr('已重置知识图谱', 'Graph reset'))
}

function bindCanvasInteractions(): void {
  const stage = ui.stage
  const svg = ui.svg
  if (!stage || !svg) return

  let dragMode: 'none' | 'pan' | 'node' = 'none'
  let dragNode: GraphNode | null = null
  let dragNodeEl: SVGGElement | null = null
  let startClientX = 0
  let startClientY = 0
  let startOriginX = 0
  let startOriginY = 0
  let moved = false

  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const target = e.target as Element
    if (target.closest('.rm-zoom-bar, .rm-legend')) return

    const headerEl = target.closest<SVGGElement>('[data-trunk-header]')
    if (headerEl) {
      const trunkId = headerEl.getAttribute('data-trunk-header') as TrunkId
      state.activeTrunk = state.activeTrunk === trunkId ? 'all' : trunkId
      renderFilterChips()
      renderGraph()
      fitView()
      return
    }

    const nodeGroup = target.closest<SVGGElement>('[data-node-id]')
    startClientX = e.clientX
    startClientY = e.clientY
    moved = false

    if (nodeGroup) {
      const id = nodeGroup.getAttribute('data-node-id')!
      const node = state.doc.nodes.find((n) => n.id === id)
      if (!node) return
      dragMode = 'node'
      dragNode = node
      dragNodeEl = nodeGroup
      startOriginX = node.x
      startOriginY = node.y
      stage.setPointerCapture(e.pointerId)
    } else {
      dragMode = 'pan'
      startOriginX = state.view.x
      startOriginY = state.view.y
      stage.classList.add('panning')
      stage.setPointerCapture(e.pointerId)
    }
  })

  stage.addEventListener('pointermove', (e) => {
    if (dragMode === 'none') return
    const dx = e.clientX - startClientX
    const dy = e.clientY - startClientY
    if (!moved && Math.hypot(dx, dy) > 4) {
      moved = true
      if (dragMode === 'node' && dragNodeEl) dragNodeEl.classList.add('dragging')
    }
    if (!moved) return

    if (dragMode === 'pan') {
      state.view.x = startOriginX + dx
      state.view.y = startOriginY + dy
      syncViewportTransform()
    } else if (dragMode === 'node' && dragNode && dragNodeEl) {
      dragNode.x = Math.round(startOriginX + dx / state.view.scale)
      dragNode.y = Math.round(startOriginY + dy / state.view.scale)
      updateDraggedNodeInPlace(dragNode, dragNodeEl)
    }
  })

  const finishDrag = (e: PointerEvent) => {
    if (dragMode === 'none') return
    if (stage.hasPointerCapture(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId)
    }
    stage.classList.remove('panning')
    if (dragNodeEl) dragNodeEl.classList.remove('dragging')

    if (dragMode === 'node' && dragNode) {
      if (moved) {
        void persistGraphPrefs()
      } else if (state.selectedId !== dragNode.id) {
        state.selectedId = dragNode.id
        state.ankiOpen = false
        renderGraph()
        renderInspector()
      }
    } else if (dragMode === 'pan' && !moved && state.selectedId) {
      state.selectedId = null
      state.ankiOpen = false
      renderGraph()
      renderInspector()
    }

    dragMode = 'none'
    dragNode = null
    dragNodeEl = null
  }

  stage.addEventListener('pointerup', finishDrag)
  stage.addEventListener('pointercancel', finishDrag)

  stage.addEventListener('dblclick', (e) => {
    const nodeGroup = (e.target as Element).closest<SVGGElement>('[data-node-id]')
    if (!nodeGroup) return
    const id = nodeGroup.getAttribute('data-node-id')!
    const node = state.doc.nodes.find((n) => n.id === id)
    if (!node) return
    void updateNodeStatus(id, cycleStatus(node.status))
  })

  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.12 : 0.89
      zoomAt(factor, e.clientX, e.clientY)
    },
    { passive: false },
  )

  // Hover highlight for dependency edges
  svg.addEventListener('pointerover', (e) => {
    if (dragMode !== 'none') return
    const nodeGroup = (e.target as Element).closest<SVGGElement>('[data-node-id]')
    const nextId = nodeGroup?.getAttribute('data-node-id') ?? null
    if (nextId !== state.hoveredId) {
      state.hoveredId = nextId
      renderGraph()
    }
  })

  svg.addEventListener('pointerleave', () => {
    if (state.hoveredId !== null) {
      state.hoveredId = null
      renderGraph()
    }
  })
}

async function main() {
  await bootMdrPage('roadmap')

  const app = document.getElementById('app')!
  app.className = 'mdr-app'

  const topbar = createTopbar({
    pageId: 'roadmap',
    rightHtml: `
      <span class="rm-progress-pill" title="${tr('完成进度', 'Progress')}">
        <span data-rm-progress-text>0/56</span>
        <span class="rm-progress-bar"><span class="rm-progress-fill" data-rm-progress-fill style="width:0%"></span></span>
      </span>
      <button type="button" class="mdr-icon-btn" data-page-action="add-node" title="${tr('新建节点', 'Add node')}" aria-label="${tr('新建节点', 'Add node')}">${iconSvg('plus', 18)}</button>
      <button type="button" class="mdr-icon-btn" data-page-action="import" title="${tr('导入', 'Import')}" aria-label="${tr('导入', 'Import')}">${iconSvg('upload', 17)}</button>
      <button type="button" class="mdr-icon-btn" data-page-action="export" title="${tr('导出', 'Export')}" aria-label="${tr('导出', 'Export')}">${iconSvg('download', 17)}</button>
      <button type="button" class="mdr-icon-btn" data-page-action="reset" title="${tr('重置图谱', 'Reset')}" aria-label="${tr('重置', 'Reset')}">${iconSvg('restart', 18)}</button>
    `,
  })
  app.appendChild(topbar)

  const shell = document.createElement('div')
  shell.className = 'rm-shell'
  shell.innerHTML = `
    <div class="rm-subbar">
      <div class="rm-search">
        <span class="rm-search-icon">${iconSvg('search', 14)}</span>
        <input type="text" data-rm-search placeholder="${tr('搜索节点…', 'Search nodes…')}" />
        <button type="button" class="rm-search-clear" data-rm-search-clear style="display:none" title="${tr('清空', 'Clear')}">${iconSvg('close', 12)}</button>
      </div>
      <div class="rm-chips" data-rm-chips></div>
      <div class="mdr-segmented" data-rm-status-filter style="flex:none">
        <button type="button" data-sf="all" class="active">${tr('全部', 'All')}</button>
        <button type="button" data-sf="todo">${tr('待学', 'Todo')}</button>
        <button type="button" data-sf="learning">${tr('学习', 'Active')}</button>
        <button type="button" data-sf="done">${tr('完成', 'Done')}</button>
      </div>
    </div>

    <div class="rm-body">
      <div class="rm-stage" data-rm-stage>
        <svg class="rm-svg" data-rm-svg>
          <defs>
            <marker id="rm-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--md-sys-color-outline)" fill-opacity="0.55"></path>
            </marker>
            <marker id="rm-arrow-up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--md-sys-color-tertiary)"></path>
            </marker>
            <marker id="rm-arrow-down" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--md-sys-color-primary)"></path>
            </marker>
          </defs>
          <g data-rm-viewport>
            <g data-rm-headers></g>
            <g data-rm-edges></g>
            <g data-rm-nodes></g>
          </g>
        </svg>

        <div class="rm-zoom-bar">
          <button type="button" class="rm-zoom-btn" data-zoom="out" title="${tr('缩小', 'Zoom Out')}">−</button>
          <button type="button" class="rm-zoom-btn" data-zoom="reset" data-rm-zoom-label title="100%">100%</button>
          <button type="button" class="rm-zoom-btn" data-zoom="in" title="${tr('放大', 'Zoom In')}">+</button>
          <span class="rm-zoom-sep"></span>
          <button type="button" class="rm-zoom-btn" data-zoom="fit">${tr('适配', 'Fit')}</button>
        </div>

        <div class="rm-legend">
          <span class="rm-legend-item"><span class="rm-legend-dot" style="background:var(--md-sys-color-outline-variant)"></span>${tr('待学', 'Todo')}</span>
          <span class="rm-legend-item"><span class="rm-legend-dot" style="background:var(--md-sys-color-warning)"></span>${tr('学习中', 'Learning')}</span>
          <span class="rm-legend-item"><span class="rm-legend-dot" style="background:var(--md-sys-color-success)"></span>${tr('完成', 'Done')}</span>
        </div>
      </div>

      <aside class="rm-inspector hidden" data-rm-inspector></aside>
    </div>

    <div class="rm-modal-backdrop hidden" data-rm-modal-backdrop>
      <div class="rm-modal" data-rm-modal></div>
    </div>
  `
  app.appendChild(shell)

  ui.progressText = topbar.querySelector('[data-rm-progress-text]')
  ui.progressFill = topbar.querySelector('[data-rm-progress-fill]')
  ui.chipsWrap = shell.querySelector('[data-rm-chips]')
  ui.searchInput = shell.querySelector('[data-rm-search]')
  ui.searchClear = shell.querySelector('[data-rm-search-clear]')
  ui.stage = shell.querySelector('[data-rm-stage]')
  ui.svg = shell.querySelector('[data-rm-svg]')
  ui.vpGroup = shell.querySelector('[data-rm-viewport]')
  ui.headersLayer = shell.querySelector('[data-rm-headers]')
  ui.edgesLayer = shell.querySelector('[data-rm-edges]')
  ui.nodesLayer = shell.querySelector('[data-rm-nodes]')
  ui.zoomLabel = shell.querySelector('[data-rm-zoom-label]')
  ui.inspector = shell.querySelector('[data-rm-inspector]')
  ui.modalBackdrop = shell.querySelector('[data-rm-modal-backdrop]')
  ui.modalBox = shell.querySelector('[data-rm-modal]')

  // Topbar actions
  topbar.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-page-action]')
    if (!btn) return
    const act = btn.dataset.pageAction
    if (act === 'add-node') openAddNodeModal()
    else if (act === 'import') openImportModal()
    else if (act === 'export') handleExportJson()
    else if (act === 'reset') void handleResetGraph()
  })

  // Domain chips
  ui.chipsWrap?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-trunk]')
    if (!btn) return
    state.activeTrunk = btn.dataset.trunk as TrunkId | 'all'
    renderFilterChips()
    renderGraph()
    fitView()
  })

  // Status filter
  const sfWrap = shell.querySelector('[data-rm-status-filter]')
  sfWrap?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-sf]')
    if (!btn) return
    state.statusFilter = btn.dataset.sf as 'all' | 'todo' | 'learning' | 'done'
    sfWrap.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn))
    renderGraph()
  })

  // Search box
  ui.searchInput?.addEventListener('input', () => {
    state.search = ui.searchInput!.value
    if (ui.searchClear) ui.searchClear.style.display = state.search ? 'inline-flex' : 'none'
    renderGraph()
  })
  ui.searchInput?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && state.search.trim()) {
      const hit = state.doc.nodes.find(matchesFilter)
      if (hit) {
        state.selectedId = hit.id
        state.ankiOpen = false
        renderGraph()
        renderInspector()
      }
    }
  })
  ui.searchClear?.addEventListener('click', () => {
    if (!ui.searchInput) return
    ui.searchInput.value = ''
    state.search = ''
    ui.searchClear!.style.display = 'none'
    renderGraph()
  })

  // Zoom controls
  shell.querySelector('.rm-zoom-bar')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-zoom]')
    if (!btn) return
    const z = btn.dataset.zoom
    if (z === 'in') zoomAt(1.2)
    else if (z === 'out') zoomAt(0.82)
    else if (z === 'reset') {
      state.view.scale = 1
      syncViewportTransform()
    } else if (z === 'fit') {
      fitView()
    }
  })

  // Modal close handlers
  ui.modalBackdrop?.addEventListener('click', (e) => {
    if (e.target === ui.modalBackdrop || (e.target as Element).closest('[data-modal-close]')) {
      closeModal()
    }
  })

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const active = document.activeElement as HTMLElement | null
    const targetEl = e.target as HTMLElement | null
    const tag = (targetEl?.tagName || active?.tagName) ?? ''
    const editing =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      Boolean(targetEl?.isContentEditable || active?.isContentEditable)
    if (e.key === 'Escape') {
      if (tag === 'SELECT') return
      if (ui.modalBackdrop && !ui.modalBackdrop.classList.contains('hidden')) {
        closeModal()
      } else if (state.selectedId) {
        state.selectedId = null
        state.ankiOpen = false
        renderGraph()
        renderInspector()
      }
      return
    }
    if (editing) return
    if (e.key === '=' || e.key === '+') zoomAt(1.15)
    else if (e.key === '-') zoomAt(0.86)
    else if (e.key === '0') fitView()
  })

  // Re-render colors on theme toggle (both RPC event and DOM attribute mutation)
  const onThemeChange = () => {
    renderFilterChips()
    renderGraph()
    if (state.selectedId && ui.inspector) {
      const node = state.doc.nodes.find((n) => n.id === state.selectedId)
      const dot = ui.inspector.querySelector<HTMLElement>('[data-insp-accent-dot]')
      if (node && dot) dot.style.background = trunkAccent(node.domain)
    }
  }
  mdrBridge.on('settings:changed', onThemeChange)
  new MutationObserver(onThemeChange).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })

  bindCanvasInteractions()
  bindInspectorEvents()

  // Hydrate persisted graph + books list
  const [dbNodes, savedPrefs, books] = await Promise.all([
    mdrBridge.db.roadmap.getGraph().catch(() => [] as RoadmapNode[]),
    mdrBridge.db.preferences.get<RoadmapGraphPrefs | null>(PREFS_KEY, null).catch(() => null),
    mdrBridge.db.books.list().catch(() => [] as BookShelfEntry[]),
  ])

  state.books = books
  state.prefs = savedPrefs ?? emptyGraphPrefs()
  state.doc = hydrateGraph(dbNodes, savedPrefs)

  // Deep-link hash support (e.g., mdr://roadmap#db-btree)
  const hashId = window.location.hash.replace(/^#/, '').trim()
  if (hashId && state.doc.nodes.some((n) => n.id === hashId)) {
    state.selectedId = hashId
  }

  renderFilterChips()
  renderProgress()
  renderGraph()
  renderInspector()
  requestAnimationFrame(() => fitView())
}

void main()
