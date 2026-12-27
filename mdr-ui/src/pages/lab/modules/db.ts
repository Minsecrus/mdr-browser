/**
 * Database Lab Module (mdr://lab?module=db)
 * 1. SQLite Console & Plan — real sql.js WASM, EXPLAIN QUERY PLAN, B+ Tree vs Full Scan canvas
 * 2. MVCC & Isolation Theater — dual Tx A / Tx B, Undo Version Chain, live ReadView & Deadlock
 */

import type { Database, QueryExecResult } from 'sql.js'
import { mountCodeEditor } from '@shared/code-editor'
import {
  createSubTabs,
  el,
  escHtml,
  getSqlJs,
  getThemePalette,
  resolveCanvasFont,
  setupCanvas,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'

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

const SQL_PRESETS: { id: string; label: string; sql: string }[] = [
  {
    id: 'gpa_range',
    label: 'GPA ≥ 3.80',
    sql: `SELECT id, name, dept, gpa\nFROM students\nWHERE gpa >= 3.80\nORDER BY gpa DESC;`,
  },
  {
    id: 'point',
    label: 'Point GPA',
    sql: `SELECT id, name, dept, gpa\nFROM students\nWHERE gpa = 3.95;`,
  },
  {
    id: 'dept_agg',
    label: 'Dept Avg',
    sql: `SELECT dept, COUNT(*) AS n, ROUND(AVG(gpa), 2) AS avg_gpa\nFROM students\nGROUP BY dept\nORDER BY avg_gpa DESC;`,
  },
  {
    id: 'join',
    label: 'Join Top',
    sql: `SELECT s.name, s.gpa, c.code, e.grade\nFROM students s\nJOIN enrollments e ON s.id = e.student_id\nJOIN courses c ON c.id = e.course_id\nWHERE s.gpa >= 3.80\nORDER BY s.gpa DESC\nLIMIT 12;`,
  },
]

// ── B+ Tree Scan vs Full Table Scan Frame Builder ───────────────────────────

interface ScanFrame {
  mode: 'btree' | 'scan'
  label: string
  // Full scan fields
  scannedCount: number
  matchedIds: number[]
  activeRowIdx: number
  // B+ tree fields
  activeLevel: -1 | 0 | 1 | 2 // 0=root, 1=internal, 2=leaf
  activeInternal: number
  visitedLeaves: number[]
  activeLeaf: number
  matchedKeys: number[]
  hops: number
}

interface BTreeModel {
  sorted: StudentRow[]
  leaves: StudentRow[][] // 8 leaves x 5 keys
  internals: number[][] // 4 internal nodes -> split keys
  rootKeys: number[] // 3 split keys for 4 children
}

function buildBTreeModel(rows: StudentRow[]): BTreeModel {
  const sorted = [...rows].sort((a, b) => a.gpa - b.gpa || a.id - b.id)
  const leafCount = 8
  const leafSize = Math.ceil(sorted.length / leafCount)
  const leaves: StudentRow[][] = []
  for (let i = 0; i < leafCount; i++) {
    const slice = sorted.slice(i * leafSize, (i + 1) * leafSize)
    if (slice.length > 0) leaves.push(slice)
  }
  // 4 internal nodes each pointing to 2 leaves
  const internals: number[][] = []
  for (let i = 0; i < 4; i++) {
    const rightLeaf = leaves[i * 2 + 1]
    internals.push([rightLeaf ? rightLeaf[0].gpa : 4.0])
  }
  const rootKeys = [
    leaves[2]?.[0]?.gpa ?? 2.6,
    leaves[4]?.[0]?.gpa ?? 3.1,
    leaves[6]?.[0]?.gpa ?? 3.55,
  ]
  return { sorted, leaves, internals, rootKeys }
}

function extractGpaPredicate(sql: string): { op: '>=' | '>' | '=' | '<=' | '<'; val: number } | null {
  const m = /\bgpa\s*(>=|<=|=|>|<)\s*(\d+(?:\.\d+)?)/i.exec(sql)
  if (!m) return null
  return { op: m[1] as '>=' | '>' | '=' | '<=' | '<', val: Number(m[2]) }
}

function matchesPred(gpa: number, pred: { op: '>=' | '>' | '=' | '<=' | '<'; val: number } | null): boolean {
  if (!pred) return true
  switch (pred.op) {
    case '>=': return gpa >= pred.val
    case '>': return gpa > pred.val
    case '=': return Math.abs(gpa - pred.val) < 0.001
    case '<=': return gpa <= pred.val
    case '<': return gpa < pred.val
  }
}

function buildScanFrames(
  rows: StudentRow[],
  btree: BTreeModel,
  sql: string,
  usesIndex: boolean,
): ScanFrame[] {
  const pred = extractGpaPredicate(sql)
  const frames: ScanFrame[] = []

  if (usesIndex && pred) {
    // Find first leaf that could satisfy predicate
    const targetVal = pred.op === '<=' || pred.op === '<' ? 0 : pred.val
    let startLeaf = 0
    for (let i = 0; i < btree.leaves.length; i++) {
      const leaf = btree.leaves[i]
      if (leaf[leaf.length - 1].gpa >= targetVal) {
        startLeaf = i
        break
      }
    }
    const startInternal = Math.min(3, Math.floor(startLeaf / 2))

    frames.push({
      mode: 'btree',
      label: `Hop 1: Root node (${pred.op} ${pred.val.toFixed(2)})`,
      scannedCount: 1,
      matchedIds: [],
      activeRowIdx: -1,
      activeLevel: 0,
      activeInternal: -1,
      visitedLeaves: [],
      activeLeaf: -1,
      matchedKeys: [],
      hops: 1,
    })

    frames.push({
      mode: 'btree',
      label: `Hop 2: Internal #${startInternal + 1}`,
      scannedCount: 2,
      matchedIds: [],
      activeRowIdx: -1,
      activeLevel: 1,
      activeInternal: startInternal,
      visitedLeaves: [],
      activeLeaf: -1,
      matchedKeys: [],
      hops: 2,
    })

    const matchedIds: number[] = []
    const visitedLeaves: number[] = []
    let keysChecked = 2

    for (let li = startLeaf; li < btree.leaves.length; li++) {
      const leaf = btree.leaves[li]
      visitedLeaves.push(li)
      let anyGreater = false
      for (const s of leaf) {
        keysChecked++
        if (matchesPred(s.gpa, pred)) matchedIds.push(s.id)
        if ((pred.op === '=' || pred.op === '<=' || pred.op === '<') && s.gpa > pred.val) {
          anyGreater = true
        }
      }
      frames.push({
        mode: 'btree',
        label:
          li === startLeaf
            ? `Hop 3: Leaf #${li + 1} (${matchedIds.length} hit)`
            : `Leaf link → #${li + 1} (${matchedIds.length} hit)`,
        scannedCount: keysChecked,
        matchedIds: [...matchedIds],
        activeRowIdx: -1,
        activeLevel: 2,
        activeInternal: startInternal,
        visitedLeaves: [...visitedLeaves],
        activeLeaf: li,
        matchedKeys: [...matchedIds],
        hops: 3 + (li - startLeaf),
      })
      if (anyGreater) break
      if (pred.op === '=' && leaf[leaf.length - 1].gpa > pred.val) break
    }
    return frames
  }

  // Full Table Scan: step through all 40 heap rows
  const matchedIds: number[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const hit = matchesPred(row.gpa, pred)
    if (hit) matchedIds.push(row.id)
    frames.push({
      mode: 'scan',
      label: `Scan row ${i + 1}/${rows.length} (gpa=${row.gpa.toFixed(2)}${hit ? ' ✓' : ''})`,
      scannedCount: i + 1,
      matchedIds: [...matchedIds],
      activeRowIdx: i,
      activeLevel: -1,
      activeInternal: -1,
      visitedLeaves: [],
      activeLeaf: -1,
      matchedKeys: [],
      hops: i + 1,
    })
  }
  return frames
}

// ── MVCC & Isolation Simulation Engine ──────────────────────────────────────

type TxId = 'A' | 'B'
type MvccOpType = 'BEGIN' | 'SELECT' | 'SELECT_COUNT' | 'UPDATE' | 'INSERT' | 'COMMIT' | 'ROLLBACK'

interface MvccOp {
  tx: TxId
  type: MvccOpType
  rowId?: number
  delta?: number
  label: string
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

interface MvccStepState {
  stepIndex: number
  op: MvccOp | null
  note: string
  resultText: string
  chains: Record<number, RowVersion[]> // newest first
  txTrxId: Record<TxId, number>
  txStatus: Record<TxId, 'idle' | 'active' | 'committed' | 'aborted' | 'waiting' | 'deadlocked'>
  readViews: Record<TxId, ReadView | null>
  visibleVer: Record<TxId, Record<number, number>> // tx -> rowId -> version#
  locks: Record<number, TxId | null> // X-lock owner per rowId
  waitEdge: { from: TxId; to: TxId; rowId: number }[]
  anomaly: { kind: 'ok' | 'warn' | 'err'; text: string } | null
  txHistory: Record<TxId, string[]>
}

const MVCC_SCENARIOS: Record<string, { label: string; ops: MvccOp[] }> = {
  dirty: {
    label: 'Dirty Read',
    ops: [
      { tx: 'A', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'B', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'B', type: 'UPDATE', rowId: 1, delta: 400, label: 'UPDATE Alice +400' },
      { tx: 'A', type: 'SELECT', rowId: 1, label: 'SELECT Alice' },
      { tx: 'B', type: 'ROLLBACK', label: 'ROLLBACK' },
      { tx: 'A', type: 'SELECT', rowId: 1, label: 'SELECT Alice' },
      { tx: 'A', type: 'COMMIT', label: 'COMMIT' },
    ],
  },
  nonrep: {
    label: 'Non-Repeatable',
    ops: [
      { tx: 'A', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'A', type: 'SELECT', rowId: 1, label: 'SELECT Alice' },
      { tx: 'B', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'B', type: 'UPDATE', rowId: 1, delta: 150, label: 'UPDATE Alice +150' },
      { tx: 'B', type: 'COMMIT', label: 'COMMIT' },
      { tx: 'A', type: 'SELECT', rowId: 1, label: 'SELECT Alice' },
      { tx: 'A', type: 'COMMIT', label: 'COMMIT' },
    ],
  },
  phantom: {
    label: 'Phantom Read',
    ops: [
      { tx: 'A', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'A', type: 'SELECT_COUNT', label: 'COUNT(bal≥100)' },
      { tx: 'B', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'B', type: 'INSERT', rowId: 3, delta: 150, label: 'INSERT Carol(150)' },
      { tx: 'B', type: 'COMMIT', label: 'COMMIT' },
      { tx: 'A', type: 'SELECT_COUNT', label: 'COUNT(bal≥100)' },
      { tx: 'A', type: 'COMMIT', label: 'COMMIT' },
    ],
  },
  deadlock: {
    label: 'Lock Deadlock',
    ops: [
      { tx: 'A', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'B', type: 'BEGIN', label: 'BEGIN' },
      { tx: 'A', type: 'UPDATE', rowId: 1, delta: 50, label: 'UPDATE Alice +50' },
      { tx: 'B', type: 'UPDATE', rowId: 2, delta: 50, label: 'UPDATE Bob +50' },
      { tx: 'A', type: 'UPDATE', rowId: 2, delta: 20, label: 'UPDATE Bob +20' },
      { tx: 'B', type: 'UPDATE', rowId: 1, delta: 20, label: 'UPDATE Alice +20' },
    ],
  },
}

function isVersionVisible(
  v: RowVersion,
  rv: ReadView,
  level: IsolationLevel,
  txTrxId: number,
): boolean {
  if (v.status === 'aborted') return false
  if (v.trxId === txTrxId) return true
  if (level === 'READ UNCOMMITTED') return true
  // Standard InnoDB-style ReadView visibility check:
  if (v.trxId < rv.minTrxId) return v.status === 'committed'
  if (v.trxId >= rv.maxTrxId) return false
  if (rv.mIds.includes(v.trxId)) return false
  return v.status === 'committed'
}

function simulateMvcc(ops: MvccOp[], level: IsolationLevel): MvccStepState[] {
  let nextTrxId = 101
  let nextVer = 2
  const chains: Record<number, RowVersion[]> = {
    1: [{ ver: 1, rowId: 1, name: 'Alice', bal: 100, trxId: 100, status: 'committed' }],
    2: [{ ver: 1, rowId: 2, name: 'Bob', bal: 200, trxId: 100, status: 'committed' }],
  }
  const txTrxId: Record<TxId, number> = { A: 0, B: 0 }
  const txStatus: Record<TxId, MvccStepState['txStatus']['A']> = { A: 'idle', B: 'idle' }
  const readViews: Record<TxId, ReadView | null> = { A: null, B: null }
  const locks: Record<number, TxId | null> = { 1: null, 2: null }
  let rangeLockOwner: TxId | null = null
  const waitEdge: { from: TxId; to: TxId; rowId: number }[] = []
  const txReads: Record<TxId, Record<number, number[]>> = { A: {}, B: {} }
  const txCounts: Record<TxId, number[]> = { A: [], B: [] }
  const txHistory: Record<TxId, string[]> = { A: [], B: [] }
  let sawDirty = false
  let sawNonRep = false
  let sawPhantom = false
  let sawDeadlock = false
  let preventedLabel: string | null = null

  const cloneChains = (): Record<number, RowVersion[]> => {
    const out: Record<number, RowVersion[]> = {}
    for (const [k, arr] of Object.entries(chains)) {
      out[Number(k)] = arr.map((v) => ({ ...v }))
    }
    return out
  }

  const computeVisibleMap = (): Record<TxId, Record<number, number>> => {
    const vis: Record<TxId, Record<number, number>> = { A: {}, B: {} }
    for (const tx of ['A', 'B'] as TxId[]) {
      const rv = readViews[tx]
      for (const [rk, arr] of Object.entries(chains)) {
        const rid = Number(rk)
        if (!rv) {
          const c = arr.find((v) => v.status === 'committed')
          if (c) vis[tx][rid] = c.ver
        } else {
          const found = arr.find((v) => isVersionVisible(v, rv, level, txTrxId[tx]))
          if (found) vis[tx][rid] = found.ver
        }
      }
    }
    return vis
  }

  const makeReadView = (tx: TxId): ReadView => {
    const activeIds: number[] = []
    for (const t of ['A', 'B'] as TxId[]) {
      if (txStatus[t] === 'active' && txTrxId[t] > 0) activeIds.push(txTrxId[t])
    }
    activeIds.sort((a, b) => a - b)
    const minTrxId = activeIds.length > 0 ? activeIds[0] : nextTrxId
    return {
      creatorTrxId: txTrxId[tx],
      mIds: activeIds,
      minTrxId,
      maxTrxId: nextTrxId,
    }
  }

  const getAnomaly = (): MvccStepState['anomaly'] => {
    if (sawDeadlock) return { kind: 'err', text: 'DEADLOCK DETECTED' }
    if (sawDirty) return { kind: 'err', text: 'DIRTY READ' }
    if (sawNonRep) return { kind: 'warn', text: 'NON-REPEATABLE READ' }
    if (sawPhantom) return { kind: 'warn', text: 'PHANTOM READ' }
    if (preventedLabel) return { kind: 'ok', text: preventedLabel }
    return null
  }

  const states: MvccStepState[] = [
    {
      stepIndex: 0,
      op: null,
      note: 'Initial committed state (trx=100)',
      resultText: 'Alice=100, Bob=200',
      chains: cloneChains(),
      txTrxId: { ...txTrxId },
      txStatus: { ...txStatus },
      readViews: { A: null, B: null },
      visibleVer: computeVisibleMap(),
      locks: { ...locks },
      waitEdge: [],
      anomaly: null,
      txHistory: { A: [], B: [] },
    },
  ]

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    const tx = op.tx
    const other: TxId = tx === 'A' ? 'B' : 'A'
    let note = `Tx ${tx}: ${op.label}`
    let resultText = 'OK'

    if (txStatus[tx] === 'deadlocked') {
      resultText = 'Aborted (deadlock victim)'
    } else if (op.type === 'BEGIN') {
      txTrxId[tx] = nextTrxId++
      txStatus[tx] = 'active'
      readViews[tx] = null
      resultText = `trx_id=${txTrxId[tx]}`
      txHistory[tx].push(`BEGIN (#${txTrxId[tx]})`)
    } else if (op.type === 'SELECT') {
      if (txStatus[tx] !== 'active') {
        txTrxId[tx] = nextTrxId++
        txStatus[tx] = 'active'
      }
      const rid = op.rowId ?? 1
      if (level === 'READ COMMITTED' || level === 'READ UNCOMMITTED' || !readViews[tx]) {
        readViews[tx] = makeReadView(tx)
      }
      const rv = readViews[tx]!
      const chain = chains[rid] ?? []
      const visible = chain.find((v) => isVersionVisible(v, rv, level, txTrxId[tx]))
      if (visible) {
        resultText = `${visible.name} = ${visible.bal} (v${visible.ver}, trx=${visible.trxId})`
        if (visible.status === 'active' && visible.trxId !== txTrxId[tx]) {
          sawDirty = true
          note = `Tx ${tx} read uncommitted v${visible.ver} from trx=${visible.trxId}`
        } else {
          // Check if an uncommitted newer version was skipped
          const top = chain[0]
          if (top && top.ver !== visible.ver && top.status === 'active') {
            preventedLabel = 'DIRTY READ BLOCKED'
          }
        }
        const prev = txReads[tx][rid] ?? []
        if (prev.length > 0 && prev[prev.length - 1] !== visible.bal) {
          sawNonRep = true
          note = `Tx ${tx} saw ${prev[prev.length - 1]} → ${visible.bal}`
        } else if (prev.length > 0 && chain[0] && chain[0].ver !== visible.ver && chain[0].status === 'committed') {
          preventedLabel = 'SNAPSHOT ISOLATED'
        }
        prev.push(visible.bal)
        txReads[tx][rid] = prev
      } else {
        resultText = '(none)'
      }
      txHistory[tx].push(`SELECT #${rid} → ${visible ? visible.bal : 'null'}`)
    } else if (op.type === 'SELECT_COUNT') {
      if (txStatus[tx] !== 'active') {
        txTrxId[tx] = nextTrxId++
        txStatus[tx] = 'active'
      }
      if (level === 'SERIALIZABLE' && !rangeLockOwner) {
        rangeLockOwner = tx
      }
      // For REPEATABLE READ snapshot read vs READ COMMITTED fresh ReadView:
      // In classic SQL-92 PHANTOM demonstration, READ COMMITTED / READ UNCOMMITTED sees new committed row;
      // REPEATABLE READ with MVCC snapshot hides it; SERIALIZABLE blocks the insert with range lock.
      if (level === 'READ COMMITTED' || level === 'READ UNCOMMITTED' || !readViews[tx]) {
        readViews[tx] = makeReadView(tx)
      }
      const rv = readViews[tx]!
      let count = 0
      for (const arr of Object.values(chains)) {
        const visible = arr.find((v) => isVersionVisible(v, rv, level, txTrxId[tx]))
        if (visible && visible.bal >= 100) count++
      }
      resultText = `COUNT = ${count}`
      const prev = txCounts[tx]
      if (prev.length > 0 && prev[prev.length - 1] !== count) {
        sawPhantom = true
        note = `Tx ${tx} count shifted ${prev[prev.length - 1]} → ${count}`
      } else if (prev.length > 0 && Object.keys(chains).length > count) {
        preventedLabel = 'PHANTOM BLOCKED'
      }
      prev.push(count)
      txHistory[tx].push(`COUNT → ${count}`)
    } else if (op.type === 'UPDATE') {
      if (txStatus[tx] !== 'active') {
        txTrxId[tx] = nextTrxId++
        txStatus[tx] = 'active'
      }
      const rid = op.rowId ?? 1
      const delta = op.delta ?? 50
      const holder = locks[rid]
      if (holder && holder !== tx) {
        waitEdge.push({ from: tx, to: holder, rowId: rid })
        const reverseWait = waitEdge.some((e) => e.from === holder && e.to === tx)
        if (reverseWait) {
          sawDeadlock = true
          txStatus[tx] = 'deadlocked'
          // Rollback victim versions and release victim locks
          for (const arr of Object.values(chains)) {
            for (const v of arr) {
              if (v.trxId === txTrxId[tx] && v.status === 'active') v.status = 'aborted'
            }
          }
          for (const k of Object.keys(locks)) {
            if (locks[Number(k)] === tx) locks[Number(k)] = null
          }
          resultText = `DEADLOCK cycle Tx ${tx} ↔ Tx ${other} → Tx ${tx} rolled back`
          note = `Cycle detected on row #${rid}`
          txHistory[tx].push(`DEADLOCK (aborted)`)
        } else {
          txStatus[tx] = 'waiting'
          resultText = `BLOCKED on X-Lock(#${rid}) held by Tx ${holder}`
          note = `Tx ${tx} waits for Tx ${holder}`
          txHistory[tx].push(`WAIT X-Lock(#${rid})`)
        }
      } else {
        locks[rid] = tx
        const arr = chains[rid] ?? []
        const latest = arr.find((v) => v.status !== 'aborted')
        const baseBal = latest ? latest.bal : 100
        const name = latest ? latest.name : `Row${rid}`
        const nv: RowVersion = {
          ver: nextVer++,
          rowId: rid,
          name,
          bal: baseBal + delta,
          trxId: txTrxId[tx],
          status: 'active',
        }
        chains[rid] = [nv, ...arr]
        resultText = `v${nv.ver}: ${name} ${baseBal} → ${nv.bal} (X-Lock)`
        txHistory[tx].push(`UPDATE #${rid} → ${nv.bal}`)
      }
    } else if (op.type === 'INSERT') {
      if (txStatus[tx] !== 'active') {
        txTrxId[tx] = nextTrxId++
        txStatus[tx] = 'active'
      }
      if (level === 'SERIALIZABLE' && rangeLockOwner && rangeLockOwner !== tx) {
        preventedLabel = 'RANGE LOCK BLOCKED'
        txStatus[tx] = 'waiting'
        waitEdge.push({ from: tx, to: rangeLockOwner, rowId: op.rowId ?? 3 })
        resultText = `BLOCKED by Gap/Range Lock (Tx ${rangeLockOwner})`
        txHistory[tx].push(`INSERT BLOCKED`)
      } else {
        const rid = op.rowId ?? Object.keys(chains).length + 1
        const bal = op.delta ?? 150
        const nv: RowVersion = {
          ver: nextVer++,
          rowId: rid,
          name: rid === 3 ? 'Carol' : `User${rid}`,
          bal,
          trxId: txTrxId[tx],
          status: 'active',
        }
        chains[rid] = [nv]
        locks[rid] = tx
        resultText = `Inserted #${rid} ${nv.name}=${bal} (v${nv.ver})`
        txHistory[tx].push(`INSERT #${rid} (${bal})`)
      }
    } else if (op.type === 'COMMIT') {
      for (const arr of Object.values(chains)) {
        for (const v of arr) {
          if (v.trxId === txTrxId[tx] && v.status === 'active') v.status = 'committed'
        }
      }
      for (const k of Object.keys(locks)) {
        if (locks[Number(k)] === tx) locks[Number(k)] = null
      }
      if (rangeLockOwner === tx) rangeLockOwner = null
      txStatus[tx] = 'committed'
      resultText = `Committed trx=${txTrxId[tx]}`
      txHistory[tx].push(`COMMIT`)
    } else if (op.type === 'ROLLBACK') {
      for (const arr of Object.values(chains)) {
        for (const v of arr) {
          if (v.trxId === txTrxId[tx] && v.status === 'active') v.status = 'aborted'
        }
      }
      for (const k of Object.keys(locks)) {
        if (locks[Number(k)] === tx) locks[Number(k)] = null
      }
      if (rangeLockOwner === tx) rangeLockOwner = null
      txStatus[tx] = 'aborted'
      resultText = `Rolled back trx=${txTrxId[tx]}`
      txHistory[tx].push(`ROLLBACK`)
    }

    states.push({
      stepIndex: i + 1,
      op,
      note,
      resultText,
      chains: cloneChains(),
      txTrxId: { ...txTrxId },
      txStatus: { ...txStatus },
      readViews: {
        A: readViews.A ? { ...readViews.A, mIds: [...readViews.A.mIds] } : null,
        B: readViews.B ? { ...readViews.B, mIds: [...readViews.B.mIds] } : null,
      },
      visibleVer: computeVisibleMap(),
      locks: { ...locks },
      waitEdge: waitEdge.map((w) => ({ ...w })),
      anomaly: getAnomaly(),
      txHistory: { A: [...txHistory.A], B: [...txHistory.B] },
    })
  }

  return states
}

// ── Module Definition ───────────────────────────────────────────────────────

const DB_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/></svg>`

export const dbModule: LabModuleDefinition = {
  id: 'db',
  titleEn: 'Database',
  titleZh: '数据库',
  iconSvg: DB_ICON,
  aliases: ['db', 'sql', 'sqlite', 'mvcc', 'btree', 'database'],

  mount(ctx: LabContext): LabModuleInstance {
    const root = ctx.container
    root.innerHTML = ''

    let activeSub: DbSubTab =
      ctx.initialSub && /mvcc|isol|lock|tx/i.test(ctx.initialSub) ? 'mvcc' : 'sql'

    let db: Database | null = null
    let destroyed = false
    const cleanups: (() => void)[] = []

    // SQL state
    let currentSql = ctx.initialInput?.trim() || SQL_PRESETS[0].sql
    let hasGpaIndex = false
    let scanFrames: ScanFrame[] = []
    let scanStep = 0
    const btreeModel = buildBTreeModel(SEED_STUDENTS)

    // MVCC state
    let isolation: IsolationLevel = 'READ COMMITTED'
    let mvccScenarioKey = 'dirty'
    let mvccOps: MvccOp[] = [...MVCC_SCENARIOS.dirty.ops]
    let mvccStates: MvccStepState[] = simulateMvcc(mvccOps, isolation)
    let mvccStep = 0

    // Sub-bar
    const subBar = el('div', { class: 'lab-subbar' })
    const tabsEl = createSubTabs<DbSubTab>(
      [
        { id: 'sql', label: 'SQLite & Plan' },
        { id: 'mvcc', label: 'MVCC & Isolation' },
      ],
      activeSub,
      (id) => {
        activeSub = id
        renderSub()
      },
    )
    subBar.appendChild(tabsEl)

    const body = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    root.append(subBar, body)

    // ── Canvas Renderers ────────────────────────────────────────────────────

    let activeDrawFn: (() => void) | null = null

    const themeObs = new MutationObserver(() => activeDrawFn?.())
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    cleanups.push(() => themeObs.disconnect())

    function bindCanvasAutoRedraw(wrap: HTMLElement, draw: () => void): () => void {
      activeDrawFn = draw
      const ro = new ResizeObserver(() => draw())
      ro.observe(wrap)
      requestAnimationFrame(draw)
      return () => {
        ro.disconnect()
        if (activeDrawFn === draw) activeDrawFn = null
      }
    }

    function drawScanCanvas(canvas: HTMLCanvasElement, wrap: HTMLElement) {
      const p = getThemePalette()
      const w = Math.max(320, wrap.clientWidth || 560)
      const h = 236
      const c = setupCanvas(canvas, w, h)
      c.clearRect(0, 0, w, h)

      const frame = scanFrames[scanStep] ?? scanFrames[0]
      if (!frame) return

      c.font = resolveCanvasFont('mono', 11, 600)
      c.textBaseline = 'middle'

      if (frame.mode === 'scan') {
        // 4 rows x 10 cols heap blocks
        const cols = 10
        const rows = 4
        const padX = 14
        const padTop = 34
        const gap = 5
        const cellW = (w - padX * 2 - gap * (cols - 1)) / cols
        const cellH = (h - padTop - 16 - gap * (rows - 1)) / rows
        const matchedSet = new Set(frame.matchedIds)

        // Header line
        c.fillStyle = p.onSurfaceVariant
        c.textAlign = 'left'
        c.fillText(`HEAP TABLE (40 rows) · Scanned ${frame.scannedCount}/40 · Hits ${frame.matchedIds.length}`, padX, 16)

        for (let i = 0; i < SEED_STUDENTS.length; i++) {
          const s = SEED_STUDENTS[i]
          const col = i % cols
          const row = Math.floor(i / cols)
          const x = padX + col * (cellW + gap)
          const y = padTop + row * (cellH + gap)
          const isCurrent = i === frame.activeRowIdx
          const isVisited = i < frame.scannedCount
          const isMatch = isVisited && matchedSet.has(s.id)

          c.fillStyle = isCurrent
            ? p.primary
            : isMatch
              ? p.successContainer
              : isVisited
                ? p.surfaceHigh
                : p.surfaceContainer
          c.strokeStyle = isCurrent
            ? p.primary
            : isMatch
              ? p.success
              : p.outlineVariant
          c.lineWidth = isCurrent ? 2 : 1
          roundRect(c, x, y, cellW, cellH, 6)
          c.fill()
          c.stroke()

          c.fillStyle = isCurrent
            ? p.onPrimary
            : isMatch
              ? p.success
              : isVisited
                ? p.onSurface
                : p.onSurfaceVariant
          c.textAlign = 'center'
          c.font = resolveCanvasFont('mono', 10, 600)
          c.fillText(s.gpa.toFixed(2), x + cellW / 2, y + cellH * 0.42)
          c.font = resolveCanvasFont('mono', 9, 500)
          c.globalAlpha = 0.78
          c.fillText(`#${s.id}`, x + cellW / 2, y + cellH * 0.74)
          c.globalAlpha = 1
        }
        return
      }

      // B+ Tree 3-level view
      const padX = 12
      const rootW = Math.min(230, w * 0.44)
      const rootH = 30
      const rootX = (w - rootW) / 2
      const rootY = 28

      c.fillStyle = p.onSurfaceVariant
      c.textAlign = 'left'
      c.fillText(`B+ TREE (idx_students_gpa) · Hops ${frame.hops} · Hits ${frame.matchedIds.length}`, padX, 13)

      const intCount = 4
      const intGap = 10
      const intW = (w - padX * 2 - intGap * (intCount - 1)) / intCount
      const intH = 28
      const intY = 86

      const leafCount = btreeModel.leaves.length
      const leafGap = 6
      const leafW = (w - padX * 2 - leafGap * (leafCount - 1)) / leafCount
      const leafH = 74
      const leafY = 148

      // Edges: Root -> Internal
      for (let i = 0; i < intCount; i++) {
        const ix = padX + i * (intW + intGap) + intW / 2
        const active = frame.activeInternal === i && frame.activeLevel >= 1
        c.strokeStyle = active ? p.primary : p.outlineVariant
        c.lineWidth = active ? 2.2 : 1
        c.beginPath()
        c.moveTo(rootX + ((i + 0.5) / intCount) * rootW, rootY + rootH)
        c.lineTo(ix, intY)
        c.stroke()
      }

      // Edges: Internal -> Leaf
      const visitedSet = new Set(frame.visitedLeaves)
      for (let li = 0; li < leafCount; li++) {
        const pi = Math.min(3, Math.floor(li / 2))
        const px = padX + pi * (intW + intGap) + intW / 2
        const lx = padX + li * (leafW + leafGap) + leafW / 2
        const active = li === frame.visitedLeaves[0] && frame.activeLevel === 2
        c.strokeStyle = active ? p.primary : p.outlineVariant
        c.lineWidth = active ? 2.2 : 1
        c.beginPath()
        c.moveTo(px, intY + intH)
        c.lineTo(lx, leafY)
        c.stroke()
      }

      // Leaf sibling arrows
      for (let li = 0; li < leafCount - 1; li++) {
        const x1 = padX + li * (leafW + leafGap) + leafW
        const x2 = x1 + leafGap
        const ym = leafY + leafH / 2
        const activeLink = visitedSet.has(li) && visitedSet.has(li + 1)
        c.strokeStyle = activeLink ? p.success : p.outlineVariant
        c.lineWidth = activeLink ? 2 : 1
        c.beginPath()
        c.moveTo(x1, ym)
        c.lineTo(x2, ym)
        c.stroke()
      }

      // Draw Root
      const rootActive = frame.activeLevel >= 0
      c.fillStyle = frame.activeLevel === 0 ? p.primary : rootActive ? p.primaryContainer : p.surfaceContainer
      c.strokeStyle = rootActive ? p.primary : p.outlineVariant
      c.lineWidth = frame.activeLevel === 0 ? 2 : 1.2
      roundRect(c, rootX, rootY, rootW, rootH, 7)
      c.fill()
      c.stroke()
      c.fillStyle = frame.activeLevel === 0 ? p.onPrimary : p.onPrimaryContainer
      c.textAlign = 'center'
      c.font = resolveCanvasFont('mono', 10.5, 600)
      c.fillText(btreeModel.rootKeys.map((k) => k.toFixed(2)).join(' │ '), rootX + rootW / 2, rootY + rootH / 2)

      // Draw Internals
      for (let i = 0; i < intCount; i++) {
        const ix = padX + i * (intW + intGap)
        const active = frame.activeInternal === i && frame.activeLevel >= 1
        const focused = frame.activeInternal === i && frame.activeLevel === 1
        c.fillStyle = focused ? p.primary : active ? p.primaryContainer : p.surfaceContainer
        c.strokeStyle = active ? p.primary : p.outlineVariant
        c.lineWidth = focused ? 2 : 1
        roundRect(c, ix, intY, intW, intH, 6)
        c.fill()
        c.stroke()
        c.fillStyle = focused ? p.onPrimary : active ? p.onPrimaryContainer : p.onSurface
        c.font = resolveCanvasFont('mono', 10, 600)
        c.fillText(`≥${btreeModel.internals[i][0].toFixed(2)}`, ix + intW / 2, intY + intH / 2)
      }

      // Draw Leaves
      const matchedSet = new Set(frame.matchedIds)
      for (let li = 0; li < leafCount; li++) {
        const lx = padX + li * (leafW + leafGap)
        const leaf = btreeModel.leaves[li]
        const isCurrent = li === frame.activeLeaf
        const isVisited = visitedSet.has(li)
        const hits = leaf.filter((r) => matchedSet.has(r.id)).length

        c.fillStyle = isCurrent
          ? p.primaryContainer
          : isVisited && hits > 0
            ? p.successContainer
            : p.surfaceContainer
        c.strokeStyle = isCurrent ? p.primary : isVisited ? p.success : p.outlineVariant
        c.lineWidth = isCurrent ? 2 : 1
        roundRect(c, lx, leafY, leafW, leafH, 6)
        c.fill()
        c.stroke()

        c.fillStyle = isCurrent ? p.onPrimaryContainer : p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 9, 600)
        c.fillText(`L${li + 1}`, lx + leafW / 2, leafY + 12)

        const minG = leaf[0]?.gpa.toFixed(2) ?? ''
        const maxG = leaf[leaf.length - 1]?.gpa.toFixed(2) ?? ''
        c.fillStyle = isCurrent ? p.onPrimaryContainer : p.onSurface
        c.font = resolveCanvasFont('mono', 9.5, 600)
        c.fillText(minG, lx + leafW / 2, leafY + 30)
        c.fillText(`..${maxG}`, lx + leafW / 2, leafY + 44)

        if (isVisited) {
          c.fillStyle = hits > 0 ? p.success : p.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 9.5, 700)
          c.fillText(`${hits} hit`, lx + leafW / 2, leafY + 62)
        }
      }
    }

    function drawMvccCanvas(canvas: HTMLCanvasElement, wrap: HTMLElement) {
      const p = getThemePalette()
      const w = Math.max(340, wrap.clientWidth || 620)
      const st = mvccStates[mvccStep] ?? mvccStates[0]
      const rowIds = Object.keys(st.chains).map(Number).sort((a, b) => a - b)
      const h = Math.max(190, 44 + rowIds.length * 68)
      const c = setupCanvas(canvas, w, h)
      c.clearRect(0, 0, w, h)

      c.font = resolveCanvasFont('mono', 11, 600)
      c.fillStyle = p.onSurfaceVariant
      c.textAlign = 'left'
      c.textBaseline = 'middle'
      c.fillText(`UNDO LOG VERSION CHAIN  ·  ${isolation}`, 12, 16)

      const startX = 92
      const cardW = Math.min(138, Math.max(106, (w - startX - 30) / 3.4))
      const cardH = 48
      const arrowGap = 24

      rowIds.forEach((rid, rIdx) => {
        const y = 38 + rIdx * 68
        const versions = st.chains[rid] ?? []
        const lockOwner = st.locks[rid]

        // Row label pill
        c.fillStyle = lockOwner ? p.warningContainer : p.surfaceContainer
        c.strokeStyle = lockOwner ? p.warning : p.outlineVariant
        c.lineWidth = 1.2
        roundRect(c, 12, y + 4, 68, 40, 8)
        c.fill()
        c.stroke()
        c.fillStyle = p.onSurface
        c.textAlign = 'center'
        c.font = resolveCanvasFont('mono', 11, 600)
        c.fillText(versions[0]?.name ?? `#${rid}`, 46, y + 18)
        c.font = resolveCanvasFont('mono', 9.5, 600)
        c.fillStyle = lockOwner ? p.warning : p.onSurfaceVariant
        c.fillText(lockOwner ? `X-Lock ${lockOwner}` : `id=${rid}`, 46, y + 33)

        versions.slice(0, 4).forEach((v, vIdx) => {
          const x = startX + vIdx * (cardW + arrowGap)
          const visA = st.visibleVer.A[rid] === v.ver
          const visB = st.visibleVer.B[rid] === v.ver

          if (vIdx > 0) {
            const ax1 = x - arrowGap + 2
            const ax2 = x - 2
            const ay = y + cardH / 2
            c.strokeStyle = p.outline
            c.lineWidth = 1.4
            c.beginPath()
            c.moveTo(ax1, ay)
            c.lineTo(ax2, ay)
            c.stroke()
            c.beginPath()
            c.moveTo(ax2 - 5, ay - 3.5)
            c.lineTo(ax2, ay)
            c.lineTo(ax2 - 5, ay + 3.5)
            c.stroke()
          }

          c.fillStyle =
            v.status === 'aborted'
              ? p.errorContainer
              : v.status === 'active'
                ? p.warningContainer
                : visA || visB
                  ? p.primaryContainer
                  : p.surfaceContainer
          c.strokeStyle =
            visA
              ? p.primary
              : visB
                ? p.tertiary
                : v.status === 'aborted'
                  ? p.error
                  : p.outlineVariant
          c.lineWidth = visA || visB ? 2 : 1
          roundRect(c, x, y, cardW, cardH, 8)
          c.fill()
          c.stroke()

          c.textAlign = 'left'
          c.fillStyle = v.status === 'aborted' ? p.error : p.onSurface
          c.font = resolveCanvasFont('mono', 11, 700)
          c.fillText(`v${v.ver}  bal=${v.bal}`, x + 8, y + 16)

          c.fillStyle = p.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 9.5, 500)
          const stShort = v.status === 'committed' ? 'CMT' : v.status === 'active' ? 'ACT' : 'ABT'
          c.fillText(`trx=${v.trxId} · ${stShort}`, x + 8, y + 34)

          // Visibility chips on top-right
          let bx = x + cardW - 6
          if (visB) {
            drawPill(c, bx - 22, y - 7, 22, 14, p.tertiary, p.onPrimary, 'B')
            bx -= 25
          }
          if (visA) {
            drawPill(c, bx - 22, y - 7, 22, 14, p.primary, p.onPrimary, 'A')
          }
        })
      })

      // Deadlock cycle banner at bottom-right if waiting edges exist
      if (st.waitEdge.length > 0) {
        const txt = st.waitEdge.map((e) => `Tx${e.from}→Tx${e.to}(#${e.rowId})`).join('  ')
        c.fillStyle = st.anomaly?.kind === 'err' ? p.error : p.warning
        c.textAlign = 'right'
        c.font = resolveCanvasFont('mono', 11, 700)
        c.fillText(`WAIT-FOR: ${txt}`, w - 12, 16)
      }
    }

    // ── Sub-tab 1: SQLite Console & Plan ────────────────────────────────────

    let subCleanups: (() => void)[] = []
    function clearSubCleanups() {
      for (const fn of subCleanups) fn()
      subCleanups = []
    }

    function renderSqlTab() {
      clearSubCleanups()
      body.innerHTML = ''

      // Controls + Presets
      const sqlHost = el('div')
      const sqlEditor = mountCodeEditor(sqlHost, {
        id: 'lab-db-sql-editor',
        value: currentSql,
        language: 'sql',
        minHeight: '108px',
        maxHeight: '240px',
        onChange: (val) => {
          currentSql = val
        },
        onCtrlEnter: () => {
          void runCurrentSql()
        },
      })
      subCleanups.push(() => sqlEditor.destroy())

      const presetBar = el('div', { class: 'lab-toolbar' })
      for (const pr of SQL_PRESETS) {
        const chip = el('button', { type: 'button', class: 'mdr-chip', text: pr.label })
        chip.addEventListener('click', () => {
          sqlEditor.setValue(pr.sql)
          currentSql = pr.sql
          void runCurrentSql()
        })
        presetBar.appendChild(chip)
      }

      const runBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Run SQL' })
      const resetDbBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Reset DB' })
      const statusTag = el('span', { class: 'lab-tag', text: 'Loading…' })

      const editorBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'SQL' }),
          el('div', { class: 'lab-toolbar' }, [statusTag, resetDbBtn, runBtn]),
        ]),
        presetBar,
        sqlHost,
      ])

      // Lower Grid: Query Plan + Results | B+ Tree Scan Animator
      const planBadge = el('span', { class: 'lab-tag', text: 'PLAN' })
      const planPre = el('pre', { class: 'lab-output-pre', style: 'max-height:90px;' })
      const resultWrap = el('div', { class: 'lab-table-wrap' })

      const planResultBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'EXPLAIN QUERY PLAN & Results' }),
          planBadge,
        ]),
        planPre,
        resultWrap,
      ])

      const scanTag = el('span', { class: 'lab-tag', text: 'FULL SCAN' })
      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:236px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)
      const kvGrid = el('div', { class: 'lab-kv-grid' })

      const scanBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'B+ Tree vs Full Scan' }),
          scanTag,
        ]),
        canvasWrap,
        kvGrid,
      ])

      const split = el('div', { class: 'lab-grid-2' }, [planResultBox, scanBox])
      body.append(editorBox, split)

      const unbindRo = bindCanvasAutoRedraw(canvasWrap, () => drawScanCanvas(canvas, canvasWrap))
      subCleanups.push(unbindRo)

      // What-if Index toggle in unified timeline bar
      const indexBtn = el('button', {
        type: 'button',
        class: `mdr-btn mdr-btn-sm ${hasGpaIndex ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`,
        text: hasGpaIndex ? 'DROP idx_students_gpa' : 'CREATE idx_students_gpa',
      })
      indexBtn.addEventListener('click', () => {
        if (!db) return
        if (hasGpaIndex) {
          db.run('DROP INDEX IF EXISTS idx_students_gpa;')
          hasGpaIndex = false
        } else {
          db.run('CREATE INDEX IF NOT EXISTS idx_students_gpa ON students(gpa);')
          hasGpaIndex = true
        }
        syncIndexBtn()
        void runCurrentSql()
      })
      ctx.timeline.setWhatIf(indexBtn)

      function syncIndexBtn() {
        indexBtn.textContent = hasGpaIndex ? 'Index GPA: ON (Drop)' : 'Index GPA: OFF (Create)'
        indexBtn.className = `mdr-btn mdr-btn-sm ${hasGpaIndex ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`
      }

      function updateScanMetrics() {
        const frame = scanFrames[scanStep] ?? scanFrames[0]
        if (!frame) return
        scanTag.textContent = frame.mode === 'btree' ? 'B+ TREE INDEX' : 'FULL TABLE SCAN'
        scanTag.className = `lab-tag ${frame.mode === 'btree' ? 'ok' : 'warn'}`
        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Mode</span><span class="lab-kv-val">${frame.mode === 'btree' ? 'B+ Tree Search' : 'Seq Scan'}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Cost / Touched</span><span class="lab-kv-val">${frame.mode === 'btree' ? `${frame.hops} hops` : `${frame.scannedCount} / 40 rows`}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Matches</span><span class="lab-kv-val">${frame.matchedIds.length}</span></div>
        `
      }

      function bindScanTimeline() {
        scanStep = 0
        ctx.timeline.bind({
          total: scanFrames.length,
          current: scanStep,
          label: scanFrames[0]?.label ?? '',
          onSeek: (s) => {
            scanStep = Math.max(0, Math.min(scanFrames.length - 1, s))
            ctx.timeline.update({ current: scanStep, label: scanFrames[scanStep]?.label ?? '' })
            updateScanMetrics()
            drawScanCanvas(canvas, canvasWrap)
          },
          onReset: () => {
            scanStep = 0
            ctx.timeline.update({ current: 0, label: scanFrames[0]?.label ?? '' })
            updateScanMetrics()
            drawScanCanvas(canvas, canvasWrap)
          },
        })
        updateScanMetrics()
        drawScanCanvas(canvas, canvasWrap)
      }

      async function ensureDb(forceReset = false) {
        if (forceReset && db) {
          db.close()
          db = null
          hasGpaIndex = false
        }
        if (!db) {
          const SQL = await getSqlJs()
          if (destroyed) return
          db = new SQL.Database()
          db.run(buildSeedSql())
        }
      }

      async function runCurrentSql() {
        currentSql = sqlEditor.getValue().trim()
        if (!currentSql) return
        try {
          await ensureDb(false)
          if (!db || destroyed) return

          // Check index presence before/after
          const t0 = performance.now()
          const results: QueryExecResult[] = db.exec(currentSql)
          const elapsed = performance.now() - t0

          // Sync idx_students_gpa state in case user ran DDL directly
          const idxCheck = db.exec(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_students_gpa';`)
          hasGpaIndex = (idxCheck[0]?.values.length ?? 0) > 0
          syncIndexBtn()

          // Run real EXPLAIN QUERY PLAN on first SELECT statement
          const stmts = currentSql
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean)
          const selectStmt = stmts.find((s) => /^(SELECT|WITH)\b/i.test(s))
          let planText = '(DDL / DML — no SELECT plan)'
          let usesIndex = false
          if (selectStmt) {
            const planRes = db.exec(`EXPLAIN QUERY PLAN ${selectStmt}`)
            if (planRes[0]?.values.length) {
              planText = planRes[0].values
                .map((row) => row.map((v) => String(v ?? '')).join(' | '))
                .join('\n')
              usesIndex = /USING\s+(COVERING\s+)?INDEX\s+idx_students_gpa/i.test(planText)
            }
          }

          planPre.textContent = planText
          planBadge.textContent = usesIndex ? 'INDEX SEARCH' : /SEARCH/i.test(planText) ? 'PK SEARCH' : 'FULL SCAN'
          planBadge.className = `lab-tag ${usesIndex || /SEARCH/i.test(planText) ? 'ok' : 'warn'}`

          // Render results table
          const lastRes = results[results.length - 1]
          if (lastRes && lastRes.columns.length > 0) {
            statusTag.textContent = `${elapsed.toFixed(2)} ms · ${lastRes.values.length} rows`
            statusTag.className = 'lab-tag ok'
            resultWrap.innerHTML = renderSqlTable(lastRes)
          } else {
            statusTag.textContent = `${elapsed.toFixed(2)} ms · OK`
            statusTag.className = 'lab-tag pri'
            resultWrap.innerHTML = `<div style="padding:10px;font-size:12px;" class="mdr-muted">Executed (${db.getRowsModified()} modified)</div>`
          }

          // Rebuild scan frames for B+ Tree vs Full Scan visualizer
          scanFrames = buildScanFrames(SEED_STUDENTS, btreeModel, selectStmt ?? currentSql, usesIndex)
          bindScanTimeline()
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          statusTag.textContent = 'SQL Error'
          statusTag.className = 'lab-tag err'
          planPre.textContent = msg
          resultWrap.innerHTML = ''
        }
      }

      runBtn.addEventListener('click', () => void runCurrentSql())
      resetDbBtn.addEventListener('click', () => {
        void ensureDb(true).then(() => {
          syncIndexBtn()
          return runCurrentSql()
        })
      })

      void runCurrentSql()
    }

    // ── Sub-tab 2: MVCC & Isolation Theater ─────────────────────────────────

    function renderMvccTab() {
      clearSubCleanups()
      body.innerHTML = ''

      const isoSelect = el('select', { class: 'mdr-select lab-select-sm' })
      const levels: IsolationLevel[] = [
        'READ UNCOMMITTED',
        'READ COMMITTED',
        'REPEATABLE READ',
        'SERIALIZABLE',
      ]
      for (const lv of levels) {
        const opt = el('option', { value: lv, text: lv })
        if (lv === isolation) opt.selected = true
        isoSelect.appendChild(opt)
      }

      // Put compact isolation switcher in What-if slot too
      const whatIfIso = el('select', { class: 'mdr-select lab-select-sm' })
      for (const lv of levels) {
        const opt = el('option', { value: lv, text: lv })
        if (lv === isolation) opt.selected = true
        whatIfIso.appendChild(opt)
      }
      ctx.timeline.setWhatIf(whatIfIso)

      const scenarioBar = el('div', { class: 'lab-toolbar' })
      const scenarioBtns = new Map<string, HTMLButtonElement>()
      for (const [key, sc] of Object.entries(MVCC_SCENARIOS)) {
        const b = el('button', {
          type: 'button',
          class: `mdr-chip ${key === mvccScenarioKey ? 'selected' : ''}`,
          text: sc.label,
        })
        b.addEventListener('click', () => {
          mvccScenarioKey = key
          mvccOps = [...sc.ops]
          for (const [k, btn] of scenarioBtns) btn.classList.toggle('selected', k === key)
          recomputeMvcc(0)
        })
        scenarioBtns.set(key, b)
        scenarioBar.appendChild(b)
      }

      const anomalyBadge = el('span', { class: 'lab-tag', text: 'CLEAN' })
      const topControls = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('div', { class: 'lab-toolbar' }, [
            el('span', { class: 'lab-field-label', text: 'Isolation' }),
            isoSelect,
            scenarioBar,
          ]),
          anomalyBadge,
        ]),
      ])

      // Manual Tx A & Tx B action bar
      function makeTxRow(tx: TxId): HTMLElement {
        const actions: { label: string; op: MvccOp }[] = [
          { label: 'BEGIN', op: { tx, type: 'BEGIN', label: 'BEGIN' } },
          { label: 'SELECT #1', op: { tx, type: 'SELECT', rowId: 1, label: 'SELECT Alice' } },
          { label: 'UPDATE #1 +50', op: { tx, type: 'UPDATE', rowId: 1, delta: 50, label: 'UPDATE Alice +50' } },
          { label: 'INSERT #3', op: { tx, type: 'INSERT', rowId: 3, delta: 150, label: 'INSERT Carol(150)' } },
          { label: 'COMMIT', op: { tx, type: 'COMMIT', label: 'COMMIT' } },
          { label: 'ROLLBACK', op: { tx, type: 'ROLLBACK', label: 'ROLLBACK' } },
        ]
        const row = el('div', { class: 'lab-toolbar' }, [
          el('span', { class: `lab-tag ${tx === 'A' ? 'pri' : ''}`, text: `Tx ${tx}` }),
        ])
        for (const a of actions) {
          const btn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: a.label })
          btn.addEventListener('click', () => {
            mvccScenarioKey = ''
            for (const b of scenarioBtns.values()) b.classList.remove('selected')
            // Append after current step
            mvccOps = [...mvccOps.slice(0, mvccStep), a.op]
            recomputeMvcc(mvccOps.length)
          })
          row.appendChild(btn)
        }
        return row
      }

      const manualBox = el('div', { class: 'lab-toolbar', style: 'justify-content:space-between;' }, [
        makeTxRow('A'),
        makeTxRow('B'),
      ])
      topControls.appendChild(manualBox)

      // Version Chain Canvas
      const chainWrap = el('div', { class: 'lab-canvas-wrap', style: 'min-height:190px;' })
      const chainCanvas = el('canvas', { class: 'lab-canvas' })
      chainWrap.appendChild(chainCanvas)

      // ReadView cards
      const readViewGrid = el('div', { class: 'lab-grid-2' })
      const rvBoxA = el('div', { class: 'lab-box' })
      const rvBoxB = el('div', { class: 'lab-box' })
      readViewGrid.append(rvBoxA, rvBoxB)

      const leftCol = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' }, [
        el('div', { class: 'lab-box' }, [
          el('div', { class: 'lab-box-head' }, [
            el('span', { class: 'lab-box-title', text: 'Undo Log Version Chain' }),
            el('span', { class: 'lab-tag', text: 'A=Primary · B=Tertiary' }),
          ]),
          chainWrap,
        ]),
        readViewGrid,
      ])

      // Interleaved Schedule Table
      const schedWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:390px;' })
      const rightCol = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Interleaved Schedule' }),
          el('span', { class: 'lab-tag', text: 'Click row to seek' }),
        ]),
        schedWrap,
      ])

      body.append(topControls, el('div', { class: 'lab-grid-main-side' }, [leftCol, rightCol]))

      const unbindRo = bindCanvasAutoRedraw(chainWrap, () => drawMvccCanvas(chainCanvas, chainWrap))
      subCleanups.push(unbindRo)

      function onIsoChange(lv: IsolationLevel) {
        isolation = lv
        isoSelect.value = lv
        whatIfIso.value = lv
        recomputeMvcc(mvccStep)
      }
      isoSelect.addEventListener('change', () => onIsoChange(isoSelect.value as IsolationLevel))
      whatIfIso.addEventListener('change', () => onIsoChange(whatIfIso.value as IsolationLevel))

      function renderReadViewBox(box: HTMLElement, tx: TxId, st: MvccStepState) {
        const rv = st.readViews[tx]
        const status = st.txStatus[tx]
        const statusClass =
          status === 'deadlocked'
            ? 'err'
            : status === 'waiting'
              ? 'warn'
              : status === 'committed'
                ? 'ok'
                : status === 'active'
                  ? 'pri'
                  : ''
        box.innerHTML = `
          <div class="lab-box-head">
            <span class="lab-box-title">Tx ${tx} ReadView</span>
            <span class="lab-tag ${statusClass}">${status.toUpperCase()}${st.txTrxId[tx] ? ` · #${st.txTrxId[tx]}` : ''}</span>
          </div>
          <div class="lab-kv-grid">
            <div class="lab-kv"><span class="lab-kv-label">creator_trx_id</span><span class="lab-kv-val">${rv ? rv.creatorTrxId : '—'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">m_ids (active)</span><span class="lab-kv-val">[${rv ? rv.mIds.join(', ') : ''}]</span></div>
            <div class="lab-kv"><span class="lab-kv-label">min_trx_id</span><span class="lab-kv-val">${rv ? rv.minTrxId : '—'}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">max_trx_id</span><span class="lab-kv-val">${rv ? rv.maxTrxId : '—'}</span></div>
          </div>
        `
      }

      function renderMvccState() {
        const st = mvccStates[mvccStep] ?? mvccStates[0]
        if (st.anomaly) {
          anomalyBadge.textContent = st.anomaly.text
          anomalyBadge.className = `lab-tag ${st.anomaly.kind}`
        } else {
          anomalyBadge.textContent = 'CLEAN'
          anomalyBadge.className = 'lab-tag ok'
        }

        renderReadViewBox(rvBoxA, 'A', st)
        renderReadViewBox(rvBoxB, 'B', st)

        // Schedule table
        const rowsHtml = mvccStates
          .map((s, idx) => {
            const active = idx === mvccStep ? 'active-row' : ''
            const txCell = s.op
              ? `<span class="lab-tag ${s.op.tx === 'A' ? 'pri' : ''}">Tx ${s.op.tx}</span>`
              : '—'
            const opCell = s.op ? escHtml(s.op.label) : 'INIT'
            return `<tr class="${active}" data-step="${idx}" style="cursor:pointer;">
              <td>${idx}</td>
              <td>${txCell}</td>
              <td>${opCell}</td>
              <td>${escHtml(s.resultText)}</td>
            </tr>`
          })
          .join('')
        schedWrap.innerHTML = `<table class="lab-table"><thead><tr><th>#</th><th>Tx</th><th>Op</th><th>Result</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        schedWrap.querySelectorAll('tr[data-step]').forEach((tr) => {
          tr.addEventListener('click', () => {
            const idx = Number((tr as HTMLElement).dataset.step)
            mvccStep = idx
            ctx.timeline.update({ current: idx, label: mvccStates[idx]?.note ?? '' })
            renderMvccState()
          })
        })

        drawMvccCanvas(chainCanvas, chainWrap)
      }

      function recomputeMvcc(seekTo: number) {
        mvccStates = simulateMvcc(mvccOps, isolation)
        mvccStep = Math.max(0, Math.min(mvccStates.length - 1, seekTo))
        ctx.timeline.bind({
          total: mvccStates.length,
          current: mvccStep,
          label: mvccStates[mvccStep]?.note ?? '',
          onSeek: (s) => {
            mvccStep = Math.max(0, Math.min(mvccStates.length - 1, s))
            ctx.timeline.update({ current: mvccStep, label: mvccStates[mvccStep]?.note ?? '' })
            renderMvccState()
          },
          onReset: () => {
            mvccStep = 0
            ctx.timeline.update({ current: 0, label: mvccStates[0]?.note ?? '' })
            renderMvccState()
          },
        })
        renderMvccState()
      }

      recomputeMvcc(Math.min(mvccStep, mvccStates.length - 1))
    }

    function renderSub() {
      ctx.timeline.pause()
      ctx.timeline.setWhatIf(null)
      if (activeSub === 'sql') renderSqlTab()
      else renderMvccTab()
    }

    renderSub()

    return {
      destroy() {
        destroyed = true
        clearSubCleanups()
        for (const fn of cleanups) fn()
        ctx.timeline.clear()
        if (db) {
          db.close()
          db = null
        }
      },
      reset() {
        hasGpaIndex = false
        currentSql = SQL_PRESETS[0].sql
        mvccScenarioKey = 'dirty'
        mvccOps = [...MVCC_SCENARIOS.dirty.ops]
        mvccStep = 0
        if (db) {
          db.close()
          db = null
        }
        renderSub()
      },
      applyInput(input: string) {
        currentSql = input
        activeSub = 'sql'
        tabsEl.querySelectorAll('button').forEach((b) =>
          b.classList.toggle('active', b.dataset.subtab === 'sql'),
        )
        renderSub()
      },
    }
  },
}

// ── Small Pure Helpers ──────────────────────────────────────────────────────

function renderSqlTable(res: QueryExecResult): string {
  const ths = res.columns.map((c) => `<th>${escHtml(c)}</th>`).join('')
  const trs = res.values
    .slice(0, 80)
    .map(
      (row) =>
        `<tr>${row.map((v) => `<td>${escHtml(v === null ? 'NULL' : String(v))}</td>`).join('')}</tr>`,
    )
    .join('')
  return `<table class="lab-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`
}

function roundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
}

function drawPill(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  bg: string,
  fg: string,
  text: string,
) {
  c.fillStyle = bg
  roundRect(c, x, y, w, h, h / 2)
  c.fill()
  c.fillStyle = fg
  c.textAlign = 'center'
  c.font = resolveCanvasFont('mono', 9, 700)
  c.fillText(text, x + w / 2, y + h / 2 + 0.5)
}
