import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { hasNative, notifyWatchFired } from '../../services/native.js'
import { useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import styles from './WatchStrip.module.css'

/**
 * DeepSeeker 的航程监视（旧版 watchStrip 移植）：显示当前会话（及无会话归属）
 * 的进行中监视，可停止；应用打开期间每两分钟拉一次监视事件，命中就弹系统通知。
 * 事件端点是「取走即送达」，与 Mac 面板会竞争 platform='' 的广播事件——在 /app
 * 创建的监视带 platform=web，两边互不抢。
 */

type WatchRow = {
  id: string
  kind: string
  target: string
  condition: string
  conversation_id: string
  active: number
}

type WatchEvent = {
  id: string
  title: string
  body: string
  created_at: number
}

export const WatchStrip = ({ sessionId }: { sessionId: string }) => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [watches, setWatches] = useState<WatchRow[]>([])

  const auth = () => ({ authorization: `Bearer ${apiKey}` })

  const loadWatches = async () => {
    if (!apiKey) return
    try {
      const response = await fetch('/v1/watches', { headers: auth() })
      if (!response.ok) return
      const body: unknown = await response.json().catch(() => null)
      const rows = (body as { watches?: WatchRow[] } | null)?.watches
      if (Array.isArray(rows)) {
        setWatches(rows.filter((row) => row.active))
      }
    } catch {
      // 离线时保留上次列表。
    }
  }

  useEffect(() => {
    if (!apiKey) return
    void loadWatches()
    const pollEvents = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const response = await fetch('/v1/watch/events?platform=web', { headers: auth() })
        if (!response.ok) return
        const body: unknown = await response.json().catch(() => null)
        const events = (body as { events?: WatchEvent[] } | null)?.events
        if (!Array.isArray(events)) return
        for (const event of events) {
          const text = `${event.title || t('watchEventTitle')}: ${event.body || ''}`.trim()
          // 桌面壳在场时交给原生通知；纯浏览器用应用内提示 + 网页通知。
          if (hasNative()) {
            notifyWatchFired(event.title || t('watchEventTitle'), event.body || '', event.created_at || Date.now())
          } else {
            showToast(text)
            // 用户授权过通知时，应用开着也响一声。
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try {
                new Notification(event.title || 'DeepSeeker', { body: event.body || '' })
              } catch {
                // 通知被系统或浏览器拒绝时，应用内的提示仍然在。
              }
            }
          }
        }
        if (events.length > 0) void loadWatches()
      } catch {
        // 网络失败安静跳过，下个周期再试。
      }
    }
    const timer = setInterval(pollEvents, 120_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void pollEvents()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, sessionId])

  const mine = watches.filter((row) => row.conversation_id === sessionId || !row.conversation_id)
  if (mine.length === 0) {
    return null
  }

  const stop = async (id: string) => {
    try {
      await fetch(`/v1/watches/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth() })
    } catch {
      // 网络失败时下次拉取仍会看到它。
      return
    }
    void loadWatches()
  }

  return (
    <div className={styles.strip}>
      {mine.map((row) => (
        <div className={styles.row} key={row.id}>
          <span className={styles.label}>{t('watchesTitle')}</span>
          <span className={styles.target}>
            {row.target} — {t(row.condition === 'departed' ? 'watchDepart' : 'watchLand')}
          </span>
          <button type="button" className={styles.stop} onClick={() => void stop(row.id)}>
            {t('watchStop')}
          </button>
        </div>
      ))}
    </div>
  )
}
