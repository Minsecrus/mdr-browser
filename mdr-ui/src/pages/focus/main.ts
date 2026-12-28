import './style.css'
import { bootMdrPage, createTopbar, getLocale, iconSvg, mdrBridge, showToast } from '@shared/index'
import { AmbientMixer, NOISE_TRACKS, type NoiseTrackId } from './audio-mixer'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

const ICON_VOL = iconSvg('volume', 18)
const ICON_MUTE = iconSvg('volumeOff', 18)
const ICON_RESET = iconSvg('restart', 18)
const ICON_SKIP = iconSvg('skipNext', 18)

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

async function main() {
  await bootMdrPage('focus')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'

  const mixer = new AmbientMixer()

  app.appendChild(
    createTopbar({
      pageId: 'focus',
      rightHtml: `<button class="mdr-icon-btn" id="top-mute" title="${L('全部静音', 'Mute all')}" aria-label="${L('全部静音', 'Mute all')}">${ICON_VOL}</button>`,
    }),
  )

  const mainEl = document.createElement('main')
  mainEl.className = 'mdr-container'
  mainEl.innerHTML = `
    <div id="eye-banner-slot" style="margin-bottom:14px"></div>
    <div class="focus-grid">
      <div class="focus-col">
        <section class="focus-panel pomo-card">
          <div class="mdr-segmented" id="pomo-presets">
            <button class="active" data-f="25" data-b="5">25 / 5</button>
            <button data-f="50" data-b="10">50 / 10</button>
            <button data-custom="1">${L('自定义', 'Custom')}</button>
          </div>
          <div class="mdr-row" id="pomo-custom-row" style="display:none">
            <input class="mdr-input mdr-num" id="pomo-cf" type="number" min="1" max="180" value="30" style="width:68px" />
            <span class="mdr-muted">/</span>
            <input class="mdr-input mdr-num" id="pomo-cb" type="number" min="1" max="60" value="5" style="width:68px" />
            <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="pomo-apply">${L('应用', 'Set')}</button>
          </div>

          <div class="pomo-ring-wrap">
            <svg class="pomo-svg" width="220" height="220" viewBox="0 0 220 220">
              <circle class="pomo-track" cx="110" cy="110" r="96"></circle>
              <circle class="pomo-prog" id="pomo-ring" cx="110" cy="110" r="96"></circle>
            </svg>
            <div class="pomo-center">
              <div class="pomo-time mdr-num" id="pomo-time">25:00</div>
              <div class="pomo-phase" id="pomo-phase">${L('专注', 'Focus')}</div>
            </div>
          </div>

          <div class="mdr-row">
            <button class="mdr-btn mdr-btn-filled" id="pomo-toggle">${L('开始', 'Start')}</button>
            <button class="mdr-icon-btn" id="pomo-reset" title="${L('重置', 'Reset')}" aria-label="${L('重置', 'Reset')}">${ICON_RESET}</button>
            <button class="mdr-icon-btn" id="pomo-skip" title="${L('切换阶段', 'Switch phase')}" aria-label="${L('切换阶段', 'Switch phase')}">${ICON_SKIP}</button>
          </div>
        </section>

        <section class="focus-panel" style="display:flex;flex-direction:column;gap:12px">
          <div class="mdr-between">
            <span style="font-weight:600;font-size:14px">${L('呼吸', 'Breathing')}</span>
            <div class="mdr-segmented" id="breath-mode">
              <button class="active" data-bm="box">4-4-4-4</button>
              <button data-bm="478">4-7-8</button>
            </div>
          </div>

          <div class="breath-wrap">
            <div class="breath-orb" id="breath-orb">${L('呼吸引导', 'Breathe')}</div>
          </div>

          <div class="mdr-between">
            <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="breath-toggle">${L('开始呼吸', 'Start')}</button>
            <label class="mdr-row" style="gap:8px;font-size:12.5px">
              <span class="mdr-num" id="eye-lbl">20-20-20</span>
              <input class="mdr-switch" type="checkbox" id="eye-toggle" />
            </label>
          </div>
        </section>
      </div>

      <section class="focus-panel" style="display:flex;flex-direction:column;gap:12px">
        <div class="mdr-between">
          <span style="font-weight:600;font-size:14px">${L('环境音', 'Ambient')}</span>
          <div class="mdr-row">
            <button class="mdr-chip" data-mix="rainy">${L('雨夜', 'Rainy')}</button>
            <button class="mdr-chip" data-mix="deep">${L('深度专注', 'Deep')}</button>
            <button class="mdr-chip" data-mix="cafe">${L('咖啡馆', 'Cafe')}</button>
            <button class="mdr-icon-btn" id="mix-clear" title="${L('归零', 'Reset mixer')}" aria-label="${L('归零', 'Reset mixer')}">${ICON_RESET}</button>
          </div>
        </div>
        <div class="mixer-list" id="mixer-list"></div>
      </section>
    </div>
  `
  app.appendChild(mainEl)

  // ── Persisted Focus Preferences ──────────────────────────────────────────
  const POMO_KEY = 'mdr_focus_pomo'
  const MIX_KEY = 'mdr_focus_mix'
  const MUTE_KEY = 'mdr_focus_muted'
  const BREATH_KEY = 'mdr_focus_breath'
  const EYE_KEY = 'mdr_focus_eye'

  interface SavedPomo {
    preset: '25' | '50' | 'custom'
    focusMin: number
    breakMin: number
    customFocus: number
    customBreak: number
  }
  let savedPomo: SavedPomo = { preset: '25', focusMin: 25, breakMin: 5, customFocus: 30, customBreak: 5 }
  try {
    const raw = localStorage.getItem(POMO_KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<SavedPomo>
      const f = Math.max(1, Math.min(180, Math.round(Number(p.focusMin) || 25)))
      const b = Math.max(1, Math.min(60, Math.round(Number(p.breakMin) || 5)))
      const cf = Math.max(1, Math.min(180, Math.round(Number(p.customFocus) || f)))
      const cb = Math.max(1, Math.min(60, Math.round(Number(p.customBreak) || b)))
      const pr = p.preset === '50' || p.preset === 'custom' ? p.preset : '25'
      savedPomo = { preset: pr, focusMin: f, breakMin: b, customFocus: cf, customBreak: cb }
    }
  } catch {
    // ignore
  }
  const savePomo = () => {
    try {
      localStorage.setItem(POMO_KEY, JSON.stringify(savedPomo))
    } catch {
      // ignore
    }
  }

  // ── Pomodoro Logic + Topbar Broadcast ────────────────────────────────────
  let focusMin = savedPomo.focusMin
  let breakMin = savedPomo.breakMin
  let phase: 'focus' | 'break' = 'focus'
  let totalSec = focusMin * 60
  let remainSec = totalSec
  let running = false
  let endsAt = 0
  let ticker: Worker | undefined

  // Page timers slow down to once a minute in the background. A worker keeps
  // the beat, and the clock decides how much time is left.
  const startTicker = () => {
    const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1000)']))
    ticker = new Worker(url)
    URL.revokeObjectURL(url)
    return ticker
  }

  const ringEl = document.getElementById('pomo-ring') as unknown as SVGCircleElement
  const timeEl = document.getElementById('pomo-time')!
  const phaseEl = document.getElementById('pomo-phase')!
  const toggleBtn = document.getElementById('pomo-toggle')!
  const customRow = document.getElementById('pomo-custom-row')!
  const cfInput = document.getElementById('pomo-cf') as HTMLInputElement
  const cbInput = document.getElementById('pomo-cb') as HTMLInputElement
  cfInput.value = String(savedPomo.customFocus)
  cbInput.value = String(savedPomo.customBreak)
  document.querySelectorAll<HTMLButtonElement>('#pomo-presets button').forEach((btn) => {
    const match =
      (savedPomo.preset === 'custom' && Boolean(btn.dataset.custom)) ||
      (savedPomo.preset !== 'custom' && btn.dataset.f === savedPomo.preset)
    btn.classList.toggle('active', match)
  })
  customRow.style.display = savedPomo.preset === 'custom' ? 'flex' : 'none'
  const circum = 2 * Math.PI * 96
  ringEl.style.strokeDasharray = `${circum}`

  const broadcastTimer = () => {
    void mdrBridge.raw('browser.setFocusTimer', {
      running,
      phase,
      remainingSec: remainSec,
      totalSec,
      label: fmtClock(remainSec),
    })
  }

  const renderPomo = () => {
    timeEl.textContent = fmtClock(remainSec)
    phaseEl.textContent = phase === 'focus' ? L('专注中', 'Focus') : L('休息', 'Break')
    toggleBtn.textContent = running ? L('暂停', 'Pause') : L('开始', 'Start')
    const frac = totalSec > 0 ? remainSec / totalSec : 0
    ringEl.style.strokeDashoffset = `${circum * (1 - frac)}`
    ringEl.classList.toggle('break', phase === 'break')
    document.title = running ? `${fmtClock(remainSec)} · ${phase === 'focus' ? 'Focus' : 'Break'}` : `${L('专注', 'Focus')} · mdr`
  }

  const stopPomo = () => {
    running = false
    ticker?.terminate()
    ticker = undefined
    renderPomo()
    broadcastTimer()
  }

  const startPomo = () => {
    if (running) return
    running = true
    if (!mixer.isMuted()) mixer.activatePreloaded()
    renderPomo()
    broadcastTimer()
    endsAt = Date.now() + remainSec * 1000
    startTicker().onmessage = () => {
      remainSec = Math.round((endsAt - Date.now()) / 1000)
      if (remainSec <= 0) {
        mixer.playChime()
        phase = phase === 'focus' ? 'break' : 'focus'
        totalSec = (phase === 'focus' ? focusMin : breakMin) * 60
        remainSec = totalSec
        endsAt = Date.now() + remainSec * 1000
        showToast(phase === 'break' ? L('专注完成，开始休息', 'Focus complete · Break time') : L('休息结束，开始专注', 'Break over · Back to focus'))
      }
      renderPomo()
      broadcastTimer()
    }
  }

  toggleBtn.addEventListener('click', () => (running ? stopPomo() : startPomo()))
  document.getElementById('pomo-reset')?.addEventListener('click', () => {
    stopPomo()
    totalSec = (phase === 'focus' ? focusMin : breakMin) * 60
    remainSec = totalSec
    renderPomo()
    broadcastTimer()
  })
  document.getElementById('pomo-skip')?.addEventListener('click', () => {
    stopPomo()
    phase = phase === 'focus' ? 'break' : 'focus'
    totalSec = (phase === 'focus' ? focusMin : breakMin) * 60
    remainSec = totalSec
    renderPomo()
    broadcastTimer()
  })

  document.querySelectorAll<HTMLButtonElement>('#pomo-presets button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#pomo-presets button').forEach((x) => x.classList.remove('active'))
      btn.classList.add('active')
      if (btn.dataset.custom) {
        customRow.style.display = 'flex'
        savedPomo.preset = 'custom'
        savePomo()
      } else {
        customRow.style.display = 'none'
        focusMin = Number(btn.dataset.f)
        breakMin = Number(btn.dataset.b)
        savedPomo.preset = btn.dataset.f === '50' ? '50' : '25'
        savedPomo.focusMin = focusMin
        savedPomo.breakMin = breakMin
        savePomo()
        stopPomo()
        phase = 'focus'
        totalSec = focusMin * 60
        remainSec = totalSec
        renderPomo()
        broadcastTimer()
      }
    })
  })
  document.getElementById('pomo-apply')?.addEventListener('click', () => {
    const cfEl = document.getElementById('pomo-cf') as HTMLInputElement
    const cbEl = document.getElementById('pomo-cb') as HTMLInputElement
    const rawF = cfEl.value.trim() === '' ? NaN : Number(cfEl.value)
    const rawB = cbEl.value.trim() === '' ? NaN : Number(cbEl.value)
    const f = Math.max(1, Math.min(180, Number.isFinite(rawF) ? Math.round(rawF) : 25))
    const b = Math.max(1, Math.min(60, Number.isFinite(rawB) ? Math.round(rawB) : 5))
    cfEl.value = String(f)
    cbEl.value = String(b)
    focusMin = f
    breakMin = b
    savedPomo = { preset: 'custom', focusMin: f, breakMin: b, customFocus: f, customBreak: b }
    savePomo()
    stopPomo()
    phase = 'focus'
    totalSec = focusMin * 60
    remainSec = totalSec
    renderPomo()
    broadcastTimer()
  })

  // ── Procedural WebAudio Mixer UI ─────────────────────────────────────────
  const mixerList = document.getElementById('mixer-list')!
  const sliders = new Map<NoiseTrackId, { input: HTMLInputElement; pct: HTMLElement }>()

  let savedMix: Partial<Record<NoiseTrackId, number>> = {}
  try {
    const rawMix = localStorage.getItem(MIX_KEY)
    if (rawMix) savedMix = JSON.parse(rawMix) as Partial<Record<NoiseTrackId, number>>
  } catch {
    // ignore
  }
  const persistMix = () => {
    const out: Record<string, number> = {}
    for (const t of NOISE_TRACKS) {
      const ui = sliders.get(t.id)
      const v = ui ? Number(ui.input.value) : 0
      if (v > 0) out[t.id] = v
    }
    try {
      localStorage.setItem(MIX_KEY, JSON.stringify(out))
    } catch {
      // ignore
    }
  }

  mixerList.innerHTML = NOISE_TRACKS.map(
    (t) => {
      const initV = Math.max(0, Math.min(100, Math.round(Number(savedMix[t.id]) || 0)))
      return `
    <div class="mixer-row">
      <span class="mixer-name">${isZh() ? t.zh : t.en}</span>
      <input class="mixer-slider" type="range" min="0" max="100" value="${initV}" data-track="${t.id}" />
      <span class="mixer-pct mdr-num" data-pct="${t.id}">${initV}%</span>
    </div>`
    },
  ).join('')

  for (const t of NOISE_TRACKS) {
    const input = mixerList.querySelector<HTMLInputElement>(`[data-track="${t.id}"]`)!
    const pct = mixerList.querySelector<HTMLElement>(`[data-pct="${t.id}"]`)!
    sliders.set(t.id, { input, pct })
    const initV = Number(input.value)
    if (initV > 0) mixer.preloadTrack(t.id, initV / 100)
    input.addEventListener('input', () => {
      const v = Number(input.value)
      pct.textContent = `${v}%`
      mixer.setTrack(t.id, v / 100)
      persistMix()
    })
  }

  const applyMixPreset = (vals: Partial<Record<NoiseTrackId, number>>) => {
    for (const t of NOISE_TRACKS) {
      const v = vals[t.id] ?? 0
      const ui = sliders.get(t.id)!
      ui.input.value = String(v)
      ui.pct.textContent = `${v}%`
      mixer.setTrack(t.id, v / 100)
    }
    persistMix()
  }

  document.querySelectorAll<HTMLButtonElement>('[data-mix]').forEach((b) => {
    b.addEventListener('click', () => {
      const p = b.dataset.mix
      if (p === 'rainy') applyMixPreset({ rain: 58, brown: 26, wind: 20 })
      else if (p === 'deep') applyMixPreset({ brown: 45, pink: 22, binaural40: 35 })
      else if (p === 'cafe') applyMixPreset({ cafe: 55, rain: 20 })
    })
  })
  document.getElementById('mix-clear')?.addEventListener('click', () => applyMixPreset({}))

  const muteBtn = document.getElementById('top-mute')!
  const syncMuteUi = (muted: boolean) => {
    muteBtn.classList.toggle('active', muted)
    muteBtn.innerHTML = muted ? ICON_MUTE : ICON_VOL
    muteBtn.title = muted ? L('取消静音', 'Unmute') : L('全部静音', 'Mute all')
  }
  try {
    if (localStorage.getItem(MUTE_KEY) === '1') {
      mixer.setMuted(true)
      syncMuteUi(true)
    }
  } catch {
    // ignore
  }
  muteBtn.addEventListener('click', () => {
    const next = !mixer.isMuted()
    mixer.setMuted(next)
    if (!next) mixer.activatePreloaded()
    syncMuteUi(next)
    try {
      localStorage.setItem(MUTE_KEY, next ? '1' : '0')
    } catch {
      // ignore
    }
  })

  // ── Breathing Guide (4-4-4-4 Box / 4-7-8) ────────────────────────────────
  type BreathMode = 'box' | '478'
  let breathMode: BreathMode = 'box'
  try {
    if (localStorage.getItem(BREATH_KEY) === '478') breathMode = '478'
  } catch {
    // ignore
  }
  document.querySelectorAll<HTMLButtonElement>('#breath-mode button').forEach((x) => {
    x.classList.toggle('active', x.dataset.bm === breathMode)
  })
  let breathActive = false
  let breathRaf = 0
  let breathStart = 0
  const orbEl = document.getElementById('breath-orb')!
  const breathBtn = document.getElementById('breath-toggle')!

  const getSteps = (m: BreathMode) =>
    m === 'box'
      ? [
          { lbl: L('吸气', 'Inhale'), sec: 4, from: 0.75, to: 1.85 },
          { lbl: L('屏息', 'Hold'), sec: 4, from: 1.85, to: 1.85 },
          { lbl: L('呼气', 'Exhale'), sec: 4, from: 1.85, to: 0.75 },
          { lbl: L('屏息', 'Hold'), sec: 4, from: 0.75, to: 0.75 },
        ]
      : [
          { lbl: L('吸气', 'Inhale'), sec: 4, from: 0.75, to: 1.85 },
          { lbl: L('屏息', 'Hold'), sec: 7, from: 1.85, to: 1.85 },
          { lbl: L('呼气', 'Exhale'), sec: 8, from: 1.85, to: 0.75 },
        ]

  const tickBreath = (now: number) => {
    if (!breathActive) return
    const steps = getSteps(breathMode)
    const cycleSec = steps.reduce((a, b) => a + b.sec, 0)
    let t = ((now - breathStart) / 1000) % cycleSec
    for (const s of steps) {
      if (t <= s.sec) {
        const p = t / s.sec
        const scale = s.from + (s.to - s.from) * p
        orbEl.style.transform = `scale(${scale.toFixed(3)})`
        orbEl.textContent = `${s.lbl} ${Math.ceil(s.sec - t)}`
        break
      }
      t -= s.sec
    }
    breathRaf = requestAnimationFrame(tickBreath)
  }

  breathBtn.addEventListener('click', () => {
    breathActive = !breathActive
    if (breathActive) {
      breathStart = performance.now()
      breathBtn.textContent = L('停止', 'Stop')
      breathRaf = requestAnimationFrame(tickBreath)
    } else {
      cancelAnimationFrame(breathRaf)
      orbEl.style.transform = 'scale(1)'
      orbEl.textContent = L('呼吸引导', 'Breathe')
      breathBtn.textContent = L('开始呼吸', 'Start')
    }
  })

  document.querySelectorAll<HTMLButtonElement>('#breath-mode button').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#breath-mode button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      breathMode = b.dataset.bm as BreathMode
      try {
        localStorage.setItem(BREATH_KEY, breathMode)
      } catch {
        // ignore
      }
      breathStart = performance.now()
    })
  })

  // ── 20-20-20 Eye Rest Reminder ───────────────────────────────────────────
  const eyeToggle = document.getElementById('eye-toggle') as HTMLInputElement
  const eyeLbl = document.getElementById('eye-lbl')!
  const eyeSlot = document.getElementById('eye-banner-slot')!
  let eyeTick = 0
  let eyeRemain = 20 * 60
  let resting = false

  const clearEye = () => {
    window.clearInterval(eyeTick)
    eyeTick = 0
    resting = false
    eyeSlot.innerHTML = ''
    eyeLbl.textContent = '20-20-20'
  }

  const startEyeReminder = () => {
    clearEye()
    eyeRemain = 20 * 60
    resting = false
    eyeLbl.textContent = fmtClock(eyeRemain)
    eyeTick = window.setInterval(() => {
      eyeRemain--
      if (!resting) {
        eyeLbl.textContent = fmtClock(eyeRemain)
        if (eyeRemain <= 0) {
          resting = true
          eyeRemain = 20
          mixer.playChime()
        }
      } else {
        eyeSlot.innerHTML = `<div class="eye-banner">
          <span>${L('20-20-20 护眼休息：眺望 6 米外远处', '20-20-20 Eye Rest: Look 20ft away')}</span>
          <span class="mdr-num">${eyeRemain}s</span>
        </div>`
        if (eyeRemain <= 0) {
          resting = false
          eyeRemain = 20 * 60
          eyeSlot.innerHTML = ''
          mixer.playChime()
        }
      }
    }, 1000)
  }

  eyeToggle.addEventListener('change', () => {
    try {
      localStorage.setItem(EYE_KEY, eyeToggle.checked ? '1' : '0')
    } catch {
      // ignore
    }
    if (!eyeToggle.checked) {
      clearEye()
      return
    }
    startEyeReminder()
  })

  try {
    if (localStorage.getItem(EYE_KEY) === '1') {
      eyeToggle.checked = true
      startEyeReminder()
    }
  } catch {
    // ignore
  }

  renderPomo()
}

void main()
