import {
  Bookmark,
  BookmarkCheck,
  FolderOpen,
  Mic,
  Play,
  Trash2,
  UserRoundCog,
  SearchCheck,
  createElement,
  type IconNode,
  MessagesSquare,
  Waypoints,
  ShieldCheck,
  Moon,
  Sun,
  Plus,
  Settings2,
  ArrowLeft,
  X,
  Ellipsis,
  Laugh,
  LockKeyhole,
  Search,
  Paperclip,
  Send,
  ArrowDown,
  Users,
  UserRoundPlus,
  Hash,
  Bell,
  BellOff,
  Smile,
  CornerUpLeft,
  Check,
  CheckCheck,
  Clock3,
  FileText,
  RotateCw,
  Download,
  Image as Photo,
  Forward,
  ChevronRight,
  KeyRound,
  LogOut,
  PenLine,
  Eye,
  EyeOff,
  Pin,
  PinOff,
  MessageCircle,
  Server,
  Network,
  Info,
  SquarePen,
  ChevronDown,
  ChevronUp,
  AtSign,
  Copy,
  ArrowRight,
} from 'lucide'
import type { Message, RoomInfo } from './model'
import { canPlayAudio } from './engine-media'
import { networkIcon, networkName } from './networks'
import type { Network as NetworkId } from './networks-model'

const symbols = {
  Bookmark,
  BookmarkCheck,
  FolderOpen,
  Mic,
  Play,
  Trash2,
  UserRoundCog,
  SearchCheck,
  MessagesSquare,
  Waypoints,
  ShieldCheck,
  Moon,
  Sun,
  Plus,
  Settings2,
  ArrowLeft,
  X,
  Ellipsis,
  Laugh,
  LockKeyhole,
  Search,
  Paperclip,
  Send,
  ArrowDown,
  Users,
  UserRoundPlus,
  Hash,
  Bell,
  BellOff,
  Smile,
  CornerUpLeft,
  Check,
  CheckCheck,
  Clock3,
  FileText,
  RotateCw,
  Download,
  Photo,
  Forward,
  ChevronRight,
  KeyRound,
  LogOut,
  PenLine,
  Eye,
  EyeOff,
  Pin,
  PinOff,
  MessageCircle,
  Server,
  Network,
  Info,
  SquarePen,
  ChevronDown,
  ChevronUp,
  AtSign,
  Copy,
  ArrowRight,
}
export type SymbolName = keyof typeof symbols
const icons = new Map<string, string>()
export function icon(name: SymbolName, size = 20) {
  const key = name + size
  if (!icons.has(key))
    icons.set(
      key,
      createElement(symbols[name] as IconNode, {
        width: size,
        height: size,
        'stroke-width': 1.85,
        'aria-hidden': 'true',
      }).outerHTML,
    )
  return icons.get(key)!
}

export const esc = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  )
export const button = (action: string, title: string, name: SymbolName, cls = '') =>
  `<button type="button" class="tool ${cls}" data-act="${action}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name)}</button>`

export const logo = `<svg viewBox="0 0 42 42" width="40" height="40" aria-hidden="true"><rect x="1" y="1" width="40" height="40" rx="14" fill="#7653e3"/><path fill="white" d="M12.8 10H9v22h3.8v-1.6h-2.1V11.6h2.1zM29.2 10H33v22h-3.8v-1.6h2.1V11.6h-2.1z"/><path fill="none" stroke="white" stroke-width="2.6" d="M14.9 26.5V16m0 4c0-4.8 6-4.8 6 0v6.5M21 20c0-4.8 6.1-4.8 6.1 0v6.5"/></svg>`

export function loginScreen(adding = false) {
  const brands = (['whatsapp', 'signal', 'telegram', 'slack', 'instagram'] as const).map(networkIcon).join('')
  return `<div class="welcome">
    <section class="sky"><div class="wordmark">${logo} Matrix</div>
      <h1>让对话，<br>跨越网络。</h1>
      <div class="caption">${icon('LockKeyhole', 16)} 支持端到端加密</div>
    </section>
    <section class="login">
      <div class="wordmark">${logo} Matrix</div>
      <form id="sign-in">
        ${adding ? '<button class="cancel-add" data-act="cancel-add" type="button">' + icon('ArrowLeft', 16) + ' 返回已有账户</button>' : ''}
        <h2>${adding ? '添加 Matrix 账户' : '登录 Matrix'}</h2>
        <p>使用已有的 Matrix 账号继续</p>
        <div class="server-title"><label for="homeserver">主服务器</label><button type="button" data-act="local" title="使用已部署的 MDR 本机网桥">本机网桥</button></div><div class="field">${icon('Server', 18)}<input id="homeserver" aria-label="主服务器" name="server" autocomplete="off" value="matrix.org" required spellcheck="false"></div>
        <label>用户名<div class="field">${icon('AtSign', 18)}<input aria-label="用户名" name="user" autocomplete="username" placeholder="用户名或完整 Matrix ID" required autocapitalize="none" spellcheck="false"></div></label>
        <label>密码<div class="field">${icon('KeyRound', 18)}<input aria-label="密码" name="password" type="password" autocomplete="current-password" placeholder="输入密码" required>${button('reveal', '显示密码', 'Eye')}</div></label>
        <div class="issue" role="alert" hidden></div>
        <button type="submit" class="primary">登录 ${icon('ArrowRight', 18)}</button>
        <button type="button" class="link-networks" data-act="networks">
          <span class="marks">${brands}</span><span>查看支持的网络</span>${icon('ChevronRight', 16)}
        </button>
      </form>
    </section>
  </div>`
}

export function workspace() {
  return `<div class="chat-app">
    <nav class="rail">
      <div class="brand" title="Matrix">${logo}</div>
      ${button('inbox', '全部消息', 'MessagesSquare', 'current')}
      ${button('saved', '收藏夹', 'Bookmark')}
      ${button('networks', '网络与网桥', 'Waypoints')}
      ${button('trust', '设备与加密', 'ShieldCheck')}
      <span class="spacer"></span>
      ${button('prefs', '偏好设置', 'Settings2')}
      <button class="me" data-act="account" aria-label="我的账户"></button>
    </nav>
    <aside class="inbox">
      <header><div><h1>消息</h1><small class="status"></small></div>
        ${button('networks', '连接网络', 'Waypoints', 'compact')}
        ${button('account', '我的账户', 'Settings2', 'compact')}
        ${button('new', '新对话', 'SquarePen', 'new')}
      </header>
      <div class="field search">${icon('Search', 17)}<input id="find" type="search" autocomplete="off" placeholder="搜索会话" aria-label="搜索会话" spellcheck="false">${button('tips', '筛选语法', 'Info')}${button('global-search', '跨会话搜索消息 (Ctrl+Shift+F)', 'SearchCheck')}</div>
      <div class="filters"><div class="chips"></div><button class="net-pick" data-act="filter-net" aria-label="按网络筛选" hidden></button></div><div class="rooms"></div>
      <div id="share" hidden><div>${icon('Send', 16)} 选择接收会话${button('cancel-share', '取消分享', 'X')}</div><p></p></div>
    </aside>
    <section class="conversation">
      <div class="blank">
        <div class="glyph">${icon('MessagesSquare', 44)}</div><h2>开启一段对话</h2>
        <p>选择左侧会话，或发起新对话</p>
        <button class="primary" data-act="new">${icon('Plus', 18)} 新对话</button>
        <button class="link" data-act="networks">连接其他网络 ${icon('ChevronRight', 16)}</button>
      </div>
      <section id="chat" hidden>
        <header class="room-top"></header>
        <div id="within" class="field" hidden>${icon('Search', 18)}
          <input type="search" autocomplete="off" placeholder="搜索已加载消息，支持 from:、has:file" aria-label="搜索已加载消息">
          <small></small>${button('prev', '上一条', 'ChevronUp')}${button('next', '下一条', 'ChevronDown')}${button('end-search', '关闭搜索', 'X')}
        </div>
        <div id="stream" tabindex="0"><div class="history"></div></div>
        <div class="bottom">${button('bottom', '跳到最新消息', 'ArrowDown')}</div>
        <footer id="composer">
          <div class="replying" hidden></div>
          <div class="compose-line">
            <input type="file" id="files" hidden>
            ${button('file', '发送附件', 'Paperclip')}
            <textarea rows="1" maxlength="16000" placeholder="输入消息…" aria-label="输入消息"></textarea>
            ${button('emoji', '插入表情', 'Smile')}
            ${button('voice', '录制语音消息', 'Mic')}
            ${button('send', '发送消息', 'Send', 'round')}
          </div>
        </footer>
        <div class="invite" hidden>收到房间邀请<button data-act="decline" class="link">拒绝</button><button data-act="join" class="primary">加入</button></div>
      </section>
    </section>
    <div class="popup" hidden></div>
  </div>`
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' })
export const when = (t: number, day = false) => {
  if (!t || !Number.isFinite(new Date(t).valueOf())) return ''
  const today = new Date().setHours(0, 0, 0, 0)
  if (!day && t >= today) return timeFormat.format(t)
  return t >= today ? '今天' : t >= today - 86400000 ? '昨天' : dateFormat.format(t)
}
const tones = ['amethyst', 'azure', 'peach', 'rose', 'mint', 'cobalt', 'ochre']
export function avatar(name: string, id: string, mxc?: string) {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const short = name.replace(/^[@#!\s]+/, '').trim()
  const initial = /^[a-z]/i.test(short) ? short.slice(0, 2).toUpperCase() : [...short][0] || '#'
  return `<span class="avatar ${tones[hash % tones.length]}"${mxc ? ' data-mxc="' + esc(mxc) + '"' : ''}>${esc(initial)}</span>`
}

export function tile(
  r: RoomInfo,
  selected: boolean,
  pinned: boolean,
  network: NetworkId,
  draft?: string,
  owner = '',
  ownerLabel = '',
) {
  const teaser = r.invite
    ? '邀请你加入'
    : r.typing
      ? r.typing + ' 正在输入…'
      : draft
        ? '草稿 · ' + draft
        : r.preview || '暂无消息'
  return `<button class="room${selected ? ' selected' : ''}" data-room="${esc(r.id)}" data-owner="${esc(owner)}">
    <span class="portrait">${avatar(r.name, r.id, r.avatar)}<i title="${esc(networkName(network))}">${networkIcon(network)}</i></span>
    <span class="lines"><span class="subject"><b dir="auto">${esc(r.name)}</b>${r.encrypted ? icon('LockKeyhole', 12) : ''}<time>${when(r.time)}</time></span>
    <span class="subtitle">${ownerLabel ? '<small class="owner-tag" title="' + esc(owner) + '">' + esc(ownerLabel) + '</small>' : ''}<span dir="auto" class="${r.typing || r.invite || draft ? 'accent' : ''}">${esc(teaser)}</span>
    ${r.unread ? `<em class="${r.mentions ? 'mention' : ''}">${r.unread > 99 ? '99+' : esc(r.unread)}</em>` : pinned ? icon('Pin', 13) : ''}</span></span>
  </button>`
}

export function roomHeader(r: RoomInfo, network: NetworkId, pinned: boolean, owner = '') {
  const line = [
    r.encrypted ? '端到端加密' : '未加密',
    ...(owner ? [owner] : []),
    networkName(network),
    r.direct ? '私聊' : r.members + ' 位成员',
  ].join('  ·  ')
  return `${button('back', '返回会话', 'ArrowLeft', 'compact')}${avatar(r.name, r.id, r.avatar)}
    <button class="identity" data-act="details" title="${esc(line)}"><b dir="auto">${esc(r.name)}</b>
    <small class="${r.typing ? 'accent' : ''}">${r.encrypted ? icon('LockKeyhole', 12) : ''}${esc(r.typing ? r.typing + ' 正在输入…' : line)}</small></button>
    ${button('search', '查找消息', 'Search')}${button('room-files', '会话文件', 'FolderOpen', 'wide')}${button('pin', pinned ? '取消置顶' : '置顶会话', pinned ? 'PinOff' : 'Pin', 'wide')}
    ${button('details', '会话信息', 'Ellipsis')}`
}

// Treat all remote messages, filenames, display names and reactions as plain text.
// Only bare HTTP(S) links can leave the app, through the native window delegate.
function linkify(value: string) {
  return value
    .split(/(https?:\/\/[^\s<>"'，。！？]+)/gi)
    .map((part, i) => {
      const text = esc(part)
      if (i % 2 && URL.canParse(part)) {
        const url = new URL(part)
        if (!url.username && !url.password)
          return `<a href="${esc(url.href)}" target="_blank" rel="noreferrer noopener">${text}</a>`
      }
      return text
    })
    .join('')
}
// A bridge's help message uses plain-text command lists. Format only those
// lines, never the remote formatted_body, HTML, or a Markdown link target.
function messageText(m: Message) {
  if (!m.notice) return linkify(m.body)
  return m.body
    .split('\n')
    .map((line) => {
      const heading = /^#{2,5} (.{1,100})$/.exec(line)
      if (heading) return `<b class="cmd-group">${esc(heading[1])}</b>`
      const command = /^\*\*([a-z0-9_-]{1,64})\*\*(.*)$/i.exec(line)
      return command ? `<code class="cmd">${esc(command[1])}</code>${linkify(command[2])}` : linkify(line)
    })
    .join('\n')
}

export function message(m: Message, previous?: Message) {
  const group = previous && previous.sender === m.sender && m.time - previous.time < 180000
  const actions =
    m.status !== 'locked' && m.status !== 'deleted' && m.status !== 'sending' && m.status !== 'failed'
  const state =
    m.status === 'failed'
      ? `<button class="retry" data-act="retry">${icon('RotateCw', 14)} 重试</button>`
      : m.status === 'locked'
        ? button('trust', '设备与加密', 'LockKeyhole')
        : m.mine
          ? icon(m.status === 'sending' ? 'Clock3' : m.status === 'read' ? 'CheckCheck' : 'Check', 15)
          : ''
  const reply = m.reply
    ? `<button class="quote" data-jump="${esc(m.reply.id)}"><b>${esc(m.reply.name)}</b><span>${esc(m.reply.body)}</span></button>`
    : ''
  const preview = m.file && /^image\/(?:jpeg|png|gif|webp|avif)$/i.test(m.file.type)
  const file =
    m.file && canPlayAudio(m.file)
      ? `<button class="file-item" data-act="play">${icon('Play', 22)}<span><b>播放语音</b><small>${esc(m.file.name)}</small></span>${icon('Mic', 16)}</button>`
      : m.file
        ? `<button class="file-item" data-act="download">${icon(preview ? 'Photo' : 'FileText', 24)}<span><b>${esc(m.file.name)}</b><small>${preview ? '预览图片' : '下载附件'}${m.file.size ? ' · ' + (m.file.size / 1024).toFixed(1) + ' KiB' : ''}</small></span>${icon(preview ? 'Eye' : 'Download', 17)}</button>`
        : ''
  const reacts = m.reactions
    .map(
      (r) =>
        `<button data-react="${esc(r.emoji)}" class="${r.mine ? 'active' : ''}">${esc(r.emoji)} ${r.count}</button>`,
    )
    .join('')
  return `<div class="event${m.mine ? ' mine' : ''}${group ? ' grouped' : ''}" data-id="${esc(m.id)}">
    ${m.mine ? '' : group ? '<span class="space-avatar"></span>' : avatar(m.name, m.sender)}
    <div class="payload"><div class="bubble">
      ${!group && !m.mine ? `<strong dir="auto" title="${esc(m.sender)}">${esc(m.name)}</strong>` : ''}
      ${reply}${file || `<span dir="auto" class="message-text">${messageText(m)}</span>`}
      <span class="stamp">${m.edited ? '已编辑 ' : ''}${when(m.time, true) === '今天' ? when(m.time) : timeFormat.format(m.time || 0)}${state}</span>
    </div>${reacts ? `<div class="reacts">${reacts}</div>` : ''}</div>
    ${actions ? `<div class="msg-tools">${button('react', '添加回应', 'Laugh')}${button('reply', '回复', 'CornerUpLeft')}${button('copy', '复制', 'Copy')}${button('actions', '消息操作', 'Ellipsis')}</div>` : ''}
  </div>`
}
