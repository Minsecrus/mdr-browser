import {
  createClient,
  decodeBase64,
  encodeBase64,
  MatrixError,
  MemoryStore,
  type MatrixClient,
} from 'matrix-js-sdk'
import { loadSession, saveSession } from './native'
import type { Session } from './model'

const string = (value: unknown): value is string => typeof value === 'string' && !!value
// Other clients pick the device icon from keywords in this name. FluffyChat
// needs "windows" here, and "web" or "chrome" would make it a web page.
const deviceName = 'MDR Browser (Windows)'
const databasePattern = /^mdr-matrix-[a-f0-9-]{36}$/

export function secureUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('请输入有效的 Matrix 服务器地址')
  }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Matrix 服务器必须使用 HTTPS')
  }
  if (url.username || url.password) throw new Error('服务器地址不能包含凭据')
  return url
}

function validateServer(input: string): string {
  const url = secureUrl(input)
  if (url.search || url.hash) throw new Error('服务器地址不能包含查询或片段')
  return url.href.replace(/\/+$/, '')
}

export async function discover(input: string) {
  const server = input.trim()
  const explicit = server.includes('://')
  const base = validateServer(explicit ? server : 'https://' + server)
  // An explicitly provided base URL is authoritative. For Matrix server names,
  // support normal .well-known delegation, including matrix.org.
  if (explicit || new URL(base).pathname !== '/') return base
  const response = await fetch(base + '/.well-known/matrix/client', {
    signal: AbortSignal.timeout(8_000),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  }).catch(() => null)
  if (!response || response.status === 404) return base
  if (!response.ok) throw new Error('无法发现 Matrix 服务器，请填写完整的 HTTPS 地址')
  const delegated = (await response.json())?.['m.homeserver']?.base_url
  if (!string(delegated) || !/^https:\/\//i.test(delegated)) throw new Error('服务器返回的 Matrix 地址无效')
  return validateServer(delegated)
}

// SDK debug output may include room IDs and other sensitive metadata.
const quiet = () => {}
export const logger = {
  trace: quiet,
  debug: quiet,
  info: quiet,
  warn: quiet,
  error: quiet,
  getChild() {
    return this
  },
}

// The SDK normally follows HTTP redirects. Do not forward auth request
// bodies or tokens through homeserver redirects.
export const transport: typeof fetch = (input, options) => {
  // This UI can initialise a missing backup, never replace an existing
  // backup. Enforce this even if the SDK races another device's setup.
  const url = new URL(input instanceof Request ? input.url : input.toString())
  const method = options?.method ?? (input instanceof Request ? input.method : 'GET')
  if (method.toUpperCase() === 'DELETE' && /\/room_keys\/version(?:\/|$)/.test(url.pathname)) {
    return Promise.reject(new Error('已有备份，请刷新后恢复已有密钥'))
  }
  return fetch(input, { ...options, redirect: 'error', cache: 'no-store' })
}

export function makeClient(baseUrl: string, session?: Session) {
  return createClient({
    baseUrl,
    userId: session?.userId,
    deviceId: session?.deviceId,
    accessToken: session?.accessToken,
    refreshToken: session?.oauth?.refreshToken,
    oauthClientId: session?.oauth?.clientId,
    onTokenRefresh: async (tokens) => {
      if (!session?.oauth) return
      // A server may keep the refresh token instead of rotating it.
      tokens.refreshToken ??= session.oauth.refreshToken
      session.accessToken = tokens.accessToken
      session.oauth.refreshToken = tokens.refreshToken
      // Never re-add a signed-out device. If saving fails, the new tokens
      // still work until the browser restarts.
      await updateSessions((list) => list.map((s) => (s.database === session.database ? session : s))).catch(
        quiet,
      )
    },
    cryptoCallbacks: {},
    verificationMethods: ['m.sas.v1'],
    disableVoip: true,
    logger,
    store: new MemoryStore(),
    localTimeoutMs: session ? 50_000 : 20_000,
    fetchFn: transport,
  })
}

/** Cosmetic only, so a failure never gets in the way of the session. */
export const nameDevice = (client: MatrixClient) =>
  client.setDeviceDetails(client.getDeviceId()!, { display_name: deviceName }).then(quiet, quiet)

/** Devices signed in up to 160.0.8195.28. Keeps any name the user chose. */
export async function renameLegacyDevice(client: MatrixClient) {
  const device = await client.getDevice(client.getDeviceId()!).catch(() => null)
  if (device?.display_name === 'MDR Browser') await nameDevice(client)
}

export const newSession = (login: Omit<Session, 'storageKey' | 'database'>): Session => ({
  ...login,
  storageKey: encodeBase64(crypto.getRandomValues(new Uint8Array(32))),
  database: 'mdr-matrix-' + crypto.randomUUID(),
})

export async function loginSession(server: string, user: string, password: string): Promise<Session> {
  if (!server.trim() || !user.trim() || !password) throw new Error('请填写服务器、账号和密码')
  const baseUrl = await discover(server)
  const auth = makeClient(baseUrl)
  try {
    const {
      user_id: userId,
      device_id: deviceId,
      access_token: accessToken,
    } = await auth.loginRequest({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: user.trim() },
      password,
      initial_device_display_name: deviceName,
    })
    if (!string(userId) || !string(deviceId) || !string(accessToken))
      throw new Error('服务器返回的登录信息不完整')
    return newSession({ baseUrl, userId, deviceId, accessToken })
  } catch (error) {
    if (error instanceof MatrixError) {
      if (error.errcode === 'M_FORBIDDEN') throw new Error('账号或密码错误。用第三方账号注册的，请改用网页登录')
      if (error.errcode === 'M_LIMIT_EXCEEDED') throw new Error('登录过于频繁，请稍后再试')
      if (error.errcode === 'M_UNRECOGNIZED' || error.errcode === 'M_UNKNOWN')
        throw new Error('请检查服务器地址及密码登录支持')
    }
    throw new Error('无法登录，请检查服务器地址和网络连接')
  } finally {
    auth.stopClient()
  }
}

function validateSession(session: Session) {
  if (
    ![session.userId, session.deviceId, session.accessToken, session.storageKey].every(string) ||
    !databasePattern.test(session.database) ||
    (session.oauth && !string(session.oauth.clientId)) ||
    validateServer(session.baseUrl) !== session.baseUrl ||
    decodeBase64(session.storageKey).byteLength !== 32
  ) {
    throw new Error('本地 Matrix 会话已损坏，请重新登录')
  }
  return session
}

/** The native profile preference is one sealed envelope. Read legacy single
 * devices too, and migrate on the next add or removal, never on a read. */
export async function storedSessions(): Promise<Session[]> {
  const raw = await loadSession()
  if (raw === null) return []
  const data = JSON.parse(raw)
  const sessions: Session[] = Array.isArray(data) ? data : [data]
  for (const key of ['database', 'userId'] as const)
    if (new Set(sessions.map((s) => s[key])).size !== sessions.length) throw new Error('本地账户数据重复')
  return sessions.map(validateSession)
}

export async function storedSession(): Promise<Session | null> {
  return (await storedSessions())[0] ?? null
}

async function updateSessions(change: (sessions: Session[]) => Session[]) {
  const commit = async () => {
    const next = change(await storedSessions())
    const raw = next.length ? JSON.stringify(next) : null
    if (raw && new TextEncoder().encode(raw).length > 65536) throw new Error('本机账户存储已满')
    await saveSession(raw)
  }
  if (navigator.locks) await navigator.locks.request('mdr.matrix.accounts', commit)
  else await commit()
}

export async function forgetSession(database: string) {
  await updateSessions((list) => list.filter((s) => s.database !== database))
}

// Only after explicit confirmation. Never open or regenerate missing device
// keys, and never discard a device still in use by another renderer.
export async function discardUnavailableSession(database: string, notify: (text: string) => void) {
  const unlock = await acquireSessionLock(database)
  try {
    const session = (await storedSessions()).find((s) => s.database === database)
    if (session) await closeSession(makeClient(session.baseUrl, session), database, notify)
  } finally {
    await unlock()
  }
}

export async function openSession(session: Session, fresh: boolean) {
  const client = makeClient(session.baseUrl, session)
  const storageKey = decodeBase64(session.storageKey)
  try {
    if (
      !fresh &&
      !(await indexedDB.databases()).some((db) => db.name === session.database + '::matrix-sdk-crypto')
    ) {
      // Never silently create a new device identity under an existing ID.
      throw new Error('本机缺少 Matrix 设备密钥，请重新登录并验证设备')
    }
    await client.initRustCrypto({ cryptoDatabasePrefix: session.database, storageKey })
    if (fresh)
      await updateSessions((list) => {
        if (list.some((s) => s.userId === session.userId)) throw new Error('该账户已登录，请从账户列表切换')
        return [...list, session]
      })
    return client
  } catch (error) {
    client.stopClient()
    if (fresh) {
      void client.logout().catch(quiet)
      void client.clearStores({ cryptoDatabasePrefix: session.database }).catch(quiet)
    }
    throw error
  } finally {
    storageKey.fill(0)
  }
}

export async function closeSession(client: MatrixClient, database: string, notify: (text: string) => void) {
  // Remove the local session before waiting on an unreliable network.
  await forgetSession(database)
  client.stopClient()
  client.http.abort()
  for (const upload of client.getCurrentUploads()) client.cancelUpload(upload.promise)
  // Revocation is best-effort if offline. Never restore a locally signed-out session.
  void client.logout().catch((error) => {
    if (error?.errcode !== 'M_UNKNOWN_TOKEN')
      notify('已在本机退出，未能撤销服务器上的设备，请在其他设备上检查')
  })
  void client.clearStores({ cryptoDatabasePrefix: database }).catch(() => notify('未能清除本地加密缓存'))
}

// Secondary origin-wide guard against duplicate SDK instances. Native code
// already keeps a single Matrix tab per profile.
export async function acquireSessionLock(database: string): Promise<() => Promise<void>> {
  if (!navigator.locks) return async () => {}
  return new Promise<() => Promise<void>>((resolve, reject) => {
    const released = navigator.locks.request<void>(
      'mdr.matrix.session.' + database,
      // After a reload the previous document may need a moment to let go.
      { mode: 'exclusive', signal: AbortSignal.timeout(3000) },
      () =>
        new Promise<void>((release) =>
          resolve(() => {
            release()
            return released
          }),
        ),
    )
    void released.catch(() => reject(new Error('Matrix 已在另一个标签页运行')))
  })
}
