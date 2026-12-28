// End-to-end smoke for the packaged mdr://matrix tab. Local test accounts only.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { homeserver, host, login, password } from './seed.mjs'
const accounts = process.argv.includes('--accounts')
if (accounts && process.argv.length !== 3) throw Error('Run --accounts by itself, without other test modes.')
const features = process.argv.includes('--features')
if (features && process.argv.length !== 3) throw Error('Run --features by itself, without other test modes.')
const { chromium } = createRequire(path.resolve('.matrix-test/package.json'))('playwright-core')
const executablePath = path.resolve(process.env.MDR_MATRIX_TEST_BROWSER || 'chromium/src/out/Release/chrome.exe')
const user = mkdtempSync(path.join(os.tmpdir(), 'mdr-chat-isolated-'))
const output = path.resolve('.matrix-test/captures')
mkdirSync(output, { recursive: true })
const portals = process.argv.includes('--portals')
const bridge = process.argv.includes('--bridge')
const basic = process.argv.includes('--basic') || portals || bridge || features
let peer
const quote = JSON.stringify

// The same seeded room appears twice, once per Matrix ID. Switching between
// these two views catches state accidentally keyed only by the Matrix room ID.
async function accountFlow(restart, lastAccount, { evaluate, query, until, click, fill, snap }) {
  const lin = '@lin:' + host
  const zoe = '@zoe:' + host
  const panel = 'dialog.mx-accounts[open]'
  const active = (owner) => query('.me') + '?.title === ' + quote(owner)
  const account = (owner) =>
    `[...document.querySelectorAll("${panel} .ma-account")].find(r => r.querySelector("bdi").textContent === ${quote(owner)})`
  const shared = (owner) =>
    `[...document.querySelectorAll(".room")].find(r => r.dataset.owner === ${quote(owner)} && r.querySelector(".subject b")?.textContent === "白昼设计室")`
  const roster = async (owners) => {
    await click('.me')
    await click('dialog[open] [data-opt=accounts]')
    await until('!!' + query(panel))
    const ids = await evaluate(`[...document.querySelectorAll("${panel} .ma-info bdi")].map(b => b.textContent)`)
    assert.deepEqual(ids.sort(), [...owners].sort())
    assert.equal(await evaluate(query(panel + ' .ma-current bdi') + '.textContent'), await evaluate(query('.me') + '.title'))
  }
  const select = async (owner) => {
    await roster([lin, zoe])
    await evaluate(account(owner) + '.querySelector(".ma-pick").click()')
    await until(active(owner))
  }
  const combined = async (on) => {
    await roster([lin, zoe])
    const toggle = panel + ' .ma-scope'
    assert.equal(await evaluate(query(toggle) + '.getAttribute("aria-checked")'), String(!on))
    await click(toggle)
    await evaluate(query(panel) + '?.close()')
    if (on) {
      await waitForBoth()
    } else {
      await until('!!' + shared(lin) + ' && !' + shared(zoe))
      assert.deepEqual(await owners(), [lin])
    }
  }
  const owners = () =>
    evaluate('[...new Set([...document.querySelectorAll(".room")].map(r => r.dataset.owner))].sort()')
  const waitForBoth = async () => {
    await until('!!' + shared(lin) + ' && !!' + shared(zoe), 25000)
    assert.deepEqual(await owners(), [lin, zoe])
  }
  const openShared = async (owner, draft) => {
    await until('!!' + shared(owner))
    await evaluate(shared(owner) + '.click()')
    await until(active(owner) + ' && document.querySelector(".identity")?.innerText.includes("白昼设计室")')
    await until('!!document.querySelector("textarea") && !!document.querySelector(".event")')
    if (draft !== undefined) assert.equal(await evaluate(query('textarea') + '.value'), draft)
  }
  const logout = async (owner) => {
    await evaluate(account(owner) + '.querySelector(".ma-out").click()')
    await until('!!' + query('dialog[open] button[type=submit]'))
    await click('dialog[open] button[type=submit]')
    await until('!document.querySelector("dialog[open]")', 20000)
  }

  if (lastAccount) {
    await until(active(lin) + ' && !!' + shared(lin))
    assert.deepEqual(await owners(), [lin])
    await roster([lin])
    await logout(lin)
    await until('!!' + query('#sign-in'))
    console.log('Only lin restored after the second restart, final sign-out OK')
    return
  }
  if (restart) {
    await waitForBoth()
    await select(lin)
    await roster([lin, zoe])
    await logout(zoe)
    await until(active(lin) + ' && !!' + shared(lin) + ' && !' + shared(zoe))
    assert.deepEqual(await owners(), [lin])
    await roster([lin])
    await click(panel + ' [data-act=close]')
    await openShared(lin)
    console.log('Restored both accounts, removed inactive zoe and continued reading as lin')
    return
  }
  await until(active(lin))
  await roster([lin])
  await click(panel + ' .ma-add')
  await until('!!' + query('#sign-in'))
  await click('#sign-in [data-act=login-way]')
  await fill('#sign-in [name=server]', homeserver)
  await fill('#sign-in [name=user]', 'zoe')
  await fill('#sign-in [name=password]', password)
  await click('#sign-in button[type=submit]')
  await waitForBoth()
  await roster([lin, zoe])
  assert.equal(await evaluate(query(panel + ' .ma-scope') + '.getAttribute("aria-checked")'), 'true')
  await snap('accounts')
  await click(panel + ' [data-act=close]')
  await openShared(lin, '')
  await snap('merged')
  await click('.event .msg-tools [data-act=actions]')
  await click('dialog[open] [data-opt=forward]')
  await until('!document.querySelector("#share").hidden')
  await openShared(zoe, '')
  assert.equal(await evaluate(query('#share p') + '.textContent'), '')
  console.log('Switching accounts cancelled the pending Matrix forward')
  await click('[data-act=global-search]')
  await fill('dialog.mx-library input', '下午三点')
  const hits = 'dialog.mx-library .ml-results article'
  await until('document.querySelectorAll(' + quote(hits + ' mark') + ').length === 2')
  const fromLin = '[...document.querySelectorAll(' + quote(hits) + ')].find(r => r.innerText.includes(' + quote(lin) + '))'
  await evaluate(fromLin + '.querySelector("[data-do=jump]").click()')
  await until(active(lin) + ' && document.querySelector(".event.highlight")?.innerText.includes("下午三点")')
  assert.equal(await evaluate(query('textarea') + '.value'), '')
  console.log('Cross-account search opened the correct owner in a shared room')
  const first = '林澈的草稿'
  const second = 'Zoë 的草稿'
  await fill('textarea', first)
  await openShared(zoe, '')
  await fill('textarea', second)
  await select(lin)
  await openShared(lin, first)
  await combined(false)
  await combined(true)
  await openShared(zoe, second)
  await openShared(lin, first)
  console.log('Account switching, merged list, per-owner drafts and combined toggle OK')
}

// Exercise the real composer and library. A second, local-only Matrix user
// reads the server timeline so a pending local echo cannot pass this test.
async function featureFlow({ evaluate, query, until, click, fill, room, snap }) {
  const library = 'dialog.mx-library[open]'
  const submit = 'dialog[open] button[type=submit]'
  const text = '周末试印一版，看看封面的效果。'
  const edited = '周五试印一版，看看星空封面的效果。'
  const fileName = '星空封面 • 打样清单.txt'
  const results = library + ' .ml-results'
  const confirm = async () => {
    await click(submit)
    await until('!document.querySelector("dialog[open]")', 20000)
  }
  await room('白昼设计室')
  const roomId = await evaluate(query('.room.selected') + '.dataset.room')
  const observer = await login('qiao')
  const witness = async (predicate, action) => {
    for (let n = 0; n < 24; n++) {
      const { chunk } = await observer('GET', 'rooms/' + encodeURIComponent(roomId) + '/messages?dir=b&limit=30')
      if (chunk.some(predicate)) return
      await wait(250)
    }
    throw Error('Peer did not receive ' + action)
  }
  try {
    await fill('textarea', text)
    await click('[data-act=send]')
    const latest = '.history .event.mine:last-child'
    await until(query(latest + ' .message-text') + '?.textContent === ' + quote(text) +
      ' && ' + query(latest) + '.dataset.id.startsWith("$") && !!' + query(latest + ' [data-act=actions]'))
    const eventId = await evaluate(query(latest) + '.dataset.id')
    const item = `[...document.querySelectorAll(".history .event")].find(el => el.dataset.id === ${quote(eventId)})`
    await witness(e => e.event_id === eventId && e.content?.body === text, 'message')
    const action = async (opt) => {
      await evaluate(item + '.querySelector("[data-act=actions]").click()')
      await click('dialog[open] [data-opt=' + opt + ']')
    }
    await action('edit')
    assert.equal(await evaluate(query('dialog[open] .edit-body') + '.value'), text)
    await fill('dialog[open] .edit-body', edited)
    await snap('features-edit')
    await confirm()
    await until(item + '?.innerText.includes("已编辑") && ' + item + '.innerText.includes(' + quote(edited) + ')')
    await witness(e => e.content?.['m.relates_to']?.event_id === eventId &&
      e.content['m.relates_to'].rel_type === 'm.replace' && e.content['m.new_content']?.body === edited, 'edit')
    await action('save')
    await click('.mdr-topbar [data-act=saved]')
    await until(query(results) + '?.innerText.includes(' + quote(edited) + ')')
    assert.equal(await evaluate(query(results + ' [data-do=save]') + '.getAttribute("aria-pressed")'), 'true')
    const refs = await evaluate('localStorage.getItem(' + quote('matrix.saved.@lin:' + host) + ')')
    assert.deepEqual(JSON.parse(refs), [[roomId, eventId]], 'Bookmarks must persist only references')
    await snap('features-saved')
    await click(library + ' [data-action=close]')
    await room('深空读书会')
    await click('[data-act=global-search]')
    await fill(library + ' input', '看')
    await until('document.querySelectorAll("dialog[open] .ml-results article").length >= 4')
    await snap('features-search-all')
    await fill(library + ' input', '星空封面')
    await until(query(results + ' mark') + '?.textContent === "星空封面"')
    await snap('features-search')
    await click(results + ' [data-do=jump]')
    await until(item + '?.classList.contains("highlight")')
    assert.ok(await evaluate(query('.identity') + '.innerText.includes("白昼设计室")'))
    console.log('Text, remote edit, bookmark and jump from a different conversation OK')

    // Supply an in-memory fixture to the real file input. The user-facing
    // confirmation, SDK upload, message and homeserver are not mocked.
    await evaluate(`(() => {
      const data = new DataTransfer()
      data.items.add(new File(["星空封面打样清单\\n封面纸张与色彩校对"], ${quote(fileName)}, {type:"text/plain"}))
      const picker = document.querySelector("#files")
      picker.files = data.files
      picker.dispatchEvent(new Event("change", {bubbles:true}))
    })()`)
    assert.ok(await evaluate(query('dialog[open]') + '.innerText.includes(' + quote(fileName) + ')'))
    await confirm()
    await until(query(latest + ' .file-item b') + '?.textContent === ' + quote(fileName))
    await until(query(latest) + '.dataset.id.startsWith("$")')
    const fileId = await evaluate(query(latest) + '.dataset.id')
    await witness(e => e.event_id === fileId && e.content?.body === fileName &&
      e.content.msgtype === 'm.file' && e.content.url?.startsWith('mxc://' + host + '/'), 'file upload')
    await click('[data-act=room-files]')
    await click(library + ' [data-tab="文档"]')
    await fill(library + ' input', 'filename:清单')
    await until(query(results) + '?.innerText.includes(' + quote(fileName) + ')')
    await snap('features-files')
    await click(results + ' [data-do=jump]')
    await until(query('.event.highlight .file-item b') + '?.textContent === ' + quote(fileName))
    await action('redact')
    await confirm()
    await until(item + '?.innerText.includes("消息已撤回")')
    await witness(e => e.type === 'm.room.redaction' && (e.redacts ?? e.content?.redacts) === eventId, 'redaction')
    await snap('features-redacted')
    await click('.mdr-topbar [data-act=saved]')
    await until('!!' + query(results + ' article, ' + results + ' .ml-empty'))
    assert.equal(await evaluate(query(results) + '.innerText.includes(' + quote(edited) + ')'), false)
    console.log('File upload, file library, jump, peer redaction and saved-message privacy OK')
  } finally {
    await observer('POST', 'logout', {})
  }
}

async function test(restart, lastAccount = false) {
  const ctx = await chromium.launchPersistentContext(user, {
    executablePath,
    headless: true,
    args: [
      '--no-first-run',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--disable-default-apps',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
  })
  let evaluate, snap
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    const b = await ctx.browser().newBrowserCDPSession()
    await page.goto('mdr://home/', { waitUntil: 'domcontentloaded' })
    const rpc = (method, args) =>
      page.evaluate(
        ([method, args]) =>
          new Promise((resolve, reject) => {
            const id = 'test' + crypto.randomUUID()
            const previous = window.cr?.webUIResponse
            window.cr ??= {}
            window.cr.webUIResponse = (i, ok, res) => {
              if (id === i) {
                window.cr.webUIResponse = previous
                ok ? resolve(res) : reject(Error('MDR RPC failed'))
              } else previous?.(i, ok, res)
            }
            window.chrome.send('mdr.rpc', [id, method, args])
            setTimeout(() => reject(Error('RPC timeout')), 5000)
          }),
        [method, args],
      )
    const targets = async () =>
      (await b.send('Target.getTargets')).targetInfos.filter((t) => t.url.startsWith('mdr://matrix'))
    const launch = () => rpc('browser.openUrl', { url: 'mdr://matrix/' })
    await launch()
    await wait(700)
    const list = await targets()
    assert.equal(list.length, 1)
    const targetId = list[0].targetId
    const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: false })
    let serial = 0
    const command = async (method, params = {}) => {
      const number = ++serial
      const resolved = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Timeout ' + method)), 8000)
        const cb = ({ sessionId: session, message }) => {
          const reply = JSON.parse(message)
          if (session === sessionId && reply.id === number) {
            b.off('Target.receivedMessageFromTarget', cb)
            clearTimeout(timer)
            if (reply.error) reject(Error(reply.error.message))
            else resolve(reply.result)
          }
        }
        b.on('Target.receivedMessageFromTarget', cb)
      })
      await b.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id: number, method, params }),
      })
      return resolved
    }
    b.on('Target.receivedMessageFromTarget', ({ message }) => {
      const m = JSON.parse(message)
      if (m.method === 'Runtime.exceptionThrown')
        console.warn('Exception', m.params.exceptionDetails.exception?.description?.slice(0, 320))
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error')
        console.warn(
          'Page',
          m.params.entry.text.slice(0, 240),
          m.params.entry.url ? new URL(m.params.entry.url).pathname : '',
        )
    })
    await command('Runtime.enable')
    await command('Log.enable')
    evaluate = async (expression) => {
      const r = await command('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
      return r.result.value
    }
    const size = async (width, height) => {
      await command('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 })
      await wait(140)
    }
    snap = async (name) => {
      await wait(300)
      const { data } = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      writeFileSync(path.join(output, name + '.png'), Buffer.from(data, 'base64'))
    }
    const until = async (expr, timeout = 12000) => {
      const start = Date.now()
      while (!(await evaluate(expr))) {
        if (Date.now() - start > timeout) throw Error('Timeout waiting for ' + expr)
        await wait(130)
      }
    }
    const query = (s) => 'document.querySelector(' + quote(s) + ')'
    const click = (s) => evaluate(query(s) + '.click()')
    const fill = (s, value) =>
      evaluate(
        `(()=>{const x=${query(s)};x.value=${quote(value)};x.dispatchEvent(new Event("input",{bubbles:true}))})()`,
      )
    const room = async (name) => {
      const find = `[...document.querySelectorAll(".room")].find(x=>x.innerText.includes(${quote(name)}))`
      await until('!!' + find)
      await evaluate(find + '.click()')
      await until(query('.identity') + '.innerText.includes(' + quote(name) + ')')
    }
    const draft = 'https://example.org/test-share'
    await size(1120, 760)
    if (!restart) {
      await until('!!' + query('#sign-in'))
      if (!accounts && !features) {
        await click('[data-act=networks]')
        if (!portals && !bridge) await snap('networks')
        await evaluate('document.querySelector("dialog").close()')
      }
      if (!accounts && !features && !portals && !bridge) {
        await snap('login')
        await click('[data-act=local]')
        assert.equal(await evaluate('document.querySelector("[name=server]").value'), 'http://127.0.0.1:18080')
        assert.equal(await evaluate('document.querySelector("[name=user]").value'), 'mdr')
        await click('[data-act=local]')
      }
      await click('[data-act=login-way]')
      await fill('[name=server]', homeserver)
      await fill('[name=user]', portals ? 'portaltest' : 'lin')
      await fill('[name=password]', password)
      await click('button[type=submit]')
    }
    await until('!!' + query('.online'), 16000)
    console.log(
      restart ? 'Restored native session' : 'Signed in',
      await evaluate('document.querySelectorAll(".room").length'),
      'rooms',
    )
    if (features) {
      await featureFlow({ evaluate, query, until, click, fill, room, snap })
      return
    }
    if (accounts) {
      await accountFlow(restart, lastAccount, { evaluate, query, until, click, fill, snap })
      return
    }
    if (restart) {
      await room('棱镜')
      await until('document.querySelector(".history").innerText.includes("能正常解密")')
      console.log('Previous ciphertext decrypted after restart')
      await room('白昼设计室')
      await snap('chat')
      await click('.me')
      await click('[data-opt=out]')
      await click('dialog[open] button[type=submit]')
      await until('!!document.querySelector("#sign-in")')
      console.log('Signed out')
      return
    }
    if (portals) {
      await until('document.querySelectorAll(".room").length===10')
      await room('Telegram')
      await snap('portals')
      await click('.net-pick')
      await click('dialog[open] [data-net=whatsapp]')
      assert.equal(await evaluate('document.querySelectorAll(".room").length'), 1)
      assert.match(await evaluate('document.querySelector(".rooms").innerText'), /WhatsApp/)
      await click('.mdr-topbar [data-act=networks]')
      await snap('all-networks')
      return
    }
    if (bridge) {
      await click('.mdr-topbar [data-act=networks]')
      await click('dialog[open] button[data-network=whatsapp]')
      await click('.mn-probe')
      await until('!!document.querySelector(".mn-ready")')
      await click('.mn-proceed .mn-action')
      await until('document.querySelector(".history").innerText.toLowerCase().includes("help")')
      await wait(3500)
      await snap('whatsapp-bot')
      console.log('Real WhatsApp management room opened')
      return
    }
    await room('白昼设计室')
    await snap('chat')
    const n = await evaluate('document.querySelectorAll(".event").length')
    const last = await evaluate('document.querySelector(".event:last-child .message-text").textContent')
    await evaluate(
      'document.querySelector(".event:last-child .message-text").dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, cancelable:true }))',
    )
    await click('dialog[open] [data-opt=forward]')
    await room('深空读书会')
    assert.equal(await evaluate('document.querySelector("textarea").value'), last)
    assert.equal(
      await evaluate('document.querySelector(".history").innerText.includes(' + quote(last) + ')'),
      false,
    )
    await fill('textarea', '')
    await room('白昼设计室')
    console.log('Forward to draft without sending OK')
    await click('.event:last-child [data-act=reply]')
    await fill('textarea', '这张插画看起来很好。')
    await snap('reply')
    await room('深空读书会')
    assert.equal(await evaluate('document.querySelector("textarea").value'), '')
    await room('白昼设计室')
    assert.equal(await evaluate('document.querySelector("textarea").value'), '这张插画看起来很好。')
    await click('[data-act=cancel-reply]')
    await fill('textarea', '')
    await rpc('browser.shareToMatrix', { text: draft })
    await until('!document.querySelector("#share").hidden')
    await room('白昼设计室')
    assert.equal(await evaluate('document.querySelector("textarea").value'), draft)
    assert.equal(await evaluate('document.querySelectorAll(".event").length'), n)
    // Opening it again from another tab activates the existing one.
    // Focus emulation hides the real state from the pages. Ask the tab strip.
    const activeTab = async () => (await rpc('browser.tabs', {})).find((t) => t.active)?.url
    await page.bringToFront()
    assert.equal(await activeTab(), 'mdr://home/')
    await launch()
    assert.equal(await activeTab(), 'mdr://matrix/')
    assert.deepEqual(
      (await targets()).map((t) => t.targetId),
      [targetId],
    )
    assert.equal(await evaluate('document.querySelector("textarea").value'), draft)
    console.log('Reply, drafts, explicit sharing and single tab OK')
    // The page has no theme of its own. Change the browser's.
    await rpc('settings.setTheme', { theme: { mode: 'dark' } })
    await until('document.documentElement.dataset.theme === "dark"')
    await size(390, 780)
    await wait(3500)
    assert.ok(await evaluate('document.querySelector("#composer textarea").scrollHeight <= document.querySelector("#composer textarea").clientHeight + 1'),
      'Narrow composer must grow when the same draft wraps after a resize')
    await snap('compact')
    await size(1120, 760)
    await snap('dark')
    await rpc('settings.setTheme', { theme: { mode: 'paper', seedColor: '#2e7d32' } })
    await until('document.documentElement.dataset.theme === "paper"')
    const primary = 'getComputedStyle(document.documentElement).getPropertyValue("--md-sys-color-primary")'
    assert.equal(await evaluate(primary), await page.evaluate(primary))
    await rpc('settings.setTheme', { theme: { mode: 'light', seedColor: null } })
    await until('document.documentElement.dataset.theme === "light"')
    console.log('Theme and accent follow the browser')
    if (basic) return
    await room('棱镜')
    await new Promise((resolve, reject) => {
      peer = spawn(process.execPath, ['scripts/matrix-test/encrypted.mjs', '--peer'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      })
      const timer = setTimeout(() => reject(Error('local peer timed out')), 22000)
      peer.stdout.on('data', (chunk) => {
        if (/ready/i.test(chunk)) {
          clearTimeout(timer)
          resolve()
        }
      })
      peer.on('exit', () => {
        clearTimeout(timer)
        reject(Error('peer exited before ready'))
      })
    })
    await wait(1600)
    const body = 'MDR 本机加密验收 ' + Date.now()
    await fill('textarea', body)
    await click('[data-act=send]')
    await until('document.querySelector(".history").innerText.includes("能正常解密")', 22000)
    await until('document.querySelector(".event:last-child").innerText.includes("能正常解密")', 22000)
    assert.ok(await evaluate('document.querySelector(".history").innerText.includes(' + quote(body) + ')'))
    console.log('Packaged client sent and received encrypted messages')
    await snap('encrypted')
    await wait(500)
  } catch (err) {
    console.error(await evaluate?.('document.body.innerText.slice(0,480)').catch(() => null))
    await snap?.(features ? 'features-issue' : 'issue').catch(() => {})
    throw err
  } finally {
    await ctx.close()
  }
}
try {
  await test(false)
  if (!basic) {
    const prefs = readFileSync(path.join(user, 'Default', 'Preferences'), 'utf8')
    const sealed = JSON.parse(prefs).mdr.matrix.session
    assert.ok(sealed.length > 100 && !sealed.includes('accessToken') && !sealed.includes(password))
    await test(true)
    if (accounts) await test(true, true)
    assert.ok(!JSON.parse(readFileSync(path.join(user, 'Default', 'Preferences'), 'utf8')).mdr?.matrix?.session)
  }
} finally {
  if (peer?.exitCode === null) peer.kill()
  rmSync(user, { recursive: true, force: true, maxRetries: 4 })
}
