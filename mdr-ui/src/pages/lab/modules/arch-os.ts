/**
 * Module 3: Computer Architecture & Operating Systems
 * - Real RV32I RISC-V Assembler + Single-Step CPU Emulator (32 regs, 5-stage pipeline, stack/mem)
 * - Set-Associative CPU Cache Simulator (1/2/4-way LRU, Tag/Index/Offset, Hit/Miss)
 * - Multi-Level Page Table + TLB Bit-by-Bit VA -> PA Translator
 * - OS Scheduler (RR / MLFQ / SJF) Gantt Chart + Deadlock Cycle / Banker's Algorithm
 */

import {
  createSubTabs,
  el,
  escHtml,
  getThemePalette,
  observeHiDpiCanvas,
  resolveCanvasFont,
  setupCanvas,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { ABI_NAMES, RV_PRESETS, runRv32i, type RvProgramResult } from './rv32i'

type ArchSub = 'riscv' | 'cache' | 'vm' | 'os'

// ── Cache Simulator Engine ──────────────────────────────────────────────────

interface CacheLine {
  valid: boolean
  tag: number
  lruStamp: number
  lastAddr: number
}

interface CacheStep {
  addr: number
  tag: number
  setIdx: number
  offset: number
  hit: boolean
  evicted: boolean
  wayUsed: number
  sets: CacheLine[][]
  hits: number
  misses: number
  note: string
}

function simulateCache(
  addrs: number[],
  ways: number,
  totalLines: number,
  blockBytes: number,
): { steps: CacheStep[]; offsetBits: number; indexBits: number; tagBits: number; numSets: number } {
  const numSets = Math.max(1, totalLines / ways)
  const offsetBits = Math.round(Math.log2(blockBytes))
  const indexBits = Math.round(Math.log2(numSets))
  const tagBits = 16 - offsetBits - indexBits

  const sets: CacheLine[][] = Array.from({ length: numSets }, () =>
    Array.from({ length: ways }, () => ({ valid: false, tag: 0, lruStamp: -1, lastAddr: 0 })),
  )
  const cloneSets = () => sets.map((s) => s.map((l) => ({ ...l })))

  const steps: CacheStep[] = []
  let hits = 0
  let misses = 0

  addrs.forEach((addr, tick) => {
    const offset = addr & ((1 << offsetBits) - 1)
    const setIdx = (addr >>> offsetBits) & ((1 << indexBits) - 1)
    const tag = addr >>> (offsetBits + indexBits)
    const set = sets[setIdx]

    let way = set.findIndex((l) => l.valid && l.tag === tag)
    let hit = false
    let evicted = false

    if (way !== -1) {
      hit = true
      hits++
      set[way].lruStamp = tick
      set[way].lastAddr = addr
    } else {
      misses++
      way = set.findIndex((l) => !l.valid)
      if (way === -1) {
        evicted = true
        let minStamp = Infinity
        for (let w = 0; w < ways; w++) {
          if (set[w].lruStamp < minStamp) {
            minStamp = set[w].lruStamp
            way = w
          }
        }
      }
      set[way] = { valid: true, tag, lruStamp: tick, lastAddr: addr }
    }

    steps.push({
      addr,
      tag,
      setIdx,
      offset,
      hit,
      evicted,
      wayUsed: way,
      sets: cloneSets(),
      hits,
      misses,
      note: `0x${addr.toString(16).toUpperCase().padStart(4, '0')} → Set ${setIdx} Way ${way}: ${hit ? 'HIT' : evicted ? 'MISS (LRU Evict)' : 'MISS (Cold)'}`,
    })
  })

  return { steps, offsetBits, indexBits, tagBits, numSets }
}

// ── OS Scheduler Engine ─────────────────────────────────────────────────────

interface ProcSpec {
  id: string
  arrival: number
  burst: number
  color: string
}

interface GanttSlice {
  pid: string
  start: number
  end: number
  queue: number
  color: string
}

function runScheduler(
  procs: ProcSpec[],
  algo: 'rr' | 'mlfq' | 'sjf',
  quantum: number,
): { slices: GanttSlice[]; stats: { pid: string; finish: number; turnaround: number; waiting: number }[] } {
  const rem = new Map(procs.map((p) => [p.id, p.burst]))
  const finish = new Map<string, number>()
  const colorBy = new Map(procs.map((p) => [p.id, p.color]))
  const slices: GanttSlice[] = []

  const totalBurst = procs.reduce((s, p) => s + p.burst, 0)
  let t = 0
  let safety = 0

  if (algo === 'sjf') {
    const done = new Set<string>()
    while (done.size < procs.length && safety++ < 200) {
      const avail = procs.filter((p) => !done.has(p.id) && p.arrival <= t)
      if (avail.length === 0) {
        t++
        continue
      }
      avail.sort((a, b) => a.burst - b.burst || a.arrival - b.arrival)
      const p = avail[0]
      slices.push({ pid: p.id, start: t, end: t + p.burst, queue: 0, color: p.color })
      t += p.burst
      done.add(p.id)
      finish.set(p.id, t)
    }
  } else if (algo === 'rr') {
    const q: string[] = []
    const added = new Set<string>()
    const enqueueArrivals = () => {
      for (const p of procs) {
        if (!added.has(p.id) && p.arrival <= t) {
          q.push(p.id)
          added.add(p.id)
        }
      }
    }
    enqueueArrivals()
    while (finish.size < procs.length && safety++ < 300) {
      if (q.length === 0) {
        t++
        enqueueArrivals()
        continue
      }
      const pid = q.shift()!
      const r = rem.get(pid)!
      const run = Math.min(r, quantum)
      slices.push({ pid, start: t, end: t + run, queue: 0, color: colorBy.get(pid)! })
      t += run
      rem.set(pid, r - run)
      enqueueArrivals()
      if (r - run > 0) q.push(pid)
      else finish.set(pid, t)
    }
  } else {
    // 3-level MLFQ: Q0(q=quantum), Q1(q=quantum*2), Q2(q=quantum*4)
    const qs: string[][] = [[], [], []]
    const added = new Set<string>()
    const quanta = [quantum, quantum * 2, quantum * 4]
    const enqueueArrivals = () => {
      for (const p of procs) {
        if (!added.has(p.id) && p.arrival <= t) {
          qs[0].push(p.id)
          added.add(p.id)
        }
      }
    }
    enqueueArrivals()
    while (finish.size < procs.length && safety++ < 300) {
      const level = qs.findIndex((arr) => arr.length > 0)
      if (level === -1) {
        t++
        enqueueArrivals()
        continue
      }
      const pid = qs[level].shift()!
      const r = rem.get(pid)!
      const run = Math.min(r, quanta[level])
      slices.push({ pid, start: t, end: t + run, queue: level, color: colorBy.get(pid)! })
      t += run
      rem.set(pid, r - run)
      enqueueArrivals()
      if (r - run > 0) {
        const nextLevel = run === quanta[level] ? Math.min(2, level + 1) : level
        qs[nextLevel].push(pid)
      } else {
        finish.set(pid, t)
      }
    }
  }

  void totalBurst
  const stats = procs.map((p) => {
    const fin = finish.get(p.id) ?? t
    const tat = fin - p.arrival
    return { pid: p.id, finish: fin, turnaround: tat, waiting: tat - p.burst }
  })
  return { slices, stats }
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const archOsModule: LabModuleDefinition = {
  id: 'arch',
  titleEn: 'Arch & OS',
  titleZh: '计组与系统',
  aliases: ['arch', 'riscv', 'rv32i', 'cpu', 'pipeline', 'cache', 'os', 'vm', 'tlb', 'pagetable', 'scheduler', 'deadlock'],
  iconSvg:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/></svg>',
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: ArchSub = 'riscv'
    if (ctx.initialSub === 'cache' || ctx.initialSub === 'vm' || ctx.initialSub === 'os' || ctx.initialSub === 'riscv') {
      activeSub = ctx.initialSub
    }

    // RV32I state
    let rvPreset = 'fib'
    let rvCode = ctx.initialInput?.includes('addi') || ctx.initialInput?.includes('li ')
      ? ctx.initialInput
      : RV_PRESETS.fib.code
    let rvForwarding = true
    let rvRes: RvProgramResult = runRv32i(rvCode, { forwarding: rvForwarding })
    let rvStep = 0

    // Cache state
    let cacheWays = 2
    let cacheLines = 8
    let cacheBlock = 4
    let cacheTrace = '0x0000, 0x0004, 0x0010, 0x0020, 0x0000, 0x0014, 0x0030, 0x0000, 0x0010, 0x0040, 0x0004, 0x0020'

    // VM / Page Table / TLB state
    let vmVaHex = '0x004021A8'
    let tlbEntries: { vpn: number; ppn: number; age: number }[] = [
      { vpn: 0x00401, ppn: 0x1a20, age: 1 },
      { vpn: 0x10000, ppn: 0x2f10, age: 2 },
    ]
    const pageTableL1 = new Map<number, Map<number, { ppn: number; perms: string }>>([
      [
        0x001,
        new Map([
          [0x001, { ppn: 0x1a20, perms: 'R-X' }],
          [0x002, { ppn: 0x1b34, perms: 'R-X' }],
          [0x003, { ppn: 0x1c08, perms: 'RW-' }],
        ]),
      ],
      [
        0x040,
        new Map([
          [0x000, { ppn: 0x2f10, perms: 'RW-' }],
          [0x005, { ppn: 0x3a02, perms: 'RW-' }],
        ]),
      ],
      [
        0x3ff,
        new Map([[0x3ff, { ppn: 0x7fe0, perms: 'RW-' }]]),
      ],
    ])

    // OS Scheduler & Deadlock state
    let osAlgo: 'rr' | 'mlfq' | 'sjf' = 'mlfq'
    let osQuantum = 2
    const procs: ProcSpec[] = [
      { id: 'P1', arrival: 0, burst: 7, color: '#0b57d0' },
      { id: 'P2', arrival: 1, burst: 4, color: '#146c2e' },
      { id: 'P3', arrival: 2, burst: 9, color: '#65558f' },
      { id: 'P4', arrival: 4, burst: 3, color: '#9a5b00' },
    ]
    let deadlockCycle = true

    const bodyEl = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    let subCleanups: (() => void)[] = []
    const clearSubCleanups = () => {
      for (const fn of subCleanups) fn()
      subCleanups = []
    }

    const render = () => {
      clearSubCleanups()
      ctx.timeline.clear()
      bodyEl.innerHTML = ''
      if (activeSub === 'riscv') renderRiscv()
      else if (activeSub === 'cache') renderCache()
      else if (activeSub === 'vm') renderVm()
      else renderOs()
    }

    // ── 1. RV32I CPU + 5-Stage Pipeline ───────────────────────────────────
    const renderRiscv = () => {
      bodyEl.innerHTML = ''

      const whatIf = el('div', { class: 'lab-toolbar' })
      const fwdChip = el('button', {
        class: `mdr-chip${rvForwarding ? ' selected' : ''}`,
        text: rvForwarding ? 'Forwarding: ON' : 'Forwarding: OFF',
      })
      fwdChip.addEventListener('click', () => {
        rvForwarding = !rvForwarding
        rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
        rvStep = Math.min(rvStep, Math.max(0, rvRes.snapshots.length - 1))
        renderRiscv()
      })
      whatIf.appendChild(fwdChip)
      ctx.timeline.setWhatIf(whatIf)

      const grid = el('div', { class: 'lab-grid-side-main' })

      // Left: Assembly Editor + Presets
      const left = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      for (const [key, p] of Object.entries(RV_PRESETS)) {
        const chip = el('button', { class: `mdr-chip${rvPreset === key ? ' selected' : ''}`, style: 'height:26px;font-size:11.5px;', text: p.label })
        chip.addEventListener('click', () => {
          rvPreset = key
          rvCode = p.code
          rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
          rvStep = 0
          renderRiscv()
        })
        bar.appendChild(chip)
      }

      const editor = el('textarea', { class: 'lab-code', rows: 16 }) as HTMLTextAreaElement
      editor.value = rvCode
      const runRow = el('div', { class: 'mdr-between' })
      const asmBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Assemble & Run' })
      asmBtn.addEventListener('click', () => {
        rvPreset = ''
        rvCode = editor.value
        rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
        rvStep = 0
        renderRiscv()
      })
      const runEndBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Jump to End' })
      runEndBtn.addEventListener('click', () => {
        drawStep(rvRes.snapshots.length - 1)
      })
      runRow.append(asmBtn, runEndBtn)

      const errEl = rvRes.error
        ? el('div', { class: 'lab-tag err', text: rvRes.error })
        : null

      const instListWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:170px;' })

      left.append(bar, editor, runRow)
      if (errEl) left.appendChild(errEl)
      left.appendChild(instListWrap)

      // Right: 5-Stage Pipeline + 32 Regs + Memory/Stack + Stdout
      const right = el('div', { style: 'display:flex;flex-direction:column;gap:12px;min-width:0;' })

      const pipeBox = el('div', { class: 'lab-box' })
      const pipeHead = el('div', { class: 'lab-box-head' })
      const pipeStrip = el('div', { style: 'display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;' })
      pipeBox.append(pipeHead, pipeStrip)

      const regBox = el('div', { class: 'lab-box' })
      regBox.appendChild(el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: 'Registers (x0–x31)' })]))
      const regGrid = el('div', { class: 'lab-reg-grid' })
      regBox.appendChild(regGrid)

      const memOutGrid = el('div', { class: 'lab-grid-2' })
      const memBox = el('div', { class: 'lab-box' })
      memBox.appendChild(el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: 'Stack & Memory (Words)' })]))
      const memTableWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:165px;' })
      memBox.appendChild(memTableWrap)

      const outBox = el('div', { class: 'lab-box' })
      outBox.appendChild(el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: 'ecall Output & CPI' })]))
      const outPre = el('pre', { class: 'lab-output-pre', style: 'min-height:90px;' })
      const cpiRow = el('div', { class: 'lab-toolbar' })
      outBox.append(cpiRow, outPre)
      memOutGrid.append(memBox, outBox)

      right.append(pipeBox, regBox, memOutGrid)
      grid.append(left, right)
      bodyEl.appendChild(grid)

      const drawStep = (idx: number) => {
        if (rvRes.snapshots.length === 0) return
        rvStep = Math.max(0, Math.min(idx, rvRes.snapshots.length - 1))
        const snap = rvRes.snapshots[rvStep]
        ctx.timeline.update({
          total: rvRes.snapshots.length,
          current: rvStep,
          label: `PC=0x${snap.pc.toString(16).padStart(2, '0')} · ${snap.instText}`,
        })

        // Instruction table with active PC highlight
        const itbl = el('table', { class: 'lab-table' })
        itbl.innerHTML = '<thead><tr><th>Addr</th><th>Instruction</th></tr></thead>'
        const itb = el('tbody')
        for (const inst of rvRes.instructions) {
          const tr = document.createElement('tr')
          if (inst.addr === snap.executedPc) tr.className = 'active-row'
          tr.innerHTML = `<td>0x${inst.addr.toString(16).padStart(2, '0')}</td><td>${escHtml(inst.raw)}</td>`
          itb.appendChild(tr)
        }
        itbl.appendChild(itb)
        instListWrap.innerHTML = ''
        instListWrap.appendChild(itbl)

        // 5-Stage Pipeline
        const hClass =
          snap.hazard.kind === 'none'
            ? 'ok'
            : snap.hazard.kind === 'raw-forward'
              ? 'pri'
              : 'warn'
        pipeHead.innerHTML = `<span class="lab-box-title">5-Stage Pipeline</span><span class="lab-tag ${hClass}">${escHtml(snap.hazard.desc)}</span>`

        pipeStrip.innerHTML = ''
        const stages: (keyof typeof snap.pipeline)[] = ['IF', 'ID', 'EX', 'MEM', 'WB']
        for (const st of stages) {
          const text = snap.pipeline[st]
          const isBubble = text === 'BUBBLE' || text === 'FLUSH'
          const card = el('div', {
            style: `padding:8px;border-radius:10px;border:1px solid ${
              isBubble
                ? 'var(--md-sys-color-error)'
                : st === 'EX'
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-outline-variant)'
            };background:${
              isBubble
                ? 'var(--md-sys-color-error-container)'
                : st === 'EX'
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)'
            };`,
          })
          card.innerHTML = `<div class="lab-kv-label" style="font-weight:700;">${st}</div><div class="mdr-mono" style="font-size:11px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(text)}">${escHtml(text)}</div>`
          pipeStrip.appendChild(card)
        }

        // 32 Registers
        regGrid.innerHTML = ''
        for (let i = 0; i < 32; i++) {
          const r = el('div', { class: `lab-reg${snap.changedReg === i ? ' changed' : ''}` })
          r.innerHTML = `<span class="lab-reg-name">x${i}/${ABI_NAMES[i]}</span><span>${snap.regs[i]}</span>`
          regGrid.appendChild(r)
        }

        // Memory hex dump
        const mtbl = el('table', { class: 'lab-table' })
        mtbl.innerHTML = '<thead><tr><th>Addr</th><th>Hex</th><th>Dec</th><th>Tag</th></tr></thead>'
        const mtb = el('tbody')
        if (snap.memSnapshot.length === 0) {
          mtb.innerHTML = '<tr><td colspan="4" class="mdr-muted">No memory writes yet</td></tr>'
        } else {
          for (const m of snap.memSnapshot) {
            const tr = document.createElement('tr')
            if (m.changed) tr.className = 'active-row'
            const tag = m.addr === snap.sp ? '← sp' : m.addr >= 0x380 ? 'stack' : 'data'
            tr.innerHTML = `<td>0x${m.addr.toString(16).padStart(3, '0')}</td><td>0x${(m.value >>> 0).toString(16).padStart(8, '0')}</td><td>${m.value}</td><td>${tag}</td>`
            mtb.appendChild(tr)
          }
        }
        mtbl.appendChild(mtb)
        memTableWrap.innerHTML = ''
        memTableWrap.appendChild(mtbl)

        // CPI + stdout
        const cpi = snap.step > 0 ? (snap.cycle / snap.step).toFixed(2) : '—'
        cpiRow.innerHTML = `
          <span class="lab-tag pri">Cycles: ${snap.cycle}</span>
          <span class="lab-tag ${snap.stalls > 0 ? 'warn' : 'ok'}">Stalls: ${snap.stalls}</span>
          <span class="lab-tag">CPI: ${cpi}</span>
        `
        outPre.textContent = snap.stdout || '(no ecall stdout yet)'
      }

      ctx.timeline.bind({
        total: Math.max(1, rvRes.snapshots.length),
        current: rvStep,
        onSeek: drawStep,
        onReset: () => drawStep(0),
      })
      drawStep(rvStep)
    }

    // ── 2. Set-Associative CPU Cache Simulator ────────────────────────────
    const renderCache = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''

      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      for (const w of [1, 2, 4]) {
        const chip = el('button', {
          class: `mdr-chip${cacheWays === w ? ' selected' : ''}`,
          text: w === 1 ? 'Direct (1-way)' : `${w}-way LRU`,
        })
        chip.addEventListener('click', () => {
          cacheWays = w
          renderCache()
        })
        bar.appendChild(chip)
      }

      const traceInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: cacheTrace, style: 'flex:1;min-width:240px;' })
      const applyBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Simulate' })
      applyBtn.addEventListener('click', () => {
        cacheTrace = traceInp.value
        renderCache()
      })
      const thrashBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Conflict Thrash' })
      thrashBtn.addEventListener('click', () => {
        cacheTrace = '0x0000, 0x0020, 0x0000, 0x0020, 0x0040, 0x0000, 0x0020, 0x0040'
        renderCache()
      })
      bar.append(traceInp, applyBtn, thrashBtn)

      const addrs = cacheTrace
        .split(/[\s,]+/)
        .map((t) => Number(t))
        .filter((n) => Number.isFinite(n) && n >= 0)
      const sim = simulateCache(addrs.length ? addrs : [0], cacheWays, cacheLines, cacheBlock)

      const view = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' })
      box.append(bar, view)
      bodyEl.appendChild(box)

      const draw = (idx: number) => {
        const i = Math.max(0, Math.min(idx, sim.steps.length - 1))
        const st = sim.steps[i]
        ctx.timeline.update({ total: sim.steps.length, current: i, label: st.note })

        const rate = (((st.hits) / Math.max(1, st.hits + st.misses)) * 100).toFixed(1)
        const bin = st.addr.toString(2).padStart(16, '0')
        const tagBin = bin.slice(0, sim.tagBits)
        const idxBin = bin.slice(sim.tagBits, sim.tagBits + sim.indexBits)
        const offBin = bin.slice(sim.tagBits + sim.indexBits)

        view.innerHTML = ''
        view.appendChild(
          el('div', { class: 'lab-kv-grid' }, [
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Address Split (Tag|Idx|Off)' }), el('span', { class: 'lab-kv-val', html: `<span style="color:var(--md-sys-color-error)">${tagBin}</span>|<span style="color:var(--md-sys-color-primary)">${idxBin || '—'}</span>|<span style="color:var(--md-sys-color-tertiary)">${offBin}</span>` })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Outcome' }), el('span', { class: 'lab-kv-val', style: `color:var(--md-sys-color-${st.hit ? 'success' : 'error'});`, text: st.hit ? 'CACHE HIT' : st.evicted ? 'MISS · LRU EVICT' : 'MISS · COLD' })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Hits / Misses' }), el('span', { class: 'lab-kv-val', text: `${st.hits} / ${st.misses}` })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Hit Rate' }), el('span', { class: 'lab-kv-val', text: `${rate}%` })]),
          ]),
        )

        const tblWrap = el('div', { class: 'lab-table-wrap' })
        const tbl = el('table', { class: 'lab-table' })
        let h = '<thead><tr><th>Set</th>'
        for (let w = 0; w < cacheWays; w++) h += `<th>Way ${w} (V · Tag · LRU)</th>`
        h += '</tr></thead><tbody>'
        st.sets.forEach((set, sIdx) => {
          h += `<tr><th>Set ${sIdx}</th>`
          set.forEach((line, wIdx) => {
            const active = sIdx === st.setIdx && wIdx === st.wayUsed
            const bg = active
              ? st.hit
                ? 'var(--md-sys-color-success-container)'
                : 'var(--md-sys-color-error-container)'
              : 'transparent'
            h += `<td style="background:${bg};">${line.valid ? `V=1 · tag=0x${line.tag.toString(16)} · t=${line.lruStamp}` : '<span class="mdr-muted">empty</span>'}</td>`
          })
          h += '</tr>'
        })
        h += '</tbody>'
        tbl.innerHTML = h
        tblWrap.appendChild(tbl)
        view.appendChild(tblWrap)
      }

      ctx.timeline.bind({ total: sim.steps.length, current: sim.steps.length - 1, onSeek: draw })
      draw(sim.steps.length - 1)
    }

    // ── 3. Multi-Level Page Table + TLB ───────────────────────────────────
    const renderVm = () => {
      bodyEl.innerHTML = ''
      const whatIf = el('div', { class: 'lab-toolbar' })
      const flushBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Flush TLB' })
      flushBtn.addEventListener('click', () => {
        tlbEntries = []
        renderVm()
      })
      whatIf.appendChild(flushBtn)
      ctx.timeline.setWhatIf(whatIf)

      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const inp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: vmVaHex, style: 'width:150px;' })
      const goBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Translate' })
      goBtn.addEventListener('click', () => {
        vmVaHex = inp.value.trim()
        renderVm()
      })
      bar.append(el('span', { class: 'lab-field-label', text: '32-bit VA:' }), inp, goBtn)

      for (const [lbl, hex] of [
        ['Code (TLB Hit)', '0x00401234'],
        ['Code (PT Walk)', '0x004021A8'],
        ['Stack', '0xFFFFF804'],
        ['Page Fault', '0x01234560'],
      ]) {
        const c = el('button', { class: 'mdr-chip', style: 'height:26px;font-size:11.5px;', text: lbl })
        c.addEventListener('click', () => {
          vmVaHex = hex
          renderVm()
        })
        bar.appendChild(c)
      }

      const va = (Number(vmVaHex) >>> 0) || 0
      const vpn1 = (va >>> 22) & 0x3ff
      const vpn0 = (va >>> 12) & 0x3ff
      const offset = va & 0xfff
      const fullVpn = (va >>> 12) & 0xfffff

      const tlbHit = tlbEntries.find((e) => e.vpn === fullVpn)
      const l2Map = pageTableL1.get(vpn1)
      const pte = l2Map?.get(vpn0)
      if (!tlbHit && pte) {
        tlbEntries = [{ vpn: fullVpn, ppn: pte.ppn, age: Date.now() }, ...tlbEntries].slice(0, 4)
      }

      const steps: { stage: number; note: string }[] = [
        { stage: 0, note: `Split VA 0x${va.toString(16).padStart(8, '0')} → VPN1=${vpn1} | VPN0=${vpn0} | Off=0x${offset.toString(16).padStart(3, '0')}` },
        { stage: 1, note: tlbHit ? `TLB HIT! VPN 0x${fullVpn.toString(16)} → PPN 0x${tlbHit.ppn.toString(16)}` : `TLB MISS → Start 2-Level Page Walk` },
      ]
      if (!tlbHit) {
        steps.push({ stage: 2, note: l2Map ? `L1 Dir[${vpn1}] → L2 Page Table valid` : `L1 Dir[${vpn1}] empty → PAGE FAULT` })
        if (l2Map) {
          steps.push({ stage: 3, note: pte ? `L2 PTE[${vpn0}] → PPN 0x${pte.ppn.toString(16)} (${pte.perms}), refill TLB` : `L2 PTE[${vpn0}] invalid → PAGE FAULT` })
        }
      }
      const finalPpn = tlbHit?.ppn ?? pte?.ppn
      if (finalPpn !== undefined) {
        const pa = ((finalPpn << 12) | offset) >>> 0
        steps.push({ stage: 4, note: `PA = (0x${finalPpn.toString(16)} << 12) | 0x${offset.toString(16)} = 0x${pa.toString(16).toUpperCase().padStart(8, '0')}` })
      }

      const stageView = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' })
      box.append(bar, stageView)
      bodyEl.appendChild(box)

      const draw = (idx: number) => {
        const s = steps[Math.max(0, Math.min(idx, steps.length - 1))]
        ctx.timeline.update({ total: steps.length, current: idx, label: s.note })
        const bin = va.toString(2).padStart(32, '0')
        const b1 = bin.slice(0, 10)
        const b0 = bin.slice(10, 20)
        const bo = bin.slice(20)

        stageView.innerHTML = ''
        // Bit breakdown bar
        stageView.appendChild(
          el('div', { class: 'lab-grid-3' }, [
            el('div', { class: 'lab-kv', style: s.stage === 0 || s.stage === 2 ? 'outline:2px solid var(--md-sys-color-primary);' : '' }, [
              el('span', { class: 'lab-kv-label', text: 'VPN[1] (bits 31..22)' }),
              el('span', { class: 'lab-kv-val', text: `${b1} (0x${vpn1.toString(16)})` }),
            ]),
            el('div', { class: 'lab-kv', style: s.stage === 0 || s.stage === 3 ? 'outline:2px solid var(--md-sys-color-tertiary);' : '' }, [
              el('span', { class: 'lab-kv-label', text: 'VPN[0] (bits 21..12)' }),
              el('span', { class: 'lab-kv-val', text: `${b0} (0x${vpn0.toString(16)})` }),
            ]),
            el('div', { class: 'lab-kv', style: s.stage === 4 ? 'outline:2px solid var(--md-sys-color-success);' : '' }, [
              el('span', { class: 'lab-kv-label', text: 'Offset (bits 11..0)' }),
              el('span', { class: 'lab-kv-val', text: `${bo} (0x${offset.toString(16)})` }),
            ]),
          ]),
        )

        // TLB + Result Cards
        const pa = finalPpn !== undefined ? (((finalPpn << 12) | offset) >>> 0) : null
        const row2 = el('div', { class: 'lab-grid-2' })
        const tlbBox = el('div', { class: 'lab-box', style: s.stage === 1 ? 'border-color:var(--md-sys-color-primary);' : '' })
        tlbBox.innerHTML = `<div class="lab-box-head"><span class="lab-box-title">TLB (4-entry Associative)</span><span class="lab-tag ${tlbHit ? 'ok' : 'warn'}">${tlbHit ? 'HIT' : 'MISS'}</span></div>`
        const tt = el('table', { class: 'lab-table' })
        tt.innerHTML = `<thead><tr><th>VPN</th><th>PPN</th></tr></thead><tbody>${
          tlbEntries.length
            ? tlbEntries.map((e) => `<tr class="${e.vpn === fullVpn ? 'active-row' : ''}"><td>0x${e.vpn.toString(16).padStart(5, '0')}</td><td>0x${e.ppn.toString(16).padStart(4, '0')}</td></tr>`).join('')
            : '<tr><td colspan="2" class="mdr-muted">TLB Empty</td></tr>'
        }</tbody>`
        tlbBox.appendChild(tt)

        const outCard = el('div', { class: 'lab-box' })
        outCard.innerHTML = `
          <div class="lab-box-head"><span class="lab-box-title">Physical Address</span><span class="lab-tag ${pa !== null ? 'ok' : 'err'}">${pa !== null ? 'MAPPED' : 'PAGE FAULT'}</span></div>
          <div class="lab-kv-grid">
            <div class="lab-kv"><span class="lab-kv-label">PPN</span><span class="lab-kv-val">${finalPpn !== undefined ? '0x' + finalPpn.toString(16).toUpperCase() : '—'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">PA</span><span class="lab-kv-val">${pa !== null ? '0x' + pa.toString(16).toUpperCase().padStart(8, '0') : 'SIGSEGV'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">Perms</span><span class="lab-kv-val">${pte?.perms ?? '—'}</span></div>
          </div>
        `
        row2.append(tlbBox, outCard)
        stageView.appendChild(row2)
      }

      ctx.timeline.bind({ total: steps.length, current: steps.length - 1, onSeek: draw })
      draw(steps.length - 1)
    }

    // ── 4. OS Scheduler + Deadlock / Banker ───────────────────────────────
    const renderOs = () => {
      clearSubCleanups()
      bodyEl.innerHTML = ''

      const whatIf = el('div', { class: 'lab-toolbar' })
      const qLbl = el('span', { class: 'lab-field-label', text: `Quantum: ${osQuantum}` })
      const qRange = el('input', { type: 'range', min: 1, max: 6, value: String(osQuantum), style: 'width:90px;' }) as HTMLInputElement
      whatIf.append(qLbl, qRange)
      ctx.timeline.setWhatIf(whatIf)

      const schedBox = el('div', { class: 'lab-box' })
      const sBar = el('div', { class: 'lab-toolbar' })
      const algoChips: [typeof osAlgo, HTMLButtonElement][] = []
      for (const [k, lbl] of [['rr', 'Round Robin'], ['mlfq', 'MLFQ (3-Queue)'], ['sjf', 'SJF']] as const) {
        const chip = el('button', { class: `mdr-chip${osAlgo === k ? ' selected' : ''}`, text: lbl }) as HTMLButtonElement
        algoChips.push([k, chip])
        sBar.appendChild(chip)
      }

      const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:140px;' })
      const cv = el('canvas', { class: 'lab-canvas' })
      cw.appendChild(cv)

      const statTbl = el('table', { class: 'lab-table' })
      schedBox.append(sBar, cw, el('div', { class: 'lab-table-wrap' }, [statTbl]))

      // Deadlock & Banker's Algorithm panel
      const dlBox = el('div', { class: 'lab-box' })
      const dlHead = el('div', { class: 'lab-box-head' })
      const toggleDl = el('button', {
        class: `mdr-chip${deadlockCycle ? ' selected' : ''}`,
        text: deadlockCycle ? 'Circular Wait: ACTIVE' : 'Circular Wait: BROKEN',
      })
      const dlTag = el('span', {
        class: `lab-tag ${deadlockCycle ? 'err' : 'ok'}`,
        text: deadlockCycle ? 'DEADLOCK: P1→R2→P2→R1→P1' : 'SAFE SEQ: P2 → P1 → P3',
      })
      dlHead.append(
        el('span', { class: 'lab-box-title', text: "Deadlock RAG & Banker's Safety" }),
        el('div', { class: 'lab-toolbar' }, [toggleDl, dlTag]),
      )

      const ragWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:150px;' })
      const ragCv = el('canvas', { class: 'lab-canvas' })
      ragWrap.appendChild(ragCv)
      dlBox.append(dlHead, ragWrap)

      bodyEl.append(schedBox, dlBox)

      let sim = runScheduler(procs, osAlgo, osQuantum)
      let totalT = Math.max(1, ...sim.slices.map((s) => s.end))
      let curGanttStep = totalT

      const drawGantt = (stepIdx: number) => {
        curGanttStep = Math.max(0, Math.min(totalT, stepIdx))
        const curT = curGanttStep
        ctx.timeline.update({ total: totalT + 1, current: curT, label: `${osAlgo.toUpperCase()} t=${curT}/${totalT}` })
        const w = cw.clientWidth || 720
        const h = 140
        const c = setupCanvas(cv, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        const padL = 44
        const padR = 16
        const pw = w - padL - padR

        for (const sl of sim.slices) {
          const x1 = padL + (sl.start / totalT) * pw
          const x2 = padL + (Math.min(sl.end, curT) / totalT) * pw
          if (x2 <= x1) continue
          const y = osAlgo === 'mlfq' ? 18 + sl.queue * 34 : 36
          const bh = osAlgo === 'mlfq' ? 26 : 46
          c.fillStyle = sl.color
          c.beginPath()
          c.roundRect(x1 + 1, y, Math.max(2, x2 - x1 - 2), bh, 6)
          c.fill()
          if (x2 - x1 > 18) {
            c.fillStyle = '#fff'
            c.font = resolveCanvasFont('mono', 11.5, 700)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(sl.pid, (x1 + x2) / 2, y + bh / 2)
          }
        }

        if (osAlgo === 'mlfq') {
          c.fillStyle = pal.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 11, 600)
          c.textAlign = 'right'
          for (let q = 0; q < 3; q++) c.fillText(`Q${q}`, padL - 8, 31 + q * 34)
        }
        // Axis ticks
        c.fillStyle = pal.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 10)
        c.textAlign = 'center'
        for (let t = 0; t <= totalT; t += Math.max(1, Math.floor(totalT / 12))) {
          c.fillText(String(t), padL + (t / totalT) * pw, h - 10)
        }
      }

      const drawRag = () => {
        const w = ragWrap.clientWidth || 720
        const h = 150
        const c = setupCanvas(ragCv, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        const p1 = { x: w * 0.25, y: 75 }
        const p2 = { x: w * 0.75, y: 75 }
        const r1 = { x: w * 0.5, y: 32 }
        const r2 = { x: w * 0.5, y: 118 }

        const arrow = (a: { x: number; y: number }, b: { x: number; y: number }, col: string, lbl: string) => {
          const ang = Math.atan2(b.y - a.y, b.x - a.x)
          const sx = a.x + Math.cos(ang) * 24
          const sy = a.y + Math.sin(ang) * 24
          const ex = b.x - Math.cos(ang) * 24
          const ey = b.y - Math.sin(ang) * 24
          c.strokeStyle = col
          c.lineWidth = 2.2
          c.beginPath()
          c.moveTo(sx, sy)
          c.lineTo(ex, ey)
          c.stroke()
          c.fillStyle = col
          c.beginPath()
          c.moveTo(ex, ey)
          c.lineTo(ex - 9 * Math.cos(ang - 0.35), ey - 9 * Math.sin(ang - 0.35))
          c.lineTo(ex - 9 * Math.cos(ang + 0.35), ey - 9 * Math.sin(ang + 0.35))
          c.closePath()
          c.fill()
          c.font = resolveCanvasFont('mono', 10.5, 600)
          c.textAlign = 'center'
          c.fillText(lbl, (sx + ex) / 2, (sy + ey) / 2 - 7)
        }

        const cCycle = deadlockCycle ? pal.error : pal.primary
        arrow(r1, p1, pal.success, 'holds')
        arrow(r2, p2, pal.success, 'holds')
        arrow(p1, r2, cCycle, 'waits')
        if (deadlockCycle) arrow(p2, r1, cCycle, 'waits (cycle!)')

        const drawCircle = (pt: { x: number; y: number }, lbl: string) => {
          c.beginPath()
          c.arc(pt.x, pt.y, 20, 0, Math.PI * 2)
          c.fillStyle = pal.primaryContainer
          c.fill()
          c.strokeStyle = pal.primary
          c.lineWidth = 2
          c.stroke()
          c.fillStyle = pal.onPrimaryContainer
          c.font = resolveCanvasFont('mono', 12, 700)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText(lbl, pt.x, pt.y)
        }
        const drawRect = (pt: { x: number; y: number }, lbl: string) => {
          c.fillStyle = pal.secondaryContainer
          c.strokeStyle = pal.secondary
          c.lineWidth = 2
          c.beginPath()
          c.roundRect(pt.x - 22, pt.y - 16, 44, 32, 6)
          c.fill()
          c.stroke()
          c.fillStyle = pal.onSurface
          c.font = resolveCanvasFont('mono', 12, 700)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText(lbl, pt.x, pt.y)
        }
        drawCircle(p1, 'P1')
        drawCircle(p2, 'P2')
        drawRect(r1, 'R1')
        drawRect(r2, 'R2')
      }

      const updateSched = () => {
        qLbl.textContent = `Quantum: ${osQuantum}`
        algoChips.forEach(([k, chip]) => chip.classList.toggle('selected', osAlgo === k))
        sim = runScheduler(procs, osAlgo, osQuantum)
        totalT = Math.max(1, ...sim.slices.map((s) => s.end))
        const avgWait = (sim.stats.reduce((s, x) => s + x.waiting, 0) / sim.stats.length).toFixed(2)
        const avgTat = (sim.stats.reduce((s, x) => s + x.turnaround, 0) / sim.stats.length).toFixed(2)
        statTbl.innerHTML = `<thead><tr><th>Process</th><th>Finish</th><th>Turnaround</th><th>Waiting</th></tr></thead><tbody>${sim.stats
          .map((st) => `<tr><td>${st.pid}</td><td>${st.finish}</td><td>${st.turnaround}</td><td>${st.waiting}</td></tr>`)
          .join('')}<tr><th>Average</th><td>—</td><td>${avgTat}</td><td>${avgWait}</td></tr></tbody>`
        curGanttStep = totalT
        ctx.timeline.bind({ total: totalT + 1, current: totalT, onSeek: drawGantt })
        drawGantt(curGanttStep)
      }

      const updateDeadlock = () => {
        toggleDl.className = `mdr-chip${deadlockCycle ? ' selected' : ''}`
        toggleDl.textContent = deadlockCycle ? 'Circular Wait: ACTIVE' : 'Circular Wait: BROKEN'
        dlTag.className = `lab-tag ${deadlockCycle ? 'err' : 'ok'}`
        dlTag.textContent = deadlockCycle ? 'DEADLOCK: P1→R2→P2→R1→P1' : 'SAFE SEQ: P2 → P1 → P3'
        drawRag()
      }

      qRange.addEventListener('input', () => {
        osQuantum = Number(qRange.value)
        updateSched()
      })
      algoChips.forEach(([k, chip]) => {
        chip.addEventListener('click', () => {
          osAlgo = k
          updateSched()
        })
      })
      toggleDl.addEventListener('click', () => {
        deadlockCycle = !deadlockCycle
        updateDeadlock()
      })

      updateSched()
      subCleanups.push(
        observeHiDpiCanvas(cw, () => drawGantt(curGanttStep)),
        observeHiDpiCanvas(ragWrap, drawRag),
      )
      requestAnimationFrame(() => {
        drawGantt(curGanttStep)
        drawRag()
      })
    }

    const subBar = el('div', { class: 'lab-subbar' }, [
      createSubTabs<ArchSub>(
        [
          { id: 'riscv', label: 'RV32I CPU & Pipeline' },
          { id: 'cache', label: 'CPU Cache' },
          { id: 'vm', label: 'Page Table + TLB' },
          { id: 'os', label: 'Scheduler & Deadlock' },
        ],
        activeSub,
        (sub) => {
          activeSub = sub
          render()
        },
      ),
    ])

    ctx.container.innerHTML = ''
    ctx.container.append(subBar, bodyEl)
    render()

    return {
      destroy() {
        clearSubCleanups()
      },
      reset() {
        rvPreset = 'fib'
        rvCode = RV_PRESETS.fib.code
        rvForwarding = true
        rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
        rvStep = 0
        render()
      },
      applyInput(input: string) {
        activeSub = 'riscv'
        rvCode = input
        rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
        rvStep = 0
        render()
      },
    }
  },
}
