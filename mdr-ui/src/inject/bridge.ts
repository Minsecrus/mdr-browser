import {
  MDR_UI_ATTR,
  cleanUrl,
  createShadowOverlay,
  deepActiveElement,
  escHtml,
  isEditableTarget,
  isMdrUiNode,
  resolveToggle,
  sendToHost,
  showPageToast,
} from './core-helpers'
import type { ShadowOverlayHandle } from './types'

export {
  MDR_UI_ATTR,
  cleanUrl,
  createShadowOverlay,
  deepActiveElement,
  escHtml,
  isEditableTarget,
  isMdrUiNode,
  resolveToggle,
  sendToHost,
  showPageToast,
  type ShadowOverlayHandle,
}

/** Traverses document + all open ShadowRoots to find elements matching a selector. */
export function deepQuerySelectorAll<T extends Element = HTMLElement>(
  selector: string,
  root: Document | ShadowRoot | Element = document,
): T[] {
  const out: T[] = []
  const visit = (node: Document | ShadowRoot | Element) => {
    try {
      const matched = node.querySelectorAll<T>(selector)
      for (const el of matched) {
        if (!isMdrUiNode(el)) out.push(el)
      }
      const all = node.querySelectorAll('*')
      for (const el of all) {
        if (el.hasAttribute(MDR_UI_ATTR)) continue
        if (el.shadowRoot) visit(el.shadowRoot)
      }
    } catch {
      // Ignore invalid shadow roots
    }
  }
  visit(root)
  return out
}

export function buildSelector(el: Element): string {
  if (el.id && !/^\d/.test(el.id)) return `#${CSS.escape(el.id)}`
  const parts: string[] = []
  let cur: Element | null = el
  while (cur && cur !== document.body && cur !== document.documentElement && parts.length < 4) {
    let part = cur.tagName.toLowerCase()
    const cls = Array.from(cur.classList)
      .filter((c) => !c.startsWith('mdr-') && c.length < 36)
      .slice(0, 2)
    if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.')
    parts.unshift(part)
    cur = cur.parentElement
  }
  return parts.join(' > ') || el.tagName.toLowerCase()
}

export async function copyClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}
