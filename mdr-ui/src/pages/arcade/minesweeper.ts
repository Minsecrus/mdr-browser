import { getLocale } from '@shared/index'
import { ARC_ICONS } from './icons'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

interface DiffPreset {
  id: 'easy' | 'med' | 'hard'
  zh: string
  en: string
  cols: number
  rows: number
  mines: number
}

const PRESETS: DiffPreset[] = [
  { id: 'easy', zh: '初级 9×9', en: 'Beginner', cols: 9, rows: 9, mines: 10 },
  { id: 'med', zh: '中级 16×16', en: 'Intermediate', cols: 16, rows: 16, mines: 40 },
  { id: 'hard', zh: '高级 30×16', en: 'Expert', cols: 30, rows: 16, mines: 99 },
]

function neighborsOf(idx: number, cols: number, rows: number): number[] {
  const r = Math.floor(idx / cols)
  const c = idx % cols
  const out: number[] = []
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue
      const nr = r + dr
      const nc = c + dc
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push(nr * cols + nc)
    }
  }
  return out
}

/**
 * Deterministic logic solver (single-cell + coupled subset elimination).
 * Returns true if the entire non-mine board can be solved from startIdx with ZERO guessing.
 */
function isLogicallySolvable(
  mines: Uint8Array,
  adj: Uint8Array,
  cols: number,
  rows: number,
  totalMines: number,
  startIdx: number,
): boolean {
  const n = cols * rows
  const opened = new Uint8Array(n)
  const flagged = new Uint8Array(n)
  let openedCount = 0
  let flaggedCount = 0
  const targetOpen = n - totalMines

  const revealZero = (seed: number) => {
    const q = [seed]
    opened[seed] = 1
    openedCount++
    while (q.length) {
      const cur = q.pop()!
      if (adj[cur] === 0) {
        for (const nb of neighborsOf(cur, cols, rows)) {
          if (!opened[nb] && !mines[nb]) {
            opened[nb] = 1
            openedCount++
            q.push(nb)
          }
        }
      }
    }
  }

  revealZero(startIdx)

  // Constraint solver loop
  let progress = true
  while (progress && openedCount < targetOpen) {
    progress = false

    interface Constraint {
      unk: number[]
      rem: number
    }
    const frontier: Constraint[] = []

    // 1. Single-cell deterministic rules
    for (let i = 0; i < n; i++) {
      if (!opened[i] || adj[i] === 0) continue
      const nbs = neighborsOf(i, cols, rows)
      let fCnt = 0
      const unk: number[] = []
      for (const nb of nbs) {
        if (flagged[nb]) fCnt++
        else if (!opened[nb]) unk.push(nb)
      }
      if (!unk.length) continue
      const rem = adj[i] - fCnt
      if (rem === 0) {
        for (const u of unk) {
          if (!opened[u]) {
            revealZero(u)
            progress = true
          }
        }
      } else if (rem === unk.length) {
        for (const u of unk) {
          if (!flagged[u]) {
            flagged[u] = 1
            flaggedCount++
            progress = true
          }
        }
      } else {
        frontier.push({ unk, rem })
      }
    }

    if (progress) continue

    // 2. Coupled subset elimination: if A ⊂ B, then (B \ A) has exact mines = remB - remA
    for (let a = 0; a < frontier.length && !progress; a++) {
      const ca = frontier[a]
      if (ca.unk.length > 5) continue
      for (let b = 0; b < frontier.length; b++) {
        if (a === b) continue
        const cb = frontier[b]
        if (ca.unk.length >= cb.unk.length) continue
        // Check subset
        let isSub = true
        for (const u of ca.unk) {
          if (!cb.unk.includes(u)) {
            isSub = false
            break
          }
        }
        if (!isSub) continue
        const diff = cb.unk.filter((u) => !ca.unk.includes(u))
        const diffMines = cb.rem - ca.rem
        if (diffMines === 0) {
          for (const u of diff) {
            if (!opened[u]) {
              revealZero(u)
              progress = true
            }
          }
          break
        } else if (diffMines === diff.length) {
          for (const u of diff) {
            if (!flagged[u]) {
              flagged[u] = 1
              flaggedCount++
              progress = true
            }
          }
          break
        }
      }
    }

    // 3. Global remaining mine-count rule
    if (!progress && flaggedCount === totalMines) {
      for (let i = 0; i < n; i++) {
        if (!opened[i] && !flagged[i]) {
          opened[i] = 1
          openedCount++
          progress = true
        }
      }
    }
  }

  return openedCount === targetOpen
}

function generateNoGuessBoard(cols: number, rows: number, mineCount: number, safeIdx: number) {
  const n = cols * rows
  const forbidden = new Set<number>([safeIdx, ...neighborsOf(safeIdx, cols, rows)])
  const pool: number[] = []
  for (let i = 0; i < n; i++) if (!forbidden.has(i)) pool.push(i)

  const maxAttempts = cols > 20 ? 110 : 80
  const deadline = performance.now() + 90

  let bestMines = new Uint8Array(n)
  let bestAdj = new Uint8Array(n)
  let verified = false

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const mines = new Uint8Array(n)
    // Partial Fisher-Yates
    for (let i = 0; i < mineCount && i < pool.length; i++) {
      const j = i + Math.floor(Math.random() * (pool.length - i))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
      mines[pool[i]] = 1
    }
    const adj = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (mines[i]) continue
      let c = 0
      for (const nb of neighborsOf(i, cols, rows)) if (mines[nb]) c++
      adj[i] = c
    }

    bestMines = mines
    bestAdj = adj
    if (isLogicallySolvable(mines, adj, cols, rows, mineCount, safeIdx)) {
      verified = true
      break
    }
    if (performance.now() > deadline && attempt >= 12) break
  }

  return { mines: bestMines, adj: bestAdj, verified }
}

export function mountMinesweeper(root: HTMLElement): () => void {
  const DIFF_KEY = 'mdr_arc_ms_diff'
  const FLAG_KEY = 'mdr_arc_ms_flag'
  let savedDiff = ''
  let savedFlag = false
  try {
    savedDiff = localStorage.getItem(DIFF_KEY) || ''
    savedFlag = localStorage.getItem(FLAG_KEY) === '1'
  } catch {
    // ignore
  }
  let preset = PRESETS.find((p) => p.id === savedDiff) ?? PRESETS[0]
  let mines = new Uint8Array(preset.cols * preset.rows)
  let adj = new Uint8Array(preset.cols * preset.rows)
  let opened = new Uint8Array(preset.cols * preset.rows)
  let flagged = new Uint8Array(preset.cols * preset.rows)
  let started = false
  let status: 'play' | 'win' | 'lose' = 'play'
  let flagMode = savedFlag
  let elapsed = 0
  let tick = 0

  const stopTimer = () => {
    window.clearInterval(tick)
    tick = 0
  }

  const reset = (p = preset) => {
    stopTimer()
    preset = p
    const n = p.cols * p.rows
    mines = new Uint8Array(n)
    adj = new Uint8Array(n)
    opened = new Uint8Array(n)
    flagged = new Uint8Array(n)
    started = false
    status = 'play'
    elapsed = 0
    render()
  }

  const reveal = (idx: number) => {
    if (status !== 'play' || opened[idx] || flagged[idx]) return
    if (!started) {
      started = true
      const gen = generateNoGuessBoard(preset.cols, preset.rows, preset.mines, idx)
      mines = gen.mines
      adj = gen.adj
      tick = window.setInterval(() => {
        elapsed++
        const el = root.querySelector('#ms-time')
        if (el) el.textContent = `${elapsed}s`
      }, 1000)
    }

    if (mines[idx]) {
      status = 'lose'
      stopTimer()
      for (let i = 0; i < mines.length; i++) if (mines[i]) opened[i] = 1
      render()
      return
    }

    const q = [idx]
    opened[idx] = 1
    while (q.length) {
      const cur = q.pop()!
      if (adj[cur] === 0) {
        for (const nb of neighborsOf(cur, preset.cols, preset.rows)) {
          if (!opened[nb] && !flagged[nb] && !mines[nb]) {
            opened[nb] = 1
            q.push(nb)
          }
        }
      }
    }

    // Check win
    let openCnt = 0
    for (let i = 0; i < opened.length; i++) if (opened[i]) openCnt++
    if (openCnt === preset.cols * preset.rows - preset.mines) {
      status = 'win'
      stopTimer()
      for (let i = 0; i < mines.length; i++) if (mines[i]) flagged[i] = 1
    }
    render()
  }

  const toggleFlag = (idx: number) => {
    if (status !== 'play' || opened[idx]) return
    flagged[idx] = flagged[idx] ? 0 : 1
    render()
  }

  const chord = (idx: number) => {
    if (status !== 'play' || !opened[idx] || adj[idx] === 0) return
    const nbs = neighborsOf(idx, preset.cols, preset.rows)
    let fCnt = 0
    for (const nb of nbs) if (flagged[nb]) fCnt++
    if (fCnt === adj[idx]) {
      for (const nb of nbs) if (!opened[nb] && !flagged[nb]) reveal(nb)
    }
  }

  const render = () => {
    let fCnt = 0
    for (let i = 0; i < flagged.length; i++) if (flagged[i]) fCnt++

    const cellsHtml = Array.from({ length: preset.cols * preset.rows }, (_, i) => {
      if (opened[i]) {
        if (mines[i]) return `<button class="ms-cell open mine" data-i="${i}">✹</button>`
        const v = adj[i]
        return `<button class="ms-cell open ${v ? `ms-n${v}` : ''}" data-i="${i}">${v || ''}</button>`
      }
      if (flagged[i]) return `<button class="ms-cell flag" data-i="${i}">⚑</button>`
      return `<button class="ms-cell" data-i="${i}"></button>`
    }).join('')

    root.innerHTML = `
      <div class="arc-stage">
        <div class="arc-toolbar">
          <div class="mdr-segmented" id="ms-diff">
            ${PRESETS.map((p) => `<button class="${p.id === preset.id ? 'active' : ''}" data-p="${p.id}">${isZh() ? p.zh : p.en}</button>`).join('')}
          </div>
          <div class="mdr-row">
            ${status === 'win' ? `<span class="mdr-pill" style="color:var(--md-sys-color-success)">🎉 ${L('胜利', 'Win')}</span>` : status === 'lose' ? `<span class="mdr-pill" style="color:var(--md-sys-color-error)">💥 ${L('踩雷', 'Boom')}</span>` : ''}
            <span class="mdr-pill mdr-num">💣 ${preset.mines - fCnt}</span>
            <span class="mdr-pill mdr-num" id="ms-time">${elapsed}s</span>
            <button class="mdr-icon-btn ${flagMode ? 'active' : ''}" id="ms-flag" title="${L('插旗模式', 'Flag mode')}" aria-label="${L('插旗模式', 'Flag mode')}">${ARC_ICONS.flag}</button>
            <button class="mdr-icon-btn arc-new-btn" id="ms-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
          </div>
        </div>
        <div class="ms-wrap">
          <div class="ms-grid" id="ms-grid" style="grid-template-columns:repeat(${preset.cols},28px)">${cellsHtml}</div>
        </div>
      </div>
    `

    root.querySelectorAll<HTMLButtonElement>('#ms-diff button').forEach((b) => {
      b.addEventListener('click', () => {
        const p = PRESETS.find((x) => x.id === b.dataset.p)!
        try {
          localStorage.setItem(DIFF_KEY, p.id)
        } catch {
          // ignore
        }
        reset(p)
      })
    })
    root.querySelector('#ms-flag')?.addEventListener('click', () => {
      flagMode = !flagMode
      try {
        localStorage.setItem(FLAG_KEY, flagMode ? '1' : '0')
      } catch {
        // ignore
      }
      render()
    })
    root.querySelector('#ms-new')?.addEventListener('click', () => reset())

    const grid = root.querySelector<HTMLElement>('#ms-grid')!
    grid.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-i]')
      if (!btn) return
      const idx = Number(btn.dataset.i)
      if (opened[idx]) chord(idx)
      else if (flagMode) toggleFlag(idx)
      else reveal(idx)
    })
    grid.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const btn = (e.target as Element).closest<HTMLButtonElement>('[data-i]')
      if (!btn) return
      toggleFlag(Number(btn.dataset.i))
    })
  }

  render()
  return stopTimer
}
