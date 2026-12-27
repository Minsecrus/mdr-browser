import { iconSvg } from '@shared/index'

/**
 * Citation & Figure Peek (hover `[12]`, `Fig. 3`, `Theorem 2.1`)
 * + Pin Figure / Formula floating draggable corner overlay.
 */

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface CitationPinController {
  attach(getRoot: () => HTMLElement | Document | null): void
  pinElement(title: string, content: string | HTMLElement): void
  destroy(): void
}

export function createCitationPinController(): CitationPinController {
  let getRoot: () => HTMLElement | Document | null = () => null
  const pinnedCards: HTMLElement[] = []

  const peek = document.createElement('div')
  peek.className = 'rdr-peek-card'
  peek.hidden = true
  document.body.appendChild(peek)

  let hideTimer: number | undefined

  const findReference = (token: string): string | null => {
    const root = getRoot()
    if (!root) return null
    const body = root instanceof Document ? root.body : root
    if (!body) return null

    // 1. Numeric citation `[12]`
    const citeNum = /^\[(\d+)\]$/.exec(token)
    if (citeNum) {
      const n = citeNum[1]
      const blocks = Array.from(body.querySelectorAll('li, p, tr, dd'))
      const hit = blocks.find((b) => new RegExp(`^\\s*(\\[${n}\\]|${n}\\.)\\s+`).test(b.textContent ?? ''))
      if (hit) return `<strong>Reference [${n}]</strong><div style="margin-top:4px">${esc(hit.textContent?.trim().slice(0, 360) ?? '')}</div>`
    }

    // 2. Figure / Table / Theorem / Equation
    const labelMatch = /^(Fig(?:ure)?\.?|Table|Theorem|Lemma|Proposition|Eq(?:uation)?\.?)\s*([\d.]+)/i.exec(token)
    if (labelMatch) {
      const kind = labelMatch[1]
      const num = labelMatch[2]
      const re = new RegExp(`${kind.replace('.', '\\.?')}\\s*${num.replace('.', '\\.')}[:.\\s]`, 'i')
      const figs = Array.from(body.querySelectorAll('figure, figcaption, p, blockquote, div'))
      const hit = figs.find((el) => re.test(el.textContent ?? '') && (el.textContent?.length ?? 0) < 600)
      if (hit) {
        const img = hit.closest('figure')?.querySelector('img') ?? hit.querySelector('img')
        return `<strong>${esc(token)}</strong>${
          img ? `<div style="margin:6px 0"><img src="${img.src}" style="max-width:100%;max-height:160px;border-radius:6px" /></div>` : ''
        }<div style="margin-top:4px">${esc(hit.textContent?.trim().slice(0, 320) ?? '')}</div>`
      }
    }

    // 3. LaTeX cite/ref pill
    const byId = body.querySelector(`[id="${CSS.escape(token)}"]`)
    if (byId) return `<strong>${esc(token)}</strong><div style="margin-top:4px">${esc(byId.textContent?.trim().slice(0, 300) ?? '')}</div>`
    return null
  }

  const onMouseOver = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null
    if (!target || peek.contains(target)) return
    let token = ''
    if (target.dataset?.cite) token = target.dataset.cite
    else if (target.dataset?.ref) token = target.dataset.ref
    else if (target.tagName === 'A' || target.tagName === 'SUP' || target.tagName === 'SPAN') {
      const txt = target.textContent?.trim() ?? ''
      if (/^(\[\d+\]|(?:Fig(?:ure)?\.?|Table|Theorem|Lemma|Eq(?:uation)?\.?)\s*[\d.]+)$/i.test(txt)) {
        token = txt
      }
    }
    if (!token) return
    const html = findReference(token)
    if (!html) return
    clearTimeout(hideTimer)
    peek.innerHTML = html
    peek.hidden = false
    peek.style.left = `${Math.min(window.innerWidth - 430, Math.max(12, e.clientX + 12))}px`
    peek.style.top = `${Math.min(window.innerHeight - 240, Math.max(54, e.clientY + 14))}px`
  }

  const onMouseOut = (e: MouseEvent) => {
    const rel = e.relatedTarget as Node | null
    if (rel && peek.contains(rel)) return
    hideTimer = window.setTimeout(() => {
      peek.hidden = true
    }, 180)
  }

  // Double-click any displayed equation or figure image to pin it to corner
  const onDblClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null
    if (!target) return
    const mathBlock = target.closest<HTMLElement>('.mdr-math-block, .katex-display')
    if (mathBlock) {
      pinElement('公式图钉', mathBlock.cloneNode(true) as HTMLElement)
      return
    }
    const figImg = target.closest<HTMLImageElement>('article img, .rdr-doc img')
    if (figImg) {
      const clone = document.createElement('img')
      clone.src = figImg.src
      clone.style.cssText = 'max-width:100%;border-radius:6px'
      pinElement(figImg.alt || '图表图钉', clone)
    }
  }

  function pinElement(title: string, content: string | HTMLElement) {
    const card = document.createElement('div')
    card.className = 'rdr-pinned-card'
    const offset = pinnedCards.length * 22
    card.style.right = `${20 + offset}px`
    card.style.bottom = `${44 + offset}px`

    card.innerHTML = `
      <div class="rdr-pinned-head">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(title)}</span>
        <button class="mdr-icon-btn" style="width:24px;height:24px" title="关闭" aria-label="关闭">${iconSvg('close', 15)}</button>
      </div>
      <div class="rdr-pinned-body"></div>
    `
    const body = card.querySelector<HTMLElement>('.rdr-pinned-body')!
    if (typeof content === 'string') {
      body.innerHTML = `<div class="mdr-prose" style="font-size:13px">${esc(content)}</div>`
    } else {
      body.appendChild(content)
    }

    // Drag card by header
    const head = card.querySelector<HTMLElement>('.rdr-pinned-head')!
    head.addEventListener('mousedown', (e) => {
      if ((e.target as Element).closest('button')) return
      const rect = card.getBoundingClientRect()
      const dx = e.clientX - rect.left
      const dy = e.clientY - rect.top
      card.style.right = 'auto'
      card.style.bottom = 'auto'
      card.style.left = `${rect.left}px`
      card.style.top = `${rect.top}px`

      const onMove = (ev: MouseEvent) => {
        card.style.left = `${Math.max(4, Math.min(window.innerWidth - 100, ev.clientX - dx))}px`
        card.style.top = `${Math.max(48, Math.min(window.innerHeight - 60, ev.clientY - dy))}px`
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    })

    card.querySelector('button')!.addEventListener('click', () => {
      card.remove()
      const i = pinnedCards.indexOf(card)
      if (i >= 0) pinnedCards.splice(i, 1)
    })

    pinnedCards.push(card)
    document.body.appendChild(card)
  }

  document.addEventListener('mouseover', onMouseOver)
  document.addEventListener('mouseout', onMouseOut)
  document.addEventListener('dblclick', onDblClick)
  peek.addEventListener('mouseenter', () => clearTimeout(hideTimer))
  peek.addEventListener('mouseleave', () => {
    peek.hidden = true
  })

  return {
    attach(fn) {
      getRoot = fn
    },
    pinElement,
    destroy() {
      document.removeEventListener('mouseover', onMouseOver)
      document.removeEventListener('mouseout', onMouseOut)
      document.removeEventListener('dblclick', onDblClick)
      peek.remove()
      for (const c of pinnedCards) c.remove()
      pinnedCards.length = 0
    },
  }
}
