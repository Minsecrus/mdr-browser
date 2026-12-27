import { getLocale, iconSvg } from '@shared/index'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const ICON_RESET = iconSvg('restart', 18)

// ── 1. Display / UFO Test + Dead-Pixel Cycler + 256-Step Grayscale/Gamma ────

export function mountDisplayTest(root: HTMLElement): () => void {
  const UFO_SPEED_KEY = 'mdr_hw_ufo_speed'
  let speedPx = 960
  try {
    const saved = Number(localStorage.getItem(UFO_SPEED_KEY))
    if (saved === 480 || saved === 960 || saved === 1440) speedPx = saved
  } catch {
    // ignore
  }
  let rafId = 0
  let lastTs = 0
  let frameIdx = 0
  const deltas: number[] = []
  const posX = [0, 0, 0]

  root.innerHTML = `
    <div class="hw-section">
      <div class="hw-metrics">
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('刷新率', 'Refresh Rate')}</div>
          <div class="hw-metric-val mdr-num" id="dsp-hz">— Hz</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('帧间隔', 'Frame Time')}</div>
          <div class="hw-metric-val mdr-num" id="dsp-ms">— ms</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('抖动 (P95-P50)', 'Jitter')}</div>
          <div class="hw-metric-val mdr-num" id="dsp-jit">— ms</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('分辨率 / DPR', 'Display')}</div>
          <div class="hw-metric-val mdr-num" id="dsp-res" style="font-size:17px">${screen.width}×${screen.height} · ${window.devicePixelRatio.toFixed(2)}x</div>
        </div>
      </div>

      <div class="mdr-between" style="flex-wrap:wrap">
        <div class="mdr-segmented" id="ufo-speed">
          <button class="${speedPx === 480 ? 'active' : ''}" data-spd="480">480 px/s</button>
          <button class="${speedPx === 960 ? 'active' : ''}" data-spd="960">960 px/s</button>
          <button class="${speedPx === 1440 ? 'active' : ''}" data-spd="1440">1440 px/s</button>
        </div>
        <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="deadpx-btn">${L('全屏坏点纯色检测', 'Fullscreen Dead-Pixel Test')}</button>
      </div>

      <canvas class="hw-canvas" id="ufo-canvas" height="230" style="height:230px"></canvas>

      <div class="mdr-card-tonal" style="display:flex;flex-direction:column;gap:8px">
        <div class="mdr-between">
          <span style="font-size:12.5px;font-weight:600">${L('256 级灰阶 & Gamma 2.2 标定', '256-Step Grayscale & Gamma 2.2 Ramp')}</span>
          <span class="mdr-muted mdr-num" style="font-size:11.5px">0 → 255</span>
        </div>
        <canvas class="hw-canvas" id="gamma-canvas" height="104" style="height:104px;background:#000"></canvas>
      </div>
    </div>
  `

  const hzEl = root.querySelector<HTMLElement>('#dsp-hz')!
  const msEl = root.querySelector<HTMLElement>('#dsp-ms')!
  const jitEl = root.querySelector<HTMLElement>('#dsp-jit')!
  const resEl = root.querySelector<HTMLElement>('#dsp-res')!
  const ufoCanvas = root.querySelector<HTMLCanvasElement>('#ufo-canvas')!
  const gammaCanvas = root.querySelector<HTMLCanvasElement>('#gamma-canvas')!

  root.querySelectorAll<HTMLButtonElement>('#ufo-speed button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('#ufo-speed button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      speedPx = Number(b.dataset.spd)
      try {
        localStorage.setItem(UFO_SPEED_KEY, String(speedPx))
      } catch {
        // ignore
      }
    })
  })

  // Render 256-step grayscale + 32-step bars + Gamma 2.2 checkerboard
  const drawGamma = () => {
    resEl.textContent = `${screen.width}×${screen.height} · ${(window.devicePixelRatio || 1).toFixed(2)}x`
    const { ctx, width: w, height: h } = sizeHiDpiCanvas(gammaCanvas, undefined, 104, {
      minWidth: 300,
      fallbackWidth: 640,
    })

    // Top row: continuous 256-step ramp
    const grad = ctx.createLinearGradient(0, 0, w, 0)
    grad.addColorStop(0, '#000000')
    grad.addColorStop(1, '#ffffff')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, 34)

    // Middle row: 32 discrete luminance steps
    const steps = 32
    const sw = w / steps
    for (let i = 0; i < steps; i++) {
      const v = Math.round((i / (steps - 1)) * 255)
      ctx.fillStyle = `rgb(${v},${v},${v})`
      ctx.fillRect(i * sw, 36, Math.ceil(sw), 32)
    }

    // Bottom row: Gamma 2.2 reference (exact physical alternating 0/255 lines vs 186 sRGB midpoint)
    const halfW = w / 2
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const yStartPx = Math.round((70 / h) * gammaCanvas.height)
    const halfWPx = Math.round(gammaCanvas.width / 2)
    for (let py = yStartPx; py < gammaCanvas.height; py++) {
      ctx.fillStyle = py % 2 === 0 ? '#ffffff' : '#000000'
      ctx.fillRect(0, py, halfWPx, 1)
    }
    ctx.restore()
    ctx.fillStyle = 'rgb(186,186,186)'
    ctx.fillRect(halfW, 70, halfW, h - 70)
    ctx.font = resolveCanvasFont('mono', 11, 600)
    const pwmLabel = '50% PWM/Dither'
    const pwmW = ctx.measureText(pwmLabel).width
    ctx.fillStyle = 'rgba(255,255,255,0.92)'
    ctx.beginPath()
    ctx.roundRect(6, 78, pwmW + 12, 18, 4)
    ctx.fill()
    ctx.fillStyle = '#0b57d0'
    ctx.fillText(pwmLabel, 12, 91)
    ctx.fillStyle = '#111'
    ctx.fillText('sRGB 186 (γ=2.2 match)', halfW + 8, 91)
  }

  // Draw alien UFO vector sprite
  const drawUfo = (ctx: CanvasRenderingContext2D, x: number, y: number) => {
    ctx.save()
    ctx.translate(x, y)
    // Dome
    ctx.fillStyle = '#8ef5c8'
    ctx.beginPath()
    ctx.arc(0, -5, 11, Math.PI, 0)
    ctx.fill()
    // Eyes
    ctx.fillStyle = '#111'
    ctx.fillRect(-4, -9, 2.5, 3)
    ctx.fillRect(2, -9, 2.5, 3)
    // Saucer body
    ctx.fillStyle = '#d3e3fd'
    ctx.beginPath()
    ctx.ellipse(0, 0, 22, 8, 0, 0, Math.PI * 2)
    ctx.fill()
    // Rim lights
    ctx.fillStyle = '#ff6b6b'
    ctx.fillRect(-13, -1, 4, 2.5)
    ctx.fillStyle = '#ffd93d'
    ctx.fillRect(-2, -1, 4, 2.5)
    ctx.fillStyle = '#4dabf7'
    ctx.fillRect(9, -1, 4, 2.5)
    ctx.restore()
  }

  let estHz = 60
  const tick = (now: number) => {
    const dt = lastTs > 0 ? Math.min(50, now - lastTs) : 16.67
    lastTs = now
    if (dt > 2 && dt < 50) {
      deltas.push(dt)
      if (deltas.length > 90) deltas.shift()
    }
    frameIdx++

    if (frameIdx % 15 === 0 && deltas.length >= 10) {
      const sorted = [...deltas].sort((a, b) => a - b)
      const med = sorted[Math.floor(sorted.length / 2)]
      const p95 = sorted[Math.floor(sorted.length * 0.95)]
      estHz = Math.round(1000 / med)
      hzEl.textContent = `${estHz} Hz`
      msEl.textContent = `${med.toFixed(2)} ms`
      jitEl.textContent = `${Math.max(0, p95 - med).toFixed(2)} ms`
    }

    const { ctx, width: w, height: h } = sizeHiDpiCanvas(ufoCanvas, undefined, 230, {
      minWidth: 320,
      fallbackWidth: 640,
    })

    ctx.fillStyle = '#14171f'
    ctx.fillRect(0, 0, w, h)

    // Vertical pursuit lines
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let gx = 40; gx < w; gx += 48) {
      ctx.moveTo(gx, 0)
      ctx.lineTo(gx, h)
    }
    ctx.stroke()

    const divisors = [1, 2, 4]
    const rowH = h / 3
    for (let r = 0; r < 3; r++) {
      const div = divisors[r]
      if (frameIdx % div === 0) {
        posX[r] = (posX[r] + (speedPx * (dt * div)) / 1000) % (w + 60)
      }
      const cy = r * rowH + rowH / 2
      if (r > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.16)'
        ctx.beginPath()
        ctx.moveTo(0, r * rowH)
        ctx.lineTo(w, r * rowH)
        ctx.stroke()
      }
      // Label badge
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(10, r * rowH + 10, 96, 22)
      ctx.fillStyle = '#e3e3e3'
      ctx.font = resolveCanvasFont('mono', 12)
      const rowFps = Math.max(1, Math.round(estHz / div))
      ctx.fillText(`${rowFps} fps${div === 1 ? ' (1x)' : ` (1/${div})`}`, 16, r * rowH + 25)

      drawUfo(ctx, posX[r] - 30, cy + 4)
      drawUfo(ctx, ((posX[r] + w / 2) % (w + 60)) - 30, cy + 4)
    }

    rafId = requestAnimationFrame(tick)
  }

  // Dead-pixel fullscreen cycler
  let overlay: HTMLElement | null = null
  const COLORS = [
    { name: 'Black #000', hex: '#000000' },
    { name: 'White #FFF', hex: '#ffffff' },
    { name: 'Red #F00', hex: '#ff0000' },
    { name: 'Green #0F0', hex: '#00ff00' },
    { name: 'Blue #00F', hex: '#0000ff' },
    { name: 'Cyan #0FF', hex: '#00ffff' },
    { name: 'Magenta #F0F', hex: '#ff00ff' },
    { name: 'Yellow #FF0', hex: '#ffff00' },
  ]
  let colorIdx = 0

  const closeOverlay = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    overlay?.remove()
    overlay = null
    window.removeEventListener('keydown', onOverlayKey)
  }

  const paintOverlay = () => {
    if (!overlay) return
    const c = COLORS[colorIdx]
    overlay.style.background = c.hex
    const hint = overlay.querySelector<HTMLElement>('.deadpx-hint')
    if (hint) hint.textContent = `${c.name} (${colorIdx + 1}/${COLORS.length}) · ${L('点击/空格切换 · Esc 退出', 'Click/Space next · Esc exit')}`
  }

  const onOverlayKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeOverlay()
    else if (e.key === 'ArrowLeft') {
      colorIdx = (colorIdx - 1 + COLORS.length) % COLORS.length
      paintOverlay()
    } else if (e.key === ' ' || e.key === 'ArrowRight' || e.key === 'Enter') {
      e.preventDefault()
      colorIdx = (colorIdx + 1) % COLORS.length
      paintOverlay()
    }
  }

  let wasFullscreen = false
  root.querySelector('#deadpx-btn')?.addEventListener('click', () => {
    colorIdx = 0
    wasFullscreen = false
    overlay = document.createElement('div')
    overlay.className = 'deadpx-overlay'
    overlay.innerHTML = `<div class="deadpx-hint"></div>`
    overlay.addEventListener('click', () => {
      colorIdx = (colorIdx + 1) % COLORS.length
      paintOverlay()
    })
    document.body.appendChild(overlay)
    paintOverlay()
    void overlay.requestFullscreen?.().catch(() => {})
    window.addEventListener('keydown', onOverlayKey)
  })

  const onFsChange = () => {
    if (document.fullscreenElement === overlay) {
      wasFullscreen = true
    } else if (wasFullscreen && overlay) {
      wasFullscreen = false
      closeOverlay()
    }
  }
  document.addEventListener('fullscreenchange', onFsChange)
  const stopGammaObs = observeHiDpiCanvas(gammaCanvas, drawGamma)

  drawGamma()
  rafId = requestAnimationFrame(tick)

  return () => {
    cancelAnimationFrame(rafId)
    stopGammaObs()
    closeOverlay()
    document.removeEventListener('fullscreenchange', onFsChange)
  }
}

// ── 2. Keyboard NKRO & Ghosting Tester ──────────────────────────────────────

interface KeySpec {
  code: string
  lbl: string
  w?: number
}

const ANSI_ROWS: KeySpec[][] = [
  [
    { code: 'Escape', lbl: 'Esc' },
    { code: 'F1', lbl: 'F1' }, { code: 'F2', lbl: 'F2' }, { code: 'F3', lbl: 'F3' }, { code: 'F4', lbl: 'F4' },
    { code: 'F5', lbl: 'F5' }, { code: 'F6', lbl: 'F6' }, { code: 'F7', lbl: 'F7' }, { code: 'F8', lbl: 'F8' },
    { code: 'F9', lbl: 'F9' }, { code: 'F10', lbl: 'F10' }, { code: 'F11', lbl: 'F11' }, { code: 'F12', lbl: 'F12' },
    { code: 'Delete', lbl: 'Del' },
  ],
  [
    { code: 'Backquote', lbl: '`' }, { code: 'Digit1', lbl: '1' }, { code: 'Digit2', lbl: '2' }, { code: 'Digit3', lbl: '3' },
    { code: 'Digit4', lbl: '4' }, { code: 'Digit5', lbl: '5' }, { code: 'Digit6', lbl: '6' }, { code: 'Digit7', lbl: '7' },
    { code: 'Digit8', lbl: '8' }, { code: 'Digit9', lbl: '9' }, { code: 'Digit0', lbl: '0' }, { code: 'Minus', lbl: '-' },
    { code: 'Equal', lbl: '=' }, { code: 'Backspace', lbl: 'Bksp', w: 2 },
  ],
  [
    { code: 'Tab', lbl: 'Tab', w: 1.5 }, { code: 'KeyQ', lbl: 'Q' }, { code: 'KeyW', lbl: 'W' }, { code: 'KeyE', lbl: 'E' },
    { code: 'KeyR', lbl: 'R' }, { code: 'KeyT', lbl: 'T' }, { code: 'KeyY', lbl: 'Y' }, { code: 'KeyU', lbl: 'U' },
    { code: 'KeyI', lbl: 'I' }, { code: 'KeyO', lbl: 'O' }, { code: 'KeyP', lbl: 'P' }, { code: 'BracketLeft', lbl: '[' },
    { code: 'BracketRight', lbl: ']' }, { code: 'Backslash', lbl: '\\', w: 1.5 },
  ],
  [
    { code: 'CapsLock', lbl: 'Caps', w: 1.8 }, { code: 'KeyA', lbl: 'A' }, { code: 'KeyS', lbl: 'S' }, { code: 'KeyD', lbl: 'D' },
    { code: 'KeyF', lbl: 'F' }, { code: 'KeyG', lbl: 'G' }, { code: 'KeyH', lbl: 'H' }, { code: 'KeyJ', lbl: 'J' },
    { code: 'KeyK', lbl: 'K' }, { code: 'KeyL', lbl: 'L' }, { code: 'Semicolon', lbl: ';' }, { code: 'Quote', lbl: "'" },
    { code: 'Enter', lbl: 'Enter', w: 2.2 },
  ],
  [
    { code: 'ShiftLeft', lbl: 'Shift', w: 2.3 }, { code: 'KeyZ', lbl: 'Z' }, { code: 'KeyX', lbl: 'X' }, { code: 'KeyC', lbl: 'C' },
    { code: 'KeyV', lbl: 'V' }, { code: 'KeyB', lbl: 'B' }, { code: 'KeyN', lbl: 'N' }, { code: 'KeyM', lbl: 'M' },
    { code: 'Comma', lbl: ',' }, { code: 'Period', lbl: '.' }, { code: 'Slash', lbl: '/' }, { code: 'ShiftRight', lbl: 'Shift', w: 1.7 },
    { code: 'ArrowUp', lbl: '↑' },
  ],
  [
    { code: 'ControlLeft', lbl: 'Ctrl', w: 1.3 }, { code: 'MetaLeft', lbl: 'Win', w: 1.2 }, { code: 'AltLeft', lbl: 'Alt', w: 1.2 },
    { code: 'Space', lbl: 'Space', w: 5.5 }, { code: 'AltRight', lbl: 'Alt', w: 1.2 }, { code: 'ControlRight', lbl: 'Ctrl', w: 1.2 },
    { code: 'ArrowLeft', lbl: '←' }, { code: 'ArrowDown', lbl: '↓' }, { code: 'ArrowRight', lbl: '→' },
  ],
]

interface KeyChatterStat {
  code: string
  label: string
  presses: number
  bounces: number
  lastDownTs: number
  lastUpTs: number
  minGap: number
  lastGap: number
}

interface ChatterLogItem {
  time: string
  code: string
  label: string
  upDownMs: number
  downDownMs: number
}

const KEY_LABEL_MAP = new Map<string, string>(
  ANSI_ROWS.flatMap((row) => row.map((k) => [k.code, k.lbl] as const)),
)

function formatClockTime(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function mountKeyboardTest(root: HTMLElement): () => void {
  const down = new Set<string>()
  const tested = new Set<string>()
  const stats = new Map<string, KeyChatterStat>()
  const chatterLogs: ChatterLogItem[] = []
  const KBD_THRESH_KEY = 'mdr_hw_kbd_thresh'
  let maxN = 0
  let totalPresses = 0
  let totalChatter = 0
  let globalMinGap = Infinity
  let thresholdMs = 80
  try {
    const saved = Number(localStorage.getItem(KBD_THRESH_KEY))
    if (saved === 50 || saved === 80 || saved === 100) thresholdMs = saved
  } catch {
    // ignore
  }
  let lastCode = '—'
  let lastGapText = '—'

  root.innerHTML = `
    <div class="hw-section">
      <div class="hw-metrics">
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('当前同时按下', 'Active Keys')}</div>
          <div class="hw-metric-val mdr-num" id="kbd-now">0</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('最大无冲', 'Max Rollover')}</div>
          <div class="hw-metric-val mdr-num" id="kbd-max">0 KRO</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('已触发键位', 'Tested Keys')}</div>
          <div class="hw-metric-val mdr-num" id="kbd-cnt">0</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl" id="kbd-chatter-lbl">${L('双击故障 (<80ms)', 'Chatter Faults (<80ms)')}</div>
          <div class="hw-metric-val mdr-num" id="kbd-chatter">0</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('最短抬→按间隔', 'Min Release Gap')}</div>
          <div class="hw-metric-val mdr-num" id="kbd-min-gap">—</div>
        </div>
      </div>

      <div class="mdr-row" style="justify-content:flex-end;flex-wrap:wrap;gap:8px">
        <div class="mdr-row" style="gap:8px">
          <div class="mdr-segmented" id="kbd-thresh" role="group" aria-label="${L('双击判定阈值', 'Chatter Threshold')}">
            <button type="button" class="${thresholdMs === 50 ? 'active' : ''}" data-ms="50">50ms</button>
            <button type="button" class="${thresholdMs === 80 ? 'active' : ''}" data-ms="80">80ms</button>
            <button type="button" class="${thresholdMs === 100 ? 'active' : ''}" data-ms="100">100ms</button>
          </div>
          <button type="button" class="mdr-icon-btn" id="kbd-reset" title="${L('重置记录', 'Reset')}" aria-label="${L('重置记录', 'Reset')}">${ICON_RESET}</button>
        </div>
      </div>

      <div class="kbd-board" id="kbd-board">
        ${ANSI_ROWS.map(
          (row) =>
            `<div class="kbd-row">${row
              .map(
                (k) =>
                  `<div class="kbd-key" data-code="${k.code}" style="flex:${k.w ?? 1}"><span class="kbd-key-lbl">${k.lbl}</span><span class="kbd-key-badge mdr-num"></span></div>`,
              )
              .join('')}</div>`,
        ).join('')}
      </div>

      <div class="mdr-card-tonal kbd-chatter-panel" id="kbd-chatter-panel" style="display:none">
        <div class="mdr-between" style="flex-wrap:wrap;gap:8px">
          <div class="mdr-row" style="gap:8px;flex-wrap:wrap">
            <strong style="font-size:13px">${L('双击异常', 'Key Chatter')}</strong>
            <span class="mdr-pill mdr-mono" id="kbd-last-pill">${L('最近', 'Last')}: —</span>
            <span class="mdr-pill mdr-num" id="kbd-gap-pill">${L('间隔', 'Gap')}: —</span>
            <span class="mdr-pill mdr-num" id="kbd-total-pill">${L('总按键', 'Presses')}: 0</span>
          </div>
          <span class="kbd-status-badge ok" id="kbd-status-badge"></span>
        </div>
        <div class="kbd-fault-chips" id="kbd-fault-chips"></div>
        <div class="kbd-fault-log" id="kbd-fault-log"></div>
      </div>
    </div>
  `

  const nowEl = root.querySelector<HTMLElement>('#kbd-now')!
  const maxEl = root.querySelector<HTMLElement>('#kbd-max')!
  const cntEl = root.querySelector<HTMLElement>('#kbd-cnt')!
  const chatterLblEl = root.querySelector<HTMLElement>('#kbd-chatter-lbl')!
  const chatterEl = root.querySelector<HTMLElement>('#kbd-chatter')!
  const minGapEl = root.querySelector<HTMLElement>('#kbd-min-gap')!
  const chatterPanelEl = root.querySelector<HTMLElement>('#kbd-chatter-panel')!
  const lastPillEl = root.querySelector<HTMLElement>('#kbd-last-pill')!
  const gapPillEl = root.querySelector<HTMLElement>('#kbd-gap-pill')!
  const totalPillEl = root.querySelector<HTMLElement>('#kbd-total-pill')!
  const statusBadgeEl = root.querySelector<HTMLElement>('#kbd-status-badge')!
  const faultChipsEl = root.querySelector<HTMLElement>('#kbd-fault-chips')!
  const faultLogEl = root.querySelector<HTMLElement>('#kbd-fault-log')!

  const syncDom = () => {
    nowEl.textContent = String(down.size)
    maxEl.textContent = `${maxN} KRO`
    cntEl.textContent = String(tested.size)
    chatterLblEl.textContent = L(`双击故障 (<${thresholdMs}ms)`, `Chatter Faults (<${thresholdMs}ms)`)
    chatterEl.textContent = String(totalChatter)
    chatterEl.style.color = totalChatter > 0 ? 'var(--md-sys-color-error)' : ''

    if (Number.isFinite(globalMinGap)) {
      minGapEl.textContent = `${Math.round(globalMinGap)} ms`
      minGapEl.style.color = globalMinGap < thresholdMs ? 'var(--md-sys-color-error)' : ''
    } else {
      minGapEl.textContent = '—'
      minGapEl.style.color = ''
    }

    lastPillEl.textContent = `${L('最近', 'Last')}: ${lastCode}`
    gapPillEl.textContent = `${L('间隔', 'Gap')}: ${lastGapText}`
    totalPillEl.textContent = `${L('总按键', 'Presses')}: ${totalPresses}`

    const faultyKeys = Array.from(stats.values())
      .filter((s) => s.bounces > 0)
      .sort((a, b) => b.bounces - a.bounces || a.minGap - b.minGap)

    chatterPanelEl.style.display = faultyKeys.length > 0 ? '' : 'none'
    if (faultyKeys.length > 0) {
      statusBadgeEl.className = 'kbd-status-badge fault'
      statusBadgeEl.textContent = L(
        `检出 ${faultyKeys.length} 个异常键 · 共 ${totalChatter} 次双击`,
        `${faultyKeys.length} faulty key(s) · ${totalChatter} bounce(s)`,
      )
      faultChipsEl.innerHTML = faultyKeys
        .map(
          (k) =>
            `<span class="kbd-fault-chip mdr-num"><strong>${escHtml(k.label)}</strong><span>${L('双击', 'Fault')} ${k.bounces}/${k.presses}</span><span>${L('最短', 'Min')} ${Math.round(k.minGap)}ms</span></span>`,
        )
        .join('')
      faultLogEl.innerHTML = chatterLogs
        .slice(0, 10)
        .map(
          (item) =>
            `<div class="kbd-fault-row mdr-num"><span class="mdr-muted">${item.time}</span><span class="kbd-fault-key mdr-mono">${escHtml(item.label)} (${escHtml(item.code)})</span><span class="kbd-fault-gap">${L('抬→按', 'Up→Down')} ${Math.round(item.upDownMs)} ms</span><span class="mdr-muted">${L('按→按', 'Down→Down')} ${Math.round(item.downDownMs)} ms</span></div>`,
        )
        .join('')
    } else {
      statusBadgeEl.className = 'kbd-status-badge ok'
      statusBadgeEl.textContent = L('正常 · 暂无双击异常', 'Healthy · No chatter')
      faultChipsEl.innerHTML = ''
      faultLogEl.innerHTML = ''
    }

    root.querySelectorAll<HTMLElement>('.kbd-key').forEach((el) => {
      const c = el.dataset.code!
      const st = stats.get(c)
      const isFaulty = Boolean(st && st.bounces > 0)
      el.classList.toggle('down', down.has(c))
      el.classList.toggle('tested', tested.has(c))
      el.classList.toggle('chatter', isFaulty)
      const badge = el.querySelector<HTMLElement>('.kbd-key-badge')
      if (badge) {
        badge.textContent = isFaulty && st ? `×${st.bounces}` : ''
      }
      if (st) {
        const minStr = Number.isFinite(st.minGap) ? `${Math.round(st.minGap)} ms` : '—'
        el.title = L(
          `${st.label} (${st.code}) · 按下 ${st.presses} 次 · 最短间隔 ${minStr} · 双击异常 ${st.bounces} 次`,
          `${st.label} (${st.code}) · ${st.presses} presses · min gap ${minStr} · ${st.bounces} bounces`,
        )
      } else {
        el.title = c
      }
    })
  }

  const onDown = (e: KeyboardEvent) => {
    e.preventDefault()
    // Ignore OS auto-repeat while holding a key so only real physical actuations count.
    if (e.repeat || down.has(e.code)) return

    const now = e.timeStamp || performance.now()
    down.add(e.code)
    tested.add(e.code)
    totalPresses++
    if (down.size > maxN) maxN = down.size

    const label = KEY_LABEL_MAP.get(e.code) ?? (e.key.length === 1 ? e.key.toUpperCase() : e.code)
    let st = stats.get(e.code)
    if (!st) {
      st = {
        code: e.code,
        label,
        presses: 0,
        bounces: 0,
        lastDownTs: 0,
        lastUpTs: 0,
        minGap: Infinity,
        lastGap: Infinity,
      }
      stats.set(e.code, st)
    }

    st.presses++
    const downDownGap = st.lastDownTs > 0 ? now - st.lastDownTs : Infinity
    const upDownGap = st.lastUpTs > 0 ? now - st.lastUpTs : downDownGap
    const effectiveGap = Math.min(upDownGap, downDownGap)

    if (Number.isFinite(effectiveGap) && effectiveGap >= 0) {
      st.lastGap = effectiveGap
      if (effectiveGap < st.minGap) st.minGap = effectiveGap
      if (effectiveGap < globalMinGap) globalMinGap = effectiveGap
      lastGapText = `${Math.round(effectiveGap)} ms`

      if (effectiveGap < thresholdMs) {
        st.bounces++
        totalChatter++
        chatterLogs.unshift({
          time: formatClockTime(),
          code: e.code,
          label,
          upDownMs: Number.isFinite(upDownGap) ? upDownGap : effectiveGap,
          downDownMs: Number.isFinite(downDownGap) ? downDownGap : effectiveGap,
        })
        if (chatterLogs.length > 50) chatterLogs.pop()
      }
    } else {
      lastGapText = '—'
    }

    st.lastDownTs = now
    lastCode = `${label} (${e.code})`
    syncDom()
  }

  const onUp = (e: KeyboardEvent) => {
    e.preventDefault()
    const now = e.timeStamp || performance.now()
    down.delete(e.code)
    const st = stats.get(e.code)
    if (st) {
      st.lastUpTs = now
    }
    syncDom()
  }

  const onBlur = () => {
    down.clear()
    syncDom()
  }

  root.querySelectorAll<HTMLButtonElement>('#kbd-thresh button').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('#kbd-thresh button').forEach((b) => b.classList.remove('active'))
      btn.classList.add('active')
      thresholdMs = Number(btn.dataset.ms) || 80
      try {
        localStorage.setItem(KBD_THRESH_KEY, String(thresholdMs))
      } catch {
        // ignore
      }
      btn.blur()
      syncDom()
    })
  })

  root.querySelector('#kbd-reset')?.addEventListener('click', (e) => {
    down.clear()
    tested.clear()
    stats.clear()
    chatterLogs.length = 0
    maxN = 0
    totalPresses = 0
    totalChatter = 0
    globalMinGap = Infinity
    lastCode = '—'
    lastGapText = '—'
    ;(e.currentTarget as HTMLElement | null)?.blur()
    syncDom()
  })

  window.addEventListener('keydown', onDown)
  window.addEventListener('keyup', onUp)
  window.addEventListener('blur', onBlur)
  syncDom()

  return () => {
    window.removeEventListener('keydown', onDown)
    window.removeEventListener('keyup', onUp)
    window.removeEventListener('blur', onBlur)
  }
}
