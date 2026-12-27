import { getLocale, showToast } from '@shared/index'
import { ARC_ICONS } from './icons'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

// ── 2. 2048 (Smooth tiles + Undo + Best Score) ──────────────────────────────

const TILE_COLORS: Record<number, [string, string]> = {
  0: ['var(--md-sys-color-surface-container)', 'transparent'],
  2: ['#e8eef9', '#1f2937'],
  4: ['#d3e3fd', '#1a2c4e'],
  8: ['#a8c7fa', '#072452'],
  16: ['#7cacf8', '#ffffff'],
  32: ['#4c8df6', '#ffffff'],
  64: ['#1b6ef3', '#ffffff'],
  128: ['#9c6ade', '#ffffff'],
  256: ['#7c4dff', '#ffffff'],
  512: ['#e37400', '#ffffff'],
  1024: ['#d93025', '#ffffff'],
  2048: ['#146c2e', '#ffffff'],
}

export function mount2048(root: HTMLElement): () => void {
  let grid = Array(16).fill(0) as number[]
  let score = 0
  let best = Number(localStorage.getItem('mdr_arc_2048_best') || 0)
  let history: { grid: number[]; score: number }[] = []
  let spawnedIdx = -1
  let over = false

  const spawn = () => {
    const empty: number[] = []
    grid.forEach((v, i) => {
      if (v === 0) empty.push(i)
    })
    if (!empty.length) return
    spawnedIdx = empty[Math.floor(Math.random() * empty.length)]
    grid[spawnedIdx] = Math.random() < 0.9 ? 2 : 4
  }

  const canMove = (): boolean => {
    if (grid.includes(0)) return true
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const v = grid[r * 4 + c]
        if (c < 3 && grid[r * 4 + c + 1] === v) return true
        if (r < 3 && grid[(r + 1) * 4 + c] === v) return true
      }
    }
    return false
  }

  const reset = () => {
    grid = Array(16).fill(0)
    score = 0
    history = []
    over = false
    spawn()
    spawn()
    render()
  }

  const slideLine = (line: number[]): { out: number[]; gained: number } => {
    const nz = line.filter((x) => x !== 0)
    const out: number[] = []
    let gained = 0
    for (let i = 0; i < nz.length; i++) {
      if (i + 1 < nz.length && nz[i] === nz[i + 1]) {
        const m = nz[i] * 2
        out.push(m)
        gained += m
        i++
      } else {
        out.push(nz[i])
      }
    }
    while (out.length < 4) out.push(0)
    return { out, gained }
  }

  const move = (dir: 'L' | 'R' | 'U' | 'D') => {
    if (over) return
    const prev = [...grid]
    const prevScore = score
    let gainedTotal = 0

    for (let k = 0; k < 4; k++) {
      const idxs =
        dir === 'L'
          ? [k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 3]
          : dir === 'R'
            ? [k * 4 + 3, k * 4 + 2, k * 4 + 1, k * 4]
            : dir === 'U'
              ? [k, 4 + k, 8 + k, 12 + k]
              : [12 + k, 8 + k, 4 + k, k]
      const { out, gained } = slideLine(idxs.map((i) => grid[i]))
      gainedTotal += gained
      idxs.forEach((i, j) => {
        grid[i] = out[j]
      })
    }

    const changed = grid.some((v, i) => v !== prev[i])
    if (!changed) return

    history.push({ grid: prev, score: prevScore })
    if (history.length > 20) history.shift()
    score += gainedTotal
    if (score > best) {
      best = score
      localStorage.setItem('mdr_arc_2048_best', String(best))
    }
    spawn()
    over = !canMove()
    render()
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'a') {
      e.preventDefault()
      move('L')
    } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'd') {
      e.preventDefault()
      move('R')
    } else if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'w') {
      e.preventDefault()
      move('U')
    } else if (e.key === 'ArrowDown' || e.key.toLowerCase() === 's') {
      e.preventDefault()
      move('D')
    }
  }

  const render = () => {
    root.innerHTML = `
      <div class="arc-stage">
        <div class="arc-toolbar" style="max-width:380px">
          <div class="mdr-row">
            <span class="mdr-pill mdr-num">${L('分数', 'Score')}: ${score}</span>
            <span class="mdr-pill mdr-num">${L('最高', 'Best')}: ${best}</span>
          </div>
          <div class="mdr-row">
            <button class="mdr-icon-btn" id="g2048-undo" title="${L('撤销', 'Undo')}" aria-label="${L('撤销', 'Undo')}" ${history.length ? '' : 'disabled'}>${ARC_ICONS.undo}</button>
            <button class="mdr-icon-btn arc-new-btn" id="g2048-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
          </div>
        </div>
        <div class="g2048-board" id="g2048-board">
          ${grid
            .map((v, i) => {
              const [bg, fg] = TILE_COLORS[Math.min(2048, v)] ?? ['#146c2e', '#fff']
              const fs = v >= 1024 ? '20px' : v >= 128 ? '23px' : '26px'
              return `<div class="g2048-tile mdr-num ${i === spawnedIdx ? 'pop' : ''}" style="background:${bg};color:${fg};font-size:${fs}">${v || ''}</div>`
            })
            .join('')}
        </div>
        ${over ? `<div class="mdr-muted" style="font-size:12px">${L('无路可走 — 点击新局或撤销', 'Game Over — New or Undo')}</div>` : ''}
      </div>
    `
    root.querySelector('#g2048-undo')?.addEventListener('click', () => {
      const last = history.pop()
      if (!last) return
      grid = last.grid
      score = last.score
      over = false
      spawnedIdx = -1
      render()
    })
    root.querySelector('#g2048-new')?.addEventListener('click', reset)

    const boardEl = root.querySelector<HTMLElement>('#g2048-board')!
    let sx = 0
    let sy = 0
    boardEl.addEventListener('pointerdown', (e) => {
      sx = e.clientX
      sy = e.clientY
    })
    boardEl.addEventListener('pointerup', (e) => {
      const dx = e.clientX - sx
      const dy = e.clientY - sy
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return
      if (Math.abs(dx) > Math.abs(dy)) move(dx > 0 ? 'R' : 'L')
      else move(dy > 0 ? 'D' : 'U')
    })
  }

  window.addEventListener('keydown', onKey)
  reset()
  return () => window.removeEventListener('keydown', onKey)
}

// ── 3. Sudoku (Unique-Solution Generator + Pencil Notes + Conflict Check) ───

function isValidSudoku(b: Uint8Array, idx: number, val: number): boolean {
  const r = Math.floor(idx / 9)
  const c = idx % 9
  for (let i = 0; i < 9; i++) {
    if (b[r * 9 + i] === val || b[i * 9 + c] === val) return false
  }
  const br = Math.floor(r / 3) * 3
  const bc = Math.floor(c / 3) * 3
  for (let dr = 0; dr < 3; dr++) {
    for (let dc = 0; dc < 3; dc++) {
      if (b[(br + dr) * 9 + (bc + dc)] === val) return false
    }
  }
  return true
}

function solveSudokuCount(b: Uint8Array, limit = 2): number {
  let emptyIdx = -1
  for (let i = 0; i < 81; i++) {
    if (b[i] === 0) {
      emptyIdx = i
      break
    }
  }
  if (emptyIdx === -1) return 1
  let total = 0
  for (let v = 1; v <= 9; v++) {
    if (isValidSudoku(b, emptyIdx, v)) {
      b[emptyIdx] = v
      total += solveSudokuCount(b, limit - total)
      b[emptyIdx] = 0
      if (total >= limit) return total
    }
  }
  return total
}

function generateUniqueSudoku(targetRemove: number): { puzzle: Uint8Array; solution: Uint8Array } {
  const sol = new Uint8Array(81)
  const fill = (idx: number): boolean => {
    if (idx === 81) return true
    const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    for (let i = 8; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[nums[i], nums[j]] = [nums[j], nums[i]]
    }
    for (const v of nums) {
      if (isValidSudoku(sol, idx, v)) {
        sol[idx] = v
        if (fill(idx + 1)) return true
        sol[idx] = 0
      }
    }
    return false
  }
  fill(0)

  const puzzle = new Uint8Array(sol)
  const order = Array.from({ length: 81 }, (_, i) => i)
  for (let i = 80; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }

  let removed = 0
  for (const idx of order) {
    if (removed >= targetRemove) break
    const bak = puzzle[idx]
    puzzle[idx] = 0
    if (solveSudokuCount(new Uint8Array(puzzle), 2) === 1) {
      removed++
    } else {
      puzzle[idx] = bak
    }
  }
  return { puzzle, solution: sol }
}

export function mountSudoku(root: HTMLElement): () => void {
  const DIFF_KEY = 'mdr_arc_sdk_diff'
  const PENCIL_KEY = 'mdr_arc_sdk_pencil'
  let savedDiff: 'easy' | 'med' | 'hard' = 'easy'
  let savedPencil = false
  try {
    const rawDiff = localStorage.getItem(DIFF_KEY)
    if (rawDiff === 'easy' || rawDiff === 'med' || rawDiff === 'hard') savedDiff = rawDiff
    savedPencil = localStorage.getItem(PENCIL_KEY) === '1'
  } catch {
    // ignore
  }
  let diff: 'easy' | 'med' | 'hard' = savedDiff
  let given = new Uint8Array(81)
  let board = new Uint8Array(81)
  let solution = new Uint8Array(81)
  let notes: Set<number>[] = Array.from({ length: 81 }, () => new Set<number>())
  let selected = -1
  let pencilMode = savedPencil
  let solved = false

  const newGame = (d = diff) => {
    diff = d
    try {
      localStorage.setItem(DIFF_KEY, diff)
    } catch {
      // ignore
    }
    const rem = d === 'easy' ? 36 : d === 'med' ? 46 : 53
    const gen = generateUniqueSudoku(rem)
    given = new Uint8Array(gen.puzzle)
    board = new Uint8Array(gen.puzzle)
    solution = new Uint8Array(gen.solution)
    notes = Array.from({ length: 81 }, () => new Set<number>())
    selected = -1
    solved = false
    render()
  }

  const hasConflict = (idx: number): boolean => {
    const v = board[idx]
    if (!v) return false
    const r = Math.floor(idx / 9)
    const c = idx % 9
    for (let i = 0; i < 9; i++) {
      if (r * 9 + i !== idx && board[r * 9 + i] === v) return true
      if (i * 9 + c !== idx && board[i * 9 + c] === v) return true
    }
    const br = Math.floor(r / 3) * 3
    const bc = Math.floor(c / 3) * 3
    for (let dr = 0; dr < 3; dr++) {
      for (let dc = 0; dc < 3; dc++) {
        const k = (br + dr) * 9 + (bc + dc)
        if (k !== idx && board[k] === v) return true
      }
    }
    return false
  }

  const inputDigit = (d: number) => {
    if (selected < 0 || given[selected] || solved) return
    if (d === 0) {
      board[selected] = 0
      notes[selected].clear()
    } else if (pencilMode) {
      board[selected] = 0
      if (notes[selected].has(d)) notes[selected].delete(d)
      else notes[selected].add(d)
    } else {
      board[selected] = d
      notes[selected].clear()
      // Auto-prune peer pencil marks
      const r = Math.floor(selected / 9)
      const c = selected % 9
      const br = Math.floor(r / 3) * 3
      const bc = Math.floor(c / 3) * 3
      for (let i = 0; i < 9; i++) {
        notes[r * 9 + i].delete(d)
        notes[i * 9 + c].delete(d)
      }
      for (let dr = 0; dr < 3; dr++) {
        for (let dc = 0; dc < 3; dc++) {
          notes[(br + dr) * 9 + (bc + dc)].delete(d)
        }
      }
      // Check win
      if (board.every((v, i) => v === solution[i])) {
        solved = true
        showToast(L('数独完成！', 'Sudoku Solved!'))
      }
    }
    render()
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key >= '1' && e.key <= '9') inputDigit(Number(e.key))
    else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') inputDigit(0)
    else if (e.key.toLowerCase() === 'n') {
      pencilMode = !pencilMode
      try {
        localStorage.setItem(PENCIL_KEY, pencilMode ? '1' : '0')
      } catch {
        // ignore
      }
      render()
    } else if (selected >= 0 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      let r = Math.floor(selected / 9)
      let c = selected % 9
      if (e.key === 'ArrowUp') r = (r + 8) % 9
      if (e.key === 'ArrowDown') r = (r + 1) % 9
      if (e.key === 'ArrowLeft') c = (c + 8) % 9
      if (e.key === 'ArrowRight') c = (c + 1) % 9
      selected = r * 9 + c
      render()
    }
  }

  const render = () => {
    const selVal = selected >= 0 ? board[selected] : 0
    const sr = selected >= 0 ? Math.floor(selected / 9) : -1
    const sc = selected >= 0 ? selected % 9 : -1

    const cells = Array.from({ length: 81 }, (_, i) => {
      const r = Math.floor(i / 9)
      const c = i % 9
      const cls: string[] = ['sdk-cell']
      if (c === 2 || c === 5) cls.push('br')
      if (r === 2 || r === 5) cls.push('bb')
      if (given[i]) cls.push('given')
      if (i === selected) cls.push('sel')
      else if (selVal && board[i] === selVal) cls.push('same')
      else if (selected >= 0 && (r === sr || c === sc || (Math.floor(r / 3) === Math.floor(sr / 3) && Math.floor(c / 3) === Math.floor(sc / 3)))) {
        cls.push('peer')
      }
      if (hasConflict(i)) cls.push('conflict')

      const inner = board[i]
        ? String(board[i])
        : notes[i].size
          ? `<div class="sdk-notes">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<span>${notes[i].has(d) ? d : ''}</span>`).join('')}</div>`
          : ''
      return `<button class="${cls.join(' ')}" data-si="${i}">${inner}</button>`
    }).join('')

    root.innerHTML = `
      <div class="arc-stage">
        <div class="arc-toolbar" style="max-width:460px">
          <div class="mdr-segmented" id="sdk-diff">
            <button class="${diff === 'easy' ? 'active' : ''}" data-d="easy">${L('简单', 'Easy')}</button>
            <button class="${diff === 'med' ? 'active' : ''}" data-d="med">${L('中等', 'Medium')}</button>
            <button class="${diff === 'hard' ? 'active' : ''}" data-d="hard">${L('困难', 'Hard')}</button>
          </div>
          <div class="mdr-row">
            <button class="mdr-icon-btn ${pencilMode ? 'active' : ''}" id="sdk-note" title="${L('笔记 (N)', 'Notes (N)')}" aria-label="${L('笔记', 'Notes')}">${ARC_ICONS.pencil}</button>
            <button class="mdr-icon-btn" id="sdk-hint" title="${L('提示', 'Hint')}" aria-label="${L('提示', 'Hint')}">${ARC_ICONS.hint}</button>
            <button class="mdr-icon-btn arc-new-btn" id="sdk-new" title="${L('新局', 'New game')}" aria-label="${L('新局', 'New game')}">${ARC_ICONS.plus}</button>
          </div>
        </div>
        <div class="sdk-board">${cells}</div>
        <div class="sdk-pad">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<button class="mdr-icon-btn arc-digit-btn mdr-num" data-dig="${d}">${d}</button>`).join('')}
          <button class="mdr-icon-btn arc-digit-btn" data-dig="0" title="${L('清除', 'Erase')}" aria-label="${L('清除', 'Erase')}">${ARC_ICONS.erase}</button>
        </div>
      </div>
    `

    root.querySelectorAll<HTMLButtonElement>('[data-si]').forEach((b) => {
      b.addEventListener('click', () => {
        selected = Number(b.dataset.si)
        render()
      })
    })
    root.querySelectorAll<HTMLButtonElement>('[data-dig]').forEach((b) => {
      b.addEventListener('click', () => inputDigit(Number(b.dataset.dig)))
    })
    root.querySelectorAll<HTMLButtonElement>('#sdk-diff button').forEach((b) => {
      b.addEventListener('click', () => newGame(b.dataset.d as 'easy' | 'med' | 'hard'))
    })
    root.querySelector('#sdk-note')?.addEventListener('click', () => {
      pencilMode = !pencilMode
      try {
        localStorage.setItem(PENCIL_KEY, pencilMode ? '1' : '0')
      } catch {
        // ignore
      }
      render()
    })
    root.querySelector('#sdk-hint')?.addEventListener('click', () => {
      const empties = Array.from({ length: 81 }, (_, i) => i).filter((i) => board[i] !== solution[i])
      if (!empties.length) return
      const pick = selected >= 0 && board[selected] !== solution[selected] ? selected : empties[Math.floor(Math.random() * empties.length)]
      selected = pick
      pencilMode = false
      inputDigit(solution[pick])
    })
    root.querySelector('#sdk-new')?.addEventListener('click', () => newGame())
  }

  window.addEventListener('keydown', onKey)
  newGame(diff)
  return () => window.removeEventListener('keydown', onKey)
}

// ── 4. Wordle (Built-in Curated 5-Letter Dictionary) ────────────────────────

const WORDLE_ANSWERS = [
  'ABOUT','ABOVE','ABUSE','ACTOR','ACUTE','ADMIT','ADOPT','ADULT','AFTER','AGAIN','AGENT','AGREE','AHEAD','ALARM','ALBUM',
  'ALERT','ALIKE','ALIVE','ALLOW','ALONE','ALONG','ALTER','AMBER','AMONG','ANGEL','ANGER','ANGLE','ANGRY','APART','APPLE',
  'APPLY','ARENA','ARGUE','ARISE','ARRAY','ASIDE','ASSET','AUDIO','AUDIT','AVOID','AWARD','AWARE','BADGE','BAKER','BASIS',
  'BEACH','BEGAN','BEGIN','BEING','BELOW','BENCH','BIRTH','BLACK','BLADE','BLAME','BLANK','BLAST','BLEED','BLEND','BLESS',
  'BLIND','BLOCK','BLOOD','BOARD','BOOST','BOOTH','BOUND','BRAIN','BRAND','BREAD','BREAK','BREED','BRICK','BRIEF','BRING',
  'BROAD','BROKE','BROWN','BUILD','BUILT','BURST','BUYER','CABIN','CABLE','CALIF','CANAL','CANDY','CARGO','CARRY','CATCH',
  'CAUSE','CHAIN','CHAIR','CHAOS','CHARM','CHART','CHASE','CHEAP','CHECK','CHEST','CHIEF','CHILD','CHILL','CHINA','CHOIR',
  'CHOSE','CIVIL','CLAIM','CLASS','CLEAN','CLEAR','CLERK','CLICK','CLIFF','CLIMB','CLOCK','CLOSE','CLOTH','CLOUD','COACH',
  'COAST','CODEC','CORAL','COUCH','COULD','COUNT','COURT','COVER','CRAFT','CRANE','CRASH','CRAWL','CRAZY','CREAM','CREEK',
  'CRIME','CRISP','CROSS','CROWD','CROWN','CRUDE','CRUSH','CURVE','CYCLE','DAILY','DANCE','DATED','DEALT','DEATH','DEBUT',
  'DEBUG','DECAY','DECOR','DELAY','DELTA','DENSE','DEPOT','DEPTH','DERBY','DEVIL','DIARY','DIGIT','DIRTY','DISCO','DITCH',
  'DIVER','DIZZY','DODGE','DOING','DONOR','DOUBT','DOUGH','DOZEN','DRAFT','DRAIN','DRAMA','DRANK','DRAWN','DREAM','DRESS',
  'DRIED','DRIFT','DRILL','DRINK','DRIVE','DRONE','DROVE','DYING','EAGER','EAGLE','EARLY','EARTH','EATEN','EATER','EBONY',
  'EIGHT','ELBOW','ELDER','ELECT','ELITE','EMAIL','EMBER','EMPTY','ENEMY','ENJOY','ENTER','ENTRY','EQUAL','EQUIP','ERROR',
  'ESSAY','ETHER','EVENT','EVERY','EXACT','EXALT','EXCEL','EXERT','EXILE','EXIST','EXTRA','FABLE','FACET','FAINT','FAITH',
  'FALSE','FANCY','FATAL','FAULT','FAUNA','FAVOR','FEAST','FENCE','FERRY','FETCH','FEVER','FIBER','FIELD','FIERY','FIFTH',
  'FIFTY','FIGHT','FINAL','FINCH','FIRST','FIXED','FLAIR','FLAKE','FLAME','FLANK','FLARE','FLASH','FLASK','FLEET','FLESH',
  'FLICK','FLING','FLINT','FLOAT','FLOCK','FLOOD','FLOOR','FLORA','FLOUR','FLUID','FLUKE','FLUNG','FLUSH','FLUTE','FOCAL',
  'FOCUS','FOGGY','FORCE','FORGE','FORTH','FORTY','FORUM','FOUND','FRAME','FRANK','FRAUD','FRESH','FRONT','FROST','FRUIT',
  'FULLY','FUNGI','FUNNY','GAMER','GAMMA','GAUGE','GENRE','GHOST','GIANT','GIVEN','GIZMO','GLADE','GLAND','GLARE','GLASS',
  'GLEAM','GLIDE','GLINT','GLOBE','GLOOM','GLORY','GLOSS','GLOVE','GLYPH','GOING','GRACE','GRADE','GRAIN','GRAND','GRANT',
  'GRAPE','GRAPH','GRASP','GRASS','GRATE','GRAVE','GRAVY','GRAZE','GREAT','GREED','GREEN','GREET','GRIEF','GRILL','GRIME',
  'GRIND','GRIPE','GROAN','GROIN','GROOM','GROPE','GROSS','GROUP','GROUT','GROVE','GROWL','GROWN','GRUEL','GRUFF','GRUNT',
  'GUARD','GUAVA','GUESS','GUEST','GUIDE','GUILD','GUILT','GUISE','GULCH','GUMMY','GUSTO','GUSTY','HABIT','HAIRY','HALVE',
  'HANDY','HAPPY','HARDY','HAREM','HARPY','HARRY','HARSH','HASTE','HASTY','HATCH','HATER','HAUNT','HAVEN','HAVOC','HAZEL',
  'HEADY','HEARD','HEART','HEATH','HEAVE','HEAVY','HEDGE','HEFTY','HEIST','HELIX','HELLO','HENCE','HERON','HILLY','HINGE',
  'HIPPO','HITCH','HOARD','HOBBY','HOIST','HOLLY','HOMER','HONEY','HONOR','HORDE','HORNY','HORSE','HOTEL','HOUND','HOUSE',
  'HOVEL','HOVER','HOWDY','HUMAN','HUMID','HUMOR','HUMPH','HUMUS','HUNCH','HUNKY','HURRY','HUSKY','HUSSY','HUTCH','HYDRO',
  'HYENA','HYPER','ICILY','ICING','IDEAL','IDIOM','IDIOT','IDLER','IGLOO','IMAGE','IMBUE','IMPEL','IMPLY','INANE','INBOX',
  'INCUR','INDEX','INEPT','INERT','INFER','INGOT','INLAY','INLET','INNER','INPUT','INTER','INTRO','IONIC','IRATE','IRONY',
  'ISLET','ISSUE','ITCHY','IVORY','JAUNT','JAZZY','JELLY','JERKY','JETTY','JEWEL','JIFFY','JOINT','JOIST','JOKER','JOLLY',
  'JOUST','JUDGE','JUICE','JUICY','JUMBO','JUMPY','JUNTA','JUROR','KAPPA','KARMA','KAYAK','KEBAB','KHAKI','KINKY','KIOSK',
  'KITTY','KNACK','KNAVE','KNEAD','KNEED','KNEEL','KNELT','KNIFE','KNOCK','KNOLL','KNOWN','KOALA','KRILL','LABEL','LABOR',
  'LADEN','LADLE','LAGER','LANCE','LANKY','LAPEL','LAPSE','LARGE','LARVA','LASSO','LATCH','LATER','LATHE','LATTE','LAUGH',
  'LAYER','LEACH','LEAFY','LEAKY','LEANT','LEAPT','LEARN','LEASE','LEASH','LEAST','LEAVE','LEDGE','LEECH','LEERY','LEFTY',
  'LEGAL','LEGGY','LEMON','LEMUR','LEPER','LEVEL','LEVER','LIBEL','LIEGE','LIGHT','LIKEN','LILAC','LIMBO','LIMIT','LINEN',
  'LINER','LINGO','LIPID','LITHE','LIVER','LIVID','LLAMA','LOAMY','LOATH','LOBBY','LOCAL','LOCUS','LODGE','LOFTY','LOGIC',
  'LOGIN','LOOPY','LOOSE','LORRY','LOSER','LOUSE','LOUSY','LOVER','LOWER','LOWLY','LOYAL','LUCID','LUCKY','LUMEN','LUMPY',
  'LUNAR','LUNCH','LUNGE','LUPUS','LURCH','LURID','LUSTY','LYING','LYMPH','LYRIC','MACAW','MACHO','MACRO','MADAM','MADLY',
  'MAFIA','MAGIC','MAGMA','MAIZE','MAJOR','MAKER','MAMBO','MAMMA','MANGA','MANGE','MANGO','MANGY','MANIA','MANIC','MANLY',
  'MANOR','MAPLE','MARCH','MARRY','MARSH','MASON','MASSE','MATCH','MATEY','MAUVE','MAXIM','MAYBE','MAYOR','MEALY','MEANT',
  'MEATY','MECCA','MEDAL','MEDIA','MEDIC','MELEE','MELON','MERCY','MERGE','MERIT','MERRY','METAL','METER','METRO','MICRO',
  'MIDGE','MIDST','MIGHT','MILKY','MIMIC','MINCE','MINER','MINIM','MINOR','MINTY','MINUS','MIRTH','MISER','MISSY','MOCHA',
  'MODAL','MODEL','MODEM','MOGUL','MOIST','MOLAR','MOLDY','MONEY','MONTH','MOODY','MOOSE','MORAL','MORON','MORPH','MOSSY',
  'MOTEL','MOTIF','MOTOR','MOTTO','MOULT','MOUND','MOUNT','MOURN','MOUSE','MOUTH','MOVER','MOVIE','MOWER','MUCKY','MUCUS',
  'MUDDY','MULCH','MUMMY','MUNCH','MURAL','MURKY','MUSHY','MUSIC','MUSKY','MUSTY','MYRRH','NADIR','NAIVE','NANNY','NASAL',
  'NASTY','NATAL','NAVAL','NAVEL','NEEDY','NEIGH','NERDY','NERVE','NEVER','NEWER','NEWLY','NICER','NICHE','NIECE','NIGHT',
  'NINJA','NINNY','NINTH','NOBLE','NOBLY','NOISE','NOISY','NOMAD','NOOSE','NORTH','NOSEY','NOTCH','NOVEL','NUDGE','NURSE',
  'NUTTY','NYLON','NYMPH','OAKEN','OBESE','OCCUR','OCEAN','OCTAL','OCTET','ODDER','ODDLY','OFFAL','OFFER','OFTEN','OLDEN',
  'OLDER','OLIVE','OMBRE','OMEGA','ONION','ONSET','OPERA','OPINE','OPIUM','OPTIC','ORBIT','ORDER','ORGAN','OTHER','OTTER',
  'OUGHT','OUNCE','OUTDO','OUTER','OUTGO','OVARY','OVATE','OVERT','OVINE','OVOID','OWING','OWNER','OXIDE','OZONE','PIXEL',
  'PLANE','PLANT','PLATE','PLAZA','PLEAD','PLUCK','PLUMB','PLUME','PLUMP','PLUSH','POESY','POINT','POISE','POKER','POLAR',
  'POLKA','POLYP','POOCH','POPPY','PORCH','POSER','POSIT','POSSE','POUCH','POUND','POUTY','POWER','PRANK','PRAWN','PREEN',
  'PRESS','PRICE','PRICK','PRIDE','PRIED','PRIME','PRIMO','PRINT','PRIOR','PRISM','PRIVY','PRIZE','PROBE','PRONE','PRONG',
  'PROOF','PROSE','PROUD','PROVE','PROWL','PROXY','PRUDE','PRUNE','PSALM','PUBIC','PUDGY','PUFFY','PULPY','PULSE','PUNCH',
  'PUPAL','PUPIL','PUPPY','PUREE','PURER','PURGE','PURSE','PUSHY','PUTTY','PYGMY','QUACK','QUAIL','QUAKE','QUALM','QUARK',
  'QUART','QUASH','QUASI','QUEEN','QUEER','QUELL','QUERY','QUEST','QUEUE','QUICK','QUIET','QUILL','QUILT','QUIRK','QUITE',
  'QUOTA','QUOTE','QUOTH','RABBI','RABID','RACER','RADAR','RADII','RADIO','RAINY','RAISE','RAJAH','RALLY','RALPH','RAMEN',
  'RANCH','RANDY','RANGE','RAPID','RARER','RASPY','RATIO','RATTY','RAVEN','RAYON','RAZOR','REACH','REACT','READY','REALM',
  'REARM','REBAR','REBEL','REBUS','REBUT','RECAP','RECUR','RECUT','REEDY','REFER','REFIT','REGAL','REHAB','REIGN','RELAX',
  'RELAY','RELIC','REMIT','RENAL','RENEW','REPAY','REPEL','REPLY','RERUN','RESET','RESIN','RETCH','RETRO','RETRY','REUSE',
  'REVEL','REVUE','RHINO','RHYME','RIDER','RIDGE','RIFLE','RIGHT','RIGID','RIGOR','RINSE','RIPEN','RIPER','RISEN','RISER',
  'RISKY','RIVAL','RIVER','RIVET','ROACH','ROAST','ROBIN','ROBOT','ROCKY','RODEO','ROGER','ROGUE','ROOMY','ROOST','ROTOR',
  'ROUGE','ROUGH','ROUND','ROUSE','ROUTE','ROVER','ROWDY','ROWER','ROYAL','RUDDY','RUDER','RUGBY','RULER','RUMBA','RUMOR',
  'RUPEE','RURAL','RUSTY','SADLY','SAFER','SAINT','SALAD','SALLY','SALON','SALSA','SALTY','SALVE','SALVO','SANDY','SANER',
  'SAPPY','SASSY','SATIN','SATYR','SAUCE','SAUCY','SAUNA','SAUTE','SAVOR','SAVOY','SAVVY','SCALD','SCALE','SCALP','SCALY',
  'SCAMP','SCANT','SCARE','SCARF','SCARY','SCENE','SCENT','SCION','SCOFF','SCOLD','SCONE','SCOOP','SCOPE','SCORE','SCORN',
  'SCOUR','SCOUT','SCOWL','SCRAM','SCRAP','SCREE','SCREW','SCRUB','SCRUM','SCUBA','SEDAN','SEEDY','SEGUE','SEIZE','SEMEN',
  'SENSE','SEPIA','SERIF','SERUM','SERVE','SETUP','SEVEN','SEVER','SEWER','SHACK','SHADE','SHADY','SHAFT','SHAKE','SHAKY',
  'SHALE','SHALL','SHALT','SHAME','SHANK','SHAPE','SHARD','SHARE','SHARK','SHARP','SHAVE','SHAWL','SHEAR','SHEEN','SHEEP',
  'SHEER','SHEET','SHEIK','SHELF','SHELL','SHIED','SHIFT','SHINE','SHINY','SHIRE','SHIRK','SHIRT','SHOAL','SHOCK','SHONE',
  'SHOOK','SHOOT','SHORE','SHORN','SHORT','SHOUT','SHOVE','SHOWN','SHOWY','SHREW','SHRUB','SHRUG','SHUCK','SHUNT','SHUSH',
  'SHYLY','SIEGE','SIEVE','SIGHT','SIGMA','SILKY','SILLY','SINCE','SINEW','SINGE','SIREN','SISSY','SIXTH','SIXTY','SKATE',
  'SKIER','SKIFF','SKILL','SKIMP','SKIRT','SKULK','SKULL','SKUNK','SLACK','SLAIN','SLANG','SLANT','SLASH','SLATE','SLEEK',
  'SLEEP','SLEET','SLEPT','SLICE','SLICK','SLIDE','SLIME','SLIMY','SLING','SLINK','SLOOP','SLOPE','SLOSH','SLOTH','SLUMP',
  'SLUNG','SLUNK','SLURP','SLUSH','SLYLY','SMACK','SMALL','SMART','SMASH','SMEAR','SMELL','SMELT','SMILE','SMIRK','SMITE',
  'SMITH','SMOCK','SMOKE','SMOKY','SMOTE','SNACK','SNAIL','SNAKE','SNAKY','SNARE','SNARL','SNEAK','SNEER','SNIDE','SNIFF',
  'SNIPE','SNOOP','SNORE','SNORT','SNOUT','SNOWY','SNUCK','SNUFF','SOAPY','SOBER','SOGGY','SOLAR','SOLID','SOLVE','SONAR',
  'SONIC','SOOTH','SOOTY','SORRY','SOUND','SOUTH','SOWER','SPACE','SPADE','SPANK','SPARE','SPARK','SPASM','SPAWN','SPEAK',
  'SPEAR','SPECK','SPEED','SPELL','SPELT','SPEND','SPENT','SPERM','SPICE','SPICY','SPIED','SPIEL','SPIKE','SPIKY','SPILL',
  'SPILT','SPINE','SPINY','SPIRE','SPITE','SPLAT','SPLIT','SPOIL','SPOKE','SPOOF','SPOOK','SPOOL','SPOON','SPORE','SPORT',
  'SPOUT','SPRAY','SPREE','SPRIG','SPUNK','SPURN','SPURT','SQUAD','SQUAT','SQUIB','STACK','STAFF','STAGE','STAID','STAIN',
  'STAIR','STAKE','STALE','STALK','STALL','STAMP','STAND','STANK','STARE','STARK','START','STASH','STATE','STAVE','STEAD',
  'STEAK','STEAL','STEAM','STEED','STEEL','STEEP','STEER','STEIN','STERN','STICK','STIFF','STILL','STILT','STING','STINK',
  'STINT','STOCK','STOIC','STOKE','STOLE','STOMP','STONE','STONY','STOOD','STOOL','STOOP','STORE','STORK','STORM','STORY',
  'STOUT','STOVE','STRAP','STRAW','STRAY','STRIP','STRUT','STUCK','STUDY','STUFF','STUMP','STUNG','STUNK','STUNT','STYLE',
  'SUAVE','SUGAR','SUING','SUITE','SULKY','SULLY','SUMAC','SUNNY','SUPER','SURER','SURGE','SURLY','SUSHI','SWAMI','SWAMP',
  'SWARM','SWASH','SWATH','SWEAR','SWEAT','SWEEP','SWEET','SWELL','SWEPT','SWIFT','SWILL','SWINE','SWING','SWIRL','SWISH',
  'SWOON','SWOOP','SWORD','SWORE','SWORN','SWUNG','SYNOD','SYRUP','TABBY','TABLE','TABOO','TACIT','TACKY','TAFFY','TAINT',
  'TAKEN','TAKER','TALLY','TALON','TAMER','TANGO','TANGY','TAPER','TAPIR','TARDY','TAROT','TASTE','TASTY','TATTY','TAUNT',
  'TAWNY','TEACH','TEARY','TEASE','TEDDY','TEETH','TEMPO','TENET','TENOR','TENSE','TENTH','TEPEE','TEPID','TERRA','TERSE',
  'TESTY','THANK','THEFT','THEIR','THEME','THERE','THESE','THETA','THICK','THIEF','THIGH','THING','THINK','THIRD','THONG',
  'THORN','THOSE','THREE','THREW','THROB','THROW','THRUM','THUMB','THUMP','THYME','TIARA','TIBIA','TIDAL','TIGER','TIGHT',
  'TILDE','TIMER','TIMID','TIPSY','TITAN','TITHE','TITLE','TOAST','TODAY','TODDY','TOKEN','TONAL','TONGA','TONIC','TOOTH',
  'TOPAZ','TOPIC','TORCH','TORSO','TORUS','TOTAL','TOTEM','TOUCH','TOUGH','TOWEL','TOWER','TOXIC','TOXIN','TRACE','TRACK',
  'TRACT','TRADE','TRAIL','TRAIN','TRAIT','TRAMP','TRASH','TRAWL','TREAD','TREAT','TREND','TRIAD','TRIAL','TRIBE','TRICE',
  'TRICK','TRIED','TRIPE','TRITE','TROLL','TROOP','TROPE','TROUT','TROVE','TRUCE','TRUCK','TRUER','TRULY','TRUMP','TRUNK',
  'TRUSS','TRUST','TRUTH','TRYST','TUBAL','TUBER','TULIP','TULLE','TUMOR','TUNIC','TURBO','TUTOR','TWANG','TWEAK','TWEED',
  'TWEET','TWICE','TWINE','TWIRL','TWIST','TWIXT','TYING','UDDER','ULCER','ULTRA','UMBRA','UNCLE','UNCUT','UNDER','UNDID',
  'UNDUE','UNFED','UNFIT','UNIFY','UNION','UNITE','UNITY','UNLIT','UNMET','UNSET','UNTIE','UNTIL','UNWED','UNZIP','UPPER',
  'UPSET','URBAN','URINE','USAGE','USHER','USING','USUAL','USURP','UTILE','UTTER','VAGUE','VALET','VALID','VALOR','VALUE',
  'VALVE','VAPID','VAPOR','VAULT','VAUNT','VEGAN','VENOM','VENUE','VERGE','VERSE','VERSO','VERVE','VICAR','VIDEO','VIGIL',
  'VIGOR','VILLA','VINYL','VIOLA','VIPER','VIRAL','VIRUS','VISIT','VISOR','VISTA','VITAL','VIVID','VIXEN','VOCAL','VODKA',
  'VOGUE','VOICE','VOILA','VOMIT','VOTER','VOUCH','VOWEL','VYING','WACKY','WAFER','WAGER','WAGON','WAIST','WAIVE','WALTZ',
  'WARTY','WASTE','WATCH','WATER','WAVER','WAXEN','WEARY','WEAVE','WEDGE','WEEDY','WEIGH','WEIRD','WELCH','WELSH','WENCH',
  'WHACK','WHALE','WHARF','WHEAT','WHEEL','WHELP','WHERE','WHICH','WHIFF','WHILE','WHINE','WHINY','WHIRL','WHISK','WHITE',
  'WHOLE','WHOOP','WHOSE','WIDEN','WIDER','WIDOW','WIDTH','WIELD','WIGHT','WILLY','WIMPY','WINCE','WINCH','WINDY','WISER',
  'WISPY','WITCH','WITTY','WOKEN','WOMAN','WOMEN','WOODY','WOOER','WOOLY','WOOZY','WORDY','WORLD','WORRY','WORSE','WORST',
  'WORTH','WOULD','WOUND','WOVEN','WRACK','WRATH','WREAK','WRECK','WREST','WRING','WRIST','WRITE','WRONG','WROTE','WRUNG',
  'WRYLY','YACHT','YEARN','YEAST','YIELD','YOUNG','YOUTH','ZEBRA','ZESTY','ZONAL',
]

const WORD_SET = new Set(WORDLE_ANSWERS)

type LetterState = 'correct' | 'present' | 'absent'

function evalWordleGuess(guess: string, target: string): LetterState[] {
  const res: LetterState[] = ['absent', 'absent', 'absent', 'absent', 'absent']
  const rem: Record<string, number> = {}
  for (let i = 0; i < 5; i++) {
    if (guess[i] === target[i]) {
      res[i] = 'correct'
    } else {
      rem[target[i]] = (rem[target[i]] ?? 0) + 1
    }
  }
  for (let i = 0; i < 5; i++) {
    if (res[i] === 'correct') continue
    if ((rem[guess[i]] ?? 0) > 0) {
      res[i] = 'present'
      rem[guess[i]]--
    }
  }
  return res
}

export function mountWordle(root: HTMLElement): () => void {
  let target = WORDLE_ANSWERS[Math.floor(Math.random() * WORDLE_ANSWERS.length)]
  let guesses: { word: string; states: LetterState[] }[] = []
  let current = ''
  let done: 'play' | 'win' | 'lose' = 'play'
  const keyState = new Map<string, LetterState>()

  const rank: Record<LetterState, number> = { absent: 1, present: 2, correct: 3 }

  const reset = () => {
    let next = WORDLE_ANSWERS[Math.floor(Math.random() * WORDLE_ANSWERS.length)]
    if (next === target && WORDLE_ANSWERS.length > 1) {
      next = WORDLE_ANSWERS[(WORDLE_ANSWERS.indexOf(target) + 1) % WORDLE_ANSWERS.length]
    }
    target = next
    guesses = []
    current = ''
    done = 'play'
    keyState.clear()
    render()
  }

  const pressKey = (k: string) => {
    if (done !== 'play') return
    if (k === 'BACK') {
      current = current.slice(0, -1)
      render()
    } else if (k === 'ENTER') {
      if (current.length !== 5) return
      if (!WORD_SET.has(current)) {
        showToast(L('不在内置词库中', 'Not in word list'))
        return
      }
      const states = evalWordleGuess(current, target)
      guesses.push({ word: current, states })
      for (let i = 0; i < 5; i++) {
        const ch = current[i]
        const prev = keyState.get(ch)
        if (!prev || rank[states[i]] > rank[prev]) keyState.set(ch, states[i])
      }
      if (current === target) done = 'win'
      else if (guesses.length >= 6) done = 'lose'
      current = ''
      render()
    } else if (/^[A-Z]$/.test(k) && current.length < 5) {
      current += k
      render()
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'Backspace') pressKey('BACK')
    else if (e.key === 'Enter') pressKey('ENTER')
    else if (/^[a-zA-Z]$/.test(e.key)) pressKey(e.key.toUpperCase())
  }

  const KBD_ROWS = [
    ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
    ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
    ['ENTER', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'BACK'],
  ]

  const render = () => {
    const rowsHtml = Array.from({ length: 6 }, (_, r) => {
      const g = guesses[r]
      const isCur = r === guesses.length && done === 'play'
      const cells = Array.from({ length: 5 }, (_, c) => {
        if (g) return `<div class="wdl-tile ${g.states[c]}">${g.word[c]}</div>`
        const ch = isCur ? (current[c] ?? '') : ''
        return `<div class="wdl-tile ${ch ? 'filled' : ''}">${ch}</div>`
      }).join('')
      return `<div class="wdl-row">${cells}</div>`
    }).join('')

    const kbdHtml = KBD_ROWS.map(
      (row) =>
        `<div class="wdl-krow">${row
          .map((k) => {
            const st = keyState.get(k) ?? ''
            const lbl = k === 'BACK' ? '⌫' : k === 'ENTER' ? '↵' : k
            return `<button class="wdl-key ${st}" data-wk="${k}">${lbl}</button>`
          })
          .join('')}</div>`,
    ).join('')

    root.innerHTML = `
      <div class="arc-stage">
        <div class="arc-toolbar" style="max-width:284px">
          ${done === 'win' ? `<span class="mdr-pill" style="color:var(--md-sys-color-success)">🎉 ${target}</span>` : done === 'lose' ? `<span class="mdr-pill">${L('答案', 'Answer')}: ${target}</span>` : '<span></span>'}
          <button class="mdr-icon-btn arc-new-btn" id="wdl-new" title="${L('新词', 'New word')}" aria-label="${L('新词', 'New word')}">${ARC_ICONS.plus}</button>
        </div>
        <div class="wdl-grid">${rowsHtml}</div>
        <div class="wdl-kbd">${kbdHtml}</div>
      </div>
    `

    root.querySelector('#wdl-new')?.addEventListener('click', reset)
    root.querySelectorAll<HTMLButtonElement>('[data-wk]').forEach((b) => {
      b.addEventListener('click', () => pressKey(b.dataset.wk!))
    })
  }

  window.addEventListener('keydown', onKey)
  render()
  return () => window.removeEventListener('keydown', onKey)
}
