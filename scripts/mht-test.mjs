// Saved web pages (.mht, .mhtml) open as pages from every place in the browser.
// Windows, Node 22.18+, packaged MDR Release build: node scripts/mht-test.mjs
//
// Speaks to the browser directly. Playwright replaces the download handling, and
// loses track of tabs whose first navigation is redirected to a file.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { useOwnDesktop } from './matrix-test/desktop.mjs'

useOwnDesktop(75)

const root = fileURLToPath(new URL('../', import.meta.url))
const executablePath = process.env.MDR_TEST_BROWSER || path.join(root, 'chromium/src/out/Release/chrome.exe')
const temp = mkdtempSync(path.join(os.tmpdir(), 'mdr-mht-'))
const profile = path.join(temp, 'profile')
const downloads = path.join(temp, 'downloads')
const folder = path.join(temp, '网页 存档')
for (const dir of [path.join(profile, 'Default'), downloads, folder]) mkdirSync(dir, { recursive: true })
writeFileSync(
  path.join(profile, 'Default/Preferences'),
  JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
)

// As saved by Internet Explorer: GB2312 text and an embedded picture.
const archive = `From: "Saved by Internet Explorer 11"
Subject: IE page
MIME-Version: 1.0
Content-Type: multipart/related; type="text/html"; boundary="----=_B"

------=_B
Content-Type: text/html; charset="gb2312"
Content-Transfer-Encoding: quoted-printable
Content-Location: http://example.org/a.htm

<html><body><h1>=D6=D0=CE=C4</h1><img src=3D"b.png"></body></html>
------=_B
Content-Type: image/png
Content-Transfer-Encoding: base64
Content-Location: http://example.org/b.png

iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC
------=_B--
`.replaceAll('\n', '\r\n')
const file = path.join(folder, '第一页.mht')
for (const name of ['第一页.mht', 'UPPER.MHT', 'long.mhtml']) writeFileSync(path.join(folder, name), archive)

const server = http.createServer((request, response) => {
  const type = decodeURIComponent(request.url.split('/')[1])
  response.writeHead(200, { 'Content-Type': type })
  response.end(request.url.includes('.eml') ? 'From: a@example.org\r\nSubject: Hello mail\r\n\r\nBody' : archive)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const link = (name, type) => `http://127.0.0.1:${server.address().port}/${encodeURIComponent(type)}/${name}`

const run = (...args) => spawn(executablePath, ['--user-data-dir=' + profile, '--no-first-run', ...args], { stdio: 'ignore' })
const eventually = async (what, check, state = () => '') => {
  for (let n = 0; n < 100; n++) {
    const result = await check()
    if (result) return result
    await wait(100)
  }
  throw Error(`Timed out: ${what}. ${await state()}`)
}

const browser = run('--remote-debugging-port=0')
const exited = new Promise((done) => browser.once('exit', done))
const portFile = path.join(profile, 'DevToolsActivePort')
const [port, address] = await eventually('start', () => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n'))
const socket = new WebSocket(`ws://127.0.0.1:${port}${address}`)
await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
const waiting = new Map()
let sequence = 0
socket.onmessage = ({ data }) => {
  const { id, result, error } = JSON.parse(data)
  waiting.get(id)?.(error ? { error: error.message } : result)
  waiting.delete(id)
}
const send = (method, params = {}, sessionId) =>
  new Promise((done) => {
    waiting.set(++sequence, done)
    socket.send(JSON.stringify({ id: sequence, method, params, sessionId }))
  })

const tabs = async () => (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page')
const attach = async (id) => (await send('Target.attachToTarget', { targetId: id, flatten: true })).sessionId
const evaluate = async (id, expression) => {
  const session = await attach(id)
  if (!session) return
  const answer = await Promise.race([send('Runtime.evaluate', { expression, returnByValue: true }, session), wait(2000)])
  void send('Target.detachFromTarget', { sessionId: session })
  return answer?.result?.value
}
const state = async () => `Tabs: ${(await tabs()).map((t) => decodeURIComponent(t.url)).join(' ')}. Downloads: ${readdirSync(downloads)}`
const until = (what, check) => eventually(what, check, state)
const loaded = (id) => until('page', () => evaluate(id, 'document.readyState === "complete" && location.href !== "about:blank"'))
const openTab = async (url) => {
  const { targetId } = await send('Target.createTarget', { url })
  if (url !== 'about:blank') await loaded(targetId)
  return targetId
}

/** The tab that shows the archive at `target` as a page, with its text and picture. */
const showing = async (target) => {
  const url = pathToFileURL(target).href.toLowerCase()
  for (const tab of await tabs()) {
    if (tab.url.toLowerCase() !== url) continue
    if (await evaluate(tab.targetId, `document.querySelector('h1')?.textContent === '中文' && document.images[0].naturalWidth === 10`)) return tab.targetId
  }
}
const expectPage = async (what, target) => {
  const id = await until(what, () => showing(target))
  await send('Target.closeTarget', { targetId: id })
  await until('closed', async () => !(await tabs()).some((t) => t.targetId === id))
  return id
}

try {
  await openTab('about:blank') // Stays, so that the browser does.
  for (const name of ['第一页.mht', 'UPPER.MHT', 'long.mhtml']) {
    await openTab(pathToFileURL(path.join(folder, name)).href)
    await expectPage(name, path.join(folder, name))
  }
  run(file)
  await expectPage('command line', file)
  console.log('PASS · address bar and double click')

  // The reader's own file button ends in this address, like the home page and side panel.
  let tab = await openTab('mdr://reader/')
  await evaluate(tab, `location.assign('mdr://reader/?path=' + encodeURIComponent(${JSON.stringify(file)}))`)
  assert.equal(await expectPage('reader', file), tab, 'Opened in the same tab')
  for (const start of ['mdr://reader/', 'mdr://home/']) {
    tab = await openTab(start)
    await wait(1000)
    const session = await attach(tab)
    const data = { items: [], files: [file], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x: 400, y: 400, data }, session)
    await expectPage('dropped on ' + start, file)
  }
  console.log('PASS · chosen in the reader, dropped on the reader and the home page')

  const types = ['multipart/related', 'message/rfc822', 'application/octet-stream', 'text/plain']
  for (const [n, type] of types.entries()) {
    // Typed, because Chromium distrusts .mht from links on a site that is new
    // to the user. In a new tab, because it asks before a page downloads twice.
    tab = await openTab('about:blank')
    await send('Page.navigate', { url: link(`saved${n}.mht`, type), transitionType: 'address_bar' }, await attach(tab))
    await until('download ' + type, () => existsSync(path.join(downloads, `saved${n}.mht`)))
    assert.ok(!(await tabs()).some((t) => t.targetId === tab && t.url.startsWith('mdr://reader')), type)
  }
  await send('Target.createTarget', { url: 'mdr://reader/?remote=' + encodeURIComponent(link('remote.mht', 'text/plain')) })
  const list = await openTab('chrome://downloads/')
  const find = (name) => `[...document.querySelector('downloads-manager').shadowRoot.querySelectorAll('downloads-item')].map((item) => item.shadowRoot.querySelector('#fileLink')).find((link) => link.textContent.includes('${name}'))`
  await until('download through the reader', () => evaluate(list, `!!${find('remote.mht')}`))
  console.log('PASS · links download, whatever type the server names')

  await send('Target.activateTarget', { targetId: list })
  const session = await attach(list)
  const saved = path.join(downloads, 'saved1.mht')
  // The list moves while downloads settle, and a click can then miss. Click
  // until a tab opens for the file.
  let clicked = 0
  const opened = await until('opened download', async () => {
    const tab = await showing(saved)
    const loading = (await tabs()).some((t) => t.url.toLowerCase() === pathToFileURL(saved).href.toLowerCase())
    if (tab || loading || Date.now() - clicked < 2000) return tab
    clicked = Date.now()
    const spot = JSON.parse(await evaluate(list, `(() => { const link = ${find('saved1.mht')}; link.scrollIntoView(); const box = link.getBoundingClientRect(); return JSON.stringify({ x: box.x + 10, y: box.y + 6 }) })()`))
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 }, session)
  })
  await send('Target.closeTarget', { targetId: opened })
  await until('closed', async () => !(await tabs()).some((t) => t.targetId === opened))
  console.log('PASS · a finished download opens in the browser')

  await send('Target.createTarget', { url: link('letter.eml', 'message/rfc822') })
  await until('mail', async () => {
    const reader = (await tabs()).find((t) => t.url.startsWith('mdr://reader/?remote'))
    return reader && evaluate(reader.targetId, `document.body.innerText.includes('Hello mail')`)
  })
  console.log('PASS · mail still opens in the reader')
} finally {
  await Promise.race([send('Browser.close'), wait(3000)])
  // Its files stay locked until the last process is gone.
  await Promise.race([exited, wait(10_000)])
  server.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
}
process.exit()
