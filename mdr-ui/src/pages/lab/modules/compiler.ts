/**
 * Module 5: Compilers & Runtime
 * - Real Regex -> Thompson NFA -> Subset Construction DFA -> Hopcroft Minimal DFA + Step-by-Step Matcher
 * - Mini-Expression Lexer + AST Tree + Shift-Reduce LR Stack Trace
 * - JS Expression AST + V8 Ignition-Style Bytecode Disassembler & Step VM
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

type CompSub = 'regex' | 'parser' | 'v8'

// ── 1. Real Regex -> Thompson NFA -> Subset DFA -> Hopcroft Minimal DFA ────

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
  labels?: Map<number, string>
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

function buildThompsonNfa(regex: string): Automaton {
  const postfix = regexToPostfix(regex || 'a')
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
  return { states, start: frag.s, accepts: new Set([frag.e]), edges }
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

function nfaToDfa(nfa: Automaton): { dfa: Automaton; alphabet: string[] } {
  const alphabet = Array.from(new Set(nfa.edges.filter((e) => e.sym !== 'ε').map((e) => e.sym))).sort()
  const keyOf = (s: Set<number>) => Array.from(s).sort((a, b) => a - b).join(',')

  const startSet = epsClosure(nfa, [nfa.start])
  const idByKey = new Map<string, number>([[keyOf(startSet), 0]])
  const setsById: Set<number>[] = [startSet]
  const labels = new Map<number, string>([[0, `{${keyOf(startSet)}}`]])
  const dfaEdges: AutoEdge[] = []
  const queue = [0]

  while (queue.length && setsById.length < 32) {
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
        labels.set(vId, `{${k}}`)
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
      labels,
    },
    alphabet,
  }
}

function minimizeDfa(dfa: Automaton, alphabet: string[]): Automaton {
  // Hopcroft partition refinement
  const trans = new Map<string, number>()
  for (const e of dfa.edges) trans.set(`${e.from}:${e.sym}`, e.to)

  const acc = dfa.states.filter((s) => dfa.accepts.has(s))
  const nonAcc = dfa.states.filter((s) => !dfa.accepts.has(s))
  let partitions: number[][] = []
  if (nonAcc.length) partitions.push(nonAcc)
  if (acc.length) partitions.push(acc)
  if (partitions.length === 0) return dfa

  let changed = true
  let guard = 0
  while (changed && guard++ < 40) {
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

  // Ensure partition containing start is ID 0
  const startPartIdx = partitions.findIndex((p) => p.includes(dfa.start))
  if (startPartIdx > 0) {
    ;[partitions[0], partitions[startPartIdx]] = [partitions[startPartIdx], partitions[0]]
  }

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
  }
}

function traceAutomaton(auto: Automaton, input: string, isNfa: boolean): { states: Set<number>; pos: number; note: string; accepted?: boolean }[] {
  const steps: { states: Set<number>; pos: number; note: string; accepted?: boolean }[] = []
  let cur = isNfa ? epsClosure(auto, [auto.start]) : new Set([auto.start])
  steps.push({ states: new Set(cur), pos: 0, note: `Start @ {${Array.from(cur).join(',')}}` })

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = new Set<number>()
    for (const s of cur) {
      for (const e of auto.edges) {
        if (e.from === s && e.sym === ch) next.add(e.to)
      }
    }
    cur = isNfa ? epsClosure(auto, next) : next
    const isLast = i === input.length - 1
    const acc = isLast ? Array.from(cur).some((s) => auto.accepts.has(s)) : undefined
    steps.push({
      states: new Set(cur),
      pos: i + 1,
      note: cur.size
        ? `Read '${ch}' → {${Array.from(cur).join(',')}}${isLast ? (acc ? ' · ACCEPT' : ' · REJECT') : ''}`
        : `Read '${ch}' → ∅ (TRAP / REJECT)`,
      accepted: acc,
    })
  }
  if (input.length === 0) {
    const acc = Array.from(cur).some((s) => auto.accepts.has(s))
    steps[0].accepted = acc
    steps[0].note += acc ? ' · ACCEPT (ε)' : ' · REJECT'
  }
  return steps
}

// ── 2. Expression Lexer, AST, Shift-Reduce Parser & Ignition Compiler ───────

interface Tok {
  kind: 'NUM' | 'ID' | 'OP' | 'LPAREN' | 'RPAREN' | 'EQ' | 'SEMI' | 'LET'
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
      let n = ''
      while (i < src.length && /[0-9.]/.test(src[i])) n += src[i++]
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
    i++
  }
  return toks
}

interface AstNode {
  label: string
  children: AstNode[]
}

function parseExprAst(toks: Tok[]): AstNode {
  let p = 0
  const peek = () => toks[p]
  const eat = () => toks[p++]

  const parseE = (): AstNode => {
    let left = parseT()
    while (peek()?.kind === 'OP' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = eat()!.val
      const right = parseT()
      left = { label: op, children: [left, right] }
    }
    return left
  }
  const parseT = (): AstNode => {
    let left = parseF()
    while (peek()?.kind === 'OP' && (peek()!.val === '*' || peek()!.val === '/')) {
      const op = eat()!.val
      const right = parseF()
      left = { label: op, children: [left, right] }
    }
    return left
  }
  const parseF = (): AstNode => {
    const t = peek()
    if (!t) return { label: '?', children: [] }
    if (t.kind === 'LPAREN') {
      eat()
      const inner = parseE()
      if (peek()?.kind === 'RPAREN') eat()
      return inner
    }
    eat()
    return { label: t.val, children: [] }
  }
  return parseE()
}

interface SrStep {
  stack: string
  input: string
  action: string
}

function buildShiftReduceTrace(toks: Tok[]): SrStep[] {
  const inp = [...toks.map((t) => (t.kind === 'NUM' || t.kind === 'ID' ? 'id' : t.val)), '$']
  const stack: string[] = []
  const steps: SrStep[] = [{ stack: '$', input: inp.join(' '), action: 'Init' }]

  let idx = 0
  let guard = 0
  while (guard++ < 60) {
    const la = inp[idx]
    const n = stack.length
    const s1 = stack[n - 1]
    const s2 = stack[n - 2]
    const s3 = stack[n - 3]

    // Reduce rules (standard E -> E+T | T, T -> T*F | F, F -> (E) | id)
    if (s1 === 'id') {
      stack[n - 1] = 'F'
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: 'REDUCE F → id' })
    } else if (s3 === '(' && s2 === 'E' && s1 === ')') {
      stack.splice(n - 3, 3, 'F')
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: 'REDUCE F → (E)' })
    } else if (s3 === 'T' && (s2 === '*' || s2 === '/') && s1 === 'F') {
      stack.splice(n - 3, 3, 'T')
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: `REDUCE T → T ${s2} F` })
    } else if (s1 === 'F') {
      stack[n - 1] = 'T'
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: 'REDUCE T → F' })
    } else if (s3 === 'E' && (s2 === '+' || s2 === '-') && s1 === 'T' && la !== '*' && la !== '/') {
      stack.splice(n - 3, 3, 'E')
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: `REDUCE E → E ${s2} T` })
    } else if (s1 === 'T' && la !== '*' && la !== '/') {
      stack[n - 1] = 'E'
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: 'REDUCE E → T' })
    } else if (la === '$' && stack.length === 1 && stack[0] === 'E') {
      steps.push({ stack: '$ E', input: '$', action: 'ACCEPT' })
      break
    } else if (la !== '$') {
      stack.push(la)
      idx++
      steps.push({ stack: '$ ' + stack.join(' '), input: inp.slice(idx).join(' '), action: `SHIFT '${la}'` })
    } else {
      steps.push({ stack: '$ ' + stack.join(' '), input: '$', action: 'SYNTAX ERROR' })
      break
    }
  }
  return steps
}

// ── 3. V8 Ignition-Style Bytecode Compiler & Step VM ────────────────────────

interface IgInst {
  offset: number
  op: 'LdaSmi' | 'Star' | 'Ldar' | 'Add' | 'Sub' | 'Mul' | 'Div' | 'Return'
  arg?: number | string
  comment: string
}

interface IgStep {
  pc: number
  acc: number
  regs: number[]
  note: string
}

function compileToIgnition(src: string): { ast: AstNode; code: IgInst[]; steps: IgStep[]; varMap: Map<string, number> } {
  const stmts = src
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)

  const code: IgInst[] = []
  const varMap = new Map<string, number>()
  let nextReg = 0
  const allocReg = (name?: string) => {
    const r = nextReg++
    if (name) varMap.set(name, r)
    return r
  }

  let lastAst: AstNode = { label: 'Program', children: [] }

  const emitExpr = (node: AstNode) => {
    if (node.children.length === 0) {
      if (varMap.has(node.label)) {
        const r = varMap.get(node.label)!
        code.push({ offset: code.length * 2, op: 'Ldar', arg: `r${r}`, comment: `load ${node.label}` })
      } else {
        code.push({ offset: code.length * 2, op: 'LdaSmi', arg: Number(node.label) || 0, comment: `acc = ${node.label}` })
      }
      return
    }
    const [lhs, rhs] = node.children
    emitExpr(lhs)
    const tmp = allocReg()
    code.push({ offset: code.length * 2, op: 'Star', arg: `r${tmp}`, comment: `spill lhs → r${tmp}` })
    emitExpr(rhs)
    const opMap: Record<string, IgInst['op']> = { '+': 'Add', '-': 'Sub', '*': 'Mul', '/': 'Div' }
    code.push({
      offset: code.length * 2,
      op: opMap[node.label] ?? 'Add',
      arg: `r${tmp}`,
      comment: `acc = r${tmp} ${node.label} acc`,
    })
  }

  for (const st of stmts) {
    const toks = tokenize(st)
    if (toks[0]?.kind === 'LET' && toks[1]?.kind === 'ID' && toks[2]?.kind === 'EQ') {
      const name = toks[1].val
      const ast = parseExprAst(toks.slice(3))
      lastAst.children.push({ label: `let ${name}`, children: [ast] })
      emitExpr(ast)
      const r = varMap.get(name) ?? allocReg(name)
      code.push({ offset: code.length * 2, op: 'Star', arg: `r${r}`, comment: `${name} = acc` })
    } else if (toks.length > 0) {
      const ast = parseExprAst(toks)
      lastAst.children.push(ast)
      emitExpr(ast)
    }
  }
  code.push({ offset: code.length * 2, op: 'Return', comment: 'return acc' })

  // Execute VM
  const regs = new Array(Math.max(4, nextReg)).fill(0)
  let acc = 0
  const steps: IgStep[] = [{ pc: -1, acc: 0, regs: [...regs], note: 'Ignition Entry' }]
  for (let pc = 0; pc < code.length; pc++) {
    const ins = code[pc]
    const regIdx = typeof ins.arg === 'string' && ins.arg.startsWith('r') ? Number(ins.arg.slice(1)) : 0
    if (ins.op === 'LdaSmi') acc = Number(ins.arg)
    else if (ins.op === 'Star') regs[regIdx] = acc
    else if (ins.op === 'Ldar') acc = regs[regIdx]
    else if (ins.op === 'Add') acc = regs[regIdx] + acc
    else if (ins.op === 'Sub') acc = regs[regIdx] - acc
    else if (ins.op === 'Mul') acc = regs[regIdx] * acc
    else if (ins.op === 'Div') acc = acc === 0 ? 0 : regs[regIdx] / acc
    steps.push({
      pc,
      acc,
      regs: [...regs],
      note: `${ins.op}${ins.arg !== undefined ? ' ' + ins.arg : ''} → acc=${Number.isInteger(acc) ? acc : acc.toFixed(2)}`,
    })
  }

  return { ast: lastAst.children.length === 1 ? lastAst.children[0] : lastAst, code, steps, varMap }
}

// ── Shared Graph/Tree Drawing ───────────────────────────────────────────────

function drawAutomatonCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  auto: Automaton,
  activeStates: Set<number>,
) {
  const c = setupCanvas(canvas, width, height)
  const pal = getThemePalette()
  c.fillStyle = pal.surface
  c.fillRect(0, 0, width, height)

  const n = auto.states.length
  const coords = new Map<number, { x: number; y: number }>()
  const rx = Math.min(width * 0.38, 240)
  const ry = Math.min(height * 0.34, 105)
  const cx = width / 2
  const cy = height / 2

  auto.states.forEach((s, idx) => {
    if (n <= 6) {
      const x = 55 + ((width - 110) * idx) / Math.max(1, n - 1)
      const y = cy + (idx % 2 === 0 ? -24 : 24) * (n > 2 ? 1 : 0)
      coords.set(s, { x, y })
    } else {
      const ang = Math.PI + (Math.PI * 2 * idx) / n
      coords.set(s, { x: cx + Math.cos(ang) * rx, y: cy + Math.sin(ang) * ry })
    }
  })

  // Group parallel edges
  const grouped = new Map<string, string[]>()
  for (const e of auto.edges) {
    const k = `${e.from}->${e.to}`
    if (!grouped.has(k)) grouped.set(k, [])
    if (!grouped.get(k)!.includes(e.sym)) grouped.get(k)!.push(e.sym)
  }

  for (const [k, syms] of grouped.entries()) {
    const [fS, tS] = k.split('->')
    const f = Number(fS)
    const t = Number(tS)
    const a = coords.get(f)!
    const b = coords.get(t)!
    const label = syms.join(',')
    const active = activeStates.has(f)
    c.strokeStyle = active ? pal.primary : pal.outlineVariant
    c.lineWidth = active ? 2 : 1.4

    if (f === t) {
      c.beginPath()
      c.arc(a.x, a.y - 24, 14, 0.3, Math.PI * 2 - 0.3)
      c.stroke()
      c.fillStyle = pal.onSurfaceVariant
      c.font = resolveCanvasFont('mono', 11, 600)
      c.textAlign = 'center'
      c.fillText(label, a.x, a.y - 42)
      continue
    }

    const dx = b.x - a.x
    const dy = b.y - a.y
    const dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist
    const uy = dy / dist
    const hasRev = grouped.has(`${t}->${f}`)
    const curve = hasRev ? 22 : 8
    const mx = (a.x + b.x) / 2 - uy * curve
    const my = (a.y + b.y) / 2 + ux * curve
    const ex = b.x - ux * 19
    const ey = b.y - uy * 19

    c.beginPath()
    c.moveTo(a.x + ux * 18, a.y + uy * 18)
    c.quadraticCurveTo(mx, my, ex, ey)
    c.stroke()

    const ang = Math.atan2(ey - my, ex - mx)
    c.fillStyle = c.strokeStyle
    c.beginPath()
    c.moveTo(ex, ey)
    c.lineTo(ex - 7 * Math.cos(ang - 0.4), ey - 7 * Math.sin(ang - 0.4))
    c.lineTo(ex - 7 * Math.cos(ang + 0.4), ey - 7 * Math.sin(ang + 0.4))
    c.closePath()
    c.fill()

    c.fillStyle = symColor(syms, pal)
    c.font = resolveCanvasFont('mono', 11, 600)
    c.textAlign = 'center'
    c.fillText(label, mx, my - 4)
  }

  // Start arrow
  const stPt = coords.get(auto.start)
  if (stPt) {
    c.strokeStyle = pal.success
    c.lineWidth = 2
    c.beginPath()
    c.moveTo(stPt.x - 36, stPt.y)
    c.lineTo(stPt.x - 20, stPt.y)
    c.stroke()
  }

  for (const s of auto.states) {
    const pt = coords.get(s)!
    const isAct = activeStates.has(s)
    const isAcc = auto.accepts.has(s)
    c.beginPath()
    c.arc(pt.x, pt.y, 17, 0, Math.PI * 2)
    c.fillStyle = isAct ? pal.primary : isAcc ? pal.successContainer : pal.surfaceHigh
    c.fill()
    c.strokeStyle = isAct ? pal.primary : isAcc ? pal.success : pal.outline
    c.lineWidth = isAct ? 2.4 : 1.5
    c.stroke()
    if (isAcc) {
      c.beginPath()
      c.arc(pt.x, pt.y, 13, 0, Math.PI * 2)
      c.stroke()
    }
    c.fillStyle = isAct ? pal.onPrimary : pal.onSurface
    c.font = resolveCanvasFont('mono', 11.5, 700)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(`q${s}`, pt.x, pt.y)
  }
}

function symColor(syms: string[], pal: ReturnType<typeof getThemePalette>): string {
  return syms.includes('ε') ? pal.tertiary : pal.onSurface
}

function drawAstCanvas(canvas: HTMLCanvasElement, width: number, height: number, root: AstNode) {
  const c = setupCanvas(canvas, width, height)
  const pal = getThemePalette()
  c.fillStyle = pal.surface
  c.fillRect(0, 0, width, height)

  const leaves = (n: AstNode): number =>
    n.children.length === 0 ? 1 : n.children.reduce((s, ch) => s + leaves(ch), 0)

  const draw = (n: AstNode, x0: number, x1: number, depth: number) => {
    const cx = (x0 + x1) / 2
    const cy = 28 + depth * 52
    const total = Math.max(1, leaves(n))
    let acc = x0
    for (const ch of n.children) {
      const span = ((x1 - x0) * leaves(ch)) / total
      const kx = acc + span / 2
      const ky = 28 + (depth + 1) * 52
      c.strokeStyle = pal.outlineVariant
      c.lineWidth = 1.6
      c.beginPath()
      c.moveTo(cx, cy)
      c.lineTo(kx, ky)
      c.stroke()
      draw(ch, acc, acc + span, depth + 1)
      acc += span
    }
    const bw = Math.max(32, n.label.length * 8 + 16)
    c.fillStyle = n.children.length ? pal.primaryContainer : pal.secondaryContainer
    c.strokeStyle = n.children.length ? pal.primary : pal.outline
    c.lineWidth = 1.5
    c.beginPath()
    c.roundRect(cx - bw / 2, cy - 14, bw, 28, 14)
    c.fill()
    c.stroke()
    c.fillStyle = pal.onSurface
    c.font = resolveCanvasFont('mono', 12, 600)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(n.label, cx, cy)
  }
  draw(root, 14, width - 14, 0)
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const compilerModule: LabModuleDefinition = {
  id: 'compiler',
  titleEn: 'Compilers',
  titleZh: '编译原理',
  aliases: ['compiler', 'regex', 'nfa', 'dfa', 'ast', 'parser', 'lr', 'll', 'v8', 'ignition', 'bytecode'],
  iconSvg:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>',
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: CompSub = 'regex'
    if (ctx.initialSub === 'parser' || ctx.initialSub === 'v8' || ctx.initialSub === 'regex') {
      activeSub = ctx.initialSub
    }

    // Regex state
    let regexStr = ctx.initialInput && /[*+|()]/.test(ctx.initialInput) ? ctx.initialInput : '(a|b)*abb'
    let testStr = 'aabb'
    let autoView: 'nfa' | 'dfa' | 'min' = 'dfa'

    // Parser state
    let exprStr = '3 + 4 * (2 + 5)'

    // V8 Ignition state
    let jsExpr = 'let a = 3 + 4 * 2;\nlet b = a * 5 - 1;\nb + 7'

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
      if (activeSub === 'regex') renderRegex()
      else if (activeSub === 'parser') renderParser()
      else renderV8()
    }

    // ── 1. Regex -> NFA -> DFA -> Hopcroft Min-DFA ────────────────────────
    const renderRegex = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''

      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const reIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: regexStr, style: 'width:165px;' })
      const strIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: testStr, style: 'width:130px;' })
      const buildBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Compile' })
      buildBtn.addEventListener('click', () => {
        regexStr = reIn.value.trim() || 'a'
        testStr = strIn.value
        renderRegex()
      })
      bar.append(
        el('span', { class: 'lab-field-label', text: 'Regex:' }),
        reIn,
        el('span', { class: 'lab-field-label', text: 'Input:' }),
        strIn,
        buildBtn,
      )

      const nfa = buildThompsonNfa(regexStr)
      const { dfa, alphabet } = nfaToDfa(nfa)
      const minDfa = minimizeDfa(dfa, alphabet)

      const stageBar = el('div', { class: 'lab-toolbar' })
      for (const [id, lbl] of [
        ['nfa', `Thompson NFA (${nfa.states.length})`],
        ['dfa', `Subset DFA (${dfa.states.length})`],
        ['min', `Hopcroft Min-DFA (${minDfa.states.length})`],
      ] as const) {
        const chip = el('button', { class: `mdr-chip${autoView === id ? ' selected' : ''}`, text: lbl })
        chip.addEventListener('click', () => {
          autoView = id
          renderRegex()
        })
        stageBar.appendChild(chip)
      }

      const activeAuto = autoView === 'nfa' ? nfa : autoView === 'dfa' ? dfa : minDfa
      const trace = traceAutomaton(activeAuto, testStr, autoView === 'nfa')

      const tapeEl = el('div', { class: 'lab-toolbar' })
      const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:310px;' })
      const cv = el('canvas', { class: 'lab-canvas' })
      cw.appendChild(cv)

      box.append(bar, stageBar, tapeEl, cw)
      bodyEl.appendChild(box)

      let curTraceIdx = trace.length - 1

      const draw = (idx: number) => {
        curTraceIdx = Math.max(0, Math.min(idx, trace.length - 1))
        const i = curTraceIdx
        const st = trace[i]
        ctx.timeline.update({ total: trace.length, current: i, label: st.note })

        tapeEl.innerHTML = ''
        tapeEl.appendChild(el('span', { class: 'lab-field-label', text: 'Tape:' }))
        for (let c = 0; c < testStr.length; c++) {
          tapeEl.appendChild(
            el('span', {
              class: `lab-tag${c < st.pos ? ' ok' : c === st.pos ? ' pri' : ''}`,
              text: testStr[c],
            }),
          )
        }
        if (st.accepted !== undefined) {
          tapeEl.appendChild(
            el('span', { class: `lab-tag ${st.accepted ? 'ok' : 'err'}`, text: st.accepted ? 'ACCEPTED' : 'REJECTED' }),
          )
        }

        const w = cw.clientWidth || 720
        drawAutomatonCanvas(cv, w, 310, activeAuto, st.states)
      }

      ctx.timeline.bind({ total: trace.length, current: curTraceIdx, onSeek: draw })
      subCleanups.push(observeHiDpiCanvas(cw, () => draw(curTraceIdx)))
      requestAnimationFrame(() => draw(curTraceIdx))
    }

    // ── 2. Lexer + AST + Shift-Reduce LR Stack ────────────────────────────
    const renderParser = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const inp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: exprStr, style: 'flex:1;min-width:200px;' })
      const goBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Parse' })
      goBtn.addEventListener('click', () => {
        exprStr = inp.value.trim() || '1 + 2'
        renderParser()
      })
      bar.append(el('span', { class: 'lab-field-label', text: 'Expr:' }), inp, goBtn)

      const toks = tokenize(exprStr)
      const ast = parseExprAst(toks)
      const srSteps = buildShiftReduceTrace(toks)

      const tokBar = el('div', { class: 'lab-toolbar' })
      toks.forEach((t) => tokBar.appendChild(el('span', { class: 'lab-tag pri mdr-mono', text: `${t.kind}(${t.val})` })))

      const grid = el('div', { class: 'lab-grid-2' })
      const astWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:290px;' })
      const astCv = el('canvas', { class: 'lab-canvas' })
      astWrap.appendChild(astCv)

      const tblWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:290px;' })
      grid.append(astWrap, tblWrap)
      box.append(bar, tokBar, grid)
      bodyEl.appendChild(box)

      const draw = (idx: number) => {
        const cur = Math.max(0, Math.min(idx, srSteps.length - 1))
        ctx.timeline.update({ total: srSteps.length, current: cur, label: srSteps[cur].action })

        const tbl = el('table', { class: 'lab-table' })
        tbl.innerHTML = `<thead><tr><th>#</th><th>Stack</th><th>Input</th><th>Action</th></tr></thead><tbody>${srSteps
          .slice(0, cur + 1)
          .map(
            (s, i) =>
              `<tr class="${i === cur ? 'active-row' : ''}"><td>${i}</td><td>${escHtml(s.stack)}</td><td>${escHtml(s.input)}</td><td>${escHtml(s.action)}</td></tr>`,
          )
          .join('')}</tbody>`
        tblWrap.innerHTML = ''
        tblWrap.appendChild(tbl)
        tblWrap.scrollTop = tblWrap.scrollHeight
      }

      ctx.timeline.bind({ total: srSteps.length, current: srSteps.length - 1, onSeek: draw })
      const redrawAst = () => drawAstCanvas(astCv, astWrap.clientWidth || 380, 290, ast)
      subCleanups.push(observeHiDpiCanvas(astWrap, redrawAst))
      requestAnimationFrame(() => {
        redrawAst()
        draw(srSteps.length - 1)
      })
    }

    // ── 3. JS AST & Ignition-Style Bytecode VM ────────────────────────────
    const renderV8 = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const editor = el('textarea', { class: 'lab-code', rows: 3 }) as HTMLTextAreaElement
      editor.value = jsExpr
      const bar = el('div', { class: 'lab-toolbar' })
      const runBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Compile to Ignition' })
      runBtn.addEventListener('click', () => {
        jsExpr = editor.value
        renderV8()
      })
      bar.append(runBtn)

      const compiled = compileToIgnition(jsExpr)
      const grid = el('div', { class: 'lab-grid-2' })

      const astWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:280px;' })
      const astCv = el('canvas', { class: 'lab-canvas' })
      astWrap.appendChild(astCv)

      const rightCol = el('div', { style: 'display:flex;flex-direction:column;gap:8px;min-width:0;' })
      const vmState = el('div', { class: 'lab-kv-grid' })
      const bcWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:220px;' })
      rightCol.append(vmState, bcWrap)

      grid.append(astWrap, rightCol)
      box.append(editor, bar, grid)
      bodyEl.appendChild(box)

      const draw = (idx: number) => {
        const cur = Math.max(0, Math.min(idx, compiled.steps.length - 1))
        const st = compiled.steps[cur]
        ctx.timeline.update({ total: compiled.steps.length, current: cur, label: st.note })

        vmState.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Accumulator (acc)</span><span class="lab-kv-val" style="color:var(--md-sys-color-primary);">${Number.isInteger(st.acc) ? st.acc : st.acc.toFixed(2)}</span></div>
          ${st.regs
            .slice(0, 5)
            .map((v, r) => `<div class="lab-kv"><span class="lab-kv-label">r${r}</span><span class="lab-kv-val">${v}</span></div>`)
            .join('')}
        `

        const tbl = el('table', { class: 'lab-table' })
        tbl.innerHTML = `<thead><tr><th>Off</th><th>Bytecode</th><th>Comment</th></tr></thead><tbody>${compiled.code
          .map(
            (ins, i) =>
              `<tr class="${i === st.pc ? 'active-row' : ''}"><td>@${ins.offset}</td><td>${ins.op} ${ins.arg ?? ''}</td><td class="mdr-muted">${escHtml(ins.comment)}</td></tr>`,
          )
          .join('')}</tbody>`
        bcWrap.innerHTML = ''
        bcWrap.appendChild(tbl)
      }

      ctx.timeline.bind({ total: compiled.steps.length, current: compiled.steps.length - 1, onSeek: draw })
      const redrawAst = () => drawAstCanvas(astCv, astWrap.clientWidth || 380, 280, compiled.ast)
      subCleanups.push(observeHiDpiCanvas(astWrap, redrawAst))
      requestAnimationFrame(() => {
        redrawAst()
        draw(compiled.steps.length - 1)
      })
    }

    const subBar = el('div', { class: 'lab-subbar' }, [
      createSubTabs<CompSub>(
        [
          { id: 'regex', label: 'Regex → NFA → DFA' },
          { id: 'parser', label: 'AST & LR Shift-Reduce' },
          { id: 'v8', label: 'JS AST & Ignition' },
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
        render()
      },
      applyInput(input: string) {
        if (/[*+|]/.test(input)) {
          activeSub = 'regex'
          regexStr = input
        } else {
          activeSub = 'parser'
          exprStr = input
        }
        render()
      },
    }
  },
}
