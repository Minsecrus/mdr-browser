/**
 * Safe recursive-descent math expression parser (zero eval) + Soulver-style
 * natural-language line evaluator (variables, percentages, units, sum/avg).
 */

type Tok =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'op'; v: string }
  | { k: 'pct' }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'comma' }

const FUNCS: Record<string, (...args: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  ln: Math.log,
  log: Math.log10,
  log2: Math.log2,
  exp: Math.exp,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  sign: Math.sign,
}

const CONSTS: Record<string, number> = {
  pi: Math.PI,
  PI: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (/[0-9.]/.test(ch)) {
      let j = i
      while (j < src.length && /[0-9._]/.test(src[j])) j++
      if (j < src.length && (src[j] === 'e' || src[j] === 'E') && /[0-9+-]/.test(src[j + 1] ?? '')) {
        j++
        if (src[j] === '+' || src[j] === '-') j++
        while (j < src.length && /[0-9]/.test(src[j])) j++
      }
      const num = Number(src.slice(i, j).replace(/_/g, ''))
      if (Number.isNaN(num)) throw new Error(`Bad number: ${src.slice(i, j)}`)
      toks.push({ k: 'num', v: num })
      i = j
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i
      while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j++
      toks.push({ k: 'id', v: src.slice(i, j) })
      i = j
      continue
    }
    if (ch === '%') {
      toks.push({ k: 'pct' })
      i++
      continue
    }
    if (ch === '(') {
      toks.push({ k: 'lp' })
      i++
      continue
    }
    if (ch === ')') {
      toks.push({ k: 'rp' })
      i++
      continue
    }
    if (ch === ',') {
      toks.push({ k: 'comma' })
      i++
      continue
    }
    if (ch === '*' && src[i + 1] === '*') {
      toks.push({ k: 'op', v: '^' })
      i += 2
      continue
    }
    if ('+-*/^'.includes(ch)) {
      toks.push({ k: 'op', v: ch })
      i++
      continue
    }
    throw new Error(`Unexpected '${ch}'`)
  }

  // Insert implicit multiplication: 2x, 2(x+1), (a)(b), x(2) [when not a function]
  const out: Tok[] = []
  for (let k = 0; k < toks.length; k++) {
    const cur = toks[k]
    const prev = out[out.length - 1]
    if (prev) {
      const prevCanMul = prev.k === 'num' || prev.k === 'rp' || prev.k === 'pct' || (prev.k === 'id' && !(prev.v in FUNCS))
      const curCanMul = cur.k === 'id' || cur.k === 'lp'
      if (prevCanMul && curCanMul && !(prev.k === 'id' && cur.k === 'lp' && prev.v in FUNCS)) {
        out.push({ k: 'op', v: '*' })
      }
    }
    out.push(cur)
  }
  return out
}

interface ExprVal {
  v: number
  isPct?: boolean
}

export function evalMathExpr(expr: string, vars: Record<string, number> = {}): number {
  const toks = tokenize(expr)
  if (!toks.length) return NaN
  let pos = 0

  const peek = () => toks[pos]
  const eat = () => toks[pos++]

  function parseAdd(): ExprVal {
    let left = parseMul()
    while (peek()?.k === 'op' && ((peek() as { k: 'op'; v: string }).v === '+' || (peek() as { k: 'op'; v: string }).v === '-')) {
      const op = (eat() as { k: 'op'; v: string }).v
      const right = parseMul()
      // Soulver percentage addition/subtraction: 200 + 15% => 200 * 1.15
      if (right.isPct) {
        left = { v: op === '+' ? left.v * (1 + right.v) : left.v * (1 - right.v) }
      } else {
        left = { v: op === '+' ? left.v + right.v : left.v - right.v }
      }
    }
    return left
  }

  function parseMul(): ExprVal {
    let left = parsePow()
    while (peek()?.k === 'op' && ((peek() as { k: 'op'; v: string }).v === '*' || (peek() as { k: 'op'; v: string }).v === '/')) {
      const op = (eat() as { k: 'op'; v: string }).v
      const right = parsePow()
      left = { v: op === '*' ? left.v * right.v : left.v / right.v }
    }
    return left
  }

  function parsePow(): ExprVal {
    let base = parseUnary()
    if (peek()?.k === 'op' && (peek() as { k: 'op'; v: string }).v === '^') {
      eat()
      const exp = parsePow()
      base = { v: Math.pow(base.v, exp.v) }
    }
    return base
  }

  function parseUnary(): ExprVal {
    if (peek()?.k === 'op' && ((peek() as { k: 'op'; v: string }).v === '+' || (peek() as { k: 'op'; v: string }).v === '-')) {
      const op = (eat() as { k: 'op'; v: string }).v
      const u = parseUnary()
      return { v: op === '-' ? -u.v : u.v, isPct: u.isPct }
    }
    return parsePostfix()
  }

  function parsePostfix(): ExprVal {
    const atom = parsePrimary()
    if (peek()?.k === 'pct') {
      eat()
      return { v: atom.v / 100, isPct: true }
    }
    return atom
  }

  function parsePrimary(): ExprVal {
    const t = peek()
    if (!t) throw new Error('Unexpected end')
    if (t.k === 'num') {
      eat()
      return { v: t.v }
    }
    if (t.k === 'lp') {
      eat()
      const inner = parseAdd()
      if (peek()?.k !== 'rp') throw new Error('Missing )')
      eat()
      return inner
    }
    if (t.k === 'id') {
      eat()
      const fn = FUNCS[t.v] ?? FUNCS[t.v.toLowerCase()]
      if (fn && peek()?.k === 'lp') {
        eat()
        const args: number[] = []
        if (peek()?.k !== 'rp') {
          args.push(parseAdd().v)
          while (peek()?.k === 'comma') {
            eat()
            args.push(parseAdd().v)
          }
        }
        if (peek()?.k !== 'rp') throw new Error('Missing )')
        eat()
        return { v: fn(...args) }
      }
      if (t.v in vars) return { v: vars[t.v] }
      if (t.v in CONSTS) return { v: CONSTS[t.v] }
      if (t.v.toLowerCase() in CONSTS) return { v: CONSTS[t.v.toLowerCase()] }
      throw new Error(`Unknown '${t.v}'`)
    }
    throw new Error('Syntax error')
  }

  const res = parseAdd()
  if (pos < toks.length) throw new Error('Trailing tokens')
  return res.v
}

export function compileMathFn(expr: string): (x: number) => number {
  // Validate once
  const cleaned = expr.trim()
  if (!cleaned) throw new Error('Empty expression')
  const env = { x: 0 }
  evalMathExpr(cleaned, env)
  return (x: number) => {
    try {
      env.x = x
      return evalMathExpr(cleaned, env)
    } catch {
      return NaN
    }
  }
}

// ── Unit Converter (Length, Mass, Data, Time, Speed, Temperature) ───────────

interface UnitDef {
  dim: string
  toBase: number
  label: string
}

const UNITS: Record<string, UnitDef> = {
  // Length (base: m)
  mm: { dim: 'len', toBase: 0.001, label: 'mm' },
  cm: { dim: 'len', toBase: 0.01, label: 'cm' },
  m: { dim: 'len', toBase: 1, label: 'm' },
  km: { dim: 'len', toBase: 1000, label: 'km' },
  in: { dim: 'len', toBase: 0.0254, label: 'in' },
  inch: { dim: 'len', toBase: 0.0254, label: 'in' },
  ft: { dim: 'len', toBase: 0.3048, label: 'ft' },
  yd: { dim: 'len', toBase: 0.9144, label: 'yd' },
  mi: { dim: 'len', toBase: 1609.344, label: 'mi' },
  mile: { dim: 'len', toBase: 1609.344, label: 'mi' },
  // Mass (base: g)
  mg: { dim: 'mass', toBase: 0.001, label: 'mg' },
  g: { dim: 'mass', toBase: 1, label: 'g' },
  kg: { dim: 'mass', toBase: 1000, label: 'kg' },
  oz: { dim: 'mass', toBase: 28.349523125, label: 'oz' },
  lb: { dim: 'mass', toBase: 453.59237, label: 'lb' },
  lbs: { dim: 'mass', toBase: 453.59237, label: 'lb' },
  // Data (base: byte)
  b: { dim: 'data', toBase: 1, label: 'B' },
  byte: { dim: 'data', toBase: 1, label: 'B' },
  bytes: { dim: 'data', toBase: 1, label: 'B' },
  kb: { dim: 'data', toBase: 1e3, label: 'KB' },
  mb: { dim: 'data', toBase: 1e6, label: 'MB' },
  gb: { dim: 'data', toBase: 1e9, label: 'GB' },
  tb: { dim: 'data', toBase: 1e12, label: 'TB' },
  kib: { dim: 'data', toBase: 1024, label: 'KiB' },
  mib: { dim: 'data', toBase: 1024 ** 2, label: 'MiB' },
  gib: { dim: 'data', toBase: 1024 ** 3, label: 'GiB' },
  tib: { dim: 'data', toBase: 1024 ** 4, label: 'TiB' },
  bit: { dim: 'data', toBase: 0.125, label: 'bit' },
  kbit: { dim: 'data', toBase: 125, label: 'Kbit' },
  mbit: { dim: 'data', toBase: 125000, label: 'Mbit' },
  gbit: { dim: 'data', toBase: 125000000, label: 'Gbit' },
  // Time (base: s)
  ms: { dim: 'time', toBase: 0.001, label: 'ms' },
  s: { dim: 'time', toBase: 1, label: 's' },
  sec: { dim: 'time', toBase: 1, label: 's' },
  min: { dim: 'time', toBase: 60, label: 'min' },
  h: { dim: 'time', toBase: 3600, label: 'hr' },
  hr: { dim: 'time', toBase: 3600, label: 'hr' },
  day: { dim: 'time', toBase: 86400, label: 'day' },
  days: { dim: 'time', toBase: 86400, label: 'day' },
  wk: { dim: 'time', toBase: 604800, label: 'wk' },
  // Speed (base: m/s)
  mps: { dim: 'spd', toBase: 1, label: 'm/s' },
  kph: { dim: 'spd', toBase: 1000 / 3600, label: 'km/h' },
  kmh: { dim: 'spd', toBase: 1000 / 3600, label: 'km/h' },
  mph: { dim: 'spd', toBase: 1609.344 / 3600, label: 'mph' },
}

function convertTemp(val: number, from: string, to: string): { value: number; unit: string } | null {
  const f = from.toLowerCase()
  const t = to.toLowerCase()
  const isTemp = (u: string) => u === 'c' || u === 'f' || u === 'k'
  if (!isTemp(f) || !isTemp(t)) return null
  const c = f === 'c' ? val : f === 'f' ? ((val - 32) * 5) / 9 : val - 273.15
  const out = t === 'c' ? c : t === 'f' ? (c * 9) / 5 + 32 : c + 273.15
  const lbl = t === 'c' ? '°C' : t === 'f' ? '°F' : 'K'
  return { value: out, unit: lbl }
}

function formatNum(n: number): string {
  if (Number.isNaN(n)) return 'NaN'
  if (n === Infinity) return '∞'
  if (n === -Infinity) return '-∞'
  if (Math.abs(n) < 1e-12) return '0'
  if (Math.abs(n) >= 1e12 || (Math.abs(n) > 0 && Math.abs(n) < 1e-6)) {
    return n.toExponential(4)
  }
  const rounded = Math.round(n * 1e6) / 1e6
  const clean = Object.is(rounded, -0) ? 0 : rounded
  return clean.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

export interface CalcLineResult {
  text: string
  value: number | null
  error?: boolean
}

interface BlockEntry {
  value: number
  dim: string | null
  unit: string | null
  toBase?: number
}

function aggregateBlock(
  entries: BlockEntry[],
  mode: 'sum' | 'avg',
): { ok: true; value: number; text: string } | { ok: false; text: string } {
  if (!entries.length) {
    return { ok: true, value: 0, text: '0' }
  }
  const dims = new Set(entries.map((e) => e.dim))
  if (dims.size > 1) {
    const labels = [...new Set(entries.map((e) => e.unit ?? 'num'))].join(', ')
    return { ok: false, text: `⚠ Mixed units (${labels})` }
  }

  const dim = entries[0].dim
  if (dim === null) {
    const total = entries.reduce((a, b) => a + b.value, 0)
    const val = mode === 'avg' ? total / entries.length : total
    return { ok: true, value: val, text: formatNum(val) }
  }

  const units = new Set(entries.map((e) => e.unit))
  if (units.size === 1) {
    const total = entries.reduce((a, b) => a + b.value, 0)
    const val = mode === 'avg' ? total / entries.length : total
    return { ok: true, value: val, text: `${formatNum(val)} ${entries[0].unit}` }
  }

  // Same physical dimension with convertible units (non-temperature)
  const target = entries[entries.length - 1]
  if (dim !== 'temp' && target.toBase && entries.every((e) => typeof e.toBase === 'number' && e.toBase > 0)) {
    const totalBase = entries.reduce((a, b) => a + b.value * b.toBase!, 0)
    const totalInTarget = totalBase / target.toBase
    const val = mode === 'avg' ? totalInTarget / entries.length : totalInTarget
    return { ok: true, value: val, text: `${formatNum(val)} ${target.unit}` }
  }

  const labels = [...new Set(entries.map((e) => e.unit ?? 'num'))].join(', ')
  return { ok: false, text: `⚠ Mixed units (${labels})` }
}

export function evaluateSoulverSheet(rawText: string): CalcLineResult[] {
  const lines = rawText.split('\n')
  const vars: Record<string, number> = {}
  const pctVars = new Set<string>()
  const blockHistory: BlockEntry[] = []
  let lastVal: number | null = null
  const out: CalcLineResult[] = []

  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) {
      blockHistory.length = 0
      out.push({ text: '', value: null })
      continue
    }
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
      out.push({ text: '', value: null })
      continue
    }

    try {
      // Strip inline comment
      const line = trimmed.replace(/\s+#.*$/, '').replace(/\s+\/\/.*$/, '').trim()

      // Assignment: name = expr
      let assignVar: string | null = null
      let body = line
      const assignMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/.exec(line)
      if (assignMatch) {
        assignVar = assignMatch[1]
        body = assignMatch[2].trim()
      }

      // Aggregation keywords: sum, avg, mean, total
      const lower = body.toLowerCase()
      if (lower === 'sum' || lower === 'total' || lower === 'avg' || lower === 'mean') {
        const agg = aggregateBlock(blockHistory, lower === 'avg' || lower === 'mean' ? 'avg' : 'sum')
        if (!agg.ok) {
          out.push({ text: agg.text, value: null, error: true })
          continue
        }
        if (assignVar) vars[assignVar] = agg.value
        lastVal = agg.value
        out.push({ text: agg.text, value: agg.value })
        continue
      }

      // Unit conversion: `<expr> <fromUnit> in|to <toUnit>`
      const unitMatch = /^(.+?)\s+([a-zA-Z°/]+)\s+(?:in|to)\s+([a-zA-Z°/]+)$/i.exec(body)
      if (unitMatch) {
        const valExpr = unitMatch[1].trim()
        const uFrom = unitMatch[2].replace('°', '').replace('/', '').toLowerCase()
        const uTo = unitMatch[3].replace('°', '').replace('/', '').toLowerCase()
        const v = evalMathExpr(valExpr, {
          ...vars,
          prev: lastVal ?? 0,
          last: lastVal ?? 0,
        })
        if (!Number.isFinite(v)) {
          out.push({ text: formatNum(v), value: null, error: Number.isNaN(v) })
          continue
        }
        const tempConv = convertTemp(v, uFrom, uTo)
        if (tempConv) {
          if (assignVar) vars[assignVar] = tempConv.value
          lastVal = tempConv.value
          blockHistory.push({ value: tempConv.value, dim: 'temp', unit: tempConv.unit })
          out.push({ text: `${formatNum(tempConv.value)} ${tempConv.unit}`, value: tempConv.value })
          continue
        }
        const du1 = UNITS[uFrom]
        const du2 = UNITS[uTo]
        if (du1 && du2 && du1.dim === du2.dim) {
          const converted = (v * du1.toBase) / du2.toBase
          if (assignVar) vars[assignVar] = converted
          lastVal = converted
          blockHistory.push({ value: converted, dim: du2.dim, unit: du2.label, toBase: du2.toBase })
          out.push({ text: `${formatNum(converted)} ${du2.label}`, value: converted })
          continue
        }
      }

      // Natural percentage: `15% of 200`
      let normalized = body.replace(/(\d+(?:\.\d+)?)\s*%\s+of\s+/gi, '($1%) * ')
      // Allow `price + tax` where `tax` was defined as a percentage (`tax = 13%`)
      for (const pv of pctVars) {
        const re = new RegExp(`([+\\-])\\s*\\b${pv}\\b(?!\\s*[%*/^])`, 'g')
        normalized = normalized.replace(re, `$1 (${vars[pv] * 100}%)`)
      }

      const sumAgg = aggregateBlock(blockHistory, 'sum')
      const avgAgg = aggregateBlock(blockHistory, 'avg')
      const env: Record<string, number> = {
        ...vars,
        prev: lastVal ?? 0,
        last: lastVal ?? 0,
        ...(sumAgg.ok ? { sum: sumAgg.value } : {}),
        ...(avgAgg.ok ? { avg: avgAgg.value } : {}),
      }

      const isRawPct = /^\s*-?\d+(?:\.\d+)?\s*%\s*$/.test(body)
      const val = evalMathExpr(normalized, env)
      if (!Number.isFinite(val)) {
        out.push({ text: formatNum(val), value: null, error: Number.isNaN(val) })
        continue
      }
      if (assignVar) {
        vars[assignVar] = val
        if (isRawPct) pctVars.add(assignVar)
        else pctVars.delete(assignVar)
      }
      lastVal = val
      blockHistory.push({ value: val, dim: null, unit: null })
      out.push({
        text: isRawPct ? `${formatNum(val * 100)}%` : formatNum(val),
        value: val,
      })
    } catch {
      out.push({ text: '—', value: null, error: true })
    }
  }

  return out
}
