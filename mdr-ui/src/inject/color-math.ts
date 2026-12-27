// Color Conversion & WCAG 2.1 + APCA Contrast Math (used exclusively by uiux module)

export function parseCssRgb(color: string): [number, number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i.exec(color)
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())
  if (hex) {
    const h = hex[1]
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]
  }
  return null
}

export function rgbToHex(r: number, g: number, b: number): string {
  const f = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')
  return `#${f(r)}${f(g)}${f(b)}`.toUpperCase()
}

export function formatColorAll(hexOrRgb: string): { hex: string; rgb: string; hsl: string; oklch: string } {
  const parsed = parseCssRgb(hexOrRgb) ?? [26, 115, 232, 1]
  const [r, g, b] = parsed
  const hex = rgbToHex(r, g, b)
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255

  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
    else if (max === gn) h = ((bn - rn) / d + 2) / 6
    else h = ((rn - gn) / d + 4) / 6
  }

  const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const rl = toLin(rn)
  const gl = toLin(gn)
  const bl = toLin(bn)
  const l_ = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl)
  const m_ = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl)
  const s_ = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl)
  const okL = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const okA = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const okB = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const okC = Math.hypot(okA, okB)
  const okH = ((Math.atan2(okB, okA) * 180) / Math.PI + 360) % 360

  return {
    hex,
    rgb: `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`,
    hsl: `hsl(${Math.round(h * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
    oklch: `oklch(${(okL * 100).toFixed(1)}% ${okC.toFixed(3)} ${okH.toFixed(1)})`,
  }
}

function relLuminance(r: number, g: number, b: number): number {
  const f = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

export function wcagContrast(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relLuminance(fg[0], fg[1], fg[2])
  const l2 = relLuminance(bg[0], bg[1], bg[2])
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/** APCA W3 0.0.98G-4g perceptual lightness contrast (Lc). */
export function apcaContrast(fg: [number, number, number], bg: [number, number, number]): number {
  const sY = (c: [number, number, number]) =>
    0.2126729 * (c[0] / 255) ** 2.4 + 0.7151522 * (c[1] / 255) ** 2.4 + 0.072175 * (c[2] / 255) ** 2.4
  let txtY = sY(fg)
  let bgY = sY(bg)
  if (txtY < 0.022) txtY += (0.022 - txtY) ** 1.414
  if (bgY < 0.022) bgY += (0.022 - bgY) ** 1.414
  if (Math.abs(bgY - txtY) < 0.0005) return 0
  let sapc = 0
  if (bgY > txtY) {
    sapc = (bgY ** 0.56 - txtY ** 0.57) * 1.14
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100
  }
  sapc = (bgY ** 0.65 - txtY ** 0.62) * 1.14
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100
}
