// Network list, issue markers, names and icon definitions adapted from Rave
// a9253418 (MIT), frontend/src/components/settings/bridgeNetworks.ts,
// frontend/src/lib/chat.ts and frontend/src/components/chat/NetworkIcon.tsx.
// See assets/licenses/rave/LICENSE.txt for the copyright and license.
import {
  AtSign,
  BriefcaseBusiness,
  Camera,
  Cloud,
  Hash,
  MessageCircle,
  MessageCircleMore,
  MessageSquareText,
  MessagesSquare,
  Send,
  Shield,
  createElement,
  type IconNode,
} from 'lucide'
import type { MatrixEngine } from './engine'

export const STACK_NETWORKS = [
  'whatsapp',
  'signal',
  'telegram',
  'gmessages',
  'slack',
  'facebook',
  'instagram',
  'linkedin',
  'bluesky',
  'twitter',
] as const
export type Bridge = (typeof STACK_NETWORKS)[number]
export type Network = Bridge | 'matrix'
export const BETA = new Set<Network>(['gmessages', 'facebook', 'instagram'])

const NETWORK_NAMES: Record<Network, string> = {
  matrix: 'Matrix',
  whatsapp: 'WhatsApp',
  signal: 'Signal',
  telegram: 'Telegram',
  gmessages: 'Google Messages',
  facebook: 'Messenger',
  instagram: 'Instagram',
  slack: 'Slack',
  bluesky: 'Bluesky',
  linkedin: 'LinkedIn',
  twitter: 'X',
}

const NETWORK_ICONS: Record<Network, { icon: IconNode; color: string }> = {
  whatsapp: { icon: MessageCircle, color: '#25D366' },
  signal: { icon: Shield, color: '#3A76F0' },
  telegram: { icon: Send, color: '#229ED9' },
  gmessages: { icon: MessageSquareText, color: '#1A73E8' },
  facebook: { icon: MessageCircleMore, color: '#0866FF' },
  instagram: { icon: Camera, color: '#E1306C' },
  slack: { icon: Hash, color: '#4A154B' },
  linkedin: { icon: BriefcaseBusiness, color: '#0A66C2' },
  bluesky: { icon: Cloud, color: '#1185FE' },
  twitter: { icon: AtSign, color: '#000000' },
  matrix: { icon: MessagesSquare, color: '#0DBD8B' },
}

// Port of canonical_network in Rave's backend/crates/chat/src/rooms.rs.
// Bridge state is a display hint only. Never infer an address to message,
// a trusted bot or an authenticated account from it.
function canonical(protocol: unknown): Network | undefined {
  if (typeof protocol !== 'string' || protocol.length > 64) return
  const id = protocol.toLowerCase().replace(/^mautrix-/, '')
  switch (id) {
    case 'slackgo':
      return 'slack'
    case 'facebookgo':
    case 'meta':
    case 'messenger':
      return 'facebook'
    case 'instagramgo':
      return 'instagram'
    case 'telegramgo':
      return 'telegram'
    case 'twittergo':
    case 'x':
      return 'twitter'
    case 'linkedingo':
      return 'linkedin'
    case 'gmessages-sms':
    case 'gmessages-rcs':
    case 'gmessages-mms':
    case 'sms':
      return 'gmessages'
    default:
      return Object.hasOwn(NETWORK_NAMES, id) ? (id as Network) : undefined
  }
}

export function networkName(key: string): string {
  return NETWORK_NAMES[canonical(key) ?? 'matrix']
}

const marks = new Map<Network, string>()

export function networkIcon(key: string): string {
  const network = canonical(key) ?? 'matrix'
  const cached = marks.get(network)
  if (cached) return cached
  const { icon, color } = NETWORK_ICONS[network]
  const glyph = createElement(icon, { x: 8, y: 8, width: 24, height: 24, 'stroke-width': 2.5 })
  // SVG presentation attributes work with a restrictive style-src. Every
  // interpolated value here is from the local allowlist, never room data.
  const html = `<span class="mx-net-mark" data-network="${network}" aria-hidden="true"><svg viewBox="0 0 40 40" width="100%" height="100%" color="white"><circle cx="20" cy="20" r="20" fill="${color}"/>${glyph.outerHTML}</svg></span>`
  marks.set(network, html)
  return html
}

export function networkOf(engine: MatrixEngine, roomId: string): Network {
  const state = engine.client?.getRoom(roomId)?.currentState
  if (!state) return 'matrix'
  for (const type of ['m.bridge', 'uk.half-shot.bridge']) {
    for (const event of state.getStateEvents(type)) {
      const network = canonical(event.getContent()?.protocol?.id)
      if (network && network !== 'matrix') return network
    }
  }
  return 'matrix'
}

// Restrict addresses to unambiguous ASCII Matrix IDs. The homeserver checks
// whether the localpart actually exists. No links, tokens or display names.
export function validBot(id: string): boolean {
  const match = /^@[a-zA-Z0-9._=+\/-]+:(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(id)
  if (!match || id.length > 255 || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return false
  if (match[1].startsWith('[')) return URL.canParse('https://' + match[1])
  return match[1].split('.').every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
}
