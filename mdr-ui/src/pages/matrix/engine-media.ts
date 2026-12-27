import { KnownMembership, MsgType, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk'

const MAX_BYTES = 32 * 1024 * 1024
const AVATAR_BYTES = 2 * 1024 * 1024
export const MAX_VOICE_BYTES = 8 * 1024 * 1024
export const MAX_VOICE_MS = 5 * 60 * 1000
const safeImage = /^image\/(?:jpeg|png|gif|webp|avif)$/i
const tooLarge = () => new Error('附件超过大小限制（32 MiB）')

// Keep the voice marker tied to this exact local recording. A manually picked
// file (even one called "voice.webm") remains an ordinary attachment.
const recordings = new WeakMap<File, { duration: number; waveform: number[] }>()
export function voiceFile(blob: Blob, duration: number, waveform: number[]) {
  if (
    !/^audio\/(webm|ogg)$/.test(blob.type) ||
    !blob.size ||
    blob.size > MAX_VOICE_BYTES ||
    !Number.isFinite(duration) ||
    duration < 300 ||
    duration > MAX_VOICE_MS
  ) {
    throw new Error('语音无效，请重新录制')
  }
  const seconds = Math.max(1, Math.round(duration / 1000))
  const name = '语音 ' + Math.floor(seconds / 60) + '分' + (seconds % 60) + '秒.' + blob.type.slice(6)
  const file = new File([blob], name, { type: blob.type })
  recordings.set(file, {
    duration: Math.round(duration),
    waveform: waveform
      .slice(0, 1024)
      .map((v) => (Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1024, v))) : 0)),
  })
  return file
}

export function audioType(type: unknown) {
  if (typeof type !== 'string') return ''
  const match = /^(audio\/(?:webm|ogg|mpeg|mp4|wav|x-wav|flac))(?:\s*;\s*codecs="?opus"?)?$/i.exec(type)
  return match?.[1].toLowerCase() ?? ''
}

export function canPlayAudio(file: { type: string; size: number }) {
  return !!audioType(file.type) && file.size >= 0 && file.size <= MAX_VOICE_BYTES
}

// Authorize only the SDK-built homeserver URL. A sender's external URL must
// never see the session token, trigger navigation, or load as active content.
async function download(
  client: MatrixClient,
  mxc: string,
  thumbnail = false,
  limit = thumbnail ? AVATAR_BYTES : MAX_BYTES,
) {
  const px = thumbnail ? 96 : undefined
  const token = client.getAccessToken()
  const url = client.mxcUrlToHttp(mxc, px, px, thumbnail ? 'crop' : undefined, false, false, true)
  if (!token || !url || new URL(url).origin !== new URL(client.baseUrl).origin)
    throw new Error('附件地址无效')
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok || !response.body) throw new Error('无法下载附件（HTTP ' + response.status + '）')
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      if (limit === MAX_VOICE_BYTES) throw new Error('音频超过播放限制（8 MiB）')
      throw tooLarge()
    }
    chunks.push(value)
  }
  const type = response.headers.get('content-type')?.split(';')[0] || ''
  return new Blob(chunks, { type: safeImage.test(type) ? type : 'application/octet-stream' })
}

export async function avatarBlob(client: MatrixClient, mxc: string) {
  const blob = await download(client, mxc, true)
  if (!safeImage.test(blob.type)) throw new Error('头像格式不支持')
  return blob
}

export async function mediaBlob(client: MatrixClient, event: MatrixEvent) {
  const data = event.getContent()
  const file = data.file
  if (data.info?.size > MAX_BYTES) throw tooLarge()
  const audio = audioType(data.info?.mimetype)
  const preview = audio && !(data.info?.size > MAX_VOICE_BYTES)
  const blob = await download(
    client,
    file ? file.url : data.url,
    false,
    preview ? MAX_VOICE_BYTES : MAX_BYTES,
  )
  const type = preview
    ? audio
    : safeImage.test(data.info?.mimetype)
      ? data.info.mimetype
      : 'application/octet-stream'
  if (!file) return blob.slice(0, blob.size, type)
  const { Attachment, EncryptedAttachment } = await import('@matrix-org/matrix-sdk-crypto-wasm')
  const encrypted = new EncryptedAttachment(new Uint8Array(await blob.arrayBuffer()), JSON.stringify(file))
  try {
    // The WASM implementation validates the ciphertext hash before decrypting.
    return new Blob([new Uint8Array(Attachment.decrypt(encrypted))], { type })
  } finally {
    encrypted.free()
  }
}

export async function uploadFile(client: MatrixClient, room: Room, file: File) {
  if (file.size > MAX_BYTES) throw tooLarge()
  const info = { mimetype: file.type || 'application/octet-stream', size: file.size }
  const msgtype: MsgType.Image | MsgType.File = safeImage.test(info.mimetype) ? MsgType.Image : MsgType.File
  const voice = recordings.get(file)
  const content = voice
    ? {
        msgtype: MsgType.Audio as const,
        info: { ...info, duration: voice.duration },
        body: file.name,
        filename: file.name,
        'org.matrix.msc3245.voice': {},
        'org.matrix.msc1767.audio': voice,
      }
    : { msgtype, info, body: file.name, filename: file.name }
  const ensureActive = () => {
    if (
      !client.clientRunning ||
      client.getRoom(room.roomId) !== room ||
      room.getMyMembership() !== KnownMembership.Join
    ) {
      throw new Error('会话已更改，已取消上传')
    }
  }
  // Check both current state and the SDK's remembered encryption settings.
  const crypto = client.getCrypto()
  if (!crypto) throw new Error('加密模块尚未就绪')
  if (!(await crypto.isEncryptionEnabledInRoom(room.roomId)) && !room.hasEncryptionStateEvent()) {
    ensureActive()
    const { content_uri: url } = await client.uploadContent(file)
    return { ...content, url }
  }
  const { Attachment } = await import('@matrix-org/matrix-sdk-crypto-wasm')
  const encrypted = Attachment.encrypt(new Uint8Array(await file.arrayBuffer()))
  try {
    ensureActive()
    const metadata = JSON.parse(encrypted.mediaEncryptionInfo!)
    const { content_uri: url } = await client.uploadContent(
      new Blob([new Uint8Array(encrypted.encryptedData)]),
      {
        type: 'application/octet-stream',
        includeFilename: false,
      },
    )
    return { ...content, file: { ...metadata, url } }
  } finally {
    encrypted.free()
  }
}
