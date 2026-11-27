import { IconCloseOutline16, IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store.js'
import { hasNative, requestNativeDrag, requestPanelClose } from '../../services/native.js'
import { useSettings } from '../../services/settings.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { FloatButton } from './FloatButton.js'
import { HighlightToggle } from './HighlightToggle.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：左侧菜单打开侧边栏；会话页再显示标题与开启新对话。
 * 桌面壳在场时，顶栏空白处按下即可拖动悬浮窗（浏览器里是无操作的空调用）；
 * 壳还有一枚悬浮置顶的针，亮起即悬浮开启。 */
export const MobileHeader = ({ title, sessionId }: { title?: string; sessionId?: string }) => {
  const t = useTranslate()
  // 固定侧栏时侧栏常驻，菜单按钮没有打开的抽屉可用，隐藏它。
  const pinned = useSettings((state) => state.siderPinned)
  return (
    <div
      className={styles.header}
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).closest('button')) return
        requestNativeDrag()
      }}
    >
      {hasNative() ? (
        <IconButton
          size="xl"
          icon={<IconCloseOutline16 />}
          aria-label={t('closeWindowTooltip')}
          tooltip={t('closeWindowTooltip')}
          tooltipPlacement="bottom"
          onClick={requestPanelClose}
        />
      ) : null}
      {pinned ? (
        <span className={styles.title} />
      ) : (
        <IconButton
          size="xl"
          tone="primary"
          icon={<IconMenuOutline20 />}
          aria-label={t('expandSiderbarButton')}
          onClick={() => openMobileSider()}
        />
      )}
      {title === undefined ? null : (
        <>
          <div className={styles.title}>{title}</div>
          {sessionId ? <HighlightToggle sessionId={sessionId} size="xl" /> : null}
          <FloatButton size="xl" />
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={newChat}
          />
        </>
      )}
    </div>
  )
}
