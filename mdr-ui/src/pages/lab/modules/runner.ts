/**
 * Code runner (mdr://lab?module=runner)
 * - In the browser: JavaScript and TypeScript in a worker, SQL in SQLite (WebAssembly), RISC-V (RV32I)
 * - With the tools of this computer, only after a click: C++, Rust and Python
 */

import { typescriptLanguage } from '@codemirror/lang-javascript'
import { mountCodeEditor, type MdrEditorLang } from '@shared/code-editor'
import { mdrBridge } from '@shared/mdr-bridge'
import { el, getSqlJs, isSql, type LabContext, type LabModuleDefinition, type LabModuleInstance } from '../shared'
import { L, button, facts, field, form, gap, heading, panel, select, split, status, table } from '../ui'
import { ABI_NAMES, RV_PRESETS, runRv32i } from './rv32i'
import './runner.css'

type SyntaxNode = ReturnType<typeof typescriptLanguage.parser.parse>['topNode']

type RunnerLang = 'js' | 'ts' | 'sql' | 'riscv' | 'cpp' | 'rust' | 'python'

interface LangSpec {
  id: RunnerLang
  label: string
  editor: MdrEditorLang
  /** Runs on this computer, and not in the browser. */
  native?: boolean
  /** The name of the standard input, for languages that read it. */
  stdin?: string
  starter: string
}

const RISCV_MAX_STEPS = 10_000
const SQL_MAX_ROWS = 100

const languages = (): LangSpec[] => {
  const stdin = L('标准输入', 'Standard input')
  const stdinJs = L('标准输入，在代码里是 STDIN', 'Standard input, in the code: STDIN')
  return [
    {
      id: 'js',
      label: 'JavaScript',
      editor: 'javascript',
      stdin: stdinJs,
      starter: `// ${L('求平方和', 'The sum of squares')}
const nums = [1, 2, 3, 4, 5, 6]
const squares = nums.map((n) => n * n)
console.log('${L('平方', 'squares')}:', squares)
return squares.reduce((a, b) => a + b, 0)`,
    },
    {
      id: 'ts',
      label: 'TypeScript',
      editor: 'typescript',
      stdin: stdinJs,
      starter: `// ${L('向量的长度', 'The length of vectors')}
interface Vec2 { x: number; y: number }

function norm(v: Vec2): number {
  return Math.hypot(v.x, v.y)
}

const points: Vec2[] = [{ x: 3, y: 4 }, { x: 5, y: 12 }]
for (const p of points) {
  console.log(\`|(\${p.x}, \${p.y})| = \${norm(p)}\`)
}
return points.map(norm)`,
    },
    {
      id: 'sql',
      label: L('SQL（SQLite）', 'SQL (SQLite)'),
      editor: 'sql',
      starter: `-- ${L('打九折后的价格', 'Prices with 10% off')}
CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price REAL);
INSERT INTO items VALUES
  (1, '${L('键盘', 'Keyboard')}', 89.5),
  (2, '${L('鼠标', 'Mouse')}', 45.0),
  (3, '${L('显示器', 'Monitor')}', 299.0);
SELECT id, name, price, ROUND(price * 0.9, 2) AS sale
FROM items
ORDER BY price DESC;`,
    },
    {
      id: 'riscv',
      label: L('RISC-V（RV32I）', 'RISC-V (RV32I)'),
      editor: 'text',
      starter: RV_PRESETS.fib.code,
    },
    {
      id: 'cpp',
      label: L('C++（本机）', 'C++ (this computer)'),
      editor: 'cpp',
      native: true,
      stdin,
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
      label: L('Rust（本机）', 'Rust (this computer)'),
      editor: 'rust',
      native: true,
      stdin,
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
      label: L('Python（本机）', 'Python (this computer)'),
      editor: 'python',
      native: true,
      stdin,
      starter: `import math
vals = [round(math.log2(n + 1), 3) for n in (2, 4, 8)]
print("log2(n + 1):", vals)`,
    },
  ]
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
  if (isSql(s) || /^(--|PRAGMA\b)/i.test(s)) return 'sql'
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

// ── TypeScript to JavaScript ────────────────────────────────────────────────

const TYPE_ONLY = new Set([
  'TypeAnnotation', 'TypePredicate', 'TypeParamList', 'TypeArgList', 'InterfaceDeclaration',
  'TypeAliasDeclaration', 'AmbientDeclaration', 'Privacy', 'Optional', 'readonly', 'abstract', 'override',
])

/**
 * Removes the types with the parser of the editor. Spaces take their place, so that
 * the lines in error messages are those of the program.
 */
function stripTypes(source: string): string {
  const out = source.split('')
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' '
  }
  const text = (node: SyntaxNode) => source.slice(node.from, node.to)

  typescriptLanguage.parser.parse(source).iterate({
    enter({ name, from, to, node }) {
      const parent = node.parent?.name
      if (TYPE_ONLY.has(name)) {
        // a < b && c > (d) looks like a call with types to the parser.
        if (name !== 'TypeArgList' || !/&&|\|\|/.test(text(node))) blank(from, to)
        return false
      }
      // Overloads and abstract methods have no body.
      if ((name === 'FunctionDeclaration' || name === 'MethodDeclaration') && !node.getChild('Block')) {
        blank(from, to)
        return false
      }
      if (name === 'as' || name === 'satisfies') {
        if (parent === 'BinaryExpression') blank(from, node.parent!.to)
      } else if (name === 'PrefixCast') blank(from, node.getChild('>')?.to ?? from)
      else if (name === 'implements') blank(from, node.parent!.getChild('ClassBody')?.from ?? to)
      // The ! of x! and of a field that is set later
      else if (name === 'LogicOp' && (parent === 'PostfixExpression' || parent === 'PropertyDeclaration')) blank(from, to)
      // The parser does not know the type in catch (error: unknown).
      else if (name === 'CatchClause') {
        const [error, block] = [node.getChild('VariableDefinition'), node.getChild('Block')]
        if (error && block) blank(error.to, source.lastIndexOf(')', block.from))
      } else if (name === 'ExportDeclaration') {
        if (node.getChild('ExportGroup') || node.getChild('Star')) blank(from, to)
        else for (const word of ['export', 'default']) blank(node.getChild(word)?.from ?? 0, node.getChild(word)?.to ?? 0)
      } else if (name === 'EnumDeclaration') {
        const id = text(node.getChild('TypeDefinition')!)
        const members = node.getChild('EnumBody')!.getChildren('PropertyName').map((member) => {
          const start = member.nextSibling?.name === 'Equals' ? member.nextSibling.nextSibling : null
          const key = text(member)
          return `const ${key} = $ = ${start ? text(start).replace(/\s+/g, ' ') : '$ + 1'}; ${id}.${key} = ${key}; if (typeof ${key} === 'number') ${id}[${key}] = '${key}';`
        })
        blank(from, to)
        out[from] = `var ${id} = (() => { const ${id} = {}; let $ = -1; ${members.join(' ')} return ${id} })();`
        return false
      } else if (name === 'ParamList' && parent === 'MethodDeclaration') {
        // constructor(private x: number) also sets this.x
        const fields: string[] = []
        for (let part = node.firstChild; part; part = part.nextSibling) {
          if (part.name !== 'Privacy' && part.name !== 'readonly') continue
          while (part.nextSibling && part.name !== 'VariableDefinition') part = part.nextSibling
          fields.push(`this.${text(part)} = ${text(part)};`)
        }
        const block = node.parent!.getChild('Block')!
        const parentCall = block.getChildren('ExpressionStatement').find((statement) => /^super\s*\(/.test(text(statement)))
        if (fields.length) out[parentCall ? parentCall.to - 1 : block.from] += `;${fields.join(' ')}`
      }
      return undefined
    },
  })
  return out.join('')
}

// ── JavaScript in a Worker ──────────────────────────────────────────────────

const JS_WORKER_TIMEOUT_MS = 5000
const JS_WORKER_MAX_LINES = 500

interface RunResult {
  stdout: string
  stderr: string
  exitCode: number
  durationMs: number
}

function runJsInWorker(runnable: string, stdin: string, registerCancel: (cancel: (() => void) | null) => void): Promise<RunResult> {
  const t0 = performance.now()
  const before = `(function () {
  const __post = self.postMessage.bind(self);
  let __emitted = 0;
  const __emit = (type, text) => {
    __emitted += 1;
    if (__emitted <= ${JS_WORKER_MAX_LINES}) __post({ type, text });
    else if (__emitted === ${JS_WORKER_MAX_LINES + 1}) __post({ type: 'err', text: ${JSON.stringify(L(`只显示前 ${JS_WORKER_MAX_LINES} 行`, `Only the first ${JS_WORKER_MAX_LINES} lines are shown`))} });
  };
  const __fmt = (v, inside = false, outer = []) => {
    if (typeof v === 'string') return inside ? JSON.stringify(v) : v;
    if (typeof v === 'bigint') return v + 'n';
    if (Object.is(v, -0)) return '-0';
    if (typeof v === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
    if (v === null || typeof v !== 'object' || v instanceof Error || v instanceof RegExp || v instanceof Date) return String(v);
    if (outer.includes(v)) return '[Circular]';
    const deep = (x) => __fmt(x, true, [...outer, v]);
    const pairs = (list, sign) => (list.length ? '{ ' + list.map(([k, x]) => k + sign + deep(x)).join(', ') + ' }' : '{}');
    if (Array.isArray(v)) return '[' + Array.from(v, deep).join(', ') + ']';
    const name = v.constructor && v.constructor !== Object ? v.constructor.name + ' ' : '';
    if (v instanceof Map) return name + pairs([...v].map(([k, x]) => [deep(k), x]), ' => ');
    if (v instanceof Set || (ArrayBuffer.isView(v) && !(v instanceof DataView))) return name + '[' + Array.from(v, deep).join(', ') + ']';
    return name + pairs(Object.entries(v), ': ');
  };
  const __line = (type, mark) => (...args) => __emit(type, mark + args.map((v) => __fmt(v)).join(' '));
  const __console = {
    log: __line('out', ''),
    info: __line('out', ''),
    debug: __line('out', ''),
    warn: __line('err', ${JSON.stringify(L('警告：', 'Warning: '))}),
    error: __line('err', ${JSON.stringify(L('错误：', 'Error: '))}),
    table: (data) => __emit('out', data && typeof data === 'object' ? JSON.stringify(data, null, 2) : __fmt(data)),
  };
  // The program is over when its last timer is.
  let __open = 1;
  const __close = () => { __open -= 1; if (__open === 0) __post({ type: 'done' }); };
  const __timers = new Set();
  for (const kind of ['Timeout', 'Interval']) {
    const start = self['set' + kind].bind(self);
    const stop = self['clear' + kind].bind(self);
    self['clear' + kind] = (id) => { stop(id); if (__timers.delete(id)) __close(); };
    self['set' + kind] = (run, ms, ...args) => {
      const id = start(() => { run(...args); if (kind === 'Timeout' && __timers.delete(id)) __close(); }, ms);
      __timers.add(id);
      __open += 1;
      return id;
    };
  }
  const STDIN = ${JSON.stringify(stdin)};
  const __run = async (console, STDIN) => {
`
  const after = `
  };
  __run(__console, STDIN)
    .then((ret) => {
      if (ret !== undefined) __emit('out', ${JSON.stringify(L('返回值：', 'Returned: '))} + __fmt(ret));
      __close();
    })
    .catch((err) => {
      const at = err instanceof Error && /blob:\\S*?:(\\d+):\\d+/.exec(err.stack || '');
      __post({ type: 'throw', message: String(err), line: at ? Number(at[1]) : 0 });
    });
})();
`
  const url = URL.createObjectURL(new Blob([before, runnable, after], { type: 'application/javascript' }))
  /** An error with its line in the program. */
  const inLine = (message: string, line: number) => {
    const own = Math.min(line - before.split('\n').length + 1, runnable.split('\n').length)
    return own > 0 ? L(`第 ${own} 行：${message}`, `Line ${own}: ${message}`) : message
  }

  return new Promise<RunResult>((resolve) => {
    const logs: string[] = []
    const errs: string[] = []
    const worker = new Worker(url)

    let settled = false
    const finish = (exitCode: number, extraErr?: string) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      registerCancel(null)
      worker.terminate()
      URL.revokeObjectURL(url)
      if (extraErr) errs.push(extraErr)
      resolve({ stdout: logs.join('\n'), stderr: errs.join('\n'), exitCode, durationMs: performance.now() - t0 })
    }
    const timer = window.setTimeout(
      () => finish(1, L(`运行了 ${JS_WORKER_TIMEOUT_MS / 1000} 秒还没结束，已停止`, `Stopped, as it was still running after ${JS_WORKER_TIMEOUT_MS / 1000} seconds`)),
      JS_WORKER_TIMEOUT_MS,
    )
    registerCancel(() => finish(1))

    worker.onmessage = (ev: MessageEvent<{ type: string; text?: string; message?: string; line?: number }>) => {
      const { type, text = '', message = '', line = 0 } = ev.data
      if (type === 'out') logs.push(text)
      else if (type === 'err') errs.push(text)
      else if (type === 'done') finish(0)
      else if (type === 'throw') finish(1, inLine(message, line))
    }
    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault()
      finish(1, inLine((ev.message || L('程序出错', 'The program failed')).replace(/^Uncaught /, ''), ev.lineno))
    }
  })
}

// ── Module Definition ───────────────────────────────────────────────────────

const duration = (ms: number) =>
  ms < 1000 ? L(`${ms.toFixed(ms < 10 ? 1 : 0)} 毫秒`, `${ms.toFixed(ms < 10 ? 1 : 0)} ms`) : L(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)} s`)

export const runnerModule: LabModuleDefinition = {
  id: 'runner',
  titleEn: 'Code Runner',
  titleZh: '代码运行',
  aliases: ['runner', 'code', 'run', 'exec'],

  mount(ctx: LabContext): LabModuleInstance {
    ctx.showTabs(
      [{ id: 'run', title: L('代码运行', 'Code runner'), hint: L('JavaScript、TypeScript、SQL 和 RISC-V 直接在浏览器里运行；C++、Rust、Python 用这台电脑上的工具链。', 'JavaScript, TypeScript, SQL and RISC-V run in the browser; C++, Rust and Python with the tools on this computer.') }],
      'run',
      () => {},
    )
    const specs = languages()
    const specOf = (id: RunnerLang) => specs.find((spec) => spec.id === id)!
    const fromLink = ctx.initialInput?.trim() ? ctx.initialInput : ''
    let activeLang = detectLangFromInput(fromLink, ctx.initialSub)
    const codeByLang = new Map(specs.map((spec) => [spec.id, spec.starter]))
    if (fromLink) codeByLang.set(activeLang, fromLink)

    /** Counts the runs: what an earlier one still delivers is not shown. */
    let run = 0
    let cancelWorker: (() => void) | null = null

    const editorHost = el('div', { class: 'lab-runner-editor' })
    const editor = mountCodeEditor(editorHost, {
      id: 'runner-code-editor',
      value: codeByLang.get(activeLang),
      language: specOf(activeLang).editor,
      height: '100%',
      onChange: (code) => codeByLang.set(activeLang, code),
      onCtrlEnter: () => {
        // Programs on this computer start with a click on the button, and with nothing else.
        if (!specOf(activeLang).native) void execute()
      },
    })
    const stdinName = el('span', { class: 'lab-field-name' })
    const stdin = el('textarea', { class: 'mdr-textarea', rows: 2, spellcheck: 'false' })
    const stdinField = el('label', { class: 'lab-runner-stdin' }, [stdinName, stdin])
    const output = panel()
    const runButton = button('', () => void execute(), 'filled')

    const say = (text: string) => output.replaceChildren(el('div', { class: 'lab-runner-out is-empty', text }))

    /** Ends a run, and shows what the output is for. */
    const clear = () => {
      run++
      cancelWorker?.()
      runButton.disabled = false
      say(L('没有输出', 'No output'))
    }

    const showLanguage = () => {
      const spec = specOf(activeLang)
      languageSelect.value = activeLang
      editor.setLanguage(spec.editor)
      editor.setValue(codeByLang.get(activeLang) ?? '')
      stdinField.hidden = !spec.stdin
      stdinName.textContent = spec.stdin ?? ''
      runButton.title = spec.native ? '' : 'Ctrl+Enter'
      runButton.textContent = spec.native ? L('在本机运行', 'Run on this computer') : L('运行', 'Run')
      clear()
    }

    const printed = (text: string) => el('pre', { class: 'lab-runner-out', text })
    const problem = (text: string) => el('pre', { class: 'lab-runner-out is-error', text })
    const ended = (good: boolean, ms: number, exitCode?: number) => {
      const code = exitCode === undefined ? '' : L(`，退出码 ${exitCode}`, `, exit code ${exitCode}`)
      return status(
        (good ? L('运行完成', 'Finished') : L('没有正常结束', 'Did not end well')) + code + L(`，用时 ${duration(ms)}`, `, took ${duration(ms)}`),
        good ? 'good' : 'bad',
      )
    }
    const showStreams = (res: RunResult, native: boolean) => {
      const good = res.exitCode === 0
      return [
        ended(good, res.durationMs, native ? res.exitCode : undefined),
        res.stdout ? printed(res.stdout) : good && !res.stderr ? printed(L('程序没有打印内容', 'The program printed nothing')) : null,
        res.stderr ? problem(res.stderr) : null,
      ]
    }

    const runSql = async (code: string) => {
      const SQL = await getSqlJs()
      const t0 = performance.now()
      const db = new SQL.Database()
      try {
        const results = db.exec(code)
        const ms = performance.now() - t0
        if (!results.length) return [ended(true, ms), printed(L(`没有查询结果。最近一次增删改影响了 ${db.getRowsModified()} 行`, `No query results. The last change affected ${db.getRowsModified()} rows`))]
        const cell = (value: unknown) =>
          value === null ? 'NULL' : value instanceof Uint8Array ? `x'${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}'` : String(value)
        return [
          ended(true, ms),
          el('div', { class: 'lab-runner-results' }, results.flatMap(({ columns, values }, i) => [
            heading(
              (results.length > 1 ? L(`第 ${i + 1} 个结果，`, `Result ${i + 1}, `) : '') +
                L(`${values.length} 行`, values.length === 1 ? '1 row' : `${values.length} rows`) +
                (values.length > SQL_MAX_ROWS ? L(`，只显示前 ${SQL_MAX_ROWS} 行`, `, only the first ${SQL_MAX_ROWS} are shown`) : ''),
            ),
            table(columns, values.slice(0, SQL_MAX_ROWS).map((row) => row.map(cell))),
          ])),
        ]
      } catch (err) {
        return [ended(false, performance.now() - t0), problem(err instanceof Error ? err.message : String(err))]
      } finally {
        db.close()
      }
    }

    const runRiscv = (code: string) => {
      const t0 = performance.now()
      const res = runRv32i(code, { forwarding: true, maxSteps: RISCV_MAX_STEPS })
      const ms = performance.now() - t0
      if (res.error) return [ended(false, ms), problem(res.error)]
      return [
        ended(!res.endless, ms),
        res.stdout || !res.endless ? printed(res.stdout.trimEnd() || L('程序没有用 ecall 打印内容', 'The program printed nothing with ecall')) : null,
        res.endless ? problem(L(`执行了 ${RISCV_MAX_STEPS} 条指令还没结束，已停止`, `Stopped, as it was still running after ${RISCV_MAX_STEPS} instructions`)) : null,
        facts([
          { name: L('执行的指令', 'Instructions'), value: String(res.snapshots.length - 1) },
          { name: L('时钟周期', 'Clock cycles'), value: String(res.totalCycles) },
        ]),
        table(
          [L('不为 0 的寄存器', 'Registers other than 0'), L('十进制', 'Decimal'), L('十六进制', 'Hexadecimal')],
          res.finalRegs.flatMap((value, i) => (value ? [[ABI_NAMES[i], String(value).replace('-', '−'), `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`]] : [])),
          { fill: true },
        ),
      ]
    }

    const execute = async () => {
      if (runButton.disabled) return
      const mine = ++run
      const spec = specOf(activeLang)
      const code = editor.getValue()
      runButton.disabled = true
      say(L('正在运行……', 'Running …'))
      let shown: (Node | null)[]
      try {
        if (spec.id === 'sql') shown = await runSql(code)
        else if (spec.id === 'riscv') shown = runRiscv(code)
        else if (spec.native) shown = showStreams(await mdrBridge.fs.runCode({ language: spec.id, code, stdin: stdin.value }), true)
        else shown = showStreams(await runJsInWorker(spec.id === 'ts' ? stripTypes(code) : code, stdin.value, (cancel) => (cancelWorker = cancel)), false)
      } catch (err) {
        shown = [status(L('没能运行', 'Could not run'), 'bad'), problem(err instanceof Error ? err.message : String(err))]
      }
      if (mine !== run) return
      output.replaceChildren(...shown.filter((node) => node !== null))
      runButton.disabled = false
    }

    const languageSelect = select(
      specs.map((spec) => [spec.id, spec.label] as const),
      activeLang,
      (lang) => {
        activeLang = lang
        showLanguage()
      },
    )

    ctx.container.replaceChildren(
      form(
        field(L('语言', 'Language'), languageSelect),
        button(L('恢复示例程序', 'Restore the example'), () => {
          codeByLang.set(activeLang, specOf(activeLang).starter)
          showLanguage()
        }),
        gap(),
        button(L('清空输出', 'Clear output'), clear),
        runButton,
      ),
      split(panel(editorHost, stdinField), output, 'left'),
    )
    showLanguage()

    // A program from a link starts by itself only if it stays in the browser.
    if (fromLink && !specOf(activeLang).native) void execute()

    return {
      destroy() {
        clear()
        editor.destroy()
      },
      reset() {
        for (const spec of specs) codeByLang.set(spec.id, spec.starter)
        stdin.value = ''
        showLanguage()
      },
    }
  },
}
