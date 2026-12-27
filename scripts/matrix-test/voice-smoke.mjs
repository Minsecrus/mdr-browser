// Run with the local serve.mjs fixture. Chromium uses its synthetic audio
// source, an isolated profile and two test accounts. No real microphone.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homeserver, password } from './seed.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(root, 'mdr-ui')
const fromUI = createRequire(join(ui, 'package.json'))
const local = createRequire(join(root, '.matrix-test/package.json'))
const { chromium } = local('playwright-core')
const { createServer } = await import(pathToFileURL(fromUI.resolve('vite')))
const server = await createServer({
  root: ui,
  configFile: false,
  cacheDir: 'node_modules/.vite-voice-tests',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5538, hmr: false },
  optimizeDeps: {
    entries: ['src/pages/matrix/voice.ts', 'src/pages/matrix/engine.ts'],
    include: ['matrix-js-sdk', 'lucide'],
    exclude: ['@matrix-org/matrix-sdk-crypto-wasm'],
  },
  plugins: [
    {
      name: 'mdr-voice-smoke',
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url !== '/') return next()
          res.setHeader('Content-Type', 'text/html;charset=utf-8')
          res.end(
            '<!doctype html><link rel="stylesheet" href="/src/pages/matrix/style.css"><button id="mic">录音</button>',
          )
        })
      },
    },
  ],
})
let browser
const pages = [],
  errors = []
async function connect(name) {
  const page = await browser.newPage({ viewport: { width: 360, height: 650 } })
  pages.push(page)
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(15_000)
  const origin = new URL(server.resolvedUrls.local[0]).origin
  await page.route('**/*', (r) =>
    [origin, homeserver].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort(),
  )
  await page.goto(origin)
  await page.evaluate(
    async ({ name, password, homeserver }) => {
      window.voice = await import('/src/pages/matrix/voice.ts')
      const { MatrixEngine } = await import('/src/pages/matrix/engine.ts')
      window.engine = new MatrixEngine(
        () => {},
        () => {},
      )
      await engine.login(homeserver, name, password)
    },
    { name, password, homeserver },
  )
  await page.waitForFunction(
    () => engine.status === '在线' && engine.rooms().some((r) => r.encrypted && r.name === '棱镜 · 加密讨论'),
  )
  await page.evaluate(() => {
    window.testRoom = engine.rooms().find((r) => r.name === '棱镜 · 加密讨论')
    window.ballot = 0
    window.tracks = []
    window.revoked = new Set()
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url) => {
      revoked.add(url)
      revoke(url)
    }
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (opts) => {
      if (!navigator.userActivation.isActive || !opts.audio || opts.video !== false)
        throw Error('Invalid audio request')
      if (window.deny) throw new DOMException('Denied', 'NotAllowedError')
      const s = await gum(opts)
      tracks.push(...s.getTracks())
      if (window.hold)
        await new Promise((resolve) => {
          window.release = resolve
        })
      return s
    }
    document.querySelector('#mic').onclick = () =>
      voice.recordVoice(testRoom, async (file) => {
        if (window.rejectSend) throw new Error('模拟发送失败')
        ballot++
        return engine.sendFile(testRoom.id, file)
      })
  })
  return page
}

try {
  await server.listen()
  browser = await chromium.launch({
    executablePath: process.env.MDR_MATRIX_TEST_BROWSER || join(root, 'chromium/src/out/Release/chrome.exe'),
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const a = await connect('lin')
  const b = await connect('qiao')
  const mic = () => a.locator('#mic').click()
  const cancel = () => a.locator('.v-cancel').click()
  const stopped = () =>
    a.waitForFunction(() => tracks.length && tracks.every((t) => t.readyState === 'ended'))
  const stop = a.getByRole('button', { name: '停止录音' })
  const send = a.getByRole('button', { name: '发送语音' })
  await a.evaluate(() => (window.deny = true))
  await mic()
  await a.getByText(/没有获得麦克风权限/).waitFor()
  await cancel()
  await a.evaluate(() => {
    window.deny = false
    window.hold = true
  })
  await mic()
  await a.waitForFunction(() => !!window.release)
  await cancel()
  await a.evaluate(() => {
    window.hold = false
    window.release()
  })
  await stopped()
  await mic()
  await stop.waitFor()
  await cancel()
  await stopped()
  await mic()
  await stop.waitFor()
  await a.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
  })
  await stopped()
  await cancel()
  assert.equal(await a.evaluate(() => ballot), 0)
  console.log('PASS · microphone denial / cancellation / late permission / hidden window / released tracks')
  await mic()
  await stop.waitFor()
  await a.waitForTimeout(1100)
  await stop.click()
  await send.waitFor()
  await stopped()
  await a.locator('audio').evaluate((audio) => audio.play())
  await a.waitForFunction(() => document.querySelector('audio').currentTime > 0)
  await a.locator('.v-speed').click()
  assert.equal(await a.locator('audio').evaluate((audio) => audio.playbackRate), 1.5)
  assert.ok(await a.locator('.mx-voice').evaluate((d) => d.scrollWidth <= d.clientWidth))
  const original = await a.locator('audio').evaluate((audio) => audio.src)
  await a.locator('.v-repeat').click()
  assert.equal(await a.evaluate((url) => revoked.has(url), original), true)
  await stop.waitFor()
  await a.waitForTimeout(1100)
  await stop.click()
  await send.waitFor()
  await stopped()
  assert.equal(await a.evaluate(() => ballot), 0)
  const retry = await a.locator('audio').evaluate((audio) => audio.src)
  await a.evaluate(() => (window.rejectSend = true))
  await send.click()
  await a.getByText('模拟发送失败').waitFor()
  assert.equal(await a.locator('audio').evaluate((audio) => audio.src), retry)
  assert.equal(await a.evaluate(() => ballot), 0)
  await a.evaluate(() => (window.rejectSend = false))
  const before = await b.evaluate(() => engine.messages(testRoom.id).map((m) => m.id))
  await send.click()
  await a.locator('.mx-voice').waitFor({ state: 'detached' })
  assert.equal(await a.evaluate(() => ballot), 1)
  assert.equal(await a.evaluate((url) => revoked.has(url), retry), true)
  await b.waitForFunction(
    (before) => engine.messages(testRoom.id).some((m) => !before.includes(m.id) && m.file),
    before,
  )
  const checked = await b.evaluate((before) => {
    const msg = engine.messages(testRoom.id).find((m) => !before.includes(m.id) && m.file)
    const event = engine.client.getRoom(testRoom.id).findEventById(msg.id)
    const payload = event.getContent()
    voice.playVoice(msg.file, () => engine.media(testRoom.id, msg.id))
    return (
      event.getWireType() === 'm.room.encrypted' &&
      !payload.url &&
      !!payload.file?.key &&
      payload.msgtype === 'm.audio' &&
      payload.info?.duration > 900 &&
      !!payload['org.matrix.msc3245.voice'] &&
      payload['org.matrix.msc1767.audio'].waveform.length > 0
    )
  }, before)
  assert.ok(checked)
  await b.waitForFunction(() => document.querySelector('audio')?.currentTime > 0)
  const received = await b.locator('audio').evaluate((audio) => audio.src)
  await b.evaluate(() => voice.closeVoice())
  assert.equal(await b.evaluate((url) => revoked.has(url), received), true)
  console.log('PASS · recording / preview / speed / explicit send / failed send retry / object URL release')
  console.log('PASS · encrypted m.audio / waveform / playback')
  await b.evaluate(() =>
    voice.playVoice(
      { name: 'spoof.webm', type: 'audio/webm', size: 4 },
      async () => new Blob(['fake'], { type: 'audio/webm' }),
    ),
  )
  await b.getByText(/音频内容与文件类型不符/).waitFor()
  await b.evaluate(() => voice.closeVoice())
  assert.equal(
    await b.evaluate(async () => {
      const { canPlayAudio } = await import('/src/pages/matrix/engine-media.ts')
      return (
        canPlayAudio({ type: 'audio/ogg', size: 9 * 1024 * 1024 }) ||
        canPlayAudio({ type: 'text/html', size: 128 })
      )
    }),
    false,
  )
  console.log('PASS · unsupported types / incorrect magic / oversize rejected')
} finally {
  await Promise.allSettled(
    pages.map((p) =>
      p.evaluate(() => {
        window.voice?.closeVoice()
        return window.engine?.logout()
      }),
    ),
  )
  await browser?.close()
  await server.close()
}
assert.deepEqual(errors, [])
