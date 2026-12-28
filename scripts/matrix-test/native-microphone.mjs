// Windows, Node 22.18+, packaged MDR Release build. No account or homeserver.
// npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
// node scripts/matrix-test/native-microphone.mjs
//
// Use the packaged Matrix document and both of its CSPs. Only the microphone
// is simulated. Chromium's own permission prompt decides, as for any site.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { useOwnDesktop } from './desktop.mjs'

useOwnDesktop()

const root = fileURLToPath(new URL('../../', import.meta.url))
const { chromium } = createRequire(join(root, '.matrix-test/package.json'))('playwright-core')
const release = join(root, 'chromium/src/out/Release')
const matrixUrl = 'mdr://matrix/'
const fakeDevice = '--use-fake-device-for-media-stream'

// Run from a copy to avoid locking the build output. Never copy a profile.
function copyBrowser(dir) {
  for (const file of ['chrome.exe', 'mdr_assets.zip']) copyFileSync(join(release, file), join(dir, file))
  for (const file of readdirSync(release)) {
    if (
      /^(v8_context_snapshot\.bin|snapshot_blob\.bin|.+\.(manifest|dll|pak|dat)|vk_swiftshader_icd\.json)$/.test(
        file,
      )
    )
      copyFileSync(join(release, file), join(dir, file))
  }
  mkdirSync(join(dir, 'locales'))
  for (const file of readdirSync(join(release, 'locales'))) {
    if (/^(en-US|zh-CN).*\.pak$/.test(file))
      copyFileSync(join(release, 'locales', file), join(dir, 'locales', file))
  }
}

async function until(description, check) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await wait(80)
  }
  throw Error('Timed out waiting for ' + description)
}

async function openMatrix(page) {
  await page.evaluate((url) => {
    window.chrome.send('mdr.rpc', ['test-' + crypto.randomUUID(), 'browser.openUrl', { url }])
  }, matrixUrl)
}

// Talk to the Matrix tab without navigating the login form, changing its CSP
// or granting browser permissions.
async function attach(browser) {
  const targetId = await until('single Matrix tab', async () => {
    const { targetInfos } = await browser.send('Target.getTargets')
    const targets = targetInfos.filter((t) => t.url === matrixUrl)
    assert.ok(targets.length <= 1, 'More than one Matrix WebContents')
    return targets[0]?.targetId
  })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: false })
  let serial = 0
  function command(method, params = {}) {
    const id = ++serial
    const event = 'Target.receivedMessageFromTarget'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('Timed out calling ' + method)), 10000)
      function finish(error, result) {
        clearTimeout(timer)
        browser.off(event, receive)
        if (error) reject(error)
        else resolve(result)
      }
      function receive(response) {
        if (response.sessionId !== sessionId) return
        const message = JSON.parse(response.message)
        if (message.id === id) finish(message.error && Error(message.error.message), message.result)
      }
      browser.on(event, receive)
      const message = JSON.stringify({ id, method, params })
      browser.send('Target.sendMessageToTarget', { sessionId, message }).catch(finish)
    })
  }
  async function evaluate(expression, userGesture = false) {
    const { result, exceptionDetails } = await command('Runtime.evaluate', {
      expression,
      userGesture,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  return evaluate
}

// UI DevTools is bound to a temporary loopback port for this test process.
// Only target a named button inside its permission prompt.
function dialogDriver(socket) {
  let serial = 0
  async function send(method, params = {}) {
    const id = ++serial
    const signal = AbortSignal.timeout(5000)
    const next = () => once(socket, 'message', { signal })
    let pending = next()
    socket.send(JSON.stringify({ id, method, params }))
    for (;;) {
      const [event] = await pending
      const reply = JSON.parse(event.data)
      if (reply.id === id) {
        if (reply.error) throw Error(method + ' failed: ' + reply.error.message)
        return reply.result
      }
      pending = next()
    }
  }
  function nodes(element) {
    const attrs = element.attributes ?? []
    const node = { id: element.nodeId, type: element.nodeName }
    for (let i = 0; i < attrs.length; i += 2) node[attrs[i]] = attrs[i + 1]
    return [node, ...(element.children ?? []).flatMap(nodes)]
  }
  async function choose(label) {
    const nodeId = await until('microphone dialog button ' + label, async () => {
      const tree = nodes((await send('DOM.getDocument')).root)
      for (const button of tree.filter((n) => n.class === 'MdTextButton')) {
        const properties = await send('CSS.getMatchedStylesForNode', { nodeId: button.id })
        if (JSON.stringify(properties).includes(label)) return button.id
      }
    })
    // Wait out the native dialog's accidental-click protection.
    await wait(650)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('DOM.dispatchMouseEvent', {
        nodeId,
        event: { type, x: 8, y: 8, button: 'left', wheelDirection: 'none' },
      })
    }
  }
  return { choose }
}

// These two helpers run inside the isolated Matrix renderer.
async function record(options) {
  window.voice = { state: 'waiting' }
  try {
    const stream = await navigator.mediaDevices.getUserMedia(options)
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 48000 })
    const chunks = []
    window.voice = { stream, recorder, state: 'recording' }
    recorder.ondataavailable = (event) => chunks.push(event.data)
    recorder.onstop = () => {
      window.voice.blob = new Blob(chunks, { type: 'audio/webm' })
      window.voice.state = 'stopped'
    }
    recorder.start(500)
  } catch (error) {
    window.voice.state = error.name
  }
}

async function preview() {
  const blob = window.voice.blob
  const url = URL.createObjectURL(blob)
  const player = new Audio()
  player.muted = true
  try {
    player.src = url
    await player.play()
    await new Promise((resolve, reject) => {
      if (player.ended) return resolve()
      player.onended = resolve
      player.onerror = () => reject(Error(player.error.message))
    })
    return { bytes: blob.size, seconds: player.currentTime }
  } finally {
    player.pause()
    URL.revokeObjectURL(url)
  }
}

async function test(context, profile, allow) {
  const page = context.pages()[0] ?? (await context.newPage())
  const browser = await context.browser().newBrowserCDPSession()
  const { arguments: args } = await browser.send('Browser.getBrowserCommandLine')
  assert.ok(args.includes(fakeDevice), 'Synthetic microphone is required')
  assert.ok(
    !args.some((arg) => arg.startsWith('--use-fake-ui-for-media-stream')),
    'Automatic consent must be disabled',
  )
  await page.goto('mdr://home/', { waitUntil: 'domcontentloaded' })
  await openMatrix(page)
  const evaluate = await attach(browser)
  await until('packaged Matrix login', () =>
    evaluate('!!document.querySelector("#sign-in") && document.hasFocus()'),
  )
  const port = Number(readFileSync(join(profile, 'UIDevToolsActivePort'), 'utf8'))
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/0')
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const { choose } = dialogDriver(socket)
    const start = () => evaluate('void (' + record.toString() + ')({ audio: true, video: false })', true)
    const state = (expected) =>
      until('recording state ' + expected, async () => {
        const current = await evaluate('window.voice.state')
        if (current.endsWith('Error') && current !== expected)
          throw Error('Unexpected recording error: ' + current)
        return current === expected
      })
    const permission = () => evaluate('navigator.permissions.query({name:"microphone"}).then(p => p.state)')
    assert.equal(await permission(), 'prompt')
    await start()
    if (!allow) {
      await choose('一律不允许')
      await state('NotAllowedError')
      await until('the choice to be stored', async () => (await permission()) === 'denied')
      console.log('Refused in the browser prompt, nothing recorded')
      return
    }
    await choose('仅此一次')
    await state('recording')
    await wait(950)
    await evaluate('voice.recorder.stop(); voice.stream.getTracks().forEach(track => track.stop())')
    await state('stopped')
    const result = await evaluate('(' + preview.toString() + ')()', true)
    assert.ok(result.bytes > 100 && result.seconds > 0, 'Expected nonempty, playable WebM/Opus audio')
    console.log('Allowed once, recorded and played a local audio blob under Matrix CSP', result)
  } finally {
    socket.close()
  }
}

const dir = mkdtempSync(join(tmpdir(), 'mdr-native-microphone-'))
try {
  copyBrowser(dir)
  for (const allow of [false, true]) {
    const profile = join(dir, 'test-profile-' + allow)
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: join(dir, 'chrome.exe'),
      // Headless Chromium refuses every prompt.
      headless: false,
      args: [
        fakeDevice,
        '--enable-automation',
        '--mute-audio',
        '--enable-ui-devtools=0',
        '--enable-features=ui-debug-tools-enable-synthetic-events',
        '--disable-sync',
        '--disable-component-update',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    })
    try {
      await test(context, profile, allow)
    } finally {
      await context.close()
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
