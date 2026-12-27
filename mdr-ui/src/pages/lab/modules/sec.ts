/**
 * Security & Cryptography Lab Module (mdr://lab?module=sec)
 * 1. Block Modes (ECB / CBC / CTR) — 24x24 bitmap + 64-bit Feistel cipher + 1-bit flip propagation
 * 2. Diffie-Hellman — step-by-step modular exponentiation with Alice, Bob, and Eve
 * 3. Merkle Tree & ECDSA P-256 — real WebCrypto SHA-256 inclusion proofs & ECDSA sign/verify
 * 4. Web Security Range — offline SQLi (sql.js), XSS & CSP sandbox iframe, CSRF & SameSite
 */

import type { Database } from 'sql.js'
import {
  createSubTabs,
  el,
  escHtml,
  getSqlJs,
  getThemePalette,
  observeHiDpiCanvas,
  resolveCanvasFont,
  setupCanvas,
  sizeHiDpiCanvas,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'

type SecSubTab = 'modes' | 'dh' | 'merkle' | 'web'

// ── 1. 64-bit Feistel Block Cipher + 24×24 Bitmap Presets ───────────────────

const IMG_SIZE = 24
const PIXEL_COUNT = IMG_SIZE * IMG_SIZE // 576 bytes = 72 blocks of 8 bytes (64 bits)
const BLOCK_COUNT = PIXEL_COUNT / 8
const FLIP_BLOCK_IDX = 28 // Row 9, middle of bitmap

function feistelF(r: number, rk: number): number {
  let x = (r ^ rk) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0
  x = ((x << 13) | (x >>> 19)) >>> 0
  x = Math.imul(x ^ (x >>> 15), 0x119de1f3) >>> 0
  return (x ^ (x >>> 16)) >>> 0
}

function roundKey(k0: number, k1: number, r: number): number {
  return ((r & 1 ? k1 : k0) + Math.imul(r + 1, 0x9e3779b9)) >>> 0
}

function feistelEncrypt64(lo: number, hi: number, k0: number, k1: number): [number, number] {
  let L = lo >>> 0
  let R = hi >>> 0
  for (let r = 0; r < 8; r++) {
    const nextL = R
    const nextR = (L ^ feistelF(R, roundKey(k0, k1, r))) >>> 0
    L = nextL
    R = nextR
  }
  return [L, R]
}

function feistelDecrypt64(lo: number, hi: number, k0: number, k1: number): [number, number] {
  let L = lo >>> 0
  let R = hi >>> 0
  for (let r = 7; r >= 0; r--) {
    const prevR = L
    const prevL = (R ^ feistelF(L, roundKey(k0, k1, r))) >>> 0
    L = prevL
    R = prevR
  }
  return [L, R]
}

function readBlock64(buf: Uint8Array, blockIdx: number): [number, number] {
  const off = blockIdx * 8
  const lo = (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
  const hi = (buf[off + 4] | (buf[off + 5] << 8) | (buf[off + 6] << 16) | (buf[off + 7] << 24)) >>> 0
  return [lo, hi]
}

function writeBlock64(buf: Uint8Array, blockIdx: number, lo: number, hi: number) {
  const off = blockIdx * 8
  buf[off] = lo & 0xff
  buf[off + 1] = (lo >>> 8) & 0xff
  buf[off + 2] = (lo >>> 16) & 0xff
  buf[off + 3] = (lo >>> 24) & 0xff
  buf[off + 4] = hi & 0xff
  buf[off + 5] = (hi >>> 8) & 0xff
  buf[off + 6] = (hi >>> 16) & 0xff
  buf[off + 7] = (hi >>> 24) & 0xff
}

function makePresetBitmap(preset: 'penguin' | 'grid' | 'checker' | 'clear'): Uint8Array {
  const out = new Uint8Array(PIXEL_COUNT)
  if (preset === 'clear') {
    out.fill(245)
    return out
  }
  if (preset === 'checker') {
    for (let y = 0; y < IMG_SIZE; y++) {
      for (let x = 0; x < IMG_SIZE; x++) {
        const dark = ((x >> 2) + (y >> 2)) % 2 === 0
        out[y * IMG_SIZE + x] = dark ? 28 : 242
      }
    }
    return out
  }
  if (preset === 'grid') {
    for (let y = 0; y < IMG_SIZE; y++) {
      for (let x = 0; x < IMG_SIZE; x++) {
        const border = x < 2 || y < 2 || x >= 22 || y >= 22
        const inner = x >= 6 && x < 18 && y >= 6 && y < 18
        const core = x >= 9 && x < 15 && y >= 9 && y < 15
        out[y * IMG_SIZE + x] = border ? 30 : core ? 40 : inner ? 150 : 242
      }
    }
    return out
  }
  // Classic Tux/Penguin-like 24×24 silhouette
  const art = [
    '........................',
    '.........######.........',
    '.......##########.......',
    '......############......',
    '.....###..####..###.....',
    '.....##.##.##.##.##.....',
    '.....###..####..###.....',
    '......####====####......',
    '.......###====###.......',
    '......############......',
    '.....####......####.....',
    '....####........####....',
    '...####..........####...',
    '...###............###...',
    '...###............###...',
    '...####..........####...',
    '....####........####....',
    '.....####......####.....',
    '......############......',
    '.......##########.......',
    '.....====......====.....',
    '....======....======....',
    '........................',
    '........................',
  ]
  for (let y = 0; y < IMG_SIZE; y++) {
    const row = art[y]
    for (let x = 0; x < IMG_SIZE; x++) {
      const ch = row[x]
      out[y * IMG_SIZE + x] = ch === '#' ? 24 : ch === '=' ? 168 : 245
    }
  }
  return out
}

function runBlockModes(
  plain: Uint8Array,
  k0: number,
  k1: number,
  iv0: number,
  iv1: number,
  flipBit: boolean,
) {
  const ecbC = new Uint8Array(PIXEL_COUNT)
  const cbcC = new Uint8Array(PIXEL_COUNT)
  const ctrC = new Uint8Array(PIXEL_COUNT)

  let prevLo = iv0 >>> 0
  let prevHi = iv1 >>> 0

  for (let b = 0; b < BLOCK_COUNT; b++) {
    const [pLo, pHi] = readBlock64(plain, b)

    // ECB
    const [eLo, eHi] = feistelEncrypt64(pLo, pHi, k0, k1)
    writeBlock64(ecbC, b, eLo, eHi)

    // CBC
    const [cLo, cHi] = feistelEncrypt64((pLo ^ prevLo) >>> 0, (pHi ^ prevHi) >>> 0, k0, k1)
    writeBlock64(cbcC, b, cLo, cHi)
    prevLo = cLo
    prevHi = cHi

    // CTR
    const [ksLo, ksHi] = feistelEncrypt64((iv0 + b) >>> 0, iv1 >>> 0, k0, k1)
    writeBlock64(ctrC, b, (pLo ^ ksLo) >>> 0, (pHi ^ ksHi) >>> 0)
  }

  // Optionally flip bit 0 of block FLIP_BLOCK_IDX in all 3 ciphertexts
  const ecbWork = new Uint8Array(ecbC)
  const cbcWork = new Uint8Array(cbcC)
  const ctrWork = new Uint8Array(ctrC)
  if (flipBit) {
    const byteIdx = FLIP_BLOCK_IDX * 8
    ecbWork[byteIdx] ^= 0x80 // flip MSB so pixel brightness clearly flips too
    cbcWork[byteIdx] ^= 0x80
    ctrWork[byteIdx] ^= 0x80
  }

  // Decrypt all 3
  const ecbD = new Uint8Array(PIXEL_COUNT)
  const cbcD = new Uint8Array(PIXEL_COUNT)
  const ctrD = new Uint8Array(PIXEL_COUNT)

  prevLo = iv0 >>> 0
  prevHi = iv1 >>> 0
  for (let b = 0; b < BLOCK_COUNT; b++) {
    const [eLo, eHi] = readBlock64(ecbWork, b)
    const [peLo, peHi] = feistelDecrypt64(eLo, eHi, k0, k1)
    writeBlock64(ecbD, b, peLo, peHi)

    const [cLo, cHi] = readBlock64(cbcWork, b)
    const [dcLo, dcHi] = feistelDecrypt64(cLo, cHi, k0, k1)
    writeBlock64(cbcD, b, (dcLo ^ prevLo) >>> 0, (dcHi ^ prevHi) >>> 0)
    prevLo = cLo
    prevHi = cHi

    const [tLo, tHi] = readBlock64(ctrWork, b)
    const [ksLo, ksHi] = feistelEncrypt64((iv0 + b) >>> 0, iv1 >>> 0, k0, k1)
    writeBlock64(ctrD, b, (tLo ^ ksLo) >>> 0, (tHi ^ ksHi) >>> 0)
  }

  return { ecbC, cbcC, ctrC, ecbD, cbcD, ctrD }
}

// ── 2. Diffie-Hellman BigInt Modular Exponentiation ─────────────────────────

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 1n) return 0n
  let result = 1n
  let b = ((base % mod) + mod) % mod
  let e = exp < 0n ? 0n : exp
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod
    e >>= 1n
    b = (b * b) % mod
  }
  return result
}

// ── 3. WebCrypto SHA-256 & Hex Helpers ──────────────────────────────────────

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return toHex(digest)
}

interface MerkleLevel {
  hashes: string[]
}

async function buildMerkleTree(blocks: string[]): Promise<MerkleLevel[]> {
  let cur = await Promise.all(blocks.map((b) => sha256Hex(b)))
  const levels: MerkleLevel[] = [{ hashes: cur }]
  while (cur.length > 1) {
    const next: string[] = []
    for (let i = 0; i < cur.length; i += 2) {
      const left = cur[i]
      const right = cur[i + 1] ?? cur[i]
      next.push(await sha256Hex(`${left}:${right}`))
    }
    levels.push({ hashes: next })
    cur = next
  }
  return levels // levels[0] = leaves, levels[levels.length - 1] = [root]
}

interface MerkleProofItem {
  level: number
  index: number
  side: 'L' | 'R'
  hash: string
}

function getMerkleProof(levels: MerkleLevel[], leafIdx: number): {
  pathIndices: Set<string>
  proofItems: MerkleProofItem[]
} {
  const pathIndices = new Set<string>()
  const proofItems: MerkleProofItem[] = []
  let idx = leafIdx
  for (let lv = 0; lv < levels.length - 1; lv++) {
    pathIndices.add(`${lv}:${idx}`)
    const arr = levels[lv].hashes
    const isRight = idx % 2 === 1
    const sibIdx = isRight ? idx - 1 : Math.min(idx + 1, arr.length - 1)
    proofItems.push({
      level: lv,
      index: sibIdx,
      side: isRight ? 'L' : 'R',
      hash: arr[sibIdx],
    })
    idx = Math.floor(idx / 2)
  }
  pathIndices.add(`${levels.length - 1}:0`)
  return { pathIndices, proofItems }
}

// ── Module Definition ───────────────────────────────────────────────────────

const SEC_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>`

export const secModule: LabModuleDefinition = {
  id: 'sec',
  titleEn: 'Security',
  titleZh: '安全密码',
  iconSvg: SEC_ICON,
  aliases: ['sec', 'crypto', 'aes', 'dh', 'merkle', 'xss', 'sqli', 'csp', 'security'],

  mount(ctx: LabContext): LabModuleInstance {
    const root = ctx.container
    root.innerHTML = ''

    let activeSub: SecSubTab = 'modes'
    if (ctx.initialSub) {
      if (/dh|diffie/i.test(ctx.initialSub)) activeSub = 'dh'
      else if (/merkle|ecdsa|sign|hash/i.test(ctx.initialSub)) activeSub = 'merkle'
      else if (/web|xss|sqli|csp|csrf/i.test(ctx.initialSub)) activeSub = 'web'
    }

    const cleanups: (() => void)[] = []
    let subCleanups: (() => void)[] = []
    let activeRedraw: (() => void) | null = null
    let sqliDb: Database | null = null
    let destroyed = false

    const themeObs = new MutationObserver(() => activeRedraw?.())
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    cleanups.push(() => themeObs.disconnect())

    function clearSubCleanups() {
      for (const fn of subCleanups) fn()
      subCleanups = []
      activeRedraw = null
    }

    // Persistent states
    let bitmap = makePresetBitmap('penguin')
    let bitmapPreset: 'penguin' | 'grid' | 'checker' | 'clear' = 'penguin'
    let key0 = 0x2b7e1516
    let key1 = 0x28aed2a6
    let iv0 = 0x51a3f209
    let iv1 = 0x89c4e711
    let flipBit = false
    let modeStep = 0 // 0=Encrypt, 1=Decrypt & Compare

    let dhP = 97
    let dhG = 5
    let dhA = 36
    let dhB = 58
    let dhStep = 5

    let merkleBlocks = ['Tx0: Alice→Bob 5', 'Tx1: Bob→Carol 2', 'Tx2: Dave→Eve 8', 'Tx3: Eve→Ada 3']
    let merkleSelectedLeaf = 1
    let ecdsaPair: CryptoKeyPair | null = null
    let ecdsaPubJwk = ''
    let ecdsaMsg = 'Transfer 100 MDR to Bob'
    let ecdsaSig: Uint8Array<ArrayBuffer> | null = null
    let ecdsaTamper = false

    let webRangeTab: 'sqli' | 'xss' | 'csrf' = 'sqli'

    // Sub-tabs bar
    const subBar = el('div', { class: 'lab-subbar' })
    const tabsEl = createSubTabs<SecSubTab>(
      [
        { id: 'modes', label: 'Block Modes' },
        { id: 'dh', label: 'Diffie-Hellman' },
        { id: 'merkle', label: 'Merkle & ECDSA' },
        { id: 'web', label: 'Web Range' },
      ],
      activeSub,
      (id) => {
        activeSub = id
        renderSub()
      },
    )
    subBar.appendChild(tabsEl)
    const body = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    root.append(subBar, body)

    // ── Sub-tab 1: Block Modes (ECB / CBC / CTR) ────────────────────────────

    function renderModesTab() {
      clearSubCleanups()
      body.innerHTML = ''

      const presetBar = el('div', { class: 'lab-toolbar' })
      const presets: { id: 'penguin' | 'grid' | 'checker' | 'clear'; label: string }[] = [
        { id: 'penguin', label: 'Penguin' },
        { id: 'grid', label: 'Grid' },
        { id: 'checker', label: 'Checker' },
        { id: 'clear', label: 'Draw / Clear' },
      ]
      const presetBtns = new Map<string, HTMLButtonElement>()
      for (const pr of presets) {
        const b = el('button', {
          type: 'button',
          class: `mdr-chip ${pr.id === bitmapPreset ? 'selected' : ''}`,
          text: pr.label,
        })
        b.addEventListener('click', () => {
          bitmapPreset = pr.id
          bitmap = makePresetBitmap(pr.id)
          for (const [k, btn] of presetBtns) btn.classList.toggle('selected', k === pr.id)
          renderModes()
        })
        presetBtns.set(pr.id, b)
        presetBar.appendChild(b)
      }

      const reseedBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'New Key/IV' })
      reseedBtn.addEventListener('click', () => {
        const rnd = new Uint32Array(4)
        crypto.getRandomValues(rnd)
        key0 = rnd[0]
        key1 = rnd[1]
        iv0 = rnd[2]
        iv1 = rnd[3]
        renderModes()
      })

      const flipBtn = el('button', {
        type: 'button',
        class: `mdr-btn mdr-btn-sm ${flipBit ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`,
        text: flipBit ? '1-Bit Flip: ON' : 'Flip 1 Ciphertext Bit',
      })
      flipBtn.addEventListener('click', () => {
        flipBit = !flipBit
        if (flipBit) modeStep = 1
        syncFlipBtn()
        ctx.timeline.update({ current: modeStep, label: modeStepLabel() })
        renderModes()
      })
      ctx.timeline.setWhatIf(flipBtn)

      function syncFlipBtn() {
        flipBtn.textContent = flipBit ? '1-Bit Flip: ON' : 'Flip 1 Ciphertext Bit'
        flipBtn.className = `mdr-btn mdr-btn-sm ${flipBit ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`
      }

      function modeStepLabel(): string {
        if (modeStep === 0) return flipBit ? 'Ciphertext (Bit flipped @ Block #28)' : 'Ciphertext (ECB leaks pattern)'
        return flipBit ? 'Decrypted Error Propagation (ECB 1blk · CBC 2blk · CTR 1bit)' : 'Decrypted Output (Lossless)'
      }

      const makeBmpCanvas = (title: string, badge: string, interactive = false) => {
        const tag = el('span', { class: 'lab-tag', text: badge })
        const cv = el('canvas', {
          width: 192,
          height: 192,
          style: `width:192px;max-width:100%;aspect-ratio:1/1;height:auto;image-rendering:pixelated;border-radius:8px;border:1px solid var(--md-sys-color-outline-variant);margin:0 auto;display:block;${interactive ? 'cursor:crosshair;' : ''}`,
        })
        const card = el('div', { class: 'lab-box', style: 'align-items:stretch;' }, [
          el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: title }), tag]),
          cv,
        ])
        return { card, cv, tag }
      }

      const plainCard = makeBmpCanvas('Plaintext (Draw)', '24×24', true)
      const ecbCard = makeBmpCanvas('ECB Mode', 'Pattern Leak')
      const cbcCard = makeBmpCanvas('CBC Mode', 'Chained IV')
      const ctrCard = makeBmpCanvas('CTR Mode', 'Keystream')

      const topRow = el('div', {
        style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:12px;',
      }, [plainCard.card, ecbCard.card, cbcCard.card, ctrCard.card])

      const decRow = el('div', { class: 'lab-grid-3' })
      const decEcb = makeBmpCanvas('ECB Decrypted', '0 err')
      const decCbc = makeBmpCanvas('CBC Decrypted', '0 err')
      const decCtr = makeBmpCanvas('CTR Decrypted', '0 err')
      decRow.append(decEcb.card, decCbc.card, decCtr.card)

      const ctrlBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          presetBar,
          el('div', { class: 'lab-toolbar' }, [
            el('span', { class: 'lab-tag', text: '64-bit Feistel (8 rnd)' }),
            reseedBtn,
          ]),
        ]),
      ])

      body.append(ctrlBox, topRow, decRow)

      // Interactive draw on plaintext canvas
      let painting = false
      let paintVal = 24
      const paintAt = (e: PointerEvent) => {
        const rect = plainCard.cv.getBoundingClientRect()
        const x = Math.floor(((e.clientX - rect.left) / rect.width) * IMG_SIZE)
        const y = Math.floor(((e.clientY - rect.top) / rect.height) * IMG_SIZE)
        if (x < 0 || x >= IMG_SIZE || y < 0 || y >= IMG_SIZE) return
        bitmap[y * IMG_SIZE + x] = paintVal
        renderModes()
      }
      plainCard.cv.addEventListener('pointerdown', (e) => {
        painting = true
        const rect = plainCard.cv.getBoundingClientRect()
        const x = Math.floor(((e.clientX - rect.left) / rect.width) * IMG_SIZE)
        const y = Math.floor(((e.clientY - rect.top) / rect.height) * IMG_SIZE)
        const cur = bitmap[Math.max(0, Math.min(PIXEL_COUNT - 1, y * IMG_SIZE + x))]
        paintVal = cur < 120 ? 245 : 24
        paintAt(e)
      })
      plainCard.cv.addEventListener('pointermove', (e) => {
        if (painting) paintAt(e)
      })
      const stopPaint = () => { painting = false }
      window.addEventListener('pointerup', stopPaint)
      subCleanups.push(() => window.removeEventListener('pointerup', stopPaint))

      function drawBitmap(
        cv: HTMLCanvasElement,
        data: Uint8Array,
        diffAgainst?: Uint8Array,
        markFlippedBlock = false,
      ) {
        const scale = 8
        const { ctx: c } = sizeHiDpiCanvas(cv, IMG_SIZE * scale, IMG_SIZE * scale, { lockCssSize: false })
        const p = getThemePalette()
        let diffPx = 0
        const diffBlocks = new Set<number>()

        for (let y = 0; y < IMG_SIZE; y++) {
          for (let x = 0; x < IMG_SIZE; x++) {
            const idx = y * IMG_SIZE + x
            const v = data[idx]
            const isDiff = diffAgainst !== undefined && diffAgainst[idx] !== v
            if (isDiff) {
              diffPx++
              diffBlocks.add(Math.floor(idx / 8))
              c.fillStyle = '#e53935'
            } else {
              c.fillStyle = `rgb(${v},${v},${v})`
            }
            c.fillRect(x * scale, y * scale, scale, scale)
          }
        }

        if (markFlippedBlock && flipBit) {
          const startIdx = FLIP_BLOCK_IDX * 8
          const bx = (startIdx % IMG_SIZE) * scale
          const by = Math.floor(startIdx / IMG_SIZE) * scale
          c.strokeStyle = p.error
          c.lineWidth = 2
          c.strokeRect(bx + 1, by + 1, 8 * scale - 2, scale - 2)
        }
        return { diffPx, diffBlocks: diffBlocks.size }
      }

      function renderModes() {
        const out = runBlockModes(bitmap, key0, key1, iv0, iv1, flipBit)
        drawBitmap(plainCard.cv, bitmap)
        drawBitmap(ecbCard.cv, out.ecbC, undefined, true)
        drawBitmap(cbcCard.cv, out.cbcC, undefined, true)
        drawBitmap(ctrCard.cv, out.ctrC, undefined, true)

        ecbCard.tag.className = 'lab-tag warn'
        cbcCard.tag.className = 'lab-tag ok'
        ctrCard.tag.className = 'lab-tag ok'

        decRow.style.display = flipBit || modeStep === 1 ? 'grid' : 'none'
        const eStat = drawBitmap(decEcb.cv, out.ecbD, bitmap)
        const cStat = drawBitmap(decCbc.cv, out.cbcD, bitmap)
        const tStat = drawBitmap(decCtr.cv, out.ctrD, bitmap)

        decEcb.tag.textContent = `${eStat.diffBlocks} blk · ${eStat.diffPx} px`
        decEcb.tag.className = `lab-tag ${eStat.diffPx ? 'warn' : 'ok'}`
        decCbc.tag.textContent = `${cStat.diffBlocks} blk · ${cStat.diffPx} px`
        decCbc.tag.className = `lab-tag ${cStat.diffPx ? 'err' : 'ok'}`
        decCtr.tag.textContent = `${tStat.diffBlocks} blk · ${tStat.diffPx} px (1 bit)`
        decCtr.tag.className = `lab-tag ${tStat.diffPx ? 'pri' : 'ok'}`
      }

      ctx.timeline.bind({
        total: 2,
        current: modeStep,
        label: modeStepLabel(),
        onSeek: (s) => {
          modeStep = Math.max(0, Math.min(1, s))
          ctx.timeline.update({ current: modeStep, label: modeStepLabel() })
          renderModes()
        },
        onReset: () => {
          flipBit = false
          modeStep = 0
          syncFlipBtn()
          ctx.timeline.update({ current: 0, label: modeStepLabel() })
          renderModes()
        },
      })

      activeRedraw = renderModes
      subCleanups.push(observeHiDpiCanvas(body, renderModes, { observeTheme: false, observeFonts: false }))
      renderModes()
    }

    // ── Sub-tab 2: Diffie-Hellman Key Exchange ──────────────────────────────

    function renderDhTab() {
      clearSubCleanups()
      body.innerHTML = ''

      const DH_STEP_LABELS = [
        '1. Public Params (p, g)',
        '2. Private Secrets (a, b)',
        '3. Compute Public Keys A, B',
        '4. Public Wire (Eve sees A, B)',
        '5. Compute Shared Secret K',
        '6. Shared Key Verified!',
      ]

      const pInput = el('input', { type: 'number', class: 'mdr-input lab-input-sm', value: dhP, style: 'width:84px;' })
      const gInput = el('input', { type: 'number', class: 'mdr-input lab-input-sm', value: dhG, style: 'width:68px;' })
      const aInput = el('input', { type: 'number', class: 'mdr-input lab-input-sm', value: dhA, style: 'width:76px;' })
      const bInput = el('input', { type: 'number', class: 'mdr-input lab-input-sm', value: dhB, style: 'width:76px;' })

      const primeChips = el('div', { class: 'lab-toolbar' })
      for (const [pVal, gVal] of [[23, 5], [97, 5], [353, 3], [7919, 7]]) {
        const ch = el('button', { type: 'button', class: 'mdr-chip', text: `p=${pVal}` })
        ch.addEventListener('click', () => {
          dhP = pVal
          dhG = gVal
          dhA = Math.min(dhA, pVal - 2)
          dhB = Math.min(dhB, pVal - 2)
          pInput.value = String(dhP)
          gInput.value = String(dhG)
          aInput.value = String(dhA)
          bInput.value = String(dhB)
          drawDh()
        })
        primeChips.appendChild(ch)
      }

      const randBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Randomize a, b' })
      randBtn.addEventListener('click', () => {
        const max = Math.max(5, dhP - 2)
        dhA = 2 + Math.floor(Math.random() * (max - 2))
        dhB = 2 + Math.floor(Math.random() * (max - 2))
        aInput.value = String(dhA)
        bInput.value = String(dhB)
        drawDh()
      })
      ctx.timeline.setWhatIf(randBtn)

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:290px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)

      const kvGrid = el('div', { class: 'lab-kv-grid' })

      body.append(
        el('div', { class: 'lab-box' }, [
          el('div', { class: 'lab-box-head' }, [
            el('div', { class: 'lab-toolbar' }, [
              el('span', { class: 'lab-field-label', text: 'Prime p' }), pInput,
              el('span', { class: 'lab-field-label', text: 'Gen g' }), gInput,
              el('span', { class: 'lab-field-label', text: 'Alice a' }), aInput,
              el('span', { class: 'lab-field-label', text: 'Bob b' }), bInput,
            ]),
            primeChips,
          ]),
          canvasWrap,
          kvGrid,
        ]),
      )

      function readInputs() {
        dhP = Math.max(5, Math.min(999983, Math.floor(Number(pInput.value) || 23)))
        dhG = Math.max(2, Math.min(dhP - 1, Math.floor(Number(gInput.value) || 5)))
        dhA = Math.max(1, Math.floor(Number(aInput.value) || 6))
        dhB = Math.max(1, Math.floor(Number(bInput.value) || 15))
        drawDh()
      }
      pInput.addEventListener('change', readInputs)
      gInput.addEventListener('change', readInputs)
      aInput.addEventListener('change', readInputs)
      bInput.addEventListener('change', readInputs)

      function drawDh() {
        const P = BigInt(dhP)
        const G = BigInt(dhG)
        const a = BigInt(dhA)
        const b = BigInt(dhB)
        const A = modPow(G, a, P)
        const B = modPow(G, b, P)
        const KA = modPow(B, a, P)
        const KB = modPow(A, b, P)

        const pal = getThemePalette()
        const w = Math.max(360, canvasWrap.clientWidth || 640)
        const h = 290
        const c = setupCanvas(canvas, w, h)
        c.clearRect(0, 0, w, h)

        const colW = Math.min(185, w * 0.28)
        const aliceX = 18
        const bobX = w - 18 - colW
        const eveW = Math.min(180, Math.max(130, w - colW * 2 - 70))
        const eveX = (w - eveW) / 2

        // Alice panel
        drawEntityBox(c, aliceX, 22, colW, h - 44, 'ALICE (Private)', pal.primaryContainer, pal.primary, pal)
        // Eve panel
        drawEntityBox(c, eveX, 56, eveW, h - 98, 'EVE (Public Wire)', pal.errorContainer, pal.error, pal)
        // Bob panel
        drawEntityBox(c, bobX, 22, colW, h - 44, 'BOB (Private)', pal.tertiaryContainer, pal.tertiary, pal)

        c.font = resolveCanvasFont('mono', 11.5, 600)
        c.textAlign = 'center'
        c.textBaseline = 'middle'

        // Step 0: Public p, g
        c.fillStyle = pal.onSurface
        c.fillText(`p = ${dhP},  g = ${dhG}`, w / 2, 34)
        c.fillStyle = pal.onSurfaceVariant
        c.fillText(`p=${dhP}, g=${dhG}`, aliceX + colW / 2, 66)
        c.fillText(`p=${dhP}, g=${dhG}`, bobX + colW / 2, 66)
        c.fillStyle = pal.error
        c.fillText(`p=${dhP}, g=${dhG}`, eveX + eveW / 2, 98)

        // Step 1: Private secrets
        if (dhStep >= 1) {
          c.fillStyle = pal.primary
          c.fillText(`secret a = ${dhA}`, aliceX + colW / 2, 96)
          c.fillStyle = pal.tertiary
          c.fillText(`secret b = ${dhB}`, bobX + colW / 2, 96)
        }

        // Step 2: Public keys A, B
        if (dhStep >= 2) {
          c.fillStyle = pal.onSurface
          c.fillText(`A = ${dhG}^${dhA} mod ${dhP}`, aliceX + colW / 2, 130)
          c.fillStyle = pal.primary
          c.font = resolveCanvasFont('mono', 13, 700)
          c.fillText(`A = ${A}`, aliceX + colW / 2, 150)

          c.font = resolveCanvasFont('mono', 11.5, 600)
          c.fillStyle = pal.onSurface
          c.fillText(`B = ${dhG}^${dhB} mod ${dhP}`, bobX + colW / 2, 130)
          c.fillStyle = pal.tertiary
          c.font = resolveCanvasFont('mono', 13, 700)
          c.fillText(`B = ${B}`, bobX + colW / 2, 150)
        }

        // Step 3: Exchange arrows across Eve
        if (dhStep >= 3) {
          drawArrow(c, aliceX + colW + 4, 136, bobX - 4, 136, pal.primary, `A = ${A} →`)
          drawArrow(c, bobX - 4, 168, aliceX + colW + 4, 168, pal.tertiary, `← B = ${B}`)

          c.font = resolveCanvasFont('mono', 11, 600)
          c.fillStyle = pal.error
          c.fillText(`Sees A=${A}, B=${B}`, eveX + eveW / 2, 198)
          c.font = resolveCanvasFont('mono', 10, 500)
          c.fillText(`a = log_g(A)? Hard`, eveX + eveW / 2, 218)
        }

        // Step 4+: Shared secret
        if (dhStep >= 4) {
          c.font = resolveCanvasFont('mono', 11, 600)
          c.fillStyle = pal.onSurface
          c.fillText(`K = ${B}^${dhA} mod ${dhP}`, aliceX + colW / 2, 200)
          c.fillText(`K = ${A}^${dhB} mod ${dhP}`, bobX + colW / 2, 200)

          c.fillStyle = pal.successContainer
          c.strokeStyle = pal.success
          c.lineWidth = 1.6
          c.beginPath()
          c.roundRect(aliceX + 18, 218, colW - 36, 30, 8)
          c.fill()
          c.stroke()
          c.beginPath()
          c.roundRect(bobX + 18, 218, colW - 36, 30, 8)
          c.fill()
          c.stroke()

          c.fillStyle = pal.success
          c.font = resolveCanvasFont('mono', 13, 700)
          c.fillText(`K = ${KA}`, aliceX + colW / 2, 233)
          c.fillText(`K = ${KB}`, bobX + colW / 2, 233)
        }

        if (dhStep >= 5) {
          c.fillStyle = pal.success
          c.font = resolveCanvasFont('mono', 11.5, 700)
          c.fillText(`✓ K_A === K_B === ${KA}`, w / 2, h - 14)
        }

        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Alice Public A</span><span class="lab-kv-val">${dhStep >= 2 ? String(A) : '—'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Bob Public B</span><span class="lab-kv-val">${dhStep >= 2 ? String(B) : '—'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Shared K</span><span class="lab-kv-val">${dhStep >= 4 ? String(KA) : '—'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Eve Knows</span><span class="lab-kv-val">${dhStep >= 3 ? `p,g,A,B (no K)` : `p,g`}</span></div>
        `
      }

      ctx.timeline.bind({
        total: DH_STEP_LABELS.length,
        current: dhStep,
        label: DH_STEP_LABELS[dhStep],
        onSeek: (s) => {
          dhStep = Math.max(0, Math.min(DH_STEP_LABELS.length - 1, s))
          ctx.timeline.update({ current: dhStep, label: DH_STEP_LABELS[dhStep] })
          drawDh()
        },
        onReset: () => {
          dhStep = 0
          ctx.timeline.update({ current: 0, label: DH_STEP_LABELS[0] })
          drawDh()
        },
      })

      activeRedraw = drawDh
      subCleanups.push(observeHiDpiCanvas(canvasWrap, drawDh, { observeTheme: false }))
      drawDh()
    }

    // ── Sub-tab 3: Merkle Tree & ECDSA P-256 ────────────────────────────────

    function renderMerkleTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      // Left: Merkle Tree
      const addBlkBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: '+ Block' })
      const remBlkBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '− Block' })
      const rootTag = el('span', { class: 'lab-tag pri', text: 'Root: ...' })

      const treeWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:230px;cursor:pointer;' })
      const treeCanvas = el('canvas', { class: 'lab-canvas' })
      treeWrap.appendChild(treeCanvas)

      const blocksEditor = el('div', { style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;' })
      const proofBar = el('div', { class: 'lab-toolbar' })

      const merkleBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'SHA-256 Merkle Tree · Click Leaf for Proof' }),
          el('div', { class: 'lab-toolbar' }, [rootTag, addBlkBtn, remBlkBtn]),
        ]),
        treeWrap,
        proofBar,
        blocksEditor,
      ])

      // Right: ECDSA P-256
      const keygenBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'KeyGen' })
      const signBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Sign' })
      const verifyBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Verify' })
      const tamperChk = el('input', { type: 'checkbox', class: 'mdr-switch' })
      tamperChk.checked = ecdsaTamper
      const verifyTag = el('span', { class: 'lab-tag', text: 'READY' })
      const msgArea = el('textarea', { class: 'lab-code', rows: 3 })
      msgArea.value = ecdsaMsg
      const ecdsaKv = el('div', { class: 'lab-kv-grid' })
      const sigPre = el('pre', { class: 'lab-output-pre', style: 'max-height:110px;' })

      const ecdsaBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'ECDSA P-256' }),
          verifyTag,
        ]),
        el('div', { class: 'lab-toolbar' }, [
          keygenBtn,
          signBtn,
          verifyBtn,
          el('label', { class: 'lab-field-label', style: 'margin-left:auto;cursor:pointer;' }, [
            tamperChk,
            'Tamper Verify',
          ]),
        ]),
        msgArea,
        ecdsaKv,
        sigPre,
      ])

      body.appendChild(el('div', { class: 'lab-grid-main-side' }, [merkleBox, ecdsaBox]))

      let levels: MerkleLevel[] = []
      let leafHitboxes: { x: number; y: number; w: number; h: number; idx: number }[] = []

      function rebuildBlockInputs() {
        blocksEditor.innerHTML = ''
        merkleBlocks.forEach((val, idx) => {
          const inp = el('input', {
            class: 'mdr-input lab-input-sm',
            value: val,
            style: idx === merkleSelectedLeaf ? 'border-color:var(--md-sys-color-primary);' : '',
          })
          inp.addEventListener('input', () => {
            merkleBlocks[idx] = inp.value
            void refreshMerkle()
          })
          inp.addEventListener('focus', () => {
            merkleSelectedLeaf = idx
            void refreshMerkle()
          })
          blocksEditor.appendChild(inp)
        })
      }

      async function refreshMerkle() {
        merkleSelectedLeaf = Math.max(0, Math.min(merkleBlocks.length - 1, merkleSelectedLeaf))
        levels = await buildMerkleTree(merkleBlocks)
        if (destroyed) return
        const rootHash = levels[levels.length - 1]?.hashes[0] ?? ''
        rootTag.textContent = `Root: ${rootHash.slice(0, 10)}…`
        drawMerkle()
      }

      function drawMerkle() {
        if (levels.length === 0) return
        const p = getThemePalette()
        const w = Math.max(320, treeWrap.clientWidth || 540)
        const h = 230
        const c = setupCanvas(treeCanvas, w, h)
        c.clearRect(0, 0, w, h)

        const { pathIndices, proofItems } = getMerkleProof(levels, merkleSelectedLeaf)
        const sibMap = new Map<string, 'L' | 'R'>()
        for (const item of proofItems) sibMap.set(`${item.level}:${item.index}`, item.side)

        const numLevels = levels.length
        const nodePos: { x: number; y: number; bw: number; bh: number }[][] = []
        leafHitboxes = []

        // Compute positions top (root) -> bottom (leaves)
        for (let lv = 0; lv < numLevels; lv++) {
          const row = levels[lv].hashes
          const depthFromTop = numLevels - 1 - lv
          const y = 26 + depthFromTop * ((h - 62) / Math.max(1, numLevels - 1))
          const bw = Math.min(82, Math.max(54, (w - 24) / row.length - 8))
          const bh = 26
          const positions: { x: number; y: number; bw: number; bh: number }[] = []
          for (let i = 0; i < row.length; i++) {
            const x = ((i + 0.5) / row.length) * (w - 20) + 10
            positions.push({ x, y, bw, bh })
            if (lv === 0) {
              leafHitboxes.push({ x: x - bw / 2, y: y - bh / 2, w: bw, h: bh, idx: i })
            }
          }
          nodePos.push(positions)
        }

        // Edges
        for (let lv = 0; lv < numLevels - 1; lv++) {
          const row = nodePos[lv]
          const parents = nodePos[lv + 1]
          for (let i = 0; i < row.length; i++) {
            const ch = row[i]
            const par = parents[Math.floor(i / 2)]
            const onPath = pathIndices.has(`${lv}:${i}`)
            c.strokeStyle = onPath ? p.success : p.outlineVariant
            c.lineWidth = onPath ? 2 : 1
            c.beginPath()
            c.moveTo(ch.x, ch.y - ch.bh / 2)
            c.lineTo(par.x, par.y + par.bh / 2)
            c.stroke()
          }
        }

        // Nodes
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        for (let lv = 0; lv < numLevels; lv++) {
          const hashes = levels[lv].hashes
          const row = nodePos[lv]
          for (let i = 0; i < hashes.length; i++) {
            const pos = row[i]
            const key = `${lv}:${i}`
            const isLeafSel = lv === 0 && i === merkleSelectedLeaf
            const isSib = sibMap.has(key)
            const isPath = pathIndices.has(key)

            c.fillStyle = isLeafSel
              ? p.primary
              : isSib
                ? p.warningContainer
                : isPath
                  ? p.successContainer
                  : p.surfaceContainer
            c.strokeStyle = isLeafSel
              ? p.primary
              : isSib
                ? p.warning
                : isPath
                  ? p.success
                  : p.outlineVariant
            c.lineWidth = isLeafSel || isSib ? 2 : 1
            c.beginPath()
            c.roundRect(pos.x - pos.bw / 2, pos.y - pos.bh / 2, pos.bw, pos.bh, 6)
            c.fill()
            c.stroke()

            c.fillStyle = isLeafSel
              ? p.onPrimary
              : isSib
                ? p.warning
                : isPath
                  ? p.success
                  : p.onSurface
            c.font = resolveCanvasFont('mono', 9.5, 600)
            const prefix = isSib ? `${sibMap.get(key)}:` : lv === 0 ? `L${i} ` : ''
            c.fillText(`${prefix}${hashes[i].slice(0, 6)}`, pos.x, pos.y)
          }
        }

        // Proof bar pills
        proofBar.innerHTML = ''
        proofBar.appendChild(el('span', { class: 'lab-tag pri', text: `Leaf #${merkleSelectedLeaf}` }))
        for (const item of proofItems) {
          proofBar.appendChild(
            el('span', { class: 'lab-tag warn', text: `${item.side}:${item.hash.slice(0, 8)}` }),
          )
        }
        proofBar.appendChild(el('span', { class: 'lab-tag ok', text: `✓ Inclusion Proof (${proofItems.length} hashes)` }))
      }

      treeCanvas.addEventListener('click', (e) => {
        const rect = treeCanvas.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        for (const hb of leafHitboxes) {
          if (mx >= hb.x && mx <= hb.x + hb.w && my >= hb.y && my <= hb.y + hb.h) {
            merkleSelectedLeaf = hb.idx
            rebuildBlockInputs()
            drawMerkle()
            return
          }
        }
      })

      addBlkBtn.addEventListener('click', () => {
        if (merkleBlocks.length >= 8) return
        merkleBlocks.push(`Tx${merkleBlocks.length}: Block #${merkleBlocks.length}`)
        rebuildBlockInputs()
        void refreshMerkle()
      })
      remBlkBtn.addEventListener('click', () => {
        if (merkleBlocks.length <= 4) return
        merkleBlocks.pop()
        rebuildBlockInputs()
        void refreshMerkle()
      })

      // ECDSA P-256 operations
      async function ensureKeys(force = false) {
        if (!ecdsaPair || force) {
          ecdsaPair = await crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify'],
          )
          const jwk = await crypto.subtle.exportKey('jwk', ecdsaPair.publicKey)
          ecdsaPubJwk = `x=${(jwk.x ?? '').slice(0, 14)}… y=${(jwk.y ?? '').slice(0, 14)}…`
          ecdsaSig = null
        }
      }

      async function doSign() {
        await ensureKeys(false)
        if (!ecdsaPair || destroyed) return
        ecdsaMsg = msgArea.value
        const data = new TextEncoder().encode(ecdsaMsg)
        const sigBuf = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ecdsaPair.privateKey, data)
        ecdsaSig = new Uint8Array(sigBuf)
        await doVerify()
      }

      async function doVerify() {
        await ensureKeys(false)
        if (!ecdsaPair || destroyed) return
        const payload = ecdsaTamper ? `${msgArea.value} [TAMPERED]` : msgArea.value
        if (!ecdsaSig) {
          verifyTag.textContent = 'UNSIGNED'
          verifyTag.className = 'lab-tag'
          ecdsaKv.innerHTML = `<div class="lab-kv"><span class="lab-kv-label">P-256 PubKey</span><span class="lab-kv-val">${escHtml(ecdsaPubJwk)}</span></div>`
          sigPre.textContent = '(Click Sign to generate 64-byte ECDSA signature)'
          return
        }
        const ok = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          ecdsaPair.publicKey,
          ecdsaSig,
          new TextEncoder().encode(payload),
        )
        verifyTag.textContent = ok ? 'SIGNATURE VALID' : 'INVALID (TAMPERED)'
        verifyTag.className = `lab-tag ${ok ? 'ok' : 'err'}`
        ecdsaKv.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">PubKey (P-256)</span><span class="lab-kv-val">${escHtml(ecdsaPubJwk)}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Verified Payload</span><span class="lab-kv-val">${escHtml(payload)}</span></div>
        `
        sigPre.textContent = `r||s (64B hex):\n${toHex(ecdsaSig)}`
      }

      keygenBtn.addEventListener('click', () => {
        void ensureKeys(true).then(() => doSign())
      })
      signBtn.addEventListener('click', () => void doSign())
      verifyBtn.addEventListener('click', () => void doVerify())
      tamperChk.addEventListener('change', () => {
        ecdsaTamper = tamperChk.checked
        void doVerify()
      })
      msgArea.addEventListener('input', () => {
        ecdsaMsg = msgArea.value
        if (ecdsaSig) void doVerify()
      })

      activeRedraw = drawMerkle
      subCleanups.push(observeHiDpiCanvas(treeWrap, drawMerkle, { observeTheme: false }))

      rebuildBlockInputs()
      void refreshMerkle()
      void doSign()
    }

    // ── Sub-tab 4: Web Security Range (SQLi / XSS+CSP / CSRF+SameSite) ──────

    function renderWebRangeTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const innerTabs = createSubTabs<'sqli' | 'xss' | 'csrf'>(
        [
          { id: 'sqli', label: 'SQL Injection' },
          { id: 'xss', label: 'XSS & CSP' },
          { id: 'csrf', label: 'CSRF & SameSite' },
        ],
        webRangeTab,
        (id) => {
          webRangeTab = id
          renderWebPane()
        },
      )
      const pane = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
      body.append(el('div', { class: 'lab-toolbar' }, [innerTabs]), pane)

      let paneCleanups: (() => void)[] = []
      const clearPane = () => {
        for (const fn of paneCleanups) fn()
        paneCleanups = []
      }
      subCleanups.push(clearPane)

      function renderWebPane() {
        clearPane()
        pane.innerHTML = ''
        if (webRangeTab === 'sqli') renderSqliPane()
        else if (webRangeTab === 'xss') renderXssPane()
        else renderCsrfPane()
      }

      // 4A. SQLi Lab (real sql.js)
      function renderSqliPane() {
        let prepared = false
        const userInp = el('input', {
          class: 'mdr-input lab-input-sm',
          value: `admin' OR '1'='1' --`,
          style: 'min-width:220px;',
        })
        const passInp = el('input', {
          class: 'mdr-input lab-input-sm',
          value: 'wrongpass',
          style: 'width:130px;',
        })
        const modeTabs = createSubTabs<'vuln' | 'prep'>(
          [
            { id: 'vuln', label: 'Vulnerable Concat' },
            { id: 'prep', label: 'Prepared (?)' },
          ],
          'vuln',
          (m) => {
            prepared = m === 'prep'
            void execLogin()
          },
        )
        const loginBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Login' })
        const statusTag = el('span', { class: 'lab-tag', text: 'READY' })
        const sqlPre = el('pre', { class: 'lab-output-pre' })
        const resWrap = el('div', { class: 'lab-table-wrap' })

        const payloads = [
          { label: "OR '1'='1'", u: `admin' OR '1'='1' --`, p: 'x' },
          { label: 'UNION Dump', u: `' UNION SELECT id,username,password,secret FROM users --`, p: 'x' },
          { label: 'Normal Alice', u: 'alice', p: 'alice123' },
        ]
        const chipBar = el('div', { class: 'lab-toolbar' })
        for (const pl of payloads) {
          const b = el('button', { type: 'button', class: 'mdr-chip', text: pl.label })
          b.addEventListener('click', () => {
            userInp.value = pl.u
            passInp.value = pl.p
            void execLogin()
          })
          chipBar.appendChild(b)
        }

        pane.appendChild(
          el('div', { class: 'lab-box' }, [
            el('div', { class: 'lab-box-head' }, [
              el('span', { class: 'lab-box-title', text: 'SQL Injection' }),
              el('div', { class: 'lab-toolbar' }, [modeTabs, statusTag]),
            ]),
            el('div', { class: 'lab-toolbar' }, [
              el('span', { class: 'lab-field-label', text: 'Username' }), userInp,
              el('span', { class: 'lab-field-label', text: 'Password' }), passInp,
              loginBtn,
            ]),
            chipBar,
            sqlPre,
            resWrap,
          ]),
        )

        async function execLogin() {
          try {
            if (!sqliDb) {
              const SQL = await getSqlJs()
              if (destroyed) return
              sqliDb = new SQL.Database()
              sqliDb.run(`
                CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password TEXT, role TEXT, secret TEXT);
                INSERT INTO users VALUES (1, 'admin', 's3cr3t!99', 'admin', 'FLAG{sqlite_sqli_root}');
                INSERT INTO users VALUES (2, 'alice', 'alice123', 'user', 'Alice private note');
                INSERT INTO users VALUES (3, 'bob', 'hunter2', 'user', 'Bob api token');
              `)
            }
            const u = userInp.value
            const pw = passInp.value
            let cols: string[] = []
            let rows: unknown[][] = []

            if (prepared) {
              const stmtSql = `SELECT id, username, role, secret FROM users WHERE username = ? AND password = ?`
              sqlPre.textContent = `Prepared SQL:\n${stmtSql}\nBound Params: [${JSON.stringify(u)}, ${JSON.stringify(pw)}]`
              const stmt = sqliDb.prepare(stmtSql)
              stmt.bind([u, pw])
              cols = stmt.getColumnNames()
              while (stmt.step()) rows.push(stmt.get())
              stmt.free()
            } else {
              const rawSql = `SELECT id, username, role, secret FROM users WHERE username = '${u}' AND password = '${pw}'`
              sqlPre.textContent = `Executed SQL (String Concat):\n${rawSql}`
              const r = sqliDb.exec(rawSql)
              if (r[0]) {
                cols = r[0].columns
                rows = r[0].values
              }
            }

            if (rows.length > 0 && !prepared && u.includes("'")) {
              statusTag.textContent = `AUTH BYPASSED (${rows.length} rows leaked)`
              statusTag.className = 'lab-tag err'
            } else if (rows.length > 0) {
              statusTag.textContent = `AUTHENTICATED (${rows.length} row)`
              statusTag.className = 'lab-tag ok'
            } else {
              statusTag.textContent = prepared ? 'SAFE · 0 rows (Login Denied)' : '0 rows (Login Denied)'
              statusTag.className = 'lab-tag ok'
            }

            if (rows.length > 0) {
              const ths = cols.map((c) => `<th>${escHtml(c)}</th>`).join('')
              const trs = rows
                .map((row) => `<tr>${row.map((v) => `<td>${escHtml(String(v ?? ''))}</td>`).join('')}</tr>`)
                .join('')
              resWrap.innerHTML = `<table class="lab-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`
            } else {
              resWrap.innerHTML = `<div style="padding:10px;font-size:12px;" class="mdr-muted">No matching user rows returned.</div>`
            }
          } catch (err) {
            statusTag.textContent = 'SQL Syntax Error'
            statusTag.className = 'lab-tag warn'
            resWrap.innerHTML = `<pre class="lab-output-pre">${escHtml(err instanceof Error ? err.message : String(err))}</pre>`
          }
        }

        loginBtn.addEventListener('click', () => void execLogin())
        void execLogin()
      }

      // 4B. XSS & CSP Sandbox
      function renderXssPane() {
        let mode: 'raw' | 'escaped' | 'csp' = 'raw'
        const payloadInp = el('input', {
          class: 'mdr-input lab-input-sm',
          value: `<img src=x onerror="parent.postMessage({mdrXss:true,via:'img.onerror'},'*')">`,
          style: 'flex:1;min-width:260px;',
        })
        const modeSeg = createSubTabs<'raw' | 'escaped' | 'csp'>(
          [
            { id: 'raw', label: 'Raw innerHTML' },
            { id: 'escaped', label: 'HTML Escaped' },
            { id: 'csp', label: 'Strict CSP' },
          ],
          'raw',
          (m) => {
            mode = m
            renderFrame()
          },
        )
        const runBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Render' })
        const statusTag = el('span', { class: 'lab-tag', text: 'WAITING' })

        const iframe = el('iframe', {
          sandbox: 'allow-scripts',
          style: 'width:100%;height:110px;border-radius:10px;border:1px solid var(--md-sys-color-outline-variant);background:#fff;',
        })
        const headerPre = el('pre', { class: 'lab-output-pre', style: 'max-height:100px;' })

        const presets = [
          { label: 'img onerror', v: `<img src=x onerror="parent.postMessage({mdrXss:true,via:'img.onerror'},'*')">` },
          { label: 'svg onload', v: `<svg onload="parent.postMessage({mdrXss:true,via:'svg.onload'},'*')"></svg>` },
          { label: 'Benign HTML', v: `<b>Hello</b> <i>World</i>` },
        ]
        const chipBar = el('div', { class: 'lab-toolbar' })
        for (const pr of presets) {
          const b = el('button', { type: 'button', class: 'mdr-chip', text: pr.label })
          b.addEventListener('click', () => {
            payloadInp.value = pr.v
            renderFrame()
          })
          chipBar.appendChild(b)
        }

        pane.appendChild(
          el('div', { class: 'lab-box' }, [
            el('div', { class: 'lab-box-head' }, [
              el('span', { class: 'lab-box-title', text: 'XSS & CSP' }),
              el('div', { class: 'lab-toolbar' }, [modeSeg, statusTag]),
            ]),
            el('div', { class: 'lab-toolbar' }, [payloadInp, runBtn]),
            chipBar,
            iframe,
            headerPre,
          ]),
        )

        const onMsg = (ev: MessageEvent) => {
          if (ev.source !== iframe.contentWindow) return
          const d = ev.data as { mdrXss?: boolean; via?: string } | null
          if (d?.mdrXss) {
            statusTag.textContent = `XSS EXECUTED (${d.via ?? 'script'})`
            statusTag.className = 'lab-tag err'
          }
        }
        window.addEventListener('message', onMsg)
        paneCleanups.push(() => window.removeEventListener('message', onMsg))

        function renderFrame() {
          const raw = payloadInp.value
          if (mode === 'escaped') {
            statusTag.textContent = 'SAFE · HTML ESCAPED'
            statusTag.className = 'lab-tag ok'
            headerPre.textContent = `Output (textContent / escHtml):\n${escHtml(raw)}`
            iframe.srcdoc = `<!doctype html><body style="font:13px monospace;margin:10px;color:#1f1f1f;">${escHtml(raw)}</body>`
          } else if (mode === 'csp') {
            statusTag.textContent = 'HARDENED · CSP script-src none'
            statusTag.className = 'lab-tag ok'
            const csp = `default-src 'none'; script-src 'none'; style-src 'unsafe-inline';`
            headerPre.textContent = `Content-Security-Policy: ${csp}\nInline handlers & <script> blocked by browser.`
            iframe.srcdoc = `<!doctype html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body style="font:13px sans-serif;margin:10px;color:#1f1f1f;">${raw}</body>`
          } else {
            statusTag.textContent = 'NO SCRIPT FIRED'
            statusTag.className = 'lab-tag warn'
            headerPre.textContent = `Sink: el.innerHTML = payload  (No sanitization, No CSP)`
            iframe.srcdoc = `<!doctype html><body style="font:13px sans-serif;margin:10px;color:#1f1f1f;">${raw}</body>`
          }
        }

        runBtn.addEventListener('click', renderFrame)
        renderFrame()
      }

      // 4C. CSRF & SameSite Simulator
      function renderCsrfPane() {
        let sameSite: 'None' | 'Lax' | 'Strict' = 'None'
        let reqMethod: 'POST' | 'GET' = 'POST'
        let csrfToken: 'missing' | 'valid' = 'missing'

        const ssSeg = createSubTabs<'None' | 'Lax' | 'Strict'>(
          [
            { id: 'None', label: 'SameSite=None' },
            { id: 'Lax', label: 'SameSite=Lax' },
            { id: 'Strict', label: 'SameSite=Strict' },
          ],
          sameSite,
          (v) => { sameSite = v; updateCsrf() },
        )
        const methSeg = createSubTabs<'POST' | 'GET'>(
          [
            { id: 'POST', label: 'Cross-Site POST' },
            { id: 'GET', label: 'Top-Level GET' },
          ],
          reqMethod,
          (v) => { reqMethod = v; updateCsrf() },
        )
        const tokSeg = createSubTabs<'missing' | 'valid'>(
          [
            { id: 'missing', label: 'No CSRF Token' },
            { id: 'valid', label: 'Valid Token' },
          ],
          csrfToken,
          (v) => { csrfToken = v; updateCsrf() },
        )

        const verdictTag = el('span', { class: 'lab-tag', text: '' })
        const kvGrid = el('div', { class: 'lab-kv-grid' })
        const reqPre = el('pre', { class: 'lab-output-pre' })

        pane.appendChild(
          el('div', { class: 'lab-box' }, [
            el('div', { class: 'lab-box-head' }, [
              el('span', { class: 'lab-box-title', text: 'Cross-Site Request: evil.example → bank.local/transfer' }),
              verdictTag,
            ]),
            el('div', { class: 'lab-toolbar' }, [ssSeg, methSeg, tokSeg]),
            kvGrid,
            reqPre,
          ]),
        )

        function updateCsrf() {
          // Real browser SameSite cookie attachment rules:
          // None (+Secure): sent on cross-site POST & GET
          // Lax: blocked on cross-site POST; sent on top-level navigation GET
          // Strict: never sent on cross-site requests
          const cookieSent =
            sameSite === 'None' || (sameSite === 'Lax' && reqMethod === 'GET')
          const tokenRequired = reqMethod === 'POST'
          const tokenOk = !tokenRequired || csrfToken === 'valid'
          const exploited = cookieSent && tokenOk

          if (exploited) {
            verdictTag.textContent = 'CSRF SUCCEEDED (VULNERABLE)'
            verdictTag.className = 'lab-tag err'
          } else if (!cookieSent) {
            verdictTag.textContent = `BLOCKED · SameSite=${sameSite} omitted cookie`
            verdictTag.className = 'lab-tag ok'
          } else {
            verdictTag.textContent = 'BLOCKED · Invalid/Missing CSRF Token'
            verdictTag.className = 'lab-tag ok'
          }

          kvGrid.innerHTML = `
            <div class="lab-kv"><span class="lab-kv-label">Cookie Sent?</span><span class="lab-kv-val">${cookieSent ? 'YES (session=s3cr3t)' : 'OMITTED'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">Token Check</span><span class="lab-kv-val">${tokenOk ? 'PASS' : 'REJECT (403)'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">Outcome</span><span class="lab-kv-val">${exploited ? '200 Transfer $500' : '401 / 403 Blocked'}</span></div>
          `

          const lines = [
            `${reqMethod} /transfer?to=attacker&amt=500 HTTP/1.1`,
            `Host: bank.local`,
            `Origin: https://evil.example`,
            `Sec-Fetch-Site: cross-site`,
            cookieSent
              ? `Cookie: session=s3cr3t   # Set-Cookie: SameSite=${sameSite}`
              : `# Cookie OMITTED by browser (SameSite=${sameSite})`,
            reqMethod === 'POST'
              ? csrfToken === 'valid'
                ? `X-CSRF-Token: 9f81b3a4c2d0  # matches session`
                : `# X-CSRF-Token missing`
              : `# GET state-change (anti-pattern)`,
          ]
          reqPre.textContent = lines.join('\n')
        }

        updateCsrf()
      }

      renderWebPane()
    }

    function renderSub() {
      ctx.timeline.pause()
      ctx.timeline.setWhatIf(null)
      if (activeSub === 'modes') renderModesTab()
      else if (activeSub === 'dh') renderDhTab()
      else if (activeSub === 'merkle') renderMerkleTab()
      else renderWebRangeTab()
    }

    renderSub()

    return {
      destroy() {
        destroyed = true
        clearSubCleanups()
        for (const fn of cleanups) fn()
        ctx.timeline.clear()
        if (sqliDb) {
          sqliDb.close()
          sqliDb = null
        }
      },
      reset() {
        bitmap = makePresetBitmap('penguin')
        bitmapPreset = 'penguin'
        flipBit = false
        modeStep = 0
        dhP = 97
        dhG = 5
        dhA = 36
        dhB = 58
        dhStep = 5
        merkleBlocks = ['Tx0: Alice→Bob 5', 'Tx1: Bob→Carol 2', 'Tx2: Dave→Eve 8', 'Tx3: Eve→Ada 3']
        merkleSelectedLeaf = 1
        ecdsaTamper = false
        renderSub()
      },
    }
  },
}

// ── Canvas Drawing Helpers ──────────────────────────────────────────────────

function drawEntityBox(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  fill: string,
  stroke: string,
  pal: ReturnType<typeof getThemePalette>,
) {
  c.fillStyle = fill
  c.globalAlpha = 0.28
  c.beginPath()
  c.roundRect(x, y, w, h, 12)
  c.fill()
  c.globalAlpha = 1
  c.strokeStyle = stroke
  c.lineWidth = 1.5
  c.stroke()

  c.fillStyle = stroke
  c.font = resolveCanvasFont('ui', 11, 700)
  c.textAlign = 'center'
  c.textBaseline = 'top'
  c.fillText(title, x + w / 2, y + 10)
  c.fillStyle = pal.onSurface
}

function drawArrow(
  c: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  label: string,
) {
  c.strokeStyle = color
  c.fillStyle = color
  c.lineWidth = 2
  c.beginPath()
  c.moveTo(x1, y1)
  c.lineTo(x2, y2)
  c.stroke()

  const dir = x2 > x1 ? 1 : -1
  c.beginPath()
  c.moveTo(x2, y2)
  c.lineTo(x2 - dir * 7, y2 - 4)
  c.lineTo(x2 - dir * 7, y2 + 4)
  c.closePath()
  c.fill()

  c.font = resolveCanvasFont('mono', 10.5, 700)
  c.textAlign = 'center'
  c.textBaseline = 'bottom'
  c.fillText(label, (x1 + x2) / 2, y1 - 4)
}
