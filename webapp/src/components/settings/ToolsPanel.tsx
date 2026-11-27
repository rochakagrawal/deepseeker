import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setToolGroup, useSettings, type ToolGroups } from '../../services/settings.js'
import { useSelf } from '../../services/self.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

/**
 * 工具与插件开关（旧版偏好移植）：Gmail、日历、联网、代码与文档、图像，
 * 每组可单独开/关，随每条请求下发。Gmail 与日历是主密钥（管理员）专属，
 * 引擎对 PIN 档案始终剥离这两组。
 */

const GROUPS: Array<{ key: keyof ToolGroups; labelKey: TranslationKey; adminOnly?: boolean }> = [
  { key: 'gmail', labelKey: 'toolGroupGmail', adminOnly: true },
  { key: 'calendar', labelKey: 'toolGroupCalendar', adminOnly: true },
  { key: 'web', labelKey: 'toolGroupWeb' },
  { key: 'code', labelKey: 'toolGroupCode' },
  { key: 'image', labelKey: 'toolGroupImage' },
]

export const ToolsPanel = () => {
  const t = useTranslate()
  const toolGroups = useSettings((state) => state.toolGroups)
  const self = useSelf((state) => state.self)

  return (
    <div className={styles.cell}>
      <div className={styles.label}>{t('toolsTitle')}</div>
      <div className={styles.description}>{t('toolsHint')}</div>
      <div className={styles.profiles}>
        {GROUPS.map(({ key, labelKey, adminOnly }) => {
          const masterOnly = Boolean(adminOnly) && !self?.admin
          return (
            <div className={styles.profileRow} key={key}>
              <span className={styles.profileLabel}>
                {t(labelKey)}
                {masterOnly ? <span className={styles.syncKeyMeta}> — {t('toolNeedsMasterKey')}</span> : null}
              </span>
              <Button
                variant={toolGroups[key] ? 'primary' : 'outlined'}
                size="s"
                onClick={() => setToolGroup(key, !toolGroups[key])}
              >
                {toolGroups[key] ? t('toggleOn') : t('toggleOff')}
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
