import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconEditOutline16 } from '../base/icons.js'
import { editMessage, retryUpload, stopReply } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { attachmentUrlFromText, displayUserText } from '../../services/chat/displayText.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import styles from './UserMessage.module.css'

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  /** 回答因补传附件失败可重试时为该回答 id */
  retryUploadId: string | null
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  // Older imported messages keep the image address in the text; use it when the
  // local original is missing so the chip still opens a preview.
  const noteImageUrl = attachmentUrlFromText(message.content)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => displayUserText(message.content))
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  // Editing is allowed while the answer is still being written: pressing edit
  // stops the reply. Refusing it was invisible on iOS — a disabled icon looks
  // the same, so the tap simply did nothing.
  const canSend = draft.trim() !== '' || message.files.length > 0

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  // The editor replaces the bubble in place, above the answer. With the
  // keyboard open the list is short, and focusing the textarea does not
  // guarantee the editor is on screen; measure again after the keyboard
  // settles and bring it into view.
  useEffect(() => {
    if (!editing) {
      return
    }
    const timers = [60, 350, 750].map((delay) =>
      setTimeout(() => {
        textareaRef.current?.scrollIntoView({ block: 'center' })
      }, delay)
    )
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [editing])

  const sendEdit = () => {
    if (canSend && ensureApiKey() && editMessage(sessionId, message.id, draft.trim())) {
      stopReadAloud()
      setEditing(false)
    }
  }

  return (
    <div className={clsx(styles.container, isFirst && styles.isFirst)} data-message-id={message.id} data-message-role="user">
      {message.files.length > 0 ? (
        <div
          className={clsx(
            styles.files,
            message.files.some((file) => !file.isImage) && styles.filesWithDocuments
          )}
        >
          {message.files.map((file) => (
            <MessageFile
              key={file.id}
              file={file}
              onRetry={retryUploadId ? () => retryUpload(sessionId, retryUploadId) : null}
              fallbackUrl={noteImageUrl}
            />
          ))}
        </div>
      ) : null}
      {editing ? (
        <div className={styles.editor} data-message-editor>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {displayUserText(message.content) ? (
            <div className={styles.bubble}>{displayUserText(message.content)}</div>
          ) : null}
          <div className={styles.bottom}>
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {displayUserText(message.content) ? (
                <CopyButton text={displayUserText(message.content)} />
              ) : null}
              <IconButton
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                onClick={() => {
                  // A live answer is replaced by the edit; stop it first so the
                  // two do not write over each other.
                  if (busy) stopReply(sessionId)
                  setDraft(displayUserText(message.content))
                  setEditing(true)
                }}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
    </div>
  )
})
