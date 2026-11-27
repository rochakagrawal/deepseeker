import { hasNative, nativeSend } from '../services/native.js'

/** 纯文本复制：桌面壳里 WKWebView 会拦下 navigator.clipboard，改走原生
 *  剪贴板桥（与富文本复制同一机制）；浏览器里用 Clipboard API，最后退回
 *  execCommand 的老办法（局域网 HTTP 的手机也能用）。 */
export const copyText = async (text: string): Promise<boolean> => {
  if (hasNative()) {
    try {
      const html = String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .split('\n')
        .join('<br>')
      nativeSend({ type: 'copy', html: `<pre>${html}</pre>`, text })
      return true
    } catch {
      // 落到下面的常规路径。
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 剪贴板权限受限时尝试兼容方式。
  }

  // 兼容手机通过局域网 HTTP 访问的情况。
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.readOnly = true
  textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'

  try {
    document.body.appendChild(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}
