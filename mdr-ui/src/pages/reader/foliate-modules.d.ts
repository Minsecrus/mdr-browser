declare module 'foliate-js/view.js' {
  export interface TocItem {
    label: string
    href: string
    subitems?: TocItem[] | null
  }
  export interface Section {
    id?: string | number
    linear?: string
    size?: number
    cfi?: string
  }
  export interface Book {
    metadata?: Record<string, unknown>
    toc?: TocItem[]
    sections: Section[]
    dir?: string
    rendition?: { layout?: string }
    transformTarget?: EventTarget
    splitTOCHref?(href: string): [string | number, unknown]
    getCover(): Promise<Blob | null>
    destroy?(): void
  }
  export interface Resolved {
    index: number
    anchor?: unknown
  }
  export interface RelocateDetail {
    fraction: number
    section: { current: number; total: number }
    tocItem?: TocItem | null
    cfi: string
    range?: Range
    reason?: string
  }
  export interface Renderer extends HTMLElement {
    readonly start: number
    readonly end: number
    readonly size: number
    readonly viewSize: number
    next(distance?: number): Promise<void>
    prev(distance?: number): Promise<void>
    goTo(target: { index: number; anchor?: number | ((doc: Document) => unknown) }): Promise<void>
    setStyles?(styles: string | [string, string]): void
    getContents(): { index: number; doc: Document }[]
  }
  export class View extends HTMLElement {
    book: Book
    renderer: Renderer
    isFixedLayout: boolean
    lastLocation: RelocateDetail | null
    open(book: Book): Promise<void>
    close(): void
    init(opts: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>
    goTo(target: string | number): Promise<Resolved | undefined>
    goToFraction(fraction: number): Promise<void>
    next(): Promise<void>
    prev(): Promise<void>
    goLeft(): Promise<void>
    goRight(): Promise<void>
    resolveNavigation(target: string | number): Resolved | Promise<Resolved | undefined> | undefined
  }
}

declare module 'foliate-js/epub.js' {
  import type { Book } from 'foliate-js/view.js'
  export interface Loader {
    loadText(name: string): Promise<string | null>
    loadBlob(name: string): Promise<Blob | null>
    getSize(name: string): number
  }
  export class EPUB {
    constructor(loader: Loader)
    init(): Promise<Book>
  }
}

declare module 'foliate-js/mobi.js' {
  import type { Book } from 'foliate-js/view.js'
  export interface MobiFile {
    size: number
    slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> }
  }
  export interface MobiOptions {
    unzlib: (data: Uint8Array) => Uint8Array | Promise<Uint8Array>
  }
  export function isMOBI(file: MobiFile): Promise<boolean>
  export class MOBI {
    constructor(options: MobiOptions)
    open(file: MobiFile): Promise<Book>
  }
}

declare module 'foliate-js/comic-book.js' {
  import type { Book } from 'foliate-js/view.js'
  export interface ComicArchiveLoader {
    entries: { filename: string }[]
    loadBlob(name: string): Promise<Blob>
    getSize(name: string): number
  }
  export function makeComicBook(loader: ComicArchiveLoader, file: { name: string }): Book
}

declare module 'foliate-js/tts.js' {
  export class TTS {
    constructor(
      doc: Document,
      textWalker: unknown,
      highlight: (range: Range) => void,
      granularity?: 'word' | 'sentence',
    )
    start(): string | undefined
    resume(): string | undefined
    prev(paused?: boolean): string | undefined
    next(paused?: boolean): string | undefined
    from(range: Range): string | undefined
    setMark(mark: string): void
  }
}
