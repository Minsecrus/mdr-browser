import type { MatrixEngine, Message, RoomInfo } from './engine'
import { findOAuth, type OAuthServer } from './engine-oauth'
import { Accounts, type Account } from './accounts'
import { openAccounts } from './accounts-ui'
import { attachLibrary } from './library'
import { recordVoice, playVoice, closeVoice } from './voice'
import { canPlayAudio, isPicture } from './engine-media'
import { History } from './history'
import { hasContent, Unsent, type Draft } from './outbox'
import { copyPicture, forgetLocal, localPicture, showPicture } from './pictures'
import { followAppearance, openPage, setRunning, takeDraft, updateUnread } from './native'
import { applyAppearance, type Appearance } from '../../shared/appearance'
import { attachTrust } from './trust'
import { filterMessages } from './filters'
import { openNetworks, networkOf, networkName, networkIcon } from './networks'
import { avatar, button, esc, fileSize, icon, loginScreen, message, roomHeader, tile, when, workspace } from './view'
import {
  download,
  errorText,
  formDialog,
  menu,
  modal,
  option,
  roomInfo,
  startChat,
  tips,
  toggle,
  viewPicture,
} from './dialogs'
import './style.css'

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!
const app = $('#app')
const accounts = new Accounts(sync, notify)
let engine: MatrixEngine
let library: ReturnType<typeof attachLibrary> | undefined
let trust: ReturnType<typeof attachTrust> | undefined
let signIn: AbortController | undefined
let current = '',
  filter = '',
  platform = '',
  browserDraft = '',
  forwarding = '',
  ready = false
let rooms: RoomInfo[] = [],
  events: Message[] = []
let unread = -1,
  noticeTimer = 0,
  nextTyping = 0,
  refreshQueued = false
let searchHits: Message[] = [],
  cursor = 0
let user: Account
let drafts: Account['drafts']
let pins: Account['pins']
let nearPictures: IntersectionObserver | undefined
let timeline: History | undefined
const rendered = new WeakMap<HTMLElement, string>()
let streamResize: ResizeObserver | undefined
const input = () => $<HTMLTextAreaElement>('textarea')
const pref = (id: string) => 'matrix.' + id
const readPref = (key: string) => localStorage.getItem(pref(key))
const setPref = (key: string, value: string) => localStorage.setItem(pref(key), value)
let look: Appearance = { theme: null }
const setLook = (next: Appearance = {}) => applyAppearance((look = { ...look, ...next }))
// An asynchronous join or room creation can finish after the account changed.
const openFor = (owner: MatrixEngine) => (id: string) => {
  if (ready && owner === engine) openRoom(id)
}
const networks = () => openNetworks(ready && engine?.client ? engine : null, openFor(engine), notify)
const openTrust = () => trust?.open()
const selected = () => rooms.find((r) => r.id === current)
const chatDraft = (): Draft => drafts.get(current) ?? { text: '' }
const searchInput = () => $<HTMLInputElement>('#within input')
const nearEnd = (s: HTMLElement) => s.scrollHeight - s.clientHeight - s.scrollTop < 80

function notify(text: string) {
  const el = $('#notice')
  el.hidden = false
  el.textContent = text
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => (el.hidden = true), 3500)
}
function run(p: Promise<unknown>) {
  void p.catch((e) => notify(errorText(e)))
}
function detach() {
  if (ready) stopTyping()
  // A Matrix forward belongs to the sending account. Only an explicit
  // browser share can follow the user to a different signed-in account.
  forwarding = ''
  signIn?.abort()
  closeVoice()
  library?.destroy()
  trust?.destroy()
  library = trust = undefined
  streamResize?.disconnect()
  nearPictures?.disconnect()
  timeline?.clear()
  current = ''
  rooms = []
  events = []
  searchHits = []
  ready = false
}
function usePassword(on: boolean) {
  const fields = $<HTMLFieldSetElement>('.by-password')
  fields.hidden = fields.disabled = !on
  $('#sign-in [type=submit]').textContent = on ? '登录' : '继续'
  $('[data-act=login-way]').textContent = on ? '使用网页登录' : '使用密码登录'
}
function login(error?: string) {
  detach()
  setRunning(accounts.sessions.size > 0)
  app.innerHTML = loginScreen(accounts.sessions.size > 0)
  const form = $<HTMLFormElement>('#sign-in')
  const issue = $('.issue')
  const show = (e: string) => {
    issue.hidden = false
    issue.textContent = e
  }
  if (error) {
    show(error)
    void updateUnread(0, false)
  }
  for (const id of accounts.unavailable.keys()) {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'mdr-btn unavailable'
    remove.textContent = '移除无法恢复的登录 ' + id
    remove.onclick = () => {
      if (form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled) return
      formDialog(
        '移除本机登录？',
        '',
        '',
        '移除登录',
        async () => {
          await accounts.discard(id)
          remove.remove()
          if (!accounts.unavailable.size) issue.hidden = true
          notify('已移除本机登录，请重新登录并验证设备')
        },
        '<p class="logout-id">' +
          esc(id) +
          '</p><p>移除后会清除该账户的本机设备密钥和收藏。若只是暂时无法连接，请先重启浏览器。请确认另有可用的已验证设备或密钥备份。</p>',
      )
    }
    issue.before(remove)
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    const b = form.querySelector<HTMLButtonElement>('[type=submit]')!
    if (b.disabled) return
    const data = new FormData(form)
    const field = (name: string) => String(data.get(name))
    const byPassword = data.has('password')
    const { signal } = (signIn = new AbortController())
    issue.hidden = true
    b.disabled = true
    b.textContent = '正在连接…'
    try {
      const target = byPassword ? null : await findOAuth(field('server'))
      signal.throwIfAborted()
      if (target) {
        waitForBrowser(target)
        enter(await accounts.add((engine) => engine.authorize(target, signal)))
      } else if (byPassword) {
        const account = await accounts.add((engine) =>
          engine.login(field('server'), field('user'), field('password')),
        )
        form.reset()
        enter(account)
      } else {
        // An older homeserver without a sign-in page of its own.
        restore(true)
        $('[name=user]').focus()
      }
    } catch (err) {
      if (signal.aborted) return
      restore(byPassword)
      show(errorText(err))
    }
  }
  const authorizing = $('.authorizing')
  const restore = (byPassword: boolean) => {
    authorizing.hidden = true
    form.hidden = false
    form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled = false
    usePassword(byPassword)
  }
  const waitForBrowser = ({ metadata }: OAuthServer) => {
    authorizing.querySelector('b')!.textContent = new URL(metadata.authorization_endpoint).host
    form.hidden = true
    authorizing.hidden = false
  }
  authorizing.onclick = (e) => {
    const action = (e.target as Element).closest<HTMLElement>('[data-do]')?.dataset.do
    if (!action) return
    signIn?.abort()
    restore(false)
    if (action === 'reopen') form.requestSubmit()
  }
  if (browserDraft) notify('登录后选择要分享的会话')
}

function enter(account: Account) {
  if (!account.engine.client) return
  detach()
  user = account
  engine = account.engine
  drafts = account.drafts
  pins = account.pins
  setPref('active', engine.userId)
  setRunning(true)
  filter = platform = ''
  app.innerHTML = workspace()
  trust = attachTrust(account.engine.client, notify)
  library = attachLibrary(engine, {
    notify,
    openFile,
    getEngines: () => Array.from(accounts.sessions.values(), (a) => a.engine),
    openAt: (roomId, messageId, owner = account.engine) => {
      const target = accounts.sessions.get(owner.userId)
      if (!target) return
      if (engine !== owner) enter(target)
      openRoom(roomId)
      jump(messageId)
    },
  })
  ready = true
  const me = engine.userId.split(':')[0]
  $('.me').innerHTML = avatar(me, engine.userId)
  $('.me').title = engine.userId
  $('#find').oninput = renderList
  searchInput().oninput = () => search(true)
  const stream = $('#stream')
  const bottom = $('.bottom')
  streamResize = new ResizeObserver(() => {
    if (!current || !stream.clientHeight) return
    if (bottom.hidden) stream.scrollTop = stream.scrollHeight
    bottom.hidden = nearEnd(stream)
  })
  streamResize.observe(stream)
  streamResize.observe($('.history'))
  timeline = new History($('.history'))
  nearPictures = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        const m = isIntersecting && messageOf(target)
        if (!m) continue
        nearPictures!.unobserve(target)
        if (target.matches('[data-mxc]')) {
          showAvatar(target as HTMLElement, account)
          continue
        }
        void account.pictures.load(current, m).then((news) => {
          if (news && user === account) showPictures()
        })
      }
    },
    { root: stream, rootMargin: '600px 0px' },
  )
  stream.onscroll = () => {
    bottom.hidden = nearEnd(stream)
    markRead()
  }
  const editor = input()
  editor.oninput = () => {
    drafts.set(current, { ...chatDraft(), text: editor.value })
    updateSendButton()
    const now = Date.now()
    if (now > nextTyping && editor.value && readPref('typing') !== 'off') {
      nextTyping = now + 4500
      void engine.typing(current, true).catch(() => {})
    } else if (!editor.value) stopTyping()
  }
  editor.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      run(send())
    }
  }
  editor.onpaste = (e) => {
    // Office programs add a picture of copied text. The text is meant then.
    const data = e.clipboardData
    if (!data?.files.length || data.getData('text/plain')) return
    e.preventDefault()
    stage(data.files)
  }
  const picker = $<HTMLInputElement>('#files')
  picker.onchange = () => {
    if (picker.files) stage(picker.files)
    picker.value = ''
  }
  $('#chat').ondragover = (e) => e.preventDefault()
  $('#chat').ondrop = (e) => {
    e.preventDefault()
    if (e.dataTransfer) stage(e.dataTransfer.files)
  }
  sync()
  showShare()
}
function manageAccounts() {
  openAccounts({
    accounts: accounts.summary(engine),
    combined: accounts.combined,
    activate: (id) => {
      const target = accounts.sessions.get(id)
      if (target) enter(target)
    },
    add: () => login(),
    logout,
    setCombined: (value) => {
      accounts.combined = value
      setPref('combined', value ? 'on' : 'off')
      renderList()
    },
  })
}
function logout(accountId = engine.userId) {
  formDialog(
    '退出账户',
    '',
    '',
    '退出登录',
    async () => {
      const active = engine.userId === accountId
      if (active) detach()
      try {
        await accounts.remove(accountId)
      } catch (e) {
        if (active && engine.client) enter(accounts.sessions.get(accountId)!)
        throw e
      }
      unread = -1
      if (!active) return sync()
      browserDraft = ''
      const next = accounts.first()
      if (next) return enter(next)
      localStorage.removeItem(pref('active'))
      document.title = 'Matrix · mdr'
      void updateUnread(0, false)
      login()
    },
    '<p class="logout-id">' +
      esc(accountId) +
      '</p><p>本机上这个账户的登录信息、草稿、收藏和设备密钥将被清除。请先确认已有其他已验证设备或可用的密钥备份，否则可能无法恢复历史消息。</p>',
  )
}

function sync() {
  if (!ready || !engine.client) return
  rooms = engine.rooms()
  const summary = accounts.summary(engine)
  const total = summary.reduce((n, r) => n + r.unread, 0)
  if (summary.some((a) => a.status === '在线') && unread !== total) {
    const alert = unread >= 0 && total > unread && readPref('alerts') === 'on' && !document.hasFocus()
    unread = total
    void updateUnread(total, alert)
    document.title = (total ? '(' + total + ') ' : '') + 'Matrix · mdr'
  }
  $('.status').textContent = engine.status
  $('.status').classList.toggle('online', engine.status === '在线')
  library?.refresh()
  renderList()
  const room = selected()
  if (!room && current) back()
  else if (room) renderRoom(room)
}

const draftTeaser = (draft?: Draft) =>
  draft?.text || draft?.files?.map((file) => file.name).join('、') || ''

function renderList() {
  if (!ready) return
  const query = $<HTMLInputElement>('#find').value
  const { counts: keys, items, total } = accounts.list(engine, filter, query)
  if (platform && !keys.has(platform as ReturnType<typeof networkOf>)) platform = ''
  const picker = $('.net-pick')
  picker.hidden = keys.size <= 1 && !platform
  picker.title = platform ? networkName(platform) : '按网络筛选'
  picker.innerHTML = (platform ? networkIcon(platform) : icon('filter', 17)) + icon('chevronDown', 12)
  picker.setAttribute('aria-pressed', String(!!platform))
  const chips = [
    ['', '全部'],
    ['is:unread', '未读'],
    ['is:dm', '私聊'],
    ['is:group', '群聊'],
  ]

  const chipsHTML = chips
    .map(
      ([key, title]) => `<button type="button" class="mdr-chip" aria-pressed="${key === filter}" data-chip="${key}">${title}</button>`,
    )
    .join('')
  if ($('.chips').innerHTML !== chipsHTML) $('.chips').innerHTML = chipsHTML
  const showOwner = accounts.sessions.size > 1 && accounts.combined
  const shown = platform ? items.filter((r) => r.network === platform) : items
  const list = $('.rooms')
  const html = shown
    .map(({ room: r, account, network, pinned }) =>
      tile(
        r,
        account.engine === engine && r.id === current,
        pinned,
        network,
        draftTeaser(account.drafts.get(r.id)),
        account.engine.userId,
        showOwner ? accounts.label(account.engine.userId) : '',
      ),
    )
    .join('')
  renderWithAvatars(
    list,
    html ||
      `<div class="empty">${icon('forum', 28)}${total ? '没有符合条件的会话' : engine.status === '在线' ? '点右上角开始新对话' : '正在同步会话…'}</div>`,
  )
}

function chooseNetwork() {
  const { counts, total } = accounts.list(engine)
  const items = [['', total] as const, ...counts.entries()]
  const dialog = modal(
    '按网络筛选',
    items
      .map(
        ([key, n]) =>
          `<button class="option by-net" data-net="${esc(key)}">${key ? networkIcon(key) : icon('filter', 22)}<span>${key ? esc(networkName(key)) : '所有网络'}</span><small>${n}</small>${platform === key ? icon('check', 16) : ''}</button>`,
      )
      .join(''),
  )
  dialog.querySelectorAll<HTMLButtonElement>('[data-net]').forEach(
    (b) =>
      (b.onclick = () => {
        platform = b.dataset.net ?? ''
        dialog.close()
        renderList()
      }),
  )
}
function renderWithAvatars(scope: HTMLElement, html: string) {
  // Preserve focus and decoded avatars during unrelated receipt / typing events.
  if (rendered.get(scope) === html) return
  rendered.set(scope, html)
  const old = scope.scrollTop
  scope.innerHTML = html
  scope.scrollTop = old
  scope.querySelectorAll<HTMLElement>('[data-mxc]').forEach((node, i) => {
    const owner = accounts.sessions.get(
      node.closest<HTMLElement>('[data-owner]')?.dataset.owner ?? engine.userId,
    )
    if (owner && (i < 128 || owner.avatars.has(node.dataset.mxc!))) showAvatar(node, owner)
  })
}
function showAvatar(node: HTMLElement, owner: Account) {
  void owner.avatar(node.dataset.mxc!).then((url) => {
    if (!url || !node.isConnected) return
    const img = new Image()
    img.alt = ''
    img.src = url
    node.replaceChildren(img)
  })
}
function showShare() {
  if (!ready) return
  const share = forwarding || browserDraft
  $('#share').hidden = !share
  $('#share p').textContent = share
  if (share) {
    $('.chat-app').classList.remove('reading')
    filter = platform = ''
    $<HTMLInputElement>('#find').value = ''
    renderList()
  }
}
let checking = false
async function checkDraft() {
  if (checking) {
    refreshQueued = true
    return
  }
  checking = true
  try {
    const incoming = await takeDraft()
    if (incoming) {
      browserDraft = browserDraft ? browserDraft + '\n\n' + incoming : incoming
      showShare()
      if (!ready) notify('请登录后选择接收会话')
    }
  } finally {
    checking = false
    if (refreshQueued) {
      refreshQueued = false
      run(checkDraft())
    }
  }
}
function openRoom(id: string) {
  closeVoice()
  stopTyping()
  $('.popup').hidden = true
  rooms = engine.rooms()
  const r = rooms.find((r) => r.id === id)
  if (!r) {
    notify('正在同步会话，请稍后重试')
    return
  }
  current = id
  $('#within').hidden = true
  searchInput().value = ''
  searchHits = []
  $('.chat-app').classList.add('reading')
  $('#chat').hidden = false
  $('.blank').hidden = true
  const share = forwarding || browserDraft
  if (share && !r.invite) {
    const draft = chatDraft()
    if (share.length + draft.text.length + 2 > 16000) notify('分享内容过长，请先缩短草稿')
    else {
      drafts.set(id, { ...draft, text: [draft.text, share].filter(Boolean).join('\n\n') })
      clearShare()
      showShare()
      notify('已放入草稿，确认后再发送')
    }
  }
  user.pictures.retryBroken()
  renderList()
  updateDraft()
  renderRoom(r, true)
  if (!r.invite && innerWidth > 680) input().focus()
}
function clearShare() {
  if (forwarding) forwarding = ''
  else browserDraft = ''
}
function renderRoom(r: RoomInfo, reset = false) {
  const top = $('.room-top')
  renderWithAvatars(
    top,
    roomHeader(
      r,
      networkOf(engine, current),
      pins.has(current),
      accounts.sessions.size > 1 ? engine.userId : '',
    ),
  )
  $('#composer').hidden = r.invite
  $('.invite').hidden = !r.invite
  const stream = $('#stream')
  const keep = nearEnd(stream)
  const height = stream.scrollHeight
  const y = stream.scrollTop
  const first = events[0]?.id
  const next = [...engine.messages(r.id), ...user.outbox.messages(r.id)]
  if (!reset && JSON.stringify(next) === JSON.stringify(events)) return
  events = next
  let previous: Message | undefined
  const parts: [string, string][] = r.invite
    ? []
    : [['earlier', '<button class="earlier" data-act="history">查看更早消息</button>']]
  for (const m of events) {
    const newDay = !previous || new Date(previous.time).toDateString() !== new Date(m.time).toDateString()
    if (newDay) parts.push(['day ' + m.id, `<div class="day">${esc(when(m.time, true))}</div>`])
    parts.push([m.id, message(m, newDay ? undefined : previous)])
    previous = m
  }
  if (reset) timeline!.clear()
  timeline!.render(parts)
  showPictures()
  showSenders()
  if (reset || keep) stream.scrollTop = stream.scrollHeight
  else if (first && events.findIndex((m) => m.id === first) > 0)
    stream.scrollTop = y + stream.scrollHeight - height
  else stream.scrollTop = y
  $('.bottom').hidden = nearEnd(stream)
  if (!$('#within').hidden) search(false)
  markRead()
}
function messageOf(el: Element) {
  const id = el.closest<HTMLElement>('[data-id]')?.dataset.id
  return id ? events.find((m) => m.id === id) : undefined
}
function showPictures() {
  document.querySelectorAll<HTMLElement>('.history .picture').forEach((slot) => {
    const file = !slot.querySelector('img') && messageOf(slot)?.file
    if (!file) return
    const image = user.pictures.get(file)
    showPicture(slot, file, image)
    if (!image) nearPictures?.observe(slot)
  })
}
function showSenders() {
  document.querySelectorAll<HTMLElement>('.history [data-mxc]:not(:has(img))').forEach((node) => {
    if (user.avatars.has(node.dataset.mxc!)) showAvatar(node, user)
    else nearPictures?.observe(node)
  })
}
async function expand(m: Message) {
  const room = current
  const owner = engine
  const file = m.file!
  // Stay with this message instead of following the end of the conversation.
  $('.bottom').hidden = false
  await timeline!.toggle(m.id, file, async () => file.local ?? owner.media(room, m.id))
  if (owner !== engine || room !== current) return
  document.querySelector(`.event[data-id="${CSS.escape(m.id)}"]`)?.scrollIntoView({ block: 'nearest' })
  $('.bottom').hidden = nearEnd($('#stream'))
}
function markRead() {
  if (
    !ready ||
    !current ||
    selected()?.invite ||
    !document.hasFocus() ||
    document.hidden ||
    !nearEnd($('#stream'))
  )
    return
  if (!$('.chat-app').classList.contains('reading') && innerWidth <= 680) return
  void engine.read(current).catch(() => {})
}
function back() {
  closeVoice()
  stopTyping()
  $('.popup').hidden = true
  current = ''
  events = []
  $('.chat-app').classList.remove('reading')
  $('#chat').hidden = true
  $('.blank').hidden = false
  timeline?.clear()
  renderList()
}
function stopTyping() {
  if (current && nextTyping) void engine.typing(current, false).catch(() => {})
  nextTyping = 0
}
function updateSendButton() {
  $<HTMLButtonElement>('[data-act=send]').disabled = !hasContent(chatDraft())
}
function updateDraft() {
  const draft = chatDraft()
  input().value = draft.text
  const reply = $('.replying')
  reply.hidden = !draft.reply
  reply.innerHTML = draft.reply
    ? `<div><b>回复 ${esc(draft.reply.name)}</b><span>${esc(draft.reply.body)}</span></div>${button('cancel-reply', '取消回复', 'close')}`
    : ''
  const staged = $('.staged')
  const files = draft.files ?? []
  staged.hidden = !files.length
  staged.replaceChildren(
    ...files.map((file, i) => {
      const item = document.createElement('div')
      const picture = isPicture(file.type)
      item.title = file.name + ' · ' + fileSize(file.size)
      item.className = picture ? 'staged-picture' : ''
      item.innerHTML =
        (picture ? '' : icon('file', 20) + `<b>${esc(file.name)}</b>`) + button('unstage', '移除 ' + file.name, 'close')
      item.dataset.index = String(i)
      if (picture) item.prepend(localPicture(file))
      return item
    }),
  )
  updateSendButton()
}
function stage(added: Iterable<File>) {
  const room = selected()
  if (!room || room.invite) return
  const files = [...added].filter((file) => {
    if (file.size && file.size <= 32 * 1024 * 1024) return true
    notify(file.size ? '附件不能超过 32 MiB' : '无法发送空文件或文件夹')
    return false
  })
  if (!files.length) return
  const draft = chatDraft()
  drafts.set(current, { ...draft, files: [...(draft.files ?? []), ...files] })
  updateDraft()
  input().focus()
}
function unstage(index: number) {
  const draft = chatDraft()
  const files = draft.files?.filter((_, i) => i !== index)
  const removed = draft.files?.[index]
  if (removed) forgetLocal(removed)
  drafts.set(current, { ...draft, files })
  updateDraft()
  input().focus()
}
function setReply(value?: Message) {
  drafts.set(current, { ...chatDraft(), reply: value })
  updateDraft()
  input().focus()
}
async function send() {
  const id = current
  const from = user
  const draft = chatDraft()
  if (!id || !hasContent(draft)) return
  stopTyping()
  drafts.delete(id)
  updateDraft()
  input().focus()
  const sent = from.outbox.send(id, draft)
  $('#stream').scrollTop = $('#stream').scrollHeight
  $('.bottom').hidden = true
  try {
    await sent
  } catch (e) {
    if (!(e instanceof Unsent)) throw e
    // Put back what is left, before anything written since.
    const { text, reply, files = [] } = e.draft
    const now = from.drafts.get(id)
    if (from.engine.client && (text || files.length)) {
      from.drafts.set(id, {
        text: [text, now?.text].filter(Boolean).join('\n\n'),
        reply: now?.reply ?? reply,
        files: [...files, ...(now?.files ?? [])],
      })
      if (from === user && id === current) updateDraft()
    }
    throw e.reason
  }
}
function voice() {
  const room = selected(),
    owner = engine,
    reply = chatDraft().reply?.id
  if (!room || room.invite) return
  recordVoice(async (file) => {
    if (owner !== engine || current !== room.id) throw new Error('会话已更改')
    await owner.sendFile(room.id, file, reply)
    if (owner === engine && current === room.id) setReply()
  })
}
function openFile(roomId: string, m: Message, owner = engine) {
  if (!m.file) return
  const file = m.file
  const load = async () => file.local ?? owner.media(roomId, m.id)
  if (canPlayAudio(file)) playVoice(file, load)
  else if (isPicture(file.type)) viewPicture(file.name, accounts.sessions.get(owner.userId)?.pictures.get(file), load)
  else run(load().then((blob) => download(blob, file.name)))
}
function togglePin() {
  if (pins.has(current)) pins.delete(current)
  else pins.add(current)
  setPref('pins.' + engine.userId, JSON.stringify([...pins]))
  sync()
}
function jump(id: string) {
  const found = Array.from(document.querySelectorAll<HTMLElement>('.event')).find((e) => e.dataset.id === id)
  if (!found) {
    notify('请先加载较早的消息')
    return
  }
  found.scrollIntoView({ block: 'center', behavior: 'smooth' })
  found.classList.remove('highlight')
  requestAnimationFrame(() => found.classList.add('highlight'))
}
function search(reset: boolean, step = 0) {
  const q = searchInput().value.trim()
  searchHits = q ? filterMessages(events, q) : []
  cursor = reset ? searchHits.length - 1 : (cursor + step + searchHits.length) % (searchHits.length || 1)
  $('#within small').textContent = q
    ? searchHits.length
      ? cursor + 1 + ' / ' + searchHits.length
      : '无结果'
    : ''
  if ((reset || step) && searchHits.length) jump(searchHits[cursor].id)
}
function toggleSearch(show: boolean) {
  $('#within').hidden = !show
  if (show) searchInput().focus()
  else {
    searchInput().value = ''
    input().focus()
  }
}
function preferences() {
  const alerts = readPref('alerts') === 'on'
  const typing = readPref('typing') !== 'off'
  menu(
    '偏好设置',
    option('look', 'palette', '主题与字体') +
      toggle('alerts', 'notifications', '桌面消息提醒', alerts) +
      toggle('typing', 'edit', '让对方看到我正在输入', typing),
    { look: () => run(openPage('settings')) },
  ).addEventListener('click', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-toggle]')
    if (!el) return
    const on = el.getAttribute('aria-checked') !== 'true'
    el.setAttribute('aria-checked', String(on))
    if (el.dataset.toggle === 'typing') stopTyping()
    setPref(el.dataset.toggle!, on ? 'on' : 'off')
  })
}
function account() {
  menu(
    '我的账户',
    `<div class="card-id">${avatar(engine.userId, engine.userId)}<div><b>${esc(engine.userId)}</b></div></div>` +
      option('accounts', 'manageAccounts', '管理账户') +
      option('saved', 'bookmark', '收藏夹') +
      option('net', 'map', '网络与网桥') +
      option('trust', 'shield', '设备与加密') +
      option('prefs', 'sliders', '偏好设置') +
      option('out', 'logout', '退出登录'),
    {
      accounts: manageAccounts,
      saved: () => library?.openSaved(),
      net: networks,
      trust: openTrust,
      prefs: preferences,
      out: () => logout(),
    },
  )
}
function picker(el: HTMLElement, id?: string) {
  const pop = $('.popup')
  const choices = '👍 ❤️ 😂 😮 😢 🙏 🎉 🔥 👏 😍 👀 😊 🤔 🫶 😅 💡 🤝 👌 🚀 ✅'
  pop.innerHTML = choices
    .split(' ')
    .slice(0, id ? 10 : 20)
    .map((t) => `<button data-char="${t}">${t}</button>`)
    .join('')
  pop.hidden = false
  const rect = el.getBoundingClientRect()
  pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 10, rect.left - 75)) + 'px'
  pop.style.top =
    (rect.top > pop.offsetHeight + 10 ? rect.top - pop.offsetHeight - 5 : rect.bottom + 5) + 'px'
  pop.onclick = (e) => {
    const emoji = (e.target as HTMLElement).closest<HTMLElement>('[data-char]')?.dataset.char
    if (!emoji) return
    if (id) run(engine.react(current, id, emoji))
    else {
      const editor = input()
      editor.setRangeText(emoji, editor.selectionStart, editor.selectionEnd, 'end')
      editor.dispatchEvent(new Event('input'))
      editor.focus()
    }
    pop.hidden = true
  }
}

function copyMessage(m: Message) {
  const owner = engine
  const room = current
  const copied =
    m.file && isPicture(m.file.type)
      ? copyPicture(() => owner.media(room, m.id))
      : navigator.clipboard.writeText(m.file?.name ?? m.body)
  run(copied.then(() => notify('已复制')))
}

app.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement
  if (!ready || target.closest('a,button:not(.picture),.expanded') || !window.getSelection()?.isCollapsed) return
  const bubble = target.closest('.bubble')
  const id = bubble?.closest<HTMLElement>('[data-id]')?.dataset.id
  const m = events.find((event) => event.id === id)
  if (!m || !['sent', 'read'].includes(m.status)) return
  e.preventDefault()
  messageActions(m)
})

function messageActions(m: Message) {
  $('.popup').hidden = true
  const source = current,
    owner = engine
  const forward = !m.file && !!m.body.trim()
  const saved = library?.isSaved(source, m)
  menu(
    '消息操作',
    option('reply', 'reply', '回复') +
      option('copy', 'copy', !m.file ? '复制文字' : isPicture(m.file.type) ? '复制图片' : '复制文件名') +
      option('save', saved ? 'bookmarkFilled' : 'bookmark', saved ? '取消收藏' : '收藏消息') +
      (m.canEdit ? option('edit', 'edit', '编辑消息') : '') +
      (m.canRedact ? option('redact', 'trash', '撤回消息') : '') +
      (forward ? option('forward', 'forward', '转发文字') : ''),
    {
      reply: () => {
        if (current === source) setReply(m)
      },
      copy: () => copyMessage(m),
      save: () => library?.toggle(source, m),
      edit: () => {
        const dialog = formDialog(
          '编辑消息',
          '',
          '',
          '保存修改',
          async () => {
            const text = field.value.trim()
            if (!text) throw new Error('消息不能为空')
            if (text !== m.body) await owner.edit(source, m.id, text)
          },
          '<textarea class="edit-body" maxlength="16000" aria-label="编辑消息" rows="4" required></textarea>',
        )
        const field = dialog.querySelector('textarea')!
        field.value = m.body
        field.focus()
      },
      redact: () =>
        formDialog(
          '撤回这条消息？',
          '',
          '',
          '确认撤回',
          async () => {
            await owner.redact(source, m.id)
          },
        ),
      forward: () => {
        if (forwarding || browserDraft) return notify('请先完成或取消待分享的内容')
        if (m.body.length > 16000) return notify('文字太长，请选取部分内容复制')
        forwarding = m.body
        showShare()
        $('#find').focus()
      },
    },
  )
}

app.addEventListener('click', (e) => {
  const el = (e.target as Element).closest<HTMLElement>('button')
  if (ready && !(e.target as HTMLElement).closest('.popup')) $('.popup').hidden = true
  if (!el) return
  const { act, room, chip, react, jump: target } = el.dataset
  if (act === 'cancel-add') {
    if (!$<HTMLButtonElement>('#sign-in [type=submit]').disabled && engine.client)
      enter(accounts.sessions.get(engine.userId)!)
    return
  }
  if (act === 'networks') {
    networks()
    return
  }
  if (act === 'home' || act === 'settings') {
    run(openPage(act))
    return
  }
  if (act === 'local') {
    const server = $<HTMLInputElement>('#homeserver')
    const useLocal = server.value !== 'http://127.0.0.1:18080'
    server.value = useLocal ? 'http://127.0.0.1:18080' : 'matrix.org'
    $<HTMLInputElement>('[name=user]').value = useLocal ? 'mdr' : ''
    $<HTMLInputElement>('[name=password]').value = ''
    usePassword(useLocal)
    el.textContent = useLocal ? '使用 matrix.org' : '本机网桥'
    if (useLocal) notify('请先在本机启动 MDR 网桥服务，再使用本机账户登录')
    server.focus()
    return
  }
  if (act === 'login-way') {
    if (!$<HTMLButtonElement>('#sign-in [type=submit]').disabled) usePassword($('.by-password').hidden)
    return
  }
  if (act === 'reveal') {
    const field = $<HTMLInputElement>('[name=password]')
    const show = field.type === 'password'
    field.type = show ? 'text' : 'password'
    el.innerHTML = icon(show ? 'eyeOff' : 'eye')
    el.title = show ? '隐藏密码' : '显示密码'
    el.setAttribute('aria-label', el.title)
    return
  }
  if (!ready) return
  if (room) {
    const owner = accounts.sessions.get(el.dataset.owner ?? '')
    if (!owner) return
    if (owner.engine !== engine) enter(owner)
    openRoom(room)
    return
  }
  if (chip !== undefined) {
    filter = chip
    renderList()
    return
  }
  if (target) {
    jump(target)
    return
  }
  const id = el.closest<HTMLElement>('[data-id]')?.dataset.id
  const event = id ? events.find((m) => m.id === id) : undefined
  if (react && id) {
    run(engine.react(current, id, react))
    return
  }
  switch (act) {
    case 'global-search':
      library?.openSearch($<HTMLInputElement>('#find').value)
      break
    case 'saved':
      library?.openSaved()
      break
    case 'room-files':
      if (current) library?.openFiles(current)
      break
    case 'actions':
      if (event) messageActions(event)
      break
    case 'voice':
      voice()
      break
    case 'filter-net':
      chooseNetwork()
      break
    case 'new':
      startChat(engine, openFor(engine), networks)
      break
    case 'tips':
      tips((q) => {
        const field = $<HTMLInputElement>('#find')
        field.value = q + ' '
        filter = platform = ''
        renderList()
        field.focus()
      })
      break
    case 'trust':
      openTrust()
      break
    case 'prefs':
      preferences()
      break
    case 'account':
      account()
      break
    case 'cancel-share':
      clearShare()
      showShare()
      break
    case 'back':
      back()
      break
    case 'pin':
      togglePin()
      break
    case 'details':
      if (selected())
        roomInfo(engine, selected()!, togglePin, pins.has(current), notify, openTrust, () =>
          library?.openFiles(current),
        )
      break
    case 'file':
      $('#files').click()
      break
    case 'emoji':
      picker(el)
      break
    case 'react':
      picker(el, id)
      break
    case 'send':
      run(send())
      break
    case 'copy':
      if (event) copyMessage(event)
      break
    case 'unstage':
      unstage(Number(el.closest<HTMLElement>('[data-index]')?.dataset.index))
      break
    case 'expand':
      if (event?.file) run(expand(event))
      break
    case 'view':
    case 'download':
      if (event?.file) openFile(current, event)
      break
    case 'reply':
      setReply(event)
      break
    case 'retry':
      if (id) run(engine.retry(current, id))
      break
    case 'cancel-reply':
      setReply()
      break
    case 'bottom':
      $('#stream').scrollTo({ top: $('#stream').scrollHeight, behavior: 'smooth' })
      break
    case 'history':
      ;(el as HTMLButtonElement).disabled = true
      run(
        engine.history(current).finally(() => {
          ;(el as HTMLButtonElement).disabled = false
        }),
      )
      break
    case 'join':
      run(engine.join(current).then(openFor(engine)))
      break
    case 'decline': {
      const owner = engine,
        id = current
      run(
        owner.decline(id).then(() => {
          if (ready && owner === engine && id === current) back()
        }),
      )
      break
    }
    case 'search':
      toggleSearch($('#within').hidden)
      break
    case 'end-search':
      toggleSearch(false)
      break
    case 'prev':
      search(false, -1)
      break
    case 'next':
      search(false, 1)
      break
  }
})
app.addEventListener('dblclick', (e) => {
  const target = e.target as HTMLElement
  const bubble = target.closest('.bubble')
  if (!bubble || target.closest('button,a,.expanded')) return
  const id = bubble.closest<HTMLElement>('[data-id]')?.dataset.id
  if (id && events.some((m) => m.id === id && ['sent', 'read'].includes(m.status)))
    run(engine.react(current, id, '❤️'))
})
document.addEventListener('keydown', (e) => {
  if (!ready || e.isComposing || document.querySelector('dialog[open]')) return
  if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (innerWidth <= 680) back()
    $('#find').focus()
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    if (e.shiftKey || !current) library?.openSearch($<HTMLInputElement>('#find').value)
    else toggleSearch(true)
  }
  if (e.key === 'Enter' && e.target === searchInput()) search(false, e.shiftKey ? 1 : -1)
  if (e.key === 'Escape') {
    if (!$('.popup').hidden) $('.popup').hidden = true
    else if (!$('#within').hidden) toggleSearch(false)
    else if (chatDraft().reply) setReply()
    else back()
  }
})
window.addEventListener('focus', () => {
  run(checkDraft())
  markRead()
})
// Also when the tab was closed and the page goes on without it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) timeline?.pause()
})
window.addEventListener('blur', () => {
  if (ready) $('.popup').hidden = true
})
// Drafts are kept in memory only. The browser skips this question when the page
// goes on in the background, so it is asked when drafts would really be lost.
window.addEventListener('beforeunload', (e) => {
  if ([...accounts.sessions.values()].some((a) => a.outbox.busy || [...a.drafts.values()].some(hasContent)))
    e.preventDefault()
})
window.addEventListener('mdr-matrix-draft', () => run(checkDraft()))
setLook()
void followAppearance(setLook)
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setLook())
run(checkDraft())
void accounts
  .restore()
  .then((restored) => {
    if (restored) enter(restored)
    else login()
  })
  .catch((err) => login(errorText(err)))
