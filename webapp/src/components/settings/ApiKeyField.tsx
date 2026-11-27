import { useState } from 'react'
import { IconEditOutline16 } from '../base/icons.js'
import { useSettings } from '../../services/settings.js'
import { useSelf } from '../../services/self.js'
import { useIsMobile } from '../../app/viewport.js'
import { IconButton } from '../base/IconButton.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import { useTranslate } from '../../i18n/index.js'
import { copyText } from '../../utils/clipboard.js'
import styles from './Settings.module.css'

/** API Key 的编辑状态：输入框与移动端底部的「确定」按钮共用 */
export const useApiKeyEditor = () => {
  const apiKey = useSettings((state) => state.apiKey)
  const [editing, setEditing] = useState(false)
  const form = useApiKeyForm(() => setEditing(false))
  return { apiKey, editing, setEditing, form, showInput: !apiKey || editing }
}

type ApiKeyEditor = ReturnType<typeof useApiKeyEditor>

/** API Key：保存后只显示掩码，点编辑按钮才能重新输入 */
export const ApiKeyField = ({ editor }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const { apiKey, editing, setEditing, form, showInput } = editor
  const self = useSelf((state) => state.self)
  const [revealed, setRevealed] = useState(false)
  const [copied, setCopied] = useState(false)

  const masked = apiKey ? `${apiKey.slice(0, 10)}…${apiKey.slice(-6)}` : ''

  const copyKey = async () => {
    if (!apiKey) {
      return
    }
    if (await copyText(apiKey)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }

  // 锁定 / 切换档案：清掉本机令牌回到 PIN 门，方便在主密钥与个人 PIN 之间切换。
  const lockProfile = () => {
    try {
      localStorage.removeItem('chat-demo:api-key')
      localStorage.removeItem('ds.session')
      localStorage.removeItem('ds.sessionExp')
    } catch {
      // Storage unavailable; reloading without a key still reaches the gate.
    }
    window.location.reload()
  }

  return (
    <div className={styles.cell}>
      <div className={styles.apiKey}>
        <div className={styles.label}>{apiKey && !editing ? t('syncKeyTitle') : t('apiKeyStart')}</div>
        {apiKey && !editing ? (
          <div className={styles.apiKeySaved}>
            <div className={styles.syncKeyMeta}>
              <span>{self ? t('signedInAs', { label: self.label }) : t('syncKeyTitle')}</span>
              {self?.admin ? <span className={styles.adminHint}>{t('adminKeyHint')}</span> : null}
            </div>
            <div className={styles.apiKeyRow}>
              <span className={styles.apiKeyMask}>
                {revealed ? apiKey : masked}
              </span>
              <button type="button" className={styles.syncKeyLink} onClick={() => setRevealed(!revealed)}>
                {revealed ? t('hideKey') : t('revealKey')}
              </button>
              <button type="button" className={styles.syncKeyLink} onClick={() => void copyKey()}>
                {copied ? t('copiedKey') : t('copyKey')}
              </button>
              <button type="button" className={styles.syncKeyLink} onClick={lockProfile}>
                {t('lockProfile')}
              </button>
              <IconButton
                tone="primary"
                icon={<IconEditOutline16 />}
                tooltip={t('apiKeyEdit')}
                onClick={() => setEditing(true)}
              />
            </div>
          </div>
        ) : (
          <div className={styles.apiKeyInput}>
            <input
              type="password"
              placeholder={t('apiKeyPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              // 移动端打开设置时不弹键盘，点编辑后才聚焦
              autoFocus={!isMobile || editing}
              value={form.value}
              onChange={(event) => form.setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  void form.submit()
                }
              }}
              onBlur={() => {
                // 修改时没输入就离开，回到已保存的状态
                if (apiKey && !form.value.trim()) {
                  setEditing(false)
                }
              }}
            />
            {!isMobile && form.value.trim() ? (
              <>
                <span className={styles.divider} />
                <button
                  type="button"
                  className={styles.confirm}
                  disabled={form.verifying}
                  // 保持输入框焦点
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void form.submit()}
                >
                  {form.verifying ? t('apiKeyVerifying') : t('confirm')}
                </button>
              </>
            ) : null}
          </div>
        )}
        {showInput && form.error ? <div className={styles.error}>{form.error}</div> : null}
      </div>
    </div>
  )
}

/** 移动端：输入 API Key 时在选项下方显示整行「确定」 */
export const ApiKeyConfirm = ({ editor: { showInput, form } }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  return showInput && form.value.trim() ? (
    <button
      type="button"
      className={styles.mobileConfirm}
      disabled={form.verifying}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void form.submit()}
    >
      {form.verifying ? t('apiKeyVerifying') : t('confirm')}
    </button>
  ) : null
}
