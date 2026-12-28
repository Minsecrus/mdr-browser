#!/usr/bin/env node
/**
 * Extracts exact Google Material Symbols Rounded 24x24 SVG bodies from
 * @iconify-json/material-symbols into a tiny, zero-runtime-overhead,
 * tree-shakeable TypeScript module: mdr-ui/src/shared/icons.ts
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ICON_JSON = path.join(ROOT, 'mdr-ui/node_modules/@iconify-json/material-symbols/icons.json')
const OUT_TS = path.join(ROOT, 'mdr-ui/src/shared/icons.ts')

const data = JSON.parse(fs.readFileSync(ICON_JSON, 'utf8'))
const icons = data.icons

/**
 * Semantic IconName -> ordered candidate list in @iconify-json/material-symbols
 * (prefers clean Material Symbols Rounded outline icons for crisp Chrome/M3 harmony).
 */
const ICON_MAP = {
  // Core 18 MDR page icons (existing IconName keys in nav-shell.ts)
  home: ['home-outline-rounded', 'home-rounded'],
  book: ['menu-book-outline-rounded', 'auto-stories-outline-rounded'],
  cpu: ['memory-rounded', 'developer-board-rounded'],
  map: ['hub-outline-rounded', 'account-tree-outline-rounded'],
  activity: ['monitoring-rounded', 'troubleshoot-rounded'],
  globe: ['public', 'language'],
  code: ['code-rounded', 'integration-instructions-outline-rounded'],
  sparkles: ['auto-awesome-outline-rounded', 'spark-rounded'],
  rss: ['rss-feed-rounded'],
  gauge: ['speed-rounded'],
  wrench: ['build-outline-rounded', 'handyman-outline-rounded'],
  monitor: ['desktop-windows-outline-rounded', 'monitor-outline-rounded'],
  timer: ['timer-outline-rounded', 'schedule-rounded'],
  note: ['edit-note-rounded', 'sticky-note-2-outline-rounded'],
  gamepad: ['sports-esports-outline-rounded', 'stadia-controller-outline-rounded'],
  panel: ['dock-to-left-outline-rounded', 'right-panel-open-outline-rounded'],
  settings: ['settings-outline-rounded', 'settings-rounded'],
  command: ['keyboard-command-key-rounded', 'terminal-rounded'],

  // Theme & Shell controls
  search: ['search-rounded'],
  sun: ['light-mode-outline-rounded', 'contrast-rounded'],
  contrast: ['contrast'],
  moon: ['dark-mode-outline-rounded'],
  paper: ['description-outline-rounded', 'article-outline-rounded'],
  close: ['close-rounded'],
  folder: ['folder-outline-rounded', 'folder-open-outline-rounded'],
  plus: ['add-rounded'],
  minus: ['remove-rounded'],
  check: ['check-rounded'],
  checkCircle: ['check-circle-rounded'],
  trash: ['delete-outline-rounded'],
  refresh: ['refresh-rounded'],
  copy: ['content-copy-outline-rounded'],
  paste: ['content-paste-rounded'],
  edit: ['edit-outline-rounded'],
  save: ['save-outline-rounded'],
  download: ['download-rounded'],
  upload: ['upload-file-outline-rounded', 'upload-rounded'],
  external: ['open-in-new-rounded'],
  moreVert: ['more-vert'],
  sliders: ['tune-rounded'],
  chevronDown: ['keyboard-arrow-down-rounded', 'expand-more-rounded'],
  chevronUp: ['keyboard-arrow-up-rounded', 'expand-less-rounded'],
  chevronLeft: ['chevron-left-rounded'],
  chevronRight: ['chevron-right-rounded'],
  arrowBack: ['arrow-back-rounded'],
  arrowForward: ['arrow-forward-rounded'],

  // Playback / Controls / Arcade / Focus
  play: ['play-arrow-rounded'],
  pause: ['pause-rounded'],
  stop: ['stop-rounded'],
  undo: ['undo-rounded'],
  redo: ['redo-rounded'],
  restart: ['restart-alt-rounded'],
  skipNext: ['skip-next-rounded'],
  skipPrevious: ['skip-previous-rounded'],
  doneAll: ['done-all-rounded'],
  backspace: ['backspace-outline-rounded'],
  graphicEq: ['graphic-eq-rounded'],
  blurOn: ['blur-on', 'blur-circular', 'layers-outline-rounded'],
  block: ['block', 'do-not-disturb-on-outline-rounded'],
  target: ['center-focus-strong-outline-rounded', 'target'],
  accountTree: ['account-tree-outline-rounded'],
  volume: ['volume-up-outline-rounded', 'volume-up-rounded'],
  volumeOff: ['volume-off-outline-rounded', 'volume-off-rounded'],
  mic: ['mic-outline-rounded', 'mic-rounded'],
  headphones: ['headphones-outline-rounded', 'headphones-rounded'],
  bolt: ['bolt-rounded'],
  flag: ['flag-outline-rounded'],
  hint: ['lightbulb-outline-rounded'],
  trophy: ['trophy-outline-rounded', 'emoji-events-outline-rounded'],
  flame: ['local-fire-department-outline-rounded'],

  // Reader / Typography / Annotations / Knowledge
  bookmark: ['bookmark-outline-rounded'],
  bookmarkFilled: ['bookmark-rounded'],
  toc: ['toc-rounded', 'format-list-bulleted-rounded'],
  sidebarLeft: ['left-panel-open-outline-rounded', 'dock-to-right-outline-rounded'],
  sidebarRight: ['right-panel-open-outline-rounded', 'dock-to-left-outline-rounded'],
  textFormat: ['format-size-rounded', 'match-case-rounded'],
  ruler: ['straighten-rounded', 'horizontal-rule-rounded'],
  translate: ['translate-rounded'],
  highlight: ['ink-highlighter-outline-rounded', 'border-color-outline-rounded'],
  pin: ['push-pin-outline-rounded', 'keep-outline-rounded'],
  library: ['local-library-outline-rounded', 'collections-bookmark-outline-rounded'],
  file: ['draft-outline-rounded', 'description-outline-rounded'],
  fileCode: ['code-blocks-outline-rounded', 'data-object-rounded'],

  // Hub / Capture / Split / Shader / Kernel / Inspect / Proxy
  screenshot: ['screenshot-region-rounded', 'crop-free-rounded'],
  screenshotFull: ['screenshot-monitor-outline-rounded', 'fit-screen-outline-rounded'],
  camera: ['photo-camera-outline-rounded'],
  crop: ['crop-rounded'],
  splitView: ['splitscreen-left-outline-rounded', 'view-column-2-outline-rounded', 'vertical-split-outline-rounded'],
  sync: ['sync-rounded'],
  palette: ['palette-outline', 'palette'],
  eye: ['visibility-outline-rounded'],
  eyeOff: ['visibility-off-outline-rounded'],
  shield: ['shield-outline-rounded', 'verified-user-outline-rounded'],
  speed: ['slow-motion-video-rounded', 'speed-rounded'],
  inspect: ['design-services-outline-rounded', 'square-foot-rounded'],
  colorize: ['colorize-rounded'],
  accessibility: ['accessibility-new-rounded'],
  tabOrder: ['conversion-path', 'route-outline', 'route'],
  qrCode: ['qr-code-2-rounded', 'qr-code-scanner-rounded'],
  qrScan: ['qr-code-scanner-rounded'],
  link: ['link-rounded'],
  cloudDownload: ['cloud-download-outline-rounded'],
  wifi: ['wifi-rounded'],
  network: ['lan-outline-rounded', 'cable-rounded'],
  branch: ['fork-right-rounded', 'alt-route-rounded'],
  layers: ['layers-outline-rounded'],
  grid: ['grid-view-outline-rounded', 'apps-rounded'],
  list: ['view-list-outline-rounded'],
  filter: ['filter-list-rounded'],
  key: ['key-outline-rounded'],
  lock: ['lock-outline'],
  warning: ['warning-outline-rounded'],
  info: ['info-outline-rounded'],
  history: ['history-rounded'],
  archive: ['archive-outline-rounded'],
  send: ['send-rounded'],
  star: ['star-outline-rounded'],
  starFilled: ['star-rounded'],
  zoomIn: ['zoom-in-rounded'],
  zoomOut: ['zoom-out-rounded'],
  expand: ['open-in-full-rounded', 'fullscreen-rounded'],
  fitScreen: ['fit-screen-outline-rounded', 'center-focus-weak-rounded'],
  terminal: ['terminal-rounded'],
  database: ['database-outline-rounded', 'storage-rounded'],
  keyboard: ['keyboard-outline-rounded'],
  mouse: ['mouse'],
  videocam: ['videocam-outline-rounded'],

  // Matrix chat
  addReaction: ['add-reaction-outline-rounded'],
  arrowDown: ['arrow-downward-rounded'],
  at: ['alternate-email-rounded'],
  attach: ['attach-file-rounded'],
  chat: ['chat-bubble-outline-rounded'],
  cloud: ['cloud-outline-rounded', 'cloud-outline'],
  compose: ['edit-square-outline-rounded'],
  dns: ['dns-outline-rounded', 'dns-outline', 'dns'],
  forum: ['forum-outline-rounded'],
  forward: ['forward-rounded'],
  group: ['group-outline-rounded'],
  image: ['image-outline-rounded'],
  logout: ['logout-rounded'],
  manageAccounts: ['manage-accounts-outline-rounded'],
  manageSearch: ['manage-search-rounded'],
  mood: ['mood-outline-rounded'],
  music: ['music-note-rounded'],
  notifications: ['notifications-outline-rounded'],
  notificationsOff: ['notifications-off-outline-rounded'],
  personAdd: ['person-add-outline-rounded'],
  pinOff: ['keep-off-outline-rounded'],
  reply: ['reply-rounded'],
  schedule: ['schedule-outline-rounded'],
  sms: ['sms-outline-rounded'],
  tag: ['tag-rounded'],
  work: ['work-outline-rounded', 'work-outline'],
}

const resolved = {}
const missing = []
for (const [name, candidates] of Object.entries(ICON_MAP)) {
  let found = null
  for (const key of candidates) {
    if (icons[key]?.body) {
      found = { key, body: icons[key].body }
      break
    }
  }
  if (!found) missing.push(`${name} (${candidates.join(', ')})`)
  else resolved[name] = found
}

if (missing.length) {
  console.error('Missing Material Symbols Rounded icons:\n' + missing.join('\n'))
  process.exit(1)
}

const entries = Object.entries(resolved)
  .map(([name, { body }]) => `  ${name}: ${JSON.stringify(body)},`)
  .join('\n')

const out = `/**
 * Unified Material Symbols Rounded (24x24) icon registry + MDR Brand Logo.
 * Auto-generated offline from @iconify-json/material-symbols (zero runtime CDN).
 */

export const MDR_ICON_BODIES = {
${entries}
} as const

export type IconName = keyof typeof MDR_ICON_BODIES

export function iconSvg(name: IconName, size = 18, className = ''): string {
  const cls = className ? \` class="\${className}"\` : ''
  return \`<svg\${cls} width="\${size}" height="\${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="flex-shrink:0;display:inline-block;vertical-align:middle">\${MDR_ICON_BODIES[name]}</svg>\`
}

/**
 * Unified MDR Brand Logo ("Origami Prism M") matching Windows ICO & Topbar button.
 * - variant="mono": monochrome optical mark inheriting currentColor (for headers/buttons)
 * - variant="color": full cobalt-to-cyan Material 3 squircle brand emblem
 */
export function mdrLogoSvg(size = 20, variant: 'mono' | 'color' = 'mono'): string {
  if (variant === 'color') {
    const uid = \`mdr-lg-\${size}\`
    return \`<svg width="\${size}" height="\${size}" viewBox="0 0 256 256" aria-hidden="true" style="flex-shrink:0;display:inline-block;vertical-align:middle"><defs><linearGradient id="\${uid}" x1="20" y1="16" x2="236" y2="244" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0C1F66"/><stop offset="52%" stop-color="#1A56F0"/><stop offset="100%" stop-color="#0BB8D9"/></linearGradient></defs><rect x="10" y="10" width="236" height="236" rx="56" fill="url(#\${uid})"/><path d="M56 184V82c0-12.5 14.8-18.6 23.4-9.6l62.1 65-13.5 22.1-42-43.9V184c0 7.5-6 13-15 13s-15-5.5-15-13Z" fill="#BAE6FD"/><path d="M170 184v-68.4l-33.6 35.1c-4.6 4.8-12.2 4.8-16.8 0l-5.1-5.3 62.1-73c8.6-9 23.4-2.9 23.4 9.6v102c0 7.5-6 13-15 13s-15-5.5-15-13Z" fill="#FFF"/><path d="M128 54l12.5 16.5L128 87l-12.5-16.5Z" fill="#7EE8FA"/></svg>\`
  }
  return \`<svg width="\${size}" height="\${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="flex-shrink:0;display:inline-block;vertical-align:middle"><path d="M3.5 18.2V6.6c0-1.15 1.38-1.72 2.18-.88l6.82 7.12-1.25 2.08-4.75-4.96v8.24c0 .74-.6 1.3-1.5 1.3s-1.5-.56-1.5-1.3Z" fill="currentColor" opacity="0.58"/><path d="M17.5 18.2V9.96l-4.68 4.88c-.46.48-1.18.48-1.64 0l-.52-.54 7.66-8.58c.8-.84 2.18-.27 2.18.88v11.6c0 .74-.6 1.3-1.5 1.3s-1.5-.56-1.5-1.3Z" fill="currentColor"/><path d="M12 3.2 13.7 5.3 12 7.4 10.3 5.3 Z" fill="var(--md-sys-color-primary, currentColor)"/></svg>\`
}
`

fs.writeFileSync(OUT_TS, out, 'utf8')
console.log(`Generated ${OUT_TS} with ${Object.keys(resolved).length} Material Symbols Rounded icons (${(out.length / 1024).toFixed(1)} KB).`)
