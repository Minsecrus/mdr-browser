import { getLocale } from '@shared/index'
import { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas } from '@shared/canvas-hidpi'
import { ARC_ICONS } from './icons'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

// ── 5. Tetris (SRS Rotation + Wall Kicks + Ghost + Hold + Next Queue + Hard Drop) ──

type PieceId = 'I' | 'O' | 'T' | 'S' | 'Z' | 'J' | 'L'

const TET_COLORS: Record<PieceId, string> = {
  I: '#00acc1',
  O: '#f9a825',
  T: '#8e24aa',
  S: '#2e7d32',
  Z: '#d32f2f',
  J: '#1565c0',
  L: '#ef6c00',
}

// Base 4x4/3x3 coordinates at rotation 0 (SRS spawn orientation)
const SHAPES: Record<PieceId, [number, number][]> = {
  I: [[0, 1], [1, 1], [2, 1], [3, 1]],
  O: [[1, 0], [2, 0], [1, 1], [2, 1]],
  T: [[1, 0], [0, 1], [1, 1], [2, 1]],
  S: [[1, 0], [2, 0], [0, 1], [1, 1]],
  Z: [[0, 0], [1, 0], [1, 1], [2, 1]],
  J: [[0, 0], [0, 1], [1, 1], [2, 1]],
  L: [[2, 0], [0, 1], [1, 1], [2, 1]],
}

const SRS_JLSTZ: Record<string, [number, number][]> = {
  '0>1': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '1>0': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '1>2': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '2>1': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '2>3': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '3>2': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '3>0': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '0>3': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
}

const SRS_I: Record<string, [number, number][]> = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  '1>0': [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  '2>1': [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  '3>2': [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  '0>3': [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
}

function rotatedCells(id: PieceId, rot: number): [number, number][] {
  if (id === 'O') return SHAPES.O
  const n = id === 'I' ? 4 : 3
  let pts = SHAPES[id].map(([x, y]) => [x, y] as [number, number])
  for (let r = 0; r < ((rot % 4) + 4) % 4; r++) {
    pts = pts.map(([x, y]) => [n - 1 - y, x])
  }
  return pts
}

export function mountTetris(root: HTMLElement): () => void {
  const COLS = 10
  const ROWS = 20
  const CELL = 24

  let board: (PieceId | null)[][] = []
  let bag: PieceId[] = []
  let queue: PieceId[] = []
  let hold: PieceId | null = null
  let holdUsed = false
  let cur: { id: PieceId; x: number; y: number; rot: number } = { id: 'T', x: 3, y: 0, rot: 0 }
  let score = 0
  let lines = 0
  let level = 1
  let best = Number(localStorage.getItem('mdr_arc_tet_best') || 0)
  let paused = false
  let over = false
  let rafId = 0
  let lastDrop = 0

  root.innerHTML = `
    <div class="arc-stage">
      <div class="arc-toolbar" style="max-width:540px">
        <div class="mdr-row">
          <span class="mdr-pill mdr-num" id="tet-sc">${L('分数', 'Score')}: 0</span>
          <span class="mdr-pill mdr-num" id="tet-ln">${L('消行', 'Lines')}: 0</span>
          <span class="mdr-pill mdr-num" id="tet-lv">Lv 1</span>
          <span class="mdr-pill mdr-num" id="tet-bs">${L('最高', 'Best')}: ${best}</span>
        </div>
        <div class="mdr-row">
          <button class="mdr-icon-btn" id="tet-pause" title="${L('暂停', 'Pause')}" aria-label="${L('暂停', 'Pause')}">${ARC_ICONS.pause}</button>
          <button class="mdr-icon-btn arc-new-btn" id="tet-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
        </div>
      </div>

      <div class="tet-wrap">
        <div class="tet-side">
          <div class="mdr-card-tonal" style="padding:10px;text-align:center">
            <div class="mdr-muted" style="font-size:11px;margin-bottom:6px">${L('暂存', 'HOLD')}</div>
            <canvas id="tet-hold" width="96" height="68"></canvas>
          </div>
        </div>

        <canvas class="arc-canvas" id="tet-main" width="${COLS * CELL}" height="${ROWS * CELL}"></canvas>

        <div class="tet-side">
          <div class="mdr-card-tonal" style="padding:10px;text-align:center">
            <div class="mdr-muted" style="font-size:11px;margin-bottom:6px">${L('下一个', 'NEXT')}</div>
            <canvas id="tet-next" width="96" height="250"></canvas>
          </div>
        </div>
      </div>
    </div>
  `

  const mainC = root.querySelector<HTMLCanvasElement>('#tet-main')!
  const holdC = root.querySelector<HTMLCanvasElement>('#tet-hold')!
  const nextC = root.querySelector<HTMLCanvasElement>('#tet-next')!
  const scEl = root.querySelector<HTMLElement>('#tet-sc')!
  const lnEl = root.querySelector<HTMLElement>('#tet-ln')!
  const lvEl = root.querySelector<HTMLElement>('#tet-lv')!
  const bsEl = root.querySelector<HTMLElement>('#tet-bs')!
  const pauseBtn = root.querySelector<HTMLButtonElement>('#tet-pause')!

  const syncPauseBtn = () => {
    pauseBtn.classList.toggle('active', paused)
    pauseBtn.innerHTML = paused ? ARC_ICONS.play : ARC_ICONS.pause
    pauseBtn.title = paused ? L('继续', 'Resume') : L('暂停', 'Pause')
  }

  const refillBag = () => {
    const all: PieceId[] = ['I', 'O', 'T', 'S', 'Z', 'J', 'L']
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[all[i], all[j]] = [all[j], all[i]]
    }
    bag.push(...all)
  }

  const nextPiece = (): PieceId => {
    while (queue.length < 5) {
      if (!bag.length) refillBag()
      queue.push(bag.shift()!)
    }
    const id = queue.shift()!
    if (!bag.length) refillBag()
    queue.push(bag.shift()!)
    return id
  }

  const fits = (id: PieceId, x: number, y: number, rot: number): boolean => {
    for (const [cx, cy] of rotatedCells(id, rot)) {
      const gx = x + cx
      const gy = y + cy
      if (gx < 0 || gx >= COLS || gy >= ROWS) return false
      if (gy >= 0 && board[gy][gx] !== null) return false
    }
    return true
  }

  const spawn = (forcedId?: PieceId) => {
    const id = forcedId ?? nextPiece()
    cur = { id, x: 3, y: id === 'I' ? -1 : 0, rot: 0 }
    if (!fits(cur.id, cur.x, cur.y, cur.rot)) {
      over = true
    }
  }

  const reset = () => {
    board = Array.from({ length: ROWS }, () => Array<PieceId | null>(COLS).fill(null))
    bag = []
    queue = []
    hold = null
    holdUsed = false
    score = 0
    lines = 0
    level = 1
    paused = false
    over = false
    lastDrop = performance.now()
    syncPauseBtn()
    spawn()
    updateStats()
    draw()
  }

  const updateStats = () => {
    if (score > best) {
      best = score
      localStorage.setItem('mdr_arc_tet_best', String(best))
    }
    scEl.textContent = `${L('分数', 'Score')}: ${score}`
    lnEl.textContent = `${L('消行', 'Lines')}: ${lines}`
    lvEl.textContent = `Lv ${level}`
    bsEl.textContent = `${L('最高', 'Best')}: ${best}`
  }

  const lockPiece = () => {
    for (const [cx, cy] of rotatedCells(cur.id, cur.rot)) {
      const gy = cur.y + cy
      const gx = cur.x + cx
      if (gy >= 0 && gy < ROWS && gx >= 0 && gx < COLS) board[gy][gx] = cur.id
    }
    let cleared = 0
    for (let r = ROWS - 1; r >= 0; r--) {
      if (board[r].every((c) => c !== null)) {
        board.splice(r, 1)
        board.unshift(Array<PieceId | null>(COLS).fill(null))
        cleared++
        r++
      }
    }
    if (cleared) {
      const pts = [0, 100, 300, 500, 800][cleared] ?? 800
      score += pts * level
      lines += cleared
      level = 1 + Math.floor(lines / 10)
    }
    holdUsed = false
    spawn()
    updateStats()
  }

  const rotate = (dir: 1 | -1) => {
    if (over || paused) return
    const nextRot = (cur.rot + dir + 4) % 4
    const key = `${cur.rot}>${nextRot}`
    const kicks = cur.id === 'O' ? ([[0, 0]] as [number, number][]) : cur.id === 'I' ? SRS_I[key] : SRS_JLSTZ[key]
    for (const [kx, ky] of kicks) {
      if (fits(cur.id, cur.x + kx, cur.y + ky, nextRot)) {
        cur.x += kx
        cur.y += ky
        cur.rot = nextRot
        draw()
        return
      }
    }
  }

  const doHold = () => {
    if (over || paused || holdUsed) return
    holdUsed = true
    const prev = hold
    hold = cur.id
    spawn(prev ?? undefined)
    draw()
  }

  const hardDrop = () => {
    if (over || paused) return
    let d = 0
    while (fits(cur.id, cur.x, cur.y + 1, cur.rot)) {
      cur.y++
      d++
    }
    score += d * 2
    lockPiece()
    lastDrop = performance.now()
    draw()
  }

  const drawMini = (canvas: HTMLCanvasElement, cssW: number, cssH: number, ids: (PieceId | null)[]) => {
    const { ctx, width, height } = sizeHiDpiCanvas(canvas, cssW, cssH)
    ctx.clearRect(0, 0, width, height)
    const sz = 18
    ids.forEach((id, slot) => {
      if (!id) return
      const pts = SHAPES[id]
      const minX = Math.min(...pts.map((p) => p[0]))
      const maxX = Math.max(...pts.map((p) => p[0]))
      const minY = Math.min(...pts.map((p) => p[1]))
      const ox = (width - (maxX - minX + 1) * sz) / 2
      const oy = slot * 58 + 14
      ctx.fillStyle = TET_COLORS[id]
      for (const [px, py] of pts) {
        ctx.fillRect(ox + (px - minX) * sz + 1, oy + (py - minY) * sz + 1, sz - 2, sz - 2)
      }
    })
  }

  const draw = () => {
    const logicalW = COLS * CELL
    const logicalH = ROWS * CELL
    const { ctx } = sizeHiDpiCanvas(mainC, logicalW, logicalH)
    const cs = getComputedStyle(document.documentElement)
    const bg = cs.getPropertyValue('--md-sys-color-surface-container-lowest').trim() || '#111'
    const gridCol = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#333'

    ctx.fillStyle = bg
    ctx.fillRect(0, 0, logicalW, logicalH)

    // Subtle grid
    ctx.strokeStyle = gridCol
    ctx.globalAlpha = 0.22
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = 1; x < COLS; x++) {
      ctx.moveTo(x * CELL, 0)
      ctx.lineTo(x * CELL, ROWS * CELL)
    }
    for (let y = 1; y < ROWS; y++) {
      ctx.moveTo(0, y * CELL)
      ctx.lineTo(COLS * CELL, y * CELL)
    }
    ctx.stroke()
    ctx.globalAlpha = 1

    const drawCell = (gx: number, gy: number, color: string, alpha = 1) => {
      if (gy < 0) return
      ctx.globalAlpha = alpha
      ctx.fillStyle = color
      ctx.fillRect(gx * CELL + 1.5, gy * CELL + 1.5, CELL - 3, CELL - 3)
      ctx.globalAlpha = 1
    }

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const id = board[r][c]
        if (id) drawCell(c, r, TET_COLORS[id])
      }
    }

    // Ghost piece
    let gy = cur.y
    while (fits(cur.id, cur.x, gy + 1, cur.rot)) gy++
    for (const [cx, cy] of rotatedCells(cur.id, cur.rot)) {
      drawCell(cur.x + cx, gy + cy, TET_COLORS[cur.id], 0.24)
    }

    // Active piece
    for (const [cx, cy] of rotatedCells(cur.id, cur.rot)) {
      drawCell(cur.x + cx, cur.y + cy, TET_COLORS[cur.id], 1)
    }

    if (over || paused) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(0, 0, logicalW, logicalH)
      ctx.fillStyle = '#fff'
      ctx.font = resolveCanvasFont('ui', 20, 700)
      ctx.textAlign = 'center'
      ctx.fillText(over ? 'GAME OVER' : 'PAUSED', logicalW / 2, logicalH / 2)
    }

    drawMini(holdC, 96, 68, [hold])
    drawMini(nextC, 96, 250, queue.slice(0, 4))
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'p' || e.key === 'P') {
      paused = !paused
      syncPauseBtn()
      draw()
      return
    }
    if (over || paused) return
    if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', ' '].includes(e.key)) e.preventDefault()
    if (e.key === 'ArrowLeft' && fits(cur.id, cur.x - 1, cur.y, cur.rot)) {
      cur.x--
      draw()
    } else if (e.key === 'ArrowRight' && fits(cur.id, cur.x + 1, cur.y, cur.rot)) {
      cur.x++
      draw()
    } else if (e.key === 'ArrowDown') {
      if (fits(cur.id, cur.x, cur.y + 1, cur.rot)) {
        cur.y++
        score++
        lastDrop = performance.now()
        updateStats()
        draw()
      }
    } else if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'x') {
      rotate(1)
    } else if (e.key.toLowerCase() === 'z') {
      rotate(-1)
    } else if (e.key === ' ') {
      hardDrop()
    } else if (e.key.toLowerCase() === 'c' || e.key === 'Shift') {
      doHold()
    }
  }

  const loop = (now: number) => {
    const interval = Math.max(95, 760 - (level - 1) * 65)
    if (!over && !paused && now - lastDrop >= interval) {
      lastDrop = now
      if (fits(cur.id, cur.x, cur.y + 1, cur.rot)) {
        cur.y++
      } else {
        lockPiece()
      }
      draw()
    }
    rafId = requestAnimationFrame(loop)
  }

  pauseBtn.addEventListener('click', () => {
    paused = !paused
    syncPauseBtn()
    draw()
  })
  root.querySelector('#tet-new')?.addEventListener('click', reset)
  window.addEventListener('keydown', onKey)

  const stopTetObs = observeHiDpiCanvas(mainC, draw)
  reset()
  rafId = requestAnimationFrame(loop)
  return () => {
    stopTetObs()
    cancelAnimationFrame(rafId)
    window.removeEventListener('keydown', onKey)
  }
}

// ── 6. Snake (Crisp Grid + Wrap/Wall Toggle + High Score) ───────────────────

export function mountSnake(root: HTMLElement): () => void {
  const N = 20
  const CELL = 21
  const WRAP_KEY = 'mdr_arc_snake_wrap'
  let wrap = localStorage.getItem(WRAP_KEY) === '1'
  let snake: [number, number][] = []
  let dir: [number, number] = [1, 0]
  let dirQueue: [number, number][] = []
  let food: [number, number] = [12, 10]
  let score = 0
  let best = Number(localStorage.getItem('mdr_arc_snake_best') || 0)
  let over = false
  let timer = 0

  root.innerHTML = `
    <div class="arc-stage">
      <div class="arc-toolbar" style="max-width:${N * CELL}px">
        <div class="mdr-row">
          <span class="mdr-pill mdr-num" id="snk-sc">${L('分数', 'Score')}: 0</span>
          <span class="mdr-pill mdr-num" id="snk-bs">${L('最高', 'Best')}: ${best}</span>
        </div>
        <div class="mdr-row">
          <label class="mdr-row" style="gap:6px;font-size:12.5px">
            <span>${L('穿墙', 'Wrap')}</span>
            <input class="mdr-switch" type="checkbox" id="snk-wrap" ${wrap ? 'checked' : ''} />
          </label>
          <button class="mdr-icon-btn arc-new-btn" id="snk-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
        </div>
      </div>
      <canvas class="arc-canvas" id="snk-canvas" width="${N * CELL}" height="${N * CELL}" style="width:${N * CELL}px;max-width:100%;aspect-ratio:1/1;height:auto"></canvas>
    </div>
  `

  const canvas = root.querySelector<HTMLCanvasElement>('#snk-canvas')!
  const scEl = root.querySelector<HTMLElement>('#snk-sc')!
  const bsEl = root.querySelector<HTMLElement>('#snk-bs')!

  const spawnFood = () => {
    const occupied = new Set(snake.map(([x, y]) => `${x},${y}`))
    const free: [number, number][] = []
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (!occupied.has(`${x},${y}`)) free.push([x, y])
      }
    }
    if (free.length) food = free[Math.floor(Math.random() * free.length)]
  }

  const draw = () => {
    const boardSize = N * CELL
    const { ctx } = sizeHiDpiCanvas(canvas, boardSize, boardSize, { lockCssSize: false })
    const cs = getComputedStyle(document.documentElement)
    const bg = cs.getPropertyValue('--md-sys-color-surface-container-lowest').trim() || '#111'
    const primary = cs.getPropertyValue('--md-sys-color-primary').trim() || '#0b57d0'
    const err = cs.getPropertyValue('--md-sys-color-error').trim() || '#d93025'
    const outline = cs.getPropertyValue('--md-sys-color-outline-variant').trim() || '#333'

    ctx.fillStyle = bg
    ctx.fillRect(0, 0, boardSize, boardSize)

    // Subtle grid
    ctx.strokeStyle = outline
    ctx.globalAlpha = 0.16
    ctx.beginPath()
    for (let i = 1; i < N; i++) {
      ctx.moveTo(i * CELL, 0)
      ctx.lineTo(i * CELL, N * CELL)
      ctx.moveTo(0, i * CELL)
      ctx.lineTo(N * CELL, i * CELL)
    }
    ctx.stroke()
    ctx.globalAlpha = 1

    // Food
    ctx.fillStyle = err
    ctx.beginPath()
    ctx.arc(food[0] * CELL + CELL / 2, food[1] * CELL + CELL / 2, CELL * 0.36, 0, Math.PI * 2)
    ctx.fill()

    // Snake
    snake.forEach(([x, y], idx) => {
      ctx.fillStyle = primary
      ctx.globalAlpha = idx === 0 ? 1 : Math.max(0.45, 1 - idx * 0.018)
      ctx.beginPath()
      ctx.roundRect(x * CELL + 2, y * CELL + 2, CELL - 4, CELL - 4, idx === 0 ? 6 : 4)
      ctx.fill()
    })
    ctx.globalAlpha = 1

    if (over) {
      ctx.fillStyle = 'rgba(0,0,0,0.52)'
      ctx.fillRect(0, 0, boardSize, boardSize)
      ctx.fillStyle = '#fff'
      ctx.font = resolveCanvasFont('ui', 20, 700)
      ctx.textAlign = 'center'
      ctx.fillText(`GAME OVER · ${score}`, boardSize / 2, boardSize / 2)
    }
  }

  const step = () => {
    if (over) return
    if (dirQueue.length) dir = dirQueue.shift()!
    let nx = snake[0][0] + dir[0]
    let ny = snake[0][1] + dir[1]
    if (wrap) {
      nx = (nx + N) % N
      ny = (ny + N) % N
    } else if (nx < 0 || nx >= N || ny < 0 || ny >= N) {
      over = true
      draw()
      return
    }
    const ate = nx === food[0] && ny === food[1]
    const bodyCheck = ate ? snake : snake.slice(0, -1)
    if (bodyCheck.some(([x, y]) => x === nx && y === ny)) {
      over = true
      draw()
      return
    }
    snake.unshift([nx, ny])
    if (ate) {
      score++
      if (score > best) {
        best = score
        localStorage.setItem('mdr_arc_snake_best', String(best))
      }
      scEl.textContent = `${L('分数', 'Score')}: ${score}`
      bsEl.textContent = `${L('最高', 'Best')}: ${best}`
      spawnFood()
    } else {
      snake.pop()
    }
    draw()
  }

  const reset = () => {
    window.clearInterval(timer)
    snake = [
      [10, 10],
      [9, 10],
      [8, 10],
    ]
    dir = [1, 0]
    dirQueue = []
    score = 0
    over = false
    scEl.textContent = `${L('分数', 'Score')}: 0`
    spawnFood()
    draw()
    timer = window.setInterval(step, 105)
  }

  const queueDir = (nd: [number, number]) => {
    const last = dirQueue.length ? dirQueue[dirQueue.length - 1] : dir
    if (last[0] + nd[0] === 0 && last[1] + nd[1] === 0) return
    if (last[0] === nd[0] && last[1] === nd[1]) return
    if (dirQueue.length < 2) dirQueue.push(nd)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'w') {
      e.preventDefault()
      queueDir([0, -1])
    } else if (e.key === 'ArrowDown' || e.key.toLowerCase() === 's') {
      e.preventDefault()
      queueDir([0, 1])
    } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'a') {
      e.preventDefault()
      queueDir([-1, 0])
    } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'd') {
      e.preventDefault()
      queueDir([1, 0])
    }
  }

  root.querySelector<HTMLInputElement>('#snk-wrap')?.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    wrap = input.checked
    try {
      localStorage.setItem(WRAP_KEY, wrap ? '1' : '0')
    } catch {
      // ignore storage errors
    }
    input.blur()
  })
  root.querySelector('#snk-new')?.addEventListener('click', reset)
  window.addEventListener('keydown', onKey)
  const stopSnakeObs = observeHiDpiCanvas(canvas, draw)
  reset()

  return () => {
    stopSnakeObs()
    window.clearInterval(timer)
    window.removeEventListener('keydown', onKey)
  }
}
