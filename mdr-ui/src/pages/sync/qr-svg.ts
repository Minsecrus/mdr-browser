/**
 * Pure TypeScript ISO/IEC 18004 QR Code Encoder & SVG Renderer (zero external
 * dependencies, zero CDN, 100% offline).
 *
 * Implements Byte-mode encoding, Reed-Solomon GF(256) ECC (Level M),
 * multi-block interleaving (Versions 1–14, up to 362 UTF-8 bytes), alignment
 * patterns, format/version BCH info, and all 8 mask patterns with standard
 * penalty scoring.
 */

interface VersionSpec {
  version: number
  totalCodewords: number
  ecPerBlock: number
  blocks: [count: number, dataCodewords: number][]
  alignment: number[]
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) + Annex E alignment coords.
const VERSION_SPECS_M: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, blocks: [[1, 16]], alignment: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, blocks: [[1, 28]], alignment: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, blocks: [[1, 44]], alignment: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, blocks: [[2, 32]], alignment: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, blocks: [[2, 43]], alignment: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, blocks: [[4, 27]], alignment: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, blocks: [[4, 31]], alignment: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], alignment: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], alignment: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], alignment: [6, 28, 50] },
  { version: 11, totalCodewords: 404, ecPerBlock: 30, blocks: [[1, 50], [4, 51]], alignment: [6, 30, 54] },
  { version: 12, totalCodewords: 466, ecPerBlock: 22, blocks: [[6, 36], [2, 37]], alignment: [6, 32, 58] },
  { version: 13, totalCodewords: 532, ecPerBlock: 22, blocks: [[8, 37], [1, 38]], alignment: [6, 34, 62] },
  { version: 14, totalCodewords: 581, ecPerBlock: 24, blocks: [[4, 40], [5, 41]], alignment: [6, 26, 46, 66] },
]

// GF(256) lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

class BitBuffer {
  bits: number[] = []
  push(value: number, bitLen: number): void {
    for (let i = bitLen - 1; i >= 0; i--) {
      this.bits.push((value >>> i) & 1)
    }
  }
}

function totalDataCodewords(spec: VersionSpec): number {
  let sum = 0
  for (const [count, dc] of spec.blocks) sum += count * dc
  return sum
}

function selectVersion(byteLen: number): VersionSpec {
  for (const spec of VERSION_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16
    const overheadBits = 4 + countBits
    const capacityBytes = Math.floor((totalDataCodewords(spec) * 8 - overheadBits) / 8)
    if (byteLen <= capacityBytes) return spec
  }
  throw new Error(`QR payload too long (${byteLen} bytes, max 362 bytes)`)
}

function buildFinalCodewords(payload: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCap = totalDataCodewords(spec)
  const buf = new BitBuffer()
  // Byte mode indicator (0100)
  buf.push(0b0100, 4)
  buf.push(payload.length, spec.version <= 9 ? 8 : 16)
  for (const b of payload) buf.push(b, 8)

  const maxBits = dataCap * 8
  const termLen = Math.min(4, maxBits - buf.bits.length)
  buf.push(0, termLen)
  while (buf.bits.length % 8 !== 0) buf.bits.push(0)

  const dataBytes = new Uint8Array(dataCap)
  const byteCount = buf.bits.length / 8
  for (let i = 0; i < byteCount; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | buf.bits[i * 8 + b]
    dataBytes[i] = val
  }
  const padBytes = [0xec, 0x11]
  for (let i = byteCount; i < dataCap; i++) {
    dataBytes[i] = padBytes[(i - byteCount) & 1]
  }

  // Split into RS blocks and interleave data + ECC codewords.
  const dataBlocks: Uint8Array[] = []
  const eccBlocks: Uint8Array[] = []
  let offset = 0
  let maxDataLen = 0
  for (const [count, dc] of spec.blocks) {
    maxDataLen = Math.max(maxDataLen, dc)
    for (let c = 0; c < count; c++) {
      const slice = dataBytes.subarray(offset, offset + dc)
      dataBlocks.push(slice)
      eccBlocks.push(rsComputeEcc(slice, spec.ecPerBlock))
      offset += dc
    }
  }

  const out = new Uint8Array(spec.totalCodewords)
  let pos = 0
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[pos++] = blk[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ecc of eccBlocks) {
      out[pos++] = ecc[i]
    }
  }
  return out
}

function computeFormatBits(mask: number): number {
  // Error Correction Level M = 00
  const data = (0b00 << 3) | (mask & 7)
  let rem = data << 10
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) {
      rem ^= 0x537 << i
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 5; i >= 0; i--) {
    if (rem & (1 << (i + 12))) {
      rem ^= 0x1f25 << i
    }
  }
  return (version << 12) | rem
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return false
  }
}

function evaluatePenalty(grid: Uint8Array, size: number): number {
  let penalty = 0
  const at = (r: number, c: number) => grid[r * size + c]

  // Rule 1: 5+ consecutive same-color modules in rows/columns.
  for (let r = 0; r < size; r++) {
    let runColor = at(r, 0)
    let runLen = 1
    for (let c = 1; c < size; c++) {
      const v = at(r, c)
      if (v === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runColor = at(0, c)
    let runLen = 1
    for (let r = 1; r < size; r++) {
      const v = at(r, c)
      if (v === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = v
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 blocks of same color.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c)
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) {
        penalty += 3
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4-module light quiet zone.
  const patA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
  const patB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      let matchA = true
      let matchB = true
      for (let k = 0; k < 11; k++) {
        const v = at(r, c + k)
        if (v !== patA[k]) matchA = false
        if (v !== patB[k]) matchB = false
        if (!matchA && !matchB) break
      }
      if (matchA || matchB) penalty += 40
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      let matchA = true
      let matchB = true
      for (let k = 0; k < 11; k++) {
        const v = at(r + k, c)
        if (v !== patA[k]) matchA = false
        if (v !== patB[k]) matchB = false
        if (!matchA && !matchB) break
      }
      if (matchA || matchB) penalty += 40
    }
  }

  // Rule 4: Dark/light balance deviation from 50%.
  let dark = 0
  for (let i = 0; i < grid.length; i++) dark += grid[i]
  const pct = (dark * 100) / grid.length
  const steps = Math.floor(Math.abs(pct - 50) / 5)
  penalty += steps * 10

  return penalty
}

export interface QrMatrix {
  size: number
  version: number
  modules: Uint8Array
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const codewords = buildFinalCodewords(bytes, spec)
  const size = spec.version * 4 + 17

  const isFunction = new Uint8Array(size * size)
  const baseGrid = new Uint8Array(size * size)

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    const idx = r * size + c
    isFunction[idx] = 1
    baseGrid[idx] = dark ? 1 : 0
  }

  // 1. Finder patterns + 1-module separators.
  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunc(r, c, inside && (border || core))
      }
    }
  }
  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // 2. Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, (i & 1) === 0)
    setFunc(i, 6, (i & 1) === 0)
  }

  // 3. Alignment patterns (skip only the 3 corners overlapping finder patterns;
  // alignment centers on row/col 6 legitimately overlap timing patterns).
  const alignCount = spec.alignment.length
  for (let ri = 0; ri < alignCount; ri++) {
    for (let ci = 0; ci < alignCount; ci++) {
      if (
        (ri === 0 && ci === 0) ||
        (ri === 0 && ci === alignCount - 1) ||
        (ri === alignCount - 1 && ci === 0)
      ) {
        continue
      }
      const r = spec.alignment[ri]
      const c = spec.alignment[ci]
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(r + dr, c + dc, dist !== 1)
        }
      }
    }
  }

  // 4. Reserve format information modules + dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false)
    setFunc(size - 1 - i, 8, false)
  }
  setFunc(size - 8, 8, true) // Dark module

  // 5. Version information (Version >= 7).
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // 6. Place data + ECC bits in standard upward/downward 2-column zigzag.
  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        const idx = r * size + c
        if (isFunction[idx]) continue
        let dark = 0
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1
          bitIdx++
        }
        baseGrid[idx] = dark
      }
    }
  }

  const writeFormat = (grid: Uint8Array, mask: number) => {
    const fBits = computeFormatBits(mask)
    const bit = (i: number) => (fBits >>> i) & 1
    // Around top-left finder
    const tlCoords: [number, number][] = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ]
    for (let i = 0; i < 15; i++) {
      const [r, c] = tlCoords[i]
      grid[r * size + c] = bit(14 - i)
    }
    // Split across bottom-left and top-right finders
    for (let i = 0; i < 7; i++) {
      grid[(size - 1 - i) * size + 8] = bit(14 - i)
    }
    for (let i = 0; i < 8; i++) {
      grid[8 * size + (size - 8 + i)] = bit(7 - i)
    }
  }

  // 7. Pick the lowest-penalty mask among all 8 ISO masks.
  let bestGrid = new Uint8Array(size * size)
  let bestPenalty = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseGrid.slice()
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c
        if (!isFunction[idx] && maskPredicate(mask, r, c)) {
          candidate[idx] ^= 1
        }
      }
    }
    writeFormat(candidate, mask)
    const p = evaluatePenalty(candidate, size)
    if (p < bestPenalty) {
      bestPenalty = p
      bestGrid = candidate
    }
  }

  return { size, version: spec.version, modules: bestGrid }
}

/**
 * Renders a crisp, offline SVG QR code with a guaranteed 4-module light quiet
 * zone (always scannable by phone cameras regardless of Light/Dark/Paper theme).
 */
export function renderQrSvg(
  text: string,
  opts: { pixelSize?: number; quietZone?: number; fg?: string; bg?: string } = {},
): string {
  const { size, modules } = encodeQrMatrix(text)
  const quiet = opts.quietZone ?? 4
  const total = size + quiet * 2
  const px = opts.pixelSize ?? 220
  const fg = opts.fg ?? '#111318'
  const bg = opts.bg ?? '#ffffff'

  const parts: string[] = []
  for (let r = 0; r < size; r++) {
    let c = 0
    while (c < size) {
      if (modules[r * size + c]) {
        const start = c
        while (c < size && modules[r * size + c]) c++
        const len = c - start
        parts.push(`M${start + quiet},${r + quiet}h${len}v1h-${len}z`)
      } else {
        c++
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="${bg}" rx="2"/><path d="${parts.join('')}" fill="${fg}"/></svg>`
}
