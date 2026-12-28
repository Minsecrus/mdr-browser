/**
 * CS Knowledge Graph catalog (8 trunks, 56 nodes, cross-trunk DAG edges)
 * and roadmap.sh-compatible JSON import/export codec.
 */

import type { RoadmapNode } from '@shared/index'

export type TrunkId = 'bits' | 'dsa' | 'arch' | 'net' | 'compiler' | 'db' | 'dist' | 'sec'
export type DomainId = TrunkId | 'ux'

export interface TrunkMeta {
  id: TrunkId
  labelEn: string
  labelZh: string
  shortEn: string
  shortZh: string
  colorLight: string
  colorDark: string
  defaultLabId: string
  domains: DomainId[]
}

export const CS_TRUNKS: TrunkMeta[] = [
  {
    id: 'bits',
    labelEn: 'Data Representation',
    labelZh: '数据表示',
    shortEn: 'Bits',
    shortZh: '数据',
    colorLight: '#0b57d0',
    colorDark: '#8ab4f8',
    defaultLabId: 'bits',
    domains: ['bits'],
  },
  {
    id: 'dsa',
    labelEn: 'Algorithms & DS',
    labelZh: '算法与数据结构',
    shortEn: 'DSA',
    shortZh: '算法',
    colorLight: '#006a6a',
    colorDark: '#5dd5d5',
    defaultLabId: 'dsa',
    domains: ['dsa'],
  },
  {
    id: 'arch',
    labelEn: 'Arch & OS',
    labelZh: '体系结构与 OS',
    shortEn: 'Arch/OS',
    shortZh: '体系/OS',
    colorLight: '#7c5800',
    colorDark: '#f5be48',
    defaultLabId: 'arch',
    domains: ['arch'],
  },
  {
    id: 'net',
    labelEn: 'Networks',
    labelZh: '计算机网络',
    shortEn: 'Net',
    shortZh: '网络',
    colorLight: '#146c2e',
    colorDark: '#6dd58c',
    defaultLabId: 'net',
    domains: ['net'],
  },
  {
    id: 'compiler',
    labelEn: 'Compilers & Runtime',
    labelZh: '编译与运行时',
    shortEn: 'Compiler',
    shortZh: '编译',
    colorLight: '#65558f',
    colorDark: '#d0bcff',
    defaultLabId: 'compiler',
    domains: ['compiler'],
  },
  {
    id: 'db',
    labelEn: 'Database Internals',
    labelZh: '数据库内核',
    shortEn: 'DB',
    shortZh: '数据库',
    colorLight: '#9c4146',
    colorDark: '#ffb3b4',
    defaultLabId: 'db',
    domains: ['db'],
  },
  {
    id: 'dist',
    labelEn: 'Distributed Systems',
    labelZh: '分布式系统',
    shortEn: 'Dist',
    shortZh: '分布式',
    colorLight: '#006399',
    colorDark: '#8ecdff',
    defaultLabId: 'dist',
    domains: ['dist'],
  },
  {
    id: 'sec',
    labelEn: 'Crypto, Sec & UX',
    labelZh: '安全与 UI/UX',
    shortEn: 'Sec/UX',
    shortZh: '安全/UX',
    colorLight: '#8e4585',
    colorDark: '#f2a9e8',
    defaultLabId: 'sec',
    domains: ['sec', 'ux'],
  },
]

export const LAB_MODULE_OPTIONS: { id: string; label: string }[] = [
  { id: '', label: 'None' },
  { id: 'bits', label: 'bits' },
  { id: 'dsa', label: 'dsa' },
  { id: 'arch', label: 'arch' },
  { id: 'net', label: 'net' },
  { id: 'compiler', label: 'compiler' },
  { id: 'db', label: 'db' },
  { id: 'dist', label: 'dist' },
  { id: 'sec', label: 'sec' },
  { id: 'ux', label: 'ux' },
  { id: 'runner', label: 'runner' },
]

export interface GraphNode extends RoadmapNode {
  x: number
  y: number
  labInput?: string
  custom?: boolean
}

export interface GraphEdge {
  id: string
  source: string
  target: string
}

export interface GraphDocument {
  title: string
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/** Stored in mdrBridge.db.preferences under key `roadmap.graph.v1`. */
export interface RoadmapGraphPrefs {
  version: 1
  title: string
  positions: Record<string, { x: number; y: number }>
  extraEdges: GraphEdge[]
  removedEdges: string[]
  deletedIds: string[]
  labInputs: Record<string, string>
  customNodes: GraphNode[]
  importedMode?: boolean
}

/** roadmap.sh compatible JSON interchange schema. */
export interface RoadmapShJson {
  title?: string
  nodes: Array<{
    id: string
    type?: string
    position?: { x: number; y: number }
    data?: {
      label?: string
      text?: string
      domain?: string
      status?: 'todo' | 'learning' | 'done'
      labId?: string
      labInput?: string
      bookRef?: string
      note?: string
    }
    title?: string
  }>
  edges?: Array<{
    id?: string
    source: string
    target: string
  }>
}

export const LEGACY_BRIDGE_MOCK_IDS = new Set([
  'cs-bits',
  'cs-dsa',
  'cs-arch',
  'cs-os',
  'cs-net',
  'cs-comp',
  'cs-db',
  'cs-dist',
])

export const NODE_WIDTH = 196
export const NODE_HEIGHT = 54
const COL_X_START = 44
const COL_X_STEP = 252
const ROW_Y_START = 88
const ROW_Y_STEP = 104

interface SeedNodeSpec {
  id: string
  col: number
  row: number
  domain: DomainId
  title: string
  labId: string
  labInput: string
  deps: string[]
  status?: RoadmapNode['status']
}

const SEED_SPECS: SeedNodeSpec[] = [
  // ── 1. Data Representation (bits) ─────────────────────────────────────────
  { id: 'bits-twos', col: 0, row: 0, domain: 'bits', title: "Two's Complement", labId: 'bits', labInput: '-42', deps: [], status: 'done' },
  { id: 'bits-ieee754', col: 0, row: 1, domain: 'bits', title: 'IEEE-754 Float', labId: 'bits', labInput: '0.1+0.2', deps: ['bits-twos'], status: 'learning' },
  { id: 'bits-bitwise', col: 0, row: 2, domain: 'bits', title: 'Bitwise & Masks', labId: 'bits', labInput: '0xDEADBEEF', deps: ['bits-twos'] },
  { id: 'bits-endian', col: 0, row: 3, domain: 'bits', title: 'Endianness & Bytes', labId: 'bits', labInput: '0x12345678', deps: ['bits-bitwise'] },
  { id: 'bits-align', col: 0, row: 4, domain: 'bits', title: 'Struct Alignment', labId: 'bits', labInput: 'char,int,char,double', deps: ['bits-endian'] },
  { id: 'bits-utf8', col: 0, row: 5, domain: 'bits', title: 'UTF-8 & Unicode', labId: 'bits', labInput: 'UTF-8', deps: ['bits-endian'] },
  { id: 'bits-varint', col: 0, row: 6, domain: 'bits', title: 'Varint & ZigZag', labId: 'bits', labInput: '-150', deps: ['bits-bitwise', 'bits-utf8'] },

  // ── 2. Algorithms & DS (dsa) ──────────────────────────────────────────────
  { id: 'dsa-complexity', col: 1, row: 0, domain: 'dsa', title: 'Big-O & Recurrence', labId: 'dsa', labInput: 'sort', deps: ['bits-twos'], status: 'learning' },
  { id: 'dsa-sorting', col: 1, row: 1, domain: 'dsa', title: 'Quicksort & Merge', labId: 'dsa', labInput: '5,3,8,1,9,2', deps: ['dsa-complexity'] },
  { id: 'dsa-hash', col: 1, row: 2, domain: 'dsa', title: 'Hash Tables & Probing', labId: 'dsa', labInput: 'hashmap', deps: ['dsa-complexity', 'bits-bitwise'] },
  { id: 'dsa-bst-avl', col: 1, row: 3, domain: 'dsa', title: 'AVL & Red-Black Tree', labId: 'dsa', labInput: '10,20,30,15,25', deps: ['dsa-sorting'] },
  { id: 'dsa-heap', col: 1, row: 4, domain: 'dsa', title: 'Binary Heap & PQ', labId: 'dsa', labInput: '7,2,9,4,1,8', deps: ['dsa-sorting'] },
  { id: 'dsa-graph', col: 1, row: 5, domain: 'dsa', title: 'Dijkstra & A* Search', labId: 'dsa', labInput: 'dijkstra', deps: ['dsa-heap'] },
  { id: 'dsa-dp', col: 1, row: 6, domain: 'dsa', title: 'Dynamic Programming', labId: 'dsa', labInput: 'knapsack', deps: ['dsa-graph', 'dsa-bst-avl'] },

  // ── 3. Computer Architecture & OS (arch) ──────────────────────────────────
  { id: 'arch-rv32i', col: 2, row: 0, domain: 'arch', title: 'RISC-V RV32I ISA', labId: 'arch', labInput: 'rv32i', deps: ['bits-twos', 'bits-endian'] },
  { id: 'arch-pipeline', col: 2, row: 1, domain: 'arch', title: '5-Stage Pipeline', labId: 'arch', labInput: 'pipeline', deps: ['arch-rv32i'] },
  { id: 'arch-cache', col: 2, row: 2, domain: 'arch', title: 'Cache & MESI', labId: 'arch', labInput: 'cache', deps: ['arch-pipeline', 'bits-align'] },
  { id: 'arch-vm', col: 2, row: 3, domain: 'arch', title: 'Page Tables & TLB', labId: 'arch', labInput: 'tlb', deps: ['arch-cache'] },
  { id: 'arch-sched', col: 2, row: 4, domain: 'arch', title: 'Process & Scheduler', labId: 'arch', labInput: 'mlfq', deps: ['arch-vm'] },
  { id: 'arch-sync', col: 2, row: 5, domain: 'arch', title: 'Mutex & Lock-Free', labId: 'arch', labInput: 'mutex', deps: ['arch-sched', 'arch-cache'] },
  { id: 'arch-io', col: 2, row: 6, domain: 'arch', title: 'Syscalls & io_uring', labId: 'arch', labInput: 'io_uring', deps: ['arch-vm', 'arch-sched'] },

  // ── 4. Computer Networks (net) ────────────────────────────────────────────
  { id: 'net-cidr', col: 3, row: 0, domain: 'net', title: 'IPv4/IPv6 & CIDR', labId: 'net', labInput: '192.168.10.42/22', deps: ['bits-bitwise'] },
  { id: 'net-dns', col: 3, row: 1, domain: 'net', title: 'DNS Resolution', labId: 'net', labInput: 'example.com', deps: ['net-cidr'] },
  { id: 'net-tcp-fsm', col: 3, row: 2, domain: 'net', title: 'TCP State Machine', labId: 'net', labInput: 'tcp-fsm', deps: ['net-cidr', 'arch-io'] },
  { id: 'net-congestion', col: 3, row: 3, domain: 'net', title: 'TCP Reno / BBR', labId: 'net', labInput: 'cubic', deps: ['net-tcp-fsm'] },
  { id: 'net-tls', col: 3, row: 4, domain: 'net', title: 'TLS 1.3 Handshake', labId: 'net', labInput: 'tls13', deps: ['net-tcp-fsm'] },
  { id: 'net-http', col: 3, row: 5, domain: 'net', title: 'HTTP/2 & QUIC', labId: 'net', labInput: 'http3', deps: ['net-congestion', 'net-tls'] },
  { id: 'net-bgp', col: 3, row: 6, domain: 'net', title: 'Routing & BGP', labId: 'net', labInput: 'bgp', deps: ['net-cidr', 'dsa-graph'] },

  // ── 5. Compilers & Runtime (compiler) ─────────────────────────────────────
  { id: 'comp-regex', col: 4, row: 0, domain: 'compiler', title: 'Regex -> NFA -> DFA', labId: 'compiler', labInput: '(a|b)*abb', deps: ['dsa-graph'] },
  { id: 'comp-lexer', col: 4, row: 1, domain: 'compiler', title: 'Lexer & Tokens', labId: 'compiler', labInput: 'let x = 1 + 2;', deps: ['comp-regex'] },
  { id: 'comp-parser', col: 4, row: 2, domain: 'compiler', title: 'LL/LR Parser & AST', labId: 'compiler', labInput: '1+2*(3+4)', deps: ['comp-lexer', 'dsa-bst-avl'] },
  { id: 'comp-types', col: 4, row: 3, domain: 'compiler', title: 'Type Inference (HM)', labId: 'compiler', labInput: 'hm', deps: ['comp-parser'] },
  { id: 'comp-ssa', col: 4, row: 4, domain: 'compiler', title: 'IR & SSA Form', labId: 'compiler', labInput: 'ssa', deps: ['comp-types'] },
  { id: 'comp-regalloc', col: 4, row: 5, domain: 'compiler', title: 'Register Allocation', labId: 'compiler', labInput: 'regalloc', deps: ['comp-ssa', 'arch-rv32i'] },
  { id: 'comp-gc', col: 4, row: 6, domain: 'compiler', title: 'Tri-Color & Gen GC', labId: 'compiler', labInput: 'gc', deps: ['comp-ssa', 'arch-vm'] },

  // ── 6. Database Internals (db) ────────────────────────────────────────────
  { id: 'db-pages', col: 5, row: 0, domain: 'db', title: 'Slotted Pages & Pool', labId: 'db', labInput: 'buffer-pool', deps: ['arch-vm', 'bits-align'] },
  { id: 'db-btree', col: 5, row: 1, domain: 'db', title: 'B+ Tree Index', labId: 'db', labInput: '10,20,5,15,25,30', deps: ['db-pages', 'dsa-bst-avl'] },
  { id: 'db-lsm', col: 5, row: 2, domain: 'db', title: 'LSM-Tree & Bloom', labId: 'db', labInput: 'lsm', deps: ['db-pages', 'dsa-hash'] },
  { id: 'db-wal', col: 5, row: 3, domain: 'db', title: 'WAL & ARIES Recovery', labId: 'db', labInput: 'wal', deps: ['db-btree', 'arch-io'] },
  { id: 'db-mvcc', col: 5, row: 4, domain: 'db', title: 'MVCC & Isolation', labId: 'db', labInput: 'mvcc', deps: ['db-wal', 'arch-sync'] },
  { id: 'db-sql', col: 5, row: 5, domain: 'db', title: 'SQL Query Planner', labId: 'db', labInput: 'SELECT * FROM users', deps: ['db-btree', 'comp-parser'] },
  { id: 'db-joins', col: 5, row: 6, domain: 'db', title: 'Hash & Merge Joins', labId: 'db', labInput: 'hash-join', deps: ['db-sql', 'dsa-hash'] },

  // ── 7. Distributed Systems (dist) ─────────────────────────────────────────
  { id: 'dist-clocks', col: 6, row: 0, domain: 'dist', title: 'Lamport & Vector Clock', labId: 'dist', labInput: 'vclock', deps: ['net-tcp-fsm'] },
  { id: 'dist-cap', col: 6, row: 1, domain: 'dist', title: 'CAP & Linearizability', labId: 'dist', labInput: 'cap', deps: ['dist-clocks'] },
  { id: 'dist-hash', col: 6, row: 2, domain: 'dist', title: 'Consistent Hashing', labId: 'dist', labInput: 'ring:4', deps: ['dsa-hash', 'dist-cap'] },
  { id: 'dist-raft', col: 6, row: 3, domain: 'dist', title: 'Raft Consensus', labId: 'dist', labInput: 'raft:5', deps: ['dist-cap', 'db-wal'] },
  { id: 'dist-2pc', col: 6, row: 4, domain: 'dist', title: '2PC & Saga Tx', labId: 'dist', labInput: '2pc', deps: ['dist-raft', 'db-mvcc'] },
  { id: 'dist-crdt', col: 6, row: 5, domain: 'dist', title: 'CRDTs & Eventual Sync', labId: 'dist', labInput: 'crdt', deps: ['dist-clocks'] },
  { id: 'dist-gossip', col: 6, row: 6, domain: 'dist', title: 'Gossip & SWIM', labId: 'dist', labInput: 'gossip', deps: ['dist-hash', 'net-http'] },

  // ── 8. Crypto, Security & UI/UX (sec, ux) ─────────────────────────────────
  { id: 'sec-hash', col: 7, row: 0, domain: 'sec', title: 'SHA-256 & Merkle', labId: 'sec', labInput: 'mdr-browser', deps: ['bits-bitwise'] },
  { id: 'sec-aes', col: 7, row: 1, domain: 'sec', title: 'AES-GCM & AEAD', labId: 'sec', labInput: 'aes-gcm', deps: ['sec-hash'] },
  { id: 'sec-pubkey', col: 7, row: 2, domain: 'sec', title: 'ECDH & Ed25519', labId: 'sec', labInput: 'ecdh', deps: ['sec-aes', 'net-tls'] },
  { id: 'sec-web', col: 7, row: 3, domain: 'sec', title: 'SOP, CORS & CSP', labId: 'sec', labInput: 'csp', deps: ['net-http'] },
  { id: 'sec-auth', col: 7, row: 4, domain: 'sec', title: 'OAuth2, JWT & Passkey', labId: 'sec', labInput: 'jwt', deps: ['sec-pubkey', 'sec-web'] },
  { id: 'ux-color', col: 7, row: 5, domain: 'ux', title: 'HCT & WCAG Contrast', labId: 'ux', labInput: '#1A73E8', deps: ['bits-ieee754'] },
  { id: 'ux-layout', col: 7, row: 6, domain: 'ux', title: 'Browser Render Tree', labId: 'ux', labInput: 'layout', deps: ['comp-parser', 'ux-color'] },
]

export const BUILTIN_NODE_IDS = new Set(SEED_SPECS.map((s) => s.id))

/**
 * The experiment for each built-in topic, as module/tab and what to start with.
 * The sandbox has none for the topics that are not here. This is apart from the
 * seeds, as their labId and labInput are saved with the graphs of our users.
 */
const EXPERIMENTS: Record<string, readonly [tab: string, input?: string]> = {
  'bits-twos': ['bits/int', '-42'],
  'bits-ieee754': ['bits/ieee', '0.1+0.2'],
  'bits-bitwise': ['bits/int', '0xDEADBEEF'],
  'bits-endian': ['bits/int', '0x12345678'],
  'bits-align': ['bits/struct', 'char, int, char, double'],
  'bits-utf8': ['bits/utf'],
  'dsa-complexity': ['dsa/bench'],
  'dsa-sorting': ['dsa/bench'],
  'dsa-hash': ['dsa/hash'],
  'dsa-bst-avl': ['dsa/trees', '10, 20, 30, 15, 25'],
  'dsa-heap': ['dsa/aux', '7, 2, 9, 4, 1, 8'],
  'dsa-graph': ['dsa/graph', 'dijkstra'],
  'dsa-dp': ['dsa/dp', 'knapsack'],
  'arch-rv32i': ['arch/riscv'],
  'arch-pipeline': ['arch/riscv'],
  'arch-cache': ['arch/cache'],
  'arch-vm': ['arch/vm'],
  'arch-sched': ['arch/os'],
  'arch-sync': ['arch/os'],
  'net-cidr': ['net/cidr', '192.168.10.42/22'],
  'net-dns': ['net/dns', 'example.com'],
  'net-tcp-fsm': ['net/tcp'],
  'net-congestion': ['net/tcp'],
  'net-bgp': ['net/lpm'],
  'comp-regex': ['compiler/regex', '(a|b)*abb'],
  'comp-lexer': ['compiler/parser', '1+2*(3+4)'],
  'comp-parser': ['compiler/parser', '1+2*(3+4)'],
  'db-btree': ['db/sql'],
  'db-lsm': ['dist/bloom'],
  'db-mvcc': ['db/mvcc'],
  'db-sql': ['db/sql'],
  'dist-hash': ['dist/hash'],
  'dist-raft': ['dist/raft'],
  'sec-hash': ['sec/merkle'],
  'sec-aes': ['sec/modes'],
  'sec-pubkey': ['sec/dh'],
  'sec-web': ['sec/web'],
  'ux-color': ['ux/oklch'],
}

/** The address of the experiment for a topic, or null if there is none. */
export function getLabUrl(node: GraphNode): string | null {
  const seed = SEED_SPECS.find((s) => s.id === node.id)
  const params = new URLSearchParams()
  if (seed && node.labId === seed.labId && node.labInput === seed.labInput) {
    const [tab, input] = EXPERIMENTS[node.id] ?? []
    if (!tab) return null
    const [module, sub] = tab.split('/')
    params.set('module', module)
    params.set('sub', sub)
    if (input) params.set('input', input)
  } else {
    // The user chose another module or input.
    if (!node.labId) return null
    params.set('module', node.labId)
    if (node.labInput) params.set('input', node.labInput)
  }
  return `mdr://lab/?${params}`
}

export function getTrunkForDomain(domain: string): TrunkMeta {
  const lower = domain.toLowerCase()
  if (lower === 'ux' || lower === 'ui' || lower === 'ui/ux') {
    return CS_TRUNKS[7]
  }
  const exact = CS_TRUNKS.find(
    (t) => t.id === lower || t.domains.includes(lower as DomainId) || t.labelEn.toLowerCase() === lower,
  )
  if (exact) return exact
  if (lower.includes('bit') || lower.includes('data rep')) return CS_TRUNKS[0]
  if (lower.includes('algo') || lower.includes('dsa')) return CS_TRUNKS[1]
  if (lower.includes('arch') || lower.includes('os') || lower.includes('operat')) return CS_TRUNKS[2]
  if (lower.includes('net') || lower.includes('tcp') || lower.includes('http')) return CS_TRUNKS[3]
  if (lower.includes('comp') || lower.includes('runtime') || lower.includes('lang')) return CS_TRUNKS[4]
  if (lower.includes('db') || lower.includes('sql') || lower.includes('data')) return CS_TRUNKS[5]
  if (lower.includes('dist') || lower.includes('raft') || lower.includes('cloud')) return CS_TRUNKS[6]
  return CS_TRUNKS[7]
}

export function createDefaultGraph(): GraphDocument {
  const nodes: GraphNode[] = SEED_SPECS.map((s) => ({
    id: s.id,
    domain: s.domain,
    title: s.title,
    status: s.status ?? 'todo',
    labId: s.labId,
    labInput: s.labInput,
    bookRef: '',
    note: '',
    deps: [...s.deps],
    x: COL_X_START + s.col * COL_X_STEP,
    y: ROW_Y_START + s.row * ROW_Y_STEP,
    custom: false,
  }))
  const edges = buildEdgesFromNodes(nodes)
  return {
    title: 'CS Knowledge Graph',
    nodes,
    edges,
  }
}

export function buildEdgesFromNodes(nodes: GraphNode[]): GraphEdge[] {
  const idSet = new Set(nodes.map((n) => n.id))
  const seen = new Set<string>()
  const edges: GraphEdge[] = []
  for (const node of nodes) {
    for (const dep of node.deps) {
      if (!idSet.has(dep) || dep === node.id) continue
      const key = `${dep}->${node.id}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ id: `e:${key}`, source: dep, target: node.id })
    }
  }
  return edges
}

export function emptyGraphPrefs(): RoadmapGraphPrefs {
  return {
    version: 1,
    title: 'CS Knowledge Graph',
    positions: {},
    extraEdges: [],
    removedEdges: [],
    deletedIds: [],
    labInputs: {},
    customNodes: [],
    importedMode: false,
  }
}

/** Merge SQLite roadmap nodes + preferences layout/edges with builtin 56-node graph. */
export function hydrateGraph(dbNodes: RoadmapNode[], prefs: RoadmapGraphPrefs | null): GraphDocument {
  const safePrefs: RoadmapGraphPrefs = {
    ...emptyGraphPrefs(),
    ...(prefs ?? {}),
    positions: { ...(prefs?.positions ?? {}) },
    extraEdges: [...(prefs?.extraEdges ?? [])],
    removedEdges: [...(prefs?.removedEdges ?? [])],
    deletedIds: [...(prefs?.deletedIds ?? [])],
    labInputs: { ...(prefs?.labInputs ?? {}) },
    customNodes: [...(prefs?.customNodes ?? [])],
  }

  const dbById = new Map<string, RoadmapNode>()
  for (const n of dbNodes) {
    if (n && typeof n.id === 'string') dbById.set(n.id, n)
  }

  const deleted = new Set(safePrefs.deletedIds)
  let nodes: GraphNode[]

  if (safePrefs.importedMode && safePrefs.customNodes.length > 0) {
    nodes = safePrefs.customNodes
      .filter((n) => !deleted.has(n.id))
      .map((n) => {
        const dbRow = dbById.get(n.id)
        const pos = safePrefs.positions[n.id]
        return {
          ...n,
          ...(dbRow
            ? {
                title: dbRow.title || n.title,
                domain: dbRow.domain || n.domain,
                status: dbRow.status ?? n.status,
                labId: dbRow.labId ?? n.labId,
                bookRef: dbRow.bookRef ?? n.bookRef,
                note: dbRow.note ?? n.note,
                deps: Array.isArray(dbRow.deps) && dbRow.deps.length > 0 ? dbRow.deps : n.deps,
              }
            : {}),
          labInput: safePrefs.labInputs[n.id] ?? n.labInput ?? '',
          x: pos?.x ?? n.x,
          y: pos?.y ?? n.y,
        }
      })
  } else {
    const base = createDefaultGraph()
    nodes = base.nodes
      .filter((n) => !deleted.has(n.id))
      .map((n) => {
        const dbRow = dbById.get(n.id)
        const pos = safePrefs.positions[n.id]
        return {
          ...n,
          ...(dbRow
            ? {
                title: dbRow.title || n.title,
                domain: dbRow.domain || n.domain,
                status: dbRow.status ?? n.status,
                labId: dbRow.labId !== undefined ? dbRow.labId : n.labId,
                bookRef: dbRow.bookRef ?? n.bookRef,
                note: dbRow.note ?? n.note,
                deps: Array.isArray(dbRow.deps) ? dbRow.deps : n.deps,
              }
            : {}),
          labInput: safePrefs.labInputs[n.id] ?? n.labInput ?? '',
          x: pos?.x ?? n.x,
          y: pos?.y ?? n.y,
        }
      })

    const existingIds = new Set(nodes.map((n) => n.id))
    // Append custom nodes stored in prefs
    for (const cn of safePrefs.customNodes) {
      if (deleted.has(cn.id) || existingIds.has(cn.id)) continue
      const dbRow = dbById.get(cn.id)
      const pos = safePrefs.positions[cn.id]
      nodes.push({
        ...cn,
        ...(dbRow
          ? {
              title: dbRow.title || cn.title,
              domain: dbRow.domain || cn.domain,
              status: dbRow.status ?? cn.status,
              labId: dbRow.labId ?? cn.labId,
              bookRef: dbRow.bookRef ?? cn.bookRef,
              note: dbRow.note ?? cn.note,
              deps: Array.isArray(dbRow.deps) ? dbRow.deps : cn.deps,
            }
          : {}),
        labInput: safePrefs.labInputs[cn.id] ?? cn.labInput ?? '',
        x: pos?.x ?? cn.x,
        y: pos?.y ?? cn.y,
        custom: true,
      })
      existingIds.add(cn.id)
    }

    // Append any user-created SQLite nodes outside builtin + legacy dev stubs
    let extraIndex = 0
    for (const dbRow of dbNodes) {
      if (
        !dbRow?.id ||
        existingIds.has(dbRow.id) ||
        deleted.has(dbRow.id) ||
        BUILTIN_NODE_IDS.has(dbRow.id) ||
        LEGACY_BRIDGE_MOCK_IDS.has(dbRow.id)
      ) {
        continue
      }
      const pos = safePrefs.positions[dbRow.id]
      nodes.push({
        ...dbRow,
        labInput: safePrefs.labInputs[dbRow.id] ?? '',
        x: pos?.x ?? COL_X_START + (extraIndex % 4) * COL_X_STEP,
        y: pos?.y ?? ROW_Y_START + 7 * ROW_Y_STEP + Math.floor(extraIndex / 4) * ROW_Y_STEP,
        custom: true,
      })
      existingIds.add(dbRow.id)
      extraIndex++
    }
  }

  const removedEdgeSet = new Set(safePrefs.removedEdges)
  const edgeMap = new Map<string, GraphEdge>()
  for (const e of buildEdgesFromNodes(nodes)) {
    if (!removedEdgeSet.has(e.id)) edgeMap.set(e.id, e)
  }
  const nodeIdSet = new Set(nodes.map((n) => n.id))
  for (const e of safePrefs.extraEdges) {
    if (nodeIdSet.has(e.source) && nodeIdSet.has(e.target) && e.source !== e.target && !removedEdgeSet.has(e.id)) {
      edgeMap.set(e.id, e)
    }
  }

  return {
    title: safePrefs.title || 'CS Knowledge Graph',
    nodes,
    edges: [...edgeMap.values()],
  }
}

/** Export current graph to roadmap.sh compatible JSON. */
export function exportToRoadmapShJson(doc: GraphDocument): RoadmapShJson {
  return {
    title: doc.title,
    nodes: doc.nodes.map((n) => ({
      id: n.id,
      type: 'topic',
      position: { x: Math.round(n.x), y: Math.round(n.y) },
      data: {
        label: n.title,
        domain: n.domain,
        status: n.status,
        labId: n.labId || '',
        labInput: n.labInput || '',
        bookRef: n.bookRef || '',
        note: n.note || '',
      },
    })),
    edges: doc.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
    })),
  }
}

const DECORATIVE_ROADMAP_SH_TYPES = new Set(['vertical', 'horizontal', 'legend', 'links-group', 'paragraph'])

function inferDomainFromLabel(label: string): DomainId {
  const s = label.toLowerCase()
  if (/(bit|float|ieee|utf|unicode|endian|binary|hex|byte|align)/.test(s)) return 'bits'
  if (/(algo|sort|tree|graph|heap|hash|dp|dynamic|search|big-?o|queue|stack|list)/.test(s)) return 'dsa'
  if (/(cpu|riscv|risc-v|arm|x86|pipeline|cache|memory|page|tlb|os|kernel|thread|process|mutex|sched|syscall)/.test(s))
    return 'arch'
  if (/(tcp|udp|ip|cidr|dns|http|quic|tls|bgp|network|socket|routing|osi)/.test(s)) return 'net'
  if (/(compil|lex|pars|ast|regex|nfa|dfa|ssa|llvm|gc|type|runtime|bytecode|vm)/.test(s)) return 'compiler'
  if (/(sql|db|database|b\+?tree|lsm|wal|mvcc|index|join|postgres|sqlite|transaction)/.test(s)) return 'db'
  if (/(raft|paxos|dist|cap|crdt|gossip|consistent|replica|shard|2pc|saga|clock|consensus)/.test(s)) return 'dist'
  if (/(ux|ui|wcag|color|hct|layout|css|accessibility|design|render)/.test(s)) return 'ux'
  if (/(crypto|sha|aes|rsa|ecdh|tls|oauth|jwt|cors|csp|auth|sec|xss|csrf)/.test(s)) return 'sec'
  return 'dsa'
}

/**
 * Parse both mdr-roadmap JSON and standard upstream roadmap.sh JSON files.
 * Throws a concise Error if payload is invalid.
 */
export function parseRoadmapShJson(raw: unknown): GraphDocument {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid JSON object')
  }
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.nodes)) {
    throw new Error('Missing "nodes" array')
  }

  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Imported Roadmap'
  const rawNodes = obj.nodes as Array<Record<string, unknown>>
  const rawEdges = Array.isArray(obj.edges) ? (obj.edges as Array<Record<string, unknown>>) : []

  // Pre-scan valid nodes so we can normalize coordinates if needed
  const parsed: GraphNode[] = []
  const seenIds = new Set<string>()
  let autoIndex = 0

  for (const item of rawNodes) {
    if (!item || typeof item !== 'object') continue
    const nodeType = typeof item.type === 'string' ? item.type.toLowerCase() : 'topic'
    if (DECORATIVE_ROADMAP_SH_TYPES.has(nodeType)) continue

    const data = (item.data && typeof item.data === 'object' ? item.data : {}) as Record<string, unknown>
    const labelRaw = data.label ?? data.text ?? item.title ?? item.label
    const label = typeof labelRaw === 'string' ? labelRaw.trim() : ''
    if (!label) continue

    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `node-${autoIndex + 1}`
    if (seenIds.has(rawId)) continue
    seenIds.add(rawId)

    const rawDomain = typeof data.domain === 'string' && data.domain.trim() ? data.domain.trim() : ''
    const domain = rawDomain
      ? rawDomain.toLowerCase() === 'ux'
        ? 'ux'
        : getTrunkForDomain(rawDomain).id
      : inferDomainFromLabel(label)

    const rawStatus = data.status
    const status: RoadmapNode['status'] =
      rawStatus === 'done' || rawStatus === 'learning' || rawStatus === 'todo' ? rawStatus : 'todo'

    const pos = item.position as { x?: unknown; y?: unknown } | undefined
    const hasPos = pos && typeof pos.x === 'number' && Number.isFinite(pos.x) && typeof pos.y === 'number' && Number.isFinite(pos.y)
    const x = hasPos ? (pos.x as number) : COL_X_START + (autoIndex % 6) * COL_X_STEP
    const y = hasPos ? (pos.y as number) : ROW_Y_START + Math.floor(autoIndex / 6) * ROW_Y_STEP

    const trunk = getTrunkForDomain(domain)
    const labId =
      typeof data.labId === 'string'
        ? data.labId
        : domain === 'ux'
          ? 'ux'
          : trunk.defaultLabId

    parsed.push({
      id: rawId,
      domain,
      title: label,
      status,
      labId,
      labInput: typeof data.labInput === 'string' ? data.labInput : '',
      bookRef: typeof data.bookRef === 'string' ? data.bookRef : '',
      note: typeof data.note === 'string' ? data.note : '',
      deps: [],
      x,
      y,
      custom: true,
    })
    autoIndex++
  }

  if (parsed.length === 0) {
    throw new Error('No topic nodes found in JSON')
  }

  // Normalize negative coordinates gently into positive canvas space
  let minX = Infinity
  let minY = Infinity
  for (const n of parsed) {
    if (n.x < minX) minX = n.x
    if (n.y < minY) minY = n.y
  }
  const shiftX = minX < 30 ? 48 - minX : 0
  const shiftY = minY < 30 ? 64 - minY : 0
  if (shiftX !== 0 || shiftY !== 0) {
    for (const n of parsed) {
      n.x = Math.round(n.x + shiftX)
      n.y = Math.round(n.y + shiftY)
    }
  }

  const nodeMap = new Map(parsed.map((n) => [n.id, n]))
  const edges: GraphEdge[] = []
  const edgeKeys = new Set<string>()

  for (const e of rawEdges) {
    if (!e || typeof e !== 'object') continue
    const source = typeof e.source === 'string' ? e.source.trim() : ''
    const target = typeof e.target === 'string' ? e.target.trim() : ''
    if (!source || !target || source === target) continue
    if (!nodeMap.has(source) || !nodeMap.has(target)) continue
    const key = `${source}->${target}`
    if (edgeKeys.has(key)) continue
    edgeKeys.add(key)
    const id = typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `e:${key}`
    edges.push({ id, source, target })
    const targetNode = nodeMap.get(target)!
    if (!targetNode.deps.includes(source)) {
      targetNode.deps.push(source)
    }
  }

  return { title, nodes: parsed, edges }
}

export function getColumnHeaderX(colIndex: number): number {
  return COL_X_START + colIndex * COL_X_STEP
}
