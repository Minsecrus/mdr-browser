import { MatrixEngine } from './engine'
import { discardUnavailableSession, storedSessions } from './engine-session'
import { filterChats } from './filters'
import { Outbox, type Draft } from './outbox'
import { Pictures } from './pictures'
import { networkOf, type Network } from './networks-model'

const MAX_AVATARS = 256

export class Account {
  drafts = new Map<string, Draft>()
  pins = new Set<string>()
  avatars = new Map<string, Promise<string>>()
  pictures: Pictures
  outbox: Outbox
  constructor(
    readonly engine: MatrixEngine,
    changed: () => void,
  ) {
    this.pictures = new Pictures(engine)
    this.outbox = new Outbox(engine, (key, file) => this.pictures.sent(key, file), changed)
    try {
      const list = JSON.parse(localStorage.getItem('matrix.pins.' + engine.userId) || '[]')
      if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') this.pins.add(id)
    } catch {}
  }
  /** Resolves to an empty string if there is no usable picture. */
  avatar(mxc: string) {
    const url =
      this.avatars.get(mxc) ??
      this.engine
        .avatar(mxc)
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => '')
    // Keep the recently used ones. A picture already on screen stays there.
    this.avatars.delete(mxc)
    this.avatars.set(mxc, url)
    if (this.avatars.size > MAX_AVATARS) this.forget(this.avatars.keys().next().value!)
    return url
  }
  private forget(mxc: string) {
    void this.avatars.get(mxc)?.then((url) => {
      if (url) URL.revokeObjectURL(url)
    })
    this.avatars.delete(mxc)
  }
  release() {
    for (const mxc of [...this.avatars.keys()]) this.forget(mxc)
    this.pictures.clear()
    this.drafts.clear()
    this.pins.clear()
  }
}

// Matrix room IDs can be identical for two users. Keep the originating
// account attached until the selected room is handed to its own engine.
export class Accounts {
  readonly sessions = new Map<string, Account>()
  readonly unavailable = new Map<string, string>()
  combined = localStorage.getItem('matrix.combined') !== 'off'

  constructor(
    private changed: () => void,
    private notice: (text: string) => void,
  ) {}

  private makeEngine() {
    const client: MatrixEngine = new MatrixEngine(this.changed, (text) => {
      this.notice(this.sessions.size > 1 && client.userId ? client.userId + ' · ' + text : text)
    })
    return client
  }
  async restore() {
    const sessions = await storedSessions()
    // Serialise startup of the shared crypto runtime. Once initialised,
    // each account syncs independently using its own device and stores.
    for (const session of sessions) {
      const engine = this.makeEngine()
      try {
        await engine.restore(session)
        this.sessions.set(engine.userId, new Account(engine, this.changed))
      } catch {
        this.unavailable.set(session.userId, session.database)
      }
    }
    if (this.unavailable.size && !this.sessions.size) throw new Error('账户未能恢复，请检查本机设备密钥')
    if (this.unavailable.size) this.notice('有账户未能恢复，请在「添加账户」中检查')
    return this.sessions.get(localStorage.getItem('matrix.active') ?? '') ?? this.first()
  }
  async discard(id: string) {
    const database = this.unavailable.get(id)
    if (!database || this.sessions.has(id)) return
    await discardUnavailableSession(database, this.notice)
    for (const key of ['pins.', 'saved.']) localStorage.removeItem('matrix.' + key + id)
    this.unavailable.delete(id)
  }
  label(id: string) {
    const local = id.split(':')[0]
    for (const other of this.sessions.keys()) if (other !== id && other.split(':')[0] === local) return id
    return local
  }
  first(): Account | undefined {
    return this.sessions.values().next().value
  }
  async add(signIn: (engine: MatrixEngine) => Promise<void>) {
    const client = this.makeEngine()
    await signIn(client)
    const account = new Account(client, this.changed)
    this.sessions.set(client.userId, account)
    return account
  }
  async remove(id: string) {
    const account = this.sessions.get(id)
    if (!account) return
    await account.engine.logout()
    this.sessions.delete(id)
    account.release()
    for (const key of ['pins.', 'saved.']) localStorage.removeItem('matrix.' + key + id)
  }
  summary(active: MatrixEngine) {
    return Array.from(this.sessions, ([id, a]) => ({
      id,
      current: a.engine === active,
      status: a.engine.status,
      unread: a.engine.rooms().reduce((n, room) => n + room.unread, 0),
    }))
  }
  list(active: MatrixEngine, filter = '', query = '') {
    const counts = new Map<Network, number>()
    let total = 0
    const items = Array.from(this.sessions.values()).flatMap((account) => {
      if (!this.combined && account.engine !== active) return []
      const rooms = account.engine.rooms()
      const keys = new Map(rooms.map((r) => [r.id, networkOf(account.engine, r.id)]))
      for (const net of keys.values()) counts.set(net, (counts.get(net) ?? 0) + 1)
      total += rooms.length
      const network = (id: string) => keys.get(id) ?? 'matrix'
      let shown = filterChats(rooms, filter, network)
      if (query) shown = filterChats(shown, query, network)
      return shown.map((room) => ({
        room,
        account,
        network: network(room.id),
        pinned: account.pins.has(room.id),
      }))
    })
    items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.room.time - a.room.time)
    return { counts, total, items }
  }
}
