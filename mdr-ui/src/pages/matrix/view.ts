import { iconSvg, type IconName } from '../../shared/icons'
import type { Message, RoomInfo } from './model'
import { isPicture } from './engine-media'
import { attachmentIcon, kindOf } from './expand'
import { networkIcon, networkName } from './networks'
import type { Network as NetworkId } from './networks-model'

export const icon = iconSvg

export const esc = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  )
export const button = (action: string, title: string, name: IconName, cls = '') =>
  `<button type="button" class="mdr-icon-btn ${cls}" data-act="${action}" title="${esc(title)}" aria-label="${esc(title)}">${icon(name)}</button>`

const page = (actions: string, body: string, status = '') => `<div class="mdr-app">
  <header class="mdr-topbar">
    <div class="mdr-topbar-group">
      ${button('home', '主页', 'home')}
      <h1 class="mdr-topbar-title">Matrix</h1>${status}
    </div>
    <div class="mdr-topbar-group">${actions}</div>
  </header>
  ${body}
</div>`

export function loginScreen(adding = false) {
  return page(
    button('networks', '支持的网络', 'map') + button('settings', '设置', 'settings'),
    `<main class="login">
      <form id="sign-in">
        <h2>${adding ? '添加账户' : '登录 Matrix'}</h2>
        <div class="server-title"><label for="homeserver">主服务器</label><button type="button" class="mdr-btn mdr-btn-sm" data-act="local" title="使用已部署的 MDR 本机网桥">本机网桥</button></div>
        <div class="field">${icon('dns')}<input id="homeserver" aria-label="主服务器" name="server" autocomplete="off" value="matrix.org" required spellcheck="false"></div>
        <fieldset class="by-password" hidden disabled>
          <label>用户名<div class="field">${icon('at')}<input aria-label="用户名" name="user" autocomplete="username" placeholder="用户名或完整 Matrix ID" required autocapitalize="none" spellcheck="false"></div></label>
          <label>密码<div class="field">${icon('key')}<input aria-label="密码" name="password" type="password" autocomplete="current-password" placeholder="输入密码" required>${button('reveal', '显示密码', 'eye')}</div></label>
        </fieldset>
        <div class="issue" role="alert" hidden></div>
        <div class="actions">
          <button type="button" class="mdr-btn" data-act="login-way">使用密码登录</button>
          <span class="spacer"></span>
          ${adding ? '<button type="button" class="mdr-btn mdr-btn-text" data-act="cancel-add">取消</button>' : ''}
          <button type="submit" class="mdr-btn mdr-btn-filled">继续</button>
        </div>
      </form>
      <div class="authorizing" role="status" hidden>
        <h2>在新标签页中登录</h2>
        <p>已打开 <b></b>。完成授权后会自动回到这里。</p>
        <div class="actions">
          <button type="button" class="mdr-btn" data-do="reopen">重新打开</button>
          <span class="spacer"></span>
          <button type="button" class="mdr-btn mdr-btn-text" data-do="cancel">取消</button>
        </div>
      </div>
    </main>`,
  )
}

export function workspace() {
  return page(
    button('global-search', '搜索消息 (Ctrl+Shift+F)', 'manageSearch') +
      button('saved', '收藏夹', 'bookmark') +
      button('networks', '网络与网桥', 'map') +
      button('trust', '设备与加密', 'shield') +
      button('prefs', '偏好设置', 'sliders') +
      '<button type="button" class="me" data-act="account" aria-label="我的账户"></button>',
    `<div class="chat-app">
      <aside class="inbox">
        <div class="inbox-bar">
          <div class="field search">${icon('search', 16)}<input id="find" type="search" autocomplete="off" placeholder="搜索会话" aria-label="搜索会话" spellcheck="false">${button('tips', '筛选语法', 'info')}</div>
          ${button('new', '新对话', 'compose')}
        </div>
        <div class="filters"><div class="chips"></div><button type="button" class="net-pick" data-act="filter-net" aria-label="按网络筛选" hidden></button></div>
        <div id="share" hidden><div>${icon('send', 16)} 选择接收会话${button('cancel-share', '取消分享', 'close')}</div><p></p></div>
        <div class="rooms"></div>
      </aside>
      <section class="conversation">
        <div class="blank">${icon('forum', 40)}<p>选择会话，或发起新对话</p><button type="button" class="mdr-btn mdr-btn-tonal" data-act="new">${icon('plus', 16)}新对话</button></div>
        <section id="chat" hidden>
          <header class="room-top"></header>
          <div id="within" class="field" hidden>${icon('search', 16)}
            <input type="search" autocomplete="off" placeholder="搜索已加载消息，支持 from:、has:file" aria-label="搜索已加载消息">
            <small></small>${button('prev', '上一条', 'chevronUp')}${button('next', '下一条', 'chevronDown')}${button('end-search', '关闭搜索', 'close')}
          </div>
          <div id="stream" tabindex="0"><div class="history"></div></div>
          <div class="bottom">${button('bottom', '跳到最新消息', 'arrowDown')}</div>
          <footer id="composer">
            <div class="replying" hidden></div>
            <div class="staged" hidden></div>
            <div class="compose-line">
              <input type="file" id="files" multiple hidden>
              ${button('file', '发送附件', 'attach')}
              <textarea rows="1" maxlength="16000" placeholder="输入消息…" aria-label="输入消息"></textarea>
              ${button('emoji', '插入表情', 'mood')}
              ${button('voice', '录制语音消息', 'mic')}
              ${button('send', '发送消息', 'send', 'send')}
            </div>
          </footer>
          <div class="invite" hidden>收到房间邀请<span class="spacer"></span><button type="button" data-act="decline" class="mdr-btn mdr-btn-text">拒绝</button><button type="button" data-act="join" class="mdr-btn mdr-btn-filled">加入</button></div>
        </section>
      </section>
      <div class="popup" hidden></div>
    </div>`,
    '<span class="status mdr-pill"></span>',
  )
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' })
export const when = (t: number, day = false) => {
  if (!t || !Number.isFinite(new Date(t).valueOf())) return ''
  const today = new Date().setHours(0, 0, 0, 0)
  if (!day && t >= today) return timeFormat.format(t)
  return t >= today ? '今天' : t >= today - 86400000 ? '昨天' : dateFormat.format(t)
}
export function avatar(name: string, id: string, mxc?: string) {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const short = name.replace(/^[@#!\s]+/, '').trim()
  const initial = /^[a-z]/i.test(short) ? short.slice(0, 2).toUpperCase() : [...short][0] || '#'
  // Hues turn away from the browser accent and keep its tone and chroma.
  return `<span class="avatar hue-${hash % 7}"${mxc ? ' data-mxc="' + esc(mxc) + '"' : ''}>${esc(initial)}</span>`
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
        : r.preview
  return `<button class="room${selected ? ' selected' : ''}" data-room="${esc(r.id)}" data-owner="${esc(owner)}">
    <span class="portrait">${avatar(r.name, r.id, r.avatar)}${network === 'matrix' ? '' : `<i title="${esc(networkName(network))}">${networkIcon(network)}</i>`}</span>
    <span class="lines"><span class="subject"><b dir="auto">${esc(r.name)}</b>${r.encrypted ? icon('lock', 12) : ''}<time>${when(r.time)}</time></span>
    <span class="subtitle">${ownerLabel ? '<small class="owner-tag" title="' + esc(owner) + '">' + esc(ownerLabel) + '</small>' : ''}<span dir="auto" class="${r.typing || r.invite || draft ? 'accent' : ''}">${esc(teaser)}</span>
    ${r.unread ? `<em class="${r.mentions ? 'mention' : ''}">${r.unread > 99 ? '99+' : esc(r.unread)}</em>` : pinned ? icon('pin', 13) : ''}</span></span>
  </button>`
}

export function roomHeader(r: RoomInfo, network: NetworkId, pinned: boolean, owner = '') {
  const line = r.typing ? r.typing + ' 正在输入…' : owner
  return `${button('back', '返回会话', 'arrowBack', 'compact')}${avatar(r.name, r.id, r.avatar)}
    <button class="identity" data-act="details" title="会话信息"><span class="subject"><b dir="auto">${esc(r.name)}</b>${r.encrypted ? icon('lock', 13) : ''}${network === 'matrix' ? '' : `<i title="${esc(networkName(network))}">${networkIcon(network)}</i>`}</span>
    ${line ? `<small class="${r.typing ? 'accent' : ''}">${esc(line)}</small>` : ''}</button>
    ${button('search', '查找消息', 'search')}${button('room-files', '会话文件', 'folder', 'wide')}${button('pin', pinned ? '取消置顶' : '置顶会话', pinned ? 'pinOff' : 'pin', 'wide')}
    ${button('details', '会话信息', 'moreVert')}`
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

export function fileSize(size: number) {
  if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + ' MB'
  if (size >= 1024) return Math.ceil(size / 1024) + ' KB'
  return size ? size + ' B' : ''
}

function fileCard(file: NonNullable<Message['file']>) {
  const kind = kindOf(file)
  const label = `${icon(attachmentIcon(file), 24)}<span><b>${esc(file.name)}</b>${kind === 'audio' ? '' : `<small>${fileSize(file.size)}</small>`}</span>`
  return `<div class="file-item">${
    kind
      ? `<button data-act="expand" aria-expanded="false">${label}${icon('chevronDown', 16)}</button>${button('download', '下载', 'download')}`
      : `<button data-act="download" title="下载">${label}${icon('download', 17)}</button>`
  }</div>`
}

export function message(m: Message, previous?: Message) {
  const group = previous && previous.sender === m.sender && m.time - previous.time < 180000
  const actions =
    m.status !== 'locked' && m.status !== 'deleted' && m.status !== 'sending' && m.status !== 'failed'
  const state =
    m.status === 'failed'
      ? `<button class="retry" data-act="retry">${icon('refresh', 14)} 重试</button>`
      : m.status === 'locked'
        ? button('trust', '设备与加密', 'lock')
        : m.mine
          ? icon(m.status === 'sending' ? 'schedule' : m.status === 'read' ? 'doneAll' : 'check', 14)
          : ''
  const reply = m.reply
    ? `<button class="quote" data-jump="${esc(m.reply.id)}"><b>${esc(m.reply.name)}</b><span>${esc(m.reply.body)}</span></button>`
    : ''
  const picture = m.file && isPicture(m.file.type)
  const file = picture
    ? `<button class="picture" data-act="view" aria-label="放大 ${esc(m.file!.name)}">${icon('image', 28)}<span class="expand">${icon('expand', 16)}</span></button>`
    : m.file
      ? fileCard(m.file)
      : ''
  const reacts = m.reactions
    .map(
      (r) =>
        `<button data-react="${esc(r.emoji)}" class="${r.mine ? 'active' : ''}">${esc(r.emoji)} ${r.count}</button>`,
    )
    .join('')
  return `<div class="event${m.mine ? ' mine' : ''}${group ? ' grouped' : ''}" data-id="${esc(m.id)}">
    ${m.mine ? '' : group ? '<span class="space-avatar"></span>' : avatar(m.name, m.sender, m.avatar)}
    <div class="payload"><div class="bubble${picture ? ' with-picture' : ''}">
      ${!group && !m.mine ? `<strong dir="auto" title="${esc(m.sender)}">${esc(m.name)}</strong>` : ''}
      ${reply}${file || `<span dir="auto" class="message-text">${messageText(m)}</span>`}
      <span class="stamp">${m.edited ? '已编辑 ' : ''}${when(m.time, true) === '今天' ? when(m.time) : timeFormat.format(m.time || 0)}${state}</span>
    </div>${reacts ? `<div class="reacts">${reacts}</div>` : ''}</div>
    ${actions ? `<div class="msg-tools">${button('react', '添加回应', 'addReaction')}${button('reply', '回复', 'reply')}${button('copy', '复制', 'copy')}${button('actions', '消息操作', 'moreVert')}</div>` : ''}
  </div>`
}
