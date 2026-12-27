export { repairCJKDocument } from './lib/cjk-fix'
export { relativizeCSS, relativizeDocument, relativizeHTML } from './lib/css-scale'
export {
  ChapterOverscroll,
  DEFAULT_TUNING,
  type Dir,
  type OverscrollHost,
  type OverscrollTuning,
} from './lib/overscroll'
export {
  CHARS_PER_LINE,
  DEFAULT_READER_TYPOGRAPHY,
  PALETTES,
  bookCSS,
  buildReadingFontStack,
  maxInlineSize,
  onSystemThemeChange,
  reducedMotion,
  resolveTheme,
  type Flow,
  type Palette,
  type ReaderTypographySettings,
  type ResolvedTheme,
  type ThemeKey,
  type WidthKey,
} from './lib/typography'
export { PagedWheel, WheelTracker, type WheelSample } from './lib/wheel'
