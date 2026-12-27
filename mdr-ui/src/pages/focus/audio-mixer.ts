/**
 * 100% Procedural Multi-Track WebAudio Ambient Mixer (zero audio files).
 * Tracks: White, Pink, Brown, Rain, Wind, Cafe Hum, 40Hz Binaural.
 */

export type NoiseTrackId = 'white' | 'pink' | 'brown' | 'rain' | 'wind' | 'cafe' | 'binaural40'

export interface TrackMeta {
  id: NoiseTrackId
  zh: string
  en: string
}

export const NOISE_TRACKS: TrackMeta[] = [
  { id: 'white', zh: '白噪音', en: 'White' },
  { id: 'pink', zh: '粉红噪音', en: 'Pink' },
  { id: 'brown', zh: '布朗噪音', en: 'Brown' },
  { id: 'rain', zh: '细雨', en: 'Rain' },
  { id: 'wind', zh: '微风', en: 'Wind' },
  { id: 'cafe', zh: '咖啡馆低语', en: 'Cafe Hum' },
  { id: 'binaural40', zh: '40Hz 双耳节拍', en: '40Hz Binaural' },
]

function makeNoiseBuffer(ctx: AudioContext, kind: 'white' | 'pink' | 'brown', seconds = 4): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds)
  const buf = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch)
    if (kind === 'white') {
      for (let i = 0; i < len; i++) out[i] = (Math.random() * 2 - 1) * 0.35
    } else if (kind === 'pink') {
      // Paul Kellet pink noise filter
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1
        b0 = 0.99886 * b0 + w * 0.0555179
        b1 = 0.99332 * b1 + w * 0.0750759
        b2 = 0.96900 * b2 + w * 0.1538520
        b3 = 0.86650 * b3 + w * 0.3104856
        b4 = 0.55000 * b4 + w * 0.5329522
        b5 = -0.7616 * b5 - w * 0.0168980
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.06
        b6 = w * 0.115926
      }
    } else {
      let last = 0
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1
        last = (last + 0.02 * w) / 1.02
        out[i] = last * 1.4
      }
    }
    // Cross-fade loop seam (last 2048 samples) so loops are seamless
    const fade = Math.min(2048, len >> 3)
    for (let i = 0; i < fade; i++) {
      const t = i / fade
      out[len - fade + i] = out[len - fade + i] * (1 - t) + out[i] * t
    }
  }
  return buf
}

export class AmbientMixer {
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private trackGains = new Map<NoiseTrackId, GainNode>()
  private levels = new Map<NoiseTrackId, number>()
  private muted = false

  constructor() {
    for (const t of NOISE_TRACKS) this.levels.set(t.id, 0)
  }

  private ensureInit() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume()
      return
    }
    const ctx = new AudioContext()
    this.ctx = ctx
    const master = ctx.createGain()
    master.gain.value = this.muted ? 0 : 0.8
    master.connect(ctx.destination)
    this.masterGain = master

    const whiteBuf = makeNoiseBuffer(ctx, 'white', 4)
    const pinkBuf = makeNoiseBuffer(ctx, 'pink', 5)
    const brownBuf = makeNoiseBuffer(ctx, 'brown', 6)

    const loopBuf = (buf: AudioBuffer): AudioBufferSourceNode => {
      const s = ctx.createBufferSource()
      s.buffer = buf
      s.loop = true
      s.start()
      return s
    }

    // 1. White
    {
      const g = ctx.createGain()
      g.gain.value = 0
      loopBuf(whiteBuf).connect(g)
      g.connect(master)
      this.trackGains.set('white', g)
    }

    // 2. Pink
    {
      const g = ctx.createGain()
      g.gain.value = 0
      loopBuf(pinkBuf).connect(g)
      g.connect(master)
      this.trackGains.set('pink', g)
    }

    // 3. Brown
    {
      const g = ctx.createGain()
      g.gain.value = 0
      loopBuf(brownBuf).connect(g)
      g.connect(master)
      this.trackGains.set('brown', g)
    }

    // 4. Rain (layered bandpass shower + crisp droplet shimmer)
    {
      const g = ctx.createGain()
      g.gain.value = 0

      const shower = loopBuf(pinkBuf)
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.value = 1350
      bp.Q.value = 0.65
      shower.connect(bp)
      bp.connect(g)

      const hiss = loopBuf(whiteBuf)
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 3200
      const hissGain = ctx.createGain()
      hissGain.gain.value = 0.25
      hiss.connect(hp)
      hp.connect(hissGain)
      hissGain.connect(g)

      g.connect(master)
      this.trackGains.set('rain', g)
    }

    // 5. Wind (LFO-modulated resonant lowpass on pink noise)
    {
      const g = ctx.createGain()
      g.gain.value = 0
      const src = loopBuf(pinkBuf)
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 420
      lp.Q.value = 3.2

      const lfo = ctx.createOscillator()
      lfo.type = 'sine'
      lfo.frequency.value = 0.11
      const lfoDepth = ctx.createGain()
      lfoDepth.gain.value = 260
      lfo.connect(lfoDepth)
      lfoDepth.connect(lp.frequency)
      lfo.start()

      src.connect(lp)
      lp.connect(g)
      g.connect(master)
      this.trackGains.set('wind', g)
    }

    // 6. Cafe Hum (warm low room rumble + modulated mid-band speech formant murmur)
    {
      const g = ctx.createGain()
      g.gain.value = 0

      const room = loopBuf(brownBuf)
      const rLp = ctx.createBiquadFilter()
      rLp.type = 'lowpass'
      rLp.frequency.value = 240
      const rGain = ctx.createGain()
      rGain.gain.value = 0.65
      room.connect(rLp)
      rLp.connect(rGain)
      rGain.connect(g)

      for (const [freq, rate] of [
        [340, 0.23],
        [680, 0.37],
      ]) {
        const murm = loopBuf(pinkBuf)
        const bp = ctx.createBiquadFilter()
        bp.type = 'bandpass'
        bp.frequency.value = freq
        bp.Q.value = 2.4
        const mGain = ctx.createGain()
        mGain.gain.value = 0.25

        const lfo = ctx.createOscillator()
        lfo.frequency.value = rate
        const lfoG = ctx.createGain()
        lfoG.gain.value = 0.12
        lfo.connect(lfoG)
        lfoG.connect(mGain.gain)
        lfo.start()

        murm.connect(bp)
        bp.connect(mGain)
        mGain.connect(g)
      }

      g.connect(master)
      this.trackGains.set('cafe', g)
    }

    // 7. 40Hz Binaural Beats (200 Hz L / 240 Hz R pure stereo sine waves)
    {
      const g = ctx.createGain()
      g.gain.value = 0
      const merger = ctx.createChannelMerger(2)
      const oscL = ctx.createOscillator()
      const oscR = ctx.createOscillator()
      oscL.type = 'sine'
      oscR.type = 'sine'
      oscL.frequency.value = 200
      oscR.frequency.value = 240
      const preL = ctx.createGain()
      const preR = ctx.createGain()
      preL.gain.value = 0.18
      preR.gain.value = 0.18
      oscL.connect(preL)
      oscR.connect(preR)
      preL.connect(merger, 0, 0)
      preR.connect(merger, 0, 1)
      merger.connect(g)
      oscL.start()
      oscR.start()

      g.connect(master)
      this.trackGains.set('binaural40', g)
    }

    // Apply any preloaded track volumes saved from a prior session.
    for (const [id, val] of this.levels.entries()) {
      const node = this.trackGains.get(id)
      if (node && val > 0) {
        node.gain.value = val * val
      }
    }
  }

  preloadTrack(id: NoiseTrackId, value01: number) {
    this.levels.set(id, Math.max(0, Math.min(1, value01)))
  }

  activatePreloaded() {
    const hasAudio = Array.from(this.levels.values()).some((v) => v > 0)
    if (!hasAudio) return
    this.ensureInit()
    if (!this.ctx) return
    for (const [id, val] of this.levels.entries()) {
      const node = this.trackGains.get(id)
      if (node) {
        node.gain.setTargetAtTime(val * val, this.ctx.currentTime, 0.04)
      }
    }
  }

  setTrack(id: NoiseTrackId, value01: number) {
    this.levels.set(id, value01)
    if (value01 > 0 || this.ctx) {
      this.ensureInit()
      const node = this.trackGains.get(id)
      if (node && this.ctx) {
        node.gain.setTargetAtTime(value01 * value01, this.ctx.currentTime, 0.04)
      }
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.8, this.ctx.currentTime, 0.04)
    }
  }

  isMuted(): boolean {
    return this.muted
  }

  playChime() {
    try {
      this.ensureInit()
      const ctx = this.ctx!
      const now = ctx.currentTime
      for (const [idx, freq] of [523.25, 659.25, 783.99].entries()) {
        const osc = ctx.createOscillator()
        const g = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.value = freq
        g.gain.setValueAtTime(0.0001, now + idx * 0.14)
        g.gain.linearRampToValueAtTime(0.14, now + idx * 0.14 + 0.03)
        g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.7)
        osc.connect(g)
        g.connect(ctx.destination)
        osc.start(now + idx * 0.14)
        osc.stop(now + idx * 0.14 + 0.75)
      }
    } catch {
      // Ignore audio errors
    }
  }
}
