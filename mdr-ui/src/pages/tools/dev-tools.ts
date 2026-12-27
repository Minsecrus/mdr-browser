import yaml from 'js-yaml'
import * as TOML from 'smol-toml'
import { diffLines } from 'diff'
import { getLocale, iconSvg, mdrBridge, mountCodeEditor, showToast, type MdrEditorLang } from '@shared/index'
import { digestHex, md5Hex } from './md5'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const ICON_COPY = iconSvg('copy', 16)

function copyText(text: string) {
  void mdrBridge.fs.copyText(text)
  showToast(L('已复制', 'Copied'))
}

// ── 1. Encoders (Base64 / URL / Unicode \uXXXX / HTML Entities) ─────────────

export function mountEncoders(root: HTMLElement): () => void {
  type Kind = 'base64' | 'url' | 'unicode' | 'html'
  let kind: Kind = 'base64'

  const encodeVal = (k: Kind, s: string): string => {
    if (k === 'base64') {
      const bytes = new TextEncoder().encode(s)
      let bin = ''
      for (const b of bytes) bin += String.fromCharCode(b)
      return btoa(bin)
    }
    if (k === 'url') return encodeURIComponent(s)
    if (k === 'unicode') {
      return [...s]
        .map((ch) => {
          const cp = ch.codePointAt(0)!
          if (cp <= 0x7f) return ch
          if (cp <= 0xffff) return `\\u${cp.toString(16).padStart(4, '0')}`
          return `\\u{${cp.toString(16)}}`
        })
        .join('')
    }
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
  }

  const decodeVal = (k: Kind, s: string): string => {
    if (k === 'base64') {
      const stripped = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
      if (!stripped) return ''
      if (stripped.length % 4 === 1) throw new Error('Invalid Base64 length')
      const padded = stripped + '='.repeat((4 - (stripped.length % 4)) % 4)
      const bin = atob(padded)
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    }
    if (k === 'url') return decodeURIComponent(s)
    if (k === 'unicode') {
      return s
        .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    }
    const ta = document.createElement('textarea')
    ta.innerHTML = s
    return ta.value
  }

  root.innerHTML = `
    <div class="mdr-between">
      <div class="mdr-segmented" data-enc-seg>
        <button class="active" data-k="base64">Base64</button>
        <button data-k="url">URL</button>
        <button data-k="unicode">Unicode</button>
        <button data-k="html">HTML</button>
      </div>
      <span class="tools-err" id="enc-err"></span>
    </div>
    <div class="tools-pane-grid">
      <div class="tools-col">
        <div class="mdr-between">
          <span class="tools-label">${L('原文', 'Plain')}</span>
          <button class="mdr-icon-btn" data-cp="plain" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
        </div>
        <textarea class="mdr-textarea tools-ta" id="enc-plain" placeholder="Hello mdr-browser 你好"></textarea>
      </div>
      <div class="tools-col">
        <div class="mdr-between">
          <span class="tools-label">${L('编码', 'Encoded')}</span>
          <button class="mdr-icon-btn" data-cp="encoded" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
        </div>
        <textarea class="mdr-textarea tools-ta" id="enc-encoded"></textarea>
      </div>
    </div>
  `

  const plainEl = root.querySelector<HTMLTextAreaElement>('#enc-plain')!
  const encEl = root.querySelector<HTMLTextAreaElement>('#enc-encoded')!
  const errEl = root.querySelector<HTMLElement>('#enc-err')!

  const syncFromPlain = () => {
    try {
      errEl.textContent = ''
      encEl.value = encodeVal(kind, plainEl.value)
    } catch (e) {
      encEl.value = ''
      errEl.textContent = (e as Error).message
    }
  }

  const syncFromEnc = () => {
    try {
      errEl.textContent = ''
      plainEl.value = decodeVal(kind, encEl.value)
    } catch (e) {
      plainEl.value = ''
      errEl.textContent = (e as Error).message
    }
  }

  plainEl.addEventListener('input', syncFromPlain)
  encEl.addEventListener('input', syncFromEnc)
  root.querySelector('[data-cp="plain"]')?.addEventListener('click', () => copyText(plainEl.value))
  root.querySelector('[data-cp="encoded"]')?.addEventListener('click', () => copyText(encEl.value))
  root.querySelectorAll<HTMLButtonElement>('[data-enc-seg] button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('[data-enc-seg] button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      kind = b.dataset.k as Kind
      syncFromPlain()
    })
  })

  return () => {}
}

// ── 2. JWT Decoder ──────────────────────────────────────────────────────────

function b64UrlDecode(seg: string): string {
  const pad = '='.repeat((4 - (seg.length % 4)) % 4)
  const b64 = (seg + pad).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64)
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function mountJwt(root: HTMLElement): () => void {
  const sample =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
    btoa(JSON.stringify({ sub: 'mdr-user', role: 'engineer', iat: Math.floor(Date.now() / 1000) - 120, exp: Math.floor(Date.now() / 1000) + 3600 }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '') +
    '.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'

  root.innerHTML = `
    <div class="tools-col">
      <div class="mdr-between">
        <span class="tools-label">JWT Token</span>
        <span class="mdr-pill mdr-num" id="jwt-status">—</span>
      </div>
      <textarea class="mdr-textarea tools-ta" id="jwt-in" style="min-height:96px">${sample}</textarea>
    </div>
    <div class="tools-pane-grid">
      <div class="tools-col">
        <span class="tools-label">Header</span>
        <pre class="tools-pre jwt-hdr" id="jwt-hdr"></pre>
        <span class="tools-label">Signature</span>
        <pre class="tools-pre jwt-sig" id="jwt-sig"></pre>
      </div>
      <div class="tools-col">
        <div class="mdr-between">
          <span class="tools-label">Payload</span>
          <button class="mdr-icon-btn" id="jwt-copy" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
        </div>
        <div id="jwt-pay-mount"></div>
      </div>
    </div>
  `

  const inEl = root.querySelector<HTMLTextAreaElement>('#jwt-in')!
  const hdrEl = root.querySelector<HTMLElement>('#jwt-hdr')!
  const payMount = root.querySelector<HTMLElement>('#jwt-pay-mount')!
  const sigEl = root.querySelector<HTMLElement>('#jwt-sig')!
  const statusEl = root.querySelector<HTMLElement>('#jwt-status')!

  const payEditor = mountCodeEditor(payMount, {
    id: 'jwt-pay',
    value: '',
    language: 'json',
    readOnly: true,
    compact: true,
    lineNumbers: false,
    lineWrapping: true,
    minHeight: '170px',
    maxHeight: '340px',
    className: 'jwt-pay',
  })
  payEditor.element.style.borderLeft = '3px solid var(--md-sys-color-primary)'

  let expSec: number | null = null
  let iatSec: number | null = null

  const updateCountdown = () => {
    if (expSec === null) {
      statusEl.textContent = iatSec !== null ? `iat ${new Date(iatSec * 1000).toLocaleTimeString()}` : '—'
      statusEl.style.color = ''
      return
    }
    const diff = expSec - Math.floor(Date.now() / 1000)
    const fmt = (sec: number) => {
      const a = Math.abs(sec)
      const h = Math.floor(a / 3600)
      const m = Math.floor((a % 3600) / 60)
      const s = a % 60
      return `${h > 0 ? `${h}h ` : ''}${m}m ${s}s`
    }
    if (diff > 0) {
      statusEl.textContent = `${L('剩余', 'Expires in')} ${fmt(diff)}`
      statusEl.style.color = 'var(--md-sys-color-success)'
    } else {
      statusEl.textContent = `${L('已过期', 'Expired')} ${fmt(diff)}`
      statusEl.style.color = 'var(--md-sys-color-error)'
    }
  }

  const decode = () => {
    expSec = null
    iatSec = null
    const raw = inEl.value.trim()
    const parts = raw.split('.')
    if (parts.length < 2) {
      hdrEl.textContent = L('无效 JWT', 'Invalid JWT')
      payEditor.setValue('')
      sigEl.textContent = ''
      updateCountdown()
      return
    }
    try {
      const h = JSON.parse(b64UrlDecode(parts[0]))
      const p = JSON.parse(b64UrlDecode(parts[1])) as Record<string, unknown>
      hdrEl.textContent = JSON.stringify(h, null, 2)
      payEditor.setValue(JSON.stringify(p, null, 2))
      sigEl.textContent = parts[2] ?? ''
      if (typeof p.exp === 'number') expSec = p.exp
      if (typeof p.iat === 'number') iatSec = p.iat
      updateCountdown()
    } catch (e) {
      hdrEl.textContent = (e as Error).message
      payEditor.setValue('')
      sigEl.textContent = ''
      updateCountdown()
    }
  }

  inEl.addEventListener('input', decode)
  root.querySelector('#jwt-copy')?.addEventListener('click', () => copyText(payEditor.getValue()))
  decode()
  const iv = window.setInterval(updateCountdown, 1000)
  return () => {
    window.clearInterval(iv)
    payEditor.destroy()
  }
}

// ── 3. Format Converter (JSON <-> YAML <-> TOML + Pretty/Minify) ────────────

export function mountFormat(root: HTMLElement): () => void {
  type Fmt = 'json' | 'yaml' | 'toml'
  let fromFmt: Fmt = 'json'
  let toFmt: Fmt = 'yaml'
  let compact = false

  root.innerHTML = `
    <div class="mdr-between" style="flex-wrap:wrap">
      <div class="mdr-row">
        <div class="mdr-segmented" data-from>
          <button class="active" data-f="json">JSON</button>
          <button data-f="yaml">YAML</button>
          <button data-f="toml">TOML</button>
        </div>
        <span class="mdr-muted">→</span>
        <div class="mdr-segmented" data-to>
          <button data-f="json">JSON</button>
          <button class="active" data-f="yaml">YAML</button>
          <button data-f="toml">TOML</button>
        </div>
      </div>
      <div class="mdr-row">
        <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="fmt-pretty">${L('美化', 'Pretty')}</button>
        <button class="mdr-btn mdr-btn-text mdr-btn-sm" id="fmt-min">${L('压缩', 'Minify')}</button>
        <button class="mdr-icon-btn" id="fmt-copy" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
      </div>
    </div>
    <div class="tools-err" id="fmt-err"></div>
    <div class="tools-pane-grid">
      <div id="fmt-in-mount"></div>
      <div id="fmt-out-mount"></div>
    </div>
  `

  const inMount = root.querySelector<HTMLElement>('#fmt-in-mount')!
  const outMount = root.querySelector<HTMLElement>('#fmt-out-mount')!
  const errEl = root.querySelector<HTMLElement>('#fmt-err')!

  const initialSample = `{\n  "name": "mdr-browser",\n  "version": "1.0.0",\n  "features": ["reader", "lab", "tools"],\n  "theme": { "mode": "dark", "seed": "#1A73E8" }\n}`

  const parseSrc = (f: Fmt, s: string): unknown => {
    if (f === 'json') return JSON.parse(s)
    if (f === 'yaml') return yaml.load(s)
    return TOML.parse(s)
  }

  const emitDst = (f: Fmt, data: unknown): string => {
    if (f === 'json') return compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)
    if (f === 'yaml') return yaml.dump(data, { lineWidth: 100, flowLevel: compact ? 1 : -1 })
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return TOML.stringify(data as Record<string, unknown>)
    }
    throw new Error('TOML root must be a table/object')
  }

  const outEditor = mountCodeEditor(outMount, {
    id: 'fmt-out',
    value: '',
    language: toFmt,
    readOnly: true,
    minHeight: '300px',
    maxHeight: '520px',
  })

  const convert = () => {
    try {
      errEl.textContent = ''
      const parsed = parseSrc(fromFmt, inEditor.getValue())
      outEditor.setValue(emitDst(toFmt, parsed))
    } catch (e) {
      errEl.textContent = (e as Error).message
    }
  }

  const inEditor = mountCodeEditor(inMount, {
    id: 'fmt-in',
    value: initialSample,
    language: fromFmt,
    minHeight: '300px',
    maxHeight: '520px',
    onChange: () => convert(),
  })

  root.querySelectorAll<HTMLButtonElement>('[data-from] button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('[data-from] button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      fromFmt = b.dataset.f as Fmt
      inEditor.setLanguage(fromFmt)
      convert()
    })
  })
  root.querySelectorAll<HTMLButtonElement>('[data-to] button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('[data-to] button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      toFmt = b.dataset.f as Fmt
      outEditor.setLanguage(toFmt)
      convert()
    })
  })
  root.querySelector('#fmt-pretty')?.addEventListener('click', () => {
    compact = false
    convert()
  })
  root.querySelector('#fmt-min')?.addEventListener('click', () => {
    compact = true
    convert()
  })
  root.querySelector('#fmt-copy')?.addEventListener('click', () => copyText(outEditor.getValue()))

  convert()
  return () => {
    inEditor.destroy()
    outEditor.destroy()
  }
}

// ── 4. Cron & Timestamp ─────────────────────────────────────────────────────

function parseCronField(expr: string, min: number, max: number, mapNames?: Record<string, number>): Set<number> {
  const out = new Set<number>()
  let norm = expr.trim().toUpperCase()
  if (mapNames) {
    for (const [k, v] of Object.entries(mapNames)) {
      norm = norm.replace(new RegExp(`\\b${k}\\b`, 'g'), String(v))
    }
  }
  for (const part of norm.split(',')) {
    const [rangePart, stepStr] = part.split('/')
    const step = stepStr ? parseInt(stepStr, 10) : 1
    if (!Number.isInteger(step) || step <= 0) throw new Error(`Bad step: ${part}`)
    let lo = min
    let hi = max
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map((x) => parseInt(x, 10))
        lo = a
        hi = b
      } else {
        lo = parseInt(rangePart, 10)
        hi = stepStr ? max : lo
      }
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      throw new Error(`Out of range: ${part}`)
    }
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out
}

function nextCronRuns(expr: string, count = 10): Date[] {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error('Expected 5 fields: min hour dom month dow')
  const mins = parseCronField(fields[0], 0, 59)
  const hrs = parseCronField(fields[1], 0, 23)
  const doms = parseCronField(fields[2], 1, 31)
  const mons = parseCronField(fields[3], 1, 12, {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
  })
  const dowsRaw = parseCronField(fields[4], 0, 7, {
    SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
  })
  const dows = new Set([...dowsRaw].map((d) => (d === 7 ? 0 : d)))

  const domWild = fields[2] === '*'
  const dowWild = fields[4] === '*'

  const cur = new Date()
  cur.setSeconds(0, 0)
  cur.setMinutes(cur.getMinutes() + 1)

  const runs: Date[] = []
  const limit = cur.getTime() + 4 * 365 * 86400_000
  while (runs.length < count && cur.getTime() < limit) {
    if (!mons.has(cur.getMonth() + 1)) {
      cur.setMonth(cur.getMonth() + 1, 1)
      cur.setHours(0, 0, 0, 0)
      continue
    }
    const domOk = doms.has(cur.getDate())
    const dowOk = dows.has(cur.getDay())
    const dayOk = domWild && dowWild ? true : domWild ? dowOk : dowWild ? domOk : domOk || dowOk
    if (!dayOk) {
      cur.setDate(cur.getDate() + 1)
      cur.setHours(0, 0, 0, 0)
      continue
    }
    if (!hrs.has(cur.getHours())) {
      cur.setHours(cur.getHours() + 1, 0, 0, 0)
      continue
    }
    if (!mins.has(cur.getMinutes())) {
      cur.setMinutes(cur.getMinutes() + 1, 0, 0)
      continue
    }
    runs.push(new Date(cur.getTime()))
    cur.setMinutes(cur.getMinutes() + 1, 0, 0)
  }
  return runs
}

export function mountCronTimestamp(root: HTMLElement): () => void {
  const now = new Date()
  root.innerHTML = `
    <div class="tools-pane-grid">
      <section class="mdr-card-tonal tools-col">
        <div class="mdr-between">
          <span class="tools-label">5-Field Cron</span>
          <div class="mdr-row" style="gap:4px">
            <button class="mdr-chip" data-preset="*/15 * * * *">*/15m</button>
            <button class="mdr-chip" data-preset="0 9 * * 1-5">9am Mon-Fri</button>
            <button class="mdr-chip" data-preset="0 0 1 * *">Monthly</button>
          </div>
        </div>
        <input class="mdr-input mdr-mono" id="cron-in" value="*/15 * * * *" />
        <div class="tools-err" id="cron-err"></div>
        <div class="tools-label">${L('未来 10 次触发', 'Next 10 runs')}</div>
        <pre class="tools-pre mdr-num" id="cron-out" style="min-height:210px"></pre>
      </section>

      <section class="mdr-card-tonal tools-col">
        <div class="mdr-between">
          <span class="tools-label">${L('时间戳转换', 'Timestamp')}</span>
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="ts-now">${L('当前时间', 'Now')}</button>
        </div>
        <label class="tools-label">Unix (s / ms)</label>
        <input class="mdr-input mdr-mono mdr-num" id="ts-unix" value="${Math.floor(now.getTime() / 1000)}" />
        <label class="tools-label">ISO 8601 (UTC)</label>
        <input class="mdr-input mdr-mono mdr-num" id="ts-iso" value="${now.toISOString()}" />
        <label class="tools-label">${L('本地时间', 'Local')}</label>
        <input class="mdr-input mdr-mono mdr-num" id="ts-local" type="datetime-local" />
        <pre class="tools-pre mdr-num" id="ts-info"></pre>
      </section>
    </div>
  `

  const cronIn = root.querySelector<HTMLInputElement>('#cron-in')!
  const cronErr = root.querySelector<HTMLElement>('#cron-err')!
  const cronOut = root.querySelector<HTMLElement>('#cron-out')!
  const unixIn = root.querySelector<HTMLInputElement>('#ts-unix')!
  const isoIn = root.querySelector<HTMLInputElement>('#ts-iso')!
  const localIn = root.querySelector<HTMLInputElement>('#ts-local')!
  const tsInfo = root.querySelector<HTMLElement>('#ts-info')!

  const renderCron = () => {
    try {
      cronErr.textContent = ''
      const runs = nextCronRuns(cronIn.value, 10)
      cronOut.textContent = runs
        .map((d, i) => `${String(i + 1).padStart(2, ' ')}.  ${d.toLocaleString()}   (${d.toISOString()})`)
        .join('\n')
    } catch (e) {
      cronErr.textContent = (e as Error).message
      cronOut.textContent = ''
    }
  }

  const toLocalInput = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  const syncDate = (d: Date, skip?: 'unix' | 'iso' | 'local') => {
    if (Number.isNaN(d.getTime())) return
    if (skip !== 'unix') unixIn.value = String(Math.floor(d.getTime() / 1000))
    if (skip !== 'iso') isoIn.value = d.toISOString()
    if (skip !== 'local') localIn.value = toLocalInput(d)
    tsInfo.textContent = `Seconds:      ${Math.floor(d.getTime() / 1000)}\nMilliseconds: ${d.getTime()}\nUTC:          ${d.toUTCString()}\nLocal:        ${d.toLocaleString()}`
  }

  cronIn.addEventListener('input', renderCron)
  root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
    b.addEventListener('click', () => {
      cronIn.value = b.dataset.preset!
      renderCron()
    })
  })
  unixIn.addEventListener('input', () => {
    const n = Number(unixIn.value.trim())
    if (!Number.isFinite(n)) return
    const ms = Math.abs(n) > 1e11 ? n : n * 1000
    syncDate(new Date(ms), 'unix')
  })
  isoIn.addEventListener('input', () => syncDate(new Date(isoIn.value.trim()), 'iso'))
  localIn.addEventListener('input', () => syncDate(new Date(localIn.value), 'local'))
  root.querySelector('#ts-now')?.addEventListener('click', () => syncDate(new Date()))

  renderCron()
  syncDate(now)
  return () => {}
}

// ── 5. Text Diff (Side-by-Side & Inline) ────────────────────────────────────

export function mountDiff(root: HTMLElement): () => void {
  let mode: 'side' | 'inline' = 'side'
  let diffLang: MdrEditorLang = 'javascript'

  root.innerHTML = `
    <div class="mdr-between" style="flex-wrap:wrap;gap:8px">
      <div class="mdr-row" style="gap:8px">
        <div class="mdr-segmented" data-diff-mode>
          <button class="active" data-m="side">${L('并排对比', 'Side-by-Side')}</button>
          <button data-m="inline">${L('行内对比', 'Inline')}</button>
        </div>
        <select class="mdr-select" id="diff-lang" style="height:28px;font-size:12px" aria-label="${L('高亮语言', 'Highlight language')}">
          <option value="javascript">JavaScript</option>
          <option value="typescript">TypeScript</option>
          <option value="json">JSON</option>
          <option value="yaml">YAML</option>
          <option value="toml">TOML</option>
          <option value="python">Python</option>
          <option value="cpp">C / C++</option>
          <option value="rust">Rust</option>
          <option value="java">Java</option>
          <option value="sql">SQL</option>
          <option value="css">CSS</option>
          <option value="html">HTML</option>
          <option value="markdown">Markdown</option>
          <option value="text">Plain Text</option>
        </select>
      </div>
      <span class="mdr-pill mdr-num" id="diff-stat">+0 / -0</span>
    </div>
    <div class="tools-pane-grid">
      <div id="diff-a-mount"></div>
      <div id="diff-b-mount"></div>
    </div>
    <div class="diff-box" id="diff-out"></div>
  `

  const aMount = root.querySelector<HTMLElement>('#diff-a-mount')!
  const bMount = root.querySelector<HTMLElement>('#diff-b-mount')!
  const langSelect = root.querySelector<HTMLSelectElement>('#diff-lang')!
  const outEl = root.querySelector<HTMLElement>('#diff-out')!
  const statEl = root.querySelector<HTMLElement>('#diff-stat')!

  const render = () => {
    const parts = diffLines(aEditor.getValue(), bEditor.getValue())
    let added = 0
    let removed = 0

    if (mode === 'inline') {
      const rows: string[] = []
      for (const p of parts) {
        const lines = p.value.replace(/\n$/, '').split('\n')
        for (const ln of lines) {
          if (p.added) {
            added++
            rows.push(`<div class="diff-line add"><span>+</span><span>${escHtml(ln)}</span></div>`)
          } else if (p.removed) {
            removed++
            rows.push(`<div class="diff-line del"><span>-</span><span>${escHtml(ln)}</span></div>`)
          } else {
            rows.push(`<div class="diff-line"><span> </span><span>${escHtml(ln)}</span></div>`)
          }
        }
      }
      outEl.innerHTML = rows.join('')
    } else {
      const rows: string[] = []
      for (const p of parts) {
        const lines = p.value.replace(/\n$/, '').split('\n')
        for (const ln of lines) {
          if (p.added) {
            added++
            rows.push(`<div class="diff-side-grid"><div class="diff-side-cell"></div><div class="diff-side-cell add">+ ${escHtml(ln)}</div></div>`)
          } else if (p.removed) {
            removed++
            rows.push(`<div class="diff-side-grid"><div class="diff-side-cell del">- ${escHtml(ln)}</div><div class="diff-side-cell"></div></div>`)
          } else {
            rows.push(`<div class="diff-side-grid"><div class="diff-side-cell">  ${escHtml(ln)}</div><div class="diff-side-cell">  ${escHtml(ln)}</div></div>`)
          }
        }
      }
      outEl.innerHTML = rows.join('')
    }

    statEl.textContent = `+${added} / -${removed}`
  }

  const aEditor = mountCodeEditor(aMount, {
    id: 'diff-a',
    value: `const port = 8080;\nconst host = "127.0.0.1";\nconsole.log("starting");`,
    language: diffLang,
    compact: true,
    minHeight: '150px',
    maxHeight: '340px',
    onChange: () => render(),
  })

  const bEditor = mountCodeEditor(bMount, {
    id: 'diff-b',
    value: `const port = 9090;\nconst host = "127.0.0.1";\nconst tls = true;\nconsole.log("ready");`,
    language: diffLang,
    compact: true,
    minHeight: '150px',
    maxHeight: '340px',
    onChange: () => render(),
  })

  langSelect.addEventListener('change', () => {
    diffLang = langSelect.value as MdrEditorLang
    aEditor.setLanguage(diffLang)
    bEditor.setLanguage(diffLang)
  })

  root.querySelectorAll<HTMLButtonElement>('[data-diff-mode] button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('[data-diff-mode] button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      mode = b.dataset.m as 'side' | 'inline'
      render()
    })
  })

  render()
  return () => {
    aEditor.destroy()
    bEditor.destroy()
  }
}

// ── 6. File & Text Hash (MD5 + SHA-1 + SHA-256 + SHA-512) ───────────────────

export function mountHash(root: HTMLElement): () => void {
  root.innerHTML = `
    <div class="tools-pane-grid">
      <div class="tools-col">
        <span class="tools-label">${L('输入文本', 'Text Input')}</span>
        <textarea class="mdr-textarea tools-ta" id="hash-text" style="min-height:110px" placeholder="mdr-browser"></textarea>
      </div>
      <div class="tools-col">
        <span class="tools-label">${L('或拖放本地文件', 'Or Drop Local File')}</span>
        <div class="tools-drop" id="hash-drop">
          <div id="hash-file-lbl">${L('点击或拖放任意文件计算哈希', 'Click or drop any file to hash')}</div>
          <input type="file" id="hash-file" hidden />
        </div>
      </div>
    </div>
    <div class="tools-col" id="hash-list"></div>
    <div class="mdr-row">
      <input class="mdr-input mdr-mono" id="hash-cmp" style="flex:1" placeholder="${L('粘贴预期哈希值以比对…', 'Paste expected hash to verify…')}" />
      <span class="mdr-pill" id="hash-match">—</span>
    </div>
  `

  const textEl = root.querySelector<HTMLTextAreaElement>('#hash-text')!
  const dropEl = root.querySelector<HTMLElement>('#hash-drop')!
  const fileIn = root.querySelector<HTMLInputElement>('#hash-file')!
  const fileLbl = root.querySelector<HTMLElement>('#hash-file-lbl')!
  const listEl = root.querySelector<HTMLElement>('#hash-list')!
  const cmpIn = root.querySelector<HTMLInputElement>('#hash-cmp')!
  const matchEl = root.querySelector<HTMLElement>('#hash-match')!

  let latestHashes: Record<string, string> = {}

  const checkMatch = () => {
    const q = cmpIn.value.trim().toLowerCase()
    if (!q) {
      matchEl.textContent = '—'
      matchEl.style.color = ''
      return
    }
    const hit = Object.entries(latestHashes).find(([, v]) => v.toLowerCase() === q)
    if (hit) {
      matchEl.textContent = `✓ ${hit[0]}`
      matchEl.style.color = 'var(--md-sys-color-success)'
    } else {
      matchEl.textContent = L('不匹配', 'Mismatch')
      matchEl.style.color = 'var(--md-sys-color-error)'
    }
  }

  const compute = async (bytes: Uint8Array) => {
    const md5 = md5Hex(bytes)
    const [sha1, sha256, sha512] = await Promise.all([
      digestHex('SHA-1', bytes),
      digestHex('SHA-256', bytes),
      digestHex('SHA-512', bytes),
    ])
    latestHashes = { MD5: md5, 'SHA-1': sha1, 'SHA-256': sha256, 'SHA-512': sha512 }
    listEl.innerHTML = Object.entries(latestHashes)
      .map(
        ([k, v]) => `
      <div class="hash-row">
        <span class="tools-label">${k}</span>
        <span class="hash-val">${v}</span>
        <button class="mdr-icon-btn" data-h="${k}" title="${L('复制', 'Copy')}" aria-label="${L('复制', 'Copy')}">${ICON_COPY}</button>
      </div>`,
      )
      .join('')
    listEl.querySelectorAll<HTMLButtonElement>('[data-h]').forEach((b) => {
      b.addEventListener('click', () => copyText(latestHashes[b.dataset.h!]))
    })
    checkMatch()
  }

  const handleFile = async (f: File) => {
    fileLbl.textContent = `${f.name} (${(f.size / 1024).toFixed(1)} KB)`
    const buf = new Uint8Array(await f.arrayBuffer())
    await compute(buf)
  }

  textEl.addEventListener('input', () => {
    fileLbl.textContent = L('点击或拖放任意文件计算哈希', 'Click or drop any file to hash')
    void compute(new TextEncoder().encode(textEl.value))
  })
  dropEl.addEventListener('click', () => fileIn.click())
  dropEl.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropEl.classList.add('over')
  })
  dropEl.addEventListener('dragleave', () => dropEl.classList.remove('over'))
  dropEl.addEventListener('drop', (e) => {
    e.preventDefault()
    dropEl.classList.remove('over')
    const f = e.dataTransfer?.files[0]
    if (f) void handleFile(f)
  })
  fileIn.addEventListener('change', () => {
    const f = fileIn.files?.[0]
    if (f) void handleFile(f)
  })
  cmpIn.addEventListener('input', checkMatch)

  void compute(new TextEncoder().encode(''))
  return () => {}
}
