import { useEffect, useState } from 'react'
import { useTranslate } from '../i18n/index.js'
import { resetChatControls, setFast, setSiderCollapsed, applyReadScale, useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  newChat,
  resumeInterruptedReplies,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { isModalOpen } from '../components/base/Modal.js'
import { useDialog } from '../components/base/dialogState.js'
import { useSettingsDialog } from '../components/settings/settingsDialogState.js'
import { useBackSwipe } from './backSwipe.js'
import { loadPins } from '../services/chat/pins.js'
import { ConversationFinder } from '../components/search/ConversationFinder.js'
import { useConversationFinder } from '../components/search/conversationFinderState.js'
import { FilePreview } from '../components/messages/FilePreview.js'
import { closeMobileSider, moveMobileSiderSelection, openMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { ensureApiKey, openSettings } from '../components/settings/settingsDialogState.js'
import { hasNative, pipSupported, toggleNativeFloat, togglePipWindow, isQuickMode } from '../services/native.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { registerServiceWorker } from '../services/push.js'
import { startSyncLoop } from '../services/chat/dsSync.js'
import { startAppUpdateCheck } from '../services/appUpdate.js'
import { installRichCopyListener } from '../utils/richCopy.js'
import { Gate } from '../components/settings/Gate.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { PreviewDialog } from '../components/messages/PreviewDialog.js'
import { Toast } from '../components/base/Toast.js'
import { DialogHost } from '../components/base/DialogHost.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import {
  closeSiderKeys,
  moveSiderKeys,
  openSiderKeys,
  useSiderKeys,
  useSiderOrder,
} from '../components/sider/siderKeys.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

/** 键盘操作（回车打开、Esc 收起）结束后把焦点交还输入框，接着就能继续打字。 */
const focusComposer = () => {
  document.querySelector<HTMLTextAreaElement>('textarea')?.focus()
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态
  // 浮动面板需要收起侧栏，但不该改写用户的偏好：以前这里直接 setSiderCollapsed
  // 并落盘，于是「原本收起 → 浮窗 → 取消浮窗」会把侧栏永久打开。这个标记只在
  // 内存里，取消浮窗就恢复用户本来的设置。
  // 壳在页面脚本之前注入 window.__dsFloat；浮窗里刷新页面时侧栏也应该保持收起。
  const [floatSiderHidden, setFloatSiderHidden] = useState(() =>
    Boolean((window as { __dsFloat?: boolean }).__dsFloat)
  )
  // 「Esc 回到列表」只是临时把侧栏展开供键盘选择；选完就回到用户自己的设置，
  // 不把「展开」写进偏好——否则在面板里按一次 Esc，之后每次 ⌥⌘K 都带着侧栏。
  const listSiderOpen = useSiderKeys((state) => state.active)
  const siderCollapsed =
    (useSettings((state) => state.siderCollapsed) || floatSiderHidden) &&
    !listSiderOpen &&
    !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  // 没有同步密钥时先过 PIN 门：解锁成功整页重载，带着令牌走正常启动。
  const apiKey = useSettings((state) => state.apiKey)
  const pinned = useSettings((state) => state.siderPinned)

  usePreventPageScroll(isMobile)

  // iOS 式右滑返回：从屏幕左缘往右拖 = 回到会话列表（PWA 没有 Safari 的
  // 原生左缘手势）。抽屉已经开着、被固定成常驻列、或弹窗开着时都不触发。
  useBackSwipe(isMobile && !pinned, () => {
    if (
      isModalOpen() ||
      useMobileSider.getState().open ||
      useSettings.getState().siderPinned ||
      useDialog.getState().request !== null ||
      useConversationFinder.getState().open ||
      useSiderKeys.getState().active
    ) {
      return
    }
    const sessions = useChatStore.getState().sessions
    const active = useChatStore.getState().activeId
    if (active === null) {
      return
    }
    openMobileSider(Math.max(0, sessions.findIndex((session) => session.id === active)))
  })

  // 桌面壳的 quick 模式打上标记：设置弹窗在面板里按全页设置排版。
  useEffect(() => {
    if (isQuickMode()) {
      document.body.classList.add('quick')
      return () => document.body.classList.remove('quick')
    }
    return undefined
  }, [])

  // 浮动面板打开一个会话时，桌面壳要求把侧栏收起来，只留对话。
  // 壳通过自定义事件通知；这里同时处理桌面侧栏与移动端抽屉。
  useEffect(() => {
    const collapse = () => {
      setFloatSiderHidden(true)
      closeMobileSider()
    }
    const expand = () => setFloatSiderHidden(false)
    const onFloat = () =>
      setFloatSiderHidden(Boolean((window as { __dsFloat?: boolean }).__dsFloat))
    window.addEventListener('ds:collapse-sider', collapse)
    window.addEventListener('ds:expand-sider', expand)
    window.addEventListener('ds:float', onFloat)
    return () => {
      window.removeEventListener('ds:collapse-sider', collapse)
      window.removeEventListener('ds:expand-sider', expand)
      window.removeEventListener('ds:float', onFloat)
    }
  }, [])

  // 旧版桌面快捷键（用物理键位，macOS 的 Option 字符不影响匹配）：
  // ⌘N 新对话 · ⌘K 查找会话 · ⌥S 收起/展开会话列表 · ⌘F 快速模式 ·
  // ⌘, 设置 · Ctrl+P 浮动小窗 · Esc 关闭面板。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey
      const code = event.code
      if (meta && code === 'KeyN') {
        event.preventDefault()
        newChat()
        return
      }
      if (meta && code === 'KeyK') {
        event.preventDefault()
        useConversationFinder.getState().show()
        return
      }
      if (event.altKey && !meta && code === 'KeyS') {
        event.preventDefault()
        if (isMobile) {
          if (useMobileSider.getState().open) {
            closeMobileSider()
          } else {
            openMobileSider()
          }
        } else {
          setSiderCollapsed(!useSettings.getState().siderCollapsed)
        }
        return
      }
      if (event.metaKey && !event.altKey && code === 'KeyF') {
        event.preventDefault()
        useConversationFinder.getState().show()
        return
      }
      if (event.altKey && !meta && code === 'KeyF') {
        event.preventDefault()
        setFast(!useSettings.getState().fast)
        return
      }
      if (meta && (event.key === ',' || code === 'Comma')) {
        event.preventDefault()
        openSettings('general')
        return
      }
      if (event.ctrlKey && !event.metaKey && !event.altKey && code === 'KeyP') {
        event.preventDefault()
        // 面板里切换原生悬浮置顶；浏览器里是 Document PiP 小窗。
        if (hasNative()) {
          toggleNativeFloat()
        } else if (pipSupported()) {
          void togglePipWindow(useChatStore.getState().activeId)
        }
        return
      }
      // 抽屉（会话侧栏）打开时：↑/↓ 在侧栏会话间移动，Enter 打开，Esc 关闭。
      // 这三键在这里被完全接管，不会再去开查找浮层。
      const siderOpen = useMobileSider.getState().open
      if (siderOpen) {
        const sessions = useChatStore.getState().sessions
        // Same order the drawer renders: pinned first. Indexing `sessions`
        // here opened a row below the highlight, the mobile twin of the
        // desktop bug.
        const order = useSiderOrder.getState().ids
        const count = order.length > 0 ? order.length : sessions.length
        if (event.code === 'ArrowDown' || event.code === 'ArrowUp') {
          event.preventDefault()
          moveMobileSiderSelection(event.code === 'ArrowDown' ? 1 : -1, count)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          const at = useMobileSider.getState().index
          const targetId = order[at] || sessions[at]?.id
          if (targetId) {
            selectSession(targetId)
            closeMobileSider()
          }
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          closeMobileSider()
          return
        }
      }
      // 面板里的会话列表键盘模式（V1 的「Esc 回到列表」）：列表已打开时
      // ↑/↓ 一次一行、回车打开、Esc 收起。
      if (useSiderKeys.getState().active) {
        // The list the reader sees, pinned first. Indexing `sessions` here
        // opened a row one or two below the highlight whenever anything was
        // pinned.
        const order = useSiderOrder.getState().ids
        const count = order.length
        if (event.code === 'ArrowDown' || event.code === 'ArrowUp') {
          // 焦点已经回到输入框（用户点了输入框）时，箭头属于光标，立刻退出列表模式。
          const focused = document.activeElement
          if (focused instanceof HTMLElement && focused.matches('textarea, input')) {
            closeSiderKeys()
            return
          }
          event.preventDefault()
          moveSiderKeys(event.code === 'ArrowDown' ? 1 : -1, count)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          const targetId = order[useSiderKeys.getState().index]
          closeSiderKeys()
          if (targetId) {
            selectSession(targetId)
          }
          focusComposer()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          closeSiderKeys()
          // 固定（pin）的侧栏只由收起按钮收起，Esc 不替它做这个决定。
          if (!useSettings.getState().siderPinned) {
            setSiderCollapsed(true)
          }
          focusComposer()
          return
        }
      }
      if (event.key === 'Escape') {
        // Escape belongs to the page (list, dialogs) — the key must never
        // bubble to the window, whose default action is to close it.
        event.preventDefault()
        if (useConversationFinder.getState().open) {
          useConversationFinder.getState().hide()
          return
        }
        // 刚关掉的列表不立刻重开：长按/连按 Esc 的重复键会让它闪个不停。
        if (Date.now() - useConversationFinder.getState().closedAt < 400) {
          return
        }
        closeSearchPanel()
        // 仅桌面壳的面板：Esc = 会话列表（旧版回到列表的行为），选中当前对话，
        // ↑/↓ 走、回车打开，再按一次 Esc 收起。纯浏览器不占用 Esc。
        //
        // 面板通常很窄，走的是移动端布局：侧栏要么是抽屉、要么（固定时）是常驻
        // 一列。两种宽度都必须响应 Esc——最初只在宽布局实现，于是面板里它什么
        // 都不做。
        if (isQuickMode()) {
          const sessions = useChatStore.getState().sessions
          const active = useChatStore.getState().activeId
          // Where the active conversation sits in the list the reader sees.
          const seen = useSiderOrder.getState().ids
          const at = active ? seen.indexOf(active) : -1
          const index = at >= 0 ? at : Math.max(0, sessions.findIndex((session) => session.id === active))
          const count = seen.length > 0 ? seen.length : sessions.length
          if (isMobile) {
            if (useSettings.getState().siderPinned) {
              openSiderKeys(index, count)
              return
            }
            if (Date.now() - useMobileSider.getState().closedAt < 400) {
              return
            }
            openMobileSider(index)
            return
          }
          if (Date.now() - useSiderKeys.getState().closedAt < 400) {
            return
          }
          openSiderKeys(index, count)
          return
        }
        // Wide window: Escape opens conversation search, as it used to. It is
        // skipped while a dialog owns the key.
        if (useSettingsDialog.getState().open || useDialog.getState().request !== null) {
          return
        }
        useConversationFinder.getState().show()
        return
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isMobile])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])
  // 侧栏键盘模式：选中某条对话（点、回车或同步）后就结束，别让箭头继续劫持。
  useEffect(closeSiderKeys, [activeId])

  useEffect(() => {
    // 桌面壳把会话令牌注入 ds.token；首次启动时据此免过 PIN 门。
    try {
      const token = localStorage.getItem('ds.token')
      if (token && !useSettings.getState().apiKey) {
        localStorage.setItem('chat-demo:api-key', token)
        useSettings.setState({ apiKey: token })
      }
    } catch {
      // 存储不可用时走正常 PIN 门。
    }
    void initChat().then(() => {
      // 分享链接 /app/?chat=<id>：会话由 D1 同步在启动时合并进来，存在就打开。
      const wanted = new URLSearchParams(window.location.search).get('chat')
      if (wanted && useChatStore.getState().sessions.some((session) => session.id === wanted)) {
        selectSession(wanted)
      } else if (useChatStore.getState().activeId === null) {
        // The app opened on a new conversation: same clean slate as New chat.
        resetChatControls()
      }
      // V1 的队列承诺：重启后仍被打断的回答自动接续。
      setTimeout(() => resumeInterruptedReplies(), 600)
    })
    void registerServiceWorker()
    // 置顶会话来自服务端（V1 的 /v1/pins），所以换设备顺序一致。
    void loadPins()
    void startSyncLoop()
    void startAppUpdateCheck()
    installRichCopyListener()
    applyReadScale(useSettings.getState().readScale)
    if (apiKey) {
      ensureApiKey()
    }
  }, [apiKey])

  if (!apiKey) {
    return <Gate />
  }

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {/* 固定侧栏：无论窗口多窄都作为一列常驻（不覆盖聊天），只有收起
            按钮能隐藏它；未固定时狭窄窗口沿用抽屉。 */}
        {isMobile ? (
          pinned ? (
            <Sider />
          ) : (
            <MobileSider />
          )
        ) : siderCollapsed ? null : (
          <Sider />
        )}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <SearchPanel />
        <ConversationFinder />
        <FilePreview />
      </div>
      <SettingsDialog />
      <PreviewDialog />
      <Toast />
      <DialogHost />
    </>
  )
}
