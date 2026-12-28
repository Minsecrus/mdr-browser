/**
 * Shared look of every mdr:// page: tokens, components, fonts and the live
 * browser theme. Has no RPC access, so isolated pages can use it as well.
 */

import './fonts.css'
import './m3-tokens.css'
import './m3-components.css'
import {
  applyMdrFonts,
  applyMdrTheme,
  type MdrFontConfig,
  type MdrThemeConfig,
  type MdrThemeMode,
} from './hct-theme'

// Load canonical self-contained @font-face rules from /assets/fonts/fonts.css
if (typeof document !== 'undefined' && !document.getElementById('mdr-curated-fonts-css')) {
  const fontLink = document.createElement('link')
  fontLink.id = 'mdr-curated-fonts-css'
  fontLink.rel = 'stylesheet'
  fontLink.href = '/assets/fonts/fonts.css'
  document.head.prepend(fontLink)
}

export function normalizeThemeConfig(theme?: Partial<MdrThemeConfig> | null): MdrThemeConfig {
  const rawMode = theme?.mode as string | undefined
  const mode: MdrThemeMode =
    rawMode === 'light' || rawMode === 'dark' || rawMode === 'paper' || rawMode === 'auto'
      ? rawMode
      : 'auto'
  return {
    mode,
    seedColor: theme?.seedColor ?? null,
    siteAccentColor: theme?.siteAccentColor ?? null,
  }
}

export function applyMdrChromeColors(
  colors?: { toolbar?: string } | null,
  root: HTMLElement = document.documentElement,
): void {
  const toolbar = colors?.toolbar?.trim()
  if (toolbar && /^#[0-9a-f]{6}$/i.test(toolbar)) {
    root.style.setProperty('--mdr-chrome-toolbar-bg', toolbar)
  }
}

export interface Appearance {
  theme?: Partial<MdrThemeConfig> | null
  fonts?: Partial<MdrFontConfig> | null
  chromeColors?: { toolbar?: string } | null
}

/** Applies only the parts present in this update. */
export function applyAppearance(next: Appearance): void {
  if (next.theme !== undefined) applyMdrTheme(normalizeThemeConfig(next.theme))
  if (next.chromeColors) applyMdrChromeColors(next.chromeColors)
  if (next.fonts) applyMdrFonts(next.fonts)
}
