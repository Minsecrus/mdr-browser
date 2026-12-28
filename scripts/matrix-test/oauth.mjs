// Browser sign-in against a loopback OAuth server in front of the Dendrite
// fixture. Start serve.mjs first. No external service or account is contacted.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { homeserver, host, password } from './seed.mjs'

const { chromium } = createRequire(path.resolve('.matrix-test/package.json'))('playwright-core')
const executablePath = path.resolve(process.env.MDR_MATRIX_TEST_BROWSER || 'chromium/src/out/Release/chrome.exe')
const redirect = 'http://127.0.0.1/mdr-matrix/callback'
const lifetime = 4 // seconds, so that every run has to refresh its tokens
const quote = JSON.stringify
const output = path.resolve('.matrix-test/captures')
mkdirSync(output, { recursive: true })

// --- Authorization server -------------------------------------------------

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Origin, X-Requested-With, Content-Type, Accept, Authorization',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
}
const clients = new Map()
const codes = new Map()
const access = new Map()
const refresh = new Map()
const seen = { registered: 0, refreshed: 0, rejected: 0, revoked: [], lastRefresh: '' }
let origin = ''

const json = (res, status, body) => {
  res.writeHead(status, { ...cors, 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const text = async (req) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}
const issue = (grant) => {
  const tokens = { access_token: 'mat_' + randomUUID(), refresh_token: 'mar_' + randomUUID() }
  access.set(tokens.access_token, { ...grant, expires: Date.now() + lifetime * 1000 })
  refresh.set(tokens.refresh_token, grant)
  return { ...tokens, token_type: 'Bearer', expires_in: lifetime }
}

const endpoints = {
  '/_matrix/client/v1/auth_metadata': (_req, res) =>
    json(res, 200, {
      issuer: origin + '/',
      authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/oauth2/token',
      registration_endpoint: origin + '/oauth2/registration',
      revocation_endpoint: origin + '/oauth2/revoke',
      response_types_supported: ['code'],
      response_modes_supported: ['query', 'fragment'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
    }),
  // The checks matrix.org's server applies to a native public client.
  '/oauth2/registration': async (req, res) => {
    const data = JSON.parse(await text(req))
    const valid =
      data.application_type === 'native' &&
      /^https:\/\/[a-z0-9.-]+\/$/.test(data.client_uri) &&
      data.token_endpoint_auth_method === 'none' &&
      quote(data.redirect_uris) === quote([redirect]) &&
      quote(data.grant_types) === quote(['authorization_code', 'refresh_token'])
    if (!valid) return json(res, 400, { error: 'invalid_client_metadata' })
    const id = randomUUID()
    clients.set(id, data)
    seen.registered++
    json(res, 201, { client_id: id })
  },
  '/authorize': async (req, res, url) => {
    const q = url.searchParams
    const device = /^urn:matrix:client:api:\* urn:matrix:client:device:(\w{10,})$/.exec(q.get('scope'))?.[1]
    assert.ok(clients.has(q.get('client_id')) && device && q.get('redirect_uri') === redirect)
    assert.equal(q.get('code_challenge_method'), 'S256')
    assert.equal(q.get('response_mode'), 'query')
    if (req.method === 'POST') {
      const user = new URLSearchParams(await text(req)).get('user')
      const code = randomUUID()
      codes.set(code, { user, device, client: q.get('client_id'), challenge: q.get('code_challenge') })
      res.writeHead(303, { location: redirect + '?' + new URLSearchParams({ state: q.get('state'), code }) })
      return res.end()
    }
    const denied = redirect + '?' + new URLSearchParams({ error: 'access_denied', state: q.get('state') })
    res.writeHead(200, {
      'content-type': 'text/html',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    })
    res.end(`<!doctype html><title>Authorize</title><form method="post"><input name="user">
      <button>Continue</button></form><a href="${denied.replaceAll('&', '&amp;')}">Cancel</a>`)
  },
  '/oauth2/token': async (req, res) => {
    const q = new URLSearchParams(await text(req))
    if (q.get('grant_type') === 'refresh_token') {
      const grant = refresh.get(q.get('refresh_token'))
      if (!grant || grant.client !== q.get('client_id')) {
        seen.rejected++
        return json(res, 400, { error: 'invalid_grant' })
      }
      refresh.delete(q.get('refresh_token')) // strictly single use
      seen.refreshed++
      const tokens = issue(grant)
      seen.lastRefresh = tokens.refresh_token
      return json(res, 200, tokens)
    }
    const grant = codes.get(q.get('code'))
    codes.delete(q.get('code'))
    const challenge = createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url')
    if (!grant || grant.client !== q.get('client_id') || challenge !== grant.challenge || q.get('redirect_uri') !== redirect)
      return json(res, 400, { error: 'invalid_grant' })
    const login = await fetch(homeserver + '/_matrix/client/v3/login', {
      method: 'POST',
      body: quote({
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: grant.user },
        password,
        device_id: grant.device,
      }),
    })
    assert.ok(login.ok)
    json(res, 200, issue({ ...grant, upstream: (await login.json()).access_token }))
  },
  '/oauth2/revoke': async (req, res) => {
    const q = new URLSearchParams(await text(req))
    const grant = access.get(q.get('token')) ?? refresh.get(q.get('token'))
    if (grant) seen.revoked.push(grant.user + ':' + q.get('token_type_hint'))
    access.delete(q.get('token'))
    refresh.delete(q.get('token'))
    json(res, 200, {})
  },
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, origin)
  const handler = endpoints[url.pathname]
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }
  if (handler)
    return void Promise.resolve(handler(req, res, url)).catch((error) => {
      console.error(error)
      if (!res.headersSent) res.writeHead(500, cors)
      res.end()
    })
  const headers = { ...req.headers, host }
  if (headers.authorization) {
    const grant = access.get(headers.authorization.slice(7))
    if (!grant || grant.expires < Date.now())
      return json(res, 401, { errcode: 'M_UNKNOWN_TOKEN', error: 'Token expired', soft_logout: true })
    headers.authorization = 'Bearer ' + grant.upstream
  }
  const upstream = http.request(homeserver + req.url, { method: req.method, headers }, (reply) => {
    res.writeHead(reply.statusCode, reply.headers)
    reply.pipe(res)
  })
  upstream.on('error', () => res.destroy())
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
origin = 'http://127.0.0.1:' + server.address().port

// Nothing may reach the redirect address itself for an accepted sign-in.
const leaks = []
const trap = http.createServer((req, res) => {
  leaks.push(req.url)
  res.end('trap')
})
const trapped = await new Promise((resolve) => {
  trap.once('error', () => resolve(false))
  trap.listen(80, '127.0.0.1', () => resolve(true))
})

// --- Packaged browser -----------------------------------------------------

const profile = mkdtempSync(path.join(os.tmpdir(), 'mdr-oauth-'))

async function session(task) {
  const ctx = await chromium.launchPersistentContext(profile, {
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
  try {
    const home = ctx.pages()[0] ?? (await ctx.newPage())
    await home.goto('mdr://home/', { waitUntil: 'domcontentloaded' })
    const b = await ctx.browser().newBrowserCDPSession()
    await home.evaluate(() => chrome.send('mdr.rpc', ['open', 'browser.openUrl', { url: 'mdr://matrix/' }]))
    let target
    for (let n = 0; n < 60 && !target; n++) {
      await wait(100)
      target = (await b.send('Target.getTargets')).targetInfos.find((t) => t.url.startsWith('mdr://matrix'))
    }
    const { sessionId } = await b.send('Target.attachToTarget', { targetId: target.targetId, flatten: false })
    const waiting = new Map()
    b.on('Target.receivedMessageFromTarget', ({ message }) => {
      const reply = JSON.parse(message)
      waiting.get(reply.id)?.(reply)
    })
    let serial = 0
    const command = async (method, params = {}) => {
      const id = ++serial
      const reply = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Timeout ' + method)), 8000)
        waiting.set(id, (value) => {
          clearTimeout(timer)
          waiting.delete(id)
          value.error ? reject(Error(value.error.message)) : resolve(value.result)
        })
      })
      await b.send('Target.sendMessageToTarget', { sessionId, message: quote({ id, method, params }) })
      return reply
    }
    const evaluate = async (expression) => {
      const r = await command('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description)
      return r.result.value
    }
    const until = async (expression, timeout = 15000) => {
      const start = Date.now()
      while (!(await evaluate(expression))) {
        if (Date.now() - start > timeout)
          throw Error('Timeout waiting for ' + expression + '\n' + (await evaluate('document.body.innerText.slice(0,300)')))
        await wait(100)
      }
    }
    const query = (s) => 'document.querySelector(' + quote(s) + ')'
    const click = (s) => evaluate(query(s) + '.click()')
    const visible = (s) => query(s) + '?.checkVisibility()'
    const snap = async (name) => {
      await command('Emulation.setDeviceMetricsOverride', { width: 1120, height: 760, mobile: false, deviceScaleFactor: 1 })
      await wait(250)
      const { data } = await command('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(output, name + '.png'), Buffer.from(data, 'base64'))
    }
    // Clicks a button that opens the authorization page and returns its tab.
    const openTab = async (action) => {
      const opened = ctx.waitForEvent('page', { timeout: 15000 })
      await action()
      const tab = await opened
      await tab.waitForURL(origin + '/authorize?**')
      return tab
    }
    const begin = () =>
      openTab(async () => {
        await evaluate(query('#homeserver') + '.value=' + quote(origin))
        await click('#sign-in [type=submit]')
      })
    const approve = async (tab, user) => {
      await tab.fill('input', user)
      await tab.click('button', { noWaitAfter: true })
    }
    const send = async (room, body) => {
      const tile = `[...document.querySelectorAll('.room')].find(x=>x.innerText.includes(${quote(room)}))`
      await until('!!' + tile)
      await evaluate(tile + '.click()')
      await until(query('.identity') + '?.innerText.includes(' + quote(room) + ')')
      await evaluate(`(()=>{const x=${query('textarea')};x.value=${quote(body)};x.dispatchEvent(new Event('input',{bubbles:true}))})()`)
      await click('[data-act=send]')
      const last = query('.event:last-child')
      // Shown at once. The server has it when the event has its final ID.
      await until(`${last}?.innerText.includes(${quote(body)}) && ${last}.dataset.id.startsWith('$')`)
    }
    await task({ ctx, home, evaluate, until, query, click, visible, snap, openTab, begin, approve, send })
  } finally {
    await ctx.close()
  }
}

const online = 'document.querySelector(".online") && document.querySelectorAll(".room").length > 2'

try {
  await session(async ({ ctx, evaluate, until, query, click, visible, snap, openTab, begin, approve, send }) => {
    await until('!!' + query('#sign-in'))
    assert.equal(await evaluate(visible('[name=password]')), false)

    // A homeserver without OAuth asks for the password instead.
    await evaluate(query('#homeserver') + '.value=' + quote(homeserver))
    await click('#sign-in [type=submit]')
    await until(visible('[name=password]'))
    assert.equal(await evaluate('document.activeElement.name'), 'user')
    await click('[data-act=login-way]')
    assert.equal(await evaluate(visible('[name=password]')), false)
    console.log('PASS · server without OAuth falls back to password')

    const tabs = ctx.pages().length
    let tab = await begin()
    await until(visible('.authorizing'))
    assert.equal(await evaluate(query('.authorizing b') + '.textContent'), new URL(origin).host)
    await snap('login-browser')
    let closed = tab.waitForEvent('close')
    await tab.click('a', { noWaitAfter: true })
    await closed
    await until(visible('.issue') + ' && ' + visible('#sign-in'))
    assert.match(await evaluate(query('.issue') + '.textContent'), /取消/)
    assert.equal(ctx.pages().length, tabs)
    console.log('PASS · denied in the browser, tab closed, error shown')

    // A forged or superseded redirect must not complete the pending sign-in.
    const old = await begin()
    tab = await openTab(() => click('[data-do=reopen]'))
    await approve(old, 'zoe')
    await old.goto(redirect + '?state=forged&code=forged').catch(() => {})
    await old.close()
    await wait(500)
    assert.equal(await evaluate(visible('.authorizing')), true)
    assert.equal(access.size, 0)
    const strays = leaks.length
    console.log('PASS · forged and superseded redirects ignored')

    closed = tab.waitForEvent('close')
    await approve(tab, 'lin')
    await closed
    await until(online)
    assert.equal(await evaluate(query('.me') + '.title'), '@lin:' + host)
    assert.equal(ctx.pages().length, tabs)
    assert.equal(leaks.length, strays)
    const { device, upstream } = [...access.values()].at(-1)
    const named = await fetch(homeserver + '/_matrix/client/v3/devices/' + device, {
      headers: { authorization: 'Bearer ' + upstream },
    })
    assert.equal((await named.json()).display_name, 'MDR Browser (Windows)')
    console.log('PASS · signed in' + (trapped ? ', redirect never reached port 80' : ' (port 80 busy, leak check skipped)'))

    await wait(lifetime * 1000 + 500)
    await send('白昼设计室', 'OAuth 刷新后发送 ' + Date.now())
    assert.ok(seen.refreshed > 0)
    // Media requests bypass the regular client API and need a fresh token too.
    await wait(lifetime * 1000 + 500)
    await evaluate(`(async()=>{
      const c=document.createElement('canvas');c.width=c.height=8;c.getContext('2d').fillRect(0,0,8,8)
      const data=new DataTransfer()
      data.items.add(new File([await new Promise(r=>c.toBlob(r))],'oauth.png',{type:'image/png'}))
      const picker=${query('#files')};picker.files=data.files;picker.dispatchEvent(new Event('change'))
    })()`)
    await until('!!' + query('.staged img'))
    await click('[data-act=send]')
    await until(query('.event:last-child') + "?.dataset.id.startsWith('$') && !!" + query('.event:last-child .picture img'))
    await wait(lifetime * 1000 + 500)
    await click('.event:last-child .picture')
    await until(query('dialog[open] [data-act=save]') + '?.disabled === false && ' + query('dialog[open] img') + '.naturalWidth === 8')
    await evaluate(query('dialog[open]') + '.close()')
    console.log('PASS · messages, upload and download with expired tokens,', seen.refreshed, 'refreshes')
  })

  const sealed = JSON.parse(readFileSync(path.join(profile, 'Default', 'Preferences'), 'utf8')).mdr.matrix.session
  assert.ok(sealed.length > 100 && !/mat_|mar_|refreshToken/.test(Buffer.from(sealed, 'base64').toString('latin1')))
  await wait(lifetime * 1000)

  await session(async ({ ctx, home, evaluate, until, query, click, begin, approve }) => {
    await until(online)
    assert.equal(seen.rejected, 0)
    console.log('PASS · restarted with the rotated refresh token')

    // Matrix may be the only other tab. Signing in must bring it back.
    await click('.me')
    await click('dialog[open] [data-opt=accounts]')
    await click('dialog.mx-accounts .ma-add')
    const tab = await begin()
    for (const page of ctx.pages()) if (page !== tab && !page.url().startsWith('mdr://matrix')) await page.close()
    await approve(tab, 'zoe')
    await until(online + ' && ' + query('.me') + ".title === '@zoe:" + host + "' && !document.hidden")
    assert.ok(home.isClosed() && tab.isClosed())
    assert.equal(ctx.pages().length, 1)
    console.log('PASS · second account added, back in the Matrix tab')

    for (const user of ['zoe', 'lin']) {
      await until(online + ' && ' + query('.me') + ".title.startsWith('@" + user + ":')")
      await click('.me')
      await click('dialog[open] [data-opt=out]')
      await click('dialog[open] button[type=submit]')
    }
    await until('!!' + query('#sign-in'))
    for (let n = 0; n < 50 && seen.revoked.length < 4; n++) await wait(100)
    assert.deepEqual(seen.revoked.sort(), [
      'lin:access_token',
      'lin:refresh_token',
      'zoe:access_token',
      'zoe:refresh_token',
    ])
    assert.equal(seen.rejected, 0)
    console.log('PASS · signed out, all tokens revoked')
  })
} finally {
  server.close()
  server.closeAllConnections()
  trap.close()
  trap.closeAllConnections()
  rmSync(profile, { recursive: true, force: true, maxRetries: 4 })
}
