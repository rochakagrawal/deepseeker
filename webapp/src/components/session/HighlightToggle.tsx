import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  highlightsEnabled,
  setHighlightsEnabled,
  useHighlights,
} from '../../services/chat/highlights.js'
import { IconHighlightOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'

/**
 * 高亮开关：会话内标题栏通用（桌面宽布局与面板窄布局都用它）。
 * 关闭时不响应划选；开启后划选回答文字出现三色条。按会话记忆（V1 的键）。
 */
export const HighlightToggle = ({ sessionId, size = 'm' }: { sessionId: string; size?: 'm' | 'xl' }) => {
  const t = useTranslate()
  const [on, setOn] = useState(() => highlightsEnabled(sessionId))
  const count = useHighlights((state) =>
    Object.values(state.bySession[sessionId] ?? {}).reduce((sum, list) => sum + list.length, 0)
  )
  useEffect(() => {
    setOn(highlightsEnabled(sessionId))
    void useHighlights.getState().load(sessionId)
  }, [sessionId])

  return (
    <IconButton
      size={size}
      tone={on ? 'primary' : 'tertiary'}
      icon={<IconHighlightOutline16 />}
      aria-label={t('highlightTooltip')}
      tooltip={on ? t('highlightOnHint', { count }) : t('highlightOffHint')}
      tooltipPlacement="bottom"
      onClick={() => {
        const next = !on
        setHighlightsEnabled(sessionId, next)
        setOn(next)
      }}
    />
  )
}
