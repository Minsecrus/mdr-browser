/**
 * Module 1: Data Representation & Low-Level Encoding
 * - IEEE-754 Bit-Flipper (FP16 / BF16 / FP32 / FP64)
 * - Two's Complement & Endianness Byte Viewer
 * - C/Rust Struct Memory Padding Visualizer (live reorder & shrink)
 * - UTF-8 / UTF-16 / GBK Byte & Mojibake Decoder
 */

import { createSubTabs, el, escHtml, type LabContext, type LabModuleDefinition, type LabModuleInstance } from '../shared'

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
  fp16: { id: 'fp16', label: 'FP16 (half)', total: 16, expBits: 5, mantBits: 10, bias: 15 },
  bf16: { id: 'bf16', label: 'BF16 (bfloat16)', total: 16, expBits: 8, mantBits: 7, bias: 127 },
  fp32: { id: 'fp32', label: 'FP32 (float)', total: 32, expBits: 8, mantBits: 23, bias: 127 },
  fp64: { id: 'fp64', label: 'FP64 (double)', total: 64, expBits: 11, mantBits: 52, bias: 1023 },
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
  // FP16 IEEE-754 binary16
  dv.setFloat32(0, val, false)
  const u32 = dv.getUint32(0, false)
  const sign = (u32 >>> 16) & 0x8000
  const exp32 = (u32 >>> 23) & 0xff
  const frac32 = u32 & 0x7fffff
  if (exp32 === 0xff) {
    return BigInt(sign | 0x7c00 | (frac32 ? Math.max(1, frac32 >>> 13) : 0))
  }
  const exp16 = exp32 - 127 + 15
  if (exp16 >= 31) return BigInt(sign | 0x7c00)
  if (exp16 <= 0) {
    if (exp16 < -10) return BigInt(sign)
    const mant = (frac32 | 0x800000) >>> (14 - exp16)
    return BigInt(sign | (mant & 0x3ff))
  }
  const mant = (frac32 + 0x1000) >>> 13
  return BigInt(sign | (exp16 << 10) | (mant & 0x3ff))
}

function decodeFloatBits(bits: bigint, spec: FloatSpec): {
  sign: number
  rawExp: number
  mantBig: bigint
  state: 'Normal' | 'Subnormal' | 'Zero' | 'Infinity' | 'NaN'
  value: number
  exactFormula: string
  hex: string
  ulp: string
} {
  const total = BigInt(spec.total)
  const mantMask = (1n << BigInt(spec.mantBits)) - 1n
  const expMask = (1n << BigInt(spec.expBits)) - 1n
  const maxExp = Number(expMask)

  const sign = Number((bits >> (total - 1n)) & 1n)
  const rawExp = Number((bits >> BigInt(spec.mantBits)) & expMask)
  const mantBig = bits & mantMask
  const hex = '0x' + bits.toString(16).toUpperCase().padStart(spec.total / 4, '0')
  const signStr = sign ? '-' : '+'

  if (rawExp === maxExp) {
    if (mantBig === 0n) {
      return {
        sign,
        rawExp,
        mantBig,
        state: 'Infinity',
        value: sign ? -Infinity : Infinity,
        exactFormula: `${signStr}∞`,
        hex,
        ulp: '∞',
      }
    }
    return {
      sign,
      rawExp,
      mantBig,
      state: 'NaN',
      value: NaN,
      exactFormula: `NaN (payload 0x${mantBig.toString(16)})`,
      hex,
      ulp: 'NaN',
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
        exactFormula: `${signStr}0`,
        hex,
        ulp: `2^${1 - spec.bias - spec.mantBits}`,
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
      exactFormula: `${signStr}(0 + ${mantBig.toString()}/2^${spec.mantBits}) × 2^${exp}`,
      hex,
      ulp: Math.pow(2, exp - spec.mantBits).toExponential(2),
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
    exactFormula: `${signStr}(1 + ${mantBig.toString()}/2^${spec.mantBits}) × 2^${exp}`,
    hex,
    ulp: Math.pow(2, exp - spec.mantBits).toExponential(2),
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

// ── Module Mount ────────────────────────────────────────────────────────────

export const bitsModule: LabModuleDefinition = {
  id: 'bits',
  titleEn: 'Bits & Data',
  titleZh: '数据表示',
  aliases: ['bits', 'ieee', 'ieee754', 'float', 'endian', 'struct', 'padding', 'utf', 'utf8', 'gbk'],
  iconSvg:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="13" width="7" height="7" rx="1.5"/><path d="M17.5 13v7M14 16.5h7"/></svg>',
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: BitsSub = 'ieee'
    if (ctx.initialSub === 'int' || ctx.initialSub === 'struct' || ctx.initialSub === 'utf') {
      activeSub = ctx.initialSub
    } else if (ctx.initialInput && /[^\x00-\x7f]/.test(ctx.initialInput)) {
      activeSub = 'utf'
    }

    // State: IEEE-754
    let floatFmt: FloatFmt = 'fp32'
    let floatBits: bigint = numberToBits(
      ctx.initialInput && Number.isFinite(Number(ctx.initialInput)) ? Number(ctx.initialInput) : 0.1,
      'fp32',
    )

    // State: Int & Endianness
    let intWidth: 8 | 16 | 32 = 32
    let intVal = -42

    // State: Struct Padding
    let nextFieldId = 10
    let packed = false
    let fields: StructField[] = [
      { id: 1, name: 'tag', typeIdx: 0 },
      { id: 2, name: 'timestamp', typeIdx: 5 },
      { id: 3, name: 'flags', typeIdx: 1 },
      { id: 4, name: 'count', typeIdx: 3 },
      { id: 5, name: 'port', typeIdx: 2 },
    ]

    // State: UTF / GBK
    let utfText = ctx.initialInput && isNaN(Number(ctx.initialInput)) ? ctx.initialInput : '你好 Hello 🚀'
    let mojibakeSrc: 'utf-8' | 'gbk' | 'utf-16le' = 'utf-8'
    let mojibakeDst: 'gbk' | 'windows-1252' | 'utf-8' | 'shift-jis' = 'gbk'

    const bodyEl = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })

    const render = () => {
      ctx.timeline.clear()
      bodyEl.innerHTML = ''
      if (activeSub === 'ieee') renderIeee()
      else if (activeSub === 'int') renderInt()
      else if (activeSub === 'struct') renderStruct()
      else renderUtf()
    }

    // ── 1. IEEE-754 ───────────────────────────────────────────────────────
    const renderIeee = () => {
      bodyEl.innerHTML = ''

      const ctrl = el('div', { class: 'lab-box' })
      const topRow = el('div', { class: 'lab-toolbar' })
      const ieeeDynWrap = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
      const memBox = el('div', { class: 'lab-grid-2' })

      const fmtSel = el('select', { class: 'mdr-select lab-select-sm' }) as HTMLSelectElement
      for (const s of Object.values(FLOAT_SPECS)) {
        const opt = el('option', { value: s.id, text: s.label })
        if (s.id === floatFmt) opt.selected = true
        fmtSel.appendChild(opt)
      }

      const valInput = el('input', {
        class: 'mdr-input lab-input-sm mdr-mono',
        placeholder: '0.1 / NaN / Infinity',
        style: 'width:190px',
      }) as HTMLInputElement

      const syncIeee = () => {
        const spec = FLOAT_SPECS[floatFmt]
        const info = decodeFloatBits(floatBits, spec)
        valInput.value = Object.is(info.value, -0) ? '-0' : String(info.value)

        ieeeDynWrap.innerHTML = ''
        const bitsWrap = el('div', { class: 'lab-bits-row' })
        for (let i = spec.total - 1; i >= 0; i--) {
          const bit = Number((floatBits >> BigInt(i)) & 1n)
          const role =
            i === spec.total - 1
              ? 'sign'
              : i >= spec.mantBits
                ? 'exp'
                : 'mant'
          const btn = el('button', {
            class: `lab-bit lab-bit-${role}${bit === 0 ? ' lab-bit-zero' : ''}`,
            title: `Bit ${i} (${role})`,
          })
          btn.innerHTML = `<span>${bit}</span><span class="lab-bit-idx">${i}</span>`
          btn.addEventListener('click', () => {
            floatBits ^= 1n << BigInt(i)
            syncIeee()
          })
          bitsWrap.appendChild(btn)
          if (i === spec.total - 1 || i === spec.mantBits) {
            bitsWrap.appendChild(el('span', { style: 'width:6px;' }))
          }
        }

        const legend = el('div', { class: 'lab-toolbar' }, [
          el('span', { class: 'lab-tag err', text: `Sign (1b): ${info.sign}` }),
          el('span', { class: 'lab-tag pri', text: `Exp (${spec.expBits}b): ${info.rawExp} (bias ${spec.bias})` }),
          el('span', { class: 'lab-tag', text: `Mantissa (${spec.mantBits}b)` }),
          el('span', {
            class: `lab-tag ${info.state === 'Normal' ? 'ok' : info.state === 'Subnormal' ? 'warn' : 'err'}`,
            text: info.state,
          }),
        ])

        const kv = el('div', { class: 'lab-kv-grid' })
        const kvs: [string, string][] = [
          ['Decimal', Object.is(info.value, -0) ? '-0' : String(info.value)],
          ['Hex', info.hex],
          ['Exponent', info.state === 'Normal' ? `2^${info.rawExp - spec.bias}` : info.state === 'Subnormal' ? `2^${1 - spec.bias}` : info.state],
          ['ULP Spacing', info.ulp],
          ['Formula', info.exactFormula],
        ]
        for (const [k, v] of kvs) {
          kv.appendChild(
            el('div', { class: 'lab-kv' }, [
              el('span', { class: 'lab-kv-label', text: k }),
              el('span', { class: 'lab-kv-val', text: v, title: v }),
            ]),
          )
        }
        ieeeDynWrap.append(legend, bitsWrap, kv)

        const byteCount = spec.total / 8
        const bytesBE: number[] = []
        for (let i = byteCount - 1; i >= 0; i--) {
          bytesBE.push(Number((floatBits >> BigInt(i * 8)) & 0xffn))
        }
        const bytesLE = [...bytesBE].reverse()
        memBox.replaceChildren(
          renderByteCard('Little-Endian (x86 / ARM / RV32)', bytesLE),
          renderByteCard('Big-Endian (Network Order)', bytesBE),
        )
      }

      // What-if quick step controls
      const whatIf = el('div', { class: 'lab-toolbar' })
      const mkBtn = (label: string, fn: () => void) => {
        const b = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: label })
        b.addEventListener('click', fn)
        return b
      }
      whatIf.append(
        mkBtn('-1 ULP', () => {
          const mask = (1n << BigInt(FLOAT_SPECS[floatFmt].total)) - 1n
          floatBits = (floatBits - 1n) & mask
          syncIeee()
        }),
        mkBtn('+1 ULP', () => {
          const mask = (1n << BigInt(FLOAT_SPECS[floatFmt].total)) - 1n
          floatBits = (floatBits + 1n) & mask
          syncIeee()
        }),
        mkBtn('Flip Sign', () => {
          floatBits ^= 1n << BigInt(FLOAT_SPECS[floatFmt].total - 1)
          syncIeee()
        }),
      )
      ctx.timeline.setWhatIf(whatIf)

      fmtSel.addEventListener('change', () => {
        const curVal = decodeFloatBits(floatBits, FLOAT_SPECS[floatFmt]).value
        floatFmt = fmtSel.value as FloatFmt
        floatBits = numberToBits(curVal, floatFmt)
        syncIeee()
      })

      const applyVal = () => {
        const spec = FLOAT_SPECS[floatFmt]
        const raw = valInput.value.trim()
        if (/^0x[0-9a-f]+$/i.test(raw)) {
          floatBits = BigInt(raw) & ((1n << BigInt(spec.total)) - 1n)
        } else {
          const n = raw === '-0' ? -0 : Number(raw)
          floatBits = numberToBits(n, floatFmt)
        }
        syncIeee()
      }
      valInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) applyVal()
      })
      const setBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Set' })
      setBtn.addEventListener('click', applyVal)

      topRow.append(fmtSel, valInput, setBtn)

      const presets: [string, () => void][] = [
        ['0.1', () => (floatBits = numberToBits(0.1, floatFmt))],
        ['0.1+0.2', () => (floatBits = numberToBits(0.1 + 0.2, floatFmt))],
        ['-0', () => (floatBits = 1n << BigInt(FLOAT_SPECS[floatFmt].total - 1))],
        ['Subnormal', () => (floatBits = 1n)],
        [
          '+Inf',
          () => {
            const s = FLOAT_SPECS[floatFmt]
            floatBits = ((1n << BigInt(s.expBits)) - 1n) << BigInt(s.mantBits)
          },
        ],
        [
          'NaN',
          () => {
            const s = FLOAT_SPECS[floatFmt]
            floatBits = (((1n << BigInt(s.expBits)) - 1n) << BigInt(s.mantBits)) | 1n
          },
        ],
        [
          'Max',
          () => {
            const s = FLOAT_SPECS[floatFmt]
            floatBits = (((1n << BigInt(s.expBits)) - 2n) << BigInt(s.mantBits)) | ((1n << BigInt(s.mantBits)) - 1n)
          },
        ],
      ]
      for (const [label, fn] of presets) {
        const chip = el('button', { class: 'mdr-chip', style: 'height:26px;font-size:11.5px;', text: label })
        chip.addEventListener('click', () => {
          fn()
          syncIeee()
        })
        topRow.appendChild(chip)
      }

      ctrl.append(topRow, ieeeDynWrap)
      bodyEl.append(ctrl, memBox)
      syncIeee()
    }

    const renderByteCard = (title: string, bytes: number[]) => {
      const box = el('div', { class: 'lab-box' })
      box.appendChild(el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: title })]))
      const row = el('div', { class: 'lab-toolbar' })
      bytes.forEach((b, idx) => {
        const cell = el('div', {
          class: 'lab-kv',
          style: 'min-width:62px;align-items:center;padding:6px 8px;',
        })
        cell.innerHTML = `<span class="lab-kv-label">+0x0${idx}</span><span class="lab-kv-val">0x${b.toString(16).toUpperCase().padStart(2, '0')}</span><span class="lab-kv-label mdr-mono">${b.toString(2).padStart(8, '0')}</span>`
        row.appendChild(cell)
      })
      box.appendChild(row)
      return box
    }

    // ── 2. Two's Complement & Endianness ──────────────────────────────────
    const renderInt = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''

      const getIntState = () => {
        const mask = intWidth === 32 ? 0xffffffff : (1 << intWidth) - 1
        const unsigned = (intVal >>> 0) & mask
        const signBit = 1 << (intWidth - 1)
        const signed = (unsigned & signBit) !== 0 ? unsigned - Math.pow(2, intWidth) : unsigned
        return { mask, unsigned, signed }
      }

      const box = el('div', { class: 'lab-box' })
      const row = el('div', { class: 'lab-toolbar' })
      const intDynWrap = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
      const memBox = el('div', { class: 'lab-grid-2' })

      const widthChips: [8 | 16 | 32, HTMLButtonElement][] = []
      for (const w of [8, 16, 32] as const) {
        const btn = el('button', {
          class: `mdr-chip${intWidth === w ? ' selected' : ''}`,
          text: `${w}-bit`,
        }) as HTMLButtonElement
        widthChips.push([w, btn])
        row.appendChild(btn)
      }

      const inp = el('input', {
        class: 'mdr-input lab-input-sm mdr-mono',
        style: 'width:150px',
      }) as HTMLInputElement

      const syncInt = () => {
        const { mask, unsigned, signed } = getIntState()
        widthChips.forEach(([w, btn]) => btn.classList.toggle('selected', intWidth === w))
        inp.value = String(signed)

        intDynWrap.innerHTML = ''
        const bitsWrap = el('div', { class: 'lab-bits-row' })
        for (let i = intWidth - 1; i >= 0; i--) {
          const bit = (unsigned >>> i) & 1
          const role = i === intWidth - 1 ? 'sign' : 'exp'
          const b = el('button', {
            class: `lab-bit lab-bit-${role}${bit === 0 ? ' lab-bit-zero' : ''}`,
            title: i === intWidth - 1 ? `Sign weight -2^${i}` : `Weight +2^${i}`,
          })
          b.innerHTML = `<span>${bit}</span><span class="lab-bit-idx">${i}</span>`
          b.addEventListener('click', () => {
            intVal = (getIntState().unsigned ^ (1 << i)) | 0
            syncInt()
          })
          bitsWrap.appendChild(b)
          if (i > 0 && i % 4 === 0) bitsWrap.appendChild(el('span', { style: 'width:5px;' }))
        }

        const kv = el('div', { class: 'lab-kv-grid' })
        const kvs: [string, string][] = [
          ['Signed (Two’s Comp)', String(signed)],
          ['Unsigned', String(unsigned >>> 0)],
          ['Hex', '0x' + (unsigned >>> 0).toString(16).toUpperCase().padStart(intWidth / 4, '0')],
          ['Bitwise ~x', '0x' + (((~unsigned) >>> 0) & mask).toString(16).toUpperCase().padStart(intWidth / 4, '0')],
        ]
        for (const [k, v] of kvs) {
          kv.appendChild(
            el('div', { class: 'lab-kv' }, [
              el('span', { class: 'lab-kv-label', text: k }),
              el('span', { class: 'lab-kv-val', text: v }),
            ]),
          )
        }
        intDynWrap.append(bitsWrap, kv)

        const byteCount = intWidth / 8
        const be: number[] = []
        for (let i = byteCount - 1; i >= 0; i--) be.push((unsigned >>> (i * 8)) & 0xff)
        const le = [...be].reverse()
        memBox.replaceChildren(
          renderByteCard('Little-Endian Memory', le),
          renderByteCard('Big-Endian Memory', be),
        )
      }

      widthChips.forEach(([w, btn]) => {
        btn.addEventListener('click', () => {
          intWidth = w
          syncInt()
        })
      })

      const applyIntInput = () => {
        const parsed = Number(inp.value.trim())
        if (Number.isFinite(parsed)) {
          intVal = parsed | 0
          syncInt()
        }
      }
      inp.addEventListener('change', applyIntInput)
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) applyIntInput()
      })

      const negBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Negate (~x+1)' })
      negBtn.addEventListener('click', () => {
        intVal = (-getIntState().signed) | 0
        syncInt()
      })
      const notBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Bitwise ~x' })
      notBtn.addEventListener('click', () => {
        intVal = (~getIntState().unsigned) | 0
        syncInt()
      })
      const shlBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '<< 1' })
      shlBtn.addEventListener('click', () => {
        intVal = (getIntState().unsigned << 1) | 0
        syncInt()
      })
      const sarBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '>> 1 (arith)' })
      sarBtn.addEventListener('click', () => {
        intVal = (getIntState().signed >> 1) | 0
        syncInt()
      })

      row.append(inp, negBtn, notBtn, shlBtn, sarBtn)
      box.append(row, intDynWrap)
      bodyEl.append(box, memBox)
      syncInt()
    }

    // ── 3. C/Rust Struct Memory Padding ───────────────────────────────────
    const renderStruct = () => {
      const whatIf = el('div', { class: 'lab-toolbar' })
      const packBtn = el('button', {
        class: `mdr-chip${packed ? ' selected' : ''}`,
        text: '#pragma pack(1)',
      })
      packBtn.addEventListener('click', () => {
        packed = !packed
        renderStruct()
      })
      const optBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Auto-Pack Fields' })
      optBtn.addEventListener('click', () => {
        fields.sort((a, b) => FIELD_TYPES[b.typeIdx].align - FIELD_TYPES[a.typeIdx].align)
        renderStruct()
      })
      whatIf.append(packBtn, optBtn)
      ctx.timeline.setWhatIf(whatIf)

      bodyEl.innerHTML = ''

      // Compute memory layout
      let offset = 0
      let maxAlign = 1
      let dataBytes = 0
      const cells: { kind: 'field' | 'pad'; label: string; color: string; offset: number; fieldId?: number }[] = []
      const fieldOffsets: { field: StructField; offset: number; size: number; align: number }[] = []

      for (const f of fields) {
        const spec = FIELD_TYPES[f.typeIdx]
        const effAlign = packed ? 1 : spec.align
        maxAlign = Math.max(maxAlign, effAlign)
        const rem = offset % effAlign
        if (rem !== 0) {
          const pad = effAlign - rem
          for (let p = 0; p < pad; p++) {
            cells.push({ kind: 'pad', label: 'PAD', color: '', offset: offset++ })
          }
        }
        fieldOffsets.push({ field: f, offset, size: spec.size, align: effAlign })
        for (let b = 0; b < spec.size; b++) {
          cells.push({
            kind: 'field',
            label: b === 0 ? f.name : '·',
            color: spec.color,
            offset: offset++,
            fieldId: f.id,
          })
        }
        dataBytes += spec.size
      }

      // Tail padding
      const tailRem = offset % maxAlign
      if (tailRem !== 0) {
        const pad = maxAlign - tailRem
        for (let p = 0; p < pad; p++) {
          cells.push({ kind: 'pad', label: 'TAIL', color: '', offset: offset++ })
        }
      }

      const totalSize = offset
      const padBytes = totalSize - dataBytes
      const wastePct = totalSize > 0 ? ((padBytes / totalSize) * 100).toFixed(1) : '0.0'

      const grid = el('div', { class: 'lab-grid-side-main' })

      // Left: Editable Field Order
      const leftBox = el('div', { class: 'lab-box' })
      const addRow = el('div', { class: 'lab-toolbar' })
      const typeSel = el('select', { class: 'mdr-select lab-select-sm', style: 'flex:1' })
      FIELD_TYPES.forEach((ft, idx) => {
        typeSel.appendChild(el('option', { value: String(idx), text: `${ft.name} (${ft.size}B)` }))
      })
      const addBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: '+ Field' })
      addBtn.addEventListener('click', () => {
        fields.push({ id: nextFieldId++, name: `f${fields.length}`, typeIdx: Number(typeSel.value) })
        renderStruct()
      })
      addRow.append(typeSel, addBtn)
      leftBox.appendChild(addRow)

      const list = el('div', { style: 'display:flex;flex-direction:column;gap:5px;' })
      fields.forEach((f, idx) => {
        const spec = FIELD_TYPES[f.typeIdx]
        const info = fieldOffsets[idx]
        const item = el('div', {
          class: 'mdr-between',
          style: 'padding:5px 8px;border-radius:10px;background:var(--md-sys-color-surface-container);gap:6px;',
        })
        const left = el('div', { class: 'mdr-row', style: 'gap:7px;min-width:0;' })
        left.innerHTML = `<span style="width:10px;height:10px;border-radius:3px;background:${spec.color};flex:none;"></span><span class="mdr-mono" style="font-size:12px;font-weight:600;">${escHtml(f.name)}</span><span class="lab-tag">${spec.name.split(' ')[0]} · +${info.offset}</span>`
        const acts = el('div', { class: 'mdr-row', style: 'gap:2px;' })
        const up = el('button', { class: 'mdr-icon-btn', style: 'width:24px;height:24px;font-size:12px;', text: '↑', disabled: idx === 0 })
        up.addEventListener('click', () => {
          ;[fields[idx - 1], fields[idx]] = [fields[idx], fields[idx - 1]]
          renderStruct()
        })
        const dn = el('button', { class: 'mdr-icon-btn', style: 'width:24px;height:24px;font-size:12px;', text: '↓', disabled: idx === fields.length - 1 })
        dn.addEventListener('click', () => {
          ;[fields[idx + 1], fields[idx]] = [fields[idx], fields[idx + 1]]
          renderStruct()
        })
        const rm = el('button', { class: 'mdr-icon-btn', style: 'width:24px;height:24px;font-size:12px;', text: '×' })
        rm.addEventListener('click', () => {
          fields = fields.filter((x) => x.id !== f.id)
          renderStruct()
        })
        acts.append(up, dn, rm)
        item.append(left, acts)
        list.appendChild(item)
      })
      leftBox.appendChild(list)

      // Right: Byte Layout Map + KPIs
      const rightBox = el('div', { class: 'lab-box' })
      const kv = el('div', { class: 'lab-kv-grid' }, [
        el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'sizeof(S)' }), el('span', { class: 'lab-kv-val', text: `${totalSize} B` })]),
        el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'alignof(S)' }), el('span', { class: 'lab-kv-val', text: `${maxAlign} B` })]),
        el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Payload' }), el('span', { class: 'lab-kv-val', text: `${dataBytes} B` })]),
        el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Padding' }), el('span', { class: 'lab-kv-val', style: padBytes > 0 ? 'color:var(--md-sys-color-error);' : 'color:var(--md-sys-color-success);', text: `${padBytes} B (${wastePct}%)` })]),
      ])
      rightBox.appendChild(kv)

      const stride = Math.max(4, Math.min(8, maxAlign === 1 ? 8 : maxAlign))
      const mapEl = el('div', {
        style: `display:grid;grid-template-columns:46px repeat(${stride}, minmax(0, 1fr));gap:4px;align-items:center;`,
      })
      // Column header
      mapEl.appendChild(el('span', { class: 'lab-kv-label mdr-mono', text: 'Off' }))
      for (let c = 0; c < stride; c++) {
        mapEl.appendChild(el('span', { class: 'lab-kv-label mdr-mono', style: 'text-align:center;', text: `+${c}` }))
      }

      for (let r = 0; r < cells.length; r += stride) {
        mapEl.appendChild(el('span', { class: 'lab-kv-label mdr-mono', text: `0x${r.toString(16).padStart(2, '0')}` }))
        for (let c = 0; c < stride; c++) {
          const cell = cells[r + c]
          if (!cell) {
            mapEl.appendChild(el('div'))
            continue
          }
          const tile = el('div', {
            class: 'mdr-mono',
            title: cell.kind === 'pad' ? `Offset ${cell.offset}: Padding byte` : `Offset ${cell.offset}: ${cell.label}`,
            style:
              cell.kind === 'pad'
                ? 'height:34px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-size:10.5px;border:1px dashed var(--md-sys-color-outline);color:var(--md-sys-color-on-surface-variant);background:repeating-linear-gradient(45deg,transparent,transparent 4px,color-mix(in srgb,var(--md-sys-color-error) 12%,transparent) 4px,color-mix(in srgb,var(--md-sys-color-error) 12%,transparent) 8px);'
                : `height:34px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:#fff;background:${cell.color};overflow:hidden;text-overflow:ellipsis;padding:0 3px;`,
            text: cell.label,
          })
          mapEl.appendChild(tile)
        }
      }
      rightBox.appendChild(mapEl)

      grid.append(leftBox, rightBox)
      bodyEl.appendChild(grid)
    }

    // ── 4. UTF-8 / UTF-16 / GBK & Mojibake ────────────────────────────────
    const renderUtf = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''

      const box = el('div', { class: 'lab-box' })
      const inpRow = el('div', { class: 'lab-toolbar' })
      const inp = el('input', {
        class: 'mdr-input lab-input-sm',
        value: utfText,
        style: 'flex:1;min-width:220px;',
        placeholder: 'Input text...',
      })
      inp.addEventListener('input', () => {
        utfText = inp.value
        renderUtfTables()
      })
      inpRow.append(inp)
      for (const sample of ['你好 Hello 🚀', '锟斤拷烫烫烫', 'CSAPP · 0xCAFE']) {
        const chip = el('button', { class: 'mdr-chip', style: 'height:26px;font-size:11.5px;', text: sample })
        chip.addEventListener('click', () => {
          utfText = sample
          inp.value = sample
          renderUtfTables()
        })
        inpRow.appendChild(chip)
      }
      box.appendChild(inpRow)

      const tablesWrap = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })

      // Mojibake Lab (mounted once so select controls keep focus across changes)
      const mojiBox = el('div', { class: 'lab-box', style: 'background:var(--md-sys-color-surface-container);' })
      const mRow = el('div', { class: 'lab-toolbar' })
      const srcSel = el('select', { class: 'mdr-select lab-select-sm' }) as HTMLSelectElement
      for (const enc of ['utf-8', 'gbk', 'utf-16le'] as const) {
        const o = el('option', { value: enc, text: `Encode: ${enc.toUpperCase()}` })
        if (enc === mojibakeSrc) o.selected = true
        srcSel.appendChild(o)
      }
      const dstSel = el('select', { class: 'mdr-select lab-select-sm' }) as HTMLSelectElement
      for (const dec of ['gbk', 'windows-1252', 'utf-8', 'shift-jis'] as const) {
        const o = el('option', { value: dec, text: `Decode as: ${dec.toUpperCase()}` })
        if (dec === mojibakeDst) o.selected = true
        dstSel.appendChild(o)
      }
      mRow.append(
        el('span', { class: 'lab-box-title', text: 'Mojibake Lab' }),
        srcSel,
        el('span', { class: 'mdr-muted', text: '→' }),
        dstSel,
      )
      const mojiOutWrap = el('div')
      mojiBox.append(mRow, mojiOutWrap)

      box.append(tablesWrap, mojiBox)
      bodyEl.appendChild(box)

      const fmtHex = (arr: Uint8Array) =>
        Array.from(arr)
          .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
          .join(' ')

      const renderMojibakeOut = () => {
        const rawBytes = encodeBytes(utfText, mojibakeSrc)
        const garbled = decodeBytes(rawBytes, mojibakeDst)
        mojiOutWrap.replaceChildren(
          el('div', { class: 'lab-kv-grid' }, [
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Raw Bytes' }), el('span', { class: 'lab-kv-val', text: fmtHex(rawBytes) })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Mis-decoded Output' }), el('span', { class: 'lab-kv-val', style: 'color:var(--md-sys-color-error);', text: garbled })]),
          ]),
        )
      }

      srcSel.addEventListener('change', () => {
        mojibakeSrc = srcSel.value as typeof mojibakeSrc
        renderMojibakeOut()
      })
      dstSel.addEventListener('change', () => {
        mojibakeDst = dstSel.value as typeof mojibakeDst
        renderMojibakeOut()
      })

      const renderUtfTables = () => {
        tablesWrap.innerHTML = ''
        const chars = Array.from(utfText)
        const tblWrap = el('div', { class: 'lab-table-wrap' })
        const tbl = el('table', { class: 'lab-table' })
        tbl.innerHTML = `<thead><tr><th>Char</th><th>Unicode</th><th>UTF-8 (Hex)</th><th>UTF-16LE</th><th>GBK</th></tr></thead>`
        const tb = el('tbody')
        for (const ch of chars) {
          const cp = ch.codePointAt(0)!
          const u8 = encodeBytes(ch, 'utf-8')
          const u16 = encodeBytes(ch, 'utf-16le')
          const gbk = encodeBytes(ch, 'gbk')
          const tr = document.createElement('tr')
          tr.innerHTML = `<td>${escHtml(ch)}</td><td>U+${cp.toString(16).toUpperCase().padStart(4, '0')}</td><td>${fmtHex(u8)}</td><td>${fmtHex(u16)}</td><td>${fmtHex(gbk)}</td>`
          tb.appendChild(tr)
        }
        tbl.appendChild(tb)
        tblWrap.appendChild(tbl)

        const allU8 = encodeBytes(utfText, 'utf-8')
        const allU16 = encodeBytes(utfText, 'utf-16le')
        const allGbk = encodeBytes(utfText, 'gbk')

        const kv = el('div', { class: 'lab-kv-grid' }, [
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Code Points' }), el('span', { class: 'lab-kv-val', text: String(chars.length) })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'UTF-8 Bytes' }), el('span', { class: 'lab-kv-val', text: `${allU8.length} B` })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'UTF-16 Bytes' }), el('span', { class: 'lab-kv-val', text: `${allU16.length} B` })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'GBK Bytes' }), el('span', { class: 'lab-kv-val', text: `${allGbk.length} B` })]),
        ])

        tablesWrap.append(kv, tblWrap)
        renderMojibakeOut()
      }

      renderUtfTables()
    }

    // Root Layout
    const subBar = el('div', { class: 'lab-subbar' }, [
      createSubTabs<BitsSub>(
        [
          { id: 'ieee', label: 'IEEE-754' },
          { id: 'int', label: 'Int & Endian' },
          { id: 'struct', label: 'Struct Padding' },
          { id: 'utf', label: 'UTF / GBK' },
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
      reset() {
        floatFmt = 'fp32'
        floatBits = numberToBits(0.1, 'fp32')
        intWidth = 32
        intVal = -42
        packed = false
        utfText = '你好 Hello 🚀'
        render()
      },
      applyInput(input: string) {
        if (Number.isFinite(Number(input))) {
          activeSub = 'ieee'
          floatBits = numberToBits(Number(input), floatFmt)
        } else {
          activeSub = 'utf'
          utfText = input
        }
        render()
      },
    }
  },
}
