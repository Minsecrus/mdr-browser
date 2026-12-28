import type { IconName } from '../../shared/icons'
import { button, esc, icon, avatar } from './view'
import type { MatrixEngine, RoomInfo } from './engine'
import { networkName, networkOf } from './networks'

export function modal(title: string, body: string, cls = '') {
  const d = document.createElement('dialog')
  d.className = 'mx-modal ' + cls
  d.innerHTML = `<header><h2>${esc(title)}</h2>${button('close', '关闭', 'close')}</header>${body}`
  document.body.append(d)
  d.addEventListener('click', (e) => {
    if ((e.target as Element).closest('[data-act="close"]')) d.close()
    if (e.target === d) {
      const rect = d.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
        d.close()
    }
  })
  d.addEventListener('close', () => d.remove(), { once: true })
  d.showModal()
  return d
}

export function option(action: string, sym: IconName, label: string, details = '') {
  return `<button class="option" data-opt="${action}">${icon(sym)}<span>${label}${details ? `<small>${esc(details)}</small>` : ''}</span>${icon('chevronRight', 16)}</button>`
}
/** An option that switches something and stays open. */
export function toggle(action: string, sym: IconName, label: string, on: boolean) {
  return `<button class="option" role="switch" aria-checked="${on}" data-toggle="${action}">${icon(sym)}<span>${label}</span><i class="ma-track"></i></button>`
}
export function menu(title: string, body: string, options: Record<string, () => void>) {
  const d = modal(title, body)
  d.querySelectorAll<HTMLButtonElement>('[data-opt]').forEach((b) => {
    b.onclick = () => {
      d.close()
      options[b.dataset.opt!]?.()
    }
  })
  return d
}
export function formDialog(
  title: string,
  label: string,
  hint: string,
  submit: string,
  task: (text: string) => Promise<void>,
  body = '',
) {
  const d = modal(
    title,
    `<form>${body}${label ? `<label>${esc(label)}<div class="field"><input name="text" required autofocus autocomplete="off" spellcheck="false" maxlength="1024" placeholder="${esc(hint)}"></div></label>` : ''}
    <div class="issue" role="alert" hidden></div><div class="actions"><button class="mdr-btn mdr-btn-filled" type="submit">${esc(submit)}</button></div></form>`,
  )
  const form = d.querySelector('form')!
  const commit = form.querySelector<HTMLButtonElement>('[type=submit]')!
  const issue = form.querySelector<HTMLElement>('.issue')!
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (commit.disabled) return
    commit.disabled = true
    issue.hidden = true
    commit.textContent = '请稍候…'
    try {
      await task(form.querySelector('input')?.value.trim() ?? '')
      d.close()
    } catch (err) {
      issue.textContent = errorText(err)
      issue.hidden = false
    } finally {
      commit.textContent = submit
      commit.disabled = false
    }
  }
  return d
}
export const errorText = (err: unknown) =>
  err instanceof Error && /[\u3400-\u9fff]/.test(err.message)
    ? err.message.slice(0, 180)
    : '操作失败，请检查网络连接和房间权限后重试'

export function startChat(engine: MatrixEngine, open: (id: string) => void, networks: () => void) {
  menu(
    '新对话',
    option('private', 'chat', '发起私聊') +
      option('group', 'group', '创建加密群聊') +
      option('join', 'tag', '加入房间') +
      option('bridge', 'map', '连接其他网络'),
    {
      private: () =>
        formDialog('发起私聊', '对方的 Matrix ID', '@name:matrix.org', '开始对话', async (id) =>
          open(await engine.createDm(id)),
        ),
      group: () =>
        formDialog('创建加密群聊', '群聊名称', '输入群聊名称', '创建群聊', async (name) =>
          open(await engine.createRoom(name)),
        ),
      join: () =>
        formDialog('加入房间', '房间别名或 ID', '#room:matrix.org', '加入', async (id) =>
          open(await engine.join(id)),
        ),
      bridge: networks,
    },
  )
}

export function roomInfo(
  engine: MatrixEngine,
  r: RoomInfo,
  togglePin: () => void,
  pinned: boolean,
  notify: (s: string) => void,
  trust: () => void,
  files: () => void,
) {
  const net = networkName(networkOf(engine, r.id))
  const info = `<div class="card-id">${avatar(r.name, r.id)}<div><b dir="auto">${esc(r.name)}</b><small>${esc(net)} · ${r.members} 位成员 · ${r.encrypted ? '已加密' : '未加密'}</small></div></div>`
  menu(
    '会话信息',
    info +
      option('copy', 'copy', '复制房间 ID') +
      (!r.invite ? option('files', 'folder', '会话文件') : '') +
      option('pin', pinned ? 'pinOff' : 'pin', pinned ? '取消置顶' : '置顶会话') +
      (!r.invite ? option('invite', 'personAdd', '邀请成员') : '') +
      option('trust', 'shield', '设备与加密'),
    {
      copy: () =>
        void navigator.clipboard.writeText(r.id).then(
          () => notify('已复制房间 ID'),
          () => notify('复制失败'),
        ),
      pin: togglePin,
      files,
      trust,
      invite: () =>
        formDialog('邀请成员', '对方的 Matrix ID', '@name:matrix.org', '发送邀请', async (id) => {
          await engine.invite(r.id, id)
          notify('已发出邀请')
        }),
    },
  )
}

export function tips(fill: (v: string) => void) {
  const examples = [
    ['is:unread', '未读消息'],
    ['is:dm', '私聊'],
    ['is:group -net:matrix', '其他网络的群聊'],
    ['net:telegram', '来自 Telegram 的会话'],
    ['in:"读书会"', '按会话名称查找'],
  ]
  const d = modal(
    '筛选会话',
    examples
      .map(
        ([q, t]) =>
          `<button class="option"><span>${t}<small>${esc(q)}</small></span>${icon('chevronRight', 16)}</button>`,
      )
      .join(''),
  )
  d.querySelectorAll<HTMLButtonElement>('.option').forEach(
    (b, i) =>
      (b.onclick = () => {
        d.close()
        fill(examples[i][0])
      }),
  )
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '_') || 'attachment'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

/** Fills the window. The thumbnail stands in until the original has arrived. */
export function viewPicture(name: string, thumbnail: HTMLImageElement | undefined, load: () => Promise<Blob>) {
  const d = modal(name, '<div class="stage"></div><div class="issue" role="alert" hidden></div>', 'mx-view')
  const stage = d.querySelector<HTMLElement>('.stage')!
  d.querySelector('[data-act="close"]')!.insertAdjacentHTML('beforebegin', button('save', '保存图片', 'download'))
  const save = d.querySelector<HTMLButtonElement>('[data-act="save"]')!
  const image = new Image()
  image.alt = name
  image.src = thumbnail?.src ?? ''
  stage.append(image)
  save.disabled = true
  const original = load()
  original.then(
    async (blob) => {
      const url = URL.createObjectURL(blob)
      d.addEventListener('close', () => URL.revokeObjectURL(url), { once: true })
      const next = new Image()
      next.src = url
      await next.decode()
      image.src = url
      save.disabled = false
      save.onclick = () => download(blob, name)
    },
  ).catch((err) => {
    const issue = d.querySelector<HTMLElement>('.issue')!
    issue.textContent = errorText(err)
    issue.hidden = false
  })
  // Click the picture for its full size, anything around it to close.
  stage.onclick = (e) => {
    if (e.target !== image) return d.close()
    const box = image.getBoundingClientRect()
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    if (!stage.classList.contains('actual') && image.naturalWidth <= box.width + 1) return
    stage.classList.toggle('actual')
    stage.scrollTo(image.offsetWidth * x - stage.clientWidth / 2, image.offsetHeight * y - stage.clientHeight / 2)
  }
  return d
}
