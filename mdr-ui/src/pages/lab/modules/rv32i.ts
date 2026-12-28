/**
 * An assembler and an emulator for RV32I (+ mul/div/rem), and the way of the
 * instructions through a pipeline of five stages, cycle by cycle.
 */
import { L } from '../ui'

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

export const RV_STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'] as const
export type RvStage = (typeof RV_STAGES)[number]

/** The machine after an instruction, without regard to the pipeline. */
export interface RvSnapshot {
  /** None for the start of the program. */
  inst: RvInstruction | null
  /** A jump, or a branch that is taken. */
  jumps: boolean
  regs: number[]
  changedReg: number
  memory: { addr: number; value: number; changed: boolean }[]
  stdout: string
}

/** What a cycle ends with. Registers change in WB, and memory in MEM. */
export interface RvCycle {
  stages: Record<RvStage, RvInstruction | 'bubble' | null>
  /** The register that the instruction in ID has to wait for. */
  waitsFor: number
  /** Results that go to a stage before they are in their register. */
  forwards: { reg: number; from: RvStage; to: RvStage }[]
  /** The instruction in ID jumps, so the one in IF is dropped. */
  drops: boolean
  finished: number
  lost: number
  regs: number[]
  changedReg: number
  memory: RvSnapshot['memory']
  stdout: string
}

export interface RvProgramResult {
  instructions: RvInstruction[]
  snapshots: RvSnapshot[]
  cycles: RvCycle[]
  error?: string
  /** The program did not end by itself within `maxSteps`. */
  endless: boolean
  stdout: string
  finalRegs: number[]
  totalCycles: number
  totalStalls: number
}

/** The code is read when it is needed, as its comments are in the language of the browser. */
export const RV_PRESETS: Record<string, { label: string; code: string }> = {
  fib: {
    get label() {
      return L('斐波那契数列第 10 项', 'Fibonacci number 10')
    },
    get code() {
      return `# ${L('斐波那契数列第 10 项，结果 55 在 a0', 'Fibonacci number 10: a0 becomes 55')}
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
  addi a7, zero, 1  # ${L('1 号调用：打印 a0', 'call 1: print a0')}
  ecall
  ebreak`
    },
  },
  fact: {
    get label() {
      return L('6 的阶乘（递归，用栈）', 'Factorial of 6 (recursive, with a stack)')
    },
    get code() {
      return `# ${L('递归求 6 的阶乘，结果 720 在 a0', 'Factorial of 6 by recursion: a0 becomes 720')}
li a0, 6
jal ra, fact
li a7, 1            # ${L('1 号调用：打印 a0', 'call 1: print a0')}
ecall
ebreak

fact:
  addi sp, sp, -8
  sw ra, 4(sp)      # ${L('保存返回地址', 'save the return address')}
  sw a0, 0(sp)      # ${L('保存 n', 'save n')}
  li t0, 1
  ble a0, t0, base
  addi a0, a0, -1
  jal ra, fact      # fact(n - 1)
  lw t1, 0(sp)
  mul a0, a0, t1    # n * fact(n - 1)
  j epilogue
base:
  li a0, 1
epilogue:
  lw ra, 4(sp)
  addi sp, sp, 8
  ret`
    },
  },
  bubble: {
    get label() {
      return L('冒泡排序（读写内存）', 'Bubble sort (in memory)')
    },
    get code() {
      return `# ${L('把 42 13 29 7 19 存到 0x100，再从小到大排序', 'Store 42 13 29 7 19 at 0x100, and sort them')}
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
  bge t0, t6, print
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

print:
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
  ebreak`
    },
  },
}

const missing = () => new Error(L('少了操作数', 'an operand is missing'))

function parseReg(tok: string | undefined): number {
  if (!tok) throw missing()
  const clean = tok.trim().toLowerCase()
  if (Object.hasOwn(REG_MAP, clean)) return REG_MAP[clean]
  throw new Error(L(`没有寄存器 ${tok}`, `there is no register ${tok}`))
}

function parseImm(tok: string | undefined, labels: Map<string, number>, pc: number): number {
  if (!tok) throw missing()
  const clean = tok.trim()
  if (labels.has(clean)) return labels.get(clean)! - pc
  const val = Number(clean)
  if (!Number.isFinite(val)) throw new Error(L(`${tok} 不是数，也不是标号`, `${tok} is no number and no label`))
  return val | 0
}

function parseMemOperand(tok: string | undefined): { offset: number; base: number } {
  if (!tok) throw missing()
  const m = /^(-?(?:0x[0-9a-f]+|\d+))?\s*\(\s*([a-z0-9]+)\s*\)$/i.exec(tok.trim())
  if (!m) throw new Error(L(`内存地址要写成 4(sp) 的样子，不是 ${tok}`, `an address looks like 4(sp), not ${tok}`))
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
  let line = 0
  try {
    for (let idx = 0; idx < parsedLines.length; idx++) {
      const addr = idx * 4
      const { text } = parsedLines[idx]
      line = parsedLines[idx].line
      const m = /^([a-zA-Z0-9_.]+)\s*(.*)$/.exec(text)
      if (!m) throw new Error(L(`看不懂 ${text}`, `${text} makes no sense`))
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
          throw new Error(L(`不支持指令 ${op}`, `there is no instruction ${op} here`))
      }

      instructions.push(baseInst)
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return { instructions: [], error: L(`第 ${line} 行：${reason}`, `Line ${line}: ${reason}`) }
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
    return { instructions: [], snapshots: [], cycles: [], error, endless: false, stdout: '', finalRegs: new Array(32).fill(0), totalCycles: 0, totalStalls: 0 }
  }

  const maxSteps = opts.maxSteps ?? 320

  const regs = new Int32Array(32)
  regs[2] = 0x3fc // sp starts at top of 1KB stack frame region
  const mem = new Map<number, number>()
  const touched = new Set<number>()
  let pc = 0
  let stdout = ''

  const byAddr = new Map<number, RvInstruction>()
  for (const inst of instructions) byAddr.set(inst.addr, inst)

  const snapshots: RvSnapshot[] = [{ inst: null, jumps: false, regs: Array.from(regs), changedReg: -1, memory: [], stdout: '' }]
  let halted = false

  while (!halted && snapshots.length <= maxSteps) {
    const inst = byAddr.get(pc)
    if (!inst) break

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

    regs[0] = 0
    pc = nextPc
    snapshots.push({ inst, jumps: branchTaken, regs: Array.from(regs), changedReg, memory: buildMemSnapshot(mem, touched, changedWord), stdout })
  }

  const cycles = throughPipeline(snapshots, byAddr, opts.forwarding ?? true)
  return {
    instructions,
    snapshots,
    cycles,
    endless: !halted && byAddr.has(pc),
    stdout,
    finalRegs: Array.from(regs),
    totalCycles: cycles.length,
    totalStalls: cycles.at(-1)?.lost ?? 0,
  }
}

/**
 * When each instruction is in which stage. Registers are written in the first
 * half of a cycle and read in the second. Branches and `jalr` are decided in ID,
 * so one that is taken costs a cycle, and their registers have to be there earlier.
 */
function throughPipeline(snapshots: RvSnapshot[], byAddr: Map<number, RvInstruction>, forwarding: boolean): RvCycle[] {
  const last = snapshots.length - 1
  if (last < 1) return []

  /** The last cycle of each instruction in ID. After it come EX, MEM and WB, a cycle each. */
  const decoded: number[] = [1]
  const writers = new Map<number, number>()
  const cycles: RvCycle[] = []
  const at = (cycle: number): RvCycle =>
    (cycles[cycle - 1] ??= {
      stages: { IF: null, ID: null, EX: null, MEM: null, WB: null },
      waitsFor: 0,
      forwards: [],
      drops: false,
      finished: 0,
      lost: 0,
      regs: [],
      changedReg: -1,
      memory: [],
      stdout: '',
    })

  for (let i = 1; i <= last; i++) {
    const inst = snapshots[i].inst!
    const early = inst.isBranch || inst.op === 'jalr'
    const enters = decoded[i - 1] + (snapshots[i - 1].jumps ? 2 : 1)
    let leaves = enters
    let waitsFor = 0
    const sources = [...new Set([inst.rs1, inst.rs2])].flatMap((reg) => {
      const writer = writers.get(reg)
      return reg && writer ? [{ reg, writer, loads: snapshots[writer].inst!.isLoad }] : []
    })
    for (const { reg, writer, loads } of sources) {
      const ready = decoded[writer] + (forwarding ? 1 + Number(loads) + Number(early) : 3)
      if (ready > leaves) {
        leaves = ready
        waitsFor = reg
      }
    }
    decoded[i] = leaves

    for (let cycle = enters; cycle <= leaves; cycle++) at(cycle).stages.ID = inst
    for (let cycle = enters; cycle < leaves; cycle++) at(cycle).waitsFor = waitsFor
    at(leaves + 1).stages.EX = inst
    at(leaves + 2).stages.MEM = inst
    at(leaves + 3).stages.WB = inst
    if (inst.writesRd) writers.set(inst.rd, i)

    // The next instruction is in IF for as long as this one is in ID. It may be the wrong one.
    const next = i < last ? (snapshots[i].jumps ? byAddr.get(inst.addr + 4) : snapshots[i + 1].inst) : null
    for (let cycle = enters; cycle <= leaves; cycle++) at(cycle).stages.IF = next ?? null
    if (i < last && snapshots[i].jumps) {
      at(leaves).drops = true
      at(leaves + 1).stages.IF = snapshots[i + 1].inst
    }

    const uses = early ? leaves : leaves + 1
    for (const { reg, writer } of sources) {
      const age = uses - decoded[writer]
      if (forwarding && age === 2) at(uses).forwards.push({ reg, from: 'MEM', to: early ? 'ID' : 'EX' })
      else if (forwarding && age === 3 && !early) at(uses).forwards.push({ reg, from: 'WB', to: 'EX' })
    }
  }
  at(1).stages.IF = snapshots[1].inst

  // Between the first and the last instruction, a stage with none has a bubble.
  for (const [index, stage] of (['ID', 'EX', 'MEM', 'WB'] as const).entries()) {
    for (let cycle = decoded[1] + index; cycle < decoded[last] + index; cycle++) at(cycle).stages[stage] ??= 'bubble'
  }

  const holds = (cycle: RvCycle, stage: RvStage) => cycle.stages[stage] && cycle.stages[stage] !== 'bubble'
  let stored = 0
  let written = 0
  let lost = 0
  for (const cycle of cycles) {
    const stores = holds(cycle, 'MEM')
    const writes = holds(cycle, 'WB')
    if (stores) stored++
    if (writes) written++
    if (cycle.waitsFor || cycle.drops) lost++
    cycle.finished = written
    cycle.lost = lost
    cycle.regs = snapshots[written].regs
    cycle.changedReg = writes ? snapshots[written].changedReg : -1
    cycle.memory = snapshots[stored].memory.map((word) => ({ ...word, changed: word.changed && !!stores }))
    cycle.stdout = snapshots[written].stdout
  }
  return cycles
}
