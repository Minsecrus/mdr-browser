export interface MdrPatch {
  id?: string
  kind?: 'css' | 'hide' | 'dom'
  selector?: string
  payload?: string
}

export type MdrModuleName = 'reading' | 'uiux' | 'advanced' | 'page-tools'

export interface MdrAgentConfig {
  vimEnabled: boolean
  gesturesEnabled: boolean
  superDragEnabled: boolean
  miniMenuEnabled: boolean
  videoGesturesEnabled: boolean
  codeRunnerEnabled: boolean
  dwellIndexEnabled: boolean
  godMode: boolean
  autoReader: boolean
  timeDilation?: number
  videoRate?: number
  blockAutoplay?: boolean
  domPatches?: MdrPatch[]
  monoFont?: string
  fontLigatures?: boolean
}

export interface MdrHostBridge {
  send(type: string, payload?: unknown): void
  request?: <T = unknown>(type: string, payload?: unknown) => Promise<T>
}

export interface ShadowOverlayHandle {
  host: HTMLDivElement
  shadow: ShadowRoot
  root: HTMLDivElement
  destroy: () => void
}

export type MdrActionHandler = (args: Record<string, unknown>, raw?: unknown) => unknown
export type MdrModuleHandlers = Record<string, MdrActionHandler>

export interface DesignTokenSnapshot {
  colors: string[]
  fonts: string[]
  fontSizes: string[]
  radii: string[]
  shadows: string[]
}

export interface MdrPageStateSnapshot {
  url: string
  reqId?: string
  redline: boolean
  a11yAudit: boolean
  tabOrder: boolean
  easingEditor: boolean
  translateBilingual: boolean
  readerView: boolean
  focusRuler: boolean
  godMode: boolean
  distractionPicker: boolean
  tearOffPicker: boolean
  physicsDestruction: boolean
}

export interface MdrPageAgentApi {
  version: string
  configure(patch: Partial<MdrAgentConfig>): void
  godMode(enabled: boolean, spoofVisibility?: boolean): unknown
  distractionPicker(enabled: boolean): unknown
  redline(enabled: boolean): unknown
  a11yAudit(enabled: boolean): unknown
  tabOrder(enabled: boolean): unknown
  vimHints(enabled: boolean, openInBackground?: boolean): unknown
  readerView(enabled: boolean): unknown
  focusRuler(enabled: boolean): unknown
  translateBilingual(enabled: boolean, opts?: { targetLang?: string; glossary?: Record<string, string> }): unknown
  applyTranslations(items: { id: string; text: string }[]): unknown
  eyeDropper(): unknown
  extractDesignTokens(showDrawer?: boolean): unknown
  easingEditor(enabled: boolean, bezier?: [number, number, number, number]): unknown
  tearOffElement(selector?: string): unknown
  tearOffPicker(enabled: boolean): unknown
  saveSingleFile(): unknown
  assetExtractor(enabled: boolean): unknown
  physicsDestruction(enabled: boolean): unknown
  smartCopy(asTsv?: boolean): unknown
  smartCopyMarkdownLink(): unknown
  extractArticle(): unknown
  applyPatches(patches: MdrPatch[]): void
  invoke(command: string, args?: Record<string, unknown>): unknown
}

declare global {
  interface Window {
    __mdrHost?: MdrHostBridge
    __mdrConfig?: Partial<MdrAgentConfig>
    __mdrRegisterModule?: (name: string, handlers: MdrModuleHandlers) => void
    __mdrDispatch?: (action: string, payload?: unknown) => unknown
    __mdrReportState?: (reqId?: string) => MdrPageStateSnapshot
    __mdrPageAgent?: MdrPageAgentApi
  }
}
