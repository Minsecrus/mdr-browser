/**
 * Offline self-contained CodeMirror 6 Editor Component (@shared/code-editor)
 *
 * Features:
 * - 100% offline bundled languages (JS/TS, Python, C/C++, SQL/SQLite, JSON, YAML, TOML, CSS, HTML, Markdown+fenced code, Rust, Java)
 * - Dynamic Material 3 theme (Light / Dark / Warm Paper + HCT seed accents) driven by CSS custom properties
 *   so switching themes updates every open editor instantaneously without remounting
 * - Crisp configured mono font (Maple Mono / Fira Code / JetBrains Mono / custom) with ligature support, line numbers, active line highlight,
 *   bracket matching, auto-closing brackets/quotes, Tab/Shift+Tab indent, Ctrl+Z/Y history, Ctrl+F search,
 *   Ctrl+/ comment toggle, and optional Ctrl+Enter / Ctrl+S callbacks.
 */

import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
  rectangularSelection,
  type KeyBinding,
} from '@codemirror/view'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  Language,
  StreamLanguage,
  syntaxHighlighting,
  type StreamParser,
} from '@codemirror/language'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  toggleComment,
} from '@codemirror/commands'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import { tags } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { cpp } from '@codemirror/lang-cpp'
import { sql, SQLite } from '@codemirror/lang-sql'
import { css } from '@codemirror/lang-css'
import { json } from '@codemirror/lang-json'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { yaml } from '@codemirror/lang-yaml'
import { html } from '@codemirror/lang-html'
import { rust } from '@codemirror/lang-rust'
import { java } from '@codemirror/lang-java'

export type MdrEditorLang =
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'cpp'
  | 'c'
  | 'sql'
  | 'json'
  | 'yaml'
  | 'toml'
  | 'css'
  | 'html'
  | 'markdown'
  | 'rust'
  | 'java'
  | 'text'

export interface MdrCodeEditorOptions {
  value?: string
  language?: MdrEditorLang
  readOnly?: boolean
  placeholder?: string
  minHeight?: string
  height?: string
  maxHeight?: string
  lineNumbers?: boolean
  lineWrapping?: boolean
  foldGutter?: boolean
  id?: string
  className?: string
  compact?: boolean
  borderless?: boolean
  tabSize?: number
  onChange?: (value: string) => void
  onCtrlEnter?: (value: string) => void
  onCtrlS?: (value: string) => void
  domEventHandlers?: Record<string, (event: Event, view: EditorView) => boolean | void>
}

export interface MdrCodeEditorHandle {
  getValue(): string
  setValue(next: string): void
  setLanguage(lang: MdrEditorLang): void
  setReadOnly(ro: boolean): void
  focus(): void
  destroy(): void
  readonly view: EditorView
  readonly element: HTMLElement
}

// ── Lightweight Offline TOML StreamLanguage ─────────────────────────────────

interface TomlState {
  inTripleQuote: '"""' | "'''" | null
  afterEquals: boolean
}

const tomlStreamParser: StreamParser<TomlState> = {
  name: 'toml',
  startState: () => ({ inTripleQuote: null, afterEquals: false }),
  token(stream, state) {
    if (state.inTripleQuote) {
      const end = state.inTripleQuote
      while (!stream.eol()) {
        if (stream.match(end)) {
          state.inTripleQuote = null
          break
        }
        if (end === '"""' && stream.peek() === '\\') stream.next()
        stream.next()
      }
      return 'string'
    }

    if (stream.sol()) {
      state.afterEquals = false
    }

    if (stream.eatSpace()) return null

    if (stream.peek() === '#') {
      stream.skipToEnd()
      return 'comment'
    }

    // Table headers: [[array.of.tables]] or [table.name]
    if (!state.afterEquals && stream.sol()) {
      if (stream.match(/^\[\[[^\]]+\]\]/) || stream.match(/^\[[^\]]+\]/)) {
        return 'typeName'
      }
    }

    // Multiline strings
    if (stream.match('"""')) {
      state.inTripleQuote = '"""'
      return 'string'
    }
    if (stream.match("'''")) {
      state.inTripleQuote = "'''"
      return 'string'
    }

    // Basic & literal single-line strings
    if (stream.peek() === '"') {
      stream.next()
      while (!stream.eol()) {
        const ch = stream.next()
        if (ch === '\\') {
          stream.next()
        } else if (ch === '"') {
          break
        }
      }
      return 'string'
    }
    if (stream.peek() === "'") {
      stream.next()
      while (!stream.eol()) {
        if (stream.next() === "'") break
      }
      return 'string'
    }

    if (stream.peek() === '=') {
      stream.next()
      state.afterEquals = true
      return 'operator'
    }

    if (stream.match(/^[[\]{},.]/)) {
      return 'punctuation'
    }

    if (state.afterEquals) {
      // Booleans
      if (stream.match(/^(?:true|false)\b/)) return 'bool'
      // ISO 8601 date / time
      if (stream.match(/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/)) {
        return 'number'
      }
      if (stream.match(/^\d{2}:\d{2}:\d{2}(?:\.\d+)?/)) return 'number'
      // Numbers (hex, oct, bin, float, int, inf, nan)
      if (
        stream.match(/^[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|inf|nan)\b/) ||
        stream.match(/^[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?/)
      ) {
        return 'number'
      }
    } else {
      // Bare key before '='
      if (stream.match(/^[A-Za-z0-9_-]+/)) {
        return 'propertyName'
      }
    }

    stream.next()
    return null
  },
  languageData: {
    commentTokens: { line: '#' },
  },
}

const tomlLanguage = StreamLanguage.define(tomlStreamParser)

// ── Language Resolver & Markdown Fenced Code Block Support ──────────────────

export function normalizeEditorLang(raw: string | null | undefined): MdrEditorLang {
  const s = (raw ?? '').trim().toLowerCase()
  switch (s) {
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'javascript':
      return 'javascript'
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'typescript':
      return 'typescript'
    case 'py':
    case 'python':
    case 'python3':
      return 'python'
    case 'cpp':
    case 'c++':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hxx':
      return 'cpp'
    case 'c':
    case 'h':
      return 'c'
    case 'sql':
    case 'sqlite':
    case 'mysql':
    case 'postgres':
    case 'postgresql':
      return 'sql'
    case 'json':
    case 'jsonc':
    case 'jsonl':
      return 'json'
    case 'yaml':
    case 'yml':
      return 'yaml'
    case 'toml':
      return 'toml'
    case 'css':
    case 'scss':
      return 'css'
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return 'html'
    case 'md':
    case 'markdown':
    case 'gfm':
      return 'markdown'
    case 'rs':
    case 'rust':
      return 'rust'
    case 'java':
      return 'java'
    default:
      return 'text'
  }
}

const markdownCodeLangCache = new Map<MdrEditorLang, Language>()

function getCachedLanguage(lang: MdrEditorLang): Language | null {
  if (lang === 'text' || lang === 'markdown') return null
  const cached = markdownCodeLangCache.get(lang)
  if (cached) return cached

  let resolved: Language | null = null
  switch (lang) {
    case 'javascript':
      resolved = javascript({ jsx: true }).language
      break
    case 'typescript':
      resolved = javascript({ typescript: true, jsx: true }).language
      break
    case 'python':
      resolved = python().language
      break
    case 'cpp':
    case 'c':
      resolved = cpp().language
      break
    case 'sql':
      resolved = SQLite.language
      break
    case 'json':
      resolved = json().language
      break
    case 'yaml':
      resolved = yaml().language
      break
    case 'toml':
      resolved = tomlLanguage
      break
    case 'css':
      resolved = css().language
      break
    case 'html':
      resolved = html().language
      break
    case 'rust':
      resolved = rust().language
      break
    case 'java':
      resolved = java().language
      break
  }

  if (resolved) markdownCodeLangCache.set(lang, resolved)
  return resolved
}

function resolveMarkdownCodeLang(info: string): Language | null {
  const token = info.trim().split(/\s+/)[0]
  if (!token) return null
  return getCachedLanguage(normalizeEditorLang(token))
}

function resolveLanguageExtension(lang: MdrEditorLang): Extension {
  switch (lang) {
    case 'javascript':
      return javascript({ jsx: true })
    case 'typescript':
      return javascript({ typescript: true, jsx: true })
    case 'python':
      return python()
    case 'cpp':
    case 'c':
      return cpp()
    case 'sql':
      return sql({ dialect: SQLite })
    case 'json':
      return json()
    case 'yaml':
      return yaml()
    case 'toml':
      return tomlLanguage
    case 'css':
      return css()
    case 'html':
      return html()
    case 'markdown':
      return markdown({
        base: markdownLanguage,
        codeLanguages: resolveMarkdownCodeLang,
        completeHTMLTags: false,
      })
    case 'rust':
      return rust()
    case 'java':
      return java()
    case 'text':
    default:
      return []
  }
}

// ── Dynamic Material 3 Theme & Syntax Highlighting ──────────────────────────

const STYLE_ELEMENT_ID = 'mdr-cm6-styles'

const MDR_CM6_CSS = `
:root,
:root[data-theme='light'] {
  --mdr-syn-kw: #7c3aed;
  --mdr-syn-str: #146c2e;
  --mdr-syn-num: #b45309;
  --mdr-syn-fn: #0b57d0;
  --mdr-syn-type: #007580;
  --mdr-syn-prop: #0550ae;
  --mdr-syn-comment: #6e7781;
  --mdr-syn-op: #57606a;
  --mdr-syn-meta: #b3261e;
  --mdr-syn-heading: #0b57d0;
  --mdr-syn-link: #1a73e8;
}

:root[data-theme='paper'] {
  --mdr-syn-kw: #7b3f7d;
  --mdr-syn-str: #2f6938;
  --mdr-syn-num: #9c4a12;
  --mdr-syn-fn: #825224;
  --mdr-syn-type: #1e6b6b;
  --mdr-syn-prop: #3d5a80;
  --mdr-syn-comment: #8a7d69;
  --mdr-syn-op: #695c4b;
  --mdr-syn-meta: #a62b21;
  --mdr-syn-heading: #825224;
  --mdr-syn-link: #2b5e8f;
}

:root[data-theme='dark'] {
  --mdr-syn-kw: #c586c0;
  --mdr-syn-str: #81c995;
  --mdr-syn-num: #f6ad55;
  --mdr-syn-fn: #8ab4f8;
  --mdr-syn-type: #56d4c8;
  --mdr-syn-prop: #9cdcfe;
  --mdr-syn-comment: #8e918f;
  --mdr-syn-op: #bdc1c6;
  --mdr-syn-meta: #f28b82;
  --mdr-syn-heading: #a8c7fa;
  --mdr-syn-link: #8ab4f8;
}

.mdr-cm-host {
  position: relative;
  width: 100%;
  min-width: 0;
  border-radius: 12px;
  border: 1px solid var(--md-sys-color-outline-variant);
  background: var(--md-sys-color-surface-container-lowest);
  overflow: hidden;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.mdr-cm-host:focus-within {
  border-color: var(--md-sys-color-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--md-sys-color-primary) 18%, transparent);
}

.mdr-cm-host.is-borderless {
  border: 0;
  border-radius: 0;
  box-shadow: none !important;
  background: var(--md-sys-color-surface);
}

.mdr-cm-host.is-compact {
  border-radius: 10px;
}

.mdr-cm-host.is-readonly {
  background: color-mix(in srgb, var(--md-sys-color-surface-container-low) 58%, var(--md-sys-color-surface-container-lowest));
}

.mdr-cm-host.is-readonly .cm-cursor {
  opacity: 0.45;
}

.mdr-cm-host .cm-editor {
  height: var(--mdr-cm-editor-height, auto);
  min-height: var(--mdr-cm-min-height, 120px);
  max-height: var(--mdr-cm-max-height, none);
  font-family: var(--mdr-font-mono);
  font-size: var(--mdr-font-mono-size, 13px);
  font-feature-settings: var(--mdr-font-ligatures, 'liga' 1, 'calt' 1);
}

.mdr-cm-host .cm-scroller,
.mdr-cm-host .cm-content,
.mdr-cm-host .cm-gutters {
  font-family: var(--mdr-font-mono);
  font-feature-settings: var(--mdr-font-ligatures, 'liga' 1, 'calt' 1);
}

.mdr-cm-host .cm-scroller {
  min-height: var(--mdr-cm-min-height, 120px);
}

.mdr-cm-host.is-compact .cm-editor {
  font-size: 12.5px;
}

.mdr-cm-host.is-compact .cm-content {
  padding: 6px 0;
}

.mdr-cm-host.is-compact .cm-lineNumbers .cm-gutterElement {
  min-width: 30px;
  padding: 0 7px 0 6px;
}

/* Search Panel (Ctrl+F) M3 styling */
.mdr-cm-host .cm-panels {
  background: var(--md-sys-color-surface-container);
  color: var(--md-sys-color-on-surface);
  font-family: var(--mdr-font-ui);
  font-size: 12px;
}

.mdr-cm-host .cm-search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
}

.mdr-cm-host .cm-search input.cm-textfield {
  height: 26px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--md-sys-color-outline-variant);
  background: var(--md-sys-color-surface-container-lowest);
  color: var(--md-sys-color-on-surface);
  font-family: var(--mdr-font-mono);
  font-feature-settings: var(--mdr-font-ligatures, 'liga' 1, 'calt' 1);
  font-size: 12px;
  outline: none;
}

.mdr-cm-host .cm-search input.cm-textfield:focus {
  border-color: var(--md-sys-color-primary);
}

.mdr-cm-host .cm-search button.cm-button {
  height: 26px;
  padding: 0 10px;
  border-radius: 9999px;
  border: 1px solid var(--md-sys-color-outline-variant);
  background: var(--md-sys-color-surface-container-high);
  background-image: none;
  color: var(--md-sys-color-on-surface);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.mdr-cm-host .cm-search button.cm-button:hover {
  background: var(--md-sys-color-primary-container);
  color: var(--md-sys-color-on-primary-container);
  border-color: transparent;
}

.mdr-cm-host .cm-search label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--md-sys-color-on-surface-variant);
  cursor: pointer;
}

.mdr-cm-host .cm-search button[name='close'] {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: var(--md-sys-color-on-surface-variant);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 6px;
}

.mdr-cm-host .cm-search button[name='close']:hover {
  background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent);
  color: var(--md-sys-color-on-surface);
}
`

function ensureCodeEditorStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ELEMENT_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ELEMENT_ID
  style.textContent = MDR_CM6_CSS
  document.head.appendChild(style)
}

const mdrEditorTheme = EditorView.theme({
  '&': {
    color: 'var(--md-sys-color-on-surface)',
    backgroundColor: 'transparent',
    fontFamily: "var(--mdr-font-mono, 'Maple Mono', ui-monospace, monospace)",
    fontSize: 'var(--mdr-font-mono-size, 13px)',
    fontFeatureSettings: "var(--mdr-font-ligatures, 'liga' 1, 'calt' 1)",
    lineHeight: '1.6',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: "var(--mdr-font-mono, 'Maple Mono', ui-monospace, monospace)",
    fontFeatureSettings: "var(--mdr-font-ligatures, 'liga' 1, 'calt' 1)",
    lineHeight: '1.6',
    overflow: 'auto',
  },
  '.cm-content': {
    fontFamily: 'inherit',
    fontFeatureSettings: 'inherit',
    caretColor: 'var(--md-sys-color-primary)',
    padding: '10px 0',
  },
  '.cm-line': {
    padding: '0 12px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--md-sys-color-primary)',
    borderLeftWidth: '1.8px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: 'color-mix(in srgb, var(--md-sys-color-primary) 22%, transparent)',
    },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-on-surface) 4.5%, transparent)',
  },
  '.cm-gutters': {
    fontFamily: 'inherit',
    fontFeatureSettings: 'inherit',
    backgroundColor:
      'color-mix(in srgb, var(--md-sys-color-surface-container-low) 72%, var(--md-sys-color-surface-container-lowest))',
    color: 'var(--md-sys-color-outline)',
    borderRight: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 46%, transparent)',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 10px 0 8px',
    minWidth: '38px',
    fontSize: '11.5px',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-foldGutter .cm-gutterElement': {
    padding: '0 4px 0 2px',
    fontSize: '11px',
    opacity: '0.68',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-primary) 10%, transparent)',
    color: 'var(--md-sys-color-on-surface)',
    fontWeight: '600',
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-primary) 18%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--md-sys-color-primary) 44%, transparent)',
    borderRadius: '3px',
  },
  '.cm-nonmatchingBracket': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-error) 20%, transparent)',
    outline: '1px solid color-mix(in srgb, var(--md-sys-color-error) 55%, transparent)',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-tertiary) 18%, transparent)',
    borderRadius: '2px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-warning) 28%, transparent)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--md-sys-color-primary) 34%, transparent)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent)',
  },
  '.cm-panels.cm-panels-bottom': {
    borderTop: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent)',
  },
  '.cm-tooltip': {
    borderRadius: '10px',
    backgroundColor: 'var(--md-sys-color-surface-container-high)',
    color: 'var(--md-sys-color-on-surface)',
    border: '1px solid var(--md-sys-color-outline-variant)',
    boxShadow: 'var(--md-sys-elevation-2)',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul': {
    fontFamily: "var(--mdr-font-mono, 'Maple Mono', ui-monospace, monospace)",
    fontFeatureSettings: "var(--mdr-font-ligatures, 'liga' 1, 'calt' 1)",
    fontSize: '12px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--md-sys-color-primary-container)',
    color: 'var(--md-sys-color-on-primary-container)',
  },
  '.cm-placeholder': {
    color: 'var(--md-sys-color-outline)',
  },
})

const mdrHighlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
    ],
    color: 'var(--mdr-syn-kw)',
    fontWeight: '500',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.character, tags.attributeValue],
    color: 'var(--mdr-syn-str)',
  },
  {
    tag: [
      tags.number,
      tags.integer,
      tags.float,
      tags.bool,
      tags.null,
      tags.atom,
      tags.constant(tags.variableName),
    ],
    color: 'var(--mdr-syn-num)',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.function(tags.variableName)),
      tags.standard(tags.variableName),
    ],
    color: 'var(--mdr-syn-fn)',
  },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.namespace,
      tags.tagName,
      tags.standard(tags.typeName),
    ],
    color: 'var(--mdr-syn-type)',
  },
  {
    tag: [tags.propertyName, tags.attributeName, tags.labelName],
    color: 'var(--mdr-syn-prop)',
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: 'var(--mdr-syn-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [
      tags.operator,
      tags.punctuation,
      tags.bracket,
      tags.brace,
      tags.squareBracket,
      tags.paren,
      tags.separator,
      tags.derefOperator,
    ],
    color: 'var(--mdr-syn-op)',
  },
  {
    tag: [
      tags.meta,
      tags.processingInstruction,
      tags.regexp,
      tags.escape,
      tags.macroName,
      tags.annotation,
    ],
    color: 'var(--mdr-syn-meta)',
  },
  {
    tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4],
    color: 'var(--mdr-syn-heading)',
    fontWeight: '650',
  },
  {
    tag: [tags.link, tags.url],
    color: 'var(--mdr-syn-link)',
    textDecoration: 'underline',
  },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  {
    tag: tags.invalid,
    color: 'var(--md-sys-color-error)',
    textDecoration: 'underline wavy var(--md-sys-color-error)',
  },
])

// ── Public Mount Helper ─────────────────────────────────────────────────────

export function mountCodeEditor(
  container: HTMLElement,
  options: MdrCodeEditorOptions = {},
): MdrCodeEditorHandle {
  ensureCodeEditorStyles()

  const initialLang: MdrEditorLang = options.language ?? 'text'
  const initialReadOnly = Boolean(options.readOnly)
  const tabSize = options.tabSize ?? 2
  const showLineNumbers = options.lineNumbers ?? true

  const wrapper = document.createElement('div')
  wrapper.className = [
    'mdr-cm-host',
    options.compact ? 'is-compact' : '',
    options.borderless ? 'is-borderless' : '',
    initialReadOnly ? 'is-readonly' : '',
    options.className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  if (options.id) wrapper.id = options.id
  wrapper.dataset.mdrCodeEditor = 'true'
  wrapper.dataset.lang = initialLang

  if (options.minHeight) wrapper.style.setProperty('--mdr-cm-min-height', options.minHeight)
  if (options.height) {
    wrapper.style.height = options.height
    wrapper.style.setProperty('--mdr-cm-editor-height', '100%')
  }
  if (options.maxHeight) wrapper.style.setProperty('--mdr-cm-max-height', options.maxHeight)

  container.appendChild(wrapper)

  const languageCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()

  let suppressChange = false

  const priorityBindings: KeyBinding[] = []
  if (options.onCtrlEnter) {
    const cb = options.onCtrlEnter
    priorityBindings.push({
      key: 'Mod-Enter',
      run: (v) => {
        cb(v.state.doc.toString())
        return true
      },
    })
  }
  if (options.onCtrlS) {
    const cb = options.onCtrlS
    priorityBindings.push({
      key: 'Mod-s',
      run: (v) => {
        cb(v.state.doc.toString())
        return true
      },
    })
  }

  const extensions: Extension[] = [
    mdrEditorTheme,
    syntaxHighlighting(mdrHighlightStyle, { fallback: true }),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    EditorState.tabSize.of(tabSize),
    indentUnit.of(' '.repeat(Math.max(1, tabSize))),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ closeOnBlur: true }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    languageCompartment.of(resolveLanguageExtension(initialLang)),
    readOnlyCompartment.of(EditorState.readOnly.of(initialReadOnly)),
    keymap.of([
      { key: 'Mod-/', run: toggleComment },
      { key: 'Ctrl-Shift-z', run: redo, preventDefault: true },
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]),
  ]

  if (priorityBindings.length > 0) {
    extensions.push(Prec.highest(keymap.of(priorityBindings)))
  }

  if (showLineNumbers) {
    extensions.push(lineNumbers(), highlightActiveLineGutter())
  }

  if (options.foldGutter) {
    extensions.push(foldGutter())
  }

  if (options.lineWrapping) {
    extensions.push(EditorView.lineWrapping)
  }

  if (options.placeholder) {
    extensions.push(placeholderExt(options.placeholder))
  }

  if (options.onChange) {
    const onChange = options.onChange
    extensions.push(
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !suppressChange) {
          onChange(update.state.doc.toString())
        }
      }),
    )
  }

  if (options.domEventHandlers) {
    extensions.push(EditorView.domEventHandlers(options.domEventHandlers))
  }

  const view = new EditorView({
    state: EditorState.create({
      doc: options.value ?? '',
      extensions,
    }),
    parent: wrapper,
  })

  // Re-measure line metrics whenever root font CSS variables or web fonts update live
  let disposed = false
  let fontObserver: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    fontObserver = new MutationObserver(() => {
      if (!disposed) view.requestMeasure()
    })
    fontObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    })
  }
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    void document.fonts.ready.then(() => {
      if (!disposed) view.requestMeasure()
    })
  }

  return {
    getValue(): string {
      return view.state.doc.toString()
    },
    setValue(next: string): void {
      const current = view.state.doc.toString()
      if (current === next) return
      suppressChange = true
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: next },
        })
      } finally {
        suppressChange = false
      }
    },
    setLanguage(lang: MdrEditorLang): void {
      wrapper.dataset.lang = lang
      view.dispatch({
        effects: languageCompartment.reconfigure(resolveLanguageExtension(lang)),
      })
    },
    setReadOnly(ro: boolean): void {
      wrapper.classList.toggle('is-readonly', ro)
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(ro)),
      })
    },
    focus(): void {
      view.focus()
    },
    destroy(): void {
      disposed = true
      fontObserver?.disconnect()
      fontObserver = null
      view.destroy()
      wrapper.remove()
    },
    view,
    element: wrapper,
  }
}
