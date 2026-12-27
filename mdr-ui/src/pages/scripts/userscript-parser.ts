import type { UserScriptRecord } from '@shared/index'

export interface ParsedUserScriptMeta {
  name: string
  namespace: string
  version: string
  description: string
  author: string
  matches: string[]
  includes: string[]
  excludes: string[]
  runAt: UserScriptRecord['runAt']
  grants: string[]
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Parses a standard Violentmonkey / Tampermonkey ==UserScript== metadata block.
 */
export function parseUserScriptHeader(code: string, fallbackName = 'Untitled Script'): ParsedUserScriptMeta {
  const meta: ParsedUserScriptMeta = {
    name: fallbackName,
    namespace: 'mdr://scripts',
    version: '1.0.0',
    description: '',
    author: '',
    matches: [],
    includes: [],
    excludes: [],
    runAt: 'document-idle',
    grants: [],
  }

  const blockMatch = /\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/.exec(code)
  if (!blockMatch) return meta

  const lines = blockMatch[1].split(/\r?\n/)
  for (const raw of lines) {
    const m = /^\s*\/\/\s*@([a-zA-Z0-9_-]+)\s+(.+?)\s*$/.exec(raw)
    if (!m) continue
    const key = m[1].toLowerCase()
    const val = m[2].trim()
    switch (key) {
      case 'name':
        meta.name = val
        break
      case 'namespace':
        meta.namespace = val
        break
      case 'version':
        meta.version = val
        break
      case 'description':
        meta.description = val
        break
      case 'author':
        meta.author = val
        break
      case 'match':
        meta.matches.push(val)
        break
      case 'include':
        meta.includes.push(val)
        break
      case 'exclude':
        meta.excludes.push(val)
        break
      case 'run-at':
        if (val === 'document-start' || val === 'document-end' || val === 'document-idle') {
          meta.runAt = val
        }
        break
      case 'grant':
        if (!meta.grants.includes(val)) meta.grants.push(val)
        break
    }
  }

  return meta
}

export function scriptFromCode(code: string, existing?: UserScriptRecord, fallbackName?: string): UserScriptRecord {
  const parsed = parseUserScriptHeader(code, fallbackName ?? existing?.name ?? 'Untitled Script')
  const allMatches = [...parsed.matches, ...parsed.includes]
  return {
    id: existing?.id ?? `us_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: parsed.name,
    namespace: parsed.namespace,
    version: parsed.version,
    matches: allMatches.length ? allMatches : ['*://*/*'],
    runAt: parsed.runAt,
    grants: parsed.grants.length ? parsed.grants : ['none'],
    code,
    enabled: existing?.enabled ?? true,
    updatedAt: Date.now(),
  }
}

export type ScriptTemplateId = 'blank' | 'gm-style' | 'gm-xhr' | 'gm-storage-menu'

export const SCRIPT_TEMPLATES: { id: ScriptTemplateId; label: string; code: string }[] = [
  {
    id: 'blank',
    label: 'Basic (document-idle)',
    code: `// ==UserScript==
// @name         New MDR Script
// @namespace    mdr://scripts
// @version      1.0.0
// @match        https://*/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';
  console.log('[mdr-script] active on', location.hostname);
})();
`,
  },
  {
    id: 'gm-style',
    label: 'GM_addStyle (Zero-Flicker document-start)',
    code: `// ==UserScript==
// @name         Zero-Flicker Custom Style
// @namespace    mdr://scripts
// @version      1.0.0
// @match        https://example.com/*
// @run-at       document-start
// @grant        GM_addStyle
// ==/UserScript==

GM_addStyle(\`
  .cookie-banner, .sidebar-promo {
    display: none !important;
  }
  main {
    max-width: 820px;
    margin: 0 auto;
  }
\`);
`,
  },
  {
    id: 'gm-xhr',
    label: 'GM_xmlhttpRequest (CORS-Free Fetch)',
    code: `// ==UserScript==
// @name         CORS-Free API Fetcher
// @namespace    mdr://scripts
// @version      1.0.0
// @match        https://github.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// ==/UserScript==

GM_xmlhttpRequest({
  method: 'GET',
  url: 'https://api.github.com/zen',
  onload(res) {
    console.log('[GM_xhr]', res.status, res.responseText);
  },
  onerror(err) {
    console.error('[GM_xhr error]', err);
  },
});
`,
  },
  {
    id: 'gm-storage-menu',
    label: 'GM_getValue + GM_registerMenuCommand',
    code: `// ==UserScript==
// @name         Stateful Site Helper
// @namespace    mdr://scripts
// @version      1.0.0
// @match        https://*/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  const KEY = 'compact_mode';
  let compact = Boolean(GM_getValue(KEY, false));

  const apply = () => {
    document.documentElement.dataset.mdrCompact = compact ? '1' : '0';
  };

  GM_addStyle('html[data-mdr-compact="1"] aside { display: none !important; }');
  GM_registerMenuCommand('Toggle Compact Mode', () => {
    compact = !compact;
    GM_setValue(KEY, compact);
    apply();
  });

  apply();
})();
`,
  },
]

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
  'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if',
  'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'switch',
  'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
])

const GM_APIS = new Set([
  'GM_xmlhttpRequest', 'GM_addStyle', 'GM_getValue', 'GM_setValue', 'GM_deleteValue',
  'GM_listValues', 'GM_registerMenuCommand', 'GM_openInTab', 'GM_setClipboard', 'unsafeWindow',
])

/**
 * Lightweight self-contained JS syntax highlighter using M3 semantic tokens (zero external theme CSS).
 */
export function highlightJs(code: string): string {
  const tokenRe =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g
  let out = ''
  let last = 0
  let m: RegExpExecArray | null

  while ((m = tokenRe.exec(code)) !== null) {
    if (m.index > last) out += escapeHtml(code.slice(last, m.index))
    const tok = m[0]
    const esc = escapeHtml(tok)
    if (tok.startsWith('//') || tok.startsWith('/*')) {
      const isMeta = /^\/\/\s*(?:==\/?UserScript==|@[a-zA-Z0-9_-]+)/.test(tok)
      out += `<span class="${isMeta ? 'syn-meta' : 'syn-cmt'}">${esc}</span>`
    } else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
      out += `<span class="syn-str">${esc}</span>`
    } else if (/^\d/.test(tok)) {
      out += `<span class="syn-num">${esc}</span>`
    } else if (GM_APIS.has(tok)) {
      out += `<span class="syn-gm">${esc}</span>`
    } else if (JS_KEYWORDS.has(tok)) {
      out += `<span class="syn-kw">${esc}</span>`
    } else {
      out += esc
    }
    last = m.index + tok.length
  }

  if (last < code.length) out += escapeHtml(code.slice(last))
  return out
}
