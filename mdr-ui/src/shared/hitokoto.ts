import { BUILTIN_LIBRARY } from './hitokoto-library'
import { iconSvg } from './icons'
import { mdrBridge, type MdrSettingsSnapshot } from './mdr-bridge'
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

const DAILY_KEY = 'mdr.hitokoto.dailyCache'
const RECENT_KEY = 'mdr.hitokoto.recent'
const RECENT_MAX = 200

/** A short key (FNV-1a) for a quote: a clipping can be too long to keep a list of. */
function quoteKey(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(36)
}

/**
 * A random quote that is not among the last ones shown, in any tab. Half of the
 * pool stays out of the draw, so that the order is still a surprise.
 */
async function pickNext(pool: ResolvedQuote[], excludeText?: string): Promise<ResolvedQuote | null> {
  if (!pool.length) return null
  const recent = await mdrBridge.db.preferences.get<string[]>(RECENT_KEY, [])
  const skip = Math.min(RECENT_MAX, Math.floor(pool.length / 2))
  const shown = new Set(skip ? recent.slice(-skip) : [])
  const others = pool.filter((q) => q.text !== excludeText)
  const fresh = others.filter((q) => !shown.has(quoteKey(q.text)))
  const list = [fresh, others, pool].find((l) => l.length)!
  const picked = list[Math.floor(Math.random() * list.length)]
  void mdrBridge.db.preferences.set(RECENT_KEY, [...recent, quoteKey(picked.text)].slice(-RECENT_MAX))
  return picked
}

/** The built-in library and the quotes the user added, of one category if it has any. */
async function builtinPool(category: string): Promise<ResolvedQuote[]> {
  const library = Object.entries(BUILTIN_LIBRARY).flatMap(([id, quotes]) =>
    quotes.map(([text, from]) => ({ text, from, category: id })),
  )
  // The database also has a few built-in quotes, for callers without this library.
  const added = (await mdrBridge.db.quotes.list()).filter((q) => q.source !== 'builtin')
  const all = [...library, ...added]
  const matching = category ? all.filter((q) => !q.category || q.category === category) : all
  return (matching.length ? matching : all).map(({ text, from }) => ({ text, from }))
}

/** Our categories under the ids of hitokoto.cn, where they differ. It has none for computing. */
const ONLINE_CATEGORY: Record<string, string | null> = { classic: 'i', cs: null }

async function fetchOnlineQuote(category: string): Promise<ResolvedQuote | null> {
  const id = category in ONLINE_CATEGORY ? ONLINE_CATEGORY[category] : category
  if (id === null) return null
  try {
    const res = await mdrBridge.raw<{ text?: string; from?: string; source?: string } | null>(
      'hitokoto.fetchOnline',
      { category: id },
    )
    // Without a connection the browser answers with one of its own few quotes.
    if (res?.text && res.source === 'online') return { text: res.text, from: res.from || 'Hitokoto' }
  } catch {
    // The built-in library follows.
  }
  return null
}

export async function loadHitokotoQuote(
  settings: MdrSettingsSnapshot,
  opts: { forceNew?: boolean; excludeText?: string } = {},
): Promise<ResolvedQuote | null> {
  if (!settings.hitokotoEnabled) return null

  const category = await mdrBridge.db.preferences.get<string>('mdr.hitokoto.category', '')
  // The quote of the day holds for the day, the source and the category it was chosen for.
  const day = [todayKey(), settings.hitokotoSource, category].join(' ')
  if (settings.hitokotoMode === 'daily' && !opts.forceNew) {
    const cached = await mdrBridge.db.preferences.get<{ day: string; quote: ResolvedQuote } | null>(DAILY_KEY, null)
    if (cached?.day === day && cached.quote?.text) return cached.quote
  }

  let picked: ResolvedQuote | null = null

  if (settings.hitokotoSource === 'online') {
    picked = await fetchOnlineQuote(category)
  } else if (settings.hitokotoSource === 'quotes') {
    const clips = await mdrBridge.db.clippings.list()
    picked = await pickNext(
      clips
        .map((c) => ({ text: c.excerpt.trim(), from: c.title || safeHostname(c.url) }))
        .filter((q) => q.text.length > 0),
      opts.excludeText,
    )
  } else if (settings.hitokotoSource === 'local') {
    const localPack = await mdrBridge.db.preferences.get<Array<{ text?: string; hitokoto?: string; from?: string }>>(
      'mdr.hitokoto.localPack',
      [],
    )
    const normalized: ResolvedQuote[] = localPack
      .map((item) => ({ text: (item.text || item.hitokoto || '').trim(), from: (item.from || 'Local').trim() }))
      .filter((q) => q.text.length > 0)
    picked = await pickNext(normalized, opts.excludeText)
  }

  picked ??= await pickNext(await builtinPool(category), opts.excludeText)

  if (settings.hitokotoMode === 'daily') {
    void mdrBridge.db.preferences.set(DAILY_KEY, { day, quote: picked })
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
