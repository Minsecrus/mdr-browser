/**
 * Builds mdr-ui (Vite multi-page bundle + standalone inject/mdr-page-agent.js)
 * and packs `mdr-ui/dist/` + `mdr-ui/assets/` into `mdr_assets.zip` with flat
 * normalized forward-slash paths for Chromium's zip_reader / MdrUIDataSource.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const UI_DIR = path.join(ROOT, 'mdr-ui')
const DIST_DIR = path.join(UI_DIR, 'dist')
const ASSETS_DIR = path.join(UI_DIR, 'assets')

// Resolve yazl from mdr-ui/node_modules so this script needs no root node_modules
const requireFromUi = createRequire(path.join(UI_DIR, 'package.json'))
const yazl = requireFromUi('yazl')

const args = process.argv.slice(2)
const skipBuild = args.includes('--skip-build')
const outIdx = args.indexOf('--out')
const OUT_ZIP =
  outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(args[outIdx + 1])
    : path.join(ROOT, 'chromium', 'src', 'out', 'Release', 'mdr_assets.zip')

const ALREADY_COMPRESSED_EXTS = new Set(['.woff2', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.gz', '.br', '.zip'])

const REQUIRED_ENTRIES = [
  'home.html',
  'matrix.html',
  'reader.html',
  'lab.html',
  'roadmap.html',
  'xray.html',
  'proxy.html',
  'scripts.html',
  'ai.html',
  'feeds.html',
  'bench.html',
  'tools.html',
  'hw.html',
  'focus.html',
  'pad.html',
  'arcade.html',
  'sidepanel.html',
  'settings.html',
  'overlay.html',
  'inject/mdr-page-agent.js',
  'inject/modules/reading.js',
  'inject/modules/uiux.js',
  'inject/modules/advanced.js',
  'inject/modules/page-tools.js',
  'assets/fonts/fonts.css',
  'assets/fonts/fonts-manifest.json',
  'assets/wasm/sql-wasm.wasm',
  'assets/licenses/rave/LICENSE.txt',
  'assets/licenses/rave/NOTICE.txt',
  'assets/licenses/matrix-js-sdk.txt',
  'assets/licenses/matrix-crypto.txt',
  'assets/licenses/lucide.txt',
]

function walkFiles(dir, prefix = '') {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, rel))
    } else if (entry.isFile()) {
      out.push({ full, zipPath: rel.replace(/\\/g, '/') })
    }
  }
  return out
}

if (!skipBuild) {
  console.log('[pack-mdr-assets] Building mdr-ui...')
  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
      cwd: UI_DIR,
      stdio: 'inherit',
    })
  } else {
    execFileSync('npm', ['run', 'build'], { cwd: UI_DIR, stdio: 'inherit' })
  }
}

const distFiles = walkFiles(DIST_DIR, '')
const assetFiles = walkFiles(ASSETS_DIR, 'assets')

// Deduplicate by normalized forward-slash zipPath (dist overrides if same path)
const map = new Map()
for (const f of assetFiles) map.set(f.zipPath, f.full)
for (const f of distFiles) map.set(f.zipPath, f.full)

if (![...map.keys()].some(path => /^static\/res\/matrix_sdk_crypto_wasm_bg-.*\.wasm$/.test(path))) {
  throw new Error('Missing Matrix E2EE WASM bundle')
}
const missing = REQUIRED_ENTRIES.filter((entry) => !map.has(entry))
if (missing.length > 0) {
  console.error('[pack-mdr-assets] Missing required entries:', missing)
  process.exit(1)
}
if (map.has('sync.html')) {
  console.log('[pack-mdr-assets] Optional BYOS Sync UI detected and included: sync.html')
}

// Verify font manifest & every font binary magic header
const manifestPath = map.get('assets/fonts/fonts-manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
for (const f of manifest.fonts) {
  const fp = map.get(f.path)
  if (!fp) {
    console.error(`[pack-mdr-assets] Font listed in manifest not found: ${f.path}`)
    process.exit(1)
  }
  const fd = fs.openSync(fp, 'r')
  const head = Buffer.alloc(4)
  fs.readSync(fd, head, 0, 4, 0)
  fs.closeSync(fd)
  const hex = head.toString('hex')
  const tag = head.toString('ascii')
  const valid = hex === '00010000' || tag === 'true' || tag === 'OTTO' || tag === 'wOF2'
  if (!valid) {
    console.error(`[pack-mdr-assets] Invalid font magic (${hex}) for ${f.path}`)
    process.exit(1)
  }
}

fs.mkdirSync(path.dirname(OUT_ZIP), { recursive: true })
const tmpZip = `${OUT_ZIP}.tmp`

const sortedEntries = Array.from(map.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

await new Promise((resolve, reject) => {
  const zipfile = new yazl.ZipFile()
  let rawBytes = 0

  for (const [zipPath, fullPath] of sortedEntries) {
    const ext = path.extname(zipPath).toLowerCase()
    const compress = !ALREADY_COMPRESSED_EXTS.has(ext)
    rawBytes += fs.statSync(fullPath).size
    zipfile.addFile(fullPath, zipPath, { compress })
  }

  const outStream = fs.createWriteStream(tmpZip)
  zipfile.outputStream.pipe(outStream)
  outStream.on('close', () => {
    fs.renameSync(tmpZip, OUT_ZIP)
    const zipBytes = fs.statSync(OUT_ZIP).size
    console.log(
      `[pack-mdr-assets] Packed ${sortedEntries.length} files (${(rawBytes / 1024 / 1024).toFixed(2)} MB raw -> ${(zipBytes / 1024 / 1024).toFixed(2)} MB zip) -> ${OUT_ZIP}`,
    )
    resolve()
  })
  outStream.on('error', reject)
  zipfile.end()
})
