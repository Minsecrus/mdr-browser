// Run with node --test tests/matrix-filters.test.mjs (Node.js with built-in TS support).
import assert from 'node:assert/strict'
import test from 'node:test'
import { filterChats, filterMessages } from '../src/pages/matrix/filters.ts'

const rooms = [
  { id: 'a', name: 'Éva 林', preview: '周会 10:30', direct: true, unread: 2, mentions: 0 },
  { id: 'b', name: '读书 小组', preview: 'Éva 发来论文', direct: false, unread: 0, mentions: 1 },
  { id: 'c', name: '周会', preview: '读书 线上 小组', direct: false, unread: 0, mentions: 0 },
]
const chats = (query) =>
  filterChats(rooms, query, (id) => ({ a: 'telegram', b: 'signal', c: 'matrix' })[id]).map((r) => r.id)
const start = new Date(2024, 1, 29).getTime()
const next = new Date(2024, 2, 1).getTime()
const messages = [
  { id: 1, name: 'Éva 林', sender: '@eva:example.org', body: '周会 10:30', time: start - 1 },
  {
    id: 2,
    name: 'Bob 李',
    sender: '@bob:example.org',
    body: '周会照片',
    file: { name: 'First Day.PNG' },
    time: start,
  },
  {
    id: 3,
    name: '我',
    mine: true,
    sender: '@me:matrix.test',
    body: '论文',
    file: { name: '初稿.pdf' },
    time: next - 1,
  },
  { id: 4, name: 'Éva 林', sender: '@eva:example.org', body: '参与周会', time: next },
]
const search = (query) => filterMessages(messages, query).map((m) => m.id)

test('同类网络和房间取并集，状态取交集，排除项优先', () => {
  assert.deepEqual(chats('net:TELE network:signal'), ['a', 'b'])
  assert.deepEqual(chats('net:tg net:signal !network:telegram'), ['b'])
  assert.deepEqual(chats('in:小组 in:周会 -is:read'), ['b'])
  assert.deepEqual(chats('is:unread is:dm'), ['a'])
  assert.deepEqual(chats('is:unread is:group'), ['b'])
  assert.deepEqual(chats('is:read'), ['c'])
  assert.deepEqual(chats('is:typo'), [])
})

test('普通词可横跨名称和预览，带引号的词保留空格，冒号和全角符号无需转义', () => {
  assert.deepEqual(chats('eva'), ['a', 'b'])
  assert.deepEqual(chats('ÉVA 周会 10:30'), ['a'])
  assert.deepEqual(chats('读书 小组'), ['b', 'c'])
  assert.deepEqual(chats('"读书 小组"'), ['b'])
  assert.deepEqual(chats('in:"读书 小组" -net:tg'), ['b'])
  assert.deepEqual(chats('房间：“读书 小组” 状态：未读'), ['b'])
  assert.deepEqual(chats('网络：电报 -状态：群聊'), ['a'])
  assert.deepEqual(chats('周会 -10:30'), ['c'])
  assert.deepEqual(chats('周会 from:eva has:file'), ['a', 'c'])
})

test('按发件人、文件名和正文筛选，支持排除附件和自己的消息', () => {
  assert.deepEqual(search('from:"Eva 林" 周会'), [1, 4])
  assert.deepEqual(search('from:@eva:example.org 10:30'), [1])
  assert.deepEqual(search('has:file -from:me'), [2])
  assert.deepEqual(search('来自：我 含：文件 文件名：初稿'), [3])
  assert.deepEqual(search('filename:"first day.png" 周会'), [2])
  assert.deepEqual(search('周会 !has:file'), [1, 4])
  assert.deepEqual(search('from:bob from:me -filename:png'), [3])
  assert.deepEqual(search('初稿.pdf'), [3])
})

test('使用本地日历，包含起始日期并排除截止日期，拒绝无效日期', () => {
  assert.deepEqual(search('after:2024-02-29 before:2024-03-01'), [2, 3])
  assert.deepEqual(search('before:2024-02-29'), [1])
  assert.deepEqual(search('自：2024-03-01'), [4])
  assert.deepEqual(search('after:2025-02-29'), [])
  assert.deepEqual(search('before:2024-02-30'), [])
})

test('未指定网络时不查询网络，空查询保留顺序，结果可独立排序', () => {
  const filtered = filterChats(rooms, 'is:group', () => assert.fail('unexpected network lookup'))
  assert.deepEqual(
    filtered.map((r) => r.id),
    ['b', 'c'],
  )
  assert.deepEqual(chats('   '), ['a', 'b', 'c'])
  const result = filterMessages(messages, '')
  result.reverse()
  assert.deepEqual(
    messages.map((m) => m.id),
    [1, 2, 3, 4],
  )
})

test('跨会话搜索只把房间操作符用于会话列表，正文词可以只在历史中出现', () => {
  const query = 'net:signal in:“读书 小组” is:group 周会 from:bob -论文'
  const scope = filterChats(rooms, query, () => 'signal', true)
  assert.deepEqual(
    scope.map((r) => r.id),
    ['b'],
  )
  assert.deepEqual(search(query), [2])
})
