/**
 * Databases (mdr://lab?module=db)
 * - SQL in SQLite: the plan and the result of a query, and the rows that it reads
 * - Two transactions side by side: versions, ReadViews, locks and isolation levels
 */

import type { Database, SqlValue } from 'sql.js'
import { mountCodeEditor } from '@shared/code-editor'
import {
  el,
  getSqlJs,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
  isSql,
} from '../shared'
import './db.css'
import { button, choice, examples, facts, field, form, gap, heading, L, note, panel, picture, split, status, table, toggle } from '../ui'

type DbSubTab = 'sql' | 'mvcc'
type IsolationLevel = 'READ UNCOMMITTED' | 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE'

// ── Deterministic Seed Dataset (40 students, 8 courses, 40 enrollments) ─────

interface StudentRow {
  id: number
  name: string
  gpa: number
  dept: string
}

const DEPTS = ['CS', 'EE', 'Math', 'Physics', 'Econ', 'Bio'] as const
const FIRST_NAMES = [
  'Ada', 'Alan', 'Grace', 'Linus', 'Ken', 'Donald', 'Barbara', 'Leslie',
  'Edsger', 'Niklaus', 'Tony', 'John', 'Margaret', 'Tim', 'Vint', 'Radia',
  'Shafi', 'Silvio', 'Claude', 'Richard', 'Hedy', 'Katherine', 'Dennis', 'Brian',
  'Bjarne', 'Guido', 'James', 'Yukihiro', 'Anders', 'Graydon', 'Rob', 'Robert',
  'Frances', 'Sophie', 'Fei-Fei', 'Yann', 'Geoffrey', 'Yoshua', 'Andrew', 'Demis',
]

const SEED_STUDENTS: StudentRow[] = FIRST_NAMES.map((name, i) => {
  // Deterministic spread across 2.15 .. 4.00 (unsorted in heap table)
  const raw = ((i * 37 + 13) % 40) / 39
  const gpa = Number((2.15 + raw * 1.85).toFixed(2))
  return {
    id: i + 1,
    name,
    gpa,
    dept: DEPTS[(i * 5 + 1) % DEPTS.length],
  }
})

const SEED_COURSES = [
  [1, 'CS101', 'Systems', 4, 'CS'],
  [2, 'CS204', 'Databases', 4, 'CS'],
  [3, 'CS301', 'Distributed', 4, 'CS'],
  [4, 'EE210', 'Circuits', 3, 'EE'],
  [5, 'MA201', 'Linear Alg', 4, 'Math'],
  [6, 'PH110', 'Mechanics', 3, 'Physics'],
  [7, 'EC150', 'Microecon', 3, 'Econ'],
  [8, 'BI120', 'Genetics', 3, 'Bio'],
] as const

const GRADES = ['A', 'A-', 'B+', 'B', 'A', 'B+', 'A-'] as const

function buildSeedSql(): string {
  const lines: string[] = [
    `CREATE TABLE students (id INTEGER PRIMARY KEY, name TEXT NOT NULL, gpa REAL NOT NULL, dept TEXT NOT NULL);`,
    `CREATE TABLE courses (id INTEGER PRIMARY KEY, code TEXT NOT NULL, title TEXT NOT NULL, credits INTEGER NOT NULL, dept TEXT NOT NULL);`,
    `CREATE TABLE enrollments (student_id INTEGER NOT NULL, course_id INTEGER NOT NULL, grade TEXT NOT NULL, semester TEXT NOT NULL);`,
  ]
  for (const s of SEED_STUDENTS) {
    lines.push(`INSERT INTO students VALUES (${s.id}, '${s.name}', ${s.gpa.toFixed(2)}, '${s.dept}');`)
  }
  for (const [id, code, title, credits, dept] of SEED_COURSES) {
    lines.push(`INSERT INTO courses VALUES (${id}, '${code}', '${title}', ${credits}, '${dept}');`)
  }
  for (let i = 0; i < 40; i++) {
    const sid = i + 1
    const cid = (i % SEED_COURSES.length) + 1
    const grade = GRADES[i % GRADES.length]
    const sem = i % 2 === 0 ? '2025-Fall' : '2026-Spring'
    lines.push(`INSERT INTO enrollments VALUES (${sid}, ${cid}, '${grade}', '${sem}');`)
  }
  return lines.join('\n')
}

const DEFAULT_SQL = 'SELECT id, name, dept, gpa\nFROM students\nWHERE gpa >= 3.80\nORDER BY gpa DESC;'
const GPA_INDEX = 'idx_students_gpa'

// ── What a Query Reads ──────────────────────────────────────────────────────

/** SQL of the same length, without what is inside strings, comments and, with `flat`, brackets. */
function maskSql(sql: string, flat = false): string {
  const quiet = sql.replace(/--[^\n]*|\/\*[\s\S]*?(\*\/|$)|'(?:[^']|'')*'?|"(?:[^"]|"")*"?/g, (part) => ' '.repeat(part.length))
  if (!flat) return quiet
  let depth = 0
  return Array.from(quiet, (ch) => {
    if (ch === ')') depth = Math.max(0, depth - 1)
    const shown = depth ? ' ' : ch
    if (ch === '(') depth++
    return shown
  }).join('')
}

const isQuery = (sql: string) => {
  const quiet = maskSql(sql)
  return /^\s*(SELECT|WITH|VALUES)\b/i.test(quiet) && !/\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b/i.test(quiet)
}
const quoteName = (name: string) => `"${name.replace(/"/g, '""')}"`

/** The parts of a plain SELECT, or null for one that is put together from several. */
function selectParts(sql: string): { from: string; where: string } | null {
  const flat = maskSql(sql, true)
  if (!/^\s*SELECT\b/i.test(flat) || /\b(UNION|EXCEPT|INTERSECT)\b/i.test(flat)) return null
  const marks = [...flat.matchAll(/\b(FROM|WHERE|GROUP\s+BY|HAVING|WINDOW|ORDER\s+BY|LIMIT)\b|;/gi)]
  const part = (name: string) => {
    const at = marks.findIndex((m) => m[0].toUpperCase() === name)
    return at < 0 ? '' : sql.slice(marks[at].index + name.length, marks[at + 1]?.index)
  }
  return part('FROM') ? { from: part('FROM'), where: part('WHERE') } : null
}

/** The rows of `table` that pass the conditions of a query, or null if that cannot be told. */
function matchingRows(db: Database, sql: string, table: string): Set<number> | null {
  const parts = selectParts(sql)
  if (!parts) return null
  const names = new RegExp(`\\b${table}\\b(?:\\s+(?:AS\\s+)?(?!(?:JOIN|ON|USING|LEFT|RIGHT|FULL|INNER|OUTER|CROSS|NATURAL)\\b)([a-z_]\\w*))?`, 'gi')
  const rows = new Set<number>()
  let found = false
  try {
    for (const match of maskSql(parts.from, true).matchAll(names)) {
      found = true
      const result = db.exec(`SELECT DISTINCT ${match[1] ?? table}.rowid FROM ${parts.from}${parts.where.trim() ? ` WHERE ${parts.where}` : ''}`)
      for (const [id] of result[0]?.values ?? []) rows.add(Number(id))
    }
  } catch {
    return null
  }
  return found ? rows : null
}

/** A B+ tree with few keys in a leaf, so that it has three levels to look at. */
interface IndexTree {
  name: string
  column: string
  leaves: { id: number; text: string }[][]
  leafOf: Map<number, number>
}

interface TableRead {
  name: string
  /** The column that the picture shows, and its values by row. */
  column: string
  rows: { id: number; text: string }[]
  total: number
  tree: IndexTree | null
  /** The rows that pass the conditions of the query, or null if that cannot be told. */
  hits: Set<number> | null
}

/** One row that is read, or one level of the tree on the way to it: 0 is the root. */
interface ReadStep {
  table: number
  id?: number
  level?: 0 | 1
  /** The leaf that is read or looked for. */
  leaf?: number
}

interface QueryReads {
  /** In the order of the plan. */
  tables: TableRead[]
  /** The table of each line of the plan, which may have another name for it. */
  sources: (string | undefined)[]
  steps: ReadStep[]
  /** Whether there were more rows than the steps show. */
  cut: boolean
}

const MAX_ROWS = 1000
const MAX_READS = 2000
const MAX_CELLS = 200

/** Runs the first statement of `sql`, up to `MAX_ROWS` rows of its result. */
function runQuery(db: Database, sql: string): SqlValue[][] {
  const stmt = db.prepare(sql)
  const rows: SqlValue[][] = []
  try {
    while (rows.length < MAX_ROWS && stmt.step()) rows.push(stmt.get())
  } finally {
    stmt.free()
  }
  return rows
}

/** Rows of a number and a value, with as many decimals for each value. */
function labelled(rows: SqlValue[][]): { id: number; text: string }[] {
  const real = rows.some(([, value]) => typeof value === 'number' && !Number.isInteger(value))
  const show = (value: SqlValue) => (value === null ? 'NULL' : value instanceof Uint8Array ? 'BLOB' : typeof value === 'number' && real ? value.toFixed(2) : String(value))
  return rows.map(([id, value]) => ({ id: Number(id), text: show(value) }))
}

const planOf = (db: Database, sql: string) => runQuery(db, `EXPLAIN QUERY PLAN ${sql}`).map((row) => String(row[3]))

/**
 * What a query reads, as told by SQLite itself: each table is covered by a view
 * of the same name for a moment, which reports each row that is fetched from it.
 * Returns null if SQLite would go another way through these views.
 */
function traceReads(db: Database, sql: string): QueryReads | null {
  const plan = planOf(db, sql)
  const names = runQuery(db, `SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).map(([name]) => String(name))
  const seen: { name: string; id: number }[] = []
  let cut = false
  let viewPlan: string[] = []
  db.create_function('lab_read', (name: string, id: number) => {
    if (seen.length < MAX_READS) seen.push({ name, id })
    else cut = true
    return 1
  })
  try {
    for (const name of names) {
      db.run(`CREATE TEMP VIEW ${quoteName(name)} AS SELECT * FROM main.${quoteName(name)} WHERE likelihood(lab_read('${name.replace(/'/g, "''")}', rowid), 1.0)`)
    }
    viewPlan = planOf(db, sql)
    seen.length = 0
    runQuery(db, sql)
  } catch {
    return null
  } finally {
    for (const name of names) db.run(`DROP VIEW IF EXISTS temp.${quoteName(name)}`)
  }
  const shape = (lines: string[]) => lines.map((line) => line.replace(/\b(SCAN|SEARCH|FILTER ON) (?!CONSTANT)\S+/g, '$1')).join('\n')
  if (shape(plan) !== shape(viewPlan)) return null

  const tables: TableRead[] = []
  const sources = viewPlan.map((line) => names.find((name) => `${line} `.includes(` main.${name} `)))
  for (const name of new Set(sources)) {
    if (!name) continue
    const lines = viewPlan.filter((_, i) => sources[i] === name)
    const columns = runQuery(db, `SELECT name, pk FROM pragma_table_info('${name.replace(/'/g, "''")}')`)
    const words = maskSql(sql)
    const mentions = (text: string) => columns.find(([column, pk]) => !pk && new RegExp(`\\b${column}\\b`, 'i').test(text))
    const column = String((mentions(maskSql(selectParts(sql)?.where ?? '')) ?? mentions(words.slice(words.search(/\bFROM\b/i))) ?? mentions(words) ?? columns.find(([, pk]) => !pk) ?? columns[0])[0])
    const source = `main.${quoteName(name)}`
    const [[total]] = runQuery(db, `SELECT COUNT(*) FROM ${source}`)
    const index = lines.map((line) => /USING (?:COVERING )?INDEX (\S+)/.exec(line)?.[1]).find(Boolean)
    tables.push({
      name,
      column,
      rows: labelled(runQuery(db, `SELECT rowid, ${quoteName(column)} FROM ${source} ORDER BY rowid LIMIT ${MAX_CELLS}`)),
      total: Number(total),
      tree: index && Number(total) <= MAX_CELLS ? readIndexTree(db, name, index) : null,
      hits: matchingRows(db, sql, name),
    })
  }

  const steps: ReadStep[] = []
  const at = new Map<number, number>()
  for (const { name, id } of seen) {
    const table = tables.findIndex((t) => t.name === name)
    const tree = tables[table]?.tree
    if (!tree) {
      if (table >= 0) steps.push({ table, id })
      continue
    }
    const keys = tree.leaves.flat()
    const position = keys.findIndex((key) => key.id === id)
    const leaf = tree.leafOf.get(id)!
    // From one key to the next goes along the leaves, and anywhere else from the root again.
    if (Math.abs(position - (at.get(table) ?? -9)) !== 1) steps.push({ table, level: 0, leaf }, { table, level: 1, leaf })
    at.set(table, position)
    steps.push({ table, id, leaf })
  }
  if (!steps.length && tables[0]?.tree) steps.push({ table: 0, level: 0 })
  return { tables, sources, steps, cut }
}

function readIndexTree(db: Database, table: string, index: string): IndexTree | null {
  const [first] = runQuery(db, `SELECT name FROM pragma_index_info('${index.replace(/'/g, "''")}') ORDER BY seqno`)
  const partial = runQuery(db, `SELECT 1 FROM pragma_index_list('${table.replace(/'/g, "''")}') WHERE name = '${index.replace(/'/g, "''")}' AND partial`).length
  if (!first?.[0] || partial) return null
  const column = String(first[0])
  const keys = labelled(runQuery(db, `SELECT rowid, ${quoteName(column)} FROM main.${quoteName(table)} ORDER BY ${quoteName(column)}, rowid`))
  const size = Math.max(1, Math.ceil(keys.length / 8))
  const leaves = Array.from({ length: Math.ceil(keys.length / size) }, (_, i) => keys.slice(i * size, (i + 1) * size))
  return { name: index, column, leaves, leafOf: new Map(leaves.flatMap((leaf, i) => leaf.map(({ id }) => [id, i] as const))) }
}

/** A step of a query plan in plain words. */
function explainPlan(line: string, source: string | undefined): string {
  const [, verb, name] = /^(SCAN|SEARCH) (\S+)/.exec(line) ?? []
  const table = source ?? name
  const index = /USING (?:COVERING )?INDEX (\S+)/.exec(line)?.[1]
  const covering = line.includes('COVERING INDEX')
  const rest = covering ? L('需要的列都在索引里', 'the index has all columns that are needed') : L('再按行号回表取其他列', 'then fetch the other columns by row number')
  if (line === 'SCAN CONSTANT ROW') return L('不用读表', 'No table is read')
  if (line.includes('AUTOMATIC')) return L(`给 ${table} 临时建一个索引，再在里面找`, `Build an index of ${table} for this query, and look things up there`)
  if (index && verb === 'SEARCH') return L(`在索引里找 ${table} 的行，${rest}`, `Find rows of ${table} in the index, ${rest}`)
  if (index) return L(`按索引的顺序读 ${table}，${rest}`, `Read ${table} in the order of the index, ${rest}`)
  if (line.includes('INTEGER PRIMARY KEY')) return L(`按主键直接找到 ${table} 的行`, `Find rows of ${table} by primary key`)
  if (verb) return L(`从头开始逐行读 ${table}`, `Read ${table} row by row from the start`)
  const purpose = /USE TEMP B-TREE FOR (?:.* TERMS? OF )?(ORDER BY|GROUP BY|DISTINCT)/.exec(line)?.[1]
  if (purpose) return { 'ORDER BY': L('另外排序', 'Sort separately'), 'GROUP BY': L('另外分组', 'Group separately'), DISTINCT: L('另外去重', 'Remove duplicates separately') }[purpose]!
  if (line.startsWith('BLOOM FILTER')) return L('先用布隆过滤器排除肯定没有的', 'Rule out what is surely missing with a Bloom filter')
  if (/SUBQUERY/.test(line)) return L('先算子查询', 'Work out the subquery')
  return ''
}

/** An error of SQLite in plain words. */
function explainSqlError(message: string): string {
  const [, what, name] = /no such (table|column|function): (.+)/.exec(message) ?? []
  if (what === 'table') return L(`没有叫 ${name} 的表。`, `There is no table called ${name}.`)
  if (what === 'column') return L(`没有叫 ${name} 的列。`, `There is no column called ${name}.`)
  if (what === 'function') return L(`没有叫 ${name} 的函数。`, `There is no function called ${name}.`)
  const near = /near "(.*)": syntax error/.exec(message)?.[1]
  if (near) return L(`${near} 这里写得不对。`, `Something is wrong at ${near}.`)
  if (message.includes('incomplete input')) return L('这条语句没有写完。', 'This statement is not complete.')
  if (message.includes('unrecognized token')) return L('有 SQLite 不认识的符号。', 'There is a character that SQLite does not know.')
  if (message.includes('ambiguous column')) return L('有一列在几张表里都有，要写明是哪张表的。', 'Several tables have this column. Say which one you mean.')
  if (message.includes('UNIQUE constraint')) return L('已经有一行用了这个值，它不能重复。', 'Another row has this value already, and it has to be unique.')
  if (message.includes('NOT NULL constraint')) return L('这一列不能是空的。', 'This column must not be empty.')
  if (message.includes('already exists')) return L('这个名字已经用过了。', 'This name is already taken.')
  return L('SQLite 不能运行这条语句。', 'SQLite cannot run this statement.')
}

// ── The Picture of the Rows That Are Read ───────────────────────────────────

const READS = { side: 12, title: 26, cell: 42, gap: 6, apart: 18, key: 18 }

function drawReads(c: CanvasRenderingContext2D, width: number, height: number, { tables, steps }: QueryReads, step: number): number {
  const pal = getThemePalette()
  c.clearRect(0, 0, width, height)
  c.textBaseline = 'middle'
  const { side, title, cell, gap, apart, key } = READS
  const now = steps[step]
  const inner = width - 2 * side
  const columns = Math.max(4, Math.min(10, Math.floor((inner + gap) / (54 + gap))))
  const linesOf = (t: TableRead) => Math.ceil(t.rows.length / columns)
  const treeRoom = (t: IndexTree) => 28 + 28 + 2 * 28 + (t.leaves[0]?.length ?? 0) * key + 10
  const lowest = tables.reduce((sum, t) => sum + title + (t.tree ? treeRoom(t.tree) : linesOf(t) * (cell + gap) + (t.total > t.rows.length ? 20 : 0)) + apart, 14)

  const extra = Math.max(0, height - lowest)
  const lines = tables.reduce((sum, t) => sum + (t.tree ? 4 : linesOf(t)), 0)
  const more = lines ? Math.min(26, extra / lines) : 0
  let y = 12 + Math.max(0, (extra - more * lines) / 2)

  const box = (x: number, top: number, w: number, h: number, fill: string | null, edge: string, thick = 1) => {
    c.beginPath()
    c.roundRect(x, top, w, h, 6)
    if (fill) {
      c.fillStyle = fill
      c.fill()
    }
    c.strokeStyle = edge
    c.lineWidth = thick
    c.stroke()
  }
  const fit = (text: string, room: number) => {
    let shown = text
    while (shown.length > 1 && c.measureText(shown).width > room) shown = shown.slice(0, shown.endsWith('…') ? -2 : -1) + '…'
    return shown
  }

  tables.forEach((table, index) => {
    const read = new Set<number>()
    for (const s of steps.slice(0, step + 1)) if (s.table === index && s.id !== undefined) read.add(s.id)
    const current = now?.table === index ? now : null
    const look = (id: number): [fill: string | null, edge: string, text: string] => {
      if (current?.id === id) return [pal.primary, pal.primary, pal.onPrimary]
      if (!read.has(id)) return [null, pal.outlineVariant, pal.onSurfaceVariant]
      return table.hits?.has(id) ? [pal.successContainer, pal.success, pal.onSurface] : [pal.surfaceHigh, pal.outlineVariant, pal.onSurface]
    }
    c.textAlign = 'left'
    c.fillStyle = pal.onSurfaceVariant
    c.font = resolveCanvasFont('ui', 13, 500)
    c.fillText(
      fit(table.tree ? L(`${table.name} 的索引，按 ${table.tree.column} 排好`, `Index of ${table.name}, sorted by ${table.tree.column}`) : L(`${table.name}，格子里是 ${table.column}`, `${table.name}, with its ${table.column}`), inner),
      side,
      y + 6,
    )
    y += title

    if (!table.tree) {
      const w = (inner - gap * (columns - 1)) / columns
      const h = cell + more
      table.rows.forEach(({ id, text: value }, i) => {
        const x = side + (i % columns) * (w + gap)
        const top = y + Math.floor(i / columns) * (h + gap)
        const [fill, edge, text] = look(id)
        box(x, top, w, h, fill, edge)
        c.textAlign = 'center'
        c.fillStyle = text
        c.font = resolveCanvasFont('mono', 13, 600)
        c.fillText(fit(value, w - 6), x + w / 2, top + h / 2 - 8)
        c.font = resolveCanvasFont('mono', 12, 400)
        c.fillText(`#${id}`, x + w / 2, top + h / 2 + 10)
      })
      y += linesOf(table) * (h + gap)
      if (table.total > table.rows.length) {
        c.textAlign = 'left'
        c.fillStyle = pal.onSurfaceVariant
        c.font = resolveCanvasFont('ui', 12, 400)
        c.fillText(L(`还有 ${table.total - table.rows.length} 行没有画出`, `${table.total - table.rows.length} more rows are not drawn`), side, y + 8)
        y += 20
      }
      y += apart
      return
    }

    // The levels of the tree: what was passed on the way to the current key is marked.
    const { leaves } = table.tree
    const down = 28 + more * 1.5
    const branches = Math.ceil(leaves.length / 2)
    const between = inner < 400 ? 3 : gap
    const leafWidth = Math.min(120, (inner + (inner < 400 ? side : 0) - between * (leaves.length - 1)) / Math.max(1, leaves.length))
    const left = (width - leaves.length * leafWidth - between * (leaves.length - 1)) / 2
    const leafMiddle = (i: number) => left + i * (leafWidth + between) + leafWidth / 2
    const branchMiddle = (i: number) => (leafMiddle(i * 2) + leafMiddle(Math.min(leaves.length - 1, i * 2 + 1))) / 2
    const branchWidth = Math.min(96, leafWidth * 2)
    const rootKeys = Array.from({ length: Math.max(0, branches - 1) }, (_, i) => leaves[(i + 1) * 2][0].text)
    c.font = resolveCanvasFont('mono', 13, 600)
    const rootText = fit(rootKeys.join(' | ') || '–', inner - 20)
    const rootWidth = c.measureText(rootText).width + 24
    const [rootTop, branchTop, leafTop] = [y, y + 28 + down, y + 2 * (28 + down)]
    const wanted = current?.leaf
    const link = (x1: number, y1: number, x2: number, y2: number, on: boolean) => {
      c.strokeStyle = on ? pal.primary : pal.outlineVariant
      c.lineWidth = on ? 2.2 : 1.2
      c.beginPath()
      c.moveTo(x1, y1)
      c.lineTo(x2, y2)
      c.stroke()
    }
    const branchOf = wanted === undefined ? -1 : Math.floor(wanted / 2)
    for (let i = 0; i < branches; i++) link(width / 2, rootTop + 28, branchMiddle(i), branchTop, i === branchOf && current?.level !== 0)
    leaves.forEach((_, i) => link(branchMiddle(Math.floor(i / 2)), branchTop + 28, leafMiddle(i), leafTop, i === wanted && current?.level === undefined))
    for (let i = 1; i < leaves.length; i++) link(leafMiddle(i) - leafWidth / 2 - between, leafTop + 14, leafMiddle(i) - leafWidth / 2, leafTop + 14, false)

    c.textAlign = 'center'
    const node = (x: number, top: number, w: number, text: string, here: boolean, passed: boolean) => {
      box(x - w / 2, top, w, 28, here ? pal.primary : passed ? pal.primaryContainer : pal.surface, here || passed ? pal.primary : pal.outlineVariant)
      c.fillStyle = here ? pal.onPrimary : passed ? pal.onPrimaryContainer : pal.onSurface
      c.font = resolveCanvasFont('mono', 13, 600)
      c.fillText(fit(text, w - 6), x, top + 14.5)
    }
    node(width / 2, rootTop, rootWidth, rootText, current?.level === 0, current !== null)
    for (let i = 0; i < branches; i++) {
      const right = leaves[i * 2 + 1]
      node(branchMiddle(i), branchTop, branchWidth, right ? right[0].text : '–', i === branchOf && current?.level === 1, i === branchOf && current?.level === undefined)
    }
    leaves.forEach((leaf, i) => {
      const x = leafMiddle(i) - leafWidth / 2
      box(x, leafTop, leafWidth, leaves[0].length * key + 10, pal.surface, i === wanted && current?.level === undefined ? pal.primary : pal.outlineVariant)
      leaf.forEach(({ id, text: value }, k) => {
        const [fill, , text] = look(id)
        const top = leafTop + 5 + k * key
        if (fill) {
          c.fillStyle = fill
          c.beginPath()
          c.roundRect(x + 2, top + 1, leafWidth - 4, key - 2, 4)
          c.fill()
        }
        c.fillStyle = text
        c.font = resolveCanvasFont('mono', 12, 600)
        c.fillText(fit(value, leafWidth - 2), leafMiddle(i), top + key / 2 + 0.5)
      })
    })
    y = leafTop + leaves[0].length * key + 10 + apart
  })
  return lowest
}

// ── Running SQL ─────────────────────────────────────────────────────────────

interface SqlOutcome {
  /** The message of SQLite, if a statement failed. */
  error?: string
  /** The last result, and how SQLite came to it. */
  result?: { columns: string[]; rows: SqlValue[][] }
  plan: string[]
  reads: QueryReads | null
  ms: number
  changed: number
}

/** Whether nothing changes when this is run again. */
const isReadOnly = (sql: string) => maskSql(sql).split(';').every((part) => !part.trim() || isQuery(part))

function executeSql(db: Database, sql: string): SqlOutcome {
  const outcome: SqlOutcome = { plan: [], reads: null, ms: 0, changed: 0 }
  const changes = () => Number(runQuery(db, 'SELECT total_changes()')[0][0])
  const before = changes()
  try {
    for (const stmt of db.iterateStatements(sql)) {
      const text = stmt.getSQL()
      const columns = stmt.getColumnNames()
      const query = isQuery(text) && columns.length > 0
      const rows: SqlValue[][] = []
      const start = performance.now()
      while (stmt.step()) {
        if (rows.length < MAX_ROWS) rows.push(stmt.get())
        else if (query) break
      }
      outcome.ms += performance.now() - start
      stmt.reset()
      if (!columns.length) continue
      outcome.result = { columns, rows }
      outcome.plan = query ? planOf(db, text) : []
      outcome.reads = query ? traceReads(db, text) : null
    }
  } catch (err) {
    outcome.error = err instanceof Error ? err.message : String(err)
  }
  outcome.changed = changes() - before
  return outcome
}

// ── MVCC & Isolation Simulation Engine, after InnoDB of MySQL ───────────────

type TxId = 'A' | 'B'
type MvccOpType = 'BEGIN' | 'SELECT' | 'COUNT' | 'UPDATE' | 'INSERT' | 'COMMIT' | 'ROLLBACK'

interface MvccOp {
  tx: TxId
  type: MvccOpType
  rowId?: number
  /** What UPDATE adds, or the balance of a new row. */
  delta?: number
}

interface RowVersion {
  ver: number
  rowId: number
  name: string
  bal: number
  trxId: number
  status: 'committed' | 'active' | 'aborted'
}

interface ReadView {
  creatorTrxId: number
  mIds: number[]
  minTrxId: number
  maxTrxId: number
}

type TxStatus = 'idle' | 'active' | 'waiting' | 'committed' | 'aborted' | 'deadlocked'
type Anomaly = 'dirty' | 'nonrep' | 'phantom' | 'deadlock'

interface Finding {
  seen: boolean
  text: string
}

interface MvccStep {
  op: MvccOp | null
  result: string
  chains: RowVersion[][] // one for each row, newest first
  tx: Record<TxId, { id: number; status: TxStatus; view: ReadView | null }>
  /** The version that each open transaction would read now, by row. */
  visible: Record<TxId, Record<number, number>>
  /** The locks on each row. */
  locks: Record<number, string[]>
  findings: Partial<Record<Anomaly, Finding>>
}

type Scenario = 'dirty' | 'nonrep' | 'phantom' | 'deadlock'

const MVCC_SCENARIOS: Record<Scenario, MvccOp[]> = {
  dirty: [
    { tx: 'A', type: 'BEGIN' },
    { tx: 'B', type: 'BEGIN' },
    { tx: 'B', type: 'UPDATE', rowId: 1, delta: 400 },
    { tx: 'A', type: 'SELECT', rowId: 1 },
    { tx: 'B', type: 'ROLLBACK' },
    { tx: 'A', type: 'SELECT', rowId: 1 },
    { tx: 'A', type: 'COMMIT' },
  ],
  nonrep: [
    { tx: 'A', type: 'BEGIN' },
    { tx: 'A', type: 'SELECT', rowId: 1 },
    { tx: 'B', type: 'BEGIN' },
    { tx: 'B', type: 'UPDATE', rowId: 1, delta: 150 },
    { tx: 'B', type: 'COMMIT' },
    { tx: 'A', type: 'SELECT', rowId: 1 },
    { tx: 'A', type: 'COMMIT' },
  ],
  phantom: [
    { tx: 'A', type: 'BEGIN' },
    { tx: 'A', type: 'COUNT' },
    { tx: 'B', type: 'BEGIN' },
    { tx: 'B', type: 'INSERT', rowId: 3, delta: 150 },
    { tx: 'B', type: 'COMMIT' },
    { tx: 'A', type: 'COUNT' },
    { tx: 'A', type: 'COMMIT' },
  ],
  deadlock: [
    { tx: 'A', type: 'BEGIN' },
    { tx: 'B', type: 'BEGIN' },
    { tx: 'A', type: 'UPDATE', rowId: 1, delta: 50 },
    { tx: 'B', type: 'UPDATE', rowId: 2, delta: 50 },
    { tx: 'A', type: 'UPDATE', rowId: 2, delta: 20 },
    { tx: 'B', type: 'UPDATE', rowId: 1, delta: 20 },
  ],
}

const ACCOUNTS: Record<number, string> = { 1: 'Alice', 2: 'Bob', 3: 'Carol' }
const COUNT_FROM = 100

function opText({ type, rowId = 1, delta = 0 }: MvccOp): string {
  if (type === 'SELECT') return `SELECT ${ACCOUNTS[rowId]}`
  if (type === 'COUNT') return L(`COUNT 余额 ≥ ${COUNT_FROM}`, `COUNT balance ≥ ${COUNT_FROM}`)
  if (type === 'UPDATE') return `UPDATE ${ACCOUNTS[rowId]} +${delta}`
  if (type === 'INSERT') return `INSERT ${ACCOUNTS[rowId]} ${delta}`
  return type
}

function isVersionVisible(v: RowVersion, rv: ReadView): boolean {
  if (v.status === 'aborted') return false
  if (v.trxId === rv.creatorTrxId) return true
  // Standard InnoDB-style ReadView visibility check:
  if (v.trxId < rv.minTrxId) return v.status === 'committed'
  if (v.trxId >= rv.maxTrxId) return false
  if (rv.mIds.includes(v.trxId)) return false
  return v.status === 'committed'
}

function simulateMvcc(ops: MvccOp[], level: IsolationLevel): MvccStep[] {
  interface Tx {
    id: number
    status: TxStatus
    view: ReadView | null
    /** What it read last, to compare the next read with. */
    reads: Map<number, number>
    counted: Set<number> | null
    /** The statement that waits for a lock, and those after it. */
    queue: MvccOp[]
    waitsFor: number
    readLocks: Set<number>
    /** Whether it has locked all rows that COUNT looks at, and the gaps between them. */
    rangeLock: boolean
  }
  const fresh = (id: number, status: TxStatus): Tx => ({ id, status, view: null, reads: new Map(), counted: null, queue: [], waitsFor: 0, readLocks: new Set(), rangeLock: false })
  const txs: Record<TxId, Tx> = { A: fresh(0, 'idle'), B: fresh(0, 'idle') }
  const chains = new Map<number, RowVersion[]>([
    [1, [{ ver: 1, rowId: 1, name: ACCOUNTS[1], bal: 100, trxId: 100, status: 'committed' }]],
    [2, [{ ver: 1, rowId: 2, name: ACCOUNTS[2], bal: 200, trxId: 100, status: 'committed' }]],
  ])
  const writeLocks = new Map<number, TxId>()
  const findings: MvccStep['findings'] = {}
  let nextTrxId = 101
  let nextVer = 2

  const otherOf = (tx: TxId): TxId => (tx === 'A' ? 'B' : 'A')
  const isOpen = (tx: TxId) => txs[tx].status === 'active' || txs[tx].status === 'waiting'
  const find = (kind: Anomaly, seen: boolean, text: string) => {
    if (seen || !findings[kind]?.seen) findings[kind] = { seen, text }
  }
  const latest = (row: number) => chains.get(row)?.find((v) => v.status !== 'aborted')
  const committed = (row: number) => chains.get(row)?.find((v) => v.status === 'committed')

  const makeView = (tx: TxId): ReadView => {
    const mIds = (['A', 'B'] as const).filter(isOpen).map((t) => txs[t].id).sort((a, b) => a - b)
    return { creatorTrxId: txs[tx].id, mIds, minTrxId: mIds[0] ?? nextTrxId, maxTrxId: nextTrxId }
  }
  const usesView = level === 'READ COMMITTED' || level === 'REPEATABLE READ'
  const viewFor = (tx: TxId) => (level === 'REPEATABLE READ' && txs[tx].view) || makeView(tx)
  /** The version that a read finds. Without a ReadView it is the newest one: what is not committed is locked, or taken as it is. */
  const readRow = (row: number, view: ReadView | null) => (view ? chains.get(row)?.find((v) => isVersionVisible(v, view)) : latest(row))

  /** The row for which a statement has to wait, as the other transaction has locked it. */
  const blockedRow = (tx: TxId, { type, rowId = 1 }: MvccOp): number | null => {
    const other = otherOf(tx)
    if (!isOpen(other)) return null
    const written = (row: number) => writeLocks.get(row) === other
    const locksReads = level === 'SERIALIZABLE'
    if (type === 'SELECT') return locksReads && written(rowId) ? rowId : null
    if (type === 'COUNT') return locksReads ? ([...chains.keys()].find(written) ?? null) : null
    return written(rowId) || txs[other].readLocks.has(rowId) || txs[other].rangeLock ? rowId : null
  }

  /** Ends a transaction, and lets the other one go on if it waited. */
  const end = (tx: TxId, status: 'committed' | 'aborted' | 'deadlocked'): string => {
    for (const chain of chains.values()) {
      for (const v of chain) if (v.trxId === txs[tx].id && v.status === 'active') v.status = status === 'committed' ? 'committed' : 'aborted'
    }
    for (const [row, owner] of writeLocks) if (owner === tx) writeLocks.delete(row)
    txs[tx] = fresh(txs[tx].id, status)

    const other = otherOf(tx)
    if (txs[other].status !== 'waiting') return ''
    const { queue } = txs[other]
    Object.assign(txs[other], { status: 'active', queue: [], waitsFor: 0 })
    const results = queue.map((op) => `${opText(op)}${L('：', ': ')}${perform(op)}`)
    return L(`。${other} 不用等了，${results.join('；')}`, `. ${other} goes on, ${results.join('; ')}`)
  }

  const perform = (op: MvccOp): string => {
    const { tx, type, rowId = 1, delta = 0 } = op
    const other = otherOf(tx)
    const name = ACCOUNTS[rowId]
    if (txs[tx].status === 'waiting') {
      txs[tx].queue.push(op)
      return L('排队，前面的语句还在等锁', 'Queued, as the statement before waits for a lock')
    }
    if ((type === 'COMMIT' || type === 'ROLLBACK') && !isOpen(tx)) return L('没有进行中的事务', 'No transaction is open')
    if (type === 'COMMIT') return L('已提交', 'Committed') + end(tx, 'committed')
    if (type === 'ROLLBACK') return L('已回滚', 'Rolled back') + end(tx, 'aborted')
    if (type === 'BEGIN') {
      const before = isOpen(tx) ? L('先提交上一个事务', 'The one before is committed') + end(tx, 'committed') + L('，', ', ') : ''
      txs[tx] = fresh(nextTrxId++, 'active')
      return before + L(`事务号 ${txs[tx].id}`, `transaction ${txs[tx].id}`)
    }
    let begun = ''
    if (!isOpen(tx)) {
      txs[tx] = fresh(nextTrxId++, 'active')
      begun = L(`自动开始事务 ${txs[tx].id}，`, `Transaction ${txs[tx].id} begins by itself, `)
    }
    const me = txs[tx]

    const row = blockedRow(tx, op)
    if (row !== null) {
      if (txs[other].status === 'waiting') {
        find('deadlock', true, L(`A 和 B 互相等对方的锁，${tx} 被回滚`, `A and B wait for each other’s lock, so ${tx} is rolled back`))
        return begun + L(`死锁，${tx} 被回滚`, `Deadlock, ${tx} is rolled back`) + end(tx, 'deadlocked')
      }
      Object.assign(me, { status: 'waiting', queue: [op], waitsFor: row })
      if (type === 'SELECT' || type === 'COUNT') find('dirty', false, L(`${tx} 要等 ${other} 结束才能读`, `${tx} has to wait for ${other} before it can read`))
      else if (type === 'INSERT' && txs[other].rangeLock) find('phantom', false, L(`${tx} 要等 ${other} 结束才能插入`, `${tx} has to wait for ${other} before it can insert`))
      else if (txs[other].readLocks.has(rowId)) find('nonrep', false, L(`${tx} 要等 ${other} 结束才能改 ${name}`, `${tx} has to wait for ${other} before it can change ${name}`))
      if (txs[other].rangeLock) return begun + L(`等 ${other} 放开它数过的范围`, `Waits for ${other} to unlock what it counted`)
      return begun + L(`等 ${other} 放开 ${ACCOUNTS[row]} 的锁`, `Waits for ${other} to unlock ${ACCOUNTS[row]}`)
    }

    if (type === 'SELECT') {
      if (usesView) me.view = viewFor(tx)
      if (level === 'SERIALIZABLE') me.readLocks.add(rowId)
      const found = readRow(rowId, me.view)
      if (!found) return begun + L(`没有 ${name}`, `There is no ${name}`)
      const newest = latest(rowId)!
      if (found.status === 'active' && found.trxId !== me.id) {
        find('dirty', true, L(`${tx} 读到 ${other} 没有提交的 ${found.bal}`, `${tx} read ${found.bal}, which ${other} did not commit`))
      } else if (newest.status === 'active' && newest.trxId !== me.id) {
        find('dirty', false, L(`${tx} 没有读 ${other} 还没提交的 ${newest.bal}`, `${tx} did not read ${newest.bal}, which ${other} did not commit`))
      }
      const before = me.reads.get(rowId)
      if (before !== undefined && found.trxId !== me.id) {
        const now = committed(rowId)!
        if (before !== found.bal) find('nonrep', true, L(`${tx} 先读到 ${before}，后读到 ${found.bal}`, `${tx} read ${before} first, and ${found.bal} later`))
        else if (now.ver > found.ver) find('nonrep', false, L(`${name} 已经改成 ${now.bal}，${tx} 仍然读到 ${before}`, `${name} is ${now.bal} by now, but ${tx} still reads ${before}`))
      }
      me.reads.set(rowId, found.bal)
      return begun + L(`${found.bal}，来自 v${found.ver}`, `${found.bal}, from v${found.ver}`)
    }

    if (type === 'COUNT') {
      if (usesView) me.view = viewFor(tx)
      if (level === 'SERIALIZABLE') me.rangeLock = true
      const count = (view: ReadView | null) => new Set([...chains.keys()].filter((r) => (readRow(r, view)?.bal ?? -1) >= COUNT_FROM))
      const now = count(me.view)
      const dirty = [...now].map((r) => readRow(r, me.view)!).find((v) => v.status === 'active' && v.trxId !== me.id)
      if (dirty) find('dirty', true, L(`${tx} 把 ${other} 没有提交的 ${dirty.name} 也数进去了`, `${tx} counted ${dirty.name}, which ${other} did not commit`))
      // What the transaction changed itself is no phantom.
      const differs = (a: Set<number>, b: Set<number>) => [...chains.keys()].some((r) => a.has(r) !== b.has(r) && latest(r)?.trxId !== me.id)
      if (me.counted && differs(me.counted, now)) find('phantom', true, L(`${tx} 先数出 ${me.counted.size} 行，后数出 ${now.size} 行`, `${tx} counted ${me.counted.size} first, and ${now.size} later`))
      else if (me.counted && usesView && differs(now, count(makeView(tx)))) find('phantom', false, L(`行数已经变了，${tx} 仍然数出 ${now.size} 行`, `The rows are others by now, but ${tx} still counts ${now.size}`))
      me.counted = now
      return begun + L(`${now.size} 行`, now.size === 1 ? '1 row' : `${now.size} rows`)
    }

    const newest = latest(rowId)
    if (type === 'INSERT' && newest) return begun + L(`失败，已经有 ${name} 了`, `Failed, as ${name} exists already`)
    if (type === 'UPDATE' && !newest) return begun + L(`没有 ${name}，什么也没改`, `There is no ${name}, so nothing changes`)
    writeLocks.set(rowId, tx)
    const made: RowVersion = { ver: nextVer++, rowId, name, bal: (newest?.bal ?? 0) + delta, trxId: me.id, status: 'active' }
    chains.set(rowId, [made, ...(chains.get(rowId) ?? [])])
    return begun + (newest ? L(`${newest.bal} → ${made.bal}，写成 v${made.ver}`, `${newest.bal} → ${made.bal}, written as v${made.ver}`) : L(`写成 v${made.ver}`, `Written as v${made.ver}`))
  }

  const snapshot = (op: MvccOp | null, result: string): MvccStep => {
    const visible: MvccStep['visible'] = { A: {}, B: {} }
    const locks: MvccStep['locks'] = {}
    for (const row of chains.keys()) {
      locks[row] = []
      for (const tx of ['A', 'B'] as const) {
        if (!isOpen(tx)) continue
        if (writeLocks.get(row) === tx) locks[row].push(L(`${tx} 的写锁`, `Write lock of ${tx}`))
        else if (txs[tx].readLocks.has(row) || txs[tx].rangeLock) locks[row].push(L(`${tx} 的读锁`, `Read lock of ${tx}`))
        if (txs[tx].waitsFor === row) locks[row].push(L(`${tx} 在等`, `${tx} waits`))
        const found = blockedRow(tx, { tx, type: 'SELECT', rowId: row }) === null ? readRow(row, usesView ? viewFor(tx) : null) : undefined
        if (found) visible[tx][row] = found.ver
      }
    }
    return {
      op,
      result,
      chains: [...chains.values()].map((chain) => chain.map((v) => ({ ...v }))),
      tx: { A: { ...txs.A }, B: { ...txs.B } },
      visible,
      locks,
      findings: { ...findings },
    }
  }

  return [snapshot(null, L('Alice 100，Bob 200', 'Alice 100, Bob 200')), ...ops.map((op) => snapshot(op, perform(op)))]
}

/** The versions of each account, newest first, and who would read which one. Returns the height that it needs. */
function drawChains(c: CanvasRenderingContext2D, width: number, height: number, { chains, visible, locks }: MvccStep): number {
  const pal = getThemePalette()
  c.clearRect(0, 0, width, height)
  c.textBaseline = 'middle'
  const side = 14
  const gap = 28
  const tall = 62
  const narrow = width < 480
  const label = narrow ? 0 : 108
  const room = width - 2 * side - label
  const perLine = Math.max(1, Math.floor((room + gap) / (104 + gap)))
  const wide = Math.min(150, (room - gap * (perLine - 1)) / perLine)
  const lineStep = tall + 24
  const blockOf = (chain: RowVersion[]) => (narrow ? 26 : 0) + Math.ceil(chain.length / perLine) * lineStep
  const total = chains.reduce((sum, chain) => sum + blockOf(chain), 0)
  const least = total + 2 * side
  const spare = Math.min(34, Math.max(0, height - least) / chains.length)
  let y = side + 4 + Math.max(0, (height - least - spare * (chains.length - 1)) / 2)

  for (const chain of chains) {
    const { rowId, name } = chain[0]
    const held = locks[rowId]
    c.textAlign = 'left'
    c.fillStyle = pal.onSurface
    c.font = resolveCanvasFont('ui', 14, 600)
    c.fillText(name, side, y + (narrow ? 6 : held.length ? tall / 2 - 9 * held.length : tall / 2))
    c.font = resolveCanvasFont('ui', 12, 500)
    c.fillStyle = pal.warning
    if (narrow) c.fillText(held.join(L('，', ', ')), side + 52, y + 6)
    else held.forEach((text, i) => c.fillText(text, side, y + tall / 2 + 10 - 9 * (held.length - 1) + i * 18))

    const top = y + (narrow ? 26 : 0)
    chain.forEach((v, i) => {
      const x = side + label + (i % perLine) * (wide + gap)
      const at = top + Math.floor(i / perLine) * lineStep
      const readers = (['A', 'B'] as const).filter((tx) => visible[tx][rowId] === v.ver)
      if (i) {
        c.strokeStyle = c.fillStyle = pal.outline
        c.lineWidth = 1.4
        c.beginPath()
        if (i % perLine) {
          c.moveTo(x - gap + 3, at + tall / 2)
          c.lineTo(x - 8, at + tall / 2)
        } else {
          const from = side + label + (perLine - 1) * (wide + gap) + wide / 2
          c.moveTo(from, at - 24)
          c.lineTo(from, at - 14)
          c.lineTo(x + wide / 2, at - 14)
          c.lineTo(x + wide / 2, at - 8)
        }
        c.stroke()
        const tip = i % perLine ? { x: x - 3, y: at + tall / 2, dx: 7, dy: 0 } : { x: x + wide / 2, y: at - 2, dx: 0, dy: 7 }
        c.beginPath()
        c.moveTo(tip.x, tip.y)
        c.lineTo(tip.x - tip.dx - tip.dy * 0.6, tip.y - tip.dy - tip.dx * 0.6)
        c.lineTo(tip.x - tip.dx + tip.dy * 0.6, tip.y - tip.dy + tip.dx * 0.6)
        c.closePath()
        c.fill()
      }

      c.beginPath()
      c.roundRect(x, at, wide, tall, 8)
      c.fillStyle = v.status === 'aborted' ? pal.surfaceContainer : v.status === 'active' ? pal.warningContainer : pal.surfaceHigh
      c.fill()
      c.setLineDash(v.status === 'aborted' ? [4, 4] : [])
      c.strokeStyle = readers.length ? pal.primary : pal.outlineVariant
      c.lineWidth = readers.length ? 2 : 1
      c.stroke()
      c.setLineDash([])

      c.textAlign = 'left'
      c.fillStyle = v.status === 'aborted' ? pal.onSurfaceVariant : pal.onSurface
      c.font = resolveCanvasFont('mono', 16, 700)
      c.fillText(String(v.bal), x + 10, at + 18)
      const w = c.measureText(String(v.bal)).width
      c.font = resolveCanvasFont('mono', 12, 500)
      c.fillStyle = pal.onSurfaceVariant
      c.fillText(`v${v.ver}`, x + 16 + w, at + 19)
      c.font = resolveCanvasFont('ui', 12, 500)
      const states = { committed: L('已提交', 'Committed'), active: L('没有提交', 'Not committed'), aborted: L('已回滚', 'Rolled back') }
      c.fillText(`${v.trxId} ${states[v.status]}`, x + 10, at + 44)

      readers.reverse().forEach((tx, k) => {
        const px = x + wide - 17 - k * 24
        c.beginPath()
        c.arc(px, at + 18, 10, 0, Math.PI * 2)
        c.fillStyle = tx === 'A' ? pal.primary : pal.tertiary
        c.fill()
        c.fillStyle = pal.onPrimary
        c.textAlign = 'center'
        c.font = resolveCanvasFont('ui', 12, 700)
        c.fillText(tx, px, at + 18.5)
      })
    })
    y += blockOf(chain) + spare
  }
  return least
}

// ── Module Definition ───────────────────────────────────────────────────────

export const dbModule: LabModuleDefinition = {
  id: 'db',
  titleEn: 'Database',
  titleZh: '数据库',
  aliases: ['db', 'sql', 'sqlite', 'mvcc', 'btree', 'database'],

  mount(ctx: LabContext): LabModuleInstance {
    const body = ctx.container
    let activeSub: DbSubTab = ctx.initialSub && /mvcc|isol|lock|tx/i.test(ctx.initialSub) ? 'mvcc' : 'sql'

    let db: Database | null = null
    let sql = isSql(ctx.initialInput) ? ctx.initialInput!.trim() : DEFAULT_SQL
    let outcome: SqlOutcome | null = null

    let isolation: IsolationLevel = 'READ COMMITTED'
    let scenario: Scenario | '' = 'dirty'
    let ops = [...MVCC_SCENARIOS.dirty]
    let mvccStep = ops.length

    /** Counts the times an experiment was opened, for work that ends after it was closed. */
    let visit = 0
    let cleanups: (() => void)[] = []
    const cleanUp = () => {
      visit++
      for (const run of cleanups) run()
      cleanups = []
    }
    const closeDb = () => {
      db?.close()
      db = null
      outcome = null
    }

    const render = () => {
      cleanUp()
      ctx.timeline.clear()
      if (activeSub === 'sql') renderSql()
      else renderMvcc()
    }

    // ── 1. SQL, Its Plan and the Rows It Reads ────────────────────────────
    const renderSql = () => {
      const host = el('div')
      const editor = mountCodeEditor(host, {
        id: 'lab-db-sql-editor',
        value: sql,
        language: 'sql',
        minHeight: '108px',
        maxHeight: '240px',
        onChange: (value) => (sql = value),
        onCtrlEnter: () => void run(),
      })
      cleanups.push(() => editor.destroy())
      const left = panel(host)
      const right = panel()
      const index = toggle(L('给 gpa 建索引', 'Index on gpa'), false, (on) => void setIndex(on))
      const use = (next: string) => () => {
        editor.setValue(next)
        sql = next
        void run()
      }

      const work = async (task: (db: Database) => SqlOutcome | null) => {
        const mine = visit
        const SQL = await getSqlJs()
        if (mine !== visit) return
        if (!db) {
          db = new SQL.Database()
          db.run(buildSeedSql())
        }
        outcome = task(db) ?? outcome
        show()
      }
      const run = () => work((opened) => executeSql(opened, sql))
      const setIndex = (on: boolean) =>
        work((opened) => {
          const change = executeSql(opened, on ? `CREATE INDEX IF NOT EXISTS ${GPA_INDEX} ON students(gpa)` : `DROP INDEX IF EXISTS ${GPA_INDEX}`)
          // To run a query again shows the difference. To change the data again would be wrong.
          return change.error ? change : isReadOnly(sql) ? executeSql(opened, sql) : null
        })

      const show = () => {
        if (!outcome || !db) return
        const { error, result, plan, reads, ms, changed } = outcome
        index.querySelector('input')!.checked = runQuery(db, `SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = '${GPA_INDEX}'`).length > 0
        if (error) {
          left.replaceChildren(host, status(explainSqlError(error), 'bad'), note(L(`SQLite 的原话：${error}`, `In the words of SQLite: ${error}`)))
        } else {
          left.replaceChildren(host)
          if (plan.length) {
            left.append(el('div', { class: 'lab-db-plan' }, [table([L('SQLite 的计划', 'Plan of SQLite'), L('意思', 'Meaning')], plan.map((line, i) => [line, explainPlan(line, reads?.sources[i])]))]))
          }
          if (result) {
            left.append(
              heading(L(`结果：${result.rows.length} 行`, result.rows.length === 1 ? 'Result: 1 row' : `Result: ${result.rows.length} rows`)),
              table(result.columns, result.rows.map((row) => row.map((value) => (value instanceof Uint8Array ? 'BLOB' : String(value ?? 'NULL')))), { fill: true }),
            )
            if (result.rows.length === MAX_ROWS) left.append(note(L(`只取了前 ${MAX_ROWS} 行。`, `Only the first ${MAX_ROWS} rows are here.`)))
          }
          if (changed) left.append(status(L(`运行完了，改动了 ${changed} 行。`, `Done. Rows changed: ${changed}.`), 'good'))
          else if (!result) left.append(status(L('运行完了。', 'Done.'), 'good'))
        }

        if (!reads?.steps.length) {
          ctx.timeline.clear()
          const why = error
            ? L('语句没有运行成功，所以没有读表。', 'The statement did not run, so it read no table.')
            : !plan.length
              ? L('这里画出查询读了哪些行。运行一条 SELECT 试试。', 'This shows the rows that a query reads. Run a SELECT to see them.')
              : reads
                ? L('这条查询一行也没有读。', 'This query read no row.')
                : L('这条查询读了哪些行，这里看不到。', 'The rows that this query reads cannot be shown.')
          right.replaceChildren(note(why))
          return
        }

        let step = reads.steps.length - 1
        const rowsRead = picture(L('查询读了哪些行', 'The rows that the query reads'), 260, (c, width, height) => {
          const least = drawReads(c, width, height, reads, step)
          rowsRead.node.style.minHeight = `${Math.max(260, least)}px`
        })
        const counts = el('div')
        right.replaceChildren(rowsRead.node, reads.cut ? note(L(`只画出前 ${MAX_READS} 次读取。`, `Only the first ${MAX_READS} reads are drawn.`)) : '', counts)

        const labelOf = ({ table: at, id, level }: ReadStep) => {
          const { name, hits } = reads.tables[at]
          if (level === 0) return L('从索引的根开始找', 'Start at the root of the index')
          if (level === 1) return L('走到下一层节点', 'Go to the node below')
          const fits = !hits ? '' : hits.has(id!) ? L('，符合条件', ', fits') : L('，不符合条件', ', does not fit')
          return L(`读 ${name} 的第 ${id} 行${fits}`, `Read row ${id} of ${name}${fits}`)
        }
        const seek = (at: number) => {
          step = Math.max(0, Math.min(at, reads.steps.length - 1))
          ctx.timeline.update({ current: step, label: labelOf(reads.steps[step]) })
          const done = reads.steps.slice(0, step + 1)
          counts.replaceChildren(
            facts([
              ...reads.tables.flatMap(({ name, total, hits }, i) => {
                const ids = done.flatMap((s) => (s.table === i && s.id !== undefined ? [s.id] : []))
                const read = { name: L(`读了 ${name}`, `Read from ${name}`), value: L(`${ids.length} / ${total} 行`, `${ids.length} of ${total} rows`) }
                if (!hits) return [read]
                const fit = new Set(ids.filter((id) => hits.has(id))).size
                return [read, { name: L('符合条件', 'Fit the conditions'), mark: 'lab-db-fits', value: L(`${fit} 行`, String(fit)) }]
              }),
              { name: L('整条语句', 'The whole statement'), value: L(`${ms.toFixed(2)} 毫秒`, `${ms.toFixed(2)} ms`) },
            ]),
          )
          rowsRead.draw()
        }
        ctx.timeline.bind({ total: reads.steps.length, current: step, onSeek: seek })
        seek(step)
      }

      body.replaceChildren(
        form(
          examples([
            [L('GPA 不低于 3.80 的学生', 'Students with a GPA of 3.80 or more'), use(DEFAULT_SQL)],
            [L('GPA 正好是 3.95 的学生', 'Students with a GPA of 3.95'), use('SELECT id, name, dept, gpa\nFROM students\nWHERE gpa = 3.95;')],
            [L('计算机系的学生', 'Students of computer science'), use("SELECT id, name, dept, gpa\nFROM students\nWHERE dept = 'CS';")],
            [L('各系的平均 GPA', 'The mean GPA of each department'), use('SELECT dept, COUNT(*) AS n, ROUND(AVG(gpa), 2) AS avg_gpa\nFROM students\nGROUP BY dept\nORDER BY avg_gpa DESC;')],
            [L('连接三张表', 'Join three tables'), use('SELECT s.name, s.gpa, c.code, e.grade\nFROM students s\nJOIN enrollments e ON s.id = e.student_id\nJOIN courses c ON c.id = e.course_id\nWHERE s.gpa >= 3.80\nORDER BY s.gpa DESC\nLIMIT 12;')],
          ]),
          gap(),
          index,
          button(L('运行', 'Run'), () => void run(), 'filled'),
        ),
        note(L('可以查的表：', 'Tables: ') + ['students (id, name, gpa, dept)', 'courses (id, code, title, credits, dept)', 'enrollments (student_id, course_id, grade, semester)'].join(L('、', ', '))),
        split(left, right),
      )
      if (outcome && db) show()
      else {
        right.append(status(L('正在载入 SQLite…', 'Loading SQLite…')))
        void run()
      }
    }

    // ── 2. Two Transactions and What They Read ────────────────────────────
    const renderMvcc = () => {
      const scenes = el('div', { class: 'lab-db-choice' })
      const main = { left: panel(), right: panel() }

      const showScenes = () =>
        scenes.replaceChildren(
          choice<Scenario | ''>(
            L('场景', 'Scenario'),
            [
              ['dirty', L('脏读', 'Dirty read')],
              ['nonrep', L('不可重复读', 'Non-repeatable read')],
              ['phantom', L('幻读', 'Phantom read')],
              ['deadlock', L('死锁', 'Deadlock')],
            ],
            scenario,
            (id) => {
              scenario = id
              ops = id ? [...MVCC_SCENARIOS[id]] : []
              build(ops.length)
            },
          ),
        )

      const statusNames: Record<TxStatus, string> = {
        idle: L('没开始', 'Not begun'),
        active: L('进行中', 'Open'),
        waiting: L('等锁', 'Waits'),
        committed: L('已提交', 'Committed'),
        aborted: L('已回滚', 'Rolled back'),
        deadlocked: L('死锁回滚', 'Deadlock'),
      }
      const anomalies: [Anomaly, string][] = [
        ['dirty', L('脏读', 'Dirty read')],
        ['nonrep', L('不可重复读', 'Non-repeatable read')],
        ['phantom', L('幻读', 'Phantom read')],
        ['deadlock', L('死锁', 'Deadlock')],
      ]

      const build = (at: number) => {
        const steps = simulateMvcc(ops, isolation)
        mvccStep = Math.max(0, Math.min(steps.length - 1, at))
        const versions = picture(L('每个账户的各个版本', 'The versions of each account'), 200, (c, width, height) => {
          const least = drawChains(c, width, height, steps[mvccStep])
          versions.node.style.minHeight = `${Math.max(200, least)}px`
        })
        const views = el('div', { class: 'lab-db-views' })
        const outcome = el('div', { class: 'lab-db-outcome' })
        const scheduleAt = (active: number) => {
          const node = table(
            [L('步骤', 'Step'), L('事务', 'Transaction'), L('语句', 'Statement'), L('结果', 'Result')],
            steps.map(({ op, result }, i) => [String(i), op?.tx ?? '', op ? opText(op) : L('开始', 'Start'), result]),
            { active, fill: true },
          )
          node.classList.add('lab-db-steps')
          node.querySelectorAll('tbody tr').forEach((row, i) => row.addEventListener('click', () => seek(i)))
          return node
        }
        let schedule = scheduleAt(mvccStep)
        main.left.replaceChildren(
          versions.node,
          views,
        )
        main.right.replaceChildren(
          outcome,
          schedule,
        )

        const seek = (index: number) => {
          mvccStep = Math.max(0, Math.min(steps.length - 1, index))
          const { op, result, tx, findings } = steps[mvccStep]
          ctx.timeline.update({ current: mvccStep, label: op ? L(`${op.tx} 执行 ${opText(op)}：${result}`, `${op.tx} runs ${opText(op)}: ${result}`) : L('开始', 'Start') })
          outcome.replaceChildren(
            facts(
              anomalies.map(([kind, name]) => {
                const found = findings[kind]
                return {
                  name,
                  value: !found ? L('没有', 'None') : found.seen ? L('发生了', 'Happened') : L('避免了', 'Avoided'),
                  tone: !found ? undefined : found.seen ? ('bad' as const) : ('good' as const),
                  note: found?.text,
                }
              }),
            ),
          )
          views.replaceChildren(
            table(
              [L('事务', 'Transaction'), L('状态', 'State'), L('事务号', 'Number'), L('没结束的 m_ids', 'Open, m_ids'), L('最小的 min_trx_id', 'Least, min_trx_id'), L('下一个 max_trx_id', 'Next, max_trx_id')],
              (['A', 'B'] as const).map((id) => {
                const { status: state, view, id: number } = tx[id]
                return [id, statusNames[state], number ? String(number) : '–', view ? view.mIds.join(', ') : '–', view ? String(view.minTrxId) : '–', view ? String(view.maxTrxId) : '–']
              }),
            ),
          )
          const next = scheduleAt(mvccStep)
          schedule.replaceWith(next)
          schedule = next
          versions.draw()
        }
        ctx.timeline.bind({ total: steps.length, current: mvccStep, onSeek: seek })
        seek(mvccStep)
      }

      const statementsOf = (tx: TxId) => {
        const add = (op: Omit<MvccOp, 'tx'>) =>
          button(op.type === 'COUNT' ? 'COUNT' : opText({ tx, ...op }), () => {
            scenario = ''
            showScenes()
            ops = [...ops.slice(0, mvccStep), { tx, ...op }]
            build(ops.length)
          })
        return form(
          el('span', { class: 'lab-field-name' }, [el('i', { class: `lab-mark ${tx === 'A' ? 'is-exp' : 'is-mant'}` }), L(`让 ${tx} 执行`, `Let ${tx} run`)]),
          add({ type: 'BEGIN' }),
          add({ type: 'SELECT', rowId: 1 }),
          add({ type: 'COUNT' }),
          add({ type: 'UPDATE', rowId: 1, delta: 50 }),
          add({ type: 'INSERT', rowId: 3, delta: 150 }),
          add({ type: 'COMMIT' }),
          add({ type: 'ROLLBACK' }),
        )
      }

      const levels = el('div', { class: 'lab-db-choice' }, [
        choice<IsolationLevel>(
          L('隔离级别', 'Isolation level'),
          [
            ['READ UNCOMMITTED', L('读未提交', 'Read uncommitted')],
            ['READ COMMITTED', L('读已提交', 'Read committed')],
            ['REPEATABLE READ', L('可重复读', 'Repeatable read')],
            ['SERIALIZABLE', L('可串行化', 'Serializable')],
          ],
          isolation,
          (level) => {
            isolation = level
            build(mvccStep)
          },
        ),
      ])
      showScenes()
      body.replaceChildren(
        form(field(L('场景', 'Scenario'), scenes), gap(), field(L('隔离级别', 'Isolation'), levels)),
        statementsOf('A'),
        statementsOf('B'),
        split(main.left, main.right),
      )
      build(mvccStep)
    }

    ctx.showTabs<DbSubTab>(
      [
        { id: 'sql', title: L('SQL 与索引', 'SQL & indexes'), hint: L('运行 SQL，对比全表扫描和 B+ 树索引各读了多少行。', 'Run SQL, and compare how many rows a full scan and a B+ tree index read.') },
        { id: 'mvcc', title: L('事务隔离', 'Transaction isolation'), hint: L('让两个事务交错执行，看不同隔离级别下各自读到哪个版本。', 'Interleave two transactions, and see which version each one reads at each isolation level.') },
      ],
      activeSub,
      (sub) => {
        activeSub = sub
        render()
      },
    )
    render()

    return {
      destroy() {
        cleanUp()
        closeDb()
      },
      reset() {
        cleanUp()
        closeDb()
        sql = DEFAULT_SQL
        isolation = 'READ COMMITTED'
        scenario = 'dirty'
        ops = [...MVCC_SCENARIOS.dirty]
        mvccStep = ops.length
        render()
      },
    }
  },
}
