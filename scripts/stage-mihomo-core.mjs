/**
 * Stages the bundled Mihomo core binary, Wintun driver, and GeoIP/GeoSite
 * databases from `downloads/mihomo/` into `chromium/src/out/Release/mihomo/`
 * so both local builds and `mini_installer` ship with a zero-config built-in
 * Mihomo engine.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(ROOT, 'downloads', 'mihomo')

const args = process.argv.slice(2)
const outIdx = args.indexOf('--out-dir')
const OUT_DIR =
  outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(args[outIdx + 1])
    : path.join(ROOT, 'chromium', 'src', 'out', 'Release', 'mihomo')

const REQUIRED_FILES = ['mihomo.exe', 'wintun.dll', 'geoip.metadb', 'geosite.dat']

const missing = REQUIRED_FILES.filter((name) => !fs.existsSync(path.join(SRC_DIR, name)))
if (missing.length > 0) {
  console.error(`[stage-mihomo-core] Missing required files in ${SRC_DIR}: ${missing.join(', ')}`)
  process.exit(1)
}

fs.mkdirSync(OUT_DIR, { recursive: true })

let copied = 0
let totalBytes = 0
for (const name of REQUIRED_FILES) {
  const src = path.join(SRC_DIR, name)
  const dst = path.join(OUT_DIR, name)
  const srcStat = fs.statSync(src)
  totalBytes += srcStat.size

  let needCopy = true
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst)
    if (dstStat.size === srcStat.size && Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 2000) {
      needCopy = false
    }
  }
  if (needCopy) {
    fs.copyFileSync(src, dst)
    fs.utimesSync(dst, srcStat.atime, srcStat.mtime)
    copied++
  }
}

console.log(
  `[stage-mihomo-core] Staged ${REQUIRED_FILES.length} files (${copied} updated, ${(totalBytes / 1024 / 1024).toFixed(2)} MB total) -> ${OUT_DIR}`,
)
