import { mdrBridge, showToast } from '@shared/index'
import {
  GLOSSARY_SCOPE_PREF_KEY,
  filterGlossaryByScope,
  glossaryEntriesToMap,
  loadGlossaryEntries,
  type GlossaryScope,
} from '@shared/glossary'
import { dispatchPageAction } from './helpers'

interface BatchItem {
  id: string
  text: string
}

interface IncomingBatchPayload {
  session?: unknown
  reset?: unknown
  items?: Array<{ id?: unknown; text?: unknown }>
  targetLang?: unknown
  glossary?: unknown
}

let active = false
let sessionSeq = 0
let pageSession: number | undefined
let running = false
let sessionVerified = false
let sessionFailed = false
let batchLang = 'zh-CN'
let batchGlossary: Record<string, string> = {}
let queue: BatchItem[] = []
let currentL: (zh: string, en: string) => string = (zh) => zh

const stateListeners = new Set<(isActive: boolean) => void>()

function notifyState() {
  for (const fn of stateListeners) {
    try {
      fn(active)
    } catch {
      // Ignore listener errors
    }
  }
}

export function isBilingualPageActive(): boolean {
  return active
}

export function onBilingualPageStateChange(fn: (isActive: boolean) => void): () => void {
  stateListeners.add(fn)
  return () => {
    stateListeners.delete(fn)
  }
}

export function setBilingualTranslatorLocale(L: (zh: string, en: string) => string) {
  currentL = L
}

export function stopBilingualPageRunner() {
  sessionSeq++
  queue = []
  sessionVerified = false
  sessionFailed = false
  if (active) {
    active = false
    notifyState()
  }
}

export function markBilingualPageActive(isActive: boolean) {
  if (!isActive) {
    stopBilingualPageRunner()
    return
  }
  if (!active) {
    active = true
    notifyState()
  }
}

async function resolveDefaultTranslatePrefs(): Promise<{ targetLang: string; glossary: Record<string, string> }> {
  const [savedLang, savedScope, entries] = await Promise.all([
    mdrBridge.db.preferences.get<string>('mdr.translate.targetLang', 'zh-CN'),
    mdrBridge.db.preferences.get<GlossaryScope>(GLOSSARY_SCOPE_PREF_KEY, 'all'),
    loadGlossaryEntries(),
  ])
  return {
    targetLang: savedLang || 'zh-CN',
    glossary: glossaryEntriesToMap(filterGlossaryByScope(entries, savedScope || 'all')),
  }
}

export async function enqueueBilingualBatch(
  rawData: unknown,
  overrides?: { targetLang?: string; glossary?: Record<string, string> },
) {
  const data = rawData as IncomingBatchPayload | undefined
  const items = Array.isArray(data?.items)
    ? data.items.filter(
        (it): it is BatchItem =>
          Boolean(it && typeof it.id === 'string' && typeof it.text === 'string' && it.text.trim()),
      )
    : []
  if (!items.length) return

  const incomingSession = typeof data?.session === 'number' ? data.session : undefined
  const isReset =
    data?.reset === true ||
    (incomingSession !== undefined && pageSession !== undefined && incomingSession !== pageSession)

  if (isReset) {
    sessionSeq++
    queue = []
    sessionVerified = false
    sessionFailed = false
  }
  if (incomingSession !== undefined) {
    pageSession = incomingSession
  }

  if (!active) {
    active = true
    notifyState()
  }

  const hasExplicitLang = typeof data?.targetLang === 'string' && data.targetLang.length > 0
  const hasExplicitGlossary =
    data?.glossary !== undefined &&
    data.glossary !== null &&
    typeof data.glossary === 'object' &&
    !Array.isArray(data.glossary)

  if (isReset || (!sessionVerified && !running)) {
    const myEnqueueSeq = sessionSeq
    let fallbackLang = overrides?.targetLang
    let fallbackGlossary = overrides?.glossary
    if (!hasExplicitLang || !hasExplicitGlossary) {
      const defaults = await resolveDefaultTranslatePrefs().catch(() => ({
        targetLang: 'zh-CN',
        glossary: {},
      }))
      if (myEnqueueSeq !== sessionSeq) return
      fallbackLang = fallbackLang || defaults.targetLang
      fallbackGlossary = fallbackGlossary || defaults.glossary
    }
    batchLang = hasExplicitLang ? (data!.targetLang as string) : (fallbackLang || 'zh-CN')
    batchGlossary = hasExplicitGlossary
      ? { ...(data!.glossary as Record<string, string>) }
      : (fallbackGlossary || {})
  } else {
    if (hasExplicitLang) batchLang = data!.targetLang as string
    if (hasExplicitGlossary) batchGlossary = { ...(data!.glossary as Record<string, string>) }
  }

  // If the AI backend already failed for this session, immediately mark new items
  // with the unconfigured notice instead of spamming failing requests.
  if (sessionFailed) {
    const notice = currentL(
      '[未配置 AI 翻译 — 请在 mdr://ai 设置]',
      '[AI translator unavailable — configure in mdr://ai]',
    )
    await dispatchPageAction('applyTranslations', {
      session: pageSession,
      items: items.map((it) => ({ id: it.id, text: notice })),
    })
    return
  }

  // Append or replace queued items by id so incremental DOM mutations never cancel in-flight work.
  const indexById = new Map<string, number>()
  queue.forEach((it, idx) => indexById.set(it.id, idx))
  for (const item of items) {
    const existingIdx = indexById.get(item.id)
    if (existingIdx !== undefined) {
      queue[existingIdx] = item
    } else {
      indexById.set(item.id, queue.length)
      queue.push(item)
    }
  }

  if (!running) {
    void drainQueue()
  }
}

async function drainQueue() {
  if (running) return
  running = true
  try {
    while (queue.length > 0) {
      const mySeq = sessionSeq
      const myPageSession = pageSession
      const lang = batchLang
      const glossary = batchGlossary

      const unconfiguredNotice = () =>
        currentL(
          '[未配置 AI 翻译 — 请在 mdr://ai 设置]',
          '[AI translator unavailable — configure in mdr://ai]',
        )

      const failRemaining = async (remaining: BatchItem[]) => {
        if (mySeq !== sessionSeq || !remaining.length) return
        sessionFailed = true
        const notice = unconfiguredNotice()
        await dispatchPageAction('applyTranslations', {
          session: myPageSession,
          items: remaining.map((it) => ({ id: it.id, text: notice })),
        })
        showToast(
          currentL(
            '未配置 AI 翻译 — 请在 mdr://ai 设置',
            'AI translator unavailable — configure in mdr://ai',
          ),
        )
      }

      if (!sessionVerified) {
        // Translate the first item alone so offline / unconfigured AI fails fast
        const first = queue.shift()!
        try {
          const res = await mdrBridge.ai.translate({
            text: first.text,
            targetLang: lang,
            glossary,
          })
          if (mySeq !== sessionSeq) continue
          sessionVerified = true
          await dispatchPageAction('applyTranslations', {
            session: myPageSession,
            items: [{ id: first.id, text: res?.translated || first.text }],
          })
        } catch {
          if (mySeq !== sessionSeq) continue
          const rest = [first, ...queue.splice(0)]
          await failRemaining(rest)
          break
        }
        continue
      }

      const CONCURRENCY = 3
      const chunk = queue.splice(0, CONCURRENCY)
      const settled = await Promise.allSettled(
        chunk.map((it) =>
          mdrBridge.ai.translate({
            text: it.text,
            targetLang: lang,
            glossary,
          }),
        ),
      )
      if (mySeq !== sessionSeq) continue

      const applied: BatchItem[] = []
      const failedInChunk: BatchItem[] = []
      settled.forEach((res, idx) => {
        const item = chunk[idx]
        if (res.status === 'fulfilled') {
          applied.push({ id: item.id, text: res.value?.translated || item.text })
        } else {
          failedInChunk.push(item)
        }
      })

      if (applied.length) {
        await dispatchPageAction('applyTranslations', {
          session: myPageSession,
          items: applied,
        })
      }
      if (failedInChunk.length) {
        const rest = [...failedInChunk, ...queue.splice(0)]
        await failRemaining(rest)
        break
      }
    }
  } finally {
    running = false
    if (queue.length > 0 && !sessionFailed) {
      void drainQueue()
    }
  }
}
