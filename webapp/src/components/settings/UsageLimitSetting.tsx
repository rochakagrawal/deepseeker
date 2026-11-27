import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import styles from './Settings.module.css'

type Usage = {
  period: 'day' | 'week'
  limit: number
  action: 'warn' | 'block'
  used: number
  prompt: number
  response: number
  turns: number
  blocked: boolean
  resetsAt: number
}

const formatTokens = (value: number) =>
  value >= 10000 ? `${Math.round(value / 1000).toLocaleString()}k` : value.toLocaleString()

const authHeaders = (apiKey: string | null | undefined) =>
  apiKey ? { authorization: `Bearer ${apiKey}` } : undefined

/**
 * 用量上限：按天或按周限制 token 用量。
 *
 * 数字来自提供方自己报告的 usage（每轮 prompt/completion），不是估算的金额：
 * 这里同时接订阅和直连，编一个价格当账单是不诚实的。到了上限可以只提醒，
 * 也可以直接拦住下一轮（服务端在调用模型之前判断）。
 */
export const UsageLimitSetting = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [editing, setEditing] = useState(false)
  const [period, setPeriod] = useState<'day' | 'week'>('day')
  const [action, setAction] = useState<'warn' | 'block'>('warn')
  const [thousands, setThousands] = useState('0')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  const apply = (data: Usage) => {
    setUsage(data)
    setPeriod(data.period)
    setAction(data.action)
    setThousands(String(Math.round(data.limit / 1000)))
  }

  useEffect(() => {
    void fetch('/v1/usage', { headers: authHeaders(apiKey) })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        if (body && typeof body === 'object' && 'used' in body) apply(body as Usage)
      })
      .catch(() => {})
  }, [apiKey])

  const save = () => {
    setBusy(true)
    setNote('')
    void fetch('/v1/usage', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        period,
        action,
        tokens: Math.max(0, Math.round(Number(thousands) || 0)) * 1000,
      }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        if (body && typeof body === 'object' && 'used' in body) {
          apply(body as Usage)
          setEditing(false)
        } else {
          setNote(t('usageLimitSaveFailed'))
        }
      })
      .catch(() => setNote(t('usageLimitSaveFailed')))
      .finally(() => setBusy(false))
  }

  const description = usage
    ? usage.limit > 0
      ? t('usageLimitValue', {
          used: formatTokens(usage.used),
          limit: formatTokens(usage.limit),
          period: usage.period === 'week' ? t('usageLimitPeriodWeekLower') : t('usageLimitPeriodDayLower'),
          when: new Date(usage.resetsAt).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
        })
      : t('usageLimitNone')
    : t('usageLimitHint')

  return (
    <div className={styles.cell}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('usageLimitTitle')}</div>
          <div className={styles.description}>{note || description}</div>
        </div>
        <Button
          variant={editing ? 'primary' : 'outlined'}
          size="m"
          className={styles.cellButton}
          onClick={() => setEditing(!editing)}
        >
          {editing ? t('usageLimitClose') : t('usageLimitChange')}
        </Button>
      </div>
      {editing ? (
        <div className={styles.usageForm}>
          <label className={styles.usageField}>
            <span>{t('usageLimitPeriod')}</span>
            <Select
              ariaLabel={t('usageLimitPeriod')}
              value={period}
              options={[
                { value: 'day', label: t('usageLimitPeriodDay') },
                { value: 'week', label: t('usageLimitPeriodWeek') },
              ]}
              onChange={(value) => setPeriod(value === 'week' ? 'week' : 'day')}
            />
          </label>
          <label className={styles.usageField}>
            <span>{t('usageLimitTokens')}</span>
            <input
              className={styles.usageInput}
              type="number"
              inputMode="numeric"
              min={0}
              step={10}
              value={thousands}
              onChange={(event) => setThousands(event.target.value)}
            />
          </label>
          <label className={styles.usageField}>
            <span>{t('usageLimitWhenReached')}</span>
            <Select
              ariaLabel={t('usageLimitWhenReached')}
              value={action}
              options={[
                { value: 'warn', label: t('usageLimitActionWarn') },
                { value: 'block', label: t('usageLimitActionBlock') },
              ]}
              onChange={(value) => setAction(value === 'block' ? 'block' : 'warn')}
            />
          </label>
          <div className={styles.usageActions}>
            <Button variant="primary" size="m" disabled={busy} onClick={save}>
              {t('usageLimitSave')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
