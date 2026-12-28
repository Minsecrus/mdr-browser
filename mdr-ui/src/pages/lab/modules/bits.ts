/**
 * Module 1: Data Representation & Low-Level Encoding
 * - IEEE-754 Bit-Flipper (FP16 / BF16 / FP32 / FP64)
 * - Two's Complement & Endianness Byte Viewer
 * - C/Rust Struct Memory Padding Visualizer (live reorder & shrink)
 * - UTF-8 / UTF-16 / GBK Byte & Mojibake Decoder
 */

import { el, type LabContext, type LabModuleDefinition, type LabModuleInstance } from '../shared'
import { L, button, choice, examples, facts, field, form, gap, heading, panel, power, select, split, table, toggle } from '../ui'

type BitsSub = 'ieee' | 'int' | 'struct' | 'utf'
type FloatFmt = 'fp16' | 'bf16' | 'fp32' | 'fp64'

interface FloatSpec {
  id: FloatFmt
  label: string
  total: number
  expBits: number
  mantBits: number
  bias: number
}

const FLOAT_SPECS: Record<FloatFmt, FloatSpec> = {
  fp16: { id: 'fp16', label: 'FP16', total: 16, expBits: 5, mantBits: 10, bias: 15 },
  bf16: { id: 'bf16', label: 'BF16', total: 16, expBits: 8, mantBits: 7, bias: 127 },
  fp32: { id: 'fp32', label: 'FP32 · float', total: 32, expBits: 8, mantBits: 23, bias: 127 },
  fp64: { id: 'fp64', label: 'FP64 · double', total: 64, expBits: 11, mantBits: 52, bias: 1023 },
}

// ── Float Bit Conversion Helpers ────────────────────────────────────────────

function numberToBits(val: number, fmt: FloatFmt): bigint {
  const buf = new ArrayBuffer(8)
  const dv = new DataView(buf)
  if (fmt === 'fp64') {
    dv.setFloat64(0, val, false)
    return dv.getBigUint64(0, false)
  }
  if (fmt === 'fp32') {
    dv.setFloat32(0, val, false)
    return BigInt(dv.getUint32(0, false))
  }
  if (fmt === 'bf16') {
    dv.setFloat32(0, val, false)
    const u32 = dv.getUint32(0, false)
    // Round-to-nearest-even from FP32 to BF16
    if ((u32 & 0x7fffffff) > 0x7f800000) return BigInt((u32 >>> 16) | 0x0040)
    const lsb = (u32 >>> 16) & 1
    const rounded = (u32 + 0x7fff + lsb) >>> 16
    return BigInt(rounded & 0xffff)
  }
  // Not in the types of ES2024 yet.
  ;(dv as DataView & { setFloat16(offset: number, value: number, littleEndian: boolean): void }).setFloat16(0, val, false)
  return BigInt(dv.getUint16(0, false))
}

function decodeFloatBits(bits: bigint, spec: FloatSpec): {
  sign: number
  rawExp: number
  mantBig: bigint
  state: 'Normal' | 'Subnormal' | 'Zero' | 'Infinity' | 'NaN'
  value: number
  hex: string
} {
  const total = BigInt(spec.total)
  const mantMask = (1n << BigInt(spec.mantBits)) - 1n
  const expMask = (1n << BigInt(spec.expBits)) - 1n
  const maxExp = Number(expMask)

  const sign = Number((bits >> (total - 1n)) & 1n)
  const rawExp = Number((bits >> BigInt(spec.mantBits)) & expMask)
  const mantBig = bits & mantMask
  const hex = '0x' + bits.toString(16).toUpperCase().padStart(spec.total / 4, '0')

  if (rawExp === maxExp) {
    if (mantBig === 0n) {
      return {
        sign,
        rawExp,
        mantBig,
        state: 'Infinity',
        value: sign ? -Infinity : Infinity,
        hex,
      }
    }
    return {
      sign,
      rawExp,
      mantBig,
      state: 'NaN',
      value: NaN,
      hex,
    }
  }

  if (rawExp === 0) {
    if (mantBig === 0n) {
      return {
        sign,
        rawExp,
        mantBig,
        state: 'Zero',
        value: sign ? -0 : 0,
        hex,
      }
    }
    const exp = 1 - spec.bias
    const frac = Number(mantBig) / Math.pow(2, spec.mantBits)
    const value = (sign ? -1 : 1) * frac * Math.pow(2, exp)
    return {
      sign,
      rawExp,
      mantBig,
      state: 'Subnormal',
      value,
      hex,
    }
  }

  const exp = rawExp - spec.bias
  let value: number
  if (spec.id === 'fp64') {
    const buf = new ArrayBuffer(8)
    const dv = new DataView(buf)
    dv.setBigUint64(0, bits, false)
    value = dv.getFloat64(0, false)
  } else if (spec.id === 'fp32') {
    const buf = new ArrayBuffer(4)
    const dv = new DataView(buf)
    dv.setUint32(0, Number(bits), false)
    value = dv.getFloat32(0, false)
  } else {
    const frac = 1 + Number(mantBig) / Math.pow(2, spec.mantBits)
    value = (sign ? -1 : 1) * frac * Math.pow(2, exp)
  }

  return {
    sign,
    rawExp,
    mantBig,
    state: 'Normal',
    value,
    hex,
  }
}

// ── Struct Padding Model ────────────────────────────────────────────────────

interface FieldTypeSpec {
  name: string
  size: number
  align: number
  color: string
}

const FIELD_TYPES: FieldTypeSpec[] = [
  { name: 'u8 / char', size: 1, align: 1, color: '#0b57d0' },
  { name: 'bool', size: 1, align: 1, color: '#146c2e' },
  { name: 'u16 / short', size: 2, align: 2, color: '#65558f' },
  { name: 'u32 / int', size: 4, align: 4, color: '#9a5b00' },
  { name: 'f32 / float', size: 4, align: 4, color: '#006a6a' },
  { name: 'u64 / double', size: 8, align: 8, color: '#b3261e' },
  { name: 'void* (64b)', size: 8, align: 8, color: '#8f4c38' },
]

interface StructField {
  id: number
  name: string
  typeIdx: number
}

// ── Lazy Complete GBK Reverse Encoder (via native TextDecoder('gbk')) ───────

let gbkEncodeMap: Map<string, number[]> | null = null

function getGbkEncodeMap(): Map<string, number[]> {
  if (gbkEncodeMap) return gbkEncodeMap
  const map = new Map<string, number[]>()
  try {
    const dec = new TextDecoder('gbk')
    const bytes: number[] = []
    const pairs: [number, number][] = []
    for (let b1 = 0x81; b1 <= 0xfe; b1++) {
      for (let b2 = 0x40; b2 <= 0xfe; b2++) {
        if (b2 === 0x7f) continue
        bytes.push(b1, b2)
        pairs.push([b1, b2])
      }
    }
    const decoded = dec.decode(new Uint8Array(bytes))
    // Each pair maps 1:1 to a single UTF-16 code unit in GBK BMP (pairs without astral chars)
    let idx = 0
    for (const ch of decoded) {
      if (idx >= pairs.length) break
      if (ch !== '\ufffd' && !map.has(ch)) {
        map.set(ch, pairs[idx])
      }
      idx++
    }
  } catch {
    // Fallback if gbk decoder unavailable
  }
  gbkEncodeMap = map
  return map
}

function encodeBytes(text: string, encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gbk'): Uint8Array {
  if (encoding === 'utf-8') return new TextEncoder().encode(text)
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    const out = new Uint8Array(text.length * 2)
    const dv = new DataView(out.buffer)
    for (let i = 0; i < text.length; i++) {
      dv.setUint16(i * 2, text.charCodeAt(i), encoding === 'utf-16le')
    }
    return out
  }
  const map = getGbkEncodeMap()
  const out: number[] = []
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if (code < 0x80) {
      out.push(code)
    } else {
      const pair = map.get(ch)
      if (pair) out.push(pair[0], pair[1])
      else out.push(0x3f) // '?'
    }
  }
  return new Uint8Array(out)
}

function decodeBytes(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(bytes)
  } catch {
    return Array.from(bytes)
      .map((b) => String.fromCharCode(b))
      .join('')
  }
}

// ── Inputs from Links ───────────────────────────────────────────────────────

/** A number, or a sum such as 0.1+0.2. */
function parseNumber(input: string): number {
  const parts = input.trim().split(/(?<=[\d.])\s*\+/)
  return parts.reduce((sum, part) => sum + (part.trim() ? Number(part) : NaN), 0)
}

/** The fields of 'char, int, double' or 'char tag; int count'. */
function parseFields(input: string): StructField[] {
  return input.split(/[,;]/).flatMap((part, index) => {
    const [type, name] = part.trim().split(/\s+/)
    const typeIdx = FIELD_TYPES.findIndex((spec) => spec.name.split(' / ').includes(type))
    return typeIdx < 0 ? [] : [{ id: index + 1, name: name || String.fromCharCode(97 + index), typeIdx }]
  })
}

const DEFAULT_FIELDS = 'char tag; double time; bool on; int count; short port'
const DEFAULT_TEXT = '你好 Hello 🚀'

const hexByte = (byte: number) => byte.toString(16).toUpperCase().padStart(2, '0')
const hexBytes = (bytes: Iterable<number>) => Array.from(bytes, hexByte).join(' ')
const minus = (value: number | string) => String(value).replace(/-/g, '−')

// ── Module Mount ────────────────────────────────────────────────────────────

export const bitsModule: LabModuleDefinition = {
  id: 'bits',
  titleEn: 'Bits & Data',
  titleZh: '数据表示',
  aliases: ['bits', 'ieee', 'ieee754', 'float', 'endian', 'struct', 'padding', 'utf', 'utf8', 'gbk'],
  mount(ctx: LabContext): LabModuleInstance {
    const input = ctx.initialInput ?? ''
    let activeSub: BitsSub = 'ieee'
    if (ctx.initialSub === 'int' || ctx.initialSub === 'struct' || ctx.initialSub === 'utf') activeSub = ctx.initialSub
    else if (/[^\x00-\x7f]/.test(input)) activeSub = 'utf'

    let floatFmt: FloatFmt = 'fp32'
    let floatBits = 0n
    let intWidth: 8 | 16 | 32 = 32
    let intVal = -42
    let packed = false
    let fields: StructField[] = []
    let text = DEFAULT_TEXT
    let writtenAs: 'utf-8' | 'gbk' | 'utf-16le' = 'utf-8'
    let readAs: 'gbk' | 'windows-1252' | 'utf-8' | 'shift-jis' = 'gbk'

    const setDefaults = () => {
      floatFmt = 'fp32'
      floatBits = numberToBits(0.1, floatFmt)
      intWidth = 32
      intVal = -42
      packed = false
      fields = parseFields(DEFAULT_FIELDS)
      text = DEFAULT_TEXT
    }
    setDefaults()

    if (activeSub === 'ieee' && Number.isFinite(parseNumber(input))) {
      // The famous error of 0.1+0.2 is one of doubles.
      if (input.includes('+')) floatFmt = 'fp64'
      floatBits = numberToBits(parseNumber(input), floatFmt)
    } else if (activeSub === 'int' && input.trim() && Number.isFinite(Number(input))) {
      intVal = Number(input) | 0
    } else if (activeSub === 'struct' && parseFields(input).length) {
      fields = parseFields(input)
    } else if (activeSub === 'utf' && input) {
      text = input
    }

    const body = ctx.container

    /** Bits to click, the highest first. */
    const bitGrid = (count: number, bitAt: (i: number) => number, partOf: (i: number) => string, title: (i: number) => string, flip: (i: number) => void) => {
      const grid = el('div', { class: 'lab-bitgrid', style: `--columns:${Math.min(count, 32)}` })
      for (let i = count - 1; i >= 0; i--) {
        const cell = el('button', { type: 'button', class: `lab-bitcell ${partOf(i)}${bitAt(i) ? ' is-one' : ''}`, title: title(i) }, [
          String(bitAt(i)),
          el('small', { text: String(i) }),
        ])
        cell.addEventListener('click', () => {
          flip(i)
          // The grid is drawn anew: the keyboard stays on its bit.
          body.querySelectorAll<HTMLElement>('.lab-bitcell')[count - 1 - i]?.focus({ preventScroll: true })
        })
        grid.appendChild(cell)
      }
      return grid
    }

    /** The bytes in memory, in both orders. */
    const byteOrders = (bigEndian: number[]) => {
      const row = (name: string, bytes: number[]) =>
        el('tr', {}, [el('th', { scope: 'row' }, [name]), ...bytes.map((byte) => el('td', { text: hexByte(byte) }))])
      return panel(
        heading(L('在内存里的字节', 'Bytes in memory')),
        el('div', { class: 'lab-scroll' }, [
          el('table', { class: 'lab-bytes' }, [
            el('thead', {}, [el('tr', {}, [el('td', { text: L('地址', 'Address') }), ...bigEndian.map((_, i) => el('th', { scope: 'col', text: `+${i}` }))])]),
            el('tbody', {}, [
              row(L('小端', 'Little-endian'), [...bigEndian].reverse()),
              row(L('大端', 'Big-endian'), bigEndian),
            ]),
          ]),
        ]),
      )
    }

    // ── 1. Floating Point ─────────────────────────────────────────────────
    const renderIeee = () => {
      const value = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 22, spellcheck: 'false', 'aria-label': L('数值', 'Value') })
      const result = el('div', { class: 'lab-result' })
      const main = panel()
      const bytes = el('div')

      const setBits = (bits: bigint) => {
        floatBits = BigInt.asUintN(FLOAT_SPECS[floatFmt].total, bits)
        sync()
      }
      const setValue = (next: number, fmt = floatFmt) => {
        floatFmt = fmt
        format.value = fmt
        setBits(numberToBits(next, fmt))
      }
      const format = select(
        Object.values(FLOAT_SPECS).map((s) => [s.id, s.label] as const),
        floatFmt,
        (fmt) => setValue(decodeFloatBits(floatBits, FLOAT_SPECS[floatFmt]).value, fmt),
      )
      value.addEventListener('change', () => {
        const raw = value.value.trim().replace('−', '-')
        if (/^0x[0-9a-f]+$/i.test(raw)) setBits(BigInt(raw))
        else setValue(raw === '-0' ? -0 : /^-?inf/i.test(raw) ? (raw[0] === '-' ? -Infinity : Infinity) : parseNumber(raw))
      })

      const special = (exp: 'low' | 'high', mantissa: (all: bigint) => bigint) => () => {
        const { expBits, mantBits } = FLOAT_SPECS[floatFmt]
        const expAll = (1n << BigInt(expBits)) - 1n
        const all = (1n << BigInt(mantBits)) - 1n
        setBits(((exp === 'high' ? expAll : 0n) << BigInt(mantBits)) | mantissa(all))
      }

      const sync = () => {
        const spec = FLOAT_SPECS[floatFmt]
        const info = decodeFloatBits(floatBits, spec)
        const shown = Object.is(info.value, -0) ? '-0' : String(info.value)
        value.value = shown
        const partOf = (i: number) => (i === spec.total - 1 ? 'is-sign' : i >= spec.mantBits ? 'is-exp' : 'is-mant')
        const names = { 'is-sign': L('符号', 'Sign'), 'is-exp': L('指数', 'Exponent'), 'is-mant': L('尾数', 'Mantissa') } as Record<string, string>
        const finite = info.state === 'Normal' || info.state === 'Subnormal' || info.state === 'Zero'
        const exponent = info.rawExp === 0 ? 1 - spec.bias : info.rawExp - spec.bias
        const lead = info.rawExp === 0 ? 0 : 1
        const states = {
          Normal: L('正规数', 'Normal'),
          Subnormal: L('非正规数', 'Subnormal'),
          Zero: L('零', 'Zero'),
          Infinity: L('无穷大', 'Infinity'),
          NaN: 'NaN',
        }

        const equals = (info.state === 'NaN' ? 'NaN' : minus(shown).replace('Infinity', '∞')) + (info.state === 'Subnormal' || info.state === 'Normal' ? '' : ` · ${states[info.state]}`)
        result.replaceChildren(
          finite
            ? power(`${info.sign ? '-' : '+'} (${lead} + ${info.mantBig} / 2^${spec.mantBits}) × 2^${exponent}  =  `)
            : '',
          el('strong', { text: equals }),
        )
        main.replaceChildren(
          bitGrid(
            spec.total,
            (i) => Number((floatBits >> BigInt(i)) & 1n),
            partOf,
            (i) => L(`${names[partOf(i)]}，第 ${i} 位`, `${names[partOf(i)]}, bit ${i}`),
            (i) => setBits(floatBits ^ (1n << BigInt(i))),
          ),
          facts([
            { name: L('符号 · 1 位', 'Sign · 1 bit'), mark: 'is-sign', value: String(info.sign) },
            {
              name: L(`指数 · ${spec.expBits} 位`, `Exponent · ${spec.expBits} bits`),
              mark: 'is-exp',
              value: String(info.rawExp),
              note: finite ? minus(`${info.rawExp || 1} - ${spec.bias} = ${exponent}`) : '',
            },
            {
              name: L(`尾数 · ${spec.mantBits} 位`, `Mantissa · ${spec.mantBits} bits`),
              mark: 'is-mant',
              value: String(info.mantBig),
            },
            { name: L('十六进制', 'Hexadecimal'), value: info.hex },
            {
              name: L('与下一个数的间隔', 'Gap to the next number'),
              value: finite ? minus((2 ** (exponent - spec.mantBits)).toExponential(2)) : '–',
            },
            { name: L('类别', 'Kind'), value: states[info.state] },
          ]),
          result,
        )
        const order = Array.from({ length: spec.total / 8 }, (_, i) => Number((floatBits >> BigInt(spec.total - 8 - i * 8)) & 0xffn))
        bytes.replaceChildren(byteOrders(order))
      }

      body.replaceChildren(
        form(
          field(L('格式', 'Format'), format),
          field(L('数值', 'Value'), value),
          examples([
            ['0.1', () => setValue(0.1)],
            [L('0.1 + 0.2（双精度）', '0.1 + 0.2 (double)'), () => setValue(0.1 + 0.2, 'fp64')],
            ['−0', () => setValue(-0)],
            [L('最小的非正规数', 'Smallest subnormal'), special('low', () => 1n)],
            [L('最大的数', 'Largest number'), () => {
              const { expBits, mantBits } = FLOAT_SPECS[floatFmt]
              setBits((((1n << BigInt(expBits)) - 1n) << BigInt(mantBits)) - 1n)
            }],
            [L('正无穷', 'Infinity'), special('high', () => 0n)],
            ['NaN', special('high', (all) => (all + 1n) >> 1n)],
          ]),
          gap(),
          button(L('上一个数', 'Previous number'), () => setBits(floatBits - 1n)),
          button(L('下一个数', 'Next number'), () => setBits(floatBits + 1n)),
          button(L('变号', 'Change sign'), () => setBits(floatBits ^ (1n << BigInt(FLOAT_SPECS[floatFmt].total - 1)))),
        ),
        main,
        bytes,
      )
      sync()
    }

    // ── 2. Two's Complement & Byte Order ──────────────────────────────────
    const renderInt = () => {
      const value = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 14, spellcheck: 'false' })
      const main = panel()
      const bytes = el('div')

      const read = () => {
        const unsigned = intWidth === 32 ? intVal >>> 0 : intVal & ((1 << intWidth) - 1)
        const top = 2 ** (intWidth - 1)
        return { unsigned, top, signed: unsigned >= top ? unsigned - 2 * top : unsigned }
      }
      const set = (next: number) => {
        intVal = next | 0
        sync()
      }
      value.addEventListener('change', () => {
        const next = Number(value.value.trim().replace('−', '-'))
        if (Number.isFinite(next)) set(next)
        else sync()
      })
      const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(intWidth / 4, '0')

      const sync = () => {
        const { unsigned, top, signed } = read()
        value.value = String(signed)
        const negative = unsigned >= top
        main.replaceChildren(
          bitGrid(
            intWidth,
            (i) => (unsigned >>> i) & 1,
            (i) => (i === intWidth - 1 ? 'is-sign' : 'is-exp'),
            (i) => L(`第 ${i} 位，权重 ${i === intWidth - 1 ? '−' : ''}${2 ** i}`, `Bit ${i}, weight ${i === intWidth - 1 ? '−' : ''}${2 ** i}`),
            (i) => set(unsigned ^ (1 << i)),
          ),
          facts([
            { name: L('最高位', 'Highest bit'), mark: 'is-sign', value: negative ? minus(-top) : '0' },
            { name: L('其余各位之和', 'Sum of the others'), mark: 'is-exp', value: String(unsigned % top) },
            { name: L('有符号', 'Signed'), value: minus(signed) },
            { name: L('无符号', 'Unsigned'), value: String(unsigned) },
            { name: L('十六进制', 'Hexadecimal'), value: hex(unsigned) },
          ]),
        )
        bytes.replaceChildren(byteOrders(Array.from({ length: intWidth / 8 }, (_, i) => (unsigned >>> (intWidth - 8 - i * 8)) & 0xff)))
      }

      body.replaceChildren(
        form(
          field(L('位宽', 'Width'), choice(L('位宽', 'Width'), [['8', '8'], ['16', '16'], ['32', '32']], String(intWidth) as '8' | '16' | '32', (width) => {
            intWidth = Number(width) as 8 | 16 | 32
            sync()
          })),
          field(L('数值', 'Value'), value),
          examples([
            ['−42', () => set(-42)],
            ['−1', () => set(-1)],
            [L('最大的数', 'Largest number'), () => set(read().top - 1)],
            [L('最小的数', 'Smallest number'), () => set(read().top)],
            ['0x12345678', () => set(0x12345678)],
            ['0xDEADBEEF', () => set(0xdeadbeef)],
          ]),
          gap(),
          button(L('按位取反', 'Invert bits'), () => set(~read().unsigned)),
          button(L('加 1', 'Add 1'), () => set(read().unsigned + 1)),
          button(L('左移', 'Shift left'), () => set(read().unsigned << 1)),
          button(L('算术右移', 'Shift right (signed)'), () => set(read().signed >> 1)),
        ),
        main,
        bytes,
      )
      sync()
    }

    // ── 3. Struct Layout ──────────────────────────────────────────────────
    const renderStruct = () => {
      interface Cell { label: string; color?: string; title: string }
      const cells: Cell[] = []
      const offsets: number[] = []
      let maxAlign = 1
      let used = 0
      const pad = (align: number, why: string) => {
        while (cells.length % align) cells.push({ label: '', title: why })
      }
      for (const f of fields) {
        const spec = FIELD_TYPES[f.typeIdx]
        const align = packed ? 1 : spec.align
        maxAlign = Math.max(maxAlign, align)
        pad(align, L(`填充：${f.name} 要从 ${align} 的倍数开始`, `Padding: ${f.name} has to start at a multiple of ${align}`))
        offsets.push(cells.length)
        for (let i = 0; i < spec.size; i++) cells.push({ label: i ? '' : f.name, color: spec.color, title: `${f.name} · ${spec.name}` })
        used += spec.size
      }
      pad(maxAlign, L(`尾部填充：总大小要是 ${maxAlign} 的倍数`, `Tail padding: the size has to be a multiple of ${maxAlign}`))
      const wasted = cells.length - used

      const typeName = (index: number) => FIELD_TYPES[index].name
      const newType = select(FIELD_TYPES.map((spec, i) => [String(i), `${spec.name} · ${L(`${spec.size} 字节`, spec.size === 1 ? '1 byte' : `${spec.size} bytes`)}`] as const), '3', () => {})
      const move = (from: number, to: number) => {
        ;[fields[from], fields[to]] = [fields[to], fields[from]]
        renderStruct()
      }
      const act = (label: string, icon: string, disabled: boolean, run: () => void) => {
        const node = el('button', { type: 'button', class: 'mdr-icon-btn', title: label, 'aria-label': label, disabled, text: icon })
        node.addEventListener('click', run)
        return node
      }
      const list = el(
        'ol',
        { class: 'lab-fields' },
        fields.map((f, i) =>
          el('li', {}, [
            el('i', { class: 'lab-mark', style: `background:${FIELD_TYPES[f.typeIdx].color}` }),
            el('b', { text: f.name }),
            el('span', { text: typeName(f.typeIdx) }),
            el('span', { class: 'lab-fields-offset', text: L(`从 ${offsets[i]} 开始`, `at ${offsets[i]}`) }),
            act(L('上移', 'Move up'), '↑', i === 0, () => move(i, i - 1)),
            act(L('下移', 'Move down'), '↓', i === fields.length - 1, () => move(i, i + 1)),
            act(L('删除', 'Remove'), '×', false, () => {
              fields.splice(i, 1)
              renderStruct()
            }),
          ]),
        ),
      )
      const map = el('div', { class: 'lab-memory' })
      map.append(el('span'), ...Array.from({ length: 8 }, (_, i) => el('span', { text: `+${i}` })))
      cells.forEach((cell, i) => {
        if (i % 8 === 0) map.append(el('span', { text: String(i) }))
        map.append(el('div', { class: cell.color ? 'is-field' : 'is-padding', style: cell.color ? `background:${cell.color}` : undefined, title: cell.title, text: cell.label }))
      })

      body.replaceChildren(
        form(
          field(L('新字段', 'New field'), newType),
          button(L('添加', 'Add'), () => {
            const id = Math.max(0, ...fields.map((f) => f.id)) + 1
            fields.push({ id, name: `f${id}`, typeIdx: Number(newType.value) })
            renderStruct()
          }),
          gap(),
          toggle(L('取消对齐（pack(1)）', 'No alignment (pack(1))'), packed, (on) => {
            packed = on
            renderStruct()
          }),
          button(L('从大到小排列', 'Sort, largest first'), () => {
            fields.sort((a, b) => FIELD_TYPES[b.typeIdx].align - FIELD_TYPES[a.typeIdx].align)
            renderStruct()
          }, 'filled'),
        ),
        split(
          panel(heading(L('字段，按声明顺序', 'Fields, in order')), list),
          panel(
            facts([
              { name: L('结构体大小', 'Size of the struct'), value: L(`${cells.length} 字节`, `${cells.length} bytes`) },
              { name: L('真正的数据', 'Data in it'), value: L(`${used} 字节`, `${used} bytes`) },
              {
                name: L('填充浪费', 'Lost to padding'),
                value: L(`${wasted} 字节`, `${wasted} bytes`) + (wasted ? L(`（${Math.round((wasted / cells.length) * 100)}%）`, ` (${Math.round((wasted / cells.length) * 100)}%)`) : ''),
                tone: wasted ? 'bad' : 'good',
              },
              { name: L('对齐到', 'Aligned to'), value: L(`${maxAlign} 字节`, maxAlign === 1 ? '1 byte' : `${maxAlign} bytes`) },
            ]),
            map,
          ),
          'right',
        ),
      )
    }

    // ── 4. Text Encoding ──────────────────────────────────────────────────
    const renderUtf = () => {
      const typed = el('input', { class: 'mdr-input lab-input-sm', value: text, spellcheck: 'false' })
      const characters = el('div')
      const totals = el('div')
      const garbled = el('div')
      const use = (next: string) => {
        text = next
        typed.value = next
        sync()
      }
      typed.addEventListener('input', () => {
        text = typed.value
        sync()
      })

      const syncGarbled = () => {
        const bytes = encodeBytes(text, writtenAs)
        const read = decodeBytes(bytes, readAs)
        garbled.replaceChildren(
          facts([
            { name: L('存下的字节', 'Bytes on disk'), value: hexBytes(bytes) },
            { name: L('读出来的文字', 'Text that is read'), value: read, tone: read === text ? 'good' : 'bad' },
          ]),
        )
      }
      const sync = () => {
        const chars = Array.from(text)
        const size = (encoding: Parameters<typeof encodeBytes>[1]) => L(`${encodeBytes(text, encoding).length} 字节`, `${encodeBytes(text, encoding).length} bytes`)
        totals.replaceChildren(
          facts([
            { name: L('字符', 'Characters'), value: String(chars.length) },
            { name: 'UTF-8', value: size('utf-8') },
            { name: 'UTF-16', value: size('utf-16le') },
            { name: 'GBK', value: size('gbk') },
          ]),
        )
        characters.replaceChildren(
          table(
            [L('字符', 'Character'), L('码点', 'Code point'), 'UTF-8', 'UTF-16LE', 'GBK'],
            chars.map((ch) => {
              const code = ch.codePointAt(0)!
              const inGbk = code < 0x80 || getGbkEncodeMap().has(ch)
              return [
                el('span', { class: 'lab-char', text: ch === ' ' ? '␣' : ch }),
                `U+${code.toString(16).toUpperCase().padStart(4, '0')}`,
                hexBytes(encodeBytes(ch, 'utf-8')),
                hexBytes(encodeBytes(ch, 'utf-16le')),
                inGbk ? hexBytes(encodeBytes(ch, 'gbk')) : L('没有，存成 ?', 'None, saved as ?'),
              ]
            }),
          ),
        )
        syncGarbled()
      }

      body.replaceChildren(
        el('div', { class: 'lab-form' }, [
          el('label', { class: 'lab-field is-wide' }, [el('span', { class: 'lab-field-name', text: L('文字', 'Text') }), typed]),
          examples([
            [DEFAULT_TEXT, () => use(DEFAULT_TEXT)],
            ['é ñ ü', () => use('é ñ ü')],
            ['CSAPP · 0xCAFE', () => use('CSAPP · 0xCAFE')],
          ]),
        ]),
        split(
          panel(
            totals,
            characters,
          ),
          panel(
            heading(L('乱码是怎么来的', 'Where garbled text comes from')),
            form(
              field(L('存成', 'Saved as'), select([['utf-8', 'UTF-8'], ['gbk', 'GBK'], ['utf-16le', 'UTF-16LE']], writtenAs, (next) => {
                writtenAs = next
                syncGarbled()
              })),
              field(L('当成', 'Read as'), select([['gbk', 'GBK'], ['windows-1252', 'Windows-1252'], ['utf-8', 'UTF-8'], ['shift-jis', 'Shift-JIS']], readAs, (next) => {
                readAs = next
                syncGarbled()
              })),
            ),
            garbled,
          ),
          'left',
        ),
      )
      sync()
    }

    const render = () => ({ ieee: renderIeee, int: renderInt, struct: renderStruct, utf: renderUtf })[activeSub]()
    ctx.showTabs<BitsSub>(
      [
        { id: 'ieee', title: L('浮点数', 'Floating point'), hint: L('点任意一位把它翻转，看符号、指数和尾数怎样拼成一个小数。', 'Click a bit to flip it, and see how sign, exponent and mantissa make a number.') },
        { id: 'int', title: L('整数与字节序', 'Integers & byte order'), hint: L('负数用补码表示：最高位的权重是负的，其余各位照常相加。', 'Negative numbers are in two’s complement: the highest bit counts as negative, the others as usual.') },
        { id: 'struct', title: L('结构体对齐', 'Struct layout'), hint: L('编译器会在字段之间填空，让每个字段对齐。换个顺序，看能省下多少字节。', 'Compilers leave gaps to align each field. Change the order, and see how many bytes it saves.') },
        { id: 'utf', title: L('字符编码', 'Text encoding'), hint: L('同一段文字，不同的编码存成不同的字节；用错编码去读，就成了乱码。', 'Each encoding saves the same text as other bytes. Read with the wrong one, it is garbled.') },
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
        setDefaults()
        render()
      },
    }
  },
}
