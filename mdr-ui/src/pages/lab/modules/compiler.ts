/**
 * Compilers
 * - Regex to Thompson NFA, subset DFA and smallest DFA, and the match by character
 * - Tokens, syntax tree, and the steps of a shift-reduce parser
 * - JavaScript to a syntax tree and to bytecode, which runs step by step
 */

import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { mountCodeEditor } from '@shared/code-editor'
import { button, choice, examples, facts, field, form, gap, heading, L, note, panel, picture, split, status, table, type Picture } from '../ui'
import './compiler.css'

type CompSub = 'regex' | 'parser' | 'v8'

// ── 1. Regex -> Thompson NFA -> Subset DFA -> Smallest DFA ─────────────────

interface AutoEdge {
  from: number
  to: number
  sym: string // 'ε' for epsilon
}

interface Automaton {
  states: number[]
  start: number
  accepts: Set<number>
  edges: AutoEdge[]
  /** The states of the automaton before that each state stands for. */
  members?: number[][]
}

function addConcatOps(regex: string): string {
  const isLit = (c: string) => !['|', '*', '+', '?', '(', ')', '.'].includes(c)
  let out = ''
  for (let i = 0; i < regex.length; i++) {
    const a = regex[i]
    out += a
    if (i + 1 < regex.length) {
      const b = regex[i + 1]
      const leftCanEnd = isLit(a) || a === ')' || a === '*' || a === '+' || a === '?'
      const rightCanStart = isLit(b) || b === '('
      if (leftCanEnd && rightCanStart) out += '.'
    }
  }
  return out
}

function regexToPostfix(regex: string): string {
  const prec: Record<string, number> = { '|': 1, '.': 2, '?': 3, '*': 3, '+': 3 }
  const withConcat = addConcatOps(regex.replace(/\s+/g, ''))
  let out = ''
  const stack: string[] = []
  for (const ch of withConcat) {
    if (ch === '(') {
      stack.push(ch)
    } else if (ch === ')') {
      while (stack.length && stack[stack.length - 1] !== '(') out += stack.pop()
      stack.pop()
    } else if (ch in prec) {
      while (
        stack.length &&
        stack[stack.length - 1] !== '(' &&
        (prec[stack[stack.length - 1]] ?? 0) >= prec[ch]
      ) {
        out += stack.pop()
      }
      stack.push(ch)
    } else {
      out += ch
    }
  }
  while (stack.length) {
    const top = stack.pop()!
    if (top !== '(') out += top
  }
  return out
}

/** What is wrong with a regex, or null. */
function regexProblem(regex: string): string | null {
  const source = regex.replace(/\s+/g, '')
  if (!source) return L('先写一个正则，例如 (a|b)*abb。', 'Write a regex first, such as (a|b)*abb.')
  const other = /[.[\]{}\\^$ε]/.exec(source)
  if (other) return L(`这里不能用 ${other[0]}：只有普通字符、括号和 | * + ?。`, `${other[0]} does not work here: only plain characters, brackets and | * + ?.`)
  let open = 0
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (ch === '(') open++
    if (ch === ')' && --open < 0) return L('多了一个 )。', 'There is one ) too many.')
    if (')*+?|'.includes(ch) && (i === 0 || '(|'.includes(source[i - 1]))) {
      return L(`第 ${i + 1} 个字符 ${ch} 前面缺少内容。`, `Something is missing before the ${ch} at character ${i + 1}.`)
    }
  }
  if (open) return L('少了一个 )。', 'A ) is missing.')
  if (source.endsWith('|')) return L('最后的 | 后面缺少内容。', 'Something is missing after the last |.')
  return null
}

/**
 * The column of each state in the picture: how many steps it is away from the
 * start, or with `longest` the longest way there that does not go back.
 */
function columnsOf(auto: Automaton, longest: boolean): Map<number, number> {
  const next = new Map<number, number[]>(auto.states.map((s) => [s, []]))
  for (const e of auto.edges) if (e.from !== e.to) next.get(e.from)!.push(e.to)
  const column = new Map([[auto.start, 0]])
  if (!longest) {
    const queue = [auto.start]
    for (const s of queue) {
      for (const t of next.get(s)!) {
        if (column.has(t)) continue
        column.set(t, column.get(s)! + 1)
        queue.push(t)
      }
    }
    return column
  }
  const done: number[] = []
  const open = new Set<number>()
  const seen = new Set<number>()
  const forward = new Map<number, number[]>()
  const visit = (s: number) => {
    seen.add(s)
    open.add(s)
    forward.set(s, next.get(s)!.filter((t) => !open.has(t)))
    for (const t of forward.get(s)!) if (!seen.has(t)) visit(t)
    open.delete(s)
    done.push(s)
  }
  visit(auto.start)
  for (const s of done.reverse()) {
    for (const t of forward.get(s)!) column.set(t, Math.max(column.get(t) ?? 0, column.get(s)! + 1))
  }
  return column
}

function buildThompsonNfa(regex: string): Automaton {
  const postfix = regexToPostfix(regex)
  let nextId = 0
  const edges: AutoEdge[] = []
  const stack: { s: number; e: number }[] = []

  const mkState = () => nextId++

  for (const ch of postfix) {
    if (ch === '.') {
      const b = stack.pop()
      const a = stack.pop()
      if (!a || !b) continue
      edges.push({ from: a.e, to: b.s, sym: 'ε' })
      stack.push({ s: a.s, e: b.e })
    } else if (ch === '|') {
      const b = stack.pop()
      const a = stack.pop()
      if (!a || !b) continue
      const s = mkState()
      const e = mkState()
      edges.push({ from: s, to: a.s, sym: 'ε' }, { from: s, to: b.s, sym: 'ε' })
      edges.push({ from: a.e, to: e, sym: 'ε' }, { from: b.e, to: e, sym: 'ε' })
      stack.push({ s, e })
    } else if (ch === '*') {
      const a = stack.pop()
      if (!a) continue
      const s = mkState()
      const e = mkState()
      edges.push({ from: s, to: a.s, sym: 'ε' }, { from: s, to: e, sym: 'ε' })
      edges.push({ from: a.e, to: a.s, sym: 'ε' }, { from: a.e, to: e, sym: 'ε' })
      stack.push({ s, e })
    } else if (ch === '+') {
      const a = stack.pop()
      if (!a) continue
      const s = mkState()
      const e = mkState()
      edges.push({ from: s, to: a.s, sym: 'ε' })
      edges.push({ from: a.e, to: a.s, sym: 'ε' }, { from: a.e, to: e, sym: 'ε' })
      stack.push({ s, e })
    } else if (ch === '?') {
      const a = stack.pop()
      if (!a) continue
      const s = mkState()
      const e = mkState()
      edges.push({ from: s, to: a.s, sym: 'ε' }, { from: s, to: e, sym: 'ε' })
      edges.push({ from: a.e, to: e, sym: 'ε' })
      stack.push({ s, e })
    } else {
      const s = mkState()
      const e = mkState()
      edges.push({ from: s, to: e, sym: ch })
      stack.push({ s, e })
    }
  }

  const frag = stack.pop() ?? { s: 0, e: 0 }
  const states = Array.from({ length: Math.max(1, nextId) }, (_, i) => i)
  const nfa: Automaton = { states, start: frag.s, accepts: new Set([frag.e]), edges }

  // Numbered from the start to the end, as in textbooks, and not in the order of the operators.
  const columns = columnsOf(nfa, true)
  const order = [...states].sort((a, b) => columns.get(a)! - columns.get(b)! || a - b)
  const number = new Map(order.map((state, i) => [state, i]))
  return {
    states,
    start: number.get(frag.s)!,
    accepts: new Set([number.get(frag.e)!]),
    edges: edges.map((e) => ({ from: number.get(e.from)!, to: number.get(e.to)!, sym: e.sym })),
  }
}

function epsClosure(nfa: Automaton, seeds: Iterable<number>): Set<number> {
  const res = new Set<number>(seeds)
  const stack = Array.from(res)
  while (stack.length) {
    const u = stack.pop()!
    for (const e of nfa.edges) {
      if (e.from === u && e.sym === 'ε' && !res.has(e.to)) {
        res.add(e.to)
        stack.push(e.to)
      }
    }
  }
  return res
}

const MAX_DFA_STATES = 1000

/** The DFA of an NFA, or null if it has more than `MAX_DFA_STATES`. */
function nfaToDfa(nfa: Automaton): { dfa: Automaton; alphabet: string[] } | null {
  const alphabet = Array.from(new Set(nfa.edges.filter((e) => e.sym !== 'ε').map((e) => e.sym))).sort()
  const keyOf = (s: Set<number>) => Array.from(s).sort((a, b) => a - b).join(',')

  const startSet = epsClosure(nfa, [nfa.start])
  const idByKey = new Map<string, number>([[keyOf(startSet), 0]])
  const setsById: Set<number>[] = [startSet]
  const dfaEdges: AutoEdge[] = []
  const queue = [0]

  while (queue.length) {
    if (setsById.length > MAX_DFA_STATES) return null
    const uId = queue.shift()!
    const uSet = setsById[uId]
    for (const sym of alphabet) {
      const moved = new Set<number>()
      for (const s of uSet) {
        for (const e of nfa.edges) {
          if (e.from === s && e.sym === sym) moved.add(e.to)
        }
      }
      if (moved.size === 0) continue
      const closed = epsClosure(nfa, moved)
      const k = keyOf(closed)
      let vId = idByKey.get(k)
      if (vId === undefined) {
        vId = setsById.length
        idByKey.set(k, vId)
        setsById.push(closed)
        queue.push(vId)
      }
      dfaEdges.push({ from: uId, to: vId, sym })
    }
  }

  const accepts = new Set<number>()
  setsById.forEach((set, id) => {
    for (const a of nfa.accepts) {
      if (set.has(a)) accepts.add(id)
    }
  })

  return {
    dfa: {
      states: setsById.map((_, i) => i),
      start: 0,
      accepts,
      edges: dfaEdges,
      members: setsById.map((set) => Array.from(set).sort((a, b) => a - b)),
    },
    alphabet,
  }
}

function minimizeDfa(dfa: Automaton, alphabet: string[]): Automaton {
  // Moore: states that differ are taken apart until nothing changes.
  const trans = new Map<string, number>()
  for (const e of dfa.edges) trans.set(`${e.from}:${e.sym}`, e.to)

  const acc = dfa.states.filter((s) => dfa.accepts.has(s))
  const nonAcc = dfa.states.filter((s) => !dfa.accepts.has(s))
  let partitions: number[][] = []
  if (nonAcc.length) partitions.push(nonAcc)
  if (acc.length) partitions.push(acc)
  if (partitions.length === 0) return dfa

  let changed = true
  while (changed) {
    changed = false
    const groupOf = new Map<number, number>()
    partitions.forEach((p, idx) => p.forEach((s) => groupOf.set(s, idx)))
    const nextParts: number[][] = []
    for (const part of partitions) {
      const buckets = new Map<string, number[]>()
      for (const s of part) {
        const sig = alphabet.map((a) => {
          const t = trans.get(`${s}:${a}`)
          return t === undefined ? -1 : groupOf.get(t)!
        }).join(',')
        if (!buckets.has(sig)) buckets.set(sig, [])
        buckets.get(sig)!.push(s)
      }
      if (buckets.size > 1) changed = true
      for (const b of buckets.values()) nextParts.push(b)
    }
    partitions = nextParts
  }

  // The states of the DFA are numbered from the start on, and so are these.
  for (const part of partitions) part.sort((a, b) => a - b)
  partitions.sort((a, b) => a[0] - b[0])

  const groupOf = new Map<number, number>()
  partitions.forEach((p, idx) => p.forEach((s) => groupOf.set(s, idx)))

  const edges: AutoEdge[] = []
  const seenEdge = new Set<string>()
  for (const e of dfa.edges) {
    const f = groupOf.get(e.from)!
    const t = groupOf.get(e.to)!
    const k = `${f}->${t}:${e.sym}`
    if (!seenEdge.has(k)) {
      seenEdge.add(k)
      edges.push({ from: f, to: t, sym: e.sym })
    }
  }
  const accepts = new Set<number>()
  partitions.forEach((p, idx) => {
    if (p.some((s) => dfa.accepts.has(s))) accepts.add(idx)
  })

  return {
    states: partitions.map((_, i) => i),
    start: 0,
    accepts,
    edges,
    members: partitions,
  }
}

interface MatchStep {
  states: Set<number>
  /** The transitions that were just taken, as `edgeKey`. */
  taken: Set<string>
  pos: number
  note: string
}

const edgeKey = (from: number, to: number) => `${from}>${to}`
const stateNames = (states: Iterable<number>) => Array.from(states).sort((a, b) => a - b).map((s) => `q${s}`).join(L('、', ', '))

function traceAutomaton(auto: Automaton, input: string): MatchStep[] {
  const arrive = (seeds: Set<number>, taken: Set<string>) => {
    const states = epsClosure(auto, seeds)
    for (const e of auto.edges) if (e.sym === 'ε' && states.has(e.from)) taken.add(edgeKey(e.from, e.to))
    return { states, taken }
  }
  const first = arrive(new Set([auto.start]), new Set())
  const steps: MatchStep[] = [{ ...first, pos: 0, note: L(`开始，在 ${stateNames(first.states)}`, `Start, at ${stateNames(first.states)}`) }]
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = new Set<number>()
    const taken = new Set<string>()
    for (const e of auto.edges) {
      if (e.sym !== ch || !steps[i].states.has(e.from)) continue
      next.add(e.to)
      taken.add(edgeKey(e.from, e.to))
    }
    const now = arrive(next, taken)
    steps.push({
      ...now,
      pos: i + 1,
      note: now.states.size
        ? L(`读入 ${ch}，到 ${stateNames(now.states)}`, `Read ${ch}, now at ${stateNames(now.states)}`)
        : L(`读入 ${ch}，没有路可走`, `Read ${ch}, no way to go`),
    })
  }
  return steps
}

// ── 2. Expression Lexer, AST, Shift-Reduce Parser & Ignition Compiler ───────

interface Tok {
  kind: 'NUM' | 'ID' | 'OP' | 'LPAREN' | 'RPAREN' | 'EQ' | 'SEMI' | 'LET' | 'BAD'
  val: string
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (/[0-9]/.test(c)) {
      const n = /^\d+(\.\d+)?/.exec(src.slice(i))![0]
      i += n.length
      toks.push({ kind: 'NUM', val: n })
      continue
    }
    if (/[a-zA-Z_]/.test(c)) {
      let id = ''
      while (i < src.length && /[a-zA-Z0-9_]/.test(src[i])) id += src[i++]
      toks.push({ kind: id === 'let' || id === 'const' || id === 'var' ? 'LET' : 'ID', val: id })
      continue
    }
    if ('+-*/'.includes(c)) toks.push({ kind: 'OP', val: c })
    else if (c === '(') toks.push({ kind: 'LPAREN', val: c })
    else if (c === ')') toks.push({ kind: 'RPAREN', val: c })
    else if (c === '=') toks.push({ kind: 'EQ', val: c })
    else if (c === ';') toks.push({ kind: 'SEMI', val: c })
    else toks.push({ kind: 'BAD', val: c })
    i++
  }
  return toks
}

interface AstNode {
  label: string
  children: AstNode[]
  /** The step that makes it: of the parser, or of the bytecode for its value. */
  made?: number
}

interface SrStep {
  stack: string
  input: string
  action: string
  /** How many tokens are shifted. */
  read: number
}

/**
 * Parses by shift and reduce with E → E+T | T, T → T*F | F, F → (E) | id.
 * `roots` are the trees on the stack at the end: one, if there is no error.
 */
function buildShiftReduceTrace(toks: Tok[]): { steps: SrStep[]; roots: AstNode[]; error: string | null } {
  const inp = [...toks.map((t) => (t.kind === 'NUM' || t.kind === 'ID' ? 'id' : t.kind === 'BAD' ? `'${t.val}'` : t.val)), '$']
  const stack: { symbol: string; node?: AstNode }[] = []
  const steps: SrStep[] = []
  let idx = 0
  const push = (action: string) => steps.push({ stack: ['$', ...stack.map((item) => item.symbol)].join(' '), input: inp.slice(idx).join(' '), action, read: idx })
  const reduce = (size: number, symbol: string, node: AstNode | undefined, rule: string) => {
    if (node && node.made === undefined) node.made = steps.length
    stack.splice(stack.length - size, size, { symbol, node })
    push(L(`归约 ${symbol} → ${rule}`, `Reduce ${symbol} → ${rule}`))
  }
  push(L('开始', 'Start'))

  for (;;) {
    const la = inp[idx]
    const [s3, s2, s1] = [3, 2, 1].map((n) => stack[stack.length - n])
    const open = stack.filter((item) => item.symbol === '(').length > (s1?.symbol === ')' ? 1 : 0)

    // An operand is followed by an operator or by the end, and all else by an operand.
    const operand = s1 && 'id F T E )'.split(' ').includes(s1.symbol)
    const fits = operand ? '+-*/'.includes(la) || la === (open ? ')' : '$') : la === 'id' || la === '('
    if (!fits) {
      const wanted = !operand ? L('数、名字或 (', 'a number, a name or (') : open ? L('运算符或 )', 'an operator or )') : L('运算符或结尾', 'an operator or the end')
      const found = la === '$' ? L('表达式没有写完', 'The expression is not complete') : L(`第 ${idx + 1} 个记号 ${toks[idx].val} 不该在这里`, `Token ${idx + 1}, ${toks[idx].val}, does not belong here`)
      push(L('出错', 'Error'))
      return { steps, roots: stack.flatMap((item) => item.node ?? []), error: L(`${found}：应该是${wanted}。`, `${found}: ${wanted} should follow.`) }
    }

    if (s1?.symbol === 'id') {
      reduce(1, 'F', { label: toks[idx - 1].val, children: [] }, 'id')
    } else if (s3?.symbol === '(' && s1.symbol === ')') {
      reduce(3, 'F', s2.node, '( E )')
    } else if (s3?.symbol === 'T' && s1.symbol === 'F') {
      reduce(3, 'T', { label: s2.symbol, children: [s3.node!, s1.node!] }, `T ${s2.symbol} F`)
    } else if (s1?.symbol === 'F') {
      reduce(1, 'T', s1.node, 'F')
    } else if (s1?.symbol === 'T' && la !== '*' && la !== '/') {
      if (s3?.symbol === 'E') reduce(3, 'E', { label: s2.symbol, children: [s3.node!, s1.node!] }, `E ${s2.symbol} T`)
      else reduce(1, 'E', s1.node, 'T')
    } else if (la === '$') {
      push(L('接受', 'Accept'))
      return { steps, roots: [s1.node!], error: null }
    } else {
      stack.push({ symbol: la })
      idx++
      push(L(`移进 ${toks[idx - 1].val}`, `Shift ${toks[idx - 1].val}`))
    }
  }
}

// ── 3. Bytecode in the Style of V8's Ignition ───────────────────────────────

interface IgInst {
  op: 'LdaSmi' | 'LdaConstant' | 'Star' | 'Ldar' | 'Add' | 'Sub' | 'Mul' | 'Div' | 'Return'
  /** The register it works with. */
  reg?: number
  value?: number
  comment: string
}

/** Each instruction of this model has two bytes: what to do, and with what. */
const INST_BYTES = 2

const instText = ({ op, reg, value }: IgInst) => `${op} ${reg !== undefined ? `r${reg}` : value ?? ''}`.trim()

interface IgStep {
  pc: number
  acc: number | null
  /** What is in each register, or null before the first write. */
  regs: (number | null)[]
}

interface Compiled {
  root: AstNode
  code: IgInst[]
  steps: IgStep[]
  /** The variable in each register, or null for a value in between. */
  names: (string | null)[]
}

/** Compiles and runs `let` statements and expressions. Returns what is wrong as a text. */
function compileToIgnition(src: string): Compiled | string {
  const stmts = src
    .replace(/\/\/.*$/gm, '')
    // A new line ends a statement, unless an operator or a bracket is at the break.
    .replace(/(?<![+\-*/(=;\s])\s*\n\s*(?![+\-*/)=;\s]|$)/g, ';')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!stmts.length) return L('先写一段代码，例如 let a = 1 + 2。', 'Write some code first, such as let a = 1 + 2.')

  const code: IgInst[] = []
  const names: Compiled['names'] = []
  const registerOf = new Map<string, number>()
  const root: AstNode = { label: L('程序', 'Program'), children: [] }

  /** Adds the instructions for a value, which end with it in the accumulator, or returns a name that is not declared. */
  const emitExpr = (node: AstNode): string | null => {
    if (!node.children.length) {
      if (/^\d/.test(node.label)) {
        const value = Number(node.label)
        // A Smi is a small integer; other numbers come from a table of constants.
        const op = Number.isInteger(value) && value < 2 ** 31 ? 'LdaSmi' : 'LdaConstant'
        code.push({ op, value, comment: L(`把 ${value} 放进 acc`, `Put ${value} into acc`) })
      } else {
        const reg = registerOf.get(node.label)
        if (reg === undefined) return node.label
        code.push({ op: 'Ldar', reg, comment: L(`把 r${reg}（${node.label}）放进 acc`, `Put r${reg} (${node.label}) into acc`) })
      }
      node.made = code.length
      return null
    }
    const [lhs, rhs] = node.children
    const missing = emitExpr(lhs)
    if (missing) return missing
    const reg = names.push(null) - 1
    code.push({ op: 'Star', reg, comment: L(`把 acc 暂存到 r${reg}`, `Keep acc in r${reg}`) })
    const missingRight = emitExpr(rhs)
    if (missingRight) return missingRight
    const op = ({ '+': 'Add', '-': 'Sub', '*': 'Mul', '/': 'Div' } as const)[node.label as '+' | '-' | '*' | '/']
    code.push({ op, reg, comment: `acc = r${reg} ${node.label} acc` })
    node.made = code.length
    return null
  }

  for (const [i, stmt] of stmts.entries()) {
    const wrong = (text: string) => L(`第 ${i + 1} 句 ${stmt}：${text}`, `Statement ${i + 1}, ${stmt}: ${text}`)
    const toks = tokenize(stmt)
    const isLet = toks[0].kind === 'LET' && toks[1]?.kind === 'ID' && toks[2]?.kind === 'EQ'
    const name = isLet ? toks[1].val : null
    const { roots, error } = buildShiftReduceTrace(isLet ? toks.slice(3) : toks)
    if (error) return wrong(error)
    if (name && registerOf.has(name) && toks[0].val !== 'var') return wrong(L(`${name} 已经声明过了。`, `${name} is already declared.`))
    const missing = emitExpr(roots[0])
    if (missing) return wrong(L(`${missing} 还没有声明。`, `${missing} is not declared.`))
    if (!name) {
      root.children.push(roots[0])
      continue
    }
    const reg = registerOf.get(name) ?? names.push(name) - 1
    registerOf.set(name, reg)
    code.push({ op: 'Star', reg, comment: L(`把 acc 存到 r${reg}（${name}）`, `Save acc to r${reg} (${name})`) })
    root.children.push({ label: `${toks[0].val} ${name}`, children: roots, made: code.length })
  }
  code.push({ op: 'Return', comment: L('返回 acc', 'Return acc') })
  root.made = code.length

  const regs: IgStep['regs'] = names.map(() => null)
  let acc: number | null = null
  const steps: IgStep[] = [{ pc: -1, acc, regs: [...regs] }]
  for (const [pc, { op, reg = 0, value }] of code.entries()) {
    const left = regs[reg]!
    if (op === 'LdaSmi' || op === 'LdaConstant') acc = value!
    else if (op === 'Star') regs[reg] = acc
    else if (op === 'Ldar') acc = left
    else if (op === 'Add') acc = left + acc!
    else if (op === 'Sub') acc = left - acc!
    else if (op === 'Mul') acc = left * acc!
    else if (op === 'Div') acc = left / acc!
    steps.push({ pc, acc, regs: [...regs] })
  }
  return { root, code, steps, names }
}

// ── Pictures of Automata and Trees ──────────────────────────────────────────────

interface Point {
  x: number
  y: number
}

interface Route {
  from: number
  to: number
  syms: string[]
  /** Where it passes the columns between its two states. */
  via: Point[]
}

/** Places in units: `x` is the column, `y` the place within it. */
interface GraphLayout {
  at: Map<number, Point>
  routes: Route[]
  columns: number
  span: number
}

/**
 * States in columns from the start to the end. A transition that passes a
 * column gets a place of its own there, so that it does not run through states.
 */
function layoutAutomaton(auto: Automaton, longest: boolean): GraphLayout {
  interface Item {
    x: number
    y: number
    isState: boolean
    near: Item[]
  }
  const columns = columnsOf(auto, longest)
  const layers: Item[][] = Array.from({ length: Math.max(...columns.values()) + 1 }, () => [])
  const add = (x: number, isState: boolean): Item => {
    const item = { x, y: 0, isState, near: [] }
    layers[x].push(item)
    return item
  }
  const items = new Map(auto.states.map((s) => [s, add(columns.get(s)!, true)]))

  const grouped = new Map<string, { from: number; to: number; syms: string[] }>()
  for (const { from, to, sym } of auto.edges) {
    const key = edgeKey(from, to)
    if (!grouped.has(key)) grouped.set(key, { from, to, syms: [] })
    const { syms } = grouped.get(key)!
    if (!syms.includes(sym)) syms.push(sym)
  }
  const links = [...grouped.values()].map((edge) => {
    const a = items.get(edge.from)!
    const b = items.get(edge.to)!
    const step = Math.sign(b.x - a.x)
    const via: Item[] = []
    if (step) for (let x = a.x + step; x !== b.x; x += step) via.push(add(x, false))
    const line = [a, ...via, b]
    if (step) {
      for (let i = 1; i < line.length; i++) {
        line[i].near.push(line[i - 1])
        line[i - 1].near.push(line[i])
      }
    }
    return { ...edge, via }
  })

  const mean = (values: number[], fallback: number) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : fallback)
  const crossings = () => {
    let count = 0
    for (const layer of layers) {
      const ends = layer.flatMap((item) => item.near.filter((n) => n.x === item.x + 1).map((n) => [item.y, n.y]))
      for (let i = 0; i < ends.length; i++) {
        for (let j = 0; j < i; j++) if ((ends[i][0] - ends[j][0]) * (ends[i][1] - ends[j][1]) < 0) count++
      }
    }
    return count
  }
  const number = (layer: Item[]) => layer.forEach((item, i) => (item.y = i))
  layers.forEach(number)
  let best = layers.map((layer) => [...layer])
  let fewest = crossings()
  for (let round = 0; round < 24 && fewest; round++) {
    const down = round % 2 === 0
    for (const layer of down ? layers : [...layers].reverse()) {
      const wish = new Map(layer.map((item) => [item, mean(item.near.filter((n) => (n.x < item.x) === down).map((n) => n.y), item.y)]))
      layer.sort((a, b) => wish.get(a)! - wish.get(b)!)
      number(layer)
    }
    const now = crossings()
    if (now < fewest) {
      fewest = now
      best = layers.map((layer) => [...layer])
    }
  }

  // Each one goes to the middle of its neighbours, and keeps its distance to the ones beside it.
  const apart = (a: Item, b: Item) => (a.isState && b.isState ? 1 : a.isState || b.isState ? 0.75 : 0.5)
  for (const layer of best) layer.forEach((item, i) => (item.y = i - (layer.length - 1) / 2))
  for (let round = 0; round < 60; round++) {
    for (const layer of best) {
      // A little less than the mean: long rows of single states would drift to one side.
      const wish = layer.map((item) => mean(item.near.map((n) => n.y), item.y) * 0.94)
      const low = [...wish]
      const high = [...wish]
      for (let i = 1; i < layer.length; i++) low[i] = Math.max(low[i], low[i - 1] + apart(layer[i - 1], layer[i]))
      for (let i = layer.length - 2; i >= 0; i--) high[i] = Math.min(high[i], high[i + 1] - apart(layer[i], layer[i + 1]))
      layer.forEach((item, i) => (item.y = (low[i] + high[i]) / 2))
    }
  }
  const all = best.flat()
  const top = Math.min(...all.map((item) => item.y))
  for (const item of all) item.y -= top
  return {
    at: items,
    routes: links.map(({ from, to, syms, via }) => ({ from, to, syms, via })),
    columns: layers.length,
    span: Math.max(...all.map((item) => item.y)),
  }
}

/** The room around the states: for the arrow of the start, for loops, and for labels. */
const GRAPH = { along: 56, across: 58, step: 62, unit: 46 }

/** A narrow window has the columns from top to bottom. */
const isUpright = (width: number) => width < 620

/** The least size at which the picture can still be read. */
function graphSize({ columns, span }: GraphLayout, width: number): [width: number, height: number] {
  const along = 2 * GRAPH.along + (columns - 1) * GRAPH.step
  const across = 2 * GRAPH.across + span * GRAPH.unit
  return isUpright(width) ? [across, along] : [along, across]
}

function drawAutomaton(
  c: CanvasRenderingContext2D,
  width: number,
  height: number,
  { at, routes, columns, span }: GraphLayout,
  auto: Automaton,
  { states: active, taken }: MatchStep,
  upright: boolean,
  paper: string,
) {
  const pal = getThemePalette()
  c.clearRect(0, 0, width, height)
  const [long, wide] = upright ? [height, width] : [width, height]
  const step = Math.min(190, (long - 2 * GRAPH.along) / Math.max(1, columns - 1))
  const unit = Math.min(130, (wide - 2 * GRAPH.across) / Math.max(1, span))
  const r = Math.max(16, Math.min(23, step * 0.26, unit * 0.36))
  const place = ({ x, y }: Point): Point => {
    const a = (long - step * (columns - 1)) / 2 + x * step
    const b = (wide - unit * span) / 2 + y * unit
    return upright ? { x: b, y: a } : { x: a, y: b }
  }
  const spots = auto.states.map((s) => ({ s, ...place(at.get(s)!) }))

  /** A smooth line through points, as many short pieces. */
  const smooth = (points: Point[]): Point[] => {
    const line: Point[] = []
    for (let i = 0; i + 1 < points.length; i++) {
      const [p1, p2] = [points[i], points[i + 1]]
      const p0 = points[i - 1] ?? p1
      const p3 = points[i + 2] ?? p2
      const pieces = Math.max(6, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / 3))
      for (let k = 0; k < pieces; k++) {
        const t = k / pieces
        const on = (a: number, b: number, d: number, e: number) =>
          0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t)
        line.push({ x: on(p0.x, p1.x, p2.x, p3.x), y: on(p0.y, p1.y, p2.y, p3.y) })
      }
    }
    line.push(points[points.length - 1])
    return line
  }
  const arrow = (line: Point[]) => {
    const tip = line[line.length - 1]
    const back = line[Math.max(0, line.length - 4)]
    const angle = Math.atan2(tip.y - back.y, tip.x - back.x)
    c.beginPath()
    line.slice(0, -2).forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)))
    c.stroke()
    c.beginPath()
    c.moveTo(tip.x, tip.y)
    c.lineTo(tip.x - 9 * Math.cos(angle - 0.42), tip.y - 9 * Math.sin(angle - 0.42))
    c.lineTo(tip.x - 9 * Math.cos(angle + 0.42), tip.y - 9 * Math.sin(angle + 0.42))
    c.closePath()
    c.fill()
  }

  interface Drawn {
    line: Point[]
    label: string
    active: boolean
  }
  const drawn: Drawn[] = []
  const pairs = new Set(routes.map((route) => edgeKey(route.from, route.to)))
  for (const { from, to, syms, via } of routes) {
    if (from === to) continue
    const a = place(at.get(from)!)
    const b = place(at.get(to)!)
    const points = [a, ...via.map(place), b]
    if (!via.length) {
      // Side by side in one column, or there and back: a bow, so that the two do not cover each other.
      const bow = at.get(from)!.x === at.get(to)!.x ? 0.3 : pairs.has(edgeKey(to, from)) ? 0.16 : 0
      if (bow) points.splice(1, 0, { x: (a.x + b.x) / 2 + (b.y - a.y) * bow, y: (a.y + b.y) / 2 - (b.x - a.x) * bow })
    }
    const line = smooth(points).filter((p) => Math.hypot(p.x - a.x, p.y - a.y) > r && Math.hypot(p.x - b.x, p.y - b.y) > r + 1)
    drawn.push({ line, label: syms.join(', '), active: taken.has(edgeKey(from, to)) })
  }

  const start = place(at.get(auto.start)!)
  const entry = smooth(upright ? [{ x: start.x, y: start.y - r - 24 }, { x: start.x, y: start.y - r - 1 }] : [{ x: start.x - r - 24, y: start.y }, { x: start.x - r - 1, y: start.y }])

  // A loop goes to the side of its state that has most room.
  const loops: { apex: Point; index: number }[] = []
  for (const { from, to, syms } of routes) {
    if (from !== to) continue
    const { x, y } = place(at.get(from)!)
    const others = [...drawn.flatMap((d) => d.line), ...entry, ...spots.filter((p) => p.s !== from)]
    const reach = r * 2.1
    const cost = (angle: number) => {
      const middle = { x: x + Math.cos(angle) * (reach + 4), y: y + Math.sin(angle) * (reach + 4) }
      const outside = middle.x < 26 || middle.y < 26 || middle.x > width - 26 || middle.y > height - 26
      return (outside ? 500 : 0) + others.filter((p) => Math.hypot(p.x - middle.x, p.y - middle.y) < r + 8).length
    }
    const quarter = Math.PI / 4
    const angles = (upright ? [0, 4, 1, 7, 3, 5, 2, 6] : [6, 2, 5, 7, 1, 3, 0, 4]).map((n) => n * quarter)
    const angle = angles.reduce((a, b) => (cost(b) < cost(a) ? b : a))
    const spot = (turn: number, far: number) => ({ x: x + Math.cos(angle + turn) * far, y: y + Math.sin(angle + turn) * far })
    const [p, q, s, t] = [spot(-0.55, r), spot(-0.5, r * 3.1), spot(0.5, r * 3.1), spot(0.55, r + 1)]
    const line = Array.from({ length: 31 }, (_, i) => {
      const k = i / 30
      const on = (a: number, b: number, d: number, e: number) => (1 - k) ** 3 * a + 3 * (1 - k) ** 2 * k * b + 3 * (1 - k) * k * k * d + k ** 3 * e
      return { x: on(p.x, q.x, s.x, t.x), y: on(p.y, q.y, s.y, t.y) }
    })
    loops.push({ apex: line[15], index: drawn.length })
    drawn.push({ line, label: syms.join(', '), active: taken.has(edgeKey(from, to)) })
  }

  c.lineJoin = 'round'
  for (const { line, active: on } of [...drawn].sort((a, b) => Number(a.active) - Number(b.active))) {
    if (line.length < 5) continue
    c.strokeStyle = c.fillStyle = on ? pal.primary : pal.outline
    c.lineWidth = on ? 2.2 : 1.3
    arrow(line)
  }
  c.strokeStyle = c.fillStyle = pal.success
  c.lineWidth = 2.4
  arrow(entry)

  for (const { s, x, y } of spots) {
    const isActive = active.has(s)
    const accepts = auto.accepts.has(s)
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fillStyle = isActive ? pal.primary : pal.surfaceContainer
    c.fill()
    c.strokeStyle = isActive ? pal.primary : accepts ? pal.success : pal.outline
    c.lineWidth = accepts ? 2 : 1.4
    c.stroke()
    if (accepts) {
      c.beginPath()
      c.arc(x, y, r - 3.5, 0, Math.PI * 2)
      c.strokeStyle = isActive ? pal.onPrimary : pal.success
      c.lineWidth = 1.4
      c.stroke()
    }
    c.fillStyle = isActive ? pal.onPrimary : pal.onSurface
    c.font = resolveCanvasFont('mono', 12, 700)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(`q${s}`, x, y + 0.5)
  }

  // A label is beside its own line, where it covers neither states nor lines nor other labels.
  c.font = resolveCanvasFont('mono', 13, 700)
  const lines = [...drawn.flatMap((d) => d.line.filter((_, i) => i % 2 === 0)), ...entry]
  const placed: { x: number; y: number; w: number; h: number }[] = []
  drawn.forEach(({ line, label, active: on }, index) => {
    if (line.length < 5) return
    const w = c.measureText(label).width + 4
    const h = 15
    const loop = loops.find((l) => l.index === index)
    let best = { x: 0, y: 0, cost: Infinity }
    for (const share of loop ? [0.5, 0.4, 0.6] : [0.5, 0.43, 0.57, 0.36, 0.64, 0.29, 0.71, 0.22, 0.78]) {
      const i = Math.max(1, Math.min(line.length - 2, Math.round(share * (line.length - 1))))
      const [before, p, after] = [line[i - 1], line[i], line[i + 1]]
      const length = Math.hypot(after.x - before.x, after.y - before.y) || 1
      const normal = { x: -(after.y - before.y) / length, y: (after.x - before.x) / length }
      const far = (Math.abs(normal.x) * w) / 2 + (Math.abs(normal.y) * h) / 2 + 3
      for (const side of [1, -1]) {
        const x = p.x + normal.x * far * side
        const y = p.y + normal.y * far * side
        const hits = (q: { x: number; y: number }, room: number) => Math.abs(q.x - x) < w / 2 + room && Math.abs(q.y - y) < h / 2 + room
        const cost =
          Math.abs(share - 0.5) * 12 +
          (x < w / 2 + 2 || y < h / 2 + 2 || x > width - w / 2 - 2 || y > height - h / 2 - 2 ? 1000 : 0) +
          1000 * spots.filter((q) => hits(q, r)).length +
          1000 * placed.filter((q) => Math.abs(q.x - x) < (w + q.w) / 2 + 2 && Math.abs(q.y - y) < (h + q.h) / 2).length +
          12 * lines.filter((q) => hits(q, 1)).length
        if (cost < best.cost) best = { x, y, cost }
      }
    }
    placed.push({ x: best.x, y: best.y, w, h })
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.strokeStyle = paper
    c.lineWidth = 4
    c.strokeText(label, best.x, best.y)
    c.fillStyle = on ? pal.primary : pal.onSurface
    c.fillText(label, best.x, best.y)
  })
}

/** A picture that scrolls inside when its panel is smaller than what `size` asks for. */
function roomyPicture(
  label: string,
  minHeight: number,
  size: (width: number) => [width: number, height: number],
  paint: (c: CanvasRenderingContext2D, width: number, height: number, view: { width: number; paper: string }) => void,
): { node: HTMLElement; draw: Picture['draw'] } {
  const node = el('div', { class: 'lab-scroll is-filling lab-compiler-view' })
  const inner = picture(label, minHeight, (c, width, height) => {
    const view = { width: node.clientWidth, paper: getComputedStyle(inner.node).backgroundColor }
    const [w, h] = size(view.width)
    inner.node.style.minWidth = w > view.width ? `${w}px` : ''
    inner.node.style.minHeight = `${Math.max(minHeight, h)}px`
    paint(c, width, height, view)
  })
  node.append(inner.node)
  return { node, draw: inner.draw }
}

/** Where the nodes of a tree go: `x` in pixels from the left, and the level as `y`. */
function layoutTree(roots: AstNode[], tight: boolean): { nodes: { node: AstNode; x: number; y: number; w: number; parent?: Point }[]; width: number; levels: number } {
  const [least, side, apart] = tight ? [26, 5, 6] : [34, 9, 12]
  const own = ({ label }: AstNode) => Math.max(least, [...label].reduce((sum, ch) => sum + (ch > '\u2e80' ? 14 : 9), 2 * side))
  const span = (node: AstNode): number => Math.max(own(node) + apart, node.children.reduce((sum, child) => sum + span(child), 0))
  const nodes: ReturnType<typeof layoutTree>['nodes'] = []
  const add = (node: AstNode, left: number, y: number, parent?: Point) => {
    let from = left + (span(node) - node.children.reduce((sum, child) => sum + span(child), 0)) / 2
    const place = { x: left + span(node) / 2, y }
    nodes.push({ node, ...place, w: own(node), parent })
    for (const child of node.children) {
      add(child, from, y + 1, place)
      from += span(child)
    }
  }
  let width = 0
  for (const root of roots) {
    add(root, width, 0)
    width += span(root)
  }
  return { nodes, width, levels: Math.max(1, ...nodes.map((n) => n.y + 1)) }
}

/** A syntax tree. Nodes that are made after `step` are only outlined. */
function treePicture(label: string, roots: AstNode[], step: () => number = () => Infinity) {
  const layouts = [layoutTree(roots, false), layoutTree(roots, true)]
  const fitting = (width: number) => (layouts[0].width + 24 > width ? layouts[1] : layouts[0])
  const size = (width: number): [number, number] => [fitting(width).width + 24, (layouts[0].levels - 1) * 50 + 64]
  return roomyPicture(label, 260, size, (c, width, height, view) => {
    const { nodes, width: wide, levels } = fitting(view.width)
    const pal = getThemePalette()
    c.clearRect(0, 0, width, height)
    const spread = Math.max(1, Math.min(1.7, (width - 24) / wide))
    const drop = Math.min(84, (height - 64) / Math.max(1, levels - 1))
    const place = ({ x, y }: Point) => ({ x: width / 2 + (x - wide / 2) * spread, y: (height - drop * (levels - 1)) / 2 + y * drop })
    const now = step()
    for (const { node, parent, ...at } of nodes) {
      if (!parent) continue
      const [a, b] = [place(parent), place(at)]
      // The line to a node belongs to its parent, which is made last.
      const maker = nodes.find((n) => n.node.children.includes(node))!.node
      c.setLineDash((maker.made ?? 0) > now ? [3, 4] : [])
      c.strokeStyle = pal.outline
      c.lineWidth = 1.3
      c.beginPath()
      c.moveTo(a.x, a.y)
      c.lineTo(b.x, b.y)
      c.stroke()
    }
    for (const { node, w, ...at } of nodes) {
      const { x, y } = place(at)
      const later = (node.made ?? 0) > now
      const isNew = node.made === now
      c.beginPath()
      c.roundRect(x - w / 2, y - 16, w, 32, 10)
      c.fillStyle = pal.surface
      c.fill()
      if (!later) {
        c.fillStyle = isNew ? pal.primary : node.children.length ? pal.primaryContainer : pal.surfaceHigh
        c.fill()
      }
      c.setLineDash(later ? [3, 4] : [])
      c.strokeStyle = isNew || (node.children.length && !later) ? pal.primary : pal.outline
      c.lineWidth = 1.3
      c.stroke()
      c.fillStyle = later ? pal.onSurfaceVariant : isNew ? pal.onPrimary : node.children.length ? pal.onPrimaryContainer : pal.onSurface
      c.font = resolveCanvasFont('mono', 14, 600)
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(node.label, x, y + 0.5)
    }
    c.setLineDash([])
  })
}

/** What the experiment reads, with the first `read` parts marked. */
function readTape(parts: { text: string; kind?: string }[], read: number): HTMLElement {
  if (!parts.length) return note(L('输入是空的。', 'The input is empty.'))
  return el(
    'ol',
    { class: 'lab-compiler-tape', 'aria-label': L('读到哪里了', 'What has been read') },
    parts.map(({ text, kind }, i) =>
      el('li', { class: `${i < read ? 'is-read' : ''}${i === read - 1 ? ' is-last' : ''}` }, [text, kind ? el('small', { text: kind }) : null]),
    ),
  )
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const compilerModule: LabModuleDefinition = {
  id: 'compiler',
  titleEn: 'Compilers',
  titleZh: '编译原理',
  aliases: ['compiler', 'regex', 'nfa', 'dfa', 'ast', 'parser', 'lr', 'll', 'v8', 'ignition', 'bytecode'],
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: CompSub = 'regex'
    if (ctx.initialSub === 'parser' || ctx.initialSub === 'v8' || ctx.initialSub === 'regex') {
      activeSub = ctx.initialSub
    }

    let regexStr = ''
    let testStr = ''
    let autoView: 'nfa' | 'dfa' | 'min' = 'dfa'
    let exprStr = ''
    let jsExpr = ''
    const setDefaults = () => {
      regexStr = '(a|b)*abb'
      testStr = 'aabb'
      autoView = 'dfa'
      exprStr = '3 + 4 * (2 + 5)'
      jsExpr = 'let a = 3 + 4 * 2;\nlet b = a * 5 - 1;\nb + 7'
    }
    setDefaults()
    if (ctx.initialInput && /[*+|()]/.test(ctx.initialInput)) regexStr = ctx.initialInput
    if (activeSub === 'parser' && ctx.initialInput) exprStr = ctx.initialInput

    const body = ctx.container
    let cleanups: (() => void)[] = []
    const cleanUp = () => {
      for (const run of cleanups) run()
      cleanups = []
    }

    const render = () => {
      cleanUp()
      ctx.timeline.clear()
      ;({ regex: renderRegex, parser: renderParser, v8: renderV8 })[activeSub]()
    }

    // ── 1. Regex -> NFA -> DFA -> Smallest DFA ────────────────────────────
    const renderRegex = () => {
      const regexInput = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: regexStr, size: 20, spellcheck: 'false' })
      const textInput = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: testStr, size: 14, spellcheck: 'false' })
      const views = el('div', { class: 'lab-compiler-automata' })
      const main = panel()
      const read = () => {
        regexStr = regexInput.value.trim()
        testStr = textInput.value
        build()
      }
      regexInput.addEventListener('change', read)
      textInput.addEventListener('change', read)
      const use = (regex: string, text: string) => () => {
        regexInput.value = regex
        textInput.value = text
        read()
      }

      const fail = (text: string) => {
        ctx.timeline.clear()
        views.replaceChildren()
        main.replaceChildren(status(text, 'bad'))
      }

      const build = () => {
        const problem = regexProblem(regexStr)
        if (problem) return fail(problem)
        const nfa = buildThompsonNfa(regexStr)
        const subsets = nfaToDfa(nfa)
        if (!subsets) return fail(L(`这个正则的 DFA 超过 ${MAX_DFA_STATES} 个状态，换一个短一点的。`, `The DFA of this regex has more than ${MAX_DFA_STATES} states. Try a shorter one.`))
        const automata = { nfa, dfa: subsets.dfa, min: minimizeDfa(subsets.dfa, subsets.alphabet) }
        const named = (name: string, { states }: Automaton) => L(`${name}：${states.length}\u00a0个状态`, `${name}: ${states.length}\u00a0${states.length === 1 ? 'state' : 'states'}`)
        views.replaceChildren(
          choice(L('自动机', 'Automaton'), [
            ['nfa', named('NFA', automata.nfa)],
            ['dfa', named('DFA', automata.dfa)],
            ['min', named(L('最小 DFA', 'Smallest DFA'), automata.min)],
          ], autoView, (view) => {
            autoView = view
            show(automata[view])
          }),
        )
        show(automata[autoView])
      }

      const show = (auto: Automaton) => {
        const trace = traceAutomaton(auto, testStr)
        let step = trace.length - 1
        const tape = el('div')
        const result = el('div')
        const layout = auto.states.length <= 80 ? layoutAutomaton(auto, autoView === 'nfa') : null
        const graph = layout && roomyPicture(
          L('自动机的状态和转移', 'States and transitions of the automaton'),
          300,
          (width) => graphSize(layout, width),
          (c, width, height, view) => drawAutomaton(c, width, height, layout, auto, trace[step], isUpright(view.width), view.paper),
        )
        main.replaceChildren(
          tape,
          graph?.node ?? status(L('状态太多，画不下；下面的结果照样有效。', 'Too many states to draw. The results below still hold.')),
          result,
        )

        const seek = (index: number) => {
          step = Math.max(0, Math.min(index, trace.length - 1))
          const { states, pos, note: label } = trace[step]
          ctx.timeline.update({ current: step, label })
          tape.replaceChildren(readTape([...testStr].map((ch) => ({ text: ch === ' ' ? '␣' : ch })), pos))
          const stuck = states.size === 0
          const accepts = [...states].some((s) => auto.accepts.has(s))
          const members = !stuck && auto.members ? [...states].flatMap((s) => auto.members![s]) : null
          result.replaceChildren(
            facts([
              { name: L('读了', 'Read'), value: L(`${pos} / ${testStr.length} 个字符`, `${pos} of ${testStr.length} characters`) },
              {
                name: L('现在在', 'Now at'),
                value: stuck ? L('没有状态', 'No state') : stateNames(states),
                note: !members ? '' : autoView === 'dfa' ? L(`代表 NFA 的 ${stateNames(members)}`, `Stands for ${stateNames(members)} of the NFA`) : L(`代表 DFA 的 ${stateNames(members)}`, `Stands for ${stateNames(members)} of the DFA`),
              },
              pos < testStr.length && !stuck
                ? { name: L('结果', 'Result'), value: L('还没读完', 'Not done yet') }
                : {
                    name: L('结果', 'Result'),
                    value: accepts ? L('接受', 'Accepted') : L('不接受', 'Rejected'),
                    tone: accepts ? 'good' : 'bad',
                  },
            ]),
          )
          graph?.draw()
        }
        ctx.timeline.bind({ total: trace.length, current: step, onSeek: seek })
        seek(step)
      }

      body.replaceChildren(
        form(
          field(L('正则', 'Regex'), regexInput),
          field(L('输入', 'Input'), textInput),
          examples([
            [L('(a|b)*abb　以 abb 结尾', '(a|b)*abb  ends with abb'), use('(a|b)*abb', 'aabb')],
            [L('(ab)+　ab 重复至少一次', '(ab)+  ab, once or more'), use('(ab)+', 'abab')],
            [L('a?b?c?　每个字母可有可无', 'a?b?c?  each letter is optional'), use('a?b?c?', 'ac')],
            [L('(0|1)*1(0|1)　倒数第二位是 1', '(0|1)*1(0|1)  the last but one is 1'), use('(0|1)*1(0|1)', '0110')],
            [L('(0|1(01*0)*1)*　3 的倍数，二进制', '(0|1(01*0)*1)*  multiples of 3 in binary'), use('(0|1(01*0)*1)*', '1001')],
          ]),
          gap(),
          views,
        ),
        main,
      )
      build()
    }

    // ── 2. Tokens, Tree and Shift-Reduce ──────────────────────────────────
    const renderParser = () => {
      const typed = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: exprStr, spellcheck: 'false' })
      let main: HTMLElement = el('div')
      const use = (next: string) => {
        exprStr = typed.value = next
        build()
      }
      typed.addEventListener('change', () => use(typed.value))

      const build = () => {
        const toks = tokenize(exprStr)
        const { steps, roots, error } = buildShiftReduceTrace(toks)
        let step = steps.length - 1
        const kinds: Partial<Record<Tok['kind'], string>> = {
          NUM: L('数', 'Number'),
          ID: L('名字', 'Name'),
          OP: L('运算符', 'Operator'),
          LPAREN: L('括号', 'Bracket'),
          RPAREN: L('括号', 'Bracket'),
          BAD: L('不认识', 'Unknown'),
        }
        const tape = el('div')
        const movesAt = (active: number) =>
          table(
            [L('步骤', 'Step'), L('栈', 'Stack'), L('剩下的输入', 'Input left'), L('动作', 'Action')],
            steps.map((s, i) => [String(i), s.stack, s.input, s.action]),
            { active, fill: true },
          )
        let moves = movesAt(step)
        const tree = treePicture(L('语法树', 'Syntax tree'), roots, () => step)
        const right = panel(
          heading(L('移进和归约', 'Shift and reduce')),
          moves,
        )
        const next = split(
          panel(
            tape,
            error ? status(error, 'bad') : null,
            tree.node,
          ),
          right,
          'right',
        )
        main.replaceWith(next)
        main = next

        const seek = (index: number) => {
          step = Math.max(0, Math.min(index, steps.length - 1))
          ctx.timeline.update({ current: step, label: steps[step].action })
          tape.replaceChildren(readTape(toks.map((t) => ({ text: t.val, kind: kinds[t.kind] ?? L('语句', 'Statement') })), steps[step].read))
          const next = movesAt(step)
          moves.replaceWith(next)
          moves = next
          tree.draw()
        }
        ctx.timeline.bind({ total: steps.length, current: step, onSeek: seek })
        seek(step)
      }

      const top = form(
        el('label', { class: 'lab-field is-wide' }, [el('span', { class: 'lab-field-name', text: L('表达式', 'Expression') }), typed]),
        examples([
          [L('3 + 4 * (2 + 5)　先乘后加', '3 + 4 * (2 + 5)  times before plus'), () => use('3 + 4 * (2 + 5)')],
          [L('8 - 3 - 2　从左到右', '8 - 3 - 2  from left to right'), () => use('8 - 3 - 2')],
          [L('((a + b)) * c　多余的括号', '((a + b)) * c  brackets that are not needed'), () => use('((a + b)) * c')],
          [L('1 + * 2　有错误', '1 + * 2  has an error'), () => use('1 + * 2')],
          [L('(1 + 2　少一个括号', '(1 + 2  lacks a bracket'), () => use('(1 + 2')],
        ]),
      )
      body.replaceChildren(top, main)
      build()
    }

    // ── 3. Tree, Bytecode and Registers ───────────────────────────────────
    const renderV8 = () => {
      const host = el('div')
      const editor = mountCodeEditor(host, {
        id: 'lab-compiler-editor',
        value: jsExpr,
        language: 'javascript',
        minHeight: '84px',
        maxHeight: '180px',
        onChange: (value) => (jsExpr = value),
        onCtrlEnter: () => build(),
      })
      cleanups.push(() => editor.destroy())
      const use = (code: string) => {
        editor.setValue(code)
        jsExpr = code
        build()
      }
      const picturePanel = panel(host)
      const resultPanel = panel()

      const build = () => {
        const compiled = compileToIgnition(jsExpr)
        if (typeof compiled === 'string') {
          ctx.timeline.clear()
          picturePanel.replaceChildren(host)
          resultPanel.replaceChildren(status(compiled, 'bad'))
          return
        }
        const { root, code, steps, names } = compiled
        let step = steps.length - 1
        const tree = treePicture(L('语法树', 'Syntax tree'), [root], () => step)
        const shown = (value: number | null) => (value === null ? '–' : String(value).replace('-', '−'))
        const codeAt = (pc: number) =>
          table(
            [L('位置', 'Offset'), L('字节码', 'Bytecode'), L('做什么', 'What it does')],
            code.map((inst, i) => [String(i * INST_BYTES), instText(inst), inst.comment]),
            { active: pc, fill: true },
          )
        let bytecode = codeAt(-1)
        const registers = el('div', { class: 'lab-compiler-registers' })
        picturePanel.replaceChildren(host, tree.node)
        resultPanel.replaceChildren(
          registers,
          bytecode,
        )

        const seek = (index: number) => {
          step = Math.max(0, Math.min(index, steps.length - 1))
          const { pc, acc, regs } = steps[step]
          ctx.timeline.update({ current: step, label: pc < 0 ? L('开始', 'Start') : L(`${instText(code[pc])}：acc 是 ${shown(acc)}`, `${instText(code[pc])}: acc is ${shown(acc)}`) })
          registers.replaceChildren(
            facts([
              { name: L('累加器 acc', 'Accumulator acc'), value: shown(acc) },
              ...regs.map((value, i) => ({ name: names[i] ? L(`r${i}，变量 ${names[i]}`, `r${i}, variable ${names[i]}`) : L(`r${i}，暂存`, `r${i}, kept value`), value: shown(value) })),
            ]),
          )
          const next = codeAt(pc)
          bytecode.replaceWith(next)
          bytecode = next
          tree.draw()
        }
        ctx.timeline.bind({ total: steps.length, current: step, onSeek: seek })
        seek(step)
      }

      body.replaceChildren(
        form(
          examples([
            [L('两个变量', 'Two variables'), () => use('let a = 3 + 4 * 2;\nlet b = a * 5 - 1;\nb + 7')],
            [L('括号改变顺序', 'Brackets change the order'), () => use('(1 + 2) * (3 + 4)')],
            [L('小数', 'Decimals'), () => use('let x = 0.1;\nx + 0.2')],
            [L('除以 0', 'Divide by 0'), () => use('1 / 0')],
          ]),
          gap(),
          button(L('编译并运行', 'Compile and run'), () => build(), 'filled'),
        ),
        split(picturePanel, resultPanel),
      )
      build()
    }

    ctx.showTabs<CompSub>(
      [
        { id: 'regex', title: L('正则与自动机', 'Regex & automata'), hint: L('把正则编译成 NFA、DFA 和最小 DFA，再逐个字符匹配输入。', 'Compile a regex to an NFA, a DFA and the smallest DFA, then match the input by character.') },
        { id: 'parser', title: L('语法分析', 'Parsing'), hint: L('把表达式拆成记号，用移进和归约一步步建出语法树。', 'Split an expression into tokens, and build its tree by shift and reduce.') },
        { id: 'v8', title: L('JS 字节码', 'JS bytecode'), hint: L('看一小段 JavaScript 变成语法树，再变成字节码逐条执行。这是 V8 字节码的简化模型，不是它真正的输出。', 'See JavaScript become a syntax tree, then bytecode that runs step by step. It is a simple model of the bytecode of V8, not its real output.') },
      ],
      activeSub,
      (sub) => {
        activeSub = sub
        render()
      },
    )

    render()

    return {
      destroy() {
        cleanUp()
      },
      reset() {
        setDefaults()
        render()
      },
    }
  },
}
