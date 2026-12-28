import { iconSvg, type IconName } from '../../shared/icons'
import type { MatrixEngine } from './engine'
import type { RoomInfo } from './model'
import {
  BETA,
  STACK_NETWORKS,
  networkIcon,
  networkName,
  networkOf,
  validBot,
  type Bridge,
  type Network,
} from './networks-model'
import './networks.css'

export { networkIcon, networkName, networkOf } from './networks-model'

// Public addresses only, synced as a preference per Matrix account. Each
// address is independent, so clients cannot overwrite unrelated settings.
type AddressKey = `org.mdr.matrix.bridge.${Bridge}`
declare module 'matrix-js-sdk/lib/@types/event' {
  interface AccountDataEvents extends Partial<Record<AddressKey, { bot?: string }>> {}
}

const hints: Record<Bridge, string> = {
  whatsapp: '用手机里的「已关联设备」完成配对。请仅扫描自己信任的网桥生成的二维码。',
  signal: '使用 Signal 手机端的「已关联设备」配对。新消息将通过已关联的网桥同步。',
  telegram: '服务器管理员需先配置 Telegram 的 API ID 和 API Hash。可用的登录方式由机器人列出。',
  gmessages: '通过 Android 手机上的 Google 信息收发短信和彩信。连接中断时可能需要重新配对。',
  slack: '按工作区授权。部分工作区限制第三方应用，请先确认组织的使用规定。',
  facebook: 'Messenger 加密聊天需要支持该功能的新版 Meta 网桥。使用非官方客户端可能触发账号限制。',
  instagram: '需要专为 Instagram 配置的 Meta 网桥。使用非官方客户端可能触发账号限制。',
  linkedin: '同步 LinkedIn 私信。使用非官方客户端可能触发账号限制。',
  bluesky: '网桥用于 Bluesky 私信，帖子和时间线仍在 Bluesky 查看。',
  twitter: '网桥用于 X 私信。使用非官方客户端可能触发账号限制。',
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const el = document.createElement(tag)
  el.className = cls
  el.textContent = text
  return el
}

function glyph(name: IconName, size = 18) {
  const el = node('span', 'mn-glyph')
  el.innerHTML = iconSvg(name, size)
  return el
}

function button(cls: string, label: string, onClick: () => void) {
  const el = node('button', cls, label)
  el.type = 'button'
  el.onclick = onClick
  return el
}

function brand(key: Network) {
  const el = node('span', 'mn-brand')
  el.innerHTML = networkIcon(key) // Only locally generated, allowlisted SVG.
  el.append(node('strong', '', networkName(key)))
  if (BETA.has(key)) el.append(node('small', 'mn-beta', '测试版'))
  return el
}

export function openNetworks(
  engine: MatrixEngine | null,
  onOpen: (roomId: string) => void,
  notify: (text: string) => void,
) {
  if (document.querySelector('dialog.mx-net[open]')) return
  const client = engine?.client
  const active = () => !!client && engine?.client === client
  const addressKey = (key: Bridge): AddressKey => `org.mdr.matrix.bridge.${key}`
  const saved = (key: Bridge) => {
    const id = client?.getAccountData(addressKey(key))?.getContent()?.bot
    return typeof id === 'string' && validBot(id) ? id : ''
  }
  const rooms = new Map<Network, RoomInfo[]>()
  if (engine && client) {
    for (const room of engine.rooms()) {
      if (room.invite) continue
      const key = networkOf(engine, room.id)
      if (!rooms.has(key)) rooms.set(key, [])
      rooms.get(key)!.push(room)
    }
  }

  const dialog = node('dialog', 'mx-net')
  dialog.lang = 'zh-CN'
  dialog.setAttribute('aria-labelledby', 'mn-title')
  dialog.onclose = () => dialog.remove()
  dialog.onclick = (event) => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      dialog.close()
  }
  const header = node('div', 'mn-head')
  const title = node('h2')
  title.id = 'mn-title'
  title.tabIndex = -1
  const back = button('mdr-icon-btn', '', () => showList(true))
  back.setAttribute('aria-label', '返回聊天网络')
  back.append(glyph('arrowBack'))
  const close = button('mdr-icon-btn', '', () => dialog.close())
  close.append(glyph('close'))
  close.setAttribute('aria-label', '关闭')
  header.append(back, title, close)
  const content = node('div', 'mn-body')
  dialog.append(header, content)
  document.body.append(dialog)

  let focused: Bridge | undefined
  function showList(returning = false) {
    back.hidden = true
    title.textContent = '聊天网络'
    content.replaceChildren(
      node(
        'p',
        'mn-intro',
        client
          ? '选择一个网络，查看已同步的会话或设置网桥机器人。'
          : '登录 Matrix 后，可以通过服务器上的网桥收发其他平台的消息。选择网络查看接入方式。',
      ),
    )
    const matrix = node('div', 'mn-own')
    matrix.append(brand('matrix'))
    const account = node('span', '', client ? engine!.userId : '尚未登录')
    account.title = account.textContent ?? ''
    matrix.append(account)
    const list = node('div', 'mn-list')
    let focusTarget: HTMLButtonElement | undefined
    for (const key of STACK_NETWORKS) {
      const count = rooms.get(key)?.length ?? 0
      const row = button('mn-row', '', () => showNetwork(key))
      row.dataset.network = key
      const label = brand(key)
      if (client) {
        const status = node(
          'span',
          'mn-status',
          count ? count + ' 个会话' : saved(key) ? '已保存地址' : '设置网桥',
        )
        label.append(status)
      }
      row.append(label, glyph('chevronRight', 16))
      list.append(row)
      if (key === focused) focusTarget = row
    }
    const foot = node('div', 'mn-foot')
    foot.append(
      glyph('lock', 16),
      node('span', '', '网桥可读取和转发跨平台消息。只使用你信任的服务器，登录和同步能力取决于网桥配置。'),
    )
    content.append(matrix, list, foot)
    content.scrollTop = 0
    if (returning) focusTarget?.focus()
  }

  function showNetwork(key: Bridge) {
    focused = key
    title.replaceChildren(brand(key))
    back.hidden = false
    content.replaceChildren(node('p', 'mn-intro', hints[key]))
    content.scrollTop = 0
    title.focus()
    const recent = rooms.get(key)
    if (recent?.length) {
      const panel = node('details', 'mn-rooms')
      panel.append(node('summary', '', `查看 ${recent.length} 个已同步会话`))
      for (const room of recent) {
        const open = button('mn-chat', room.name, () => {
          if (!active()) return dialog.close()
          dialog.close()
          onOpen(room.id)
        })
        open.append(glyph('external', 16))
        panel.append(open)
      }
      content.append(panel)
    }

    const guide = node('div', 'mn-guide')
    guide.append(
      node('strong', '', '在管理对话中完成配对'),
      node(
        'p',
        '',
        '向管理员确认机器人地址。打开对话后，手动发送 help 查看指令，按提示登录或解除绑定。管理对话未加密，请勿发送密码、Cookie 或恢复密钥。',
      ),
    )
    if (!client || !engine) {
      content.append(
        guide,
        button('mdr-btn mdr-btn-filled mn-action', '返回登录', () => dialog.close()),
      )
      return
    }

    const home = client.getDomain() ?? ''
    const suggestion = '@' + key + 'bot:' + home
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(home)
    const controls = node('div', 'mn-controls')
    const label = node('label', '', '机器人 Matrix ID')
    label.htmlFor = 'mn-bot'
    const input = node('input', 'mdr-input mn-address')
    input.id = label.htmlFor
    input.autocomplete = 'off'
    input.spellcheck = false
    input.autocapitalize = 'none'
    input.dir = 'ltr'
    input.placeholder = '@' + key + 'bot:example.org'
    input.maxLength = 255
    let existing = saved(key)
    input.value = existing || (local ? suggestion : '')
    const result = node('div', 'mn-result')
    result.setAttribute('role', 'status')
    const probe = button('mdr-btn mdr-btn-tonal mn-probe', '检查地址', check)
    const row = node('div', 'mn-input-row')
    row.append(input, probe)
    const addressTitle = node('div', 'mn-address-title')
    const forget = button('mdr-btn mdr-btn-sm mn-forget', '移除已保存地址', async () => {
      if (!current() || forget.disabled) return
      forget.disabled = probe.disabled = input.disabled = open.disabled = true
      try {
        await client.setAccountDataRaw(addressKey(key), {})
        if (!current()) return
        existing = checked = input.value = ''
        remember.checked = false
        proceed.hidden = forget.hidden = true
        status('地址已移除。若要解除平台绑定，请在网桥中退出登录。')
      } catch {
        status('无法移除已保存地址，请稍后重试。', 'mn-error')
      } finally {
        forget.disabled = probe.disabled = input.disabled = open.disabled = false
      }
    })
    forget.hidden = !existing
    addressTitle.append(label, forget)
    controls.append(addressTitle, row, result)
    const rememberRow = node('label', 'mn-remember')
    const remember = node('input')
    remember.type = 'checkbox'
    remember.checked = !!existing
    rememberRow.append(remember, node('span', '', '在 Matrix 账号中记住机器人地址'))
    const open = button('mdr-btn mdr-btn-filled mn-action', '打开管理对话', connect)
    open.append(glyph('external', 16))
    const proceed = node('div', 'mn-proceed')
    proceed.append(rememberRow, open)
    proceed.hidden = true
    controls.append(proceed)
    content.append(controls, guide)

    let checked = ''
    const current = () => dialog.open && controls.isConnected && active()
    input.oninput = () => {
      checked = ''
      result.replaceChildren()
      proceed.hidden = true
    }
    input.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) check()
    }

    function status(text: string, kind = '') {
      result.className = 'mn-result ' + kind
      result.textContent = text
      if (kind === 'mn-ready') result.prepend(glyph('check', 16))
    }

    async function check() {
      if (probe.disabled || !current()) return
      input.value = input.value.trim()
      const id = input.value
      if (!validBot(id) || id === engine!.userId) {
        status('请填写管理员提供的完整机器人地址，例如 ' + input.placeholder, 'mn-error')
        input.focus()
        return
      }
      proceed.hidden = true
      checked = ''
      forget.disabled = probe.disabled = input.disabled = true
      status('正在查询 Matrix 账号…')
      try {
        await client!.getProfileInfo(id)
        if (!current()) return
        status('找到此账号。请向管理员核实身份后再打开对话。', 'mn-ready')
        checked = id
        proceed.hidden = false
      } catch (error) {
        const code = (error as { httpStatus?: number } | null)?.httpStatus
        if (code === 404)
          status('未找到此账号。请核对地址，或请管理员部署 ' + networkName(key) + ' 网桥。', 'mn-error')
        else if (code === 403) {
          status('服务器不允许查询资料。仅在已向管理员核实地址后继续。')
          checked = id
          proceed.hidden = false
        } else status('查询失败，请检查服务器连接后重试。', 'mn-error')
      } finally {
        forget.disabled = input.disabled = probe.disabled = false
      }
    }

    async function connect() {
      if (!current() || open.disabled || !checked || input.value !== checked) return
      forget.disabled = input.disabled = probe.disabled = open.disabled = remember.disabled = true
      status('正在打开管理对话…')
      try {
        const id = await engine!.sendManagementDm(checked)
        if (!active()) return
        if (existing !== (remember.checked ? checked : '')) {
          try {
            await client!.setAccountDataRaw(addressKey(key), remember.checked ? { bot: checked } : {})
          } catch {
            notify('机器人地址偏好未能同步。')
          }
        }
        if (!current()) return
        dialog.close()
        onOpen(id)
        notify('请先核对机器人地址，然后手动发送 help。')
      } catch {
        status('无法打开管理对话。请确认服务器允许邀请此机器人后重试。', 'mn-error')
      } finally {
        forget.disabled = input.disabled = probe.disabled = open.disabled = remember.disabled = false
      }
    }
  }

  showList()
  dialog.showModal()
  title.focus()
}
