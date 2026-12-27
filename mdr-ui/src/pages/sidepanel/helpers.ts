import { hexToOklch, iconSvg, mdrBridge, parseHex, type IconName } from '@shared/index'

export type SideTabId =
  | 'annotations'
  | 'translate'
  | 'record'
  | 'inspector'
  | 'kernel'
  | 'lab'
  | 'proxy'
  | 'webpanels'
  | 'history'
  | 'files'

export interface SideTabMeta {
  id: SideTabId
  titleZh: string
  titleEn: string
  icon: IconName
}

export const SIDE_TABS: SideTabMeta[] = [
  { id: 'annotations', titleZh: '批注与剪报', titleEn: 'Notes', icon: 'bookmark' },
  { id: 'translate', titleZh: '双语翻译', titleEn: 'Translate', icon: 'translate' },
  { id: 'record', titleZh: '录屏', titleEn: 'Recorder', icon: 'videocam' },
  { id: 'inspector', titleZh: '检查器', titleEn: 'Inspector', icon: 'inspect' },
  { id: 'kernel', titleZh: '页面控制', titleEn: 'Controls', icon: 'sliders' },
  { id: 'lab', titleZh: 'CS 沙盒', titleEn: 'CS Lab', icon: 'cpu' },
  { id: 'proxy', titleZh: '代理', titleEn: 'Proxy', icon: 'globe' },
  { id: 'webpanels', titleZh: '网页面板', titleEn: 'Web Panels', icon: 'sidebarLeft' },
  { id: 'history', titleZh: '历史', titleEn: 'History', icon: 'branch' },
  { id: 'files', titleZh: '文件', titleEn: 'Files', icon: 'folder' },
]

export function spIcon(name: IconName, size = 18): string {
  return iconSvg(name, size)
}

export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function formatSpeed(bps: number): string {
  if (!bps || bps < 1024) return `${Math.round(bps || 0)} B/s`
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export interface ColorFormats {
  hex: string
  rgb: string
  hsl: string
  oklch: string
}

export function hexToColorFormats(hexInput: string): ColorFormats {
  const rgb = parseHex(hexInput) ?? [0.102, 0.451, 0.91]
  const r = Math.round(rgb[0] * 255)
  const g = Math.round(rgb[1] * 255)
  const b = Math.round(rgb[2] * 255)
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`

  const max = Math.max(rgb[0], rgb[1], rgb[2])
  const min = Math.min(rgb[0], rgb[1], rgb[2])
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rgb[0]) h = ((rgb[1] - rgb[2]) / d + (rgb[1] < rgb[2] ? 6 : 0)) / 6
    else if (max === rgb[1]) h = ((rgb[2] - rgb[0]) / d + 2) / 6
    else h = ((rgb[0] - rgb[1]) / d + 4) / 6
  }
  const oklch = hexToOklch(hex)

  return {
    hex,
    rgb: `rgb(${r}, ${g}, ${b})`,
    hsl: `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
    oklch: `oklch(${(oklch.l * 100).toFixed(1)}% ${oklch.c.toFixed(3)} ${oklch.h.toFixed(1)})`,
  }
}

/** Dispatches an interactive action to the active (or specified) tab's isolated-world mdr-page-agent. */
export async function dispatchPageAction<T = unknown>(
  action: string,
  payload: Record<string, unknown> = {},
  tabId?: number,
): Promise<T | null> {
  try {
    const rpcParams: Record<string, unknown> = {
      action,
      payload,
      payloadJson: JSON.stringify(payload),
    }
    if (typeof tabId === 'number' && tabId > 0) {
      rpcParams.tabId = tabId
    }
    const res = await mdrBridge.raw<T | null>('page.executeAction', rpcParams)
    return res ?? null
  } catch {
    // Fallback to runCommand when page.executeAction RPC is unavailable
    await mdrBridge.browser.runCommand('page.dispatch', { action, payload })
    return null
  }
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
