// Features that outlive their tab and the last window: Matrix, focus timer.
// Start serve.mjs first. Tabs and windows are closed the way the UI does it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { clickTrayIcon, mostTrayIcons, ownBrowser, trayIcons, useOwnDesktop } from './desktop.mjs'
import { homeserver, login, password } from './seed.mjs'

useOwnDesktop()

const { chromium } = createRequire(path.resolve('.matrix-test/package.json'))('playwright-core')
const executablePath = ownBrowser(path.resolve(process.env.MDR_MATRIX_TEST_BROWSER || 'chromium/src/out/Release/chrome.exe'))
const temp = mkdtempSync(path.join(os.tmpdir(), 'mdr-background-'))
function makeExtension(name, permissions) {
  const dir = path.join(temp, name)
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'worker.js'), '')
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name, version: '1', permissions, background: { service_worker: 'worker.js' } }),
  )
  return dir
}
const plainExtension = makeExtension('tabs', ['tabs'])
const quote = JSON.stringify
setTimeout(() => {
  console.error('Timed out')
  process.exit(1)
}, 70_000).unref()
const zoe = await login('zoe')

async function start(name, extension = plainExtension) {
  const ctx = await chromium.launchPersistentContext(path.join(temp, name), {
    executablePath,
    // Headless Chromium never exits by itself and has no tray icon.
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--no-first-run',
      '--mute-audio',
      '--disable-sync',
      '--disable-component-update',
      '--load-extension=' + extension,
      '--disable-extensions-except=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const state = { exited: false }
  ctx.on('close', () => (state.exited = true))
  if (!ctx.serviceWorkers().length) await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  // The browser stops an idle worker at any time. Ask the current one.
  const extensionCall = async (fn, arg) => {
    for (let n = 0; ; n++) {
      try {
        return await ctx.serviceWorkers().at(-1).evaluate(fn, arg)
      } catch (error) {
        if (n > 4 || state.exited) throw error
        await wait(300)
      }
    }
  }
  const cdp = await ctx.browser().newBrowserCDPSession()
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const { id: pid } = processInfo.find((p) => p.type === 'browser')
  const eventually = async (what, check, seconds = 12) => {
    if (process.env.TRACE) console.log(name, '·', what)
    for (let n = 0; n < seconds * 10; n++) {
      if (await check()) return
      await wait(100)
    }
    throw Error('Timed out: ' + what)
  }
  // Reaches a page whether or not it has a tab.
  const target = async (host) =>
    (await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.url.startsWith('mdr://' + host))
  const evaluate = async (host, expression, index = 0) => {
    const info = (await target(host))[index]
    if (!info) return
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: info.targetId, flatten: false })
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No answer from ' + host)), 5000)
        const receive = (event) => {
          if (event.sessionId !== sessionId) return
          clearTimeout(timer)
          cdp.off('Target.receivedMessageFromTarget', receive)
          resolve(JSON.parse(event.message).result?.result?.value)
        }
        cdp.on('Target.receivedMessageFromTarget', receive)
        const params = { expression, returnByValue: true, awaitPromise: true, userGesture: true }
        cdp
          .send('Target.sendMessageToTarget', { sessionId, message: quote({ id: 1, method: 'Runtime.evaluate', params }) })
          .catch(reject)
      })
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {})
    }
  }
  const openInOtherProfile = async (url) => {
    const { targetInfos } = await cdp.send('Target.getTargets')
    const [first] = await target('focus')
    const other = targetInfos.find((t) => t.type === 'page' && t.browserContextId !== first.browserContextId)
    return other && cdp.send('Target.createTarget', { url, browserContextId: other.browserContextId })
  }
  const tab = (host) => ctx.pages().find((p) => p.url().startsWith('mdr://' + host))
  // Playwright also lists pages without a tab. The tab strip knows better.
  const hasTab = async (host) =>
    (await extensionCall(async () => (await chrome.tabs.query({})).map((t) => t.url || t.pendingUrl))).some((url) =>
      url.startsWith('mdr://' + host),
    )
  const home = async () => {
    let page = tab('home')
    if (!page || page.isClosed()) {
      const opened = ctx.waitForEvent('page')
      await extensionCall(() => chrome.windows.create({ url: 'mdr://home/', state: 'minimized' }))
      page = await opened
      await page.waitForURL('mdr://home/')
    }
    return page
  }
  const rpc = async (method, params) => {
    const page = await home()
    await page.evaluate(([m, p]) => chrome.send('mdr.rpc', ['t' + Math.random(), m, p]), [method, params])
  }
  const open = async (host) => {
    await rpc('browser.openUrl', { url: 'mdr://' + host + '/' })
    await eventually(host + ' in a tab', async () => (await hasTab(host)) && tab(host))
    return tab(host)
  }
  const closeTab = async (host) => {
    await extensionCall(
      // The call only settles once the page is destroyed, which may be never.
      async (h) => void chrome.tabs.remove((await chrome.tabs.query({})).find((t) => t.url.startsWith('mdr://' + h)).id),
      host,
    )
    await eventually(host + ' tab closed', async () => !(await hasTab(host)))
  }
  const closeWindows = async (staysOpen) => {
    await extensionCall(async () => {
      for (const w of await chrome.windows.getAll()) chrome.windows.remove(w.id).catch(() => {})
    }).catch(() => {})
    if (!staysOpen) return eventually('process exit', () => state.exited)
    await eventually('all windows closed', async () => !(await extensionCall(async () => (await chrome.windows.getAll()).length)))
    await wait(2500)
    assert.equal(state.exited, false)
  }
  // The browser never shows a second icon, not even for a moment.
  const icon = () => {
    assert.ok(mostTrayIcons(pid) <= 1, 'More than one tray icon')
    return trayIcons(pid)[0]
  }
  const tip = (what) => eventually('tray: ' + what, () => icon()?.tip.includes(what))
  return { ctx, state, icon, tip, eventually, target, evaluate, openInOtherProfile, hasTab, home, tab, rpc, open, closeTab, closeWindows }
}

const online = '!!document.querySelector(".online") && document.querySelectorAll(".room").length > 5'
async function signIn(b) {
  await (await b.home()).goto('mdr://home/')
  const page = await b.open('matrix')
  await page.click('[data-act=login-way]')
  await page.fill('[name=server]', homeserver)
  await page.fill('[name=user]', 'lin')
  await page.fill('[name=password]', password)
  await page.click('#sign-in [type=submit]')
  await b.eventually('online', () => b.evaluate('matrix', online))
  return page
}
async function post(body) {
  const { joined_rooms: rooms } = await zoe('GET', 'joined_rooms')
  for (const id of rooms) {
    const { name } = await zoe('GET', 'rooms/' + encodeURIComponent(id) + '/state/m.room.name').catch(() => ({}))
    if (name === '周日放映室')
      return zoe('PUT', 'rooms/' + encodeURIComponent(id) + '/send/m.room.message/' + Date.now(), { msgtype: 'm.text', body })
  }
  throw Error('Missing room')
}
const received = (b, body) =>
  b.eventually('message ' + body, () => b.evaluate('matrix', 'document.querySelector(".rooms")?.innerText.includes(' + quote(body) + ')'))

async function keepsRunning() {
  const b = await start('a')
  try {
    let page = await signIn(b)
    await page.evaluate(() => (window.marker = 'same page'))
    await page.locator('.room', { hasText: '白昼设计室' }).click()
    await page.fill('textarea', '还没写完的草稿')
    await b.closeTab('matrix')
    await post('标签页关闭后')
    await received(b, '标签页关闭后')
    page = await b.open('matrix')
    assert.equal(await page.evaluate(() => window.marker), 'same page')
    assert.equal(await page.inputValue('textarea'), '还没写完的草稿')
    assert.equal((await b.target('matrix')).length, 1)
    console.log('PASS · Matrix runs on without its tab and returns with the draft')

    await b.closeWindows(true)
    await post('窗口全部关闭后')
    await received(b, '窗口全部关闭后')
    await b.tip('条未读')
    clickTrayIcon(b.icon())
    await b.eventually('matrix in a tab', () => b.hasTab('matrix'))
    page = b.tab('matrix')
    assert.equal(await page.evaluate(() => window.marker), 'same page')
    console.log('PASS · Matrix runs on after the last window closed, the tray shows unread messages and brings it back')

    // The tab itself moves on. Matrix restarts from its stored session.
    await page.evaluate(() => (document.querySelector('textarea').value = ''))
    page.on('dialog', (d) => d.accept())
    await page.goto('mdr://roadmap/')
    await b.eventually('restarted', () => b.evaluate('matrix', online), 20)
    assert.equal(await b.hasTab('matrix'), false)
    console.log('PASS · Matrix goes on when its tab opens another page')

    // The shared switch ends everything that has no tab.
    await b.rpc('proxy.core.updateSettings', { keepAlive: false })
    await b.eventually('stopped by the switch', async () => !(await b.target('matrix')).length)
    await b.open('matrix')
    await b.eventually('online', () => b.evaluate('matrix', online), 20)
    await b.closeTab('matrix')
    await b.eventually('closed for good', async () => !(await b.target('matrix')).length)
    await b.closeWindows()
    console.log('PASS · switched off, closing really ends it')
  } finally {
    await b.ctx.close().catch(() => {})
  }
}

async function endsProperly() {
  const b = await start('b')
  try {
    let page = await b.open('focus')
    await page.click('#pomo-toggle')
    await b.tip('专注计时：专注到')
    await b.closeTab('focus')
    await b.closeWindows(true)
    page = await b.open('focus')
    const [min, sec] = (await page.textContent('#pomo-time')).split(':').map(Number)
    assert.ok(min === 24 && sec <= 58, 'Timer stopped at ' + min + ':' + sec)
    assert.equal(await page.textContent('#pomo-toggle'), '暂停')
    await page.click('#pomo-toggle')
    await b.closeTab('focus')
    await b.eventually('paused timer closed', async () => !(await b.target('focus')).length)
    console.log('PASS · focus timer keeps time without a window, a paused one closes')

    page = await signIn(b)
    await b.closeTab('matrix')
    await b.closeWindows(true)
    const quitting = Date.now()
    await b.ctx.close()
    assert.ok(Date.now() - quitting < 8000)
    console.log('PASS · quitting ends background pages')
  } finally {
    await b.ctx.close().catch(() => {})
  }
  const c = await start('b')
  try {
    // Restored from disk after a clean quit, then signed out: nothing to keep.
    const page = await c.open('matrix')
    await c.eventually('online', () => c.evaluate('matrix', online), 20)
    await page.click('.me')
    await page.click('dialog[open] [data-opt=out]')
    await page.click('dialog[open] button[type=submit]')
    await page.waitForSelector('#sign-in')
    await c.closeWindows()
    console.log('PASS · signed out, the browser exits with its last window')
  } finally {
    await c.ctx.close().catch(() => {})
  }
}

// Everything that keeps the browser open shares one icon.
async function sharesOneIcon() {
  const b = await start('c', makeExtension('stays', ['tabs', 'background']))
  try {
    await b.tip('后台扩展：1 个')
    await (await b.open('focus')).click('#pomo-toggle')
    await b.tip('专注计时：专注到')
    assert.ok(b.icon().tip.includes('后台扩展：1 个'))
    const args = ['--user-data-dir=' + path.join(temp, 'c'), '--profile-directory=Second', '--no-first-run']
    spawn(executablePath, args, { stdio: 'ignore' })
    await b.eventually('second profile', () => b.openInOtherProfile('mdr://focus/'))
    await b.eventually('second page', async () => (await b.target('focus')).length === 2)
    for (const index of [0, 1]) {
      const click = `(() => { const b = document.querySelector('#pomo-toggle'); if (b?.textContent === '开始') b.click(); return b?.textContent })()`
      await b.eventually('timer ' + index, async () => (await b.evaluate('focus', click, index)) === '暂停')
    }
    await b.eventually('both timers', () => b.icon()?.tip.split('专注计时').length === 3)
    console.log('PASS · one tray icon for two profiles and a background extension')
  } finally {
    await b.ctx.close().catch(() => {})
  }
}

try {
  const results = await Promise.allSettled(
    [keepsRunning, endsProperly, sharesOneIcon].map((flow) =>
      flow().catch((error) => {
        console.error(flow.name, error)
        throw error
      }),
    ),
  )
  const failed = results.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
} finally {
  if (process.env.TRACE) console.log('cleaning up')
  await zoe('POST', 'logout', {})
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
