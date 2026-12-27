import { getLocale } from '@shared/index'
import { getCanvasPointerPos, observeHiDpiCanvas, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { ARC_ICONS } from './icons'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

// ── 7. Gomoku (五子棋) 15x15 vs Strong Local Alpha-Beta Pattern/Threat AI ───

const SIZE = 15
const DIRS: [number, number][] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
]

type Stone = 0 | 1 | 2 // 1 = Black, 2 = White
type Difficulty = 'easy' | 'med' | 'hard'

function checkWinAt(board: Uint8Array, r: number, c: number, color: Stone): boolean {
  for (const [dr, dc] of DIRS) {
    let cnt = 1
    for (const sign of [-1, 1]) {
      let nr = r + dr * sign
      let nc = c + dc * sign
      while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === color) {
        cnt++
        nr += dr * sign
        nc += dc * sign
      }
    }
    if (cnt >= 5) return true
  }
  return false
}

/** Evaluates pattern threat score of placing `color` at `(r, c)`. */
function scorePoint(board: Uint8Array, r: number, c: number, color: Stone): number {
  let total = 0
  let liveThrees = 0
  let rushFours = 0

  for (const [dr, dc] of DIRS) {
    // Count contiguous stones + open ends + 1-gap jump extension on both sides
    let count = 1
    let openEnds = 0
    let extLeft = 0
    let extRight = 0

    // Forward
    let nr = r + dr
    let nc = c + dc
    while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === color) {
      count++
      nr += dr
      nc += dc
    }
    if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === 0) {
      openEnds++
      let jr = nr + dr
      let jc = nc + dc
      while (jr >= 0 && jr < SIZE && jc >= 0 && jc < SIZE && board[jr * SIZE + jc] === color) {
        extRight++
        jr += dr
        jc += dc
      }
    }

    // Backward
    nr = r - dr
    nc = c - dc
    while (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === color) {
      count++
      nr -= dr
      nc -= dc
    }
    if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === 0) {
      openEnds++
      let jr = nr - dr
      let jc = nc - dc
      while (jr >= 0 && jr < SIZE && jc >= 0 && jc < SIZE && board[jr * SIZE + jc] === color) {
        extLeft++
        jr -= dr
        jc -= dc
      }
    }

    if (count >= 5) return 1_000_000
    if (count === 4) {
      if (openEnds === 2) total += 120_000
      else if (openEnds === 1) {
        total += 14_000
        rushFours++
      }
    } else if (count === 3) {
      if (openEnds === 2) {
        total += 11_000
        liveThrees++
      } else if (openEnds === 1) {
        total += 1_500
      }
      if (extLeft >= 1 || extRight >= 1) {
        total += 12_000
        rushFours++
      }
    } else if (count === 2) {
      if (openEnds === 2) total += 800
      else if (openEnds === 1) total += 120
      if (extLeft >= 2 || extRight >= 2) {
        total += 11_000
        rushFours++
      } else if ((extLeft === 1 || extRight === 1) && openEnds === 2) {
        total += 5_500
        liveThrees++
      }
    } else if (count === 1) {
      if (extLeft >= 3 || extRight >= 3) {
        total += 11_000
        rushFours++
      } else if (extLeft === 2 && extRight === 2) {
        total += 14_000
        rushFours++
      } else if (openEnds === 2 && (extLeft === 2 || extRight === 2)) {
        total += 4_500
      } else if (openEnds === 2) {
        total += 45
      }
    }
  }

  // Double-threat bonuses (Double-Three / Four-Three / Double-Four)
  if (rushFours >= 2) total += 95_000
  else if (rushFours >= 1 && liveThrees >= 1) total += 85_000
  else if (liveThrees >= 2) total += 45_000

  // Slight center preference
  total += 14 - Math.abs(r - 7) - Math.abs(c - 7)
  return total
}

/** Full-board line pattern evaluation from `aiColor`'s perspective. */
function evaluateBoard(board: Uint8Array, aiColor: Stone): number {
  const opp: Stone = aiColor === 1 ? 2 : 1
  let score = 0

  const evalLine = (r0: number, c0: number, dr: number, dc: number, len: number) => {
    let i = 0
    while (i < len) {
      const cell = board[(r0 + i * dr) * SIZE + (c0 + i * dc)]
      if (cell === 0) {
        i++
        continue
      }
      const start = i
      while (i < len && board[(r0 + i * dr) * SIZE + (c0 + i * dc)] === cell) i++
      const run = i - start
      const openL = start > 0 && board[(r0 + (start - 1) * dr) * SIZE + (c0 + (start - 1) * dc)] === 0
      const openR = i < len && board[(r0 + i * dr) * SIZE + (c0 + i * dc)] === 0
      const open = (openL ? 1 : 0) + (openR ? 1 : 0)

      let val = 0
      if (run >= 5) val = 1_000_000
      else if (run === 4) val = open === 2 ? 120_000 : open === 1 ? 14_000 : 0
      else if (run === 3) val = open === 2 ? 10_500 : open === 1 ? 1_200 : 0
      else if (run === 2) val = open === 2 ? 650 : open === 1 ? 100 : 0
      else if (run === 1) val = open === 2 ? 20 : 0

      // Slight defensive weight so AI respects opponent threats
      if (cell === aiColor) score += val
      else score -= val * 1.15
    }
  }

  for (let i = 0; i < SIZE; i++) {
    evalLine(i, 0, 0, 1, SIZE)
    evalLine(0, i, 1, 0, SIZE)
  }
  for (let k = 0; k < SIZE; k++) {
    if (SIZE - k >= 5) {
      evalLine(k, 0, 1, 1, SIZE - k)
      if (k > 0) evalLine(0, k, 1, 1, SIZE - k)
      evalLine(k, SIZE - 1, 1, -1, SIZE - k)
      if (k > 0) evalLine(0, SIZE - 1 - k, 1, -1, SIZE - k)
    }
  }
  return score
}

/** Generates candidate empty cells within radius 2 of any existing stone, sorted by tactical urgency. */
function getCandidates(board: Uint8Array, active: Stone, maxCount: number): number[] {
  const opp: Stone = active === 1 ? 2 : 1
  const mask = new Uint8Array(SIZE * SIZE)
  let anyStone = false
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[r * SIZE + c] !== 0) {
        anyStone = true
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r + dr
            const nc = c + dc
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && board[nr * SIZE + nc] === 0) {
              mask[nr * SIZE + nc] = 1
            }
          }
        }
      }
    }
  }
  if (!anyStone) return [7 * SIZE + 7]

  const scored: { idx: number; s: number }[] = []
  for (let i = 0; i < SIZE * SIZE; i++) {
    if (!mask[i]) continue
    const r = Math.floor(i / SIZE)
    const c = i % SIZE
    const atk = scorePoint(board, r, c, active)
    const def = scorePoint(board, r, c, opp)
    scored.push({ idx: i, s: Math.max(atk, def * 0.96) + (atk + def) * 0.12 })
  }
  scored.sort((a, b) => b.s - a.s)
  return scored.slice(0, maxCount).map((x) => x.idx)
}

function chooseAiMove(board: Uint8Array, aiColor: Stone, diff: Difficulty): number {
  const opp: Stone = aiColor === 1 ? 2 : 1
  const cands = getCandidates(board, aiColor, diff === 'easy' ? 10 : diff === 'med' ? 14 : 16)
  if (cands.length <= 1) return cands[0] ?? 7 * SIZE + 7

  // 1. Immediate win check
  for (const idx of cands) {
    board[idx] = aiColor
    const win = checkWinAt(board, Math.floor(idx / SIZE), idx % SIZE, aiColor)
    board[idx] = 0
    if (win) return idx
  }
  // 2. Immediate forced block (opponent 5-in-a-row threat)
  for (const idx of cands) {
    board[idx] = opp
    const oppWin = checkWinAt(board, Math.floor(idx / SIZE), idx % SIZE, opp)
    board[idx] = 0
    if (oppWin) return idx
  }

  if (diff === 'easy') {
    // Pick among top 3 tactical moves with slight randomness
    const top = cands.slice(0, Math.min(3, cands.length))
    return top[Math.floor(Math.random() * top.length)]
  }

  const maxDepth = diff === 'med' ? 2 : 4
  const budgetMs = diff === 'med' ? 120 : 340
  const deadline = performance.now() + budgetMs
  let aborted = false

  const alphabeta = (depth: number, alpha: number, beta: number, maximizing: boolean): number => {
    if (performance.now() > deadline) {
      aborted = true
      return evaluateBoard(board, aiColor)
    }
    if (depth === 0) return evaluateBoard(board, aiColor)

    const turn: Stone = maximizing ? aiColor : opp
    const width = depth >= 3 ? 10 : 8
    const moves = getCandidates(board, turn, width)
    if (!moves.length) return 0

    if (maximizing) {
      let bestVal = -Infinity
      for (const m of moves) {
        board[m] = turn
        const isW = checkWinAt(board, Math.floor(m / SIZE), m % SIZE, turn)
        const val = isW ? 900_000 + depth * 1000 : alphabeta(depth - 1, alpha, beta, false)
        board[m] = 0
        if (val > bestVal) bestVal = val
        if (bestVal > alpha) alpha = bestVal
        if (beta <= alpha || aborted) break
      }
      return bestVal
    } else {
      let bestVal = Infinity
      for (const m of moves) {
        board[m] = turn
        const isW = checkWinAt(board, Math.floor(m / SIZE), m % SIZE, turn)
        const val = isW ? -900_000 - depth * 1000 : alphabeta(depth - 1, alpha, beta, true)
        board[m] = 0
        if (val < bestVal) bestVal = val
        if (bestVal < beta) beta = bestVal
        if (beta <= alpha || aborted) break
      }
      return bestVal
    }
  }

  // Iterative deepening within time budget
  let bestMove = cands[0]
  for (let d = 2; d <= maxDepth; d++) {
    aborted = false
    let curBest = bestMove
    let curBestVal = -Infinity
    let alpha = -Infinity
    const beta = Infinity

    for (const m of cands) {
      board[m] = aiColor
      const val = alphabeta(d - 1, alpha, beta, false)
      board[m] = 0
      if (aborted) break
      if (val > curBestVal) {
        curBestVal = val
        curBest = m
      }
      if (curBestVal > alpha) alpha = curBestVal
    }

    if (!aborted) {
      bestMove = curBest
      if (curBestVal > 500_000) break
    } else {
      break
    }
  }

  return bestMove
}

export function mountGomoku(root: HTMLElement): () => void {
  const PAD = 24
  const CELL = 32
  const W = PAD * 2 + CELL * (SIZE - 1)

  const DIFF_KEY = 'mdr_arc_gmk_diff'
  const SIDE_KEY = 'mdr_arc_gmk_side'
  let savedDiff: Difficulty = 'med'
  let savedSide: Stone = 1
  try {
    const rd = localStorage.getItem(DIFF_KEY)
    if (rd === 'easy' || rd === 'med' || rd === 'hard') savedDiff = rd
    const rs = localStorage.getItem(SIDE_KEY)
    if (rs === '1' || rs === '2') savedSide = Number(rs) as Stone
  } catch {
    // ignore
  }

  let board = new Uint8Array(SIZE * SIZE)
  let moves: number[] = []
  let diff: Difficulty = savedDiff
  let humanColor: Stone = savedSide
  let turn: Stone = 1
  let winner: Stone | 0 = 0
  let thinking = false
  let hoverIdx = -1
  let aiTimer = 0

  root.innerHTML = `
    <div class="arc-stage">
      <div class="arc-toolbar" style="max-width:${W}px">
        <div class="mdr-segmented" id="gmk-diff">
          <button class="${diff === 'easy' ? 'active' : ''}" data-d="easy">${L('简单', 'Easy')}</button>
          <button class="${diff === 'med' ? 'active' : ''}" data-d="med">${L('中等', 'Medium')}</button>
          <button class="${diff === 'hard' ? 'active' : ''}" data-d="hard">${L('困难 AI', 'Hard AI')}</button>
        </div>
        <div class="mdr-row">
          <span class="mdr-pill" id="gmk-status">${L('黑棋先行', 'Black to move')}</span>
          <button class="mdr-btn arc-soft-btn mdr-btn-sm" id="gmk-side">${L('执白', 'Play White')}</button>
          <button class="mdr-icon-btn" id="gmk-undo" title="${L('悔棋', 'Undo')}" aria-label="${L('悔棋', 'Undo')}">${ARC_ICONS.undo}</button>
          <button class="mdr-icon-btn arc-new-btn" id="gmk-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
        </div>
      </div>
      <canvas class="arc-canvas" id="gmk-canvas" width="${W}" height="${W}" style="cursor:pointer;width:${W}px;max-width:100%;aspect-ratio:1/1;height:auto"></canvas>
    </div>
  `

  const canvas = root.querySelector<HTMLCanvasElement>('#gmk-canvas')!
  const statusEl = root.querySelector<HTMLElement>('#gmk-status')!
  const sideBtn = root.querySelector<HTMLButtonElement>('#gmk-side')!

  const updateStatus = () => {
    if (winner === 1) statusEl.textContent = L('黑棋胜！', 'Black Wins!')
    else if (winner === 2) statusEl.textContent = L('白棋胜！', 'White Wins!')
    else if (moves.length === SIZE * SIZE) statusEl.textContent = L('和棋', 'Draw')
    else if (thinking) statusEl.textContent = L('AI 思考中…', 'AI thinking…')
    else statusEl.textContent = turn === humanColor ? L('轮到你落子', 'Your turn') : L('AI 回合', 'AI turn')
  }

  const draw = () => {
    const { ctx } = sizeHiDpiCanvas(canvas, W, W, { lockCssSize: false })
    const isDark = document.documentElement.dataset.theme === 'dark'
    ctx.fillStyle = isDark ? '#2b241b' : '#e8cfa6'
    ctx.fillRect(0, 0, W, W)

    // Grid lines
    ctx.strokeStyle = isDark ? 'rgba(255,235,205,0.28)' : 'rgba(56,38,16,0.45)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let i = 0; i < SIZE; i++) {
      const p = PAD + i * CELL
      ctx.moveTo(PAD, p)
      ctx.lineTo(W - PAD, p)
      ctx.moveTo(p, PAD)
      ctx.lineTo(p, W - PAD)
    }
    ctx.stroke()

    // Star points (天元 & 星位)
    ctx.fillStyle = isDark ? 'rgba(255,235,205,0.55)' : 'rgba(56,38,16,0.75)'
    for (const [r, c] of [
      [3, 3], [3, 11], [7, 7], [11, 3], [11, 11],
    ]) {
      ctx.beginPath()
      ctx.arc(PAD + c * CELL, PAD + r * CELL, 3.5, 0, Math.PI * 2)
      ctx.fill()
    }

    // Hover preview
    if (hoverIdx >= 0 && board[hoverIdx] === 0 && !winner && !thinking && turn === humanColor) {
      const hr = Math.floor(hoverIdx / SIZE)
      const hc = hoverIdx % SIZE
      ctx.globalAlpha = 0.35
      ctx.fillStyle = humanColor === 1 ? '#111' : '#fff'
      ctx.beginPath()
      ctx.arc(PAD + hc * CELL, PAD + hr * CELL, CELL * 0.42, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha = 1
    }

    // Stones
    const lastMove = moves[moves.length - 1] ?? -1
    for (let i = 0; i < SIZE * SIZE; i++) {
      const s = board[i]
      if (!s) continue
      const r = Math.floor(i / SIZE)
      const c = i % SIZE
      const x = PAD + c * CELL
      const y = PAD + r * CELL
      const rad = CELL * 0.43

      const grad = ctx.createRadialGradient(x - rad * 0.3, y - rad * 0.3, rad * 0.1, x, y, rad)
      if (s === 1) {
        grad.addColorStop(0, '#555')
        grad.addColorStop(1, '#111')
      } else {
        grad.addColorStop(0, '#ffffff')
        grad.addColorStop(1, '#cfcfcf')
      }
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y, rad, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = s === 1 ? '#000' : '#999'
      ctx.lineWidth = 0.8
      ctx.stroke()

      if (i === lastMove) {
        ctx.fillStyle = s === 1 ? '#8ab4f8' : '#d93025'
        ctx.beginPath()
        ctx.arc(x, y, 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

  const triggerAi = () => {
    const aiColor: Stone = humanColor === 1 ? 2 : 1
    if (winner || turn !== aiColor) return
    thinking = true
    updateStatus()
    window.clearTimeout(aiTimer)
    aiTimer = window.setTimeout(() => {
      const idx = chooseAiMove(board, aiColor, diff)
      thinking = false
      if (board[idx] === 0 && !winner) {
        board[idx] = aiColor
        moves.push(idx)
        if (checkWinAt(board, Math.floor(idx / SIZE), idx % SIZE, aiColor)) {
          winner = aiColor
        } else {
          turn = humanColor
        }
      }
      updateStatus()
      draw()
    }, 24)
  }

  const reset = () => {
    window.clearTimeout(aiTimer)
    board = new Uint8Array(SIZE * SIZE)
    moves = []
    turn = 1
    winner = 0
    thinking = false
    sideBtn.textContent = humanColor === 1 ? L('换执白', 'Play White') : L('换执黑', 'Play Black')
    updateStatus()
    draw()
    if (humanColor === 2) triggerAi()
  }

  const cellFromEvent = (e: PointerEvent): number => {
    const { x, y } = getCanvasPointerPos(canvas, e, W, W)
    const c = Math.round((x - PAD) / CELL)
    const r = Math.round((y - PAD) / CELL)
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return -1
    return r * SIZE + c
  }

  canvas.addEventListener('pointermove', (e) => {
    const idx = cellFromEvent(e)
    if (idx !== hoverIdx) {
      hoverIdx = idx
      draw()
    }
  })
  canvas.addEventListener('pointerleave', () => {
    hoverIdx = -1
    draw()
  })
  canvas.addEventListener('click', (e) => {
    if (winner || thinking || turn !== humanColor) return
    const idx = cellFromEvent(e as unknown as PointerEvent)
    if (idx < 0 || board[idx] !== 0) return
    board[idx] = humanColor
    moves.push(idx)
    if (checkWinAt(board, Math.floor(idx / SIZE), idx % SIZE, humanColor)) {
      winner = humanColor
      updateStatus()
      draw()
    } else {
      turn = humanColor === 1 ? 2 : 1
      draw()
      triggerAi()
    }
  })

  root.querySelectorAll<HTMLButtonElement>('#gmk-diff button').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll('#gmk-diff button').forEach((x) => x.classList.remove('active'))
      b.classList.add('active')
      diff = b.dataset.d as Difficulty
      try {
        localStorage.setItem(DIFF_KEY, diff)
      } catch {
        // ignore
      }
    })
  })
  sideBtn.addEventListener('click', () => {
    humanColor = humanColor === 1 ? 2 : 1
    try {
      localStorage.setItem(SIDE_KEY, String(humanColor))
    } catch {
      // ignore
    }
    reset()
  })
  root.querySelector('#gmk-undo')?.addEventListener('click', () => {
    if (thinking || moves.length === 0) return
    // Undo back to human's turn (2 plies if AI already replied)
    const popCount = winner ? 1 : moves.length >= 2 ? 2 : 1
    for (let k = 0; k < popCount && moves.length; k++) {
      const m = moves.pop()!
      board[m] = 0
    }
    winner = 0
    turn = humanColor
    updateStatus()
    draw()
  })
  root.querySelector('#gmk-new')?.addEventListener('click', reset)

  const stopGmkObs = observeHiDpiCanvas(canvas, draw)
  reset()
  return () => {
    stopGmkObs()
    window.clearTimeout(aiTimer)
  }
}
