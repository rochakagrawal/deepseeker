import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { importD1Conversations } from '../../services/chat/dsSync.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import styles from './Settings.module.css'

const MONTH = 30 * 24 * 60 * 60 * 1000

const authHeaders = (apiKey: string | null | undefined, json = false) => ({
  ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  ...(json ? { 'content-type': 'application/json' } : {}),
})

/**
 * 清理历史：按时间批量删除，或全部删除。
 *
 * 侧栏只显示最近的会话，更早的仍在服务端；这里是把它们真正移除的地方。
 * 服务端软删除后由同步把墓碑发给每一台设备，所以确认文案里说明「每台设备
 * 都会消失」，不是只清这一台。
 */
export const HistoryCleanup = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [total, setTotal] = useState<number | null>(null)
  const [months, setMonths] = useState<'3' | '6' | '12'>('6')
  const [confirming, setConfirming] = useState<'old' | 'all' | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const load = () => {
    void fetch('/v1/storage', { headers: authHeaders(apiKey) })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const value = (body as { conversations?: unknown } | null)?.conversations
        if (typeof value === 'number') setTotal(value)
      })
      .catch(() => {})
  }
  useEffect(load, [apiKey])

  const remove = () => {
    if (confirming === 'all' && typed !== 'DELETE') return
    setBusy(true)
    setNote('')
    const body =
      confirming === 'all'
        ? { all: true }
        : { before: Date.now() - Number(months) * MONTH }
    void fetch('/v1/conversations', {
      method: 'DELETE',
      headers: authHeaders(apiKey, true),
      body: JSON.stringify(body),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then(async (result: unknown) => {
        const deleted = Number((result as { deleted?: unknown } | null)?.deleted) || 0
        // 墓碑由同步拉回本地；等它跑完再刷新计数，避免数字先变、列表后变。
        await importD1Conversations(true).catch(() => {})
        setTotal((current) => (current === null ? current : Math.max(0, current - deleted)))
        setNote(t('historyCleanupDone', { count: deleted }))
        setConfirming(null)
        setTyped('')
      })
      .catch(() => setNote(t('historyCleanupFailed')))
      .finally(() => setBusy(false))
  }

  const description =
    note ||
    (total === null ? t('historyCleanupHint') : t('historyCleanupCount', { count: total }))

  return (
    <div className={styles.cell}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('historyCleanupTitle')}</div>
          <div className={styles.description}>{description}</div>
        </div>
        <div className={styles.usageActions}>
          <Select
            ariaLabel={t('historyCleanupOlder')}
            value={months}
            options={[
              { value: '3', label: t('historyCleanupMonths3') },
              { value: '6', label: t('historyCleanupMonths6') },
              { value: '12', label: t('historyCleanupMonths12') },
            ]}
            onChange={(value) => setMonths(value === '3' ? '3' : value === '12' ? '12' : '6')}
          />
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            onClick={() => {
              setNote('')
              setConfirming('old')
            }}
          >
            {t('historyCleanupDelete')}
          </Button>
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            onClick={() => {
              setNote('')
              setTyped('')
              setConfirming('all')
            }}
          >
            {t('historyCleanupAll')}
          </Button>
        </div>
      </div>

      {confirming ? (
        <Modal
          title={confirming === 'all' ? t('historyCleanupAll') : t('historyCleanupDelete')}
          onClose={() => {
            if (!busy) setConfirming(null)
          }}
          footer={
            <>
              <Button variant="outlined" disabled={busy} onClick={() => setConfirming(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={busy || (confirming === 'all' && typed !== 'DELETE')}
                onClick={remove}
              >
                {t('historyCleanupDelete')}
              </Button>
            </>
          }
        >
          <p>
            {confirming === 'all'
              ? t('historyCleanupConfirmAll', { count: total ?? 0 })
              : t('historyCleanupConfirmOld', { months: Number(months) })}
          </p>
          {confirming === 'all' ? (
            <label className={styles.usageField}>
              <span>{t('historyCleanupType')}</span>
              <input
                className={styles.usageInput}
                value={typed}
                autoFocus
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
          ) : null}
        </Modal>
      ) : null}
    </div>
  )
}
