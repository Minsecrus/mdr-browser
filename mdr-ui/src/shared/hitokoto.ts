import { iconSvg } from './icons'
import { mdrBridge, type MdrSettingsSnapshot, type QuoteEntry } from './mdr-bridge'
import { showToast } from './nav-shell'

export interface ResolvedQuote {
  text: string
  from: string
}

export interface HitokotoFooterHandle {
  readonly ready: Promise<void>
  update(nextSettings: MdrSettingsSnapshot): Promise<void>
  refresh(forceNew?: boolean): Promise<void>
  destroy(): void
}

const OFFLINE_FALLBACK: ResolvedQuote[] = [
  { text: 'Programs must be written for people to read, and only incidentally for machines to execute.', from: 'SICP' },
  { text: 'Simplicity is prerequisite for reliability.', from: 'Edsger W. Dijkstra' },
  { text: '他山之石，可以攻玉。', from: '诗经 · 小雅' },
  { text: 'Premature optimization is the root of all evil.', from: 'Donald Knuth' },
  { text: '知之为知之，不知为不知，是知也。', from: '论语' },
  { text: 'Make it work, make it right, make it fast.', from: 'Kent Beck' },
  { text: 'Talk is cheap. Show me the code.', from: 'Linus Torvalds' },
  { text: '博学之，审问之，慎思之，明辨之，笃行之。', from: '礼记 · 中庸' },
]

const COPY_SVG = iconSvg('copy', 15)

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url || 'Clippings'
  }
}

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function pickNext(pool: ResolvedQuote[], excludeText?: string): ResolvedQuote {
  if (!pool.length) return OFFLINE_FALLBACK[0]
  if (pool.length === 1) return pool[0]
  const candidates = excludeText ? pool.filter((q) => q.text !== excludeText) : pool
  const list = candidates.length ? candidates : pool
  return list[Math.floor(Math.random() * list.length)]
}

async function fetchOnlineQuote(category: string): Promise<ResolvedQuote | null> {
  try {
    const res = await mdrBridge.raw<{ text?: string; hitokoto?: string; from?: string } | null>(
      'hitokoto.fetchOnline',
      { category },
    )
    const text = res?.text || res?.hitokoto
    if (text) return { text, from: res?.from || 'Hitokoto' }
  } catch {
    // Fall through to offline fallback
  }
  return null
}

export async function loadHitokotoQuote(
  settings: MdrSettingsSnapshot,
  opts: { forceNew?: boolean; excludeText?: string } = {},
): Promise<ResolvedQuote | null> {
  if (!settings.hitokotoEnabled) return null

  const cacheKey = 'mdr.hitokoto.dailyCache'
  if (settings.hitokotoMode === 'daily' && !opts.forceNew) {
    const cached = await mdrBridge.db.preferences.get<{ date: string; source: string; quote: ResolvedQuote } | null>(
      cacheKey,
      null,
    )
    if (cached && cached.date === todayKey() && cached.source === settings.hitokotoSource && cached.quote?.text) {
      return cached.quote
    }
  }

  const category = await mdrBridge.db.preferences.get<string>('mdr.hitokoto.category', '')
  let picked: ResolvedQuote | null = null

  if (settings.hitokotoSource === 'online') {
    picked = await fetchOnlineQuote(category)
  } else if (settings.hitokotoSource === 'quotes') {
    const clips = await mdrBridge.db.clippings.list()
    if (clips.length) {
      picked = pickNext(
        clips
          .map((c) => ({ text: c.excerpt.trim(), from: c.title || safeHostname(c.url) }))
          .filter((q) => q.text.length > 0),
        opts.excludeText,
      )
    }
  } else if (settings.hitokotoSource === 'local') {
    const localPack = await mdrBridge.db.preferences.get<Array<{ text?: string; hitokoto?: string; from?: string }>>(
      'mdr.hitokoto.localPack',
      [],
    )
    const normalized: ResolvedQuote[] = localPack
      .map((item) => ({ text: (item.text || item.hitokoto || '').trim(), from: (item.from || 'Local').trim() }))
      .filter((q) => q.text.length > 0)
    if (normalized.length) {
      picked = pickNext(normalized, opts.excludeText)
    }
  }

  if (!picked) {
    const dbQuotes: QuoteEntry[] = await mdrBridge.db.quotes.list()
    const filtered = category ? dbQuotes.filter((q) => !q.category || q.category === category) : dbQuotes
    const pool = (filtered.length ? filtered : dbQuotes).map((q) => ({ text: q.text, from: q.from }))
    picked = pickNext(pool.length ? pool : OFFLINE_FALLBACK, opts.excludeText)
  }

  if (settings.hitokotoMode === 'daily') {
    void mdrBridge.db.preferences.set(cacheKey, {
      date: todayKey(),
      source: settings.hitokotoSource,
      quote: picked,
    })
  }

  return picked
}

function quoteCssFont(name: string): string {
  return /^[a-z-]+$/i.test(name) ? name : `'${name.replace(/'/g, '')}'`
}

function buildHitokotoFontStack(fonts?: MdrSettingsSnapshot['fonts']): string {
  const candidates = ['LXGW WenKai', fonts?.readingZh, fonts?.readingEn, 'serif']
  const seen = new Set<string>()
  const stack: string[] = []
  for (const raw of candidates) {
    const cleaned = raw?.trim().replace(/^['"]|['"]$/g, '')
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    stack.push(key === 'serif' ? 'serif' : quoteCssFont(cleaned))
  }
  return stack.join(', ')
}

export function mountHitokotoFooter(
  container: HTMLElement,
  initialSettings: MdrSettingsSnapshot,
): HitokotoFooterHandle {
  container.classList.add('mdr-hitokoto')

  let settings = initialSettings
  let currentQuote: ResolvedQuote | null = null
  let destroyed = false
  let seq = 0

  const L = (z: string, e: string) => (settings.locale === 'zh' ? z : e)

  const applyFontStack = () => {
    const stack = buildHitokotoFontStack(settings.fonts)
    container.style.setProperty('--mdr-font-hitokoto', stack)
    document.documentElement.style.setProperty('--mdr-font-hitokoto', stack)
  }
  applyFontStack()

  const render = () => {
    if (destroyed) return
    if (!settings.hitokotoEnabled || !currentQuote) {
      container.innerHTML = ''
      container.hidden = true
      return
    }
    container.hidden = false
    container.innerHTML = `
      <button type="button" class="mdr-quote-btn" data-hitokoto-cycle title="${L('点击换一句', 'Click for next quote')}">
        <span>「${esc(currentQuote.text)}」</span>
        <span class="mdr-quote-from">— ${esc(currentQuote.from)}</span>
      </button>
      <button type="button" class="mdr-icon-btn mdr-quote-copy" data-hitokoto-copy title="${L('复制', 'Copy')}">${COPY_SVG}</button>
    `
  }

  const refresh = async (forceNew = false): Promise<void> => {
    const mySeq = ++seq
    if (!settings.hitokotoEnabled) {
      currentQuote = null
      render()
      return
    }
    const next = await loadHitokotoQuote(settings, {
      forceNew,
      excludeText: forceNew ? currentQuote?.text : undefined,
    })
    if (destroyed || mySeq !== seq) return
    if (next || !forceNew) {
      currentQuote = next
      render()
    }
  }

  const onClick = (e: MouseEvent) => {
    const target = e.target as Element | null
    if (!target) return
    if (target.closest('[data-hitokoto-cycle]')) {
      void refresh(true)
      return
    }
    if (target.closest('[data-hitokoto-copy]')) {
      if (!currentQuote) return
      void mdrBridge.fs.copyText(`「${currentQuote.text}」— ${currentQuote.from}`)
      showToast(L('已复制', 'Copied'))
    }
  }

  container.addEventListener('click', onClick)
  container.hidden = !settings.hitokotoEnabled

  const ready = refresh(false)

  return {
    ready,
    async update(nextSettings: MdrSettingsSnapshot) {
      if (destroyed) return
      const prev = settings
      settings = nextSettings
      applyFontStack()
      if (!settings.hitokotoEnabled) {
        seq++
        currentQuote = null
        render()
        return
      }
      const configChanged =
        !currentQuote ||
        prev.hitokotoEnabled !== settings.hitokotoEnabled ||
        prev.hitokotoMode !== settings.hitokotoMode ||
        prev.hitokotoSource !== settings.hitokotoSource
      if (configChanged) {
        await refresh(false)
      } else if (prev.locale !== settings.locale) {
        render()
      }
    },
    refresh,
    destroy() {
      destroyed = true
      seq++
      container.removeEventListener('click', onClick)
    },
  }
}
