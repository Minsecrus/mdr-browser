import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const MDR_PAGES = [
  'home',
  'reader',
  'lab',
  'roadmap',
  'xray',
  'proxy',
  'scripts',
  'ai',
  'feeds',
  'bench',
  'tools',
  'hw',
  'focus',
  'pad',
  'arcade',
  'sidepanel',
  'settings',
  'overlay',
  'sync',
  'matrix',
] as const

function resolvePageHtmlPath(page: string): string | null {
  const inPages = path.resolve(__dirname, `pages/${page}.html`)
  if (fs.existsSync(inPages)) return inPages
  const inRoot = path.resolve(__dirname, `${page}.html`)
  if (fs.existsSync(inRoot)) return inRoot
  return null
}

const ASSETS_DIR = path.resolve(__dirname, 'assets')

const MIME_TYPES: Record<string, string> = {
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
}

/**
 * 1. Serves `mdr-ui/assets/*` at `/assets/*` during `vite dev` / `vite preview`.
 * 2. Keeps `/assets/fonts/*` and `/assets/wasm/*` external during CSS/JS build so
 *    Vite never duplicates or hashes the ~40 MB TTF/WASM binaries — `mdr_assets.zip`
 *    ships a single canonical copy at `assets/fonts/*` shared with Windows native UI.
 * 3. Rewrites `/<page>` -> `/pages/<page>.html` in dev, and flattens `dist/pages/*.html`
 *    to `dist/*.html` at closeBundle so `mdr_assets.zip` has flat root entries.
 */
function mdrFoundryPlugin(): Plugin[] {
  const pageSet = new Set<string>(MDR_PAGES)

  const serveAssets = (
    req: { url?: string },
    res: { statusCode: number; setHeader(k: string, v: string): void; end(b?: unknown): void },
    next: () => void,
  ) => {
    const rawUrl = req.url?.split('?')[0] ?? ''
    if (rawUrl.startsWith('/assets/')) {
      const rel = decodeURIComponent(rawUrl.slice('/assets/'.length))
      const full = path.resolve(ASSETS_DIR, rel)
      if (full.startsWith(ASSETS_DIR) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase()
        res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        fs.createReadStream(full).pipe(res as unknown as NodeJS.WritableStream)
        return
      }
    }
    next()
  }

  return [
    {
      name: 'mdr-foundry-assets',
      enforce: 'pre',
      transformIndexHtml(html) {
        if (html.includes('rel="icon"')) return html
        const svg = encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><defs><linearGradient id="g" x1="20" y1="16" x2="236" y2="244" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0C1F66"/><stop offset="52%" stop-color="#1A56F0"/><stop offset="100%" stop-color="#0BB8D9"/></linearGradient></defs><rect x="8" y="8" width="240" height="240" rx="58" fill="url(#g)"/><path d="M56 184V82c0-12.5 14.8-18.6 23.4-9.6l62.1 65-13.5 22.1-42-43.9V184c0 7.5-6 13-15 13s-15-5.5-15-13Z" fill="#BAE6FD"/><path d="M170 184v-68.4l-33.6 35.1c-4.6 4.8-12.2 4.8-16.8 0l-5.1-5.3 62.1-73c8.6-9 23.4-2.9 23.4 9.6v102c0 7.5-6 13-15 13s-15-5.5-15-13Z" fill="#FFF"/></svg>',
        )
        return html.replace('</head>', `    <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${svg}" />\n  </head>`)
      },
      resolveId(source) {
        if (source.startsWith('/assets/fonts/') || source.startsWith('/assets/wasm/')) {
          return { id: source, external: true }
        }
        return null
      },
      configureServer(server) {
        server.middlewares.use(serveAssets)
        server.middlewares.use((req, _res, next) => {
          const url = req.url?.split('?')[0] ?? ''
          const q = req.url?.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''
          if (url === '/' || url === '/index.html') {
            req.url = `/pages/home.html${q}`
          } else {
            const match = /^\/([a-z-]+)(?:\.html)?\/?$/.exec(url)
            if (match && pageSet.has(match[1])) {
              const inPages = path.resolve(__dirname, `pages/${match[1]}.html`)
              const inRoot = path.resolve(__dirname, `${match[1]}.html`)
              req.url = fs.existsSync(inPages)
                ? `/pages/${match[1]}.html${q}`
                : fs.existsSync(inRoot)
                  ? `/${match[1]}.html${q}`
                  : `/pages/${match[1]}.html${q}`
            }
          }
          next()
        })
      },
      configurePreviewServer(server) {
        server.middlewares.use(serveAssets)
      },
    },
    {
      name: 'mdr-flatten-pages',
      enforce: 'post',
      closeBundle() {
        const distDir = path.resolve(__dirname, 'dist')
        const pagesOut = path.join(distDir, 'pages')
        if (!fs.existsSync(pagesOut)) return
        for (const file of fs.readdirSync(pagesOut)) {
          if (file.endsWith('.html')) {
            fs.renameSync(path.join(pagesOut, file), path.join(distDir, file))
          }
        }
        fs.rmSync(pagesOut, { recursive: true, force: true })
      },
    },
  ]
}

const rollupInput = Object.fromEntries(
  MDR_PAGES.flatMap((page) => {
    const resolved = resolvePageHtmlPath(page)
    return resolved ? [[page, resolved]] : []
  }),
)

export default defineConfig({
  base: '/',
  publicDir: false,
  optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
  plugins: mdrFoundryPlugin(),
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@turn-reader': path.resolve(__dirname, 'src/vendor/turn-reader'),
      'foliate-js': path.resolve(__dirname, 'src/vendor/turn-reader/foliate-js'),
    },
  },
  css: {
    transformer: 'postcss',
  },
  build: {
    outDir: 'dist',
    assetsDir: 'static',
    emptyOutDir: true,
    target: 'es2023',
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      input: rollupInput,
      output: {
        entryFileNames: 'static/[name]-[hash].js',
        chunkFileNames: 'static/chunks/[name]-[hash].js',
        assetFileNames: 'static/res/[name]-[hash][extname]',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
})
