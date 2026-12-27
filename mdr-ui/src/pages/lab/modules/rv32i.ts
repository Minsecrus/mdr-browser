/**
 * Real RV32I (+ mul/div/rem) Assembler, Single-Step CPU Emulator,
 * and 5-Stage Pipeline (IF/ID/EX/MEM/WB) RAW Hazard / Forwarding Simulator.
 */

export const ABI_NAMES = [
  'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2',
  's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5',
  'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7',
  's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6',
] as const

const REG_MAP: Record<string, number> = { fp: 8 }
for (let i = 0; i < 32; i++) {
  REG_MAP[`x${i}`] = i
  REG_MAP[ABI_NAMES[i]] = i
}

export interface RvInstruction {
  addr: number
  line: number
  raw: string
  op: string
  rd: number
  rs1: number
  rs2: number
  imm: number
  targetAddr?: number
  isLoad: boolean
  isStore: boolean
  isBranch: boolean
  isJump: boolean
  writesRd: boolean
}

export interface RvPipelineState {
  IF: string
  ID: string
  EX: string
  MEM: string
  WB: string
}

export interface RvHazardInfo {
  kind: 'none' | 'raw-forward' | 'raw-stall' | 'load-use-stall' | 'control-flush'
  desc: string
  reg?: number
}

export interface RvSnapshot {
  step: number
  cycle: number
  stalls: number
  pc: number
  executedPc: number
  instText: string
  regs: number[]
  changedReg: number
  memSnapshot: { addr: number; value: number; changed: boolean }[]
  sp: number
  stdout: string
  pipeline: RvPipelineState
  hazard: RvHazardInfo
  halted: boolean
}

export interface RvProgramResult {
  instructions: RvInstruction[]
  snapshots: RvSnapshot[]
  error?: string
  stdout: string
  finalRegs: number[]
  totalCycles: number
  totalStalls: number
}

export const RV_PRESETS: Record<string, { label: string; code: string }> = {
  fib: {
    label: 'Fibonacci(10)',
    code: `# Compute Fib(10) -> a0 (55)
addi a0, zero, 10   # n = 10
addi t0, zero, 0    # a = 0
addi t1, zero, 1    # b = 1
addi t2, zero, 0    # i = 0
loop:
  bge t2, a0, done
  add t3, t0, t1    # next = a + b
  mv t0, t1         # a = b
  mv t1, t3         # b = next
  addi t2, t2, 1    # i++
  j loop
done:
  mv a0, t0
  addi a7, zero, 1  # ecall: print int a0
  ecall
  ebreak`,
  },
  fact: {
    label: 'Factorial(6) Stack',
    code: `# Recursive Factorial(6) -> a0 (720)
li a0, 6
jal ra, fact
li a7, 1
ecall
ebreak

fact:
  addi sp, sp, -8
  sw ra, 4(sp)
  sw a0, 0(sp)
  li t0, 1
  ble a0, t0, base
  addi a0, a0, -1
  jal ra, fact
  lw t1, 0(sp)
  mul a0, a0, t1
  j epilogue
base:
  li a0, 1
epilogue:
  lw ra, 4(sp)
  addi sp, sp, 8
  ret`,
  },
  bubble: {
    label: 'Bubble Sort (Mem)',
    code: `# Store [42, 13, 29, 7, 19] at 0x100 and sort ascending
li s0, 0x100
li t0, 42
sw t0, 0(s0)
li t0, 13
sw t0, 4(s0)
li t0, 29
sw t0, 8(s0)
li t0, 7
sw t0, 12(s0)
li t0, 19
sw t0, 16(s0)

li s1, 5            # n = 5
li t0, 0            # i = 0
outer:
  addi t6, s1, -1
  bge t0, t6, print_arr
  li t1, 0          # j = 0
  sub t5, t6, t0    # limit = n - 1 - i
inner:
  bge t1, t5, next_i
  slli t2, t1, 2
  add t2, s0, t2
  lw t3, 0(t2)      # arr[j]
  lw t4, 4(t2)      # arr[j+1]
  ble t3, t4, no_swap
  sw t4, 0(t2)
  sw t3, 4(t2)
no_swap:
  addi t1, t1, 1
  j inner
next_i:
  addi t0, t0, 1
  j outer

print_arr:
  li t0, 0
p_loop:
  bge t0, s1, finish
  slli t2, t0, 2
  add t2, s0, t2
  lw a0, 0(t2)
  li a7, 1
  ecall
  addi t0, t0, 1
  j p_loop
finish:
  ebreak`,
  },
}

function parseReg(tok: string): number {
  const clean = tok.trim().toLowerCase()
  if (clean in REG_MAP) return REG_MAP[clean]
  throw new Error(`Unknown register: ${tok}`)
}

function parseImm(tok: string, labels: Map<string, number>, pc: number): number {
  const clean = tok.trim()
  if (labels.has(clean)) return labels.get(clean)! - pc
  const val = Number(clean)
  if (!Number.isFinite(val)) throw new Error(`Invalid immediate/label: ${tok}`)
  return val | 0
}

function parseMemOperand(tok: string): { offset: number; base: number } {
  const m = /^(-?(?:0x[0-9a-f]+|\d+))?\s*\(\s*([a-z0-9]+)\s*\)$/i.exec(tok.trim())
  if (!m) throw new Error(`Invalid memory operand: ${tok}`)
  const offset = m[1] ? (Number(m[1]) | 0) : 0
  const base = parseReg(m[2])
  return { offset, base }
}

export function assembleRv32i(source: string): { instructions: RvInstruction[]; error?: string } {
  const rawLines = source.split(/\r?\n/)
  const labels = new Map<string, number>()
  const parsedLines: { line: number; text: string }[] = []

  let pc = 0
  for (let i = 0; i < rawLines.length; i++) {
    let text = rawLines[i].replace(/#.*$/, '').replace(/\/\/.*$/, '').trim()
    if (!text) continue
    // Handle label: prefix (possibly multiple or inline with instruction)
    while (true) {
      const m = /^([A-Za-z_.$][A-Za-z0-9_.$]*):\s*(.*)$/.exec(text)
      if (!m) break
      labels.set(m[1], pc)
      text = m[2].trim()
    }
    if (!text || text.startsWith('.')) continue
    parsedLines.push({ line: i + 1, text })
    pc += 4
  }

  const instructions: RvInstruction[] = []
  try {
    for (let idx = 0; idx < parsedLines.length; idx++) {
      const addr = idx * 4
      const { line, text } = parsedLines[idx]
      const m = /^([a-zA-Z0-9_.]+)\s*(.*)$/.exec(text)
      if (!m) throw new Error(`Line ${line}: syntax error`)
      const op = m[1].toLowerCase()
      const args = m[2]
        ? m[2].split(',').map((s) => s.trim()).filter(Boolean)
        : []

      const baseInst: RvInstruction = {
        addr,
        line,
        raw: text,
        op,
        rd: 0,
        rs1: 0,
        rs2: 0,
        imm: 0,
        isLoad: false,
        isStore: false,
        isBranch: false,
        isJump: false,
        writesRd: false,
      }

      const setR = (realOp: string) => {
        baseInst.op = realOp
        baseInst.rd = parseReg(args[0])
        baseInst.rs1 = parseReg(args[1])
        baseInst.rs2 = parseReg(args[2])
        baseInst.writesRd = baseInst.rd !== 0
      }

      const setI = (realOp: string) => {
        baseInst.op = realOp
        baseInst.rd = parseReg(args[0])
        baseInst.rs1 = parseReg(args[1])
        baseInst.imm = parseImm(args[2], labels, addr)
        baseInst.writesRd = baseInst.rd !== 0
      }

      const setB = (realOp: string, r1: number, r2: number, labelTok: string) => {
        baseInst.op = realOp
        baseInst.rs1 = r1
        baseInst.rs2 = r2
        baseInst.imm = parseImm(labelTok, labels, addr)
        baseInst.targetAddr = addr + baseInst.imm
        baseInst.isBranch = true
      }

      switch (op) {
        case 'nop':
          baseInst.op = 'addi'
          break
        case 'li':
          baseInst.op = 'addi'
          baseInst.rd = parseReg(args[0])
          baseInst.rs1 = 0
          baseInst.imm = parseImm(args[1], labels, addr)
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'mv':
          baseInst.op = 'addi'
          baseInst.rd = parseReg(args[0])
          baseInst.rs1 = parseReg(args[1])
          baseInst.imm = 0
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'neg':
          baseInst.op = 'sub'
          baseInst.rd = parseReg(args[0])
          baseInst.rs1 = 0
          baseInst.rs2 = parseReg(args[1])
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'not':
          baseInst.op = 'xori'
          baseInst.rd = parseReg(args[0])
          baseInst.rs1 = parseReg(args[1])
          baseInst.imm = -1
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'add': case 'sub': case 'sll': case 'slt': case 'sltu':
        case 'xor': case 'srl': case 'sra': case 'or': case 'and':
        case 'mul': case 'div': case 'rem':
          setR(op)
          break
        case 'addi': case 'slti': case 'sltiu': case 'xori': case 'ori': case 'andi':
        case 'slli': case 'srli': case 'srai':
          setI(op)
          break
        case 'lw': case 'lh': case 'lb': case 'lbu': case 'lhu': {
          baseInst.rd = parseReg(args[0])
          const mem = parseMemOperand(args[1])
          baseInst.rs1 = mem.base
          baseInst.imm = mem.offset
          baseInst.isLoad = true
          baseInst.writesRd = baseInst.rd !== 0
          break
        }
        case 'sw': case 'sh': case 'sb': {
          baseInst.rs2 = parseReg(args[0])
          const mem = parseMemOperand(args[1])
          baseInst.rs1 = mem.base
          baseInst.imm = mem.offset
          baseInst.isStore = true
          break
        }
        case 'beq': case 'bne': case 'blt': case 'bge': case 'bltu': case 'bgeu':
          setB(op, parseReg(args[0]), parseReg(args[1]), args[2])
          break
        case 'bgt':
          setB('blt', parseReg(args[1]), parseReg(args[0]), args[2])
          break
        case 'ble':
          setB('bge', parseReg(args[1]), parseReg(args[0]), args[2])
          break
        case 'bgtu':
          setB('bltu', parseReg(args[1]), parseReg(args[0]), args[2])
          break
        case 'bleu':
          setB('bgeu', parseReg(args[1]), parseReg(args[0]), args[2])
          break
        case 'beqz':
          setB('beq', parseReg(args[0]), 0, args[1])
          break
        case 'bnez':
          setB('bne', parseReg(args[0]), 0, args[1])
          break
        case 'bltz':
          setB('blt', parseReg(args[0]), 0, args[1])
          break
        case 'bgez':
          setB('bge', parseReg(args[0]), 0, args[1])
          break
        case 'lui':
        case 'auipc':
          baseInst.rd = parseReg(args[0])
          baseInst.imm = parseImm(args[1], labels, addr)
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'jal':
          if (args.length === 1) {
            baseInst.rd = 1
            baseInst.imm = parseImm(args[0], labels, addr)
          } else {
            baseInst.rd = parseReg(args[0])
            baseInst.imm = parseImm(args[1], labels, addr)
          }
          baseInst.targetAddr = addr + baseInst.imm
          baseInst.isJump = true
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'j':
          baseInst.op = 'jal'
          baseInst.rd = 0
          baseInst.imm = parseImm(args[0], labels, addr)
          baseInst.targetAddr = addr + baseInst.imm
          baseInst.isJump = true
          break
        case 'ret':
          baseInst.op = 'jalr'
          baseInst.rd = 0
          baseInst.rs1 = 1
          baseInst.imm = 0
          baseInst.isJump = true
          break
        case 'jr':
          baseInst.op = 'jalr'
          baseInst.rd = 0
          baseInst.rs1 = parseReg(args[0])
          baseInst.imm = 0
          baseInst.isJump = true
          break
        case 'jalr':
          if (args.length === 1) {
            baseInst.rd = 1
            baseInst.rs1 = parseReg(args[0])
            baseInst.imm = 0
          } else if (args.length === 2) {
            baseInst.rd = parseReg(args[0])
            const mem = parseMemOperand(args[1])
            baseInst.rs1 = mem.base
            baseInst.imm = mem.offset
          } else {
            baseInst.rd = parseReg(args[0])
            baseInst.rs1 = parseReg(args[1])
            baseInst.imm = parseImm(args[2], labels, addr)
          }
          baseInst.isJump = true
          baseInst.writesRd = baseInst.rd !== 0
          break
        case 'ecall':
        case 'ebreak':
          break
        default:
          throw new Error(`Line ${line}: unsupported op '${op}'`)
      }

      instructions.push(baseInst)
    }
  } catch (err) {
    return { instructions: [], error: err instanceof Error ? err.message : String(err) }
  }

  return { instructions }
}

function readWord(mem: Map<number, number>, addr: number): number {
  const b0 = mem.get(addr) ?? 0
  const b1 = mem.get(addr + 1) ?? 0
  const b2 = mem.get(addr + 2) ?? 0
  const b3 = mem.get(addr + 3) ?? 0
  return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) | 0
}

function writeWord(mem: Map<number, number>, addr: number, val: number) {
  mem.set(addr, val & 0xff)
  mem.set(addr + 1, (val >>> 8) & 0xff)
  mem.set(addr + 2, (val >>> 16) & 0xff)
  mem.set(addr + 3, (val >>> 24) & 0xff)
}

function buildMemSnapshot(
  mem: Map<number, number>,
  touchedAddrs: Set<number>,
  lastChangedWord: number,
): { addr: number; value: number; changed: boolean }[] {
  const words = new Set<number>()
  for (const a of touchedAddrs) words.add(a & ~3)
  const sorted = Array.from(words).sort((a, b) => a - b)
  return sorted.slice(0, 32).map((addr) => ({
    addr,
    value: readWord(mem, addr),
    changed: addr === lastChangedWord,
  }))
}

export function runRv32i(
  source: string,
  opts: { forwarding?: boolean; maxSteps?: number } = {},
): RvProgramResult {
  const { instructions, error } = assembleRv32i(source)
  if (error) {
    return { instructions: [], snapshots: [], error, stdout: '', finalRegs: new Array(32).fill(0), totalCycles: 0, totalStalls: 0 }
  }

  const forwarding = opts.forwarding ?? true
  const maxSteps = opts.maxSteps ?? 320

  const regs = new Int32Array(32)
  regs[2] = 0x3fc // sp starts at top of 1KB stack frame region
  const mem = new Map<number, number>()
  const touched = new Set<number>()
  let pc = 0
  let stdout = ''
  let cycle = 0
  let stalls = 0

  const byAddr = new Map<number, RvInstruction>()
  for (const inst of instructions) byAddr.set(inst.addr, inst)

  // Track recent executed instructions for 5-stage pipeline hazard modeling
  const history: (RvInstruction | null)[] = [null, null, null, null] // [EX, MEM, WB, prevWB]

  const snapshots: RvSnapshot[] = [
    {
      step: 0,
      cycle: 0,
      stalls: 0,
      pc: 0,
      executedPc: -1,
      instText: 'RESET',
      regs: Array.from(regs),
      changedReg: -1,
      memSnapshot: [],
      sp: regs[2],
      stdout: '',
      pipeline: {
        IF: instructions[0]?.raw ?? '—',
        ID: '—',
        EX: '—',
        MEM: '—',
        WB: '—',
      },
      hazard: { kind: 'none', desc: 'Ready' },
      halted: instructions.length === 0,
    },
  ]

  let step = 0
  let halted = instructions.length === 0

  while (!halted && step < maxSteps) {
    const inst = byAddr.get(pc)
    if (!inst) {
      halted = true
      break
    }

    const prevEx = history[0]
    const prevMem = history[1]

    // Detect RAW data hazards against previous EX and MEM instructions
    const usesReg = (r: number) => r !== 0 && (r === inst.rs1 || r === inst.rs2)
    let hazard: RvHazardInfo = { kind: 'none', desc: 'Clean' }
    let stepStalls = 0

    if (prevEx && prevEx.writesRd && usesReg(prevEx.rd)) {
      if (prevEx.isLoad) {
        stepStalls = forwarding ? 1 : 2
        hazard = {
          kind: 'load-use-stall',
          desc: `Load-Use x${prevEx.rd} (${ABI_NAMES[prevEx.rd]}): +${stepStalls} bubble${stepStalls > 1 ? 's' : ''}`,
          reg: prevEx.rd,
        }
      } else if (forwarding) {
        hazard = {
          kind: 'raw-forward',
          desc: `EX→EX forward x${prevEx.rd} (${ABI_NAMES[prevEx.rd]})`,
          reg: prevEx.rd,
        }
      } else {
        stepStalls = 2
        hazard = {
          kind: 'raw-stall',
          desc: `RAW stall x${prevEx.rd} (no fwd): +2 bubbles`,
          reg: prevEx.rd,
        }
      }
    } else if (prevMem && prevMem.writesRd && usesReg(prevMem.rd)) {
      if (forwarding) {
        hazard = {
          kind: 'raw-forward',
          desc: `MEM→EX forward x${prevMem.rd} (${ABI_NAMES[prevMem.rd]})`,
          reg: prevMem.rd,
        }
      } else {
        stepStalls = 1
        hazard = {
          kind: 'raw-stall',
          desc: `RAW stall x${prevMem.rd} (no fwd): +1 bubble`,
          reg: prevMem.rd,
        }
      }
    }

    const curPc = pc
    let nextPc = pc + 4
    let changedReg = -1
    let changedWord = -1
    let branchTaken = false

    const r1 = regs[inst.rs1] | 0
    const r2 = regs[inst.rs2] | 0
    const u1 = r1 >>> 0
    const u2 = r2 >>> 0

    const setRd = (v: number) => {
      if (inst.rd !== 0) {
        regs[inst.rd] = v | 0
        changedReg = inst.rd
      }
    }

    switch (inst.op) {
      case 'add': setRd(r1 + r2); break
      case 'sub': setRd(r1 - r2); break
      case 'sll': setRd(r1 << (r2 & 31)); break
      case 'slt': setRd(r1 < r2 ? 1 : 0); break
      case 'sltu': setRd(u1 < u2 ? 1 : 0); break
      case 'xor': setRd(r1 ^ r2); break
      case 'srl': setRd(r1 >>> (r2 & 31)); break
      case 'sra': setRd(r1 >> (r2 & 31)); break
      case 'or': setRd(r1 | r2); break
      case 'and': setRd(r1 & r2); break
      case 'mul': setRd(Math.imul(r1, r2)); break
      case 'div': setRd(r2 === 0 ? -1 : (r1 / r2) | 0); break
      case 'rem': setRd(r2 === 0 ? r1 : (r1 % r2) | 0); break
      case 'addi': setRd(r1 + inst.imm); break
      case 'slti': setRd(r1 < inst.imm ? 1 : 0); break
      case 'sltiu': setRd(u1 < (inst.imm >>> 0) ? 1 : 0); break
      case 'xori': setRd(r1 ^ inst.imm); break
      case 'ori': setRd(r1 | inst.imm); break
      case 'andi': setRd(r1 & inst.imm); break
      case 'slli': setRd(r1 << (inst.imm & 31)); break
      case 'srli': setRd(r1 >>> (inst.imm & 31)); break
      case 'srai': setRd(r1 >> (inst.imm & 31)); break
      case 'lui': setRd(inst.imm << 12); break
      case 'auipc': setRd(curPc + (inst.imm << 12)); break
      case 'lw': {
        const a = (r1 + inst.imm) | 0
        touched.add(a)
        setRd(readWord(mem, a))
        break
      }
      case 'lh': {
        const a = (r1 + inst.imm) | 0
        touched.add(a)
        const v = (mem.get(a) ?? 0) | ((mem.get(a + 1) ?? 0) << 8)
        setRd((v << 16) >> 16)
        break
      }
      case 'lhu': {
        const a = (r1 + inst.imm) | 0
        touched.add(a)
        setRd((mem.get(a) ?? 0) | ((mem.get(a + 1) ?? 0) << 8))
        break
      }
      case 'lb': {
        const a = (r1 + inst.imm) | 0
        touched.add(a)
        setRd(((mem.get(a) ?? 0) << 24) >> 24)
        break
      }
      case 'lbu': {
        const a = (r1 + inst.imm) | 0
        touched.add(a)
        setRd(mem.get(a) ?? 0)
        break
      }
      case 'sw': {
        const a = (r1 + inst.imm) | 0
        writeWord(mem, a, r2)
        touched.add(a)
        changedWord = a & ~3
        break
      }
      case 'sh': {
        const a = (r1 + inst.imm) | 0
        mem.set(a, r2 & 0xff)
        mem.set(a + 1, (r2 >>> 8) & 0xff)
        touched.add(a)
        changedWord = a & ~3
        break
      }
      case 'sb': {
        const a = (r1 + inst.imm) | 0
        mem.set(a, r2 & 0xff)
        touched.add(a)
        changedWord = a & ~3
        break
      }
      case 'beq': if (r1 === r2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'bne': if (r1 !== r2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'blt': if (r1 < r2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'bge': if (r1 >= r2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'bltu': if (u1 < u2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'bgeu': if (u1 >= u2) { nextPc = curPc + inst.imm; branchTaken = true } break
      case 'jal':
        setRd(curPc + 4)
        nextPc = curPc + inst.imm
        branchTaken = true
        break
      case 'jalr':
        setRd(curPc + 4)
        nextPc = (r1 + inst.imm) & ~1
        branchTaken = true
        break
      case 'ecall': {
        const sys = regs[17] // a7
        if (sys === 1) stdout += `${regs[10]}\n`
        else if (sys === 11) stdout += String.fromCharCode(regs[10] & 0xff)
        else if (sys === 10) halted = true
        break
      }
      case 'ebreak':
        halted = true
        break
    }

    if (branchTaken) {
      stepStalls += 1
      if (hazard.kind === 'none') {
        hazard = { kind: 'control-flush', desc: `Taken branch/jump → 0x${nextPc.toString(16)} (1 flush)` }
      }
    }

    regs[0] = 0
    step++
    stalls += stepStalls
    cycle += 1 + stepStalls
    pc = nextPc

    const nextFetch = byAddr.get(pc)
    const pipeline: RvPipelineState = {
      IF: halted ? 'HALT' : (nextFetch?.raw ?? '—'),
      ID: branchTaken ? 'FLUSH' : (stepStalls > 0 ? 'BUBBLE' : (byAddr.get(curPc + 4)?.raw ?? '—')),
      EX: inst.raw,
      MEM: history[0]?.raw ?? '—',
      WB: history[1]?.raw ?? '—',
    }

    history.unshift(inst)
    history.length = 4

    snapshots.push({
      step,
      cycle: cycle + 4, // 5-stage fill latency
      stalls,
      pc,
      executedPc: curPc,
      instText: inst.raw,
      regs: Array.from(regs),
      changedReg,
      memSnapshot: buildMemSnapshot(mem, touched, changedWord),
      sp: regs[2],
      stdout,
      pipeline,
      hazard,
      halted: halted || !byAddr.has(pc),
    })

    if (!byAddr.has(pc)) halted = true
  }

  return {
    instructions,
    snapshots,
    stdout,
    finalRegs: Array.from(regs),
    totalCycles: snapshots[snapshots.length - 1]?.cycle ?? 0,
    totalStalls: stalls,
  }
}
