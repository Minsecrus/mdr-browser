import { createElement, Mic, Square, RotateCcw, type IconNode } from 'lucide'
import { modal, errorText, download } from './dialogs'
import { icon } from './view'
import { audioType, canPlayAudio, MAX_VOICE_BYTES, MAX_VOICE_MS, voiceFile } from './engine-media'
import type { RoomInfo, Message } from './model'
import './voice.css'

const glyph = (node: IconNode) => createElement(node, { width: 18, height: 18 }).outerHTML
const clock = (ms: number) =>
  Math.floor(ms / 60000) + ':' + String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')
let dismiss: (() => void) | undefined
export function closeVoice() {
  dismiss?.()
}

// A single playback/recording surface. Release the input even when the native
// window is hidden without unloading the renderer, or permission arrives late.
function surface(title: string, body: string) {
  closeVoice()
  const dialog = modal(title, body + '<div class="issue" role="alert" hidden></div>', 'mx-voice')
  const find = <T extends HTMLElement = HTMLElement>(sel: string) => dialog.querySelector<T>(sel)!
  const error = find('.issue')
  const player = find<HTMLAudioElement>('audio')
  const speed = find<HTMLButtonElement>('.v-speed')
  let src = ''
  let closed = false
  const active = () => !closed && dialog.open
  const reset = () => {
    player.pause()
    player.removeAttribute('src')
    player.load()
    if (src) URL.revokeObjectURL(src)
    src = ''
  }
  const preview = (blob: Blob) => {
    src = URL.createObjectURL(blob)
    player.src = src
    player.playbackRate = 1
    speed.textContent = '1×'
    find('.v-player').hidden = false
  }
  const issue = (message: string) => {
    error.hidden = !message
    error.textContent = message
  }
  player.disableRemotePlayback = true
  player.onerror = () => {
    if (active() && src) issue('无法播放这段音频，文件可能损坏或编码不受支持。')
  }
  speed.onclick = () => {
    player.playbackRate = player.playbackRate === 2 ? 1 : player.playbackRate + 0.5
    speed.textContent = player.playbackRate + '×'
  }
  const lifetime = {
    interrupt() {
      player.pause()
    },
    release() {},
  }
  const hidden = () => {
    if (document.hidden) lifetime.interrupt()
  }
  const close = () => {
    if (closed) return
    closed = true
    if (dismiss === close) dismiss = undefined
    lifetime.release()
    reset()
    document.removeEventListener('visibilitychange', hidden)
    window.removeEventListener('pagehide', close)
    dialog.close()
  }
  dismiss = close
  dialog.addEventListener('close', close, { once: true })
  document.addEventListener('visibilitychange', hidden)
  window.addEventListener('pagehide', close)
  return { find, player, close, active, reset, preview, issue, lifetime }
}

const controls =
  '<div class="v-player" hidden><audio controls controlslist="nodownload noremoteplayback" preload="metadata"></audio><button class="v-speed" title="播放速度" aria-label="播放速度">1×</button></div>'

// Check the container header before assigning a local blob URL to the player.
async function audioHeader(blob: Blob) {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  switch (blob.type) {
    case 'audio/webm':
      return header.startsWith('\x1a\x45\xdf\xa3')
    case 'audio/ogg':
      return header.startsWith('OggS')
    case 'audio/mp4':
      return header.slice(4, 8) === 'ftyp'
    case 'audio/mpeg':
      return header.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)
    case 'audio/flac':
      return header.startsWith('fLaC')
    case 'audio/x-wav':
    case 'audio/wav':
      return header.startsWith('RIFF') && header.endsWith('WAVE')
    default:
      return false
  }
}

export function playVoice(file: NonNullable<Message['file']>, load: () => Promise<Blob>) {
  const ui = surface(
    '播放语音',
    '<p dir="auto"></p>' +
      controls +
      '<button class="v-save" hidden>' +
      icon('Download', 18) +
      '保存音频</button>',
  )
  const label = ui.find('p')
  label.textContent = '正在读取音频…'
  void (async () => {
    if (!canPlayAudio(file)) throw Error('音频格式不支持或超过 8 MiB')
    const blob = await load()
    if (!ui.active()) return
    if (
      !blob.size ||
      blob.size > MAX_VOICE_BYTES ||
      blob.type !== audioType(file.type) ||
      !(await audioHeader(blob))
    ) {
      throw Error('音频内容与文件类型不符或超过 8 MiB')
    }
    if (!ui.active()) return
    label.textContent = file.name
    const save = ui.find<HTMLButtonElement>('.v-save')
    save.hidden = false
    // An incoming filename may have an executable extension.
    const ext =
      ({ 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' } as Record<string, string>)[
        blob.type
      ] || blob.type.slice(6)
    save.onclick = () => download(blob, 'Matrix 语音.' + ext)
    ui.preview(blob)
    if (!document.hidden) await ui.player.play().catch(() => {})
  })().catch((err) => {
    if (ui.active()) {
      label.textContent = file.name
      ui.issue(errorText(err))
    }
  })
}

function trace(stream: MediaStream, canvas: HTMLCanvasElement) {
  const context = new AudioContext()
  const meter = context.createAnalyser()
  meter.fftSize = 1024
  context.createMediaStreamSource(stream).connect(meter)
  const samples = new Float32Array(meter.fftSize)
  const peaks: number[] = []
  const ctx = canvas.getContext('2d')!
  const tick = window.setInterval(() => {
    meter.getFloatTimeDomainData(samples)
    let power = 0
    for (const sample of samples) power += sample * sample
    peaks.push(Math.min(1024, Math.round(Math.sqrt(power / samples.length) * 4096)))
    ctx.fillStyle = getComputedStyle(canvas).color
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (let i = 0; i < 48; i++) {
      const h = 5 + ((peaks.at(-1 - i) || 0) / 1024) * (canvas.height - 6)
      ctx.beginPath()
      ctx.roundRect(canvas.width - 9 - i * 12, (canvas.height - h) / 2, 6, h, 3)
      ctx.fill()
    }
  }, 55)
  return () => {
    window.clearInterval(tick)
    void context.close().catch(() => {})
    const step = Math.max(1, Math.ceil(peaks.length / 96))
    const waveform: number[] = []
    for (let i = 0; i < peaks.length; i += step) waveform.push(Math.max(...peaks.slice(i, i + step)))
    return waveform
  }
}

export function recordVoice(room: RoomInfo, send: (file: File) => Promise<void>) {
  const ui = surface(
    '语音消息',
    '<p dir="auto"></p><div class="v-panel"><div class="v-caption"><span role="status"></span><time>0:00</time></div>' +
      '<canvas width="576" height="96" aria-hidden="true"></canvas>' +
      controls +
      '</div>' +
      '<div class="v-actions"><button class="v-cancel">取消</button><button class="v-repeat" hidden>' +
      glyph(RotateCcw) +
      '重录</button><button class="primary" disabled>等待授权</button></div>',
  )
  ui.find('p').textContent = '发送到「' + room.name + '」' + (room.encrypted ? ' · 已加密' : ' · 未加密')
  const action = ui.find<HTMLButtonElement>('.primary')
  const cancel = ui.find<HTMLButtonElement>('.v-cancel')
  const repeat = ui.find<HTMLButtonElement>('.v-repeat')
  const status = ui.find('[role=status]')
  const time = ui.find('time')
  const canvas = ui.find<HTMLCanvasElement>('canvas')
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let sampling: (() => number[]) | undefined
  let timer = 0
  let requesting = false
  let stop: (() => void) | undefined
  const release = () => {
    requesting = false
    status.classList.remove('v-live')
    window.clearInterval(timer)
    const waveform = sampling?.() ?? []
    sampling = undefined
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
    stop = undefined
    return waveform
  }
  ui.lifetime.release = release
  ui.lifetime.interrupt = () => {
    ui.player.pause()
    if (stop) stop()
    else if (requesting) ui.close()
  }
  cancel.onclick = ui.close
  const fail = (message: string) => {
    release()
    recorder = undefined
    if (!ui.active()) return
    status.textContent = '未录制'
    ui.issue(message)
    canvas.hidden = true
    action.disabled = false
    action.innerHTML = glyph(Mic) + '重新录制'
    action.onclick = begin
  }
  const ready = (file: File) => {
    status.textContent = '试听后确认发送'
    canvas.hidden = true
    ui.preview(file)
    repeat.hidden = false
    action.disabled = false
    action.innerHTML = icon('Send', 17) + '发送语音'
    action.onclick = async () => {
      if (action.disabled || !ui.active()) return
      ui.player.pause()
      action.disabled = repeat.disabled = cancel.disabled = true
      ui.issue('')
      status.textContent = '正在发送…'
      try {
        await send(file)
        ui.close()
      } catch (err) {
        if (!ui.active()) return
        action.disabled = repeat.disabled = cancel.disabled = false
        status.textContent = '发送失败'
        ui.issue(errorText(err))
      }
    }
  }
  async function begin() {
    ui.reset()
    ui.issue('')
    ui.find('.v-player').hidden = true
    action.disabled = true
    repeat.hidden = true
    action.textContent = '等待授权'
    status.textContent = '等待麦克风权限'
    time.textContent = '0:00'
    canvas.hidden = false
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    const mime =
      typeof MediaRecorder !== 'undefined' &&
      ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t))
    if (!mime || !navigator.mediaDevices?.getUserMedia) return fail('当前环境不支持麦克风录音')
    try {
      // Stay on the trusted click stack for the native one-use permission prompt.
      requesting = true
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      requesting = false
      if (!ui.active() || document.hidden) {
        release()
        ui.close()
        return
      }
      const rec = (recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48000 }))
      const parts: Blob[] = []
      let bytes = 0,
        duration = 0
      let waveform: number[] = []
      rec.ondataavailable = ({ data }) => {
        if (rec !== recorder || !ui.active()) return
        bytes += data.size
        if (bytes > MAX_VOICE_BYTES) return fail('录音超过 8 MiB，请缩短时长')
        if (data.size) parts.push(data)
      }
      rec.onerror = () => {
        if (rec === recorder) fail('录音中断，请检查麦克风')
      }
      rec.onstop = () => {
        if (rec !== recorder || !ui.active()) return
        if (!duration) return fail('录音中断，请重新录制')
        if (duration < 300 || !bytes) return fail('录音太短，请至少录制一秒')
        recorder = undefined
        ready(voiceFile(new Blob(parts, { type: audioType(mime) }), duration, waveform))
      }
      sampling = trace(stream, canvas)
      rec.start(500)
      const start = performance.now()
      status.textContent = '正在录音 · 最长 5 分钟'
      status.classList.add('v-live')
      stop = () => {
        if (!stop || rec !== recorder) return
        duration = Math.min(MAX_VOICE_MS, performance.now() - start)
        waveform = release()
        time.textContent = clock(Math.max(1, Math.round(duration / 1000)) * 1000)
        status.textContent = '准备试听…'
        action.disabled = true
      }
      action.disabled = false
      action.innerHTML = glyph(Square) + '停止录音'
      action.onclick = stop
      timer = window.setInterval(() => {
        const elapsed = performance.now() - start
        time.textContent = clock(elapsed)
        if (elapsed >= MAX_VOICE_MS) stop?.()
      }, 100)
    } catch (err) {
      fail(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? '没有获得麦克风权限，可重新授权后再试。'
          : '无法开始录音，请检查麦克风是否可用。',
      )
    }
  }
  repeat.onclick = begin
  void begin()
}
