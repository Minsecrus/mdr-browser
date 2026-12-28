/**
 * mdr://lab — Offline CS Interactive Sandbox Shell
 * - Unified Single-Step Time Machine Timeline (Back / Play / Pause / Forward / Scrubber / Speed)
 * - URL Param Routing (?module=...&sub=...&input=...) for Reader & Webpage Mini Menu integration
 */

import { bootMdrPage, createTopbar, iconSvg, mdrBridge, type IconName } from '@shared/index'
import './lab.css'
import {
  el,
  isSql,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleId,
  type LabModuleInstance,
  type TimelineController,
  type TimelineSpec,
} from './shared'
import { L } from './ui'
import { bitsModule } from './modules/bits'
import { dsaModule } from './modules/dsa'
import { archOsModule } from './modules/arch-os'
import { netModule } from './modules/net'
import { compilerModule } from './modules/compiler'
import { dbModule } from './modules/db'
import { distModule } from './modules/dist'
import { secModule } from './modules/sec'
import { uxModule } from './modules/ux'
import { runnerModule } from './modules/runner'

const MODULES: LabModuleDefinition[] = [
  bitsModule,
  dsaModule,
  archOsModule,
  netModule,
  compilerModule,
  dbModule,
  distModule,
  secModule,
  uxModule,
  runnerModule,
]

const ALIAS_TO_SUB: Record<string, string> = {
  ieee: 'ieee',
  ieee754: 'ieee',
  float: 'ieee',
  endian: 'int',
  struct: 'struct',
  padding: 'struct',
  utf: 'utf',
  utf8: 'utf',
  gbk: 'utf',
  hash: 'hash',
  avl: 'trees',
  rb: 'trees',
  bplus: 'trees',
  heap: 'aux',
  trie: 'aux',
  dsu: 'aux',
  graph: 'graph',
  dijkstra: 'graph',
  astar: 'graph',
  dp: 'dp',
  bench: 'bench',
  riscv: 'riscv',
  rv32i: 'riscv',
  pipeline: 'riscv',
  cache: 'cache',
  vm: 'vm',
  tlb: 'vm',
  pagetable: 'vm',
  os: 'os',
  scheduler: 'os',
  deadlock: 'os',
  tcp: 'tcp',
  cwnd: 'tcp',
  cidr: 'cidr',
  subnet: 'cidr',
  lpm: 'lpm',
  routing: 'lpm',
  dns: 'dns',
  regex: 'regex',
  nfa: 'regex',
  dfa: 'regex',
  parser: 'parser',
  ast: 'parser',
  v8: 'v8',
  ignition: 'v8',
  bytecode: 'v8',
  sql: 'sql',
  sqlite: 'sql',
  mvcc: 'mvcc',
  raft: 'raft',
  bloom: 'bloom',
  ratelimit: 'ratelimit',
  aes: 'modes',
  dh: 'dh',
  merkle: 'merkle',
  xss: 'web',
  sqli: 'web',
  csp: 'web',
  fitts: 'fitts',
  hick: 'hick',
  gestalt: 'gestalt',
  oklch: 'oklch',
}

function resolveModule(raw: string | null): { id: LabModuleId; inferredSub: string | null } {
  if (!raw) return { id: 'bits', inferredSub: null }
  const q = raw.trim().toLowerCase()
  for (const m of MODULES) {
    if (m.id === q || m.aliases.includes(q)) {
      return { id: m.id, inferredSub: ALIAS_TO_SUB[q] ?? null }
    }
  }
  return { id: 'bits', inferredSub: null }
}

function inferModuleFromInput(input: string): LabModuleId {
  const s = input.trim()
  if (isSql(s)) return 'db'
  if (/^\s*(addi|add|sub|lw|sw|li|mv|jal|beq|bne)\b/i.test(s)) return 'arch'
  if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(s)) return 'net'
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$|^0x[0-9a-f]+$/i.test(s)) return 'bits'
  if (/[*+|()]/.test(s) && s.length <= 40 && !/\s/.test(s)) return 'compiler'
  return 'runner'
}

// ── Unified Single-Step Time Machine Bar ────────────────────────────────────

function createTimelineBar(): { bar: HTMLElement; controller: TimelineController } {
  const bar = el('div', { class: 'lab-timeline-bar is-hidden' })

  const controls = el('div', { class: 'lab-timeline-controls' })
  const btnReset = el('button', {
    class: 'mdr-icon-btn',
    title: L('回到开头', 'Back to the start'),
    html: iconSvg('skipPrevious', 18),
  })
  const btnBack = el('button', {
    class: 'mdr-icon-btn',
    title: L('上一步', 'Step back'),
    html: iconSvg('chevronLeft', 18),
  })
  const btnPlay = el('button', {
    class: 'mdr-icon-btn active',
    title: L('播放或暂停', 'Play or pause'),
    html: iconSvg('play', 18),
  })
  const btnFwd = el('button', {
    class: 'mdr-icon-btn',
    title: L('下一步', 'Step forward'),
    html: iconSvg('chevronRight', 18),
  })

  const speedSel = el('select', { class: 'mdr-select lab-select-sm', title: L('播放速度', 'Speed'), style: 'height:28px;' })
  for (const [val, lbl] of [['1100', '0.5×'], ['600', '1×'], ['300', '2×'], ['130', '4×']]) {
    const o = el('option', { value: val, text: lbl })
    if (val === '600') o.selected = true
    speedSel.appendChild(o)
  }

  controls.append(btnReset, btnBack, btnPlay, btnFwd, speedSel)

  const scrubberWrap = el('div', { class: 'lab-timeline-scrubber' })
  const range = el('input', { type: 'range', min: 0, max: 0, value: 0 }) as HTMLInputElement
  const badge = el('span', { class: 'lab-timeline-badge', text: '0 / 0' })
  scrubberWrap.append(range, badge)

  const noteEl = el('span', { class: 'lab-timeline-note', text: '' })

  bar.append(controls, scrubberWrap, noteEl)

  let spec: TimelineSpec | null = null
  let total = 0
  let current = 0
  let playing = false
  let timer: number | null = null

  const syncVisibility = () => {
    const hasTimeline = spec !== null
    controls.style.display = hasTimeline ? 'flex' : 'none'
    scrubberWrap.style.display = hasTimeline && !spec?.liveTick ? 'flex' : 'none'
    noteEl.style.display = hasTimeline && noteEl.textContent ? 'inline-block' : 'none'
    bar.classList.toggle('is-hidden', !hasTimeline)
  }

  const syncPlayIcon = () => {
    btnPlay.innerHTML = playing ? iconSvg('pause', 18) : iconSvg('play', 18)
  }

  const pause = () => {
    playing = false
    if (timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
    syncPlayIcon()
  }

  const stepBy = (delta: number) => {
    if (!spec) return
    if (spec.liveTick && delta > 0) {
      spec.liveTick()
      return
    }
    if (spec.onStep) {
      spec.onStep(delta)
      return
    }
    const maxIdx = Math.max(0, total - 1)
    const next = Math.max(0, Math.min(maxIdx, current + delta))
    current = next
    spec.onSeek(next)
  }

  const play = () => {
    if (!spec) return
    if (!spec.liveTick && current >= Math.max(0, total - 1)) {
      current = 0
      spec.onSeek(0)
    }
    pause()
    playing = true
    syncPlayIcon()
    const ms = Number(speedSel.value) || 600
    timer = window.setInterval(() => {
      if (!spec) {
        pause()
        return
      }
      if (spec.liveTick) {
        spec.liveTick()
        return
      }
      if (current >= Math.max(0, total - 1)) {
        pause()
        return
      }
      stepBy(1)
    }, ms)
  }

  btnPlay.addEventListener('click', () => (playing ? pause() : play()))
  btnBack.addEventListener('click', () => {
    pause()
    stepBy(-1)
  })
  btnFwd.addEventListener('click', () => {
    pause()
    stepBy(1)
  })
  btnReset.addEventListener('click', () => {
    pause()
    if (!spec) return
    if (spec.onReset) spec.onReset()
    else {
      current = 0
      spec.onSeek(0)
    }
  })
  range.addEventListener('input', () => {
    pause()
    if (!spec) return
    current = Number(range.value)
    spec.onSeek(current)
  })
  speedSel.addEventListener('change', () => {
    if (playing) play()
  })

  const controller: TimelineController = {
    bind(nextSpec: TimelineSpec) {
      pause()
      spec = nextSpec
      total = Math.max(1, nextSpec.total)
      current = Math.max(0, Math.min(nextSpec.current, total - 1))
      range.max = String(Math.max(0, total - 1))
      range.value = String(current)
      badge.textContent = nextSpec.liveTick ? `t=${current}` : `${current + 1} / ${total}`
      noteEl.textContent = nextSpec.label ?? ''
      noteEl.title = nextSpec.label ?? ''
      syncVisibility()
    },
    update(patch) {
      if (patch.total !== undefined) {
        total = Math.max(1, patch.total)
        range.max = String(Math.max(0, total - 1))
      }
      if (patch.current !== undefined) {
        current = Math.max(0, patch.current)
        range.value = String(Math.min(current, Math.max(0, total - 1)))
      }
      badge.textContent = spec?.liveTick ? `t=${current}` : `${current + 1} / ${total}`
      if (patch.label !== undefined) {
        noteEl.textContent = patch.label
        noteEl.title = patch.label
      }
      syncVisibility()
    },
    clear() {
      pause()
      spec = null
      noteEl.textContent = ''
      syncVisibility()
    },
    pause,
    play,
  }

  return { bar, controller }
}

// ── Main Boot ───────────────────────────────────────────────────────────────

async function main() {
  await bootMdrPage('lab')
  const app = document.getElementById('app')!
  app.innerHTML = ''
  app.className = 'mdr-app lab-app'

  const topbar = createTopbar({
    pageId: 'lab',
    rightHtml: `
      <button class="mdr-icon-btn" data-page-action="roadmap" title="${L('知识图谱', 'Roadmap')}" aria-label="${L('知识图谱', 'Roadmap')}">${iconSvg('map', 18)}</button>
      <button class="mdr-icon-btn" data-page-action="reset" title="${L('重置这个分类', 'Reset this topic')}" aria-label="${L('重置这个分类', 'Reset this topic')}">${iconSvg('restart', 18)}</button>
    `,
  })
  app.appendChild(topbar)

  const shell = el('div', { class: 'lab-shell' })
  const rail = el('nav', { class: 'lab-rail', 'aria-label': 'CS Lab Modules' })
  const workspace = el('div', { class: 'lab-workspace' })
  const head = el('header', { class: 'lab-head' })
  const { bar: timelineBar, controller: timeline } = createTimelineBar()
  const stage = el('main', { class: 'lab-stage', id: 'page-root' })

  workspace.append(head, stage, timelineBar)
  shell.append(rail, workspace)
  app.appendChild(shell)

  let activeId: LabModuleId = 'bits'
  let activeInstance: LabModuleInstance | null = null

  const LAB_RAIL_ICONS: Record<LabModuleId, IconName> = {
    bits: 'grid',
    dsa: 'accountTree',
    arch: 'cpu',
    net: 'globe',
    compiler: 'code',
    db: 'database',
    dist: 'dns',
    sec: 'shield',
    ux: 'palette',
    runner: 'terminal',
  }

  const railButtons = new Map<LabModuleId, HTMLButtonElement>()
  for (const mod of MODULES) {
    // The first eight are the courses.
    if (mod === uxModule) rail.appendChild(el('hr'))
    const btn = el('button', {
      class: 'lab-rail-btn',
      title: L(mod.titleZh, mod.titleEn),
      html: `${iconSvg(LAB_RAIL_ICONS[mod.id] ?? 'cpu', 19)}<span class="lab-rail-label">${L(mod.titleZh, mod.titleEn)}</span>`,
    }) as HTMLButtonElement
    btn.addEventListener('click', () => openModule(mod.id))
    rail.appendChild(btn)
    railButtons.set(mod.id, btn)
  }

  const setAddress = (values: Record<'module' | 'sub' | 'input', string | undefined>) => {
    const next = new URL(window.location.href)
    for (const [name, value] of Object.entries(values)) {
      if (value) next.searchParams.set(name, value)
      else next.searchParams.delete(name)
    }
    window.history.replaceState(null, '', next)
  }

  const showTabs: LabContext['showTabs'] = (tabs, active, onSelect) => {
    const bar = el('div', { class: 'lab-tabs', role: 'tablist' })
    const select = (id: string) => {
      for (const [index, tab] of tabs.entries()) {
        const node = bar.children[index] as HTMLElement
        node.setAttribute('aria-selected', String(tab.id === id))
        node.tabIndex = tab.id === id ? 0 : -1
        if (tab.id !== id) continue
        node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
    const open = (index: number) => {
      const tab = tabs[(index + tabs.length) % tabs.length]
      select(tab.id)
      setAddress({ module: activeId, sub: tab.id, input: undefined })
      stage.scrollTop = 0
      onSelect(tab.id)
    }
    tabs.forEach((tab, index) => {
      const node = el('button', { type: 'button', class: 'lab-tab', role: 'tab', title: tab.hint, text: tab.title })
      node.addEventListener('click', () => open(index))
      node.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
        if (!step) return
        open(index + step)
        ;(bar.querySelector('[aria-selected=true]') as HTMLElement).focus()
      })
      bar.appendChild(node)
    })
    head.replaceChildren(bar)
    select(active)
    if (tabs.length > 1) setAddress({ module: activeId, sub: active, input: new URL(window.location.href).searchParams.get('input') ?? undefined })
  }

  const openModule = (id: LabModuleId, input?: string, sub?: string) => {
    activeInstance?.destroy?.()
    activeInstance = null
    timeline.clear()

    activeId = id
    for (const [mid, btn] of railButtons.entries()) {
      btn.classList.toggle('active', mid === id)
    }

    setAddress({ module: id, sub, input })

    const mod = MODULES.find((m) => m.id === id) ?? MODULES[0]
    stage.innerHTML = ''
    const inst = mod.mount({
      container: stage,
      timeline,
      showTabs,
      initialInput: input ?? null,
      initialSub: sub ?? null,
    })
    activeInstance = inst ?? null
  }

  topbar.addEventListener('click', (e) => {
    const act = (e.target as Element).closest<HTMLElement>('[data-page-action]')?.dataset.pageAction
    if (act === 'reset') {
      if (activeInstance?.reset) activeInstance.reset()
      else openModule(activeId)
    } else if (act === 'roadmap') {
      void mdrBridge.browser.openUrl('mdr://roadmap')
    }
  })

  // Parse initial URL params (?module=...&sub=...&input=...)
  const params = new URLSearchParams(window.location.search)
  const rawMod = params.get('module')
  const rawInput = params.get('input')
  const rawSub = params.get('sub')

  let startId: LabModuleId = 'bits'
  let startSub: string | undefined = rawSub ?? undefined
  if (rawMod) {
    const resolved = resolveModule(rawMod)
    startId = resolved.id
    if (!startSub && resolved.inferredSub) startSub = resolved.inferredSub
  } else if (rawInput) {
    startId = inferModuleFromInput(rawInput)
  }

  // Also infer sub-tab from well-known roadmap labInput hints
  if (!startSub && rawInput) {
    const key = rawInput.trim().toLowerCase()
    if (ALIAS_TO_SUB[key]) {
      startSub = ALIAS_TO_SUB[key]
    } else if (startId === 'bits') {
      if (key.includes('char') || key.includes('struct')) startSub = 'struct'
      else if (key.startsWith('utf') || key.includes('gbk')) startSub = 'utf'
      else if (/^-\d+$|^0x/.test(key)) startSub = 'int'
    } else if (startId === 'dsa') {
      if (key.includes('hash')) startSub = 'hash'
      else if (key.includes('knapsack') || key.includes('lcs')) startSub = 'dp'
      else if (key.includes('sort')) startSub = 'bench'
    } else if (startId === 'arch') {
      if (key.includes('mlfq') || key.includes('sched') || key.includes('mutex')) startSub = 'os'
    } else if (startId === 'net') {
      if (/^\d+\.\d+\.\d+\.\d+/.test(key)) startSub = 'cidr'
      else if (key.includes('.')) startSub = 'dns'
    }
  }

  // module=trie is the tab of the heap too: the name says which of them.
  const variant = startId === 'dsa' && rawMod !== 'dsa' ? rawMod : null
  openModule(startId, rawInput ?? variant ?? undefined, startSub)
}

void main()
