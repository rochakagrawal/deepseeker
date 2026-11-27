import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { requestNativeDrag } from '../../services/native.js'
import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { WatchStrip } from './WatchStrip.js'
import { FloatButton } from './FloatButton.js'
import { HighlightBar } from '../messages/HighlightBar.js'
import { HighlightLayer } from '../messages/HighlightLayer.js'
import { HighlightToggle } from './HighlightToggle.js'
import { hasNative, requestPanelClose } from '../../services/native.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = session.title || t('untitledChat')
  // 旧版的状态行：回答进行中每秒走一次的计时器，落在输入框上方。
  // 计时从这条回答创建时开始，而不是组件挂载时：iOS 切到后台会暂停定时器，
  // 回来后组件重挂/重连，用 Date.now() 会把时钟从 0 重新开始。
  const activeReply = [...session.messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'assistant' &&
        (message.status === 'pending' || message.status === 'streaming')
    )
  const turnStartedAt = activeReply?.createdAt ?? null
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!streaming) {
      setElapsed(0)
      return
    }
    const startedAt = turnStartedAt || Date.now()
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    // 回到前台立刻按真实时间校正，而不是等下一个 interval。
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [streaming, session.id, turnStartedAt])
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} sessionId={session.id} />
      ) : (
        <div
          className={styles.header}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).closest('button')) return
            // 桌面壳在场时，标题栏空白处按下即可拖动悬浮窗。
            requestNativeDrag()
          }}
        >
          <div className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}>
            {title}
          </div>
          <div className={styles.headerActions}>
            <HighlightToggle sessionId={session.id} />
            <FloatButton />
            {hasNative() ? (
              <IconButton
                icon={<IconCloseOutline16 />}
                aria-label={t('closeWindowTooltip')}
                tooltip={t('closeWindowTooltip')}
                tooltipPlacement="bottom"
                onClick={requestPanelClose}
              />
            ) : null}
          </div>
        </div>
      )}
      <HighlightLayer sessionId={session.id} />
      <HighlightBar sessionId={session.id} />
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            {streaming && elapsed > 0 ? (
              <div className={styles.clock} role="status">
                <span className={styles.clockDot} aria-hidden="true" />
                {t('answeringClock', { seconds: elapsed })}
              </div>
            ) : null}
            <WatchStrip sessionId={session.id} />
            <ChatInput sessionId={session.id} />
          </div>
        }
      />
    </div>
  )
}
