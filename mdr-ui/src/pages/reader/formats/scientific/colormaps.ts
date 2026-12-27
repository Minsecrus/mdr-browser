/**
 * Perceptually-uniform & domain-specific scientific colormaps (256-entry RGB LUTs).
 */

export interface SciColormap {
  id: string
  label: string
  /** 256 * 3 RGB bytes */
  lut: Uint8Array
}

type RGB = [number, number, number]

function buildLut(stops: [number, RGB][]): Uint8Array {
  const lut = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i++) {
    const t = i / 255
    let seg = 0
    while (seg < stops.length - 2 && t > stops[seg + 1][0]) seg++
    const [t0, c0] = stops[seg]
    const [t1, c1] = stops[seg + 1]
    const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0
    lut[i * 3] = Math.round(c0[0] + (c1[0] - c0[0]) * f)
    lut[i * 3 + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * f)
    lut[i * 3 + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * f)
  }
  return lut
}

export const SCI_COLORMAPS: SciColormap[] = [
  {
    id: 'viridis',
    label: 'Viridis',
    lut: buildLut([
      [0.0, [68, 1, 84]],
      [0.14, [72, 40, 120]],
      [0.29, [62, 74, 137]],
      [0.43, [49, 104, 142]],
      [0.57, [38, 130, 142]],
      [0.71, [53, 183, 121]],
      [0.86, [144, 215, 67]],
      [1.0, [253, 231, 37]],
    ]),
  },
  {
    id: 'ice',
    label: 'Ice (海冰)',
    lut: buildLut([
      [0.0, [8, 22, 54]],
      [0.15, [13, 47, 98]],
      [0.32, [21, 84, 148]],
      [0.5, [42, 132, 191]],
      [0.68, [96, 179, 220]],
      [0.84, [175, 221, 240]],
      [0.95, [227, 243, 250]],
      [1.0, [252, 254, 255]],
    ]),
  },
  {
    id: 'turbo',
    label: 'Turbo',
    lut: buildLut([
      [0.0, [48, 18, 59]],
      [0.14, [70, 107, 227]],
      [0.28, [40, 188, 235]],
      [0.43, [50, 242, 152]],
      [0.57, [164, 252, 60]],
      [0.71, [238, 207, 58]],
      [0.86, [251, 126, 33]],
      [1.0, [122, 4, 3]],
    ]),
  },
  {
    id: 'plasma',
    label: 'Plasma',
    lut: buildLut([
      [0.0, [13, 8, 135]],
      [0.16, [84, 2, 163]],
      [0.33, [139, 10, 165]],
      [0.5, [185, 50, 137]],
      [0.66, [219, 92, 104]],
      [0.83, [244, 136, 73]],
      [0.93, [254, 188, 43]],
      [1.0, [240, 249, 33]],
    ]),
  },
  {
    id: 'inferno',
    label: 'Inferno',
    lut: buildLut([
      [0.0, [0, 0, 4]],
      [0.16, [40, 11, 84]],
      [0.33, [101, 21, 110]],
      [0.5, [159, 42, 99]],
      [0.66, [212, 72, 66]],
      [0.83, [245, 125, 21]],
      [0.93, [250, 193, 39]],
      [1.0, [252, 255, 164]],
    ]),
  },
  {
    id: 'rdbu',
    label: 'RdBu (发散)',
    lut: buildLut([
      [0.0, [5, 48, 97]],
      [0.17, [33, 102, 172]],
      [0.33, [103, 169, 207]],
      [0.5, [247, 247, 247]],
      [0.67, [239, 138, 98]],
      [0.83, [178, 24, 43]],
      [1.0, [103, 0, 31]],
    ]),
  },
  {
    id: 'terrain',
    label: 'Terrain (地形)',
    lut: buildLut([
      [0.0, [51, 51, 153]],
      [0.18, [0, 153, 255]],
      [0.25, [0, 204, 102]],
      [0.5, [204, 238, 136]],
      [0.72, [178, 138, 92]],
      [0.88, [160, 126, 116]],
      [1.0, [255, 255, 255]],
    ]),
  },
  {
    id: 'gray',
    label: 'Grayscale',
    lut: buildLut([
      [0.0, [14, 14, 16]],
      [1.0, [246, 246, 248]],
    ]),
  },
]

const CMAP_MAP = new Map<string, SciColormap>(SCI_COLORMAPS.map((c) => [c.id, c]))

export function getColormap(id: string): SciColormap {
  return CMAP_MAP.get(id) ?? SCI_COLORMAPS[0]
}

export function colormapGradientCss(id: string, invert = false): string {
  const lut = getColormap(id).lut
  const stops: string[] = []
  const steps = 12
  for (let i = 0; i <= steps; i++) {
    const f = i / steps
    const idx = Math.round((invert ? 1 - f : f) * 255)
    const r = lut[idx * 3]
    const g = lut[idx * 3 + 1]
    const b = lut[idx * 3 + 2]
    stops.push(`rgb(${r},${g},${b}) ${(f * 100).toFixed(1)}%`)
  }
  return `linear-gradient(to right, ${stops.join(', ')})`
}
