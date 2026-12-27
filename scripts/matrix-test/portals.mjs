// This test models bridge state in local Matrix rooms. It never logs in to,
// contacts or uses any of the external networks named by the protocol labels.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { host, homeserver, password, login } from './seed.mjs'
import { STACK_NETWORKS, networkName, networkOf } from '../../mdr-ui/src/pages/matrix/networks-model.ts'
import { filterChats } from '../../mdr-ui/src/pages/matrix/filters.ts'
import { projectRooms, projectMessages } from '../../mdr-ui/src/pages/matrix/engine-timeline.ts'

const require = createRequire(new URL('../../mdr-ui/package.json', import.meta.url))
const { createClient } = await import(pathToFileURL(require.resolve('matrix-js-sdk')))
const opts = { baseUrl: homeserver, fetchFn: (url, options) => {
  assert.equal(new URL(url).origin, homeserver)
  return fetch(url, { ...options, redirect: 'error' })
} }
const peerId = '@portalpeer:' + host
const protocols = {
  whatsapp: 'mautrix-whatsapp', signal: 'signal', telegram: 'telegramgo', gmessages: 'gmessages-rcs',
  slack: 'slackgo', facebook: 'meta', instagram: 'instagramgo', linkedin: 'linkedingo',
  bluesky: 'bluesky', twitter: 'x',
}
assert.deepEqual(new Set(STACK_NETWORKS), new Set(Object.keys(protocols)))
const auth = await createClient(opts).loginRequest({
  type: 'm.login.password', identifier: { type: 'm.id.user', user: 'portaltest' }, password,
})
const client = createClient({ ...opts, userId: auth.user_id, deviceId: auth.device_id, accessToken: auth.access_token })
let peer
const byNetwork = new Map()
const lookup = id => networkOf({ client }, id)
async function until(fn, description) {
  for (let n = 0; n < 150; n++) {
    if (await fn()) return
    await delay(100)
  }
  throw Error('Timed out waiting for ' + description)
}
try {
  peer = await login('portalpeer')
  await client.startClient()
  await until(() => client.isInitialSyncComplete(), 'sync')
  for (const [i, key] of STACK_NETWORKS.entries()) {
    let room = client.getRooms().find(r => lookup(r.roomId) === key)
    if (!room) {
      const { room_id: id } = await client.createRoom({
        name: '本机模拟 · ' + networkName(key), preset: 'private_chat', invite: [peerId],
        initial_state: [{
          type: i % 2 ? 'm.bridge' : 'uk.half-shot.bridge', state_key: 'test-' + key,
          content: { bridgebot: peerId, protocol: { id: protocols[key], displayname: networkName(key) } },
        }],
      })
      await peer('POST', 'join/' + encodeURIComponent(id), {})
      await until(() => client.getRoom(id)?.getJoinedMemberCount() === 2, 'join ' + key)
      room = client.getRoom(id)
    }
    const id = room.roomId
    assert.equal(lookup(id), key)
    byNetwork.set(key, id)
    const out = '消息收发测试 · ' + networkName(key)
    const inbound = '收到本机测试消息 ✓'
    const sent = await client.sendTextMessage(id, out)
    const base = 'rooms/' + encodeURIComponent(id)
    const wire = await peer('GET', base + '/event/' + encodeURIComponent(sent.event_id))
    assert.equal(wire.content.body, out)
    const reply = await peer('PUT', base + '/send/m.room.message/' + randomUUID(), { msgtype: 'm.text', body: inbound })
    await until(() => room.findEventById(reply.event_id), 'reply ' + key)
    const messages = projectMessages(room, auth.user_id)
    assert.ok(messages.some(m => m.mine && m.body === out && m.id === sent.event_id))
    assert.ok(messages.some(m => !m.mine && m.body === inbound && m.id === reply.event_id))
  }
  const rooms = projectRooms(client, new Map())
  for (const [name, id] of byNetwork) {
    assert.deepEqual(filterChats(rooms, 'net:' + name, lookup).map(r => r.id), [id])
  }
  assert.deepEqual(new Set(filterChats(rooms, '网络:电报 net:wa net:x -net:tg', lookup).map(r => r.id)),
    new Set([byNetwork.get('whatsapp'), byNetwork.get('twitter')]))
  console.log('PASS · 10 simulated protocol labels · two-way Matrix messages · 10 filters + aliases and exclusions')
} finally {
  await Promise.all([client.logout(true), peer?.('POST', 'logout', {})])
}
