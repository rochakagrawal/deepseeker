import { useTranslate } from '../../i18n/index.js'
import { hasNative, pipSupported, toggleNativeFloat, togglePipWindow, useNativeFloat } from '../../services/native.js'
import { useChatStore } from '../../services/chat/store.js'
import { IconPipOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'

/**
 * 悬浮按钮：把「聊天窗口」置顶悬浮——桌面壳里切换原生置顶（Ctrl+P），
 * 浏览器里开 Document PiP 小窗。它属于聊天页的标题栏，只在会话内出现，
 * 不属于侧栏。
 */
export const FloatButton = ({ size = 'm' }: { size?: 'm' | 'xl' }) => {
  const t = useTranslate()
  const floating = useNativeFloat((state) => state.on)
  if (hasNative()) {
    return (
      <IconButton
        size={size}
        tone={floating ? 'primary' : 'tertiary'}
        icon={<IconPipOutline16 />}
        aria-label={t(floating ? 'floatOnTopActiveTooltip' : 'floatOnTopTooltip')}
        tooltip={t(floating ? 'floatOnTopActiveTooltip' : 'floatOnTopTooltip')}
        tooltipPlacement="bottom"
        onClick={toggleNativeFloat}
      />
    )
  }
  if (pipSupported()) {
    return (
      <IconButton
        size={size}
        icon={<IconPipOutline16 />}
        aria-label={t('floatWindowTooltip')}
        tooltip={t('floatWindowTooltip')}
        tooltipPlacement="bottom"
        onClick={() => void togglePipWindow(useChatStore.getState().activeId)}
      />
    )
  }
  return null
}
