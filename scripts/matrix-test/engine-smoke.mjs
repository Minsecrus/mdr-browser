// Exercise the actual renderer engine in two browser contexts against the
// loopback-only Dendrite fixtures. No production account, disk token or profile.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homeserver, password } from './seed.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(root, 'mdr-ui')
const requireUI = createRequire(join(ui, 'package.json'))
const requireTest = createRequire(join(root, '.matrix-test', 'package.json'))
const { createServer } = await import(pathToFileURL(requireUI.resolve('vite')))
const { chromium } = requireTest('playwright-core')
const executablePath = process.env.MDR_MATRIX_TEST_BROWSER || join(root, 'chromium/src/out/Release/chrome.exe')
assert.match(homeserver, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok((await fetch(homeserver + '/_matrix/client/versions', { redirect: 'error' })).ok,
  'Start the loopback fixture with node scripts/matrix-test/serve.mjs first.')

const server = await createServer({
  root: ui,
  configFile: false,
  cacheDir: 'node_modules/.vite-engine-tests',
  server: { host: '127.0.0.1', port: 5527, hmr: false },
  logLevel: 'error',
  optimizeDeps: {
    entries: ['src/pages/matrix/engine.ts'],
    include: ['matrix-js-sdk', 'matrix-js-sdk/lib/feature.js'],
    exclude: ['@matrix-org/matrix-sdk-crypto-wasm'],
  },
  plugins: [{
    name: 'local-engine-test',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next()
        res.setHeader('content-type', 'text/html')
        res.end('<!doctype html><title>MDR Matrix test</title><link rel=icon href="data:,">')
      })
    },
  }],
})

let browser
const pages = []
const roomIds = new Set()
const errors = []
async function start(name) {
  const page = await browser.newPage()
  pages.push(page)
  page.setDefaultTimeout(20_000)
  page.on('pageerror', err => errors.push(err.message))
  const origin = new URL(server.resolvedUrls.local[0]).origin
  await page.route('**/*', route => [origin, homeserver].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort())
  await page.goto(origin)
  await page.evaluate(async credentials => {
    const { MatrixEngine } = await import('/src/pages/matrix/engine.ts')
    const engine = window.engine = new MatrixEngine(() => {}, () => {})
    if (await engine.restore()) throw Error('Unexpected session in new browser context')
    await engine.login(credentials.homeserver, credentials.name, credentials.password)
  }, { homeserver, name, password })
  await page.waitForFunction(() => engine.status === '在线')
  return page
}

async function restart(page) {
  // In Vite the native store is deliberately transient. Carry it in memory
  // across one reload; the encrypted IndexedDB remains in the browser.
  // Also give the device its old name, which other clients show as unknown.
  const saved = await page.evaluate(async () => {
    const id = engine.client.getDeviceId()
    if ((await engine.client.getDevice(id)).display_name !== 'MDR Browser (Windows)') throw Error('Device name')
    await engine.client.setDeviceDetails(id, { display_name: 'MDR Browser' })
    return (await import('/src/pages/matrix/native.ts')).loadSession()
  })
  assert.ok(saved)
  await page.reload()
  assert.ok(await page.evaluate(async ({session, homeserver, password}) => {
    const { saveSession } = await import('/src/pages/matrix/native.ts')
    const { storedSessions, loginSession, discardUnavailableSession } = await import('/src/pages/matrix/engine-session.ts')
    const { MatrixEngine } = await import('/src/pages/matrix/engine.ts')
    const [original] = JSON.parse(session)
    // Legacy profiles contain just one session. Simulate a second device
    // with no local crypto database and confirm only that device is removed.
    await saveSession(JSON.stringify(original))
    if ((await storedSessions())[0].database !== original.database) return false
    const missing = await loginSession(homeserver, 'yue', password)
    await saveSession(JSON.stringify([original, missing]))
    const offline = new MatrixEngine(() => {}, () => {})
    try {
      await offline.restore(missing)
      return false
    } catch (e) {
      if (!e.message.includes('缺少 Matrix 设备密钥')) throw e
    }
    if ((await storedSessions()).length !== 2) return false
    await discardUnavailableSession(missing.database, () => {})
    const remaining = await storedSessions()
    if (remaining.length !== 1 || remaining[0].database !== original.database) return false
    window.engine = new MatrixEngine(() => {}, () => {})
    return engine.restore()
  }, { session: saved, homeserver, password }))
  await page.waitForFunction(() => engine.status === '在线')
  await page.waitForFunction(async () =>
    (await engine.client.getDevice(engine.client.getDeviceId())).display_name === 'MDR Browser (Windows)')
  console.log('PASS · legacy session and device name / missing device preserved until explicit removal')
}

async function clean(page) {
  const loggedIn = await page.evaluate(() => !!window.engine?.client)
  if (!loggedIn) return
  await page.evaluate(async ids => {
    for (const id of ids) {
      const room = engine.client.getRoom(id)
      if (['join', 'invite'].includes(room?.getMyMembership())) await engine.client.leave(id)
    }
  }, [...roomIds])
  const done = page.waitForResponse(r => r.url() === homeserver + '/_matrix/client/v3/logout')
  await page.evaluate(() => engine.logout())
  assert.ok((await done).ok())
  assert.equal(await page.evaluate(() => engine.restore()), false)
  await page.waitForFunction(async () => !(await indexedDB.databases()).some(db => db.name.startsWith('mdr-matrix-')))
}

const deny = route => route.fulfill({
  status: 403, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
  body: JSON.stringify({ errcode: 'M_FORBIDDEN', error: 'controlled failure' }),
})

async function failedChange(page, room, id, method, previous) {
  const route = '**/_matrix/client/v3/rooms/**/' + (method === 'edit' ? 'send' : 'redact') + '/**'
  await page.route(route, deny)
  try {
    const { local, rejected, duplicateRejected } = await page.evaluate(async ({ room, id, method }) => {
      const change = () => engine[method](room, id, '未被接受的编辑').then(() => false, () => true)
      const pending = change()
      const duplicateRejected = await change()
      const local = engine.messages(room).find(m => m.id === id)
      return { local, rejected: await pending, duplicateRejected }
    }, { room, id, method })
    assert.ok(rejected && duplicateRejected)
    assert.equal(local.status, method === 'edit' ? 'sending' : 'deleted')
    assert.equal(local.body, method === 'edit' ? '未被接受的编辑' : '消息已撤回')
    assert.ok(!local.canEdit && !local.canRedact)
    await page.waitForFunction(({ room, id, previous }) => engine.messages(room).some(m =>
      m.id === id && m.body === previous && m.edited && m.canEdit && m.canRedact), { room, id, previous })
  } finally {
    await page.unroute(route, deny)
  }
}

async function verifyEdit(page, room, id, phrase, value) {
  await page.waitForFunction(({ room, id, phrase, value }) =>
    engine.messages(room).some(m => m.id === id && m.body === value && m.edited &&
      m.encrypted && m.reply?.body === phrase && m.status !== 'sending'), { room, id, phrase, value })
  assert.ok(await page.evaluate(({ room, id, value }) => {
    const edit = engine.client.getRoom(room).findEventById(id).replacingEvent()
    return edit.getWireType() === 'm.room.encrypted' && edit.getRelation()?.event_id === id &&
      !JSON.stringify(edit.getWireContent()).includes(value) && engine.messages(room).length === 3
  }, { room, id, value }))
}

async function run() {
  const a = await start('zoe')
  const b = await start('chen')
  const peer = await b.evaluate(() => engine.userId)
  const stamp = Date.now().toString()
  const room = await a.evaluate(peer => engine.createDm(peer), peer)
  roomIds.add(room)
  await b.waitForFunction(id => engine.rooms().some(r => r.id === id && r.invite), room)
  await b.evaluate(id => engine.join(id), room)
  for (const page of pages) {
    await page.waitForFunction(async id => engine.rooms().some(r => r.id === id && r.members === 2) &&
      await engine.client.getCrypto().isEncryptionEnabledInRoom(id), room)
  }
  assert.equal(await a.evaluate(peer => engine.createDm(peer), peer), room)
  await a.evaluate(id => engine.typing(id, true), room)
  await b.waitForFunction(id => engine.rooms().some(r => r.id === id && r.typing), room)
  await a.evaluate(id => engine.typing(id, false), room)
  await b.waitForFunction(id => engine.rooms().some(r => r.id === id && !r.typing), room)
  console.log('PASS · login / private chat / invite / join / typing / reuse')

  const phrase = '测试消息 ' + stamp
  await a.evaluate(({ room, phrase }) => engine.send(room, phrase), { room, phrase })
  await b.waitForFunction(({ room, phrase }) => engine.messages(room).some(m => m.body === phrase && m.encrypted),
    { room, phrase })
  await b.evaluate(async ({ room, phrase }) => {
    const target = engine.messages(room).find(m => m.body === phrase)
    const event = engine.client.getRoom(room).findEventById(target.id)
    if (event.getWireType() !== 'm.room.encrypted' || JSON.stringify(event.getWireContent()).includes(phrase)) {
      throw Error('Unencrypted content on the wire')
    }
    await engine.read(room)
    await engine.react(room, target.id, '👍')
    await engine.send(room, '收到 ' + phrase, target.id)
    await engine.sendFile(room, new File([phrase], 'demo.txt', { type: 'text/plain' }), target.id)
  }, { room, phrase })
  await a.waitForFunction(({ room, phrase }) => {
    const messages = engine.messages(room)
    return messages.some(m => m.reply?.body === phrase && m.file && m.encrypted) &&
      messages.some(m => m.body === '收到 ' + phrase && m.encrypted) &&
      messages.some(m => m.body === phrase && m.reactions.some(r => r.emoji === '👍'))
  }, { room, phrase })
  assert.equal(await a.evaluate(async ({ room, phrase }) => {
    const file = engine.messages(room).find(m => m.reply?.body === phrase && m.file)
    const content = engine.client.getRoom(room).findEventById(file.id).getContent()
    if (content.url || !content.file?.key) throw Error('Missing encrypted attachment metadata')
    return (await engine.media(room, file.id)).text()
  }, { room, phrase }), phrase)
  console.log('PASS · two-way encrypted text / reply / read / reactions / encrypted upload and download')

  const reply = await b.evaluate(({ room, phrase }) =>
    engine.messages(room).find(m => m.body === '收到 ' + phrase), { room, phrase })
  assert.ok(reply.canEdit && reply.canRedact)
  await assert.rejects(a.evaluate(({ room, id }) => engine.edit(room, id, '改写'), { room, id: reply.id }), /无法编辑/)
  await assert.rejects(a.evaluate(({ room, id }) => engine.redact(room, id), { room, id: reply.id }), /无法撤回/)
  await assert.rejects(b.evaluate(({ room, id }) => engine.edit(room, id, '  '), { room, id: reply.id }), /不能为空/)
  await assert.rejects(b.evaluate(room =>
    engine.edit(room, engine.messages(room).find(m => m.file).id, '文件'), room), /无法编辑/)
  const latest = '> 保留自写的引用\n\n再改一次 ' + stamp
  for (const value of ['第一次编辑 ' + stamp, latest]) {
    await b.evaluate(({ room, id, value }) => engine.edit(room, id, value), { room, id: reply.id, value })
    for (const page of pages) await verifyEdit(page, room, reply.id, phrase, value)
  }
  for (const method of ['edit', 'redact']) await failedChange(b, room, reply.id, method, latest)
  console.log('PASS · owner checks / encrypted edits / reply retained / failed edit and redaction rollback')

  const group = await a.evaluate(name => engine.createRoom(name), 'MDR smoke ' + stamp)
  roomIds.add(group)
  await a.evaluate(({ group, peer }) => engine.invite(group, peer), { group, peer })
  await b.waitForFunction(id => engine.rooms().some(r => r.id === id && r.invite), group)
  await b.evaluate(id => engine.decline(id), group)
  await b.waitForFunction(id => !engine.rooms().some(r => r.id === id), group)
  await a.evaluate(async id => {
    for (let n = 0; n < 34; n++) await engine.send(id, 'history ' + n)
  }, group)
  await a.waitForFunction(id => engine.messages(id).some(m => m.body === 'history 33' && m.status === 'sent'), group)
  // On reload the edit arrives in the initial 30 events, while the original
  // only arrives on backfill. It must never appear as a separate message.
  const oldest = await a.evaluate(async id => {
    const original = engine.messages(id).find(m => m.body === 'history 0')
    await engine.edit(id, original.id, 'history 0 edited')
    return original.id
  }, group)
  assert.ok(await a.evaluate(async () => {
    const duplicate = new engine.constructor(() => {}, () => {})
    try { await duplicate.restore(); return false }
    catch (error) { return error.message.includes('另一个标签页') }
  }))
  await restart(a)
  await a.waitForFunction(({ room, phrase }) => engine.messages(room).some(m => m.body === phrase), { room, phrase })
  await verifyEdit(a, room, reply.id, phrase, latest)
  assert.ok(await a.evaluate(id => !engine.messages(id).some(m => m.body.startsWith('* ')), group))
  await a.evaluate(id => engine.history(id), group)
  await a.waitForFunction(({ group, oldest }) => engine.messages(group).some(m =>
    m.id === oldest && m.body === 'history 0 edited' && m.edited), { group, oldest })
  console.log('PASS · encrypted group / decline / single writer / reload / decrypt history beyond 30 events')

  await a.evaluate(({ room, id }) => engine.send(room, '引用编辑', id), { room, id: reply.id })
  await b.waitForFunction(({ room, latest }) => engine.messages(room).some(m => m.reply?.body === latest),
    { room, latest })
  await b.evaluate(({ room, id }) => engine.redact(room, id), { room, id: reply.id })
  const redacted = page => page.waitForFunction(({ room, id }) => {
    const messages = engine.messages(room)
    return messages.some(m => m.id === id && m.status === 'deleted' && !m.edited && !m.canEdit && !m.canRedact) &&
      messages.some(m => m.reply?.id === id && m.reply.body === '消息已撤回')
  }, { room, id: reply.id })
  for (const page of pages) await redacted(page)
  await restart(a)
  await redacted(a)
  console.log('PASS · edited message replay / owner redaction / redacted quote after reload')

  // The echo of a redaction can arrive before the server answers the request,
  // and without its transaction ID. The SDK then drops the redaction again.
  const sent = (page, body) => page.waitForFunction(({ room, body }) =>
    engine.messages(room).find(m => m.body === body && m.id.startsWith('$'))?.id, { room, body }).then(id => id.jsonValue())
  await a.evaluate(room => engine.send(room, '回声先到'), room)
  const early = await sent(a, '回声先到')
  await a.route(/\/sync\?/, async route => {
    const response = await route.fetch({ timeout: 0 })
    const json = await response.json()
    for (const joined of Object.values(json.rooms?.join ?? {}))
      for (const event of joined.timeline?.events ?? [])
        if (event.type === 'm.room.redaction') delete event.unsigned?.transaction_id
    await route.fulfill({ response, json }).catch(() => {})
  })
  await a.route(/\/redact\//, async route => {
    const response = await route.fetch()
    await new Promise(done => setTimeout(done, 1500))
    await route.fulfill({ response })
  })
  // Ends the sync request that started before these routes.
  await a.evaluate(room => engine.send(room, '换一次同步'), room)
  await sent(a, '换一次同步')
  await new Promise(done => setTimeout(done, 600))
  await a.evaluate(({ room, id }) => engine.redact(room, id), { room, id: early })
  await new Promise(done => setTimeout(done, 300))
  assert.equal(await a.evaluate(({ room, id }) => {
    const m = engine.messages(room).find(m => m.id === id)
    return m.status + ' ' + m.body
  }, { room, id: early }), 'deleted 消息已撤回')
  await a.unroute(/\/sync\?/)
  await a.unroute(/\/redact\//)
  console.log('PASS · redaction survives an early echo without transaction ID')

  const route = '**/_matrix/client/v3/rooms/**/send/**'
  await a.route(route, deny)
  const failed = await a.evaluate(async id => {
    try { await engine.send(id, 'retry') } catch {}
    return engine.messages(id).find(m => m.status === 'failed')?.id
  }, group)
  await a.unroute(route)
  assert.ok(failed)
  await assert.rejects(a.evaluate(({ group, failed }) => engine.edit(group, failed, 'retry'), { group, failed }), /无法编辑/)
  await assert.rejects(a.evaluate(({ group, failed }) => engine.redact(group, failed), { group, failed }), /无法撤回/)
  await a.evaluate(({ group, failed }) => engine.retry(group, failed), { group, failed })
  await a.waitForFunction(id => engine.messages(id).some(m => m.body === 'retry' && m.status === 'sent'), group)
  console.log('PASS · failed send / retry')

  // A local fixture account stands in for a bot. A formerly private room
  // must stop accepting commands as soon as its history is made public.
  const openManagement = () => a.evaluate(peer => engine.sendManagementDm(peer), peer)
  const management = await openManagement()
  roomIds.add(management)
  assert.notEqual(management, room)
  await b.waitForFunction(id => engine.rooms().some(r => r.id === id && r.invite), management)
  await b.evaluate(id => engine.join(id), management)
  await a.waitForFunction(id => engine.rooms().some(r => r.id === id && r.members === 2), management)
  assert.equal(await a.evaluate(peer => engine.sendManagementDm(peer), peer), management)
  assert.equal(await a.evaluate(id => engine.messages(id).length, management), 0)
  await a.evaluate(id => engine.client.sendStateEvent(id, 'm.room.history_visibility',
    { history_visibility: 'world_readable' }, ''), management)
  await a.waitForFunction(id => engine.client.getRoom(id).getHistoryVisibility() === 'world_readable', management)
  await assert.rejects(a.evaluate(id => engine.send(id, 'dummy'), management), /隐私设置/)
  const replacement = await openManagement()
  roomIds.add(replacement)
  assert.notEqual(replacement, management)
  console.log('PASS · private management room / no automatic commands / block unsafe reuse and sending')
}

try {
  await server.listen()
  browser = await chromium.launch({ executablePath, headless: true })
  await run()
} finally {
  const cleanup = await Promise.allSettled(pages.map(clean))
  await browser?.close()
  await server.close()
  for (const result of cleanup) if (result.status === 'rejected') errors.push(result.reason.message)
}
assert.deepEqual(errors, [])
console.log('PASS · logout / clear encrypted IndexedDB')
