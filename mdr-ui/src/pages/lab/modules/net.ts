/**
 * Networking: TCP congestion control with packets to drop, subnets, the choice
 * of a route by its longest prefix, and a DNS lookup.
 */

import { getCanvasPointerPos } from '@shared/canvas-hidpi'
import { mdrBridge } from '@shared/index'
import {
  el,
  getThemePalette,
  resolveCanvasFont,
  type LabContext,
  type LabModuleDefinition,
  type LabModuleInstance,
} from '../shared'
import { button, choice, examples, facts, field, form, gap, heading, L, note, panel, picture, slider, split, status, table } from '../ui'
import './net.css'

type NetSub = 'tcp' | 'cidr' | 'lpm' | 'dns'

// ── IPv4 ────────────────────────────────────────────────────────────────────

/** An address such as 10.0.0.1, with a prefix length or without one. */
function parseIpv4(text: string): { ip: number; prefix?: number } | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  const parts = match.slice(1, 5).map(Number)
  const prefix = match[5] === undefined ? undefined : Number(match[5])
  if (parts.some((part) => part > 255) || (prefix ?? 0) > 32) return null
  return { ip: parts.reduce((ip, part) => ip * 256 + part, 0), prefix }
}

const bitsOf = (ip: number) => ip.toString(2).padStart(32, '0')

const wrongAddress = () => status(L('请输入 IPv4 地址，比如 192.168.1.10', 'Enter an IPv4 address, such as 192.168.1.10'), 'bad')

/** Addresses for hosts. A network of 31 bits connects two, and has none to spare (RFC 3021). */
const hostsIn = (prefix: number) => (prefix >= 31 ? 33 - prefix : 2 ** (32 - prefix) - 2)

function fmtIpv4(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`
}

// ── DNS ─────────────────────────────────────────────────────────────────────

/** An address for examples (RFC 5737): nothing is asked for real. */
const SAMPLE_ADDRESS = '192.0.2.10'

const isDomain = (text: string | null): boolean => /^([\p{L}\p{N}-]{1,63}\.)+\p{L}{2,63}$/u.test(text?.trim() ?? '')

/** The part of a name that its owner runs: mit.edu, but also sjtu.edu.cn. */
function zoneOf(name: string): string {
  const parts = name.split('.')
  const shared = parts.length > 2 && parts.at(-1)!.length === 2 && /^(com|net|org|edu|gov|ac|co)$/i.test(parts.at(-2)!)
  return parts.slice(shared ? -3 : -2).join('.')
}

// ── TCP ─────────────────────────────────────────────────────────────────────

interface TcpPacket {
  kind: 'SYN' | 'SYN-ACK' | 'ACK' | 'DATA'
  /** For data its number, for an ACK the number that the server waits for. */
  seq: number
  toServer: boolean
  progress: number // 0..1
  lane: number
  dropped: boolean
  again: boolean
}

interface Round {
  number: number
  cwnd: number
  ssthresh: number
  loss: boolean
}

interface TcpState {
  phase: 'closed' | 'answered' | 'open'
  packets: TcpPacket[]
  cwnd: number
  ssthresh: number
  /** The client: the next number to send, and the first one that is not confirmed. */
  next: number
  confirmed: number
  duplicates: number
  /** A lost packet was sent again, and the answer to it is not here yet. */
  recovering: boolean
  /** The server: the number that it waits for, and what came too early. */
  awaited: number
  early: number[]
  rounds: Round[]
  message: string
}

/** So many packets of a window are in the picture. */
const LANES = 6
const MAX_WINDOW = 32
const SPEED = 0.25
const START = 0.12

const packet = (kind: TcpPacket['kind'], seq: number, toServer: boolean, lane = 0, progress = START, again = false): TcpPacket => ({
  kind, seq, toServer, lane, progress, again, dropped: false,
})

const startTcp = (): TcpState => ({
  phase: 'closed',
  packets: [packet('SYN', 0, true)],
  cwnd: 1,
  ssthresh: 16,
  next: 1,
  confirmed: 1,
  duplicates: 0,
  recovering: false,
  awaited: 1,
  early: [],
  rounds: [{ number: 1, cwnd: 1, ssthresh: 16, loss: false }],
  message: L('客户端发出 SYN，请求连接', 'The client sends SYN to connect'),
})

/** The state a moment later. A window is sent as a whole, and grows when all of it is confirmed. */
function stepTcp(before: TcpState, algorithm: 'reno' | 'tahoe'): TcpState {
  const s = structuredClone(before)
  const moved = s.packets.filter((p) => !p.dropped).map((p) => ({ ...p, progress: p.progress + SPEED }))
  s.packets = moved.filter((p) => p.progress < 1)
  const arrived = moved.filter((p) => p.progress >= 1).sort((a, b) => a.seq - b.seq)

  const startRound = (loss: boolean) => {
    s.rounds.push({ number: s.rounds[s.rounds.length - 1].number + 1, cwnd: s.cwnd, ssthresh: s.ssthresh, loss })
    if (s.rounds.length > 40) s.rounds.shift()
  }
  const sendAgain = (window: number) => {
    s.ssthresh = Math.max(2, Math.floor(s.cwnd / 2))
    s.cwnd = window
    s.recovering = true
    s.packets.push(packet('DATA', s.confirmed, true, (s.confirmed - 1) % LANES, START, true))
    startRound(true)
  }

  for (const p of arrived) {
    if (p.kind === 'SYN') {
      s.phase = 'answered'
      s.packets.push(packet('SYN-ACK', 0, false))
      s.message = L('服务器收到 SYN，回复 SYN-ACK', 'The server has the SYN, and answers with SYN-ACK')
    } else if (p.kind === 'SYN-ACK') {
      s.phase = 'open'
      s.packets.push(packet('ACK', 0, true))
      s.message = L('客户端回复 ACK，连接建立', 'The client answers with ACK: they are connected')
    } else if (p.kind === 'DATA') {
      if (p.seq === s.awaited) {
        s.awaited++
        while (s.early.includes(s.awaited)) s.awaited++
        s.early = s.early.filter((seq) => seq > s.awaited)
      } else if (p.seq > s.awaited) {
        s.early.push(p.seq)
      }
      s.packets.push(packet('ACK', s.awaited, false, p.lane, START + p.progress - 1))
    } else if (!p.toServer) {
      if (p.seq > s.confirmed) {
        s.confirmed = p.seq
        s.duplicates = 0
        s.recovering = false
        s.message = L(`${p.seq} 号之前的都收到了`, `All before number ${p.seq} have arrived`)
      } else if (!s.recovering) {
        s.duplicates++
        s.message = L(`第 ${s.duplicates} 个重复的 ACK：服务器还在等 ${p.seq} 号`, `Duplicate ACK ${s.duplicates}: the server still waits for number ${p.seq}`)
        if (s.duplicates === 3) {
          sendAgain(algorithm === 'reno' ? Math.max(2, Math.floor(s.cwnd / 2)) : 1)
          s.message = L(`3 个重复的 ACK：立刻重传 ${p.seq} 号，窗口减到 ${s.cwnd}`, `Three duplicate ACKs: number ${p.seq} is sent again, and the window is ${s.cwnd}`)
        }
      }
    }
  }
  if (s.packets.length) return s

  // Nothing is on its way. What is not confirmed by now has to be sent again.
  if (s.phase !== 'open') {
    s.phase = 'closed'
    s.packets.push(packet('SYN', 0, true, 0, START, true))
    s.message = L('超时没有回复，重传 SYN', 'No answer in time: SYN is sent again')
  } else if (s.confirmed < s.next) {
    s.duplicates = 0
    sendAgain(1)
    s.message = L(`超时：重传 ${s.confirmed} 号，窗口减到 1`, `Timeout: number ${s.confirmed} is sent again, and the window is 1`)
  } else {
    if (s.next > 1) {
      const slow = s.cwnd < s.ssthresh
      s.cwnd = Math.min(MAX_WINDOW, slow ? Math.min(s.ssthresh, s.cwnd * 2) : s.cwnd + 1)
      startRound(false)
      s.message = slow ? L(`慢开始：窗口增加到 ${s.cwnd}`, `Slow start: the window grows to ${s.cwnd}`) : L(`拥塞避免：窗口增加到 ${s.cwnd}`, `Congestion avoidance: the window grows to ${s.cwnd}`)
    } else {
      s.message = L('开始发送数据，窗口是 1', 'Data is sent, with a window of 1')
    }
    const count = Math.min(LANES, s.cwnd)
    for (let lane = 0; lane < count; lane++) s.packets.push(packet('DATA', s.next++, true, lane, START + 0.05 * (count - 1 - lane)))
  }
  return s
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const netModule: LabModuleDefinition = {
  id: 'net',
  titleEn: 'Networking',
  titleZh: '计算机网络',
  aliases: ['net', 'tcp', 'cwnd', 'cidr', 'subnet', 'lpm', 'routing', 'dns'],
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: NetSub = 'tcp'
    if (ctx.initialSub === 'cidr' || ctx.initialSub === 'lpm' || ctx.initialSub === 'dns' || ctx.initialSub === 'tcp') {
      activeSub = ctx.initialSub
    }

    let tcpAlgo: 'reno' | 'tahoe' = 'reno'
    let tcp = startTcp()
    /** The states before this one, to step back to. */
    let tcpPast: TcpState[] = []

    const START_NET = { ip: parseIpv4('192.168.10.42')!.ip, prefix: 24 }
    let net = { ...START_NET }
    const linked = parseIpv4(ctx.initialInput ?? '')
    if (linked) net = { ip: linked.ip, prefix: linked.prefix ?? START_NET.prefix }

    const START_TARGET = parseIpv4('10.128.64.99')!.ip
    let target = activeSub === 'lpm' && linked ? linked.ip : START_TARGET
    const routes = [
      { cidr: '0.0.0.0/0', nextHop: '172.16.0.1', device: L('eth0（默认）', 'eth0 (default)') },
      { cidr: '10.0.0.0/8', nextHop: '10.0.0.1', device: 'eth1' },
      { cidr: '10.128.0.0/9', nextHop: '10.128.0.1', device: 'eth2' },
      { cidr: '10.128.64.0/18', nextHop: '10.128.64.1', device: L('eth3（校园网）', 'eth3 (campus)') },
      { cidr: '192.168.1.0/24', nextHop: '192.168.1.1', device: 'wlan0' },
    ].map((route) => {
      const { ip, prefix } = parseIpv4(route.cidr)!
      return { ...route, length: prefix!, bits: bitsOf(ip).slice(0, prefix) }
    })

    const START_DOMAIN = 'papers.cs.mit.edu'
    let domain = activeSub === 'dns' && isDomain(ctx.initialInput) ? ctx.initialInput!.trim() : START_DOMAIN
    let dnsMode: 'iterative' | 'recursive' = 'iterative'

    const body = ctx.container
    const render = () => {
      ctx.timeline.clear()
      ;({ tcp: renderTcp, cidr: renderCidr, lpm: renderLpm, dns: renderDns })[activeSub]()
    }

    // ── 1. TCP congestion control ─────────────────────────────────────────
    const renderTcp = () => {
      /** The packets as they are in the picture, to find the one that is clicked. */
      let boxes: { p: TcpPacket; x: number; y: number; w: number; h: number }[] = []

      const wire = picture(L('路上的数据包', 'Packets on their way'), 260, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const left = 44
        const right = w - 44
        const top = 56
        const row = (h - top - 12) / LANES
        const width = Math.min(96, (right - left) / 3)
        const height = Math.min(34, row - 8)
        c.textAlign = 'center'
        c.textBaseline = 'middle'

        c.font = resolveCanvasFont('ui', 14, 600)
        c.fillStyle = pal.onSurface
        c.fillText(L('客户端', 'Client'), left, 28)
        c.fillText(L('服务器', 'Server'), right, 28)
        c.strokeStyle = pal.outlineVariant
        c.lineWidth = 2
        for (const x of [left, right]) {
          c.beginPath()
          c.moveTo(x, 44)
          c.lineTo(x, h - 12)
          c.stroke()
        }

        boxes = tcp.packets.map((p) => {
          const way = p.toServer ? p.progress : 1 - p.progress
          return { p, x: left + (right - left) * way, y: top + row * (p.lane + 0.5), w: width, h: height }
        })
        for (const { p, x, y } of boxes) {
          const [fill, line] = p.dropped
            ? [pal.errorContainer, pal.error]
            : p.again
              ? [pal.warningContainer, pal.warning]
              : p.toServer
                ? [pal.primaryContainer, pal.primary]
                : [pal.successContainer, pal.success]
          c.beginPath()
          c.roundRect(x - width / 2, y - height / 2, width, height, 8)
          c.fillStyle = fill
          c.fill()
          c.strokeStyle = line
          c.lineWidth = 1.5
          c.stroke()
          c.fillStyle = pal.onSurface
          c.font = resolveCanvasFont('mono', width < 80 ? 12 : 13, 600)
          c.fillText(p.dropped ? L('丢失', 'Lost') : p.kind === 'DATA' ? String(p.seq) : p.kind === 'ACK' && !p.toServer ? `ACK ${p.seq}` : p.kind, x, y)
        }
      })
      wire.canvas.classList.add('lab-net-wire')

      const chart = picture(L('每一轮的拥塞窗口和慢开始门限', 'The congestion window and the threshold in each round'), 240, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const left = 40
        const right = w - 20
        const top = 18
        const bottom = h - 48
        const { rounds } = tcp
        const highest = Math.max(18, ...rounds.map((r) => Math.max(r.cwnd, r.ssthresh))) + 2
        const span = Math.max(10, rounds.length - 1)
        const x = (index: number) => left + (index / span) * (right - left)
        const y = (value: number) => bottom - (value / highest) * (bottom - top)
        c.font = resolveCanvasFont('mono', 12)
        c.textBaseline = 'middle'

        c.lineWidth = 1
        c.strokeStyle = pal.outlineVariant
        c.fillStyle = pal.onSurfaceVariant
        c.textAlign = 'right'
        const step = highest > 24 ? 8 : 4
        for (let value = 0; value <= highest; value += step) {
          c.beginPath()
          c.moveTo(left, y(value))
          c.lineTo(right, y(value))
          c.stroke()
          c.fillText(String(value), left - 8, y(value))
        }
        c.textAlign = 'center'
        const every = [1, 2, 5, 10].find((n) => (n / span) * (right - left) >= 28) ?? 20
        for (let index = 0; index <= span; index += every) c.fillText(String(rounds[0].number + index), x(index), bottom + 16)
        c.font = resolveCanvasFont('ui', 12)
        c.fillText(L('传输轮次', 'Round'), (left + right) / 2, h - 12)

        const line = (value: (r: Round) => number, color: string, dash: number[]) => {
          c.strokeStyle = color
          c.lineWidth = 2
          c.setLineDash(dash)
          c.beginPath()
          rounds.forEach((r, index) => c.lineTo(x(index), y(value(r))))
          c.stroke()
          c.setLineDash([])
        }
        line((r) => r.ssthresh, pal.warning, [6, 4])
        line((r) => r.cwnd, pal.primary, [])
        rounds.forEach((r, index) => {
          c.fillStyle = r.loss ? pal.error : pal.primary
          c.beginPath()
          c.arc(x(index), y(r.cwnd), r.loss ? 5 : 3.5, 0, Math.PI * 2)
          c.fill()
        })
      })

      const results = el('div')
      const state = el('div')
      const dropOne = button(L('丢掉一个包', 'Drop a packet'), () => drop(tcp.packets.find((p) => p.kind === 'DATA' && !p.dropped)), 'filled')

      const draw = () => {
        // The bar goes on without an end, so the total only has to be ahead.
        ctx.timeline.update({ total: tcpPast.length + 2, current: tcpPast.length, label: L(`第 ${tcpPast.length + 1} 步`, `Step ${tcpPast.length + 1}`) })
        dropOne.disabled = !tcp.packets.some((p) => p.kind === 'DATA' && !p.dropped)
        state.replaceChildren(status(tcp.message, tcp.recovering || tcp.duplicates ? 'warn' : undefined))
        results.replaceChildren(
          facts([
            { name: L('拥塞窗口 cwnd', 'Window (cwnd)'), mark: 'is-exp', value: String(tcp.cwnd) },
            { name: L('慢开始门限 ssthresh', 'Threshold (ssthresh)'), mark: 'lab-net-threshold', value: String(tcp.ssthresh) },
            { name: L('重复的 ACK', 'Duplicate ACKs'), value: String(tcp.duplicates) },
            {
              name: L('阶段', 'Phase'),
              value:
                tcp.phase !== 'open'
                  ? L('建立连接', 'Connecting')
                  : tcp.recovering
                    ? L('重传', 'Sending again')
                    : tcp.cwnd < tcp.ssthresh
                      ? L('慢开始', 'Slow start')
                      : L('拥塞避免', 'Congestion avoidance'),
            },
          ]),
        )
        wire.draw()
        chart.draw()
      }
      const drop = (p: TcpPacket | undefined) => {
        if (!p || p.dropped) return
        tcp.message = p.kind === 'DATA' ? L(`${p.seq} 号数据包丢了`, `Packet number ${p.seq} is lost`) : L(`${p.kind} 丢了`, `The ${p.kind} is lost`)
        p.dropped = true
        draw()
      }
      wire.canvas.addEventListener('pointerdown', (e) => {
        const at = getCanvasPointerPos(wire.canvas, e)
        // The one that is painted last is on top.
        drop(boxes.findLast((box) => !box.p.dropped && Math.abs(at.x - box.x) <= box.w / 2 && Math.abs(at.y - box.y) <= box.h / 2)?.p)
      })

      const forward = () => {
        tcpPast.push(tcp)
        if (tcpPast.length > 2000) tcpPast.shift()
        tcp = stepTcp(tcp, tcpAlgo)
        draw()
      }
      const back = () => {
        tcp = tcpPast.pop() ?? tcp
        draw()
      }

      body.replaceChildren(
        form(
          field(
            L('算法', 'Algorithm'),
            choice(L('算法', 'Algorithm'), [['reno', 'Reno'], ['tahoe', 'Tahoe']], tcpAlgo, (algorithm) => {
              tcpAlgo = algorithm
            }),
          ),
          gap(),
          button(L('查看浏览器的网络请求', 'See the requests of the browser'), () => void mdrBridge.browser.openUrl('mdr://xray')),
          dropOne,
        ),
        split(
          panel(
            heading(L('路上的包', 'Packets on their way')),
            wire.node,
            state,
          ),
          panel(
            heading(L('拥塞窗口', 'Congestion window')),
            results,
            chart.node,
          ),
        ),
      )
      ctx.timeline.bind({
        total: tcpPast.length + 2,
        current: tcpPast.length,
        onSeek: () => {},
        onStep: back,
        liveTick: forward,
        onReset: () => {
          tcp = startTcp()
          tcpPast = []
          draw()
        },
      })
      draw()
    }

    // ── 2. Subnets ────────────────────────────────────────────────────────
    const renderCidr = () => {
      const address = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 18, spellcheck: 'false' })
      const main = panel()
      const parts = panel()

      const use = (text: string) => {
        const typed = parseIpv4(text)
        if (typed) {
          net = { ip: typed.ip, prefix: typed.prefix ?? net.prefix }
          renderCidr()
        } else {
          main.replaceChildren(wrongAddress())
          parts.replaceChildren()
        }
      }
      address.addEventListener('change', () => use(address.value))

      const sync = () => {
        const { ip, prefix } = net
        address.value = fmtIpv4(ip)
        const size = 2 ** (32 - prefix)
        const first = ip - (ip % size)
        const last = first + size - 1
        const mask = 2 ** 32 - size
        const none = prefix >= 31

        const grid = el('div', { class: 'lab-bitgrid', style: '--columns:32' })
        for (let i = 1; i <= 32; i++) {
          const weight = 2 ** (32 - i)
          const one = Math.floor(ip / weight) % 2 === 1
          const part = i <= prefix ? L('网络部分', 'network') : L('主机部分', 'host')
          const cell = el('button', { type: 'button', class: `lab-bitcell ${i <= prefix ? 'is-exp' : 'is-mant'}${one ? ' is-one' : ''}`, title: L(`第 ${i} 位，${part}`, `Bit ${i}, ${part}`) }, [
            one ? '1' : '0',
            el('small', { text: String(i) }),
          ])
          cell.addEventListener('click', () => {
            net.ip = one ? ip - weight : ip + weight
            sync()
            // The grid is drawn anew: the keyboard stays on its bit.
            main.querySelectorAll<HTMLElement>('.lab-bitcell')[i - 1]?.focus({ preventScroll: true })
          })
          grid.appendChild(cell)
        }
        main.replaceChildren(
          grid,
          facts([
            { name: L(`网络部分 · ${prefix} 位`, `Network · ${prefix} bits`), mark: 'is-exp', value: `${fmtIpv4(first)}/${prefix}` },
            {
              name: L(`主机部分 · ${32 - prefix} 位`, `Host · ${32 - prefix} bits`),
              mark: 'is-mant',
              value: L(`${hostsIn(prefix).toLocaleString('en')} 台主机`, `${hostsIn(prefix).toLocaleString('en')} ${prefix === 32 ? 'host' : 'hosts'}`),
            },
            { name: L('子网掩码', 'Subnet mask'), value: fmtIpv4(mask) },
            { name: L('第一个可用地址', 'First usable address'), value: fmtIpv4(none ? first : first + 1) },
            { name: L('最后一个可用地址', 'Last usable address'), value: fmtIpv4(none ? last : last - 1) },
            { name: L('广播地址', 'Broadcast address'), value: none ? L('没有', 'None') : fmtIpv4(last) },
          ]),
        )
        const inner = prefix + 2
        parts.replaceChildren(
          heading(L('再分成 4 个子网', 'Split into 4 subnets')),
          inner > 32
            ? note(L('主机部分不到 2 位，不能再分成 4 个。', 'There are less than 2 bits for hosts, which is too few for 4 subnets.'))
            : table(
                [L('子网', 'Subnet'), L('从', 'From'), L('到', 'To'), L('可用主机', 'Hosts')],
                [0, 1, 2, 3].map((i) => {
                  const from = first + (i * size) / 4
                  return [`${fmtIpv4(from)}/${inner}`, fmtIpv4(from), fmtIpv4(from + size / 4 - 1), hostsIn(inner).toLocaleString('en')]
                }),
              ),
        )
      }

      body.replaceChildren(
        form(
          field(L('IP 地址', 'IP address'), address),
          examples(
            ([
              [L('家里的网络', 'At home'), '192.168.1.10/24'],
              [L('很大的内网', 'A very large network'), '10.20.30.40/8'],
              [L('从中间一位分开', 'Split inside of a number'), '172.16.45.7/20'],
              [L('直连两台设备', 'A link of two devices'), '10.0.0.1/31'],
              [L('一台主机', 'A single host'), '10.0.0.1/32'],
            ] as const).map(([name, text]) => [`${name} ${text}`, () => use(text)] as const),
          ),
          gap(),
          slider(L('前缀长度', 'Prefix length'), { min: 0, max: 32 }, net.prefix, (prefix) => `/${prefix}`, (prefix) => {
            net.prefix = prefix
            sync()
          }),
        ),
        main,
        parts,
      )
      sync()
    }

    // ── 3. Route lookup ───────────────────────────────────────────────────
    const renderLpm = () => {
      const address = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 16, value: fmtIpv4(target), spellcheck: 'false' })
      const main = panel()
      let depth = 0
      const wanted = () => bitsOf(target)
      /** How many bits of the route are those of the address. */
      const same = (route: (typeof routes)[number]) => {
        const at = [...route.bits].findIndex((bit, i) => bit !== wanted()[i])
        return at < 0 ? route.length : at
      }
      const matches = (route: (typeof routes)[number]) => same(route) === route.length
      const bestNow = () => routes.filter((route) => matches(route) && route.length <= depth).sort((a, b) => b.length - a.length)[0]

      // The address is a way through a tree, and a route that differs leaves it.
      const tree = picture(L('目标地址逐位往下走，路由在哪一位匹配或分开', 'The way of the address, bit by bit, and where each route matches or leaves it'), 260, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const deepest = Math.max(...routes.map((route) => route.length))
        const left = 20
        const right = w - 20
        const x = (bits: number) => left + (bits / deepest) * (right - left)
        // Short prefixes are further from the way, so that no line crosses a name.
        const above = routes.filter(matches).sort((a, b) => a.length - b.length)
        const below = routes.filter((route) => !matches(route)).sort((a, b) => same(b) - same(a))
        const row = Math.min(40, (h - 70) / routes.length)
        const way = (h - row * routes.length - 40) / 2 + row * above.length + 10
        const best = bestNow()
        c.textBaseline = 'middle'

        const branch = (route: (typeof routes)[number], y: number, known: boolean) => {
          const color = !known ? pal.outline : matches(route) ? pal.primary : pal.error
          const at = x(same(route))
          c.strokeStyle = color
          c.lineWidth = route === best ? 3 : 1.5
          c.beginPath()
          c.moveTo(at, way)
          c.lineTo(at, y)
          c.stroke()
          c.font = resolveCanvasFont('mono', 13, 600)
          const width = c.measureText(route.cidr).width + 16
          const from = Math.max(4, Math.min(at - 8, w - width - 4))
          c.beginPath()
          c.roundRect(from, y - 13, width, 26, 8)
          c.fillStyle = route === best ? pal.primaryContainer : pal.surfaceContainer
          c.fill()
          c.fillStyle = route === best ? pal.onPrimaryContainer : known ? color : pal.onSurfaceVariant
          c.textAlign = 'left'
          c.fillText(route.cidr, from + 8, y)
        }
        above.forEach((route, i) => branch(route, way - 24 - row * (above.length - 1 - i), depth >= route.length))
        below.forEach((route, i) => branch(route, way + 44 + row * i, depth > same(route)))

        for (const [from, to, color] of [[0, deepest, pal.outlineVariant], [0, depth, pal.primary]] as const) {
          c.strokeStyle = color
          c.lineWidth = 3
          c.beginPath()
          c.moveTo(x(from), way)
          c.lineTo(x(to), way)
          c.stroke()
        }
        c.textAlign = 'center'
        const wide = x(1) - x(0) >= 10
        for (let i = 0; i <= deepest; i++) {
          c.fillStyle = i <= depth ? pal.primary : pal.outline
          c.beginPath()
          c.arc(x(i), way, i % 8 ? 3 : 4.5, 0, Math.PI * 2)
          c.fill()
          if (!i || !wide) continue
          c.font = resolveCanvasFont('mono', 12, 600)
          c.fillStyle = i <= depth ? pal.onSurface : pal.onSurfaceVariant
          c.fillText(wanted()[i - 1], (x(i - 1) + x(i)) / 2, way + 14)
        }
      })

      /** Bits in groups of eight. `state` is the look of each. */
      const bitText = (bits: string, state: (i: number) => string) => {
        const node = el('span', { class: 'lab-net-bits' })
        for (let i = 0; i < 32; i++) node.append(el('span', { class: state(i), text: bits[i] ?? '·' }), i % 8 === 7 && i < 31 ? ' ' : '')
        return node
      }

      const draw = (next: number) => {
        depth = next
        ctx.timeline.update({ current: depth, label: L(`比较了 ${depth} 位`, `${depth} bits compared`) })
        const best = bestNow()
        const result = (route: (typeof routes)[number]) => {
          if (depth > same(route) && !matches(route)) return status(L(`第 ${same(route) + 1} 位不同`, `Bit ${same(route) + 1} differs`), 'bad')
          if (route === best) return status(L('最长的匹配', 'Longest match'), 'good')
          return depth >= route.length ? status(L('匹配，但更短', 'Matches, but is shorter')) : L('还在比较', 'Still comparing')
        }
        main.replaceChildren(
          table(
            [L('前缀', 'Prefix'), L('二进制', 'Binary'), L('下一跳', 'Next hop'), L('接口', 'Interface'), L('结果', 'Result')],
            [
              [L('目标地址', 'Destination'), bitText(wanted(), (i) => (i < depth ? 'is-same' : '')), '', '', ''],
              ...routes.map((route) => [
                route.cidr,
                bitText(route.bits, (i) => (i >= route.length || i >= depth || i > same(route) ? 'is-later' : i === same(route) ? 'is-different' : 'is-same')),
                route.nextHop,
                route.device,
                result(route),
              ]),
            ],
            { active: best ? routes.indexOf(best) + 1 : -1 },
          ),
        )
        tree.draw()
      }

      const use = (ip: number) => {
        target = ip
        address.value = fmtIpv4(ip)
        const steps = Math.max(...routes.map((route) => route.length))
        ctx.timeline.bind({ total: steps + 1, current: steps, onSeek: draw })
        draw(steps)
      }
      address.addEventListener('change', () => {
        const typed = parseIpv4(address.value)
        if (typed) return use(typed.ip)
        ctx.timeline.clear()
        main.replaceChildren(wrongAddress())
      })

      body.replaceChildren(
        form(
          field(L('目标地址', 'Destination'), address),
          examples(['10.128.64.99', '10.200.1.5', '10.12.3.4', '192.168.1.88', '8.8.8.8'].map((text) => [text, () => use(parseIpv4(text)!.ip)] as const)),
        ),
        main,
        panel(tree.node),
      )
      use(target)
    }

    // ── 4. DNS lookup ─────────────────────────────────────────────────────
    const renderDns = () => {
      const name = el('input', { class: 'mdr-input lab-input-sm mdr-mono', size: 24, value: domain, spellcheck: 'false' })
      const results = el('div')
      let step = 0

      const servers = () => [
        [L('本机', 'Client'), ''],
        [L('本地 DNS', 'Resolver'), ''],
        [L('根服务器', 'Root'), '.'],
        [L('顶级域', 'TLD'), `.${domain.split('.').at(-1)}`],
        [L('权威服务器', 'Authority'), zoneOf(domain)],
      ]
      const hops = (): { from: number; to: number; label: string; reply?: boolean }[] => {
        const ask = L(`${domain} 在哪里？`, `Where is ${domain}?`)
        const answer = L(`在 ${SAMPLE_ADDRESS}`, `At ${SAMPLE_ADDRESS}`)
        const see = (zone: string) => L(`去问 ${zone} 的服务器`, `Ask the servers of ${zone}`)
        if (dnsMode === 'recursive') {
          return [
            ...[0, 1, 2, 3].map((from) => ({ from, to: from + 1, label: ask })),
            ...[4, 3, 2, 1].map((from) => ({ from, to: from - 1, label: answer, reply: true })),
          ]
        }
        return [
          { from: 0, to: 1, label: ask },
          { from: 1, to: 2, label: ask },
          { from: 2, to: 1, label: see(servers()[3][1]), reply: true },
          { from: 1, to: 3, label: ask },
          { from: 3, to: 1, label: see(zoneOf(domain)), reply: true },
          { from: 1, to: 4, label: ask },
          { from: 4, to: 1, label: answer, reply: true },
          { from: 1, to: 0, label: answer, reply: true },
        ]
      }

      const chart = picture(L('谁问了谁，得到什么回答', 'Who asks whom, and what the answer is'), 380, (c, w, h) => {
        const pal = getThemePalette()
        c.clearRect(0, 0, w, h)
        const all = hops()
        const column = w / 5
        const small = column < 90
        const x = (server: number) => column * (server + 0.5)
        const top = 64
        const row = Math.min(72, (h - top - 12) / all.length)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        const fit = (text: string, width: number) => {
          if (c.measureText(text).width <= width) return text
          let end = text.length
          while (end > 1 && c.measureText(text.slice(0, end) + '…').width > width) end--
          return text.slice(0, end) + '…'
        }

        servers().forEach(([title, zone], i) => {
          c.fillStyle = pal.onSurface
          c.font = resolveCanvasFont('ui', small ? 12 : 14, 600)
          c.fillText(fit(small ? title.replace('服务器', '') : title, column - 2), x(i), 22)
          c.fillStyle = pal.onSurfaceVariant
          c.font = resolveCanvasFont('mono', small ? 12 : 13)
          c.fillText(fit(zone, column - 4), x(i), 42)
          c.strokeStyle = pal.outlineVariant
          c.lineWidth = 2
          c.beginPath()
          c.moveTo(x(i), 56)
          c.lineTo(x(i), top + row * all.length)
          c.stroke()
        })

        all.slice(0, step + 1).forEach((hop, i) => {
          const y = top + row * (i + 1) - 10
          const [from, to] = [x(hop.from), x(hop.to)]
          const side = Math.sign(to - from)
          const color = hop.reply ? pal.success : pal.primary
          c.strokeStyle = color
          c.fillStyle = color
          c.lineWidth = i === step ? 3 : 1.75
          c.beginPath()
          c.moveTo(from, y)
          c.lineTo(to - side * 8, y)
          c.stroke()
          c.beginPath()
          c.moveTo(to - side, y)
          c.lineTo(to - side * 11, y - 5)
          c.lineTo(to - side * 11, y + 5)
          c.fill()
          c.font = resolveCanvasFont('ui', small ? 12 : 13, i === step ? 600 : 400)
          const label = fit(`${i + 1}. ${hop.label}`, w - 16)
          const half = c.measureText(label).width / 2
          const middle = Math.max(half + 6, Math.min(w - half - 6, (from + to) / 2))
          // Longer than its arrow: the lines of the servers do not go through the text.
          c.clearRect(middle - half - 4, y - 23, 2 * half + 8, 16)
          c.fillStyle = pal.onSurface
          c.fillText(label, middle, y - 14)
        })
      })

      const draw = (next: number) => {
        step = next
        const all = hops()
        const hop = all[step]
        const names = servers().map(([title]) => title)
        ctx.timeline.update({ current: step, label: `${names[hop.from]} → ${names[hop.to]}` })
        const asked = (servers: (from: number) => boolean) => String(all.slice(0, step + 1).filter((h) => !h.reply && servers(h.from)).length)
        results.replaceChildren(
          facts([
            { name: L('本地 DNS 问了几次', 'Asked by the resolver'), value: asked((from) => from === 1) },
            { name: L('其他服务器问了几次', 'Asked by the other servers'), value: asked((from) => from > 1) },
            { name: L('本机得到的地址', 'Address for the client'), value: step === all.length - 1 ? SAMPLE_ADDRESS : '–' },
          ]),
        )
        chart.draw()
      }
      const start = () => {
        ctx.timeline.bind({ total: hops().length, current: hops().length - 1, onSeek: draw })
        draw(hops().length - 1)
      }
      const main = panel(results, chart.node)
      const use = (text: string) => {
        if (!isDomain(text)) {
          ctx.timeline.clear()
          main.replaceChildren(status(L('请输入域名，比如 www.example.com', 'Enter a domain, such as www.example.com'), 'bad'))
          return
        }
        domain = text.trim()
        name.value = domain
        main.replaceChildren(results, chart.node)
        start()
      }
      name.addEventListener('change', () => use(name.value))

      body.replaceChildren(
        form(
          field(L('域名', 'Domain'), name),
          examples([START_DOMAIN, 'www.example.com', 'www.sjtu.edu.cn'].map((text) => [text, () => use(text)] as const)),
          gap(),
          choice(L('查询方式', 'Kind of lookup'), [['iterative', L('迭代查询', 'Iterative')], ['recursive', L('递归查询', 'Recursive')]], dnsMode, (mode) => {
            dnsMode = mode
            use(name.value)
          }),
        ),
        main,
      )
      start()
    }

    ctx.showTabs<NetSub>(
      [
        { id: 'tcp', title: L('TCP 拥塞控制', 'TCP congestion'), hint: L('播放一次连接，点一个数据包把它丢掉，看拥塞窗口怎样变化。', 'Play a connection, click a packet to drop it, and see what the congestion window does.') },
        { id: 'cidr', title: L('子网划分', 'Subnets'), hint: L('拖动前缀长度，看网络地址、广播地址和可用主机怎样变化。', 'Drag the prefix length, and see the network, the broadcast address and the hosts change.') },
        { id: 'lpm', title: L('路由匹配', 'Route lookup'), hint: L('一个地址可能匹配多条路由，前缀最长的那条胜出。', 'Several routes can match an address. The one with the longest prefix wins.') },
        { id: 'dns', title: L('DNS 解析', 'DNS lookup'), hint: L('跟着一次查询，从根服务器一路问到权威服务器。', 'Follow a lookup from the root servers to the authoritative one.') },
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
        tcpAlgo = 'reno'
        tcp = startTcp()
        tcpPast = []
        net = { ...START_NET }
        target = START_TARGET
        domain = START_DOMAIN
        dnsMode = 'iterative'
        render()
      },
    }
  },
}
