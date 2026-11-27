import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { disablePush, enablePush, pushEnabled, pushSupported } from '../../services/push.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

/**
 * 通知行：Web Push 的开关（旧版 PWA 的推送能力移植到 /app）。尽力而为，
 * 结果即时反馈；不支持的浏览器整行隐藏。
 */
export const NotificationsSetting = () => {
  const t = useTranslate()
  const [on, setOn] = useState(() => pushEnabled())
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  if (!pushSupported()) {
    return null
  }

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (on) {
        await disablePush()
        setOn(false)
        setNote('')
      } else {
        const result = await enablePush()
        if (result === 'granted') {
          setOn(true)
          setNote('')
        } else {
          setNote(t(result === 'denied' ? 'notificationsDenied' : 'notificationsUnsupported'))
        }
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.cell}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('notifications')}</div>
          <div className={styles.description}>{note || t('notificationsHint')}</div>
        </div>
        <Button
          variant={on ? 'primary' : 'outlined'}
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={() => void toggle()}
        >
          {on ? t('toggleOn') : t('toggleOff')}
        </Button>
      </div>
    </div>
  )
}
