import { KnownMembership, MsgType, type MatrixClient, type MatrixEvent, type Room } from 'matrix-js-sdk'

const MAX_BYTES = 32 * 1024 * 1024
const AVATAR_BYTES = 2 * 1024 * 1024
export const MAX_VOICE_BYTES = 8 * 1024 * 1024
export const MAX_VOICE_MS = 5 * 60 * 1000
const PICTURE_BYTES = 4 * 1024 * 1024
const PICTURE_EDGE = 800
const safeImage = /^image\/(?:jpeg|png|gif|webp|avif)$/i
export const isPicture = (type: string) => safeImage.test(type)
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
  limit = MAX_BYTES,
  thumbnail?: { edge: number; method: 'crop' | 'scale' },
) {
  const { edge, method } = thumbnail ?? {}
  const url = client.mxcUrlToHttp(mxc, edge, edge, method, false, false, true)
  if (!url || new URL(url).origin !== new URL(client.baseUrl).origin)
    throw new Error('附件地址无效')
  // Also refreshes an expired OAuth access token and retries once.
  const response = await client.http.authedFetch(url, {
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
  const blob = await download(client, mxc, AVATAR_BYTES, { edge: 96, method: 'crop' })
  if (!safeImage.test(blob.type)) throw new Error('头像格式不支持')
  return blob
}

export async function mediaBlob(client: MatrixClient, event: MatrixEvent) {
  const data = event.getContent()
  const file = data.file
  if (data.info?.size > MAX_BYTES) throw tooLarge()
  const audio = audioType(data.info?.mimetype)
  const preview = audio && !(data.info?.size > MAX_VOICE_BYTES)
  const blob = await download(client, file ? file.url : data.url, preview ? MAX_VOICE_BYTES : MAX_BYTES)
  const type = preview
    ? audio
    : safeImage.test(data.info?.mimetype)
      ? data.info.mimetype
      : 'application/octet-stream'
  return file ? decrypt(blob, file, type) : blob.slice(0, blob.size, type)
}

async function decrypt(blob: Blob, file: object, type: string) {
  const { Attachment, EncryptedAttachment } = await import('@matrix-org/matrix-sdk-crypto-wasm')
  const encrypted = new EncryptedAttachment(new Uint8Array(await blob.arrayBuffer()), JSON.stringify(file))
  try {
    // The WASM implementation validates the ciphertext hash before decrypting.
    return new Blob([new Uint8Array(Attachment.decrypt(encrypted))], { type })
  } finally {
    encrypted.free()
  }
}

// A server may answer with the original while it has no thumbnail yet.
export const pictureBlob = async (client: MatrixClient, event: MatrixEvent) => shrink(await smallest(client, event))

async function smallest(client: MatrixClient, event: MatrixEvent) {
  const data = event.getContent()
  const { thumbnail_file: small, thumbnail_info: about } = data.info ?? {}
  try {
    if (data.url) {
      const blob = await download(client, data.url, PICTURE_BYTES, { edge: PICTURE_EDGE, method: 'scale' })
      if (safeImage.test(blob.type)) return blob
    } else if (small?.url && safeImage.test(about?.mimetype)) {
      return await decrypt(await download(client, small.url, PICTURE_BYTES), small, about.mimetype)
    }
  } catch {
    // Not every server or sender provides a thumbnail.
  }
  return mediaBlob(client, event)
}

// A photo takes about 50 MB once it is decoded. Animations stay as they are.
async function shrink(blob: Blob) {
  if (blob.type === 'image/gif' || blob.size < 512 * 1024) return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = PICTURE_EDGE / Math.max(bitmap.width, bitmap.height)
    if (scale >= 1) return blob
    const canvas = new OffscreenCanvas(Math.ceil(bitmap.width * scale), Math.ceil(bitmap.height * scale))
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 })
  } finally {
    bitmap.close()
  }
}

async function pictureSize(file: File) {
  if (!safeImage.test(file.type)) return {}
  try {
    const { width: w, height: h } = await createImageBitmap(file)
    return { w, h }
  } catch {
    return {}
  }
}

export async function uploadFile(client: MatrixClient, room: Room, file: File) {
  if (file.size > MAX_BYTES) throw tooLarge()
  const info = {
    mimetype: file.type || 'application/octet-stream',
    size: file.size,
    ...(await pictureSize(file)),
  }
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
