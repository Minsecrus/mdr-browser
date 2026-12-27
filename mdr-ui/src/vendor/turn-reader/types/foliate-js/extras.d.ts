import type { Book } from './view.js'

export interface ComicArchiveLoader {
  entries: { filename: string }[]
  loadBlob(name: string): Promise<Blob>
  getSize(name: string): number
}

export function makeComicBook(loader: ComicArchiveLoader, file: { name: string }): Book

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
