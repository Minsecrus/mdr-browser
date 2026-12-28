// Run using the temporary Playwright install described in README.md.
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
const { chromium } = createRequire(path.resolve('.matrix-test/package.json'))('playwright-core')
const require = createRequire(path.resolve('mdr-ui/package.json'))
const yarn = require('yazl')
const source = path.resolve('chromium/src/out/Release')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdr-native-'))
const user = path.join(dir, 'tmp-profile')
const httpServer = http.createServer((_, res) => {
  res.writeHead(200, { 'access-control-allow-origin': '*' })
  res.end('localhost-ok')
})
try {
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = httpServer.address().port
  for (const f of fs.readdirSync(source))
    if (
      /^(chrome\.exe|v8_context_snapshot\.bin|snapshot_blob\.bin|.*\.manifest|.*\.dll|.*\.pak|.*\.dat|vk_swiftshader_icd\.json)$/.test(
        f,
      )
    )
      fs.copyFileSync(path.join(source, f), path.join(dir, f))
  fs.mkdirSync(path.join(dir, 'locales'))
  for (const f of fs.readdirSync(path.join(source, 'locales')).filter((f) => /^(en-US|zh-CN).*\.pak$/.test(f)))
    fs.copyFileSync(path.join(source, 'locales', f), path.join(dir, 'locales', f))
  const zip = new yarn.ZipFile()
  zip.addBuffer(Buffer.from('<!doctype html><title>home</title><body>test fixture</body>'), 'home.html')
  zip.addBuffer(
    Buffer.from('<!doctype html><title>starting</title><body><script src="/static/fixture.js"></script></body>'),
    'matrix.html',
  )
  zip.addBuffer(
    Buffer.from(`
  const callbacks=new Map();
  window.cr={webUIResponse:(id,ok,data)=>callbacks.get(id)?.(ok,data)};
  const call=(method,arg='')=>new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    callbacks.set(id,(ok,data)=>ok?resolve(data):reject(data));
    chrome.send('mdr.matrix',[id,method,arg]);
  });
  (async()=>{
    document.title='checking';
    await call('save','mdr-demo-credential');
    if(await call('load')!=='mdr-demo-credential') throw new Error('load mismatch');
    await call('clear');
    if(await call('load')!==null) throw new Error('clear mismatch');
    const look=Object.keys(JSON.parse(await call('appearance'))).sort().join();
    if(look!=='chromeColors,fonts,theme') throw new Error('appearance '+look);
    if(await call('open','http://127.0.0.1:${port}/').then(()=>true,()=>false)) throw new Error('open is not restricted');
    document.title='storage';
    await indexedDB.databases();
    await call('unread','23');
    await call('notify','23');
    await call('unread','0');
    document.title='network';
    if((await (await fetch('http://127.0.0.1:${port}/matrix-private')).text())!=='localhost-ok') throw new Error('fetch mismatch');
    window.startupDraft=await call('draft');
    if(startupDraft!=='startup'&&startupDraft!=='') throw new Error('startup draft');
    window.addEventListener('mdr-matrix-draft',async()=>{
      const draft=await call('draft');
      const label=draft==='sample text'?'draft-ok':
        draft==='Fixture Page\\nhttp://127.0.0.1:${port}/outside'?'page-draft':'mismatch';
      document.title=await call('draft')===''?label:'draft-not-consumed';
    });
    document.title='ready';
  })().catch(e=>document.title='error: '+String(e).slice(0,120));
  `),
    'static/fixture.js',
  )
  await new Promise((res, rej) => {
    zip.outputStream
      .pipe(fs.createWriteStream(path.join(dir, 'mdr_assets.zip')))
      .on('close', res)
      .on('error', rej)
    zip.end()
  })
  const ctx = await chromium.launchPersistentContext(user, {
    executablePath: path.join(dir, 'chrome.exe'),
    headless: true,
    args: [
      '--no-first-run',
      '--disable-sync',
      '--disable-component-update',
      '--disable-default-apps',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
    timeout: 12000,
  })
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    const cdp = await ctx.newCDPSession(page)
    const targets = async () =>
      (await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.url.startsWith('mdr://matrix'))
    const awaitTitle = async (title) => {
      let group = []
      for (let n = 0; n < 60; n++) {
        group = await targets()
        if (group.length === 1 && group[0].title === title) return group[0].targetId
        await page.waitForTimeout(100)
      }
      throw new Error('Expected ' + title + ' got: ' + JSON.stringify(group))
    }
    const rpc = (p, method, args) =>
      p.evaluate(
        ([method, args]) =>
          new Promise((resolve) => {
            const id = 'smoke' + Math.random()
            window.cr = {
              webUIResponse: (i, ok, res) => {
                if (id === i) resolve([ok, res])
              },
            }
            window.chrome.send('mdr.rpc', [id, method, args])
            setTimeout(() => resolve('timeout'), 2000)
          }),
        [method, args],
      )
    await page.goto('mdr://home/')
    assert.deepEqual(await rpc(page, 'net.xray.setRecording', { enabled: true }), [
      true,
      { enabled: true, active: true },
    ])
    const normal = await ctx.newPage()
    await normal.goto('http://127.0.0.1:' + port + '/normal')
    await normal.evaluate(() => fetch('/normal-xray-control'))
    await normal.close()
    const url = { url: 'mdr://matrix/' }
    // Typed into a tab while no Matrix is open: an ordinary page load.
    const typed = await ctx.newPage()
    await typed.goto('mdr://matrix/')
    await awaitTitle('ready')
    assert.equal(typed.url(), 'mdr://matrix/')
    await typed.goto('mdr://home/')
    assert.equal((await targets()).length, 0)
    await typed.close()
    console.log('Opens in the current tab and can be left like any page OK')
    assert.equal((await rpc(page, 'browser.shareToMatrix', { text: 'x'.repeat(16385) }))[0], false)
    assert.equal((await rpc(page, 'browser.shareToMatrix', {}))[0], false)
    assert.equal((await rpc(page, 'browser.shareToMatrix', { text: 'startup' }))[0], true)
    const id = await awaitTitle('ready')
    const [ok, events] = await rpc(page, 'net.xray.list', { tabId: 0 })
    assert.equal(ok, true)
    assert.match(JSON.stringify(events), /normal-xray-control/)
    assert.doesNotMatch(JSON.stringify(events), /matrix-private/)
    console.log('Matrix X-Ray isolation with positive control OK')
    console.log('OSCrypt, IndexedDB, unread and localhost OK', id)
    assert.equal((await rpc(page, 'browser.webPanels.open', url))[0], true)
    assert.equal(await awaitTitle('ready'), id)
    assert.equal((await rpc(page, 'browser.shareToMatrix', { text: 'sample text' }))[0], true)
    assert.equal(await awaitTitle('draft-ok'), id)
    console.log('Single-use draft and web panel routing OK')
    const incognito = await ctx.browser()?.newContext()
    if (incognito) {
      const p = await incognito.newPage()
      await p.goto('mdr://home/')
      assert.equal((await rpc(p, 'browser.openUrl', url))[0], false)
      assert.equal((await rpc(p, 'browser.shareToMatrix', { text: 'sample text' }))[0], false)
      await incognito.close()
      console.log('Incognito blocked')
    }
    await page.goto('mdr://matrix/', { timeout: 1600 }).catch(() => {})
    assert.equal(page.url(), 'mdr://home/')
    assert.equal(await awaitTitle('draft-ok'), id)
    // A second copy, as from a duplicated or restored tab, closes itself.
    const before = ctx.pages().length
    await cdp.send('Target.createTarget', { url: 'mdr://matrix/' })
    for (let n = 0; n < 40 && ctx.pages().length > before; n++) await page.waitForTimeout(50)
    assert.equal(ctx.pages().length, before)
    assert.equal(await awaitTitle('draft-ok'), id)
    console.log('Omnibox routing and single tab OK')
    const b = await ctx.browser().newBrowserCDPSession()
    const { sessionId } = await b.send('Target.attachToTarget', { targetId: id, flatten: false })
    let serial = 0
    const command = async (method, params = {}) => {
      const number = ++serial
      const resolved = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('No answer ' + method)), 3000)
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
      return await resolved
    }
    const evaluate = async (expression) =>
      await command('Runtime.evaluate', { expression, returnByValue: true, userGesture: true })
    assert.equal((await evaluate('startupDraft')).result.value, 'startup')
    const external = 'http://127.0.0.1:' + port + '/outside'
    await evaluate(`location.href='${external}'`)
    await evaluate(`document.body.append(Object.assign(document.createElement('iframe'),{src:'${external}'}))`)
    await page.waitForTimeout(300)
    assert.equal(await awaitTitle('draft-ok'), id)
    assert.equal((await evaluate('frames.length ? typeof frames[0].location.href : ""')).result.value, 'string')
    console.log('Page cannot navigate itself or a frame away OK')
    const tab = ctx.waitForEvent('page', { timeout: 3500 })
    await evaluate(
      `const link=document.createElement('a');link.href='${external}';link.target='_blank';link.rel='noreferrer noopener';document.body.append(link);link.click()`,
    )
    const opened = await tab
    await opened.waitForURL(external, { timeout: 3500 })
    assert.equal(await opened.evaluate(() => window.opener === null), true)
    assert.equal(await opened.evaluate(() => document.referrer), '')
    assert.equal(await awaitTitle('draft-ok'), id)
    console.log('External link opens without opener/referrer OK')
    await opened.evaluate(() => (document.title = 'Fixture Page'))
    assert.equal((await rpc(page, 'browser.shareToMatrix', {}))[0], true)
    assert.equal(await awaitTitle('page-draft'), id)
    console.log('Active page URL and title captured OK')
    await opened.close()
    await ctx.pages().find((p) => p.url() === 'mdr://matrix/').close()
    assert.equal((await targets()).length, 0)
    assert.equal((await rpc(page, 'browser.openUrl', url))[0], true)
    assert.notEqual(await awaitTitle('ready'), id)
    console.log('Closed tab reopens as a new one OK')
  } finally {
    await ctx.close()
  }
} finally {
  httpServer.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
