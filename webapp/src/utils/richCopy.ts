import { hasNative, nativeSend } from '../services/native.js'

/**
 * 富文本复制（旧版移植）：复制答案/选区时同时带上 HTML 与纯文本两种口味，
 * 粘进 Notes、Word、邮件时保留加粗、代码、列表，而不带应用自己的字号和
 * 主题色。桌面壳在场时由壳写剪贴板（WebKit 自己的复制会掺入计算样式）。
 */

/**
 * 粘进别人编辑器的标记：保留格式、去掉应用主题。内联样式带着应用的字号
 * （粘进 Gmail 会比周围邮件大一号），所以只留语义标签；标题降为粗体段落。
 */
export const pasteReady = (clone: Node): Node => {
  if (!(clone instanceof Element)) {
    return clone
  }
  for (const chrome of clone.querySelectorAll('button, [data-copy-strip]')) {
    chrome.remove()
  }
  // 时间、工具、来源与核对行是关于本应用的读数，不属于答案；复制时剔除
  // （旧版 no-copy 规则的移植）。屏幕上仍然显示它们。
  for (const paragraph of clone.querySelectorAll('p, li, blockquote')) {
    const text = (paragraph.textContent || '').trim()
    if (
      /^Answered in /.test(text) ||
      /^\(?Verification:/.test(text) ||
      /^(?:Tools|Data|Sources?|References?|Citations?)\s*[:：]/.test(text) ||
      // Engine notes, not the answer: an uncertainty caveat or a "not checked"
      // line belongs on screen, not in what the reader pastes elsewhere.
      /^\(?The sources (disagree|give conflicting)/i.test(text) ||
      /^No (web search|source|sources) (was run|could be checked)/i.test(text)
    ) {
      paragraph.remove()
    }
  }
  // 标题会以编辑器的标题字号到达；粗体段落则跟随周围的正文。
  for (const heading of clone.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const paragraph = document.createElement('p')
    const strong = document.createElement('strong')
    strong.textContent = heading.textContent || ''
    paragraph.appendChild(strong)
    heading.replaceWith(paragraph)
  }
  const elements =
    clone.nodeType === Node.ELEMENT_NODE
      ? [clone, ...clone.querySelectorAll('*')]
      : [...clone.querySelectorAll('*')]
  for (const element of elements) {
    if (element instanceof Element) {
      element.removeAttribute('style')
      element.removeAttribute('class')
      element.removeAttribute('id')
      element.removeAttribute('data-copy-strip')
    }
  }
  return clone
}

/** 块级元素后补换行：粘进纯文本输入框时保留换行结构 */
const plainTextFrom = (node: Node): string => {
  if (!(node instanceof Element)) {
    return node.textContent || ''
  }
  const host = node.cloneNode(true)
  if (host instanceof Element) {
    for (const block of host.querySelectorAll('p, pre, div, li, h1, h2, h3, h4, h5, h6, tr, br')) {
      block.insertAdjacentText('afterend', '\n')
    }
  }
  return (host.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
}

/** 复制一个已渲染的节点（整条回答）：富文本 + 纯文本双口味 */
export const copyRich = async (node: Node | null): Promise<boolean> => {
  if (!node) {
    return false
  }
  const clean = pasteReady(node.cloneNode(true))
  const host = document.createElement('div')
  host.appendChild(clean)
  const html = host.innerHTML
  const plain = plainTextFrom(host) || host.textContent || ''
  if (hasNative()) {
    // 壳写剪贴板，标记原样到达：WebKit 会掺入应用的字号和颜色。
    nativeSend({ type: 'copy', html, text: plain })
    return true
  }
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      }),
    ])
    return true
  } catch {
    // 不支持双口味时退回纯文本。
    try {
      await navigator.clipboard.writeText(plain)
      return true
    } catch {
      return false
    }
  }
}

/** 选中即富复制：Cmd+C 带格式；选区里的控件与提示点不漏进粘贴。 */
export const installRichCopyListener = (): void => {
  document.addEventListener('copy', (event) => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return
    }
    const container = document.createElement('div')
    container.appendChild(pasteReady(selection.getRangeAt(0).cloneContents()))
    const html = container.innerHTML
    const textHost = container.cloneNode(true)
    if (textHost instanceof Element) {
      for (const block of textHost.querySelectorAll('p, pre, div, li, h1, h2, h3, h4, h5, h6, tr, br')) {
        block.insertAdjacentText('afterend', '\n')
      }
    }
    const plain =
      (textHost.textContent || '').replace(/\n{3,}/g, '\n\n').trim() || selection.toString()
    if (!html || html === plain) {
      return
    }
    event.preventDefault()
    if (hasNative()) {
      nativeSend({ type: 'copy', html, text: plain })
      return
    }
    event.clipboardData?.setData('text/html', html)
    event.clipboardData?.setData('text/plain', plain)
  })
}
