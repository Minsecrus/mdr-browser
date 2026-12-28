/**
 * Distributed Systems Lab Module (mdr://lab?module=dist)
 * 1. Raft: five nodes to stop and restart, a network that can be cut, writes
 * 2. Consistent hashing: the ring, virtual nodes, keys that move, load of each node
 * 3. Bloom filter: its bits, look-ups, error rate by formula and by trial
 * 4. Rate limiters: token bucket, leaky bucket and sliding window with the same requests
 */

import './dist.css'
import { getCanvasPointerPos } from '@shared/canvas-hidpi'
import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { L, button, examples, facts, field, form, gap, heading, legend, panel, picture, slider, split, status, table, toggle } from '../ui'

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
  cmdSeq: number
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
  lastNote = ''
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
    this.lastNote = L('点播放开始', 'Press play to start')
    this.history = [this.capture()]
  }

  capture(): RaftSnapshot {
    return {
      tick: this.tick,
      cmdSeq: this.cmdSeq,
      nodes: cloneRaftNodes(this.nodes),
      packets: clonePackets(this.packets),
      partitioned: this.partitioned,
      note: this.lastNote,
    }
  }

  restore(snap: RaftSnapshot) {
    this.tick = snap.tick
    this.cmdSeq = snap.cmdSeq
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
      this.lastNote = L(`N${id + 1} 宕机`, `N${id + 1} is down`)
    } else {
      n.role = 'follower'
      n.electionTimer = 0
      n.electionTimeout = 6 + ((id * 3 + this.tick) % 8)
      this.lastNote = L(`N${id + 1} 恢复`, `N${id + 1} is back`)
    }
    this.recordHistory()
  }

  togglePartition() {
    this.partitioned = !this.partitioned
    this.lastNote = this.partitioned
      ? L('网络断成两半', 'The network is cut in two')
      : L('网络恢复', 'The network is whole again')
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
    // With two leaders, the one of the newer term is the real one.
    const [leader] = this.nodes.filter((n) => n.alive && n.role === 'leader').sort((a, b) => b.term - a.term)
    if (!leader) {
      this.lastNote = L('还没有领导者，等选举结束再写入', 'No leader yet: write after the election')
      return false
    }
    const cmd = `x=${this.cmdSeq++}`
    leader.log.push({ term: leader.term, cmd })
    leader.matchIndex[leader.id] = leader.log.length
    this.sendAppendEntries(leader)
    this.lastNote = L(`${cmd} 写入领导者 N${leader.id + 1}`, `${cmd} goes to the leader, N${leader.id + 1}`)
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
    this.lastNote = L(`N${n.id + 1} 参选（任期 ${n.term}）`, `N${n.id + 1} stands for election (term ${n.term})`)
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
            this.lastNote = L(
              `N${dst.id + 1} 得到 ${dst.votes.length} 票，当选领导者`,
              `N${dst.id + 1} is elected leader with ${dst.votes.length} votes`,
            )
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
            // Only what this message covers is known to be the same. Older entries behind it may differ from the leader's.
            const matched = prevIdx + entries.length
            if (entries.length > 0) {
              dst.log = dst.log.slice(0, prevIdx).concat(entries.map((e) => ({ ...e })))
            }
            const leaderCommit = pkt.leaderCommit ?? 0
            if (leaderCommit > dst.commitIndex) {
              dst.commitIndex = Math.max(dst.commitIndex, Math.min(leaderCommit, matched))
            }
            this.packets.push({
              id: this.pktSeq++,
              from: dst.id,
              to: pkt.from,
              kind: 'AppendAck',
              term: dst.term,
              progress: 0.15,
              success: true,
              matchIdx: matched,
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
                this.lastNote = L(
                  `${dst.log[N - 1].cmd} 已提交：${replicated} 个节点存有它`,
                  `${dst.log[N - 1].cmd} is committed: ${replicated} nodes have it`,
                )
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
        this.lastNote = L(
          `第 ${this.tick} 步，领导者：${leaders.map((l) => `N${l.id + 1}（任期 ${l.term}）`).join('、')}`,
          `Step ${this.tick}, leader: ${leaders.map((l) => `N${l.id + 1} (term ${l.term})`).join(', ')}`,
        )
      } else {
        this.lastNote = L(`第 ${this.tick} 步，没有领导者`, `Step ${this.tick}, no leader`)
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
}

interface HashKeyPoint {
  key: string
  hash: number
  angle: number
  owner: string
}

function computeRing(nodes: string[], vnodes: number, keys: string[]): { points: HashRingPoint[]; keyPoints: HashKeyPoint[] } {
  // A hash that mixes well: with FNV-1a the names "Node-A#v0" to "#v9" are all next to each other on the ring.
  const place = (name: string) => {
    const hash = murmurMix32(name)
    return { hash, angle: (hash / 0xffffffff) * Math.PI * 2 }
  }
  const points = nodes
    .flatMap((nodeName) => Array.from({ length: vnodes }, (_, v) => ({ ...place(`${nodeName}#v${v}`), nodeName })))
    .sort((a, b) => a.hash - b.hash)
  const keyPoints = keys.map((key) => {
    const at = place(key)
    return { key, ...at, owner: (points.find((point) => point.hash >= at.hash) ?? points[0]).nodeName }
  })
  return { points, keyPoints }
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

type LimiterId = 'token' | 'leaky' | 'sliding'

interface LimiterStats {
  accepted: number
  dropped: number
  events: { t: number; accepted: boolean }[]
}

class RateLimiterSim {
  rate = 4 // requests per second
  capacity = 6
  tokens = 6
  lastUpdate = performance.now()
  // The leaky bucket is a queue: what is in it leaves at the fixed rate.
  water = 0
  private leaked = 0
  private queue: number[] = [] // how much has to have leaked before each request leaves
  // Sliding window of a second, with room for as many as the capacity
  windowHits: number[] = []

  stats = RateLimiterSim.noStats()

  private static noStats(): Record<LimiterId, LimiterStats> {
    const none = () => ({ accepted: 0, dropped: 0, events: [] })
    return { token: none(), leaky: none(), sliding: none() }
  }

  reset() {
    this.rate = 4
    this.capacity = 6
    this.tokens = this.capacity
    this.water = 0
    this.leaked = 0
    this.queue = []
    this.windowHits = []
    this.lastUpdate = performance.now()
    this.stats = RateLimiterSim.noStats()
  }

  tick(now: number) {
    const from = this.lastUpdate
    if (now <= from) return
    this.lastUpdate = now
    const flow = ((now - from) / 1000) * this.rate
    this.tokens = Math.min(this.capacity, this.tokens + flow)

    const out = Math.min(this.water, flow)
    while (this.queue.length > 0 && this.queue[0] <= this.leaked + out) {
      this.record('leaky', from + ((this.queue.shift()! - this.leaked) / this.rate) * 1000, true)
    }
    this.leaked += out
    this.water -= out

    while (this.windowHits.length > 0 && this.windowHits[0] < now - 1000) this.windowHits.shift()
    for (const s of Object.values(this.stats)) {
      while (s.events.length > 0 && s.events[0].t < now - 12000) s.events.shift()
    }
  }

  sendRequest(now = performance.now()) {
    this.tick(now)

    const tokenOk = this.tokens >= 1
    if (tokenOk) this.tokens -= 1
    this.record('token', now, tokenOk)

    if (this.water + 1 <= this.capacity) {
      this.queue.push(this.leaked + this.water)
      this.water += 1
    } else {
      this.record('leaky', now, false)
    }

    const windowOk = this.windowHits.length < this.capacity
    if (windowOk) this.windowHits.push(now)
    this.record('sliding', now, windowOk)
  }

  private record(kind: LimiterId, t: number, accepted: boolean) {
    const s = this.stats[kind]
    if (accepted) s.accepted++
    else s.dropped++
    s.events.push({ t, accepted })
  }
}

// ── Module Definition ───────────────────────────────────────────────────────

export const distModule: LabModuleDefinition = {
  id: 'dist',
  titleEn: 'Distributed',
  titleZh: '分布式',
  aliases: ['dist', 'raft', 'hash', 'bloom', 'ratelimit', 'distributed'],

  mount(ctx: LabContext): LabModuleInstance {
    const body = ctx.container

    let activeSub: DistSubTab = 'raft'
    // The roadmap links to a topic by input alone, such as "ring:4".
    const asked = ctx.initialSub ?? ctx.initialInput ?? ''
    if (/hash|ring/i.test(asked)) activeSub = 'hash'
    else if (/bloom/i.test(asked)) activeSub = 'bloom'
    else if (/rate|limit|bucket/i.test(asked)) activeSub = 'ratelimit'

    // What stays when the tab changes
    const raft = new RaftCluster()
    let raftHistIdx = 0

    let ringNodes: string[] = []
    let ringVnodes = 0
    let ringKeys: string[] = []
    /** The keys that the last change of the nodes has moved, out of how many, and the share that no scheme can beat. */
    let ringMove: { keys: Set<string>; of: number; ideal: number | null } | null = null
    const resetRing = () => {
      ringNodes = ['Node-A', 'Node-B', 'Node-C']
      ringVnodes = 4
      ringKeys = Array.from({ length: 24 }, (_, i) => `user:${100 + i}`)
      ringMove = null
    }
    resetRing()

    let bloomM = 0
    let bloomK = 0
    let bloomBits = new Uint8Array()
    let bloomWords = new Set<string>()
    /** The word that was looked up or added last, whose bits stand out. */
    let bloomLast: { word: string; added: boolean } | null = null
    const rebuildBloom = () => {
      bloomBits = new Uint8Array(bloomM)
      for (const word of bloomWords) for (const slot of bloomIndices(word, bloomM, bloomK)) bloomBits[slot] = 1
    }
    const resetBloom = () => {
      bloomM = 64
      bloomK = 3
      bloomWords = new Set(['raft', 'paxos', 'gossip', 'merkle', 'mvcc', 'lsm'])
      bloomLast = null
      rebuildBloom()
    }
    resetBloom()
    /** Whether the filter says that it has the word. */
    const bloomHas = (word: string) => bloomIndices(word, bloomM, bloomK).every((slot) => bloomBits[slot])

    const limiter = new RateLimiterSim()
    let sending = false

    ctx.showTabs<DistSubTab>(
      [
        { id: 'raft', title: L('Raft 共识', 'Raft consensus'), hint: L('点一个节点让它宕机或恢复，看集群怎样选出新的领导者、补齐日志。', 'Click a node to stop or restart it, and see the others elect a leader and catch up.') },
        { id: 'hash', title: L('一致性哈希', 'Consistent hashing'), hint: L('增减节点，看有多少键要搬家，虚拟节点又怎样让负载更均匀。', 'Add and remove nodes to see how many keys move, and how virtual nodes even out the load.') },
        { id: 'bloom', title: L('布隆过滤器', 'Bloom filter'), hint: L('它说“没有”一定对，说“有”却可能错。看误判率怎样随参数变化。', 'Its “no” is always right, its “yes” may be wrong. See what changes the error rate.') },
        { id: 'ratelimit', title: L('限流', 'Rate limiting'), hint: L('同样一波请求，看令牌桶、漏桶和滑动窗口各放行多少。', 'See how many of the same requests get past a token bucket, a leaky bucket and a sliding window.') },
      ],
      activeSub,
      (id) => {
        activeSub = id
        render()
      },
    )

    // ── 1. Raft ─────────────────────────────────────────────────────────────

    const roleName = (n: RaftNode): string =>
      !n.alive
        ? L('宕机', 'Down')
        : { leader: L('领导者', 'Leader'), candidate: L('候选人', 'Candidate'), follower: L('跟随者', 'Follower') }[n.role]

    function renderRaftTab() {
      let nodeR = 42
      let places: { x: number; y: number }[] = []

      const view = picture(L('五个节点和它们之间的消息', 'Five nodes and the messages between them'), 340, (c, w, h) => {
        const p = getThemePalette()
        c.clearRect(0, 0, w, h)
        const cx = w / 2
        const cy = h / 2
        nodeR = Math.max(35, Math.min(42, Math.min(w, h) * 0.12))
        const ring = Math.min(w, h) / 2 - nodeR - 16
        // N1 and N2 are on the left, so that a straight line can cut them off.
        places = raft.nodes.map((_, i) => {
          const angle = ((144 + i * 72) * Math.PI) / 180
          return { x: cx + Math.cos(angle) * ring, y: cy + Math.sin(angle) * ring }
        })

        c.strokeStyle = p.outlineVariant
        c.lineWidth = 1
        for (let i = 0; i < 5; i++) {
          for (let j = i + 1; j < 5; j++) {
            if (!raft.canCommunicate(i, j)) continue
            c.beginPath()
            c.moveTo(places[i].x, places[i].y)
            c.lineTo(places[j].x, places[j].y)
            c.stroke()
          }
        }

        if (raft.partitioned) {
          const x = (places[0].x + places[2].x) / 2
          c.strokeStyle = p.error
          c.lineWidth = 2
          c.setLineDash([6, 6])
          c.beginPath()
          c.moveTo(x, 12)
          c.lineTo(x, h - 12)
          c.stroke()
          c.setLineDash([])
        }

        for (const pkt of raft.packets) {
          const a = places[pkt.from]
          const b = places[pkt.to]
          // From the edge of one node to the edge of the other.
          const edge = (nodeR + 8) / Math.hypot(b.x - a.x, b.y - a.y)
          const t = edge + Math.min(1, pkt.progress) * (1 - 2 * edge)
          const x = a.x + (b.x - a.x) * t
          const y = a.y + (b.y - a.y) * t
          const reply = pkt.kind === 'VoteGranted' || pkt.kind === 'AppendAck'
          c.strokeStyle = pkt.dropped ? p.error : pkt.kind === 'RequestVote' || pkt.kind === 'VoteGranted' ? p.warning : p.primary
          c.lineWidth = 3
          c.beginPath()
          if (pkt.dropped) {
            c.moveTo(x - 5, y - 5)
            c.lineTo(x + 5, y + 5)
            c.moveTo(x + 5, y - 5)
            c.lineTo(x - 5, y + 5)
          } else {
            c.arc(x, y, 5.5, 0, Math.PI * 2)
            c.fillStyle = reply ? p.surface : c.strokeStyle
            c.fill()
          }
          c.stroke()
        }

        c.textAlign = 'center'
        c.textBaseline = 'middle'
        for (const n of raft.nodes) {
          const { x, y } = places[n.id]
          const [fill, line] = !n.alive
            ? [p.errorContainer, p.error]
            : n.role === 'leader'
              ? [p.successContainer, p.success]
              : n.role === 'candidate'
                ? [p.warningContainer, p.warning]
                : [p.surfaceContainer, p.outline]

          c.fillStyle = fill
          c.strokeStyle = line
          c.lineWidth = n.role === 'leader' ? 2.5 : 1.5
          c.beginPath()
          c.arc(x, y, nodeR, 0, Math.PI * 2)
          c.fill()
          c.stroke()

          if (n.alive && n.role !== 'leader') {
            const waited = Math.min(1, n.electionTimer / Math.max(1, n.electionTimeout))
            c.strokeStyle = p.tertiary
            c.lineWidth = 4
            c.beginPath()
            c.arc(x, y, nodeR + 6, -Math.PI / 2, -Math.PI / 2 + waited * Math.PI * 2)
            c.stroke()
          }

          c.fillStyle = p.onSurface
          c.font = resolveCanvasFont('ui', 16, 600)
          c.fillText(`N${n.id + 1}`, x, y - 17)
          c.font = resolveCanvasFont('ui', 13, 500)
          c.fillText(roleName(n), x, y + 3)
          c.fillStyle = p.onSurfaceVariant
          c.font = resolveCanvasFont('ui', 12)
          c.fillText(L(`任期 ${n.term}`, `Term ${n.term}`), x, y + 20)
        }
      })
      view.canvas.setAttribute('class', 'lab-dist-cluster')

      const log = el('div')
      const cut = toggle(L('断开 N1、N2 与其他节点的网络', 'Cut off N1 and N2 from the others'), raft.partitioned, () => act(() => raft.togglePartition()))

      const render = () => {
        ctx.timeline.update({ total: raft.history.length, current: raftHistIdx, label: raft.lastNote })
        cut.querySelector('input')!.checked = raft.partitioned
        log.replaceChildren(
          table(
            [L('节点', 'Node'), L('角色', 'Role'), L('任期', 'Term'), L('日志', 'Log')],
            raft.nodes.map((n) => [
              `N${n.id + 1}`,
              el('span', { class: `lab-dist-role ${n.alive ? `is-${n.role}` : 'is-down'}`, text: roleName(n) }),
              String(n.term),
              n.log.length
                ? el('div', { class: 'lab-dist-log' }, n.log.map((entry, i) =>
                    el('span', {
                      class: i < n.commitIndex ? 'is-committed' : undefined,
                      title: L(`第 ${i + 1} 条，任期 ${entry.term}`, `Entry ${i + 1}, term ${entry.term}`),
                      text: entry.cmd,
                    }),
                  ))
                : '–',
            ]),
          ),
        )
        view.draw()
      }
      /** What is done after going back in time starts a new future. */
      const act = (change: () => void) => {
        raft.history.length = raftHistIdx + 1
        change()
        raftHistIdx = raft.history.length - 1
        render()
      }

      const nodeAt = (e: MouseEvent) => {
        const { x, y } = getCanvasPointerPos(view.canvas, e)
        return places.findIndex((place) => Math.hypot(x - place.x, y - place.y) <= nodeR + 8)
      }
      view.canvas.addEventListener('mousemove', (e) => view.canvas.classList.toggle('is-over', nodeAt(e) >= 0))
      view.canvas.addEventListener('click', (e) => {
        const id = nodeAt(e)
        if (id >= 0) act(() => raft.toggleNode(id))
      })

      body.replaceChildren(
        form(
          button(L('写入一条数据', 'Write a value'), () => act(() => raft.clientWrite()), 'filled'),
          button(L('发起选举', 'Start an election'), () => act(() => raft.triggerElection())),
          gap(),
          cut,
        ),
        split(
          panel(
            view.node,
            legend(
              ['is-ask', L('请求投票', 'Request for a vote')],
              ['is-vote', L('投票', 'Vote')],
              ['is-append', L('心跳和日志', 'Heartbeat and log')],
              ['is-ack', L('确认', 'Confirmation')],
              ['is-lost', L('没有送到', 'Lost')],
              ['is-wait', L('离选举还有多久', 'Time to an election')],
            ),
          ),
          panel(
            heading(L('每个节点的日志', 'The log of each node')),
            log,
            legend(
              ['is-committed', L('已提交', 'Committed')],
              ['is-open', L('未提交', 'Not committed')],
            ),
          ),
          'left',
        ),
      )
      ctx.timeline.bind({
        total: raft.history.length,
        current: raftHistIdx,
        label: raft.lastNote,
        onSeek: (index) => {
          raftHistIdx = Math.max(0, Math.min(raft.history.length - 1, index))
          raft.restore(raft.history[raftHistIdx])
          render()
        },
        liveTick: () => act(() => raft.step()),
        onReset: () => {
          raft.reset()
          raftHistIdx = 0
          render()
        },
      })
      render()
    }

    // ── 2. Consistent Hashing ───────────────────────────────────────────────

    function renderHashTab() {
      const nodeName = (name: string) => L(`节点 ${name.slice(-1)}`, `Node ${name.slice(-1)}`)
      const colorOf = (name: string) => NODE_COLORS[ringNodes.indexOf(name) % NODE_COLORS.length]

      const view = picture(L('哈希环，上面有节点和键', 'The hash ring with nodes and keys'), 320, (c, w, h) => {
        const p = getThemePalette()
        const { points, keyPoints } = computeRing(ringNodes, ringVnodes, ringKeys)
        c.clearRect(0, 0, w, h)
        const cx = w / 2
        const cy = h / 2
        const r = Math.min(w, h) / 2 - 26
        const at = (angle: number, radius: number) => [cx + Math.sin(angle) * radius, cy - Math.cos(angle) * radius] as const
        const dot = (x: number, y: number, radius: number) => {
          c.beginPath()
          c.arc(x, y, radius, 0, Math.PI * 2)
        }

        // Each node has the keys between the point before it and its own.
        c.lineWidth = 12
        c.globalAlpha = 0.35
        points.forEach((point, i) => {
          const start = points[(i || points.length) - 1].angle - (i ? 0 : Math.PI * 2)
          c.strokeStyle = colorOf(point.nodeName)
          c.beginPath()
          c.arc(cx, cy, r, start - Math.PI / 2, point.angle - Math.PI / 2)
          c.stroke()
        })
        c.globalAlpha = 1

        for (const point of points) {
          c.fillStyle = colorOf(point.nodeName)
          c.strokeStyle = p.surface
          c.lineWidth = 2
          dot(...at(point.angle, r), 9)
          c.fill()
          c.stroke()
        }

        c.font = resolveCanvasFont('mono', 12)
        c.textAlign = 'left'
        c.textBaseline = 'middle'
        const named: { x: number; y: number; width: number }[] = []
        for (const key of keyPoints) {
          const [x, y] = at(key.angle, r - 24)
          c.fillStyle = colorOf(key.owner)
          dot(x, y, 4.5)
          c.fill()
          if (!ringMove?.keys.has(key.key)) continue
          c.strokeStyle = p.onSurface
          c.lineWidth = 2
          dot(x, y, 8)
          c.stroke()
          // Its name, unless that would be on top of another one.
          const width = c.measureText(key.key).width + 8
          const [tx, ty] = at(key.angle, r - 42)
          const left = Math.abs(Math.sin(key.angle)) < 0.35 ? tx - width / 2 : Math.sin(key.angle) > 0 ? tx - width : tx
          if (r < 150 || named.some((other) => left < other.x + other.width && other.x < left + width && Math.abs(ty - other.y) < 16)) continue
          named.push({ x: left, y: ty, width })
          c.fillStyle = p.onSurface
          c.fillText(key.key, left + 4, ty)
        }
      })

      const results = el('div', { class: 'lab-dist-stack' })
      const sync = () => {
        const { keyPoints } = computeRing(ringNodes, ringVnodes, ringKeys)
        const counts = ringNodes.map((name) => keyPoints.filter((key) => key.owner === name).length)
        const mean = ringKeys.length / ringNodes.length
        const deviation = Math.sqrt(counts.reduce((sum, count) => sum + (count - mean) ** 2, 0) / counts.length)
        const percent = (share: number) => `${(share * 100).toFixed(0)}%`
        remove.disabled = ringNodes.length <= 1
        add.disabled = ringNodes.length >= NODE_COLORS.length
        results.replaceChildren(
          facts([
            {
              name: L('搬家的键', 'Keys that moved'),
              value: ringMove ? L(`${ringMove.keys.size} 个`, String(ringMove.keys.size)) : '–',
              note: ringMove ? percent(ringMove.keys.size / ringMove.of) : '',
            },
            {
              name: L('各节点键数的标准差', 'Standard deviation of the load'),
              value: deviation.toFixed(1),
            },
          ]),
          table(
            [L('节点', 'Node'), L('键', 'Keys'), L('占比', 'Share')],
            ringNodes.map((name, i) => [
              el('span', {}, [el('i', { class: 'lab-mark', style: `background:${colorOf(name)}` }), nodeName(name)]),
              String(counts[i]),
              el('div', { class: 'lab-dist-share' }, [
                el('i', { style: `width:${(counts[i] / ringKeys.length) * 100}%;background:${colorOf(name)}` }),
                percent(counts[i] / ringKeys.length),
              ]),
            ]),
          ),
        )
        view.draw()
      }
      /** Changes the nodes, and keeps which keys got another owner. */
      const change = (ideal: number | null, apply: () => void) => {
        const owners = () => new Map(computeRing(ringNodes, ringVnodes, ringKeys).keyPoints.map((key) => [key.key, key.owner]))
        const before = owners()
        apply()
        const after = owners()
        ringMove = { keys: new Set(ringKeys.filter((key) => before.get(key) !== after.get(key))), of: ringKeys.length, ideal }
        sync()
      }

      const typed = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 12, spellcheck: 'false', placeholder: 'user:200' })
      const addKeys = (keys: string[]) => {
        ringKeys = [...new Set([...ringKeys, ...keys])]
        sync()
      }
      const addTyped = () => {
        addKeys([typed.value.trim() || typed.placeholder])
        typed.value = ''
      }
      typed.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') addTyped()
      })
      const remove = button(L('移除节点', 'Remove a node'), () => change(ringNodes.length, () => (ringNodes = ringNodes.slice(0, -1))))
      const add = button(
        L('添加节点', 'Add a node'),
        () => change(ringNodes.length + 1, () => (ringNodes = [...ringNodes, `Node-${String.fromCharCode(65 + ringNodes.length)}`])),
        'filled',
      )

      body.replaceChildren(
        form(
          field(L('新的键', 'New key'), typed),
          button(L('添加', 'Add'), addTyped),
          button(L('再加 10 个键', 'Add 10 keys'), () => {
            const first = ringKeys.length + 100
            addKeys(Array.from({ length: 10 }, (_, i) => `user:${first + i}`))
          }),
          gap(),
          slider(L('每个节点的虚拟节点', 'Virtual nodes per node'), { min: 1, max: 16 }, ringVnodes, String, (count) =>
            change(null, () => (ringVnodes = count)),
          ),
          remove,
          add,
        ),
        split(
          panel(
            view.node,
            legend(
              ['is-node', L('虚拟节点', 'Virtual node')],
              ['is-key', L('键', 'Key')],
              ['is-moved', L('刚搬家的键', 'Key that just moved')],
            ),
          ),
          panel(heading(L('键怎样分给节点', 'How the keys are shared out')), results),
          'left',
        ),
      )
      sync()
    }

    // ── 3. Bloom Filter ─────────────────────────────────────────────────────

    function renderBloomTab() {
      const MORE_WORDS = ['btree', 'wal', 'tcp', 'quic', 'aes', 'sha256', 'ecdsa', 'epoll', 'tlb', 'cache', 'llvm', 'ssa', 'simd', 'lockfree', 'crdt', 'chord']
      const bits = el('div', { class: 'lab-bitgrid lab-dist-bits', style: '--columns:32' })
      const answer = el('div')
      const results = el('div')

      /** What the filter says about the last word, and whether that is true. */
      const verdict = (): { tone: 'good' | 'bad' | 'warn' | undefined; mark: string; text: string } => {
        if (!bloomLast) return { tone: undefined, mark: '', text: L('输入一个词，查它在不在过滤器里', 'Type a word to look it up') }
        const { word, added } = bloomLast
        const slots = [...new Set(bloomIndices(word, bloomM, bloomK))]
        const free = slots.find((slot) => !bloomBits[slot])
        if (added) return { tone: undefined, mark: 'is-exp', text: L(`加入了“${word}”：把第 ${slots.join('、')} 位设为 1`, `Added “${word}”: bits ${slots.join(', ')} are now 1`) }
        if (free !== undefined) return { tone: 'good', mark: 'is-no', text: L(`“${word}”一定不在：第 ${free} 位是 0`, `“${word}” is certainly not in it: bit ${free} is 0`) }
        if (bloomWords.has(word)) return { tone: 'good', mark: 'is-yes', text: L(`“${word}”可能在：它的位都是 1。确实加过，答对了`, `“${word}” may be in it: all of its bits are 1. It was added, so this is right`) }
        return { tone: 'bad', mark: 'is-wrong', text: L(`“${word}”可能在：它的位都是 1。其实没加过，误判了`, `“${word}” may be in it: all of its bits are 1. It never was added, so this is wrong`) }
      }

      const sync = () => {
        const { tone, mark, text } = verdict()
        const slots = new Set(bloomLast ? bloomIndices(bloomLast.word, bloomM, bloomK) : [])
        bits.replaceChildren(
          ...Array.from(bloomBits, (bit, i) =>
            el('div', { class: `lab-bitcell ${slots.has(i) ? `is-slot ${mark}` : 'is-exp'}${bit ? ' is-one' : ''}` }, [String(bit), el('small', { text: String(i) })]),
          ),
        )
        answer.replaceChildren(status(text, tone))

        const n = bloomWords.size
        const ones = bloomBits.reduce((sum, bit) => sum + bit, 0)
        const TRIALS = 2000
        let wrong = 0
        for (let i = 0; i < TRIALS; i++) if (bloomHas(`not added ${i}`)) wrong++
        const percent = (share: number) => `${(share * 100).toFixed(1)}%`
        results.replaceChildren(
          facts([
            { name: L('误判率，按公式', 'Error rate by formula'), value: percent((1 - Math.exp((-bloomK * n) / bloomM)) ** bloomK) },
            { name: L('误判率，实际去查', 'Error rate by trial'), value: percent(wrong / TRIALS) },
            { name: L('是 1 的位', 'Bits that are 1'), value: String(ones) },
            { name: L('加过的词（n）', 'Words added (n)'), value: String(n), note: [...bloomWords].join(L('、', ', ')) },
          ]),
        )
      }

      const typed = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 16, spellcheck: 'false', value: bloomLast?.word ?? '' })
      const look = (word: string) => {
        if (!word) return
        typed.value = word
        bloomLast = { word, added: false }
        sync()
      }
      const insert = (...words: string[]) => {
        for (const word of words.filter(Boolean)) {
          bloomWords.add(word)
          bloomLast = { word, added: true }
        }
        rebuildBloom()
        sync()
      }
      typed.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') look(typed.value.trim())
      })
      const resize = (apply: () => void) => {
        apply()
        rebuildBloom()
        if (bloomLast) bloomLast.added = false
        sync()
      }

      body.replaceChildren(
        form(
          field(L('词', 'Word'), typed),
          button(L('查询', 'Look up'), () => look(typed.value.trim()), 'filled'),
          button(L('加入', 'Add'), () => insert(typed.value.trim())),
          examples([
            [L('查一个加过的词', 'Look up a word that was added'), () => look([...bloomWords][0] ?? 'raft')],
            [L('查一个没加过的词', 'Look up a word that was not added'), () => look(MORE_WORDS.find((word) => !bloomWords.has(word) && !bloomHas(word)) ?? 'zookeeper')],
            [L('找一个会误判的词', 'Find a word it gets wrong'), () => {
              const wrong = Array.from({ length: 20000 }, (_, i) => `word${i}`).find((word) => !bloomWords.has(word) && bloomHas(word))
              if (wrong) look(wrong)
              else answer.replaceChildren(status(L('试了 20000 个词都没有误判：先多加几个词', 'None of 20000 words is wrong: add more words first')))
            }],
            [L('再加 5 个词', 'Add 5 more words'), () => insert(...MORE_WORDS.filter((word) => !bloomWords.has(word)).slice(0, 5))],
          ]),
          gap(),
          slider(L('位数 m', 'Bits m'), { min: 32, max: 128, step: 8 }, bloomM, String, (m) => resize(() => (bloomM = m))),
          slider(L('哈希函数 k', 'Hash functions k'), { min: 1, max: 5 }, bloomK, String, (k) => resize(() => (bloomK = k))),
          button(L('清空', 'Clear'), () => resize(() => bloomWords.clear())),
        ),
        panel(
          answer,
          bits,
          results,
        ),
      )
      sync()
    }

    // ── 4. Rate Limiters ────────────────────────────────────────────────────

    function renderRateLimitTab() {
      const SHOWN_MS = 10000
      const names: Record<LimiterId, string> = {
        token: L('令牌桶', 'Token bucket'),
        leaky: L('漏桶', 'Leaky bucket'),
        sliding: L('滑动窗口', 'Sliding window'),
      }

      const view = picture(L('三种限流方式放行和拒绝的请求', 'The requests that three limiters let through and refuse'), 420, (c, w, h) => {
        const p = getThemePalette()
        const now = performance.now()
        c.clearRect(0, 0, w, h)
        c.textBaseline = 'middle'
        const pad = 16
        const narrow = w < 620
        const side = narrow ? w - 2 * pad : 190
        const chartX = narrow ? pad : pad + side + 24
        const chartW = w - pad - chartX
        const footer = 26
        const laneH = (h - footer) / 3
        const text = (value: string, x: number, y: number, color: string, weight = 400, align: CanvasTextAlign = 'left', size = 13) => {
          c.font = resolveCanvasFont('ui', size, weight)
          c.fillStyle = color
          c.textAlign = align
          c.fillText(value, x, y)
        }

        for (const [index, id] of (['token', 'leaky', 'sliding'] as const).entries()) {
          const top = index * laneH
          const { accepted, dropped, events } = limiter.stats[id]
          const [level, levelName] = {
            token: [limiter.tokens, L('令牌', 'Tokens')] as const,
            leaky: [limiter.water, L('水位', 'Level')] as const,
            sliding: [limiter.windowHits.length, L('这 1 秒内', 'This second')] as const,
          }[id]
          const passed = L(`放行 ${accepted}`, `Passed ${accepted}`)
          const refused = L(`拒绝 ${dropped}`, `Refused ${dropped}`)
          const shown = `${levelName} ${id === 'sliding' ? level : level.toFixed(1)} / ${limiter.capacity}`

          // Name, counts, and how full it is: beside the chart, or above it in a narrow window.
          const first = narrow ? top + 18 : top + laneH / 2 - 34
          text(names[id], pad, first, p.onSurface, 600, 'left', 15)
          if (narrow) {
            text(refused, pad + side, first, p.error, 600, 'right')
            text(passed, pad + side - c.measureText(refused).width - 14, first, p.success, 600, 'right')
          } else {
            text(passed, pad, first + 70, p.success, 600)
            text(refused, pad + 90, first + 70, p.error, 600)
          }
          const barY = first + 22
          const barW = narrow ? side - 130 : side
          text(shown, narrow ? pad + side : pad, narrow ? barY : barY + 21, p.onSurfaceVariant, 400, narrow ? 'right' : 'left')
          c.fillStyle = p.surfaceHigh
          c.beginPath()
          c.roundRect(pad, barY - 4, barW, 8, 4)
          c.fill()
          const full = Math.max(0, Math.min(1, level / limiter.capacity))
          if (full > 0) {
            c.fillStyle = p.primary
            c.beginPath()
            c.roundRect(pad, barY - 4, Math.max(8, barW * full), 8, 4)
            c.fill()
          }

          // Requests of the same moment are on top of each other.
          const chartTop = narrow ? barY + 12 : top + 14
          const chartBottom = top + laneH - 8
          const middle = (chartTop + chartBottom) / 2
          c.strokeStyle = p.outlineVariant
          c.lineWidth = 1
          c.beginPath()
          c.moveTo(chartX, middle)
          c.lineTo(chartX + chartW, middle)
          c.stroke()
          const half = middle - chartTop - 2
          const dot = Math.max(3, Math.min(10, half / 10))
          const slotMs = ((dot + 1) / chartW) * SHOWN_MS
          const stacked = new Map<string, number>()
          for (const { t, accepted: ok } of events) {
            const slot = Math.floor(t / slotMs)
            const x = chartX + chartW - dot - ((now - slot * slotMs) / SHOWN_MS) * chartW
            const key = `${slot}${ok}`
            const below = stacked.get(key) ?? 0
            stacked.set(key, below + 1)
            if (x < chartX || (below + 1) * dot > half) continue
            c.fillStyle = ok ? p.success : p.error
            c.fillRect(x, ok ? middle - 2 - (below + 1) * dot : middle + 2 + below * dot, dot, dot - 1)
          }
        }
        text(L('10 秒前', '10 seconds ago'), chartX, h - 14, p.onSurfaceVariant, 400, 'left', 12)
        text(L('现在', 'Now'), chartX + chartW, h - 14, p.onSurfaceVariant, 400, 'right', 12)
      })

      let lastSent = performance.now()
      const run = () => {
        if (!view.node.isConnected) return
        const now = performance.now()
        limiter.tick(now)
        if (!sending || now - lastSent > 1000) lastSent = now
        for (; now - lastSent >= 200; lastSent += 200) limiter.sendRequest(now)
        view.draw()
        requestAnimationFrame(run)
      }

      body.replaceChildren(
        form(
          button(L('发 1 个请求', 'Send a request'), () => limiter.sendRequest()),
          button(L('一次发 10 个', 'Send 10 at once'), () => {
            const now = performance.now()
            for (let i = 0; i < 10; i++) limiter.sendRequest(now)
          }, 'filled'),
          toggle(L('每秒自动发 5 个', 'Send 5 per second'), sending, (on) => (sending = on)),
          gap(),
          slider(L('速率', 'Rate'), { min: 1, max: 10 }, limiter.rate, (rate) => L(`每秒 ${rate} 个`, `${rate} per second`), (rate) => (limiter.rate = rate)),
          slider(L('容量', 'Capacity'), { min: 2, max: 15 }, limiter.capacity, String, (capacity) => {
            limiter.capacity = capacity
            limiter.tokens = Math.min(limiter.tokens, capacity)
          }),
        ),
        panel(
          view.node,
          legend(['is-passed', L('放行', 'Let through')], ['is-refused', L('拒绝', 'Refused')]),
        ),
      )
      run()
    }

    const render = () => {
      ctx.timeline.clear()
      ;({ raft: renderRaftTab, hash: renderHashTab, bloom: renderBloomTab, ratelimit: renderRateLimitTab })[activeSub]()
    }
    render()

    return {
      reset() {
        raft.reset()
        raftHistIdx = 0
        resetRing()
        resetBloom()
        limiter.reset()
        sending = false
        render()
      },
    }
  },
}
