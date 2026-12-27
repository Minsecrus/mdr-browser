/**
 * Typography & reader theme helper adapted from turn-reader for mdr-browser.
 * Integrates Material 3 Light / Dark (non-pure-black tonal) / Warm Paper palettes
 * and mdr-browser's self-contained 9-font library with Chromium CJK shaping.
 */

export type ThemeKey = 'auto' | 'light' | 'paper' | 'dark'
export type ResolvedTheme = 'light' | 'paper' | 'dark'
export type WidthKey = 'narrow' | 'medium' | 'wide'
export type Flow = 'paginated' | 'scrolled'

export interface ReaderTypographySettings {
  theme: ThemeKey
  fontZh: string
  fontEn: string
  fontMono: string
  ligatures?: boolean
  useBookFont: boolean
  fontSize: number
  lineHeight: number
  width: WidthKey
  flow: Flow
}

export const DEFAULT_READER_TYPOGRAPHY: ReaderTypographySettings = {
  theme: 'auto',
  fontZh: 'LXGW WenKai',
  fontEn: 'Inter',
  fontMono: 'Maple Mono',
  ligatures: true,
  useBookFont: false,
  fontSize: 18,
  lineHeight: 1.8,
  width: 'medium',
  flow: 'paginated',
}

export interface Palette {
  bg: string
  fg: string
  link: string
  selection: string
  scheme: 'light' | 'dark'
}

export const PALETTES: Record<ResolvedTheme, Palette> = {
  light: {
    bg: '#FDFDFC',
    fg: '#1F1F1F',
    link: '#0B57D0',
    selection: 'rgba(11, 87, 208, 0.2)',
    scheme: 'light',
  },
  paper: {
    bg: '#F4ECD8',
    fg: '#332B21',
    link: '#8A5A2B',
    selection: 'rgba(138, 90, 43, 0.22)',
    scheme: 'light',
  },
  dark: {
    // Tonal dark grey — never pure #000 (per Material 3 ui-style.md)
    bg: '#131314',
    fg: '#E3E3E3',
    link: '#A8C7FA',
    selection: 'rgba(168, 199, 250, 0.28)',
    scheme: 'dark',
  },
}

const darkQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

export const resolveTheme = (t: ThemeKey): ResolvedTheme =>
  t === 'auto' ? (darkQuery?.matches ? 'dark' : 'light') : t

export const onSystemThemeChange = (f: () => void) => {
  darkQuery?.addEventListener('change', f)
  return () => darkQuery?.removeEventListener('change', f)
}

export const reducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Target characters per line so line measure scales proportionally with fontSize. */
export const CHARS_PER_LINE: Record<WidthKey, number> = {
  narrow: 30,
  medium: 38,
  wide: 48,
}

export const maxInlineSize = (s: Pick<ReaderTypographySettings, 'fontSize' | 'width' | 'flow'>) =>
  Math.round(s.fontSize * CHARS_PER_LINE[s.width] * (s.flow === 'paginated' ? 1.1 : 1))

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
])

const quoteFamily = (f: string) => {
  const clean = f.trim().replace(/^['"]+|['"]+$/g, '').replace(/"/g, '').trim()
  if (!clean) return ''
  if (GENERIC_FAMILIES.has(clean.toLowerCase())) return clean.toLowerCase()
  return `"${clean}"`
}

export function buildMonoFontStack(mono?: string): string {
  const raw = (mono || 'Maple Mono').trim()
  if (raw.includes(',')) {
    const parts = raw.split(',').map(quoteFamily).filter(Boolean)
    if (!parts.some((p) => p === 'monospace')) parts.push('monospace')
    return parts.join(', ')
  }
  const primary = quoteFamily(raw) || '"Maple Mono"'
  return `${primary}, ui-monospace, monospace`
}

export function buildReadingFontStack(en: string, zh: string): string {
  const list: string[] = []
  if (en) list.push(quoteFamily(en))
  if (zh) list.push(quoteFamily(zh))
  list.push('"Noto Sans SC"', '"Microsoft YaHei UI"', 'sans-serif')
  return list.join(', ')
}

/**
 * Returns [before, after] CSS pair for foliate-js renderer.setStyles().
 * `before` is prepended (book may override); `after` is appended (overrides book).
 */
export function bookCSS(
  s: ReaderTypographySettings,
  theme: ResolvedTheme,
  customPalette?: Partial<Palette>,
): [string, string] {
  const p: Palette = { ...PALETTES[theme], ...customPalette }
  const fontStack = buildReadingFontStack(s.fontEn, s.fontZh)
  const monoStack = buildMonoFontStack(s.fontMono)
  const ligaturesCss = s.ligatures === false ? "'liga' 0, 'calt' 0" : "'liga' 1, 'calt' 1"
  const neutralize = theme !== 'light'

  const before = `
    /* turn-css */
    @namespace epub "http://www.idpf.org/2007/ops";
    html { font-family: ${fontStack}; }
  `

  const after = `
    /* turn-css */
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color-scheme: ${p.scheme};
      color: ${p.fg} !important;
      background: transparent !important;
      font-size: ${s.fontSize}px !important;
      line-height: ${s.lineHeight};
      -webkit-text-size-adjust: none;
      text-rendering: optimizeLegibility;
      font-kerning: normal;
      text-spacing-trim: normal;
      text-autospace: normal;
      line-break: strict;
      overflow-wrap: break-word;
    }
    body { background: transparent !important; }
    ${
      s.useBookFont
        ? ''
        : `body, body :not(code, pre, kbd, samp, tt, code *, pre *) { font-family: ${fontStack} !important; }`
    }
    code, pre, kbd, samp, tt {
      font-family: ${monoStack} !important;
      font-feature-settings: ${ligaturesCss} !important;
    }
    pre code {
      font-family: inherit !important;
      font-feature-settings: inherit !important;
    }
    p, li, blockquote, dd, dt {
      line-height: ${s.lineHeight} !important;
      text-align: justify;
      widows: 2;
      orphans: 2;
    }
    [align="left"] { text-align: left; }
    [align="right"] { text-align: right; }
    [align="center"] { text-align: center; }
    pre { white-space: pre-wrap !important; }
    a:any-link { color: ${p.link} !important; text-decoration-thickness: from-font; }
    ::selection { background: ${p.selection}; }
    ${
      neutralize
        ? `body :not(a, a *, svg, svg *) {
             color: inherit !important;
             background-color: transparent !important;
             border-color: currentColor;
           }`
        : ''
    }
    ${theme === 'dark' ? 'img, svg image { filter: brightness(0.88); }' : ''}
    aside[epub|type~="endnote"],
    aside[epub|type~="footnote"],
    aside[epub|type~="note"],
    aside[epub|type~="rearnote"] { display: none; }
  `

  return [before, after]
}
