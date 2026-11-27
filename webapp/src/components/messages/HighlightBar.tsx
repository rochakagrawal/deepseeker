import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  highlightsEnabled,
  newHighlightId,
  useHighlights,
  type Highlight,
  type HighlightColor,
} from '../../services/chat/highlights.js'
import { selectionInfo, textOffset } from './HighlightLayer.js'
import { askText } from '../base/dialogState.js'
import styles from './HighlightBar.module.css'

/**
 * 划选后的三色荧光条（V1 的固定工具条）：选回答里的文字，点黄/绿/蓝即存下，
 * 若选区压在已有高亮上，出现 × 可移除。位置跟随选区，滚动即收起。
 */

type Pending = {
  messageId: string
  body: HTMLElement
  text: string
  before: string
  after: string
  start: number
  existing: Highlight | null
  left: number
  top: number
}

const COLORS: HighlightColor[] = ['yellow', 'green', 'blue']

export const HighlightBar = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const [pending, setPending] = useState<Pending | null>(null)
  const barRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!sessionId) {
      setPending(null)
      return
    }
    const onMouseUp = () => {
      // 开关是在挂载之后才打开的：不能在注册监听时判断，必须每次手势时再看，
      // 否则打开高亮后永远不会出现颜色条。
      if (!highlightsEnabled(sessionId)) {
        setPending(null)
        return
      }
      // 让浏览器先完成选区，再定位工具条。
      setTimeout(() => {
        if (!highlightsEnabled(sessionId)) {
          return
        }
        const info = selectionInfo()
        if (!info) {
          setPending(null)
          return
        }
        const { messageId, body, range } = info
        const start = textOffset(body, range.startContainer, range.startOffset)
        const end = textOffset(body, range.endContainer, range.endOffset)
        if (end - start < 2) {
          setPending(null)
          return
        }
        const list = useHighlights.getState().bySession[sessionId]?.[messageId] ?? []
        const selected = (body.textContent || '').slice(start, end)
        // 与已有高亮重叠（选区在它里面，或它被选区包住）→ 允许移除。
        const existing =
          list.find(
            (highlight) =>
              highlight.text.includes(selected) || selected.includes(highlight.text),
          ) ?? null
        const rect = range.getBoundingClientRect()
        setPending({
          messageId,
          body,
          text: selected,
          before: (body.textContent || '').slice(Math.max(0, start - 40), start),
          after: (body.textContent || '').slice(end, end + 40),
          start,
          existing,
          left: rect.left + rect.width / 2,
          top: rect.top,
        })
      }, 0)
    }
    const onScroll = () => setPending(null)
    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('touchend', onMouseUp)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('touchend', onMouseUp)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [sessionId])

  if (!sessionId || !pending) {
    return null
  }

  const save = (color: HighlightColor, note?: string) => {
    const map = useHighlights.getState().bySession[sessionId] ?? {}
    const list = [...(map[pending.messageId] ?? [])]
    const highlight: Highlight = {
      id: newHighlightId(),
      text: pending.text,
      color,
      before: pending.before.slice(-40),
      after: pending.after.slice(0, 40),
      start: pending.start,
      createdAt: Date.now(),
      ...(note ? { note } : {}),
    }
    useHighlights.getState().setMessage(sessionId, pending.messageId, [...list, highlight])
    window.getSelection()?.removeAllRanges()
    setPending(null)
  }

  /** 给选区（或已选中的高亮）附一条笔记：其他 agent 的评论粘贴进来即可 */
  const addNote = async () => {
    const current = pending.existing
    const note = await askText({
      title: t('noteTitle'),
      message: t('noteHint'),
      defaultValue: current?.note ?? '',
      multiline: true,
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    })
    if (note === null) {
      return
    }
    const value = note.trim()
    if (current) {
      // 已有高亮：就地更新笔记，没有就补一个（黄色）。
      const map = useHighlights.getState().bySession[sessionId] ?? {}
      const list = (map[pending.messageId] ?? []).map((item) =>
        item.id === current.id ? { ...item, ...(value ? { note: value } : { note: undefined }) } : item
      )
      useHighlights.getState().setMessage(sessionId, pending.messageId, list)
      window.getSelection()?.removeAllRanges()
      setPending(null)
      return
    }
    if (value) {
      window.getSelection()?.removeAllRanges()
      save('yellow', value)
    }
  }

  const removeExisting = () => {
    if (!pending.existing) return
    const map = useHighlights.getState().bySession[sessionId] ?? {}
    const list = (map[pending.messageId] ?? []).filter((item) => item.id !== pending.existing?.id)
    useHighlights.getState().setMessage(sessionId, pending.messageId, list)
    window.getSelection()?.removeAllRanges()
    setPending(null)
  }

  return (
    <div
      ref={barRef}
      className={styles.bar}
      style={{ left: pending.left, top: Math.max(8, pending.top - 52) }}
      role="toolbar"
      aria-label={t('highlightTooltip')}
      onMouseDown={(event) => event.preventDefault()}
    >
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className={styles.swatch}
          data-color={color}
          aria-label={t('highlightColor', { color })}
          onClick={() => save(color)}
        />
      ))}
      <button type="button" className={styles.note} onClick={() => void addNote()}>
        ＋ {t('noteAction')}
      </button>
      {pending.existing ? (
        <button type="button" className={styles.remove} aria-label={t('highlightRemove')} onClick={removeExisting}>
          ×
        </button>
      ) : null}
    </div>
  )
}
