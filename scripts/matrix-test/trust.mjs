// Run once against a newly seeded, private Dendrite test server (serve.mjs).
// Use only synthetic users. Never persist or log the generated recovery key.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homeserver, password } from './seed.mjs'

assert.match(homeserver, /^http:\/\/127\.0\.0\.1:\d+$/)
const root = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(root, 'mdr-ui')
const requireUI = createRequire(join(ui, 'package.json'))
const { chromium } = createRequire(join(root, '.matrix-test/package.json'))('playwright-core')
const { createServer } = await import(pathToFileURL(requireUI.resolve('vite')))
const vite = await createServer({
  root: ui,
  configFile: false,
  cacheDir: 'node_modules/.vite-trust-tests',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5533, hmr: false },
  optimizeDeps: {
    entries: ['src/pages/matrix/engine-session.ts', 'src/pages/matrix/trust.ts'],
    include: ['matrix-js-sdk'],
    exclude: ['@matrix-org/matrix-sdk-crypto-wasm'],
  },
  plugins: [
    {
      name: 'test-page',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url !== '/') return next()
          res.setHeader('content-type', 'text/html')
          res.end(
            '<!doctype html><meta charset="utf-8"><title>Local device test</title><link rel="icon" href="data:,">',
          )
        })
      },
    },
  ],
})

let browser, secret
const pages = []
let deletes = 0,
  commits = 0,
  leaked = false,
  errors = 0
const btn = (page, name) => page.getByRole('button', { name, exact: true }).first()
async function start(user) {
  const page = await browser.newPage({ viewport: { width: 390, height: 710 } })
  pages.push(page)
  page.setDefaultTimeout(18000)
  const origin = new URL(vite.resolvedUrls.local[0]).origin
  page.on('pageerror', () => errors++)
  page.on('console', (msg) => {
    if (secret && msg.text().includes(secret)) leaked = true
  })
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (![origin, homeserver].includes(url.origin)) return route.abort()
    if (secret && (req.url().includes(secret) || req.postData()?.includes(secret))) leaked = true
    if (req.method() === 'DELETE' && url.pathname.includes('/room_keys/version')) {
      deletes++
      return route.abort()
    }
    if (req.method() === 'POST' && /\/(device_signing\/upload|room_keys\/version)$/.test(url.pathname))
      commits++
    return route.continue()
  })
  await page.goto(origin)
  await page.evaluate(
    async ({ homeserver, password, user }) => {
      const { loginSession, openSession } = await import('/src/pages/matrix/engine-session.ts')
      const { attachTrust } = await import('/src/pages/matrix/trust.ts')
      window.clients = []
      window.add = async (name) => {
        const client = await openSession(await loginSession(homeserver, name, password), true)
        clients.push(client)
        await client.startClient({ initialSyncLimit: 20, disablePresence: true })
      }
      window.select = (idx) => {
        window.client = clients[idx]
        window.api = client.getCrypto()
        window.trust = attachTrust(client, () => {})
        trust.open()
      }
      await add(user)
    },
    { homeserver, password, user },
  )
  await page.waitForFunction(() => clients[0].isInitialSyncComplete())
  await page.evaluate(() => select(0))
  return page
}

async function setup(a) {
  const before = commits
  await btn(a, '设置身份与备份').click()
  await btn(a, '显示恢复密钥').click()
  secret = await a.getByLabel('新恢复密钥').inputValue()
  assert.ok(secret.length > 32)
  assert.equal(commits, before)
  await a.getByLabel('重新输入已保存的完整恢复密钥').fill(secret)
  await btn(a, '已保存，开启备份').click()
  const status = a.locator('.mt-progress')
  await a.locator('input[aria-label="输入 Matrix 登录密码"], .mt-progress:not(:empty)').first().waitFor()
  if (await btn(a, '验证密码').isVisible()) {
    await a.getByLabel('输入 Matrix 登录密码').fill(password)
    await btn(a, '验证密码').click()
  }
  await status.waitFor()
  return status.innerText()
}

async function sendEncrypted(a) {
  const room = await a.evaluate(
    async () =>
      (
        await client.createRoom({
          initial_state: [
            { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } },
          ],
        })
      ).room_id,
  )
  await a.waitForFunction((id) => client.getRoom(id)?.hasEncryptionStateEvent(), room)
  await a.evaluate(async (id) => {
    if (!(await api.isEncryptionEnabledInRoom(id))) throw Error('Encryption not ready')
    await client.sendTextMessage(id, 'Synthetic encrypted message')
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 600))
      if ((await api.checkKeyBackupAndEnable())?.backupInfo.count > 0) return
    }
    throw Error('Backup upload timeout')
  }, room)
  return room
}

async function recover(b, room) {
  await b.getByLabel('输入恢复密钥').fill(secret)
  await btn(b, '恢复密钥').click()
  await b.waitForFunction(() => document.querySelector('.mt-progress').textContent.includes('恢复完成'))
  assert.match(await b.innerText('.mt-progress'), /已导入 [1-9]/)
  // Mirror the renderer's on-demand decryption of a selected room.
  await b.evaluate(async (id) => {
    for (const event of client.getRoom(id).getLiveTimeline().getEvents())
      if (event.shouldAttemptDecryption()) await client.decryptEventIfNeeded(event)
  }, room)
}

async function test() {
  const a = await start('lu')
  await btn(a, '设置身份与备份').click()
  const field = a.getByLabel('新恢复密钥')
  assert.equal(await field.getAttribute('type'), 'password')
  await a.getByLabel('重新输入已保存的完整恢复密钥').fill('invalid')
  assert.ok(await btn(a, '已保存，开启备份').isDisabled())
  await a.evaluate(async () => {
    window.oldKey = document.querySelector('.mt-key')
    await add('zoe')
    select(1)
  })
  assert.equal(await a.evaluate(() => !oldKey.value && !oldKey.isConnected), true)
  assert.equal(await a.locator('dialog.mx-trust').count(), 1)
  assert.match(await a.innerText('.mx-trust header'), /@zoe:/)
  await a.evaluate(() => select(0))
  assert.equal(commits, 0)
  assert.match(await setup(a), /备份已开启/)
  assert.ok(
    await a.evaluate(
      async () => (await api.isCrossSigningReady()) && !!(await api.getActiveSessionBackupVersion()),
    ),
  )
  assert.ok(
    await a.evaluate(
      (key) =>
        ![JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.body.outerHTML].some((s) =>
          s.includes(key),
        ),
      secret,
    ),
  )
  console.log('PASS · cancel on account switch / saved-key confirmation / create identity and backup')
  const room = await sendEncrypted(a)
  const committed = commits
  const b = await start('lu')
  await recover(b, room)
  const wrongKey = secret
  secret = ''
  assert.equal(await btn(b, '设置身份与备份').count(), 0)
  assert.equal(await btn(b, '开启首次备份').count(), 0)
  await btn(b, '验证此设备').click()
  await btn(a, '接受请求').click()
  await btn(b, '开始核对').click()
  await Promise.all([a, b].map((p) => p.waitForSelector('.mt-symbols span')))
  assert.equal(await a.locator('.mt-symbols span').count(), 7)
  assert.ok((await a.innerText('.mt-symbols')) === (await b.innerText('.mt-symbols')))
  await Promise.all([a, b].map((p) => btn(p, '完全一致').click()))
  await Promise.all(
    [a, b].map((p) =>
      p.waitForFunction(() => document.querySelector('.mt-row p')?.textContent === '已通过交叉签名验证'),
    ),
  )
  await b.waitForFunction(
    (id) =>
      client
        .getRoom(id)
        ?.getLiveTimeline()
        .getEvents()
        .some((e) => e.isEncrypted() && e.getContent().body === 'Synthetic encrypted message'),
    room,
  )
  assert.equal(commits, committed)
  console.log('PASS · existing identity protected / old message decrypted / both devices verified')

  // Interrupt a different fixture account after identity upload. A fresh,
  // unverified device must not replace it even though no backup exists.
  await a.evaluate(() => select(1))
  const filter = '**/_matrix/client/v3/room_keys/version'
  await a.route(filter, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 403, json: { errcode: 'M_FORBIDDEN', error: 'Fixture interruption' } })
      : route.fallback(),
  )
  assert.match(await setup(a), /设置未完成/)
  await a.unroute(filter)
  const c = await start('zoe')
  await c.getByText('检测到已有加密设置', { exact: false }).waitFor()
  assert.equal(await btn(c, '设置身份与备份').count(), 0)
  assert.equal(await btn(c, '开启首次备份').count(), 0)
  const master = await a.evaluate(() => api.getCrossSigningKeyId())
  assert.ok(master)
  let writes = 0
  const event = '**/account_data/m.megolm_backup.v1'
  await a.route(event, (route) => {
    if (route.request().method() === 'PUT' && ++writes === 1)
      return route.fulfill({ status: 403, json: { errcode: 'M_FORBIDDEN', error: 'Fixture interruption' } })
    return route.fallback()
  })
  await btn(a, '开启首次备份').click()
  await a.getByLabel('输入现有恢复密钥').fill(secret)
  await btn(a, '开启备份').click()
  await btn(a, '补存备份密钥').waitFor()
  assert.match(await a.innerText('.mt-warning'), /请勿退出/)
  assert.equal(writes, 1)
  const beforeRepair = commits
  const version = await a.evaluate(() => api.getActiveSessionBackupVersion())
  assert.ok(version)
  await btn(c, '刷新').click()
  await c.locator('.mt-warning').waitFor()
  assert.equal(await btn(c, '补存备份密钥').count(), 0)
  assert.equal(await btn(c, '恢复密钥').count(), 0)
  await btn(a, '补存备份密钥').click()
  await a.getByLabel('输入现有恢复密钥').fill(wrongKey)
  await btn(a, '确认补存').click()
  await a.getByText('恢复密钥与此账户不匹配', { exact: false }).waitFor()
  assert.equal(writes, 1)
  // A parallel client may create an event between opening the form and
  // submitting it. Even a malformed or unfamiliar payload must be preserved.
  await btn(a, '补存备份密钥').click()
  const conflict = (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { encrypted: { other: {} } } })
      : route.fallback()
  await a.route(event, conflict)
  await a.getByLabel('输入现有恢复密钥').fill(secret)
  await btn(a, '确认补存').click()
  await a.getByText('账户的加密设置已变化', { exact: false }).waitFor()
  await btn(a, '恢复密钥').waitFor()
  assert.equal(await btn(a, '补存备份密钥').count(), 0)
  assert.equal(writes, 1)
  await a.unroute(event, conflict)
  await btn(a, '刷新').click()
  const pending = await sendEncrypted(a)
  await btn(a, '补存备份密钥').click()
  await a.getByLabel('输入现有恢复密钥').fill(secret)
  await btn(a, '确认补存').click()
  await a.getByText('备份密钥已补存', { exact: false }).waitFor()
  await btn(a, '恢复密钥').waitFor()
  assert.equal(await btn(a, '补存备份密钥').count(), 0)
  assert.equal(writes, 2)
  assert.equal(await a.evaluate(() => api.getActiveSessionBackupVersion()), version)
  assert.equal(await a.evaluate(() => api.getCrossSigningKeyId()), master)
  const d = await start('zoe')
  await recover(d, pending)
  secret = ''
  await d.waitForFunction(
    (id) =>
      client
        .getRoom(id)
        ?.getLiveTimeline()
        .getEvents()
        .some((e) => e.isEncrypted() && e.getContent().body === 'Synthetic encrypted message'),
    pending,
  )
  assert.equal(commits, beforeRepair)
  assert.equal(deletes, 0)
  assert.equal(leaked, false)
  assert.equal(errors, 0)
  console.log(
    'PASS · refuse overwriting existing identity / resume backup / repair interrupted secret PUT / decrypt on fresh device',
  )
}

try {
  await vite.listen()
  browser = await chromium.launch({
    executablePath: process.env.MDR_MATRIX_TEST_BROWSER || join(root, 'chromium/src/out/Release/chrome.exe'),
    headless: true,
  })
  await test()
} finally {
  await Promise.allSettled(
    pages.map((p) =>
      p.evaluate(async () => {
        window.trust?.destroy()
        for (const c of window.clients ?? []) await c.logout()
      }),
    ),
  )
  await browser?.close()
  await vite.close()
}
