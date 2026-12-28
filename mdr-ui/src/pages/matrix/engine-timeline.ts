import {
  EventStatus,
  EventType,
  KnownMembership,
  MatrixEvent,
  MsgType,
  NotificationCountType,
  RelationType,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk'
import type { Message, RoomInfo } from './model'

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const mxc = (value: unknown) => (text(value).startsWith('mxc://') ? text(value) : undefined)
const timestamp = (n: number) => (Number.isSafeInteger(n) && n > 0 && n <= 8.64e15 ? n : 0)

function visible(event: MatrixEvent) {
  return (
    !!event.getId() &&
    !event.isState() &&
    event.status !== EventStatus.CANCELLED &&
    !event.isRelation(RelationType.Replace) &&
    [EventType.RoomMessage, EventType.RoomMessageEncrypted, EventType.Sticker].includes(
      event.getType() as EventType,
    )
  )
}

function locked(event: MatrixEvent) {
  return event.isDecryptionFailure() || event.getType() === EventType.RoomMessageEncrypted
}

// The SDK orders replacements, including backfilled and local events. A server
// can also bundle an edit before it has been decrypted or validated.
export function messageContent(event: MatrixEvent) {
  const edit = event.replacingEvent()
  if (
    edit &&
    !event.isRedacted() &&
    !edit.isRedacted() &&
    edit.getSender() === event.getSender() &&
    edit.getType() === event.getType() &&
    edit.isRelation(RelationType.Replace) &&
    edit.getRelation()?.event_id === event.getId() &&
    (!event.isEncrypted() || edit.isEncrypted() || edit.status) &&
    edit.status !== EventStatus.NOT_SENT &&
    edit.status !== EventStatus.CANCELLED &&
    typeof edit.getOriginalContent()['m.new_content']?.body === 'string'
  )
    return { data: event.getContent(), edited: true }
  return { data: event.getOriginalContent(), edited: false }
}

export function messageActions(room: Room, event: MatrixEvent, me: string, { data } = messageContent(event)) {
  const status = event.getAssociatedStatus()
  const own =
    event.getSender() === me &&
    !!event.getId()?.startsWith('$') &&
    (!status || status === EventStatus.SENT) &&
    visible(event) &&
    !event.isRedacted()
  return {
    canEdit:
      own &&
      !locked(event) &&
      (!event.isEncrypted() || room.hasEncryptionStateEvent()) &&
      event.getType() === EventType.RoomMessage &&
      event.getOriginalContent().msgtype === MsgType.Text &&
      data.msgtype === MsgType.Text &&
      room.maySendMessage(),
    canRedact: own && room.currentState.maySendEvent(EventType.RoomRedaction, me),
  }
}

function body(event: MatrixEvent, { data, edited } = messageContent(event)): string {
  if (event.isRedacted()) return '消息已撤回'
  if (locked(event)) return event.isDecryptionFailure() ? '暂时无法解密这条消息' : '正在解密…'
  const raw = text(data.body)
  // Strip Matrix's legacy quoted text only for actual replies. Ignore formatted_body.
  const separator = event.replyEventId && !edited && raw.startsWith('> ') ? raw.indexOf('\n\n') : -1
  return separator >= 0 ? raw.slice(separator + 2) : raw
}

function displayName(event: MatrixEvent) {
  return text(event.sender?.name) || text(event.getSender())
}

// Show the same picture as the room list. Leaving a room removes it from the
// member, so fall back to the one from the time of the message.
function portrait(room: Room, event: MatrixEvent) {
  const member = room.getMember(text(event.getSender()))
  return mxc((member?.membership === KnownMembership.Join ? member : event.sender)?.getMxcAvatarUrl())
}

const edge = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= 65535

function attachment(event: MatrixEvent, data: ReturnType<typeof messageContent>['data']): Message['file'] {
  if (!data.file?.url && !data.url) return
  if (
    event.getType() !== EventType.Sticker &&
    ![MsgType.File, MsgType.Image, MsgType.Video, MsgType.Audio].includes(data.msgtype as MsgType)
  )
    return
  return {
    name: (text(data.filename) || text(data.body) || 'attachment').replace(
      /[\\/\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,
      '_',
    ),
    type: text(data.info?.mimetype) || 'application/octet-stream',
    size: Number.isSafeInteger(data.info?.size) ? Math.max(0, data.info.size) : 0,
    key: text(data.file?.url ?? data.url),
    ...(edge(data.info?.w) && edge(data.info?.h) ? { width: data.info.w, height: data.info.h } : {}),
  }
}

export function annotations(room: Room, id: string) {
  return (
    room.relations
      .getChildEventsForEvent(id, RelationType.Annotation, EventType.Reaction)
      ?.getSortedAnnotationsByKey() ?? []
  )
}

export function projectMessages(room: Room, me: string): Message[] {
  const visibleEvents = room.getLiveTimeline().getEvents().filter(visible)
  // Avoid rescanning the entire membership for each receipt in large public rooms.
  let laterRead = false
  const messages: Message[] = []
  for (let i = visibleEvents.length - 1; i >= 0; i--) {
    const event = visibleEvents[i]
    const id = event.getId()!
    const sender = text(event.getSender())
    const mine = sender === me
    const content = messageContent(event)
    laterRead ||= room.getUsersReadUpTo(event).some((user) => user !== me)
    const sending = event.getAssociatedStatus()
    const status = event.isRedacted()
      ? 'deleted'
      : event.status === EventStatus.NOT_SENT
        ? 'failed'
        : sending && sending !== EventStatus.SENT
          ? 'sending'
          : locked(event)
            ? 'locked'
            : mine && laterRead
              ? 'read'
              : 'sent'
    const message: Message = {
      id,
      sender,
      name: displayName(event),
      avatar: portrait(room, event),
      mine,
      status,
      time: timestamp(event.getTs()),
      body: body(event, content),
      encrypted: event.isEncrypted(),
      edited: content.edited,
      ...messageActions(room, event, me, content),
      notice: content.data.msgtype === MsgType.Notice,
      reactions: [],
    }
    if (status !== 'deleted' && status !== 'locked') {
      message.file = attachment(event, content.data)
      const reply = text(event.replyEventId)
      if (reply) {
        const target = room.findEventById(reply)
        message.reply =
          target && visible(target)
            ? { id: reply, name: displayName(target), body: body(target).slice(0, 150) }
            : { id: reply, name: '', body: '较早的消息' }
      }
      for (const [emoji, reactions] of annotations(room, id)) {
        if (!text(emoji) || emoji.length > 64) continue
        const senders = new Set(Array.from(reactions, (reaction) => reaction.getSender()))
        if (senders.size) message.reactions.push({ emoji, count: senders.size, mine: senders.has(me) })
      }
    }
    messages.push(message)
  }
  return messages.reverse()
}

export function projectRooms(client: MatrixClient, typists: ReadonlyMap<string, Set<string>>): RoomInfo[] {
  const direct = new Set(
    Object.values(client.getAccountData(EventType.Direct)?.getContent() ?? {})
      .filter(Array.isArray)
      .flat(),
  )
  const rooms: RoomInfo[] = []
  for (const room of client.getVisibleRooms()) {
    const membership = room.getMyMembership()
    const invite = membership === KnownMembership.Invite
    if ((!invite && membership !== KnownMembership.Join) || room.isSpaceRoom()) continue
    const last = room.getLiveTimeline().getEvents().findLast(visible)
    const isDirect = room.getJoinedMemberCount() <= 2 && (direct.has(room.roomId) || !!room.getDMInviter())
    const preview = last ? body(last).slice(0, 180) : ''
    const avatar =
      room.getMxcAvatarUrl() || (isDirect ? room.getAvatarFallbackMember()?.getMxcAvatarUrl() : undefined)
    rooms.push({
      id: room.roomId,
      name: text(room.name) || room.roomId,
      preview: invite ? '邀请你加入会话' : preview,
      time: timestamp(last?.getTs() ?? room.getLastActiveTimestamp()),
      unread: room.getUnreadNotificationCount(),
      mentions: room.getUnreadNotificationCount(NotificationCountType.Highlight),
      encrypted: room.hasEncryptionStateEvent(),
      direct: isDirect,
      invite,
      members: room.getJoinedMemberCount(),
      typing: Array.from(typists.get(room.roomId) ?? [])
        .slice(0, 3)
        .map((id) => room.getMember(id))
        .map((m) => (m?.typing ? m.name : ''))
        .filter(Boolean)
        .join('、'),
      avatar: mxc(avatar),
    })
  }
  return rooms.sort((a, b) => b.time - a.time)
}
