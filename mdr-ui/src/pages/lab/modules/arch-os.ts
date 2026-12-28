/**
 * Computer architecture and operating systems: a RISC-V pipeline, a CPU cache,
 * address translation with a TLB, and scheduling and deadlock.
 */

import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { button, choice, examples, facts, field, form, gap, heading, L, note, panel, picture, slider, split, status, table, toggle } from '../ui'
import { ABI_NAMES, RV_PRESETS, RV_STAGES, runRv32i, type RvCycle, type RvProgramResult, type RvStage } from './rv32i'
import './arch-os.css'

type ArchSub = 'riscv' | 'cache' | 'vm' | 'os'

// ── Cache Simulator Engine ──────────────────────────────────────────────────

interface CacheLine {
  valid: boolean
  tag: number
  lruStamp: number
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
    Array.from({ length: ways }, () => ({ valid: false, tag: 0, lruStamp: -1 })),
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
      set[way] = { valid: true, tag, lruStamp: tick }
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
    })
  })

  return { steps, offsetBits, indexBits, tagBits, numSets }
}

const hex = (n: number, digits: number) => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(digits, '0')

/** The addresses of a list, or the first part of it that is no address of 16 bits. */
function parseAddresses(text: string): number[] | string {
  const parts = text.split(/[\s,，]+/).filter(Boolean)
  const wrong = parts.find((part) => !/^(0x[0-9a-f]+|\d+)$/i.test(part) || Number(part) > 0xffff)
  return wrong ?? parts.map(Number)
}

const CACHE_LINES = 8
const CACHE_BLOCK = 4
const MIXED_TRACE = '0x0000, 0x0004, 0x0010, 0x0020, 0x0000, 0x0014, 0x0030, 0x0000, 0x0010, 0x0040, 0x0004, 0x0020'

// ── Address translation ─────────────────────────────────────────────────────

interface TlbEntry {
  vpn: number
  ppn: number
}

/** What a translation found. The TLB is kept as it was before and after it. */
interface Translation {
  va: number
  hit: TlbEntry | undefined
  secondTable: Map<number, { ppn: number; perms: string }> | undefined
  page: { ppn: number; perms: string } | undefined
  before: TlbEntry[]
  after: TlbEntry[]
}

const TLB_SIZE = 4

// ── OS Scheduler Engine ─────────────────────────────────────────────────────

type SchedAlgo = 'rr' | 'mlfq' | 'sjf'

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
}

function runScheduler(
  procs: ProcSpec[],
  algo: SchedAlgo,
  quantum: number,
): { slices: GanttSlice[]; stats: { pid: string; finish: number; turnaround: number; waiting: number }[] } {
  const rem = new Map(procs.map((p) => [p.id, p.burst]))
  const finish = new Map<string, number>()
  const slices: GanttSlice[] = []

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
      slices.push({ pid: p.id, start: t, end: t + p.burst, queue: 0 })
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
      slices.push({ pid, start: t, end: t + run, queue: 0 })
      t += run
      rem.set(pid, r - run)
      enqueueArrivals()
      if (r - run > 0) q.push(pid)
      else finish.set(pid, t)
    }
  } else {
    // Three queues, each with twice the quantum of the one above it.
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
      // A new process starts at the top, and takes over from one of a lower queue.
      const next = Math.min(...procs.filter((p) => !added.has(p.id)).map((p) => p.arrival))
      const run = Math.min(r, quanta[level], level ? next - t : Infinity)
      slices.push({ pid, start: t, end: t + run, queue: level })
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
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: ArchSub = 'riscv'
    if (ctx.initialSub === 'cache' || ctx.initialSub === 'vm' || ctx.initialSub === 'os' || ctx.initialSub === 'riscv') {
      activeSub = ctx.initialSub
    }

    // Pipeline: an example, or code from a link. A link may also have just the name of a topic.
    let rvCode = /^\s*[a-z]+\s+\w+\s*,/im.test(ctx.initialInput ?? '') ? ctx.initialInput! : RV_PRESETS.fib.code
    let rvForwarding = true
    let rvRes: RvProgramResult = runRv32i(rvCode, { forwarding: rvForwarding })
    let rvCycle = 0

    // Cache state
    let cacheWays = 2
    let cacheTrace = MIXED_TRACE

    // Address translation: two tables of 1024 entries, and pages of 4 KB.
    const CODE_PAGE_2 = '0x004021A8'
    const START_TLB = [
      { vpn: 0x00401, ppn: 0x1a20 },
      { vpn: 0x10000, ppn: 0x2f10 },
    ]
    let tlb = START_TLB
    let translation: Translation | null = null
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
    let osAlgo: SchedAlgo = 'mlfq'
    let osQuantum = 2
    const procs: ProcSpec[] = [
      { id: 'P1', arrival: 0, burst: 7, color: '#0b57d0' },
      { id: 'P2', arrival: 1, burst: 4, color: '#146c2e' },
      { id: 'P3', arrival: 2, burst: 9, color: '#65558f' },
      { id: 'P4', arrival: 4, burst: 3, color: '#9a5b00' },
    ]
    let deadlockCycle = true

    const body = ctx.container
    const render = () => {
      ctx.timeline.clear()
      ;({ riscv: renderRiscv, cache: renderCache, vm: renderVm, os: renderOs })[activeSub]()
    }

    // ── 1. RISC-V pipeline ────────────────────────────────────────────────
    const STAGE_NAMES: Record<RvStage, string> = {
      IF: L('取指', 'Fetch'),
      ID: L('译码', 'Decode'),
      EX: L('执行', 'Execute'),
      MEM: L('访存', 'Memory'),
      WB: L('写回', 'Write back'),
    }

    const renderRiscv = () => {
      const code = el('textarea', { class: 'lab-code lab-arch-code', spellcheck: 'false', 'aria-label': L('汇编代码', 'Assembly code') })
      code.addEventListener('input', () => (rvCode = code.value))
      const program = panel()
      const pipeline = panel()
      const registers = el('div', { class: 'lab-arch-regs' })
      const memory = panel()
      const output = panel()

      const showPipeline = (now: RvCycle, cycle: number) => {
        const cells = RV_STAGES.map((stage) => {
          const holds = now.stages[stage]
          const remarks = now.forwards.filter((f) => f.from === stage).map((f) => L(`${ABI_NAMES[f.reg]} 转给 ${f.to}`, `${ABI_NAMES[f.reg]} goes to ${f.to}`))
          let state = holds === 'bubble' ? 'is-bubble' : holds ? '' : 'is-empty'
          if (stage === 'ID' && now.waitsFor) {
            state = 'is-stuck'
            remarks.push(L(`等 ${ABI_NAMES[now.waitsFor]}`, `Waits for ${ABI_NAMES[now.waitsFor]}`))
          }
          if (stage === 'IF' && now.drops) {
            state = 'is-stuck'
            remarks.push(L('作废', 'Dropped'))
          }
          if (stage === 'WB' && now.changedReg > 0) {
            state = 'is-writing'
            remarks.push(L(`写入 ${ABI_NAMES[now.changedReg]}`, `Writes ${ABI_NAMES[now.changedReg]}`))
          }
          return el('div', { class: `lab-arch-stage ${state}` }, [
            el('div', {}, [el('b', { text: stage }), ` ${STAGE_NAMES[stage]}`]),
            el('code', { text: holds === 'bubble' ? L('气泡', 'Bubble') : (holds?.raw ?? '') }),
            el('small', { text: remarks.join(L('，', ', ')) }),
          ])
        })
        const events: string[] = []
        if (now.waitsFor) events.push(L(`ID 要用的 ${ABI_NAMES[now.waitsFor]} 还没有算好，停一个周期`, `ID needs ${ABI_NAMES[now.waitsFor]}, which is not ready: a cycle is lost`))
        if (now.drops) events.push(L('跳转成立，IF 取错了指令，损失一个周期', 'The jump is taken, so IF has the wrong instruction: a cycle is lost'))
        if (!events.length && now.forwards.length) events.push(L('结果还没写回寄存器，先转给要用它的指令', 'A result goes to the instruction that needs it before it is written back'))
        pipeline.replaceChildren(
          el('div', { class: 'lab-arch-stages' }, cells),
          status(events.join(L('；', '; ')) || L('没有冲突', 'No hazard'), now.waitsFor || now.drops ? 'warn' : undefined),
          facts([
            { name: L('周期', 'Cycles'), value: String(cycle) },
            { name: L('完成的指令', 'Finished instructions'), value: String(now.finished) },
            { name: L('损失的周期', 'Lost cycles'), value: String(now.lost), tone: now.lost ? 'bad' : undefined },
            { name: 'CPI', value: now.finished ? (cycle / now.finished).toFixed(2) : '–' },
          ]),
        )
      }

      const draw = (index: number) => {
        rvCycle = Math.max(0, Math.min(index, rvRes.cycles.length - 1))
        // Nothing runs if the code has a mistake or no instructions.
        const now: RvCycle = rvRes.cycles[rvCycle] ?? {
          stages: { IF: null, ID: null, EX: null, MEM: null, WB: null },
          waitsFor: 0, forwards: [], drops: false, finished: 0, lost: 0, regs: rvRes.finalRegs, changedReg: -1, memory: [], stdout: '',
        }
        const cycle = rvRes.cycles.length ? rvCycle + 1 : 0
        ctx.timeline.update({ total: rvRes.cycles.length, current: rvCycle, label: L(`第 ${cycle} 个周期`, `Cycle ${cycle}`) })
        showPipeline(now, cycle)

        const newest = RV_STAGES.map((stage) => now.stages[stage]).find((holds) => holds && holds !== 'bubble')
        const problem = rvRes.error
          ? status(rvRes.error, 'bad')
          : rvRes.endless
            ? status(L(`运行了 ${rvRes.snapshots.length - 1} 条指令还没有结束，后面的不再运行`, `Stopped after ${rvRes.snapshots.length - 1} instructions, as the program did not end`), 'warn')
            : null
        program.replaceChildren(
          code,
          ...(problem ? [problem] : []),
          table(
            [L('地址', 'Address'), L('指令', 'Instruction'), L('在哪一级', 'Stage')],
            rvRes.instructions.map((inst) => [
              `0x${inst.addr.toString(16).padStart(2, '0')}`,
              inst.raw,
              RV_STAGES.filter((stage) => now.stages[stage] === inst).join(' '),
            ]),
            { active: rvRes.instructions.findIndex((inst) => inst === newest), fill: true },
          ),
        )

        registers.replaceChildren(
          ...ABI_NAMES.map((name, i) =>
            el('div', { class: now.changedReg === i ? 'is-changed' : undefined, title: `x${i} = ${now.regs[i]} = 0x${(now.regs[i] >>> 0).toString(16)}` }, [
              el('small', { text: name }),
              String(now.regs[i]).replace('-', '−'),
            ]),
          ),
        )

        memory.replaceChildren(
          heading(L('内存', 'Memory')),
          now.memory.length
            ? table(
                [L('地址', 'Address'), L('数值', 'Value'), L('十六进制', 'Hexadecimal'), ''],
                now.memory.map((word) => [
                  `0x${word.addr.toString(16).padStart(3, '0')}`,
                  String(word.value).replace('-', '−'),
                  `0x${(word.value >>> 0).toString(16).padStart(8, '0')}`,
                  word.addr === now.regs[2] ? L('栈顶 sp', 'sp') : word.addr >= 0x380 ? L('栈', 'Stack') : L('数据', 'Data'),
                ]),
                { active: now.memory.findIndex((word) => word.changed), fill: true },
              )
            : el('div', { class: 'lab-scroll is-filling' }, [note(L('没有用到', 'Not used'))]),
        )
        output.replaceChildren(
          heading(L('输出', 'Output')),
          now.stdout ? el('pre', { class: 'lab-output-pre', text: now.stdout }) : note(L('没有输出', 'No output')),
        )
      }

      const run = (next: string, index = 0) => {
        rvCode = next
        code.value = next
        rvRes = runRv32i(rvCode, { forwarding: rvForwarding })
        ctx.timeline.bind({ total: rvRes.cycles.length, current: index, onSeek: draw })
        draw(index)
      }

      body.replaceChildren(
        form(
          examples(Object.values(RV_PRESETS).map((preset) => [preset.label, () => run(preset.code)] as const)),
          gap(),
          toggle(L('转发', 'Forwarding'), rvForwarding, (on) => {
            rvForwarding = on
            run(code.value, rvCycle)
          }),
          button(L('运行代码', 'Run the code'), () => run(code.value), 'filled'),
        ),
        split(
          program,
          el('div', { class: 'lab-arch-column' }, [pipeline, panel(heading(L('寄存器', 'Registers')), registers), split(memory, output)]),
          'right',
        ),
      )
      run(rvCode, rvCycle)
    }

    // ── 2. CPU cache ──────────────────────────────────────────────────────
    const renderCache = () => {
      const list = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: cacheTrace, spellcheck: 'false' })
      const accesses = panel()
      const cache = panel()

      const use = (next: string) => {
        list.value = next
        const addrs = parseAddresses(next)
        if (typeof addrs === 'string' || !addrs.length) {
          const problem = typeof addrs === 'string' ? L(`${addrs} 不是 0 到 0xFFFF 的地址`, `${addrs} is no address from 0 to 0xFFFF`) : L('还没有地址', 'There are no addresses')
          ctx.timeline.clear()
          accesses.replaceChildren(status(problem, 'bad'))
          cache.replaceChildren()
          return
        }
        cacheTrace = next
        const sim = simulateCache(addrs, cacheWays, CACHE_LINES, CACHE_BLOCK)
        const outcome = (step: CacheStep) => (step.hit ? L('命中', 'Hit') : step.evicted ? L('缺失，替换', 'Miss, evicts') : L('缺失', 'Miss'))

        const draw = (index: number) => {
          const step = sim.steps[index]
          ctx.timeline.update({ current: index, label: `${hex(step.addr, 4)} ${outcome(step)}` })
          accesses.replaceChildren(
            table(
              ['', L('地址', 'Address'), L('标记', 'Tag'), L('组', 'Set'), L('结果', 'Result')],
              sim.steps.map((s, i) => [
                String(i + 1),
                hex(s.addr, 4),
                hex(s.tag, 1),
                String(s.setIdx),
                i <= index ? status(outcome(s), s.hit ? 'good' : 'bad') : '',
              ]),
              { active: index, fill: true },
            ),
          )

          const bits = step.addr.toString(2).padStart(16, '0')
          const split = sim.tagBits + sim.indexBits
          const grid = el('div', { class: `lab-arch-cache ways-${cacheWays}`, style: `--ways:${cacheWays}` })
          grid.append(el('span'), ...Array.from({ length: cacheWays }, (_, way) => el('span', { text: L(`第 ${way} 路`, `Way ${way}`) })))
          step.sets.forEach((set, s) => {
            grid.append(el('span', { text: L(`第 ${s} 组`, `Set ${s}`) }))
            set.forEach((line, way) => {
              const used = s === step.setIdx && way === step.wayUsed
              grid.append(
                el('div', { class: `${line.valid ? '' : 'is-empty'}${used ? (step.hit ? ' is-hit' : ' is-miss') : ''}` }, [
                  el('b', { text: line.valid ? L(`标记 ${hex(line.tag, 1)}`, `Tag ${hex(line.tag, 1)}`) : L('空', 'Empty') }),
                  line.valid ? el('small', { text: L(`上次用：第 ${line.lruStamp + 1} 次访问`, `Last used: access ${line.lruStamp + 1}`) }) : null,
                ]),
              )
            })
          })
          cache.replaceChildren(
            facts([
              { name: L(`标记 · ${sim.tagBits} 位`, `Tag · ${sim.tagBits} bits`), mark: 'is-mant', value: bits.slice(0, sim.tagBits) },
              { name: L(`组号 · ${sim.indexBits} 位`, `Set · ${sim.indexBits} bits`), mark: 'is-exp', value: bits.slice(sim.tagBits, split) },
              { name: L(`块内偏移 · ${sim.offsetBits} 位`, `Offset · ${sim.offsetBits} bits`), mark: 'lab-arch-offset', value: bits.slice(split) },
              {
                name: L('命中率', 'Hit rate'),
                value: `${((step.hits / (index + 1)) * 100).toFixed(1)}%`,
                note: L(`命中 ${step.hits} 次，缺失 ${step.misses} 次`, `${step.hits} hits, ${step.misses} misses`),
              },
            ]),
            grid,
          )
        }

        ctx.timeline.bind({ total: sim.steps.length, current: sim.steps.length - 1, onSeek: draw })
        draw(sim.steps.length - 1)
      }
      list.addEventListener('change', () => use(list.value))

      body.replaceChildren(
        form(
          el('label', { class: 'lab-field is-wide' }, [el('span', { class: 'lab-field-name', text: L('依次访问', 'Access in turn') }), list]),
          examples([
            [L('混合访问', 'Mixed'), () => use(MIXED_TRACE)],
            [L('反复冲突', 'Conflicts'), () => use('0x0000, 0x0020, 0x0000, 0x0020, 0x0040, 0x0000, 0x0020, 0x0040')],
            [L('连续的地址', 'One after the other'), () => use(Array.from({ length: 12 }, (_, i) => hex(i, 4)).join(', '))],
          ]),
          choice(
            L('相联度', 'Associativity'),
            [['1', L('直接映射', 'Direct mapped')], ['2', L('2 路组相联', '2-way')], ['4', L('4 路组相联', '4-way')]],
            String(cacheWays) as '1' | '2' | '4',
            (ways) => {
              cacheWays = Number(ways)
              use(list.value)
            },
          ),
        ),
        split(accesses, cache, 'right'),
      )
      use(cacheTrace)
    }

    // ── 3. Page tables & TLB ──────────────────────────────────────────────
    const translate = (va: number): Translation => {
      const vpn = va >>> 12
      const secondTable = pageTableL1.get(vpn >>> 10)
      const page = secondTable?.get(vpn & 0x3ff)
      const before = tlb
      const hit = before.find((entry) => entry.vpn === vpn)
      if (!hit && page) tlb = [{ vpn, ppn: page.ppn }, ...before].slice(0, TLB_SIZE)
      return { va, hit, secondTable, page, before, after: tlb }
    }

    const renderVm = () => {
      const address = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 12, spellcheck: 'false' })
      const fields = panel()
      const buffer = panel()
      const first = panel()
      const second = panel()

      const show = ({ va, hit, secondTable, page, before, after }: Translation, start?: number) => {
        address.value = hex(va, 8)
        const vpn = va >>> 12
        const index1 = vpn >>> 10
        const index2 = vpn & 0x3ff
        const offset = va & 0xfff
        // Only the tables that are asked have a step.
        const steps = [
          { at: 'split', label: L('拆开虚拟地址', 'Split the virtual address') },
          { at: 'tlb', label: hit ? L('TLB 命中', 'The TLB has it') : L('TLB 里没有，去查页表', 'Not in the TLB, so look in the tables') },
          ...(hit ? [] : [{ at: 'first', label: secondTable ? L('查一级页表', 'Look in the first table') : L('一级页表里是空的：缺页', 'Empty in the first table: page fault') }]),
          ...(hit || !secondTable ? [] : [{ at: 'second', label: page ? L('查二级页表，装入 TLB', 'Look in the second table, and fill the TLB') : L('二级页表里是空的：缺页', 'Empty in the second table: page fault') }]),
          ...(page ? [{ at: 'join', label: L('拼出物理地址', 'Make the physical address') }] : []),
        ]
        const none = L('空', 'Empty')

        const draw = (index: number) => {
          const at = steps[index].at
          const done = (step: string) => steps.findIndex((s) => s.at === step) <= index && steps.some((s) => s.at === step)
          ctx.timeline.update({ current: index, label: steps[index].label })
          for (const [node, step] of [[fields, 'split'], [buffer, 'tlb'], [first, 'first'], [second, 'second']] as const) {
            node.classList.toggle('lab-arch-now', at === step || (step === 'split' && at === 'join'))
          }

          const bits = va.toString(2).padStart(32, '0')
          const fault = !page && index === steps.length - 1
          fields.replaceChildren(
            facts([
              { name: L('一级页号 · 10 位', 'First index · 10 bits'), mark: 'is-exp', value: bits.slice(0, 10), note: hex(index1, 3) },
              { name: L('二级页号 · 10 位', 'Second index · 10 bits'), mark: 'is-mant', value: bits.slice(10, 20), note: hex(index2, 3) },
              { name: L('页内偏移 · 12 位', 'Offset · 12 bits'), mark: 'lab-arch-offset', value: bits.slice(20), note: hex(offset, 3) },
              { name: L('物理页号', 'Physical page'), value: page && (hit ? done('tlb') : done('second')) ? hex(page.ppn, 5) : '–' },
              { name: L('权限', 'Permissions'), value: page && (hit ? done('tlb') : done('second')) ? page.perms : '–' },
            ]),
            el('div', { class: 'lab-result' }, [
              L('物理地址  =  ', 'Physical address  =  '),
              at === 'join' && page
                ? el('strong', { text: `${hex(page.ppn, 5)} × 4096 + ${hex(offset, 3)}  =  ${hex((page.ppn << 12) | offset, 8)}` })
                : fault
                  ? status(L('没有，缺页：这个地址没有对应的内存', 'none. Page fault: this address has no memory'), 'bad')
                  : '?',
            ]),
          )

          const entries = done('second') ? after : before
          const looked = done('tlb')
          buffer.replaceChildren(
            heading('TLB'),
            status(!looked ? L('还没有查', 'Not asked yet') : hit ? L('命中，不用查页表', 'Hit: no need for the tables') : done('second') && page ? L('缺失，查到后装入', 'Miss, filled after the look-up') : L('缺失', 'Miss'), !looked ? undefined : hit ? 'good' : 'bad'),
            entries.length
              ? table(
                  [L('虚拟页号', 'Virtual page'), L('物理页号', 'Physical page')],
                  entries.map((entry) => [hex(entry.vpn, 5), hex(entry.ppn, 5)]),
                  { active: looked ? entries.findIndex((entry) => entry.vpn === vpn) : -1 },
                )
              : note(L('空', 'Empty')),
          )

          /** The entries of a table that are in use, and the one that is looked for. */
          const rowsOf = <T>(entries: Map<number, T>, wanted: number) =>
            [...new Set([...entries.keys(), wanted])].sort((a, b) => a - b).map((entry) => [entry, entries.get(entry)] as const)

          const firstRows = rowsOf(pageTableL1, index1)
          first.replaceChildren(
            heading(L('一级页表', 'First table')),
            status(hit ? L('不用查', 'Not needed') : !done('first') ? L('还没有查', 'Not asked yet') : secondTable ? L('找到二级页表', 'Has a second table') : L('空的，缺页', 'Empty: page fault'), !done('first') ? undefined : secondTable ? 'good' : 'bad'),
            table(
              [L('第几项', 'Entry'), L('指向', 'Leads to')],
              firstRows.map(([entry, target]) => [hex(entry, 3), target ? L(`二级页表 ${hex(entry, 3)}`, `Second table ${hex(entry, 3)}`) : none]),
              { active: done('first') ? firstRows.findIndex(([entry]) => entry === index1) : -1 },
            ),
          )

          const secondRows = secondTable && done('first') ? rowsOf(secondTable, index2) : []
          second.replaceChildren(
            heading(secondRows.length ? L(`二级页表 ${hex(index1, 3)}`, `Second table ${hex(index1, 3)}`) : L('二级页表', 'Second table')),
            status(
              hit ? L('不用查', 'Not needed') : !secondTable && done('first') ? L('没有', 'None') : !done('second') ? L('还没有查', 'Not asked yet') : page ? L('找到物理页', 'Has the physical page') : L('空的，缺页', 'Empty: page fault'),
              !done('second') ? undefined : page ? 'good' : 'bad',
            ),
            ...(secondRows.length
              ? [
                  table(
                    [L('第几项', 'Entry'), L('物理页号', 'Physical page'), L('权限', 'Permissions')],
                    secondRows.map(([entry, target]) => [hex(entry, 3), target ? hex(target.ppn, 5) : none, target?.perms ?? '']),
                    { active: done('second') ? secondRows.findIndex(([entry]) => entry === index2) : -1 },
                  ),
                ]
              : []),
          )
        }

        const from = start ?? steps.length - 1
        ctx.timeline.bind({ total: steps.length, current: from, onSeek: draw })
        draw(from)
      }

      const run = (text: string, start?: number) => {
        const wrong = !/^(0x[0-9a-f]+|\d+)$/i.test(text) || Number(text) > 0xffffffff
        if (wrong) {
          ctx.timeline.clear()
          for (const node of [fields, buffer, first, second]) node.classList.remove('lab-arch-now')
          for (const node of [buffer, first, second]) node.replaceChildren()
          fields.replaceChildren(status(L('请输入 32 位的地址，比如 0x00401234', 'Enter an address of 32 bits, such as 0x00401234'), 'bad'))
          return
        }
        translation = translate(Number(text))
        show(translation, start)
      }
      address.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') run(address.value.trim())
      })

      body.replaceChildren(
        form(
          field(L('虚拟地址', 'Virtual address'), address),
          examples(
            ([
              [L('代码', 'Code'), '0x00401234'],
              [L('代码的下一页', 'Next page of the code'), CODE_PAGE_2],
              [L('数据', 'Data'), '0x10005010'],
              [L('栈', 'Stack'), '0xFFFFF804'],
              [L('没有映射的地址', 'Not mapped'), '0x01234560'],
            ] as const).map(([name, va]) => [`${name} ${va}`, () => run(va)] as const),
          ),
          gap(),
          button(L('清空 TLB', 'Flush the TLB'), () => {
            tlb = []
            // The next step is to look into the empty TLB.
            run(translation ? hex(translation.va, 8) : CODE_PAGE_2, 1)
          }),
          button(L('翻译', 'Translate'), () => run(address.value.trim()), 'filled'),
        ),
        fields,
        el('div', { class: 'lab-arch-tables' }, [buffer, first, second]),
      )
      // Not translated anew when the tab is opened again: it would be in the TLB by then.
      if (translation) show(translation)
      else run(CODE_PAGE_2)
    }

    // ── 4. Scheduling & deadlock ──────────────────────────────────────────
    const renderOs = () => {
      let sim = runScheduler(procs, osAlgo, osQuantum)
      let end = 1
      let now = 0

      const chart = picture(L('每个进程什么时候运行、什么时候等待', 'When each process runs and waits'), 200, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const left = 44
        const right = w - 20
        const x = (t: number) => left + (t / end) * (right - left)
        const row = Math.min(64, (h - 48) / procs.length)
        const top = 14 + Math.max(0, h - 48 - row * procs.length) / 2
        const bottom = top + row * procs.length

        // Ticks: as many as there is room for.
        const every = [1, 2, 5, 10].find((step) => (step / end) * (right - left) >= 26) ?? 20
        c.font = resolveCanvasFont('mono', 12)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        for (let t = 0; t <= end; t += every) {
          c.strokeStyle = pal.outlineVariant
          c.globalAlpha = 0.5
          c.beginPath()
          c.moveTo(x(t), top)
          c.lineTo(x(t), bottom + 4)
          c.stroke()
          c.globalAlpha = 1
          c.fillStyle = pal.onSurfaceVariant
          c.fillText(String(t), x(t), bottom + 16)
        }

        procs.forEach((proc, i) => {
          const y = top + i * row
          const bar = Math.min(34, row - 8)
          c.fillStyle = pal.onSurface
          c.font = resolveCanvasFont('mono', 14, 600)
          c.fillText(proc.id, left / 2, y + row / 2)
          const block = (from: number, to: number, height: number) => {
            c.beginPath()
            c.roundRect(x(from) + 1, y + (row - height) / 2, Math.max(1, x(to) - x(from) - 2), height, 6)
            c.fill()
          }
          const finish = sim.stats[i].finish
          c.fillStyle = proc.color
          if (now > proc.arrival) {
            c.globalAlpha = 0.25
            block(proc.arrival, Math.min(finish, now), bar / 3)
            c.globalAlpha = 1
          }
          for (const slice of sim.slices) {
            if (slice.pid !== proc.id || slice.start >= now) continue
            const until = Math.min(slice.end, now)
            c.fillStyle = proc.color
            block(slice.start, until, bar)
            if (osAlgo === 'mlfq' && x(until) - x(slice.start) > 24) {
              c.fillStyle = '#fff'
              c.font = resolveCanvasFont('mono', 12, 600)
              c.fillText(`Q${slice.queue}`, (x(slice.start) + x(until)) / 2, y + row / 2)
            }
          }
        })
      })

      const results = el('div')
      const drawTime = (time: number) => {
        now = time
        const running = sim.slices.find((slice) => slice.start <= now && now < slice.end)
        const what = now >= end ? L('全部完成', 'all are done') : running ? L(`运行 ${running.pid}`, `${running.pid} runs`) : L('没有进程', 'no process')
        ctx.timeline.update({ current: now, label: L(`时刻 ${now}：${what}`, `Time ${now}: ${what}`) })
        chart.draw()
        const average = (key: 'turnaround' | 'waiting') => (now >= end ? (sim.stats.reduce((sum, stat) => sum + stat[key], 0) / sim.stats.length).toFixed(2) : '–')
        results.replaceChildren(
          table(
            [L('进程', 'Process'), L('到达', 'Arrives'), L('需要', 'Needs'), L('完成', 'Finishes'), L('周转', 'Turnaround'), L('等待', 'Waits')],
            [
              ...sim.stats.map((stat, i) => {
                const done = now >= stat.finish
                return [
                  el('span', {}, [el('i', { class: 'lab-mark', style: `background:${procs[i].color}` }), stat.pid]),
                  String(procs[i].arrival),
                  String(procs[i].burst),
                  done ? String(stat.finish) : '–',
                  done ? String(stat.turnaround) : '–',
                  done ? String(stat.waiting) : '–',
                ]
              }),
              [L('平均', 'Average'), '', '', '', average('turnaround'), average('waiting')].map((text) => el('b', { text })),
            ],
          ),
        )
      }

      const quantumSlot = el('div')
      const schedule = () => {
        sim = runScheduler(procs, osAlgo, osQuantum)
        end = Math.max(...sim.slices.map((slice) => slice.end))
        ctx.timeline.bind({ total: end + 1, current: end, onSeek: drawTime })
        drawTime(end)
      }
      const offerQuantum = () =>
        quantumSlot.replaceChildren(
          ...(osAlgo === 'sjf'
            ? []
            : [
                slider(L('时间片', 'Quantum'), { min: 1, max: 6 }, osQuantum, String, (quantum) => {
                  osQuantum = quantum
                  schedule()
                }),
              ]),
        )

      const graph = picture(L('进程和资源：谁占有，谁在等', 'Processes and resources: who holds, who waits'), 240, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const size = Math.max(22, Math.min(32, Math.min(w, h) / 9))
        const dx = Math.min(w / 2 - size - 16, 180)
        const dy = Math.min(h / 2 - size - 16, 150)
        const point = (x: number, y: number) => ({ x: w / 2 + x * dx, y: h / 2 + y * dy })
        const p1 = point(-1, 0)
        const p2 = point(1, 0)
        const r1 = point(0, -1)
        const r2 = point(0, 1)
        c.textAlign = 'center'
        c.textBaseline = 'middle'

        const arrow = (a: typeof p1, b: typeof p1, color: string, label: string) => {
          const angle = Math.atan2(b.y - a.y, b.x - a.x)
          const reach = size + 6
          const from = { x: a.x + Math.cos(angle) * reach, y: a.y + Math.sin(angle) * reach }
          const to = { x: b.x - Math.cos(angle) * reach, y: b.y - Math.sin(angle) * reach }
          c.strokeStyle = color
          c.fillStyle = color
          c.lineWidth = 2
          c.beginPath()
          c.moveTo(from.x, from.y)
          c.lineTo(to.x - Math.cos(angle) * 6, to.y - Math.sin(angle) * 6)
          c.stroke()
          c.beginPath()
          c.moveTo(to.x, to.y)
          for (const side of [-0.4, 0.4]) c.lineTo(to.x - 11 * Math.cos(angle + side), to.y - 11 * Math.sin(angle + side))
          c.fill()
          c.font = resolveCanvasFont('ui', 13, 600)
          const x = (from.x + to.x) / 2
          const y = (from.y + to.y) / 2
          const width = c.measureText(label).width + 10
          c.clearRect(x - width / 2, y - 10, width, 20)
          c.fillText(label, x, y)
        }
        const waits = deadlockCycle ? pal.error : pal.primary
        arrow(r1, p1, pal.onSurfaceVariant, L('占有', 'Held'))
        arrow(r2, p2, pal.onSurfaceVariant, L('占有', 'Held'))
        arrow(p1, r2, waits, L('等待', 'Waits'))
        if (deadlockCycle) arrow(p2, r1, waits, L('等待', 'Waits'))

        const node = (at: typeof p1, label: string, round: boolean) => {
          c.beginPath()
          if (round) c.arc(at.x, at.y, size, 0, Math.PI * 2)
          else c.roundRect(at.x - size, at.y - size * 0.8, size * 2, size * 1.6, 6)
          c.fillStyle = round ? pal.primaryContainer : pal.surfaceHigh
          c.fill()
          c.fillStyle = round ? pal.onPrimaryContainer : pal.onSurface
          c.font = resolveCanvasFont('mono', 15, 600)
          c.fillText(label, at.x, at.y)
        }
        node(p1, 'P1', true)
        node(p2, 'P2', true)
        node(r1, 'R1', false)
        node(r2, 'R2', false)
      })
      const verdict = el('div')
      const judge = () => {
        verdict.replaceChildren(
          deadlockCycle
            ? status(L('死锁：P1 等 P2 手里的 R2，P2 等 P1 手里的 R1，谁也不能继续', 'Deadlock: P1 waits for R2, which P2 holds, and P2 for R1, which P1 holds. Neither can go on'), 'bad')
            : status(L('没有死锁：P2 能运行完并放出 R2，然后轮到 P1', 'No deadlock: P2 can finish and let go of R2, and then P1 goes on'), 'good'),
        )
        graph.draw()
      }

      body.replaceChildren(
        split(
          panel(
            heading(L('进程调度', 'Scheduling')),
            form(
              choice<SchedAlgo>(
                L('调度算法', 'Scheduler'),
                [['rr', L('时间片轮转', 'Round robin')], ['mlfq', L('多级反馈队列', 'Multilevel feedback queue')], ['sjf', L('短作业优先', 'Shortest job first')]],
                osAlgo,
                (algo) => {
                  osAlgo = algo
                  offerQuantum()
                  schedule()
                },
              ),
              quantumSlot,
            ),
            chart.node,
            results,
          ),
          panel(
            heading(L('死锁', 'Deadlock')),
            form(
              toggle(L('P2 也要 R1', 'P2 needs R1, too'), deadlockCycle, (on) => {
                deadlockCycle = on
                judge()
              }),
            ),
            graph.node,
            verdict,
          ),
          'left',
        ),
      )
      offerQuantum()
      schedule()
      judge()
    }

    ctx.showTabs<ArchSub>(
      [
        { id: 'riscv', title: L('RISC-V 流水线', 'RISC-V pipeline'), hint: L('写一段汇编，逐个周期看指令怎样流过五级流水线。', 'Write some assembly, and see it go through the five stages cycle by cycle.') },
        { id: 'cache', title: L('CPU 缓存', 'CPU cache'), hint: L('按顺序访问一串地址，看每次是命中、缺失还是替换。', 'Access a list of addresses, and see each one hit, miss or evict.') },
        { id: 'vm', title: L('页表与 TLB', 'Page table & TLB'), hint: L('把一个虚拟地址翻译成物理地址，看 TLB 和两级页表各做了什么。', 'Translate a virtual address, and see what the TLB and the two page tables do.') },
        { id: 'os', title: L('调度与死锁', 'Scheduling & deadlock'), hint: L('比较几种调度算法让进程等多久；再看循环等待怎样造成死锁。', 'Compare how long schedulers make processes wait, and see how a circular wait becomes a deadlock.') },
      ],
      activeSub,
      (sub) => {
        activeSub = sub
        render()
      },
    )

    render()

    return {
      reset() {
        rvCode = RV_PRESETS.fib.code
        rvForwarding = true
        rvCycle = 0
        cacheWays = 2
        cacheTrace = MIXED_TRACE
        tlb = START_TLB
        translation = null
        osAlgo = 'mlfq'
        osQuantum = 2
        deadlockCycle = true
        render()
      },
    }
  },
}
