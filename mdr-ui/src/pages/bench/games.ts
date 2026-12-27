import { getLocale, iconSvg, type BenchRecord } from '@shared/index'
import { TYPING_CORPUS, VERBAL_WORDS, type BenchTestId } from './data'
import type { RefreshInfo } from './chart'

export interface GameMountContext {
  stage: HTMLElement
  getRefresh: () => RefreshInfo
  onRefreshChange?: (cb: (info: RefreshInfo) => void) => () => void
  onRecord: (test: BenchTestId, score: number, unit: string, meta?: Record<string, unknown>) => Promise<void>
}

export type CleanupFn = () => void

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// ── 1. Reaction Time (5 rounds + false-start guard + display latency est.) ──

function mountReaction(ctx: GameMountContext): CleanupFn {
  const TOTAL = 5
  type Phase = 'idle' | 'waiting' | 'go' | 'early' | 'round' | 'done'
  let phase: Phase = 'idle'
  let rounds: number[] = []
  let timer = 0
  let goTs = 0

  const clearT = () => {
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
  }

  const startRound = () => {
    clearT()
    phase = 'waiting'
    render()
    const delay = 1400 + Math.random() * 2800
    timer = window.setTimeout(() => {
      phase = 'go'
      // Align signal timestamp with next paint for cleaner display sync
      requestAnimationFrame((ts) => {
        goTs = ts || performance.now()
        render()
      })
    }, delay)
  }

  const onStageDown = (e: PointerEvent) => {
    if ((e.target as Element).closest('button')) return
    handleTrigger()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      e.preventDefault()
      handleTrigger()
    }
  }

  const handleTrigger = () => {
    if (phase === 'idle' || phase === 'done') {
      rounds = []
      startRound()
    } else if (phase === 'waiting') {
      clearT()
      phase = 'early'
      render()
    } else if (phase === 'early' || phase === 'round') {
      startRound()
    } else if (phase === 'go') {
      const dt = Math.max(1, Math.round(performance.now() - goTs))
      rounds.push(dt)
      if (rounds.length >= TOTAL) {
        phase = 'done'
        const avg = Math.round(rounds.reduce((a, b) => a + b, 0) / rounds.length)
        const ref = ctx.getRefresh()
        void ctx.onRecord('reaction', avg, 'ms', {
          rounds: [...rounds],
          hz: ref.hz,
          frameMs: Number(ref.frameMs.toFixed(2)),
        })
      } else {
        phase = 'round'
      }
      render()
    }
  }

  const render = () => {
    const ref = ctx.getRefresh()
    ctx.stage.classList.remove('rx-wait', 'rx-go', 'rx-early')
    if (phase === 'waiting') ctx.stage.classList.add('rx-wait')
    else if (phase === 'go') ctx.stage.classList.add('rx-go')
    else if (phase === 'early') ctx.stage.classList.add('rx-early')

    const hud = `<div class="bench-stage-hud">
      <span class="mdr-pill mdr-num">${Math.min(rounds.length + (phase === 'done' ? 0 : 1), TOTAL)} / ${TOTAL}</span>
      <span class="mdr-pill mdr-num" data-rx-hz>${ref.hz} Hz · ${ref.frameMs.toFixed(1)} ms</span>
    </div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('反应速度', 'Reaction Time')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('变绿立即点击或按空格 · 共 5 轮', 'Click or press Space on green · 5 rounds')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="go">${L('开始', 'Start')}</button></div>`
    } else if (phase === 'waiting') {
      ctx.stage.innerHTML = `${hud}<div class="bench-big">${L('等待变绿…', 'Wait…')}</div>`
    } else if (phase === 'go') {
      ctx.stage.innerHTML = `${hud}<div class="bench-big">${L('点击！', 'Click!')}</div>`
    } else if (phase === 'early') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('抢跑', 'Too Soon')}</div>
        <div class="bench-sub" style="margin-top:6px">${L('点击重试当前轮', 'Click to retry round')}</div>`
    } else if (phase === 'round') {
      const last = rounds[rounds.length - 1]
      const adj = Math.max(1, Math.round(last - ref.estDisplayLatencyMs))
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${last} ms</div>
        <div class="bench-sub mdr-num" style="margin-top:6px">~${adj} ms ${L('扣除显示帧延迟', 'est. net')} (±${ref.frameMs.toFixed(1)} ms)</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-tonal" data-act="next">${L('下一轮', 'Next')}</button></div>`
    } else {
      const avg = Math.round(rounds.reduce((a, b) => a + b, 0) / rounds.length)
      const adj = Math.max(1, Math.round(avg - ref.estDisplayLatencyMs))
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${avg} ms</div>
        <div class="bench-sub mdr-num" style="margin-top:6px">${rounds.join(' · ')} ms</div>
        <div class="bench-sub mdr-num" style="margin-top:4px">${L('净反应估算', 'Est. net')}: ~${adj} ms (${ref.hz} Hz / ${ref.frameMs.toFixed(1)} ms)</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="go">${L('再测一次', 'Retry')}</button></div>`
    }

    ctx.stage.querySelector('[data-act="go"]')?.addEventListener('click', () => {
      rounds = []
      startRound()
    })
    ctx.stage.querySelector('[data-act="next"]')?.addEventListener('click', () => startRound())
  }

  const unsubRefresh = ctx.onRefreshChange?.((info) => {
    const hzBadge = ctx.stage.querySelector<HTMLElement>('[data-rx-hz]')
    if (hzBadge) hzBadge.textContent = `${info.hz} Hz · ${info.frameMs.toFixed(1)} ms`
  })

  ctx.stage.addEventListener('pointerdown', onStageDown)
  window.addEventListener('keydown', onKeyDown)
  render()

  return () => {
    unsubRefresh?.()
    clearT()
    ctx.stage.classList.remove('rx-wait', 'rx-go', 'rx-early')
    ctx.stage.removeEventListener('pointerdown', onStageDown)
    window.removeEventListener('keydown', onKeyDown)
  }
}

// ── 2. Number Memory ────────────────────────────────────────────────────────

function mountNumber(ctx: GameMountContext): CleanupFn {
  let phase: 'idle' | 'show' | 'input' | 'ok' | 'fail' = 'idle'
  let level = 1
  let target = ''
  let lastInput = ''
  let rafId = 0

  const stopAnim = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const genDigits = (n: number) => {
    let s = ''
    for (let i = 0; i < n; i++) s += String(Math.floor(Math.random() * 10))
    return s
  }

  const startLevel = (lv: number) => {
    stopAnim()
    level = lv
    target = genDigits(lv)
    phase = 'show'
    render()

    const dur = 1200 + lv * 520
    const t0 = performance.now()
    const fill = ctx.stage.querySelector<HTMLElement>('.bench-bar-fill')
    const step = (now: number) => {
      const rem = Math.max(0, 1 - (now - t0) / dur)
      if (fill) fill.style.width = `${(rem * 100).toFixed(1)}%`
      if (rem <= 0) {
        phase = 'input'
        render()
      } else {
        rafId = requestAnimationFrame(step)
      }
    }
    rafId = requestAnimationFrame(step)
  }

  const submit = (val: string) => {
    lastInput = val.trim()
    if (lastInput === target) {
      phase = 'ok'
    } else {
      phase = 'fail'
      const completed = Math.max(0, level - 1)
      void ctx.onRecord('number', completed, 'digits', { target, typed: lastInput })
    }
    render()
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud"><span class="mdr-pill mdr-num">${L('位数', 'Digits')} ${level}</span></div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('数字记忆', 'Number Memory')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('记住依次递增的数字串', 'Recall escalating digit sequences')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', () => startLevel(1))
    } else if (phase === 'show') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num" style="letter-spacing:0.08em;word-break:break-all;text-align:center">${target}</div>
        <div class="bench-bar"><div class="bench-bar-fill" style="width:100%"></div></div>`
    } else if (phase === 'input') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-sub">${L('输入刚才的数字', 'Enter the number')}</div>
        <form class="bench-actions" style="flex-direction:column;width:min(360px,90%)" data-form>
          <input class="mdr-input mdr-num" style="width:100%;text-align:center;font-size:20px;height:44px;letter-spacing:0.08em" inputmode="numeric" autocomplete="off" autofocus />
          <button class="mdr-btn mdr-btn-filled" type="submit">${L('提交', 'Submit')}</button>
        </form>`
      const input = ctx.stage.querySelector<HTMLInputElement>('input')!
      input.focus()
      ctx.stage.querySelector('[data-form]')?.addEventListener('submit', (e) => {
        e.preventDefault()
        submit(input.value)
      })
    } else if (phase === 'ok') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num" style="color:var(--md-sys-color-success)">${target}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="next">${L('下一关', 'Next')}</button></div>`
      const btn = ctx.stage.querySelector<HTMLButtonElement>('[data-act="next"]')!
      btn.focus()
      btn.addEventListener('click', () => startLevel(level + 1))
    } else {
      const diffHtml = [...lastInput]
        .map((ch, i) => `<span class="${target[i] === ch ? 'ok' : 'err'}">${escHtml(ch)}</span>`)
        .join('')
      ctx.stage.innerHTML = `${hud}
        <div class="bench-sub">${L('正确', 'Target')}</div>
        <div class="bench-med mdr-num" style="letter-spacing:0.06em">${target}</div>
        <div class="bench-sub" style="margin-top:10px">${L('你的输入', 'Yours')}</div>
        <div class="num-diff mdr-num">${diffHtml || '—'}</div>
        <div class="bench-sub mdr-num" style="margin-top:10px">${L('成绩', 'Score')}: ${Math.max(0, level - 1)} digits</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('重玩', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', () => startLevel(1))
    }
  }

  render()
  return stopAnim
}

// ── 3. Verbal Memory ────────────────────────────────────────────────────────

function mountVerbal(ctx: GameMountContext): CleanupFn {
  let phase: 'idle' | 'play' | 'done' = 'idle'
  let score = 0
  let lives = 3
  let seen = new Set<string>()
  let pool: string[] = []
  let current = ''

  const shuffle = (arr: string[]) => {
    const a = [...arr]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
  }

  const nextWord = () => {
    const seenList = [...seen]
    const useSeen = seenList.length >= 2 && (pool.length === 0 || Math.random() < 0.44)
    if (useSeen) {
      let pick = seenList[Math.floor(Math.random() * seenList.length)]
      if (pick === current && seenList.length > 1) {
        pick = seenList[(seenList.indexOf(pick) + 1) % seenList.length]
      }
      current = pick
    } else {
      if (pool.length === 0) pool = shuffle(VERBAL_WORDS.filter((w) => !seen.has(w)))
      if (pool.length === 0) {
        current = seenList[Math.floor(Math.random() * seenList.length)]
      } else {
        current = pool.pop()!
      }
    }
    render()
  }

  const start = () => {
    score = 0
    lives = 3
    seen = new Set()
    pool = shuffle(VERBAL_WORDS)
    current = ''
    phase = 'play'
    nextWord()
  }

  const answer = (saidSeen: boolean) => {
    if (phase !== 'play') return
    const actuallySeen = seen.has(current)
    if (saidSeen === actuallySeen) {
      score++
    } else {
      lives--
    }
    seen.add(current)
    if (lives <= 0) {
      phase = 'done'
      void ctx.onRecord('verbal', score, 'pts', { uniqueSeen: seen.size })
      render()
    } else {
      nextWord()
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (phase !== 'play') return
    if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 's') answer(true)
    else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'n') answer(false)
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud">
      <span class="mdr-pill mdr-num">${L('生命', 'Lives')} ${'♥'.repeat(Math.max(0, lives))}</span>
      <span class="mdr-pill mdr-num">${L('得分', 'Score')} ${score}</span>
    </div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('词汇记忆', 'Verbal Memory')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('判断单词是否出现过 · 3 条生命', 'Seen vs New · 3 lives')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else if (phase === 'play') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big" style="letter-spacing:-0.01em">${current}</div>
        <div class="bench-actions">
          <button class="mdr-btn mdr-btn-tonal" data-ans="seen">${L('见过', 'SEEN')} <kbd class="mdr-kbd">←</kbd></button>
          <button class="mdr-btn mdr-btn-filled" data-ans="new">${L('新词', 'NEW')} <kbd class="mdr-kbd">→</kbd></button>
        </div>`
      ctx.stage.querySelector('[data-ans="seen"]')?.addEventListener('click', () => answer(true))
      ctx.stage.querySelector('[data-ans="new"]')?.addEventListener('click', () => answer(false))
    } else {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${score} pts</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('重玩', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    }
  }

  window.addEventListener('keydown', onKey)
  render()
  return () => window.removeEventListener('keydown', onKey)
}

// ── 4. Visual Memory ────────────────────────────────────────────────────────

function mountVisual(ctx: GameMountContext): CleanupFn {
  let phase: 'idle' | 'flash' | 'play' | 'done' = 'idle'
  let level = 1
  let lives = 3
  let strikes = 0
  let gridSize = 3
  let targets = new Set<number>()
  let hits = new Set<number>()
  let wrong = new Set<number>()
  let timer = 0

  const clearT = () => {
    if (timer) {
      window.clearTimeout(timer)
      timer = 0
    }
  }

  const setupLevel = (lv: number) => {
    clearT()
    level = lv
    strikes = 0
    hits = new Set()
    wrong = new Set()
    gridSize = lv <= 2 ? 3 : lv <= 5 ? 4 : lv <= 9 ? 5 : lv <= 14 ? 6 : 7
    const tileCount = Math.min(lv + 2, Math.floor(gridSize * gridSize * 0.55))
    const all = Array.from({ length: gridSize * gridSize }, (_, i) => i)
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[all[i], all[j]] = [all[j], all[i]]
    }
    targets = new Set(all.slice(0, tileCount))
    phase = 'flash'
    render()
    timer = window.setTimeout(() => {
      phase = 'play'
      render()
    }, 1150)
  }

  const start = () => {
    lives = 3
    setupLevel(1)
  }

  const onTile = (idx: number) => {
    if (phase !== 'play' || hits.has(idx) || wrong.has(idx)) return
    if (targets.has(idx)) {
      hits.add(idx)
      render()
      if (hits.size === targets.size) {
        phase = 'flash'
        timer = window.setTimeout(() => setupLevel(level + 1), 450)
      }
    } else {
      wrong.add(idx)
      strikes++
      render()
      if (strikes >= 3) {
        lives--
        if (lives <= 0) {
          phase = 'done'
          void ctx.onRecord('visual', level, 'lvl', { gridSize })
          render()
        } else {
          timer = window.setTimeout(() => setupLevel(level), 600)
        }
      }
    }
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud">
      <span class="mdr-pill mdr-num">${L('关卡', 'Level')} ${level} (${gridSize}×${gridSize})</span>
      <span class="mdr-pill mdr-num">${L('生命', 'Lives')} ${'♥'.repeat(Math.max(0, lives))}</span>
    </div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('视觉记忆', 'Visual Memory')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('记住闪烁高亮的方块位置', 'Recall flashed tiles on an expanding grid')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else if (phase === 'done') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">Level ${level}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('重玩', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else {
      const tilePx = Math.min(72, Math.floor(300 / gridSize))
      const cells = Array.from({ length: gridSize * gridSize }, (_, i) => {
        const cls =
          phase === 'flash' && targets.has(i)
            ? 'lit'
            : hits.has(i)
              ? 'ok'
              : wrong.has(i)
                ? 'bad'
                : ''
        return `<button class="bench-tile ${cls}" data-i="${i}" style="width:${tilePx}px;height:${tilePx}px"></button>`
      }).join('')
      ctx.stage.innerHTML = `${hud}<div class="bench-grid" style="grid-template-columns:repeat(${gridSize},${tilePx}px)">${cells}</div>`
      ctx.stage.querySelectorAll<HTMLButtonElement>('[data-i]').forEach((b) => {
        b.addEventListener('click', () => onTile(Number(b.dataset.i)))
      })
    }
  }

  render()
  return clearT
}

// ── 5. Sequence Memory ──────────────────────────────────────────────────────

function mountSequence(ctx: GameMountContext): CleanupFn {
  let phase: 'idle' | 'show' | 'play' | 'done' = 'idle'
  let seq: number[] = []
  let inputIdx = 0
  let litTile = -1
  const timers: number[] = []
  let audioCtx: AudioContext | null = null

  const clearAll = () => {
    while (timers.length) window.clearTimeout(timers.pop())
  }

  const beep = (idx: number) => {
    try {
      audioCtx ??= new AudioContext()
      const freqs = [261.6, 293.7, 329.6, 392.0, 440.0, 523.3, 587.3, 659.3, 784.0]
      const osc = audioCtx.createOscillator()
      const g = audioCtx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freqs[idx % freqs.length]
      g.gain.setValueAtTime(0.08, audioCtx.currentTime)
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16)
      osc.connect(g)
      g.connect(audioCtx.destination)
      osc.start()
      osc.stop(audioCtx.currentTime + 0.17)
    } catch {
      // Audio unavailable
    }
  }

  const playSequence = () => {
    clearAll()
    phase = 'show'
    inputIdx = 0
    litTile = -1
    render()

    seq.forEach((tile, step) => {
      timers.push(
        window.setTimeout(() => {
          litTile = tile
          beep(tile)
          render()
        }, 380 + step * 520),
      )
      timers.push(
        window.setTimeout(() => {
          litTile = -1
          render()
        }, 380 + step * 520 + 300),
      )
    })

    timers.push(
      window.setTimeout(() => {
        phase = 'play'
        render()
      }, 380 + seq.length * 520 + 60),
    )
  }

  const start = () => {
    seq = [Math.floor(Math.random() * 9)]
    playSequence()
  }

  const press = (idx: number) => {
    if (phase !== 'play') return
    beep(idx)
    if (seq[inputIdx] === idx) {
      litTile = idx
      render()
      timers.push(
        window.setTimeout(() => {
          litTile = -1
          render()
        }, 160),
      )
      inputIdx++
      if (inputIdx === seq.length) {
        seq.push(Math.floor(Math.random() * 9))
        timers.push(window.setTimeout(playSequence, 500))
      }
    } else {
      phase = 'done'
      const completed = Math.max(0, seq.length - 1)
      void ctx.onRecord('sequence', completed, 'lvl')
      render()
    }
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud"><span class="mdr-pill mdr-num">${L('关卡', 'Level')} ${Math.max(1, seq.length)}</span></div>`
    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('序列记忆', 'Sequence Memory')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('按亮起顺序复现 3×3 方块序列', 'Repeat the 3×3 tile sequence in order')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else if (phase === 'done') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">Level ${Math.max(0, seq.length - 1)}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('重玩', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else {
      const cells = Array.from({ length: 9 }, (_, i) => {
        const cls = litTile === i ? 'lit' : ''
        return `<button class="bench-tile ${cls}" data-i="${i}" style="width:84px;height:84px"></button>`
      }).join('')
      ctx.stage.innerHTML = `${hud}<div class="bench-grid" style="grid-template-columns:repeat(3,84px)">${cells}</div>`
      ctx.stage.querySelectorAll<HTMLButtonElement>('[data-i]').forEach((b) => {
        b.addEventListener('click', () => press(Number(b.dataset.i)))
      })
    }
  }

  render()
  return () => {
    clearAll()
    void audioCtx?.close()
  }
}

// ── 6. Chimp Test ───────────────────────────────────────────────────────────

function mountChimp(ctx: GameMountContext): CleanupFn {
  const SLOTS = 40 // 8 x 5
  let phase: 'idle' | 'play' | 'roundOk' | 'roundFail' | 'done' = 'idle'
  let count = 4
  let strikes = 0
  let nextNum = 1
  let masked = false
  let board = new Map<number, number>() // cellIdx -> number (1..count)

  const deal = (n: number) => {
    count = n
    nextNum = 1
    masked = false
    board = new Map()
    const cells = Array.from({ length: SLOTS }, (_, i) => i)
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[cells[i], cells[j]] = [cells[j], cells[i]]
    }
    for (let k = 1; k <= n; k++) board.set(cells[k - 1], k)
    phase = 'play'
    render()
  }

  const start = () => {
    strikes = 0
    deal(4)
  }

  const clickCell = (cellIdx: number) => {
    if (phase !== 'play') return
    const num = board.get(cellIdx)
    if (!num) return
    if (num === nextNum) {
      board.delete(cellIdx)
      if (num === 1) masked = true
      nextNum++
      if (board.size === 0) {
        phase = 'roundOk'
      }
      render()
    } else {
      strikes++
      if (strikes >= 3) {
        phase = 'done'
        const score = Math.max(4, count - 1)
        void ctx.onRecord('chimp', score, 'nums')
      } else {
        phase = 'roundFail'
      }
      render()
    }
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud">
      <span class="mdr-pill mdr-num">${L('数量', 'Numbers')} ${count}</span>
      <span class="mdr-pill mdr-num">${L('失误', 'Strikes')} ${strikes} / 3</span>
    </div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('黑猩猩测试', 'Chimp Test')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('按顺序点击数字，点击 1 后其余数字隐藏', 'Click 1..N in order; tiles hide after clicking 1')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else if (phase === 'roundOk') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${count}</div>
        <div class="bench-sub">${L('通过', 'Cleared')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="next">${L('下一关', 'Continue')}</button></div>`
      ctx.stage.querySelector('[data-act="next"]')?.addEventListener('click', () => deal(Math.min(30, count + 1)))
    } else if (phase === 'roundFail') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med" style="color:var(--md-sys-color-error)">${L('点错顺序', 'Miss')}</div>
        <div class="bench-sub mdr-num">${L('剩余机会', 'Remaining')}: ${3 - strikes}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="again">${L('重试本关', 'Continue')}</button></div>`
      ctx.stage.querySelector('[data-act="again"]')?.addEventListener('click', () => deal(count))
    } else if (phase === 'done') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${Math.max(4, count - 1)} nums</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('重玩', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else {
      const cells = Array.from({ length: SLOTS }, (_, i) => {
        const val = board.get(i)
        if (!val) return `<div class="chimp-cell"></div>`
        return `<button class="chimp-cell active mdr-num ${masked ? 'masked' : ''}" data-c="${i}">${val}</button>`
      }).join('')
      ctx.stage.innerHTML = `${hud}<div class="chimp-grid">${cells}</div>`
      ctx.stage.querySelectorAll<HTMLButtonElement>('[data-c]').forEach((b) => {
        b.addEventListener('click', () => clickCell(Number(b.dataset.c)))
      })
    }
  }

  render()
  return () => {}
}

// ── 7. Aim Trainer + Fitts's Law Throughput (bits/s) ────────────────────────

function mountAim(ctx: GameMountContext): CleanupFn {
  const TOTAL = 30
  const TARGET_DIAMETER = 56
  let phase: 'idle' | 'play' | 'done' = 'idle'
  let remaining = TOTAL
  let tx = 0
  let ty = 0
  let lastClickX = 0
  let lastClickY = 0
  let spawnTs = 0
  let misses = 0
  let samples: { mtMs: number; idBits: number }[] = []

  const spawnTarget = (arena: HTMLElement, prevX: number, prevY: number) => {
    const r = TARGET_DIAMETER / 2 + 12
    const w = Math.max(240, arena.clientWidth)
    const h = Math.max(220, arena.clientHeight)
    let nx = r + Math.random() * (w - r * 2)
    let ny = r + Math.random() * (h - r * 2)
    // Ensure non-trivial travel distance for meaningful Fitts's Law ID
    for (let tries = 0; tries < 6; tries++) {
      if (Math.hypot(nx - prevX, ny - prevY) >= TARGET_DIAMETER * 1.6) break
      nx = r + Math.random() * (w - r * 2)
      ny = r + Math.random() * (h - r * 2)
    }
    tx = nx
    ty = ny
    spawnTs = performance.now()

    const btn = arena.querySelector<HTMLButtonElement>('.aim-target')
    if (btn) {
      btn.style.left = `${tx}px`
      btn.style.top = `${ty}px`
    }
  }

  const start = () => {
    remaining = TOTAL
    misses = 0
    samples = []
    phase = 'play'
    render()
    const arena = ctx.stage.querySelector<HTMLElement>('.aim-arena')!
    lastClickX = arena.clientWidth / 2
    lastClickY = arena.clientHeight / 2
    spawnTarget(arena, lastClickX, lastClickY)
  }

  const updateHud = () => {
    const remEl = ctx.stage.querySelector('[data-hud-rem]')
    const tpEl = ctx.stage.querySelector('[data-hud-tp]')
    if (remEl) remEl.textContent = `${remaining} / ${TOTAL}`
    if (tpEl && samples.length > 0) {
      const avgId = samples.reduce((a, b) => a + b.idBits, 0) / samples.length
      const avgMtS = samples.reduce((a, b) => a + b.mtMs, 0) / samples.length / 1000
      const tp = avgMtS > 0 ? avgId / avgMtS : 0
      ;(tpEl as HTMLElement).style.display = ''
      tpEl.textContent = `${tp.toFixed(2)} bits/s`
    }
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud">
      <span class="mdr-pill mdr-num" data-hud-rem>${remaining} / ${TOTAL}</span>
      <span class="mdr-pill mdr-num" data-hud-tp style="display:none"></span>
    </div>`

    if (phase === 'idle') {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-med">${L('瞄准训练', 'Aim Trainer')}</div>
        <div class="bench-sub" style="margin-top:8px">${L('连续击中 30 个目标', 'Hit 30 targets')}</div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('开始', 'Start')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    } else if (phase === 'play') {
      ctx.stage.innerHTML = `${hud}
        <div class="aim-arena">
          <button class="aim-target" style="width:${TARGET_DIAMETER}px;height:${TARGET_DIAMETER}px;left:50%;top:50%" aria-label="Target"></button>
        </div>`
      const arena = ctx.stage.querySelector<HTMLElement>('.aim-arena')!
      const targetBtn = arena.querySelector<HTMLButtonElement>('.aim-target')!

      arena.addEventListener('pointerdown', (e) => {
        if (e.target === arena) misses++
      })

      targetBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation()
        const now = performance.now()
        const rect = arena.getBoundingClientRect()
        const cx = e.clientX - rect.left
        const cy = e.clientY - rect.top
        const dist = Math.hypot(tx - lastClickX, ty - lastClickY)
        const idBits = Math.log2(dist / TARGET_DIAMETER + 1)
        const mtMs = Math.max(10, now - spawnTs)
        samples.push({ mtMs, idBits })
        lastClickX = cx
        lastClickY = cy
        remaining--

        if (remaining <= 0) {
          phase = 'done'
          const avgMs = Math.round(samples.reduce((a, b) => a + b.mtMs, 0) / samples.length)
          const meanId = samples.reduce((a, b) => a + b.idBits, 0) / samples.length
          const meanMtS = avgMs / 1000
          const throughputBps = meanMtS > 0 ? meanId / meanMtS : 0
          const accuracy = Math.round((TOTAL / (TOTAL + misses)) * 100)
          void ctx.onRecord('aim', avgMs, 'ms', {
            throughputBps: Number(throughputBps.toFixed(2)),
            meanId: Number(meanId.toFixed(2)),
            misses,
            accuracy,
          })
          render()
        } else {
          updateHud()
          spawnTarget(arena, lastClickX, lastClickY)
        }
      })
    } else {
      const avgMs = Math.round(samples.reduce((a, b) => a + b.mtMs, 0) / Math.max(1, samples.length))
      const meanId = samples.reduce((a, b) => a + b.idBits, 0) / Math.max(1, samples.length)
      const tp = avgMs > 0 ? meanId / (avgMs / 1000) : 0
      const acc = Math.round((TOTAL / (TOTAL + misses)) * 100)
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${avgMs} ms</div>
        <div class="mdr-row" style="margin-top:12px;flex-wrap:wrap;justify-content:center">
          <span class="mdr-pill mdr-num">${tp.toFixed(2)} bits/s</span>
          <span class="mdr-pill mdr-num">${L('命中率', 'Acc')}: ${acc}%</span>
        </div>
        <div class="bench-actions"><button class="mdr-btn mdr-btn-filled" data-act="start">${L('再测一次', 'Retry')}</button></div>`
      ctx.stage.querySelector('[data-act="start"]')?.addEventListener('click', start)
    }
  }

  render()
  return () => {}
}

// ── 8. Typing Test (Code / English / 中文) ──────────────────────────────────

function mountTyping(ctx: GameMountContext): CleanupFn {
  type Mode = 'code' | 'english' | 'zh'
  const TYPING_MODE_KEY = 'mdr_bench_typing_mode'
  let mode: Mode = 'code'
  try {
    const saved = localStorage.getItem(TYPING_MODE_KEY)
    if (saved === 'code' || saved === 'english' || saved === 'zh') mode = saved
  } catch {
    // ignore
  }
  let passageIdx = 0
  let text = TYPING_CORPUS[mode][0]
  let typed = ''
  let startTs = 0
  let done = false
  let composing = false
  let finalWpm = 0
  let finalAcc = 100
  let tickId = 0

  const stopTick = () => {
    if (tickId) {
      window.clearInterval(tickId)
      tickId = 0
    }
  }

  const computeMetrics = () => {
    const chars = [...typed]
    const targetChars = [...text]
    let correct = 0
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === targetChars[i]) correct++
    }
    const elapsedMin = startTs > 0 ? Math.max(0.01, (performance.now() - startTs) / 60000) : 0
    // Standard WPM: 5 chars/word for Latin/Code; 1.5 chars/word equivalent (or chars/min) for Chinese
    const divisor = mode === 'zh' ? 1.5 : 5
    const wpm = elapsedMin > 0 ? Math.round(correct / divisor / elapsedMin) : 0
    const acc = chars.length > 0 ? Math.round((correct / chars.length) * 100) : 100
    return { wpm, acc, correct, total: targetChars.length }
  }

  const pickPassage = (nextMode: Mode, advance = false) => {
    stopTick()
    if (nextMode !== mode) {
      mode = nextMode
      try {
        localStorage.setItem(TYPING_MODE_KEY, mode)
      } catch {
        // ignore
      }
      passageIdx = 0
    } else if (advance) {
      passageIdx = (passageIdx + 1) % TYPING_CORPUS[mode].length
    }
    text = TYPING_CORPUS[mode][passageIdx]
    typed = ''
    startTs = 0
    done = false
    render()
  }

  const updatePromptDom = () => {
    const promptEl = ctx.stage.querySelector<HTMLElement>('[data-prompt]')
    const statEl = ctx.stage.querySelector<HTMLElement>('[data-live-stat]')
    if (!promptEl) return
    const tChars = [...text]
    const uChars = [...typed]
    const parts: string[] = []
    for (let i = 0; i < tChars.length; i++) {
      const ch = escHtml(tChars[i])
      if (i < uChars.length) {
        parts.push(`<span class="${uChars[i] === tChars[i] ? 't-ok' : 't-err'}">${ch}</span>`)
      } else if (i === uChars.length) {
        parts.push(`<span class="t-cur">${ch}</span>`)
      } else {
        parts.push(`<span class="t-rem">${ch}</span>`)
      }
    }
    promptEl.innerHTML = parts.join('')

    if (statEl) {
      const m = computeMetrics()
      statEl.textContent = `${m.wpm} WPM · ${m.acc}%`
    }
  }

  const render = () => {
    const hud = `<div class="bench-stage-hud">
      <div class="mdr-segmented" data-modes>
        <button class="${mode === 'code' ? 'active' : ''}" data-m="code">Code</button>
        <button class="${mode === 'english' ? 'active' : ''}" data-m="english">English</button>
        <button class="${mode === 'zh' ? 'active' : ''}" data-m="zh">中文</button>
      </div>
      <span class="mdr-pill mdr-num" data-live-stat>${done ? `${finalWpm} WPM · ${finalAcc}%` : '0 WPM · 100%'}</span>
    </div>`

    if (done) {
      ctx.stage.innerHTML = `${hud}
        <div class="bench-big mdr-num">${finalWpm} WPM</div>
        <div class="bench-sub mdr-num" style="margin-top:6px">${L('准确率', 'Accuracy')}: ${finalAcc}% · ${mode.toUpperCase()}</div>
        <div class="bench-actions">
          <button class="mdr-btn mdr-btn-filled" data-act="next">${L('下一段', 'Next')}</button>
          <button class="mdr-btn mdr-btn-tonal" data-act="same">${L('重打', 'Retry')}</button>
        </div>`
      ctx.stage.querySelector('[data-act="next"]')?.addEventListener('click', () => pickPassage(mode, true))
      ctx.stage.querySelector('[data-act="same"]')?.addEventListener('click', () => pickPassage(mode, false))
    } else {
      ctx.stage.innerHTML = `${hud}
        <div class="typing-wrap">
          <div class="typing-prompt mode-${mode}" data-prompt></div>
          <textarea class="mdr-textarea typing-input ${mode === 'code' ? 'mdr-mono' : ''}" spellcheck="false" autocomplete="off" placeholder="${L('直接输入开始计时…', 'Start typing…')}"></textarea>
          <div class="mdr-row" style="justify-content:flex-end">
            <button class="mdr-icon-btn" data-act="next" title="${L('换一段', 'Next passage')}" aria-label="${L('换一段', 'Next passage')}">${iconSvg('refresh', 18)}</button>
          </div>
        </div>`

      const ta = ctx.stage.querySelector<HTMLTextAreaElement>('textarea')!
      ta.value = typed
      ta.focus()

      const handleUpdate = () => {
        if (composing) return
        typed = ta.value
        if (!startTs && typed.length > 0) {
          startTs = performance.now()
          stopTick()
          tickId = window.setInterval(updatePromptDom, 200)
        }
        updatePromptDom()
        if ([...typed].length >= [...text].length) {
          stopTick()
          const m = computeMetrics()
          finalWpm = m.wpm
          finalAcc = m.acc
          done = true
          void ctx.onRecord('typing', finalWpm, 'WPM', { mode, accuracy: finalAcc })
          render()
        }
      }

      ta.addEventListener('compositionstart', () => {
        composing = true
      })
      ta.addEventListener('compositionend', () => {
        composing = false
        handleUpdate()
      })
      ta.addEventListener('input', handleUpdate)
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab' && mode === 'code') {
          e.preventDefault()
          const s = ta.selectionStart
          const end = ta.selectionEnd
          ta.value = `${ta.value.slice(0, s)}  ${ta.value.slice(end)}`
          ta.selectionStart = ta.selectionEnd = s + 2
          handleUpdate()
        }
      })

      ctx.stage.querySelector('[data-act="next"]')?.addEventListener('click', () => pickPassage(mode, true))
      updatePromptDom()
    }

    ctx.stage.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) => {
      b.addEventListener('click', () => pickPassage(b.dataset.m as Mode))
    })
  }

  render()
  return stopTick
}

// ── Dispatcher ──────────────────────────────────────────────────────────────

export function mountBenchGame(test: BenchTestId, ctx: GameMountContext): CleanupFn {
  switch (test) {
    case 'reaction':
      return mountReaction(ctx)
    case 'number':
      return mountNumber(ctx)
    case 'verbal':
      return mountVerbal(ctx)
    case 'visual':
      return mountVisual(ctx)
    case 'sequence':
      return mountSequence(ctx)
    case 'chimp':
      return mountChimp(ctx)
    case 'aim':
      return mountAim(ctx)
    case 'typing':
      return mountTyping(ctx)
  }
}
