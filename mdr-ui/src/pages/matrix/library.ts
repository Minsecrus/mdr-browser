import { EventTimeline } from 'matrix-js-sdk'
import { Bookmark, BookmarkCheck, FolderOpen, Film, Music, createElement } from 'lucide'
import { filterChats, filterMessages } from './filters'
import { networkOf } from './networks'
import { avatar, esc, icon } from './view'
import type { MatrixEngine, Message, RoomInfo } from './engine'
import './library.css'

interface LibraryActions {
  openAt(roomId: string, eventId: string, owner?: MatrixEngine): void | Promise<void>
  openFile(roomId: string, message: Message, owner?: MatrixEngine): void | Promise<void>
  notify(text: string): void
  getEngines?(): MatrixEngine[]
  changed?(): void
}

type Mode = 'search' | 'files' | 'saved'
type Reference = [roomId: string, eventId: string]
interface Source {
  owner: MatrixEngine
  account: string
  room: RoomInfo
  messages: Message[]
}
interface Result {
  roomId: string
  eventId: string
  source?: Source
  message?: Message
}

const glyph = (shape: typeof Bookmark, size = 18) =>
  createElement(shape, { width: size, height: size, 'stroke-width': 1.85, 'aria-hidden': 'true' }).outerHTML

const mark = glyph(Bookmark)
const marked = glyph(BookmarkCheck)
const headings = { search: '搜索消息', files: '会话文件', saved: '收藏夹' }
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

// Never serialize a Message. An ID may later resolve to a redaction, a fresh
// edit, or an encrypted event whose keys are no longer available.
function validRef(value: unknown): value is Reference {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    /^!\S+$/.test(value[0]) &&
    typeof value[1] === 'string' &&
    /^\$\S+$/.test(value[1])
  )
}

function key(roomId: string, eventId: string) {
  return JSON.stringify([roomId, eventId])
}

function readable(message: Message) {
  return message.status === 'read' || message.status === 'sent'
}

function earlier(source: Source) {
  return !!source.owner.client
    ?.getRoom(source.room.id)
    ?.getLiveTimeline()
    .getPaginationToken(EventTimeline.BACKWARDS)
}

function category(message: Message) {
  const file = message.file
  if (!file) return '消息'
  if (file.type.startsWith('image/')) return '图片'
  if (/^(video|audio)\//.test(file.type)) return '音视频'
  return '文档'
}

function matchesTab(message: Message, tab: string) {
  if (tab === '全部') return true
  if (tab === '我发的') return message.mine
  if (tab === '链接') return /https?:\/\/\S+/i.test(message.body)
  if (tab === '附件') return !!message.file
  return category(message) === tab
}

function fileSize(size: number) {
  if (size > 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + ' MB'
  if (size > 1024) return Math.ceil(size / 1024) + ' KB'
  return size ? size + ' B' : ''
}

function fileIcon(file: NonNullable<Message['file']>) {
  if (file.type.startsWith('image/')) return icon('Photo', 20)
  if (file.type.startsWith('video/')) return glyph(Film, 20)
  if (file.type.startsWith('audio/')) return glyph(Music, 20)
  return icon('FileText', 20)
}

// Only insert fixed markup. Even an exact match from an untrusted chat is escaped.
function snippet(text: string, word: string) {
  const at = word ? text.toLowerCase().indexOf(word) : -1
  if (at < 0) return esc(text.slice(0, 220))
  const start = Math.max(0, at - 30)
  const end = at + word.length
  return (
    (start ? '…' : '') +
    esc(text.slice(start, at)) +
    '<mark>' +
    esc(text.slice(at, end)) +
    '</mark>' +
    esc(text.slice(end, end + 160))
  )
}

export function attachLibrary(engine: MatrixEngine, actions: LibraryActions) {
  const account = engine.userId
  const storageKey = 'matrix.saved.' + account
  const saved = new Map<string, Reference>()
  let panel: { close(): void; refresh(): void } | undefined
  let destroyed = false
  const active = () => !destroyed && !!account && engine.userId === account && !!engine.client
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(data)) {
      for (const ref of data) if (validRef(ref)) saved.set(key(...ref), [ref[0], ref[1]])
    }
  } catch {
    actions.notify('无法读取本机收藏')
  }

  function isSaved(roomId: string, message: Message) {
    return active() && saved.has(key(roomId, message.id))
  }

  function change(roomId: string, eventId: string, remove: boolean) {
    if (!active() || !validRef([roomId, eventId])) return false
    const id = key(roomId, eventId)
    const updated = new Map(saved)
    if (remove) updated.delete(id)
    else updated.set(id, [roomId, eventId])
    try {
      if (updated.size) localStorage.setItem(storageKey, JSON.stringify([...updated.values()]))
      else localStorage.removeItem(storageKey)
    } catch {
      actions.notify('无法更新本机收藏，请检查存储空间')
      return false
    }
    if (remove) saved.delete(id)
    else saved.set(id, [roomId, eventId])
    actions.changed?.()
    return true
  }

  function toggle(roomId: string, message: Message) {
    const remove = isSaved(roomId, message)
    if (!remove && (!readable(message) || !validRef([roomId, message.id]))) {
      actions.notify('这条消息暂时无法收藏')
      return false
    }
    if (change(roomId, message.id, remove)) {
      actions.notify(remove ? '已取消收藏' : '已加入本机收藏夹')
      panel?.refresh()
    }
    return isSaved(roomId, message)
  }

  function open(mode: Mode, initial = '', roomId = '') {
    if (!active()) return
    panel?.close()
    const dialog = document.createElement('dialog')
    dialog.className = 'mx-library'
    dialog.lang = 'zh-CN'
    dialog.setAttribute('aria-labelledby', 'ml-heading')
    const scope = mode === 'search' ? [...new Set([engine, ...(actions.getEngines?.() ?? [])])] : [engine]
    const accounts = scope
      .filter((owner) => owner.client && owner.userId)
      .map((owner) => ({ owner, id: owner.userId }))
    const multiple = accounts.length > 1
    const tabs =
      mode === 'files' ? ['全部', '图片', '文档', '音视频'] : ['全部', '图片', '附件', '链接', '我发的']
    const titleIcon =
      mode === 'files' ? glyph(FolderOpen, 22) : mode === 'saved' ? glyph(Bookmark, 22) : icon('Search', 22)
    const placeholder = mode === 'files' ? '搜索文件名或输入 from:…' : '搜索正文、文件名或输入 from:…'
    dialog.innerHTML = `
      <header><span class="ml-symbol">${titleIcon}</span>
        <div><h2 id="ml-heading">${headings[mode]}</h2><small class="ml-context"></small></div>
        <button class="tool" data-action="close" title="关闭" aria-label="关闭">${icon('X')}</button>
      </header>
      <div class="field"><span>${icon('Search', 17)}</span>
        <input type="search" aria-label="${headings[mode]}" autocomplete="off" spellcheck="false" maxlength="512" placeholder="${placeholder}" autofocus>
        <button class="tool" data-action="tips" aria-label="筛选提示" title="筛选提示" aria-expanded="false">${icon('Info', 17)}</button>
      </div>
      <p class="ml-tips" hidden>${mode === 'search' ? 'in:"项目群" 限定会话，net:telegram 限定网络。' : ''}from:小林 按发件人，filename:pdf 按文件名。after:2026-01-01 包含当天，before:2026-02-01 不含当天。用减号排除条件。</p>
      <nav aria-label="筛选">${tabs.map((tab) => `<button data-tab="${tab}" aria-pressed="${tab === '全部'}">${tab}</button>`).join('')}
        ${
          multiple
            ? `<select aria-label="搜索账户"><option value="">所有账户</option>${accounts
                .map(({ id }, i) => `<option value="${i}">${esc(id)}</option>`)
                .join('')}</select>`
            : ''
        }
      </nav>
      <div class="ml-report" role="status"></div>
      <div class="ml-results" aria-label="结果"></div>
      <footer><small></small><button data-action="history"></button></footer>`

    const field = dialog.querySelector('input')!
    const accountPicker = dialog.querySelector('select')
    const context = dialog.querySelector<HTMLElement>('.ml-context')!
    const report = dialog.querySelector<HTMLElement>('.ml-report')!
    const list = dialog.querySelector<HTMLElement>('.ml-results')!
    const status = dialog.querySelector<HTMLElement>('footer small')!
    const history = dialog.querySelector<HTMLButtonElement>('[data-action="history"]')!
    let sources: Source[] = []
    let results: Result[] = []
    let candidates: Source[] = []
    let tab = '全部'
    let limit = 60
    let historyCursor = 0
    let historyBusy = false
    let refreshTimer = 0
    let queryTimer = 0
    let noteTimer = 0
    let filterRevision = 0
    let scanning = false
    let lastPaint = ''
    let revision = 0
    let feedback = ''

    const current = () => active() && dialog.open
    const sourceValid = (source: Source) => source.owner.userId === source.account && !!source.owner.client
    function close() {
      clearTimeout(refreshTimer)
      clearTimeout(queryTimer)
      clearTimeout(noteTimer)
      if (dialog.open) dialog.close()
      dialog.remove()
      if (panel?.close === close) panel = undefined
      sources = []
      results = []
      candidates = []
      revision++
    }

    function row(result: Result, i: number, word: string) {
      const { source, message: m, eventId, roomId } = result
      const available = !!m && readable(m)
      const file = available && m.file
      const roomName = source?.room.name || '原会话暂不可用'
      const title = file ? file.name : mode === 'search' || mode === 'saved' ? roomName : m?.name || roomName
      const placeholder = !m ? '原消息尚未加载' : m.status === 'deleted' ? '消息已撤回' : '消息暂时无法解密'
      const who = m?.mine ? '我' : m?.name
      const meta = [
        file && mode !== 'files' && roomName,
        who,
        file && fileSize(file.size),
        multiple && source?.account,
      ]
        .filter(Boolean)
        .join('  ·  ')
      const content = available && !file ? m.body : available ? meta : placeholder
      const time = m?.time ? dateFormat.format(m.time) + ' ' + clockFormat.format(m.time) : ''
      const showSaved = source?.owner === engine || mode === 'saved'
      const savedHere = saved.has(key(roomId, eventId))
      const bookmark = savedHere ? '取消收藏' : '收藏消息'
      const image = file ? fileIcon(file) : available ? avatar(m.name, m.sender) : icon('Clock3', 18)
      const load = !m && source && earlier(source)
      const action = file ? '打开附件' : load ? '查找原消息' : '定位消息'
      return `<article data-index="${i}">
        <button class="ml-content" data-do="${load ? 'load' : file ? 'open' : 'jump'}" ${!load && !m ? 'disabled' : ''} title="${action}">
          <span class="ml-icon">${image}</span>
          <span class="ml-lines">
            <span class="ml-top"><b dir="auto">${snippet(title, word)}</b><time>${esc(time)}</time></span>
            <span class="ml-excerpt" dir="auto">${snippet(content, word)}</span>
            ${file || !meta ? '' : `<small dir="auto">${esc(meta)}</small>`}
          </span>
        </button>
        ${file || load ? `<button class="tool" data-do="${load ? 'load' : 'jump'}" title="${load ? '加载更早消息' : '定位消息'}" aria-label="${load ? '加载更早消息' : '定位消息'}">${icon(load ? 'RotateCw' : 'MessageCircle', 17)}</button>` : ''}
        ${showSaved && (available || savedHere) ? `<button class="tool" data-do="save" title="${bookmark}" aria-label="${bookmark}" aria-pressed="${savedHere}">${savedHere ? marked : mark}</button>` : ''}
      </article>`
    }

    function paint() {
      if (!current()) return
      const query = field.value.trim()
      const selected = accountPicker?.value ?? ''
      const interested = sources.filter(
        (source) =>
          sourceValid(source) && (selected === '' || source.owner === accounts[Number(selected)].owner),
      )
      // The same room ID can be present on both accounts. Its provider and
      // membership must be resolved with the account that owns its timeline.
      const filtered = accounts.flatMap(({ owner }) => {
        const owned = interested.filter((source) => source.owner === owner)
        const rooms = new Set(
          filterChats(
            owned.map((s) => s.room),
            query,
            (id) => networkOf(owner, id),
            true,
          ),
        )
        return owned.filter((s) => rooms.has(s.room))
      })
      const rows: Result[] = []
      const pending = mode === 'saved' ? new Map(saved) : new Map<string, Reference>()
      const savedOrder = new Map([...pending.keys()].map((id, i) => [id, i]))
      const sourcesByRoom = new Map(filtered.map((s) => [s.room.id, s]))
      let locked = 0
      for (const source of filtered) {
        const roomId = source.room.id
        const visible = source.messages.filter((message) => {
          if (mode === 'saved') {
            if (!saved.has(key(roomId, message.id))) return false
            pending.delete(key(roomId, message.id))
          }
          if (message.status === 'locked') locked++
          if (!readable(message)) return mode === 'saved' && !query && tab === '全部'
          return (mode !== 'files' || message.file) && matchesTab(message, tab)
        })
        for (const message of filterMessages(visible, query)) {
          rows.push({ source, message, roomId, eventId: message.id })
        }
      }
      if (mode === 'saved') {
        if (!query && tab === '全部') {
          for (const [roomId, eventId] of pending.values())
            rows.push({ roomId, eventId, source: sourcesByRoom.get(roomId) })
        }
        const rank = (r: Result) => savedOrder.get(key(r.roomId, r.eventId)) ?? -1
        rows.sort((a, b) => rank(b) - rank(a))
      } else {
        rows.sort((a, b) => b.message!.time - a.message!.time)
      }
      results = rows
      const missingRooms = new Set([...pending.values()].map(([id]) => id))
      candidates = filtered.filter(
        (source) => (mode !== 'saved' || missingRooms.has(source.room.id)) && earlier(source),
      )
      const word =
        query
          .split(/\s+/)
          .find((w) => !/^[-!]/.test(w) && !/[:：]/.test(w))
          ?.replace(/["“”]/g, '')
          .toLowerCase() ?? ''
      const more = rows.length - limit
      const empty =
        mode === 'saved' && !saved.size
          ? '右键消息即可收藏'
          : mode === 'files' && !query
            ? '已加载的消息里还没有这类文件'
            : '没有符合条件的消息'
      const html = rows.length
        ? rows
            .slice(0, limit)
            .map((result, i) => row(result, i, word))
            .join('') +
          (more > 0
            ? `<button class="ml-more" data-action="more">再显示 ${Math.min(more, 60)} 条</button>`
            : '')
        : `<div class="ml-empty">${titleIcon}<strong>${empty}</strong><small>${query ? '试试其他关键词，或放宽筛选条件' : mode === 'saved' ? '本机只保存消息位置' : '可以尝试加载更早的消息'}</small></div>`
      if (html !== lastPaint) {
        list.innerHTML = lastPaint = html
      }
      context.textContent =
        mode === 'files'
          ? sources[0]?.room.name || '会话不可用'
          : mode === 'saved'
            ? account + ' · 本机只保存消息位置'
            : `${filtered.length} 个会话 · 仅搜索本机已加载的内容`
      report.textContent =
        feedback ||
        `${rows.length} ${mode === 'files' ? '个文件' : '条结果'}${locked ? ' · ' + locked + ' 条暂时无法解密' : ''}`
      if (!historyBusy) {
        const count = Math.min(6, candidates.length)
        history.hidden = !count
        history.disabled = false
        history.textContent = count > 1 ? `加载更早消息（${count} 个会话）` : '加载更早消息'
        status.textContent =
          mode === 'saved' && pending.size
            ? `${pending.size} 条原消息尚未加载`
            : count
              ? '向服务器请求更早的记录'
              : '已显示当前可用记录'
      }
    }

    async function scan() {
      if (!current()) return
      if (scanning) return refresh()
      scanning = true
      try {
        await readTimelines()
      } catch {
        if (current()) report.textContent = '无法读取部分记录，请稍后再试'
      } finally {
        scanning = false
      }
    }

    async function readTimelines() {
      const turn = ++revision
      const links = new Set([...saved.values()].map((ref) => ref[0]))
      const next: Source[] = []
      let start = performance.now()
      for (const { owner, id } of accounts) {
        if (!owner.client || owner.userId !== id) continue
        for (const room of owner.rooms()) {
          if (
            room.invite ||
            (mode === 'files' && room.id !== roomId) ||
            (mode === 'saved' && !links.has(room.id))
          )
            continue
          if (!current() || turn !== revision || owner.userId !== id) return
          next.push({ owner, account: id, room, messages: owner.messages(room.id) })
          if (performance.now() - start > 12) {
            await new Promise((resolve) => window.setTimeout(resolve, 0))
            start = performance.now()
          }
        }
      }
      if (current() && turn === revision) {
        sources = next
        paint()
      }
    }

    function refresh() {
      if (!current() || refreshTimer || historyBusy) return
      refreshTimer = window.setTimeout(() => {
        refreshTimer = 0
        void scan()
      }, 400)
    }
    function reset() {
      filterRevision++
      historyCursor = 0
      feedback = ''
      limit = 60
      list.scrollTop = 0
      paint()
    }

    // One user gesture fetches at most one page each from six rooms. Stop
    // scheduling work as soon as the user closes the dialog or switches accounts.
    async function load(only?: Source) {
      if (historyBusy || !current()) return
      const scopeVersion = filterRevision
      const page = only
        ? [only]
        : [...candidates.slice(historyCursor), ...candidates.slice(0, historyCursor)].slice(0, 6)
      if (!page.length) return
      historyBusy = true
      feedback = ''
      history.disabled = true
      history.textContent = '正在加载…'
      let failed = 0
      for (let i = 0; i < page.length; i++) {
        const s = page[i]
        if (!current()) return
        if (scopeVersion !== filterRevision) break
        status.textContent = `正在加载 ${i + 1} / ${page.length}`
        if (!sourceValid(s)) continue
        try {
          await s.owner.history(s.room.id)
        } catch {
          failed++
        }
      }
      if (!only && scopeVersion === filterRevision)
        historyCursor = (historyCursor + page.length) % (candidates.length || 1)
      historyBusy = false
      if (failed && scopeVersion === filterRevision) feedback = `${failed} 个会话加载失败，请重试`
      await scan()
    }

    dialog.onclick = (e) => {
      if (e.target === dialog) {
        const rect = dialog.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          close()
        return
      }
      const button = (e.target as Element).closest('button')
      if (!button || button.disabled || !current()) return
      const { action, tab: filter, do: task } = button.dataset
      if (action === 'close') return close()
      if (action === 'history') return void load()
      if (action === 'more') {
        limit += 60
        return paint()
      }
      if (action === 'tips') {
        const tips = dialog.querySelector<HTMLElement>('.ml-tips')!
        tips.hidden = !tips.hidden
        button.setAttribute('aria-expanded', String(!tips.hidden))
        return
      }
      if (filter) {
        tab = filter
        for (const chip of dialog.querySelectorAll<HTMLElement>('[data-tab]'))
          chip.setAttribute('aria-pressed', String(chip === button))
        return reset()
      }
      const index = button.closest('article')?.dataset.index
      const item = index && results[Number(index)]
      if (!item) return
      const { source, message, roomId: id, eventId } = item
      if (task === 'save') {
        if (source && source.owner !== engine) return
        const remove = saved.has(key(id, eventId))
        if (change(id, eventId, remove)) {
          feedback = remove ? '已取消收藏' : '已加入本机收藏夹'
          paint()
          clearTimeout(noteTimer)
          noteTimer = window.setTimeout(() => {
            feedback = ''
            paint()
          }, 1800)
        } else report.textContent = '无法更新本机收藏'
        return
      }
      if (!source || !sourceValid(source)) return
      if (task === 'load') return void load(source)
      if (!message) return
      close()
      Promise.resolve()
        .then(() =>
          task === 'open' && message.file
            ? actions.openFile(id, message, source.owner)
            : actions.openAt(id, eventId, source.owner),
        )
        .catch(() => actions.notify('无法打开该消息，请重新加载'))
    }
    field.value = initial
    field.oninput = () => {
      clearTimeout(queryTimer)
      filterRevision++
      history.disabled = true
      queryTimer = window.setTimeout(reset, 90)
    }
    list.onkeydown = (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      const row = (event.target as HTMLElement).closest('article')
      if (!row) return
      const entries = Array.from(list.querySelectorAll<HTMLButtonElement>('.ml-content:not(:disabled)'))
      const index = entries.findIndex((entry) => row.contains(entry))
      if (index < 0) return
      event.preventDefault()
      if (event.key === 'ArrowUp') (entries[index - 1] ?? field).focus()
      else (entries[index + 1] ?? list.querySelector<HTMLButtonElement>('.ml-more'))?.focus()
    }
    field.onkeydown = (event) => {
      if (event.isComposing) return
      if (event.key === 'Enter' || event.key === 'ArrowDown') {
        event.preventDefault()
        clearTimeout(queryTimer)
        reset()
        const first = list.querySelector<HTMLButtonElement>('.ml-content:not(:disabled)')
        // Enter selects the source message. Files and history loads need
        // their own explicit action rather than triggering on search submit.
        if (event.key === 'ArrowDown' || first?.dataset.do !== 'jump') first?.focus()
        else first?.click()
      }
    }
    if (accountPicker) accountPicker.onchange = reset
    dialog.onclose = close
    panel = { close, refresh }
    document.body.append(dialog)
    dialog.showModal()
    report.textContent = '正在整理已同步的消息…'
    void scan()
  }

  return {
    openSearch: (query = '') => open('search', query),
    openFiles: (roomId: string) => open('files', '', roomId),
    openSaved: () => open('saved'),
    toggle,
    isSaved,
    refresh: () => panel?.refresh(),
    destroy() {
      destroyed = true
      panel?.close()
      saved.clear()
    },
  }
}
