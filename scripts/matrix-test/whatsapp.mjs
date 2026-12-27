// Optional management-room integration on a loopback-only appservice. Grant
// command access to a single Matrix test account. No WhatsApp login or portals.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { openSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { homeserver, host, login } from './seed.mjs'

const require = createRequire(new URL('../../mdr-ui/package.json', import.meta.url))
const yaml = require('js-yaml')
export const address = 'http://127.0.0.1:29318'
const user = '@lin:' + host
const bot = '@whatsappbot:' + host
export function configure(cwd, run) {
  const path = join(cwd, 'config.yaml')
  run('mautrix-whatsapp', ['--generate-example-config'])
  const config = yaml.load(readFileSync(path, 'utf8'))
  config.database.type = 'sqlite3-fk-wal'
  config.database.uri = 'file:mautrix.db'
  config.homeserver.address = homeserver
  config.homeserver.domain = host
  config.appservice.address = address
  config.appservice.hostname = '127.0.0.1'
  config.appservice.port = Number(new URL(address).port)
  config.appservice.public_address = address
  config.appservice.bot.avatar = ''
  config.bridge.permissions = { '*': 'block', [user]: 'commands' }
  config.matrix.federate_rooms = false
  config.analytics.token = null
  config.provisioning.shared_secret = 'disable'
  config.provisioning.allow_matrix_auth = false
  config.double_puppet.servers = {}
  config.double_puppet.secrets = {}
  config.logging.writers = [{ type: 'stdout', format: 'json' }]
  writeFileSync(path, yaml.dump(config))
  run('mautrix-whatsapp', ['--generate-registration'])
  const final = yaml.load(readFileSync(path, 'utf8'))
  assert.equal(final.bridge.permissions[user], 'commands')
  assert.equal(final.provisioning.shared_secret, 'disable')
  assert.equal(final.appservice.hostname, '127.0.0.1')
  assert.equal(final.homeserver.address, homeserver)
}

async function waitFor(check, description) {
  for (let i = 0; i < 100; i++) {
    await delay(250)
    if (await check()) return
  }
  throw Error('Timed out waiting for ' + description + '. Check bridge.log and server.log.')
}

export async function verify(cwd, exe) {
  const log = openSync(join(cwd, 'bridge.log'), 'a')
  // Dendrite advertises Matrix v1.2. Limit the compatibility test to basic
  // appservice registration, direct invitation and command exchange.
  const proc = spawn(exe('mautrix-whatsapp'), ['--ignore-unsupported-server'], {
    cwd, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1' },
  })
  console.log('Local mautrix-whatsapp PID', proc.pid)
  process.on('exit', () => proc.kill())
  proc.on('exit', () => {
    if (!proc.killed) process.exit(1)
  })
  await waitFor(async () => (await fetch(address + '/_matrix/mau/ready', { redirect: 'error' }).catch(() => null))?.ok, 'bridge')
  const send = await login('lin')
  try {
    const { room_id } = await send('POST', 'createRoom', { preset: 'private_chat', invite: [bot], is_direct: true })
    const room = 'rooms/' + encodeURIComponent(room_id) + '/'
    const messages = async () => (await send('GET', room + 'messages?dir=b&limit=12')).chunk
    const replied = async phrase => (await messages()).some(e => e.sender === bot && e.content?.body?.includes(phrase))
    await waitFor(() => replied('marked as your management room'), 'management greeting')
    await send('PUT', room + 'send/m.room.message/' + randomUUID(), { msgtype: 'm.text', body: 'help' })
    await waitFor(() => replied('This is your management room'), 'help reply')
    const direct = 'user/' + encodeURIComponent(user) + '/account_data/m.direct'
    await send('PUT', direct, { ...await send('GET', direct), [bot]: [room_id] })
    console.log('PASS · management room and help reply', bot, room_id)
  } finally {
    await send('POST', 'logout', {})
  }
}
