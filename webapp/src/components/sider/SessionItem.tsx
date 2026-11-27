import clsx from 'clsx'
import { memo, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconEditOutline16,
  IconEllipsisOutline16,
  IconLinkOutline14,
  IconPinOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { renameSession, selectSession } from '../../services/chat/store.js'
import { useUnseen } from '../../services/chat/unseen.js'
import { useSettings } from '../../services/settings.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import { togglePinned, usePins } from '../../services/chat/pins.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import styles from './SessionItem.module.css'

/**
 * 分享：把 /app 里这段对话的直接链接复制到剪贴板（?chat=<id>），对方设备
 * 登录同一档案并打开链接即可看到完整对话。不用系统分享面板——桌面端
 * 的系统分享面板会脱离菜单位置浮在别处，体验割裂；复制 + 提示最直接。
 */
const shareSession = async (id: string) => {
  const url = `${window.location.origin}/app/?chat=${encodeURIComponent(id)}`
  if (await copyText(url)) {
    showToast({ key: 'sessionLinkCopied' })
  } else {
    showToast({ key: 'sessionLinkCopyFailed' })
  }
}

export const SessionItem = memo(function SessionItem({
  session,
  active,
  selected,
  navIndex,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  selected?: boolean
  navIndex?: number
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  // The action button is hidden unless the row is hovered. While the menu is
  // open it must stay in the layout: on Safari a click does not focus a button,
  // so :focus-within was not enough and the menu lost its anchor.
  const [menuOpen, setMenuOpen] = useState(false)
  const unseen = useUnseen((state) => state.ids.has(session.id))
  const pinned = usePins((state) => state.ids.has(session.id))
  const displayTitle = session.title || t('untitledChat')
  const itemRef = useRef<HTMLDivElement>(null)

  // 键盘选中（抽屉打开时的 ↑/↓）要滚进可见区域。
  useEffect(() => {
    if (selected) {
      itemRef.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [selected])

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      ref={itemRef}
      className={clsx(styles.item, menuOpen && styles.menuOpen, active && styles.active, selected && styles.selected)}
      data-nav-index={navIndex}
      onClick={() => {
        selectSession(session.id)
        // 侧栏“固定”时，选中会话后抽屉保持打开；取消固定才自动收起。
        if (!useSettings.getState().siderPinned) {
          closeMobileSider()
        }
      }}
    >
      {pinned ? (
        <span className={styles.pin} aria-label={t('pinnedSessionsLabel')}>
          <IconPinOutline16 />
        </span>
      ) : null}
      {unseen ? <span className={styles.unseenDot} aria-label="updated" /> : null}
      <div className={styles.title}>{displayTitle}</div>
      <div className={styles.action} onClick={(event) => event.stopPropagation()}>
        <Menu
          onOpenChange={setMenuOpen}
          options={[
            {
              key: 'pin',
              label: pinned ? t('sessionItemMenuUnpinOption') : t('sessionItemMenuPinOption'),
              icon: <IconPinOutline16 />,
              onSelect: () => {
                void togglePinned(session.id).then((saved) => {
                  if (!saved) {
                    showToast({ key: 'pinSaveFailed' })
                  }
                })
              },
            },
            {
              key: 'share',
              label: t('sessionItemMenuShareOption'),
              icon: <IconLinkOutline14 />,
              onSelect: () => void shareSession(session.id),
            },
            {
              key: 'rename',
              label: t('sessionItemMenuRenameOption'),
              icon: <IconEditOutline16 />,
              onSelect: () => setEditing(true),
            },
            {
              key: 'delete',
              label: t('delete'),
              icon: <IconTrashOutline16 />,
              danger: true,
              onSelect: onDelete,
            },
          ]}
        >
          {({ toggle }) => (
            <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
          )}
        </Menu>
      </div>
    </div>
  )
})
