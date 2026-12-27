import './style.css'
import { bootMdrPage, createTopbar, getLocale } from '@shared/index'
import { mountMinesweeper } from './minesweeper'
import { mount2048, mountSudoku, mountWordle } from './puzzles'
import { mountSnake, mountTetris } from './action'
import { mountGomoku } from './gomoku'

const isZh = () => getLocale() === 'zh'

const GAMES = [
  { id: 'minesweeper', zh: '扫雷', en: 'Minesweeper', mount: mountMinesweeper },
  { id: '2048', zh: '2048', en: '2048', mount: mount2048 },
  { id: 'sudoku', zh: '数独', en: 'Sudoku', mount: mountSudoku },
  { id: 'wordle', zh: 'Wordle', en: 'Wordle', mount: mountWordle },
  { id: 'tetris', zh: '俄罗斯方块', en: 'Tetris', mount: mountTetris },
  { id: 'snake', zh: '贪吃蛇', en: 'Snake', mount: mountSnake },
  { id: 'gomoku', zh: '五子棋', en: 'Gomoku', mount: mountGomoku },
] as const

async function main() {
  await bootMdrPage('arcade')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  app.appendChild(createTopbar({ pageId: 'arcade' }))

  const mainEl = document.createElement('main')
  mainEl.className = 'mdr-container'
  mainEl.innerHTML = `
    <div class="arc-bar" id="arc-bar"></div>
    <section class="arc-surface" id="arc-mount"></section>
  `
  app.appendChild(mainEl)

  const barEl = document.getElementById('arc-bar')!
  const mountEl = document.getElementById('arc-mount')!
  const GAME_KEY = 'mdr_arc_game'
  let active = 'minesweeper'
  let cleanup: (() => void) | null = null

  function selectGame(id: string) {
    cleanup?.()
    cleanup = null
    active = id
    try {
      localStorage.setItem(GAME_KEY, id)
    } catch {
      // ignore storage errors
    }
    renderBar()
    mountEl.innerHTML = ''
    const game = GAMES.find((g) => g.id === id) ?? GAMES[0]
    cleanup = game.mount(mountEl)
  }

  function renderBar() {
    barEl.innerHTML = GAMES.map(
      (g) => `<button class="mdr-chip ${g.id === active ? 'selected' : ''}" data-gid="${g.id}">${isZh() ? g.zh : g.en}</button>`,
    ).join('')
    barEl.querySelectorAll<HTMLButtonElement>('[data-gid]').forEach((b) => {
      b.addEventListener('click', () => selectGame(b.dataset.gid!))
    })
  }

  let savedGame = ''
  try {
    savedGame = localStorage.getItem(GAME_KEY) || ''
  } catch {
    // ignore
  }
  const initial =
    GAMES.find((g) => g.id === location.hash.slice(1))?.id ??
    GAMES.find((g) => g.id === savedGame)?.id ??
    'minesweeper'
  selectGame(initial)
}

void main()
