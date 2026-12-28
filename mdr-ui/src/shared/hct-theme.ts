/**
 * Material 3 Dynamic Color (HCT / OKLCH perceptual tonal palette generator)
 * + 4-Slot Curated Font Manager for mdr-browser.
 *
 * Zero external dependencies. Supports:
 * - Presets: 'auto' | 'light' | 'dark' (tonal grey, NEVER #000) | 'paper' (Warm Paper)
 * - Custom runtime seed color (#RRGGBB) & dynamic site dominant color
 * - 4 independent font slots (UI, Numeric, Reading EN/ZH, Mono + Ligatures)
 */

export type MdrThemeMode = 'auto' | 'light' | 'dark' | 'paper'

export interface MdrThemeConfig {
  mode: MdrThemeMode
  /** Optional custom HCT seed hex (e.g. '#1A73E8'). Null uses preset default. */
  seedColor: string | null
  /** Optional site-extracted dominant color override when adaptive topbar is enabled. */
  siteAccentColor?: string | null
}

export interface MdrFontConfig {
  uiEn: string
  uiZh: string
  numeric: string
  readingEn: string
  readingZh: string
  mono: string
  ligatures: boolean
  uiSize: number
  monoSize: number
  readingSize: number
}

export interface CuratedFontInfo {
  id: string
  label: string
  labelZh: string
  category: 'sans-en' | 'mono' | 'cjk'
  cssFamily: string
  winFamily: string
  file: string
  variable: boolean
  weightRange: [number, number]
  ligatures: boolean
}

export const CURATED_FONTS: readonly CuratedFontInfo[] = [
  {
    id: 'inter',
    label: 'Inter',
    labelZh: 'Inter',
    category: 'sans-en',
    cssFamily: 'Inter',
    winFamily: 'Inter',
    file: 'Inter-Variable.ttf',
    variable: true,
    weightRange: [100, 900],
    ligatures: false,
  },
  {
    id: 'quicksand',
    label: 'Quicksand',
    labelZh: 'Quicksand',
    category: 'sans-en',
    cssFamily: 'Quicksand',
    winFamily: 'Quicksand',
    file: 'Quicksand-Variable.ttf',
    variable: true,
    weightRange: [300, 700],
    ligatures: false,
  },
  {
    id: 'outfit',
    label: 'Outfit',
    labelZh: 'Outfit',
    category: 'sans-en',
    cssFamily: 'Outfit',
    winFamily: 'Outfit',
    file: 'Outfit-Variable.ttf',
    variable: true,
    weightRange: [100, 900],
    ligatures: false,
  },
  {
    id: 'maple-mono',
    label: 'Maple Mono',
    labelZh: 'Maple Mono',
    category: 'mono',
    cssFamily: 'Maple Mono',
    winFamily: 'Maple Mono',
    file: 'MapleMono-Variable.ttf',
    variable: true,
    weightRange: [100, 800],
    ligatures: true,
  },
  {
    id: 'fira-code',
    label: 'Fira Code',
    labelZh: 'Fira Code',
    category: 'mono',
    cssFamily: 'Fira Code',
    winFamily: 'Fira Code',
    file: 'FiraCode-Variable.ttf',
    variable: true,
    weightRange: [300, 700],
    ligatures: true,
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    labelZh: 'JetBrains Mono',
    category: 'mono',
    cssFamily: 'JetBrains Mono',
    winFamily: 'JetBrains Mono',
    file: 'JetBrainsMono-Variable.ttf',
    variable: true,
    weightRange: [100, 800],
    ligatures: true,
  },
  {
    id: 'source-han-sans',
    label: 'Source Han Sans SC',
    labelZh: '思源黑体',
    category: 'cjk',
    cssFamily: 'Source Han Sans SC',
    winFamily: 'Noto Sans SC',
    file: 'NotoSansSC-Variable.ttf',
    variable: true,
    weightRange: [100, 900],
    ligatures: false,
  },
  {
    id: 'harmonyos-sans',
    label: 'HarmonyOS Sans SC',
    labelZh: '鸿蒙黑体',
    category: 'cjk',
    cssFamily: 'HarmonyOS Sans SC',
    winFamily: 'HarmonyOS Sans SC',
    file: 'HarmonyOSSansSC-Regular.ttf',
    variable: false,
    weightRange: [400, 600],
    ligatures: false,
  },
  {
    id: 'lxgw-wenkai',
    label: 'LXGW WenKai',
    labelZh: '霞鹜文楷',
    category: 'cjk',
    cssFamily: 'LXGW WenKai',
    winFamily: 'LXGW WenKai Lite',
    file: 'LXGWWenKai-Regular.ttf',
    variable: false,
    weightRange: [400, 400],
    ligatures: false,
  },
] as const

export const DEFAULT_THEME_CONFIG: MdrThemeConfig = {
  mode: 'auto',
  seedColor: null,
  siteAccentColor: null,
}

export const DEFAULT_FONT_CONFIG: MdrFontConfig = {
  uiEn: 'Inter',
  uiZh: 'Source Han Sans SC',
  numeric: 'Inter',
  readingEn: 'Inter',
  readingZh: 'LXGW WenKai',
  mono: 'Maple Mono',
  ligatures: true,
  uiSize: 13.5,
  monoSize: 13,
  readingSize: 18,
}

// ── sRGB <-> OKLCH perceptual math (for Material 3 HCT-grade tonal palettes) ──

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
}

export function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${ch(r)}${ch(g)}${ch(b)}`
}

export interface Oklch {
  l: number // 0..1 perceptual lightness (maps directly to M3 Tone / 100)
  c: number // 0..0.37 chroma
  h: number // 0..360 hue degrees
}

export function hexToOklch(hex: string): Oklch {
  const rgb = parseHex(hex) ?? [0.102, 0.451, 0.91] // fallback Chrome blue #1A73E8
  const r = srgbToLinear(rgb[0])
  const g = srgbToLinear(rgb[1])
  const b = srgbToLinear(rgb[2])

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_

  const c = Math.hypot(a, bVal)
  const h = ((Math.atan2(bVal, a) * 180) / Math.PI + 360) % 360
  return { l: L, c, h }
}

function oklchToLinearRgb(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180
  const a = c * Math.cos(h)
  const b = c * Math.sin(h)

  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b

  const lc = l_ * l_ * l_
  const mc = m_ * m_ * m_
  const sc = s_ * s_ * s_

  return [
    +4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ]
}

function inGamut(rgb: [number, number, number]): boolean {
  return rgb[0] >= -1e-4 && rgb[0] <= 1.0001 && rgb[1] >= -1e-4 && rgb[1] <= 1.0001 && rgb[2] >= -1e-4 && rgb[2] <= 1.0001
}

/**
 * Generates an in-gamut hex color for a Material 3 Tone (0..100), Hue (0..360),
 * and target Chroma, binary-searching chroma down to the exact sRGB gamut edge.
 */
export function toneColor(hue: number, targetChroma: number, tone: number): string {
  const L = Math.min(1, Math.max(0, tone / 100))
  if (L <= 0.001) return '#000000'
  if (L >= 0.999) return '#ffffff'

  let lo = 0
  let hi = Math.max(0, targetChroma)
  let best = oklchToLinearRgb(L, 0, hue)

  if (inGamut(oklchToLinearRgb(L, hi, hue))) {
    best = oklchToLinearRgb(L, hi, hue)
  } else {
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2
      const rgb = oklchToLinearRgb(L, mid, hue)
      if (inGamut(rgb)) {
        lo = mid
        best = rgb
      } else {
        hi = mid
      }
    }
  }
  return rgbToHex(linearToSrgb(best[0]), linearToSrgb(best[1]), linearToSrgb(best[2]))
}

export interface M3ColorTokens {
  '--md-sys-color-primary': string
  '--md-sys-color-on-primary': string
  '--md-sys-color-primary-container': string
  '--md-sys-color-on-primary-container': string
  '--md-sys-color-secondary': string
  '--md-sys-color-on-secondary': string
  '--md-sys-color-secondary-container': string
  '--md-sys-color-on-secondary-container': string
  '--md-sys-color-tertiary': string
  '--md-sys-color-on-tertiary': string
  '--md-sys-color-tertiary-container': string
  '--md-sys-color-on-tertiary-container': string
  '--md-sys-color-surface': string
  '--md-sys-color-surface-dim': string
  '--md-sys-color-surface-bright': string
  '--md-sys-color-surface-container-lowest': string
  '--md-sys-color-surface-container-low': string
  '--md-sys-color-surface-container': string
  '--md-sys-color-surface-container-high': string
  '--md-sys-color-surface-container-highest': string
  '--md-sys-color-on-surface': string
  '--md-sys-color-on-surface-variant': string
  '--md-sys-color-outline': string
  '--md-sys-color-outline-variant': string
  '--md-sys-color-inverse-surface': string
  '--md-sys-color-inverse-on-surface': string
  '--md-sys-color-inverse-primary': string
}

/**
 * Generates a full Material 3 Dynamic Color token map from any seed hex.
 * Enforces tonal dark surfaces (never pure #000) and WCAG-safe contrast pairs.
 */
export function generateM3TokensFromSeed(
  seedHex: string,
  scheme: 'light' | 'dark' | 'paper',
): M3ColorTokens {
  const seed = hexToOklch(seedHex)
  const h = seed.h
  const pChroma = Math.min(0.18, Math.max(0.08, seed.c))
  const sChroma = Math.min(0.055, pChroma * 0.35)
  const tHue = (h + 60) % 360
  const tChroma = Math.min(0.11, pChroma * 0.65)
  const nChroma = scheme === 'paper' ? 0.009 : 0.011
  const nvChroma = scheme === 'paper' ? 0.013 : 0.018
  const nHue = scheme === 'paper' ? 82 : h

  if (scheme === 'dark') {
    return {
      '--md-sys-color-primary': toneColor(h, pChroma * 0.88, 82),
      '--md-sys-color-on-primary': toneColor(h, pChroma, 24),
      '--md-sys-color-primary-container': toneColor(h, pChroma * 0.9, 34),
      '--md-sys-color-on-primary-container': toneColor(h, pChroma * 0.7, 91),
      '--md-sys-color-secondary': toneColor(h, sChroma, 81),
      '--md-sys-color-on-secondary': toneColor(h, sChroma, 25),
      '--md-sys-color-secondary-container': toneColor(h, sChroma, 34),
      '--md-sys-color-on-secondary-container': toneColor(h, sChroma, 90),
      '--md-sys-color-tertiary': toneColor(tHue, tChroma, 82),
      '--md-sys-color-on-tertiary': toneColor(tHue, tChroma, 24),
      '--md-sys-color-tertiary-container': toneColor(tHue, tChroma, 34),
      '--md-sys-color-on-tertiary-container': toneColor(tHue, tChroma, 91),
      // Tonal dark grey surfaces — never #000
      '--md-sys-color-surface': toneColor(nHue, nChroma, 18),
      '--md-sys-color-surface-dim': toneColor(nHue, nChroma, 16),
      '--md-sys-color-surface-bright': toneColor(nHue, nChroma, 33),
      '--md-sys-color-surface-container-lowest': toneColor(nHue, nChroma, 14),
      '--md-sys-color-surface-container-low': toneColor(nHue, nChroma, 21),
      '--md-sys-color-surface-container': toneColor(nHue, nChroma, 23),
      '--md-sys-color-surface-container-high': toneColor(nHue, nChroma, 27),
      '--md-sys-color-surface-container-highest': toneColor(nHue, nChroma, 31),
      '--md-sys-color-on-surface': toneColor(nHue, nChroma * 0.4, 91),
      '--md-sys-color-on-surface-variant': toneColor(nHue, nvChroma, 80),
      '--md-sys-color-outline': toneColor(nHue, nvChroma, 63),
      '--md-sys-color-outline-variant': toneColor(nHue, nvChroma, 38),
      '--md-sys-color-inverse-surface': toneColor(nHue, nChroma, 91),
      '--md-sys-color-inverse-on-surface': toneColor(nHue, nChroma, 22),
      '--md-sys-color-inverse-primary': toneColor(h, pChroma, 48),
    }
  }

  if (scheme === 'paper') {
    return {
      '--md-sys-color-primary': toneColor(h, pChroma * 0.82, 46),
      '--md-sys-color-on-primary': '#ffffff',
      '--md-sys-color-primary-container': toneColor(h, pChroma * 0.55, 92),
      '--md-sys-color-on-primary-container': toneColor(h, pChroma, 22),
      '--md-sys-color-secondary': toneColor(nHue, 0.032, 46),
      '--md-sys-color-on-secondary': '#ffffff',
      '--md-sys-color-secondary-container': toneColor(nHue, 0.018, 92.5),
      '--md-sys-color-on-secondary-container': toneColor(nHue, 0.032, 22),
      '--md-sys-color-tertiary': toneColor(tHue, tChroma * 0.72, 48),
      '--md-sys-color-on-tertiary': '#ffffff',
      '--md-sys-color-tertiary-container': toneColor(tHue, tChroma * 0.45, 92),
      '--md-sys-color-on-tertiary-container': toneColor(tHue, tChroma, 22),
      '--md-sys-color-surface': toneColor(nHue, nChroma, 97.5),
      '--md-sys-color-surface-dim': toneColor(nHue, nChroma, 92),
      '--md-sys-color-surface-bright': toneColor(nHue, nChroma * 0.5, 99.2),
      '--md-sys-color-surface-container-lowest': toneColor(nHue, nChroma * 0.4, 99.5),
      '--md-sys-color-surface-container-low': toneColor(nHue, nChroma, 96.2),
      '--md-sys-color-surface-container': toneColor(nHue, nChroma, 94.8),
      '--md-sys-color-surface-container-high': toneColor(nHue, nChroma, 93.4),
      '--md-sys-color-surface-container-highest': toneColor(nHue, nChroma, 91.8),
      '--md-sys-color-on-surface': toneColor(nHue, 0.016, 25),
      '--md-sys-color-on-surface-variant': toneColor(nHue, 0.02, 46),
      '--md-sys-color-outline': toneColor(nHue, 0.02, 58),
      '--md-sys-color-outline-variant': toneColor(nHue, nvChroma, 86),
      '--md-sys-color-inverse-surface': toneColor(nHue, 0.016, 28),
      '--md-sys-color-inverse-on-surface': toneColor(nHue, nChroma, 97.5),
      '--md-sys-color-inverse-primary': toneColor(h, pChroma * 0.8, 82),
    }
  }

  return {
    '--md-sys-color-primary': toneColor(h, pChroma, 48),
    '--md-sys-color-on-primary': '#ffffff',
    '--md-sys-color-primary-container': toneColor(h, pChroma * 0.68, 91),
    '--md-sys-color-on-primary-container': toneColor(h, pChroma, 22),
    '--md-sys-color-secondary': toneColor(h, sChroma, 48),
    '--md-sys-color-on-secondary': '#ffffff',
    '--md-sys-color-secondary-container': toneColor(h, sChroma, 91),
    '--md-sys-color-on-secondary-container': toneColor(h, sChroma, 22),
    '--md-sys-color-tertiary': toneColor(tHue, tChroma, 48),
    '--md-sys-color-on-tertiary': '#ffffff',
    '--md-sys-color-tertiary-container': toneColor(tHue, tChroma * 0.65, 91),
    '--md-sys-color-on-tertiary-container': toneColor(tHue, tChroma, 22),
    '--md-sys-color-surface': toneColor(nHue, nChroma, 98.5),
    '--md-sys-color-surface-dim': toneColor(nHue, nChroma, 89),
    '--md-sys-color-surface-bright': '#ffffff',
    '--md-sys-color-surface-container-lowest': '#ffffff',
    '--md-sys-color-surface-container-low': toneColor(nHue, nChroma, 96.5),
    '--md-sys-color-surface-container': toneColor(nHue, nChroma, 94.5),
    '--md-sys-color-surface-container-high': toneColor(nHue, nChroma, 92.5),
    '--md-sys-color-surface-container-highest': toneColor(nHue, nChroma, 90.5),
    '--md-sys-color-on-surface': toneColor(nHue, nChroma, 22),
    '--md-sys-color-on-surface-variant': toneColor(nHue, nvChroma, 41),
    '--md-sys-color-outline': toneColor(nHue, nvChroma, 56),
    '--md-sys-color-outline-variant': toneColor(nHue, nvChroma, 82),
    '--md-sys-color-inverse-surface': toneColor(nHue, nChroma, 28),
    '--md-sys-color-inverse-on-surface': toneColor(nHue, nChroma, 95),
    '--md-sys-color-inverse-primary': toneColor(h, pChroma * 0.85, 82),
  }
}

const TOKEN_KEYS: (keyof M3ColorTokens)[] = [
  '--md-sys-color-primary',
  '--md-sys-color-on-primary',
  '--md-sys-color-primary-container',
  '--md-sys-color-on-primary-container',
  '--md-sys-color-secondary',
  '--md-sys-color-on-secondary',
  '--md-sys-color-secondary-container',
  '--md-sys-color-on-secondary-container',
  '--md-sys-color-tertiary',
  '--md-sys-color-on-tertiary',
  '--md-sys-color-tertiary-container',
  '--md-sys-color-on-tertiary-container',
  '--md-sys-color-surface',
  '--md-sys-color-surface-dim',
  '--md-sys-color-surface-bright',
  '--md-sys-color-surface-container-lowest',
  '--md-sys-color-surface-container-low',
  '--md-sys-color-surface-container',
  '--md-sys-color-surface-container-high',
  '--md-sys-color-surface-container-highest',
  '--md-sys-color-on-surface',
  '--md-sys-color-on-surface-variant',
  '--md-sys-color-outline',
  '--md-sys-color-outline-variant',
  '--md-sys-color-inverse-surface',
  '--md-sys-color-inverse-on-surface',
  '--md-sys-color-inverse-primary',
]

export function resolveMdrThemeMode(mode: MdrThemeMode): 'light' | 'dark' | 'paper' {
  if (mode !== 'auto') return mode
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

export function applyMdrTheme(config: MdrThemeConfig, root: HTMLElement = document.documentElement): 'light' | 'dark' | 'paper' {
  const resolved = resolveMdrThemeMode(config.mode)
  root.dataset.theme = resolved

  const activeSeed = config.siteAccentColor || config.seedColor
  if (activeSeed && parseHex(activeSeed)) {
    const tokens = generateM3TokensFromSeed(activeSeed, resolved)
    for (const [k, v] of Object.entries(tokens)) {
      root.style.setProperty(k, v)
    }
  } else {
    for (const k of TOKEN_KEYS) {
      root.style.removeProperty(k)
    }
  }
  return resolved
}

const GENERIC_FONT_FAMILIES = new Set([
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
  'emoji',
  'math',
  'fangsong',
])

const FONT_SLUG_TO_CSS_FAMILY: Record<string, string> = (() => {
  const map: Record<string, string> = {
    'noto-sans-sc': 'Source Han Sans SC',
    'noto sans sc': 'Source Han Sans SC',
    'lxgw-wenkai-lite': 'LXGW WenKai',
    'lxgw wenkai lite': 'LXGW WenKai',
    'ibm-plex-sans': 'IBM Plex Sans',
    'ibm plex sans': 'IBM Plex Sans',
  }
  for (const font of CURATED_FONTS) {
    map[font.id.toLowerCase()] = font.cssFamily
    map[font.cssFamily.toLowerCase()] = font.cssFamily
    map[font.winFamily.toLowerCase()] = font.cssFamily
  }
  return map
})()

export function resolveCssFontFamily(name: string | null | undefined, fallback: string): string {
  const clean = name?.trim().replace(/^['"]+|['"]+$/g, '').trim()
  if (!clean) return fallback
  return FONT_SLUG_TO_CSS_FAMILY[clean.toLowerCase()] ?? clean
}

const quoteFont = (name: string) =>
  name
    .split(',')
    .map((part) => {
      const clean = part.trim().replace(/^['"]+|['"]+$/g, '').replace(/'/g, '').trim()
      if (!clean) return ''
      if (GENERIC_FONT_FAMILIES.has(clean.toLowerCase())) return clean.toLowerCase()
      return `'${clean}'`
    })
    .filter(Boolean)
    .join(', ')

export function normalizeMdrFonts(config?: Partial<MdrFontConfig> | null): MdrFontConfig {
  const f = (config ?? {}) as Partial<MdrFontConfig> & {
    uiSans?: string
    cjk?: string
    monoSizePx?: number
    baseSizePx?: number
  }
  const monoSize =
    typeof f.monoSize === 'number' && f.monoSize > 0
      ? f.monoSize
      : typeof f.monoSizePx === 'number' && f.monoSizePx > 0
        ? f.monoSizePx
        : DEFAULT_FONT_CONFIG.monoSize
  const readingSize =
    typeof f.readingSize === 'number' && f.readingSize > 0
      ? f.readingSize
      : typeof f.baseSizePx === 'number' && f.baseSizePx > 0
        ? f.baseSizePx
        : DEFAULT_FONT_CONFIG.readingSize
  return {
    uiEn: resolveCssFontFamily(f.uiEn ?? f.uiSans, DEFAULT_FONT_CONFIG.uiEn),
    uiZh: resolveCssFontFamily(f.uiZh ?? f.cjk, DEFAULT_FONT_CONFIG.uiZh),
    numeric: resolveCssFontFamily(f.numeric ?? f.uiEn ?? f.uiSans, DEFAULT_FONT_CONFIG.numeric),
    readingEn: resolveCssFontFamily(f.readingEn, DEFAULT_FONT_CONFIG.readingEn),
    readingZh: resolveCssFontFamily(f.readingZh, DEFAULT_FONT_CONFIG.readingZh),
    mono: resolveCssFontFamily(f.mono, DEFAULT_FONT_CONFIG.mono),
    ligatures: typeof f.ligatures === 'boolean' ? f.ligatures : DEFAULT_FONT_CONFIG.ligatures,
    uiSize: typeof f.uiSize === 'number' && f.uiSize > 0 ? f.uiSize : DEFAULT_FONT_CONFIG.uiSize,
    monoSize,
    readingSize,
  }
}

export function applyMdrFonts(config?: Partial<MdrFontConfig> | null, root: HTMLElement = document.documentElement): void {
  const merged = normalizeMdrFonts(config)
  const s = root.style
  s.setProperty('--mdr-font-ui-en', quoteFont(merged.uiEn))
  s.setProperty('--mdr-font-ui-zh', quoteFont(merged.uiZh))
  s.setProperty('--mdr-font-numeric', `${quoteFont(merged.numeric)}, var(--mdr-font-ui)`)
  s.setProperty('--mdr-font-reading-en', quoteFont(merged.readingEn))
  s.setProperty('--mdr-font-reading-zh', quoteFont(merged.readingZh))
  // The Chinese font is before `monospace`, which on Windows has Chinese as bitmaps.
  s.setProperty('--mdr-font-mono', `${quoteFont(merged.mono)}, Consolas, ${quoteFont(merged.uiZh)}, monospace`)
  s.setProperty('--mdr-font-ligatures', merged.ligatures ? "'liga' 1, 'calt' 1" : "'liga' 0, 'calt' 0")
  s.setProperty('--mdr-font-ui-size', `${merged.uiSize}px`)
  s.setProperty('--mdr-font-mono-size', `${merged.monoSize}px`)
  s.setProperty('--mdr-font-reading-size', `${merged.readingSize}px`)
}
