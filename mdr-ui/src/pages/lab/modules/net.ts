/**
 * Module 4: Computer Networks
 * - TCP Handshake + Sliding Window + Congestion Control (click in-flight packet to DROP IT -> live cwnd/ssthresh sawtooth!)
 * - CIDR Subnetting Bit-Mask Visualizer
 * - Longest-Prefix-Match Routing Table Binary Trie
 * - Iterative vs Recursive DNS Step Animation
 * - Direct launcher to mdr://xray
 */

import { mdrBridge } from '@shared/index'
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

type NetSub = 'tcp' | 'cidr' | 'lpm' | 'dns'

// ── IPv4 Helpers ────────────────────────────────────────────────────────────

function parseIpv4(str: string): number {
  const parts = str.trim().split('.').map((x) => Number(x))
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return (192 << 24) | (168 << 16) | (1 << 8) | 42
  }
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0)
}

function fmtIpv4(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`
}

// ── TCP Congestion Control & In-Flight Packet Engine ────────────────────────

interface TcpPacket {
  id: number
  kind: 'SYN' | 'SYN-ACK' | 'ACK' | 'DATA'
  seq: number
  dir: 'c2s' | 's2c'
  progress: number // 0..1
  lane: number
  dropped: boolean
  retransmit?: boolean
  x?: number
  y?: number
}

interface CwndPoint {
  rtt: number
  cwnd: number
  ssthresh: number
  event?: string
}

// ── Module Mount ────────────────────────────────────────────────────────────

export const netModule: LabModuleDefinition = {
  id: 'net',
  titleEn: 'Networking',
  titleZh: '计算机网络',
  aliases: ['net', 'tcp', 'cwnd', 'cidr', 'subnet', 'lpm', 'routing', 'dns'],
  iconSvg:
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  mount(ctx: LabContext): LabModuleInstance {
    let activeSub: NetSub = 'tcp'
    if (ctx.initialSub === 'cidr' || ctx.initialSub === 'lpm' || ctx.initialSub === 'dns' || ctx.initialSub === 'tcp') {
      activeSub = ctx.initialSub
    }

    // TCP state
    let tcpAlgo: 'reno' | 'tahoe' = 'reno'
    let tcpPhase: 'syn' | 'synack' | 'est' = 'syn'
    let tcpTick = 0
    let tcpRtt = 0
    let cwnd = 1
    let ssthresh = 16
    let nextSeq = 1
    let baseAck = 1
    let dupAcks = 0
    let pktIdSeq = 1
    let packets: TcpPacket[] = []
    let cwndHistory: CwndPoint[] = [{ rtt: 0, cwnd: 1, ssthresh: 16, event: 'INIT' }]
    let tcpStatus = 'Click Play or Step: SYN → SYN-ACK → ACK. Click any packet to DROP it!'
    let droppedSeqs = new Set<number>()
    let subTick = 0

    // CIDR state
    let cidrIp = ctx.initialInput && /^\d+\.\d+\.\d+\.\d+/.test(ctx.initialInput)
      ? ctx.initialInput.split('/')[0]
      : '192.168.10.42'
    let cidrPrefix = ctx.initialInput?.includes('/') ? Math.max(0, Math.min(32, Number(ctx.initialInput.split('/')[1]) || 24)) : 24

    // LPM state
    let lpmTarget = '10.128.64.99'
    const lpmRoutes: { cidr: string; nextHop: string; iface: string }[] = [
      { cidr: '0.0.0.0/0', nextHop: '172.16.0.1', iface: 'eth0 (default)' },
      { cidr: '10.0.0.0/8', nextHop: '10.0.0.1', iface: 'eth1' },
      { cidr: '10.128.0.0/9', nextHop: '10.128.0.1', iface: 'eth2' },
      { cidr: '10.128.64.0/18', nextHop: '10.128.64.1', iface: 'eth3 (campus)' },
      { cidr: '192.168.1.0/24', nextHop: '192.168.1.1', iface: 'wlan0' },
    ]

    // DNS state
    let dnsDomain = 'papers.cs.mit.edu'
    let dnsMode: 'iterative' | 'recursive' = 'iterative'

    const bodyEl = el('div', { style: 'display:flex;flex-direction:column;gap:12px;' })
    let subCleanups: (() => void)[] = []
    const clearSubCleanups = () => {
      for (const fn of subCleanups) fn()
      subCleanups = []
    }

    const render = () => {
      clearSubCleanups()
      ctx.timeline.clear()
      bodyEl.innerHTML = ''
      if (activeSub === 'tcp') renderTcp()
      else if (activeSub === 'cidr') renderCidr()
      else if (activeSub === 'lpm') renderLpm()
      else renderDns()
    }

    // ── 1. TCP Handshake + Sliding Window + Click-to-Drop cwnd ────────────
    const resetTcp = () => {
      tcpPhase = 'syn'
      tcpTick = 0
      tcpRtt = 0
      cwnd = 1
      ssthresh = 16
      nextSeq = 1
      baseAck = 1
      dupAcks = 0
      subTick = 0
      droppedSeqs.clear()
      packets = [{ id: pktIdSeq++, kind: 'SYN', seq: 0, dir: 'c2s', progress: 0.15, lane: 0, dropped: false }]
      cwndHistory = [{ rtt: 0, cwnd: 1, ssthresh: 16, event: 'SYN' }]
      tcpStatus = '3-Way Handshake: SYN sent'
    }
    resetTcp()

    const stepTcp = () => {
      tcpTick++
      subTick++

      // Advance existing packets
      const arrived: TcpPacket[] = []
      const stillInFlight: TcpPacket[] = []
      for (const p of packets) {
        if (p.dropped) continue
        p.progress += 0.25
        if (p.progress >= 1) arrived.push(p)
        else stillInFlight.push(p)
      }
      packets = stillInFlight

      // Process arrivals
      let ackBatch = 0
      let fastRetransmitTriggered = false

      for (const p of arrived) {
        if (p.kind === 'SYN') {
          tcpPhase = 'synack'
          packets.push({ id: pktIdSeq++, kind: 'SYN-ACK', seq: 0, dir: 's2c', progress: 0.1, lane: 0, dropped: false })
          tcpStatus = 'Server received SYN → replying SYN-ACK'
        } else if (p.kind === 'SYN-ACK') {
          tcpPhase = 'est'
          packets.push({ id: pktIdSeq++, kind: 'ACK', seq: 0, dir: 'c2s', progress: 0.1, lane: 0, dropped: false })
          tcpStatus = 'Handshake ESTABLISHED · Slow Start (cwnd=1)'
        } else if (p.kind === 'DATA') {
          // Server receives data; if seq matches expected baseAck, advance, else send dup ACK
          if (p.seq === baseAck) {
            baseAck++
            while (droppedSeqs.size === 0 && baseAck < nextSeq && false) break
          }
          packets.push({
            id: pktIdSeq++,
            kind: 'ACK',
            seq: droppedSeqs.size > 0 ? Math.min(...droppedSeqs) : p.seq + 1,
            dir: 's2c',
            progress: 0.1,
            lane: p.lane,
            dropped: false,
          })
        } else if (p.kind === 'ACK' && p.dir === 's2c') {
          if (droppedSeqs.size > 0 && p.seq === Math.min(...droppedSeqs)) {
            dupAcks++
            tcpStatus = `Dup ACK #${dupAcks} for seq=${p.seq}`
            if (dupAcks >= 3 && !fastRetransmitTriggered) {
              fastRetransmitTriggered = true
              const lostSeq = Math.min(...droppedSeqs)
              droppedSeqs.delete(lostSeq)
              ssthresh = Math.max(2, Math.floor(cwnd / 2))
              cwnd = tcpAlgo === 'reno' ? ssthresh : 1
              dupAcks = 0
              tcpRtt++
              cwndHistory.push({ rtt: tcpRtt, cwnd, ssthresh, event: tcpAlgo === 'reno' ? '3-DupACK FastRetransmit' : 'Tahoe Reset' })
              packets.push({
                id: pktIdSeq++,
                kind: 'DATA',
                seq: lostSeq,
                dir: 'c2s',
                progress: 0.1,
                lane: 0,
                dropped: false,
                retransmit: true,
              })
              tcpStatus = `${tcpAlgo === 'reno' ? 'Fast Recovery' : 'Tahoe Reset'}! Retransmit #${lostSeq}, ssthresh=${ssthresh}, cwnd=${cwnd}`
            }
          } else {
            ackBatch++
          }
        }
      }

      // Timeout recovery if a dropped packet had no trailing packets to generate 3 dup ACKs
      if (tcpPhase === 'est' && packets.length === 0 && droppedSeqs.size > 0) {
        const lostSeq = Math.min(...droppedSeqs)
        droppedSeqs.delete(lostSeq)
        ssthresh = Math.max(2, Math.floor(cwnd / 2))
        cwnd = 1
        dupAcks = 0
        tcpRtt++
        cwndHistory.push({ rtt: tcpRtt, cwnd, ssthresh, event: 'RTO Timeout' })
        packets.push({
          id: pktIdSeq++,
          kind: 'DATA',
          seq: lostSeq,
          dir: 'c2s',
          progress: 0.1,
          lane: 0,
          dropped: false,
          retransmit: true,
        })
        tcpStatus = `RTO Timeout on #${lostSeq} → ssthresh=${ssthresh}, cwnd=1`
        return
      }

      // Update cwnd after ACK arrivals
      if (ackBatch > 0 && !fastRetransmitTriggered) {
        tcpRtt++
        if (cwnd < ssthresh) {
          cwnd = Math.min(32, Math.min(ssthresh, cwnd * 2))
          tcpStatus = `Slow Start: cwnd → ${cwnd} (ssthresh=${ssthresh})`
        } else {
          cwnd = Math.min(32, cwnd + 1)
          tcpStatus = `Congestion Avoidance: cwnd → ${cwnd} (+1 MSS/RTT)`
        }
        cwndHistory.push({ rtt: tcpRtt, cwnd, ssthresh })
      }

      // Launch new flight of DATA packets up to visual cap matching cwnd
      if (tcpPhase === 'est' && packets.filter((p) => p.dir === 'c2s' && p.kind === 'DATA').length === 0 && packets.filter((p) => p.dir === 's2c').length === 0) {
        const burst = Math.min(6, Math.max(1, Math.round(cwnd)))
        for (let i = 0; i < burst; i++) {
          packets.push({
            id: pktIdSeq++,
            kind: 'DATA',
            seq: nextSeq++,
            dir: 'c2s',
            progress: 0.08 + i * 0.04,
            lane: i,
            dropped: false,
          })
        }
      }

      if (cwndHistory.length > 40) cwndHistory = cwndHistory.slice(-40)
    }

    const renderTcp = () => {
      clearSubCleanups()
      bodyEl.innerHTML = ''

      const whatIf = el('div', { class: 'lab-toolbar' })
      const algoBtn = el('button', {
        class: 'mdr-chip selected',
        text: tcpAlgo === 'reno' ? 'TCP Reno' : 'TCP Tahoe',
      })
      algoBtn.addEventListener('click', () => {
        tcpAlgo = tcpAlgo === 'reno' ? 'tahoe' : 'reno'
        algoBtn.textContent = tcpAlgo === 'reno' ? 'TCP Reno' : 'TCP Tahoe'
      })
      const dropBtn = el('button', { class: 'mdr-btn mdr-btn-outlined mdr-btn-sm', text: 'Drop Packet' })
      dropBtn.addEventListener('click', () => {
        const target = packets.find((p) => !p.dropped && p.kind === 'DATA')
        if (target) {
          target.dropped = true
          droppedSeqs.add(target.seq)
          tcpStatus = `DROPPED DATA #${target.seq}! Watch Dup ACKs / RTO →`
          drawTcp()
        }
      })
      const xrayBtn = el('button', { class: 'mdr-btn mdr-btn-tonal mdr-btn-sm', text: 'X-Ray' })
      xrayBtn.addEventListener('click', () => void mdrBridge.browser.openUrl('mdr://xray'))
      whatIf.append(algoBtn, dropBtn, xrayBtn)
      ctx.timeline.setWhatIf(whatIf)

      const grid = el('div', { class: 'lab-grid-2' })

      const laneBox = el('div', { class: 'lab-box' })
      laneBox.appendChild(
        el('div', { class: 'lab-box-head' }, [
          el('span', { class: 'lab-box-title', text: 'In-Flight Packets (Click Any Packet to Drop)' }),
          el('span', { class: 'lab-tag pri', id: 'tcp-state-pill', text: 'Slow Start' }),
        ]),
      )
      const laneWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:290px;cursor:pointer;' })
      const laneCv = el('canvas', { class: 'lab-canvas' })
      laneWrap.appendChild(laneCv)
      laneBox.appendChild(laneWrap)

      const chartBox = el('div', { class: 'lab-box' })
      const kvRow = el('div', { class: 'lab-kv-grid' })
      const chartWrap = el('div', { class: 'lab-canvas-wrap', style: 'height:230px;' })
      const chartCv = el('canvas', { class: 'lab-canvas' })
      chartWrap.appendChild(chartCv)
      chartBox.append(
        el('div', { class: 'lab-box-head' }, [el('span', { class: 'lab-box-title', text: 'cwnd / ssthresh Sawtooth' })]),
        kvRow,
        chartWrap,
      )

      grid.append(laneBox, chartBox)
      bodyEl.appendChild(grid)

      // Click to drop any in-flight packet!
      laneCv.addEventListener('pointerdown', (e) => {
        const rect = laneCv.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        for (const p of packets) {
          if (p.dropped || p.x === undefined || p.y === undefined) continue
          if (Math.abs(mx - p.x) <= 36 && Math.abs(my - p.y) <= 15) {
            p.dropped = true
            if (p.kind === 'DATA') droppedSeqs.add(p.seq)
            tcpStatus = `DROPPED ${p.kind} #${p.seq} (user click!)`
            drawTcp()
            break
          }
        }
      })

      const drawTcp = () => {
        ctx.timeline.update({ total: Math.max(1, tcpTick + 1), current: tcpTick, label: tcpStatus })
        const pill = laneBox.querySelector('#tcp-state-pill')
        if (pill) {
          pill.textContent = tcpPhase !== 'est' ? 'Handshake' : cwnd < ssthresh ? 'Slow Start' : 'Cong. Avoid'
        }

        kvRow.innerHTML = `
          <div class="lab-kv"><span class="lab-kv-label">cwnd</span><span class="lab-kv-val">${cwnd} MSS</span></div>
          <div class="lab-kv"><span class="lab-kv-label">ssthresh</span><span class="lab-kv-val">${ssthresh} MSS</span></div>
          <div class="lab-kv"><span class="lab-kv-label">Dup ACKs</span><span class="lab-kv-val">${dupAcks}</span></div>
          <div class="lab-kv"><span class="lab-kv-label">RTT #</span><span class="lab-kv-val">${tcpRtt}</span></div>
        `

        // Draw Packet Lanes
        const w1 = laneWrap.clientWidth || 460
        const h1 = 290
        const c1 = setupCanvas(laneCv, w1, h1)
        const pal = getThemePalette()
        c1.fillStyle = pal.surface
        c1.fillRect(0, 0, w1, h1)

        const xLeft = 48
        const xRight = w1 - 48
        // Endpoints
        c1.fillStyle = pal.primaryContainer
        c1.strokeStyle = pal.primary
        c1.lineWidth = 1.6
        c1.beginPath()
        c1.roundRect(10, 14, 76, 28, 8)
        c1.roundRect(w1 - 86, 14, 76, 28, 8)
        c1.fill()
        c1.stroke()
        c1.fillStyle = pal.onPrimaryContainer
        c1.font = resolveCanvasFont('ui', 11.5, 700)
        c1.textAlign = 'center'
        c1.textBaseline = 'middle'
        c1.fillText('Client', 48, 28)
        c1.fillText('Server', w1 - 48, 28)

        c1.strokeStyle = pal.outlineVariant
        c1.setLineDash([4, 4])
        c1.beginPath()
        c1.moveTo(xLeft, 46)
        c1.lineTo(xLeft, h1 - 14)
        c1.moveTo(xRight, 46)
        c1.lineTo(xRight, h1 - 14)
        c1.stroke()
        c1.setLineDash([])

        // Packets
        for (const p of packets) {
          const px = p.dir === 'c2s' ? xLeft + (xRight - xLeft) * p.progress : xRight - (xRight - xLeft) * p.progress
          const py = 68 + (p.lane % 6) * 35
          p.x = px
          p.y = py

          c1.fillStyle = p.dropped
            ? pal.errorContainer
            : p.retransmit
              ? pal.warningContainer
              : p.dir === 'c2s'
                ? pal.primaryContainer
                : pal.successContainer
          c1.strokeStyle = p.dropped
            ? pal.error
            : p.retransmit
              ? pal.warning
              : p.dir === 'c2s'
                ? pal.primary
                : pal.success
          c1.lineWidth = 1.8
          c1.beginPath()
          c1.roundRect(px - 36, py - 13, 72, 26, 13)
          c1.fill()
          c1.stroke()

          c1.fillStyle = p.dropped ? pal.error : pal.onSurface
          c1.font = resolveCanvasFont('mono', 10.5, 600)
          c1.textAlign = 'center'
          c1.textBaseline = 'middle'
          const lbl = p.dropped
            ? `✕ DROP`
            : p.kind === 'DATA'
              ? `${p.retransmit ? '↻' : ''}#${p.seq}`
              : p.kind === 'ACK'
                ? `ACK ${p.seq}`
                : p.kind
          c1.fillText(lbl, px, py)
        }

        // Draw cwnd Sawtooth Chart
        const w2 = chartWrap.clientWidth || 460
        const h2 = 230
        const c2 = setupCanvas(chartCv, w2, h2)
        c2.fillStyle = pal.surface
        c2.fillRect(0, 0, w2, h2)

        const pad = { l: 38, r: 16, t: 16, b: 26 }
        const pw = w2 - pad.l - pad.r
        const ph = h2 - pad.t - pad.b
        const maxY = Math.max(20, ...cwndHistory.map((p) => Math.max(p.cwnd, p.ssthresh)))
        const nPts = Math.max(8, cwndHistory.length - 1)
        const mx = (i: number) => pad.l + (i / nPts) * pw
        const my = (v: number) => pad.t + ph - (v / maxY) * ph

        // Grid
        c2.strokeStyle = pal.outlineVariant
        c2.lineWidth = 0.8
        for (let g = 0; g <= 4; g++) {
          const y = pad.t + (ph * g) / 4
          c2.beginPath()
          c2.moveTo(pad.l, y)
          c2.lineTo(w2 - pad.r, y)
          c2.stroke()
          c2.fillStyle = pal.onSurfaceVariant
          c2.font = resolveCanvasFont('mono', 10)
          c2.textAlign = 'right'
          c2.fillText(String(Math.round(((4 - g) / 4) * maxY)), pad.l - 5, y + 3)
        }

        // ssthresh dashed curve
        c2.strokeStyle = pal.warning
        c2.lineWidth = 1.6
        c2.setLineDash([5, 4])
        c2.beginPath()
        cwndHistory.forEach((pt, idx) => {
          const x = mx(idx)
          const y = my(pt.ssthresh)
          if (idx === 0) c2.moveTo(x, y)
          else c2.lineTo(x, y)
        })
        c2.stroke()
        c2.setLineDash([])

        // cwnd solid curve
        c2.strokeStyle = pal.primary
        c2.lineWidth = 2.4
        c2.beginPath()
        cwndHistory.forEach((pt, idx) => {
          const x = mx(idx)
          const y = my(pt.cwnd)
          if (idx === 0) c2.moveTo(x, y)
          else c2.lineTo(x, y)
        })
        c2.stroke()

        cwndHistory.forEach((pt, idx) => {
          c2.beginPath()
          c2.arc(mx(idx), my(pt.cwnd), pt.event ? 4.5 : 3, 0, Math.PI * 2)
          c2.fillStyle = pt.event && pt.event !== 'SYN' && pt.event !== 'INIT' ? pal.error : pal.primary
          c2.fill()
        })
      }

      ctx.timeline.bind({
        total: 100,
        current: tcpTick,
        label: tcpStatus,
        onSeek: () => {
          stepTcp()
          drawTcp()
        },
        liveTick: () => {
          stepTcp()
          drawTcp()
        },
        onReset: () => {
          resetTcp()
          drawTcp()
        },
      })
      subCleanups.push(
        observeHiDpiCanvas(laneWrap, drawTcp),
        observeHiDpiCanvas(chartWrap, drawTcp),
      )
      requestAnimationFrame(drawTcp)
    }

    // ── 2. CIDR Subnetting Bit-Mask Visualizer ────────────────────────────
    const renderCidr = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const ipIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: cidrIp, style: 'width:150px;' })
      const pSlider = el('input', { type: 'range', min: 0, max: 32, value: String(cidrPrefix), style: 'width:130px;' }) as HTMLInputElement
      const pLbl = el('span', { class: 'lab-tag pri mdr-mono', text: `/${cidrPrefix}` })
      const outEl = el('div', { style: 'display:flex;flex-direction:column;gap:10px;' })

      const update = () => {
        cidrIp = ipIn.value.trim()
        cidrPrefix = Number(pSlider.value)
        pLbl.textContent = `/${cidrPrefix}`
        const ip = parseIpv4(cidrIp)
        const mask = cidrPrefix === 0 ? 0 : (0xffffffff << (32 - cidrPrefix)) >>> 0
        const wild = (~mask) >>> 0
        const net = (ip & mask) >>> 0
        const bcast = (net | wild) >>> 0
        const hostCount = cidrPrefix >= 31 ? (cidrPrefix === 32 ? 1 : 2) : Math.pow(2, 32 - cidrPrefix) - 2
        const first = cidrPrefix >= 31 ? net : (net + 1) >>> 0
        const last = cidrPrefix >= 31 ? bcast : (bcast - 1) >>> 0

        outEl.innerHTML = ''
        // 32-bit interactive grid
        const bitsRow = el('div', { class: 'lab-bits-row' })
        for (let b = 31; b >= 0; b--) {
          const bit = (ip >>> b) & 1
          const isNet = 31 - b < cidrPrefix
          const btn = el('button', {
            class: `lab-bit ${isNet ? 'lab-bit-exp' : 'lab-bit-mant'}${bit === 0 ? ' lab-bit-zero' : ''}`,
          })
          btn.innerHTML = `<span>${bit}</span><span class="lab-bit-idx">${31 - b}</span>`
          btn.addEventListener('click', () => {
            const flipped = (ip ^ (1 << b)) >>> 0
            ipIn.value = fmtIpv4(flipped)
            update()
          })
          bitsRow.appendChild(btn)
          if (b > 0 && b % 8 === 0) bitsRow.appendChild(el('span', { class: 'mdr-muted', text: '.' }))
        }

        const kv = el('div', { class: 'lab-kv-grid' }, [
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Network' }), el('span', { class: 'lab-kv-val', text: `${fmtIpv4(net)}/${cidrPrefix}` })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Subnet Mask' }), el('span', { class: 'lab-kv-val', text: fmtIpv4(mask) })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Broadcast' }), el('span', { class: 'lab-kv-val', text: fmtIpv4(bcast) })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Usable Range' }), el('span', { class: 'lab-kv-val', text: `${fmtIpv4(first)} – ${fmtIpv4(last)}` })]),
          el('div', { class: 'lab-kv' }, [el('span', { class: 'lab-kv-label', text: 'Usable Hosts' }), el('span', { class: 'lab-kv-val', text: hostCount.toLocaleString() })]),
        ])

        // Subnet split table (/p+2 -> 4 subnets)
        const subTbl = el('table', { class: 'lab-table' })
        const subP = Math.min(32, cidrPrefix + 2)
        const stride = Math.pow(2, 32 - subP)
        let rows = ''
        for (let s = 0; s < 4 && cidrPrefix <= 30; s++) {
          const sn = (net + s * stride) >>> 0
          const sb = (sn + stride - 1) >>> 0
          rows += `<tr><td>Subnet #${s + 1}</td><td>${fmtIpv4(sn)}/${subP}</td><td>${fmtIpv4(sn)} – ${fmtIpv4(sb)}</td></tr>`
        }
        subTbl.innerHTML = `<thead><tr><th>Split (/${subP})</th><th>CIDR</th><th>Address Span</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="mdr-muted">Prefix ≥ /31</td></tr>'}</tbody>`
        outEl.append(bitsRow, kv, el('div', { class: 'lab-table-wrap' }, [subTbl]))
      }

      ipIn.addEventListener('change', update)
      pSlider.addEventListener('input', update)
      bar.append(el('span', { class: 'lab-field-label', text: 'IPv4:' }), ipIn, pSlider, pLbl)
      box.append(bar, outEl)
      bodyEl.appendChild(box)
      update()
    }

    // ── 3. Longest-Prefix-Match Routing Trie ──────────────────────────────
    const renderLpm = () => {
      ctx.timeline.setWhatIf(null)
      bodyEl.innerHTML = ''
      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const dstIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: lpmTarget, style: 'width:150px;' })
      const lookupBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Lookup LPM' })
      lookupBtn.addEventListener('click', () => {
        lpmTarget = dstIn.value.trim()
        renderLpm()
      })
      bar.append(el('span', { class: 'lab-field-label', text: 'Dest IP:' }), dstIn, lookupBtn)
      for (const sample of ['10.128.64.99', '10.200.1.5', '10.12.3.4', '192.168.1.88', '8.8.8.8']) {
        const c = el('button', { class: 'mdr-chip', style: 'height:26px;font-size:11.5px;', text: sample })
        c.addEventListener('click', () => {
          lpmTarget = sample
          renderLpm()
        })
        bar.appendChild(c)
      }

      const dstIp = parseIpv4(lpmTarget)
      const dstBits = dstIp.toString(2).padStart(32, '0')
      const parsed = lpmRoutes.map((r) => {
        const [ipS, pS] = r.cidr.split('/')
        const plen = Number(pS)
        const bits = parseIpv4(ipS).toString(2).padStart(32, '0').slice(0, plen)
        const matches = dstBits.startsWith(bits)
        return { ...r, plen, bits, matches }
      })

      // Step through bit depths 0..24
      const maxDepth = Math.max(...parsed.map((r) => r.plen))
      const steps: { depth: number; best: (typeof parsed)[number] | null; note: string }[] = []
      let best: (typeof parsed)[number] | null = null
      for (let d = 0; d <= maxDepth; d++) {
        for (const r of parsed) {
          if (r.plen === d && r.matches) best = r
        }
        steps.push({
          depth: d,
          best,
          note: `Bit ${d} (${dstBits.slice(0, d) || '∅'}) → Best: ${best ? `${best.cidr} via ${best.iface}` : 'none'}`,
        })
      }

      const tblWrap = el('div', { class: 'lab-table-wrap' })
      const bitBar = el('div', { class: 'lab-kv' })
      box.append(bar, bitBar, tblWrap)
      bodyEl.appendChild(box)

      const draw = (idx: number) => {
        const st = steps[Math.max(0, Math.min(idx, steps.length - 1))]
        ctx.timeline.update({ total: steps.length, current: idx, label: st.note })
        bitBar.innerHTML = `<span class="lab-kv-label">Scanned Prefix (${st.depth} bits)</span><span class="lab-kv-val"><span style="color:var(--md-sys-color-primary);">${dstBits.slice(0, st.depth)}</span><span class="mdr-muted">${dstBits.slice(st.depth)}</span></span>`

        const tbl = el('table', { class: 'lab-table' })
        tbl.innerHTML = `<thead><tr><th>Prefix</th><th>Binary Prefix</th><th>Next Hop</th><th>Interface</th><th>Status</th></tr></thead><tbody>${parsed
          .map((r) => {
            const isBest = st.best?.cidr === r.cidr
            const scanned = r.plen <= st.depth
            const status = isBest ? '★ BEST MATCH' : scanned && r.matches ? 'Matched' : scanned ? 'Mismatch' : 'Pending'
            return `<tr class="${isBest ? 'active-row' : ''}"><td>${r.cidr}</td><td>${r.bits || '*'}</td><td>${r.nextHop}</td><td>${r.iface}</td><td>${status}</td></tr>`
          })
          .join('')}</tbody>`
        tblWrap.innerHTML = ''
        tblWrap.appendChild(tbl)
      }

      ctx.timeline.bind({ total: steps.length, current: steps.length - 1, onSeek: draw })
      draw(steps.length - 1)
    }

    // ── 4. Iterative vs Recursive DNS Animation ───────────────────────────
    const renderDns = () => {
      clearSubCleanups()
      bodyEl.innerHTML = ''
      const whatIf = el('div', { class: 'lab-toolbar' })
      const mBtn = el('button', {
        class: 'mdr-chip selected',
        text: dnsMode === 'iterative' ? 'Mode: Iterative' : 'Mode: Recursive',
      })
      mBtn.addEventListener('click', () => {
        dnsMode = dnsMode === 'iterative' ? 'recursive' : 'iterative'
        renderDns()
      })
      whatIf.appendChild(mBtn)
      ctx.timeline.setWhatIf(whatIf)

      const box = el('div', { class: 'lab-box' })
      const bar = el('div', { class: 'lab-toolbar' })
      const domIn = el('input', { class: 'mdr-input lab-input-sm mdr-mono', value: dnsDomain, style: 'width:220px;' })
      const goBtn = el('button', { class: 'mdr-btn mdr-btn-filled mdr-btn-sm', text: 'Resolve' })
      goBtn.addEventListener('click', () => {
        dnsDomain = domIn.value.trim() || 'example.com'
        renderDns()
      })
      bar.append(el('span', { class: 'lab-field-label', text: 'Domain:' }), domIn, goBtn)

      const parts = dnsDomain.split('.').filter(Boolean)
      const tld = `.${parts[parts.length - 1] ?? 'edu'}`
      const sld = parts.slice(-2).join('.') || 'mit.edu'

      const hops: { from: number; to: number; label: string; isReply: boolean }[] =
        dnsMode === 'iterative'
          ? [
              { from: 0, to: 1, label: `Q: ${dnsDomain}?`, isReply: false },
              { from: 1, to: 2, label: `Q: ${dnsDomain}?`, isReply: false },
              { from: 2, to: 1, label: `NS referral → ${tld}`, isReply: true },
              { from: 1, to: 3, label: `Q: ${dnsDomain}?`, isReply: false },
              { from: 3, to: 1, label: `NS referral → ${sld}`, isReply: true },
              { from: 1, to: 4, label: `Q: ${dnsDomain}?`, isReply: false },
              { from: 4, to: 1, label: `A 18.9.22.69 (TTL 300s)`, isReply: true },
              { from: 1, to: 0, label: `A 18.9.22.69 (Cached)`, isReply: true },
            ]
          : [
              { from: 0, to: 1, label: `Q: ${dnsDomain}?`, isReply: false },
              { from: 1, to: 2, label: `Rec Q: ${dnsDomain}?`, isReply: false },
              { from: 2, to: 3, label: `Rec Q: ${dnsDomain}?`, isReply: false },
              { from: 3, to: 4, label: `Rec Q: ${dnsDomain}?`, isReply: false },
              { from: 4, to: 3, label: `A 18.9.22.69`, isReply: true },
              { from: 3, to: 2, label: `A 18.9.22.69`, isReply: true },
              { from: 2, to: 1, label: `A 18.9.22.69`, isReply: true },
              { from: 1, to: 0, label: `A 18.9.22.69 (Cached)`, isReply: true },
            ]

      const cw = el('div', { class: 'lab-canvas-wrap', style: 'height:290px;' })
      const cv = el('canvas', { class: 'lab-canvas' })
      cw.appendChild(cv)
      box.append(bar, cw)
      bodyEl.appendChild(box)

      const actors = ['Client', 'Resolver', 'Root (.)', `TLD (${tld})`, `Auth (${sld})`]

      let curDnsStep = 0

      const draw = (idx: number) => {
        curDnsStep = Math.max(0, Math.min(idx, hops.length - 1))
        const cur = curDnsStep
        const hCur = hops[cur]
        ctx.timeline.update({
          total: hops.length,
          current: cur,
          label: `${actors[hCur.from]} → ${actors[hCur.to]}: ${hCur.label}`,
        })

        const w = cw.clientWidth || 720
        const h = 290
        const c = setupCanvas(cv, w, h)
        const pal = getThemePalette()
        c.fillStyle = pal.surface
        c.fillRect(0, 0, w, h)

        const xs = actors.map((_, i) => ((i + 0.5) / actors.length) * (w - 40) + 20)
        actors.forEach((name, i) => {
          c.fillStyle = pal.surfaceHigh
          c.strokeStyle = pal.outline
          c.lineWidth = 1.4
          c.beginPath()
          c.roundRect(xs[i] - 52, 12, 104, 28, 8)
          c.fill()
          c.stroke()
          c.fillStyle = pal.onSurface
          c.font = resolveCanvasFont('ui', 11.5, 600)
          c.textAlign = 'center'
          c.textBaseline = 'middle'
          c.fillText(name, xs[i], 26)

          c.strokeStyle = pal.outlineVariant
          c.setLineDash([4, 4])
          c.beginPath()
          c.moveTo(xs[i], 42)
          c.lineTo(xs[i], h - 14)
          c.stroke()
          c.setLineDash([])
        })

        for (let s = 0; s <= cur; s++) {
          const hop = hops[s]
          const y = 62 + s * 27
          const x1 = xs[hop.from]
          const x2 = xs[hop.to]
          const isLast = s === cur
          const col = hop.isReply ? pal.success : pal.primary
          c.strokeStyle = col
          c.lineWidth = isLast ? 2.6 : 1.5
          c.globalAlpha = isLast ? 1 : 0.55
          c.beginPath()
          c.moveTo(x1, y)
          c.lineTo(x2, y)
          c.stroke()
          const dir = x2 > x1 ? 1 : -1
          c.fillStyle = col
          c.beginPath()
          c.moveTo(x2, y)
          c.lineTo(x2 - dir * 8, y - 4)
          c.lineTo(x2 - dir * 8, y + 4)
          c.closePath()
          c.fill()
          c.font = resolveCanvasFont('mono', 10.5, 600)
          c.textAlign = 'center'
          c.fillText(hop.label, (x1 + x2) / 2, y - 8)
          c.globalAlpha = 1
        }
      }

      ctx.timeline.bind({ total: hops.length, current: 0, onSeek: draw })
      subCleanups.push(observeHiDpiCanvas(cw, () => draw(curDnsStep)))
      requestAnimationFrame(() => draw(curDnsStep))
    }

    const subBar = el('div', { class: 'lab-subbar' }, [
      createSubTabs<NetSub>(
        [
          { id: 'tcp', label: 'TCP & Congestion' },
          { id: 'cidr', label: 'CIDR Subnet' },
          { id: 'lpm', label: 'LPM Routing' },
          { id: 'dns', label: 'DNS Resolution' },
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
        resetTcp()
        render()
      },
      applyInput(input: string) {
        if (/^\d+\.\d+\.\d+\.\d+/.test(input)) {
          activeSub = 'cidr'
          cidrIp = input.split('/')[0]
          if (input.includes('/')) cidrPrefix = Number(input.split('/')[1]) || 24
        } else if (input.includes('.')) {
          activeSub = 'dns'
          dnsDomain = input
        }
        render()
      },
    }
  },
}
