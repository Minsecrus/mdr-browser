import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const INJECT_SRC = path.join(ROOT, 'mdr-ui', 'src', 'inject')
const INJECT_OUT = path.join(ROOT, 'mdr-ui', 'dist', 'inject')
const MODULES_OUT = path.join(INJECT_OUT, 'modules')

const MAX_STUB_BYTES = 6 * 1024

const requireFromUi = createRequire(path.join(ROOT, 'mdr-ui', 'package.json'))
const { build } = requireFromUi('esbuild')

fs.mkdirSync(MODULES_OUT, { recursive: true })

const COMMON_OPTS = {
  bundle: true,
  format: 'iife',
  target: 'es2023',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
}

const TARGETS = [
  {
    name: 'core',
    entry: path.join(INJECT_SRC, 'mdr-page-agent.ts'),
    out: path.join(INJECT_OUT, 'mdr-page-agent.js'),
  },
  {
    name: 'reading',
    entry: path.join(INJECT_SRC, 'modules', 'reading-entry.ts'),
    out: path.join(MODULES_OUT, 'reading.js'),
  },
  {
    name: 'uiux',
    entry: path.join(INJECT_SRC, 'modules', 'uiux-entry.ts'),
    out: path.join(MODULES_OUT, 'uiux.js'),
  },
  {
    name: 'advanced',
    entry: path.join(INJECT_SRC, 'modules', 'advanced-entry.ts'),
    out: path.join(MODULES_OUT, 'advanced.js'),
  },
  {
    name: 'page-tools',
    entry: path.join(INJECT_SRC, 'modules', 'page-tools-entry.ts'),
    out: path.join(MODULES_OUT, 'page-tools.js'),
  },
]

await Promise.all(
  TARGETS.map((t) =>
    build({
      ...COMMON_OPTS,
      entryPoints: [t.entry],
      outfile: t.out,
    }),
  ),
)

let totalModulesBytes = 0
for (const t of TARGETS) {
  const bytes = fs.statSync(t.out).size
  const kb = (bytes / 1024).toFixed(2)
  const rel = path.relative(ROOT, t.out).replace(/\\/g, '/')
  if (t.name === 'core') {
    console.log(`[build-page-agent] Micro Core Stub: ${rel} (${kb} KB / ${bytes} B, budget <= 6.00 KB)`)
    if (bytes > MAX_STUB_BYTES) {
      console.error(`[build-page-agent] ERROR: Micro Core Stub exceeds 6 KB budget (${bytes} B > ${MAX_STUB_BYTES} B)`)
      process.exit(1)
    }
  } else {
    totalModulesBytes += bytes
    console.log(`[build-page-agent] Lazy Module [${t.name}]: ${rel} (${kb} KB / ${bytes} B)`)
  }
}

console.log(
  `[build-page-agent] Built 1 core stub + ${TARGETS.length - 1} lazy modules (${(totalModulesBytes / 1024).toFixed(2)} KB total on-demand modules)`,
)
