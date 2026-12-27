/**
 * Typed RPC client for `sync.*` methods exposed by MdrSyncService via
 * MdrMessageHandler, with clean localStorage mock fallback for `vite dev`.
 */

import { mdrBridge } from '@shared/index'

export type SyncProviderType = 'none' | 'webdav' | 'github' | 's3' | 'local'

export interface SyncEntitiesConfig {
  bookmarks: boolean
  settings: boolean
  workspaces: boolean
  userscripts: boolean
  readingProgress: boolean
  annotations: boolean
  clippings: boolean
}

export interface SyncHistoryEntry {
  id: string
  timestamp: number
  kind: 'sync' | 'auto-sync' | 'vault' | 'backup-import' | string
  provider: string
  ok: boolean
  summary: string
  conflicts: number
  details?: Record<string, unknown>
}

export interface LanHandoffStatus {
  ok?: boolean
  active: boolean
  port: number
  ip: string
  token: string
  url: string
  localUrl: string
  candidateIps: string[]
  title: string
  targetUrl: string
  expiresAt: number
  remainingSeconds: number
  error?: string
}

export interface SyncStatusSnapshot {
  enabled: boolean
  providerType: SyncProviderType
  deviceId: string
  vaultId: string
  hasVaultSalt: boolean

  webdavUrl: string
  webdavUsername: string
  webdavRemotePath: string
  hasWebdavPassword: boolean
  maskedWebdavPassword: string

  githubApiBase: string
  githubOwner: string
  githubRepo: string
  githubBranch: string
  githubPath: string
  hasGithubToken: boolean
  maskedGithubToken: string

  s3Endpoint: string
  s3Bucket: string
  s3Region: string
  s3ObjectKey: string
  s3AccessKeyId: string
  s3PathStyle: boolean
  hasS3SecretKey: boolean
  maskedS3SecretKey: string

  localFolderPath: string
  localFileName: string

  autoSyncIntervalMinutes: number
  rememberPassphrase: boolean
  hasRememberedPassphrase: boolean
  passphraseUnlocked: boolean
  kdf: string
  kdfIterations: number
  cipher: string

  entities: SyncEntitiesConfig

  markdownVaultPath: string
  lastVaultSyncAt: number

  syncInProgress: boolean
  lastSyncAt: number
  lastSyncStatus: 'idle' | 'syncing' | 'ok' | 'error'
  lastSyncMessage: string
  history: SyncHistoryEntry[]
  handoff: LanHandoffStatus
}

export interface SyncConfigPatch {
  enabled?: boolean
  providerType?: SyncProviderType
  webdavUrl?: string
  webdavUsername?: string
  webdavPassword?: string
  clearWebdavPassword?: boolean
  webdavRemotePath?: string

  githubApiBase?: string
  githubOwner?: string
  githubRepo?: string
  githubBranch?: string
  githubPath?: string
  githubToken?: string
  clearGithubToken?: boolean

  s3Endpoint?: string
  s3Bucket?: string
  s3Region?: string
  s3ObjectKey?: string
  s3AccessKeyId?: string
  s3SecretAccessKey?: string
  clearS3SecretKey?: boolean
  s3PathStyle?: boolean

  localFolderPath?: string
  localFileName?: string

  autoSyncIntervalMinutes?: number
  entities?: Partial<SyncEntitiesConfig>
  markdownVaultPath?: string
}

export interface SyncTestResult {
  ok: boolean
  provider: string
  latencyMs?: number
  httpStatus?: number
  private?: boolean
  defaultBranch?: string
  message: string
}

export interface SyncRunResult {
  ok: boolean
  dryRun?: boolean
  message?: string
  error?: string
  durationMs?: number
  pulled?: number
  pushed?: number
  deleted?: number
  conflicts?: number
  entities?: Record<string, { pulled: number; pushed: number; deleted: number; conflicts: number; total: number }>
  status?: SyncStatusSnapshot
}

export interface BackupExportResult {
  ok: boolean
  encrypted: boolean
  filename: string
  content?: string
  savedPath?: string
  entityCounts?: Record<string, number>
  error?: string
}

export interface BackupImportResult {
  ok: boolean
  mergedCounts?: Record<string, number>
  conflicts?: number
  error?: string
}

export interface VaultSyncResult {
  ok: boolean
  vaultPath?: string
  direction?: string
  exportedAnnotations?: number
  exportedClippings?: number
  importedAnnotations?: number
  importedClippings?: number
  totalVaultFiles?: number
  error?: string
}

const DEV_KEY = 'mdr_dev_v1:byos_sync_state'

const DEFAULT_STATUS: SyncStatusSnapshot = {
  enabled: false,
  providerType: 'webdav',
  deviceId: 'dev-desktop-01',
  vaultId: 'dev-vault-01',
  hasVaultSalt: false,

  webdavUrl: '',
  webdavUsername: '',
  webdavRemotePath: 'mdr-sync-v1.enc.json',
  hasWebdavPassword: false,
  maskedWebdavPassword: '',

  githubApiBase: 'https://api.github.com',
  githubOwner: '',
  githubRepo: '',
  githubBranch: 'main',
  githubPath: 'mdr-sync-v1.enc.json',
  hasGithubToken: false,
  maskedGithubToken: '',

  s3Endpoint: '',
  s3Bucket: '',
  s3Region: 'auto',
  s3ObjectKey: 'mdr-sync-v1.enc.json',
  s3AccessKeyId: '',
  s3PathStyle: true,
  hasS3SecretKey: false,
  maskedS3SecretKey: '',

  localFolderPath: '',
  localFileName: 'mdr-sync-v1.enc.json',

  autoSyncIntervalMinutes: 15,
  rememberPassphrase: false,
  hasRememberedPassphrase: false,
  passphraseUnlocked: false,
  kdf: 'PBKDF2-HMAC-SHA256',
  kdfIterations: 210000,
  cipher: 'AES-256-GCM',

  entities: {
    bookmarks: true,
    settings: true,
    workspaces: true,
    userscripts: true,
    readingProgress: true,
    annotations: true,
    clippings: true,
  },

  markdownVaultPath: '',
  lastVaultSyncAt: 0,

  syncInProgress: false,
  lastSyncAt: 0,
  lastSyncStatus: 'idle',
  lastSyncMessage: '',
  history: [],
  handoff: {
    active: false,
    port: 0,
    ip: '',
    token: '',
    url: '',
    localUrl: '',
    candidateIps: ['192.168.1.42'],
    title: '',
    targetUrl: '',
    expiresAt: 0,
    remainingSeconds: 0,
  },
}

function readDevState(): SyncStatusSnapshot {
  try {
    const raw = localStorage.getItem(DEV_KEY)
    if (!raw) return structuredClone(DEFAULT_STATUS)
    const parsed = JSON.parse(raw) as Partial<SyncStatusSnapshot>
    return {
      ...structuredClone(DEFAULT_STATUS),
      ...parsed,
      entities: { ...DEFAULT_STATUS.entities, ...(parsed.entities ?? {}) },
      handoff: { ...DEFAULT_STATUS.handoff, ...(parsed.handoff ?? {}) },
      history: Array.isArray(parsed.history) ? parsed.history : [],
    }
  } catch {
    return structuredClone(DEFAULT_STATUS)
  }
}

function writeDevState(st: SyncStatusSnapshot): SyncStatusSnapshot {
  try {
    localStorage.setItem(DEV_KEY, JSON.stringify(st))
  } catch {
    // Ignore storage quota errors in dev mode.
  }
  return st
}

function maskPreview(secret: string): string {
  if (!secret) return ''
  if (secret.length <= 7) return '***'
  return `${secret.slice(0, 3)}***${secret.slice(-4)}`
}

async function callSync<T>(
  method: string,
  params: Record<string, unknown>,
  devMock: () => T | Promise<T>,
): Promise<T> {
  if (mdrBridge.isNative()) {
    return mdrBridge.raw<T>(method, params)
  }
  return await devMock()
}

export const syncApi = {
  getStatus(): Promise<SyncStatusSnapshot> {
    return callSync<SyncStatusSnapshot>('sync.getStatus', {}, () => readDevState())
  },

  saveConfig(config: SyncConfigPatch): Promise<SyncStatusSnapshot> {
    return callSync<SyncStatusSnapshot>('sync.saveConfig', { config }, () => {
      const cur = readDevState()
      const next: SyncStatusSnapshot = {
        ...cur,
        ...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
        ...(config.providerType !== undefined ? { providerType: config.providerType } : {}),
        ...(config.webdavUrl !== undefined ? { webdavUrl: config.webdavUrl } : {}),
        ...(config.webdavUsername !== undefined ? { webdavUsername: config.webdavUsername } : {}),
        ...(config.webdavRemotePath !== undefined ? { webdavRemotePath: config.webdavRemotePath } : {}),
        ...(config.githubApiBase !== undefined ? { githubApiBase: config.githubApiBase } : {}),
        ...(config.githubOwner !== undefined ? { githubOwner: config.githubOwner } : {}),
        ...(config.githubRepo !== undefined ? { githubRepo: config.githubRepo } : {}),
        ...(config.githubBranch !== undefined ? { githubBranch: config.githubBranch } : {}),
        ...(config.githubPath !== undefined ? { githubPath: config.githubPath } : {}),
        ...(config.s3Endpoint !== undefined ? { s3Endpoint: config.s3Endpoint } : {}),
        ...(config.s3Bucket !== undefined ? { s3Bucket: config.s3Bucket } : {}),
        ...(config.s3Region !== undefined ? { s3Region: config.s3Region } : {}),
        ...(config.s3ObjectKey !== undefined ? { s3ObjectKey: config.s3ObjectKey } : {}),
        ...(config.s3AccessKeyId !== undefined ? { s3AccessKeyId: config.s3AccessKeyId } : {}),
        ...(config.s3PathStyle !== undefined ? { s3PathStyle: config.s3PathStyle } : {}),
        ...(config.localFolderPath !== undefined ? { localFolderPath: config.localFolderPath } : {}),
        ...(config.localFileName !== undefined ? { localFileName: config.localFileName } : {}),
        ...(config.autoSyncIntervalMinutes !== undefined
          ? { autoSyncIntervalMinutes: config.autoSyncIntervalMinutes }
          : {}),
        ...(config.markdownVaultPath !== undefined ? { markdownVaultPath: config.markdownVaultPath } : {}),
        entities: { ...cur.entities, ...(config.entities ?? {}) },
      }
      if (config.clearWebdavPassword) {
        next.hasWebdavPassword = false
        next.maskedWebdavPassword = ''
      } else if (config.webdavPassword) {
        next.hasWebdavPassword = true
        next.maskedWebdavPassword = maskPreview(config.webdavPassword)
      }
      if (config.clearGithubToken) {
        next.hasGithubToken = false
        next.maskedGithubToken = ''
      } else if (config.githubToken) {
        next.hasGithubToken = true
        next.maskedGithubToken = maskPreview(config.githubToken)
      }
      if (config.clearS3SecretKey) {
        next.hasS3SecretKey = false
        next.maskedS3SecretKey = ''
      } else if (config.s3SecretAccessKey) {
        next.hasS3SecretKey = true
        next.maskedS3SecretKey = maskPreview(config.s3SecretAccessKey)
      }
      return writeDevState(next)
    })
  },

  setPassphrase(params: {
    passphrase?: string
    remember?: boolean
    clearRemembered?: boolean
  }): Promise<{ ok: boolean; unlocked: boolean; rememberPassphrase?: boolean; error?: string }> {
    return callSync('sync.setPassphrase', params, () => {
      const cur = readDevState()
      if (params.clearRemembered) {
        cur.passphraseUnlocked = false
        cur.rememberPassphrase = false
        cur.hasRememberedPassphrase = false
        writeDevState(cur)
        return { ok: true, unlocked: false, rememberPassphrase: false }
      }
      if (!params.passphrase || params.passphrase.length < 8) {
        return { ok: false, unlocked: cur.passphraseUnlocked, error: 'Passphrase must be >= 8 characters' }
      }
      cur.passphraseUnlocked = true
      cur.rememberPassphrase = Boolean(params.remember)
      cur.hasRememberedPassphrase = Boolean(params.remember)
      writeDevState(cur)
      return { ok: true, unlocked: true, rememberPassphrase: cur.rememberPassphrase }
    })
  },

  lockPassphrase(): Promise<{ ok: boolean; unlocked: boolean }> {
    return callSync('sync.lockPassphrase', {}, () => {
      const cur = readDevState()
      cur.passphraseUnlocked = false
      writeDevState(cur)
      return { ok: true, unlocked: false }
    })
  },

  testConnection(config?: SyncConfigPatch): Promise<SyncTestResult> {
    return callSync('sync.testConnection', config ? { config } : {}, () => ({
      ok: true,
      provider: config?.providerType ?? readDevState().providerType,
      latencyMs: 24,
      message: 'Dev mode mock connection OK',
    }))
  },

  runNow(params: { passphrase?: string; dryRun?: boolean } = {}): Promise<SyncRunResult> {
    return callSync('sync.runNow', params, () => {
      const cur = readDevState()
      if (!cur.passphraseUnlocked && !params.passphrase) {
        return { ok: false, error: '请先解锁同步密码' }
      }
      cur.lastSyncAt = Date.now()
      cur.lastSyncStatus = 'ok'
      cur.lastSyncMessage = 'Synced +0 pulled, +12 pushed, -0 removed'
      cur.history.unshift({
        id: crypto.randomUUID(),
        timestamp: cur.lastSyncAt,
        kind: 'sync',
        provider: cur.providerType,
        ok: true,
        summary: cur.lastSyncMessage,
        conflicts: 0,
      })
      writeDevState(cur)
      return { ok: true, message: cur.lastSyncMessage, pulled: 0, pushed: 12, deleted: 0, conflicts: 0, status: cur }
    })
  },

  exportBackup(params: { encrypted: boolean; passphrase?: string; filePath?: string }): Promise<BackupExportResult> {
    return callSync('sync.exportBackup', params, () => ({
      ok: true,
      encrypted: params.encrypted,
      filename: `mdr-recovery-backup-${Date.now()}${params.encrypted ? '.enc.json' : '.json'}`,
      content: JSON.stringify({ format: params.encrypted ? 'mdr-byos-e2ee' : 'mdr-sync-payload', version: 1 }, null, 2),
      entityCounts: { bookmarks: 0, settings: 8, workspaces: 0, userscripts: 0, readingProgress: 0, annotations: 0, clippings: 0 },
    }))
  },

  importBackup(params: {
    content?: string
    filePath?: string
    passphrase?: string
    mode?: 'merge' | 'replace'
  }): Promise<BackupImportResult> {
    return callSync('sync.importBackup', params, () => ({
      ok: true,
      mergedCounts: { bookmarks: 0, settings: 0, workspaces: 0, userscripts: 0, readingProgress: 0, annotations: 0, clippings: 0 },
      conflicts: 0,
    }))
  },

  syncVault(params: {
    vaultPath?: string
    direction?: 'bidirectional' | 'export' | 'import'
  }): Promise<VaultSyncResult> {
    return callSync('sync.vault.sync', params, () => {
      const cur = readDevState()
      if (params.vaultPath) cur.markdownVaultPath = params.vaultPath
      cur.lastVaultSyncAt = Date.now()
      writeDevState(cur)
      return {
        ok: true,
        vaultPath: cur.markdownVaultPath,
        direction: params.direction ?? 'bidirectional',
        exportedAnnotations: 3,
        exportedClippings: 2,
        importedAnnotations: 1,
        importedClippings: 0,
        totalVaultFiles: 6,
      }
    })
  },

  startHandoff(params: {
    url?: string
    title?: string
    content?: string
    ttlSeconds?: number
    loopbackOnly?: boolean
  }): Promise<LanHandoffStatus> {
    return callSync('sync.handoff.start', params, () => {
      const cur = readDevState()
      const ttl = params.ttlSeconds ?? 300
      const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
      const port = 52841
      const ip = params.loopbackOnly ? '127.0.0.1' : '192.168.1.42'
      cur.handoff = {
        ok: true,
        active: true,
        port,
        ip,
        token,
        url: `http://${ip}:${port}/handoff/${token}`,
        localUrl: `http://127.0.0.1:${port}/handoff/${token}`,
        candidateIps: [ip, '127.0.0.1'],
        title: params.title || 'MDR Browser Handoff',
        targetUrl: params.url || '',
        expiresAt: Date.now() + ttl * 1000,
        remainingSeconds: ttl,
      }
      writeDevState(cur)
      return cur.handoff
    })
  },

  stopHandoff(): Promise<LanHandoffStatus> {
    return callSync('sync.handoff.stop', {}, () => {
      const cur = readDevState()
      cur.handoff = { ...DEFAULT_STATUS.handoff, ok: true }
      writeDevState(cur)
      return cur.handoff
    })
  },

  getHandoffStatus(): Promise<LanHandoffStatus> {
    return callSync('sync.handoff.status', {}, () => readDevState().handoff)
  },

  clearHistory(): Promise<{ ok: boolean }> {
    return callSync('sync.clearHistory', {}, () => {
      const cur = readDevState()
      cur.history = []
      writeDevState(cur)
      return { ok: true }
    })
  },

  async pickFolder(title?: string): Promise<string | null> {
    if (!mdrBridge.isNative()) return null
    try {
      const res = await mdrBridge.raw<{ path?: string | null } | string | null>('sync.pickFolder', {
        title: title ?? 'Select Folder',
      })
      if (typeof res === 'string') return res || null
      return res?.path ?? null
    } catch {
      return null
    }
  },
}
