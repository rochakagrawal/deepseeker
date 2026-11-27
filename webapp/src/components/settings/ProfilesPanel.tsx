import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSelf } from '../../services/self.js'
import { useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import { askConfirm, askText } from '../base/dialogState.js'
import styles from './Settings.module.css'

/**
 * DeepSeeker 的档案与 PIN 管理（旧版管理界面移植）：仅管理员可见。列出所有
 * PIN 档案，支持新增、重置 PIN、移除。端点在 Worker 的 handleProfiles 里。
 */

type ProfileRow = {
  id: string
  label: string
  createdAt: number
  lastSeenAt: number
}

export const ProfilesPanel = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const self = useSelf((state) => state.self)
  const [rows, setRows] = useState<ProfileRow[]>([])
  const [busy, setBusy] = useState(false)
  const [masterPinSet, setMasterPinSet] = useState(false)

  const auth = () => ({ authorization: `Bearer ${apiKey}` })

  const load = async () => {
    if (!apiKey || !self?.admin) return
    try {
      const response = await fetch('/v1/profiles', { headers: auth() })
      if (!response.ok) return
      const body: unknown = await response.json().catch(() => null)
      const profiles = (body as { profiles?: ProfileRow[] } | null)?.profiles
      if (Array.isArray(profiles)) {
        setRows(profiles)
      }
      const pinResponse = await fetch('/v1/profiles/master-pin', { headers: auth() })
      if (pinResponse.ok) {
        const pinBody: unknown = await pinResponse.json().catch(() => null)
        setMasterPinSet(Boolean(pinBody && typeof pinBody === 'object' && (pinBody as { set?: unknown }).set === true))
      }
    } catch {
      // 离线时保留上次列表。
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, self?.admin])

  if (!self?.admin) {
    return null
  }

  const call = async (input: RequestInfo, init?: RequestInit, okMessage?: string) => {
    if (busy) return
    setBusy(true)
    try {
      const response = await fetch(input, init)
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null
        showToast(body?.error || `HTTP ${response.status}`)
        return
      }
      if (okMessage) showToast(okMessage)
      await load()
    } catch {
      showToast('Network error')
    } finally {
      setBusy(false)
    }
  }

  const addProfile = async () => {
    // 面板的 WKWebView 会拦下 window.prompt（返回 null），改用应用内对话框。
    const label = (await askText({
      title: t('profileNewLabel'),
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    }))?.trim()
    if (!label) return
    const pin = (await askText({
      title: t('profileNewPinPrompt'),
      numeric: true,
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    }))?.trim()
    if (!pin) return
    void call(
      '/v1/profiles',
      { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ label, pin }) },
      t('profileSaved')
    )
  }

  const resetPin = async (row: ProfileRow) => {
    const pin = (await askText({
      title: t('profileNewPin', { label: row.label || row.id }),
      numeric: true,
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    }))?.trim()
    if (!pin) return
    void call(
      `/v1/profiles/${encodeURIComponent(row.id)}/pin`,
      { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ pin }) },
      t('profileSaved')
    )
  }

  const setMasterPin = async () => {
    const pin = (await askText({
      title: t('masterPinPrompt'),
      numeric: true,
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    }))?.trim()
    if (!pin) return
    void call(
      '/v1/profiles/master-pin',
      { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ pin }) },
      t('profileSaved')
    )
  }

  const clearMasterPin = async () => {
    const confirmed = await askConfirm({
      title: t('masterPinRemove'),
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    })
    if (!confirmed) return
    void call('/v1/profiles/master-pin', { method: 'DELETE', headers: auth() }, t('profileRemoved'))
  }

  const removeProfile = async (row: ProfileRow) => {
    const confirmed = await askConfirm({
      title: t('profileRemove'),
      message: row.label || row.id,
      confirmLabel: t('dialogOk'),
      cancelLabel: t('dialogCancel'),
    })
    if (!confirmed) return
    void call(
      `/v1/profiles/${encodeURIComponent(row.id)}`,
      { method: 'DELETE', headers: auth() },
      t('profileRemoved')
    )
  }

  return (
    <div className={styles.cell}>
      <div className={styles.label}>{t('profilesTitle')}</div>
      <div className={styles.profiles}>
        {rows.map((row) => (
          <div className={styles.profileRow} key={row.id}>
            <span className={styles.profileLabel}>{row.label || row.id}</span>
            <button type="button" className={styles.syncKeyLink} disabled={busy} onClick={() => resetPin(row)}>
              {t('profileResetPin')}
            </button>
            <button type="button" className={styles.syncKeyLink} disabled={busy} onClick={() => removeProfile(row)}>
              {t('profileRemove')}
            </button>
          </div>
        ))}
      </div>
      <div className={styles.profileRow}>
        <span className={styles.profileLabel}>
          {t('masterPinTitle')}
          <span className={styles.syncKeyMeta}>
            {' — '}
            {masterPinSet ? t('masterPinSet') : t('masterPinUnset')}
          </span>
        </span>
        <button type="button" className={styles.syncKeyLink} disabled={busy} onClick={setMasterPin}>
          {masterPinSet ? t('masterPinChange') : t('masterPinSetAction')}
        </button>
        {masterPinSet ? (
          <button type="button" className={styles.syncKeyLink} disabled={busy} onClick={clearMasterPin}>
            {t('profileRemove')}
          </button>
        ) : null}
      </div>
      <button type="button" className={styles.syncKeyLink} disabled={busy} onClick={addProfile}>
        {t('profileAdd')}
      </button>
    </div>
  )
}
