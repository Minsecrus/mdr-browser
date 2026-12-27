import { getLocale, iconSvg } from '@shared/index'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const ICON_RESET = iconSvg('restart', 18)

// ── 3. Mouse Polling Rate (pointerrawupdate Hz) & Double-Click Bounce ───────

export function mountMouseTest(root: HTMLElement): () => void {
  const timestamps: number[] = []
  const hzSeries: number[] = []
  let peakHz = 0
  let avgHz = 0

  interface BtnStat {
    clicks: number
    bounces: number
    lastDownTs: number
    lastUpTs: number
    minGap: number
  }
  const MOUSE_THRESH_KEY = 'mdr_hw_mouse_thresh'
  let thresholdMs = 80
  try {
    const saved = Number(localStorage.getItem(MOUSE_THRESH_KEY))
    if (saved === 50 || saved === 80 || saved === 100) thresholdMs = saved
  } catch {
    // ignore
  }
  const makeBtnStat = (): BtnStat => ({
    clicks: 0,
    bounces: 0,
    lastDownTs: 0,
    lastUpTs: 0,
    minGap: Infinity,
  })
  const btns: Record<number, BtnStat> = {
    0: makeBtnStat(),
    1: makeBtnStat(),
    2: makeBtnStat(),
    3: makeBtnStat(),
    4: makeBtnStat(),
  }

  root.innerHTML = `
    <div class="hw-section">
      <div class="hw-metrics">
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('实时回报率', 'Live Polling')}</div>
          <div class="hw-metric-val mdr-num" id="m-live">0 Hz</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('峰值回报率', 'Peak Hz')}</div>
          <div class="hw-metric-val mdr-num" id="m-peak">0 Hz</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl">${L('平均回报率', 'Average Hz')}</div>
          <div class="hw-metric-val mdr-num" id="m-avg">0 Hz</div>
        </div>
        <div class="hw-metric">
          <div class="hw-metric-lbl" id="m-fault-lbl">${L('双击异常 (<80ms)', 'Bounce Faults (<80ms)')}</div>
          <div class="hw-metric-val mdr-num" id="m-fault">0</div>
        </div>
      </div>

      <div class="mouse-pad" id="mouse-pad">
        <div style="font-weight:600">${L('在此移动或点击测试', 'Move or click here to test')}</div>
        <div class="mdr-row" style="gap:8px">
          <div class="mdr-segmented" id="m-thresh" role="group" aria-label="${L('双击判定阈值', 'Bounce Threshold')}">
            <button type="button" class="${thresholdMs === 50 ? 'active' : ''}" data-ms="50">50ms</button>
            <button type="button" class="${thresholdMs === 80 ? 'active' : ''}" data-ms="80">80ms</button>
            <button type="button" class="${thresholdMs === 100 ? 'active' : ''}" data-ms="100">100ms</button>
          </div>
          <button type="button" class="mdr-icon-btn" id="m-reset" title="${L('清零统计', 'Reset stats')}" aria-label="${L('清零统计', 'Reset stats')}">${ICON_RESET}</button>
        </div>
      </div>

      <canvas class="hw-canvas" id="m-spark" height="120" style="height:120px"></canvas>

      <div class="mdr-grid mdr-grid-3" id="m-btns"></div>
    </div>
  `

  const pad = root.querySelector<HTMLElement>('#mouse-pad')!
  const liveEl = root.querySelector<HTMLElement>('#m-live')!
  const peakEl = root.querySelector<HTMLElement>('#m-peak')!
  const avgEl = root.querySelector<HTMLElement>('#m-avg')!
  const faultLblEl = root.querySelector<HTMLElement>('#m-fault-lbl')!
  const faultEl = root.querySelector<HTMLElement>('#m-fault')!
  const sparkCanvas = root.querySelector<HTMLCanvasElement>('#m-spark')!
  const btnsEl = root.querySelector<HTMLElement>('#m-btns')!

  const renderButtons = () => {
    const labels: Record<number, string> = {
      0: L('左键', 'Left'),
      1: L('中键', 'Middle'),
      2: L('右键', 'Right'),
      3: L('侧键后退', 'Back'),
      4: L('侧键前进', 'Forward'),
    }
    const visibleKeys = [0, 1, 2, ...(btns[3].clicks > 0 ? [3] : []), ...(btns[4].clicks > 0 ? [4] : [])]
    const totalFaults = [0, 1, 2, 3, 4].reduce((sum, k) => sum + btns[k].bounces, 0)
    faultLblEl.textContent = L(`双击异常 (<${thresholdMs}ms)`, `Bounce Faults (<${thresholdMs}ms)`)
    faultEl.textContent = String(totalFaults)
    faultEl.style.color = totalFaults > 0 ? 'var(--md-sys-color-error)' : ''

    btnsEl.innerHTML = visibleKeys
      .map((i) => {
        const s = btns[i]
        return `<div class="mdr-card-tonal">
          <div class="mdr-between">
            <span style="font-weight:600;font-size:13px">${labels[i]}</span>
            <span class="mdr-pill mdr-num" style="${s.bounces > 0 ? 'color:var(--md-sys-color-error)' : ''}">${L('异常', 'Fault')}: ${s.bounces}</span>
          </div>
          <div class="mdr-between mdr-num" style="margin-top:8px;font-size:12.5px">
            <span class="mdr-muted">${L('点击', 'Clicks')}: ${s.clicks}</span>
            <span class="mdr-muted">${L('最短间隔', 'Min gap')}: ${Number.isFinite(s.minGap) ? `${Math.round(s.minGap)} ms` : '—'}</span>
          </div>
        </div>`
      })
      .join('')
  }

  const drawSpark = () => {
    const { ctx, width: w, height: h } = sizeHiDpiCanvas(sparkCanvas, undefined, 120, {
      minWidth: 280,
      fallbackWidth: 640,
    })

    const cs = getComputedStyle(document.documentElement)
    const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const bg = cs.getPropertyValue('--md-sys-color-surface-container-lowest').trim() || '#14161a'
    const muted = cs.getPropertyValue('--md-sys-color-on-surface-variant').trim() || '#888'

    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)

    const maxY = Math.max(250, peakHz * 1.15)
    ctx.strokeStyle = primary
    ctx.lineWidth = 2
    if (hzSeries.length > 1) {
      ctx.beginPath()
      hzSeries.forEach((v, idx) => {
        const x = (idx / Math.max(1, hzSeries.length - 1)) * (w - 16) + 8
        const y = h - 14 - (v / maxY) * (h - 28)
        if (idx === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.stroke()
    }
    ctx.fillStyle = muted
    ctx.font = resolveCanvasFont('mono', 11)
    ctx.fillText(`0 .. ${Math.round(maxY)} Hz`, 10, 16)
  }

  const onRawMove = (e: Event) => {
    const pe = e as PointerEvent
    const events = typeof pe.getCoalescedEvents === 'function' ? pe.getCoalescedEvents() : [pe]
    const list = events.length ? events : [pe]
    for (const ev of list) {
      timestamps.push(ev.timeStamp || performance.now())
    }
  }

  const onMouseDown = (e: MouseEvent) => {
    if ((e.target as Element).closest('button')) return
    e.preventDefault()
    const s = btns[e.button]
    if (!s) return
    const now = e.timeStamp || performance.now()
    s.clicks++
    const downGap = s.lastDownTs > 0 ? now - s.lastDownTs : Infinity
    const upDownGap = s.lastUpTs > 0 ? now - s.lastUpTs : downGap
    const gap = Math.min(downGap, upDownGap)
    if (Number.isFinite(gap) && gap >= 0) {
      if (gap < s.minGap) s.minGap = gap
      if (gap < thresholdMs) s.bounces++
    }
    s.lastDownTs = now
    renderButtons()
  }

  const onMouseUp = (e: MouseEvent) => {
    const s = btns[e.button]
    if (!s) return
    if (e.button === 3 || e.button === 4) e.preventDefault()
    s.lastUpTs = e.timeStamp || performance.now()
  }

  const onContext = (e: Event) => e.preventDefault()

  const useRaw = 'onpointerrawupdate' in window
  const moveEvt = useRaw ? 'pointerrawupdate' : 'pointermove'
  pad.addEventListener(moveEvt, onRawMove)
  pad.addEventListener('mousedown', onMouseDown)
  pad.addEventListener('mouseup', onMouseUp)
  pad.addEventListener('contextmenu', onContext)

  root.querySelectorAll<HTMLButtonElement>('#m-thresh button').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('#m-thresh button').forEach((b) => b.classList.remove('active'))
      btn.classList.add('active')
      thresholdMs = Number(btn.dataset.ms) || 80
      try {
        localStorage.setItem(MOUSE_THRESH_KEY, String(thresholdMs))
      } catch {
        // ignore
      }
      renderButtons()
    })
  })

  const iv = window.setInterval(() => {
    const now = performance.now()
    while (timestamps.length && now - timestamps[0] > 500) timestamps.shift()
    const hz = timestamps.length * 2 // 500ms sliding window -> Hz
    if (hz > 0) {
      if (hz > peakHz) peakHz = hz
      hzSeries.push(hz)
      if (hzSeries.length > 80) hzSeries.shift()
      avgHz = Math.round(hzSeries.reduce((a, b) => a + b, 0) / hzSeries.length)
    }
    liveEl.textContent = `${hz} Hz`
    peakEl.textContent = `${peakHz} Hz`
    avgEl.textContent = `${avgHz} Hz`
    drawSpark()
  }, 120)

  root.querySelector('#m-reset')?.addEventListener('click', () => {
    timestamps.length = 0
    hzSeries.length = 0
    peakHz = 0
    avgHz = 0
    for (const k of [0, 1, 2, 3, 4]) {
      btns[k] = makeBtnStat()
    }
    renderButtons()
    drawSpark()
  })

  const stopSparkObs = observeHiDpiCanvas(sparkCanvas, drawSpark)
  renderButtons()
  drawSpark()

  return () => {
    stopSparkObs()
    window.clearInterval(iv)
    pad.removeEventListener(moveEvt, onRawMove)
    pad.removeEventListener('mousedown', onMouseDown)
    pad.removeEventListener('mouseup', onMouseUp)
    pad.removeEventListener('contextmenu', onContext)
  }
}

// ── 4. Gamepad Tester (Sticks Deadzone/Drift + Triggers + Buttons) ──────────

export function mountGamepadTest(root: HTMLElement): () => void {
  const GP_DZ_KEY = 'mdr_hw_gp_deadzone'
  let rafId = 0
  let deadzonePct = 8
  try {
    const saved = Number(localStorage.getItem(GP_DZ_KEY))
    if (Number.isFinite(saved) && saved >= 0 && saved <= 25) deadzonePct = Math.round(saved)
  } catch {
    // ignore
  }
  let deadzone = deadzonePct / 100
  let maxDriftL = 0
  let maxDriftR = 0

  root.innerHTML = `
    <div class="hw-section">
      <div class="mdr-between" style="flex-wrap:wrap">
        <span class="mdr-pill" id="gp-name">${L('等待手柄接入（按任意键激活）', 'Connect gamepad and press any button')}</span>
        <div class="mdr-row">
          <span class="mdr-muted mdr-num" style="font-size:12px" id="gp-dz-lbl">Deadzone: ${deadzonePct}%</span>
          <input type="range" id="gp-dz" min="0" max="25" value="${deadzonePct}" style="width:110px" />
          <button class="mdr-icon-btn" id="gp-clr" title="${L('清零漂移', 'Reset drift')}" aria-label="${L('清零漂移', 'Reset drift')}">${ICON_RESET}</button>
        </div>
      </div>

      <div class="gp-sticks">
        <div class="mdr-card-tonal" style="display:flex;flex-direction:column;align-items:center;gap:8px">
          <div class="mdr-between" style="width:100%"><span style="font-weight:600;font-size:13px">Left Stick</span><span class="mdr-num mdr-muted" style="font-size:12px" id="gp-l-txt">0.00, 0.00</span></div>
          <canvas id="gp-l" width="180" height="180"></canvas>
          <span class="mdr-pill mdr-num" id="gp-l-drift">Drift: 0.000</span>
        </div>
        <div class="mdr-card-tonal" style="display:flex;flex-direction:column;align-items:center;gap:8px">
          <div class="mdr-between" style="width:100%"><span style="font-weight:600;font-size:13px">Right Stick</span><span class="mdr-num mdr-muted" style="font-size:12px" id="gp-r-txt">0.00, 0.00</span></div>
          <canvas id="gp-r" width="180" height="180"></canvas>
          <span class="mdr-pill mdr-num" id="gp-r-drift">Drift: 0.000</span>
        </div>
        <div class="mdr-card-tonal" style="display:flex;flex-direction:column;gap:12px;justify-content:center">
          <div>
            <div class="mdr-between" style="font-size:12.5px;margin-bottom:4px"><span>L2 / LT</span><span class="mdr-num" id="gp-lt-v">0%</span></div>
            <div class="gp-bar-track"><div class="gp-bar-fill" id="gp-lt"></div></div>
          </div>
          <div>
            <div class="mdr-between" style="font-size:12.5px;margin-bottom:4px"><span>R2 / RT</span><span class="mdr-num" id="gp-rt-v">0%</span></div>
            <div class="gp-bar-track"><div class="gp-bar-fill" id="gp-rt"></div></div>
          </div>
        </div>
      </div>

      <div class="gp-btn-grid" id="gp-btns"></div>
    </div>
  `

  const nameEl = root.querySelector<HTMLElement>('#gp-name')!
  const dzIn = root.querySelector<HTMLInputElement>('#gp-dz')!
  const dzLbl = root.querySelector<HTMLElement>('#gp-dz-lbl')!
  const cL = root.querySelector<HTMLCanvasElement>('#gp-l')!
  const cR = root.querySelector<HTMLCanvasElement>('#gp-r')!
  const lTxt = root.querySelector<HTMLElement>('#gp-l-txt')!
  const rTxt = root.querySelector<HTMLElement>('#gp-r-txt')!
  const lDrift = root.querySelector<HTMLElement>('#gp-l-drift')!
  const rDrift = root.querySelector<HTMLElement>('#gp-r-drift')!
  const ltFill = root.querySelector<HTMLElement>('#gp-lt')!
  const rtFill = root.querySelector<HTMLElement>('#gp-rt')!
  const ltV = root.querySelector<HTMLElement>('#gp-lt-v')!
  const rtV = root.querySelector<HTMLElement>('#gp-rt-v')!
  const btnsEl = root.querySelector<HTMLElement>('#gp-btns')!

  const BTN_NAMES = ['A/✕', 'B/○', 'X/□', 'Y/△', 'L1', 'R1', 'L2', 'R2', 'Sel', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right', 'Home']
  btnsEl.innerHTML = BTN_NAMES.map((n, i) => `<div class="gp-btn mdr-num" data-bi="${i}">${n}</div>`).join('')
  const btnEls = Array.from(btnsEl.querySelectorAll<HTMLElement>('.gp-btn'))

  dzIn.addEventListener('input', () => {
    deadzone = Number(dzIn.value) / 100
    dzLbl.textContent = `Deadzone: ${dzIn.value}%`
    try {
      localStorage.setItem(GP_DZ_KEY, dzIn.value)
    } catch {
      // ignore
    }
  })
  root.querySelector('#gp-clr')?.addEventListener('click', () => {
    maxDriftL = 0
    maxDriftR = 0
  })

  const drawStick = (canvas: HTMLCanvasElement, x: number, y: number) => {
    const { ctx, width: w } = sizeHiDpiCanvas(canvas, 180, 180)
    const r = w / 2 - 10
    const cx = w / 2
    const cy = w / 2
    const cs = getComputedStyle(document.documentElement)
    const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const outline = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#999'
    const err = cs.getPropertyValue('--md-sys-color-error').trim() || '#b3261e'

    ctx.clearRect(0, 0, w, w)
    ctx.strokeStyle = outline
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.stroke()

    // Crosshair
    ctx.globalAlpha = 0.4
    ctx.beginPath()
    ctx.moveTo(cx - r, cy)
    ctx.lineTo(cx + r, cy)
    ctx.moveTo(cx, cy - r)
    ctx.lineTo(cx, cy + r)
    ctx.stroke()
    ctx.globalAlpha = 1

    // Deadzone ring
    ctx.strokeStyle = err
    ctx.setLineDash([3, 3])
    ctx.beginPath()
    ctx.arc(cx, cy, r * deadzone, 0, Math.PI * 2)
    ctx.stroke()
    ctx.setLineDash([])

    // Stick dot
    const mag = Math.hypot(x, y)
    const px = cx + x * r
    const py = cy + y * r
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(px, py)
    ctx.strokeStyle = primary
    ctx.lineWidth = 2
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(px, py, 6, 0, Math.PI * 2)
    ctx.fillStyle = mag > deadzone ? primary : outline
    ctx.fill()
  }

  const loop = () => {
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : []
    const gp = pads[0] as Gamepad | undefined
    if (gp) {
      nameEl.textContent = `#${gp.index} · ${gp.id}`
      const lx = gp.axes[0] ?? 0
      const ly = gp.axes[1] ?? 0
      const rx = gp.axes[2] ?? 0
      const ry = gp.axes[3] ?? 0
      const lMag = Math.hypot(lx, ly)
      const rMag = Math.hypot(rx, ry)
      if (lMag < 0.35 && lMag > maxDriftL) maxDriftL = lMag
      if (rMag < 0.35 && rMag > maxDriftR) maxDriftR = rMag

      lTxt.textContent = `${lx.toFixed(2)}, ${ly.toFixed(2)}`
      rTxt.textContent = `${rx.toFixed(2)}, ${ry.toFixed(2)}`
      lDrift.textContent = `Idle drift: ${maxDriftL.toFixed(3)}`
      rDrift.textContent = `Idle drift: ${maxDriftR.toFixed(3)}`
      drawStick(cL, lx, ly)
      drawStick(cR, rx, ry)

      const lt = gp.buttons[6]?.value ?? 0
      const rt = gp.buttons[7]?.value ?? 0
      ltFill.style.width = `${Math.round(lt * 100)}%`
      rtFill.style.width = `${Math.round(rt * 100)}%`
      ltV.textContent = `${Math.round(lt * 100)}%`
      rtV.textContent = `${Math.round(rt * 100)}%`

      btnEls.forEach((el, idx) => {
        el.classList.toggle('active', Boolean(gp.buttons[idx]?.pressed))
      })
    } else {
      drawStick(cL, 0, 0)
      drawStick(cR, 0, 0)
    }
    rafId = requestAnimationFrame(loop)
  }

  rafId = requestAnimationFrame(loop)
  return () => cancelAnimationFrame(rafId)
}

// ── 5. Pre-Meeting A/V Check (Mic Waveform/VU/Loopback + Camera + Stereo) ───

export function mountAvCheck(root: HTMLElement): () => void {
  let micStream: MediaStream | null = null
  let camStream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let loopbackGain: GainNode | null = null
  let micRaf = 0
  let camRaf = 0

  root.innerHTML = `
    <div class="hw-section">
      <div class="mdr-grid mdr-grid-2">
        <section class="mdr-card-tonal" style="display:flex;flex-direction:column;gap:10px">
          <div class="mdr-between">
            <span style="font-weight:600">${L('麦克风自检', 'Microphone')}</span>
            <div class="mdr-row">
              <label class="mdr-row" style="gap:5px;font-size:12px"><input type="checkbox" id="av-loop" /> ${L('监听回放', 'Loopback')}</label>
              <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="av-mic-btn">${L('开启麦克风', 'Start Mic')}</button>
            </div>
          </div>
          <canvas class="hw-canvas" id="av-wave" height="110" style="height:110px"></canvas>
          <div class="mdr-between">
            <div class="gp-bar-track" style="flex:1"><div class="gp-bar-fill" id="av-vu"></div></div>
            <span class="mdr-pill mdr-num" id="av-db">-∞ dB</span>
          </div>
        </section>

        <section class="mdr-card-tonal" style="display:flex;flex-direction:column;gap:10px">
          <div class="mdr-between">
            <span style="font-weight:600">${L('摄像头自检', 'Camera')}</span>
            <div class="mdr-row">
              <span class="mdr-pill mdr-num" id="av-cam-meta">—</span>
              <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="av-cam-btn">${L('开启摄像头', 'Start Cam')}</button>
            </div>
          </div>
          <video class="av-video" id="av-video" autoplay playsinline muted></video>
        </section>
      </div>

      <section class="mdr-card-tonal mdr-between" style="flex-wrap:wrap">
        <span style="font-weight:600">${L('立体声道', 'Stereo')}</span>
        <div class="mdr-row">
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-pan="-1">${L('左', 'Left')}</button>
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-pan="0">${L('双声道', 'Center')}</button>
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-pan="1">${L('右', 'Right')}</button>
        </div>
      </section>
    </div>
  `

  const micBtn = root.querySelector<HTMLButtonElement>('#av-mic-btn')!
  const loopCb = root.querySelector<HTMLInputElement>('#av-loop')!
  const waveCanvas = root.querySelector<HTMLCanvasElement>('#av-wave')!
  const vuFill = root.querySelector<HTMLElement>('#av-vu')!
  const dbEl = root.querySelector<HTMLElement>('#av-db')!
  const camBtn = root.querySelector<HTMLButtonElement>('#av-cam-btn')!
  const camMeta = root.querySelector<HTMLElement>('#av-cam-meta')!
  const videoEl = root.querySelector<HTMLVideoElement>('#av-video')!

  const drawIdleWave = () => {
    const { ctx, width: w, height: h } = sizeHiDpiCanvas(waveCanvas, undefined, 110, {
      minWidth: 240,
      fallbackWidth: 480,
    })
    ctx.fillStyle = '#14171f'
    ctx.fillRect(0, 0, w, h)
    ctx.strokeStyle = 'rgba(109, 213, 140, 0.35)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(0, h / 2)
    ctx.lineTo(w, h / 2)
    ctx.stroke()
  }

  const stopMic = () => {
    cancelAnimationFrame(micRaf)
    micStream?.getTracks().forEach((t) => t.stop())
    micStream = null
    loopbackGain = null
    micBtn.textContent = L('开启麦克风', 'Start Mic')
    vuFill.style.width = '0%'
    dbEl.textContent = '-∞ dB'
    drawIdleWave()
  }

  const stopCam = () => {
    cancelAnimationFrame(camRaf)
    camStream?.getTracks().forEach((t) => t.stop())
    camStream = null
    videoEl.srcObject = null
    camBtn.textContent = L('开启摄像头', 'Start Cam')
    camMeta.textContent = '—'
  }

  micBtn.addEventListener('click', async () => {
    if (micStream) {
      stopMic()
      return
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      audioCtx ??= new AudioContext()
      if (audioCtx.state === 'suspended') await audioCtx.resume()
      const src = audioCtx.createMediaStreamSource(micStream)
      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 1024
      loopbackGain = audioCtx.createGain()
      loopbackGain.gain.value = loopCb.checked ? 0.8 : 0

      src.connect(analyser)
      analyser.connect(loopbackGain)
      loopbackGain.connect(audioCtx.destination)

      micBtn.textContent = L('停止麦克风', 'Stop Mic')
      const buf = new Float32Array(analyser.fftSize)

      const drawMic = () => {
        if (!micStream) return
        analyser.getFloatTimeDomainData(buf)
        let sumSq = 0
        for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i]
        const rms = Math.sqrt(sumSq / buf.length)
        const db = rms > 1e-5 ? 20 * Math.log10(rms) : -100
        const pct = Math.min(100, Math.max(0, ((db + 60) / 60) * 100))
        vuFill.style.width = `${pct.toFixed(0)}%`
        dbEl.textContent = db <= -99 ? '-∞ dB' : `${db.toFixed(1)} dB`

        const { ctx, width: w, height: h } = sizeHiDpiCanvas(waveCanvas, undefined, 110, {
          minWidth: 240,
          fallbackWidth: 480,
        })
        ctx.fillStyle = '#14171f'
        ctx.fillRect(0, 0, w, h)
        ctx.strokeStyle = '#6dd58c'
        ctx.lineWidth = 1.8
        ctx.beginPath()
        for (let i = 0; i < buf.length; i += 2) {
          const x = (i / buf.length) * w
          const y = h / 2 + buf[i] * (h * 0.44)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.stroke()

        micRaf = requestAnimationFrame(drawMic)
      }
      micRaf = requestAnimationFrame(drawMic)
    } catch {
      dbEl.textContent = L('无权限/无设备', 'Denied / N/A')
    }
  })

  loopCb.addEventListener('change', () => {
    if (loopbackGain && audioCtx) {
      loopbackGain.gain.setTargetAtTime(loopCb.checked ? 0.8 : 0, audioCtx.currentTime, 0.02)
    }
  })

  camBtn.addEventListener('click', async () => {
    if (camStream) {
      stopCam()
      return
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } })
      videoEl.srcObject = camStream
      await videoEl.play()
      camBtn.textContent = L('停止摄像头', 'Stop Cam')

      let frames = 0
      let t0 = performance.now()
      let lastVideoTime = -1
      const measureCam = () => {
        if (!camStream) return
        if (videoEl.currentTime !== lastVideoTime) {
          frames++
          lastVideoTime = videoEl.currentTime
        }
        const now = performance.now()
        if (now - t0 >= 1000) {
          const fps = Math.round((frames * 1000) / (now - t0))
          const trackSettings = camStream.getVideoTracks()[0]?.getSettings()
          const rw = videoEl.videoWidth || trackSettings?.width || 0
          const rh = videoEl.videoHeight || trackSettings?.height || 0
          camMeta.textContent = `${rw}×${rh} · ${fps} fps`
          frames = 0
          t0 = now
        }
        camRaf = requestAnimationFrame(measureCam)
      }
      camRaf = requestAnimationFrame(measureCam)
    } catch {
      camMeta.textContent = L('无权限/无设备', 'Denied / N/A')
    }
  })

  // Stereo panner tone
  root.querySelectorAll<HTMLButtonElement>('[data-pan]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const panVal = Number(btn.dataset.pan)
      audioCtx ??= new AudioContext()
      if (audioCtx.state === 'suspended') await audioCtx.resume()
      const now = audioCtx.currentTime
      const osc = audioCtx.createOscillator()
      const gain = audioCtx.createGain()
      const panner = audioCtx.createStereoPanner()
      panner.pan.setValueAtTime(panVal, now)
      osc.type = 'sine'
      osc.frequency.setValueAtTime(panVal < 0 ? 440 : panVal > 0 ? 587.33 : 523.25, now)
      osc.frequency.exponentialRampToValueAtTime(panVal < 0 ? 554.37 : panVal > 0 ? 739.99 : 659.25, now + 0.35)
      gain.gain.setValueAtTime(0.001, now)
      gain.gain.linearRampToValueAtTime(0.22, now + 0.04)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55)

      osc.connect(gain)
      gain.connect(panner)
      panner.connect(audioCtx.destination)
      osc.start(now)
      osc.stop(now + 0.58)
    })
  })

  const stopWaveObs = observeHiDpiCanvas(waveCanvas, () => {
    if (!micStream) drawIdleWave()
  })
  drawIdleWave()

  return () => {
    stopWaveObs()
    stopMic()
    stopCam()
    void audioCtx?.close()
  }
}
