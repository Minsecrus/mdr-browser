import { iconSvg, mdrBridge } from '@shared/index'
import type { ReaderLocation } from '../types'
import type { AnnotationsController } from './annotations'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface ReaderBookmark {
  id: string
  label: string
  location: ReaderLocation
  createdAt: number
}

export type CompanionTab = 'annotations' | 'bookmarks' | 'translate' | 'notes'

export interface CompanionController {
  setDocument(opts: {
    docHash: string
    title: string
    isReload?: boolean
    getTextRoot: () => HTMLElement | Document | null
    getLocation?: () => ReaderLocation
    restoreLocation?: (loc: ReaderLocation) => Promise<void> | void
    getCurrentLabel?: () => string
  }): Promise<void>
  openTab(tab: CompanionTab): void
  translateSelection(text: string): Promise<void>
  syncScrollFraction(fraction: number): void
  refreshAnnotations(): Promise<void>
}

export function createCompanionController(
  drawer: HTMLElement,
  annotations: AnnotationsController,
  toast: (msg: string) => void,
): CompanionController {
  let activeTab: CompanionTab = 'annotations'
  let docHash = ''
  let docTitle = ''
  let getTextRoot: () => HTMLElement | Document | null = () => null
  let getLocation: () => ReaderLocation = () => ({ fraction: 0 })
  let restoreLocation: (loc: ReaderLocation) => Promise<void> | void = () => {}
  let getCurrentLabel: () => string = () => ''
  let syncScroll = true
  let noteSaveTimer: number | undefined
  let activeNoteKey = ''
  let pendingNoteSave: { key: string; value: string } | null = null

  const flushPendingNoteSave = () => {
    clearTimeout(noteSaveTimer)
    noteSaveTimer = undefined
    if (pendingNoteSave) {
      const { key, value } = pendingNoteSave
      pendingNoteSave = null
      void mdrBridge.db.preferences.set(key, value)
    }
  }

  drawer.innerHTML = `
    <div class="rdr-drawer-head">
      <div class="mdr-segmented" id="cmp-tabs" style="padding:2px">
        <button data-tab="annotations" class="active" style="height:24px;padding:0 8px;font-size:12px">批注</button>
        <button data-tab="bookmarks" style="height:24px;padding:0 8px;font-size:12px">书签</button>
        <button data-tab="translate" style="height:24px;padding:0 8px;font-size:12px">对照翻译</button>
        <button data-tab="notes" style="height:24px;padding:0 8px;font-size:12px">笔记</button>
      </div>
      <button class="mdr-icon-btn" id="cmp-close" style="width:28px;height:28px" title="关闭" aria-label="关闭">${iconSvg('close', 16)}</button>
    </div>
    <div class="rdr-drawer-body" id="cmp-body"></div>
  `

  const body = drawer.querySelector<HTMLElement>('#cmp-body')!
  drawer.querySelector('#cmp-close')!.addEventListener('click', () => {
    drawer.hidden = true
  })

  const renderTranslateError = (host: HTMLElement, err: unknown) => {
    const rawMsg = err instanceof Error ? err.message : String(err || '')
    const msg = rawMsg.trim() || '未配置可用的 AI 提供商或网络离线'
    host.innerHTML = `
      <div class="mdr-card" style="padding:12px;border-color:var(--md-sys-color-error);display:flex;flex-direction:column;gap:8px">
        <div style="font-size:13px;font-weight:600;color:var(--md-sys-color-error)">对照翻译不可用</div>
        <div class="mdr-muted" style="font-size:12px;line-height:1.5">${esc(msg)}</div>
        <div class="mdr-row" style="gap:6px">
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-open-ai>配置 AI</button>
        </div>
      </div>
    `
    host.querySelector('[data-open-ai]')?.addEventListener('click', () => {
      void mdrBridge.browser.openUrl('mdr://ai')
    })
  }

  const bookmarkKey = () => `reader_bookmarks:${docHash || 'scratch'}`

  const renderBookmarksTab = async () => {
    const list = docHash
      ? await mdrBridge.db.preferences.get<ReaderBookmark[]>(bookmarkKey(), []).catch(() => [])
      : []
    const bookmarks = Array.isArray(list) ? list : []

    body.innerHTML = `
      <div class="mdr-between" style="margin-bottom:8px">
        <span class="mdr-muted" style="font-size:12px">${bookmarks.length} 个书签</span>
        <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="bm-add" ${docHash ? '' : 'disabled'}>+ 添加书签</button>
      </div>
      <div id="bm-items" style="display:flex;flex-direction:column;gap:8px">
        ${
          bookmarks.length
            ? bookmarks
                .map((bm) => {
                  const pct = Math.round((bm.location?.fraction || 0) * 100)
                  const posTag =
                    bm.location?.page != null && bm.location.page > 0
                      ? `P.${bm.location.page}`
                      : `${pct}%`
                  return `<div class="mdr-card" style="padding:10px;cursor:pointer" data-bm-jump="${esc(bm.id)}">
                    <div class="mdr-between" style="gap:6px">
                      <span style="font-size:12.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(bm.label)}</span>
                      <span class="mdr-pill mdr-num" style="font-size:11px;flex:none">${esc(posTag)}</span>
                    </div>
                    <div class="mdr-between" style="margin-top:6px">
                      <span class="mdr-muted" style="font-size:11px">${new Date(bm.createdAt).toLocaleString()}</span>
                      <button class="mdr-btn mdr-btn-text mdr-btn-sm" data-bm-del="${esc(bm.id)}" style="height:22px;padding:0 6px;font-size:11px">删除</button>
                    </div>
                  </div>`
                })
                .join('')
            : `<div class="mdr-muted" style="padding:20px 8px;text-align:center;font-size:12.5px">暂无书签</div>`
        }
      </div>
    `

    body.querySelector('#bm-add')?.addEventListener('click', async () => {
      if (!docHash) return
      const loc = getLocation()
      const pct = Math.round((loc.fraction || 0) * 100)
      const autoLabel =
        loc.label?.trim() ||
        getCurrentLabel().trim() ||
        (loc.page != null && loc.page > 0 ? `第 ${loc.page} 页` : `进度 ${pct}%`)
      const item: ReaderBookmark = {
        id: `bm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        label: autoLabel,
        location: { ...loc },
        createdAt: Date.now(),
      }
      const next = [item, ...bookmarks]
      await mdrBridge.db.preferences.set(bookmarkKey(), next)
      toast('已添加书签')
      await renderBookmarksTab()
    })

    body.querySelector('#bm-items')?.addEventListener('click', async (e) => {
      const del = (e.target as Element).closest<HTMLButtonElement>('[data-bm-del]')
      if (del) {
        e.stopPropagation()
        const id = del.dataset.bmDel!
        const next = bookmarks.filter((x) => x.id !== id)
        await mdrBridge.db.preferences.set(bookmarkKey(), next)
        toast('已删除书签')
        await renderBookmarksTab()
        return
      }
      const card = (e.target as Element).closest<HTMLElement>('[data-bm-jump]')
      if (card) {
        const hit = bookmarks.find((x) => x.id === card.dataset.bmJump)
        if (hit) {
          await restoreLocation(hit.location)
          toast(`已跳转：${hit.label}`)
        }
      }
    })
  }

  const renderTab = async () => {
    drawer.querySelectorAll<HTMLButtonElement>('#cmp-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activeTab)
    })

    if (activeTab === 'annotations') {
      await annotations.renderList(body)
      return
    }

    if (activeTab === 'bookmarks') {
      await renderBookmarksTab()
      return
    }

    if (activeTab === 'translate') {
      body.innerHTML = `
        <div class="mdr-between" style="margin-bottom:10px">
          <button class="mdr-btn mdr-btn-tonal mdr-btn-sm" id="tr-all">翻译当前段落</button>
          <label class="mdr-row" style="font-size:12px;gap:5px;cursor:pointer">
            <input type="checkbox" class="mdr-switch" id="tr-sync" ${syncScroll ? 'checked' : ''} style="transform:scale(0.82)" />
            <span>同步滚动</span>
          </label>
        </div>
        <div id="tr-list" style="display:flex;flex-direction:column;gap:10px">
          <div class="mdr-muted" style="font-size:12.5px">暂无翻译</div>
        </div>
      `
      body.querySelector<HTMLInputElement>('#tr-sync')!.addEventListener('change', (e) => {
        syncScroll = (e.target as HTMLInputElement).checked
      })
      const trBtn = body.querySelector<HTMLButtonElement>('#tr-all')!
      trBtn.addEventListener('click', async () => {
        const listEl = body.querySelector<HTMLElement>('#tr-list')!
        const root = getTextRoot()
        const el = root instanceof Document ? root.body : root
        if (!el) return
        const paras = Array.from(el.querySelectorAll<HTMLElement>('p, li, h1, h2, h3'))
          .filter((p) => !p.closest('pre, code, .katex, math, nav'))
          .map((p) => p.textContent?.trim() ?? '')
          .filter((t) => t.length >= 16)
          .slice(0, 18)

        if (!paras.length) {
          listEl.innerHTML = `<div class="mdr-muted" style="font-size:12.5px">当前视图无可翻译段落</div>`
          return
        }
        trBtn.disabled = true
        listEl.innerHTML = `<div class="mdr-muted" style="font-size:12.5px">翻译 ${paras.length} 段中…</div>`
        try {
          const cards: string[] = []
          for (const p of paras) {
            const res = await mdrBridge.ai.translate({ text: p, targetLang: 'zh-CN' })
            if (!res || typeof res.translated !== 'string') {
              throw new Error('AI 翻译服务未配置或返回为空')
            }
            cards.push(`
              <div class="mdr-card" style="padding:10px">
                <div class="mdr-muted" style="font-size:11.5px;margin-bottom:4px">${esc(p.slice(0, 140))}</div>
                <div class="mdr-prose" style="font-size:13.5px;line-height:1.65">${esc(res.translated)}</div>
              </div>
            `)
            listEl.innerHTML = cards.join('')
          }
        } catch (err) {
          renderTranslateError(listEl, err)
        } finally {
          trBtn.disabled = false
        }
      })
      return
    }

    // Markdown Notes Companion
    const noteKey = `reader_note:${docHash || 'scratch'}`
    activeNoteKey = noteKey
    const saved = await mdrBridge.db.preferences.get<string>(noteKey, `# ${docTitle || 'Notes'}\n\n`)
    body.innerHTML = `
      <div class="mdr-between" style="margin-bottom:8px">
        <span class="mdr-muted" style="font-size:12px">笔记</span>
        <button class="mdr-icon-btn" id="nt-copy" title="复制笔记" aria-label="复制笔记" style="width:28px;height:28px">${iconSvg('copy', 15)}</button>
      </div>
      <textarea class="mdr-textarea mdr-mono" id="nt-editor" style="width:100%;height:calc(100% - 42px);min-height:360px;font-size:12.5px;line-height:1.6;resize:none"></textarea>
    `
    const ta = body.querySelector<HTMLTextAreaElement>('#nt-editor')!
    ta.value = saved
    ta.addEventListener('input', () => {
      pendingNoteSave = { key: activeNoteKey, value: ta.value }
      clearTimeout(noteSaveTimer)
      noteSaveTimer = window.setTimeout(() => {
        flushPendingNoteSave()
      }, 300)
    })
    body.querySelector('#nt-copy')!.addEventListener('click', () => {
      void mdrBridge.fs.copyText(ta.value)
      toast('已复制笔记')
    })
  }

  drawer.querySelector('#cmp-tabs')!.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-tab]')
    if (!btn) return
    flushPendingNoteSave()
    activeTab = btn.dataset.tab as CompanionTab
    void renderTab()
  })

  return {
    async setDocument(opts) {
      const sameDoc = Boolean(opts.isReload || (docHash && opts.docHash === docHash))
      const nextNoteKey = `reader_note:${opts.docHash || 'scratch'}`
      const ta = body.querySelector<HTMLTextAreaElement>('#nt-editor')
      const editingNote =
        !drawer.hidden && sameDoc && activeTab === 'notes' && Boolean(ta) && document.activeElement === ta

      if (!editingNote) flushPendingNoteSave()
      docHash = opts.docHash
      docTitle = opts.title
      getTextRoot = opts.getTextRoot
      getLocation = opts.getLocation ?? (() => ({ fraction: 0 }))
      restoreLocation = opts.restoreLocation ?? (() => {})
      getCurrentLabel = opts.getCurrentLabel ?? (() => '')

      if (editingNote && ta) {
        if (activeNoteKey !== nextNoteKey) {
          activeNoteKey = nextNoteKey
          pendingNoteSave = { key: activeNoteKey, value: ta.value }
          flushPendingNoteSave()
        }
        return
      }
      if (!drawer.hidden) await renderTab()
    },
    openTab(tab) {
      activeTab = tab
      drawer.hidden = false
      void renderTab()
    },
    async translateSelection(text: string) {
      activeTab = 'translate'
      drawer.hidden = false
      await renderTab()
      const listEl = body.querySelector<HTMLElement>('#tr-list')
      if (!listEl) return
      try {
        const res = await mdrBridge.ai.translate({ text, targetLang: 'zh-CN' })
        if (!res || typeof res.translated !== 'string') {
          throw new Error('AI 翻译服务未配置或返回为空')
        }
        listEl.insertAdjacentHTML(
          'afterbegin',
          `<div class="mdr-card" style="padding:10px">
             <div class="mdr-muted" style="font-size:11.5px;margin-bottom:4px">${esc(text)}</div>
             <div class="mdr-prose" style="font-size:13.5px">${esc(res.translated)}</div>
           </div>`,
        )
      } catch (err) {
        renderTranslateError(listEl, err)
      }
    },
    syncScrollFraction(fraction: number) {
      if (drawer.hidden || !syncScroll || activeTab !== 'translate') return
      const max = Math.max(0, body.scrollHeight - body.clientHeight)
      body.scrollTop = fraction * max
    },
    async refreshAnnotations() {
      if (!drawer.hidden && activeTab === 'annotations') {
        await annotations.renderList(body)
      }
    },
  }
}
