import { useState } from 'react'
import clsx from 'clsx'
import { translate } from '../../i18n/index.js'
import { setApiKey } from '../../services/settings.js'
import styles from './Gate.module.css'

/**
 * DeepSeeker 的 PIN 门：/app 与旧 PWA 共用同一份 30 天会话令牌（ds.session），
 * 解锁接口和限流也完全相同。解锁成功后写入两处存储并整页重载，让应用带着
 * 令牌重新启动（D1 历史导入发生在启动时）。
 */

const unlock = async (pin: string, signal?: AbortSignal): Promise<void> => {
  const response = await fetch('/v1/profile/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin }),
    signal,
  })
  const body: unknown = await response.json().catch(() => null)
  const token =
    body && typeof body === 'object' && typeof (body as { token?: unknown }).token === 'string'
      ? (body as { token: string }).token
      : ''
  if (!response.ok || !token) {
    const message =
      body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Unlock failed (${response.status})`
    throw new Error(message)
  }
  const expiresAt =
    body && typeof body === 'object' && typeof (body as { expiresAt?: unknown }).expiresAt === 'number'
      ? (body as { expiresAt: number }).expiresAt
      : 0
  // 两处存储：chat-demo:api-key 是本应用读取的 Key；ds.session 与旧 PWA 共享。
  setApiKey(token)
  try {
    localStorage.setItem('ds.session', token)
    if (expiresAt) {
      localStorage.setItem('ds.sessionExp', String(expiresAt))
    }
  } catch {
    // 存储不可用时本次会话仍可使用。
  }
}

export const Gate = () => {
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // 主键（Sync Key）没有 PIN：它是长令牌。这里提供第二条通道，输入主键即可
  // 以 Admin 身份登录任何设备（服务端确认 admin:true 后才写入）。
  const [syncKeyMode, setSyncKeyMode] = useState(false)
  const [syncKey, setSyncKey] = useState('')

  const submitSyncKey = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) {
      return
    }
    const key = syncKey.trim()
    if (!key) {
      return
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/v1/profile/self', {
        headers: { authorization: `Bearer ${key}` },
      })
      const body: unknown = await response.json().catch(() => null)
      const admin = Boolean(body && typeof body === 'object' && (body as { admin?: unknown }).admin === true)
      if (!response.ok || !admin) {
        throw new Error(translate('gateSyncKeyInvalid'))
      }
      setApiKey(key)
      try {
        localStorage.setItem('ds.session', key)
      } catch {
        // 存储不可用时本次会话仍可使用。
      }
      location.reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (syncKeyMode) {
      await submitSyncKey(event)
      return
    }
    if (busy) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await unlock(pin.trim())
      // 整页重载：带着令牌走一遍正常启动（含 D1 历史导入）。
      location.reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <div className={styles.gate}>
      <form className={styles.card} onSubmit={submit}>
        <div className={styles.title}>DeepSeeker</div>
        <div className={styles.subtitle}>
          {syncKeyMode ? translate('gateSyncKeyTitle') : translate('gateTitle')}
        </div>
        <div className={styles.hint}>
          {syncKeyMode ? translate('gateSyncKeyHint') : translate('gateSubtitle')}
        </div>
        {syncKeyMode ? (
          <input
            className={clsx(styles.input, error && styles.inputError)}
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            placeholder={translate('gateSyncKeyPlaceholder')}
            value={syncKey}
            onChange={(event) => setSyncKey(event.target.value)}
          />
        ) : (
          <input
            className={clsx(styles.input, error && styles.inputError)}
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            autoFocus
            placeholder={translate('gatePinPlaceholder')}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
          />
        )}
        {error ? <div className={styles.error}>{error}</div> : null}
        <button
          className={styles.button}
          type="submit"
          disabled={busy || (syncKeyMode ? syncKey.trim().length < 10 : pin.trim().length < 4)}
        >
          {busy ? translate('gateUnlocking') : translate('gateUnlock')}
        </button>
        <button
          type="button"
          className={styles.switchMode}
          onClick={() => {
            setSyncKeyMode(!syncKeyMode)
            setError('')
          }}
        >
          {syncKeyMode ? translate('gateUsePinInstead') : translate('gateUseSyncKeyInstead')}
        </button>
      </form>
    </div>
  )
}
