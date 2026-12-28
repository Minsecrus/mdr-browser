/**
 * Module 2: Data Structures & Algorithms
 * - Hash table (linear and quadratic probing, chaining) that grows
 * - Balanced trees (AVL, red-black, B+), with every turn, split and merge as a step
 * - Heap, trie, union-find
 * - Graph editor (BFS, DFS, Dijkstra, A*, topological sort, Kruskal)
 * - Dynamic programming (0/1 knapsack, LCS, edit distance)
 * - Measured running times
 */

import { getCanvasPointerPos } from '@shared/canvas-hidpi'
import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { L, button, choice, examples, facts, field, form, gap, note, panel, picture, select, split, status, table, toggle, type Picture } from '../ui'
import './dsa.css'

type DsaSub = 'hash' | 'trees' | 'aux' | 'graph' | 'dp' | 'bench'

// ── 1. Hash Table Engine ────────────────────────────────────────────────────

type HashMode = 'linear' | 'quadratic' | 'chaining'

/** A slot whose key was deleted. A search has to go on past it, or it would miss the keys behind it. */
const GONE = 'gone'

interface HashSnap {
  cap: number
  slots: (number | null | typeof GONE)[]
  chains: number[][]
  key: number | null
  /** Where the key is now, and the slots that were tried, in order. */
  at: number
  tried: number[]
  collisions: number
  size: number
  note: string
}

class HashTableSim {
  mode: HashMode
  threshold: number
  /** In the order they came, to build the table again by other rules. */
  keys = new Set<number>()
  history: HashSnap[] = []
  private cap = 7
  private slots: HashSnap['slots'] = Array(7).fill(null)
  private chains: number[][] = Array.from({ length: 7 }, () => [])
  private size = 0
  private collisions = 0

  constructor(mode: HashMode, threshold: number, keys: Iterable<number>) {
    this.mode = mode
    this.threshold = threshold
    this.record(null, -1, [], L('空表，7 个槽', 'An empty table of 7 slots'))
    for (const key of keys) this.insert(key)
  }

  private record(key: number | null, at: number, tried: number[], note: string) {
    this.history.push({
      cap: this.cap,
      slots: [...this.slots],
      chains: this.chains.map((c) => [...c]),
      key,
      at,
      tried,
      collisions: this.collisions,
      size: this.size,
      note,
    })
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

  private home(key: number): number {
    return ((key % this.cap) + this.cap) % this.cap
  }

  /** Follows a key to its slot, or to the first one that it could take. */
  private search(key: number): { found: number; free: number; tried: number[] } {
    const h = this.home(key)
    if (this.mode === 'chaining') return { found: this.chains[h].includes(key) ? h : -1, free: h, tried: [h] }
    const tried: number[] = []
    let free = -1
    // From half of a prime on, the squares only lead to the same slots again.
    const reach = this.mode === 'linear' ? this.cap : (this.cap + 1) / 2
    for (let i = 0; i < reach; i++) {
      const at = (h + (this.mode === 'linear' ? i : i * i)) % this.cap
      const there = this.slots[at]
      tried.push(at)
      if (there === key) return { found: at, free, tried }
      if (typeof there !== 'number' && free < 0) free = at
      if (there === null) break
    }
    return { found: -1, free, tried }
  }

  private put(key: number, at: number, tried: number[], verb: string) {
    let hits: number
    if (this.mode === 'chaining') {
      hits = this.chains[at].length ? 1 : 0
      this.chains[at].push(key)
    } else {
      hits = tried.filter((i) => typeof this.slots[i] === 'number').length
      this.slots[at] = key
    }
    this.size++
    this.collisions += hits
    const where = this.mode === 'chaining' ? L(` ${at} 号槽的链`, `the list of slot ${at}`) : L(` ${at} 号槽`, `slot ${at}`)
    this.record(key, at, tried, hits ? L(`${verb} ${key}：冲突 ${hits} 次，放进${where}`, `${verb} ${key}: ${hits} taken, goes to ${where}`) : L(`${verb} ${key}：放进${where}`, `${verb} ${key}: goes to ${where}`))
  }

  insert(key: number) {
    const { found, free, tried } = this.search(key)
    if (found >= 0) {
      this.record(key, found, tried, L(`${key} 已经在 ${found} 号槽`, `${key} is in slot ${found} already`))
      return
    }
    if (free < 0) {
      // Squares reach only half of the slots, and these can be full before the table is.
      this.rehash(L(`${key} 能到的槽都满了`, `${key} finds no slot`))
      this.insert(key)
      return
    }
    this.keys.add(key)
    this.put(key, free, tried, L('插入', 'Insert'))
    if (this.size / this.cap > this.threshold) this.rehash(L(`超过 ${this.threshold}`, `Above ${this.threshold}`))
  }

  delete(key: number) {
    const { found, tried } = this.search(key)
    if (found < 0) {
      this.record(key, -1, tried, L(`没有 ${key}`, `${key} is not in the table`))
      return
    }
    this.keys.delete(key)
    this.size--
    if (this.mode === 'chaining') this.chains[found] = this.chains[found].filter((k) => k !== key)
    else this.slots[found] = GONE
    this.record(key, found, tried, L(`从 ${found} 号槽删除 ${key}`, `Delete ${key} from slot ${found}`))
  }

  private rehash(why: string) {
    const keys = this.mode === 'chaining' ? this.chains.flat() : this.slots.filter((v) => typeof v === 'number')
    this.cap = this.nextPrime(this.cap * 2 + 1)
    this.slots = Array(this.cap).fill(null)
    this.chains = Array.from({ length: this.cap }, () => [])
    this.size = 0
    this.record(null, -1, [], L(`${why}：扩到 ${this.cap} 个槽，重新放一遍`, `${why}: grow to ${this.cap}, place all again`))
    for (const key of keys) {
      const { free, tried } = this.search(key)
      this.put(key, free, tried, L('搬', 'Move'))
    }
  }
}

const defaultHash = () => new HashTableSim('linear', 0.7, [12, 19, 26, 5, 33])

// ── 2. Balanced Trees (AVL, Red-Black, B+ Tree) ─────────────────────────────

type TreeKind = 'avl' | 'rb' | 'bplus'

interface BinNode {
  val: number
  h: number
  color: 'R' | 'B'
  left: BinNode | null
  right: BinNode | null
}

/** Every step is a whole tree: a subtree that turns is hung up again before the step is kept. */
interface TreeStep<T> {
  root: T
  marked: number | null
  /** How many turns and colour changes, or splits and merges, there were so far. */
  counts: [number, number]
  note: string
}

/** Hangs a subtree in its place in the tree. */
type Hang = (n: BinNode | null) => void

const cloneBin = (n: BinNode | null): BinNode | null => n && { ...n, left: cloneBin(n.left), right: cloneBin(n.right) }

function heightOf(n: BinNode | null): number {
  return n ? n.h : 0
}
function updH(n: BinNode): BinNode {
  n.h = 1 + Math.max(heightOf(n.left), heightOf(n.right))
  return n
}

function rotR(y: BinNode): BinNode {
  const x = y.left!
  y.left = x.right
  x.right = y
  updH(y)
  return updH(x)
}

function rotL(x: BinNode): BinNode {
  const y = x.right!
  x.right = y.left
  y.left = x
  updH(x)
  return updH(y)
}

function isRed(n: BinNode | null): boolean {
  return Boolean(n && n.color === 'R')
}

class BinaryTree {
  root: BinNode | null = null
  steps: TreeStep<BinNode | null>[] = []
  private counts: [number, number] = [0, 0]
  private hangRoot: Hang = (n) => (this.root = n)
  private kind: 'avl' | 'rb'

  constructor(kind: 'avl' | 'rb') {
    this.kind = kind
    this.snap(null, L('空树', 'Empty tree'))
  }

  private snap(marked: number | null, note: string) {
    this.steps.push({ root: cloneBin(this.root), marked, counts: [...this.counts], note })
  }

  insert(key: number) {
    const add = (node: BinNode | null, hang: Hang) => {
      if (!node) {
        hang({ val: key, h: 1, color: this.kind === 'rb' ? 'R' : 'B', left: null, right: null })
        this.snap(key, this.kind === 'rb' ? L(`插入 ${key}，先涂成红色`, `Insert ${key}, in red`) : L(`插入 ${key}`, `Insert ${key}`))
        return
      }
      if (key < node.val) add(node.left, (n) => (node.left = n))
      else add(node.right, (n) => (node.right = n))
      if (this.kind === 'avl') this.level(node, hang)
      else this.recolor(node, hang)
    }
    add(this.root, this.hangRoot)
    this.blackRoot()
  }

  remove(key: number) {
    if (this.kind === 'avl') this.removeAvl(this.root!, key, this.hangRoot, () => this.snap(null, L(`删除 ${key}`, `Delete ${key}`)))
    else {
      if (!isRed(this.root!.left) && !isRed(this.root!.right)) this.root!.color = 'R'
      this.removeRb(this.root!, key, this.hangRoot)
      this.blackRoot()
    }
  }

  // AVL: the two sides of a node differ by one level at most.

  private level(node: BinNode, hang: Hang) {
    updH(node)
    const lean = heightOf(node.left) - heightOf(node.right)
    if (Math.abs(lean) < 2) return
    const left = lean > 0
    const child = (left ? node.left : node.right)!
    const [outer, inner] = left ? [child.left, child.right] : [child.right, child.left]
    const higher = left ? L('左边', 'left') : L('右边', 'right')
    const twice = heightOf(inner) > heightOf(outer)
    if (twice) {
      this.counts[0]++
      if (left) node.left = rotL(child)
      else node.right = rotR(child)
      this.snap(
        child.val,
        L(`${node.val} 的${higher}高出 2：先把 ${child.val} ${left ? '左' : '右'}旋`, `${node.val} is 2 higher on the ${higher}: first turn ${child.val} ${left ? 'left' : 'right'}`),
      )
    }
    this.counts[0]++
    hang(left ? rotR(node) : rotL(node))
    this.snap(
      node.val,
      twice
        ? L(`再把 ${node.val} ${left ? '右' : '左'}旋`, `Then turn ${node.val} ${left ? 'right' : 'left'}`)
        : L(`${node.val} 的${higher}高出 2：把它${left ? '右' : '左'}旋`, `${node.val} is 2 higher on the ${higher}: turn it ${left ? 'right' : 'left'}`),
    )
  }

  private removeAvl(node: BinNode, key: number, hang: Hang, removed: () => void) {
    if (key < node.val) this.removeAvl(node.left!, key, (n) => (node.left = n), removed)
    else if (key > node.val) this.removeAvl(node.right!, key, (n) => (node.right = n), removed)
    else if (!node.left || !node.right) {
      hang(node.left ?? node.right)
      removed()
      return
    } else {
      const next = leastOf(node.right)
      this.removeAvl(node.right, next, (n) => (node.right = n), () => this.replace(node, next))
    }
    this.level(node, hang)
  }

  private replace(node: BinNode, next: number) {
    const key = node.val
    node.val = next
    this.snap(next, L(`删除 ${key}，由下一个数 ${next} 顶替`, `Delete ${key}: the next number, ${next}, takes its place`))
  }

  // Red-black, left-leaning: a red node is part of a 3-node with its parent.

  private turn(h: BinNode, left: boolean): BinNode {
    const x = left ? rotL(h) : rotR(h)
    x.color = h.color
    h.color = 'R'
    this.counts[0]++
    return x
  }

  private flip(h: BinNode) {
    for (const n of [h, h.left!, h.right!]) n.color = n.color === 'R' ? 'B' : 'R'
    this.counts[1]++
  }

  private blackRoot() {
    if (!isRed(this.root)) return
    this.root!.color = 'B'
    this.snap(this.root!.val, L('根总是黑色', 'The root is always black'))
  }

  private recolor(h: BinNode, hang: Hang) {
    if (isRed(h.right) && !isRed(h.left)) {
      const { val } = h
      hang((h = this.turn(h, true)))
      this.snap(val, L(`红色不能在右边：把 ${val} 左旋`, `Red may not be on the right: turn ${val} left`))
    }
    if (isRed(h.left) && isRed(h.left!.left)) {
      const { val } = h
      hang((h = this.turn(h, false)))
      this.snap(val, L(`两个红色相连：把 ${val} 右旋`, `Two reds in a row: turn ${val} right`))
    }
    if (isRed(h.left) && isRed(h.right)) {
      this.flip(h)
      this.snap(h.val, L(`${h.val} 的两个孩子都是红色：变色`, `Both children of ${h.val} are red: change colours`))
    }
  }

  /** Brings a red node to the side in which a node will go: a black one cannot go without breaking the rules. */
  private bringRed(h: BinNode, left: boolean, hang: Hang): BinNode {
    const lend = left ? h.right!.left : h.left!.left
    this.flip(h)
    if (isRed(lend)) {
      if (left) h.right = this.turn(h.right!, false)
      hang((h = this.turn(h, left)))
      this.flip(h)
    }
    this.snap(h.val, L(`先在 ${h.val} 这里向${left ? '左' : '右'}边带一个红色`, `First bring a red node to the ${left ? 'left' : 'right'} at ${h.val}`))
    return h
  }

  private removeRb(h: BinNode, key: number, hang: Hang) {
    if (key < h.val) {
      if (!isRed(h.left) && !isRed(h.left!.left)) h = this.bringRed(h, true, hang)
      const at = h
      this.removeRb(at.left!, key, (n) => (at.left = n))
    } else {
      if (isRed(h.left)) {
        hang((h = this.turn(h, false)))
        this.snap(h.val, L(`${h.right!.val} 右旋，红色到了右边`, `Turn ${h.right!.val} right: the red is on the right now`))
      }
      if (key === h.val && !h.right) {
        hang(null)
        this.snap(null, L(`删除 ${key}`, `Delete ${key}`))
        return
      }
      if (!isRed(h.right) && !isRed(h.right!.left)) h = this.bringRed(h, false, hang)
      const at = h
      const put: Hang = (n) => (at.right = n)
      if (key === at.val) {
        const next = leastOf(at.right!)
        this.removeLeast(at.right!, put, () => this.replace(at, next))
      } else this.removeRb(at.right!, key, put)
    }
    this.recolor(h, hang)
  }

  private removeLeast(h: BinNode, hang: Hang, removed: () => void) {
    if (!h.left) {
      hang(null)
      removed()
      return
    }
    if (!isRed(h.left) && !isRed(h.left.left)) h = this.bringRed(h, true, hang)
    const at = h
    this.removeLeast(at.left!, (n) => (at.left = n), removed)
    this.recolor(at, hang)
  }
}

const leastOf = (n: BinNode): number => (n.left ? leastOf(n.left) : n.val)

// B+ Tree of order 4: at most 3 keys in a node, and at least 2 in a leaf
interface BPlusNode {
  leaf: boolean
  keys: number[]
  children: BPlusNode[]
}

const MAX_KEYS = 3

const cloneBPlus = (n: BPlusNode): BPlusNode => ({ leaf: n.leaf, keys: [...n.keys], children: n.children.map(cloneBPlus) })

const leastOfBPlus = (n: BPlusNode): number => (n.leaf ? n.keys[0] : leastOfBPlus(n.children[0]))

class BPlusTree {
  root: BPlusNode = { leaf: true, keys: [], children: [] }
  steps: TreeStep<BPlusNode>[] = []
  private counts: [number, number] = [0, 0]

  constructor() {
    this.snap(null, L('空树', 'Empty tree'))
  }

  private snap(marked: number | null, note: string) {
    this.steps.push({ root: cloneBPlus(this.root), marked, counts: [...this.counts], note })
  }

  /** The way to the leaf of a key: the nodes, and which child comes next. */
  private wayTo(key: number) {
    const way: { node: BPlusNode; i: number }[] = []
    let node = this.root
    while (!node.leaf) {
      const next = node.keys.findIndex((k) => key < k)
      const i = next < 0 ? node.keys.length : next
      way.push({ node, i })
      node = node.children[i]
    }
    return { way, leaf: node }
  }

  insert(key: number) {
    const { way, leaf } = this.wayTo(key)
    leaf.keys.push(key)
    leaf.keys.sort((a, b) => a - b)
    this.snap(key, L(`插入 ${key}`, `Insert ${key}`))

    let node = leaf
    while (node.keys.length > MAX_KEYS) {
      const mid = node.keys.length / 2
      const right: BPlusNode = { leaf: node.leaf, keys: node.keys.splice(mid), children: node.children.splice(mid + 1) }
      // A leaf keeps the number that goes up, as it holds the data. The others only show the way.
      const up = node.leaf ? right.keys[0] : right.keys.shift()!
      const above = way.pop()
      if (above) {
        above.node.keys.splice(above.i, 0, up)
        above.node.children.splice(above.i + 1, 0, right)
      } else {
        this.root = { leaf: false, keys: [up], children: [node, right] }
      }
      this.counts[0]++
      this.snap(
        up,
        node.leaf
          ? L(`叶子放不下 4 个数：分成两半，${up} 写到上面`, `Four are too many: split, and write ${up} above`)
          : L(`上面也放不下了：分成两半，${up} 再往上移`, `Too many here too: split it, and ${up} moves up`),
      )
      if (!above) return
      node = above.node
    }
  }

  remove(key: number) {
    const { way, leaf } = this.wayTo(key)
    leaf.keys = leaf.keys.filter((k) => k !== key)
    for (const { node } of way) {
      const i = node.keys.indexOf(key)
      if (i >= 0) node.keys[i] = leastOfBPlus(node.children[i + 1])
    }
    this.snap(null, L(`删除 ${key}`, `Delete ${key}`))
    for (const { node, i } of way.reverse()) this.refill(node, i)
    if (!this.root.leaf && this.root.keys.length === 0) {
      this.root = this.root.children[0]
      this.snap(null, L('根只剩一个孩子：去掉它，树矮了一层', 'The root has one child left: without it, the tree is one level lower'))
    }
  }

  private refill(node: BPlusNode, i: number) {
    const child = node.children[i]
    const least = child.leaf ? 2 : 1
    if (child.keys.length >= least) return
    const left = node.children[i - 1]
    const right = node.children[i + 1]
    const lent = (key: number, zh: string, en: string) => this.snap(key, L(`太空了：向${zh}边的兄弟借一个`, `Too empty: take one from the ${en}`))
    if (left && left.keys.length > least) {
      const key = left.keys.pop()!
      child.keys.unshift(child.leaf ? key : node.keys[i - 1])
      node.keys[i - 1] = key
      if (!child.leaf) child.children.unshift(left.children.pop()!)
      lent(child.keys[0], '左', 'left')
    } else if (right && right.keys.length > least) {
      const key = right.keys.shift()!
      child.keys.push(child.leaf ? key : node.keys[i])
      node.keys[i] = child.leaf ? right.keys[0] : key
      if (!child.leaf) child.children.push(right.children.shift()!)
      lent(child.keys.at(-1)!, '右', 'right')
    } else {
      const at = left ? i - 1 : i
      const [into, from] = [node.children[at], node.children[at + 1]]
      if (!into.leaf) into.keys.push(node.keys[at])
      into.keys.push(...from.keys)
      into.children.push(...from.children)
      node.keys.splice(at, 1)
      node.children.splice(at + 1, 1)
      this.counts[1]++
      this.snap(null, L('太空了，兄弟也没有多的：两个合并', 'Too empty, and none to spare: merge the two'))
    }
  }
}

interface TreeState {
  kind: TreeKind
  /** What was done, so that the other trees can show it too. */
  ops: { key: number; remove?: boolean }[]
}

const inserted = (keys: number[]): TreeState['ops'] => [...new Set(keys)].map((key) => ({ key }))

const defaultTree = (): TreeState => ({ kind: 'avl', ops: inserted([10, 20, 30, 40, 50, 25, 15, 5, 35, 45]) })

const isBPlus = (n: BinNode | BPlusNode): n is BPlusNode => 'keys' in n

const levelsOf = (n: BinNode | BPlusNode | null): number =>
  !n ? 0 : isBPlus(n) ? 1 + (n.leaf ? 0 : levelsOf(n.children[0])) : 1 + Math.max(levelsOf(n.left), levelsOf(n.right))

/** The numbers in a tree, from left to right. */
const keysOf = (n: BinNode | BPlusNode | null): number[] =>
  !n ? [] : isBPlus(n) ? (n.leaf ? n.keys : n.children.flatMap(keysOf)) : [...keysOf(n.left), n.val, ...keysOf(n.right)]

// ── 3. Heap, Trie, Union-Find ───────────────────────────────────────────────

/** Puts a number into a min-heap. Returns the places that it went through. */
function heapPush(heap: number[], value: number): number[] {
  heap.push(value)
  const way = [heap.length - 1]
  for (let i = way[0]; i > 0; ) {
    const above = (i - 1) >> 1
    if (heap[above] <= heap[i]) break
    ;[heap[above], heap[i]] = [heap[i], heap[above]]
    way.push((i = above))
  }
  return way
}

/** Takes the smallest number out. Returns the places that the last one went through, from the top. */
function heapPop(heap: number[]): number[] {
  const last = heap.pop()!
  if (heap.length === 0) return []
  heap[0] = last
  const way = [0]
  for (let i = 0; ; ) {
    const [left, right] = [2 * i + 1, 2 * i + 2]
    let least = i
    if (left < heap.length && heap[left] < heap[least]) least = left
    if (right < heap.length && heap[right] < heap[least]) least = right
    if (least === i) return way
    ;[heap[i], heap[least]] = [heap[least], heap[i]]
    way.push((i = least))
  }
}

function heapOf(numbers: number[]): number[] {
  const heap: number[] = []
  for (const n of numbers) heapPush(heap, n)
  return heap
}

interface TrieNode {
  char: string
  path: string
  isWord: boolean
  next: Map<string, TrieNode>
}

function trieOf(words: string[]): TrieNode {
  const root: TrieNode = { char: '', path: '', isWord: false, next: new Map() }
  for (const word of words) {
    let at = root
    for (const char of word) {
      if (!at.next.has(char)) at.next.set(char, { char, path: at.path + char, isWord: false, next: new Map() })
      at = at.next.get(char)!
    }
    at.isWord = true
  }
  return root
}

/** Union by rank. The compression makes every node on the way point to the root. */
class UnionFind {
  parent = [0, 1, 2, 3, 4, 5, 6, 7]
  rank = [0, 0, 0, 0, 0, 0, 0, 0]
  compress = true

  constructor(pairs: [number, number][] = []) {
    for (const [a, b] of pairs) this.union(a, b)
  }

  /** How far a node is from its root. */
  depth(x: number): number {
    return this.parent[x] === x ? 0 : 1 + this.depth(this.parent[x])
  }

  find(x: number): number {
    if (this.parent[x] === x) return x
    const root = this.find(this.parent[x])
    if (this.compress) this.parent[x] = root
    return root
  }

  union(a: number, b: number): { root: number; under: number } | null {
    const [ra, rb] = [this.find(a), this.find(b)]
    if (ra === rb) return null
    const [root, under] = this.rank[ra] < this.rank[rb] ? [rb, ra] : [ra, rb]
    if (this.rank[ra] === this.rank[rb]) this.rank[root]++
    this.parent[under] = root
    return { root, under }
  }
}

interface AuxState {
  kind: 'heap' | 'trie' | 'dsu'
  heap: number[]
  /** The places that changed in the last step. */
  moved: number[]
  words: string[]
  prefix: string
  sets: UnionFind
  pair: [number, number]
}

const WORDS = ['trie', 'tree', 'try', 'trace', 'track', 'algo', 'align']

const defaultAux = (): AuxState => ({
  kind: 'heap',
  heap: heapOf([15, 9, 7, 4, 22, 11, 18]),
  moved: [],
  words: [...WORDS],
  prefix: 'tr',
  sets: new UnionFind([[0, 1], [2, 3], [0, 2], [4, 5]]),
  pair: [3, 5],
})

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

/** Edges are known by their place in the list: two of them can join the same nodes. */
interface GraphStep {
  active: number
  done: Set<number>
  /** The queue, the stack, or the nodes that are next, in their order. */
  waiting: number[]
  edge: number
  tree: Set<number>
  path: Set<number>
  skipped: Set<number>
  /** The distance, or the number of edges that come in. */
  dist: Map<number, number>
  result: string
  note: string
}

const nodeName = (id: number) => String.fromCharCode(65 + (id % 26)) + (id >= 26 ? Math.floor(id / 26) : '')

/** A number with at most one decimal. */
const short = (n: number) => String(Math.round(n * 10) / 10)

const edgesByWeight = (edges: GEdge[]) => edges.map((_, i) => i).sort((a, b) => edges[a].w - edges[b].w)

/**
 * What is left to the goal at least, for A*. The straight line counts at the rate
 * of the cheapest edge: a guess that is too high would lead to a wrong path.
 */
function guessToGoal(nodes: GNode[], edges: GEdge[], goalId: number): Map<number, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const apart = (a?: GNode, b?: GNode) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0)
  const rates = edges.map((e) => e.w / apart(byId.get(e.u), byId.get(e.v))).filter(Number.isFinite)
  const rate = rates.length ? Math.min(...rates) : 0
  return new Map(nodes.map((n) => [n.id, rate * apart(n, byId.get(goalId))]))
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
  const adj = new Map<number, { to: number; w: number; edge: number }[]>(nodes.map((n) => [n.id, []]))
  edges.forEach((e, edge) => {
    adj.get(e.u)?.push({ to: e.v, w: e.w, edge })
    if (!directed) adj.get(e.v)?.push({ to: e.u, w: e.w, edge })
  })
  for (const list of adj.values()) list.sort((a, b) => a.to - b.to)

  const done = new Set<number>()
  const tree = new Set<number>()
  const path = new Set<number>()
  const skipped = new Set<number>()
  const dist = new Map<number, number>()
  const names = (ids: number[]) => ids.map(nodeName).join(' ')
  const push = (active: number, waiting: number[], result: string, note: string, edge = -1) => {
    steps.push({
      active,
      done: new Set(done),
      waiting: [...waiting],
      edge,
      tree: new Set(tree),
      path: new Set(path),
      skipped: new Set(skipped),
      dist: new Map(dist),
      result,
      note,
    })
  }

  if (algo === 'bfs' || algo === 'dfs') {
    const order: number[] = []
    dist.set(startId, 0)
    if (algo === 'bfs') {
      const queue = [startId]
      push(-1, queue, '', L(`起点 ${nodeName(startId)} 进队列`, `${nodeName(startId)}, the start, joins the queue`))
      while (queue.length > 0) {
        const u = queue.shift()!
        order.push(u)
        push(u, queue, names(order), L(`从队头取出 ${nodeName(u)}，访问它`, `Take ${nodeName(u)} from the queue and visit it`))
        for (const { to, edge } of adj.get(u) ?? []) {
          if (dist.has(to)) continue
          dist.set(to, dist.get(u)! + 1)
          tree.add(edge)
          queue.push(to)
          push(u, queue, names(order), L(`${nodeName(to)} 还没见过，排到队尾`, `${nodeName(to)} is new: it joins the queue`), edge)
        }
        done.add(u)
      }
    } else {
      const stack: number[] = []
      const visit = (u: number, by: number) => {
        stack.push(u)
        order.push(u)
        push(u, stack, names(order), L(`走到 ${nodeName(u)}，访问它`, `Go to ${nodeName(u)} and visit it`), by)
        for (const { to, edge } of adj.get(u) ?? []) {
          if (dist.has(to)) continue
          dist.set(to, dist.get(u)! + 1)
          tree.add(edge)
          visit(to, edge)
          push(u, stack, names(order), L(`${nodeName(to)} 走到头了，退回 ${nodeName(u)}`, `${nodeName(to)} is finished: back to ${nodeName(u)}`), edge)
        }
        done.add(u)
        stack.pop()
      }
      visit(startId, -1)
    }
    const missed = nodes.filter((n) => !dist.has(n.id)).map((n) => n.id)
    push(-1, [], names(order), missed.length ? L(`结束，走不到 ${names(missed)}`, `Finished. No way to ${names(missed)}`) : L('所有点都访问过了', 'Every node is visited'))
    return steps
  }

  if (algo === 'dijkstra' || algo === 'astar') {
    const by = new Map<number, { from: number; edge: number }>()
    for (const n of nodes) dist.set(n.id, Infinity)
    dist.set(startId, 0)
    const guess = algo === 'astar' ? guessToGoal(nodes, edges, goalId) : new Map<number, number>()
    const total = (id: number) => dist.get(id)! + (guess.get(id) ?? 0)

    const open = new Set([startId])
    push(-1, [...open], '', L(`${nodeName(startId)} 的距离是 0，其他点还不知道`, `The distance of ${nodeName(startId)} is 0, the others are unknown`))
    while (open.size > 0) {
      const best = [...open].reduce((a, b) => (total(b) < total(a) ? b : a))
      open.delete(best)
      done.add(best)
      if (by.has(best)) tree.add(by.get(best)!.edge)
      push(
        best,
        [...open],
        '',
        algo === 'astar'
          ? L(`${nodeName(best)} 的合计最小（${short(total(best))}），确定它`, `${nodeName(best)} has the least total (${short(total(best))}): it is settled`)
          : L(`${nodeName(best)} 最近（${dist.get(best)}），确定它`, `${nodeName(best)} is the nearest (${dist.get(best)}): it is settled`),
        by.get(best)?.edge,
      )
      if (algo === 'astar' && best === goalId) break

      for (const { to, w, edge } of adj.get(best) ?? []) {
        const old = dist.get(to)!
        const next = dist.get(best)! + w
        if (done.has(to) || next >= old) continue
        dist.set(to, next)
        by.set(to, { from: best, edge })
        open.add(to)
        push(
          best,
          [...open],
          '',
          Number.isFinite(old)
            ? L(`经过 ${nodeName(best)} 到 ${nodeName(to)} 只要 ${next}，比 ${old} 近`, `By ${nodeName(best)}, ${nodeName(to)} is at ${next} and not ${old}`)
            : L(`经过 ${nodeName(best)} 到 ${nodeName(to)} 要 ${next}`, `By ${nodeName(best)}, ${nodeName(to)} is at ${next}`),
          edge,
        )
      }
    }

    const route = [goalId]
    for (let step = by.get(goalId); step; step = by.get(step.from)) {
      path.add(step.edge)
      route.unshift(step.from)
    }
    const far = dist.get(goalId)!
    push(
      goalId,
      [...open],
      Number.isFinite(far) ? names(route).replaceAll(' ', ' → ') : L('没有', 'None'),
      Number.isFinite(far)
        ? L(`${nodeName(startId)} 到 ${nodeName(goalId)} 最短是 ${far}`, `The shortest way from ${nodeName(startId)} to ${nodeName(goalId)} is ${far}`)
        : L(`从 ${nodeName(startId)} 走不到 ${nodeName(goalId)}`, `There is no way from ${nodeName(startId)} to ${nodeName(goalId)}`),
    )
    return steps
  }

  if (algo === 'topo') {
    for (const n of nodes) dist.set(n.id, 0)
    for (const e of edges) dist.set(e.v, dist.get(e.v)! + 1)
    const ready = nodes.filter((n) => dist.get(n.id) === 0).map((n) => n.id)
    const order: number[] = []
    push(-1, ready, '', ready.length ? L(`没有边指向 ${names(ready)}，可以先输出`, `No edge leads to ${names(ready)}: it can go first`) : L('每个点都有边指向它', 'Edges lead to every node'))
    while (ready.length > 0) {
      const u = ready.shift()!
      order.push(u)
      done.add(u)
      push(u, ready, names(order), L(`输出 ${nodeName(u)}，再去掉它的边`, `Put out ${nodeName(u)}, then drop its edges`))
      for (const { to, edge } of adj.get(u) ?? []) {
        const left = dist.get(to)! - 1
        dist.set(to, left)
        tree.add(edge)
        if (left === 0) ready.push(to)
        push(u, ready, names(order), left ? L(`${nodeName(to)} 的入度减到 ${left}`, `${nodeName(to)} has ${left} left`) : L(`${nodeName(to)} 的入度减到 0，可以输出了`, `${nodeName(to)} has none left: it is ready`), edge)
      }
    }
    const left = nodes.filter((n) => !done.has(n.id)).map((n) => n.id)
    push(-1, [], names(order), left.length ? L(`${names(left)} 排不出来：图里有环`, `${names(left)} cannot be put in order: there is a cycle`) : L('排好了，每条边都从前指向后', 'In order: every edge leads forward'))
    return steps
  }

  // Kruskal
  const parent = new Map(nodes.map((n) => [n.id, n.id]))
  const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!))
  let sum = 0
  push(-1, [], '0', L('边按权从小到大排好', 'The edges are sorted by weight'))
  for (const i of edgesByWeight(edges)) {
    const { u, v, w } = edges[i]
    const name = `${nodeName(u)}–${nodeName(v)}`
    if (find(u) !== find(v)) {
      parent.set(find(u), find(v))
      done.add(u).add(v)
      path.add(i)
      sum += w
      push(-1, [u, v], String(sum), L(`选 ${name}：两边还没连上`, `Take ${name}: its ends are not joined yet`), i)
    } else {
      skipped.add(i)
      push(-1, [u, v], String(sum), L(`跳过 ${name}：会成环`, `Skip ${name}: it would close a cycle`), i)
    }
  }
  const parts = nodes.length - path.size
  push(-1, [], String(sum), parts === 1 ? L(`最小生成树的总权重是 ${sum}`, `The tree weighs ${sum}`) : L(`图不连通，得到 ${parts} 棵树，总权重 ${sum}`, `The graph is in ${parts} parts: ${parts} trees that weigh ${sum}`))
  return steps
}

interface GraphState {
  nodes: GNode[]
  edges: GEdge[]
  directed: boolean
  algo: GraphAlgo
  start: number
  goal: number
  weight: number
}

function makeGraph(points: [x: number, y: number][], edges: [u: number, v: number, w: number][]): Pick<GraphState, 'nodes' | 'edges' | 'start' | 'goal'> {
  return {
    nodes: points.map(([x, y], id) => ({ id, label: nodeName(id), x, y })),
    edges: edges.map(([u, v, w]) => ({ u, v, w })),
    start: 0,
    goal: points.length - 1,
  }
}

const defaultGraph = (): GraphState => ({
  ...makeGraph(
    [[0, 150], [140, 10], [140, 290], [310, 20], [310, 280], [450, 150]],
    [[0, 1, 4], [0, 2, 2], [1, 2, 1], [1, 3, 5], [2, 4, 7], [2, 3, 3], [3, 5, 2], [4, 5, 3], [3, 4, 1]],
  ),
  directed: false,
  algo: 'dijkstra',
  weight: 4,
})

// ── 5. DP State Transition Engine ───────────────────────────────────────────

type DpKind = 'knapsack' | 'lcs' | 'edit'
type Cell = [row: number, column: number]

interface DpState {
  kind: DpKind
  a: string
  b: string
}

const defaultDp = (): DpState => ({ kind: 'lcs', a: 'ABCBDAB', b: 'BDCABA' })

interface DpStep {
  table: (number | null)[][]
  now: Cell | null
  from: Cell[]
  way: Cell[]
  note: string
}

interface DpRun {
  corner: string
  rows: { name: string; about?: string }[]
  columns: string[]
  steps: DpStep[]
  answer: { name: string; value: string }[]
}

const ITEMS = [
  { name: 'A', w: 2, v: 3 },
  { name: 'B', w: 3, v: 4 },
  { name: 'C', w: 4, v: 5 },
  { name: 'D', w: 5, v: 8 },
]
const CAPACITY = 8

function buildDp({ kind, a: textA, b: textB }: DpState): DpRun {
  const steps: DpStep[] = []
  const [a, b] = [textA, textB].map((text) => Array.from(text).slice(0, 9))
  const [height, width] = kind === 'knapsack' ? [ITEMS.length, CAPACITY] : [a.length, b.length]
  const dp: (number | null)[][] = Array.from({ length: height + 1 }, (_, i) =>
    Array.from({ length: width + 1 }, (_, j) => (i && j ? null : kind === 'edit' ? i + j : 0)),
  )
  const at = (i: number, j: number) => dp[i][j]!
  const way: Cell[] = []
  const push = (now: Cell | null, from: Cell[], note: string) => steps.push({ table: dp.map((row) => [...row]), now, from, way: [...way], note })
  const goBack = (i: number, j: number, note: string) => {
    way.push([i, j])
    push(null, [], note)
  }
  const none = L('空', 'None')

  if (kind === 'knapsack') {
    push(null, [], L('没有物品，或者没有容量：价值都是 0', 'No items or no capacity: worth 0'))
    for (let i = 1; i <= height; i++) {
      const { name, w, v } = ITEMS[i - 1]
      for (let j = 1; j <= width; j++) {
        const skip = at(i - 1, j)
        if (j < w) {
          dp[i][j] = skip
          push([i, j], [[i - 1, j]], L(`${name} 重 ${w}，放不下：和上面一样是 ${skip}`, `${name} weighs ${w}, too much: ${skip}, as above`))
          continue
        }
        const take = at(i - 1, j - w) + v
        dp[i][j] = Math.max(skip, take)
        push(
          [i, j],
          [[i - 1, j], [i - 1, j - w]],
          take > skip
            ? L(`拿 ${name}：${v} + 剩下容量的 ${take - v} = ${take}`, `Take ${name}: ${v} + ${take - v} for the rest = ${take}`)
            : L(`不拿 ${name}：上面的 ${skip} 不比 ${take} 差`, `Leave ${name}: ${skip} from above is no worse than ${take}`),
        )
      }
    }
    const taken: string[] = []
    let j = width
    for (let i = height; i > 0; i--) {
      const { name, w } = ITEMS[i - 1]
      if (at(i, j) === at(i - 1, j)) {
        goBack(i, j, L(`和上面一样：没拿 ${name}`, `The same as above: ${name} was left`))
        continue
      }
      goBack(i, j, L(`和上面不同：拿了 ${name}，容量剩 ${j - w}`, `Not the same as above: ${name} was taken, which leaves ${j - w}`))
      taken.unshift(name)
      j -= w
    }
    goBack(0, j, L(`最多值 ${at(height, width)}`, `Worth ${at(height, width)} at most`))
    return {
      corner: L('容量', 'Capacity'),
      rows: [{ name: none }, ...ITEMS.map(({ name, w, v }) => ({ name, about: L(`重\u00a0${w}，值\u00a0${v}`, `weight\u00a0${w}, worth\u00a0${v}`) }))],
      columns: dp[0].map((_, i) => String(i)),
      steps,
      answer: [
        { name: L('最大价值', 'Greatest worth'), value: String(at(height, width)) },
        { name: L('拿的物品', 'Items taken'), value: taken.join(' ') || none },
      ],
    }
  }

  const texts = { corner: '', rows: [none, ...a].map((name) => ({ name })), columns: [none, ...b], steps }

  if (kind === 'lcs') {
    push(null, [], L('有一边是空的：没有公共的字，都是 0', 'One side is empty: nothing in common, so 0'))
    for (let i = 1; i <= height; i++) {
      for (let j = 1; j <= width; j++) {
        if (a[i - 1] === b[j - 1]) {
          dp[i][j] = at(i - 1, j - 1) + 1
          push([i, j], [[i - 1, j - 1]], L(`都是 ${a[i - 1]}：左上的 ${at(i - 1, j - 1)} 加 1`, `Both are ${a[i - 1]}: 1 more than ${at(i - 1, j - 1)}`))
        } else {
          dp[i][j] = Math.max(at(i - 1, j), at(i, j - 1))
          push([i, j], [[i - 1, j], [i, j - 1]], L(`${a[i - 1]} 和 ${b[j - 1]} 不同：取上面和左边较大的 ${dp[i][j]}`, `${a[i - 1]} is not ${b[j - 1]}: the larger of above and left, ${dp[i][j]}`))
        }
      }
    }
    let [i, j] = [height, width]
    let common = ''
    while (i > 0 && j > 0) {
      if (a[i - 1] === b[j - 1]) {
        goBack(i, j, L(`都是 ${a[i - 1]}：记下它，往左上走`, `Both are ${a[i - 1]}: note it, and go up left`))
        common = a[i - 1] + common
        i--
        j--
      } else if (at(i - 1, j) >= at(i, j - 1)) {
        goBack(i, j, L('不同：上面不比左边小，往上走', 'Not the same: above is no smaller, go up'))
        i--
      } else {
        goBack(i, j, L('不同：左边更大，往左走', 'Not the same: left is larger, go left'))
        j--
      }
    }
    goBack(i, j, L(`最长公共子序列是 ${common || none}`, `The longest in common: ${common || none}`))
    return {
      ...texts,
      answer: [
        { name: L('最长公共子序列', 'Longest common subsequence'), value: common || none },
        { name: L('长度', 'Length'), value: String(at(height, width)) },
      ],
    }
  }

  push(null, [], L('有一边是空的：有几个字就要改几次', 'One side is empty: one edit for each letter'))
  for (let i = 1; i <= height; i++) {
    for (let j = 1; j <= width; j++) {
      const from: Cell[] = [[i - 1, j - 1], [i - 1, j], [i, j - 1]]
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = at(i - 1, j - 1)
        push([i, j], from.slice(0, 1), L(`都是 ${a[i - 1]}，不用改：和左上一样是 ${dp[i][j]}`, `Both are ${a[i - 1]}, no edit: ${dp[i][j]}, as up left`))
        continue
      }
      const [replace, remove, add] = from.map(([r, c]) => at(r, c) + 1)
      dp[i][j] = Math.min(replace, remove, add)
      push([i, j], from, L(`取最小的：替换 ${replace}，删除 ${remove}，插入 ${add}`, `The least of: replace ${replace}, delete ${remove}, insert ${add}`))
    }
  }
  const edits: string[] = []
  let [i, j] = [height, width]
  while (i > 0 || j > 0) {
    const same = i > 0 && j > 0 && a[i - 1] === b[j - 1]
    if (i > 0 && j > 0 && at(i, j) === at(i - 1, j - 1) + (same ? 0 : 1)) {
      const edit = `${a[i - 1]} → ${b[j - 1]}`
      goBack(i, j, same ? L(`往左上走：${a[i - 1]} 不用改`, `Up left: ${a[i - 1]} stays`) : L(`往左上走，加了 1：替换 ${edit}`, `Up left, 1 more: replace ${edit}`))
      if (!same) edits.unshift(edit)
      i--
      j--
    } else if (i > 0 && at(i, j) === at(i - 1, j) + 1) {
      goBack(i, j, L(`往上走：删除 ${a[i - 1]}`, `Up: delete ${a[i - 1]}`))
      edits.unshift(L(`删 ${a[i - 1]}`, `delete ${a[i - 1]}`))
      i--
    } else {
      goBack(i, j, L(`往左走：插入 ${b[j - 1]}`, `Left: insert ${b[j - 1]}`))
      edits.unshift(L(`加 ${b[j - 1]}`, `insert ${b[j - 1]}`))
      j--
    }
  }
  goBack(0, 0, L(`最少改 ${at(height, width)} 次`, `${at(height, width)} edits at least`))
  return {
    ...texts,
    answer: [
      { name: L('编辑距离', 'Edit distance'), value: String(at(height, width)) },
      { name: L('怎么改', 'Edits'), value: edits.join(L('，', ', ')) || L('不用改', 'None') },
    ],
  }
}

// ── 6. Measurements ─────────────────────────────────────────────────────────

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
  return arr
}

/** Does something a number of times. The result only keeps the compiler from dropping the work. */
type Job = (times: number) => number

type BenchId = 'hash' | 'binary' | 'scan' | 'merge' | 'insertion'

const BENCH: Record<BenchId, { growth: string; color: 'success' | 'primary' | 'tertiary' | 'warning' | 'error'; prepare: (data: number[]) => Job }> = {
  hash: {
    growth: 'O(1)',
    color: 'success',
    prepare: (data) => {
      const map = new Map(data.map((value, i) => [value, i]))
      return (times) => {
        let sum = 0
        for (let t = 0; t < times; t++) sum += map.get(data[t % data.length])!
        return sum
      }
    },
  },
  binary: {
    growth: 'O(log N)',
    color: 'primary',
    prepare: (data) => {
      const sorted = [...data].sort((a, b) => a - b)
      return (times) => {
        let sum = 0
        for (let t = 0; t < times; t++) {
          const target = data[t % data.length]
          let lo = 0
          let hi = sorted.length - 1
          while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (sorted[mid] < target) lo = mid + 1
            else hi = mid
          }
          sum += lo
        }
        return sum
      }
    },
  },
  scan: {
    growth: 'O(N)',
    color: 'tertiary',
    // For a number that is not there, so that all of them are looked at.
    prepare: (data) => (times) => {
      let sum = 0
      for (let t = 0; t < times; t++) {
        let i = 0
        while (i < data.length && data[i] !== -1 - t) i++
        sum += i
      }
      return sum
    },
  },
  merge: {
    growth: 'O(N log N)',
    color: 'warning',
    prepare: (data) => (times) => {
      let sum = 0
      for (let t = 0; t < times; t++) sum += mergeSort(data)[0]
      return sum
    },
  },
  insertion: {
    growth: 'O(N²)',
    color: 'error',
    prepare: (data) => (times) => {
      let sum = 0
      for (let t = 0; t < times; t++) sum += insertionSort([...data])[0]
      return sum
    },
  },
}

const BENCH_IDS = Object.keys(BENCH) as BenchId[]
const BENCH_SIZES = [100, 250, 500, 1000, 2000, 3500]

/** The least that the clock of the browser moves, in milliseconds. */
function clockTick(): number {
  let least = Infinity
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    let now = start
    while (now === start) now = performance.now()
    least = Math.min(least, now - start)
  }
  return least
}

let sink = 0

/** The milliseconds for one time. The job is repeated until it takes `enough` for the clock, and the best of three counts. */
function timeOf(job: Job, enough: number): number {
  const spend = (times: number) => {
    const start = performance.now()
    sink += job(times)
    return performance.now() - start
  }
  let times = 1
  let spent = spend(times)
  while (spent < enough) spent = spend((times *= 2))
  return Math.min(spent, spend(times), spend(times)) / times
}

interface BenchState {
  log: boolean
  hidden: Set<BenchId>
  /** For each size, the milliseconds of each. */
  times: Record<BenchId, number>[]
  tick: number
}

const defaultBench = (): BenchState => ({ log: false, hidden: new Set(), times: [], tick: 0 })

// ── Drawing ─────────────────────────────────────────────────────────────────

interface Spot {
  x: number
  y: number
}

function line(c: CanvasRenderingContext2D, from: Spot, to: Spot, color: string, width: number) {
  c.strokeStyle = color
  c.lineWidth = width
  c.beginPath()
  c.moveTo(from.x, from.y)
  c.lineTo(to.x, to.y)
  c.stroke()
}

/** A node of a graph or a tree. The caller has set the text to be centred. */
function disc(c: CanvasRenderingContext2D, x: number, y: number, radius: number, label: string, fill: string, line: string, ink: string) {
  c.beginPath()
  c.arc(x, y, radius, 0, Math.PI * 2)
  c.fillStyle = fill
  c.fill()
  c.strokeStyle = line
  c.lineWidth = 1.6
  c.stroke()
  c.fillStyle = ink
  c.font = resolveCanvasFont('mono', Math.max(12, Math.min(16, Math.round(radius * 0.72))), 600)
  c.fillText(label, x, y + 1, radius * 2 - 3)
}

/** Places trees beside each other: each leaf has a column, and a parent is in the middle of its children. */
function placeForest<T>(roots: T[], under: (n: T) => T[], width: number, height: number, minLevels = 1) {
  const spots = new Map<T, Spot>()
  let columns = 0
  let levels = minLevels
  const place = (n: T, depth: number): number => {
    levels = Math.max(levels, depth + 1)
    const below = under(n).map((child) => place(child, depth + 1))
    const x = below.length ? (below[0] + below.at(-1)!) / 2 : columns++
    spots.set(n, { x, y: depth })
    return x
  }
  for (const root of roots) place(root, 0)
  const level = Math.min(100, (height - 64) / Math.max(1, levels - 1))
  const column = Math.min(110, (width - 16) / columns)
  for (const spot of spots.values()) {
    spot.x = width / 2 + (spot.x - (columns - 1) / 2) * column
    spot.y = (height - level * (levels - 1)) / 2 + spot.y * level
  }
  return { spots, columns, radius: Math.max(12, Math.min(22, column / 2 - 5, level * 0.32)) }
}

/** A picture that is scrolled sideways once its `min-width` is more than the page has. */
const wide = (pic: Picture) => el('div', { class: 'lab-dsa-wide' }, [pic.node])

// ── Fields ──────────────────────────────────────────────────────────────────

const numberInput = (value: number, onEnter: () => void) => {
  const input = el('input', { class: 'mdr-input lab-input-sm mdr-mono lab-dsa-number', type: 'number', min: -999, max: 999, value })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) onEnter()
  })
  return input
}

const readNumber = (input: HTMLInputElement): number | null => {
  const n = Number(input.value)
  return input.value.trim() && Number.isInteger(n) && Math.abs(n) <= 999 ? n : null
}

const NEEDS_NUMBER = () => L('请填 −999 到 999 的整数', 'Enter a whole number from −999 to 999')

/** Puts a number that is not there yet into the field, for the next click. */
const suggest = (input: HTMLInputElement, used: number[]) => {
  const free = Array.from({ length: 99 }, (_, i) => i + 1).filter((n) => !used.includes(n))
  if (free.length) input.value = String(free[Math.floor(Math.random() * free.length)])
  if (document.activeElement === input) input.select()
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const dsaModule: LabModuleDefinition = {
  id: 'dsa',
  titleEn: 'Algorithms',
  titleZh: '数据结构与算法',
  aliases: ['dsa', 'hash', 'avl', 'rb', 'btree', 'bplus', 'heap', 'trie', 'dsu', 'graph', 'dijkstra', 'astar', 'dp', 'bench'],
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: DsaSub = 'graph'
    if (ctx.initialSub === 'hash' || ctx.initialSub === 'trees' || ctx.initialSub === 'aux' || ctx.initialSub === 'dp' || ctx.initialSub === 'bench') activeSub = ctx.initialSub

    const body = ctx.container
    let hash = defaultHash()
    let tree = defaultTree()
    let aux = defaultAux()
    let graph = defaultGraph()
    let dp = defaultDp()
    let bench = defaultBench()

    // A link brings numbers to put in, or the name of a variant.
    const link = (ctx.initialInput ?? '').trim().toLowerCase()
    const numbers = /^[-\d\s,，]+$/.test(link) ? (link.match(/-?\d+/g) ?? []).map(Number).filter((n) => Math.abs(n) <= 999).slice(0, 31) : []
    if (activeSub === 'graph') {
      const algo = (['bfs', 'dfs', 'dijkstra', 'astar', 'topo', 'kruskal'] as const).find((id) => link === id)
      if (algo) graph.algo = algo
    } else if (activeSub === 'dp') {
      const kind = (['knapsack', 'lcs', 'edit'] as const).find((id) => link.startsWith(id))
      if (kind) dp.kind = kind
    } else if (activeSub === 'trees') {
      if (numbers.length) tree.ops = inserted(numbers)
      else if (link === 'rb') tree.kind = 'rb'
      else if (link === 'btree' || link === 'bplus') tree.kind = 'bplus'
    } else if (activeSub === 'aux') {
      if (numbers.length) aux.heap = heapOf(numbers)
      else if (link === 'trie' || link === 'dsu') aux.kind = link
    } else if (activeSub === 'hash' && numbers.length) {
      hash = new HashTableSim('linear', 0.7, numbers)
    }

    /** Shows the first step of a change, and plays the others. */
    const follow = (from: number, total: number, show: (index: number) => void) => {
      show(from)
      if (from < total - 1) ctx.timeline.play()
    }

    const render = () => {
      ctx.timeline.clear()
      ;({ graph: renderGraph, trees: renderTrees, hash: renderHash, aux: renderAux, dp: renderDp, bench: renderBench })[activeSub]()
    }

    // ── 1. Hash Table UI ──────────────────────────────────────────────────
    const renderHash = () => {
      const message = status('', 'warn')
      const slots = el('div', { class: 'lab-dsa-slots' })
      const results = el('div')
      const modes: [HashMode, string][] = [
        ['linear', L('线性探测', 'Linear probing')],
        ['quadratic', L('平方探测', 'Quadratic probing')],
        ['chaining', L('链地址法', 'Chaining')],
      ]

      const show = (index: number) => {
        const { history, threshold, mode } = hash
        const at = Math.max(0, Math.min(index, history.length - 1))
        const snap = history[at]
        ctx.timeline.update({ total: history.length, current: at, label: snap.note })
        slots.replaceChildren(
          ...snap.slots.map((slot, i) => {
            const chain = snap.chains[i]
            const text = mode === 'chaining' ? chain.join(' → ') : slot === GONE ? L('已删', 'Deleted') : String(slot ?? '')
            const kind = i === snap.at ? 'is-here' : snap.tried.includes(i) ? 'is-tried' : slot === GONE ? 'is-gone' : undefined
            return el('div', { class: kind }, [el('small', { text: String(i) }), el('span', { text })])
          }),
        )
        const load = snap.size / snap.cap
        results.replaceChildren(
          facts([
            { name: L('装填因子', 'Load factor'), value: `${snap.size} / ${snap.cap} = ${load.toFixed(2)}`, tone: load > threshold ? 'bad' : undefined },
            { name: L('冲突', 'Collisions'), value: L(`${snap.collisions} 次`, String(snap.collisions)) },
            {
              name: mode === 'chaining' ? L('找到的槽', 'Slot') : L('依次看过的槽', 'Slots tried'),
              value: snap.tried.join(' → ') || '–',
            },
          ]),
        )
      }
      /** After a change: shows the step `from`, or the last one. */
      const run = (from = hash.history.length - 1) => {
        ctx.timeline.bind({ total: hash.history.length, current: from, onSeek: show })
        follow(from, hash.history.length, show)
      }
      const build = (mode: HashMode, threshold: number, keys: Iterable<number>) => {
        hash = new HashTableSim(mode, threshold, keys)
        message.textContent = ''
        run()
      }
      const apply = (what: 'insert' | 'delete') => {
        const key = readNumber(input)
        message.textContent = key === null ? NEEDS_NUMBER() : ''
        if (key === null) return
        const before = hash.history.length
        hash[what](key)
        run(before)
        if (what === 'insert') suggest(input, [...hash.keys])
      }
      const input = numberInput(0, () => apply('insert'))
      suggest(input, [...hash.keys])

      const way = L('冲突时', 'On collision')
      body.replaceChildren(
        form(
          field(L('键', 'Key'), input),
          button(L('插入', 'Insert'), () => apply('insert'), 'filled'),
          button(L('删除', 'Delete'), () => apply('delete')),
          examples([
            ['12、19、26、5、33', () => build(hash.mode, hash.threshold, [12, 19, 26, 5, 33])],
            [L('都去 3 号槽：3、10、17、24', 'All to slot 3: 3, 10, 17, 24'), () => build(hash.mode, hash.threshold, [3, 10, 17, 24])],
            [
              L('再加 5 个随机的键', '5 more keys at random'),
              () => {
                for (let i = 0; i < 5; i++) {
                  suggest(input, [...hash.keys])
                  hash.insert(Number(input.value))
                }
                suggest(input, [...hash.keys])
                run()
              },
            ],
            [L('空表', 'Empty table'), () => build(hash.mode, hash.threshold, [])],
          ]),
          message,
          gap(),
          field(way, choice(way, modes, hash.mode, (mode) => build(mode, hash.threshold, hash.keys))),
          field(L('扩容阈值', 'Grow above'), select([['0.5', '0.5'], ['0.7', '0.7'], ['0.85', '0.85']], String(hash.threshold), (threshold) => build(hash.mode, Number(threshold), hash.keys))),
        ),
        panel(slots, results),
      )
      run()
    }

    // ── 2. Balanced Trees UI (AVL / RB / B+) ──────────────────────────────
    const renderTrees = () => {
      const kindName = L('树', 'Tree')
      const message = status('', 'warn')
      const results = el('div')
      let steps: TreeStep<BinNode | BPlusNode | null>[] = []
      let at = 0
      let levels = 1

      const pic = picture(L('树', 'The tree'), 320, (c, w, h) => {
        const { root, marked } = steps[at]
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        const margin = tree.kind === 'bplus' ? 14 : 36
        const level = Math.min(120, (h - 2 * margin) / Math.max(1, levels - 1))
        const top = (h - level * (levels - 1)) / 2

        if (tree.kind === 'bplus') {
          const leaves: BPlusNode[] = []
          const collect = (n: BPlusNode) => (n.leaf ? leaves.push(n) : n.children.forEach(collect))
          collect(root as BPlusNode)
          const count = leaves.reduce((sum, n) => sum + n.keys.length, 0)
          const space = Math.max(14, Math.min(44, (w - 2 * margin) / (5 * leaves.length)))
          const cell = Math.min(50, (w - 2 * margin - space * (leaves.length - 1)) / Math.max(1, count))
          const tall = Math.min(42, level * 0.5)
          let left = (w - cell * count - space * (leaves.length - 1)) / 2

          /** Draws the children first, and returns where the middle is. */
          const draw = (n: BPlusNode, depth: number): number => {
            const y = top + depth * level
            const width = Math.max(1, n.keys.length) * cell
            const below = n.children.map((child) => draw(child, depth + 1))
            const x = n.leaf ? left + width / 2 : (below[0] + below.at(-1)!) / 2
            const start = x - width / 2
            if (n.leaf) {
              if (n !== leaves[0]) {
                c.strokeStyle = pal.tertiary
                c.lineWidth = 1.6
                c.beginPath()
                c.moveTo(start - space + 2, y)
                c.lineTo(start - 2, y)
                c.moveTo(start - 6, y - 4)
                c.lineTo(start - 2, y)
                c.lineTo(start - 6, y + 4)
                c.stroke()
              }
              left += width + space
            }
            below.forEach((middle, i) => line(c, { x: start + i * cell, y: y + tall / 2 }, { x: middle, y: y + level - tall / 2 }, pal.outline, 1.4))
            c.beginPath()
            c.roundRect(start, y - tall / 2, width, tall, 8)
            c.fillStyle = n.leaf ? pal.secondaryContainer : pal.surfaceHigh
            c.fill()
            const wrong = n.keys.length > MAX_KEYS || (n.leaf && n !== root && n.keys.length < 2)
            n.keys.forEach((key, i) => {
              if (key === marked) {
                c.fillStyle = pal.primary
                c.beginPath()
                c.roundRect(start + i * cell + 2, y - tall / 2 + 2, cell - 4, tall - 4, 6)
                c.fill()
              }
              c.fillStyle = key === marked ? pal.onPrimary : pal.onSurface
              c.font = resolveCanvasFont('mono', Math.max(12, Math.min(16, cell * 0.4)), 600)
              c.fillText(String(key), start + (i + 0.5) * cell, y + 1, cell - 3)
            })
            c.strokeStyle = wrong ? pal.error : pal.outline
            c.lineWidth = wrong ? 2.4 : 1.4
            c.beginPath()
            c.roundRect(start, y - tall / 2, width, tall, 8)
            c.stroke()
            return x
          }
          draw(root as BPlusNode, 0)
          return
        }

        // Each number has a column of its own, in their order: nothing can overlap.
        const spots: { node: BinNode; column: number; depth: number; side: 1 | -1 }[] = []
        const visit = (n: BinNode | null, depth: number, side: 1 | -1) => {
          if (!n) return
          visit(n.left, depth + 1, -1)
          spots.push({ node: n, column: spots.length, depth, side })
          visit(n.right, depth + 1, 1)
        }
        visit(root as BinNode | null, 0, 1)
        const column = Math.min(96, (w - 2 * margin) / Math.max(1, spots.length - 1))
        const x = (i: number) => w / 2 + (i - (spots.length - 1) / 2) * column
        const y = (depth: number) => top + depth * level
        const radius = Math.max(12, Math.min(24, column * 0.7, level * 0.3))
        for (const { node, column: i, depth } of spots) {
          for (const child of [node.left, node.right]) {
            if (child) line(c, { x: x(i), y: y(depth) }, { x: x(spots.findIndex((s) => s.node === child)), y: y(depth + 1) }, pal.outline, 1.4)
          }
        }
        for (const { node, column: i, depth, side } of spots) {
          const isMarked = node.val === marked
          if (tree.kind === 'rb') {
            // They are called red and black, so they are, in both themes.
            disc(c, x(i), y(depth), radius, String(node.val), node.color === 'R' ? '#c5221f' : '#1f1f1f', pal.outline, '#fff')
            if (!isMarked) continue
            c.beginPath()
            c.arc(x(i), y(depth), radius + 4, 0, Math.PI * 2)
            c.strokeStyle = pal.primary
            c.lineWidth = 2.6
            c.stroke()
          } else {
            const [fill, edge, ink] = isMarked ? [pal.primary, pal.primary, pal.onPrimary] : [pal.surfaceHigh, pal.outline, pal.onSurface]
            disc(c, x(i), y(depth), radius, String(node.val), fill, edge, ink)
            const lean = levelsOf(node.left) - levelsOf(node.right)
            c.font = resolveCanvasFont('mono', 12, Math.abs(lean) > 1 ? 700 : 400)
            c.fillStyle = Math.abs(lean) > 1 ? pal.error : pal.onSurfaceVariant
            // On the side where no line goes up
            c.textAlign = side > 0 ? 'left' : 'right'
            c.fillText(lean > 0 ? `+${lean}` : String(lean).replace('-', '−'), x(i) + side * (radius * 0.8 + 2), y(depth) - radius * 0.8 - 3)
            c.textAlign = 'center'
          }
        }
      })

      const show = (index: number) => {
        at = Math.max(0, Math.min(index, steps.length - 1))
        const { root, counts, note: label } = steps[at]
        ctx.timeline.update({ total: steps.length, current: at, label })
        results.replaceChildren(
          facts([
            { name: L('数', 'Numbers'), value: String(keysOf(root).length) },
            { name: L('层数', 'Levels'), value: String(keysOf(root).length ? levelsOf(root) : 0) },
            { name: tree.kind === 'bplus' ? L('分裂', 'Splits') : L('旋转', 'Turns'), value: L(`${counts[0]} 次`, String(counts[0])) },
            ...(tree.kind === 'avl' ? [] : [{ name: tree.kind === 'rb' ? L('变色', 'Colour changes') : L('合并', 'Merges'), value: L(`${counts[1]} 次`, String(counts[1])) }]),
          ]),
        )
        pic.draw()
      }

      const run = () => {
        const sim = tree.kind === 'bplus' ? new BPlusTree() : new BinaryTree(tree.kind)
        for (const { key, remove } of tree.ops) sim[remove ? 'remove' : 'insert'](key)
        steps = sim.steps
        levels = Math.max(...steps.map((step) => levelsOf(step.root)))
        const most = Math.max(...steps.map((step) => keysOf(step.root).length))
        pic.node.style.minWidth = tree.kind === 'bplus' ? `${28 + most * 26}px` : `${72 + most * 18}px`
        ctx.timeline.bind({ total: steps.length, current: steps.length - 1, onSeek: show })
        show(steps.length - 1)
      }
      const use = (ops: TreeState['ops']) => {
        tree.ops = ops
        message.textContent = ''
        run()
      }
      /** Adds one operation, and plays the steps that it takes. */
      const apply = (remove: boolean) => {
        const keys = keysOf(steps.at(-1)!.root)
        const key = readNumber(input)
        message.textContent =
          key === null
            ? NEEDS_NUMBER()
            : !remove && keys.includes(key)
              ? L(`${key} 已经在树里`, `${key} is in the tree already`)
              : remove && !keys.includes(key)
                ? L(`树里没有 ${key}`, `${key} is not in the tree`)
                : !remove && keys.length >= 31
                  ? L('最多放 31 个数', 'There is room for 31 numbers')
                  : ''
        if (key === null || message.textContent) return
        const before = steps.length
        tree.ops.push({ key, remove })
        run()
        if (!remove) suggest(input, keysOf(steps.at(-1)!.root))
        follow(before, steps.length, show)
      }
      const input = numberInput(0, () => apply(false))

      body.replaceChildren(
        form(
          choice(kindName, [['avl', L('AVL 树', 'AVL')], ['rb', L('红黑树', 'Red-black')], ['bplus', L('B+ 树', 'B+')]], tree.kind, (kind) => {
            tree.kind = kind
            run()
          }),
          field(L('数', 'Number'), input),
          button(L('插入', 'Insert'), () => apply(false), 'filled'),
          button(L('删除', 'Delete'), () => apply(true)),
          examples([
            [L('10、20、30 … 要转几次', '10, 20, 30 … takes some turns'), () => use(defaultTree().ops)],
            [L('从小到大，1 到 10', 'In order, 1 to 10'), () => use(inserted(Array.from({ length: 10 }, (_, i) => i + 1)))],
            [L('30、20、40 … 不用转', '30, 20, 40 … takes none'), () => use(inserted([30, 20, 40, 10, 25, 35, 50, 5]))],
            [L('空树', 'Empty tree'), () => use([])],
          ]),
          message,
        ),
        panel(wide(pic), results),
      )
      run()
      suggest(input, keysOf(steps.at(-1)!.root))
    }

    // ── 3. Heap / Trie / Union-Find ───────────────────────────────────────
    const renderAux = () => {
      const kinds = L('结构', 'Structure')
      const kind = choice(kinds, [['heap', L('最小堆', 'Min-heap')], ['trie', 'Trie'], ['dsu', L('并查集', 'Union-find')]], aux.kind, (next) => {
        aux.kind = next
        renderAux()
        // The form is made anew: the keyboard stays on its choice.
        body.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true })
      })

      if (aux.kind === 'heap') renderHeap()
      else if (aux.kind === 'trie') renderTrie()
      else renderSets()

      function renderHeap() {
        const message = status('')
        const results = el('div')
        const pic = picture(L('堆，画成一棵树', 'The heap as a tree'), 300, (c, w, h) => {
          const pal = getThemePalette()
          c.clearRect(0, 0, w, h)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          const levels = Math.floor(Math.log2(Math.max(1, aux.heap.length))) + 1
          const level = Math.min(120, (h - 72) / Math.max(1, levels - 1))
          const slot = Math.min(150, (w - 16) / 2 ** (levels - 1))
          const radius = Math.max(12, Math.min(24, slot / 2 - 2, level * 0.3))
          const spot = (i: number): Spot => {
            const depth = Math.floor(Math.log2(i + 1))
            const across = (i + 1.5) / 2 ** depth - 1
            return { x: w / 2 + (across - 0.5) * slot * 2 ** (levels - 1), y: (h - level * (levels - 1)) / 2 + depth * level }
          }
          aux.heap.forEach((_, i) => {
            const swapped = aux.moved.includes(i) && aux.moved.includes((i - 1) >> 1)
            if (i) line(c, spot((i - 1) >> 1), spot(i), swapped ? pal.warning : pal.outline, swapped ? 3 : 1.4)
          })
          aux.heap.forEach((value, i) => {
            const { x, y } = spot(i)
            const [fill, edge, ink] = i === aux.moved.at(-1) ? [pal.primary, pal.primary, pal.onPrimary] : aux.moved.includes(i) ? [pal.warningContainer, pal.warning, pal.onSurface] : [pal.surfaceHigh, pal.outline, pal.onSurface]
            disc(c, x, y, radius, String(value), fill, edge, ink)
          })
        })
        const sync = (text = '') => {
          message.textContent = text
          message.hidden = !text
          const { heap } = aux
          results.replaceChildren(
            facts([
              { name: L('最小的数，在堆顶', 'Smallest, at the top'), value: String(heap[0] ?? '–') },
              { name: L('数', 'Numbers'), value: String(heap.length) },
              { name: L('层数', 'Levels'), value: String(heap.length ? Math.floor(Math.log2(heap.length)) + 1 : 0) },
            ]),
          )
          array.replaceChildren(table([L('下标', 'Index'), ...heap.map((_, i) => String(i))], [[L('数', 'Number'), ...heap.map(String)]]))
          pic.node.style.minWidth = `${heap.length ? 2 ** Math.floor(Math.log2(heap.length)) * 28 + 16 : 0}px`
          pic.draw()
        }
        const array = el('div')
        const push = () => {
          const value = readNumber(input)
          if (value === null) return sync(NEEDS_NUMBER())
          if (aux.heap.length >= 31) return sync(L('最多放 31 个数', 'There is room for 31 numbers'))
          aux.moved = heapPush(aux.heap, value)
          const swaps = aux.moved.length - 1
          sync(
            swaps
              ? L(`${value} 先放到最后，再和上面更大的数交换 ${swaps} 次`, `${value} goes to the end, and changes places with larger ones above it: ${swaps}`)
              : L(`${value} 放到最后，不比上面的数小，不用动`, `${value} goes to the end, and stays there: it is not smaller than the one above`),
          )
          suggest(input, aux.heap)
        }
        const input = numberInput(3, push)
        const use = (numbers: number[]) => {
          aux.heap = heapOf(numbers)
          aux.moved = []
          sync()
        }
        body.replaceChildren(
          form(
            kind,
            field(L('数', 'Number'), input),
            button(L('加入', 'Add'), push, 'filled'),
            button(L('取出最小的', 'Take the smallest'), () => {
              if (!aux.heap.length) return sync(L('堆是空的', 'The heap is empty'))
              const [least, last] = [aux.heap[0], aux.heap.at(-1)]
              aux.moved = heapPop(aux.heap)
              sync(
                aux.heap.length
                  ? L(`取出 ${least}，把最后的 ${last} 放到堆顶，再往下交换 ${aux.moved.length - 1} 次`, `${least} is out. The last one, ${last}, goes to the top, then down: ${aux.moved.length - 1}`)
                  : L(`取出 ${least}，堆空了`, `${least} is out, and the heap is empty`),
              )
            }),
            examples([
              [L('依次加入 15、9、7、4、22、11、18', 'Add 15, 9, 7, 4, 22, 11, 18'), () => use([15, 9, 7, 4, 22, 11, 18])],
              [L('从大到小，15 到 1', 'Down from 15 to 1'), () => use(Array.from({ length: 15 }, (_, i) => 15 - i))],
              [L('空的堆', 'Empty heap'), () => use([])],
            ]),
          ),
          panel(
            wide(pic),
            message,
            results,
            array,
          ),
        )
        sync()
      }

      function renderTrie() {
        const results = el('div')
        const pic = picture(L('Trie：每个节点是一个字', 'The trie: a node for each letter'), 320, (c, w, h) => {
          const pal = getThemePalette()
          c.clearRect(0, 0, w, h)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          const root = trieOf(aux.words)
          const { spots, radius } = placeForest([root], (n) => [...n.next.values()], w, h)
          const chosen = (n: TrieNode) => aux.prefix !== '' && n.path !== '' && (aux.prefix.startsWith(n.path) || n.path.startsWith(aux.prefix))
          for (const [n, spot] of spots) {
            for (const next of n.next.values()) line(c, spot, spots.get(next)!, chosen(next) ? pal.primary : pal.outline, chosen(next) ? 2.6 : 1.4)
          }
          for (const [n, { x, y }] of spots) {
            if (n.isWord) {
              c.beginPath()
              c.arc(x, y, radius + 4, 0, Math.PI * 2)
              c.strokeStyle = pal.success
              c.lineWidth = 2.4
              c.stroke()
            }
            disc(c, x, y, radius, n.char, chosen(n) ? pal.primaryContainer : pal.surfaceHigh, chosen(n) ? pal.primary : pal.outline, pal.onSurface)
          }
        })
        const sync = () => {
          const root = trieOf(aux.words)
          const count = (n: TrieNode): number => [...n.next.values()].reduce((sum, next) => sum + 1 + count(next), 0)
          const levels = Math.max(0, ...aux.words.map((word) => [...word].length)) + 1
          const found = aux.words.filter((word) => word.startsWith(aux.prefix))
          results.replaceChildren(
            facts([
              {
                name: aux.prefix ? L(`以 ${aux.prefix} 开头的词`, `Words with ${aux.prefix}`) : L('所有的词', 'All words'),
                value: found.length ? found.join(L('、', ', ')) : L('没有', 'None'),
                tone: found.length ? undefined : 'bad',
              },
              { name: L('词', 'Words'), value: String(aux.words.length) },
              { name: L('存下的字母', 'Letters stored'), value: String(count(root)) },
            ]),
          )
          pic.node.style.minWidth = `${placeForest([root], (n) => [...n.next.values()], 1, 1).columns * 34 + 16}px`
          pic.node.style.minHeight = `${Math.max(320, levels * 42 + 40)}px`
          pic.draw()
        }
        const add = () => {
          const next = word.value.trim().toLowerCase()
          if (next && !aux.words.includes(next)) aux.words.push(next)
          word.value = ''
          sync()
        }
        const word = el('input', { class: 'mdr-input lab-input-sm', size: 10, maxlength: 12, value: 'train', spellcheck: 'false' })
        word.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.isComposing) add()
        })
        const prefix = el('input', { class: 'mdr-input lab-input-sm', size: 10, maxlength: 12, value: aux.prefix, spellcheck: 'false' })
        prefix.addEventListener('input', () => {
          aux.prefix = prefix.value.trim().toLowerCase()
          sync()
        })
        const use = (words: string[], start: string) => {
          aux.words = words
          aux.prefix = prefix.value = start
          sync()
        }
        body.replaceChildren(
          form(
            kind,
            field(L('新词', 'New word'), word),
            button(L('加入', 'Add'), add, 'filled'),
            field(L('查前缀', 'Prefix'), prefix),
            examples([
              [L('trie、tree、try …', 'trie, tree, try …'), () => use([...WORDS], 'tr')],
              ['中文、中国、中国人 …', () => use(['中文', '中国', '中国人', '中间', '人民', '人'], '中')],
              [L('空的 Trie', 'Empty trie'), () => use([], '')],
            ]),
          ),
          panel(wide(pic), results),
        )
        sync()
      }

      function renderSets() {
        const message = status('')
        const results = el('div')
        const { sets } = aux
        const nodes = sets.parent.map((_, i) => i)
        const under = (i: number) => nodes.filter((n) => n !== i && sets.parent[n] === i)
        const roots = () => nodes.filter((i) => sets.parent[i] === i)
        const pic = picture(L('并查集：每个集合是一棵树', 'The sets: a tree for each'), 300, (c, w, h) => {
          const pal = getThemePalette()
          c.clearRect(0, 0, w, h)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          const { spots, radius } = placeForest(roots(), under, w, h, 4)
          for (const [i, spot] of spots) for (const child of under(i)) line(c, spot, spots.get(child)!, pal.outline, 1.6)
          for (const [i, { x, y }] of spots) {
            const isRoot = sets.parent[i] === i
            disc(c, x, y, radius, String(i), isRoot ? pal.primaryContainer : pal.surfaceHigh, isRoot ? pal.primary : pal.outline, isRoot ? pal.onPrimaryContainer : pal.onSurface)
          }
        })
        const members = (i: number): number[] => [i, ...under(i).flatMap(members)].sort((a, b) => a - b)
        const sync = (text = '') => {
          message.textContent = text
          message.hidden = !text
          results.replaceChildren(
            facts([
              { name: L('集合', 'Sets'), value: String(roots().length) },
              { name: L('成员', 'Members'), value: roots().map((i) => `{${members(i).join(' ')}}`).join(' ') },
              { name: L('最深的节点到根', 'Deepest node to its root'), value: L(`${Math.max(...nodes.map((i) => sets.depth(i)))} 步`, `${Math.max(...nodes.map((i) => sets.depth(i)))}`) },
            ]),
          )
          array.replaceChildren(
            table([L('节点', 'Node'), ...nodes.map(String)], [
              [L('父节点', 'Parent'), ...sets.parent.map(String)],
              [L('秩', 'Rank'), ...sets.rank.map(String)],
            ]),
          )
          pic.draw()
        }
        const array = el('div')
        const pick = (at: 0 | 1) => select(nodes.map((i) => [String(i), String(i)] as const), String(aux.pair[at]), (next) => (aux.pair[at] = Number(next)))
        const use = (pairs: [number, number][]) => {
          aux.sets = Object.assign(new UnionFind(pairs), { compress: sets.compress })
          renderAux()
        }
        body.replaceChildren(
          form(
            kind,
            field(L('节点', 'Nodes'), pick(0)),
            field(L('和', 'and'), pick(1)),
            button(L('合并', 'Join'), () => {
              const [a, b] = aux.pair
              const joined = sets.union(a, b)
              if (joined) sync(L(`${joined.under} 的树接到 ${joined.root} 下面`, `The tree of ${joined.under} goes under ${joined.root}`))
              else sync(L(`${a} 和 ${b} 本来就在同一个集合里`, `${a} and ${b} are in the same set already`))
            }, 'filled'),
            button(L('是否连通', 'Connected?'), () => {
              const steps = aux.pair.map((i) => sets.depth(i))
              const [a, b] = aux.pair
              const [ra, rb] = [sets.find(a), sets.find(b)]
              const way = L(`${a} 走 ${steps[0]} 步到根 ${ra}，${b} 走 ${steps[1]} 步到根 ${rb}`, `${a} is ${steps[0]} from its root ${ra}, ${b} is ${steps[1]} from ${rb}`)
              sync(ra === rb ? L(`连通：${way}`, `Connected: ${way}`) : L(`不连通：${way}`, `Not connected: ${way}`))
            }),
            examples([
              [L('四个集合', 'Four sets'), () => use([[0, 1], [2, 3], [0, 2], [4, 5]])],
              [L('一棵最深的树', 'One tree, as deep as it gets'), () => use([[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [4, 6], [0, 4]])],
              [L('各自独立', 'All apart'), () => use([])],
            ]),
            gap(),
            toggle(L('路径压缩', 'Path compression'), sets.compress, (on) => (sets.compress = on)),
          ),
          panel(
            pic.node,
            message,
            results,
            array,
          ),
        )
        sync()
      }
    }

    // ── 4. Drawable Graph Editor ──────────────────────────────────────────
    const renderGraph = () => {
      const waiting = L('待定', 'Open')
      const settled = L('已确定', 'Settled')
      const specs: Record<GraphAlgo, { name: string; waiting: string; done: string; value: string; result: string }> = {
        bfs: {
          name: L('广度优先（BFS）', 'Breadth-first (BFS)'),
          waiting: L('队列', 'Queue'),
          done: L('已访问', 'Visited'),
          value: L('经过的边', 'Edges'),
          result: L('访问顺序', 'Order'),
        },
        dfs: {
          name: L('深度优先（DFS）', 'Depth-first (DFS)'),
          waiting: L('栈', 'Stack'),
          done: L('已访问', 'Visited'),
          value: L('深度', 'Depth'),
          result: L('访问顺序', 'Order'),
        },
        dijkstra: {
          name: 'Dijkstra',
          waiting,
          done: settled,
          value: L('距离', 'Distance'),
          result: L('最短路', 'Shortest path'),
        },
        astar: {
          name: 'A*',
          waiting,
          done: settled,
          value: L('距离', 'Distance'),
          result: L('最短路', 'Shortest path'),
        },
        topo: {
          name: L('拓扑排序', 'Topological sort'),
          waiting: L('可以输出', 'Ready'),
          done: L('已输出', 'Put out'),
          value: L('入度', 'Edges in'),
          result: L('顺序', 'Order'),
        },
        kruskal: {
          name: L('最小生成树（Kruskal）', 'Spanning tree (Kruskal)'),
          waiting: '',
          done: '',
          value: '',
          result: L('总权重', 'Total weight'),
        },
      }
      const editing = L('编辑', 'Edit')
      let mode: 'node' | 'edge' = 'node'
      let edgeFrom: number | null = null
      let steps: GraphStep[] = []
      let guess = new Map<number, number>()
      let at = 0
      let dragged: GNode | null = null

      const directed = () => graph.algo === 'topo' || (graph.algo !== 'kruskal' && graph.directed)
      const hasGoal = () => graph.algo === 'dijkstra' || graph.algo === 'astar'
      const hasStart = () => hasGoal() || graph.algo === 'bfs' || graph.algo === 'dfs'
      const hasWeights = () => hasGoal() || graph.algo === 'kruskal'

      // The graph is in its own units, and fits a picture of any size.
      let view = { width: 0, height: 0, scale: 1, x: 0, y: 0, radius: 19 }
      const fit = (width: number, height: number) => {
        if (view.width === width && view.height === height) return
        const xs = graph.nodes.map((n) => n.x)
        const ys = graph.nodes.map((n) => n.y)
        const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
        const margin = 45
        const scale = Math.min(2.4, (width - 2 * margin) / (right - left || 1), (height - 2 * margin) / (bottom - top || 1))
        const nearest = Math.min(...graph.nodes.flatMap((a, i) => graph.nodes.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))))
        view = {
          width,
          height,
          scale,
          x: width / 2 - (scale * (left + right)) / 2,
          y: height / 2 - (scale * (top + bottom)) / 2,
          // Small enough that the edges between close nodes can be seen.
          radius: Math.max(13, Math.min(19, (nearest * scale) / 3.8)),
        }
      }
      const onPicture = (n: GNode) => ({ x: view.x + n.x * view.scale, y: view.y + n.y * view.scale })
      const place = (n: GNode, x: number, y: number) => {
        const keep = (value: number, size: number) => Math.max(view.radius + 2, Math.min(size - view.radius - 2, value))
        n.x = (keep(x, view.width) - view.x) / view.scale
        n.y = (keep(y, view.height) - view.y) / view.scale
      }

      const pic = picture(L('图：节点和边', 'The graph: nodes and edges'), 300, (c, w, h) => {
        fit(w, h)
        const { radius } = view
        const step = steps[at]
        const pal = getThemePalette()
        const back = getComputedStyle(pic.node).backgroundColor
        const spots = new Map(graph.nodes.map((n) => [n.id, onPicture(n)]))
        c.clearRect(0, 0, w, h)
        c.textAlign = 'center'
        c.textBaseline = 'middle'

        graph.edges.forEach((e, i) => {
          const from = spots.get(e.u)!
          const to = spots.get(e.v)!
          const angle = Math.atan2(to.y - from.y, to.x - from.x)
          // Two edges between the same nodes are drawn beside each other.
          const aside = graph.edges.some((other) => other.u === e.v && other.v === e.u) ? 8 : 0
          const shift = { x: -Math.sin(angle) * aside, y: Math.cos(angle) * aside }
          const [ax, ay, bx, by] = [from.x + shift.x, from.y + shift.y, to.x + shift.x, to.y + shift.y]
          const [color, width] = step.path.has(i)
            ? [pal.success, 4]
            : step.edge === i
              ? [pal.warning, 3]
              : step.tree.has(i)
                ? [pal.primary, 2.4]
                : [pal.outline, 1.2]
          c.strokeStyle = color
          c.fillStyle = color
          c.lineWidth = width
          c.setLineDash(step.skipped.has(i) ? [5, 5] : [])
          c.beginPath()
          c.moveTo(ax, ay)
          c.lineTo(bx, by)
          c.stroke()
          c.setLineDash([])
          if (directed()) {
            const tip = { x: bx - Math.cos(angle) * (radius + 1), y: by - Math.sin(angle) * (radius + 1) }
            c.beginPath()
            c.moveTo(tip.x, tip.y)
            for (const side of [-0.4, 0.4]) c.lineTo(tip.x - 11 * Math.cos(angle + side), tip.y - 11 * Math.sin(angle + side))
            c.closePath()
            c.fill()
          }
          if (hasWeights() || mode === 'edge') {
            const [mx, my] = [(ax + bx) / 2, (ay + by) / 2]
            c.font = resolveCanvasFont('mono', 14, 600)
            c.fillStyle = back
            const half = c.measureText(String(e.w)).width / 2 + 5
            c.fillRect(mx - half, my - 10, half * 2, 20)
            c.fillStyle = step.path.has(i) ? pal.success : pal.onSurface
            c.fillText(String(e.w), mx, my + 1)
          }
        })

        for (const n of graph.nodes) {
          const { x, y } = spots.get(n.id)!
          const [fill, line, ink] =
            edgeFrom === n.id
              ? [pal.warning, pal.warning, back]
              : step.active === n.id
                ? [pal.primary, pal.primary, pal.onPrimary]
                : step.done.has(n.id)
                  ? [pal.primaryContainer, pal.primary, pal.onPrimaryContainer]
                  : step.waiting.includes(n.id)
                    ? [pal.warningContainer, pal.warning, pal.onSurface]
                    : [pal.surfaceHigh, pal.outline, pal.onSurface]
          disc(c, x, y, radius, n.label, fill, line, ink)
          const role = [hasStart() && n.id === graph.start && L('起点', 'Start'), hasGoal() && n.id === graph.goal && L('终点', 'Goal')].filter(Boolean).join(L('、', ', '))
          if (!role) continue
          c.font = resolveCanvasFont('ui', 12, 600)
          c.fillStyle = back
          const half = c.measureText(role).width / 2 + 3
          c.fillRect(x - half, y + radius + 4, half * 2, 16)
          c.fillStyle = pal.onSurfaceVariant
          c.fillText(role, x, y + radius + 13)
        }
      })
      pic.node.classList.add('lab-dsa-editor')
      const howTo = note('')
      const results = panel()

      const show = (index: number) => {
        at = Math.max(0, Math.min(index, steps.length - 1))
        const step = steps[at]
        const spec = specs[graph.algo]
        ctx.timeline.update({ total: steps.length, current: at, label: step.note })
        pic.draw()
        if (graph.algo === 'kruskal') {
          const order = edgesByWeight(graph.edges)
          results.replaceChildren(
            facts([
              { name: L('选中的边', 'Edges taken'), value: `${step.path.size} / ${graph.nodes.length - 1}` },
              { name: spec.result, value: step.result },
            ]),
            table(
              [L('边', 'Edge'), L('权', 'Weight'), L('结果', 'Result')],
              order.map((i) => {
                const { u, v, w } = graph.edges[i]
                return [`${nodeName(u)}–${nodeName(v)}`, String(w), step.path.has(i) ? L('选中', 'Taken') : step.skipped.has(i) ? L('跳过', 'Skipped') : '–']
              }),
              { active: order.indexOf(step.edge), fill: true },
            ),
          )
          return
        }
        const shown = (value = Infinity) => (Number.isFinite(value) ? short(value) : '∞')
        results.replaceChildren(
          facts([
            { name: spec.waiting, value: step.waiting.map(nodeName).join(' ') || L('空', 'Empty') },
            { name: spec.result, value: step.result || '–' },
          ]),
          table(
            [L('节点', 'Node'), L('状态', 'State'), spec.value, ...(graph.algo === 'astar' ? [L('估计', 'Guess'), L('合计', 'Total')] : [])],
            graph.nodes.map((n) => {
              const value = step.dist.get(n.id)
              const state = step.active === n.id ? L('当前', 'Current') : step.done.has(n.id) ? spec.done : step.waiting.includes(n.id) ? spec.waiting : '–'
              return [n.label, state, shown(value), ...(graph.algo === 'astar' ? [shown(guess.get(n.id)), shown((value ?? Infinity) + (guess.get(n.id) ?? 0))] : [])]
            }),
            { active: graph.nodes.findIndex((n) => n.id === step.active), fill: true },
          ),
        )
      }

      const nodeSelect = (id: number, onChange: (id: number) => void) =>
        select(graph.nodes.map((n) => [String(n.id), n.label] as const), String(id), (next) => onChange(Number(next)))

      const startField = el('span')
      const goalField = el('span')
      const weight = el('input', { class: 'mdr-input lab-input-sm mdr-mono lab-dsa-number', type: 'number', min: 1, max: 99, value: graph.weight })
      weight.addEventListener('change', () => {
        graph.weight = Math.max(1, Math.min(99, Math.trunc(Number(weight.value)) || 1))
        weight.value = String(graph.weight)
      })
      const weightField = field(L('新边的权', 'Weight'), weight)
      const directedField = toggle(L('有向', 'Directed'), graph.directed, (on) => {
        graph.directed = on
        run()
      })

      const setMode = (next: typeof mode) => {
        mode = next
        edgeFrom = null
        weightField.hidden = mode !== 'edge'
        howTo.textContent =
          mode === 'node'
            ? L('点空白处加一个节点，拖动节点移动它。', 'Click an empty place to add a node. Drag a node to move it.')
            : L('依次点两个节点，在它们之间连一条边。已经连着的，就改它的权。', 'Click two nodes to join them. If they are joined, it changes the weight.')
        pic.draw()
      }

      /** After every change of the graph or the algorithm. */
      const run = () => {
        startField.replaceChildren(field(L('起点', 'Start'), nodeSelect(graph.start, (id) => { graph.start = id; run() })))
        goalField.replaceChildren(field(L('终点', 'Goal'), nodeSelect(graph.goal, (id) => { graph.goal = id; run() })))
        startField.hidden = !hasStart()
        goalField.hidden = !hasGoal()
        directedField.hidden = !hasStart()
        steps = runGraphAlgo(graph.nodes, graph.edges, directed(), graph.algo, graph.start, graph.goal)
        guess = guessToGoal(graph.nodes, graph.edges, graph.goal)
        ctx.timeline.bind({ total: steps.length, current: 0, onSeek: show })
        show(0)
      }
      const use = (next: Partial<GraphState>) => {
        Object.assign(graph, next)
        renderGraph()
      }

      const nodeAt = (x: number, y: number) =>
        graph.nodes.findLast((n) => {
          const spot = onPicture(n)
          return Math.hypot(spot.x - x, spot.y - y) <= view.radius + 3
        })
      pic.canvas.addEventListener('pointerdown', (e) => {
        const { x, y } = getCanvasPointerPos(pic.canvas, e)
        const hit = nodeAt(x, y)
        if (mode === 'edge') {
          const from = edgeFrom
          edgeFrom = hit && from === null ? hit.id : null
          if (hit && from !== null && from !== hit.id) {
            const same = graph.edges.find((ed) => (ed.u === from && ed.v === hit.id) || (!directed() && ed.u === hit.id && ed.v === from))
            if (same) same.w = graph.weight
            else graph.edges.push({ u: from, v: hit.id, w: graph.weight })
            run()
          } else pic.draw()
        } else if (hit) {
          dragged = hit
          pic.canvas.setPointerCapture(e.pointerId)
        } else {
          const id = Math.max(-1, ...graph.nodes.map((n) => n.id)) + 1
          const added = { id, label: nodeName(id), x: 0, y: 0 }
          place(added, x, y)
          graph.nodes.push(added)
          if (graph.goal === graph.start) graph.goal = id
          run()
        }
      })
      pic.canvas.addEventListener('pointermove', (e) => {
        const { x, y } = getCanvasPointerPos(pic.canvas, e)
        pic.node.classList.toggle('is-over', Boolean(dragged || nodeAt(x, y)))
        if (!dragged) return
        place(dragged, x, y)
        pic.draw()
      })
      const drop = () => {
        // The guesses of A* depend on where the nodes are.
        if (dragged && graph.algo === 'astar') run()
        dragged = null
      }
      pic.canvas.addEventListener('pointerup', drop)
      pic.canvas.addEventListener('pointercancel', drop)

      body.replaceChildren(
        form(
          field(L('算法', 'Algorithm'), select((Object.keys(specs) as GraphAlgo[]).map((id) => [id, specs[id].name] as const), graph.algo, (algo) => {
            graph.algo = algo
            run()
          })),
          startField,
          goalField,
          examples([
            [L('六个点', 'Six nodes'), () => use(defaultGraph())],
            [
              L('网格：A* 少走弯路', 'A grid: A* goes straight'),
              () =>
                use({
                  ...makeGraph(
                    Array.from({ length: 15 }, (_, i) => [(i % 5) * 110, Math.floor(i / 5) * 130]),
                    Array.from({ length: 15 }, (_, i): [number, number, number][] => [...(i % 5 < 4 ? [[i, i + 1, 2] as [number, number, number]] : []), ...(i < 10 ? [[i, i + 5, 3] as [number, number, number]] : [])]).flat(),
                  ),
                  start: 6,
                  goal: 9,
                  algo: 'astar',
                }),
            ],
            [
              L('有环：排不出顺序', 'A cycle: no order'),
              () => use({ ...makeGraph([[0, 130], [150, 0], [150, 260], [330, 130], [480, 130]], [[0, 1, 1], [0, 2, 1], [1, 3, 1], [3, 2, 1], [2, 1, 1], [3, 4, 1]]), algo: 'topo' }),
            ],
            [L('从一个点画起', 'Start with one node'), () => use(makeGraph([[0, 0]], []))],
          ]),
          gap(),
          directedField,
          field(editing, choice(editing, [['node', L('节点', 'Nodes')], ['edge', L('边', 'Edges')]], mode, setMode)),
          weightField,
        ),
        split(
          panel(pic.node, howTo),
          results,
          'left',
        ),
      )
      run()
      setMode(mode)
    }

    // ── 5. DP State Transition Table ──────────────────────────────────────
    const renderDp = () => {
      const problem = L('问题', 'Problem')
      const cells = el('div', { class: 'lab-scroll lab-dsa-all' })
      const results = el('div')
      let run: DpRun

      const show = (index: number) => {
        const at = Math.max(0, Math.min(index, run.steps.length - 1))
        const step = run.steps[at]
        ctx.timeline.update({ total: run.steps.length, current: at, label: step.note })
        const has = (list: Cell[], r: number, c: number) => list.some(([row, column]) => row === r && column === c)
        cells.replaceChildren(
          el('table', { class: 'lab-dsa-dp' }, [
            el('thead', {}, [el('tr', {}, [el('td', { text: run.corner }), ...run.columns.map((name) => el('th', { scope: 'col', text: name }))])]),
            el(
              'tbody',
              {},
              step.table.map((row, r) => {
                const { name, about } = run.rows[r]
                return el('tr', {}, [
                  el('th', { scope: 'row' }, [name, about ? el('small', { text: about }) : null]),
                  ...row.map((value, c) => {
                    const kind = step.now && has([step.now], r, c) ? 'is-now' : has(step.way, r, c) ? 'is-way' : has(step.from, r, c) ? 'is-from' : undefined
                    return el('td', { class: kind, text: String(value ?? '') })
                  }),
                ])
              }),
            ),
          ]),
        )
        const isLast = at === run.steps.length - 1
        results.replaceChildren(facts(run.answer.map(({ name, value }) => ({ name, value: isLast ? value : '–' }))))
      }
      const sync = () => {
        run = buildDp(dp)
        inputs.hidden = dp.kind === 'knapsack'
        ctx.timeline.bind({ total: run.steps.length, current: run.steps.length - 1, onSeek: show })
        show(run.steps.length - 1)
      }

      const text = (side: 'a' | 'b') => {
        const input = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 10, maxlength: 9, value: dp[side], spellcheck: 'false' })
        input.addEventListener('input', () => {
          dp[side] = input.value.trim()
          sync()
        })
        return input
      }
      const [first, second] = [text('a'), text('b')]
      const pair = (a: string, b: string) =>
        [L(`${a} 和 ${b}`, `${a} and ${b}`), () => {
          dp.a = first.value = a
          dp.b = second.value = b
          sync()
        }] as const
      const inputs = form(
        field(L('第一串', 'First'), first),
        field(L('第二串', 'Second'), second),
        examples([pair('ABCBDAB', 'BDCABA'), pair('kitten', 'sitting'), pair('intention', 'execution'), pair('上海自来水', '海水自来')]),
      )
      body.replaceChildren(
        form(
          field(problem, choice(problem, [['lcs', L('最长公共子序列', 'LCS')], ['edit', L('编辑距离', 'Edit distance')], ['knapsack', L('0/1 背包', '0/1 knapsack')]], dp.kind, (kind) => {
            dp.kind = kind
            sync()
          })),
          inputs,
        ),
        panel(cells, results),
      )
      sync()
    }

    // ── 6. Empirical Complexity Benchmark ─────────────────────────────────
    const renderBench = () => {
      const names: Record<BenchId, string> = {
        hash: L('哈希查找', 'Hash lookup'),
        binary: L('二分查找', 'Binary search'),
        scan: L('顺序查找', 'Linear search'),
        merge: L('归并排序', 'Merge sort'),
        insertion: L('插入排序', 'Insertion sort'),
      }
      const duration = (ms: number) => {
        const [value, unit] = ms < 1e-3 ? [ms * 1e6, L('纳秒', 'ns')] : ms < 1 ? [ms * 1e3, L('微秒', 'µs')] : [ms, L('毫秒', 'ms')]
        return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} ${unit}`
      }
      const state = bench

      const pic = picture(L('耗时随数据量变化的曲线', 'Time against the size of the data'), 280, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const shown = BENCH_IDS.filter((id) => !state.hidden.has(id))
        const all = state.times.flatMap((times) => shown.map((id) => times[id]))
        if (!all.length) return
        const [least, most] = [Math.min(...all), Math.max(...all)]
        const area = { left: 78, right: w - 24, top: 40, bottom: h - 34 }

        // The lines of the scale: powers of ten, or four or five round steps.
        const [from, to] = [Math.floor(Math.log10(least)), Math.ceil(Math.log10(most))]
        const unit = 10 ** Math.floor(Math.log10(most / 4))
        const step = unit * [1, 2, 5, 10].find((n) => (n * unit * 5) >= most)!
        const marks = state.log ? Array.from({ length: to - from + 1 }, (_, i) => 10 ** (from + i)) : Array.from({ length: Math.ceil(most / step) + 1 }, (_, i) => i * step)
        const x = (n: number) => area.left + (n / BENCH_SIZES.at(-1)!) * (area.right - area.left)
        const y = (ms: number) => area.bottom - (state.log ? (Math.log10(ms) - from) / (to - from) : ms / marks.at(-1)!) * (area.bottom - area.top)

        c.font = resolveCanvasFont('ui', 12)
        c.textBaseline = 'middle'
        c.lineWidth = 1
        c.textAlign = 'left'
        c.fillStyle = pal.onSurfaceVariant
        c.fillText(L('一次的耗时', 'Time per run'), 12, 16)
        c.textAlign = 'right'
        for (const ms of marks) {
          c.strokeStyle = pal.outlineVariant
          c.beginPath()
          c.moveTo(area.left, y(ms))
          c.lineTo(area.right, y(ms))
          c.stroke()
          c.fillText(ms ? duration(ms) : '0', area.left - 8, y(ms))
        }
        c.textAlign = 'center'
        let free = 0
        for (const n of BENCH_SIZES) {
          const label = `N=${n}`
          const half = c.measureText(label).width / 2
          const middle = Math.min(x(n), w - half - 4)
          if (middle - half < free) continue
          c.fillText(label, middle, h - 16)
          free = middle + half + 8
        }

        for (const id of shown) {
          c.strokeStyle = c.fillStyle = pal[BENCH[id].color]
          c.lineWidth = 2.4
          c.beginPath()
          state.times.forEach((times, i) => c.lineTo(x(BENCH_SIZES[i]), y(times[id])))
          c.stroke()
          state.times.forEach((times, i) => {
            c.beginPath()
            c.arc(x(BENCH_SIZES[i]), y(times[id]), 4, 0, Math.PI * 2)
            c.fill()
          })
        }
      })

      const results = el('div')
      const progress = status('')
      const [small, large] = [BENCH_SIZES.indexOf(100), BENCH_SIZES.indexOf(1000)]

      const sync = () => {
        results.replaceChildren(
          table(
            [L('算法', 'Algorithm'), L('增长', 'Growth'), ...BENCH_SIZES.map((n) => `N=${n}`), L('N 从 100 到 1000', 'N from 100 to 1000')],
            BENCH_IDS.map((id) => {
              const input = el('input', { type: 'checkbox', checked: !state.hidden.has(id) })
              input.addEventListener('change', () => {
                if (input.checked) state.hidden.delete(id)
                else state.hidden.add(id)
                pic.draw()
              })
              return [
                el('label', { class: `lab-dsa-series is-${id}` }, [input, el('i', { class: 'lab-mark' }), names[id]]),
                BENCH[id].growth,
                ...BENCH_SIZES.map((_, i) => (state.times[i] ? duration(state.times[i][id]) : '–')),
                state.times[large] ? L(`${short(state.times[large][id] / state.times[small][id])} 倍`, `${short(state.times[large][id] / state.times[small][id])} times`) : '–',
              ]
            }),
          ),
        )
        pic.draw()
      }
      const enough = () => Math.max(5, state.tick * 50)

      const measure = async () => {
        again.disabled = true
        state.times = []
        state.tick = clockTick()
        // The first runs are slower, as the browser has not compiled them yet.
        for (const id of BENCH_IDS) timeOf(BENCH[id].prepare(Array.from({ length: 200 }, Math.random)), enough())
        for (const n of BENCH_SIZES) {
          progress.textContent = L(`正在测 N=${n}`, `Measuring N=${n}`)
          const data = Array.from({ length: n }, Math.random)
          const times = {} as Record<BenchId, number>
          for (const id of BENCH_IDS) {
            await new Promise((resolve) => setTimeout(resolve))
            if (!pic.node.isConnected) return
            times[id] = timeOf(BENCH[id].prepare(data), enough())
          }
          state.times.push(times)
          sync()
        }
        progress.textContent = ''
        again.disabled = false
      }
      const again = button(L('重新测量', 'Measure again'), () => void measure(), 'filled')

      body.replaceChildren(
        form(
          again,
          progress,
          gap(),
          toggle(L('纵轴用对数刻度', 'Logarithmic scale'), state.log, (on) => {
            state.log = on
            pic.draw()
          }),
        ),
        panel(pic.node, results),
      )
      sync()
      if (state.times.length < BENCH_SIZES.length) void measure()
    }

    ctx.showTabs<DsaSub>(
      [
        { id: 'graph', title: L('图算法', 'Graphs'), hint: L('按算法一步步走，看它先访问哪个点、距离怎么更新。拖动节点可以改图。', 'Step through an algorithm to see which node comes next. Drag the nodes to change the graph.') },
        { id: 'trees', title: L('平衡树', 'Balanced trees'), hint: L('插入或删除一个数，看树怎样旋转、分裂来保持平衡。', 'Insert or delete a number, and see the tree rotate and split to stay balanced.') },
        { id: 'hash', title: L('哈希表', 'Hash table'), hint: L('插入一个键，看冲突时它去了哪个槽，以及什么时候扩容。', 'Insert a key to see which slot it gets after a collision, and when the table grows.') },
        { id: 'aux', title: L('堆、Trie、并查集', 'Heap, trie, union-find'), hint: L('三种小而常用的结构：取最小值、查前缀、判断是否连通。', 'Three small structures: the minimum, words by prefix, and what is connected.') },
        { id: 'dp', title: L('动态规划', 'Dynamic programming'), hint: L('看表格怎样一格一格填出答案，再沿着绿色的格子倒推出解。', 'See the table fill up cell by cell, and follow the green cells back to the solution.') },
        { id: 'bench', title: L('复杂度实测', 'Measured complexity'), hint: L('在这台电脑上真的跑一遍，看耗时怎样随数据量增长。', 'Run them on this computer, and see how the time grows with the data.') },
      ],
      activeSub,
      (sub) => {
        activeSub = sub
        render()
      },
    )

    render()

    return {
      reset() {
        hash = defaultHash()
        tree = defaultTree()
        aux = defaultAux()
        graph = defaultGraph()
        dp = defaultDp()
        bench = defaultBench()
        render()
      },
    }
  },
}
