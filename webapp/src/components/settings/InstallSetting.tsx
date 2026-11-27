import { useState, useSyncExternalStore } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { installAvailable, isInstalled, promptInstall, subscribeInstall } from '../../services/install.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

/**
 * 安装成应用：浏览器菜单里那一项在 Windows 上经常是灰的（同一个站点装过旧版、
 * 或者组织策略关掉了安装），所以这里给一个自己的入口；拿不到安装事件时把
 * 真实原因和手动路径写清楚，而不是给一个按了没反应的按钮。
 */
export const InstallSetting = () => {
  const t = useTranslate()
  const available = useSyncExternalStore(subscribeInstall, installAvailable, () => false)
  const [installed, setInstalled] = useState(() => isInstalled())
  const [note, setNote] = useState('')

  const install = () => {
    setNote('')
    void promptInstall().then((outcome) => {
      if (outcome === 'accepted') {
        setInstalled(true)
      } else if (outcome === 'dismissed') {
        setNote(t('installDismissed'))
      } else {
        setNote(t('installUnavailable'))
      }
    })
  }

  const description = note || (installed ? t('installInstalled') : available ? t('installHint') : t('installUnavailable'))

  return (
    <div className={styles.cell}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('installTitle')}</div>
          <div className={styles.description}>{description}</div>
        </div>
        {installed ? null : (
          <Button
            variant={available ? 'primary' : 'outlined'}
            size="m"
            className={styles.cellButton}
            disabled={!available}
            onClick={install}
          >
            {t('installButton')}
          </Button>
        )}
      </div>
    </div>
  )
}
