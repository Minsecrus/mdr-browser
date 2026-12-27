import type { FormatContext, ReaderLocation, ViewerHandle } from '../types'

function parsePageFromHash(hash: string): number | null {
  const m = /(?:^|[#&])page=(\d+)/i.exec(hash)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
}

function estimatePdfPages(bytes: Uint8Array): number {
  try {
    const sample = bytes.length > 2 * 1024 * 1024 ? bytes.subarray(0, 2 * 1024 * 1024) : bytes
    const text = new TextDecoder('latin1').decode(sample)
    const countMatches = [...text.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,160}?\/Count\s+(\d+)/g)]
    if (countMatches.length) {
      const maxCount = Math.max(...countMatches.map((m) => Number(m[1]) || 0))
      if (maxCount > 0) return maxCount
    }
    const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g)
    return pageMatches ? pageMatches.length : 0
  } catch {
    return 0
  }
}

/**
 * Integrates Chromium's built-in PDFium viewer inside mdr://reader while
 * preserving page number across live reload and connecting to the unified
 * annotations / companion / sibling-dir drawers.
 */
export async function renderPdfPreview(ctx: FormatContext): Promise<ViewerHandle> {
  ctx.container.classList.add('full-bleed')
  const { url, revoke } = await ctx.file.getObjectUrl('application/pdf')
  const headBytes = await ctx.file.readRange(0, Math.min(ctx.file.size || 262144, 262144)).catch(() => new Uint8Array(0))
  const totalPages = estimatePdfPages(headBytes)
  let currentPage = parsePageFromHash(window.location.hash) ?? 1
  if (totalPages > 0 && currentPage > totalPages) currentPage = totalPages

  ctx.toolbarSlot.innerHTML = ''

  const computeFraction = (page: number) =>
    totalPages > 1 ? Math.min(1, Math.max(0, (page - 1) / (totalPages - 1))) : 0

  const syncUi = (notify = true) => {
    if (notify) {
      ctx.onLocation({ fraction: computeFraction(currentPage), page: currentPage })
    }
  }

  let iframe: HTMLIFrameElement | null = null

  const syncPageFromFrame = () => {
    try {
      const frameHash = iframe?.contentWindow?.location?.hash ?? ''
      const p = parsePageFromHash(frameHash)
      if (p && p !== currentPage) {
        currentPage = totalPages > 0 ? Math.min(totalPages, p) : p
        syncUi(true)
      }
    } catch {
      // Cross-origin PDFium extension frame cannot be read directly
    }
  }

  const syncHostRulerToFrame = (frame: HTMLIFrameElement | null) => {
    if (!frame || document.body.dataset.mdrRuler !== '1') return
    const msg = { type: 'mdrSetHostRuler', enabled: true }
    try {
      frame.contentWindow?.postMessage(msg, '*')
    } catch {
      // ignore
    }
    try {
      const frames = frame.contentWindow?.frames
      if (frames) {
        for (let i = 0; i < frames.length; i++) {
          try {
            frames[i]?.postMessage(msg, '*')
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const mountFrame = (page: number, notify = true) => {
    const clamped = Math.max(1, totalPages > 0 ? Math.min(totalPages, Math.floor(page)) : Math.floor(page))
    currentPage = clamped
    const next = document.createElement('iframe')
    next.src = `${url}#page=${currentPage}&toolbar=1`
    next.style.cssText = 'width:100%;height:100%;border:0;background:var(--md-sys-color-surface)'
    next.addEventListener('load', () => {
      syncPageFromFrame()
      syncHostRulerToFrame(next)
      window.setTimeout(() => {
        if (iframe === next) syncHostRulerToFrame(next)
      }, 350)
    })
    iframe = next
    ctx.container.replaceChildren(next)
    syncUi(notify)
  }

  const onHashChange = () => {
    const p = parsePageFromHash(window.location.hash)
    if (p && p !== currentPage) mountFrame(p)
  }

  const onMessage = (e: MessageEvent) => {
    const data = e.data as { page?: unknown; pageNumber?: unknown; type?: unknown } | null
    if (!data || typeof data !== 'object') return
    const rawPage = typeof data.page === 'number' ? data.page : typeof data.pageNumber === 'number' ? data.pageNumber : null
    if (rawPage && Number.isFinite(rawPage) && rawPage >= 1 && Math.floor(rawPage) !== currentPage) {
      currentPage = totalPages > 0 ? Math.min(totalPages, Math.floor(rawPage)) : Math.floor(rawPage)
      syncUi(true)
    }
  }

  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('message', onMessage)
  const pollId = window.setInterval(syncPageFromFrame, 500)

  mountFrame(currentPage, true)

  return {
    getLocation: (): ReaderLocation => ({ fraction: computeFraction(currentPage), page: currentPage }),
    restoreLocation: (loc: ReaderLocation) => {
      if (loc.page && loc.page >= 1) {
        mountFrame(loc.page, true)
      }
    },
    destroy() {
      window.clearInterval(pollId)
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('message', onMessage)
      revoke()
      ctx.container.classList.remove('full-bleed')
    },
  }
}
