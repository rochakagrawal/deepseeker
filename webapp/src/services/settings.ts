import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

/** 插件组开关：与引擎的 selectedGroups 组一一对应 */
export type ToolGroups = {
  gmail: boolean
  calendar: boolean
  web: boolean
  code: boolean
  image: boolean
}

const DEFAULT_TOOL_GROUPS: ToolGroups = { gmail: true, calendar: true, web: true, code: true, image: true }

const readToolGroups = (): ToolGroups => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.toolGroups) || '{}') as Partial<ToolGroups> | null
    return { ...DEFAULT_TOOL_GROUPS, ...(raw && typeof raw === 'object' ? raw : {}) }
  } catch {
    return { ...DEFAULT_TOOL_GROUPS }
  }
}

/** 正文字号：与旧版同一组档位、同一个偏好键 */
const READ_SCALES: Record<string, number> = { small: 0.9, default: 1, large: 1.12, extra: 1.25 }

const readScaleValue = (): number => {
  try {
    return READ_SCALES[localStorage.getItem(KEYS.readScale) || 'default'] ?? 1
  } catch {
    return 1
  }
}

export const applyReadScale = (scale: number) => {
  document.documentElement.style.setProperty('--read-scale', String(scale))
}

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/**
 * 推理档位。Auto 是策略而不是档位：没有工具证据就不思考，拿到证据后 low；
 * High / Max 是 Deep Think，固定档位并换取更大的检索/阅读预算。
 */
export type ReasoningMode = 'auto' | 'low' | 'high' | 'max'
export const REASONING_MODES: ReasoningMode[] = ['auto', 'low', 'high', 'max']

/**
 * Which model writes the answer. Tool rounds stay on the provider default, so
 * a slower writer does not also slow every lookup. Prices are per 1M tokens.
 */
export const WRITER_MODELS: Array<{ id: string; label: string; note: string }> = [
  { id: '', label: 'Default', note: 'DeepSeek V4.1 Flash · $0.15 / $0.60' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: '$0.10 / $0.50 · vision' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: '$0.10 / $0.50 · vision' },
  { id: 'glm-5.3-flash', label: 'GLM 5.3 Flash', note: '$0.15 / $0.50 · vision' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', note: '$0.66 / $1.98 · text only' },
  { id: 'muse-ember-1.1-free', label: 'Muse Ember 1.1 Free', note: 'Free on Go · vision' },
  { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', note: 'Groq free · long-form, rate-limited' },
]
export const isDeepThink = (mode: ReasoningMode) => mode === 'high' || mode === 'max'

/** 芯片与设置共用同一组文案键（字面量，便于类型检查） */
export const REASONING_LABEL_KEYS = {
  auto: 'reasoningModeAuto',
  low: 'reasoningModeLow',
  high: 'reasoningModeHigh',
  max: 'reasoningModeMax',
} as const

/** 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  /** 推理档位（Deep Think 芯片）：auto 只在有工具证据时思考，其余固定档 */
  reasoningMode: ReasoningMode
  writerModel: string
  researchModel: string
  /** Deep Think 开关：Auto 档下打开即为 high，并换取更大的检索预算 */
  deepThink: boolean
  search: boolean
  fast: boolean
  reference: boolean
  /** DeepSeeker：回答提供方；空值等同默认 opencode-go */
  provider: 'opencode-go' | 'deepseek'
  /** DeepSeeker：插件组开关（Gmail / 日历 / 联网 / 代码 / 图像），默认全开 */
  toolGroups: ToolGroups
  /** DeepSeeker：正文字号（旧版同一偏好键 ds.readScale） */
  readScale: number
  siderCollapsed: boolean
  /** 侧栏固定：面板抽屉选中会话后也不自动收起 */
  siderPinned: boolean
  /** 侧栏宽度（像素），拖动右边缘调整；移动端抽屉不使用这个值 */
  siderWidth: number
}

/** 拖动能到的最窄与最宽：再窄会话标题读不出来，再宽聊天区就太挤了。 */
export const SIDER_MIN_WIDTH = 220
export const SIDER_MAX_WIDTH = 420
export const SIDER_DEFAULT_WIDTH = 261

const clampSiderWidth = (value: number) =>
  Math.min(SIDER_MAX_WIDTH, Math.max(SIDER_MIN_WIDTH, Math.round(Number(value) || SIDER_DEFAULT_WIDTH)))

const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  reasoningMode: 'chat-demo:reasoning',
  writerModel: 'chat-demo:writerModel',
  researchModel: 'chat-demo:researchModel',
  deepThink: 'chat-demo:deep-think',
  search: 'chat-demo:search',
  fast: 'chat-demo:fast',
  reference: 'chat-demo:reference',
  provider: 'chat-demo:provider',
  toolGroups: 'chat-demo:tool-groups',
  readScale: 'ds.readScale',
  siderCollapsed: 'chat-demo:sider-collapsed',
  siderPinned: 'chat-demo:sider-pinned',
  siderWidth: 'chat-demo:sider-width',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

/** 未保存过时默认英文（DeepSeeker 面向英文用户） */
const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return 'en-US'
}

/**
 * DeepSeeker 同源登录：旧 PWA 的 30 天会话令牌（localStorage 的 ds.session）
 * 直接作为 API Key 使用，用户无需在 /app 里再输入任何密钥。
 */
const seedApiKey = (): string | null => {
  const existing = read(KEYS.apiKey)
  if (existing) {
    return existing
  }
  const session = read('ds.session')
  if (session) {
    write(KEYS.apiKey, session)
    return session
  }
  return null
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

/** 档位（只在 Deep Think 打开时生效）；定义必须在 useSettings 之前，
 *  否则初始化器会撞上暂时性死区（0.2.89 白屏的原因）。 */
const initialReasoningMode = (): ReasoningMode => {
  const stored = read(KEYS.reasoningMode)
  if (stored === 'auto' || stored === 'low' || stored === 'high' || stored === 'max') return stored
  return 'auto'
}

/**
 * Deep Think 默认关闭：旧的布尔键曾经让没点过的人也是「开着」，现在一次性清掉，
 * 之后按用户点的来。只跑一次，用版本号记住。
 */
const UI_VERSION_KEY = 'chat-demo:ui-version'
const UI_VERSION = '2'
const initialDeepThink = (): boolean => {
  if (read(UI_VERSION_KEY) === UI_VERSION) {
    return read(KEYS.deepThink) === 'true'
  }
  write(UI_VERSION_KEY, UI_VERSION)
  write(KEYS.deepThink, 'false')
  write(KEYS.thinking, 'false')
  return false
}

export const useSettings = create<Settings>(() => ({
  apiKey: seedApiKey(),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  // 旧版本只存了布尔值：开着的 Deep Think 迁移成 low + 开关打开。
  reasoningMode: initialReasoningMode(),
  writerModel: read(KEYS.writerModel) ?? '',
  researchModel: read(KEYS.researchModel) ?? '',
  deepThink: initialDeepThink(),
  search: read(KEYS.search) === 'true',
  fast: read(KEYS.fast) === 'true',
  reference: read(KEYS.reference) === 'true',
  provider: read(KEYS.provider) === 'deepseek' ? 'deepseek' as const : 'opencode-go' as const,
  toolGroups: readToolGroups(),
  readScale: readScaleValue(),
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  siderPinned: read(KEYS.siderPinned) === 'true',
  siderWidth: clampSiderWidth(Number(read(KEYS.siderWidth))),
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setReasoningMode = (reasoningMode: ReasoningMode) => {
  write(KEYS.reasoningMode, reasoningMode)
  const thinking = useSettings.getState().deepThink
  useSettings.setState({ reasoningMode, thinking })
}

/**
 * The Deep Think switch. Turning it on is a promise to think properly, so the
 * globe comes on with it — a deliberate search is what gives the thinking
 * something to work on. Turning the globe off afterwards is still respected.
 */
export const setDeepThink = (deepThink: boolean) => {
  write(KEYS.deepThink, String(deepThink))
  write(KEYS.thinking, String(deepThink))
  useSettings.setState({ deepThink, thinking: deepThink })
  if (deepThink && !useSettings.getState().search) {
    setSearch(true)
  }
}

export const setThinking = (thinking: boolean) => {
  // Kept for older callers.
  setDeepThink(thinking)
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setFast = (fast: boolean) => {
  write(KEYS.fast, String(fast))
  useSettings.setState({ fast })
}

export const setReference = (reference: boolean) => {
  write(KEYS.reference, String(reference))
  useSettings.setState({ reference })
}

export const setProvider = (provider: 'opencode-go' | 'deepseek') => {
  write(KEYS.provider, provider)
  useSettings.setState({ provider })
}

/**
 * A new conversation starts from a clean slate.
 *
 * The toggles are global preferences, which meant a chat started after a
 * Deep-Think turn inherited Deep Think, the globe and Fast. A new chat is the
 * user asking for a fresh start, so those three switches go back to off, the
 * level back to Auto, and the panel back to unfloated.
 *
 * The provider is deliberately NOT reset: it is a deliberate choice made in
 * Settings ("use DeepSeek directly"), not a per-chat toggle, and silently
 * switching it back would answer from a different model than the user chose.
 */
export const resetChatControls = () => {
  write(KEYS.search, 'false')
  write(KEYS.deepThink, 'false')
  write(KEYS.thinking, 'false')
  write(KEYS.fast, 'false')
  write(KEYS.reasoningMode, 'auto')
  useSettings.setState({
    search: false,
    deepThink: false,
    thinking: false,
    fast: false,
    reasoningMode: 'auto',
  })
  // The Mac panel's float state is shell state, not a web preference, and a
  // new conversation must not change the window it opens in. Resetting it here
  // is what made Cmd N drop out of the floating panel into the full window.
}

export const setToolGroup = (key: keyof ToolGroups, value: boolean) => {
  const toolGroups = { ...useSettings.getState().toolGroups, [key]: value }
  write(KEYS.toolGroups, JSON.stringify(toolGroups))
  useSettings.setState({ toolGroups })
}

export type ReadScaleKey = 'small' | 'default' | 'large' | 'extra'

export const setReadScale = (key: ReadScaleKey) => {
  write(KEYS.readScale, key)
  const scale = READ_SCALES[key] ?? 1
  useSettings.setState({ readScale: scale })
  applyReadScale(scale)
}

export const setSiderPinned = (siderPinned: boolean) => {
  write(KEYS.siderPinned, String(siderPinned))
  useSettings.setState({ siderPinned })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setSiderWidth = (width: number) => {
  const siderWidth = clampSiderWidth(width)
  write(KEYS.siderWidth, String(siderWidth))
  useSettings.setState({ siderWidth })
}

export const setWriterModel = (value: string) => {
  write(KEYS.writerModel, value)
  useSettings.setState({ writerModel: value })
}

export const setResearchModel = (value: string) => {
  write(KEYS.researchModel, value)
  useSettings.setState({ researchModel: value })
}
