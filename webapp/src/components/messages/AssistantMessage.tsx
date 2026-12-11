import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useState } from 'react'
import { IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import {
  WRITER_MODELS,
  setResearchModel,
  setWriterModel,
  useSettings,
} from '../../services/settings.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { continueReply, regenerateReply } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { useRef } from 'react'
import { ReplyArea } from './ReplyArea.js'
import { TracePanel } from './TracePanel.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

/**
 * Retry with a choice.
 *
 * The plain refresh always used the saved settings, so comparing two models
 * meant a trip to Settings and back for every attempt. This is the same retry
 * with the two choices in front of it: which model researches, which writes.
 */
const RetryMenu = ({
  onRetry,
  onClose,
}: {
  onRetry: () => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const savedResearch = useSettings((state) => state.researchModel)
  const savedWriter = useSettings((state) => state.writerModel)
  const [research, setResearch] = useState(savedResearch)
  const [writer, setWriter] = useState(savedWriter)
  const options = WRITER_MODELS.filter((entry) => entry.id !== 'deepseek-v4-pro')
  // Groq's 120B is a writer, not a research model.
  const researchOptions = options.filter((entry) => entry.id !== 'openai/gpt-oss-120b')
  return (
    <div className={styles.retryMenu} data-copy-strip>
      <div className={styles.retryGroup}>
        <span className={styles.retryTitle}>{t('researchModelTitle')}</span>
        <div className={styles.retryOptions}>
          {researchOptions.map((entry) => (
            <button
              key={entry.id || 'default'}
              type="button"
              className={clsx(styles.retryOption, research === entry.id && styles.retryOptionOn)}
              onClick={() => setResearch(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.retryGroup}>
        <span className={styles.retryTitle}>{t('writerModelTitle')}</span>
        <div className={styles.retryOptions}>
          {options.map((entry) => (
            <button
              key={entry.id || 'default'}
              type="button"
              className={clsx(styles.retryOption, writer === entry.id && styles.retryOptionOn)}
              onClick={() => setWriter(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.retryActions}>
        <Button variant="outlined" size="s" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          size="s"
          onClick={() => {
            setResearchModel(research)
            setWriterModel(writer)
            onClose()
            onRetry()
          }}
        >
          {t('regenerate')}
        </Button>
      </div>
    </div>
  )
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const [retryOpen, setRetryOpen] = useState(false)
  // 富文本复制的取材范围：整条回答的已渲染节点（复制时剥掉应用控件与样式）
  const messageRef = useRef<HTMLDivElement>(null)
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  // The pill is the "this answer is being checked" signal; it disappears when
  // the answer starts, while sources stay at the bottom.
  const searching = streaming && !view.answer && view.steps.some((step) => step.type === 'search')
  const summaryEntry = `${message.id}-summary`
  return (
    <div className={styles.message} ref={messageRef} data-message-id={message.id} data-message-role="assistant">
      {searching ? (
        <div className={styles.webPill} data-copy-strip role="status">
          <span className={styles.webPillDot} aria-hidden="true" />
          {t('searchingWeb')}
        </div>
      ) : null}
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <div data-highlight-body>
          <Markdown
            className="ds-assistant-message-main-content"
            content={answer.markdown}
            loading={streaming}
            cacheKey={message.id}
            disableLink={false}
            sources={view.sources}
          />
        </div>
      ) : null}
      {waiting ? (
        <div className={styles.waiting} data-copy-strip>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('data')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
          // 来源按钮是界面读数：屏幕上可点开，复制时整块剔除。
          data-copy-strip
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom} data-copy-strip>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            <CopyButton text={copyText ?? ''} node={() => messageRef.current} />
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                setRetryOpen((value) => !value)
              }}
            />
            {retryOpen ? (
              <RetryMenu
                onClose={() => setRetryOpen(false)}
                onRetry={() => regenerateReply(sessionId, message.id)}
              />
            ) : null}
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
      {streaming ? null : <TracePanel messageId={message.id} requestId={message.requestId} />}
    </div>
  )
})
