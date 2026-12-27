import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const port = Number(process.env.MDR_MATRIX_TEST_PORT ?? 18008)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid test port')
export const host = '127.0.0.1:' + port
export const homeserver = 'http://' + host
export const password = 'Mdr_Demo_2026!'
export const users = {
  lin: '林澈', qiao: '乔安', lu: '陆知遥', yue: '月白', chen: '陈一川', zoe: 'Zoë',
}
const mxid = id => '@' + id + ':' + host
const esc = encodeURIComponent
const data = [
  { name: '棱镜 · 加密讨论', participants: ['lin', 'qiao'], encrypted: true },
  { participants: ['lin', 'zoe'], posts: [
    ['zoe', '在旧书店找到一本摄影集，封面跟你说的那张很像。'],
    ['lin', '等下次见面带给我看看吧！'],
  ] },
  { name: '周日放映室', participants: ['lin', 'zoe', 'lu'], posts: [
    ['lu', '周日还是老地方吗？'],
    ['zoe', '对，七点半开场。记得带上上次的相机 📷'],
  ] },
  { participants: ['lin', 'chen'], posts: [
    ['chen', '数据已经整理好了。'],
    ['lin', '辛苦！我把图例也补一下。'],
    ['chen', '用上周讨论的那套颜色就好。'],
  ] },
  { name: '行走计划 · 徽州', participants: ['lin', 'chen', 'qiao', 'yue'], posts: [
    ['yue', '第一站定在渔梁坝吧，清晨光线最好。'],
    ['qiao', '我带了两卷黑白胶卷。'],
    ['chen', '还差一份徒步路线，我晚点画在地图上。'],
    ['lin', '好，我们周六早上见 🌿'],
  ] },
  { name: '深空读书会', participants: ['lin', 'lu', 'yue'], posts: [
    ['lu', '下周读第三章，先从星团的距离估计开始。'],
    ['lin', '第五页的图好漂亮。'],
    ['yue', '那张是猎户座星云，原图里还能看到暗星云的轮廓。'],
  ] },
  { participants: ['lin', 'qiao'], posts: [
    ['lin', '周五的工作坊我来帮忙布置。'],
    ['qiao', '太好了，给你留一张靠窗的桌子 ☕'],
  ] },
  { name: '白昼设计室', participants: ['lin', 'qiao', 'lu', 'zoe'], posts: [
    ['qiao', '刚看到你昨天留的批注，封面我又试了一版。'],
    ['lu', '左上角多留一点空白，可能会更透气。'],
    ['lin', '我也喜欢第二版，标题小一点，画面就有呼吸感了。'],
    ['qiao', '嗯，底色换成了淡紫，正文还是用深灰。'],
    ['zoe', '在小屏上试过吗？'],
    ['lin', '试过了，窄屏时会自动收起目录。'],
    ['lu', '那我把剩下的两张插画补上 ✨'],
    ['qiao', '下午三点一起看最终版吧。'],
  ] },
]

async function call(method, path, body, token) {
  const res = await fetch(homeserver + '/_matrix/client/v3/' + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await res.json()
  if (!res.ok) throw Error(method + ' ' + path + ' ' + res.status + ': ' + result.error)
  return result
}
export async function login(id) {
  const auth = await call('POST', 'login', {
    type: 'm.login.password', identifier: { type: 'm.id.user', user: id },
    password, initial_device_display_name: 'MDR local test fixture',
  })
  if (auth.user_id !== mxid(id)) throw Error('Unexpected user ID')
  return (method, path, body) => call(method, path, body, auth.access_token)
}
export async function seed() {
  const api = {}
  const direct = {}
  for (const [id, displayname] of Object.entries(users)) {
    api[id] = await login(id)
    await api[id]('PUT', 'profile/' + esc(mxid(id)) + '/displayname', { displayname })
  }
  try {
    for (const { name, participants, posts, encrypted } of data) {
      const peers = participants.slice(1)
      const room = await api.lin('POST', 'createRoom', {
        name, invite: peers.map(mxid), preset: 'private_chat', is_direct: !name,
        initial_state: encrypted ? [{
          type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' },
        }] : [],
      })
      const rid = esc(room.room_id)
      for (const id of peers) await api[id]('POST', 'join/' + rid, {})
      if (!name) direct[mxid(peers[0])] = [room.room_id]
      const events = []
      for (const [sender, body] of posts ?? []) {
        const event = await api[sender]('PUT', 'rooms/' + rid + '/send/m.room.message/' + randomUUID(), { msgtype: 'm.text', body })
        events.push(event.event_id)
      }
      if (events.length > 6) {
        for (const [sender, key] of [['lu', '👍'], ['qiao', '💜'], ['zoe', '💜']]) {
          await api[sender]('PUT', 'rooms/' + rid + '/send/m.reaction/' + randomUUID(), {
            'm.relates_to': { rel_type: 'm.annotation', event_id: events[2], key },
          })
        }
      }
      console.log(name ?? users[peers[0]], room.room_id)
    }
    await api.lin('PUT', 'user/' + esc(mxid('lin')) + '/account_data/m.direct', direct)
    await delay(500)
    const test = await api.lin('GET', 'sync?timeout=0')
    if (Object.keys(test.rooms.join).length !== data.length) throw Error('Some rooms did not sync')
  } finally {
    await Promise.all(Object.values(api).map(send => send('POST', 'logout', {})))
  }
}
