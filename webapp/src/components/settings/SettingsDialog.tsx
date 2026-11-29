import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSelf } from '../../services/self.js'
import { fetchDiagnostics, type DiagRun, type DiagSeverity } from '../../services/diagnostics.js'
import { syncNow } from '../../services/chat/dsSync.js'
import {
  REASONING_LABEL_KEYS,
  REASONING_MODES,
  WRITER_MODELS,
  setReasoningMode,
  setResearchModel,
  setWriterModel,
  setReference,
  setReadScale,
  type ReadScaleKey,
} from '../../services/settings.js'
import {
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
  IconRefreshOutline16,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setLocale,
  setLocation,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { ProfilesPanel } from './ProfilesPanel.js'
import { copyScrollLog } from '../../services/scrollDebug.js'
import { copySyncLog } from '../../services/syncDebug.js'
import { NotificationsSetting } from './NotificationsSetting.js'
import { InstallSetting } from './InstallSetting.js'
import { UsageLimitSetting } from './UsageLimitSetting.js'
import { HistoryCleanup } from './HistoryCleanup.js'
import { MemoryEditor } from './MemoryEditor.js'
import { VoiceLanguageSetting } from './VoiceLanguageSetting.js'
import { ToolsPanel } from './ToolsPanel.js'
import { setProvider } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、朗读音色、位置）与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
declare const __APP_VERSION__: string

export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  useEffect(() => {
    if (open) {
      void useSelf.getState().load()
    }
  }, [open])
  return open ? <SettingsContent /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'diagnostics', label: 'autoDiagnostics', icon: <IconRefreshOutline16 /> },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key 与导入状态
  const apiKeyEditor = useApiKeyEditor()
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const reference = useSettings((state) => state.reference)
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'diagnostics' ? (
            <AutoDiagnostics />
          ) : section === 'general' ? (
            <>
              <ThemeSetting />
              <ReadScaleSetting />
              <LocaleSetting />
              <TtsVoiceSetting />
              <VoiceLanguageSetting />
              <ProviderSetting />
              <ReasoningSetting />
              <ResearchSetting />
              <WriterSetting />
              <LocationSetting />
              <NotificationsSetting />
              <InstallSetting />
            </>
          ) : (
            <>
              <ApiKeyField editor={apiKeyEditor} />
              <SettingCell
                label={t('referenceHistory')}
                status={null}
                description={t('referenceHistoryHint')}
                action={
                  <Button
                    variant={reference ? 'primary' : 'outlined'}
                    size="m"
                    className={styles.cellButton}
                    onClick={() => setReference(!reference)}
                  >
                    {reference ? t('toggleOn') : t('toggleOff')}
                  </Button>
                }
              />
              <ToolsPanel />
              <ProfilesPanel />
              <LongStepsRow />
              <UsageLimitSetting />
              <HistoryCleanup />
              <MemoryRow />
              <SyncNowRow />
              <ScrollLogRow />
              <SyncLogRow />
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </>
          )}
          <p className={styles.buildVersion}>v{__APP_VERSION__}</p>
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 回答提供方：OpenCode Go（路由 + 工具，DeepSeek 自动兜底）或 DeepSeek 直连。 */
const ProviderSetting = () => {
  const t = useTranslate()
  const provider = useSettings((state) => state.provider)
  return (
    <SettingCell
      label={t('settingsProvider')}
      status={null}
      description={provider === 'deepseek' ? t('settingsProviderDeepSeekHint') : t('settingsProviderOpenCodeHint')}
      action={
        <Select
          ariaLabel={t('settingsProvider')}
          value={provider}
          options={[
            { value: 'opencode-go', label: t('settingsProviderOpenCode') },
            { value: 'deepseek', label: t('settingsProviderDeepSeek') },
          ]}
          onChange={setProvider}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      description={t('settingsTtsVoiceHint')}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
/** 正文字号：小 / 标准 / 大 / 特大，立即生效（旧版 readScale 的移植） */
const ReadScaleSetting = () => {
  const t = useTranslate()
  const readScale = useSettings((state) => state.readScale)
  const current: ReadScaleKey =
    readScale <= 0.95 ? 'small' : readScale <= 1.02 ? 'default' : readScale <= 1.18 ? 'large' : 'extra'
  return (
    <SettingCell
      label={t('readScaleSetting')}
      status={null}
      action={
        <Select
          ariaLabel={t('readScaleSetting')}
          value={current}
          options={[
            { value: 'small', label: t('readScaleSmall') },
            { value: 'default', label: t('readScaleDefault') },
            { value: 'large', label: t('readScaleLarge') },
            { value: 'extra', label: t('readScaleExtra') },
          ]}
          onChange={setReadScale}
        />
      }
    />
  )
}

/** 滚动诊断：复制/清空日志，用于排查「消息后没有跳到新回答」这类问题 */
const ScrollLogRow = () => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
    <SettingCell
      label={t('scrollLogTitle')}
      status={null}
      description={t('scrollLogHint')}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          onClick={async () => {
            // 桌面壳里 WKWebView 会拦截 navigator.clipboard，copyScrollLog
            // 会改走原生剪贴板桥；成功后才清空日志。
            if (await copyScrollLog()) {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            } else {
              showToast({ key: 'copyFailed' })
            }
          }}
        >
          {copied ? t('copiedKey') : t('copyKey')}
        </Button>
      }
    />
  )
}

/**
 * 思考档位：只在 Deep Think 打开时生效，所以默认 Auto（= High），不必每次点。
 * 这里是唯一的手动档位入口，芯片只负责开关，菜单不会出现两个勾。
 */
const ReasoningSetting = () => {
  const t = useTranslate()
  const mode = useSettings((state) => state.reasoningMode)
  return (
    <SettingCell
      label={t('reasoningSettingTitle')}
      status={null}
      description={t('reasoningSettingHint')}
      action={
        <div className={styles.reasoningLevels}>
          {REASONING_MODES.map((value) => (
            <Button
              key={value}
              variant={mode === value ? 'primary' : 'outlined'}
              size="m"
              className={styles.cellButton}
              onClick={() => setReasoningMode(value)}
            >
              {t(REASONING_LABEL_KEYS[value])}
            </Button>
          ))}
        </div>
      }
    />
  )
}

/**
 * Which model writes the answer. Tool rounds stay on the provider default, so
 * a heavier writer does not also slow every lookup. Prices are per 1M tokens.
 */
const WriterSetting = () => {
  const t = useTranslate()
  const writerModel = useSettings((state) => state.writerModel)
  return (
    <SettingCell
      className={styles.modelRow}
      label={t('writerModelTitle')}
      status={null}
      description={t('writerModelHint')}
      action={
        <div className={styles.writerModels}>
          {WRITER_MODELS.map((entry) => (
            <Button
              key={entry.id || 'default'}
              variant={writerModel === entry.id ? 'primary' : 'outlined'}
              size="m"
              className={styles.writerModelButton}
              onClick={() => setWriterModel(entry.id)}
            >
              <span className={styles.writerModelName}>{entry.label}</span>
              <span className={styles.writerModelNote}>{entry.note}</span>
            </Button>
          ))}
        </div>
      }
    />
  )
}

const STATUS_CLASS = {
  running: styles.diagRunning,
  ok: styles.diagOk,
  issues: styles.diagIssues,
  fixed: styles.diagFixed,
  error: styles.diagError,
} as const

const SEVERITY_CLASS: Record<DiagSeverity, string> = {
  high: styles.diagSevHigh,
  medium: styles.diagSevMedium,
  low: styles.diagSevLow,
}

/**
 * Auto Diagnostics.
 *
 * The 15-minute job runs on the owner's Mac, not in the Worker: it reads the
 * turn traces, decides whether anything is wrong, and posts its report. This
 * panel is the window onto that report, on any device. It cannot start the
 * job; it can show the last runs and what was fixed.
 */
const AutoDiagnostics = () => {
  const t = useTranslate()
  const [runs, setRuns] = useState<DiagRun[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const load = useCallback(async () => {
    setState('loading')
    try {
      setRuns(await fetchDiagnostics(3))
      setState('ready')
    } catch {
      setState('error')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  const latest = runs[0]
  return (
    <div className={styles.diag}>
      <div className={styles.diagHead}>
        <div className={styles.text}>
          <div className={styles.label}>{t('autoDiagnostics')}</div>
          <div className={styles.description}>{t('autoDiagnosticsHint')}</div>
        </div>
        <Button variant="outlined" size="s" onClick={() => void load()}>
          {t('autoDiagnosticsRefresh')}
        </Button>
      </div>
      {state === 'error' ? (
        <div className={clsx(styles.description, styles.error)}>{t('autoDiagnosticsUnavailable')}</div>
      ) : null}
      {state === 'loading' && !latest ? (
        <div className={styles.description}>{t('autoDiagnosticsLoading')}</div>
      ) : null}
      {latest ? (
        <div className={styles.diagRun}>
          <div className={styles.diagStatusRow}>
            <span className={clsx(styles.diagDot, STATUS_CLASS[latest.status])} />
            <span className={styles.diagStatus}>{t(`autoDiagnosticsStatus_${latest.status}`)}</span>
            <span className={styles.diagMeta}>
              {new Date(latest.startedAt).toLocaleString()} · {latest.turns} turn(s)
            </span>
          </div>
          {latest.summary ? <div className={styles.diagSummary}>{latest.summary}</div> : null}
          {latest.findings.length > 0 ? (
            <div className={styles.diagList}>
              <div className={styles.diagListTitle}>{t('autoDiagnosticsFindings')}</div>
              {latest.findings.slice(0, 6).map((finding, index) => (
                <div key={`${finding.turn}-${finding.kind}-${index}`} className={styles.diagItem}>
                  <span className={clsx(styles.diagSev, SEVERITY_CLASS[finding.severity])}>
                    {finding.severity}
                  </span>
                  <span>
                    {finding.title}
                    <span className={styles.diagMeta}>
                      {' '}
                      · {finding.turn}
                      {finding.question ? ` · ${finding.question}` : ''}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {latest.fixes.length > 0 ? (
            <div className={styles.diagList}>
              <div className={styles.diagListTitle}>{t('autoDiagnosticsFixes')}</div>
              {latest.fixes.map((fix, index) => (
                <div key={`fix-${index}`} className={styles.diagItem}>
                  {fix}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The model for tool rounds: which queries to ask, which pages to open.
 * Routing stays on the free classifier; this only changes the work.
 */
const ResearchSetting = () => {
  const t = useTranslate()
  const researchModel = useSettings((state) => state.researchModel)
  return (
    <SettingCell
      className={styles.modelRow}
      label={t('researchModelTitle')}
      status={null}
      description={t('researchModelHint')}
      action={
        <div className={styles.writerModels}>
          {WRITER_MODELS.filter((entry) => entry.id !== 'deepseek-v4-pro' && entry.id !== 'openai/gpt-oss-120b').map((entry) => (
            <Button
              key={entry.id || 'default'}
              variant={researchModel === entry.id ? 'primary' : 'outlined'}
              size="m"
              className={styles.writerModelButton}
              onClick={() => setResearchModel(entry.id)}
            >
              <span className={styles.writerModelName}>{entry.label}</span>
              <span className={styles.writerModelNote}>{entry.note}</span>
            </Button>
          ))}
        </div>
      }
    />
  )
}

/**
 * 立即同步：全量拉一次，并把「应用现在认为的最新一条」显示出来。列表没刷新时
 * 这是用户手里唯一可靠的复位键，也是排查同步问题时最直接的一条证据。
 */
/**
 * 长任务的每日步数预算：每一步都是一次 Durable Object alarm（各算一次写入），
 * 所以这里显示今天用掉多少、上限多少——免费额度的上限因此是可见的，不是估算。
 */
const LongStepsRow = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [usage, setUsage] = useState<{ used: number; budget: number } | null>(null)
  useEffect(() => {
    let live = true
    void fetch('/v1/long/steps', {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const data = body as { used?: unknown; budget?: unknown } | null
        if (!live || typeof data?.used !== 'number' || typeof data?.budget !== 'number') return
        setUsage({ used: data.used, budget: data.budget })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [apiKey])
  return (
    <SettingCell
      label={t('longStepsTitle')}
      status={null}
      description={usage ? t('longStepsValue', usage) : t('longStepsHint')}
      action={null}
    />
  )
}

/**
 * 记忆条数，以及一个清空按钮。
 *
 * 之前是自动的：每轮回答后由一个便宜模型决定要不要把内容存进记忆，于是
 * 80 条额度被一段格式偏好慢慢填满。自动提取已移除，这里只负责显示和清理。
 */
const MemoryRow = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [usage, setUsage] = useState<{ count: number; limit: number } | null>(null)
  const [editing, setEditing] = useState(false)
  const load = () => {
    // /v1/storage reports the true count; /v1/memory lists only the newest 50.
    void fetch('/v1/storage', { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const data = body as { memories?: unknown; memoryLimit?: unknown } | null
        if (typeof data?.memories === 'number' && typeof data?.memoryLimit === 'number') {
          setUsage({ count: data.memories, limit: data.memoryLimit })
        }
      })
      .catch(() => {})
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey])
  const clear = () => {
    void fetch('/v1/memory', {
      method: 'DELETE',
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
    })
      .then((response) => (response.ok ? setUsage({ count: 0, limit: usage?.limit ?? 80 }) : null))
      .catch(() => {})
  }
  return (
    <>
      <SettingCell
        label={t('memoryTitle')}
        status={null}
        description={usage ? t('memoryValue', { count: usage.count, limit: usage.limit }) : t('memoryHint')}
        action={
          <div className={styles.usageActions}>
            <Button
              variant="outlined"
              size="m"
              className={styles.cellButton}
              onClick={() => setEditing(true)}
            >
              {t('memoryEdit')}
            </Button>
            <Button variant="outlined" size="m" className={styles.cellButton} onClick={clear}>
              {t('memoryClear')}
            </Button>
          </div>
        }
      />
      <MemoryEditor
        open={editing}
        onClose={() => {
          setEditing(false)
          load()
        }}
      />
    </>
  )
}

const SyncNowRow = () => {
  const t = useTranslate()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <SettingCell
      label={t('syncNowTitle')}
      status={null}
      description={status || t('syncNowHint')}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setStatus('')
            try {
              const result = await syncNow()
              setStatus(
                t('syncNowDone', {
                  count: result.count,
                  title: result.newestTitle || '-',
                  time: result.newestAt
                    ? new Date(result.newestAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '-',
                })
              )
            } catch {
              setStatus(t('syncNowFailed'))
            } finally {
              setBusy(false)
            }
          }}
        >
          {t('syncNowAction')}
        </Button>
      }
    />
  )
}

const SyncLogRow = () => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
      <SettingCell
        label={t('syncLogTitle')}
        status={null}
        description={t('syncLogHint')}
        action={
          <Button
            variant="outlined"
            size="m"
            className={styles.cellButton}
            onClick={async () => {
              if (await copySyncLog()) {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              } else {
                showToast({ key: 'copyFailed' })
              }
            }}
          >
            {copied ? t('copiedKey') : t('copyKey')}
          </Button>
        }
      />
  )
}

const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setBusy(true)
    setStatus(null)
    try {
      const count = await importHistory(file)
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  return { file, busy, status, select: setFile, cancel: () => setFile(null), confirm }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <SettingCell
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
