import type { Appearance } from '../../shared/appearance'

// The Matrix host does not import the shared RPC bridge or forward frame messages.
const native = location.protocol === 'mdr:'
const pending = new Map<string, (success: boolean, value: unknown) => void>()
const host = window as unknown as {
  cr?: {
    webUIResponse?: (id: string, ok: boolean, value: unknown) => void
    webUIListenerCallback?: (event: string, value: unknown) => void
  }
  chrome?: { send?: (name: string, args: unknown[]) => void }
}
if (native) {
  host.cr ??= {}
  host.cr.webUIResponse = (id, ok, value) => pending.get(id)?.(ok, value)
  host.cr.webUIListenerCallback = (event, value) => {
    if (event === 'mdr.appearance') appearanceChanged(parseAppearance(value))
  }
}

let appearanceChanged: (next: Appearance) => void = () => {}
const parseAppearance = (value: unknown): Appearance =>
  typeof value === 'string' ? (JSON.parse(value) as Appearance) : {}

// Keep in sync with kMatrixRedirectUrl in chrome/browser/mdr/mdr_matrix_session.h
export const redirectUri = 'http://127.0.0.1/mdr-matrix/callback'

type Action = 'notify' | 'unread' | 'load' | 'save' | 'clear' | 'draft' | 'oauth' | 'appearance' | 'open' | 'running'
let transient: string | null = null
async function invoke(action: Action, value = '', signal?: AbortSignal): Promise<string | null> {
  if (!native) {
    // Vite / isolated tests have no OS credential service. Never write a token to disk.
    if (!['127.0.0.1', 'localhost'].includes(location.hostname)) throw new Error('请从 MDR 浏览器打开 Matrix')
    if (action === 'oauth') throw new Error('预览环境不支持网页登录，请使用密码登录')
    if (action === 'save') transient = value
    if (action === 'clear') transient = null
    return action === 'load' ? transient : null
  }
  if (location.href !== 'mdr://matrix/' || top !== self || !host.chrome?.send)
    throw new Error('请在普通标签页中打开 mdr://matrix/')
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      pending.delete(id)
    }
    const abort = () => {
      settle()
      reject(signal!.reason)
    }
    // Signing in takes as long as the user needs. Everything else is quick.
    const timer = signal
      ? 0
      : window.setTimeout(() => {
          settle()
          reject(new Error('等待本机安全存储超时，请重新打开 Matrix'))
        }, 15000)
    signal?.addEventListener('abort', abort)
    pending.set(id, (ok, data) => {
      settle()
      if (ok) resolve(typeof data === 'string' ? data : null)
      else
        reject(
          new Error(
            action === 'oauth'
              ? '无法打开登录页，请重试'
              : '无法访问本机安全存储，请检查当前浏览器配置',
          ),
        )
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
/** While signed in, the browser keeps this page alive after its tab is closed. */
export const setRunning = (running: boolean) => void invoke('running', running ? '1' : '0').catch(() => null)
export const openPage = (page: 'home' | 'settings') => invoke('open', page)

/** Follows the browser theme and fonts, now and on every later change. */
export async function followAppearance(apply: (next: Appearance) => void) {
  appearanceChanged = apply
  apply(parseAppearance(await invoke('appearance').catch(() => null)))
}

/** Opens the server's own sign-in page in a tab. Resolves with the redirect back. */
export async function authorize(url: string, signal: AbortSignal): Promise<URL> {
  signal.throwIfAborted()
  try {
    return new URL((await invoke('oauth', url, signal)) ?? '')
  } catch (error) {
    if (signal.aborted) void invoke('oauth').catch(() => null)
    throw error
  }
}
