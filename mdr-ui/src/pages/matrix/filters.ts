/**
 * Adapted from Rave's frontend/src/lib/chatFilter.ts (MIT).
 * Copyright (c) 2024 c0h1b4, 2026 the Rav contributors,
 * 2026 Sensnology AB, Henrik Ekblad and the Rave contributors.
 *
 * Pure local search. Resolve network labels only for network: queries and
 * parse the dates and groups once per keystroke, outside the timeline loop.
 */
import type { Message, RoomInfo } from './model'

const operators = new Map([
  ['network', 'network'],
  ['net', 'network'],
  ['网络', 'network'],
  ['is', 'is'],
  ['状态', 'is'],
  ['in', 'in'],
  ['房间', 'in'],
  ['from', 'from'],
  ['来自', 'from'],
  ['has', 'has'],
  ['含', 'has'],
  ['filename', 'filename'],
  ['文件名', 'filename'],
  ['after', 'after'],
  ['自', 'after'],
  ['before', 'before'],
  ['早于', 'before'],
])
const alternatives = new Set(['network', 'in', 'from', 'filename'])
const messageOps = new Set(['from', 'has', 'filename', 'before', 'after'])
const networkAliases = new Map([
  ['tg', 'telegram'],
  ['电报', 'telegram'],
  ['wa', 'whatsapp'],
  ['ig', 'instagram'],
  ['fb', 'facebook'],
  ['google messages', 'gmessages'],
  ['x', 'twitter'],
  ['矩阵', 'matrix'],
])

// Fold full-width Latin letters and accents while keeping non-Latin marks.
const fold = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')

/** Keep quoted segments intact, including in:"Family group" and in:“读书 小组”. */
function words(query: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  for (const ch of query.normalize('NFKC').replace(/[“”「」]/g, '"')) {
    if (ch === '"') quoted = !quoted
    if (!quoted && /\s/.test(ch)) {
      if (current) tokens.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)
  return tokens
}

function midnight(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  // Reject invalid dates such as 2025-02-29 instead of silently rolling into March.
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : NaN
}

interface Term {
  op: string
  value: string
  date?: number
}

function parse(query: string, messages: boolean, operatorsOnly = false) {
  const groups: Term[][] = []
  const exclude: Term[] = []
  const byOp = new Map<string, Term[]>()
  for (const token of words(query)) {
    const negated = token.length > 1 && (token.startsWith('-') || token.startsWith('!'))
    const bare = negated ? token.slice(1) : token
    const colon = bare.indexOf(':')
    const key = colon > 0 ? operators.get(bare.slice(0, colon).toLowerCase()) : undefined
    const parameter =
      key &&
      bare
        .slice(colon + 1)
        .replace(/^"|"$/g, '')
        .trim()
    const op = key && parameter ? key : 'text'
    if (operatorsOnly && op === 'text') continue
    if (op !== 'text' && messageOps.has(op) !== messages) continue
    const value = fold(parameter || bare.replace(/^"|"$/g, ''))
    if (!value) continue
    const term: Term = { op, value }
    if (op === 'after' || op === 'before') term.date = midnight(value)
    if (op === 'network') term.value = networkAliases.get(value) ?? value
    if (negated) {
      exclude.push(term)
    } else if (alternatives.has(op)) {
      const group = byOp.get(op)
      if (group) group.push(term)
      else byOp.set(op, [term])
    } else {
      groups.push([term])
    }
  }
  // "net:telegram net:signal" accepts either, while "is:unread is:dm" needs both.
  groups.push(...byOp.values())
  return (matches: (term: Term) => boolean) =>
    !exclude.some(matches) && groups.every((group) => group.some(matches))
}

function matchesState(room: RoomInfo, value: string) {
  const unread = room.unread > 0 || room.mentions > 0
  switch (value) {
    case '未读':
    case 'unread':
      return unread
    case '已读':
    case 'read':
      return !unread
    case '群聊':
    case '群组':
    case 'group':
    case 'groups':
      return !room.direct
    case '私聊':
    case 'dm':
    case 'direct':
    case 'person':
    case 'people':
      return room.direct
    default:
      return false
  }
}

/** In full-text search the room operators restrict scope, but the words target messages. */
export function filterChats(
  rooms: RoomInfo[],
  query: string,
  network: (roomId: string) => string,
  operatorsOnly = false,
): RoomInfo[] {
  if (!query.trim()) return rooms.slice()
  const keep = parse(query, false, operatorsOnly)
  return rooms.filter((room) => {
    let title: string | undefined
    let preview: string | undefined
    let service: string | undefined
    return keep(({ op, value }) => {
      switch (op) {
        case 'network':
          return (service ??= fold(network(room.id) || 'matrix')).startsWith(value)
        case 'is':
          return matchesState(room, value)
        case 'in':
          return (title ??= fold(room.name)).includes(value)
        default:
          return (
            (title ??= fold(room.name)).includes(value) || (preview ??= fold(room.preview)).includes(value)
          )
      }
    })
  })
}

/** after: includes local midnight, before: excludes it. Dates are YYYY-MM-DD. */
export function filterMessages(messages: Message[], query: string): Message[] {
  if (!query.trim()) return messages.slice()
  const keep = parse(query, true)
  return messages.filter((message) => {
    let body: string | undefined
    let filename: string | undefined
    return keep(({ op, value, date }) => {
      switch (op) {
        case 'from':
          if (value === 'me' || value === '我') return message.mine
          return fold(message.sender).includes(value) || fold(message.name).includes(value)
        case 'has':
          return (value === 'file' || value === '文件') && !!message.file
        case 'filename':
          return (filename ??= fold(message.file?.name ?? '')).includes(value)
        case 'after':
          return message.time >= date!
        case 'before':
          return message.time < date!
        default:
          return (
            (body ??= fold(message.body)).includes(value) ||
            (filename ??= fold(message.file?.name ?? '')).includes(value)
          )
      }
    })
  })
}
