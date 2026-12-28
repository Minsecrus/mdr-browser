import { Expanded } from './expand'
import type { Message } from './model'

type Attachment = NonNullable<Message['file']>
interface Row {
  html: string
  element: HTMLElement
}

// Moves a node without taking it out of the document, so that a playing video
// or a loaded PDF does not start over.
function move(node: Element, parent: Element) {
  if ('moveBefore' in parent && node.isConnected && parent.isConnected)
    (parent.moveBefore as (node: Node, child: Node | null) => void)(node, null)
  else parent.append(node)
}

/** The messages on screen. Only what changed is replaced. */
export class History {
  private rows = new Map<string, Row>()
  private open = new Map<string, Expanded>()

  constructor(private root: HTMLElement) {
    root.addEventListener(
      'play',
      (e) => {
        for (const other of this.players()) if (other !== e.target) other.pause()
      },
      true,
    )
  }

  private players() {
    return this.root.querySelectorAll<HTMLMediaElement>('audio,video')
  }

  pause() {
    this.players().forEach((player) => player.pause())
  }

  render(parts: ReadonlyArray<readonly [key: string, html: string]>) {
    const wanted = new Set(parts.map(([key]) => key))
    for (const [key, row] of this.rows) {
      if (wanted.has(key)) continue
      this.collapse(key)
      row.element.remove()
      this.rows.delete(key)
    }
    let next = this.root.firstElementChild
    for (const [key, html] of parts) {
      const row = this.rows.get(key)
      if (row?.html === html && row.element === next) {
        next = next.nextElementSibling
        continue
      }
      if (row?.html === html) {
        this.root.insertBefore(row.element, next)
        continue
      }
      const template = document.createElement('template')
      template.innerHTML = html
      const element = template.content.firstElementChild as HTMLElement
      this.root.insertBefore(element, next)
      this.rows.set(key, { html, element })
      this.attach(key)
      if (!row) continue
      if (row.element === next) next = next.nextElementSibling
      row.element.remove()
    }
  }

  private attach(key: string) {
    const content = this.open.get(key)?.element
    const element = this.rows.get(key)?.element
    if (!content || !element) return
    move(content, element.querySelector('.bubble')!)
    this.mark(element, true)
  }
  private mark(element: HTMLElement, open: boolean) {
    element.querySelector('[data-act=expand]')?.setAttribute('aria-expanded', String(open))
  }

  /** Resolves when the content has its size. */
  async toggle(key: string, file: Attachment, load: () => Promise<Blob>) {
    if (this.open.has(key)) return this.collapse(key)
    const content = new Expanded(file, load)
    this.open.set(key, content)
    this.attach(key)
    await content.ready
  }

  private collapse(key: string) {
    this.open.get(key)?.close()
    this.open.delete(key)
    const element = this.rows.get(key)?.element
    if (element) this.mark(element, false)
  }

  clear() {
    for (const key of [...this.open.keys()]) this.collapse(key)
    this.rows.clear()
    this.root.replaceChildren()
  }
}
