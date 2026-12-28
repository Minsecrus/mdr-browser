import {
  ClientEvent,
  EventStatus,
  EventTimeline,
  EventType,
  HttpApiEvent,
  KnownMembership,
  MatrixEventEvent,
  MsgType,
  Preset,
  RelationType,
  RoomEvent,
  RoomMemberEvent,
  SyncState,
  Visibility,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk'
import { Feature, ServerSupport } from 'matrix-js-sdk/lib/feature.js'
import {
  acquireSessionLock,
  closeSession,
  loginSession,
  openSession,
  renameLegacyDevice,
  storedSession,
} from './engine-session'
import { oauthSession, type OAuthServer } from './engine-oauth'
import { annotations, messageActions, messageContent, projectMessages, projectRooms } from './engine-timeline'
import { avatarBlob, mediaBlob, pictureBlob, uploadFile } from './engine-media'
import type { Message, RoomInfo, Session } from './model'

export type { Message, RoomInfo, Session } from './model'

function replyContent(id?: string) {
  if (!id) return {}
  if (!id.startsWith('$')) throw new Error('请等待原消息发送成功')
  return { 'm.relates_to': { 'm.in_reply_to': { event_id: id } } }
}

const syncLabels: Record<SyncState, string> = {
  [SyncState.Prepared]: '在线',
  [SyncState.Syncing]: '在线',
  [SyncState.Error]: '离线',
  [SyncState.Stopped]: '未连接',
  [SyncState.Catchup]: '正在同步',
  [SyncState.Reconnecting]: '正在重连',
}

export class MatrixEngine {
  client: MatrixClient | null = null
  status = '未连接'
  get userId() {
    return this.client?.getUserId() ?? ''
  }

  private busy = false
  private database = ''
  private unlock?: () => Promise<void>
  private scheduled = false
  private expired = false
  private reads = new Map<string, string>()
  private typists = new Map<string, Set<string>>()
  private requireEncryption = new Set<string>()
  private management = new Map<string, string>()
  private changingMessages = new WeakSet<MatrixEvent>()

  constructor(
    private change: () => void,
    private notify: (text: string) => void,
  ) {}

  restore(device?: Session): Promise<boolean> {
    return this.connect(device ? async () => device : storedSession, false)
  }

  async login(server: string, user: string, password: string) {
    await this.connect(() => loginSession(server, user, password), true)
  }

  async authorize(server: OAuthServer, signal: AbortSignal) {
    await this.connect(() => oauthSession(server, signal), true)
  }

  private async connect(getSession: () => Promise<Session | null>, fresh: boolean) {
    if (this.busy || this.client) throw new Error('请先退出当前 Matrix 会话')
    this.busy = true
    try {
      const session = await getSession()
      if (!session) return false
      this.unlock = await acquireSessionLock(session.database)
      const client = await openSession(session, fresh)
      this.database = session.database
      this.client = client
      this.status = '正在同步'
      this.expired = false
      this.subscribe(client)
      await client.startClient({ initialSyncLimit: 30, disablePresence: true })
      if (!fresh) void renameLegacyDevice(client)
      this.change()
      return true
    } catch (error) {
      this.client?.stopClient()
      this.client = null
      this.status = '未连接'
      throw error
    } finally {
      if (!this.client) await this.unlock?.()
      this.busy = false
    }
  }

  private subscribe(client: MatrixClient) {
    // A sync can contain thousands of updates. Coalesce them for the renderer
    // and never let an old client's callbacks modify a new session.
    const redraw = () => {
      if (this.scheduled || this.client !== client) return
      this.scheduled = true
      window.setTimeout(() => {
        this.scheduled = false
        if (this.client === client) this.change()
      }, 40)
    }
    client.on(ClientEvent.Sync, (state) => {
      if (this.client !== client || this.expired) return
      const next = syncLabels[state]
      if (this.status !== next) {
        this.status = next
        redraw()
      }
    })
    client.on(HttpApiEvent.SessionLoggedOut, () => {
      if (this.client !== client || this.expired) return
      this.expired = true
      this.status = '会话已过期'
      this.notify('请退出后重新登录 Matrix')
      redraw()
    })
    client.on(ClientEvent.Room, redraw)
    client.on(ClientEvent.AccountData, redraw)
    client.on(RoomEvent.Timeline, redraw)
    client.on(RoomEvent.TimelineReset, redraw)
    client.on(RoomEvent.LocalEchoUpdated, redraw)
    client.on(RoomEvent.MyMembership, redraw)
    client.on(RoomEvent.Name, redraw)
    client.on(RoomEvent.Receipt, redraw)
    client.on(RoomEvent.Redaction, redraw)
    client.on(RoomMemberEvent.Membership, redraw)
    client.on(RoomMemberEvent.Typing, (_, member) => {
      if (this.client !== client || member.userId === this.userId) return
      // No need to traverse a public room's entire membership on every paint.
      const list = this.typists.get(member.roomId) ?? new Set<string>()
      if (member.typing) list.add(member.userId)
      else list.delete(member.userId)
      if (list.size) this.typists.set(member.roomId, list)
      else this.typists.delete(member.roomId)
      redraw()
    })
    client.on(MatrixEventEvent.Decrypted, redraw)
    client.on(MatrixEventEvent.Replaced, redraw)
  }

  async logout() {
    if (this.busy) throw new Error('会话操作尚未完成，请稍后再试')
    if (!this.client) return
    this.busy = true
    try {
      await closeSession(this.client, this.database, this.notify)
      this.client = null
      this.status = '未连接'
      this.database = ''
      this.reads.clear()
      this.typists.clear()
      this.requireEncryption.clear()
      this.management.clear()
      await this.unlock?.()
      this.change()
    } finally {
      this.busy = false
    }
  }

  rooms(): RoomInfo[] {
    return this.client ? projectRooms(this.client, this.typists) : []
  }

  messages(roomId: string): Message[] {
    const room = this.client?.getRoom(roomId)
    if (!room || room.getMyMembership() !== KnownMembership.Join) return []
    const events = room.getLiveTimeline().getEvents()
    for (const event of events) {
      if (event.shouldAttemptDecryption()) void this.client!.decryptEventIfNeeded(event).catch(() => {})
    }
    return projectMessages(room, this.userId)
  }

  private active() {
    if (!this.client || this.busy || this.expired) throw new Error('Matrix 会话尚未就绪')
    return this.client
  }

  private joined(roomId: string) {
    const client = this.active()
    const room = client.getRoom(roomId)
    // SDK send APIs accept an unknown room ID and then cannot consult its
    // encryption state. Block sends until /sync supplied the complete room.
    if (!room || room.getMyMembership() !== KnownMembership.Join || !client.getCrypto()) {
      throw new Error('尚未同步此房间，请稍后再试')
    }
    if (this.requireEncryption.has(roomId) && !room.hasEncryptionStateEvent()) {
      throw new Error('正在等待房间加密状态，暂时无法发送')
    }
    const bot = this.management.get(roomId)
    if (bot && !isManagementRoom(room, this.userId, bot)) {
      throw new Error('管理对话的成员或隐私设置已改变，请从网络与网桥重新打开')
    }
    return { client, room }
  }

  async send(roomId: string, text: string, replyTo?: string) {
    if (!text.trim()) throw new Error('消息不能为空')
    const { client } = this.joined(roomId)
    await client.sendMessage(roomId, { msgtype: MsgType.Text, body: text, ...replyContent(replyTo) })
  }

  async edit(roomId: string, eventId: string, text: string) {
    if (!text.trim()) throw new Error('消息不能为空')
    await this.changeMessage(roomId, eventId, text)
  }

  async redact(roomId: string, eventId: string) {
    await this.changeMessage(roomId, eventId)
  }

  private async changeMessage(roomId: string, eventId: string, text?: string) {
    const { client, room } = this.joined(roomId)
    const event = room.findEventById(eventId)
    if (!event || this.changingMessages.has(event)) throw new Error('消息不存在或正在更新')
    const actions = messageActions(room, event, this.userId)
    if (text === undefined ? !actions.canRedact : !actions.canEdit)
      throw new Error(text === undefined ? '无法撤回这条消息' : '无法编辑这条消息')

    const txnId = client.makeTxnId()
    this.changingMessages.add(event)
    try {
      if (text !== undefined) {
        // Always replace the original event. Replies and other relations
        // remain on that event, outside the replacement content.
        await client.sendMessage(
          roomId,
          {
            msgtype: MsgType.Text,
            body: '* ' + text,
            'm.new_content': { msgtype: MsgType.Text, body: text },
            'm.relates_to': { rel_type: RelationType.Replace, event_id: eventId },
          },
          txnId,
        )
      } else {
        const support = client.canSupport.get(Feature.RelationBasedRedactions)
        const options =
          support === ServerSupport.Stable || support === ServerSupport.Unstable
            ? { with_rel_types: [RelationType.Replace] }
            : undefined
        const sending = client.redactEvent(roomId, eventId, txnId, options)
        // Chronological pending events don't mark the target locally. Do it
        // here so previews and quotes hide the text until the sync arrives.
        const pending = room.getEventForTxnId(txnId)
        if (pending && !event.isRedacted()) event.markLocallyRedacted(pending)
        const { event_id: redactionId } = await sending
        // The SDK undoes the redaction when its echo arrived before this
        // answer and without a transaction ID. Apply it again.
        const redaction = room.findEventById(redactionId)
        if (redaction && !event.isRedacted()) {
          event.makeRedacted(redaction, room)
          this.change()
        }
      }
    } catch (error) {
      // Remove only this failed local echo. The SDK reselects the previous
      // edit, and a concurrent redaction from /sync must stay in effect.
      const pending = room.getEventForTxnId(txnId)
      if (pending && event.localRedactionEvent() === pending) event.unmarkLocallyRedacted()
      if (pending?.status === EventStatus.NOT_SENT) client.cancelPendingEvent(pending)
      throw error
    } finally {
      this.changingMessages.delete(event)
    }
  }

  /** `uploaded` runs right before the message appears in the timeline. */
  async sendFile(roomId: string, file: File, replyTo?: string, uploaded?: (key: string) => void) {
    const { client, room } = this.joined(roomId)
    const reply = replyContent(replyTo)
    const content = await uploadFile(client, room, file)
    if (this.joined(roomId).client !== client) throw new Error('会话已更改')
    uploaded?.('file' in content ? content.file.url : content.url)
    await client.sendMessage(roomId, { ...content, ...reply })
  }

  media(roomId: string, eventId: string) {
    return this.load(roomId, eventId, mediaBlob)
  }

  /** Small enough for the timeline. */
  picture(roomId: string, eventId: string) {
    return this.load(roomId, eventId, pictureBlob)
  }

  private async load(roomId: string, eventId: string, get: typeof mediaBlob): Promise<Blob> {
    const { client, room } = this.joined(roomId)
    const event = room.findEventById(eventId)
    if (!event || event.isRedacted() || (event.replacingEvent() && !messageContent(event).edited))
      throw new Error('找不到附件')
    const blob = await get(client, event)
    if (this.client !== client) throw new Error('会话已更改')
    if (event.isRedacted()) throw new Error('附件已撤回')
    return blob
  }

  async avatar(mxc: string): Promise<Blob> {
    const client = this.active()
    const blob = await avatarBlob(client, mxc)
    if (this.client !== client) throw new Error('会话已更改')
    return blob
  }

  async retry(roomId: string, eventId: string) {
    const { client, room } = this.joined(roomId)
    const event = room.findEventById(eventId)
    if (event?.getSender() !== this.userId || event.status !== EventStatus.NOT_SENT)
      throw new Error('消息无法重试')
    await client.resendEvent(event, room)
  }

  async react(roomId: string, eventId: string, emoji: string) {
    const { client, room } = this.joined(roomId)
    if (!eventId.startsWith('$') || !emoji || emoji.length > 64) throw new Error('消息尚未发送或表情无效')
    const reactions = annotations(room, eventId).find(([key]) => key === emoji)?.[1]
    const mine = reactions && [...reactions].find((event) => event.getSender() === this.userId)
    if (mine) {
      if (mine.getId()?.startsWith('$')) await client.redactEvent(roomId, mine.getId()!)
      return
    }
    await client.sendEvent(roomId, EventType.Reaction, {
      'm.relates_to': { rel_type: RelationType.Annotation, event_id: eventId, key: emoji },
    })
  }

  async read(roomId: string) {
    const { client, room } = this.joined(roomId)
    const last = room
      .getLiveTimeline()
      .getEvents()
      .findLast((e) => !e.status && e.getId()?.startsWith('$'))
    const id = last?.getId()
    if (!id || !last || this.reads.get(roomId) === id || room.hasUserReadEvent(this.userId, id)) return
    this.reads.set(roomId, id)
    try {
      await client.setRoomReadMarkers(roomId, id, last)
    } catch (error) {
      if (this.client === client && this.reads.get(roomId) === id) this.reads.delete(roomId)
      throw error
    }
  }

  async typing(roomId: string, isTyping: boolean) {
    await this.joined(roomId).client.sendTyping(roomId, isTyping, 7_000)
  }

  async history(roomId: string) {
    const { client, room } = this.joined(roomId)
    const timeline = room.getLiveTimeline()
    if (!timeline.getPaginationToken(EventTimeline.BACKWARDS)) {
      this.notify('已经到达最早的消息')
      return
    }
    await client.paginateEventTimeline(timeline, { backwards: true, limit: 50 })
    if (this.client === client) this.change()
  }

  async join(roomIdOrAlias: string) {
    const client = this.active()
    const target = roomIdOrAlias.trim()
    if (!/^[!#][^\s]+$/.test(target)) throw new Error('请输入以 # 或 ! 开头的房间别名或 ID')
    const inviter = client.getRoom(target)?.getDMInviter()
    const room = await client.joinRoom(target)
    if (inviter) await this.markDirect(client, inviter, room.roomId)
    return this.waitForRoom(client, room.roomId)
  }

  async decline(roomId: string) {
    const client = this.active()
    if (client.getRoom(roomId)?.getMyMembership() !== KnownMembership.Invite) throw new Error('邀请已失效')
    await client.leave(roomId)
  }

  async invite(roomId: string, userId: string) {
    if (this.management.has(roomId)) throw new Error('网桥管理对话不能邀请其他成员')
    await this.joined(roomId).client.invite(roomId, userId.trim())
  }

  async createRoom(name: string) {
    if (!name.trim()) throw new Error('请填写群聊名称')
    return this.create(this.active(), true, name.trim())
  }

  async createDm(userId: string) {
    return this.direct(userId.trim(), true)
  }

  /** Only for explicit bridge management. Never send setup messages automatically. */
  async sendManagementDm(userId: string) {
    const client = this.active()
    const bot = userId.trim()
    const id = await this.direct(bot, false)
    const room = client.getRoom(id)
    if (client !== this.client || !room || !isManagementRoom(room, this.userId, bot)) {
      throw new Error('请核对管理对话成员和隐私设置')
    }
    this.management.set(id, bot)
    return id
  }

  private async direct(userId: string, encrypted: boolean) {
    const client = this.active()
    if (!/^@[^:\s]+:\S+$/.test(userId) || userId === this.userId) throw new Error('请填写对方完整的 Matrix ID')
    const candidates = client.getAccountData(EventType.Direct)?.getContent()[userId]
    if (Array.isArray(candidates)) {
      for (const id of candidates) {
        const room = client.getRoom(id)
        if (!room || room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom()) continue
        const suitable = encrypted ? isPrivatePair : isManagementRoom
        if (!suitable(room, this.userId, userId)) continue
        const secured = room.hasEncryptionStateEvent() || (await client.getCrypto()!.isEncryptionEnabledInRoom(id))
        if (this.client !== client) throw new Error('会话已更改')
        if (encrypted === secured && suitable(room, this.userId, userId)) return id as string
      }
    }
    return this.create(client, encrypted, undefined, userId)
  }

  private async create(client: MatrixClient, encrypted: boolean, name?: string, peer?: string) {
    if (this.client !== client) throw new Error('会话已更改')
    const { room_id: id } = await client.createRoom({
      name,
      visibility: Visibility.Private,
      preset: Preset.PrivateChat,
      is_direct: !!peer,
      invite: peer ? [peer] : [],
      initial_state: encrypted
        ? [
            {
              type: EventType.RoomEncryption,
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' },
            },
          ]
        : [],
    })
    if (this.client !== client) throw new Error('会话已更改')
    if (encrypted) this.requireEncryption.add(id)
    if (peer) await this.markDirect(client, peer, id)
    return this.waitForRoom(client, id, peer)
  }

  private async markDirect(client: MatrixClient, userId: string, roomId: string) {
    if (this.client !== client) return
    const direct = client.getAccountData(EventType.Direct)?.getContent() ?? {}
    const previous = Array.isArray(direct[userId]) ? direct[userId] : []
    if (previous.includes(roomId)) return
    await client
      .setAccountDataRaw(EventType.Direct, { ...direct, [userId]: [...previous, roomId] })
      .catch(() => this.notify('会话已建立，私聊分类暂时无法同步'))
  }

  private async waitForRoom(client: MatrixClient, id: string, peer?: string) {
    // /join and /createRoom can finish before /sync. Never treat a partially
    // populated room returned by /join as ready for sending. In a new DM,
    // the sync containing our join can precede the invite by another sync.
    for (let n = 0; n < 80; n++) {
      if (this.client !== client) throw new Error('会话已更改')
      const room = client.getRoom(id)
      if (
        room?.getMyMembership() === KnownMembership.Join &&
        (!peer || isPrivatePair(room, this.userId, peer)) &&
        (!this.requireEncryption.has(id) || room.hasEncryptionStateEvent())
      ) {
        this.change()
        return id
      }
      await new Promise((resolve) => window.setTimeout(resolve, 120))
    }
    throw new Error('服务器已接受请求，等待同步后可从会话列表打开')
  }
}

function isPrivatePair(room: Room, me: string, peer: string) {
  const members = room.getMembers()
  return (
    members.length === 2 &&
    room.getJoinedMemberCount() <= 2 &&
    members.some((m) => m.userId === peer && (m.membership === 'join' || m.membership === 'invite')) &&
    members.some((m) => m.userId === me && m.membership === 'join') &&
    room.getHistoryVisibility() !== 'world_readable' &&
    room.getJoinRule() === 'invite'
  )
}

function isManagementRoom(room: Room, me: string, bot: string) {
  return (
    room.getCreator() === me &&
    !room.hasEncryptionStateEvent() &&
    !room.currentState.getStateEvents('m.bridge').length &&
    !room.currentState.getStateEvents('uk.half-shot.bridge').length &&
    isPrivatePair(room, me, bot)
  )
}
