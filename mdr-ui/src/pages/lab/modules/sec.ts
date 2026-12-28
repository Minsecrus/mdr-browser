/**
 * Security & Cryptography Lab Module (mdr://lab?module=sec)
 * 1. Block modes: a picture in ECB, CBC and CTR, and what one flipped bit does
 * 2. Diffie-Hellman: Alice and Bob step by step, with Eve listening
 * 3. Merkle tree and ECDSA P-256, with the SHA-256 and the signatures of WebCrypto
 * 4. Web attacks on data in this page: SQL injection (sql.js), XSS and CSP, CSRF and SameSite
 */

import './sec.css'
import { getCanvasPointerPos } from '@shared/canvas-hidpi'
import type { Database } from 'sql.js'
import {
  el,
  escHtml,
  getSqlJs,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { L, button, choice, examples, facts, field, form, gap, heading, legend, panel, picture, power, split, status, table, toggle } from '../ui'

type SecSubTab = 'modes' | 'dh' | 'merkle' | 'web'

// ── 1. 64-bit Feistel Block Cipher + 24×24 Bitmap Presets ───────────────────

const IMG_SIZE = 24
const PIXEL_COUNT = IMG_SIZE * IMG_SIZE // 576 bytes = 72 blocks of 8 bytes (64 bits)
const BLOCK_COUNT = PIXEL_COUNT / 8
const FLIP_BLOCK_IDX = 28 // the middle of a row, about half way down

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

type BitmapPreset = 'penguin' | 'grid' | 'checker' | 'clear'

function makePresetBitmap(preset: BitmapPreset): Uint8Array {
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

/** The largest p that is offered. It is a prime itself. */
const DH_MAX_P = 999983

function nextPrime(from: number): number {
  const isPrime = (n: number) => {
    for (let d = 2; d * d <= n; d++) if (n % d === 0) return false
    return n > 1
  }
  let n = from
  while (!isPrime(n)) n++
  return n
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

// ── 4. Attacks on Data in This Page ─────────────────────────────────────────

const SQL_PAYLOADS = {
  always: { user: `admin' OR '1'='1' --`, password: 'x' },
  union: { user: `' UNION SELECT id,username,password,secret FROM users --`, password: 'x' },
  alice: { user: 'alice', password: 'alice123' },
}

const XSS_PAYLOADS = {
  img: `<img src=x onerror="parent.postMessage({mdrXss:true,via:'img.onerror'},'*')">`,
  svg: `<svg onload="parent.postMessage({mdrXss:true,via:'svg.onload'},'*')"></svg>`,
  harmless: `<b>Hello</b> <i>World</i>`,
}

/** The hashes on the way from a leaf to the root, worked out from its text and the proof alone. */
async function followProof(text: string, proof: MerkleProofItem[]): Promise<string[]> {
  const path = [await sha256Hex(text)]
  for (const { side, hash } of proof) {
    const own = path[path.length - 1]
    path.push(await sha256Hex(side === 'L' ? `${hash}:${own}` : `${own}:${hash}`))
  }
  return path
}

// ── Module Definition ───────────────────────────────────────────────────────

export const secModule: LabModuleDefinition = {
  id: 'sec',
  titleEn: 'Security',
  titleZh: '安全与密码',
  aliases: ['sec', 'crypto', 'aes', 'dh', 'merkle', 'xss', 'sqli', 'csp', 'security'],

  mount(ctx: LabContext): LabModuleInstance {
    const body = ctx.container

    let activeSub: SecSubTab = 'modes'
    // The roadmap links to a topic by input alone, such as "ecdh".
    const asked = ctx.initialSub ?? ctx.initialInput ?? ''
    if (/dh|diffie/i.test(asked)) activeSub = 'dh'
    else if (/merkle|ecdsa|sign|hash/i.test(asked)) activeSub = 'merkle'
    else if (/web|xss|sqli|csp|csrf/i.test(asked)) activeSub = 'web'

    // What stays when the tab changes
    let bitmap: Uint8Array = new Uint8Array()
    let key0 = 0
    let key1 = 0
    let iv0 = 0
    let iv1 = 0
    let flipBit = false
    let decrypted = false
    const resetModes = () => {
      bitmap = makePresetBitmap('penguin')
      ;[key0, key1, iv0, iv1] = [0x2b7e1516, 0x28aed2a6, 0x51a3f209, 0x89c4e711]
      flipBit = false
      decrypted = false
    }
    resetModes()

    let dhP = 0
    let dhG = 0
    let dhA = 0
    let dhB = 0
    let dhStep = 0
    const resetDh = () => {
      ;[dhP, dhG, dhA, dhB, dhStep] = [97, 5, 36, 58, 5]
    }
    resetDh()

    let merkleBlocks: string[] = []
    let merkleSelectedLeaf = 0
    let ecdsaPair: CryptoKeyPair | null = null
    let ecdsaPublic = ''
    let ecdsaMsg = ''
    let ecdsaSig: Uint8Array<ArrayBuffer> | null = null
    let ecdsaTamper = false
    const payment = (from: string, to: string, amount: number) => L(`${from} 给 ${to} ${amount} 元`, `${from} pays ${to} ${amount}`)
    const resetMerkle = () => {
      merkleBlocks = [payment('Alice', 'Bob', 5), payment('Bob', 'Carol', 2), payment('Dave', 'Eve', 8), payment('Eve', 'Ada', 3)]
      merkleSelectedLeaf = 1
      ecdsaPair = null
      ecdsaMsg = payment('Alice', 'Bob', 100)
      ecdsaSig = null
      ecdsaTamper = false
    }
    resetMerkle()

    let web: {
      attack: 'sqli' | 'xss' | 'csrf'
      user: string
      password: string
      prepared: boolean
      comment: string
      defence: 'raw' | 'escaped' | 'csp'
      method: 'POST' | 'GET'
      sameSite: 'None' | 'Lax' | 'Strict'
      token: boolean
    }
    const resetWeb = () => {
      web = {
        attack: 'sqli',
        user: SQL_PAYLOADS.always.user,
        password: SQL_PAYLOADS.always.password,
        prepared: false,
        comment: XSS_PAYLOADS.img,
        defence: 'raw',
        method: 'POST',
        sameSite: 'None',
        token: false,
      }
    }
    resetWeb()
    let database: Promise<Database> | null = null

    ctx.showTabs<SecSubTab>(
      [
        { id: 'modes', title: L('分组模式', 'Block modes'), hint: L('同一张图用 ECB、CBC、CTR 加密，看 ECB 为什么会泄露图案。', 'Encrypt a picture with ECB, CBC and CTR, and see why ECB gives the pattern away.') },
        { id: 'dh', title: L('密钥交换', 'Key exchange'), hint: L('Alice 和 Bob 公开通信，却能算出只有两人知道的密钥。', 'Alice and Bob talk in public, and still get a key that only they know.') },
        { id: 'merkle', title: L('Merkle 树与签名', 'Merkle tree & signatures'), hint: L('点一个叶子看它的存在证明；再篡改消息，看签名还能不能通过。', 'Click a leaf for its proof. Then tamper with the message, and see if the signature still holds.') },
        { id: 'web', title: L('Web 攻防', 'Web attacks'), hint: L('在本地试 SQL 注入、XSS 和 CSRF，以及各自的防御。', 'Try SQL injection, XSS and CSRF on this computer, and what stops them.') },
      ],
      activeSub,
      (id) => {
        activeSub = id
        render()
      },
    )

    // ── 1. Block Modes ──────────────────────────────────────────────────────

    function renderModesTab() {
      let out = runBlockModes(bitmap, key0, key1, iv0, iv1, flipBit)
      const kindsOf = (data: Uint8Array) => new Set(Array.from({ length: BLOCK_COUNT }, (_, i) => readBlock64(data, i).join())).size

      /** A picture of 24 x 24 pixels: whole, square and sharp at every size. */
      const bitmapView = (label: string, data: () => Uint8Array) =>
        picture(label, 0, (c, w, h) => {
          const p = getThemePalette()
          const size = Math.floor((Math.min(w, h) * 2) / IMG_SIZE) / 2
          const left = Math.floor((w - size * IMG_SIZE) / 2)
          const top = Math.floor((h - size * IMG_SIZE) / 2)
          c.clearRect(0, 0, w, h)
          data().forEach((value, i) => {
            c.fillStyle = decrypted && value !== bitmap[i] ? p.error : `rgb(${value},${value},${value})`
            c.fillRect(left + (i % IMG_SIZE) * size, top + Math.floor(i / IMG_SIZE) * size, size, size)
          })
          if (flipBit && !decrypted && data() !== bitmap) {
            const first = FLIP_BLOCK_IDX * 8
            c.strokeStyle = p.error
            c.lineWidth = 2
            c.strokeRect(left + (first % IMG_SIZE) * size, top + Math.floor(first / IMG_SIZE) * size, 8 * size, size)
          }
        })
      const modes = [
        { name: 'ECB', cipher: () => out.ecbC, back: () => out.ecbD },
        { name: 'CBC', cipher: () => out.cbcC, back: () => out.cbcD },
        { name: 'CTR', cipher: () => out.ctrC, back: () => out.ctrD },
      ]
      const original = bitmapView(L('原图，可以在上面画', 'The original, to draw on'), () => bitmap)
      const views = modes.map((mode) => bitmapView(mode.name, () => (decrypted ? mode.back() : mode.cipher())))
      const results = modes.map(() => el('p'))

      const sync = () => {
        out = runBlockModes(bitmap, key0, key1, iv0, iv1, flipBit)
        modes.forEach((mode, i) => {
          if (!decrypted) {
            const kinds = kindsOf(mode.cipher())
            results[i].className = kinds < BLOCK_COUNT ? 'is-bad' : 'is-good'
            results[i].textContent =
              kinds < BLOCK_COUNT
                ? L(`${BLOCK_COUNT} 块密文，只有 ${kinds} 种`, `Only ${kinds} kinds among ${BLOCK_COUNT} blocks`)
                : L(`${BLOCK_COUNT} 块密文，各不相同`, `All ${BLOCK_COUNT} blocks are different`)
            return
          }
          const wrong = Array.from(mode.back(), (value, at) => (value !== bitmap[at] ? at : -1)).filter((at) => at >= 0)
          const blocks = new Set(wrong.map((at) => at >> 3)).size
          results[i].className = wrong.length ? 'is-bad' : 'is-good'
          results[i].textContent = wrong.length
            ? L(`${blocks} 块里错了 ${wrong.length} 个像素`, `${wrong.length} wrong ${wrong.length === 1 ? 'pixel' : 'pixels'} in ${blocks} ${blocks === 1 ? 'block' : 'blocks'}`)
            : L('和原图一样', 'Same as the original')
        })
        for (const view of [original, ...views]) view.draw()
      }

      // Draw on the original: a stroke has the colour that its first pixel did not have.
      original.canvas.setAttribute('class', 'lab-sec-draw')
      let ink: number | null = null
      let last = { column: 0, row: 0 }
      const pixelAt = (e: PointerEvent) => {
        const { x, y, width, height } = getCanvasPointerPos(original.canvas, e)
        const size = Math.floor((Math.min(width, height) * 2) / IMG_SIZE) / 2
        return {
          column: Math.floor((x - Math.floor((width - size * IMG_SIZE) / 2)) / size),
          row: Math.floor((y - Math.floor((height - size * IMG_SIZE) / 2)) / size),
        }
      }
      const isInside = (at: { column: number; row: number }) => Math.min(at.column, at.row) >= 0 && Math.max(at.column, at.row) < IMG_SIZE
      const drawTo = (next: { column: number; row: number }) => {
        // A fast stroke skips pixels: fill in the line from the last one.
        const steps = Math.max(1, Math.abs(next.column - last.column), Math.abs(next.row - last.row))
        for (let i = 0; i <= steps; i++) {
          const at = {
            column: Math.round(last.column + ((next.column - last.column) * i) / steps),
            row: Math.round(last.row + ((next.row - last.row) * i) / steps),
          }
          if (isInside(at)) bitmap[at.row * IMG_SIZE + at.column] = ink!
        }
        last = next
        sync()
      }
      original.canvas.addEventListener('pointerdown', (e) => {
        const at = pixelAt(e)
        if (!isInside(at)) return
        original.canvas.setPointerCapture(e.pointerId)
        ink = bitmap[at.row * IMG_SIZE + at.column] < 120 ? 245 : 24
        last = at
        drawTo(at)
      })
      original.canvas.addEventListener('pointermove', (e) => {
        if (ink !== null) drawTo(pixelAt(e))
      })
      const lift = () => (ink = null)
      original.canvas.addEventListener('pointerup', lift)
      original.canvas.addEventListener('pointercancel', lift)

      const use = (preset: BitmapPreset) => () => {
        bitmap = makePresetBitmap(preset)
        sync()
      }
      const figure = (view: HTMLElement, name: string, below: HTMLElement) =>
        el('figure', {}, [view, el('figcaption', {}, [el('b', { text: name }), below])])

      const render = () => {
        body.replaceChildren(
          form(
            examples([
              [L('企鹅', 'Penguin'), use('penguin')],
              [L('方框', 'Frames'), use('grid')],
              [L('棋盘', 'Chessboard'), use('checker')],
              [L('白纸，自己画', 'Blank, to draw on'), use('clear')],
            ]),
            button(L('换一个密钥和 IV', 'New key and IV'), () => {
              ;[key0, key1, iv0, iv1] = crypto.getRandomValues(new Uint32Array(4))
              sync()
            }),
            gap(),
            toggle(L('传输中翻转密文的 1 位', 'Flip 1 bit of the ciphertext on the way'), flipBit, (on) => {
              flipBit = on
              // What the flip does is only to be seen once it is decrypted.
              decrypted = on || decrypted
              render()
            }),
            choice<'cipher' | 'back'>(L('显示什么', 'What to show'), [['cipher', L('密文', 'Ciphertext')], ['back', L('解密后', 'Decrypted')]], decrypted ? 'back' : 'cipher', (shown) => {
              decrypted = shown === 'back'
              sync()
            }),
          ),
          panel(
            el('div', { class: 'lab-sec-modes' }, [
              figure(original.node, L('原图', 'Original'), el('p', { text: L('用鼠标在上面画', 'Draw on it with the mouse') })),
              ...modes.map((mode, i) => figure(views[i].node, mode.name, results[i])),
            ]),
          ),
        )
        sync()
      }
      render()
    }

    // ── 2. Diffie-Hellman ───────────────────────────────────────────────────

    function renderDhTab() {
      const steps = [
        L('约定 p 和 g', 'Agree on p and g'),
        L('各想一个秘密数', 'Pick a secret each'),
        L('算出公开数', 'Work out the public numbers'),
        L('交换公开数', 'Swap the public numbers'),
        L('算出共享密钥 K', 'Work out the shared key K'),
        L('比较两边的 K', 'Compare both keys'),
      ]
      const number = () => el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 6, inputmode: 'numeric', spellcheck: 'false' })
      const inputs = { p: number(), g: number(), a: number(), b: number() }
      const message = el('div', { class: 'lab-sec-message' })
      const exchange = el('div', { class: 'lab-sec-dh' })
      const outcome = el('div', { class: 'lab-sec-stack' })

      const sync = () => {
        inputs.p.value = String(dhP)
        inputs.g.value = String(dhG)
        inputs.a.value = String(dhA)
        inputs.b.value = String(dhB)
        const mod = (base: number, exponent: number) => Number(modPow(BigInt(base), BigInt(exponent), BigInt(dhP)))
        const A = mod(dhG, dhA)
        const B = mod(dhG, dhB)
        const keys = [mod(B, dhA), mod(A, dhB)]
        const formula = (name: string, base: number, exponent: number, result: number) =>
          el('div', {}, [power(`${name} = ${base}^${exponent} mod ${dhP} = `), el('strong', { text: String(result) })])
        const arrow = (way: 'right' | 'left', text: string) => el('div', { class: `lab-sec-arrow is-${way}` }, [text, el('i')])

        const rows: (string | Node)[][] = [
          ['', el('div', { class: 'lab-sec-public' }, [el('span', { text: `p = ${dhP}` }), el('span', { text: `g = ${dhG}` })]), ''],
          [`a = ${dhA}`, '', `b = ${dhB}`],
          [formula('A', dhG, dhA, A), '', formula('B', dhG, dhB, B)],
          ['', el('div', {}, [arrow('right', `A = ${A}`), arrow('left', `B = ${B}`)]), ''],
          [
            formula('K', B, dhA, keys[0]),
            el('span', { class: 'lab-sec-words', text: L('没有 a 或 b，代不进公式', 'Without a or b there is nothing to put into the formula') }),
            formula('K', A, dhB, keys[1]),
          ],
        ]
        exchange.replaceChildren(
          table(
            [L('步骤', 'Step'), L('Alice 这边', 'Alice’s side'), L('公开：Eve 也看得到', 'Public: Eve sees it too'), L('Bob 这边', 'Bob’s side')],
            rows.map((cells, i) => [steps[i], ...(i <= dhStep ? cells : ['', '', ''])]),
            { active: dhStep },
          ),
        )
        outcome.replaceChildren(
          dhStep < 5
            ? ''
            : status(
                keys[0] === keys[1]
                  ? L(`两边算出的 K 相同，都是 ${keys[0]}`, `Both got the same K: ${keys[0]}`)
                  : L('两边算出的 K 不同', 'The keys are different'),
                keys[0] === keys[1] ? 'good' : 'bad',
              ),
        )
      }

      /** Takes what was typed. What cannot be used is changed to the nearest that can, and says so. */
      const read = () => {
        const said: string[] = []
        const take = (name: string, input: HTMLInputElement, low: number, high: number, before: number) => {
          const typed = input.value.trim()
          const n = typed ? Math.floor(Number(typed)) : NaN
          const value = Math.max(low, Math.min(high, Number.isNaN(n) ? before : n))
          if (String(value) !== typed) said.push(L(`${name} 要是 ${low} 到 ${high} 的整数，已改成 ${value}`, `${name} has to be a whole number from ${low} to ${high}, and is now ${value}`))
          return value
        }
        const p = take('p', inputs.p, 5, DH_MAX_P, dhP)
        dhP = nextPrime(p)
        if (dhP !== p) said.push(L(`${p} 不是质数，p 已改成 ${dhP}`, `${p} is not a prime, so p is now ${dhP}`))
        dhG = take('g', inputs.g, 2, dhP - 2, dhG)
        dhA = take('a', inputs.a, 1, dhP - 2, dhA)
        dhB = take('b', inputs.b, 1, dhP - 2, dhB)
        message.replaceChildren(...said.map((text) => status(text, 'warn')))
        sync()
      }
      for (const input of Object.values(inputs)) input.addEventListener('change', read)
      const use = (p: number, g: number, a: number, b: number) => {
        ;[dhP, dhG, dhA, dhB] = [p, g, a, b]
        message.replaceChildren()
        sync()
      }

      body.replaceChildren(
        form(
          field(L('质数 p', 'Prime p'), inputs.p),
          field(L('底数 g', 'Base g'), inputs.g),
          field(L('Alice 的 a', 'a of Alice'), inputs.a),
          field(L('Bob 的 b', 'b of Bob'), inputs.b),
          examples(
            ([[23, 5, 6, 15], [97, 5, 36, 58], [353, 3, 97, 233], [7919, 7, 1234, 5678]] as const).map(
              ([p, g, a, b]) => [`p = ${p}, g = ${g}`, () => use(p, g, a, b)] as const,
            ),
          ),
          gap(),
          button(L('随机换 a 和 b', 'Random a and b'), () => {
            const secret = () => 2 + Math.floor(Math.random() * (dhP - 3))
            use(dhP, dhG, secret(), secret())
          }),
        ),
        panel(message, exchange, outcome),
      )
      const seek = (step: number) => {
        dhStep = Math.max(0, Math.min(steps.length - 1, step))
        ctx.timeline.update({ current: dhStep, label: steps[dhStep] })
        sync()
      }
      ctx.timeline.bind({ total: steps.length, current: dhStep, label: steps[dhStep], onSeek: seek })
      sync()
    }

    // ── 3. Merkle Tree and Signatures ───────────────────────────────────────

    /** The start of a long hash. The whole one is its tooltip. */
    const short = (hash: string) => el('span', { title: hash, text: `${hash.slice(0, 12)}…` })

    function renderMerkleTab() {
      let levels: MerkleLevel[] = []
      let leaves: { x: number; y: number; w: number; h: number }[] = []

      const tree = picture(L('Merkle 树，树根在上，叶子在下', 'The Merkle tree, with its root on top and its leaves below'), 240, (c, w, h) => {
        const p = getThemePalette()
        c.clearRect(0, 0, w, h)
        if (!levels.length) return
        const { pathIndices, proofItems } = getMerkleProof(levels, merkleSelectedLeaf)
        const given = new Set(proofItems.map((item) => `${item.level}:${item.index}`))
        const slot = (w - 24) / levels[0].hashes.length
        const boxW = Math.min(110, slot - 8)
        const boxH = 28
        const top = 16 + boxH / 2
        const bottom = h - 40 - boxH / 2
        const places: { x: number; y: number }[][] = []
        levels.forEach((level, depth) => {
          const y = bottom - (depth * (bottom - top)) / Math.max(1, levels.length - 1)
          // A parent is in the middle above its children.
          places.push(level.hashes.map((_, i) => {
            const children = depth ? places[depth - 1].slice(i * 2, i * 2 + 2) : []
            return { x: depth ? children.reduce((sum, child) => sum + child.x, 0) / children.length : 12 + (i + 0.5) * slot, y }
          }))
        })
        leaves = places[0].map(({ x, y }) => ({ x: x - slot / 2, y: y - boxH / 2, w: slot, h: h - y + boxH / 2 }))

        places.slice(0, -1).forEach((row, depth) =>
          row.forEach((child, i) => {
            const parent = places[depth + 1][i >> 1]
            const onPath = pathIndices.has(`${depth}:${i}`)
            c.strokeStyle = onPath ? p.success : p.outlineVariant
            c.lineWidth = onPath ? 2.5 : 1
            c.beginPath()
            c.moveTo(child.x, child.y - boxH / 2)
            c.lineTo(parent.x, parent.y + boxH / 2)
            c.stroke()
          }),
        )

        c.textAlign = 'center'
        c.textBaseline = 'middle'
        places.forEach((row, depth) =>
          row.forEach(({ x, y }, i) => {
            const key = `${depth}:${i}`
            const selected = depth === 0 && i === merkleSelectedLeaf
            const [fill, line, ink] = selected
              ? [p.primary, p.primary, p.onPrimary]
              : pathIndices.has(key)
                ? [p.successContainer, p.success, p.onSurface]
                : given.has(key)
                  ? [p.warningContainer, p.warning, p.onSurface]
                  : [p.surfaceContainer, p.outlineVariant, p.onSurface]
            c.fillStyle = fill
            c.strokeStyle = line
            c.lineWidth = 1.5
            c.beginPath()
            c.roundRect(x - boxW / 2, y - boxH / 2, boxW, boxH, 6)
            c.fill()
            c.stroke()
            c.fillStyle = ink
            c.font = resolveCanvasFont('mono', 12, 500)
            const fits = Math.floor((boxW - 6) / c.measureText('0').width)
            c.fillText(levels[depth].hashes[i].slice(0, Math.min(8, fits)), x, y)
            if (depth) return
            // What the leaf stands for, as much of it as there is room for.
            c.font = resolveCanvasFont('ui', 12, selected ? 600 : 400)
            c.fillStyle = selected ? p.onSurface : p.onSurfaceVariant
            const whole = slot < 60 ? String(i + 1) : merkleBlocks[i]
            let text = whole
            while (text && c.measureText(text === whole ? text : `${text}…`).width > slot - 6) text = text.slice(0, -1)
            c.fillText(text === whole ? text : `${text}…`, x, h - 20)
          }),
        )
      })

      const typed = el('input', { class: 'mdr-input lab-input-sm', spellcheck: 'false' })
      const typedName = el('span', { class: 'lab-field-name' })
      const proof = el('div', { class: 'lab-sec-stack' })
      let turn = 0
      const sync = async () => {
        const mine = ++turn
        const leaf = merkleSelectedLeaf
        typedName.textContent = L(`叶子 ${leaf + 1}`, `Leaf ${leaf + 1}`)
        if (typed.value !== merkleBlocks[leaf]) typed.value = merkleBlocks[leaf]
        remove.disabled = merkleBlocks.length <= 4
        add.disabled = merkleBlocks.length >= 8
        const built = await buildMerkleTree(merkleBlocks)
        const { proofItems } = getMerkleProof(built, leaf)
        const path = await followProof(merkleBlocks[leaf], proofItems)
        // Typing is faster than hashing: only the last one counts.
        if (mine !== turn) return
        levels = built
        tree.draw()
        const root = levels[levels.length - 1].hashes[0]
        const fine = path[path.length - 1] === root
        const isAlone = (item: MerkleProofItem) => item.index === leaf >> item.level
        proof.replaceChildren(
          table(
            [L('从叶子往上算', 'From the leaf upwards'), L('证明给出的哈希', 'Hash from the proof'), L('算出的哈希', 'Hash that results')],
            [
              [L(`叶子 ${leaf + 1} 的内容`, `The text of leaf ${leaf + 1}`), '–', short(path[0])],
              ...proofItems.map((item, i) => [
                isAlone(item)
                  ? L('右边没有，与自己合并', 'None on the right: joined with itself')
                  : L(`与${item.side === 'L' ? '左' : '右'}边的合并`, `Joined with the one on the ${item.side === 'L' ? 'left' : 'right'}`),
                isAlone(item) ? '–' : short(item.hash),
                short(path[i + 1]),
              ]),
            ],
          ),
          status(
            fine
              ? L(`算到最后就是树根：叶子 ${leaf + 1} 在这棵树里`, `The result is the root: leaf ${leaf + 1} is in this tree`)
              : L('算到最后不是树根：证明不成立', 'The result is not the root: the proof does not hold'),
            fine ? 'good' : 'bad',
          ),
          facts([{
            name: L('树根', 'Root'),
            value: root,
          }]),
        )
      }
      typed.addEventListener('input', () => {
        merkleBlocks[merkleSelectedLeaf] = typed.value
        void sync()
      })
      const leafAt = (e: MouseEvent) => {
        const { x, y } = getCanvasPointerPos(tree.canvas, e)
        return leaves.findIndex((leaf) => x >= leaf.x && x <= leaf.x + leaf.w && y >= leaf.y && y <= leaf.y + leaf.h)
      }
      tree.canvas.addEventListener('mousemove', (e) => tree.canvas.classList.toggle('lab-sec-over', leafAt(e) >= 0))
      tree.canvas.addEventListener('click', (e) => {
        const leaf = leafAt(e)
        if (leaf < 0) return
        merkleSelectedLeaf = leaf
        void sync()
      })
      const add = button(L('添加叶子', 'Add a leaf'), () => {
        merkleBlocks.push(L(`第 ${merkleBlocks.length + 1} 笔付款`, `Payment ${merkleBlocks.length + 1}`))
        void sync()
      })
      const remove = button(L('删除最后一个叶子', 'Remove the last leaf'), () => {
        merkleBlocks.pop()
        merkleSelectedLeaf = Math.min(merkleSelectedLeaf, merkleBlocks.length - 1)
        void sync()
      })

      // ── The signature ──
      const message = el('input', { class: 'mdr-input lab-input-sm', spellcheck: 'false', value: ecdsaMsg })
      const signature = el('div', { class: 'lab-sec-stack' })
      let check = 0
      const algorithm = { name: 'ECDSA', hash: 'SHA-256' }
      const verify = async () => {
        if (!ecdsaPair || !ecdsaSig) return
        const mine = ++check
        // On the way somebody makes the first number ten times as large.
        const received = !ecdsaTamper ? ecdsaMsg : /\d/.test(ecdsaMsg) ? ecdsaMsg.replace(/\d+/, (n) => `${n}0`) : `${ecdsaMsg}!`
        const fine = await crypto.subtle.verify(algorithm, ecdsaPair.publicKey, ecdsaSig, new TextEncoder().encode(received))
        if (mine !== check) return
        const hex = toHex(ecdsaSig)
        signature.replaceChildren(
          status(
            fine
              ? L('签名有效：消息没有改过', 'The signature is valid: the message is unchanged')
              : L('签名无效：收到的消息和签名时的不同', 'The signature is not valid: this is not the message that was signed'),
            fine ? 'good' : 'bad',
          ),
          facts([{ name: L('收到的消息', 'Message received'), value: received, tone: fine ? undefined : 'bad' }]),
          facts([{ name: L('签名 r', 'Signature, r'), value: hex.slice(0, 64) }]),
          facts([{ name: L('签名 s', 'Signature, s'), value: hex.slice(64) }]),
          facts([{ name: L('公钥', 'Public key'), value: short(ecdsaPublic) }]),
        )
      }
      const sign = async () => {
        if (!ecdsaPair) {
          ecdsaPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
          ecdsaPublic = toHex(await crypto.subtle.exportKey('raw', ecdsaPair.publicKey))
        }
        ecdsaSig = new Uint8Array(await crypto.subtle.sign(algorithm, ecdsaPair.privateKey, new TextEncoder().encode(ecdsaMsg)))
        await verify()
      }
      message.addEventListener('input', () => {
        ecdsaMsg = message.value
        void verify()
      })

      body.replaceChildren(
        form(el('label', { class: 'lab-field is-wide' }, [typedName, typed]), add, remove),
        split(
          panel(
            tree.node,
            legend(
              ['is-leaf', L('选中的叶子', 'Selected leaf')],
              ['is-path', L('自己算得出', 'Worked out on the way')],
              ['is-given', L('证明要给出', 'Given by the proof')],
            ),
            proof,
          ),
          panel(
            heading(L('签名（ECDSA P-256）', 'Signature (ECDSA P-256)')),
            form(
              el('label', { class: 'lab-field is-wide' }, [el('span', { class: 'lab-field-name', text: L('消息', 'Message') }), message]),
              button(L('签名', 'Sign'), () => void sign(), 'filled'),
              button(L('换一对密钥', 'New pair of keys'), () => {
                ecdsaPair = null
                void sign()
              }),
              toggle(L('传输中被人篡改', 'Tampered with on the way'), ecdsaTamper, (on) => {
                ecdsaTamper = on
                void verify()
              }),
            ),
            signature,
          ),
          'left',
        ),
      )
      void sync()
      void (ecdsaSig ? verify() : sign())
    }

    // ── 4. Web Attacks ──────────────────────────────────────────────────────

    /** Code in which what the user typed stands out. */
    const code = (...parts: (string | Node)[]) => el('pre', { class: 'lab-output-pre lab-sec-code' }, parts)
    const typedPart = (text: string) => el('mark', { text })

    function renderWebTab() {
      const attacks = choice(L('攻击', 'Attack'), [['sqli', L('SQL 注入', 'SQL injection')], ['xss', 'XSS'], ['csrf', 'CSRF']], web.attack, (attack) => {
        web.attack = attack
        renderWebTab()
        body.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true })
      })
      ;({ sqli: renderSqli, xss: renderXss, csrf: renderCsrf })[web.attack](attacks)
    }

    function renderSqli(attacks: HTMLElement) {
      const user = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 24, spellcheck: 'false', value: web.user })
      const password = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 9, spellcheck: 'false', value: web.password })
      const statement = el('div', { class: 'lab-sec-stack' })
      const result = el('div', { class: 'lab-sec-stack' })

      const login = async () => {
        web.user = user.value
        web.password = password.value
        database ??= getSqlJs().then((SQL) => new SQL.Database())
        const db = await database
        const { user: name, password: secret, prepared } = web
        const select = 'SELECT id, username, role, secret FROM users WHERE '
        statement.replaceChildren(
          ...(prepared
            ? [
                code(`${select}username = ? AND password = ?`),
                code(L('第 1 个 ?：', 'First ?:  '), typedPart(name), '\n', L('第 2 个 ?：', 'Second ?: '), typedPart(secret)),
              ]
            : [
                code(`${select}username = '`, typedPart(name), `' AND password = '`, typedPart(secret), `'`),
              ]),
        )

        try {
          // Each login starts with the same table, whatever the last input did to it.
          db.run(`
            DROP TABLE IF EXISTS users;
            CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password TEXT, role TEXT, secret TEXT);
            INSERT INTO users VALUES (1, 'admin', 's3cr3t!99', 'admin', 'FLAG{sqlite_sqli_root}');
            INSERT INTO users VALUES (2, 'alice', 'alice123', 'user', '${L('Alice 的日记', 'Alice private note')}');
            INSERT INTO users VALUES (3, 'bob', 'hunter2', 'user', '${L('Bob 的令牌', 'Bob api token')}');
          `)
          const dump = () => {
            try {
              return JSON.stringify(db.exec('SELECT * FROM users'))
            } catch {
              return ''
            }
          }
          const before = dump()
          const checked = db.exec(`${select}username = ? AND password = ?`, [name, secret])[0]
          const found = prepared ? checked : db.exec(`${select}username = '${name}' AND password = '${secret}'`)[0]
          const count = found?.values.length ?? 0
          // It is an attack that worked if the same input, taken as data, gives something else.
          const bypassed = count > 0 && JSON.stringify(found) !== JSON.stringify(checked)
          result.replaceChildren(
            dump() !== before
              ? status(L('输入里的 SQL 改动了数据库', 'SQL in the input has changed the database'), 'bad')
              : bypassed
                ? status(L(`不知道密码也登录了，查出 ${count} 行`, `Logged in without the password, with ${count} rows`), 'bad')
                : count
                  ? status(L('用户名和密码都对，登录成功', 'Right name and password: logged in'), 'good')
                  : status(L('没有这个用户名和密码，登录失败', 'No such name and password: not logged in'), prepared ? 'good' : undefined),
            count ? table(found.columns, found.values.map((row) => row.map(String))) : '',
          )
        } catch (error) {
          result.replaceChildren(status(L('SQL 出错，登录失败', 'Error in the SQL: not logged in'), 'warn'), code(error instanceof Error ? error.message : String(error)))
        }
      }
      for (const input of [user, password]) {
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') void login()
        })
      }
      const use = (payload: { user: string; password: string }) => () => {
        user.value = payload.user
        password.value = payload.password
        void login()
      }

      body.replaceChildren(
        form(
          attacks,
          field(L('用户名', 'User name'), user),
          field(L('密码', 'Password'), password),
          button(L('登录', 'Log in'), () => void login(), 'filled'),
          examples([
            [L('让条件总是成立', 'A condition that is always true'), use(SQL_PAYLOADS.always)],
            [L('用 UNION 读出密码', 'Read the passwords with UNION'), use(SQL_PAYLOADS.union)],
            [L('Alice 正常登录', 'Alice logs in as usual'), use(SQL_PAYLOADS.alice)],
          ]),
          gap(),
          toggle(L('防御：参数化查询', 'Defence: prepared statement'), web.prepared, (on) => {
            web.prepared = on
            void login()
          }),
        ),
        split(panel(heading(L('数据库执行的 SQL', 'SQL that the database runs')), statement), panel(heading(L('登录结果', 'Result')), result)),
      )
      void login()
    }

    function renderXss(attacks: HTMLElement) {
      const comment = el('input', { class: 'mdr-input lab-input-sm mdr-mono', spellcheck: 'false', value: web.comment })
      const source = el('div', { class: 'lab-sec-stack' })
      const verdict = el('div')
      const shown = panel(heading(L('读者看到的网页', 'The page that readers see')))
      const POLICY = `default-src 'none'; script-src 'none'; style-src 'unsafe-inline';`

      const post = () => {
        web.comment = comment.value
        const { defence } = web
        const sent = defence === 'escaped' ? escHtml(web.comment) : web.comment
        source.replaceChildren(
          code(
            defence === 'csp' ? `Content-Security-Policy: ${POLICY}\n\n` : '',
            '<!doctype html>\n<body>',
            typedPart(sent),
            '</body>',
          ),
        )

        // A new frame each time: a message of the last one cannot be taken for one of this.
        const frame = el('iframe', { class: 'lab-sec-frame', sandbox: 'allow-scripts', title: L('读者看到的网页', 'The page that readers see') })
        const onMessage = (e: MessageEvent) => {
          if (!frame.isConnected) window.removeEventListener('message', onMessage)
          const data = e.data as { mdrXss?: boolean; via?: string } | null
          if (e.source !== frame.contentWindow || !data?.mdrXss) return
          verdict.replaceChildren(status(L(`评论里的脚本运行了（${data.via ?? 'script'}）`, `The script in the comment ran (${data.via ?? 'script'})`), 'bad'))
        }
        window.addEventListener('message', onMessage)
        verdict.replaceChildren(status(L('没有脚本运行', 'No script ran'), 'good'))
        const policy = defence === 'csp' ? `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` : ''
        frame.srcdoc = `<!doctype html><head>${policy}</head><body style="font:15px sans-serif;margin:16px;color:#1f1f1f;">${sent}</body>`
        shown.replaceChildren(shown.firstElementChild!, verdict, frame)
      }
      comment.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') post()
      })
      const use = (payload: string) => () => {
        comment.value = payload
        post()
      }

      body.replaceChildren(
        form(
          attacks,
          el('label', { class: 'lab-field is-wide' }, [el('span', { class: 'lab-field-name', text: L('评论', 'Comment') }), comment]),
          button(L('发表', 'Post'), post, 'filled'),
          examples([
            [L('图片加载失败时运行脚本', 'Script of an image that fails to load'), use(XSS_PAYLOADS.img)],
            [L('SVG 加载时运行脚本', 'Script of an SVG that loads'), use(XSS_PAYLOADS.svg)],
            [L('没有脚本的评论', 'A comment without a script'), use(XSS_PAYLOADS.harmless)],
          ]),
          field(L('防御', 'Defence'), choice(L('防御', 'Defence'), [['raw', L('没有', 'None')], ['escaped', L('转义', 'Escaping')], ['csp', 'CSP']], web.defence, (defence) => {
            web.defence = defence
            post()
          })),
        ),
        split(panel(heading(L('网站发出的网页', 'The page that the site sends')), source), shown),
      )
      post()
    }

    function renderCsrf(attacks: HTMLElement) {
      const cookie = el('div')
      const request = el('div')
      const outcome = el('div', { class: 'lab-sec-stack' })

      const sync = () => {
        const { method, sameSite, token } = web
        // Lax sends the cookie from another site only when a link opens the page.
        const withCookie = sameSite === 'None' || (sameSite === 'Lax' && method === 'GET')
        // Frameworks ask for a token when a request may change something, and a GET should not.
        const stopped = withCookie && token && method === 'POST'
        const done = withCookie && !stopped
        const body500 = 'to=attacker&amt=500'

        cookie.replaceChildren(code(`Set-Cookie: session=s3cr3t; HttpOnly; Secure; SameSite=${sameSite}`))
        request.replaceChildren(
          code(
            [
              method === 'POST' ? 'POST /transfer HTTP/1.1' : `GET /transfer?${body500} HTTP/1.1`,
              'Host: bank.local',
              // A browser names the origin in a form that is sent, and not when a link is opened.
              ...(method === 'POST' ? ['Origin: https://evil.example', 'Content-Type: application/x-www-form-urlencoded'] : []),
              'Sec-Fetch-Site: cross-site',
              ...(withCookie ? ['Cookie: session=s3cr3t'] : []),
              ...(method === 'POST' ? ['', body500] : []),
            ].join('\n'),
          ),
        )
        outcome.replaceChildren(
          status(
            done ? L('攻击成功：转走了 500 元', 'The attack worked: 500 are gone') : L('攻击失败：没有转账', 'The attack failed: nothing was transferred'),
            done ? 'bad' : 'good',
          ),
          facts([
            {
              name: L('登录 Cookie', 'Session cookie'),
              value: withCookie ? L('带上了', 'Sent') : L('没有带', 'Not sent'),
            },
            {
              name: L('CSRF 令牌', 'CSRF token'),
              value: !token ? L('没有检查', 'Not checked') : method === 'GET' ? L('GET 不检查', 'Not checked for GET') : L('缺少', 'Missing'),
            },
            {
              name: L('银行的回应', 'Answer of the bank'),
              value: done ? '200' : withCookie ? '403' : '401',
            },
          ]),
        )
      }

      body.replaceChildren(
        form(
          attacks,
          field(L('攻击者用', 'Attack with'), choice(L('攻击者用', 'Attack with'), [['POST', L('表单', 'a form')], ['GET', L('链接', 'a link')]], web.method, (method) => {
            web.method = method
            sync()
          })),
          gap(),
          field('SameSite', choice('SameSite', [['None', 'None'], ['Lax', 'Lax'], ['Strict', 'Strict']], web.sameSite, (sameSite) => {
            web.sameSite = sameSite
            sync()
          })),
          toggle(L('检查 CSRF 令牌', 'Check a CSRF token'), web.token, (on) => {
            web.token = on
            sync()
          }),
        ),
        split(
          panel(
            heading(L('你登录银行时，银行设置的 Cookie', 'The cookie that the bank set when you logged in')),
            cookie,
            heading(L('evil.example 让你的浏览器发给银行的请求', 'The request that evil.example makes your browser send to the bank')),
            request,
          ),
          panel(heading(L('结果', 'Result')), outcome),
        ),
      )
      sync()
    }

    const render = () => {
      ctx.timeline.clear()
      ;({ modes: renderModesTab, dh: renderDhTab, merkle: renderMerkleTab, web: renderWebTab })[activeSub]()
    }
    render()

    const closeDatabase = () => {
      void database?.then((db) => db.close())
      database = null
    }
    return {
      destroy: closeDatabase,
      reset() {
        resetModes()
        resetDh()
        resetMerkle()
        resetWeb()
        closeDatabase()
        render()
      },
    }
  },
}
