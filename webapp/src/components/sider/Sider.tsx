import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconPanelLeftOutline16, IconPinOutline16, IconRefreshOutline16, IconSearchOutline16, IconSettingsOutline16, NewChatIcon } from '../base/icons.js'
import { SIDER_DEFAULT_WIDTH, SIDER_MAX_WIDTH, SIDER_MIN_WIDTH, setSiderCollapsed, setSiderPinned, setSiderWidth, useSettings } from '../../services/settings.js'
import { requestNativeDrag } from '../../services/native.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { setSiderOrder } from './siderKeys.js'
import { useConversationFinder } from '../search/conversationFinderState.js'
import { importOlder } from '../../services/chat/dsSync.js'
import { newChat, removeSession, useChatStore } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { closeSiderKeys, useSiderKeys } from './siderKeys.js'
import { usePins } from '../../services/chat/pins.js'
import { applyAppUpdate, useAppUpdate } from '../../services/appUpdate.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** 侧栏一次显示多少条；「显示更早」每次再加这么多。 */
const SIDEBAR_PAGE = 50

/** 展开的侧边栏：名称与收起按钮、开启新对话、按时间分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const [now, setNow] = useState(Date.now)
  const pinnedIds = usePins((state) => state.ids)
  // 侧栏是「最近的会话」，不是整个档案：上千条时全量渲染会让打开变慢。
  // 更早的仍在服务端，⌘K 搜索照样找得到（ChatGPT 的做法）。
  const [visibleCount, setVisibleCount] = useState(SIDEBAR_PAGE)
  const visible = useMemo(() => {
    const pinnedList = sessions.filter((session) => pinnedIds.has(session.id))
    const rest = sessions.filter((session) => !pinnedIds.has(session.id))
    return [...pinnedList, ...rest.slice(0, visibleCount)]
  }, [sessions, pinnedIds, visibleCount])
  const hiddenCount = useMemo(() => {
    const pinnedCount = sessions.filter((session) => pinnedIds.has(session.id)).length
    return Math.max(0, sessions.length - pinnedCount - visibleCount)
  }, [sessions, pinnedIds, visibleCount])
  // 服务端还有多少条，决定「显示更早」是翻本地还是先下载一页。
  const [total, setTotal] = useState<number | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  useEffect(() => {
    const apiKey = useSettings.getState().apiKey
    if (!apiKey) return
    void fetch('/v1/storage', { headers: { authorization: `Bearer ${apiKey}` } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const value = (body as { conversations?: unknown } | null)?.conversations
        if (typeof value === 'number') setTotal(value)
      })
      .catch(() => {})
  }, [])
  const canShowOlder = hiddenCount > 0 || (total !== null && sessions.length < total)
  const showOlder = async () => {
    if (loadingOlder) return
    setLoadingOlder(true)
    try {
      // 本地已经全部显示时，先向服务端要再早一页，再放开显示条数。
      if (hiddenCount === 0) await importOlder()
      setVisibleCount((count) => count + SIDEBAR_PAGE)
    } finally {
      setLoadingOlder(false)
    }
  }
  const groups = useMemo(() => groupSessions(visible, now, t, pinnedIds), [visible, now, t, pinnedIds])
  // 抽屉键盘导航：顺序与组内渲染顺序一致
  const navOrder = useMemo(() => groups.flatMap((group) => group.sessions), [groups])
  // The keyboard opens rows by this order, not by the raw sessions array: the
  // pinned section sits in front of the date groups.
  useEffect(() => {
    const ids = navOrder.map((session) => session.id)
    setSiderOrder(ids)
    // The list was opened before it had rendered, so the index came from the
    // raw array. Now that the real order exists, put the highlight back on the
    // conversation the reader is in.
    if (useSiderKeys.getState().active) {
      const activeId = useChatStore.getState().activeId
      const at = activeId ? ids.indexOf(activeId) : -1
      if (at >= 0) useSiderKeys.setState({ index: at })
    }
  }, [navOrder])
  const navSelection = useMobileSider((state) => state.index)
  // 桌面面板：Esc 打开的会话列表键盘模式（与抽屉共用同一套高亮与滚动）
  const keysActive = useSiderKeys((state) => state.active)
  const keysIndex = useSiderKeys((state) => state.index)
  // 抽屉打开时（Esc 或菜单）焦点也交给列表：否则按键还在输入框里，↑/↓ 会去动光标。
  const drawerOpen = useMobileSider((state) => state.open)
  const rootRef = useRef<HTMLDivElement>(null)
  const pinned = useSettings((state) => state.siderPinned)
  const savedWidth = useSettings((state) => state.siderWidth)
  // 拖动过程中先只改本地宽度，松手才写入设置：否则每一帧都写一次 localStorage。
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [resizing, setResizing] = useState(false)
  const width = mobile ? undefined : dragWidth ?? savedWidth
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  // 键盘模式或抽屉打开时把焦点交给列表本身：否则输入框还在接收按键，↑/↓ 会去动光标。
  useEffect(() => {
    const root = rootRef.current
    const wantsFocus = keysActive || (mobile && drawerOpen)
    if (wantsFocus && root && !root.contains(document.activeElement)) {
      root.focus({ preventScroll: true })
    }
  }, [keysActive, mobile, drawerOpen])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  /** 拖动右边缘调整宽度；双击恢复默认，方向键也能调（键盘用户同样可用）。 */
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (mobile) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = savedWidth
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    setResizing(true)
    document.body.classList.add('ds-resizing')
    const onMove = (move: PointerEvent) => {
      setDragWidth(
        Math.min(SIDER_MAX_WIDTH, Math.max(SIDER_MIN_WIDTH, Math.round(startWidth + move.clientX - startX))),
      )
    }
    const onUp = (up: PointerEvent) => {
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('ds-resizing')
      setResizing(false)
      setDragWidth((current) => {
        if (current !== null) setSiderWidth(current)
        return null
      })
      target.releasePointerCapture?.(up.pointerId)
    }
    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      style={width === undefined ? undefined : { width }}
      className={clsx(styles.sider, mobile && styles.mobile, pinned && !mobile && styles.pinned)}
      onBlur={(event) => {
        // 焦点离开侧栏（点输入框、点别处）就退出键盘模式，箭头立刻还给光标。
        if (keysActive && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          closeSiderKeys()
        }
      }}
    >
      <div
        className={styles.top}
        onMouseDown={(event) => {
          // 侧栏标题区同样可以拖动面板（桌面壳里）；按钮不受影响。
          if ((event.target as HTMLElement).closest('button')) return
          requestNativeDrag()
        }}
      >
        <div className={styles.appNameWrap}>
          <div className={styles.appName}>{t('appName')}</div>
          <div className={styles.appVersion}>v{__APP_VERSION__}</div>
        </div>
        <div className={styles.topActions}>
          <IconButton
            size="m"
            icon={<IconSearchOutline16 />}
            tooltip={t('searchConversations')}
            tooltipPlacement="bottom"
            onClick={() => {
              // The finder is an overlay drawn to the right of the sidebar, so
              // leaving the sidebar open clipped it. Searching means the list
              // is no longer what you are looking at: get it out of the way.
              useConversationFinder.getState().show()
              if (mobile) closeMobileSider()
              else setSiderCollapsed(true)
            }}
          />
          <IconButton
            size="m"
            tone={pinned ? 'primary' : 'tertiary'}
            icon={<IconPinOutline16 />}
            tooltip={t('pinSiderTooltip')}
            tooltipPlacement="bottom"
            onClick={() => setSiderPinned(!pinned)}
          />
          <IconButton
            size="m"
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
          />
        </div>
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          // 固定侧栏时新对话也不收起抽屉。
          if (!useSettings.getState().siderPinned) {
            closeMobileSider()
          }
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <div className={styles.listWrap}>
        <div className={styles.list}>
          {groups.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => {
                const navIndex = navOrder.indexOf(session)
                return (
                  <SessionItem
                    key={session.id}
                    session={session}
                    active={session.id === activeId}
                    selected={mobile ? navIndex === navSelection : keysActive && navIndex === keysIndex}
                    navIndex={navIndex}
                    onDelete={() => setDeleting(session)}
                  />
                )
              })}
            </div>
          ))}
          {canShowOlder ? (
            <button
              type="button"
              className={styles.showOlder}
              disabled={loadingOlder}
              onClick={() => void showOlder()}
            >
              {hiddenCount > 0
                ? t('showOlderChats', { count: hiddenCount })
                : t('loadOlderChats')}
            </button>
          ) : null}
        </div>
      </div>
      <div className={styles.bottom}>
        {useAppUpdate((state) => state.available) ? (
          <button
            type="button"
            className={styles.updateRow}
            onClick={applyAppUpdate}
            title={t('updateAvailableTitle')}
          >
            <span className={styles.updateBadge}>
              <IconRefreshOutline16 />
            </span>
            <span className={styles.settingsLabel}>{t('updateAvailable')}</span>
          </button>
        ) : null}
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
      {mobile ? null : (
        <div
          className={clsx(styles.resizer, resizing && styles.resizerActive)}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('siderResize')}
          aria-valuemin={SIDER_MIN_WIDTH}
          aria-valuemax={SIDER_MAX_WIDTH}
          aria-valuenow={width ?? savedWidth}
          tabIndex={0}
          onPointerDown={beginResize}
          onDoubleClick={() => setSiderWidth(SIDER_DEFAULT_WIDTH)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            setSiderWidth(savedWidth + (event.key === 'ArrowLeft' ? -16 : 16))
          }}
        />
      )}
    </div>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div
        className={styles.drawerMask}
        onClick={() => {
          // 固定侧栏时，点右侧聊天区（遮罩）不会收起抽屉；只有收起按钮
          // （或 Esc）才关闭。
          if (!useSettings.getState().siderPinned) {
            closeMobileSider()
          }
        }}
      />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
