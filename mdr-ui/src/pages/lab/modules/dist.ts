/**
 * Distributed Systems Lab Module (mdr://lab?module=dist)
 * 1. Raft Consensus — 5-node interactive cluster, Kill/Restart, Network Partition, Client Write
 * 2. Consistent Hashing Ring — 0..360° ring, Virtual Nodes slider, Key Migration % & load bar
 * 3. Bloom Filter — configurable m & k, bit grid, Hit/FP/Miss, empirical vs theoretical FP
 * 4. Rate Limiters — live Token Bucket vs Leaky Bucket vs Sliding Window timeline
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

type DistSubTab = 'raft' | 'hash' | 'bloom' | 'ratelimit'

// ── Shared Hash Helpers ─────────────────────────────────────────────────────

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function murmurMix32(str: string): number {
  let h = 0x9e3779b9
  for (let i = 0; i < str.length; i++) {
    let k = str.charCodeAt(i)
    k = Math.imul(k, 0xcc9e2d51)
    k = (k << 15) | (k >>> 17)
    k = Math.imul(k, 0x1b873593)
    h ^= k
    h = (h << 13) | (h >>> 19)
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0
  }
  h ^= str.length
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b) >>> 0
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35) >>> 0
  h ^= h >>> 16
  return (h >>> 0) || 1
}

// ── 1. Raft Consensus Engine ────────────────────────────────────────────────

type RaftRole = 'follower' | 'candidate' | 'leader'

interface RaftLogEntry {
  term: number
  cmd: string
}

interface RaftNode {
  id: number // 0..4 (displayed N1..N5)
  alive: boolean
  role: RaftRole
  term: number
  votedFor: number | null
  votes: number[]
  electionTimer: number
  electionTimeout: number
  heartbeatTimer: number
  log: RaftLogEntry[]
  commitIndex: number
  nextIndex: number[]
  matchIndex: number[]
}

interface RaftPacket {
  id: number
  from: number
  to: number
  kind: 'RequestVote' | 'VoteGranted' | 'AppendEntries' | 'AppendAck'
  term: number
  progress: number // 0..1 (reaches 1 in 2 ticks)
  entries?: RaftLogEntry[]
  prevLogIndex?: number
  prevLogTerm?: number
  leaderCommit?: number
  success?: boolean
  matchIdx?: number
  dropped?: boolean
}

interface RaftSnapshot {
  tick: number
  nodes: RaftNode[]
  packets: RaftPacket[]
  partitioned: boolean
  note: string
}

function cloneRaftNodes(nodes: RaftNode[]): RaftNode[] {
  return nodes.map((n) => ({
    ...n,
    votes: [...n.votes],
    log: n.log.map((e) => ({ ...e })),
    nextIndex: [...n.nextIndex],
    matchIndex: [...n.matchIndex],
  }))
}

function clonePackets(pkts: RaftPacket[]): RaftPacket[] {
  return pkts.map((p) => ({
    ...p,
    entries: p.entries ? p.entries.map((e) => ({ ...e })) : undefined,
  }))
}

class RaftCluster {
  nodes: RaftNode[] = []
  packets: RaftPacket[] = []
  partitioned = false
  tick = 0
  cmdSeq = 1
  pktSeq = 1
  lastNote = 'Cluster initialized (5 followers)'
  history: RaftSnapshot[] = []

  constructor() {
    this.reset()
  }

  reset() {
    this.tick = 0
    this.cmdSeq = 1
    this.pktSeq = 1
    this.partitioned = false
    this.packets = []
    // Staggered election timeouts so N1 starts election cleanly on early ticks
    const timeouts = [4, 9, 12, 15, 18]
    this.nodes = Array.from({ length: 5 }, (_, i) => ({
      id: i,
      alive: true,
      role: 'follower',
      term: 1,
      votedFor: null,
      votes: [],
      electionTimer: 0,
      electionTimeout: timeouts[i],
      heartbeatTimer: 0,
      log: [],
      commitIndex: 0,
      nextIndex: [1, 1, 1, 1, 1],
      matchIndex: [0, 0, 0, 0, 0],
    }))
    this.lastNote = 'Ready · Click node to kill/restart'
    this.history = [this.capture()]
  }

  capture(): RaftSnapshot {
    return {
      tick: this.tick,
      nodes: cloneRaftNodes(this.nodes),
      packets: clonePackets(this.packets),
      partitioned: this.partitioned,
      note: this.lastNote,
    }
  }

  restore(snap: RaftSnapshot) {
    this.tick = snap.tick
    this.nodes = cloneRaftNodes(snap.nodes)
    this.packets = clonePackets(snap.packets)
    this.partitioned = snap.partitioned
    this.lastNote = snap.note
  }

  canCommunicate(a: number, b: number): boolean {
    if (!this.partitioned) return true
    const sideA = a < 2 // N1, N2
    const sideB = b < 2 // N3, N4, N5
    return sideA === sideB
  }

  toggleNode(id: number) {
    const n = this.nodes[id]
    if (!n) return
    n.alive = !n.alive
    if (!n.alive) {
      n.role = 'follower'
      n.votes = []
      this.lastNote = `N${id + 1} killed`
    } else {
      n.role = 'follower'
      n.electionTimer = 0
      n.electionTimeout = 6 + ((id * 3 + this.tick) % 8)
      this.lastNote = `N${id + 1} restarted`
    }
    this.recordHistory()
  }

  togglePartition() {
    this.partitioned = !this.partitioned
    this.lastNote = this.partitioned
      ? 'Partition ON: [N1,N2] | [N3,N4,N5]'
      : 'Partition healed: full mesh'
    this.recordHistory()
  }

  triggerElection() {
    // Pick an alive follower (prefer majority partition if partitioned)
    const aliveFollowers = this.nodes.filter((n) => n.alive && n.role !== 'leader')
    const target =
      (this.partitioned
        ? aliveFollowers.find((n) => n.id >= 2)
        : aliveFollowers[0]) ?? aliveFollowers[0]
    if (!target) return
    this.startElection(target)
    this.recordHistory()
  }

  clientWrite(): boolean {
    // Prefer leader in majority partition if multiple leaders exist during partition
    const leaders = this.nodes.filter((n) => n.alive && n.role === 'leader')
    const leader = leaders.find((l) => l.id >= 2) ?? leaders[0]
    if (!leader) {
      this.lastNote = 'No leader — wait for election'
      return false
    }
    const cmd = `x=${this.cmdSeq++}`
    leader.log.push({ term: leader.term, cmd })
    leader.matchIndex[leader.id] = leader.log.length
    this.sendAppendEntries(leader)
    this.lastNote = `Client write '${cmd}' → N${leader.id + 1} (term ${leader.term})`
    this.recordHistory()
    return true
  }

  private startElection(n: RaftNode) {
    n.term += 1
    n.role = 'candidate'
    n.votedFor = n.id
    n.votes = [n.id]
    n.electionTimer = 0
    n.electionTimeout = 8 + ((n.id * 5 + this.tick) % 9)
    const lastIdx = n.log.length
    const lastTerm = lastIdx > 0 ? n.log[lastIdx - 1].term : 0
    for (const peer of this.nodes) {
      if (peer.id === n.id) continue
      this.packets.push({
        id: this.pktSeq++,
        from: n.id,
        to: peer.id,
        kind: 'RequestVote',
        term: n.term,
        progress: 0.15,
        prevLogIndex: lastIdx,
        prevLogTerm: lastTerm,
        dropped: !this.canCommunicate(n.id, peer.id),
      })
    }
    this.lastNote = `N${n.id + 1} Candidate (term ${n.term})`
  }

  private sendAppendEntries(leader: RaftNode) {
    leader.heartbeatTimer = 0
    for (const peer of this.nodes) {
      if (peer.id === leader.id) continue
      const nextIdx = Math.max(1, Math.min(leader.nextIndex[peer.id], leader.log.length + 1))
      const prevLogIndex = nextIdx - 1
      const prevLogTerm = prevLogIndex > 0 ? (leader.log[prevLogIndex - 1]?.term ?? 0) : 0
      const entries = leader.log.slice(prevLogIndex)
      this.packets.push({
        id: this.pktSeq++,
        from: leader.id,
        to: peer.id,
        kind: 'AppendEntries',
        term: leader.term,
        progress: 0.15,
        prevLogIndex,
        prevLogTerm,
        entries: entries.map((e) => ({ ...e })),
        leaderCommit: leader.commitIndex,
        dropped: !this.canCommunicate(leader.id, peer.id),
      })
    }
  }

  step() {
    this.tick += 1
    let noteUpdated = false

    // 1. Advance packets in flight
    const remaining: RaftPacket[] = []
    const delivered: RaftPacket[] = []
    for (const pkt of this.packets) {
      pkt.progress += 0.45
      if (pkt.dropped && pkt.progress >= 0.55) {
        continue // visibly dropped at partition boundary
      }
      if (pkt.progress >= 1) {
        delivered.push(pkt)
      } else {
        remaining.push(pkt)
      }
    }
    this.packets = remaining

    // 2. Deliver arrived packets
    for (const pkt of delivered) {
      const dst = this.nodes[pkt.to]
      if (!dst || !dst.alive) continue
      if (!this.canCommunicate(pkt.from, pkt.to)) continue

      if (pkt.term > dst.term) {
        dst.term = pkt.term
        dst.role = 'follower'
        dst.votedFor = null
        dst.votes = []
      }

      if (pkt.kind === 'RequestVote') {
        const myLastIdx = dst.log.length
        const myLastTerm = myLastIdx > 0 ? dst.log[myLastIdx - 1].term : 0
        const candTerm = pkt.prevLogTerm ?? 0
        const candIdx = pkt.prevLogIndex ?? 0
        const upToDate = candTerm > myLastTerm || (candTerm === myLastTerm && candIdx >= myLastIdx)
        const canVote =
          pkt.term >= dst.term &&
          (dst.votedFor === null || dst.votedFor === pkt.from) &&
          upToDate
        if (canVote) {
          dst.votedFor = pkt.from
          dst.electionTimer = 0
          this.packets.push({
            id: this.pktSeq++,
            from: dst.id,
            to: pkt.from,
            kind: 'VoteGranted',
            term: dst.term,
            progress: 0.15,
            success: true,
            dropped: !this.canCommunicate(dst.id, pkt.from),
          })
        }
      } else if (pkt.kind === 'VoteGranted') {
        if (dst.role === 'candidate' && pkt.term === dst.term && pkt.success) {
          if (!dst.votes.includes(pkt.from)) dst.votes.push(pkt.from)
          if (dst.votes.length >= 3) {
            dst.role = 'leader'
            dst.nextIndex = this.nodes.map(() => dst.log.length + 1)
            dst.matchIndex = this.nodes.map(() => 0)
            dst.matchIndex[dst.id] = dst.log.length
            this.lastNote = `N${dst.id + 1} elected Leader (term ${dst.term}, ${dst.votes.length}/5 votes)`
            noteUpdated = true
            this.sendAppendEntries(dst)
          }
        }
      } else if (pkt.kind === 'AppendEntries') {
        if (pkt.term < dst.term) {
          this.packets.push({
            id: this.pktSeq++,
            from: dst.id,
            to: pkt.from,
            kind: 'AppendAck',
            term: dst.term,
            progress: 0.15,
            success: false,
            matchIdx: 0,
            dropped: !this.canCommunicate(dst.id, pkt.from),
          })
        } else {
          dst.role = 'follower'
          dst.electionTimer = 0
          const prevIdx = pkt.prevLogIndex ?? 0
          const prevTerm = pkt.prevLogTerm ?? 0
          const logOk =
            prevIdx === 0 || (dst.log.length >= prevIdx && dst.log[prevIdx - 1].term === prevTerm)
          if (logOk) {
            const entries = pkt.entries ?? []
            if (entries.length > 0) {
              dst.log = dst.log.slice(0, prevIdx).concat(entries.map((e) => ({ ...e })))
            }
            const leaderCommit = pkt.leaderCommit ?? 0
            if (leaderCommit > dst.commitIndex) {
              dst.commitIndex = Math.min(leaderCommit, dst.log.length)
            }
            this.packets.push({
              id: this.pktSeq++,
              from: dst.id,
              to: pkt.from,
              kind: 'AppendAck',
              term: dst.term,
              progress: 0.15,
              success: true,
              matchIdx: dst.log.length,
              dropped: !this.canCommunicate(dst.id, pkt.from),
            })
          } else {
            this.packets.push({
              id: this.pktSeq++,
              from: dst.id,
              to: pkt.from,
              kind: 'AppendAck',
              term: dst.term,
              progress: 0.15,
              success: false,
              matchIdx: Math.max(0, prevIdx - 1),
              dropped: !this.canCommunicate(dst.id, pkt.from),
            })
          }
        }
      } else if (pkt.kind === 'AppendAck') {
        if (dst.role === 'leader' && pkt.term === dst.term) {
          if (pkt.success) {
            const mIdx = pkt.matchIdx ?? 0
            dst.matchIndex[pkt.from] = Math.max(dst.matchIndex[pkt.from], mIdx)
            dst.nextIndex[pkt.from] = dst.matchIndex[pkt.from] + 1
            // Check quorum commit for current term entries
            for (let N = dst.log.length; N > dst.commitIndex; N--) {
              if (dst.log[N - 1].term !== dst.term) continue
              let replicated = 0
              for (let j = 0; j < 5; j++) {
                if (dst.matchIndex[j] >= N) replicated++
              }
              if (replicated >= 3) {
                dst.commitIndex = N
                this.lastNote = `Committed #${N} (${dst.log[N - 1].cmd}) by quorum (${replicated}/5)`
                noteUpdated = true
                break
              }
            }
          } else {
            dst.nextIndex[pkt.from] = Math.max(1, dst.nextIndex[pkt.from] - 1)
          }
        }
      }
    }

    // 3. Advance node timers
    for (const n of this.nodes) {
      if (!n.alive) continue
      if (n.role === 'leader') {
        n.heartbeatTimer += 1
        if (n.heartbeatTimer >= 4) {
          this.sendAppendEntries(n)
        }
      } else {
        n.electionTimer += 1
        if (n.electionTimer >= n.electionTimeout) {
          this.startElection(n)
          noteUpdated = true
        }
      }
    }

    if (!noteUpdated) {
      const leaders = this.nodes.filter((n) => n.alive && n.role === 'leader')
      if (leaders.length > 0) {
        this.lastNote = `Tick ${this.tick} · Leader ${leaders.map((l) => `N${l.id + 1}(T${l.term})`).join(', ')}`
      } else {
        this.lastNote = `Tick ${this.tick} · Electing leader`
      }
    }

    this.recordHistory()
  }

  private recordHistory() {
    this.history.push(this.capture())
    if (this.history.length > 160) this.history.shift()
  }
}

// ── 2. Consistent Hashing Model ─────────────────────────────────────────────

const NODE_COLORS = ['#1a73e8', '#188038', '#9334e6', '#e37400', '#d93025', '#00897b', '#c2185b', '#5e35b1']

interface HashRingPoint {
  hash: number
  angle: number // 0..2*PI
  nodeName: string
  vIdx: number
}

interface HashKeyPoint {
  key: string
  hash: number
  angle: number
  owner: string
  migrated: boolean
}

function computeRing(
  nodes: string[],
  vnodes: number,
  keys: string[],
  prevOwners: Map<string, string>,
): { points: HashRingPoint[]; keyPoints: HashKeyPoint[]; migratedCount: number } {
  const points: HashRingPoint[] = []
  for (const name of nodes) {
    for (let v = 0; v < vnodes; v++) {
      const h = fnv1a32(`${name}#v${v}`)
      points.push({
        hash: h,
        angle: (h / 0xffffffff) * Math.PI * 2,
        nodeName: name,
        vIdx: v,
      })
    }
  }
  points.sort((a, b) => a.hash - b.hash)

  let migratedCount = 0
  const keyPoints: HashKeyPoint[] = keys.map((key) => {
    const h = fnv1a32(key)
    const angle = (h / 0xffffffff) * Math.PI * 2
    let owner = points[0]?.nodeName ?? '—'
    for (const pt of points) {
      if (pt.hash >= h) {
        owner = pt.nodeName
        break
      }
    }
    const prev = prevOwners.get(key)
    const migrated = prev !== undefined && prev !== owner
    if (migrated) migratedCount++
    return { key, hash: h, angle, owner, migrated }
  })

  return { points, keyPoints, migratedCount }
}

// ── 3. Bloom Filter Model ───────────────────────────────────────────────────

function bloomIndices(item: string, m: number, k: number): number[] {
  const h1 = fnv1a32(item)
  const h2 = murmurMix32(item)
  const out: number[] = []
  for (let i = 0; i < k; i++) {
    const idx = ((h1 + Math.imul(i, h2) + i * i) >>> 0) % m
    out.push(idx)
  }
  return out
}

// ── 4. Rate Limiters Model ──────────────────────────────────────────────────

interface LimiterEvent {
  t: number // ms timestamp
  accepted: boolean
}

interface LimiterStats {
  accepted: number
  dropped: number
  events: LimiterEvent[]
}

class RateLimiterSim {
  rate = 4 // req / s
  capacity = 6
  // Token bucket
  tokens = 6
  lastUpdate = performance.now()
  // Leaky bucket
  water = 0
  // Sliding window (1000ms window, max = capacity)
  windowHits: number[] = []

  stats: Record<'token' | 'leaky' | 'sliding', LimiterStats> = {
    token: { accepted: 0, dropped: 0, events: [] },
    leaky: { accepted: 0, dropped: 0, events: [] },
    sliding: { accepted: 0, dropped: 0, events: [] },
  }

  reset() {
    this.tokens = this.capacity
    this.water = 0
    this.windowHits = []
    this.lastUpdate = performance.now()
    this.stats = {
      token: { accepted: 0, dropped: 0, events: [] },
      leaky: { accepted: 0, dropped: 0, events: [] },
      sliding: { accepted: 0, dropped: 0, events: [] },
    }
  }

  tick(now: number) {
    const dt = Math.max(0, (now - this.lastUpdate) / 1000)
    this.lastUpdate = now
    this.tokens = Math.min(this.capacity, this.tokens + dt * this.rate)
    this.water = Math.max(0, this.water - dt * this.rate)
    const cutoff = now - 1000
    while (this.windowHits.length > 0 && this.windowHits[0] < cutoff) {
      this.windowHits.shift()
    }
    const evCut = now - 12000
    for (const s of Object.values(this.stats)) {
      while (s.events.length > 0 && s.events[0].t < evCut) s.events.shift()
    }
  }

  sendRequest(now = performance.now()) {
    this.tick(now)

    // 1. Token Bucket
    const tokOk = this.tokens >= 1
    if (tokOk) this.tokens -= 1
    this.record('token', now, tokOk)

    // 2. Leaky Bucket
    const leakOk = this.water + 1 <= this.capacity
    if (leakOk) this.water += 1
    this.record('leaky', now, leakOk)

    // 3. Sliding Window (1s window, cap = capacity)
    const slidOk = this.windowHits.length < this.capacity
    if (slidOk) this.windowHits.push(now)
    this.record('sliding', now, slidOk)
  }

  private record(kind: 'token' | 'leaky' | 'sliding', t: number, accepted: boolean) {
    const s = this.stats[kind]
    if (accepted) s.accepted++
    else s.dropped++
    s.events.push({ t, accepted })
  }
}

// ── Module Definition ───────────────────────────────────────────────────────

const DIST_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2 6.2 16.8"/><path d="M13.2 7.2 17.8 16.8"/><path d="M7.5 19h9"/></svg>`

export const distModule: LabModuleDefinition = {
  id: 'dist',
  titleEn: 'Distributed',
  titleZh: '分布式',
  iconSvg: DIST_ICON,
  aliases: ['dist', 'raft', 'hash', 'bloom', 'ratelimit', 'distributed'],

  mount(ctx: LabContext): LabModuleInstance {
    const root = ctx.container
    root.innerHTML = ''

    let activeSub: DistSubTab = 'raft'
    if (ctx.initialSub) {
      if (/hash|ring/i.test(ctx.initialSub)) activeSub = 'hash'
      else if (/bloom/i.test(ctx.initialSub)) activeSub = 'bloom'
      else if (/rate|limit|bucket/i.test(ctx.initialSub)) activeSub = 'ratelimit'
    }

    const cleanups: (() => void)[] = []
    let subCleanups: (() => void)[] = []
    let activeRedraw: (() => void) | null = null

    const themeObs = new MutationObserver(() => activeRedraw?.())
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    cleanups.push(() => themeObs.disconnect())

    function clearSubCleanups() {
      for (const fn of subCleanups) fn()
      subCleanups = []
      activeRedraw = null
    }

    // Persistent module states across sub-tab switches
    const raft = new RaftCluster()
    let raftHistIdx = 0

    let ringNodes = ['Node-A', 'Node-B', 'Node-C']
    let ringVnodes = 4
    let ringKeys: string[] = Array.from({ length: 24 }, (_, i) => `user:${100 + i}`)
    let prevKeyOwners = new Map<string, string>()
    let lastMigrationPct = 0
    let lastMigratedCount = 0

    let bloomM = 64
    let bloomK = 3
    let bloomBits = new Uint8Array(bloomM)
    let bloomInserted = new Set<string>(['raft', 'paxos', 'gossip', 'merkle', 'mvcc', 'lsm'])
    let bloomHighlight: number[] = []
    let bloomQueryState: { word: string; status: 'idle' | 'hit' | 'fp' | 'miss'; slots: number[] } = {
      word: '',
      status: 'idle',
      slots: [],
    }
    const rebuildBloom = () => {
      bloomBits = new Uint8Array(bloomM)
      for (const item of bloomInserted) {
        for (const idx of bloomIndices(item, bloomM, bloomK)) bloomBits[idx] = 1
      }
    }
    rebuildBloom()

    const limiter = new RateLimiterSim()

    // Sub-tabs bar
    const subBar = el('div', { class: 'lab-subbar' })
    const tabsEl = createSubTabs<DistSubTab>(
      [
        { id: 'raft', label: 'Raft Consensus' },
        { id: 'hash', label: 'Consistent Hash' },
        { id: 'bloom', label: 'Bloom Filter' },
        { id: 'ratelimit', label: 'Rate Limiters' },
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

    // ── Sub-tab 1: Raft Consensus ───────────────────────────────────────────

    function renderRaftTab() {
      clearSubCleanups()
      body.innerHTML = ''

      const writeBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Client Write' })
      const electBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Trigger Election' })
      const tickBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '+1 Tick' })
      const resetBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Reset' })

      const partBtn = el('button', {
        type: 'button',
        class: `mdr-btn mdr-btn-sm ${raft.partitioned ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`,
        text: raft.partitioned ? 'Heal Partition' : 'Partition [1,2]|[3,4,5]',
      })
      ctx.timeline.setWhatIf(partBtn)

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:320px;cursor:pointer;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)

      const logWrap = el('div', { class: 'lab-table-wrap', style: 'max-height:320px;' })

      const clusterBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: '5-Node Cluster · Click Node to Kill/Restart' }),
          el('div', { class: 'lab-toolbar' }, [writeBtn, electBtn, tickBtn, resetBtn]),
        ]),
        canvasWrap,
      ])

      const logBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Replicated Logs' }),
          el('span', { class: 'lab-tag pri', text: 'Quorum = 3/5' }),
        ]),
        logWrap,
      ])

      body.appendChild(el('div', { class: 'lab-grid-main-side' }, [clusterBox, logBox]))

      let nodePositions: { x: number; y: number; r: number }[] = []

      function syncPartBtn() {
        partBtn.textContent = raft.partitioned ? 'Partition: ON (Heal)' : 'Partition [1,2]|[3,4,5]'
        partBtn.className = `mdr-btn mdr-btn-sm ${raft.partitioned ? 'mdr-btn-filled' : 'mdr-btn-tonal'}`
      }

      function renderLogMatrix() {
        const rows = raft.nodes
          .map((n) => {
            const roleTag = !n.alive
              ? `<span class="lab-tag err">DEAD</span>`
              : n.role === 'leader'
                ? `<span class="lab-tag ok">LDR</span>`
                : n.role === 'candidate'
                  ? `<span class="lab-tag warn">CND</span>`
                  : `<span class="lab-tag">FLW</span>`
            const cells = n.log
              .slice(-6)
              .map((entry, idx) => {
                const absIdx = Math.max(0, n.log.length - 6) + idx + 1
                const committed = absIdx <= n.commitIndex
                return `<span class="lab-tag ${committed ? 'ok' : 'warn'}" style="margin-right:3px;">T${entry.term}:${escHtml(entry.cmd)}</span>`
              })
              .join('')
            return `<tr>
              <td><b>N${n.id + 1}</b></td>
              <td>${roleTag}</td>
              <td>T${n.term}</td>
              <td>${n.commitIndex}</td>
              <td>${cells || '<span class="mdr-muted">—</span>'}</td>
            </tr>`
          })
          .join('')
        logWrap.innerHTML = `<table class="lab-table"><thead><tr><th>Node</th><th>Role</th><th>Term</th><th>Cmt</th><th>Log</th></tr></thead><tbody>${rows}</tbody></table>`
      }

      function drawRaft() {
        const p = getThemePalette()
        const w = Math.max(320, canvasWrap.clientWidth || 540)
        const h = 320
        const c = setupCanvas(canvas, w, h)
        c.clearRect(0, 0, w, h)

        const cx = w / 2
        const cy = h / 2 + 4
        const rx = Math.min(w * 0.36, 170)
        const ry = Math.min(h * 0.37, 114)
        const nodeR = 29

        // Place N1, N2 on left; N3, N4, N5 on right so vertical partition line is crisp!
        const coords: [number, number][] = [
          [cx - rx * 0.85, cy - ry * 0.58], // N1
          [cx - rx * 0.85, cy + ry * 0.62], // N2
          [cx + rx * 0.28, cy - ry * 0.82], // N3
          [cx + rx * 0.92, cy + ry * 0.05], // N4
          [cx + rx * 0.28, cy + ry * 0.84], // N5
        ]
        nodePositions = coords.map(([x, y]) => ({ x, y, r: nodeR }))

        // Mesh links
        for (let i = 0; i < 5; i++) {
          for (let j = i + 1; j < 5; j++) {
            const blocked = !raft.canCommunicate(i, j)
            c.strokeStyle = blocked ? 'transparent' : p.outlineVariant
            c.globalAlpha = blocked ? 0 : 0.35
            c.lineWidth = 1
            c.beginPath()
            c.moveTo(coords[i][0], coords[i][1])
            c.lineTo(coords[j][0], coords[j][1])
            c.stroke()
          }
        }
        c.globalAlpha = 1

        // Partition wall
        if (raft.partitioned) {
          const wallX = cx - rx * 0.28
          c.save()
          c.strokeStyle = p.error
          c.lineWidth = 2
          c.setLineDash([6, 5])
          c.beginPath()
          c.moveTo(wallX, 16)
          c.lineTo(wallX, h - 16)
          c.stroke()
          c.restore()
          c.fillStyle = p.error
          c.font = resolveCanvasFont('mono', 10, 700)
          c.textAlign = 'center'
          c.fillText('PARTITION', wallX, 12)
        }

        // Flying packets
        for (const pkt of raft.packets) {
          const a = coords[pkt.from]
          const b = coords[pkt.to]
          const t = Math.min(1, pkt.progress)
          const px = a[0] + (b[0] - a[0]) * t
          const py = a[1] + (b[1] - a[1]) * t
          const color =
            pkt.dropped
              ? p.error
              : pkt.kind === 'RequestVote'
                ? p.warning
                : pkt.kind === 'VoteGranted'
                  ? p.tertiary
                  : pkt.kind === 'AppendEntries'
                    ? p.primary
                    : p.success

          c.fillStyle = color
          c.beginPath()
          c.arc(px, py, 6, 0, Math.PI * 2)
          c.fill()

          c.fillStyle = p.onPrimary
          c.font = resolveCanvasFont('mono', 8, 700)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          const tag =
            pkt.dropped
              ? '×'
              : pkt.kind === 'RequestVote'
                ? 'V'
                : pkt.kind === 'VoteGranted'
                  ? '✓'
                  : pkt.kind === 'AppendEntries'
                    ? 'A'
                    : 'K'
          c.fillText(tag, px, py + 0.5)
        }

        // Nodes
        for (const n of raft.nodes) {
          const { x, y, r } = nodePositions[n.id]

          // Election timeout progress arc (followers/candidates)
          if (n.alive && n.role !== 'leader') {
            const frac = Math.min(1, n.electionTimer / Math.max(1, n.electionTimeout))
            c.strokeStyle = n.role === 'candidate' ? p.warning : p.primary
            c.lineWidth = 3
            c.beginPath()
            c.arc(x, y, r + 4, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2)
            c.stroke()
          }

          c.fillStyle = !n.alive
            ? p.errorContainer
            : n.role === 'leader'
              ? p.successContainer
              : n.role === 'candidate'
                ? p.warningContainer
                : p.surfaceContainer
          c.strokeStyle = !n.alive
            ? p.error
            : n.role === 'leader'
              ? p.success
              : n.role === 'candidate'
                ? p.warning
                : p.outline
          c.lineWidth = n.role === 'leader' ? 2.6 : 1.5
          c.beginPath()
          c.arc(x, y, r, 0, Math.PI * 2)
          c.fill()
          c.stroke()

          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillStyle = !n.alive ? p.error : p.onSurface
          c.font = resolveCanvasFont('mono', 12, 700)
          c.fillText(`N${n.id + 1}`, x, y - 8)

          c.font = resolveCanvasFont('mono', 9.5, 600)
          c.fillStyle = !n.alive
            ? p.error
            : n.role === 'leader'
              ? p.success
              : n.role === 'candidate'
                ? p.warning
                : p.onSurfaceVariant
          const roleShort = !n.alive ? 'DEAD' : n.role === 'leader' ? 'LEADER' : n.role === 'candidate' ? 'CAND' : 'FOLL'
          c.fillText(roleShort, x, y + 6)

          c.fillStyle = p.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 9, 500)
          c.fillText(`T${n.term} C${n.commitIndex}`, x, y + 18)
        }

        // Legend bottom-left
        c.textAlign = 'left'
        c.font = resolveCanvasFont('mono', 10, 500)
        c.fillStyle = p.onSurfaceVariant
        c.fillText('V:ReqVote  ✓:Vote  A:Append  K:Ack  ×:Drop', 10, h - 10)
      }

      function syncRaftUi() {
        raftHistIdx = raft.history.length - 1
        ctx.timeline.update({
          total: raft.history.length,
          current: raftHistIdx,
          label: raft.lastNote,
        })
        syncPartBtn()
        renderLogMatrix()
        drawRaft()
      }

      function bindRaftTimeline() {
        raftHistIdx = raft.history.length - 1
        ctx.timeline.bind({
          total: raft.history.length,
          current: raftHistIdx,
          label: raft.lastNote,
          onSeek: (idx) => {
            const clamped = Math.max(0, Math.min(raft.history.length - 1, idx))
            raftHistIdx = clamped
            raft.restore(raft.history[clamped])
            ctx.timeline.update({ current: clamped, label: raft.lastNote })
            syncPartBtn()
            renderLogMatrix()
            drawRaft()
          },
          liveTick: () => {
            // If user scrubbed into history, truncate future branch on live tick
            if (raftHistIdx < raft.history.length - 1) {
              raft.history.length = raftHistIdx + 1
            }
            raft.step()
            syncRaftUi()
          },
          onReset: () => {
            raft.reset()
            bindRaftTimeline()
          },
        })
        syncPartBtn()
        renderLogMatrix()
        drawRaft()
      }

      canvas.addEventListener('click', (e) => {
        const rect = canvas.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        for (let i = 0; i < nodePositions.length; i++) {
          const np = nodePositions[i]
          if (Math.hypot(mx - np.x, my - np.y) <= np.r + 6) {
            if (raftHistIdx < raft.history.length - 1) raft.history.length = raftHistIdx + 1
            raft.toggleNode(i)
            syncRaftUi()
            return
          }
        }
      })

      partBtn.addEventListener('click', () => {
        if (raftHistIdx < raft.history.length - 1) raft.history.length = raftHistIdx + 1
        raft.togglePartition()
        syncRaftUi()
      })
      writeBtn.addEventListener('click', () => {
        if (raftHistIdx < raft.history.length - 1) raft.history.length = raftHistIdx + 1
        raft.clientWrite()
        syncRaftUi()
      })
      electBtn.addEventListener('click', () => {
        if (raftHistIdx < raft.history.length - 1) raft.history.length = raftHistIdx + 1
        raft.triggerElection()
        syncRaftUi()
      })
      tickBtn.addEventListener('click', () => {
        if (raftHistIdx < raft.history.length - 1) raft.history.length = raftHistIdx + 1
        raft.step()
        syncRaftUi()
      })
      resetBtn.addEventListener('click', () => {
        raft.reset()
        bindRaftTimeline()
      })

      activeRedraw = drawRaft
      subCleanups.push(observeHiDpiCanvas(canvasWrap, drawRaft, { observeTheme: false }))

      bindRaftTimeline()
    }

    // ── Sub-tab 2: Consistent Hashing Ring ──────────────────────────────────

    function renderHashTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const addNodeBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: '+ Node' })
      const remNodeBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '− Node' })
      const vnodeSlider = el('input', { type: 'range', min: 1, max: 16, value: ringVnodes, style: 'width:110px;' })
      const vnodeVal = el('span', { class: 'lab-tag pri', text: `${ringVnodes} vnodes` })
      const keyInput = el('input', { class: 'mdr-input lab-input-sm', placeholder: 'key name', style: 'width:130px;' })
      const addKeyBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: '+ Key' })
      const add10Btn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '+10 Keys' })

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:320px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)

      const kvGrid = el('div', { class: 'lab-kv-grid' })
      const distBars = el('div', { style: 'display:flex;flex-direction:column;gap:8px;' })

      const leftBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Hash Ring (0°..360°)' }),
          el('div', { class: 'lab-toolbar' }, [
            addNodeBtn,
            remNodeBtn,
            el('span', { class: 'lab-field-label', text: 'VNodes' }),
            vnodeSlider,
            vnodeVal,
          ]),
        ]),
        canvasWrap,
      ])

      const rightBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Load Distribution & Migration' }),
          el('div', { class: 'lab-toolbar' }, [keyInput, addKeyBtn, add10Btn]),
        ]),
        kvGrid,
        distBars,
      ])

      body.appendChild(el('div', { class: 'lab-grid-main-side' }, [leftBox, rightBox]))

      function updateRing(trackMigration: boolean) {
        const res = computeRing(ringNodes, ringVnodes, ringKeys, trackMigration ? prevKeyOwners : new Map())
        if (trackMigration) {
          lastMigratedCount = res.migratedCount
          lastMigrationPct = ringKeys.length > 0 ? (res.migratedCount / ringKeys.length) * 100 : 0
        }
        prevKeyOwners = new Map(res.keyPoints.map((k) => [k.key, k.owner]))

        // Counts & StdDev
        const counts = new Map<string, number>()
        for (const n of ringNodes) counts.set(n, 0)
        for (const kp of res.keyPoints) counts.set(kp.owner, (counts.get(kp.owner) ?? 0) + 1)
        const vals = Array.from(counts.values())
        const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)
        const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, vals.length))
        const idealMig = ringNodes.length > 0 ? (100 / ringNodes.length).toFixed(1) : '0.0'

        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Nodes / VNodes</span><span class="lab-kv-val">${ringNodes.length} × ${ringVnodes}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Keys</span><span class="lab-kv-val">${ringKeys.length}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Migrated</span><span class="lab-kv-val">${lastMigratedCount} (${lastMigrationPct.toFixed(1)}%)</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Ideal 1/N · σ</span><span class="lab-kv-val">~${idealMig}% · ${std.toFixed(2)}</span></div>
        `

        distBars.innerHTML = ''
        ringNodes.forEach((name, idx) => {
          const cnt = counts.get(name) ?? 0
          const pct = ringKeys.length > 0 ? (cnt / ringKeys.length) * 100 : 0
          const color = NODE_COLORS[idx % NODE_COLORS.length]
          const row = el('div', { style: 'display:flex;flex-direction:column;gap:3px;' }, [
            el('div', { style: 'display:flex;justify-content:space-between;font-size:12px;' }, [
              el('span', { html: `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${color};margin-right:6px;"></span><b>${escHtml(name)}</b>` }),
              el('span', { class: 'mdr-mono', text: `${cnt} (${pct.toFixed(1)}%)` }),
            ]),
            el('div', { style: 'height:8px;border-radius:999px;background:var(--md-sys-color-surface-container-high);overflow:hidden;' }, [
              el('div', { style: `height:100%;width:${pct.toFixed(1)}%;background:${color};border-radius:999px;transition:width 180ms ease;` }),
            ]),
          ])
          distBars.appendChild(row)
        })

        drawRing(res.points, res.keyPoints)
      }

      function drawRing(points: HashRingPoint[], keyPoints: HashKeyPoint[]) {
        const p = getThemePalette()
        const w = Math.max(300, canvasWrap.clientWidth || 500)
        const h = 320
        const c = setupCanvas(canvas, w, h)
        c.clearRect(0, 0, w, h)

        const cx = w / 2
        const cy = h / 2
        const r = Math.min(w, h) * 0.37

        const nodeColor = (name: string) => {
          const i = ringNodes.indexOf(name)
          return NODE_COLORS[(i >= 0 ? i : 0) % NODE_COLORS.length]
        }

        // Colored ownership arcs along ring
        if (points.length > 0) {
          for (let i = 0; i < points.length; i++) {
            const cur = points[i]
            const prev = points[(i - 1 + points.length) % points.length]
            const a0 = prev.angle - Math.PI / 2
            let a1 = cur.angle - Math.PI / 2
            if (a1 <= a0) a1 += Math.PI * 2
            c.strokeStyle = nodeColor(cur.nodeName)
            c.lineWidth = 6
            c.globalAlpha = 0.28
            c.beginPath()
            c.arc(cx, cy, r, a0, a1)
            c.stroke()
          }
          c.globalAlpha = 1
        }

        // Base ring stroke
        c.strokeStyle = p.outlineVariant
        c.lineWidth = 1.5
        c.beginPath()
        c.arc(cx, cy, r, 0, Math.PI * 2)
        c.stroke()

        // Degree ticks 0°, 90°, 180°, 270°
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 10, 600)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillText('0°', cx, cy - r - 18)
        c.fillText('90°', cx + r + 22, cy)
        c.fillText('180°', cx, cy + r + 18)
        c.fillText('270°', cx - r - 24, cy)

        // Draw keys (inner ticks)
        for (const kp of keyPoints) {
          const a = kp.angle - Math.PI / 2
          const x1 = cx + Math.cos(a) * (r - 14)
          const y1 = cy + Math.sin(a) * (r - 14)
          const x2 = cx + Math.cos(a) * (r - 3)
          const y2 = cy + Math.sin(a) * (r - 3)
          c.strokeStyle = kp.migrated ? p.error : nodeColor(kp.owner)
          c.lineWidth = kp.migrated ? 2.5 : 1.6
          c.beginPath()
          c.moveTo(x1, y1)
          c.lineTo(x2, y2)
          c.stroke()
          if (kp.migrated) {
            c.fillStyle = p.error
            c.beginPath()
            c.arc(x1, y1, 3.2, 0, Math.PI * 2)
            c.fill()
          }
        }

        // Draw vnode markers
        for (const pt of points) {
          const a = pt.angle - Math.PI / 2
          const x = cx + Math.cos(a) * r
          const y = cy + Math.sin(a) * r
          c.fillStyle = nodeColor(pt.nodeName)
          c.strokeStyle = p.surface
          c.lineWidth = 1.6
          c.beginPath()
          c.arc(x, y, pt.vIdx === 0 ? 6.5 : 4.5, 0, Math.PI * 2)
          c.fill()
          c.stroke()
        }

        // Center summary
        c.fillStyle = p.onSurface
        c.font = resolveCanvasFont('mono', 13, 700)
        c.fillText(`${ringNodes.length} Nodes`, cx, cy - 8)
        c.fillStyle = p.onSurfaceVariant
        c.font = resolveCanvasFont('mono', 11, 500)
        c.fillText(`${ringKeys.length} keys · ${lastMigrationPct.toFixed(0)}% moved`, cx, cy + 10)
      }

      addNodeBtn.addEventListener('click', () => {
        if (ringNodes.length >= 8) return
        const letter = String.fromCharCode(65 + ringNodes.length)
        ringNodes = [...ringNodes, `Node-${letter}`]
        updateRing(true)
      })
      remNodeBtn.addEventListener('click', () => {
        if (ringNodes.length <= 1) return
        ringNodes = ringNodes.slice(0, -1)
        updateRing(true)
      })
      vnodeSlider.addEventListener('input', () => {
        ringVnodes = Number(vnodeSlider.value)
        vnodeVal.textContent = `${ringVnodes} vnodes`
        updateRing(true)
      })
      addKeyBtn.addEventListener('click', () => {
        const val = keyInput.value.trim() || `k:${ringKeys.length + 1}`
        if (!ringKeys.includes(val)) ringKeys.push(val)
        keyInput.value = ''
        updateRing(false)
      })
      add10Btn.addEventListener('click', () => {
        const base = ringKeys.length + 1
        for (let i = 0; i < 10; i++) ringKeys.push(`obj:${base + i}`)
        updateRing(false)
      })

      // Initialize owners baseline on mount
      const init = computeRing(ringNodes, ringVnodes, ringKeys, new Map())
      prevKeyOwners = new Map(init.keyPoints.map((k) => [k.key, k.owner]))

      const redraw = () => updateRing(false)
      activeRedraw = redraw
      subCleanups.push(observeHiDpiCanvas(canvasWrap, redraw, { observeTheme: false }))
      updateRing(false)
    }

    // ── Sub-tab 3: Bloom Filter ─────────────────────────────────────────────

    function renderBloomTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const mSlider = el('input', { type: 'range', min: 32, max: 128, step: 8, value: bloomM, style: 'width:110px;' })
      const mVal = el('span', { class: 'lab-tag pri', text: `m=${bloomM}` })
      const kSlider = el('input', { type: 'range', min: 1, max: 5, step: 1, value: bloomK, style: 'width:80px;' })
      const kVal = el('span', { class: 'lab-tag pri', text: `k=${bloomK}` })

      const insertInput = el('input', { class: 'mdr-input lab-input-sm', placeholder: 'insert word', style: 'width:140px;' })
      const insertBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Insert' })
      const batchBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: '+5 Words' })
      const clearBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Clear' })

      const queryInput = el('input', { class: 'mdr-input lab-input-sm', placeholder: 'query word', style: 'width:140px;' })
      const queryBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Query' })
      const queryBadge = el('span', { class: 'lab-tag', text: 'IDLE' })

      const bitGrid = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(32px,1fr));gap:4px;' })
      const kvGrid = el('div', { class: 'lab-kv-grid' })
      const setWrap = el('div', { class: 'lab-toolbar' })

      const controlBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('div', { class: 'lab-toolbar' }, [
            el('span', { class: 'lab-field-label', text: 'Bits m' }),
            mSlider,
            mVal,
            el('span', { class: 'lab-field-label', text: 'Hashes k' }),
            kSlider,
            kVal,
          ]),
          el('div', { class: 'lab-toolbar' }, [insertInput, insertBtn, batchBtn, clearBtn]),
        ]),
        el('div', { class: 'lab-toolbar' }, [
          el('span', { class: 'lab-field-label', text: 'Lookup' }),
          queryInput,
          queryBtn,
          queryBadge,
        ]),
      ])

      const bitsBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'Bit Array' }),
          el('span', { class: 'lab-tag', text: 'FNV-1a + Murmur Double Hash' }),
        ]),
        bitGrid,
      ])

      const statsBox = el('div', { class: 'lab-box' }, [
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'False Positive Analysis' }),
        ]),
        kvGrid,
        setWrap,
      ])

      body.append(controlBox, bitsBox, statsBox)

      const SAMPLE_WORDS = [
        'btree', 'wal', 'tcp', 'quic', 'aes', 'sha256', 'ecdsa', 'epoll',
        'tlb', 'cache', 'llvm', 'ssa', 'simd', 'lockfree', 'crdt', 'chord',
      ]
      let sampleCursor = 0

      function renderBloom() {
        const hiSet = new Set(bloomHighlight)
        bitGrid.innerHTML = ''
        for (let i = 0; i < bloomM; i++) {
          const bit = bloomBits[i]
          const hi = hiSet.has(i)
          let bg = bit ? 'var(--md-sys-color-primary-container)' : 'var(--md-sys-color-surface-container)'
          let fg = bit ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-on-surface-variant)'
          let border = 'var(--md-sys-color-outline-variant)'
          if (hi) {
            if (bloomQueryState.status === 'fp') {
              bg = 'var(--md-sys-color-warning-container)'
              fg = 'var(--md-sys-color-warning)'
              border = 'var(--md-sys-color-warning)'
            } else if (bloomQueryState.status === 'miss' && bit === 0) {
              bg = 'var(--md-sys-color-error-container)'
              fg = 'var(--md-sys-color-error)'
              border = 'var(--md-sys-color-error)'
            } else if (bloomQueryState.status === 'hit') {
              bg = 'var(--md-sys-color-success-container)'
              fg = 'var(--md-sys-color-success)'
              border = 'var(--md-sys-color-success)'
            } else {
              border = 'var(--md-sys-color-primary)'
            }
          }
          const cell = el('div', {
            style: `height:34px;border-radius:7px;border:${hi ? '2px' : '1px'} solid ${border};background:${bg};color:${fg};display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:var(--mdr-font-mono);`,
            html: `<span style="font-size:12px;font-weight:700;line-height:1;">${bit}</span><span style="font-size:8.5px;opacity:0.7;">${i}</span>`,
          })
          bitGrid.appendChild(cell)
        }

        const n = bloomInserted.size
        let ones = 0
        for (let i = 0; i < bloomM; i++) if (bloomBits[i]) ones++
        const theoFp = (1 - Math.exp((-bloomK * n) / bloomM)) ** bloomK

        // Empirical FP across 500 unseen probes
        let empHits = 0
        const probes = 500
        for (let p = 0; p < probes; p++) {
          const probe = `__probe_${p}_${bloomM}`
          if (bloomInserted.has(probe)) continue
          const slots = bloomIndices(probe, bloomM, bloomK)
          if (slots.every((s) => bloomBits[s] === 1)) empHits++
        }
        const empFp = empHits / probes

        if (bloomQueryState.status === 'idle') {
          queryBadge.textContent = 'IDLE'
          queryBadge.className = 'lab-tag'
        } else if (bloomQueryState.status === 'hit') {
          queryBadge.textContent = `TRUE HIT [${bloomQueryState.slots.join(',')}]`
          queryBadge.className = 'lab-tag ok'
        } else if (bloomQueryState.status === 'fp') {
          queryBadge.textContent = `FALSE POSITIVE [${bloomQueryState.slots.join(',')}]`
          queryBadge.className = 'lab-tag warn'
        } else {
          queryBadge.textContent = `DEFINITE MISS [${bloomQueryState.slots.join(',')}]`
          queryBadge.className = 'lab-tag err'
        }

        kvGrid.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">Inserted (n)</span><span class="lab-kv-val">${n}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Fill Ratio</span><span class="lab-kv-val">${ones}/${bloomM} (${((ones / bloomM) * 100).toFixed(0)}%)</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Theoretical FP</span><span class="lab-kv-val">${(theoFp * 100).toFixed(2)}%</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Empirical FP (500)</span><span class="lab-kv-val">${(empFp * 100).toFixed(2)}%</span></div>
        `

        setWrap.innerHTML = ''
        for (const w of bloomInserted) {
          const chip = el('button', { type: 'button', class: 'lab-tag pri', text: w, style: 'border:0;cursor:pointer;' })
          chip.addEventListener('click', () => {
            queryInput.value = w
            runQuery(w)
          })
          setWrap.appendChild(chip)
        }
      }

      function runInsert(word: string) {
        const w = word.trim()
        if (!w) return
        bloomInserted.add(w)
        const slots = bloomIndices(w, bloomM, bloomK)
        for (const s of slots) bloomBits[s] = 1
        bloomHighlight = slots
        bloomQueryState = { word: w, status: 'idle', slots }
        renderBloom()
      }

      function runQuery(word: string) {
        const w = word.trim()
        if (!w) return
        const slots = bloomIndices(w, bloomM, bloomK)
        const allSet = slots.every((s) => bloomBits[s] === 1)
        const actuallyIn = bloomInserted.has(w)
        bloomHighlight = slots
        bloomQueryState = {
          word: w,
          status: !allSet ? 'miss' : actuallyIn ? 'hit' : 'fp',
          slots,
        }
        renderBloom()
      }

      mSlider.addEventListener('input', () => {
        bloomM = Number(mSlider.value)
        mVal.textContent = `m=${bloomM}`
        rebuildBloom()
        bloomHighlight = []
        bloomQueryState.status = 'idle'
        renderBloom()
      })
      kSlider.addEventListener('input', () => {
        bloomK = Number(kSlider.value)
        kVal.textContent = `k=${bloomK}`
        rebuildBloom()
        bloomHighlight = []
        bloomQueryState.status = 'idle'
        renderBloom()
      })
      insertBtn.addEventListener('click', () => {
        runInsert(insertInput.value)
        insertInput.value = ''
      })
      insertInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          runInsert(insertInput.value)
          insertInput.value = ''
        }
      })
      batchBtn.addEventListener('click', () => {
        for (let i = 0; i < 5; i++) {
          runInsert(SAMPLE_WORDS[sampleCursor % SAMPLE_WORDS.length])
          sampleCursor++
        }
      })
      clearBtn.addEventListener('click', () => {
        bloomInserted.clear()
        rebuildBloom()
        bloomHighlight = []
        bloomQueryState.status = 'idle'
        renderBloom()
      })
      queryBtn.addEventListener('click', () => runQuery(queryInput.value))
      queryInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') runQuery(queryInput.value)
      })

      renderBloom()
    }

    // ── Sub-tab 4: Rate Limiters ────────────────────────────────────────────

    function renderRateLimitTab() {
      clearSubCleanups()
      ctx.timeline.clear()
      body.innerHTML = ''

      const rateSlider = el('input', { type: 'range', min: 1, max: 10, value: limiter.rate, style: 'width:100px;' })
      const rateVal = el('span', { class: 'lab-tag pri', text: `${limiter.rate} req/s` })
      const capSlider = el('input', { type: 'range', min: 2, max: 15, value: limiter.capacity, style: 'width:100px;' })
      const capVal = el('span', { class: 'lab-tag pri', text: `cap ${limiter.capacity}` })

      const send1Btn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Send 1' })
      const burstBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'Burst ×10' })
      const autoBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Auto: OFF' })
      const resetBtn = el('button', { type: 'button', class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Reset' })

      const canvasWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:310px;' })
      const canvas = el('canvas', { class: 'lab-canvas' })
      canvasWrap.appendChild(canvas)

      const kvGrid = el('div', { class: 'lab-kv-grid' })

      body.append(
        el('div', { class: 'lab-box' }, [
          el('div', { class: 'lab-box-head' }, [
            el('div', { class: 'lab-toolbar' }, [
              el('span', { class: 'lab-field-label', text: 'Rate' }),
              rateSlider,
              rateVal,
              el('span', { class: 'lab-field-label', text: 'Capacity' }),
              capSlider,
              capVal,
            ]),
            el('div', { class: 'lab-toolbar' }, [send1Btn, burstBtn, autoBtn, resetBtn]),
          ]),
          canvasWrap,
          kvGrid,
        ]),
      )

      let autoOn = false
      let lastAuto = 0
      let rafId = 0
      let lastKvKey = ''

      function drawLimiters(now: number) {
        limiter.tick(now)
        if (autoOn && now - lastAuto >= 180) {
          lastAuto = now
          limiter.sendRequest(now)
        }

        const p = getThemePalette()
        const w = Math.max(320, canvasWrap.clientWidth || 640)
        const h = 310
        const c = setupCanvas(canvas, w, h)
        c.clearRect(0, 0, w, h)

        const lanes: {
          key: 'token' | 'leaky' | 'sliding'
          title: string
          fill: number
          fillLabel: string
        }[] = [
          {
            key: 'token',
            title: 'Token Bucket',
            fill: limiter.tokens / limiter.capacity,
            fillLabel: `${limiter.tokens.toFixed(1)}/${limiter.capacity} tok`,
          },
          {
            key: 'leaky',
            title: 'Leaky Bucket',
            fill: limiter.water / limiter.capacity,
            fillLabel: `${limiter.water.toFixed(1)}/${limiter.capacity} q`,
          },
          {
            key: 'sliding',
            title: 'Sliding Window (1s)',
            fill: limiter.windowHits.length / limiter.capacity,
            fillLabel: `${limiter.windowHits.length}/${limiter.capacity} win`,
          },
        ]

        const padX = 14
        const gaugeW = 165
        const laneH = 88
        const chartX = padX + gaugeW + 16
        const chartW = Math.max(120, w - chartX - 14)

        lanes.forEach((lane, i) => {
          const y = 16 + i * (laneH + 10)
          const st = limiter.stats[lane.key]

          // Left gauge card
          c.fillStyle = p.surfaceContainer
          c.strokeStyle = p.outlineVariant
          c.lineWidth = 1
          c.beginPath()
          c.roundRect(padX, y, gaugeW, laneH, 10)
          c.fill()
          c.stroke()

          c.fillStyle = p.onSurface
          c.font = resolveCanvasFont('ui', 11.5, 600)
          c.textAlign = 'left'
          c.textBaseline = 'top'
          c.fillText(lane.title, padX + 10, y + 10)

          // Bar background
          const bx = padX + 10
          const by = y + 34
          const bw = gaugeW - 20
          c.fillStyle = p.surfaceHigh
          c.beginPath()
          c.roundRect(bx, by, bw, 14, 7)
          c.fill()

          const clamped = Math.max(0, Math.min(1, lane.fill))
          c.fillStyle = lane.key === 'leaky' && clamped > 0.85 ? p.warning : p.primary
          c.beginPath()
          c.roundRect(bx, by, Math.max(4, bw * clamped), 14, 7)
          c.fill()

          c.fillStyle = p.onSurfaceVariant
          c.font = resolveCanvasFont('mono', 10, 600)
          c.fillText(lane.fillLabel, bx, y + 54)
          c.fillStyle = p.success
          c.fillText(`✓${st.accepted}`, bx, y + 70)
          c.fillStyle = p.error
          c.fillText(`✕${st.dropped}`, bx + 54, y + 70)

          // Right timeline swimlane (10-second window)
          c.fillStyle = p.surfaceLow
          c.strokeStyle = p.outlineVariant
          c.lineWidth = 1
          c.beginPath()
          c.roundRect(chartX, y, chartW, laneH, 10)
          c.fill()
          c.stroke()

          // Midline
          const midY = y + laneH / 2
          c.strokeStyle = p.outlineVariant
          c.globalAlpha = 0.45
          c.beginPath()
          c.moveTo(chartX + 8, midY)
          c.lineTo(chartX + chartW - 8, midY)
          c.stroke()
          c.globalAlpha = 1

          const windowMs = 10000
          for (const ev of st.events) {
            const age = now - ev.t
            if (age < 0 || age > windowMs) continue
            const x = chartX + chartW - 10 - (age / windowMs) * (chartW - 20)
            c.strokeStyle = ev.accepted ? p.success : p.error
            c.lineWidth = 3
            c.beginPath()
            if (ev.accepted) {
              c.moveTo(x, midY - 2)
              c.lineTo(x, y + 14)
            } else {
              c.moveTo(x, midY + 2)
              c.lineTo(x, y + laneH - 14)
            }
            c.stroke()
          }
        })

        // Update KV summary only when counts change
        const sTok = limiter.stats.token
        const sLeak = limiter.stats.leaky
        const sSlid = limiter.stats.sliding
        const kvKey = `${sTok.accepted}:${sTok.dropped}|${sLeak.accepted}:${sLeak.dropped}|${sSlid.accepted}:${sSlid.dropped}`
        if (kvKey !== lastKvKey) {
          lastKvKey = kvKey
          kvGrid.innerHTML = `
            <div class="lab-kv"><span class="lab-kv-label">Token Bucket</span><span class="lab-kv-val">✓${sTok.accepted} / ✕${sTok.dropped}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">Leaky Bucket</span><span class="lab-kv-val">✓${sLeak.accepted} / ✕${sLeak.dropped}</span></div>
            <div class="lab-kv"><span class="lab-kv-label">Sliding Window</span><span class="lab-kv-val">✓${sSlid.accepted} / ✕${sSlid.dropped}</span></div>
          `
        }

        rafId = requestAnimationFrame(drawLimiters)
      }

      rateSlider.addEventListener('input', () => {
        limiter.rate = Number(rateSlider.value)
        rateVal.textContent = `${limiter.rate} req/s`
      })
      capSlider.addEventListener('input', () => {
        limiter.capacity = Number(capSlider.value)
        capVal.textContent = `cap ${limiter.capacity}`
        limiter.tokens = Math.min(limiter.tokens, limiter.capacity)
      })
      send1Btn.addEventListener('click', () => limiter.sendRequest())
      burstBtn.addEventListener('click', () => {
        const base = performance.now()
        for (let i = 0; i < 10; i++) limiter.sendRequest(base + i * 2)
      })
      autoBtn.addEventListener('click', () => {
        autoOn = !autoOn
        autoBtn.textContent = autoOn ? 'Auto: ON' : 'Auto: OFF'
        autoBtn.className = `mdr-btn mdr-btn-sm ${autoOn ? 'mdr-btn-filled' : 'mdr-btn-outlined'}`
      })
      resetBtn.addEventListener('click', () => limiter.reset())

      rafId = requestAnimationFrame(drawLimiters)
      subCleanups.push(() => cancelAnimationFrame(rafId))
    }

    function renderSub() {
      ctx.timeline.pause()
      ctx.timeline.setWhatIf(null)
      if (activeSub === 'raft') renderRaftTab()
      else if (activeSub === 'hash') renderHashTab()
      else if (activeSub === 'bloom') renderBloomTab()
      else renderRateLimitTab()
    }

    renderSub()

    return {
      destroy() {
        clearSubCleanups()
        for (const fn of cleanups) fn()
        ctx.timeline.clear()
      },
      reset() {
        raft.reset()
        ringNodes = ['Node-A', 'Node-B', 'Node-C']
        ringVnodes = 4
        ringKeys = Array.from({ length: 24 }, (_, i) => `user:${100 + i}`)
        lastMigratedCount = 0
        lastMigrationPct = 0
        bloomInserted = new Set(['raft', 'paxos', 'gossip', 'merkle', 'mvcc', 'lsm'])
        rebuildBloom()
        limiter.reset()
        renderSub()
      },
    }
  },
}
