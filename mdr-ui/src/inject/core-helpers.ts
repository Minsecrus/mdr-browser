import type { ShadowOverlayHandle } from './types'

export const MDR_UI_ATTR = 'data-mdr-agent-ui'

const TRACK_RE = /^(?:utm_(?:source|medium|campaign|term|content|id)|spm(?:_id_from)?|vd_source|[fgdy]b?clid|mc_[ce]id|ref_src|igshid|si)$/i

export function sendToHost(type: string, payload: unknown = {}): void {
  try {
    window.__mdrHost?.send(type, payload)
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('mdr:agent', { detail: { channel: type, payload } }))
  } catch {}
}

export function cleanUrl(raw: string): string {
  try {
    const u = new URL(raw)
    for (const k of [...u.searchParams.keys()]) {
      if (TRACK_RE.test(k)) u.searchParams.delete(k)
    }
    return u.toString()
  } catch {
    return raw
  }
}

export function escHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'))
}

export function deepActiveElement(root: Document | ShadowRoot = document): Element | null {
  let a = root.activeElement
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement
  return a
}

export function isEditableTarget(el: EventTarget | null): boolean {
  let n: Element | null = el instanceof Element ? el : deepActiveElement()
  while (n?.shadowRoot?.activeElement) n = n.shadowRoot.activeElement
  const h = n as HTMLElement | null
  if (!h) return false
  const t = h.tagName
  return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || h.isContentEditable || Boolean(h.closest('[contenteditable="true"],[contenteditable=""]'))
}

export function isMdrUiNode(el: Node | null): boolean {
  let c: Node | null = el
  while (c) {
    if (c instanceof Element && c.hasAttribute(MDR_UI_ATTR)) return true
    c = c instanceof ShadowRoot ? c.host : c.parentNode
  }
  return false
}

export function createShadowOverlay(
  id: string,
  css: string,
  pointerEvents: 'none' | 'auto' = 'none',
): ShadowOverlayHandle {
  document.getElementById(id)?.remove()
  const host = document.createElement('div')
  host.id = id
  host.setAttribute(MDR_UI_ATTR, '1')
  host.style.cssText = `all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:${pointerEvents};contain:layout style`
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = `:host{all:initial;font-family:Inter,-apple-system,'Segoe UI','Microsoft YaHei UI',sans-serif;color:#1f1f1f;line-height:1.4;-webkit-font-smoothing:antialiased}*,*::before,*::after{box-sizing:border-box}${css}`
  const root = document.createElement('div')
  root.className = 'mdr-root'
  shadow.append(style, root)
  ;(document.documentElement || document.body).appendChild(host)
  return { host, shadow, root, destroy: () => host.remove() }
}

let toastTimer: number | null = null
let toastHandle: ShadowOverlayHandle | null = null

export function showPageToast(message: string, durationMs = 1800): void {
  if (toastTimer) window.clearTimeout(toastTimer)
  if (!toastHandle) {
    toastHandle = createShadowOverlay(
      'mdr-agent-toast',
      '.t{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:8px 16px;border-radius:999px;background:#1f2023;color:#f2f2f2;font-size:12.5px;font-weight:500;box-shadow:0 4px 14px rgba(0,0,0,.28);border:0;pointer-events:none;max-width:80vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    )
  }
  toastHandle.root.innerHTML = `<div class="t">${escHtml(message)}</div>`
  toastTimer = window.setTimeout(() => {
    toastHandle?.destroy()
    toastHandle = null
    toastTimer = null
  }, durationMs)
}

export function resolveToggle(args: Record<string, unknown>, current: boolean): boolean {
  return args.toggle ? !current : args.enabled !== undefined ? Boolean(args.enabled) : !current
}
