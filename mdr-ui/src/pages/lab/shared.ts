/**
 * Shared types, Unified Single-Step Time Machine controller, Canvas HiDPI helper,
 * Material 3 theme color reader, and cached SQLite WASM (sql.js) loader for mdr://lab.
 */

import initSqlJs, { type SqlJsStatic } from 'sql.js'
import {
  observeHiDpiCanvas,
  resolveCanvasFont,
  sizeHiDpiCanvas,
} from '@shared/canvas-hidpi'

export { observeHiDpiCanvas, resolveCanvasFont, sizeHiDpiCanvas }

export type LabModuleId =
  | 'bits'
  | 'dsa'
  | 'arch'
  | 'net'
  | 'compiler'
  | 'db'
  | 'dist'
  | 'sec'
  | 'ux'
  | 'runner'

export interface TimelineSpec {
  total: number
  current: number
  label?: string
  onSeek: (step: number) => void
  onStep?: (delta: number) => void
  onReset?: () => void
  /** Optional dynamic mode (e.g. Raft/TCP ticks where timeline steps forward infinitely). */
  liveTick?: () => void
}

export interface TimelineController {
  bind(spec: TimelineSpec): void
  update(patch: { total?: number; current?: number; label?: string }): void
  clear(): void
  pause(): void
  play(): void
  setWhatIf(el: HTMLElement | string | null): void
}

export interface LabContext {
  container: HTMLElement
  timeline: TimelineController
  initialInput: string | null
  initialSub: string | null
  openModule: (id: LabModuleId, input?: string, sub?: string) => void
}

export interface LabModuleInstance {
  destroy?: () => void
  reset?: () => void
  applyInput?: (input: string) => void
}

export interface LabModuleDefinition {
  id: LabModuleId
  titleEn: string
  titleZh: string
  iconSvg: string
  aliases: string[]
  mount: (ctx: LabContext) => LabModuleInstance | void
}

// ── SQLite WASM Singleton (/assets/wasm/sql-wasm.wasm) ──────────────────────

let sqlJsPromise: Promise<SqlJsStatic> | null = null

export function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    const initFn =
      typeof initSqlJs === 'function'
        ? initSqlJs
        : (initSqlJs as unknown as { default: typeof initSqlJs }).default
    sqlJsPromise = initFn({
      locateFile: () => '/assets/wasm/sql-wasm.wasm',
    })
  }
  return sqlJsPromise
}

// ── Theme & Canvas Helpers ──────────────────────────────────────────────────

export interface ThemePalette {
  surface: string
  surfaceLow: string
  surfaceContainer: string
  surfaceHigh: string
  onSurface: string
  onSurfaceVariant: string
  primary: string
  onPrimary: string
  primaryContainer: string
  onPrimaryContainer: string
  secondary: string
  secondaryContainer: string
  tertiary: string
  tertiaryContainer: string
  error: string
  errorContainer: string
  success: string
  successContainer: string
  warning: string
  warningContainer: string
  outline: string
  outlineVariant: string
}

export function getThemePalette(): ThemePalette {
  const s = getComputedStyle(document.documentElement)
  const v = (name: string, fb: string) => s.getPropertyValue(name).trim() || fb
  return {
    surface: v('--md-sys-color-surface', '#fafbff'),
    surfaceLow: v('--md-sys-color-surface-container-low', '#f3f6fc'),
    surfaceContainer: v('--md-sys-color-surface-container', '#edf2fa'),
    surfaceHigh: v('--md-sys-color-surface-container-high', '#e7edf8'),
    onSurface: v('--md-sys-color-on-surface', '#1f1f1f'),
    onSurfaceVariant: v('--md-sys-color-on-surface-variant', '#444746'),
    primary: v('--md-sys-color-primary', '#0b57d0'),
    onPrimary: v('--md-sys-color-on-primary', '#ffffff'),
    primaryContainer: v('--md-sys-color-primary-container', '#d3e3fd'),
    onPrimaryContainer: v('--md-sys-color-on-primary-container', '#041e49'),
    secondary: v('--md-sys-color-secondary', '#4a607c'),
    secondaryContainer: v('--md-sys-color-secondary-container', '#d2e4fb'),
    tertiary: v('--md-sys-color-tertiary', '#65558f'),
    tertiaryContainer: v('--md-sys-color-tertiary-container', '#e9ddff'),
    error: v('--md-sys-color-error', '#b3261e'),
    errorContainer: v('--md-sys-color-error-container', '#f9dedc'),
    success: v('--md-sys-color-success', '#146c2e'),
    successContainer: v('--md-sys-color-success-container', '#c4eed0'),
    warning: v('--md-sys-color-warning', '#9a5b00'),
    warningContainer: v('--md-sys-color-warning-container', '#ffdf9e'),
    outline: v('--md-sys-color-outline', '#747775'),
    outlineVariant: v('--md-sys-color-outline-variant', '#c4c7c5'),
  }
}

export function setupCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): CanvasRenderingContext2D {
  return sizeHiDpiCanvas(canvas, Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height))).ctx
}

export function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | boolean | undefined>,
  children?: (Node | string | null | undefined)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs) {
    for (const [k, val] of Object.entries(attrs)) {
      if (val === undefined || val === false) continue
      if (k === 'class') node.className = String(val)
      else if (k === 'text') node.textContent = String(val)
      else if (k === 'html') node.innerHTML = String(val)
      else if (val === true) node.setAttribute(k, '')
      else node.setAttribute(k, String(val))
    }
  }
  if (children) {
    for (const c of children) {
      if (c === null || c === undefined) continue
      node.append(typeof c === 'string' ? document.createTextNode(c) : c)
    }
  }
  return node
}

export function createSubTabs<T extends string>(
  tabs: { id: T; label: string }[],
  activeId: T,
  onSelect: (id: T) => void,
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'mdr-segmented'
  for (const tab of tabs) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = tab.label
    btn.dataset.subtab = tab.id
    if (tab.id === activeId) btn.classList.add('active')
    btn.addEventListener('click', () => {
      wrap.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn))
      onSelect(tab.id)
    })
    wrap.appendChild(btn)
  }
  return wrap
}
