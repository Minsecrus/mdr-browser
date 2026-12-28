import type { MatrixEngine, Message } from './engine'

export interface Draft {
  text: string
  reply?: Message
  /** Pasted, dropped or chosen, waiting above the input. */
  files?: File[]
}

export const hasContent = (draft?: Draft) => !!draft && (!!draft.text.trim() || !!draft.files?.length)

interface Item {
  id: string
  time: number
  reply?: Message
  file?: File
  text: string
}

/** Some of a draft could not be sent and belongs back into the input. */
export class Unsent extends Error {
  constructor(
    readonly draft: Draft,
    readonly reason: unknown,
  ) {
    super('Unsent')
  }
}

const asMessage = (item: Item, sender: string): Message => ({
  id: item.id,
  sender,
  name: '',
  body: item.text,
  time: item.time,
  mine: true,
  encrypted: false,
  edited: false,
  notice: false,
  status: 'sending',
  reply: item.reply && { id: item.reply.id, name: item.reply.name, body: item.reply.body },
  reactions: [],
  file: item.file && {
    name: item.file.name,
    type: item.file.type,
    size: item.file.size,
    key: '',
    local: item.file,
  },
})

/** Sends files and text strictly in order, and shows them as messages until the SDK does. */
export class Outbox {
  private waiting = new Map<string, Item[]>()
  private running = new Map<string, Promise<void>>()
  private serial = 0

  constructor(
    private engine: MatrixEngine,
    private uploaded: (key: string, file: File) => void,
    private changed: () => void,
  ) {}

  get busy() {
    return this.waiting.size > 0
  }

  messages(roomId: string) {
    return (this.waiting.get(roomId) ?? []).map((item) => asMessage(item, this.engine.userId))
  }

  async send(roomId: string, draft: Draft) {
    const add = (text: string, file?: File): Item => ({ id: 'waiting-' + ++this.serial, time: Date.now(), text, file })
    const items = (draft.files ?? []).map((file) => add(file.name, file))
    if (draft.text.trim()) items.push(add(draft.text.trim()))
    if (!items.length) return
    items[0].reply = draft.reply
    this.waiting.set(roomId, [...(this.waiting.get(roomId) ?? []), ...items])
    this.changed()
    const job = (this.running.get(roomId) ?? Promise.resolve()).catch(() => {}).then(() => this.deliver(roomId, items))
    this.running.set(roomId, job)
    try {
      await job
    } finally {
      if (this.running.get(roomId) === job) this.running.delete(roomId)
    }
  }

  private async deliver(roomId: string, items: Item[]) {
    for (const [i, item] of items.entries()) {
      const { file, text } = item
      let key = ''
      try {
        if (file) {
          await this.engine.sendFile(roomId, file, item.reply?.id, (address) => {
            key = address
            this.uploaded(address, file)
            this.done(roomId, [item])
          })
        } else {
          this.done(roomId, [item])
          await this.engine.send(roomId, text, item.reply?.id)
        }
      } catch (reason) {
        // The SDK keeps a message that it could not send, with a way to retry.
        const kept = this.engine
          .messages(roomId)
          .some((m) => m.status === 'failed' && (file ? !!key && m.file?.key === key : m.body === text))
        const rest = items.slice(kept ? i + 1 : i)
        this.done(roomId, rest)
        this.changed()
        throw new Unsent(
          {
            text: rest.find((r) => !r.file)?.text ?? '',
            reply: rest[0]?.reply,
            files: rest.flatMap((r) => r.file ?? []),
          },
          reason,
        )
      }
    }
  }

  private done(roomId: string, items: Item[]) {
    const rest = (this.waiting.get(roomId) ?? []).filter((item) => !items.includes(item))
    if (rest.length) this.waiting.set(roomId, rest)
    else this.waiting.delete(roomId)
  }
}
