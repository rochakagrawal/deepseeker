import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { voiceLanguage } from '../../services/api/speech.js'
import { Select } from '../base/Select.js'
import styles from './Settings.module.css'

/**
 * 语音识别语言（旧版偏好移植）：自动检测 / English / Hindi / 印地语以外的
 * 印度语言等。选择存在旧版共享键 ds.voiceLang，两个应用读同一份。
 * English 与自动检测由 Groq Whisper 转写；印地语等印度语言走 Sarvam，
 * 没配 Sarvam 时 Groq 兜底。
 */

const VOICE_LANGUAGES: Array<[string, string]> = [
  ['', 'Detect automatically'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['ta', 'Tamil'],
  ['te', 'Telugu'],
  ['ml', 'Malayalam'],
  ['kn', 'Kannada'],
  ['bn', 'Bengali'],
  ['mr', 'Marathi'],
  ['gu', 'Gujarati'],
  ['pa', 'Punjabi'],
  ['ur', 'Urdu'],
  ['zh', 'Chinese'],
  ['ms', 'Malay'],
  ['id', 'Indonesian'],
]

export const VoiceLanguageSetting = () => {
  const t = useTranslate()
  const [value, setValue] = useState(() => voiceLanguage())

  const change = (next: string) => {
    try {
      localStorage.setItem('ds.voiceLang', next)
    } catch {
      // 存储不可用时本次会话仍然生效。
    }
    setValue(next)
  }

  return (
    <div className={styles.cell}>
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('voiceLanguage')}</div>
          <div className={styles.description}>{t('voiceLanguageHint')}</div>
        </div>
        <Select
          ariaLabel={t('voiceLanguage')}
          value={value}
          options={VOICE_LANGUAGES.map(([lang, label]) => ({
            value: lang,
            label: lang === '' ? t('voiceLanguageAuto') : label,
            lang,
          }))}
          onChange={change}
        />
      </div>
    </div>
  )
}
