import { MDR_PAGE_META, type MdrPageId } from './nav-shell'
import type { IconName } from './icons'

/** Where each function of the Hub panel is shown. Tile ids, in order. */
export interface HubLayout {
  /** Directly in the panel, any number. */
  panel: string[]
  /** Inside the "More tools" tile, any number. */
  more: string[]
  hidden: string[]
}

export type HubZone = keyof HubLayout

export interface HubTile {
  id: string
  zh: string
  en: string
  icon: IconName
}

/** Holds everything in `more`. It stays in the panel and vanishes when empty. */
export const HUB_MORE_ID = 'more'

const page = (id: MdrPageId): HubTile => {
  const { titleZh, titleEn, icon } = MDR_PAGE_META[id]
  return { id, zh: titleZh, en: titleEn, icon }
}

/** Tiles that only open a page. Their id is the mdr:// host. */
export const HUB_PAGES = ['reader', 'lab', 'xray', 'scripts', 'ai', 'focus', 'proxy', 'feeds', 'pad', 'tools', 'roadmap', 'bench', 'hw', 'arcade'] as const satisfies readonly MdrPageId[]

const TILES: HubTile[] = [
  { id: 'capture', zh: '截图/录屏', en: 'Capture', icon: 'screenshot' },
  { id: 'split', zh: '分屏', en: 'Split', icon: 'splitView' },
  { id: 'shader', zh: '画面滤镜', en: 'Filter', icon: 'contrast' },
  { id: 'dilation', zh: '时间流速', en: 'Speed', icon: 'speed' },
  { id: 'godMode', zh: '解除限制', en: 'Unlock', icon: 'bolt' },
  { id: 'hud', zh: '性能浮窗', en: 'Stats', icon: 'gauge' },
  { id: 'audio', zh: '音量增强', en: 'Audio', icon: 'volume' },
  { id: 'inspect', zh: '页面检查', en: 'Inspect', icon: 'inspect' },
  { id: 'matrix', zh: 'Matrix', en: 'Matrix', icon: 'forum' },
  { id: 'sidepanel', zh: '侧栏', en: 'Panel', icon: 'sidebarRight' },
  { id: 'qrHandoff', zh: '扫码接力', en: 'QR Share', icon: 'qrCode' },
  { id: 'shareToMatrix', zh: '分享到 Matrix', en: 'To Matrix', icon: 'link' },
  { id: HUB_MORE_ID, zh: '更多工具', en: 'Tools', icon: 'grid' },
  ...HUB_PAGES.map(page),
]

export const HUB_TILES = new Map(TILES.map((tile) => [tile.id, tile]))

export const DEFAULT_HUB_LAYOUT: HubLayout = {
  panel: ['capture', 'split', 'shader', 'dilation', 'godMode', 'hud', 'audio', 'inspect', 'reader', 'matrix', 'focus', 'sidepanel', HUB_MORE_ID],
  more: ['lab', 'xray', 'scripts', 'ai', 'qrHandoff', 'shareToMatrix'],
  hidden: ['proxy', 'feeds', 'pad', 'tools', 'roadmap', 'bench', 'hw', 'arcade'],
}

const ZONES: HubZone[] = ['panel', 'more', 'hidden']

/** Every tile appears exactly once. Ones unknown to `raw` go to their default zone. */
export function normalizeHubLayout(raw?: Partial<HubLayout> | null): HubLayout {
  const layout: HubLayout = { panel: [], more: [], hidden: [] }
  const placed = new Set<string>()
  const place = (zone: HubZone, id: unknown) => {
    if (typeof id !== 'string' || !HUB_TILES.has(id) || placed.has(id)) return
    placed.add(id)
    layout[id === HUB_MORE_ID ? 'panel' : zone].push(id)
  }
  for (const source of [raw, DEFAULT_HUB_LAYOUT]) {
    for (const zone of ZONES) {
      const ids = source?.[zone]
      if (Array.isArray(ids)) ids.forEach((id) => place(zone, id))
    }
  }
  return layout
}

/** Moves a tile to `index` of `zone`, counted without the tile itself. */
export function moveHubTile(layout: HubLayout, id: string, zone: HubZone, index = Infinity): HubLayout {
  if (id === HUB_MORE_ID && zone !== 'panel') return layout
  const next: HubLayout = {
    panel: layout.panel.filter((x) => x !== id),
    more: layout.more.filter((x) => x !== id),
    hidden: layout.hidden.filter((x) => x !== id),
  }
  next[zone].splice(index, 0, id)
  return next
}
