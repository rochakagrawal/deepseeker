import { useEffect } from 'react'
import { useHighlights, type Highlight } from '../../services/chat/highlights.js'
import { askText } from '../base/dialogState.js'
import { translate } from '../../i18n/index.js'

/**
 * 高亮的绘制层（V1 的 applyHighlights 移植）：回答渲染完成后，按文本 +
 * 前后文 + 起始偏移重新定位每条高亮，把命中的文字包进 <mark>。
 * 流式生成时内容一直在变，所以等 DOM 稳定片刻再画；重画前先拆掉旧标记。
 */

/** 消息正文里的字符偏移（对应 V1 的 textOffset） */
const textOffset = (root: HTMLElement, node: Node, offset: number): number => {
  const range = document.createRange()
  range.selectNodeContents(root)
  try {
    range.setEnd(node, offset)
  } catch {
    return 0
  }
  return range.toString().length
}

/** 偏移区间 → Range，可跨元素边界（对应 V1 的 rangeFromOffsets） */
const rangeFromOffsets = (root: HTMLElement, start: number, end: number): Range | null => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let seen = 0
  let started = false
  let node = walker.nextNode()
  while (node) {
    const length = node.nodeValue ? node.nodeValue.length : 0
    if (!started && seen + length >= start) {
      range.setStart(node, Math.max(0, start - seen))
      started = true
    }
    if (started && seen + length >= end) {
      range.setEnd(node, Math.min(length, Math.max(0, end - seen)))
      return range
    }
    seen += length
    node = walker.nextNode()
  }
  return null
}

/** 把 Range 里的文字包成 mark；跨段落时每段一个 mark、同一个 id */
const wrapRange = (range: Range | null, color: string, id: string, hasNote = false): void => {
  if (!range) {
    return
  }
  const container = range.commonAncestorContainer
  const root =
    container.nodeType === 3 ? (container.parentNode as HTMLElement | null) : (container as HTMLElement)
  if (!root) {
    return
  }
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const text = node as Text
    if (text.nodeValue) {
      try {
        if (range.intersectsNode(text)) {
          nodes.push(text)
        }
      } catch {
        // 已脱离文档的节点，跳过。
      }
    }
    node = walker.nextNode()
  }
  for (const textNode of nodes) {
    const sub = document.createRange()
    sub.selectNodeContents(textNode)
    if (textNode === range.startContainer) sub.setStart(textNode, range.startOffset)
    if (textNode === range.endContainer) sub.setEnd(textNode, range.endOffset)
    if (sub.collapsed) continue
    const mark = document.createElement('mark')
    mark.className = 'ds-hl'
    mark.dataset.color = color
    mark.dataset.hl = id
    if (hasNote) {
      // 有笔记的高亮带虚线下的标记，一眼能看出哪里被批注过。
      mark.dataset.note = '1'
      mark.title = 'Note — click to edit'
    }
    try {
      sub.surroundContents(mark)
    } catch {
      // 放不进去的节点保持原样，其余照常。
    }
  }
}

/** 旧标记拆掉，恢复成纯文本（重画前调用） */
const unwrapMarks = (root: HTMLElement): void => {
  for (const mark of [...root.querySelectorAll('mark.ds-hl')]) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    parent.normalize()
  }
}

/** 文本在正文里的最佳位置（V1 的 locateHighlight：前后文各命中 +2，起点 +1） */
const locate = (body: HTMLElement, highlight: Highlight): Range | null => {
  const text = body.textContent || ''
  const needle = highlight.text || ''
  if (!needle) return null
  let best = -1
  let bestScore = -1
  let from = 0
  for (;;) {
    const at = text.indexOf(needle, from)
    if (at < 0) break
    let score = 0
    if (highlight.before && text.slice(Math.max(0, at - 24), at).endsWith(highlight.before.slice(-24))) {
      score += 2
    }
    if (
      highlight.after &&
      text.slice(at + needle.length, at + needle.length + 24).startsWith(highlight.after.slice(0, 24))
    ) {
      score += 2
    }
    if (Number.isFinite(highlight.start) && Math.abs(at - highlight.start) < 40) score += 1
    if (score > bestScore) {
      bestScore = score
      best = at
    }
    from = at + 1
  }
  return best < 0 ? null : rangeFromOffsets(body, best, best + needle.length)
}

/**
 * 页面级绘制器：监听 DOM 变化（流式输出、切换会话都会重建内容），
 * 稳定 350ms 后按需重画可见的助手消息。
 */
export const HighlightLayer = ({ sessionId }: { sessionId: string | null }) => {
  useEffect(() => {
    if (!sessionId) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const paint = () => {
      const map = useHighlights.getState().bySession[sessionId] ?? {}
      for (const element of document.querySelectorAll<HTMLElement>('[data-message-role="assistant"]')) {
        const messageId = element.dataset.messageId || ''
        const list = map[messageId] ?? []
        const body = element.querySelector<HTMLElement>('[data-highlight-body]') ?? element
        unwrapMarks(body)
        for (const highlight of list) {
          wrapRange(locate(body, highlight), highlight.color, highlight.id, Boolean(highlight.note))
        }
      }
    }
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(paint, 350)
    }
    schedule()
    // 点已有高亮即可编辑它的笔记（没有列表也能改）。
    const onClick = (event: MouseEvent) => {
      const mark = event.target instanceof Element ? event.target.closest<HTMLElement>('mark.ds-hl') : null
      if (!mark) {
        return
      }
      const id = mark.dataset.hl || ''
      const message = mark.closest<HTMLElement>('[data-message-role="assistant"]')
      const messageId = message?.dataset.messageId || ''
      const list = useHighlights.getState().bySession[sessionId]?.[messageId] ?? []
      const highlight = list.find((item) => item.id === id)
      if (!highlight) {
        return
      }
      void (async () => {
        const note = await askText({
          title: translate('noteTitle'),
          message: translate('noteHint'),
          defaultValue: highlight.note ?? '',
          multiline: true,
          confirmLabel: translate('dialogOk'),
          cancelLabel: translate('dialogCancel'),
        })
        if (note === null) {
          return
        }
        const value = note.trim()
        useHighlights.getState().setMessage(
          sessionId,
          messageId,
          list.map((item) =>
            item.id === id ? { ...item, ...(value ? { note: value } : { note: undefined }) } : item,
          ),
        )
      })()
    }
    document.addEventListener('click', onClick)
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    const unsubscribe = useHighlights.subscribe(schedule)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('click', onClick)
      observer.disconnect()
      unsubscribe()
    }
  }, [sessionId])
  return null
}

export { textOffset, rangeFromOffsets }

/** 供选择工具条使用：选区的消息 id 与偏移 */
export const selectionInfo = (): { messageId: string; body: HTMLElement; range: Range } | null => {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null
  }
  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const host =
    container.nodeType === 1 ? (container as HTMLElement) : (container.parentElement as HTMLElement | null)
  const message = host?.closest<HTMLElement>('[data-message-role="assistant"]')
  if (!message) {
    return null
  }
  const messageId = message.dataset.messageId || ''
  if (!messageId) {
    return null
  }
  const body = message.querySelector<HTMLElement>('[data-highlight-body]') ?? message
  return { messageId, body, range }
}
