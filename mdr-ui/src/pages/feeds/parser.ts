/**
 * Offline-first RSS 2.0 / Atom 1.0 / OPML XML parser, safe HTML sanitizer,
 * and curated starter CS feeds & sample articles for mdr://feeds.
 */

import type { FeedItem, FeedRecord } from '@shared/index'

export const FEED_CATEGORIES = ['Tech Blogs', 'arXiv', 'GitHub Releases'] as const
export type FeedCategory = (typeof FEED_CATEGORIES)[number] | string

export interface CachedFeedItem extends FeedItem {
  contentHtml?: string
  author?: string
}

export interface ParsedFeedResult {
  title: string
  siteUrl: string
  items: Omit<CachedFeedItem, 'feedId' | 'read'>[]
}

export interface OpmlEntry {
  url: string
  title: string
  category: string
}

// ── Deterministic Hash Helper ───────────────────────────────────────────────

export function stableId(prefix: string, seed: string): string {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `${prefix}_${(h >>> 0).toString(36)}`
}

// ── Safe HTML Sanitizer & Plain-Text Extractor ──────────────────────────────

const BLOCKED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'meta',
  'link',
  'base',
  'noscript',
  'template',
  'svg',
  'math',
])

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

function safeUrl(raw: string, baseUrl?: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('#')) return trimmed
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed)
    if (ALLOWED_PROTOCOLS.has(resolved.protocol)) return resolved.href
    return null
  } catch {
    return null
  }
}

export function sanitizeFeedHtml(html: string, baseUrl?: string): string {
  if (!html || !html.trim()) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')

  const walk = (root: Element) => {
    for (const child of [...root.children]) {
      const tag = child.tagName.toLowerCase()
      if (BLOCKED_TAGS.has(tag)) {
        child.remove()
        continue
      }

      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase()
        if (
          name.startsWith('on') ||
          name === 'style' ||
          name === 'srcdoc' ||
          name === 'srcset' ||
          name === 'formaction' ||
          name === 'xlink:href'
        ) {
          child.removeAttribute(attr.name)
          continue
        }

        if (name === 'href') {
          const clean = safeUrl(attr.value, baseUrl)
          if (clean) {
            child.setAttribute('href', clean)
            if (tag === 'a') {
              child.setAttribute('rel', 'noopener noreferrer')
              child.setAttribute('data-external-link', clean)
            }
          } else {
            child.removeAttribute('href')
          }
        } else if (name === 'src') {
          const clean = safeUrl(attr.value, baseUrl)
          if (clean) {
            child.setAttribute('src', clean)
            if (tag === 'img') child.setAttribute('loading', 'lazy')
          } else {
            child.removeAttribute('src')
          }
        }
      }

      walk(child)
    }
  }

  walk(doc.body)
  return doc.body.innerHTML
}

export function stripHtmlToText(html: string, maxLen = 220): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script,style').forEach((el) => el.remove())
  const text = (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1).trimEnd()}…`
}

// ── DOMParser-based RSS 2.0 + Atom 1.0 XML Parser ───────────────────────────

function childTextByLocalName(parent: Element, names: string[]): string {
  const lowerNames = new Set(names.map((n) => n.toLowerCase()))
  for (const child of [...parent.children]) {
    const local = (child.localName || child.tagName).toLowerCase()
    const full = child.tagName.toLowerCase()
    if (lowerNames.has(local) || lowerNames.has(full)) {
      const txt = child.textContent?.trim()
      if (txt) return txt
    }
  }
  return ''
}

function parseDateMs(raw: string): number {
  if (!raw) return Date.now()
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : Date.now()
}

function resolveFeedLink(linkRaw: string, fallbackBase: string): string {
  const cleaned = linkRaw.trim()
  if (!cleaned) return fallbackBase
  try {
    return new URL(cleaned, fallbackBase).href
  } catch {
    return cleaned
  }
}

export function parseFeedXml(xmlText: string, feedUrl: string): ParsedFeedResult {
  const trimmed = xmlText.trim()
  if (!trimmed) throw new Error('Empty feed XML')

  const doc = new DOMParser().parseFromString(trimmed, 'application/xml')
  const parserErr = doc.querySelector('parsererror')
  if (parserErr && !doc.querySelector('item, entry')) {
    throw new Error('Invalid XML feed')
  }

  const root = doc.documentElement
  const rootName = (root?.localName || root?.tagName || '').toLowerCase()

  // Atom 1.0 (<feed>)
  if (rootName === 'feed' || doc.querySelector('feed > entry')) {
    const feedEl = rootName === 'feed' ? root : (doc.querySelector('feed') as Element)
    const feedTitle = childTextByLocalName(feedEl, ['title']) || feedUrl
    let siteUrl = feedUrl
    for (const child of [...feedEl.children]) {
      if ((child.localName || child.tagName).toLowerCase() !== 'link') continue
      const rel = (child.getAttribute('rel') ?? 'alternate').toLowerCase()
      const href = child.getAttribute('href')?.trim()
      if (href && (rel === 'alternate' || rel === '')) {
        siteUrl = resolveFeedLink(href, feedUrl)
        break
      }
    }

    const entries = [...feedEl.children].filter((el) => (el.localName || el.tagName).toLowerCase() === 'entry')
    const items: Omit<CachedFeedItem, 'feedId' | 'read'>[] = []

    for (const entry of entries) {
      const title = stripHtmlToText(childTextByLocalName(entry, ['title']), 200) || '(Untitled)'
      let link = ''
      for (const child of [...entry.children]) {
        if ((child.localName || child.tagName).toLowerCase() !== 'link') continue
        const rel = (child.getAttribute('rel') ?? 'alternate').toLowerCase()
        const href = child.getAttribute('href')?.trim()
        if (href && rel === 'alternate') {
          link = resolveFeedLink(href, siteUrl)
          break
        }
        if (href && !link && rel !== 'self') {
          link = resolveFeedLink(href, siteUrl)
        }
      }
      if (!link) link = siteUrl

      const contentRaw =
        childTextByLocalName(entry, ['content']) ||
        childTextByLocalName(entry, ['summary']) ||
        childTextByLocalName(entry, ['description'])
      const summaryRaw = childTextByLocalName(entry, ['summary']) || contentRaw

      const authorEl = [...entry.children].find((el) => (el.localName || el.tagName).toLowerCase() === 'author')
      const author = authorEl
        ? childTextByLocalName(authorEl, ['name']) || authorEl.textContent?.trim() || ''
        : ''

      const dateStr =
        childTextByLocalName(entry, ['published', 'updated', 'date']) || ''
      const guid = childTextByLocalName(entry, ['id']) || link || `${feedUrl}:${title}`

      items.push({
        id: stableId('fi', `${feedUrl}|${guid}`),
        title,
        link,
        summary: stripHtmlToText(summaryRaw, 220),
        contentHtml: contentRaw,
        author: author || undefined,
        publishedAt: parseDateMs(dateStr),
      })
    }

    return { title: feedTitle, siteUrl, items }
  }

  // RSS 2.0 / RSS 1.0 RDF (<rss><channel> or <rdf:RDF>)
  const channel =
    doc.querySelector('channel') ??
    [...(root?.children ?? [])].find((c) => (c.localName || c.tagName).toLowerCase() === 'channel') ??
    root

  const feedTitle = (channel ? childTextByLocalName(channel, ['title']) : '') || feedUrl
  const siteUrl = resolveFeedLink(channel ? childTextByLocalName(channel, ['link']) : '', feedUrl)

  const itemEls = [...doc.getElementsByTagName('*')].filter(
    (el) => (el.localName || el.tagName).toLowerCase() === 'item',
  )

  const items: Omit<CachedFeedItem, 'feedId' | 'read'>[] = []
  for (const item of itemEls) {
    const title = stripHtmlToText(childTextByLocalName(item, ['title']), 200) || '(Untitled)'
    const link = resolveFeedLink(childTextByLocalName(item, ['link']), siteUrl)
    const contentRaw =
      childTextByLocalName(item, ['encoded', 'content:encoded']) ||
      childTextByLocalName(item, ['description', 'summary'])
    const descRaw = childTextByLocalName(item, ['description', 'summary']) || contentRaw
    const author = childTextByLocalName(item, ['creator', 'dc:creator', 'author'])
    const dateStr = childTextByLocalName(item, ['pubDate', 'date', 'dc:date', 'updated'])
    const guid = childTextByLocalName(item, ['guid', 'id']) || link || `${feedUrl}:${title}`

    items.push({
      id: stableId('fi', `${feedUrl}|${guid}`),
      title,
      link,
      summary: stripHtmlToText(descRaw, 220),
      contentHtml: contentRaw,
      author: author || undefined,
      publishedAt: parseDateMs(dateStr),
    })
  }

  return { title: feedTitle, siteUrl, items }
}

// ── OPML 2.0 Parser & Exporter ──────────────────────────────────────────────

function normalizeCategory(raw: string): string {
  const s = raw.trim()
  if (!s) return 'Tech Blogs'
  const lower = s.toLowerCase()
  if (lower.includes('arxiv') || lower.includes('paper') || lower.includes('research')) return 'arXiv'
  if (lower.includes('github') || lower.includes('release')) return 'GitHub Releases'
  if (lower.includes('tech') || lower.includes('blog') || lower.includes('eng') || lower.includes('cs')) {
    return 'Tech Blogs'
  }
  return s
}

export function parseOpml(opmlXml: string): OpmlEntry[] {
  const doc = new DOMParser().parseFromString(opmlXml.trim(), 'application/xml')
  const outlines = [...doc.querySelectorAll('body outline')]
  const result: OpmlEntry[] = []
  const seen = new Set<string>()

  const visit = (el: Element, parentCat: string) => {
    const xmlUrl =
      el.getAttribute('xmlUrl') ?? el.getAttribute('xmlurl') ?? el.getAttribute('url') ?? ''
    const label = (el.getAttribute('title') ?? el.getAttribute('text') ?? '').trim()

    if (xmlUrl.trim()) {
      const url = xmlUrl.trim()
      if (!seen.has(url)) {
        seen.add(url)
        const catAttr = el.getAttribute('category') ?? parentCat
        result.push({
          url,
          title: label || url,
          category: normalizeCategory(catAttr || inferCategoryFromUrl(url)),
        })
      }
      return
    }

    const nextCat = label || parentCat
    for (const child of [...el.children]) {
      if (child.tagName.toLowerCase() === 'outline') {
        visit(child, nextCat)
      }
    }
  }

  // Only start from direct children of <body> to preserve folder hierarchy
  const body = doc.querySelector('body')
  if (body) {
    for (const child of [...body.children]) {
      if (child.tagName.toLowerCase() === 'outline') visit(child, '')
    }
  } else {
    for (const o of outlines) visit(o, '')
  }

  return result
}

export function inferCategoryFromUrl(url: string): string {
  const lower = url.toLowerCase()
  if (lower.includes('arxiv.org')) return 'arXiv'
  if (lower.includes('github.com') && lower.includes('releases')) return 'GitHub Releases'
  return 'Tech Blogs'
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function exportOpml(feeds: FeedRecord[]): string {
  const byCat = new Map<string, FeedRecord[]>()
  for (const f of feeds) {
    const cat = f.category || 'Tech Blogs'
    const arr = byCat.get(cat) ?? []
    arr.push(f)
    byCat.set(cat, arr)
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>mdr-browser Feeds</title>',
    `    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
    '  </head>',
    '  <body>',
  ]

  for (const [cat, list] of byCat) {
    lines.push(`    <outline text="${xmlEsc(cat)}" title="${xmlEsc(cat)}">`)
    for (const f of list) {
      lines.push(
        `      <outline type="rss" text="${xmlEsc(f.title)}" title="${xmlEsc(f.title)}" xmlUrl="${xmlEsc(f.url)}" />`,
      )
    }
    lines.push('    </outline>')
  }

  lines.push('  </body>', '</opml>')
  return lines.join('\n')
}

// ── Curated Offline Starter CS Feeds & Sample Articles ──────────────────────

const DAY = 86_400_000

export function createStarterSeed(now = Date.now()): {
  feeds: FeedRecord[]
  items: CachedFeedItem[]
} {
  const feeds: FeedRecord[] = [
    {
      id: 'seed-cloudflare',
      url: 'https://blog.cloudflare.com/rss/',
      title: 'Cloudflare Blog',
      category: 'Tech Blogs',
      lastFetchedAt: now,
    },
    {
      id: 'seed-jvns',
      url: 'https://jvns.ca/atom.xml',
      title: 'Julia Evans',
      category: 'Tech Blogs',
      lastFetchedAt: now,
    },
    {
      id: 'seed-eatonphil',
      url: 'https://notes.eatonphil.com/rss.xml',
      title: 'Phil Eaton · Notes',
      category: 'Tech Blogs',
      lastFetchedAt: now,
    },
    {
      id: 'seed-arxiv-dc',
      url: 'https://rss.arxiv.org/rss/cs.DC',
      title: 'arXiv cs.DC',
      category: 'arXiv',
      lastFetchedAt: now,
    },
    {
      id: 'seed-arxiv-db',
      url: 'https://rss.arxiv.org/rss/cs.DB',
      title: 'arXiv cs.DB',
      category: 'arXiv',
      lastFetchedAt: now,
    },
    {
      id: 'seed-sqlite-rel',
      url: 'https://github.com/sqlite/sqlite/releases.atom',
      title: 'SQLite Releases',
      category: 'GitHub Releases',
      lastFetchedAt: now,
    },
    {
      id: 'seed-rust-rel',
      url: 'https://github.com/rust-lang/rust/releases.atom',
      title: 'Rust Releases',
      category: 'GitHub Releases',
      lastFetchedAt: now,
    },
  ]

  const items: CachedFeedItem[] = [
    {
      id: 'seed-item-1',
      feedId: 'seed-cloudflare',
      title: 'QUIC Congestion Control: Tuning BBRv2 for High-BDP Edge Links',
      link: 'https://blog.cloudflare.com/quic-bbrv2-tuning',
      author: 'Edge Transport Team',
      publishedAt: now - 2 * 3600_000,
      read: false,
      summary:
        'How pacing gain, inflight headroom, and ECN signals cut p99 tail latency across lossy mobile links without starving Cubic flows.',
      contentHtml: `
        <p>UDP-based QUIC moves congestion control into userspace, enabling rapid iteration on pacing and loss recovery without kernel upgrades.</p>
        <h3>Key Observations</h3>
        <ul>
          <li><strong>Pacing Gain:</strong> Capping startup pacing gain reduced queue buildup on shallow home-router buffers.</li>
          <li><strong>Loss Threshold:</strong> Combining packet-threshold reordering tolerance with ACK-delay awareness prevented spurious retransmits.</li>
          <li><strong>ECN Signals:</strong> Early L4S marks allow gradual rate reduction before tail drops occur.</li>
        </ul>
        <pre><code>cwnd_next = min(inflight_hi, BtlBw * RTprop * cwnd_gain)</code></pre>
        <p>Across 30 days of edge telemetry, p99 TTFB improved by 14.2% while preserving fairness with TCP Cubic competitors.</p>
      `,
    },
    {
      id: 'seed-item-2',
      feedId: 'seed-jvns',
      title: 'How DNS Resolution Really Fails: CNAME Chains, NXDOMAIN, and TTL Caching',
      link: 'https://jvns.ca/blog/dns-resolution-edge-cases/',
      author: 'Julia Evans',
      publishedAt: now - 7 * 3600_000,
      read: false,
      summary:
        'A pocket field guide to inspecting authoritative answers, negative caching via SOA MINIMUM, and diagnosing stale stub resolver caches.',
      contentHtml: `
        <p>When a lookup mysteriously returns <code>NXDOMAIN</code> even after you fixed the zone file, negative caching is almost always the culprit.</p>
        <h3>Debugging Checklist</h3>
        <ol>
          <li>Run <code>dig +trace example.com</code> to bypass local caches and walk root → TLD → authoritative servers.</li>
          <li>Inspect the <code>SOA</code> record's final field: resolvers cache negative answers for <code>min(SOA.TTL, SOA.MINIMUM)</code>.</li>
          <li>Check for apex <code>CNAME</code> conflicts—RFC 1034 forbids a CNAME alongside NS/SOA records at zone apex.</li>
        </ol>
        <blockquote>Rule of thumb: always compare your stub resolver's reply against the authoritative nameserver directly.</blockquote>
      `,
    },
    {
      id: 'seed-item-3',
      feedId: 'seed-eatonphil',
      title: 'Writing a Minimal Raft Log & Snapshot Engine in 500 Lines',
      link: 'https://notes.eatonphil.com/minimal-raft-log.html',
      author: 'Phil Eaton',
      publishedAt: now - 1 * DAY,
      read: false,
      summary:
        'Deterministic simulation testing for leader election, AppendEntries conflict backtracking, and atomic log compaction.',
      contentHtml: `
        <p>Most subtle Raft bugs hide in two places: handling stale terms during network partitions and truncating conflicting uncommitted entries safely.</p>
        <h3>Invariant Checklist</h3>
        <ul>
          <li>Persist <code>currentTerm</code>, <code>votedFor</code>, and log entries before replying to any RPC.</li>
          <li>Only advance <code>commitIndex</code> for entries replicated from the <em>current</em> term (Figure 8 safety rule).</li>
          <li>Use a single-threaded deterministic event loop with seeded RNG to reproduce split-vote bugs reliably.</li>
        </ul>
        <pre><code>if args.Term > rf.currentTerm {
  rf.currentTerm = args.Term
  rf.votedFor = -1
  rf.role = Follower
}</code></pre>
      `,
    },
    {
      id: 'seed-item-4',
      feedId: 'seed-arxiv-dc',
      title: '[cs.DC] Deterministic Hybrid Logical Clocks for Geo-Replicated MVCC',
      link: 'https://arxiv.org/abs/2501.04192',
      author: 'A. Chen, M. Kowalski, R. Patel',
      publishedAt: now - 1.3 * DAY,
      read: false,
      summary:
        'Combining bounded NTP uncertainty intervals with causal Hybrid Logical Clocks to achieve strict serializability with zero read-only stalls.',
      contentHtml: `
        <p><strong>Abstract:</strong> Geo-distributed transactional databases face a classic tension between read latency and external consistency. We present a Hybrid Logical Clock (HLC) commit protocol that tracks tight per-region clock skew bounds without specialized atomic hardware.</p>
        <h3>Contributions</h3>
        <ul>
          <li>Formal proof of strict serializability under bounded clock drift <code>ε</code>.</li>
          <li>Read-only transactions complete in 1 local RTT whenever snapshot timestamp precedes safe time.</li>
          <li>Evaluated across 5 cloud regions showing 2.1× throughput over commit-wait baselines.</li>
        </ul>
      `,
    },
    {
      id: 'seed-item-5',
      feedId: 'seed-arxiv-db',
      title: '[cs.DB] Learned Prefetching for B+ Tree Buffer Pools on NVMe SSDs',
      link: 'https://arxiv.org/abs/2501.03810',
      author: 'L. Zhang, H. Sato',
      publishedAt: now - 2 * DAY,
      read: false,
      summary:
        'Using lightweight io_uring asynchronous page reads guided by compact prefix histograms to hide NVMe tail latency during range scans.',
      contentHtml: `
        <p><strong>Abstract:</strong> Modern NVMe drives deliver millions of IOPS only at high queue depths, yet synchronous B+ tree traversals serialize pointer chasing.</p>
        <p>By pairing coroutine-interleaved tree probing with <code>io_uring</code> batch submission, buffer pool hit ratios remain identical while p95 point-lookup latency drops by 38% under skewed Zipfian workloads.</p>
      `,
    },
    {
      id: 'seed-item-6',
      feedId: 'seed-sqlite-rel',
      title: 'SQLite 3.49.0 — Query Planner & WAL2 Checkpoint Improvements',
      link: 'https://github.com/sqlite/sqlite/releases',
      author: 'sqlite-team',
      publishedAt: now - 2.6 * DAY,
      read: false,
      summary:
        'Improved LEFT JOIN flattening, faster FTS5 prefix indexing, smaller WASM binary footprint, and refined PRAGMA optimize heuristics.',
      contentHtml: `
        <h3>Highlights</h3>
        <ul>
          <li>Enhanced query planner push-down for correlated subqueries and covering indexes.</li>
          <li><code>PRAGMA optimize</code> now limits analysis time per connection to avoid foreground stalls.</li>
          <li>FTS5 tokenizer API supports custom unicode61 folding tables for CJK + Latin mixed queries.</li>
          <li>WASM build size trimmed by ~6% with updated compiler dead-code stripping.</li>
        </ul>
      `,
    },
    {
      id: 'seed-item-7',
      feedId: 'seed-rust-rel',
      title: 'Rust 1.85.0 — Edition 2024 & Async Closures',
      link: 'https://github.com/rust-lang/rust/releases',
      author: 'rust-lang',
      publishedAt: now - 3.5 * DAY,
      read: true,
      summary:
        'Stabilizes Rust 2024 Edition, async closures (AsyncFn), improved diagnostic spans for lifetime elision, and Cargo resolver v3.',
      contentHtml: `
        <h3>Key Changes</h3>
        <ul>
          <li><strong>Edition 2024:</strong> New RPIT lifetime capture rules, <code>gen</code> reserved keyword, and safer <code>unsafe_op_in_unsafe_fn</code> defaults.</li>
          <li><strong>Async Closures:</strong> Native <code>async || {}</code> syntax supporting borrowed captures across await points via <code>AsyncFn</code> traits.</li>
          <li><strong>Diagnostics:</strong> Tighter borrow-checker notes pinpointing move sites in multi-branch match expressions.</li>
        </ul>
        <pre><code>let fetch = async |url: &amp;str| -&gt; Result&lt;String&gt; { get(url).await };</code></pre>
      `,
    },
    {
      id: 'seed-item-8',
      feedId: 'seed-eatonphil',
      title: 'Slotted Pages & Buffer Pool Pinning in Storage Engines',
      link: 'https://notes.eatonphil.com/slotted-pages-buffer-pool.html',
      author: 'Phil Eaton',
      publishedAt: now - 4.2 * DAY,
      read: true,
      summary:
        'Why fixed 4KB/8KB slotted pages pair a growing header array with a backward-growing tuple heap to allow in-page compaction.',
      contentHtml: `
        <p>Variable-length records cannot be indexed directly by byte offset without breaking every external pointer on compaction. Slotted pages solve this with a level of indirection: <code>(page_id, slot_id)</code>.</p>
        <ul>
          <li>Slot directory grows downward from the page header.</li>
          <li>Tuple payloads grow upward from the end of the page.</li>
          <li>Compact fragmented free space locally without updating any B+ tree leaf pointers.</li>
        </ul>
      `,
    },
  ]

  return { feeds, items }
}
