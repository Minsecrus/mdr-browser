import { modal } from './dialogs'
import { avatar, esc, icon } from './view'
import './accounts.css'

export interface AccountsOptions {
  accounts: ReadonlyArray<{ id: string; current: boolean; status: string; unread: number }>
  combined: boolean
  activate: (id: string) => void
  add: () => void
  /** The account controller owns confirmation and removal of the selected device. */
  logout: (id: string) => void
  setCombined: (combined: boolean) => void
}

function accountRow({ id, current, status, unread }: AccountsOptions['accounts'][number]) {
  const count = Number.isFinite(unread) ? Math.max(0, Math.floor(unread)) : 0
  const mode = status === '在线' ? 'online' : status === '会话已过期' || status === '离线' ? 'offline' : 'pending'
  return `<li class="ma-account${current ? ' ma-current' : ''}">
    <button type="button" class="ma-pick" ${current ? 'aria-current="true"' : ''}
      title="${current ? '当前账户' : '切换到'} ${esc(id)}">
      ${avatar(id, id)}
      <span class="ma-info">
        <bdi dir="ltr">${esc(id)}</bdi>
        <small class="ma-state" data-mode="${mode}">
          ${esc(status)}${current ? `<span class="ma-selected">${icon('check', 13)}当前账户</span>` : ''}
        </small>
      </span>
      ${count ? `<span class="ma-unread" aria-label="${count} 条未读" title="${count} 条未读">${count > 999 ? '999+' : count}</span>` : ''}
    </button>
    <button type="button" class="mdr-icon-btn ma-out" aria-label="退出 ${esc(id)}" title="退出 ${esc(id)}">${icon('logout', 18)}</button>
  </li>`
}

export function openAccounts(options: AccountsOptions) {
  const existing = document.querySelector<HTMLDialogElement>('dialog.mx-accounts[open]')
  if (existing) return existing
  const { accounts } = options
  const dialog = modal(
    '管理账户',
    `<button type="button" class="ma-scope" role="switch" aria-checked="${options.combined}" aria-labelledby="ma-scope-label" aria-describedby="ma-scope-description">
      <span><b id="ma-scope-label">合并会话列表</b>
      <small id="ma-scope-description">在同一列表查看所有账户的对话</small></span>
      <span class="ma-track" aria-hidden="true"></span>
    </button>
    ${accounts.length ? `<ul class="ma-list" aria-label="已添加的账户">${accounts.map(accountRow).join('')}</ul>` : '<p>暂无已登录的账户</p>'}
    <div class="actions"><button type="button" class="mdr-btn mdr-btn-tonal ma-add">${icon('plus', 16)}添加账户</button></div>`,
    'mx-accounts',
  )
  dialog.setAttribute('aria-label', '管理账户')
  const scope = dialog.querySelector<HTMLButtonElement>('.ma-scope')!
  scope.onclick = () => {
    const combined = scope.getAttribute('aria-checked') !== 'true'
    options.setCombined(combined)
    scope.setAttribute('aria-checked', String(combined))
  }
  dialog.querySelector<HTMLButtonElement>('.ma-add')!.onclick = () => {
    dialog.close()
    options.add()
  }
  dialog.querySelectorAll('.ma-account').forEach((row, i) => {
    const { id, current } = accounts[i]
    row.querySelector<HTMLButtonElement>('.ma-pick')!.onclick = () => {
      dialog.close()
      if (!current) options.activate(id)
    }
    row.querySelector<HTMLButtonElement>('.ma-out')!.onclick = () => {
      dialog.close()
      options.logout(id)
    }
  })
  return dialog
}
