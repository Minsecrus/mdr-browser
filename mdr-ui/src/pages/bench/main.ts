import './style.css'
import { bootMdrPage, createTopbar, getLocale, mdrBridge, showToast, type BenchRecord } from '@shared/index'
import { observeHiDpiCanvas } from '@shared/canvas-hidpi'
import { BENCH_TESTS, type BenchTestId } from './data'
import { renderTrendChart, startRefreshRateMonitor, type RefreshInfo } from './chart'
import { mountBenchGame, type CleanupFn } from './games'

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

async function main() {
  await bootMdrPage('bench')
  const app = document.getElementById('app')!
  app.className = 'mdr-app'

  const BENCH_TEST_KEY = 'mdr_bench_test'
  let savedTest = ''
  try {
    savedTest = localStorage.getItem(BENCH_TEST_KEY) || ''
  } catch {
    // ignore
  }
  let refreshInfo: RefreshInfo = { hz: 60, frameMs: 16.67, estDisplayLatencyMs: 16.67 }
  let activeTest: BenchTestId = BENCH_TESTS.find((t) => t.id === savedTest)?.id ?? 'reaction'
  let allHistory: BenchRecord[] = await mdrBridge.db.bench.history()
  let cleanupGame: CleanupFn | null = null

  const topbar = createTopbar({
    pageId: 'bench',
  })
  app.appendChild(topbar)

  const mainEl = document.createElement('main')
  mainEl.className = 'mdr-container'
  mainEl.innerHTML = `
    <div class="bench-layout">
      <nav class="bench-nav" id="bench-nav"></nav>
      <div class="bench-main">
        <section class="bench-stage" id="bench-stage"></section>
        <div class="bench-stats-row" id="bench-stats"></div>
        <section class="bench-chart-card" id="bench-chart-card">
          <div class="mdr-between" style="margin-bottom:8px">
            <span class="bench-stat-label" id="chart-title"></span>
            <span class="bench-stat-label mdr-num" id="chart-count"></span>
          </div>
          <canvas class="bench-chart-canvas" id="bench-chart"></canvas>
          <div class="bench-chart-tip mdr-num" id="bench-tip"></div>
        </section>
      </div>
    </div>
  `
  app.appendChild(mainEl)

  const navEl = document.getElementById('bench-nav')!
  const stageEl = document.getElementById('bench-stage')!
  const statsEl = document.getElementById('bench-stats')!
  const chartCard = document.getElementById('bench-chart-card')!
  const chartCanvas = document.getElementById('bench-chart') as HTMLCanvasElement
  const chartTip = document.getElementById('bench-tip')!
  const chartTitle = document.getElementById('chart-title')!
  const chartCount = document.getElementById('chart-count')!

  const refreshListeners = new Set<(info: RefreshInfo) => void>()

  startRefreshRateMonitor((info) => {
    refreshInfo = info
    for (const fn of refreshListeners) fn(info)
  })

  function bestOf(test: BenchTestId): number | null {
    const meta = BENCH_TESTS.find((t) => t.id === test)!
    const list = allHistory.filter((r) => r.test === test)
    if (!list.length) return null
    return meta.lowerBetter ? Math.min(...list.map((r) => r.score)) : Math.max(...list.map((r) => r.score))
  }

  function renderNav() {
    navEl.innerHTML = BENCH_TESTS.map((meta) => {
      const b = bestOf(meta.id)
      const label = isZh() ? meta.zh : meta.en
      return `<button class="bench-nav-btn ${meta.id === activeTest ? 'active' : ''}" data-test="${meta.id}">
        <span>${label}</span>
        <span class="bench-nav-best mdr-num">${b !== null ? `${b}` : '—'}</span>
      </button>`
    }).join('')

    navEl.querySelectorAll<HTMLButtonElement>('[data-test]').forEach((btn) => {
      btn.addEventListener('click', () => selectTest(btn.dataset.test as BenchTestId))
    })
  }

  function renderStatsAndChart() {
    const meta = BENCH_TESTS.find((t) => t.id === activeTest)!
    const list = allHistory.filter((r) => r.test === activeTest)
    const hasData = list.length > 0
    statsEl.style.display = hasData ? '' : 'none'
    chartCard.style.display = hasData ? '' : 'none'
    if (!hasData) return

    const best = bestOf(activeTest)
    const avg = list.length ? Math.round(list.reduce((a, b) => a + b.score, 0) / list.length) : null
    const latest = list[0]?.score ?? null

    statsEl.innerHTML = `
      <div class="bench-stat-card">
        <div class="bench-stat-label">${L('最佳', 'Best')}</div>
        <div class="bench-stat-val mdr-num">${best !== null ? `${best} ${meta.unit}` : '—'}</div>
      </div>
      <div class="bench-stat-card">
        <div class="bench-stat-label">${L('均值', 'Average')}</div>
        <div class="bench-stat-val mdr-num">${avg !== null ? `${avg} ${meta.unit}` : '—'}</div>
      </div>
      <div class="bench-stat-card">
        <div class="bench-stat-label">${L('最近', 'Latest')}</div>
        <div class="bench-stat-val mdr-num">${latest !== null ? `${latest} ${meta.unit}` : '—'}</div>
      </div>
      <div class="bench-stat-card">
        <div class="bench-stat-label">${L('次数', 'Runs')}</div>
        <div class="bench-stat-val mdr-num">${list.length}</div>
      </div>
    `

    chartTitle.textContent = `${isZh() ? meta.zh : meta.en} · ${L('历史趋势', 'Trend')}`
    chartCount.textContent = `${list.length} ${L('条记录', 'runs')}`
    renderTrendChart(chartCanvas, chartTip, list, meta)
  }

  function selectTest(test: BenchTestId) {
    cleanupGame?.()
    cleanupGame = null
    activeTest = test
    try {
      localStorage.setItem(BENCH_TEST_KEY, test)
    } catch {
      // ignore
    }
    renderNav()
    renderStatsAndChart()
    cleanupGame = mountBenchGame(test, {
      stage: stageEl,
      getRefresh: () => refreshInfo,
      onRefreshChange: (cb) => {
        refreshListeners.add(cb)
        return () => refreshListeners.delete(cb)
      },
      onRecord: async (id, score, unit, meta) => {
        const rec: BenchRecord = {
          id: `${id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          test: id,
          score,
          unit,
          meta,
          createdAt: Date.now(),
        }
        await mdrBridge.db.bench.record(rec)
        allHistory = await mdrBridge.db.bench.history()
        renderNav()
        renderStatsAndChart()
        showToast(`${L('已记录', 'Saved')}: ${score} ${unit}`)
      },
    })
  }

  observeHiDpiCanvas(chartCanvas, () => renderStatsAndChart())
  selectTest(activeTest)
}

void main()
