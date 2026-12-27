/**
 * Module 2: Data Structures & Algorithms
 * - Hash Table (Linear / Quadratic / Chaining + Live Load-Factor Rehash)
 * - Balanced Trees (AVL / Red-Black / B+ Tree step-by-step rotations & splits)
 * - Heap / Trie / Union-Find
 * - Drawable Graph Editor (BFS / DFS / Dijkstra / A* / TopoSort / Kruskal MST)
 * - DP State Transition Table (0/1 Knapsack / LCS / Edit Distance)
 * - Empirical Complexity Benchmark Curve (real timed runs plotted on Canvas)
 */

import {
  createSubTabs,
  el,
  escHtml,
  getThemePalette,
  observeHiDpiCanvas,
  resolveCanvasFont,
  setupCanvas,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'

type DsaSub = 'hash' | 'trees' | 'aux' | 'graph' | 'dp' | 'bench'

// ── 1. Hash Table Engine ────────────────────────────────────────────────────

type HashMode = 'linear' | 'quadratic' | 'chaining'

interface HashSnap {
  cap: number
  mode: HashMode
  buckets: (number | null)[]
  chains: number[][]
  highlightIdx: number
  probes: number[]
  note: string
  collisions: number
  size: number
}

class HashTableSim {
  mode: HashMode = 'linear'
  cap = 7
  threshold = 0.7
  buckets: (number | null)[] = Array(7).fill(null)
  chains: number[][] = Array.from({ length: 7 }, () => [])
  size = 0
  collisions = 0
  history: HashSnap[] = []

  constructor() {
    this.record(-1, [], 'Init capacity 7')
  }

  private snap(highlightIdx: number, probes: number[], note: string): HashSnap {
    return {
      cap: this.cap,
      mode: this.mode,
      buckets: [...this.buckets],
      chains: this.chains.map((c) => [...c]),
      highlightIdx,
      probes: [...probes],
      note,
      collisions: this.collisions,
      size: this.size,
    }
  }

  private record(highlightIdx: number, probes: number[], note: string) {
    this.history.push(this.snap(highlightIdx, probes, note))
  }

  reset(mode = this.mode, cap = 7) {
    this.mode = mode
    this.cap = cap
    this.buckets = Array(cap).fill(null)
    this.chains = Array.from({ length: cap }, () => [])
    this.size = 0
    this.collisions = 0
    this.history = []
    this.record(-1, [], `Reset (${mode}, m=${cap})`)
  }

  private nextPrime(n: number): number {
    let x = n
    const isP = (k: number) => {
      for (let d = 2; d * d <= k; d++) if (k % d === 0) return false
      return k > 1
    }
    while (!isP(x)) x++
    return x
  }

  insert(key: number) {
    const h = ((key % this.cap) + this.cap) % this.cap
    if (this.mode === 'chaining') {
      if (!this.chains[h].includes(key)) {
        if (this.chains[h].length > 0) this.collisions++
        this.chains[h].push(key)
        this.size++
        this.record(h, [h], `Insert ${key} → bucket[${h}]`)
      } else {
        this.record(h, [h], `Key ${key} exists @ ${h}`)
      }
    } else {
      const probes: number[] = []
      for (let i = 0; i < this.cap; i++) {
        const idx =
          this.mode === 'linear'
            ? (h + i) % this.cap
            : (h + i * i) % this.cap
        probes.push(idx)
        if (this.buckets[idx] === key) {
          this.record(idx, probes, `Key ${key} already @ ${idx}`)
          return
        }
        if (this.buckets[idx] === null) {
          this.buckets[idx] = key
          this.size++
          if (i > 0) this.collisions += i
          this.record(idx, probes, `Insert ${key} → slot[${idx}] (${i} probes)`)
          break
        }
      }
    }

    if (this.size / this.cap > this.threshold) {
      this.rehash()
    }
  }

  delete(key: number) {
    if (this.mode === 'chaining') {
      const h = ((key % this.cap) + this.cap) % this.cap
      const before = this.chains[h].length
      this.chains[h] = this.chains[h].filter((k) => k !== key)
      if (this.chains[h].length < before) {
        this.size--
        this.record(h, [h], `Delete ${key} from bucket[${h}]`)
      } else {
        this.record(h, [h], `${key} not found`)
      }
      return
    }
    const h = ((key % this.cap) + this.cap) % this.cap
    const probes: number[] = []
    for (let i = 0; i < this.cap; i++) {
      const idx = this.mode === 'linear' ? (h + i) % this.cap : (h + i * i) % this.cap
      probes.push(idx)
      if (this.buckets[idx] === key) {
        this.buckets[idx] = null
        this.size--
        this.record(idx, probes, `Delete ${key} @ slot[${idx}]`)
        return
      }
    }
    this.record(-1, probes, `${key} not found`)
  }

  private rehash() {
    const keys =
      this.mode === 'chaining'
        ? this.chains.flat()
        : (this.buckets.filter((v) => v !== null) as number[])
    const oldCap = this.cap
    this.cap = this.nextPrime(this.cap * 2 + 1)
    this.buckets = Array(this.cap).fill(null)
    this.chains = Array.from({ length: this.cap }, () => [])
    this.size = 0
    this.record(-1, [], `Rehash α>${this.threshold}: m ${oldCap} → ${this.cap}`)
    for (const k of keys) {
      const h = ((k % this.cap) + this.cap) % this.cap
      if (this.mode === 'chaining') {
        this.chains[h].push(k)
        this.size++
      } else {
        for (let i = 0; i < this.cap; i++) {
          const idx = this.mode === 'linear' ? (h + i) % this.cap : (h + i * i) % this.cap
          if (this.buckets[idx] === null) {
            this.buckets[idx] = k
            this.size++
            break
          }
        }
      }
    }
    this.record(-1, [], `Rehash done (m=${this.cap}, n=${this.size})`)
  }
}

// ── 2. Balanced Trees (AVL, Red-Black, B+ Tree) ─────────────────────────────

type TreeKind = 'avl' | 'rb' | 'bplus'

interface BinNode {
  val: number
  h: number
  color: 'R' | 'B'
  left: BinNode | null
  right: BinNode | null
}

function cloneBin(n: BinNode | null): BinNode | null {
  if (!n) return null
  return { val: n.val, h: n.h, color: n.color, left: cloneBin(n.left), right: cloneBin(n.right) }
}

function heightOf(n: BinNode | null): number {
  return n ? n.h : 0
}
function updH(n: BinNode): BinNode {
  n.h = 1 + Math.max(heightOf(n.left), heightOf(n.right))
  return n
}

function rotR(y: BinNode): BinNode {
  const x = y.left!
  const t2 = x.right
  x.right = y
  y.left = t2
  updH(y)
  updH(x)
  return x
}

function rotL(x: BinNode): BinNode {
  const y = x.right!
  const t2 = y.left
  y.left = x
  x.right = t2
  updH(x)
  updH(y)
  return y
}

function avlInsertSteps(
  root: BinNode | null,
  val: number,
  steps: { root: BinNode | null; highlight: number; note: string }[],
): BinNode {
  const ins = (node: BinNode | null): BinNode => {
    if (!node) return { val, h: 1, color: 'B', left: null, right: null }
    if (val < node.val) node.left = ins(node.left)
    else if (val > node.val) node.right = ins(node.right)
    else return node
    updH(node)
    const bf = heightOf(node.left) - heightOf(node.right)
    if (bf > 1 && val < node.left!.val) {
      steps.push({ root: cloneBin(root), highlight: node.val, note: `AVL LL Rotate Right @ ${node.val}` })
      return rotR(node)
    }
    if (bf < -1 && val > node.right!.val) {
      steps.push({ root: cloneBin(root), highlight: node.val, note: `AVL RR Rotate Left @ ${node.val}` })
      return rotL(node)
    }
    if (bf > 1 && val > node.left!.val) {
      steps.push({ root: cloneBin(root), highlight: node.val, note: `AVL LR Double Rotate @ ${node.val}` })
      node.left = rotL(node.left!)
      return rotR(node)
    }
    if (bf < -1 && val < node.right!.val) {
      steps.push({ root: cloneBin(root), highlight: node.val, note: `AVL RL Double Rotate @ ${node.val}` })
      node.right = rotR(node.right!)
      return rotL(node)
    }
    return node
  }
  const next = ins(root)
  steps.push({ root: cloneBin(next), highlight: val, note: `AVL Inserted ${val}` })
  return next
}

function avlDelete(node: BinNode | null, val: number): BinNode | null {
  if (!node) return null
  if (val < node.val) node.left = avlDelete(node.left, val)
  else if (val > node.val) node.right = avlDelete(node.right, val)
  else {
    if (!node.left || !node.right) return node.left ?? node.right
    let succ = node.right
    while (succ.left) succ = succ.left
    node.val = succ.val
    node.right = avlDelete(node.right, succ.val)
  }
  updH(node)
  const bf = heightOf(node.left) - heightOf(node.right)
  if (bf > 1 && heightOf(node.left!.left) >= heightOf(node.left!.right)) return rotR(node)
  if (bf > 1) {
    node.left = rotL(node.left!)
    return rotR(node)
  }
  if (bf < -1 && heightOf(node.right!.right) >= heightOf(node.right!.left)) return rotL(node)
  if (bf < -1) {
    node.right = rotR(node.right!)
    return rotL(node)
  }
  return node
}

// Left-leaning Red-Black Tree (exact 2-3 isomorphism, clean rotations & color flips)
function isRed(n: BinNode | null): boolean {
  return Boolean(n && n.color === 'R')
}

function rbInsertSteps(
  root: BinNode | null,
  val: number,
  steps: { root: BinNode | null; highlight: number; note: string }[],
): BinNode {
  const rbRotL = (h: BinNode): BinNode => {
    const x = h.right!
    h.right = x.left
    x.left = h
    x.color = h.color
    h.color = 'R'
    return x
  }
  const rbRotR = (h: BinNode): BinNode => {
    const x = h.left!
    h.left = x.right
    x.right = h
    x.color = h.color
    h.color = 'R'
    return x
  }
  const flipColors = (h: BinNode) => {
    h.color = h.color === 'R' ? 'B' : 'R'
    if (h.left) h.left.color = h.left.color === 'R' ? 'B' : 'R'
    if (h.right) h.right.color = h.right.color === 'R' ? 'B' : 'R'
  }
  const ins = (h: BinNode | null): BinNode => {
    if (!h) return { val, h: 1, color: 'R', left: null, right: null }
    if (val < h.val) h.left = ins(h.left)
    else if (val > h.val) h.right = ins(h.right)
    if (isRed(h.right) && !isRed(h.left)) {
      steps.push({ root: cloneBin(root), highlight: h.val, note: `RB Rotate Left @ ${h.val}` })
      h = rbRotL(h)
    }
    if (isRed(h.left) && isRed(h.left!.left)) {
      steps.push({ root: cloneBin(root), highlight: h.val, note: `RB Rotate Right @ ${h.val}` })
      h = rbRotR(h)
    }
    if (isRed(h.left) && isRed(h.right)) {
      steps.push({ root: cloneBin(root), highlight: h.val, note: `RB Color Flip @ ${h.val}` })
      flipColors(h)
    }
    return h
  }
  const next = ins(root)
  next.color = 'B'
  steps.push({ root: cloneBin(next), highlight: val, note: `RB Inserted ${val}` })
  return next
}

// B+ Tree (Order 4 -> max 3 keys per node, split at 4)
interface BPlusNode {
  leaf: boolean
  keys: number[]
  children: BPlusNode[]
}

function cloneBPlus(n: BPlusNode): BPlusNode {
  return { leaf: n.leaf, keys: [...n.keys], children: n.children.map(cloneBPlus) }
}

function bplusInsert(
  root: BPlusNode,
  val: number,
  steps: { root: BPlusNode; highlight: number; note: string }[],
): BPlusNode {
  const MAX_KEYS = 3
  const ins = (node: BPlusNode): { promoted?: number; right?: BPlusNode } => {
    if (node.leaf) {
      if (!node.keys.includes(val)) {
        node.keys.push(val)
        node.keys.sort((a, b) => a - b)
      }
      if (node.keys.length <= MAX_KEYS) return {}
      const mid = Math.ceil(node.keys.length / 2)
      const right: BPlusNode = { leaf: true, keys: node.keys.splice(mid), children: [] }
      steps.push({ root: cloneBPlus(root), highlight: right.keys[0], note: `B+ Leaf Split → promote ${right.keys[0]}` })
      return { promoted: right.keys[0], right }
    }
    let idx = 0
    while (idx < node.keys.length && val >= node.keys[idx]) idx++
    const res = ins(node.children[idx])
    if (res.promoted !== undefined && res.right) {
      node.keys.splice(idx, 0, res.promoted)
      node.children.splice(idx + 1, 0, res.right)
      if (node.keys.length > MAX_KEYS) {
        const mid = Math.floor(node.keys.length / 2)
        const promoted = node.keys[mid]
        const rightKeys = node.keys.splice(mid + 1)
        node.keys.pop() // remove promoted
        const rightChildren = node.children.splice(mid + 1)
        const right: BPlusNode = { leaf: false, keys: rightKeys, children: rightChildren }
        steps.push({ root: cloneBPlus(root), highlight: promoted, note: `B+ Internal Split → promote ${promoted}` })
        return { promoted, right }
      }
    }
    return {}
  }

  const res = ins(root)
  let nextRoot = root
  if (res.promoted !== undefined && res.right) {
    nextRoot = { leaf: false, keys: [res.promoted], children: [root, res.right] }
    steps.push({ root: cloneBPlus(nextRoot), highlight: res.promoted, note: `B+ New Root [${res.promoted}]` })
  } else {
    steps.push({ root: cloneBPlus(nextRoot), highlight: val, note: `B+ Inserted ${val}` })
  }
  return nextRoot
}

// ── 4. Graph Engine ─────────────────────────────────────────────────────────

interface GNode {
  id: number
  label: string
  x: number
  y: number
}

interface GEdge {
  u: number
  v: number
  w: number
}

type GraphAlgo = 'bfs' | 'dfs' | 'dijkstra' | 'astar' | 'topo' | 'kruskal'

interface GraphStep {
  active: number
  visited: Set<number>
  frontier: number[]
  treeEdges: string[]
  pathEdges: string[]
  dist: Map<number, number>
  note: string
}

function edgeKey(u: number, v: number, directed: boolean): string {
  return directed ? `${u}->${v}` : u < v ? `${u}-${v}` : `${v}-${u}`
}

function runGraphAlgo(
  nodes: GNode[],
  edges: GEdge[],
  directed: boolean,
  algo: GraphAlgo,
  startId: number,
  goalId: number,
): GraphStep[] {
  const steps: GraphStep[] = []
  const adj = new Map<number, { to: number; w: number }[]>()
  for (const n of nodes) adj.set(n.id, [])
  for (const e of edges) {
    adj.get(e.u)?.push({ to: e.v, w: e.w })
    if (!directed) adj.get(e.v)?.push({ to: e.u, w: e.w })
  }
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const lbl = (id: number) => byId.get(id)?.label ?? String(id)

  const push = (
    active: number,
    visited: Set<number>,
    frontier: number[],
    treeEdges: string[],
    pathEdges: string[],
    dist: Map<number, number>,
    note: string,
  ) => {
    steps.push({
      active,
      visited: new Set(visited),
      frontier: [...frontier],
      treeEdges: [...treeEdges],
      pathEdges: [...pathEdges],
      dist: new Map(dist),
      note,
    })
  }

  if (algo === 'bfs' || algo === 'dfs') {
    const visited = new Set<number>()
    const bag: number[] = [startId]
    const treeEdges: string[] = []
    const dist = new Map<number, number>([[startId, 0]])
    visited.add(startId)
    push(startId, visited, bag, treeEdges, [], dist, `${algo.toUpperCase()} start @ ${lbl(startId)}`)

    while (bag.length > 0) {
      const u = algo === 'bfs' ? bag.shift()! : bag.pop()!
      push(u, visited, bag, treeEdges, [], dist, `Visit ${lbl(u)}`)
      for (const { to } of adj.get(u) ?? []) {
        if (!visited.has(to)) {
          visited.add(to)
          dist.set(to, (dist.get(u) ?? 0) + 1)
          treeEdges.push(edgeKey(u, to, directed))
          bag.push(to)
          push(to, visited, bag, treeEdges, [], dist, `Discover ${lbl(to)} from ${lbl(u)}`)
        }
      }
    }
    return steps
  }

  if (algo === 'dijkstra' || algo === 'astar') {
    const dist = new Map<number, number>()
    const prev = new Map<number, number>()
    const visited = new Set<number>()
    const treeEdges: string[] = []
    for (const n of nodes) dist.set(n.id, Infinity)
    dist.set(startId, 0)

    const goal = byId.get(goalId)
    const heur = (id: number) => {
      if (algo !== 'astar' || !goal) return 0
      const a = byId.get(id)
      if (!a) return 0
      return Math.hypot(a.x - goal.x, a.y - goal.y) / 60
    }

    const open = new Set<number>([startId])
    push(startId, visited, Array.from(open), treeEdges, [], dist, `${algo.toUpperCase()} ${lbl(startId)} → ${lbl(goalId)}`)

    while (open.size > 0) {
      let best = -1
      let bestF = Infinity
      for (const id of open) {
        const f = (dist.get(id) ?? Infinity) + heur(id)
        if (f < bestF) {
          bestF = f
          best = id
        }
      }
      if (best === -1) break
      open.delete(best)
      visited.add(best)
      if (prev.has(best)) treeEdges.push(edgeKey(prev.get(best)!, best, directed))
      push(best, visited, Array.from(open), treeEdges, [], dist, `Settle ${lbl(best)} (d=${dist.get(best)})`)
      if (algo === 'astar' && best === goalId) break

      for (const { to, w } of adj.get(best) ?? []) {
        if (visited.has(to)) continue
        const nd = (dist.get(best) ?? Infinity) + w
        if (nd < (dist.get(to) ?? Infinity)) {
          dist.set(to, nd)
          prev.set(to, best)
          open.add(to)
          push(to, visited, Array.from(open), treeEdges, [], dist, `Relax ${lbl(best)}→${lbl(to)} = ${nd}`)
        }
      }
    }

    // Reconstruct shortest path
    const pathEdges: string[] = []
    let cur = goalId
    while (prev.has(cur)) {
      const p = prev.get(cur)!
      pathEdges.push(edgeKey(p, cur, directed))
      cur = p
    }
    const dGoal = dist.get(goalId)
    push(
      goalId,
      visited,
      [],
      treeEdges,
      pathEdges,
      dist,
      dGoal !== undefined && Number.isFinite(dGoal)
        ? `Shortest ${lbl(startId)}→${lbl(goalId)} = ${dGoal}`
        : `No path to ${lbl(goalId)}`,
    )
    return steps
  }

  if (algo === 'topo') {
    const indeg = new Map<number, number>()
    for (const n of nodes) indeg.set(n.id, 0)
    for (const e of edges) indeg.set(e.v, (indeg.get(e.v) ?? 0) + 1)
    const q = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id)
    const visited = new Set<number>()
    const order: string[] = []
    const treeEdges: string[] = []
    push(-1, visited, q, treeEdges, [], indeg, `Kahn TopoSort: ${q.length} sources`)
    while (q.length > 0) {
      const u = q.shift()!
      visited.add(u)
      order.push(lbl(u))
      push(u, visited, q, treeEdges, [], indeg, `Emit ${lbl(u)} → [${order.join(', ')}]`)
      for (const e of edges.filter((x) => x.u === u)) {
        const next = (indeg.get(e.v) ?? 1) - 1
        indeg.set(e.v, next)
        treeEdges.push(edgeKey(u, e.v, true))
        if (next === 0) q.push(e.v)
      }
    }
    if (order.length < nodes.length) {
      push(-1, visited, [], treeEdges, [], indeg, `Cycle detected! (${order.length}/${nodes.length})`)
    }
    return steps
  }

  // Kruskal MST
  const parent = new Map<number, number>()
  for (const n of nodes) parent.set(n.id, n.id)
  const find = (x: number): number => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    return r
  }
  const sorted = [...edges].sort((a, b) => a.w - b.w)
  const visited = new Set<number>()
  const pathEdges: string[] = []
  let totalW = 0
  push(-1, visited, [], [], pathEdges, new Map(), `Kruskal: ${sorted.length} edges sorted`)
  for (const e of sorted) {
    const ru = find(e.u)
    const rv = find(e.v)
    if (ru !== rv) {
      parent.set(ru, rv)
      visited.add(e.u)
      visited.add(e.v)
      pathEdges.push(edgeKey(e.u, e.v, false))
      totalW += e.w
      push(e.v, visited, [e.u, e.v], [], pathEdges, new Map(), `Add ${lbl(e.u)}-${lbl(e.v)} (w=${e.w}) · Σ=${totalW}`)
    } else {
      push(e.v, visited, [e.u, e.v], [], pathEdges, new Map(), `Skip ${lbl(e.u)}-${lbl(e.v)} (cycle)`)
    }
  }
  return steps
}

// ── 5. DP State Transition Engine ───────────────────────────────────────────

type DpKind = 'knapsack' | 'lcs' | 'edit'

interface DpStep {
  table: (number | null)[][]
  cur: [number, number]
  deps: [number, number][]
  backtrack: [number, number][]
  note: string
}

function buildDpSteps(kind: DpKind, aStr: string, bStr: string): {
  rowLabels: string[]
  colLabels: string[]
  steps: DpStep[]
  answer: string
} {
  const clone = (t: (number | null)[][]) => t.map((r) => [...r])
  const steps: DpStep[] = []

  if (kind === 'knapsack') {
    const items = [
      { name: 'A(w2,v3)', w: 2, v: 3 },
      { name: 'B(w3,v4)', w: 3, v: 4 },
      { name: 'C(w4,v5)', w: 4, v: 5 },
      { name: 'D(w5,v8)', w: 5, v: 8 },
    ]
    const W = 8
    const rows = items.length + 1
    const cols = W + 1
    const dp: (number | null)[][] = Array.from({ length: rows }, (_, i) =>
      Array.from({ length: cols }, (_, j) => (i === 0 || j === 0 ? 0 : null)),
    )
    steps.push({ table: clone(dp), cur: [0, 0], deps: [], backtrack: [], note: 'Base: dp[0][*] = 0, dp[*][0] = 0' })

    for (let i = 1; i <= items.length; i++) {
      const it = items[i - 1]
      for (let w = 1; w <= W; w++) {
        const skip = dp[i - 1][w]!
        const deps: [number, number][] = [[i - 1, w]]
        let best = skip
        let note = `Skip ${it.name}: ${skip}`
        if (w >= it.w) {
          const take = dp[i - 1][w - it.w]! + it.v
          deps.push([i - 1, w - it.w])
          if (take > skip) {
            best = take
            note = `Take ${it.name}: dp[${i - 1}][${w - it.w}]+${it.v} = ${take}`
          }
        }
        dp[i][w] = best
        steps.push({ table: clone(dp), cur: [i, w], deps, backtrack: [], note })
      }
    }
    const bt: [number, number][] = []
    let i = items.length
    let w = W
    while (i > 0 && w >= 0) {
      bt.push([i, w])
      if (dp[i][w] !== dp[i - 1][w]) w -= items[i - 1].w
      i--
    }
    bt.push([0, w])
    steps.push({ table: clone(dp), cur: [items.length, W], deps: [], backtrack: bt, note: `Optimal Value = ${dp[items.length][W]}` })
    return {
      rowLabels: ['∅', ...items.map((x) => x.name)],
      colLabels: Array.from({ length: cols }, (_, c) => `W=${c}`),
      steps,
      answer: String(dp[items.length][W]),
    }
  }

  const a = aStr.slice(0, 9) || 'ABCBDAB'
  const b = bStr.slice(0, 9) || 'BDCABA'
  const rows = a.length + 1
  const cols = b.length + 1
  const dp: (number | null)[][] = Array.from({ length: rows }, () => Array(cols).fill(null))

  if (kind === 'lcs') {
    for (let i = 0; i < rows; i++) dp[i][0] = 0
    for (let j = 0; j < cols; j++) dp[0][j] = 0
    steps.push({ table: clone(dp), cur: [0, 0], deps: [], backtrack: [], note: 'Init 0 border' })
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        if (a[i - 1] === b[j - 1]) {
          dp[i][j] = dp[i - 1][j - 1]! + 1
          steps.push({
            table: clone(dp),
            cur: [i, j],
            deps: [[i - 1, j - 1]],
            backtrack: [],
            note: `'${a[i - 1]}'=='${b[j - 1]}' → diag+1 = ${dp[i][j]}`,
          })
        } else {
          dp[i][j] = Math.max(dp[i - 1][j]!, dp[i][j - 1]!)
          steps.push({
            table: clone(dp),
            cur: [i, j],
            deps: [[i - 1, j], [i, j - 1]],
            backtrack: [],
            note: `max(up=${dp[i - 1][j]}, left=${dp[i][j - 1]}) = ${dp[i][j]}`,
          })
        }
      }
    }
    const bt: [number, number][] = []
    let i = a.length
    let j = b.length
    let seq = ''
    while (i > 0 && j > 0) {
      bt.push([i, j])
      if (a[i - 1] === b[j - 1]) {
        seq = a[i - 1] + seq
        i--
        j--
      } else if (dp[i - 1][j]! >= dp[i][j - 1]!) i--
      else j--
    }
    steps.push({ table: clone(dp), cur: [a.length, b.length], deps: [], backtrack: bt, note: `LCS = "${seq}" (len ${dp[a.length][b.length]})` })
    return {
      rowLabels: ['∅', ...Array.from(a)],
      colLabels: ['∅', ...Array.from(b)],
      steps,
      answer: `${seq} (${dp[a.length][b.length]})`,
    }
  }

  // Edit Distance
  for (let i = 0; i < rows; i++) dp[i][0] = i
  for (let j = 0; j < cols; j++) dp[0][j] = j
  steps.push({ table: clone(dp), cur: [0, 0], deps: [], backtrack: [], note: 'Base: delete/insert cost' })
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const sub = dp[i - 1][j - 1]! + cost
      const del = dp[i - 1][j]! + 1
      const ins = dp[i][j - 1]! + 1
      dp[i][j] = Math.min(sub, del, ins)
      steps.push({
        table: clone(dp),
        cur: [i, j],
        deps: [[i - 1, j - 1], [i - 1, j], [i, j - 1]],
        backtrack: [],
        note: cost === 0 ? `Match '${a[i - 1]}' → ${dp[i][j]}` : `min(sub=${sub}, del=${del}, ins=${ins}) = ${dp[i][j]}`,
      })
    }
  }
  const bt: [number, number][] = []
  let i = a.length
  let j = b.length
  while (i > 0 || j > 0) {
    bt.push([i, j])
    if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      i--
      j--
    } else if (i > 0 && dp[i][j] === dp[i - 1][j]! + 1) i--
    else j--
  }
  bt.push([0, 0])
  steps.push({ table: clone(dp), cur: [a.length, b.length], deps: [], backtrack: bt, note: `Edit Distance = ${dp[a.length][b.length]}` })
  return {
    rowLabels: ['∅', ...Array.from(a)],
    colLabels: ['∅', ...Array.from(b)],
    steps,
    answer: String(dp[a.length][b.length]),
  }
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const dsaModule: LabModuleDefinition = {
  id: 'dsa',
  titleEn: 'Algorithms',
  titleZh: '数据结构',
  aliases: ['dsa', 'hash', 'avl', 'rb', 'btree', 'bplus', 'heap', 'trie', 'dsu', 'graph', 'dijkstra', 'astar', 'dp', 'bench'],
  iconSvg:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M10.8 7.2 7.2 15.8m6-8.6 3.6 8.6"/></svg>',
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: DsaSub = 'graph'
    if (ctx.initialSub === 'hash' || ctx.initialSub === 'trees' || ctx.initialSub === 'aux' || ctx.initialSub === 'graph' || ctx.initialSub === 'dp' || ctx.initialSub === 'bench') {
      activeSub = ctx.initialSub
    }

    const bodyEl = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    let subCleanups: (() => void)[] = []
    const clearSubCleanups = () => {
      for (const fn of subCleanups) fn()
      subCleanups = []
    }

    // Persistent Sub-states
    const hashSim = new HashTableSim()
    ;[12, 19, 26, 5, 33].forEach((k) => hashSim.insert(k))
    let hashStep = hashSim.history.length - 1

    let treeKind: TreeKind = 'avl'
    let treeKeys: number[] = [30, 20, 40, 10, 25, 35, 50, 5]
    let treeStepIdx = 0

    let auxKind: 'heap' | 'trie' | 'dsu' = 'heap'
    let heapArr: number[] = [4, 9, 7, 15, 22, 11, 18]
    let trieWords: string[] = ['trie', 'tree', 'try', 'trace', 'track', 'algo', 'align']
    let trieQuery = 'tr'
    let dsuParent = [0, 1, 2, 3, 4, 5, 6, 7]
    let dsuRank = [0, 0, 0, 0, 0, 0, 0, 0]
    let dsuCompress = true

    // Graph Editor state
    let gDirected = false
    let gAlgo: GraphAlgo = 'dijkstra'
    let gMode: 'add' | 'edge' = 'add'
    let gEdgeWeight = 4
    let gEdgeFrom: number | null = null
    let gStart = 0
    let gGoal = 5
    let gNodes: GNode[] = [
      { id: 0, label: 'A', x: 90, y: 150 },
      { id: 1, label: 'B', x: 220, y: 65 },
      { id: 2, label: 'C', x: 220, y: 235 },
      { id: 3, label: 'D', x: 375, y: 75 },
      { id: 4, label: 'E', x: 375, y: 225 },
      { id: 5, label: 'F', x: 520, y: 150 },
    ]
    let gEdges: GEdge[] = [
      { u: 0, v: 1, w: 4 },
      { u: 0, v: 2, w: 2 },
      { u: 1, v: 2, w: 1 },
      { u: 1, v: 3, w: 5 },
      { u: 2, v: 4, w: 7 },
      { u: 2, v: 3, w: 3 },
      { u: 3, v: 5, w: 2 },
      { u: 4, v: 5, w: 3 },
      { u: 3, v: 4, w: 1 },
    ]
    let gSteps: GraphStep[] = []
    let gStepIdx = 0

    // DP state
    let dpKind: DpKind = 'lcs'
    let dpA = 'ABCBDAB'
    let dpB = 'BDCABA'
    let dpStepIdx = 0

    // Bench state
    interface BenchSeries {
      name: string
      complexity: string
      color: string
      enabled: boolean
      points: { n: number; ms: number }[]
    }
    const benchSeries: BenchSeries[] = [
      { name: 'Hash Lookup', complexity: 'O(1)', color: '#146c2e', enabled: true, points: [] },
      { name: 'Binary Search', complexity: 'O(log N)', color: '#0b57d0', enabled: true, points: [] },
      { name: 'Linear Scan', complexity: 'O(N)', color: '#65558f', enabled: true, points: [] },
      { name: 'Merge Sort', complexity: 'O(N log N)', color: '#9a5b00', enabled: true, points: [] },
      { name: 'Insertion Sort', complexity: 'O(N²)', color: '#b3261e', enabled: true, points: [] },
    ]
    let benchLogY = false

    const render = () => {
      clearSubCleanups()
      ctx.timeline.clear()
      bodyEl.innerHTML = ''
      if (activeSub === 'hash') renderHash()
      else if (activeSub === 'trees') renderTrees()
      else if (activeSub === 'aux') renderAux()
      else if (activeSub === 'graph') renderGraph()
      else if (activeSub === 'dp') renderDp()
      else renderBench()
    }

    // ── 1. Hash Table UI ──────────────────────────────────────────────────
    const renderHash = () => {
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const modeSel = el('select', { class: 'mdr-select lab-select-sm' }) as HTMLSelectElement
      for (const [m, lbl] of [['linear', 'Linear Probing'], ['quadratic', 'Quadratic Probing'], ['chaining', 'Chaining']] as const) {
        const o = el('option', { value: m, text: lbl })
        if (m === hashSim.mode) o.selected = true
        modeSel.appendChild(o)
      }

      const keyInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', value: String(Math.floor(Math.random() * 90 + 10)), style: 'width:90px;' }) as HTMLInputElement
      const insBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Insert' })
      const delBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Delete' })
      const burstBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: '+5 Random' })
      const clearBtn = el('button', { class: 'mdr-btn mdr-btn-text mdr-btn-sm', text: 'Clear' })
      bar.append(modeSel, keyInp, insBtn, delBtn, burstBtn, clearBtn)

      // What-if Rehash threshold
      const whatIf = el('div', { class: 'lab-toolbar' })
      const thrSel = el('select', { class: 'mdr-select lab-select-sm' }) as HTMLSelectElement
      for (const thr of [0.5, 0.7, 0.85]) {
        const o = el('option', { value: String(thr), text: `Rehash α > ${thr}` })
        if (thr === hashSim.threshold) o.selected = true
        thrSel.appendChild(o)
      }
      thrSel.addEventListener('change', () => {
        hashSim.threshold = Number(thrSel.value)
      })
      whatIf.append(thrSel)
      ctx.timeline.setWhatIf(whatIf)

      const viewEl = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' })
      const drawSnap = (idx: number) => {
        hashStep = Math.max(0, Math.min(idx, hashSim.history.length - 1))
        const snap = hashSim.history[hashStep]
        ctx.timeline.update({ total: hashSim.history.length, current: hashStep, label: snap.note })
        viewEl.innerHTML = ''
        const alpha = (snap.size / snap.cap).toFixed(2)
        viewEl.appendChild(
          el('div', { class: 'lab-kv-grid' }, [
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Capacity (m)' }), el('span', { class: 'lab-kv-val', text: String(snap.cap) })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Size (n)' }), el('span', { class: 'lab-kv-val', text: String(snap.size) })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Load Factor α' }), el('span', { class: 'lab-kv-val', text: alpha })]),
            el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Collisions' }), el('span', { class: 'lab-kv-val', text: String(snap.collisions) })]),
          ]),
        )

        const grid = el('div', {
          style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(82px,1fr));gap:6px;',
        })
        for (let i = 0; i < snap.cap; i++) {
          const isHi = snap.highlightIdx === i
          const isProbe = snap.probes.includes(i)
          const cell = el('div', {
            style: `padding:8px;border-radius:10px;border:1.5px solid ${
              isHi
                ? 'var(--md-sys-color-primary)'
                : isProbe
                  ? 'var(--md-sys-color-warning)'
                  : 'var(--md-sys-color-outline-variant)'
            };background:${isHi ? 'var(--md-sys-color-primary-container)' : 'var(--md-sys-color-surface-container-lowest)'};text-align:center;`,
          })
          if (snap.mode === 'chaining') {
            const items = snap.chains[i]
            cell.innerHTML = `<div class="lab-kv-label mdr-mono">[${i}]</div><div class="mdr-mono" style="font-size:12px;font-weight:600;margin-top:3px;">${items.length ? items.join(' → ') : '∅'}</div>`
          } else {
            const val = snap.buckets[i]
            cell.innerHTML = `<div class="lab-kv-label mdr-mono">[${i}]</div><div class="mdr-mono" style="font-size:14px;font-weight:700;margin-top:2px;">${val === null ? '—' : val}</div>`
          }
          grid.appendChild(cell)
        }
        viewEl.appendChild(grid)
      }

      const refreshHash = () => {
        ctx.timeline.bind({
          total: hashSim.history.length,
          current: hashStep,
          onSeek: drawSnap,
          onReset: () => {
            hashSim.reset(hashSim.mode, 7)
            hashStep = 0
            refreshHash()
          },
        })
        drawSnap(hashStep)
      }

      modeSel.addEventListener('change', () => {
        const existing = hashSim.mode === 'chaining' ? hashSim.chains.flat() : (hashSim.buckets.filter((x) => x !== null) as number[])
        hashSim.reset(modeSel.value as HashMode, 7)
        existing.forEach((k) => hashSim.insert(k))
        hashStep = hashSim.history.length - 1
        refreshHash()
      })
      const insertKey = () => {
        const k = Number(keyInp.value)
        if (Number.isFinite(k)) {
          hashSim.insert(k | 0)
          hashStep = hashSim.history.length - 1
          if (document.activeElement !== keyInp) {
            keyInp.value = String(Math.floor(Math.random() * 90 + 10))
          }
          refreshHash()
        }
      }
      insBtn.addEventListener('click', insertKey)
      keyInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) insertKey()
      })
      delBtn.addEventListener('click', () => {
        const k = Number(keyInp.value)
        if (Number.isFinite(k)) {
          hashSim.delete(k | 0)
          hashStep = hashSim.history.length - 1
          refreshHash()
        }
      })
      burstBtn.addEventListener('click', () => {
        for (let i = 0; i < 5; i++) hashSim.insert(Math.floor(Math.random() * 99 + 1))
        hashStep = hashSim.history.length - 1
        refreshHash()
      })
      clearBtn.addEventListener('click', () => {
        hashSim.reset(hashSim.mode, 7)
        hashStep = 0
        refreshHash()
      })

      box.append(bar, viewEl)
      bodyEl.innerHTML = ''
      bodyEl.appendChild(box)
      refreshHash()
    }

    // ── 2. Balanced Trees UI (AVL / RB / B+) ──────────────────────────────
    const renderTrees = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })

      for (const [k, lbl] of [['avl', 'AVL Tree'], ['rb', 'Red-Black'], ['bplus', 'B+ Tree']] as const) {
        const chip = el('button', { class: `mdr-chip${treeKind === k ? ' selected' : ''}`, text: lbl })
        chip.addEventListener('click', () => {
          treeKind = k
          renderTrees()
        })
        bar.appendChild(chip)
      }

      const inp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', value: String(Math.floor(Math.random() * 80 + 5)), style: 'width:84px;' })
      const insBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Insert' })
      insBtn.addEventListener('click', () => {
        const v = Number(inp.value) | 0
        if (!treeKeys.includes(v)) treeKeys.push(v)
        renderTrees()
      })
      const delBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Delete' })
      delBtn.addEventListener('click', () => {
        const v = Number(inp.value) | 0
        treeKeys = treeKeys.filter((k) => k !== v)
        renderTrees()
      })
      const seqBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: '1..10 (Rotations)' })
      seqBtn.addEventListener('click', () => {
        treeKeys = [10, 20, 30, 40, 50, 25, 15, 5, 35, 45]
        renderTrees()
      })
      const clrBtn = el('button', { class: 'mdr-btn mdr-btn-text mdr-btn-sm', text: 'Clear' })
      clrBtn.addEventListener('click', () => {
        treeKeys = []
        renderTrees()
      })
      bar.append(inp, insBtn, delBtn, seqBtn, clrBtn)

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:340px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)
      box.append(bar, canvasWrap)
      bodyEl.appendChild(box)

      // Build trace steps
      const binSteps: { root: BinNode | null; highlight: number; note: string }[] = []
      const bpSteps: { root: BPlusNode; highlight: number; note: string }[] = []

      if (treeKind === 'avl') {
        let root: BinNode | null = null
        binSteps.push({ root: null, highlight: -1, note: 'Empty AVL' })
        for (const k of treeKeys) root = avlInsertSteps(root, k, binSteps)
      } else if (treeKind === 'rb') {
        let root: BinNode | null = null
        binSteps.push({ root: null, highlight: -1, note: 'Empty Red-Black' })
        for (const k of treeKeys) root = rbInsertSteps(root, k, binSteps)
      } else {
        let root: BPlusNode = { leaf: true, keys: [], children: [] }
        bpSteps.push({ root: cloneBPlus(root), highlight: -1, note: 'Empty B+ Tree (order 4)' })
        for (const k of treeKeys) root = bplusInsert(root, k, bpSteps)
      }

      const total = treeKind === 'bplus' ? bpSteps.length : binSteps.length
      treeStepIdx = total - 1

      const draw = (idx: number) => {
        treeStepIdx = Math.max(0, Math.min(idx, total - 1))
        const w = canvasWrap.clientWidth || 720
        const h = 340
        const c = setupCanvas(canvas, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        if (treeKind === 'bplus') {
          const st = bpSteps[treeStepIdx]
          ctx.timeline.update({ total, current: treeStepIdx, label: st.note })
          const leafBoxes: { x: number; y: number; w: number }[] = []
          const drawBp = (node: BPlusNode, xMin: number, xMax: number, depth: number) => {
            const cx = (xMin + xMax) / 2
            const cy = 42 + depth * 82
            const bw = Math.max(54, node.keys.length * 32 + 16)
            const bh = 30

            if (!node.leaf && node.children.length > 0) {
              const span = (xMax - xMin) / node.children.length
              node.children.forEach((ch, i) => {
                const chX = xMin + span * (i + 0.5)
                const chY = 42 + (depth + 1) * 82
                c.strokeStyle = pal.outlineVariant
                c.lineWidth = 1.6
                c.beginPath()
                c.moveTo(cx, cy + bh / 2)
                c.lineTo(chX, chY - bh / 2)
                c.stroke()
                drawBp(ch, xMin + span * i, xMin + span * (i + 1), depth + 1)
              })
            } else {
              leafBoxes.push({ x: cx, y: cy, w: bw })
            }

            const hasHi = node.keys.includes(st.highlight)
            c.fillStyle = hasHi ? pal.primaryContainer : node.leaf ? pal.secondaryContainer : pal.surfaceHigh
            c.strokeStyle = hasHi ? pal.primary : pal.outline
            c.lineWidth = hasHi ? 2 : 1.3
            c.beginPath()
            c.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 8)
            c.fill()
            c.stroke()

            c.fillStyle = hasHi ? pal.onPrimaryContainer : pal.onSurface
            c.font = resolveCanvasFont('mono', 12, 600)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(node.keys.join(' | ') || '∅', cx, cy)
          }
          drawBp(st.root, 20, w - 20, 0)
          // Leaf next-pointer arrows
          c.strokeStyle = pal.tertiary
          c.lineWidth = 1.4
          for (let i = 0; i < leafBoxes.length - 1; i++) {
            const a = leafBoxes[i]
            const b = leafBoxes[i + 1]
            c.beginPath()
            c.moveTo(a.x + a.w / 2 + 2, a.y)
            c.lineTo(b.x - b.w / 2 - 4, b.y)
            c.stroke()
          }
        } else {
          const st = binSteps[treeStepIdx]
          ctx.timeline.update({ total, current: treeStepIdx, label: st.note })
          const drawBin = (node: BinNode | null, x: number, y: number, dx: number) => {
            if (!node) return
            if (node.left) {
              c.strokeStyle = pal.outlineVariant
              c.lineWidth = 1.6
              c.beginPath()
              c.moveTo(x, y)
              c.lineTo(x - dx, y + 62)
              c.stroke()
              drawBin(node.left, x - dx, y + 62, Math.max(24, dx * 0.52))
            }
            if (node.right) {
              c.strokeStyle = pal.outlineVariant
              c.lineWidth = 1.6
              c.beginPath()
              c.moveTo(x, y)
              c.lineTo(x + dx, y + 62)
              c.stroke()
              drawBin(node.right, x + dx, y + 62, Math.max(24, dx * 0.52))
            }
            const isHi = node.val === st.highlight
            c.beginPath()
            c.arc(x, y, 18, 0, Math.PI * 2)
            if (treeKind === 'rb') {
              c.fillStyle = node.color === 'R' ? pal.error : pal.onSurface
              c.fill()
              c.lineWidth = isHi ? 3 : 1.5
              c.strokeStyle = isHi ? pal.primary : pal.surface
              c.stroke()
              c.fillStyle = node.color === 'R' ? '#fff' : pal.surface
            } else {
              c.fillStyle = isHi ? pal.primaryContainer : pal.surfaceHigh
              c.fill()
              c.lineWidth = isHi ? 2.5 : 1.4
              c.strokeStyle = isHi ? pal.primary : pal.outline
              c.stroke()
              c.fillStyle = isHi ? pal.onPrimaryContainer : pal.onSurface
            }
            c.font = resolveCanvasFont('mono', 12, 600)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(String(node.val), x, y)
            if (treeKind === 'avl') {
              const bf = heightOf(node.left) - heightOf(node.right)
              c.fillStyle = pal.onSurfaceVariant
              c.font = resolveCanvasFont('mono', 10)
              c.fillText(`bf:${bf}`, x, y + 27)
            }
          }
          drawBin(st.root, w / 2, 42, Math.min(160, w / 4.2))
        }
      }

      ctx.timeline.bind({ total, current: treeStepIdx, onSeek: draw })
      subCleanups.push(observeHiDpiCanvas(canvasWrap, () => draw(treeStepIdx)))
      requestAnimationFrame(() => draw(treeStepIdx))
    }

    // ── 3. Heap / Trie / Union-Find ───────────────────────────────────────
    const renderAux = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      for (const [k, lbl] of [['heap', 'Min-Heap'], ['trie', 'Trie'], ['dsu', 'Union-Find']] as const) {
        const c = el('button', { class: `mdr-chip${auxKind === k ? ' selected' : ''}`, text: lbl })
        c.addEventListener('click', () => {
          auxKind = k
          renderAux()
        })
        bar.appendChild(c)
      }

      const stage = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' })
      box.append(bar, stage)
      bodyEl.appendChild(box)

      if (auxKind === 'heap') {
        const inp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', value: '3', style: 'width:80px;' })
        const pushBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Push' })
        pushBtn.addEventListener('click', () => {
          heapArr.push(Number(inp.value) | 0)
          let i = heapArr.length - 1
          while (i > 0) {
            const p = (i - 1) >> 1
            if (heapArr[p] <= heapArr[i]) break
            ;[heapArr[p], heapArr[i]] = [heapArr[i], heapArr[p]]
            i = p
          }
          renderAux()
        })
        const popBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Extract-Min' })
        popBtn.addEventListener('click', () => {
          if (heapArr.length === 0) return
          const last = heapArr.pop()!
          if (heapArr.length > 0) {
            heapArr[0] = last
            let i = 0
            while (true) {
              let s = i
              const l = 2 * i + 1
              const r = 2 * i + 2
              if (l < heapArr.length && heapArr[l] < heapArr[s]) s = l
              if (r < heapArr.length && heapArr[r] < heapArr[s]) s = r
              if (s === i) break
              ;[heapArr[i], heapArr[s]] = [heapArr[s], heapArr[i]]
              i = s
            }
          }
          renderAux()
        })
        bar.append(inp, pushBtn, popBtn)

        const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:230px;' })
        const cv = el('canvas', { class: 'lab-canvas' })
        cw.appendChild(cv)

        const arrRow = el('div', { class: 'lab-toolbar' })
        heapArr.forEach((v, idx) => {
          arrRow.appendChild(
            el('div', { class: 'lab-kv', style: 'min-width:48px;align-items:center;padding:5px 7px;' }, [
              el('span', { class: 'lab-kv-label mdr-mono', text: `[${idx}]` }),
              el('span', { class: 'lab-kv-val', text: String(v) }),
            ]),
          )
        })
        stage.append(cw, arrRow)

        const drawHeap = () => {
          const w = cw.clientWidth || 680
          const c = setupCanvas(cv, w, 230)
          const pal = getThemePalette()
          c.fillStyle = pal.surface
          c.fillRect(0, 0, w, 230)
          const pos = (i: number) => {
            const level = Math.floor(Math.log2(i + 1))
            const offset = i - (Math.pow(2, level) - 1)
            const slots = Math.pow(2, level)
            return { x: ((offset + 0.5) / slots) * (w - 40) + 20, y: 36 + level * 58 }
          }
          for (let i = 1; i < heapArr.length; i++) {
            const p = pos((i - 1) >> 1)
            const ch = pos(i)
            c.strokeStyle = pal.outlineVariant
            c.lineWidth = 1.6
            c.beginPath()
            c.moveTo(p.x, p.y)
            c.lineTo(ch.x, ch.y)
            c.stroke()
          }
          heapArr.forEach((v, i) => {
            const p = pos(i)
            c.beginPath()
            c.arc(p.x, p.y, 17, 0, Math.PI * 2)
            c.fillStyle = i === 0 ? pal.primaryContainer : pal.surfaceHigh
            c.fill()
            c.strokeStyle = i === 0 ? pal.primary : pal.outline
            c.lineWidth = 1.5
            c.stroke()
            c.fillStyle = i === 0 ? pal.onPrimaryContainer : pal.onSurface
            c.font = resolveCanvasFont('mono', 12, 600)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(String(v), p.x, p.y)
          })
        }
        subCleanups.push(observeHiDpiCanvas(cw, drawHeap))
        requestAnimationFrame(drawHeap)
      } else if (auxKind === 'trie') {
        const wInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', placeholder: 'word', value: 'train', style: 'width:110px;' })
        const addBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Add' })
        addBtn.addEventListener('click', () => {
          const w = wInp.value.trim().toLowerCase()
          if (w && !trieWords.includes(w)) trieWords.push(w)
          renderAux()
        })
        const qInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', placeholder: 'prefix...', value: trieQuery, style: 'width:110px;' })
        qInp.addEventListener('input', () => {
          trieQuery = qInp.value.trim().toLowerCase()
          drawTrie()
        })
        bar.append(wInp, addBtn, el('span', { class: 'lab-field-label', text: 'Prefix:' }), qInp)

        const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:290px;' })
        const cv = el('canvas', { class: 'lab-canvas' })
        cw.appendChild(cv)
        const tags = el('div', { class: 'lab-toolbar' })
        trieWords.forEach((w) => tags.appendChild(el('span', { class: `lab-tag${trieQuery && w.startsWith(trieQuery) ? ' pri' : ''}`, text: w })))
        stage.append(cw, tags)

        interface TNode { ch: string; end: boolean; path: string; next: Map<string, TNode> }
        const root: TNode = { ch: '∅', end: false, path: '', next: new Map() }
        for (const word of trieWords) {
          let cur = root
          for (const ch of word) {
            if (!cur.next.has(ch)) cur.next.set(ch, { ch, end: false, path: cur.path + ch, next: new Map() })
            cur = cur.next.get(ch)!
          }
          cur.end = true
        }

        const drawTrie = () => {
          const w = cw.clientWidth || 680
          const c = setupCanvas(cv, w, 290)
          const pal = getThemePalette()
          c.fillStyle = pal.surface
          c.fillRect(0, 0, w, 290)
          const leafCount = (n: TNode): number => (n.next.size === 0 ? 1 : Array.from(n.next.values()).reduce((s, ch) => s + leafCount(ch), 0))
          const drawN = (n: TNode, x0: number, x1: number, depth: number) => {
            const cx = (x0 + x1) / 2
            const cy = 28 + depth * 46
            const kids = Array.from(n.next.values())
            const totalL = Math.max(1, leafCount(n))
            let acc = x0
            for (const ch of kids) {
              const span = ((x1 - x0) * leafCount(ch)) / totalL
              const kx = acc + span / 2
              const ky = 28 + (depth + 1) * 46
              const onPref = Boolean(trieQuery && (trieQuery.startsWith(ch.path) || ch.path.startsWith(trieQuery)))
              c.strokeStyle = onPref ? pal.primary : pal.outlineVariant
              c.lineWidth = onPref ? 2.4 : 1.4
              c.beginPath()
              c.moveTo(cx, cy)
              c.lineTo(kx, ky)
              c.stroke()
              drawN(ch, acc, acc + span, depth + 1)
              acc += span
            }
            const onPref = Boolean(trieQuery && n.path && (trieQuery.startsWith(n.path) || n.path.startsWith(trieQuery)))
            c.beginPath()
            c.arc(cx, cy, 14, 0, Math.PI * 2)
            c.fillStyle = onPref ? pal.primaryContainer : n.end ? pal.successContainer : pal.surfaceHigh
            c.fill()
            c.strokeStyle = onPref ? pal.primary : n.end ? pal.success : pal.outline
            c.lineWidth = n.end ? 2.2 : 1.3
            c.stroke()
            c.fillStyle = pal.onSurface
            c.font = resolveCanvasFont('mono', 11.5, 600)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(n.ch, cx, cy)
          }
          drawN(root, 16, w - 16, 0)
        }
        subCleanups.push(observeHiDpiCanvas(cw, drawTrie))
        requestAnimationFrame(drawTrie)
      } else {
        // Union-Find
        const aInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', min: 0, max: 7, value: '1', style: 'width:58px;' })
        const bInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', min: 0, max: 7, value: '2', style: 'width:58px;' })
        const findDsu = (x: number): number => {
          if (dsuParent[x] === x) return x
          const root = findDsu(dsuParent[x])
          if (dsuCompress) dsuParent[x] = root
          return root
        }
        const unionBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Union(a, b)' })
        unionBtn.addEventListener('click', () => {
          const a = Math.max(0, Math.min(7, Number(aInp.value) | 0))
          const b = Math.max(0, Math.min(7, Number(bInp.value) | 0))
          const ra = findDsu(a)
          const rb = findDsu(b)
          if (ra !== rb) {
            if (dsuRank[ra] < dsuRank[rb]) dsuParent[ra] = rb
            else if (dsuRank[ra] > dsuRank[rb]) dsuParent[rb] = ra
            else {
              dsuParent[rb] = ra
              dsuRank[ra]++
            }
          }
          renderAux()
        })
        const findBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Find(a)' })
        findBtn.addEventListener('click', () => {
          findDsu(Math.max(0, Math.min(7, Number(aInp.value) | 0)))
          renderAux()
        })
        const compChip = el('button', { class: `mdr-chip${dsuCompress ? ' selected' : ''}`, text: 'Path Compression' })
        compChip.addEventListener('click', () => {
          dsuCompress = !dsuCompress
          renderAux()
        })
        const rstBtn = el('button', { class: 'mdr-btn mdr-btn-text mdr-btn-sm', text: 'Reset' })
        rstBtn.addEventListener('click', () => {
          dsuParent = [0, 1, 2, 3, 4, 5, 6, 7]
          dsuRank = [0, 0, 0, 0, 0, 0, 0, 0]
          renderAux()
        })
        bar.append(aInp, bInp, unionBtn, findBtn, compChip, rstBtn)

        const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:240px;' })
        const cv = el('canvas', { class: 'lab-canvas' })
        cw.appendChild(cv)
        const pRow = el('div', { class: 'lab-toolbar' })
        dsuParent.forEach((p, idx) =>
          pRow.appendChild(
            el('div', { class: 'lab-kv', style: 'min-width:64px;align-items:center;padding:5px;' }, [
              el('span', { class: 'lab-kv-label mdr-mono', text: `node ${idx}` }),
              el('span', { class: 'lab-kv-val', text: `p=${p}` }),
            ]),
          ),
        )
        stage.append(cw, pRow)

        const drawDsu = () => {
          const w = cw.clientWidth || 680
          const c = setupCanvas(cv, w, 240)
          const pal = getThemePalette()
          c.fillStyle = pal.surface
          c.fillRect(0, 0, w, 240)
          const depthOf = (i: number) => {
            let d = 0
            let cur = i
            while (dsuParent[cur] !== cur && d < 10) {
              cur = dsuParent[cur]
              d++
            }
            return d
          }
          const coords = dsuParent.map((_, i) => ({
            x: ((i + 0.5) / dsuParent.length) * (w - 40) + 20,
            y: 42 + depthOf(i) * 56,
          }))
          dsuParent.forEach((p, i) => {
            if (p !== i) {
              c.strokeStyle = pal.primary
              c.lineWidth = 2
              c.beginPath()
              c.moveTo(coords[i].x, coords[i].y)
              c.lineTo(coords[p].x, coords[p].y)
              c.stroke()
            }
          })
          coords.forEach((pt, i) => {
            const isRoot = dsuParent[i] === i
            c.beginPath()
            c.arc(pt.x, pt.y, 17, 0, Math.PI * 2)
            c.fillStyle = isRoot ? pal.primaryContainer : pal.surfaceHigh
            c.fill()
            c.strokeStyle = isRoot ? pal.primary : pal.outline
            c.lineWidth = 1.6
            c.stroke()
            c.fillStyle = pal.onSurface
            c.font = resolveCanvasFont('mono', 12, 600)
            c.textAlign = 'center'
            c.textBaseline = 'middle'
            c.fillText(String(i), pt.x, pt.y)
          })
        }
        subCleanups.push(observeHiDpiCanvas(cw, drawDsu))
        requestAnimationFrame(drawDsu)
      }
    }

    // ── 4. Drawable Graph Editor ──────────────────────────────────────────
    const renderGraph = () => {
      clearSubCleanups()
      bodyEl.innerHTML = ''

      const whatIf = el('div', { class: 'lab-toolbar' })
      const dirChip = el('button', { class: `mdr-chip${gDirected ? ' selected' : ''}`, text: gDirected ? 'Directed' : 'Undirected' })
      dirChip.addEventListener('click', () => {
        gDirected = !gDirected
        recomputeGraph()
      })
      whatIf.append(dirChip)
      ctx.timeline.setWhatIf(whatIf)

      const grid = el('div', { class: 'lab-grid-main-side' })
      const leftBox = el('div', { class: 'lab-box' })

      const bar = el('div', { class: 'lab-toolbar' })
      const algoSel = el('select', { class: 'mdr-select lab-select-sm' })
      for (const [id, lbl] of [
        ['bfs', 'BFS'],
        ['dfs', 'DFS'],
        ['dijkstra', 'Dijkstra'],
        ['astar', 'A* Search'],
        ['topo', 'TopoSort'],
        ['kruskal', 'Kruskal MST'],
      ] as const) {
        const o = el('option', { value: id, text: lbl })
        if (id === gAlgo) o.selected = true
        algoSel.appendChild(o)
      }
      algoSel.addEventListener('change', () => {
        gAlgo = algoSel.value as GraphAlgo
        if (gAlgo === 'topo') gDirected = true
        recomputeGraph()
      })

      const addModeBtn = el('button', { class: `mdr-chip${gMode === 'add' ? ' selected' : ''}`, text: '+ Node / Drag' })
      addModeBtn.addEventListener('click', () => {
        gMode = 'add'
        gEdgeFrom = null
        renderGraph()
      })
      const edgeModeBtn = el('button', { class: `mdr-chip${gMode === 'edge' ? ' selected' : ''}`, text: '+ Edge' })
      edgeModeBtn.addEventListener('click', () => {
        gMode = 'edge'
        gEdgeFrom = null
        renderGraph()
      })
      const wInp = el('input', { class: 'mdr-input lab-input-sm mdr-mono', type: 'number', value: String(gEdgeWeight), min: 1, max: 99, style: 'width:58px;', title: 'Edge Weight' })
      wInp.addEventListener('change', () => {
        gEdgeWeight = Math.max(1, Number(wInp.value) | 0)
      })
      const clrBtn = el('button', { class: 'mdr-btn mdr-btn-text mdr-btn-sm', text: 'Clear' })
      clrBtn.addEventListener('click', () => {
        gNodes = [{ id: 0, label: 'A', x: 100, y: 150 }]
        gEdges = []
        gStart = 0
        gGoal = 0
        recomputeGraph()
      })
      bar.append(algoSel, addModeBtn, edgeModeBtn, el('span', { class: 'lab-field-label', text: 'w:' }), wInp, clrBtn)

      const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:320px;cursor:crosshair;' })
      const cv = el('canvas', { class: 'lab-canvas' })
      cw.appendChild(cv)
      leftBox.append(bar, cw)

      // Right: Start/Goal + Distance/Frontier State
      const rightBox = el('div', { class: 'lab-box' })
      const sgRow = el('div', { class: 'lab-toolbar' })
      const mkNodeSel = (cur: number, onCh: (id: number) => void) => {
        const s = el('select', { class: 'mdr-select lab-select-sm' })
        for (const n of gNodes) {
          const o = el('option', { value: String(n.id), text: n.label })
          if (n.id === cur) o.selected = true
          s.appendChild(o)
        }
        s.addEventListener('change', () => onCh(Number(s.value)))
        return s
      }
      sgRow.append(
        el('span', { class: 'lab-field-label', text: 'Start:' }),
        mkNodeSel(gStart, (id) => {
          gStart = id
          recomputeGraph()
        }),
        el('span', { class: 'lab-field-label', text: 'Goal:' }),
        mkNodeSel(gGoal, (id) => {
          gGoal = id
          recomputeGraph()
        }),
      )
      const stateTableWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:260px;' })
      rightBox.append(sgRow, stateTableWrap)

      grid.append(leftBox, rightBox)
      bodyEl.appendChild(grid)

      const hitNode = (x: number, y: number) => gNodes.find((n) => Math.hypot(n.x - x, n.y - y) <= 20)

      let dragging: GNode | null = null
      let moved = false

      cv.addEventListener('pointerdown', (e) => {
        const rect = cv.getBoundingClientRect()
        const x = e.clientX - rect.left
        const y = e.clientY - rect.top
        const hit = hitNode(x, y)

        if (gMode === 'edge' || e.shiftKey) {
          if (hit) {
            if (gEdgeFrom === null) {
              gEdgeFrom = hit.id
              drawGraph(gStepIdx)
            } else if (gEdgeFrom !== hit.id) {
              if (!gEdges.some((ed) => (ed.u === gEdgeFrom && ed.v === hit.id) || (!gDirected && ed.u === hit.id && ed.v === gEdgeFrom))) {
                gEdges.push({ u: gEdgeFrom, v: hit.id, w: gEdgeWeight })
              }
              gEdgeFrom = null
              recomputeGraph()
            }
          }
          return
        }

        if (hit) {
          dragging = hit
          moved = false
        } else {
          const nextId = gNodes.length ? Math.max(...gNodes.map((n) => n.id)) + 1 : 0
          const label = String.fromCharCode(65 + (nextId % 26)) + (nextId >= 26 ? String(Math.floor(nextId / 26)) : '')
          gNodes.push({ id: nextId, label, x, y })
          gGoal = nextId
          recomputeGraph()
        }
      })

      cv.addEventListener('pointermove', (e) => {
        if (!dragging) return
        const rect = cv.getBoundingClientRect()
        dragging.x = Math.max(22, Math.min(rect.width - 22, e.clientX - rect.left))
        dragging.y = Math.max(22, Math.min(rect.height - 22, e.clientY - rect.top))
        moved = true
        drawGraph(gStepIdx)
      })

      cv.addEventListener('pointerup', () => {
        if (dragging && moved && gAlgo === 'astar') recomputeGraph()
        dragging = null
      })

      const drawGraph = (idx: number) => {
        gStepIdx = Math.max(0, Math.min(idx, Math.max(0, gSteps.length - 1)))
        const st = gSteps[gStepIdx]
        if (st) ctx.timeline.update({ total: gSteps.length, current: gStepIdx, label: st.note })

        const w = cw.clientWidth || 620
        const h = 320
        const c = setupCanvas(cv, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        const byId = new Map(gNodes.map((n) => [n.id, n]))
        const treeSet = new Set(st?.treeEdges ?? [])
        const pathSet = new Set(st?.pathEdges ?? [])

        // Draw edges
        for (const e of gEdges) {
          const a = byId.get(e.u)
          const b = byId.get(e.v)
          if (!a || !b) continue
          const k = edgeKey(e.u, e.v, gDirected)
          const isPath = pathSet.has(k)
          const isTree = treeSet.has(k)
          c.strokeStyle = isPath ? pal.success : isTree ? pal.primary : pal.outlineVariant
          c.lineWidth = isPath ? 3.2 : isTree ? 2.4 : 1.5
          c.beginPath()
          c.moveTo(a.x, a.y)
          c.lineTo(b.x, b.y)
          c.stroke()

          if (gDirected) {
            const ang = Math.atan2(b.y - a.y, b.x - a.x)
            const tipX = b.x - Math.cos(ang) * 20
            const tipY = b.y - Math.sin(ang) * 20
            c.fillStyle = c.strokeStyle
            c.beginPath()
            c.moveTo(tipX, tipY)
            c.lineTo(tipX - 8 * Math.cos(ang - 0.4), tipY - 8 * Math.sin(ang - 0.4))
            c.lineTo(tipX - 8 * Math.cos(ang + 0.4), tipY - 8 * Math.sin(ang + 0.4))
            c.closePath()
            c.fill()
          }

          const mx = (a.x + b.x) / 2
          const my = (a.y + b.y) / 2
          c.fillStyle = pal.surfaceLow
          c.fillRect(mx - 10, my - 9, 20, 16)
          c.fillStyle = pal.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 11, 600)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText(String(e.w), mx, my - 1)
        }

        // Draw nodes
        for (const n of gNodes) {
          const isAct = st?.active === n.id
          const isVis = st?.visited.has(n.id)
          const isFront = st?.frontier.includes(n.id)
          const isSel = gEdgeFrom === n.id
          c.beginPath()
          c.arc(n.x, n.y, 18, 0, Math.PI * 2)
          c.fillStyle = isSel
            ? pal.warningContainer
            : isAct
              ? pal.primary
              : isVis
                ? pal.primaryContainer
                : isFront
                  ? pal.tertiaryContainer
                  : pal.surfaceHigh
          c.fill()
          c.lineWidth = isAct || isSel ? 2.6 : 1.5
          c.strokeStyle = isAct ? pal.primary : isSel ? pal.warning : pal.outline
          c.stroke()

          c.fillStyle = isAct ? pal.onPrimary : pal.onSurface
          c.font = resolveCanvasFont('mono', 13, 700)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText(n.label, n.x, n.y)
        }

        // Side table
        if (st) {
          const tbl = el('table', { class: 'lab-table' })
          tbl.innerHTML = `<thead><tr><th>Node</th><th>State</th><th>${gAlgo === 'topo' ? 'InDeg' : 'Dist'}</th></tr></thead>`
          const tb = el('tbody')
          for (const n of gNodes) {
            const tr = document.createElement('tr')
            if (st.active === n.id) tr.className = 'active-row'
            const dVal = st.dist.get(n.id)
            const state = st.active === n.id ? 'Active' : st.visited.has(n.id) ? 'Settled' : st.frontier.includes(n.id) ? 'Frontier' : '—'
            tr.innerHTML = `<td>${n.label}</td><td>${state}</td><td>${dVal === undefined ? '—' : Number.isFinite(dVal) ? dVal : '∞'}</td>`
            tb.appendChild(tr)
          }
          tbl.appendChild(tb)
          stateTableWrap.innerHTML = ''
          stateTableWrap.appendChild(tbl)
        }
      }

      const recomputeGraph = () => {
        if (!gNodes.some((n) => n.id === gStart) && gNodes[0]) gStart = gNodes[0].id
        if (!gNodes.some((n) => n.id === gGoal) && gNodes.length) gGoal = gNodes[gNodes.length - 1].id
        gSteps = gNodes.length ? runGraphAlgo(gNodes, gEdges, gDirected, gAlgo, gStart, gGoal) : []
        gStepIdx = 0
        ctx.timeline.bind({
          total: Math.max(1, gSteps.length),
          current: 0,
          onSeek: drawGraph,
        })
        drawGraph(0)
      }

      subCleanups.push(observeHiDpiCanvas(cw, () => drawGraph(gStepIdx)))
      requestAnimationFrame(recomputeGraph)
    }

    // ── 5. DP State Transition Table ──────────────────────────────────────
    const renderDp = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      for (const [k, lbl] of [['knapsack', '0/1 Knapsack'], ['lcs', 'LCS'], ['edit', 'Edit Distance']] as const) {
        const chip = el('button', { class: `mdr-chip${dpKind === k ? ' selected' : ''}`, text: lbl })
        chip.addEventListener('click', () => {
          dpKind = k
          renderDp()
        })
        bar.appendChild(chip)
      }

      if (dpKind !== 'knapsack') {
        const aIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: dpA, style: 'width:110px;' })
        const bIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: dpB, style: 'width:110px;' })
        const go = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Apply' })
        go.addEventListener('click', () => {
          dpA = aIn.value.trim() || 'ABC'
          dpB = bIn.value.trim() || 'AC'
          renderDp()
        })
        bar.append(aIn, bIn, go)
      }

      const dpData = buildDpSteps(dpKind, dpA, dpB)
      dpStepIdx = dpData.steps.length - 1

      const tblHost = el('div', { class: 'lab-table-wrap', style: 'max-height:360px;' })
      box.append(bar, tblHost)
      bodyEl.appendChild(box)

      const drawDp = (idx: number) => {
        dpStepIdx = Math.max(0, Math.min(idx, dpData.steps.length - 1))
        const st = dpData.steps[dpStepIdx]
        ctx.timeline.update({ total: dpData.steps.length, current: dpStepIdx, label: st.note })

        const depSet = new Set(st.deps.map(([r, c]) => `${r},${c}`))
        const btSet = new Set(st.backtrack.map(([r, c]) => `${r},${c}`))
        const tbl = el('table', { class: 'lab-table' })
        let head = '<thead><tr><th></th>'
        for (const cl of dpData.colLabels) head += `<th style="text-align:center;">${escHtml(cl)}</th>`
        head += '</tr></thead>'
        let body = '<tbody>'
        st.table.forEach((row, r) => {
          body += `<tr><th>${escHtml(dpData.rowLabels[r])}</th>`
          row.forEach((val, c) => {
            const isCur = st.cur[0] === r && st.cur[1] === c
            const isBt = btSet.has(`${r},${c}`)
            const isDep = depSet.has(`${r},${c}`)
            const bg = isCur
              ? 'var(--md-sys-color-primary-container)'
              : isBt
                ? 'var(--md-sys-color-success-container)'
                : isDep
                  ? 'var(--md-sys-color-warning-container)'
                  : 'transparent'
            const fw = isCur || isBt ? '700' : '400'
            body += `<td style="text-align:center;background:${bg};font-weight:${fw};">${val === null ? '·' : val}</td>`
          })
          body += '</tr>'
        })
        body += '</tbody>'
        tbl.innerHTML = head + body
        tblHost.innerHTML = ''
        tblHost.appendChild(tbl)
      }

      ctx.timeline.bind({ total: dpData.steps.length, current: dpStepIdx, onSeek: drawDp })
      drawDp(dpStepIdx)
    }

    // ── 6. Empirical Complexity Benchmark ─────────────────────────────────
    const renderBench = () => {
      clearSubCleanups()
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const runBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Run Live Benchmark' })
      const logChip = el('button', { class: `mdr-chip${benchLogY ? ' selected' : ''}`, text: 'Log Scale Y' })
      logChip.addEventListener('click', () => {
        benchLogY = !benchLogY
        drawChart()
      })
      bar.append(runBtn, logChip)

      for (const s of benchSeries) {
        const chip = el('button', { class: `mdr-chip${s.enabled ? ' selected' : ''}`, style: 'height:26px;font-size:11.5px;' })
        chip.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${s.color};"></span>${s.complexity} ${s.name}`
        chip.addEventListener('click', () => {
          s.enabled = !s.enabled
          chip.classList.toggle('selected', s.enabled)
          drawChart()
        })
        bar.appendChild(chip)
      }

      const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:300px;' })
      const cv = el('canvas', { class: 'lab-canvas' })
      cw.appendChild(cv)
      const tblWrap = el('div', { class: 'lab-table-wrap' })
      box.append(bar, cw, tblWrap)
      bodyEl.appendChild(box)

      const Ns = [100, 250, 500, 1000, 2000, 3500]

      const mergeSort = (arr: number[]): number[] => {
        if (arr.length <= 1) return arr
        const m = arr.length >> 1
        const l = mergeSort(arr.slice(0, m))
        const r = mergeSort(arr.slice(m))
        const out: number[] = []
        let i = 0
        let j = 0
        while (i < l.length && j < r.length) out.push(l[i] <= r[j] ? l[i++] : r[j++])
        while (i < l.length) out.push(l[i++])
        while (j < r.length) out.push(r[j++])
        return out
      }

      const insertionSort = (arr: number[]) => {
        for (let i = 1; i < arr.length; i++) {
          const key = arr[i]
          let j = i - 1
          while (j >= 0 && arr[j] > key) {
            arr[j + 1] = arr[j]
            j--
          }
          arr[j + 1] = key
        }
      }

      const runNow = () => {
        for (const s of benchSeries) s.points = []
        for (const n of Ns) {
          const base = Array.from({ length: n }, () => Math.random() * n)
          const sorted = [...base].sort((a, b) => a - b)
          const map = new Map<number, number>()
          for (let i = 0; i < n; i++) map.set(i, i * 3)

          // O(1)
          const t0 = performance.now()
          let acc = 0
          for (let r = 0; r < 8000; r++) acc += map.get(r % n) ?? 0
          benchSeries[0].points.push({ n, ms: (performance.now() - t0) / 80 })

          // O(log N)
          const t1 = performance.now()
          for (let r = 0; r < 4000; r++) {
            const target = sorted[r % n]
            let lo = 0
            let hi = n - 1
            while (lo <= hi) {
              const mid = (lo + hi) >> 1
              if (sorted[mid] < target) lo = mid + 1
              else if (sorted[mid] > target) hi = mid - 1
              else break
            }
          }
          benchSeries[1].points.push({ n, ms: (performance.now() - t1) / 40 })

          // O(N)
          const t2 = performance.now()
          for (let r = 0; r < 80; r++) {
            for (let i = 0; i < n; i++) acc += base[i]
          }
          benchSeries[2].points.push({ n, ms: (performance.now() - t2) / 80 })

          // O(N log N)
          const t3 = performance.now()
          const reps3 = n <= 1000 ? 6 : 2
          for (let r = 0; r < reps3; r++) mergeSort(base)
          benchSeries[3].points.push({ n, ms: (performance.now() - t3) / reps3 })

          // O(N^2)
          const t4 = performance.now()
          const copy = [...base]
          insertionSort(copy)
          benchSeries[4].points.push({ n, ms: performance.now() - t4 })
          void acc
        }
        drawChart()
        drawTable()
      }

      const drawChart = () => {
        const w = cw.clientWidth || 720
        const h = 300
        const c = setupCanvas(cv, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        const pad = { l: 54, r: 24, t: 20, b: 36 }
        const pw = w - pad.l - pad.r
        const ph = h - pad.t - pad.b

        const active = benchSeries.filter((s) => s.enabled && s.points.length)
        const maxY = Math.max(0.1, ...active.flatMap((s) => s.points.map((p) => p.ms)))
        const maxX = Ns[Ns.length - 1]
        const mapX = (n: number) => pad.l + (n / maxX) * pw
        const mapY = (ms: number) => {
          if (benchLogY) {
            const lo = Math.log10(0.005)
            const hi = Math.log10(Math.max(0.02, maxY * 1.2))
            const v = Math.log10(Math.max(0.005, ms))
            return pad.t + ph - ((v - lo) / (hi - lo)) * ph
          }
          return pad.t + ph - (ms / (maxY * 1.1)) * ph
        }

        // Grid
        c.strokeStyle = pal.outlineVariant
        c.lineWidth = 0.8
        for (let i = 0; i <= 4; i++) {
          const y = pad.t + (ph * i) / 4
          c.beginPath()
          c.moveTo(pad.l, y)
          c.lineTo(w - pad.r, y)
          c.stroke()
          const val = benchLogY ? '' : `${(((4 - i) / 4) * maxY * 1.1).toFixed(2)}ms`
          c.fillStyle = pal.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 10.5)
          c.textAlign = 'right'
          c.fillText(val, pad.l - 6, y + 3)
        }
        for (const n of Ns) {
          const x = mapX(n)
          c.fillStyle = pal.onSurfaceVariant
          c.textAlign = 'center'
          c.fillText(`N=${n}`, x, h - 12)
        }

        for (const s of active) {
          c.strokeStyle = s.color
          c.lineWidth = 2.4
          c.beginPath()
          s.points.forEach((p, idx) => {
            const x = mapX(p.n)
            const y = mapY(p.ms)
            if (idx === 0) c.moveTo(x, y)
            else c.lineTo(x, y)
          })
          c.stroke()
          for (const p of s.points) {
            c.beginPath()
            c.arc(mapX(p.n), mapY(p.ms), 3.5, 0, Math.PI * 2)
            c.fillStyle = s.color
            c.fill()
          }
        }
      }

      const drawTable = () => {
        const tbl = el('table', { class: 'lab-table' })
        let html = `<thead><tr><th>Algorithm</th>${Ns.map((n) => `<th>N=${n}</th>`).join('')}</tr></thead><tbody>`
        for (const s of benchSeries) {
          html += `<tr><td>${s.complexity} ${s.name}</td>${s.points.map((p) => `<td>${p.ms.toFixed(3)} ms</td>`).join('')}</tr>`
        }
        html += '</tbody>'
        tbl.innerHTML = html
        tblWrap.innerHTML = ''
        tblWrap.appendChild(tbl)
      }

      runBtn.addEventListener('click', runNow)
      subCleanups.push(observeHiDpiCanvas(cw, drawChart))
      requestAnimationFrame(() => {
        if (benchSeries[0].points.length === 0) runNow()
        else {
          drawChart()
          drawTable()
        }
      })
    }

    const subBar = el('div', { class: 'lab-subbar' }, [
      createSubTabs<DsaSub>(
        [
          { id: 'graph', label: 'Graph Editor' },
          { id: 'trees', label: 'AVL / RB / B+' },
          { id: 'hash', label: 'Hash Table' },
          { id: 'aux', label: 'Heap / Trie / DSU' },
          { id: 'dp', label: 'DP Table' },
          { id: 'bench', label: 'Complexity' },
        ],
        activeSub,
        (sub) => {
          activeSub = sub
          render()
        },
      ),
    ])

    ctx.container.innerHTML = ''
    ctx.container.append(subBar, bodyEl)
    render()

    return {
      destroy() {
        clearSubCleanups()
      },
      reset() {
        render()
      },
    }
  },
}
