import type { MatrixClient } from 'matrix-js-sdk'
import {
  CryptoEvent,
  VerificationPhase as Phase,
  VerificationRequestEvent,
  VerifierEvent,
  decodeRecoveryKey,
  deriveRecoveryKeyFromPassphrase,
  DecryptionKeyDoesNotMatchError,
  type CryptoApi,
  type GeneratedSecretStorageKey,
  type VerificationRequest,
  type Verifier,
} from 'matrix-js-sdk/lib/crypto-api/index.js'
import {
  createIdentityAndBackup,
  hasBackupSecret,
  inspectSetup,
  readBackupSecret,
  repairBackupSecret,
  SetupError,
  type Setup,
} from './trust-setup'
import { iconSvg } from '../../shared/icons'
import './trust.css'

const SAS = 'm.sas.v1'
let unbindActive: (() => void) | undefined

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function button(text: string, run: () => void, className = '') {
  const b = el('button', text, 'mdr-btn ' + (className || 'mdr-btn-tonal'))
  b.type = 'button'
  b.onclick = run
  return b
}

// The recovery key opens server-side secret storage, not the room key backup directly.
// Only allow the SDK to request this one secret, and only during this operation.
async function unlock(
  client: MatrixClient,
  api: CryptoApi,
  input: HTMLInputElement,
  phrase: boolean,
  alive: () => boolean,
) {
  let value = input.value
  input.value = ''
  const keyInfo = await client.secretStorage.getKey()
  if (!keyInfo) throw new Error('No default storage key')
  const [id, info] = keyInfo
  const p = info.passphrase
  if (phrase && (p?.algorithm !== 'm.pbkdf2' || (p.bits ?? 256) !== 256)) throw new Error('No passphrase')
  const key = phrase
    ? await deriveRecoveryKeyFromPassphrase(value, p.salt, p.iterations, p.bits)
    : decodeRecoveryKey(value.replace(/\s+/g, ''))
  value = ''
  const callbacks = client.cryptoCallbacks
  const previous = callbacks.getSecretStorageKey
  try {
    if (!(await client.secretStorage.checkKey(key, info)) || !alive()) throw new Error('Invalid key')
    callbacks.getSecretStorageKey = async ({ keys }, name) =>
      alive() && name === 'm.megolm_backup.v1' && Object.hasOwn(keys, id) ? [id, key] : null
    // The SDK checks the public key of the current backup before caching its decryption key.
    await api.loadSessionBackupPrivateKeyFromSecretStorage()
  } finally {
    callbacks.getSecretStorageKey = previous
    key.fill(0)
  }
}

export function attachTrust(client: MatrixClient, notify: (text: string) => void) {
  // Account switching can keep several SDK clients running. Only the selected
  // client may display a verification prompt or keep a recovery key visible.
  unbindActive?.()
  const api = client.getCrypto()
  const user = client.getUserId()
  const device = client.getDeviceId()
  if (!api || !user || !device) {
    return { open: () => notify('加密服务尚未就绪，请稍后再试'), destroy() {} }
  }

  const dialog = el('dialog', '', 'mx-trust')
  dialog.setAttribute('aria-label', '设备与加密')
  const header = el('header')
  const title = el('div')
  title.append(el('h2', '设备与加密'), el('p', user))
  const close = el('button', '', 'mdr-icon-btn')
  close.type = 'button'
  close.onclick = () => dialog.close()
  close.innerHTML = iconSvg('close')
  close.setAttribute('aria-label', '关闭')
  header.append(title, close)
  const pairing = el('section', '', 'mt-pair')
  const devices = el('section')
  const backup = el('section')
  const progress = el('p', '', 'mt-progress')
  pairing.setAttribute('aria-live', 'polite')
  progress.setAttribute('role', 'status')
  dialog.append(header, pairing, devices, backup, progress)
  document.body.append(dialog)

  let disposed = false
  let restoring = false
  let requesting = false
  let deviceRev = 0
  let backupRev = 0
  let request: VerificationRequest | undefined
  let verifier: Verifier | undefined
  let comparing = false
  let confirmed = false
  let timer: number | undefined
  let deviceTimer: number | undefined
  let setup: { clear(): void; busy: boolean } | undefined

  const report = (message: string) => {
    if (disposed) return
    progress.textContent = message
    if (!dialog.open) notify(message)
  }

  const refreshDevices = async () => {
    const rev = ++deviceRev
    const summary = el('div', '', 'mt-row')
    const identity = el('div')
    const status = el('p')
    identity.append(el('h3', '此设备'), el('code', device), status)
    summary.append(identity)
    const list = el('div', '', 'mt-list')
    devices.replaceChildren(summary, list)
    try {
      const mine = await api.getDeviceVerificationStatus(user, device)
      if (disposed || deviceRev !== rev) return
      status.textContent = mine?.crossSigningVerified ? '已通过交叉签名验证' : '尚未通过交叉签名验证'
      const { devices: all } = await client.getDevices()
      if (disposed || deviceRev !== rev) return
      const others = all.filter((d) => d.device_id !== device)
      if (others.length && !mine?.crossSigningVerified)
        summary.append(button('验证此设备', () => void start(), 'mdr-btn-filled'))
      if (!others.length) list.append(el('p', '暂无其他已登录的设备'))
      for (const d of others) {
        const row = el('div', '', 'mt-row')
        const details = el('div')
        const state = el('p', '正在检查…')
        details.append(el('bdi', d.display_name || '其他设备'), el('code', d.device_id), state)
        row.append(details)
        list.append(row)
        void api
          .getDeviceVerificationStatus(user, d.device_id)
          .then((s) => {
            if (disposed || deviceRev !== rev) return
            state.textContent = !s ? '尚未同步' : s.blocked ? '已屏蔽' : s.isVerified() ? '已验证' : '未验证'
            if (s && !s.blocked && (!s.isVerified() || !mine?.crossSigningVerified)) {
              row.append(button('核对表情', () => void start(d.device_id)))
            }
          })
          .catch(() => {
            state.textContent = '无法获取验证状态'
          })
      }
    } catch {
      if (!disposed && deviceRev === rev) {
        if (!status.textContent) status.textContent = '签名状态未知'
        list.replaceChildren(
          el('p', '无法获取设备列表。'),
          button('重试', () => void refreshDevices()),
        )
      }
    }
  }

  const refreshBackup = async (force = false) => {
    if (restoring || setup || disposed) return
    const rev = ++backupRev
    const current = () => !disposed && rev === backupRev
    const heading = el('div', '', 'mt-row')
    heading.append(
      el('h3', '历史消息密钥'),
      button('刷新', () => void refreshBackup(true)),
    )
    backup.replaceChildren(heading, el('p', '正在检查备份…'))
    try {
      if (force) await api.checkKeyBackupAndEnable()
      const info = await api.getKeyBackupInfo()
      if (!current()) return
      if (!info) {
        const mode = await inspectSetup(client, api)
        if (!current()) return
        if (mode === 'locked') {
          backup.replaceChildren(
            heading,
            el('p', '检测到已有加密设置。请在持有签名密钥的设备上开启备份，或先验证此设备。'),
          )
          return
        }
        backup.replaceChildren(
          heading,
          el(
            'p',
            mode === 'fresh'
              ? '首次设置会为此账户创建加密身份，把会话密钥加密后备份到你的 Matrix 服务器。'
              : '已有加密身份。可以为此账户开启首次密钥备份。',
          ),
          button(mode === 'fresh' ? '设置身份与备份' : '开启首次备份', () => beginSetup(mode), 'mdr-btn-filled'),
        )
        return
      }
      const [trust, stored, key] = await Promise.all([
        api.isKeyBackupTrusted(info),
        readBackupSecret(client),
        client.secretStorage.getKey(),
      ])
      if (!current()) return
      const signed = trust.trusted ? '签名已验证' : '签名尚未验证'
      backup.replaceChildren(heading, el('p', `备份 v${info.version} · ${info.count} 份会话密钥 · ${signed}`))
      if (!key || !hasBackupSecret(stored, key[0])) {
        const canRepair =
          !stored &&
          trust.matchesDecryptionKey &&
          key?.[1].mac &&
          key[1].algorithm === 'm.secret_storage.v1.aes-hmac-sha2'
        const warning = el(
          'p',
          canRepair
            ? '备份设置未完成。只有本机持有备份密钥时，退出登录会导致历史消息无法恢复。请勿退出，先用原恢复密钥完成设置。'
            : '恢复密钥暂时无法解锁此备份。请在持有备份密钥的设备上检查设置，修复前请勿退出该设备。',
          'mt-warning',
        )
        warning.setAttribute('role', 'alert')
        backup.append(warning)
        if (canRepair)
          backup.append(button('补存备份密钥', () => beginSetup({ version: info.version }), 'mdr-btn-filled'))
        if (!trust.matchesDecryptionKey) return
      }
      const input = el('input', '', 'mdr-input')
      input.type = 'password'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.maxLength = 1024
      let phrase = false
      if (!trust.matchesDecryptionKey) {
        if (!key) return
        const mode = () => {
          input.value = ''
          input.placeholder = phrase ? '输入恢复口令' : '输入恢复密钥'
          input.setAttribute('aria-label', input.placeholder)
        }
        mode()
        backup.append(el('p', '可先验证此设备，或使用恢复密钥在本机解锁备份。'), input)
        if (key[1].passphrase?.algorithm === 'm.pbkdf2') {
          const toggle = button('使用恢复口令', () => {
            phrase = !phrase
            mode()
            toggle.textContent = phrase ? '使用恢复密钥' : '使用恢复口令'
            input.focus()
          })
          backup.append(toggle)
        }
      } else backup.append(el('p', '本机持有匹配的备份密钥，可以恢复历史消息。'))

      const restore = async () => {
        if (restoring || !current()) return
        if (!trust.matchesDecryptionKey && !input.value) return input.focus()
        restoring = true
        backup.querySelectorAll('input, button').forEach((item) => item.setAttribute('disabled', ''))
        let unlocked = trust.matchesDecryptionKey
        try {
          if (!unlocked) {
            report('正在解锁备份…')
            await unlock(client, api, input, phrase, current)
            if (!current()) return
            unlocked = true
          }
          const result = await api.restoreKeyBackup({
            progressCallback: (p) => {
              if (!current()) return
              progress.textContent =
                p.stage === 'fetch'
                  ? '正在下载备份…'
                  : `已处理 ${p.successes + p.failures} / ${p.total} 份密钥`
            },
          })
          report(`恢复完成，已导入 ${result.imported} / ${result.total} 份会话密钥。`)
        } catch (error) {
          report(
            error instanceof DecryptionKeyDoesNotMatchError
              ? '恢复密钥与当前备份不匹配，已停止恢复。'
              : unlocked
                ? '无法读取备份，请检查网络并刷新备份后重试。'
                : '解锁失败，请核对恢复密钥或口令及网络连接。',
          )
        } finally {
          restoring = false
          if (current()) void refreshBackup()
        }
      }
      backup.append(button('恢复密钥', () => void restore(), 'mdr-btn-filled'))
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault()
          void restore()
        }
      }
    } catch {
      if (current()) backup.replaceChildren(heading, el('p', '无法检查备份状态，请稍后刷新。'))
    }
  }

  function beginSetup(mode: Exclude<Setup, 'locked'> | { version: string }) {
    if (!api || setup || disposed || restoring || request || requesting) return
    const cryptoApi = api
    ++backupRev
    let recovery: GeneratedSecretStorageKey | undefined
    let rejectPassword: (() => void) | undefined
    const key = el('input', '', 'mdr-input mt-key')
    const confirm = el('input', '', 'mdr-input')
    const password = el('input', '', 'mdr-input')
    for (const field of [key, confirm, password]) {
      field.type = 'password'
      field.spellcheck = false
      field.autocomplete = 'off'
      field.setAttribute('translate', 'no')
    }
    key.readOnly = true
    key.setAttribute('aria-label', '新恢复密钥')
    const repair = typeof mode === 'object'
    const existing = mode === 'storage' || repair
    confirm.placeholder = existing ? '输入现有恢复密钥' : '重新输入已保存的完整恢复密钥'
    confirm.setAttribute('aria-label', confirm.placeholder)
    confirm.maxLength = 128
    password.placeholder = '输入 Matrix 登录密码'
    password.setAttribute('aria-label', password.placeholder)
    const hide = () => {
      key.type = 'password'
      reveal.textContent = '显示恢复密钥'
    }
    const reveal = button('显示恢复密钥', () => {
      if (key.type === 'text') return hide()
      key.type = 'text'
      reveal.textContent = '隐藏恢复密钥'
      key.select()
    })
    const state = {
      busy: false,
      clear() {
        rejectPassword?.()
        document.removeEventListener('visibilitychange', hide)
        window.removeEventListener('blur', hide)
        key.value = confirm.value = password.value = ''
        recovery?.privateKey.fill(0)
        recovery = undefined
        setup = undefined
        devices.hidden = close.disabled = false
        backup.replaceChildren()
      },
    }
    setup = state
    devices.hidden = true
    progress.textContent = ''
    const alive = () => setup === state && !disposed && dialog.open
    const end = (message: string) => {
      if (!alive()) return
      state.clear()
      report(message)
      void refreshDevices()
      void refreshBackup(true)
    }
    const cancel = button('取消', () => end('已取消设置。'))
    const loading = (text: string) => {
      state.busy = close.disabled = true
      backup.replaceChildren(el('h3', text), el('p', '请保留已保存的恢复密钥，完成前请勿退出。'))
    }
    const promptPassword = () =>
      new Promise<string>((resolve, reject) => {
        rejectPassword = () => reject(new Error('Cancelled'))
        state.busy = close.disabled = false
        const submit = button(
          '验证密码',
          () => {
            if (!alive() || !password.value) return password.focus()
            rejectPassword = undefined
            resolve(password.value)
            password.value = ''
            loading('正在验证身份…')
          },
          'mdr-btn-filled',
        )
        backup.replaceChildren(
          el('h3', '确认账户身份'),
          el('p', '服务器要求使用当前账户的密码确认此次设置。'),
          password,
          submit,
          cancel,
        )
        password.onkeydown = (e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            submit.click()
          }
        }
        password.focus()
      })
    const create = async () => {
      if (!alive() || state.busy) return
      if (existing) {
        try {
          recovery = { privateKey: decodeRecoveryKey(confirm.value.replace(/\s+/g, '')) }
        } catch {
          report('恢复密钥格式不正确。')
          return
        }
      }
      if (!recovery || (!existing && !matches())) return
      key.value = confirm.value = ''
      progress.textContent = ''
      loading(repair ? '正在补存备份密钥…' : '正在开启加密备份…')
      try {
        if (repair) {
          await repairBackupSecret(client, cryptoApi, mode.version, recovery.privateKey, alive)
          return end('备份密钥已补存。请妥善保管原恢复密钥。')
        }
        await createIdentityAndBackup(client, cryptoApi, mode, recovery, promptPassword, alive)
        end('密钥备份已开启。请妥善保管恢复密钥。')
      } catch (error) {
        end(
          error instanceof SetupError
            ? error.message
            : '设置未完成，请勿退出。请保留恢复密钥，检查网络并刷新状态。',
        )
      }
    }
    const matches = () => !!key.value && confirm.value.replace(/\s+/g, '') === key.value.replace(/\s+/g, '')
    const submit = button(
      repair ? '确认补存' : existing ? '开启备份' : '已保存，开启备份',
      () => void create(),
      'mdr-btn-filled',
    )
    submit.disabled = true
    confirm.oninput = () => {
      submit.disabled = existing ? !confirm.value.trim() : !matches()
      if (!existing) {
        const mismatch = !!confirm.value.trim() && !matches()
        confirm.setAttribute('aria-invalid', String(mismatch))
        progress.textContent = mismatch ? '输入的恢复密钥与新密钥不一致。' : ''
      }
    }
    if (existing) {
      backup.replaceChildren(
        el('h3', '沿用现有恢复密钥'),
        el(
          'p',
          repair
            ? '请勿退出。将用原恢复密钥加密本机的备份密钥，再存入服务器。现有备份和身份将保留。'
            : '此密钥只在本机解锁已有的加密存储。',
        ),
        confirm,
        submit,
        cancel,
      )
      return
    }
    backup.replaceChildren(el('p', '正在生成恢复密钥…'), cancel)
    void cryptoApi
      .createRecoveryKeyFromPassphrase()
      .then((generated) => {
        if (!alive() || !generated.encodedPrivateKey) {
          generated.privateKey.fill(0)
          return end('无法生成恢复密钥。')
        }
        key.value = generated.encodedPrivateKey
        generated.encodedPrivateKey = undefined
        recovery = generated
        document.addEventListener('visibilitychange', hide)
        window.addEventListener('blur', hide)
        backup.replaceChildren(
          el('h3', '保存恢复密钥'),
          el('p', '请将密钥保存在密码管理器或离线安全位置。持有它的人可能读取你的聊天记录，请勿分享。'),
          key,
          reveal,
          el('p', '从保存的位置取回密钥，再输入一次以确认。确认前不会修改账户。'),
          confirm,
          submit,
          cancel,
        )
      })
      .catch(() => end('无法生成恢复密钥。'))
  }

  function detach() {
    window.clearTimeout(timer)
    request?.off(VerificationRequestEvent.Change, update)
    verifier?.off(VerifierEvent.ShowSas, update)
    request = verifier = undefined
    comparing = confirmed = false
  }

  function finish(text: string) {
    detach()
    pairing.replaceChildren()
    devices.inert = false
    report(text)
    if (dialog.open) {
      void refreshDevices()
      void refreshBackup()
    }
  }

  function update() {
    const req = request
    if (!req || disposed) return
    if (req.phase === Phase.Done) return finish('表情核对成功，设备验证完成。')
    if (!req.pending)
      return finish(req.phase === Phase.Cancelled ? '验证已取消或超时。' : '已在其他设备上处理。')
    const note = el('p')
    const actions = el('div', '', 'mt-actions')
    const cancel = button('取消验证', () => {
      cancel.disabled = true
      void req
        .cancel()
        .catch(() => {})
        .finally(() => {
          if (request === req) finish('已停止验证。')
        })
    })
    actions.append(cancel)
    pairing.replaceChildren(
      el('h3', '验证设备'),
      el('code', req.otherDeviceId ?? '等待其他设备响应'),
      note,
      actions,
    )
    if (req.phase === Phase.Requested && !req.initiatedByMe && !req.accepting) {
      note.textContent = '请确认你正在另一台设备上发起验证。如果没有，请取消。'
      const accept = button(
        '接受请求',
        () => {
          accept.disabled = true
          void req
            .accept()
            .then(() => {
              if (req === request) update()
            })
            .catch(() => {
              if (request === req) {
                accept.disabled = false
                note.textContent = '无法接受请求，请重试。'
              }
            })
        },
        'mdr-btn-filled',
      )
      actions.append(accept)
    } else if (req.phase === Phase.Ready && !comparing) {
      if (!req.otherPartySupportsMethod(SAS)) {
        note.textContent = '另一台设备不支持表情验证。'
        return
      }
      note.textContent = '请将两台设备放在一起，准备核对表情。'
      actions.append(
        button(
          '开始核对',
          () => {
            comparing = true
            update()
            void req
              .startVerification(SAS)
              .then(() => {
                if (req === request) update()
              })
              .catch(() => {
                if (request === req && !verifier) finish('无法发起表情核对，请重新验证。')
              })
          },
          'mdr-btn-filled',
        ),
      )
    } else if (req.phase === Phase.Started && req.verifier && req.chosenMethod === SAS) {
      if (req.verifier !== verifier) {
        verifier = req.verifier
        verifier.on(VerifierEvent.ShowSas, update)
        void verifier.verify().catch(() => {
          if (request === req) finish('验证已取消或连接中断。')
        })
      }
      const check = verifier.getShowSasCallbacks()
      if (confirmed || !check) {
        note.textContent = '请在另一台设备上继续验证…'
        return
      }
      const { emoji, decimal } = check.sas
      const showEmoji = emoji?.length === 7
      if (!showEmoji && decimal?.length !== 3) {
        note.textContent = '未收到完整的验证信息，请取消验证。'
        return
      }
      note.textContent = `逐一核对两台设备上的${showEmoji ? '七个表情' : '三组数字'}，内容和顺序都相同才可确认。`
      const symbols = el('div', '', showEmoji ? 'mt-symbols' : 'mt-digits')
      if (showEmoji) {
        for (const [symbol, label] of emoji) {
          const cell = el('span', symbol)
          cell.append(el('small', label))
          symbols.append(cell)
        }
      } else symbols.textContent = decimal!.join('　')
      pairing.insertBefore(symbols, actions)
      actions.replaceChildren(
        button(
          '不一致',
          () => {
            check.mismatch()
            if (request === req) finish('已拒绝验证，请检查账户中的设备。')
          },
          'mt-danger',
        ),
        button(
          '完全一致',
          () => {
            if (request !== req || check !== verifier?.getShowSasCallbacks() || confirmed) return
            confirmed = true
            update()
            void check.confirm().catch(() => {
              if (request === req) finish('确认失败，请重新验证。')
            })
          },
          'mdr-btn-filled',
        ),
      )
    } else note.textContent = '请在另一台设备上继续验证…'
  }

  function watch(req: VerificationRequest) {
    if (
      disposed ||
      setup ||
      !req.isSelfVerification ||
      req.otherUserId !== user ||
      req.roomId ||
      !req.pending
    )
      return
    if (request) {
      // Another device may have sent its own request while ours was in flight.
      if (req.initiatedByMe && req.transactionId !== request.transactionId) void req.cancel().catch(() => {})
      return
    }
    request = req
    devices.inert = true
    progress.textContent = ''
    req.on(VerificationRequestEvent.Change, update)
    if (req.timeout != null)
      timer = window.setTimeout(() => {
        if (req === request) {
          finish('验证已超时，请重试。')
          void req.cancel().catch(() => {})
        }
      }, req.timeout)
    update()
    if (!dialog.open) open()
    pairing.scrollIntoView({ block: 'nearest' })
  }

  async function start(id?: string) {
    if (request || requesting || disposed || !api || !user) return
    requesting = true
    devices.inert = true
    progress.textContent = '正在发送验证请求…'
    try {
      watch(await (id ? api.requestDeviceVerification(user, id) : api.requestOwnUserVerification()))
      if (!request) report('请求已过期，请重试。')
    } catch {
      report('无法发送验证请求，请检查网络及其他设备上的交叉签名设置。')
    } finally {
      requesting = false
      devices.inert = Boolean(request)
    }
  }

  function open() {
    if (disposed || dialog.open) return
    dialog.showModal()
    void refreshDevices()
    void refreshBackup()
  }

  // In a real sync the device signature often arrives *after* SAS reaches Done.
  const changed = (users: string[]) => {
    if (!dialog.open || disposed || !users.includes(user)) return
    window.clearTimeout(deviceTimer)
    deviceTimer = window.setTimeout(() => {
      if (!disposed && dialog.open) void refreshDevices()
    }, 180)
  }
  const cached = () => {
    if (dialog.open && !restoring) void refreshBackup()
  }
  dialog.oncancel = (event) => {
    if (setup?.busy) event.preventDefault()
  }
  function clearInputs() {
    setup?.clear()
    backup.querySelectorAll('input').forEach((input) => {
      input.value = ''
    })
  }
  dialog.onclose = clearInputs
  client.on(CryptoEvent.VerificationRequestReceived, watch)
  client.on(CryptoEvent.KeyBackupDecryptionKeyCached, cached)
  client.on(CryptoEvent.DevicesUpdated, changed)
  function destroy() {
    if (disposed) return
    disposed = true
    if (unbindActive === destroy) unbindActive = undefined
    clearInputs()
    window.clearTimeout(deviceTimer)
    detach()
    client.off(CryptoEvent.VerificationRequestReceived, watch)
    client.off(CryptoEvent.KeyBackupDecryptionKeyCached, cached)
    client.off(CryptoEvent.DevicesUpdated, changed)
    dialog.close()
    dialog.remove()
  }
  unbindActive = destroy
  return { open, destroy }
}
