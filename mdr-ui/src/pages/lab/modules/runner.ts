/**
 * Hybrid Code Runner Lab Module (mdr://lab?module=runner)
 * - Instant in-browser: JavaScript, TypeScript (annotation stripper), SQL (SQLite WASM), RISC-V (RV32I)
 * - Explicit-click Native: C++, Rust, Python via mdrBridge.fs.runCode()
 */

import type { QueryExecResult } from 'sql.js'
import { mountCodeEditor, type MdrEditorLang } from '@shared/code-editor'
import { mdrBridge } from '@shared/mdr-bridge'
import {
  el,
  escHtml,
  getSqlJs,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { ABI_NAMES, RV_PRESETS, runRv32i } from './rv32i'

type RunnerLang = 'js' | 'ts' | 'sql' | 'riscv' | 'cpp' | 'rust' | 'python'

interface LangSpec {
  id: RunnerLang
  label: string
  engine: 'wasm' | 'native'
  engineLabel: string
  nativeLang?: string
  starter: string
}

const LANG_SPECS: LangSpec[] = [
  {
    id: 'js',
    label: 'JavaScript',
    engine: 'wasm',
    engineLabel: 'WASM / JS',
    starter: `// Instant in-browser JS sandbox
const nums = [1, 2, 3, 4, 5, 6]
const squares = nums.map((n) => n * n)
console.log('squares:', squares)
return squares.reduce((a, b) => a + b, 0)`,
  },
  {
    id: 'ts',
    label: 'TypeScript',
    engine: 'wasm',
    engineLabel: 'WASM / TS',
    starter: `// TypeScript (type annotations stripped in-browser)
interface Vec2 { x: number; y: number }

function norm(v: Vec2): number {
  return Math.hypot(v.x, v.y)
}

const points: Vec2[] = [{ x: 3, y: 4 }, { x: 5, y: 12 }]
for (const p of points) {
  console.log(\`|\${p.x},\${p.y}| = \${norm(p)}\`)
}
return points.map(norm)`,
  },
  {
    id: 'sql',
    label: 'SQL (SQLite)',
    engine: 'wasm',
    engineLabel: 'WASM',
    starter: `-- Real SQLite WASM in-memory database
CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price REAL);
INSERT INTO items VALUES (1, 'Keyboard', 89.5), (2, 'Mouse', 45.0), (3, 'Monitor', 299.0);
SELECT id, name, price, ROUND(price * 0.9, 2) AS sale
FROM items
ORDER BY price DESC;`,
  },
  {
    id: 'riscv',
    label: 'RISC-V (RV32I)',
    engine: 'wasm',
    engineLabel: 'WASM',
    starter: RV_PRESETS.fib.code,
  },
  {
    id: 'cpp',
    label: 'C++ (Native)',
    engine: 'native',
    engineLabel: 'Native',
    nativeLang: 'cpp',
    starter: `#include <iostream>
#include <vector>
int main() {
  std::vector<int> v{1, 1, 2, 3, 5, 8, 13};
  int sum = 0;
  for (int x : v) sum += x;
  std::cout << "sum = " << sum << "\\n";
  return 0;
}`,
  },
  {
    id: 'rust',
    label: 'Rust (Native)',
    engine: 'native',
    engineLabel: 'Native',
    nativeLang: 'rust',
    starter: `fn main() {
    let fib: Vec<u64> = (0..8).scan((0, 1), |s, _| {
        let out = s.0;
        *s = (s.1, s.0 + s.1);
        Some(out)
    }).collect();
    println!("fib = {:?}", fib);
}`,
  },
  {
    id: 'python',
    label: 'Python (Native)',
    engine: 'native',
    engineLabel: 'Native',
    nativeLang: 'python',
    starter: `import math
vals = [round(math.log2(n + 1), 3) for n in (2, 4, 8)]
print("Hick bits:", vals)`,
  },
]

const SPEC_BY_ID = new Map<RunnerLang, LangSpec>(LANG_SPECS.map((s) => [s.id, s]))

const EDITOR_LANG: Record<RunnerLang, MdrEditorLang> = {
  js: 'javascript',
  ts: 'typescript',
  sql: 'sql',
  riscv: 'text',
  cpp: 'cpp',
  rust: 'rust',
  python: 'python',
}

function detectLangFromInput(code: string, sub?: string | null): RunnerLang {
  if (sub) {
    const clean = sub.trim().toLowerCase()
    if (clean === 'js' || clean === 'javascript') return 'js'
    if (clean === 'ts' || clean === 'typescript') return 'ts'
    if (clean === 'sql' || clean === 'sqlite') return 'sql'
    if (clean === 'riscv' || clean === 'rv32i' || clean === 'asm') return 'riscv'
    if (clean === 'cpp' || clean === 'c++' || clean === 'c') return 'cpp'
    if (clean === 'rust' || clean === 'rs') return 'rust'
    if (clean === 'python' || clean === 'py') return 'python'
  }
  const s = code.trim()
  if (!s) return 'js'
  if (/^(SELECT|CREATE|WITH|INSERT|PRAGMA|EXPLAIN|--)\b/i.test(s)) return 'sql'
  if (/#include\s*</.test(s) || /\bstd::/.test(s)) return 'cpp'
  if (/\bfn\s+main\s*\(/.test(s) || /\bprintln!\s*\(/.test(s)) return 'rust'
  if (/\b(addi|ecall|ebreak|jal|lw|sw|bge|blt)\b/.test(s) && !/[{};]/.test(s)) return 'riscv'
  if (/^(import\s+\w+|def\s+\w+\(|print\()/m.test(s) && !/\bconsole\.log\b/.test(s) && !/;\s*$/m.test(s)) {
    return 'python'
  }
  if (/\b(interface|type)\s+[A-Z]\w*/.test(s) || /:\s*(number|string|boolean|unknown|void|any)\b/.test(s)) {
    return 'ts'
  }
  return 'js'
}

// ── Lightweight TypeScript Type-Annotation Stripper ─────────────────────────

function stripTsTypes(source: string): string {
  // 1. Protect strings, template literals, and comments
  const tokens: string[] = []
  const placeholder = (m: string) => {
    const id = tokens.length
    tokens.push(m)
    return `\uE000${id}\uE001`
  }

  let code = source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g,
    placeholder,
  )

  // 2. Remove `interface Foo { ... }` blocks (balanced braces)
  code = stripBalancedKeywordBlock(code, 'interface')

  // 3. Remove `type Foo = ...;` or newline-terminated type aliases
  code = code.replace(/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*(?:<[^>\n]*>)?\s*=[^\n;]*;?/gm, '')

  // 4. Remove `export ` / `declare ` prefixes
  code = code.replace(/^\s*(?:export|declare)\s+/gm, '')

  // 5. Remove generic parameter lists on function declarations: `function foo<T, U>(`
  code = code.replace(/\bfunction(\s+[A-Za-z_$][\w$]*)?\s*<[^>()\n]+>\s*\(/g, 'function$1(')

  // 6. Strip parameter & return types on function/arrow signatures
  code = stripParamAndReturnTypes(code)

  // 7. Strip variable declaration types: `const x: Type =` / `let x: Type;`
  code = code.replace(
    /\b(const|let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*[^=;\n]+(?=[=;\n])/g,
    '$1 $2',
  )

  // 8. Strip `as Type` assertions
  code = code.replace(/\bas\s+[A-Za-z_$][\w$.[\]<>|&\s]*?(?=[;,)\]}\n]|$)/g, '')

  // 9. Strip access modifiers
  code = code.replace(/\b(?:public|private|protected|readonly)\s+(?=[A-Za-z_$])/g, '')

  // 10. Restore protected strings & comments
  return code.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? '')
}

function stripBalancedKeywordBlock(code: string, kw: string): string {
  const re = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?${kw}\\s+[A-Za-z_$][\\w$]*(?:<[^>{]*>)?(?:\\s+extends\\s+[^{]+)?\\s*\\{`, 'g')
  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    out += code.slice(last, m.index)
    let depth = 1
    let i = m.index + m[0].length
    while (i < code.length && depth > 0) {
      if (code[i] === '{') depth++
      else if (code[i] === '}') depth--
      i++
    }
    last = i
    re.lastIndex = i
  }
  out += code.slice(last)
  return out
}

function stripParamList(params: string): string {
  // Split top-level commas (respecting <>, [], {}, ())
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < params.length; i++) {
    const ch = params[i]
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth++
    else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(params.slice(start, i))
      start = i + 1
    }
  }
  parts.push(params.slice(start))

  return parts
    .map((part) => {
      // Remove `: Type` up to `=` or end of param, only at top-level
      let d = 0
      let colonIdx = -1
      let eqIdx = -1
      for (let i = 0; i < part.length; i++) {
        const ch = part[i]
        if (ch === '(' || ch === '[' || ch === '{' || ch === '<') d++
        else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') d = Math.max(0, d - 1)
        else if (d === 0) {
          if (ch === ':' && colonIdx === -1) colonIdx = i
          else if (ch === '=' && eqIdx === -1) eqIdx = i
        }
      }
      if (colonIdx === -1) return part
      const lhs = part.slice(0, colonIdx).replace(/\?\s*$/, '')
      const rhs = eqIdx > colonIdx ? ' ' + part.slice(eqIdx) : ''
      return lhs + rhs
    })
    .join(',')
}

function stripParamAndReturnTypes(code: string): string {
  // 1. Named / anonymous `function foo(a: T): R {`
  let out = code.replace(
    /(\bfunction\s*[A-Za-z_$]*[\w$]*\s*)\(([^()]*)\)(\s*:\s*[^={\n]+)?(\s*\{)/g,
    (_full, prefix: string, params: string, _ret: string | undefined, tail: string) =>
      `${prefix}(${stripParamList(params)})${tail}`,
  )
  // 2. Arrow functions `(a: T): R =>`
  out = out.replace(
    /(\b(?:async\s+)?)\(([^()]*)\)(\s*:\s*[^={\n]+)?(\s*=>)/g,
    (_full, prefix: string, params: string, _ret: string | undefined, tail: string) =>
      `${prefix}(${stripParamList(params)})${tail}`,
  )
  return out
}

const JS_WORKER_TIMEOUT_MS = 5000
const JS_WORKER_MAX_LINES = 500

interface WorkerRunResult {
  stdout: string
  stderr: string
  exitCode: number
  durationMs: number
}

function runJsInWorker(
  runnable: string,
  stdin: string,
  registerCancel: (cancel: (() => void) | null) => void,
): Promise<WorkerRunResult> {
  const t0 = performance.now()
  const workerSource = `(function () {
  const __post = self.postMessage.bind(self);
  let __emitted = 0;
  const __emit = (type, text) => {
    __emitted += 1;
    if (__emitted <= ${JS_WORKER_MAX_LINES}) {
      __post({ type, text });
    } else if (__emitted === ${JS_WORKER_MAX_LINES + 1}) {
      __post({ type: 'err', text: '[truncated] output limit (${JS_WORKER_MAX_LINES} lines) exceeded' });
    }
  };
  const __fmt = (v) => {
    if (typeof v === 'string') return v;
    if (typeof v === 'undefined') return 'undefined';
    if (typeof v === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
    if (v instanceof Error) return v.stack || v.message || String(v);
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  };
  const __fmtTable = (data) => {
    if (Array.isArray(data) || (data && typeof data === 'object')) {
      try {
        return JSON.stringify(data, null, 2);
      } catch {
        return String(data);
      }
    }
    return __fmt(data);
  };
  const __console = {
    log: (...args) => __emit('out', args.map(__fmt).join(' ')),
    info: (...args) => __emit('out', args.map(__fmt).join(' ')),
    warn: (...args) => __emit('err', '[warn] ' + args.map(__fmt).join(' ')),
    error: (...args) => __emit('err', '[error] ' + args.map(__fmt).join(' ')),
    table: (data, ...rest) =>
      __emit('out', rest.length ? [__fmtTable(data), ...rest.map(__fmt)].join(' ') : __fmtTable(data)),
  };
  const STDIN = ${JSON.stringify(stdin)};
  const __run = async (console, STDIN) => {
${runnable}
  };
  Promise.resolve()
    .then(() => __run(__console, STDIN))
    .then((ret) => {
      if (ret !== undefined) {
        __emit('out', '← ' + __fmt(ret));
      }
      __post({ type: 'done' });
    })
    .catch((err) => {
      const msg = err instanceof Error ? (err.message || String(err)) : String(err);
      __post({ type: 'throw', message: msg });
    });
})();
`

  const blob = new Blob([workerSource], { type: 'application/javascript' })
  const blobUrl = URL.createObjectURL(blob)

  return new Promise<WorkerRunResult>((resolve) => {
    const logs: string[] = []
    const errs: string[] = []
    let worker: Worker
    try {
      worker = new Worker(blobUrl)
    } catch (err) {
      URL.revokeObjectURL(blobUrl)
      resolve({
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: 1,
        durationMs: performance.now() - t0,
      })
      return
    }

    let settled = false
    const finish = (exitCode: number, extraErr?: string) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      registerCancel(null)
      worker.terminate()
      URL.revokeObjectURL(blobUrl)
      if (extraErr) errs.push(extraErr)
      resolve({
        stdout: logs.join('\n'),
        stderr: errs.join('\n'),
        exitCode,
        durationMs: performance.now() - t0,
      })
    }

    const timer = window.setTimeout(() => {
      finish(1, `Execution timed out after ${JS_WORKER_TIMEOUT_MS} ms (worker terminated)`)
    }, JS_WORKER_TIMEOUT_MS)

    registerCancel(() => finish(1, 'Execution cancelled'))

    worker.onmessage = (ev: MessageEvent<{ type?: string; text?: string; message?: string }>) => {
      const msg = ev.data
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'out') {
        logs.push(String(msg.text ?? ''))
      } else if (msg.type === 'err') {
        errs.push(String(msg.text ?? ''))
      } else if (msg.type === 'done') {
        finish(0)
      } else if (msg.type === 'throw') {
        finish(1, String(msg.message ?? 'Uncaught error'))
      }
    }

    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault()
      finish(1, ev.message || 'Worker execution error')
    }

    worker.onmessageerror = () => {
      finish(1, 'Failed to deserialize worker message')
    }
  })
}

// ── Module Definition ───────────────────────────────────────────────────────

const RUNNER_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`

export const runnerModule: LabModuleDefinition = {
  id: 'runner',
  titleEn: 'Code Runner',
  titleZh: '代码运行',
  iconSvg: RUNNER_ICON,
  aliases: ['runner', 'code', 'run', 'exec'],

  mount(ctx: LabContext): LabModuleInstance {
    ctx.timeline.clear()
    const root = ctx.container
    root.innerHTML = ''

    let activeLang: RunnerLang = ctx.initialInput
      ? detectLangFromInput(ctx.initialInput, ctx.initialSub)
      : detectLangFromInput('', ctx.initialSub)

    const codeByLang = new Map<RunnerLang, string>()
    for (const spec of LANG_SPECS) codeByLang.set(spec.id, spec.starter)
    if (ctx.initialInput?.trim()) {
      codeByLang.set(activeLang, ctx.initialInput)
    }

    // Header bar controls
    const langSelect = el('select', { class: 'mdr-select lab-select-sm' })
    for (const spec of LANG_SPECS) {
      const opt = el('option', { value: spec.id, text: spec.label })
      if (spec.id === activeLang) opt.selected = true
      langSelect.appendChild(opt)
    }

    const exitPill = el('span', { class: 'lab-tag', style: 'display:none;', text: '' })
    const durPill = el('span', { class: 'lab-tag', style: 'display:none;', text: '' })

    const runBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Run' })
    const resetSnippetBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Starter' })
    const clearOutBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Clear Output' })

    const codeEditorHost = el('div')
    const codeEditor = mountCodeEditor(codeEditorHost, {
      id: 'runner-code-editor',
      value: codeByLang.get(activeLang) ?? '',
      language: EDITOR_LANG[activeLang],
      minHeight: '260px',
      maxHeight: '460px',
      onChange: (val) => {
        codeByLang.set(activeLang, val)
      },
      onCtrlEnter: () => {
        // For browser engines allow Ctrl+Enter; for native require explicit Run Native click
        if (SPEC_BY_ID.get(activeLang)?.engine !== 'native') {
          void executeCurrent()
        }
      },
    })

    const stdinArea = el('textarea', {
      class: 'lab-code',
      rows: 2,
      placeholder: 'stdin (optional)',
      spellcheck: 'false',
    })
    const stdinWrap = el('div', { style: 'display:flex;flex-direction:column;gap:4px;' }, [
      el('span', { class: 'lab-field-label', text: 'stdin' }),
      stdinArea,
    ])

    const editorBox = el('div', { class: 'lab-box' }, [
      el('div', { class: 'lab-box-head' }, [
        el('div', { class: 'lab-toolbar' }, [
          el('span', { class: 'lab-field-label', text: 'Language' }),
          langSelect,
        ]),
        el('div', { class: 'lab-toolbar' }, [resetSnippetBtn, runBtn]),
      ]),
      codeEditorHost,
      stdinWrap,
    ])

    // Output pane
    const stdoutPre = el('pre', { class: 'lab-output-pre', style: 'max-height:260px;min-height:110px;' })
    const stderrPre = el('pre', {
      class: 'lab-output-pre',
      style: 'max-height:130px;display:none;border-color:var(--md-sys-color-error);color:var(--md-sys-color-error);',
    })
    const richArea = el('div', { style: 'display:flex;flex-direction:column;gap:8px;' })

    const outputBox = el('div', { class: 'lab-box' }, [
      el('div', { class: 'lab-box-head' }, [
        el('div', { class: 'lab-toolbar' }, [
          el('span', { class: 'lab-box-title', text: 'Output' }),
          exitPill,
          durPill,
        ]),
        clearOutBtn,
      ]),
      stdoutPre,
      stderrPre,
      richArea,
    ])

    root.appendChild(el('div', { class: 'lab-grid-main-side' }, [editorBox, outputBox]))

    let running = false
    let cancelActiveWorker: (() => void) | null = null

    function syncLangUi() {
      const spec = SPEC_BY_ID.get(activeLang)!
      langSelect.value = activeLang
      const isNative = spec.engine === 'native'
      runBtn.textContent = isNative ? 'Run Native' : 'Run'
      stdinWrap.style.display = isNative || activeLang === 'js' || activeLang === 'ts' ? 'flex' : 'none'
    }

    function setOutput(opts: {
      stdout?: string
      stderr?: string
      exitCode: number
      durationMs: number
      engine: 'wasm' | 'native'
      richHtml?: string
    }) {
      stdoutPre.textContent = opts.stdout || '(no stdout)'
      if (opts.stderr) {
        stderrPre.style.display = 'block'
        stderrPre.textContent = opts.stderr
      } else {
        stderrPre.style.display = 'none'
        stderrPre.textContent = ''
      }
      richArea.innerHTML = opts.richHtml ?? ''
      exitPill.style.display = ''
      exitPill.textContent = `exit ${opts.exitCode}`
      exitPill.className = `lab-tag ${opts.exitCode === 0 ? 'ok' : 'err'}`
      durPill.style.display = ''
      durPill.textContent = `${opts.durationMs.toFixed(1)} ms`
    }

    async function executeCurrent() {
      if (running) return
      running = true
      runBtn.disabled = true
      const spec = SPEC_BY_ID.get(activeLang)!
      const code = codeEditor.getValue()
      const stdin = stdinArea.value
      codeByLang.set(activeLang, code)

      try {
        if (activeLang === 'js' || activeLang === 'ts') {
          const runnable = activeLang === 'ts' ? stripTsTypes(code) : code
          const res = await runJsInWorker(runnable, stdin, (cancel) => {
            cancelActiveWorker = cancel
          })
          setOutput({
            stdout: res.stdout,
            stderr: res.stderr,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            engine: 'wasm',
          })
        } else if (activeLang === 'sql') {
          const t0 = performance.now()
          const SQL = await getSqlJs()
          const db = new SQL.Database()
          try {
            const results: QueryExecResult[] = db.exec(code)
            const elapsed = performance.now() - t0
            const tablesHtml = results
              .map((res) => {
                const ths = res.columns.map((c) => `<th>${escHtml(c)}</th>`).join('')
                const trs = res.values
                  .slice(0, 100)
                  .map((r) => `<tr>${r.map((v) => `<td>${escHtml(v === null ? 'NULL' : String(v))}</td>`).join('')}</tr>`)
                  .join('')
                return `<div class="lab-table-wrap"><table class="lab-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
              })
              .join('')
            const summary =
              results.length > 0
                ? results.map((r, i) => `Result #${i + 1}: ${r.values.length} rows (${r.columns.join(', ')})`).join('\n')
                : `OK (${db.getRowsModified()} rows modified)`
            setOutput({
              stdout: summary,
              exitCode: 0,
              durationMs: elapsed,
              engine: 'wasm',
              richHtml: tablesHtml,
            })
          } catch (err) {
            setOutput({
              stderr: err instanceof Error ? err.message : String(err),
              exitCode: 1,
              durationMs: performance.now() - t0,
              engine: 'wasm',
            })
          } finally {
            db.close()
          }
        } else if (activeLang === 'riscv') {
          const t0 = performance.now()
          const res = runRv32i(code, { forwarding: true, maxSteps: 800 })
          const elapsed = performance.now() - t0
          if (res.error) {
            setOutput({
              stderr: res.error,
              exitCode: 1,
              durationMs: elapsed,
              engine: 'wasm',
            })
          } else {
            const keyRegs = [10, 11, 12, 13, 5, 6, 7, 2, 1] // a0-a3, t0-t2, sp, ra
            const regHtml = `<div class="lab-reg-grid">${keyRegs
              .map((r) => {
                const val = res.finalRegs[r] ?? 0
                return `<div class="lab-reg ${val !== 0 ? 'changed' : ''}"><span class="lab-reg-name">${ABI_NAMES[r]}</span><span>${val}</span></div>`
              })
              .join('')}</div>`
            const outLines = [
              res.stdout ? res.stdout.trimEnd() : '(no ecall output)',
              `steps=${res.snapshots.length - 1} · cycles=${res.totalCycles} · stalls=${res.totalStalls}`,
            ].join('\n')
            setOutput({
              stdout: outLines,
              exitCode: 0,
              durationMs: elapsed,
              engine: 'wasm',
              richHtml: regHtml,
            })
          }
        } else {
          // Explicit-click Native execution (C++ / Rust / Python) via mdrBridge.fs.runCode
          exitPill.textContent = 'RUNNING...'
          exitPill.className = 'lab-tag warn'
          const res = await mdrBridge.fs.runCode({
            language: spec.nativeLang ?? activeLang,
            code,
            stdin,
          })
          setOutput({
            stdout: res.stdout,
            stderr: res.stderr,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            engine: res.engine,
          })
        }
      } catch (err) {
        setOutput({
          stderr: err instanceof Error ? err.message : String(err),
          exitCode: 1,
          durationMs: 0,
          engine: spec.engine,
        })
      } finally {
        running = false
        runBtn.disabled = false
      }
    }

    langSelect.addEventListener('change', () => {
      codeByLang.set(activeLang, codeEditor.getValue())
      activeLang = langSelect.value as RunnerLang
      codeEditor.setLanguage(EDITOR_LANG[activeLang])
      codeEditor.setValue(codeByLang.get(activeLang) ?? '')
      syncLangUi()
    })

    resetSnippetBtn.addEventListener('click', () => {
      const starter = SPEC_BY_ID.get(activeLang)?.starter ?? ''
      codeByLang.set(activeLang, starter)
      codeEditor.setValue(starter)
    })

    clearOutBtn.addEventListener('click', () => {
      stdoutPre.textContent = ''
      stderrPre.style.display = 'none'
      stderrPre.textContent = ''
      richArea.innerHTML = ''
      exitPill.style.display = 'none'
      exitPill.textContent = ''
      exitPill.className = 'lab-tag'
      durPill.style.display = 'none'
      durPill.textContent = ''
    })

    runBtn.addEventListener('click', () => void executeCurrent())

    syncLangUi()

    // Auto-run only safe in-browser languages when opened with initialInput
    if (ctx.initialInput?.trim() && SPEC_BY_ID.get(activeLang)?.engine === 'wasm') {
      void executeCurrent()
    }

    return {
      destroy() {
        cancelActiveWorker?.()
        cancelActiveWorker = null
        codeEditor.destroy()
        ctx.timeline.clear()
      },
      reset() {
        cancelActiveWorker?.()
        cancelActiveWorker = null
        for (const spec of LANG_SPECS) codeByLang.set(spec.id, spec.starter)
        codeEditor.setValue(codeByLang.get(activeLang) ?? '')
        stdinArea.value = ''
        stdoutPre.textContent = ''
        stderrPre.style.display = 'none'
        richArea.innerHTML = ''
        exitPill.style.display = 'none'
        exitPill.textContent = ''
        exitPill.className = 'lab-tag'
        durPill.style.display = 'none'
        durPill.textContent = ''
      },
      applyInput(input: string) {
        activeLang = detectLangFromInput(input)
        codeByLang.set(activeLang, input)
        codeEditor.setLanguage(EDITOR_LANG[activeLang])
        codeEditor.setValue(input)
        syncLangUi()
        if (SPEC_BY_ID.get(activeLang)?.engine === 'wasm') {
          void executeCurrent()
        }
      },
    }
  },
}
