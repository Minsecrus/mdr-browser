/**
 * The parts that every experiment of mdr://lab is made of. One look for each
 * purpose: tabs choose the experiment, a segmented control chooses a variant, a
 * list has the examples, a switch is on or off, and results are plain text.
 */
import { getLocale } from '@shared/index'
import { el, observeHiDpiCanvas, setupCanvas } from './shared'

/** Our text in the language of the browser. */
export const L = (zh: string, en: string): string => (getLocale() === 'zh' ? zh : en)

/** A panel: the one kind of box. Panels are not put into panels. */
export const panel = (...children: (Node | null)[]): HTMLElement => el('section', { class: 'lab-panel' }, children)

/** Panels side by side, which fill the page. In a narrow window they are below each other. */
export const split = (left: HTMLElement, right: HTMLElement, wide: 'left' | 'right' | 'none' = 'none'): HTMLElement =>
  el('div', { class: `lab-split wide-${wide}` }, [left, right])

export const heading = (text: string): HTMLElement => el('h2', { class: 'lab-panel-title', text })

/** A sentence below a picture, such as what its colours stand for. */
export const note = (text: string): HTMLElement => el('p', { class: 'lab-note', text })

/** What the colours and shapes of a picture stand for. The styles of a module give each mark its look. */
export const legend = (...items: (readonly [mark: string, text: string])[]): HTMLElement =>
  el('p', { class: 'lab-note lab-legend' }, items.map(([mark, text]) => el('span', {}, [el('i', { class: `lab-mark ${mark}` }), text])))

/** The space between what goes into the experiment, on the left, and what changes it, on the right. */
export const gap = (): HTMLElement => el('span', { class: 'lab-form-gap' })

/** A row of fields and buttons. */
export const form = (...children: (Node | null)[]): HTMLElement => el('div', { class: 'lab-form' }, children)

/** A control with its name. A group of buttons is no control to a label: it would press the first one. */
export const field = (label: string, control: HTMLElement): HTMLElement =>
  el(control.matches('input, select') ? 'label' : 'div', { class: 'lab-field' }, [
    el('span', { class: 'lab-field-name', text: label }),
    control,
  ])

export function button(label: string, onClick: () => void, kind: 'filled' | 'outlined' = 'outlined'): HTMLButtonElement {
  const node = el('button', { type: 'button', class: `mdr-btn mdr-btn-sm mdr-btn-${kind}`, text: label })
  node.addEventListener('click', onClick)
  return node
}

export function select<T extends string>(
  options: readonly (readonly [value: T, label: string])[],
  value: T,
  onChange: (value: T) => void,
): HTMLSelectElement {
  const node = el('select', { class: 'mdr-select lab-select-sm' })
  for (const [id, label] of options) node.appendChild(el('option', { value: id, text: label, selected: id === value }))
  node.addEventListener('change', () => onChange(node.value as T))
  return node
}

/** Ready-made inputs. The list goes back to its name, as an example is an action and not a state. */
export function examples(items: readonly (readonly [label: string, use: () => void])[]): HTMLSelectElement {
  const name = L('示例', 'Examples')
  const node = el('select', { class: 'mdr-select lab-select-sm', 'aria-label': name })
  node.appendChild(el('option', { value: '', text: name, selected: true, hidden: true }))
  items.forEach(([label], index) => node.appendChild(el('option', { value: index, text: label })))
  node.addEventListener('change', () => {
    items[Number(node.value)]?.[1]()
    node.value = ''
  })
  return node
}

/** One of a few variants, all of them in view. */
export function choice<T extends string>(
  name: string,
  options: readonly (readonly [value: T, label: string])[],
  value: T,
  onChange: (value: T) => void,
): HTMLElement {
  const node = el('div', { class: 'mdr-segmented', role: 'radiogroup', 'aria-label': name })
  for (const [id, label] of options) {
    const item = el('button', { type: 'button', role: 'radio', 'aria-checked': String(id === value), text: label })
    item.classList.toggle('active', id === value)
    item.addEventListener('click', () => {
      for (const other of node.children) {
        other.classList.toggle('active', other === item)
        other.setAttribute('aria-checked', String(other === item))
      }
      onChange(id)
    })
    node.appendChild(item)
  }
  return node
}

export function toggle(label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLElement {
  const input = el('input', { type: 'checkbox', class: 'mdr-switch', checked })
  input.addEventListener('change', () => onChange(input.checked))
  return el('label', { class: 'lab-field' }, [input, el('span', { class: 'lab-field-name', text: label })])
}

export function slider(
  label: string,
  range: { min: number; max: number; step?: number },
  value: number,
  show: (value: number) => string,
  onInput: (value: number) => void,
): HTMLElement {
  const output = el('output', { text: show(value) })
  const input = el('input', { type: 'range', ...range, value })
  input.addEventListener('input', () => {
    output.textContent = show(Number(input.value))
    onInput(Number(input.value))
  })
  return el('label', { class: 'lab-field' }, [el('span', { class: 'lab-field-name', text: label }), input, output])
}

/** The state of the experiment in a word or two. It never looks like a button. */
export const status = (text: string, tone?: 'good' | 'bad' | 'warn'): HTMLElement =>
  el('span', { class: `lab-status${tone ? ` is-${tone}` : ''}`, role: 'status', text })

/**
 * A table. With `fill` it takes the height that is left and scrolls inside,
 * to the `active` row: for the steps of an experiment.
 */
export function table(
  columns: readonly string[],
  rows: readonly (readonly (string | Node)[])[],
  { active = -1, fill = false }: { active?: number; fill?: boolean } = {},
): HTMLElement {
  const lines = rows.map((cells, index) =>
    el('tr', { class: index === active ? 'active-row' : undefined }, cells.map((cell) => el('td', {}, [cell]))),
  )
  const node = el('div', { class: `lab-scroll${fill ? ' is-filling' : ''}` }, [
    el('table', { class: 'lab-table' }, [
      el('thead', {}, [el('tr', {}, columns.map((name) => el('th', { scope: 'col', text: name })))]),
      el('tbody', {}, lines),
    ]),
  ])
  if (fill && lines[active]) {
    requestAnimationFrame(() => (node.scrollTop = lines[active].offsetTop - node.clientHeight / 2))
  }
  return node
}

export interface Picture {
  node: HTMLElement
  canvas: HTMLCanvasElement
  draw(): void
}

/**
 * A canvas that fills its panel, and is painted anew when its size, the theme
 * or the fonts change. It stops by itself once it is taken off the page.
 */
export function picture(
  label: string,
  minHeight: number,
  paint: (c: CanvasRenderingContext2D, width: number, height: number) => void,
): Picture {
  const canvas = el('canvas', { role: 'img', 'aria-label': label })
  const node = el('div', { class: 'lab-picture', style: `min-height:${minHeight}px` }, [canvas])
  const draw = () => {
    const { clientWidth, clientHeight } = node
    if (clientWidth && clientHeight) paint(setupCanvas(canvas, clientWidth, clientHeight), clientWidth, clientHeight)
  }
  const stop = observeHiDpiCanvas(node, () => (node.isConnected ? draw() : stop()))
  return { node, canvas, draw }
}

export interface Fact {
  name: string
  /** The value, as text or with markup of our own such as `power`. */
  value: string | Node
  note?: string | Node
  tone?: 'good' | 'bad'
  /** The colour of the part of the picture that this is about. */
  mark?: string
}

/** Named results, side by side. */
export function facts(items: readonly Fact[]): HTMLElement {
  return el(
    'dl',
    { class: 'lab-facts' },
    items.map(({ name, value, note, tone, mark }) =>
      el('div', { class: `lab-fact${tone ? ` is-${tone}` : ''}` }, [
        el('dt', {}, [mark ? el('i', { class: `lab-mark ${mark}` }) : null, name]),
        el('dd', {}, [value]),
        note ? el('dd', { class: 'lab-fact-note' }, [note]) : null,
      ]),
    ),
  )
}

/** Text in which `^` raises what follows it: 'x 2^-4' is x 2⁻⁴. */
export function power(text: string): HTMLElement {
  const node = el('span')
  text.split(/\^(-?\w+)/).forEach((part, index) => {
    const shown = part.replace(/-/g, '−')
    node.append(index % 2 ? el('sup', { text: shown }) : shown)
  })
  return node
}
