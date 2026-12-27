/**
 * Micro Core Stub for mdr-browser Isolated-World Page Agent (ADR-0002 D3).
 * Target <= 5 KB minified (`dist/inject/mdr-page-agent.js`).
 */

import type {
  MdrActionHandler,
  MdrAgentConfig,
  MdrModuleHandlers,
  MdrPageAgentApi,
  MdrPageStateSnapshot,
  MdrPatch,
} from './types'

export type { DesignTokenSnapshot, MdrAgentConfig, MdrModuleName, MdrPageAgentApi, MdrPatch } from './types'

const w = window
const d = document

if (!w.__mdrPageAgent) {
  const def = !w.__mdrConfig
  const cfg: Partial<MdrAgentConfig> = { ...w.__mdrConfig }
  const on = (t: EventTarget, ev: string, fn: (e: any) => void, opt?: boolean | AddEventListenerOptions) =>
    t.addEventListener(ev, fn, opt)
  const closest = (el: EventTarget | null, sel: string) => (el as Element | null)?.closest?.(sel) as any
  const selTxt = () => getSelection()?.toString().trim() || ''
  const now = () => performance.now()

  const deep = (el?: EventTarget | null) => {
    let n: any = el instanceof Element ? el : d.activeElement
    while (n?.shadowRoot?.activeElement) n = n.shadowRoot.activeElement
    return n as HTMLElement | null
  }
  const editable = (el?: EventTarget | null) => {
    const h = deep(el)
    return Boolean(h && (h.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(h.tagName)))
  }
  const isUi = (el: Node | null) => {
    for (let c: any = el; c; c = c.host || c.parentNode) if (c.hasAttribute?.('data-mdr-agent-ui')) return true
    return false
  }

  const handlers = new Map<string, MdrActionHandler>()
  const cfgHooks: Array<(p: Partial<MdrAgentConfig>) => void> = []
  const stateHooks: Array<() => Record<string, boolean>> = []
  const ptAc = new AbortController()
  const sig = ptAc.signal
  const pOn = (t: EventTarget, ev: string, fn: (e: any) => void, cap = false) => on(t, ev, fn, { capture: cap, signal: sig })
  const reqMod = (q: Record<string, string>) => w.__mdrHost?.request?.<{ ok?: boolean }>('loadAgentModule', q)
  let ptReady = false

  w.__mdrRegisterModule = (name: string, modHandlers: MdrModuleHandlers) => {
    if (name === 'page-tools') ((ptReady = true), ptAc.abort())
    for (const [k, fn] of Object.entries(modHandlers)) {
      if (k === 'configure') cfgHooks.push(fn as (p: Partial<MdrAgentConfig>) => void)
      else if (k === 'getState') stateHooks.push(fn as () => Record<string, boolean>)
      else handlers.set(k, fn)
    }
  }

  const readState = (reqId?: string): MdrPageStateSnapshot => {
    const st: MdrPageStateSnapshot = {
      url: location.href,
      redline: false,
      a11yAudit: false,
      tabOrder: false,
      easingEditor: false,
      translateBilingual: false,
      readerView: false,
      focusRuler: false,
      godMode: Boolean(cfg.godMode),
      distractionPicker: false,
      tearOffPicker: false,
      physicsDestruction: false,
    }
    for (const fn of stateHooks) Object.assign(st, fn())
    if (reqId) st.reqId = reqId
    return st
  }

  const reportState = (reqId?: string): MdrPageStateSnapshot => {
    const st = readState(reqId)
    w.__mdrHost?.send('agentResult', { kind: 'pageState', data: st })
    return st
  }
  w.__mdrReportState = reportState

  on(w, 'pagehide', () => {
    if (!stateHooks.length) return
    const st = readState()
    if (
      st.redline ||
      st.a11yAudit ||
      st.tabOrder ||
      st.easingEditor ||
      st.translateBilingual ||
      st.readerView ||
      st.focusRuler ||
      st.distractionPicker ||
      st.tearOffPicker ||
      st.physicsDestruction
    ) {
      w.__mdrHost?.send('agentResult', {
        kind: 'pageState',
        data: {
          url: location.href,
          redline: false,
          a11yAudit: false,
          tabOrder: false,
          easingEditor: false,
          translateBilingual: false,
          readerView: false,
          focusRuler: false,
          godMode: false,
          distractionPicker: false,
          tearOffPicker: false,
          physicsDestruction: false,
        },
      })
    }
  })

  const parse = (v: unknown): Record<string, unknown> => {
    let o: any = typeof v === 'object' && v ? v : {}
    if (typeof v === 'string') {
      try {
        o = JSON.parse(v) || {}
      } catch {
        return {}
      }
    }
    return o.payload ? { ...o, ...(typeof o.payload === 'string' ? parse(o.payload) : o.payload) } : o
  }

  const extractText = () => {
    const r = d.querySelector('article,main,[role="main"]') || d.body
    return r ? ((r as HTMLElement).innerText || r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 16_384) : ''
  }

  // 10s dwell FTS5 indexer (only runs timer when enabled)
  let dwellId = 0
  let dwellMs = 0
  let dwellUrl = ''
  const dwellSent = new Set<string>()
  const syncDwell = () => {
    if (!(cfg.dwellIndexEnabled ?? def)) return dwellId && (clearInterval(dwellId), (dwellId = 0))
    if (dwellId) return
    const url = () => location.href.split('#')[0]
    dwellUrl = url()
    dwellId = w.setInterval(() => {
      const cur = url()
      if (cur !== dwellUrl) ((dwellUrl = cur), (dwellMs = 0))
      if (dwellSent.has(cur) || d.hidden || (dwellMs += 1000) < 10_000) return
      dwellSent.add(cur)
      const snippet = extractText()
      if (snippet.length >= 40) w.__mdrHost?.send('reportDwellText', { url: cur, title: d.title || location.hostname, snippet })
    }, 1000)
  }

  // Video playback speed & autoplay guard (binds lazily only when configured)
  let mediaBound = false
  let lastAct = 0
  const rateVal = () => (cfg.videoRate && Math.abs(cfg.videoRate - 1) > 1e-4 ? cfg.videoRate : 0)
  const syncMedia = () => {
    if (mediaBound || (!cfg.blockAutoplay && !rateVal())) return
    mediaBound = true
    on(w, 'pointerdown', () => (lastAct = now()), { capture: true, passive: true })
    on(
      d,
      'play',
      (e: Event) => {
        const m = e.target as HTMLMediaElement | null
        if (!m || !/^(VIDEO|AUDIO)$/.test(m.tagName)) return
        const r = rateVal()
        if (r) m.playbackRate = r
        if (cfg.blockAutoplay && now() - lastAct > 1500) m.pause()
      },
      true,
    )
  }

  // Hotkeys + lightweight Vim navigation
  const sc = (y: number, rel?: boolean) => (rel ? scrollBy : scrollTo)({ top: y, behavior: 'smooth' })
  const skipVim = (e: KeyboardEvent) =>
    !(cfg.vimEnabled ?? def) || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey || Boolean(d.getElementById('mdr-vim-hints'))
  let lastG = 0
  on(
    w,
    'keydown',
    (e: KeyboardEvent) => {
      lastAct = now()
      const k = e.key
      const kl = k.toLowerCase()
      const pd = () => e.preventDefault()
      const sp = () => (pd(), e.stopPropagation())
      if (e.ctrlKey && e.altKey && e.shiftKey && kl === 'p') return (pd(), dispatch('physicsDestruction', { toggle: true }))
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && kl === 'c' && !editable(e.target)) return (sp(), dispatch('smartCopy', { asTsv: e.altKey }))
      if (skipVim(e) || k === 'Escape' || editable(e.target)) return
      if (kl === 'f') (sp(), dispatch('vimHints', { enabled: true, background: k === 'F' }))
      else if (k === 'j' || k === 'k') (pd(), sc(k === 'j' ? 110 : -110, true))
      else if (k === 'H' || k === 'L') (pd(), history.go(k === 'H' ? -1 : 1))
      else if (k === 'G') (pd(), sc(d.documentElement.scrollHeight))
      else if (k === 'g') {
        const t = now()
        if (t - lastG < 400) (pd(), (lastG = 0), sc(0))
        else lastG = t
      }
    },
    true,
  )
  on(w, 'keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || skipVim(e)) return
    const a = deep()
    if (a && a.tagName !== 'SELECT' && editable(a)) a.blur()
  })

  // Passive lazy triggers -> auto-unregistered once `page-tools` loads
  let gDown = false
  let dragPending = false
  pOn(
    w,
    'mousedown',
    (e: MouseEvent) => {
      if (!(cfg.gesturesEnabled ?? def) || e.button !== 2) return
      gDown = true
      const { clientX: x, clientY: y } = e
      void reqMod({ module: 'page-tools' })?.then((r) => (ptReady || r?.ok) && gDown && dispatch('startGesture', { x, y }))
    },
    true,
  )
  pOn(
    w,
    'mouseup',
    (e: MouseEvent) => {
      if (e.button === 2) gDown = false
      else if (e.button === 0 && (cfg.miniMenuEnabled ?? def) && !isUi(e.target as Node)) {
        setTimeout(() => {
          if (ptReady || selTxt().length < 2) return
          const n = getSelection()?.anchorNode
          if (!editable(n instanceof Element ? n : n?.parentElement)) dispatch('showSelectionMenu')
        }, 10)
      }
    },
    true,
  )

  pOn(
    w,
    'dragstart',
    (e: DragEvent) => {
      if (!(cfg.superDragEnabled ?? def)) return
      const sel = selTxt()
      const img = !sel && closest(e.target, 'img')
      const a = !sel && !img && closest(e.target, 'a[href]')
      const row = img?.src
        ? ['image', img.alt, img.currentSrc || img.src]
        : a?.href
          ? ['link', a.textContent?.trim(), a.href]
          : sel
            ? ['text', sel, '']
            : null
      if (row) ((dragPending = true), dispatch('startSuperDrag', { x: e.clientX, y: e.clientY, kind: row[0], text: row[1] || '', url: row[2] }))
    },
    true,
  )
  pOn(w, 'dragover', (e: DragEvent) => dragPending && !editable(e.target) && e.preventDefault())
  pOn(w, 'dragend', () => (dragPending = false))

  pOn(
    d,
    'dblclick',
    (e: MouseEvent) =>
      (cfg.videoGesturesEnabled ?? def) &&
      closest(e.target, 'video') &&
      dispatch('activateVideoGestures', { clientX: e.clientX, clientY: e.clientY }),
    true,
  )

  pOn(d, 'mouseover', (e: MouseEvent) => {
    if (!cfg.codeRunnerEnabled || isUi(e.target as Node)) return
    const pre = closest(e.target, 'pre')
    if (pre && (pre.querySelector('code')?.textContent?.trim().length ?? 0) >= 8) dispatch('activateCodeRunner')
  })

  const configure = (patch: Partial<MdrAgentConfig>) => {
    w.__mdrConfig = Object.assign(cfg, patch)
    syncDwell()
    syncMedia()
    for (const p of patch.domPatches || []) {
      if (p.selector) {
        try {
          d.querySelectorAll(p.selector).forEach((el) => (p.payload ? (el.textContent = p.payload) : el.remove()))
        } catch {}
      }
    }
    for (const fn of cfgHooks) fn(patch)
    if (patch.godMode) dispatch('godMode', { enabled: true, spoofVisibility: true })
    if (patch.autoReader) dispatch('readerView', { enabled: true })
  }

  function dispatch(action: string, rawPayload?: unknown): unknown {
    const args = parse(rawPayload)
    if (action === 'configure') return (configure(args as Partial<MdrAgentConfig>), true)
    if (action === 'queryPageState') return reportState(typeof args.reqId === 'string' ? args.reqId : undefined)
    if (action === 'extractPageText') return { title: d.title, text: extractText(), url: location.href }
    const fn = handlers.get(action)
    if (fn) return fn(args, rawPayload)
    const p = reqMod({ action })
    return p ? p.then((r) => (r?.ok ? handlers.get(action)?.(args, rawPayload) ?? null : null)).catch(() => null) : null
  }

  const k1: Record<string, string> = {
    applyTranslations: 'items',
    applyPatches: 'patches',
    extractDesignTokens: 'showDrawer',
    tearOffElement: 'selector',
    smartCopy: 'asTsv',
  }
  const k2: Record<string, [string, unknown]> = {
    godMode: ['spoofVisibility', true],
    vimHints: ['background', false],
    easingEditor: ['bezier', undefined],
  }

  w.__mdrDispatch = dispatch
  w.__mdrPageAgent = new Proxy(
    { version: '2.1.0', configure, invoke: (c: string, a = {}) => dispatch(c, a) } as Record<string, unknown>,
    {
      get: (t, p: string) =>
        p in t
          ? t[p]
          : (a?: unknown, b?: any) =>
              dispatch(
                p,
                p === 'translateBilingual'
                  ? { enabled: a, ...b }
                  : k1[p]
                    ? { [k1[p]]: a }
                    : k2[p]
                      ? { enabled: a, [k2[p][0]]: b === undefined ? k2[p][1] : b }
                      : a === undefined
                        ? {}
                        : { enabled: Boolean(a) },
              ),
    },
  ) as unknown as MdrPageAgentApi

  configure(cfg)
}
