import { encodeUnpaddedBase64, MatrixError, Method, type MatrixClient } from 'matrix-js-sdk'
import {
  CrossSigningKey,
  type CryptoApi,
  type GeneratedSecretStorageKey,
  type KeyBackupInfo,
} from 'matrix-js-sdk/lib/crypto-api/index.js'

// "identity" means the local SDK holds all three matching private keys. Never
// bootstrap cross-signing if an existing identity was merely discovered.
export type Setup = 'fresh' | 'identity' | 'storage' | 'locked'
export class SetupError extends Error {}

const secrets = ['m.cross_signing.master', 'm.cross_signing.self_signing', 'm.cross_signing.user_signing']
const backup = 'm.megolm_backup.v1'
const changed = () => new SetupError('账户的加密设置已变化，请刷新检查。不会重置已有身份或备份。')

// getAccountDataFromServer returns the sync cache after the first sync. A cache
// miss (or a failed backup discovery) is not permission to create new keys.
async function read<T extends object = Record<string, unknown>>(client: MatrixClient, path: string) {
  try {
    const value = await client.http.authedRequest<T>(Method.Get, path)
    if (!value || typeof value !== 'object') throw changed()
    return value
  } catch (error) {
    if (error instanceof MatrixError && error.httpStatus === 404 && error.errcode === 'M_NOT_FOUND')
      return null
    throw error
  }
}

const accountData = (client: MatrixClient) =>
  '/user/' + encodeURIComponent(client.getSafeUserId()) + '/account_data/'

export function readBackupSecret(client: MatrixClient) {
  return read<{ encrypted?: Record<string, { ciphertext?: string; iv?: string; mac?: string }> }>(
    client,
    accountData(client) + backup,
  )
}

export function hasBackupSecret(stored: Awaited<ReturnType<typeof readBackupSecret>>, id: string) {
  const payload = stored?.encrypted?.[id]
  return !!(payload?.ciphertext && payload.iv && payload.mac)
}

// A failed final account-data PUT can leave the *only* backup key on this
// device. Do not call bootstrapSecretStorage or resetKeyBackup in this case.
export async function repairBackupSecret(
  client: MatrixClient,
  api: CryptoApi,
  version: string,
  recovery: GeneratedSecretStorageKey['privateKey'],
  alive: () => boolean,
) {
  const existing = await client.secretStorage.getKey()
  if (!existing || !existing[1].mac || existing[1].algorithm !== 'm.secret_storage.v1.aes-hmac-sha2')
    throw changed()
  const [id, info] = existing
  if (!(await client.secretStorage.checkKey(recovery, info)))
    throw new SetupError('恢复密钥与此账户不匹配，请检查后重试。')
  const path = accountData(client)
  const [live, current, metadata] = await Promise.all([
    read<KeyBackupInfo>(client, '/room_keys/version'),
    read(client, path + 'm.secret_storage.default_key'),
    read(client, path + 'm.secret_storage.key.' + encodeURIComponent(id)),
  ])
  if (
    !live ||
    live.version !== version ||
    current?.key !== id ||
    metadata?.algorithm !== info.algorithm ||
    metadata.mac !== info.mac ||
    metadata.iv !== info.iv ||
    !(await api.isKeyBackupTrusted(live)).matchesDecryptionKey ||
    !alive()
  )
    throw changed()

  const key = await api.getSessionBackupPrivateKey()
  if (!key) throw changed()
  const callbacks = client.cryptoCallbacks
  const previous = callbacks.getSecretStorageKey
  try {
    // Matrix account data has no conditional PUT. Refuse any existing event,
    // even a malformed payload or one encrypted with a different storage key.
    if ((await readBackupSecret(client)) || !alive()) throw changed()
    callbacks.getSecretStorageKey = async ({ keys }, name) =>
      alive() && name === backup && keys[id]?.mac === info.mac && keys[id]?.iv === info.iv
        ? [id, recovery]
        : null
    await client.secretStorage.store(backup, encodeUnpaddedBase64(key), [id])
    if (!alive() || !hasBackupSecret(await readBackupSecret(client), id)) throw changed()
  } finally {
    callbacks.getSecretStorageKey = previous
    key.fill(0)
  }
}

async function serverState(client: MatrixClient) {
  const id = client.getSafeUserId()
  const path = accountData(client)
  const [keys, version, stored, backupKey, ...crossKeys] = await Promise.all([
    client.downloadKeysForUsers([id]),
    read(client, '/room_keys/version'),
    read(client, path + 'm.secret_storage.default_key'),
    read(client, path + backup),
    ...secrets.map((name) => read(client, path + name)),
  ])
  const device = client.getDeviceId()
  if (!device || !keys.device_keys?.[id]?.[device] || Object.keys(keys.failures ?? {}).length) throw changed()
  if (version || backupKey) throw changed()
  const publicKeys = [keys.master_keys?.[id], keys.self_signing_keys?.[id], keys.user_signing_keys?.[id]]
  return { publicKeys, stored, crossKeys }
}

export async function inspectSetup(client: MatrixClient, api: CryptoApi): Promise<Setup> {
  if (!client.isInitialSyncComplete()) throw changed()
  const [server, local, existing, trust] = await Promise.all([
    serverState(client),
    api.getCrossSigningStatus(),
    client.secretStorage.getKey(),
    api.getUserVerificationStatus(client.getSafeUserId()),
  ])
  const { publicKeys, stored, crossKeys } = server
  if (!publicKeys.some(Boolean)) {
    if (
      stored ||
      existing ||
      crossKeys.some(Boolean) ||
      local.publicKeysOnDevice ||
      local.privateKeysInSecretStorage ||
      Object.values(local.privateKeysCachedLocally).some(Boolean) ||
      trust.known ||
      trust.wasCrossSigningVerified()
    )
      return 'locked'
    return 'fresh'
  }
  const ids = await Promise.all(
    [CrossSigningKey.Master, CrossSigningKey.SelfSigning, CrossSigningKey.UserSigning].map((type) =>
      api.getCrossSigningKeyId(type),
    ),
  )
  if (!ids.every((id, i) => !!id && publicKeys[i]?.keys?.['ed25519:' + id] === id)) return 'locked'
  if (!stored && !existing && !crossKeys.some(Boolean)) return 'identity'
  if (
    existing &&
    existing[0] === stored?.key &&
    existing[1].mac &&
    local.privateKeysInSecretStorage &&
    crossKeys.every((key) => !!key?.encrypted)
  )
    return 'storage'
  return 'locked'
}

async function checkStillNew(client: MatrixClient) {
  const { publicKeys, stored, crossKeys } = await serverState(client)
  if (publicKeys.some(Boolean) || stored || crossKeys.some(Boolean)) throw changed()
}

export async function createIdentityAndBackup(
  client: MatrixClient,
  api: CryptoApi,
  mode: Exclude<Setup, 'locked'>,
  recovery: GeneratedSecretStorageKey,
  promptPassword: () => Promise<string>,
  alive: () => boolean,
) {
  const check = () => {
    if (!alive()) throw changed()
  }
  if ((await inspectSetup(client, api)) !== mode) throw changed()
  check()
  if (mode === 'fresh') {
    await api.bootstrapCrossSigning({
      authUploadDeviceSigningKeys: async (send) => {
        await checkStillNew(client)
        check()
        try {
          return await send(null)
        } catch (error) {
          if (!(error instanceof MatrixError) || error.httpStatus !== 401) throw error
          const { session, flows } = error.data
          if (
            typeof session !== 'string' ||
            !Array.isArray(flows) ||
            !flows.some((flow) => flow?.stages?.length === 1 && flow.stages[0] === 'm.login.password')
          ) {
            throw new SetupError('服务器需要其他认证方式，请使用支持该方式的客户端完成首次设置。')
          }
          check()
          const password = await promptPassword()
          await checkStillNew(client)
          check()
          try {
            return await send({
              session,
              type: 'm.login.password',
              identifier: {
                type: 'm.id.user',
                user: client.getSafeUserId(),
              },
              password,
            })
          } catch (retry) {
            if (retry instanceof MatrixError && [401, 403].includes(retry.httpStatus ?? 0))
              throw new SetupError('密码验证失败，请检查密码后重试。')
            throw retry
          }
        }
      },
    })
    check()
    if ((await inspectSetup(client, api)) !== 'identity') throw changed()
  }

  // The first setup can also resume after an interruption between uploading the
  // identity, establishing secret storage, and creating a backup. In the last
  // case require the original storage key. Never replace it with a generated one.
  check()
  const existing = await client.secretStorage.getKey()
  if (mode === 'storage') {
    if (
      !existing ||
      !existing[1].mac ||
      !(await client.secretStorage.checkKey(recovery.privateKey, existing[1]))
    )
      throw new SetupError('恢复密钥与此账户不匹配，请检查后重试。')
  } else if (existing) throw changed()

  const callbacks = client.cryptoCallbacks
  const previousGet = callbacks.getSecretStorageKey
  const previousCache = callbacks.cacheSecretStorageKey
  let keyId = existing?.[0]
  try {
    check()
    callbacks.cacheSecretStorageKey = (id, _info, key) => {
      if (alive() && !keyId && key === recovery.privateKey) keyId = id
    }
    callbacks.getSecretStorageKey = async ({ keys }, name) =>
      alive() && keyId && Object.hasOwn(keys, keyId) && (secrets.includes(name) || name === backup)
        ? [keyId, recovery.privateKey]
        : null
    // The transport refuses DELETE on backup versions, including a backup
    // created by a different device between our check and the SDK's setup.
    await api.bootstrapSecretStorage({
      createSecretStorageKey: async () => {
        check()
        if (mode === 'storage') throw changed()
        return recovery
      },
      setupNewKeyBackup: true,
    })
    check()
    const info = await api.getKeyBackupInfo()
    if (
      !info ||
      !(await api.isKeyBackupTrusted(info)).matchesDecryptionKey ||
      !keyId ||
      !hasBackupSecret(await readBackupSecret(client), keyId)
    )
      throw changed()
  } finally {
    callbacks.getSecretStorageKey = previousGet
    callbacks.cacheSecretStorageKey = previousCache
  }
}
