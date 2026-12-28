import type { MatrixEngine, Message } from './engine'

type Attachment = NonNullable<Message['file']>

const MAX_KEPT = 300
const EDGE = 320

// An element keeps the decoded picture, so that the history can be rendered
// again without flicker. Its address stays valid for copies of the element.
function decode(blob: Blob) {
  const image = new Image()
  image.alt = ''
  image.draggable = false
  image.src = URL.createObjectURL(blob)
  return image
}
const release = (image: HTMLImageElement) => URL.revokeObjectURL(image.src)

/** Pictures the user is about to send, straight from the file. */
const local = new WeakMap<File, HTMLImageElement>()
export function localPicture(file: File) {
  let image = local.get(file)
  if (!image) local.set(file, (image = decode(file)))
  return image
}
export function forgetLocal(file: File) {
  const image = local.get(file)
  if (image) release(image)
  local.delete(file)
}

/** Thumbnails of one account by their address on the server. */
export class Pictures {
  private images = new Map<string, HTMLImageElement>()
  private loading = new Set<string>()
  private broken = new Set<string>()

  constructor(private engine: MatrixEngine) {}

  get(file: Attachment) {
    const image = file.local ? localPicture(file.local) : this.images.get(file.key)
    // The same picture can appear twice, an element cannot.
    return image?.isConnected ? (image.cloneNode() as HTMLImageElement) : image
  }

  /** The server has this file now. Go on showing the local copy. */
  sent(key: string, file: File) {
    this.keep(key, localPicture(file))
    local.delete(file)
  }

  /** True once there is something new to show. */
  async load(roomId: string, message: Message) {
    const key = message.file?.key
    if (!key || this.images.has(key) || this.loading.has(key) || this.broken.has(key)) return false
    this.loading.add(key)
    try {
      this.keep(key, decode(await this.engine.picture(roomId, message.id)))
      return true
    } catch {
      this.broken.add(key)
      return false
    } finally {
      this.loading.delete(key)
    }
  }

  retryBroken() {
    this.broken.clear()
  }

  private keep(key: string, image: HTMLImageElement) {
    const previous = this.images.get(key)
    if (previous && previous !== image) release(previous)
    this.images.set(key, image)
    for (const [old, unused] of this.images) {
      if (this.images.size <= MAX_KEPT) break
      if (unused.isConnected || old === key) continue
      release(unused)
      this.images.delete(old)
    }
  }

  clear() {
    this.images.forEach(release)
    this.images.clear()
  }
}

/** Reserves the final space before the picture arrives, where the sender gave its size. */
export function showPicture(slot: HTMLElement, file: Attachment, image?: HTMLImageElement) {
  const fit = (width = 0, height = 0) => {
    const scale = width && height ? Math.min(1, EDGE / width, EDGE / height) : 0
    slot.style.width = (scale ? Math.max(72, Math.round(width * scale)) : 240) + 'px'
    slot.style.aspectRatio = scale ? width + ' / ' + height : '4 / 3'
  }
  fit(file.width || image?.naturalWidth, file.height || image?.naturalHeight)
  if (!image) return
  if (!file.width && !image.complete)
    image.addEventListener('load', () => fit(image.naturalWidth, image.naturalHeight), { once: true })
  slot.prepend(image)
}

export async function copyPicture(load: () => Promise<Blob>) {
  // The clipboard only takes PNG. Hand over a promise to keep the user's click.
  const png = async () => {
    const bitmap = await createImageBitmap(await load())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    bitmap.close()
    return canvas.convertToBlob({ type: 'image/png' })
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })])
}
