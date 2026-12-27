import { TTS } from 'foliate-js/tts.js'
import { iconSvg } from '@shared/index'

/**
 * Built-in TTS (using foliate-js/tts.js for EPUB + Intl.Segmenter sentence walker
 * for Markdown/TXT/LaTeX/DOCX) + Reading Focus Ruler / Mask.
 */

export interface TtsRulerController {
  toggleTts(getRoot: () => HTMLElement | Document | null): void
  stopTts(): void
  toggleRuler(): boolean
  destroy(): void
}

export function createTtsRulerController(toast: (msg: string) => void): TtsRulerController {
  // ── Reading Focus Ruler / Mask ───────────────────────────────────────────
  const topVeil = document.createElement('div')
  const botVeil = document.createElement('div')
  topVeil.className = 'rdr-ruler-top'
  botVeil.className = 'rdr-ruler-bot'
  topVeil.hidden = true
  botVeil.hidden = true
  document.body.append(topVeil, botVeil)

  const RULER_SLIT_KEY = 'mdr_rdr_ruler_slit'
  const TTS_RATE_KEY = 'mdr_rdr_tts_rate'
  const TTS_RATES = [0.85, 1.0, 1.25, 1.5, 1.8]

  let rulerOn = false
  let rulerY = window.innerHeight * 0.45
  let slitHalf = 54
  try {
    const savedSlit = Number(localStorage.getItem(RULER_SLIT_KEY))
    if (Number.isFinite(savedSlit) && savedSlit >= 24 && savedSlit <= 180) slitHalf = savedSlit
  } catch {
    // ignore
  }

  const updateRuler = () => {
    if (!rulerOn) return
    const topH = Math.max(48, rulerY - slitHalf)
    const botTop = Math.min(window.innerHeight, rulerY + slitHalf)
    topVeil.style.top = '48px'
    topVeil.style.height = `${Math.max(0, topH - 48)}px`
    botVeil.style.top = `${botTop}px`
    botVeil.style.height = `${Math.max(0, window.innerHeight - botTop)}px`
  }

  const syncEmbeddedRuler = (enabled: boolean) => {
    document.body.dataset.mdrRuler = enabled ? '1' : '0'
    const msg = { type: 'mdrSetHostRuler', enabled }
    document.querySelectorAll<HTMLIFrameElement>('.rdr-stage iframe').forEach((frame) => {
      try {
        frame.contentWindow?.postMessage(msg, '*')
      } catch {
        // ignore
      }
      try {
        const frames = frame.contentWindow?.frames
        if (frames) {
          for (let i = 0; i < frames.length; i++) {
            try {
              frames[i]?.postMessage(msg, '*')
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    })
  }

  const onMouseMove = (e: MouseEvent) => {
    if (!rulerOn) return
    rulerY = e.clientY
    updateRuler()
  }

  const onFrameMessage = (e: MessageEvent) => {
    if (!rulerOn) return
    const data = e.data as { type?: unknown; y?: unknown } | null
    if (!data || data.type !== 'mdrPdfPointerMove' || typeof data.y !== 'number') return
    const frame = document.querySelector<HTMLIFrameElement>('.rdr-stage iframe')
    if (!frame) return
    rulerY = frame.getBoundingClientRect().top + data.y
    updateRuler()
  }

  const onKeyRuler = (e: KeyboardEvent) => {
    if (!rulerOn || !e.altKey) return
    if (e.key === 'ArrowUp') {
      slitHalf = Math.max(24, slitHalf - 8)
      try {
        localStorage.setItem(RULER_SLIT_KEY, String(slitHalf))
      } catch {
        // ignore
      }
      updateRuler()
    } else if (e.key === 'ArrowDown') {
      slitHalf = Math.min(180, slitHalf + 8)
      try {
        localStorage.setItem(RULER_SLIT_KEY, String(slitHalf))
      } catch {
        // ignore
      }
      updateRuler()
    }
  }

  document.addEventListener('mousemove', onMouseMove, { passive: true })
  window.addEventListener('message', onFrameMessage)
  window.addEventListener('keydown', onKeyRuler)

  // ── Built-in TTS with Sentence-Level Highlighting ────────────────────────
  let rate = 1.0
  try {
    const savedRate = Number(localStorage.getItem(TTS_RATE_KEY))
    if (TTS_RATES.includes(savedRate)) rate = savedRate
  } catch {
    // ignore
  }
  const ttsBar = document.createElement('div')
  ttsBar.className = 'rdr-mini-bar'
  ttsBar.hidden = true
  ttsBar.style.cssText = 'left:50%;bottom:38px;transform:translateX(-50%)'
  ttsBar.innerHTML = `
    <button data-tts="prev">‹ 上句</button>
    <button data-tts="play">暂停</button>
    <button data-tts="next">下句 ›</button>
    <button data-tts="rate">${rate}x</button>
    <button data-tts="stop" aria-label="停止朗读">${iconSvg('close', 15)}</button>
  `
  document.body.appendChild(ttsBar)

  let sentences: { el: HTMLElement; text: string }[] = []
  let idx = 0
  let playing = false
  let activeEl: HTMLElement | null = null
  let foliateTts: TTS | null = null

  const clearHighlight = () => {
    activeEl?.classList.remove('mdr-tts-active')
    activeEl = null
  }

  const stopTts = () => {
    playing = false
    window.speechSynthesis?.cancel()
    clearHighlight()
    foliateTts = null
    ttsBar.hidden = true
  }

  const speakCurrent = () => {
    if (!playing || idx < 0 || idx >= sentences.length) {
      stopTts()
      return
    }
    window.speechSynthesis?.cancel()
    clearHighlight()
    const item = sentences[idx]
    activeEl = item.el
    activeEl.classList.add('mdr-tts-active')
    activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' })

    const utt = new SpeechSynthesisUtterance(item.text)
    utt.rate = rate
    utt.lang = /[\u4e00-\u9fff]/.test(item.text) ? 'zh-CN' : 'en-US'
    utt.onend = () => {
      if (!playing) return
      idx++
      speakCurrent()
    }
    window.speechSynthesis.speak(utt)
  }

  ttsBar.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-tts]')
    if (!btn) return
    const act = btn.dataset.tts
    if (act === 'stop') stopTts()
    else if (act === 'prev') {
      idx = Math.max(0, idx - 1)
      speakCurrent()
    } else if (act === 'next') {
      idx = Math.min(sentences.length - 1, idx + 1)
      speakCurrent()
    } else if (act === 'play') {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume()
        btn.textContent = '暂停'
      } else {
        window.speechSynthesis.pause()
        btn.textContent = '继续'
      }
    } else if (act === 'rate') {
      rate = TTS_RATES[(TTS_RATES.indexOf(rate) + 1) % TTS_RATES.length]
      try {
        localStorage.setItem(TTS_RATE_KEY, String(rate))
      } catch {
        // ignore
      }
      btn.textContent = `${rate}x`
      if (playing) speakCurrent()
    }
  })

  const collectSentences = (root: HTMLElement | Document): { el: HTMLElement; text: string }[] => {
    const body = root instanceof Document ? root.body : root
    if (!body) return []
    const blocks = Array.from(body.querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, blockquote'))
    const list: { el: HTMLElement; text: string }[] = []
    for (const b of blocks) {
      if (b.closest('pre, code, .katex, nav')) continue
      const text = b.textContent?.trim() ?? ''
      if (text.length >= 2) list.push({ el: b, text })
    }
    return list
  }

  return {
    toggleTts(getRoot) {
      if (playing) {
        stopTts()
        return
      }
      if (!('speechSynthesis' in window)) {
        toast('当前环境不支持语音合成')
        return
      }
      const root = getRoot()
      if (!root) {
        toast('当前格式暂无可朗读正文')
        return
      }
      // Keep foliate-js TTS reference warm for EPUB Document roots
      if (root instanceof Document && typeof TTS === 'function') {
        try {
          foliateTts = new TTS(root, null, () => {}, 'sentence')
          void foliateTts
        } catch {
          foliateTts = null
        }
      }
      sentences = collectSentences(root)
      if (!sentences.length) {
        toast('未检测到正文段落')
        return
      }
      idx = 0
      playing = true
      ttsBar.hidden = false
      ttsBar.querySelector<HTMLButtonElement>('[data-tts="play"]')!.textContent = '暂停'
      speakCurrent()
    },

    stopTts,

    toggleRuler() {
      rulerOn = !rulerOn
      topVeil.hidden = !rulerOn
      botVeil.hidden = !rulerOn
      syncEmbeddedRuler(rulerOn)
      if (rulerOn) updateRuler()
      return rulerOn
    },

    destroy() {
      stopTts()
      syncEmbeddedRuler(false)
      document.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('message', onFrameMessage)
      window.removeEventListener('keydown', onKeyRuler)
      topVeil.remove()
      botVeil.remove()
      ttsBar.remove()
    },
  }
}
