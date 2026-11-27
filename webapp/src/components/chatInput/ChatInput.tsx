import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  IconFlashOutline14,
  IconGlobeLanguageOutline14,
  IconPlusOutline16,
  IconSendOutline16,
  IconStopFill16,
  IconThinkOutline14,
} from '../base/icons.js'
import { REASONING_LABEL_KEYS, setDeepThink, setFast, setProvider, setSearch, useSettings } from '../../services/settings.js'
import { useDsQueue, type QueuedItem } from '../../services/chat/dsQueue.js'
import { hasNative } from '../../services/native.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { IconButton } from '../base/IconButton.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 语音输入 + 发送 / 停止 */
const EMPTY_QUEUE: QueuedItem[] = []

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const reasoningMode = useSettings((state) => state.reasoningMode)
  const deepThink = useSettings((state) => state.deepThink)
  // Direct provider: the chip has to say so, and its two states behave
  // differently there (Off really means no thinking).
  const directProvider = useSettings((state) => state.provider === 'deepseek')
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const fast = useSettings((state) => state.fast)
  // 回答进行中输入的追问先排队，回答结束自动发出；每条可点「现在回答」插队。
  const queued = useDsQueue((state) => (sessionId ? (state.items[sessionId] ?? []) : EMPTY_QUEUE))
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)

  // 打开或切换会话时，光标就落在输入框里。手机上不自动聚焦（键盘不打自招）；
  // 桌面壳的面板虽然窄，但键盘正是用户接下来要用的，照常聚焦。
  // 若焦点已在别的输入控件上——比如设置弹窗——不去抢。
  useEffect(() => {
    if (isMobile && !hasNative()) {
      return
    }
    const active = document.activeElement
    if (active instanceof HTMLElement && active.matches('textarea, input, select')) {
      return
    }
    textareaRef.current?.focus({ preventScroll: true })
  }, [sessionId, isMobile])

  // 桌面壳里激活面板时输入框同样就绪；纯浏览器标签页不抢焦点。
  useEffect(() => {
    if (isMobile && !hasNative()) {
      return
    }
    const onWindowFocus = () => {
      const active = document.activeElement
      if (active instanceof HTMLElement && active.matches('textarea, input, select')) {
        return
      }
      textareaRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [isMobile])

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return
    }
    const error = addDraftFiles(sessionId, files, useSettings.getState().apiKey ?? '')
    if (error) {
      showToast(error)
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  // 移动端录音时用频谱替代输入框内容
  const recording = voice.status === 'recording'

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送
  const canSend = !importingHistory && !streaming && voice.status === 'idle' && draftReady

  const send = () => {
    if (
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    // 回答进行中：发送键是「停止」，回车则把文字排入追问队列，回答结束自动发出。
    if (sessionId !== null && streaming) {
      const value = getDraft(sessionId).text.trim()
      if (value) {
        useDsQueue.getState().enqueue(sessionId, value)
        setDraftText(sessionId, '')
      }
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      {queued.length > 0 && sessionId !== null ? (
        <div className={styles.queue}>
          {queued.map((item) => (
            <div className={styles.queueRow} key={item.id}>
              <span className={styles.queueLabel}>{t('queuedLabel')}</span>
              <span className={styles.queueText}>{item.text}</span>
              <button
                type="button"
                className={styles.queueNow}
                onClick={() => useDsQueue.getState().sendNow(sessionId, item.id)}
              >
                {t('answerNow')}
              </button>
              <button
                type="button"
                className={styles.queueRemove}
                aria-label={t('removeQueued')}
                onClick={() => useDsQueue.getState().remove(sessionId, item.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      <div className={styles.providerRow}>
          {/* Narrow windows: one compact control that names the active provider
              and shows a swap glyph. The two-position segment returns when
              there is room. */}
          <Tooltip content={t('providerSwitchHint')}>
            <button
              type="button"
              className={styles.providerCompact}
              aria-label={t('providerSwitch')}
              onClick={() => setProvider(directProvider ? 'opencode-go' : 'deepseek')}
            >
              <span>{directProvider ? t('providerDirectShort') : t('providerGoShort')}</span>
              <span aria-hidden="true">⇄</span>
            </button>
          </Tooltip>
      </div>

      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea, recording && isMobile && styles.textareaHidden)}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            // 开始输入就回到最新位置：和 ChatGPT / 桌面端一样，当前输入永远
            // 在屏幕底部，而不是停在你刚才翻看的旧回答上。
            window.dispatchEvent(new CustomEvent('ds:compose', { detail: { typing: true } }))
          }}
          onFocus={() => {
            window.dispatchEvent(new CustomEvent('ds:compose', { detail: { typing: false } }))
          }}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 附件：ChatGPT 式的「+」在最左边，不再用回形针占右侧的位置 */}
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPlusOutline16 />}
          tooltip={t('uploadFile')}
          disabled={importingHistory}
          onClick={() => ensureApiKey() && fileInputRef.current?.click()}
        />
        {/* 深度思考 / 智能搜索开关，tooltip 在按钮上方 */}
        <div ref={togglesRef} className={styles.toggles}>
          {/* Deep Think 芯片：一个开关。档位在设置里（只在开关打开时生效），
              所以菜单里不会出现「DeepThink ✓ / Auto ✓」两个勾。Fast 模式关掉它。 */}
          <Tooltip
            content={
              fast
                ? t('reasoningFastOff')
                : directProvider
                  ? t(deepThink ? 'reasoningDirectOn' : 'reasoningDirectOff')
                  : t(deepThink ? 'reasoningOnTooltip' : 'reasoningOffTooltip')
            }
          >
            <button
              type="button"
              className={clsx(styles.toggle, deepThink && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={deepThink}
              disabled={fast}
              onClick={() => setDeepThink(!deepThink)}
            >
              <IconThinkOutline14 />
              <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
              {deepThink ? (
                <span className={styles.toggleLevel}>{t(REASONING_LABEL_KEYS[reasoningMode])}</span>
              ) : null}
            </button>
          </Tooltip>
          <Tooltip content={t('deactivatedSearchTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, search && styles.selected)}
              aria-label={t('search')}
              aria-pressed={search}
              onClick={() => setSearch(!search)}
            >
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('fastSwitch')}>
            <button
              type="button"
              className={clsx(styles.toggle, fast && styles.selected)}
              aria-label={t('fastSwitch')}
              aria-pressed={fast}
              onClick={() => setFast(!fast)}
            >
              <IconFlashOutline14 />
              <span className={styles.toggleLabel}>{t('fastSwitch')}</span>
            </button>
          </Tooltip>
        </div>
        <div className={styles.right}>
          {/* The provider belongs where you write, and a two-position control
              says which one is active instead of showing a word you have to
              interpret. The active side is highlighted. */}
          <Tooltip content={t('providerSwitchHint')}>
            <div className={styles.segment} role="group" aria-label={t('providerSwitch')}>
              <button
                type="button"
                className={clsx(styles.segmentItem, !directProvider && styles.segmentActive)}
                aria-pressed={!directProvider}
                onClick={() => setProvider('opencode-go')}
              >
                {t('providerGoShort')}
              </button>
              <button
                type="button"
                className={clsx(styles.segmentItem, directProvider && styles.segmentActive)}
                aria-pressed={directProvider}
                onClick={() => setProvider('deepseek')}
              >
                {t('providerDirectShort')}
              </button>
            </div>
          </Tooltip>
          <VoiceButton
            status={voice.status}
            disabled={!voice.available}
            seconds={voice.seconds}
            onClick={() => {
              if (
                voice.status !== 'idle' ||
                (!useChatStore.getState().importingHistory && ensureApiKey())
              ) {
                void voice.toggle()
              }
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {streaming && sessionId ? (
            <>
              {/* 回答进行中，输入框里有字时仍然给一个发送键：按它会排进追问队列，
                  这一轮回答结束后自动发出。桌面上回车也能做到，iOS 只有停止键
                  时用户就找不到排队的入口了。 */}
              {text.trim() ? (
                <button
                  type="button"
                  className={styles.sendButton}
                  aria-label={t('queueSend')}
                  title={t('queueSendTooltip')}
                  onClick={send}
                >
                  <IconSendOutline16 />
                </button>
              ) : null}
              <button
                type="button"
                className={styles.sendButton}
                aria-label={t('chatInputStopButtonTooltip')}
                onClick={() => {
                  stopReadAloud()
                  stopReply(sessionId)
                }}
              >
                <IconStopFill16 />
              </button>
            </>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
  )
}
