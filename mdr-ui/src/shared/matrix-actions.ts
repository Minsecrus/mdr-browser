import { mdrBridge } from './mdr-bridge'
import { getLocale, showToast } from './nav-shell'

export const MATRIX_KEYWORDS = 'matrix 矩阵 聊天 消息 通讯 chat messages'

// Let overlays close only after the native window accepts the request.
export async function openMatrix(): Promise<boolean> {
  try {
    await mdrBridge.browser.openUrl('mdr://matrix/')
    return true
  } catch {
    showToast(getLocale() === 'zh' ? '请在普通窗口打开 Matrix' : 'Open Matrix in a regular window')
    return false
  }
}

// The native host resolves the current HTTP(S) page when no excerpt is supplied.
// No room ID or send action is passed. The recipient is selected in Matrix.
export async function shareToMatrix(text?: string): Promise<boolean> {
  const zh = getLocale() === 'zh'
  if (!mdrBridge.isNative()) {
    showToast(zh ? '请在 MDR 浏览器中分享' : 'Share from MDR Browser')
    return false
  }
  if (text !== undefined && new TextEncoder().encode(text).length > 16 * 1024) {
    showToast(zh ? '摘录太长，请选择较短的段落' : 'Select a shorter excerpt')
    return false
  }
  try {
    await mdrBridge.raw('browser.shareToMatrix', text === undefined ? {} : { text })
    return true
  } catch {
    showToast(zh ? '无法分享，请在普通窗口打开网页后重试' : 'Open a web page in a regular window and try again')
    return false
  }
}
