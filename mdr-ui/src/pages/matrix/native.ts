// The Matrix host does not import the shared RPC bridge or forward frame messages.
const native = location.protocol === 'mdr:'
const pending = new Map<string, (success: boolean, value: unknown) => void>()
const host = window as unknown as {
  cr?: { webUIResponse?: (id: string, ok: boolean, value: unknown) => void }
  chrome?: { send?: (name: string, args: unknown[]) => void }
}
if (native) {
  host.cr ??= {}
  host.cr.webUIResponse = (id, ok, value) => pending.get(id)?.(ok, value)
}

type Action = 'notify' | 'unread' | 'load' | 'save' | 'clear' | 'draft'
let transient: string | null = null
async function invoke(action: Action, value = ''): Promise<string | null> {
  if (!native) {
    // Vite / isolated tests have no OS credential service. Never write a token to disk.
    if (!['127.0.0.1', 'localhost'].includes(location.hostname)) throw new Error('请从 MDR 浏览器打开 Matrix')
    if (action === 'save') transient = value
    if (action === 'clear') transient = null
    return action === 'load' ? transient : null
  }
  if (location.href !== 'mdr://matrix/' || top !== self || !host.chrome?.send)
    throw new Error('请在独立的 Matrix 窗口中打开')
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id)
      reject(new Error('等待本机安全存储超时，请重新打开 Matrix'))
    }, 15000)
    pending.set(id, (ok, data) => {
      clearTimeout(timer)
      pending.delete(id)
      if (ok) resolve(typeof data === 'string' ? data : null)
      else reject(new Error('无法访问本机安全存储，请检查当前浏览器配置'))
    })
    host.chrome!.send!('mdr.matrix', [id, action, value])
  })
}

export const loadSession = () => invoke('load')
export async function saveSession(value: string | null) {
  await invoke(value === null ? 'clear' : 'save', value ?? '')
}
export const updateUnread = (count: number, notify: boolean) =>
  invoke(notify ? 'notify' : 'unread', String(count)).catch(() => null)
export const takeDraft = () => invoke('draft')
