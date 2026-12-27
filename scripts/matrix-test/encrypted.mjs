// Independent SDK smoke test for the local homeserver. Never uses the browser
// profile, a registered client device or the UI's persisted encryption store.
import { strict as assert } from 'node:assert'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { homeserver, host, password } from './seed.mjs'

const require = createRequire(new URL('../../mdr-ui/package.json', import.meta.url))
const { createClient } = await import(pathToFileURL(require.resolve('matrix-js-sdk')))
const quiet = () => {}
const logger = { info: quiet, log: quiet, debug: quiet, trace: quiet, warn: quiet, error: quiet, getChild: () => logger }
async function waitFor(test, description, attempts = 200) {
  for (let n = 0; n < attempts; n++) {
    const result = await test()
    if (result) return result
    await delay(150)
  }
  throw Error('Timed out: ' + description)
}
const clients = []
async function connect(user) {
  const opts = {
    baseUrl: homeserver, logger, fetchFn: (url, options) => {
      assert.equal(new URL(url).origin, homeserver)
      return fetch(url, { ...options, redirect: 'error' })
    },
  }
  const auth = await createClient(opts).loginRequest({
    type: 'm.login.password', identifier: { type: 'm.id.user', user }, password,
    initial_device_display_name: 'MDR e2e fixture',
  })
  const client = createClient({ ...opts, userId: auth.user_id, deviceId: auth.device_id, accessToken: auth.access_token })
  clients.push(client)
  await client.initRustCrypto({ useIndexedDB: false })
  await client.startClient()
  await waitFor(() => client.isInitialSyncComplete(), 'initial sync')
  return client
}

async function exchange(room, from, to, text) {
  const { event_id } = await from.sendTextMessage(room, text)
  const event = await waitFor(() => to.getRoom(room)?.findEventById(event_id), 'recipient sync')
  assert.equal(event.getWireType(), 'm.room.encrypted')
  assert.ok(!JSON.stringify(event.getWireContent()).includes(text))
  await to.decryptEventIfNeeded(event)
  await waitFor(() => event.getContent().body === text, 'recipient decryption')
}

async function runTest() {
  const a = await connect('zoe')
  const b = await connect('chen')
  const { room_id: room } = await a.createRoom({
    invite: [b.getUserId()], preset: 'private_chat', name: 'MDR crypto smoke',
    initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
  })
  await waitFor(() => b.getRoom(room)?.getMyMembership() === 'invite', 'invitation')
  await b.joinRoom(room)
  for (const client of clients) {
    await waitFor(() => client.getRoom(room)?.getJoinedMemberCount() === 2, 'room membership')
    await waitFor(() => client.getCrypto().isEncryptionEnabledInRoom(room), 'encrypted state')
  }
  await exchange(room, a, b, '下午三点，图书馆 ☀️')
  await exchange(room, b, a, '好，三点见。')
  console.log('PASS · two SDK devices · login / sync / invite / join / encrypted send and receive in both directions')
}

// Run after signing in with the local "lin" fixture. Only reply to the first
// *new*, correctly decrypted text message in the designated test room.
async function peer() {
  const client = await connect('qiao')
  const room = client.getRooms().find(r => r.name === '棱镜 · 加密讨论')
  assert.ok(room && await client.getCrypto().isEncryptionEnabledInRoom(room.roomId))
  const timeline = room.getLiveTimeline()
  const seen = new Set(timeline.getEvents().map(event => event.getId()))
  console.log('Ready · send a message as lin in 棱镜 · 加密讨论 within five minutes')
  const message = await waitFor(() => timeline.getEvents().find(event => !seen.has(event.getId())
    && event.getSender() === '@lin:' + host && event.getContent().msgtype === 'm.text'), 'new encrypted text', 2000)
  assert.equal(message.getWireType(), 'm.room.encrypted')
  assert.ok(!message.isDecryptionFailure())
  await client.sendTextMessage(room.roomId, '收到，我这边能正常解密。🔐')
  console.log('PASS · received encrypted message and sent encrypted reply')
}

try {
  if (process.argv.includes('--peer')) await peer()
  else await runTest()
} finally {
  await Promise.all(clients.map(client => client.logout(true)))
}
// The SDK may retain retry timers for older messages without room keys.
// All session logout responses have completed by this point.
process.exit(0)
