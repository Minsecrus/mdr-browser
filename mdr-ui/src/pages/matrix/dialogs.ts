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
    option('private', 'chat', '发起私聊', '通过 Matrix ID 建立加密对话') +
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
  const info = `<div class="card-id">${avatar(r.name, r.id)}<div><b dir="auto">${esc(r.name)}</b><small>${esc(net)} · ${r.members} 位成员</small></div></div>
    <p>${r.encrypted ? '消息启用了 Matrix 端到端加密。' : '此会话未启用端到端加密，请谨慎分享敏感内容。'}${net !== 'Matrix' ? '网桥可以读取经过它转发的内容。' : ''}</p>`
  menu(
    '会话信息',
    info +
      option('copy', 'copy', '复制房间 ID', r.id) +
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
    '<p>选择示例填入搜索框。可组合多个条件，减号表示排除。</p>' +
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

export function chooseFile(file: File, room: RoomInfo, submit: () => Promise<void>) {
  const preview = /^image\/(jpeg|jpg|png|webp|gif|avif)$/i.test(file.type) ? URL.createObjectURL(file) : ''
  const d = formDialog(
    '发送附件',
    '',
    '',
    '发送到「' + room.name + '」',
    submit,
    `${preview ? `<img class="preview" src="${preview}" alt="">` : ''}<p>${esc(file.name)} · ${(file.size / 1024).toFixed(1)} KB</p>`,
  )
  if (preview) d.addEventListener('close', () => URL.revokeObjectURL(preview), { once: true })
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const save = () => {
    const link = document.createElement('a')
    link.href = url
    link.download = name.replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '_') || 'attachment'
    link.click()
  }
  if (blob.type.startsWith('image/')) {
    const d = menu(name, `<img class="preview" alt="" src="${url}">` + option('save', 'download', '保存图片'), {
      save,
    })
    d.addEventListener('close', () => window.setTimeout(() => URL.revokeObjectURL(url), 30000), { once: true })
  } else {
    save()
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}
