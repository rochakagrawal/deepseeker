import { create } from 'zustand'
import { useSettings } from '../settings.js'

/**
 * 高亮（V1 的移植）：划选回答里的文字 → 黄/绿/蓝三色荧光标记。
 * 每条高亮保存 文本 + 前后文 + 起始偏移，重新渲染后按这些线索重新定位，
 * 不依赖会随布局漂移的 DOM 偏移；服务端按会话存一份（settings 表），
 * 换设备也能看到。开关按会话记忆，默认关闭（与 V1 相同）。
 */

export type HighlightColor = 'yellow' | 'green' | 'blue'

export type Highlight = {
  id: string
  text: string
  color: HighlightColor
  before: string
  after: string
  start: number
  createdAt: number
  /** 用户补充的笔记：其他 agent 的评论等；提问时自动进入上下文 */
  note?: string
}

type HighlightState = {
  /** 每个会话：messageId → 高亮列表 */
  bySession: Record<string, Record<string, Highlight[]>>
  load: (sessionId: string) => Promise<void>
  setMessage: (sessionId: string, messageId: string, list: Highlight[]) => void
  clear: (sessionId: string) => void
}

const createId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export const useHighlights = create<HighlightState>((set, get) => ({
  bySession: {},

  load: async (sessionId) => {
    const apiKey = useSettings.getState().apiKey
    if (!apiKey || get().bySession[sessionId]) {
      return
    }
    try {
      const response = await fetch(`/v1/highlights?conversation=${encodeURIComponent(sessionId)}`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      if (!response.ok) {
        return
      }
      const body: unknown = await response.json().catch(() => null)
      const highlights = (body as { highlights?: Record<string, Highlight[]> } | null)?.highlights
      if (highlights && typeof highlights === 'object') {
        set((state) => ({ bySession: { ...state.bySession, [sessionId]: highlights } }))
      } else {
        set((state) => ({ bySession: { ...state.bySession, [sessionId]: {} } }))
      }
    } catch {
      // 离线时保持空表；下次打开再取。
    }
  },

  setMessage: (sessionId, messageId, list) => {
    const session = { ...(get().bySession[sessionId] ?? {}) }
    if (list.length > 0) {
      session[messageId] = list
    } else {
      delete session[messageId]
    }
    set((state) => ({ bySession: { ...state.bySession, [sessionId]: session } }))
    const apiKey = useSettings.getState().apiKey
    if (!apiKey) {
      return
    }
    void fetch('/v1/highlights', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ conversation: sessionId, messageId, highlights: list }),
    }).catch(() => {
      // 服务端失败不影响本地显示；下次保存会再同步。
    })
  },

  clear: (sessionId) => {
    set((state) => ({ bySession: { ...state.bySession, [sessionId]: {} } }))
  },
}))

/** 每个会话的开关：与 V1 同一个键名 ds.hl.<id> */
export const highlightsEnabled = (sessionId: string): boolean => {
  try {
    return localStorage.getItem(`ds.hl.${sessionId || 'draft'}`) === '1'
  } catch {
    return false
  }
}

export const setHighlightsEnabled = (sessionId: string, on: boolean): void => {
  try {
    localStorage.setItem(`ds.hl.${sessionId || 'draft'}`, on ? '1' : '0')
  } catch {
    // 存储不可用时仅本次会话有效。
  }
}

/** 新会话拿到 id 后把草稿里的开关带过去（V1 的行为） */
export const migrateDraftHighlights = (sessionId: string): void => {
  try {
    if (localStorage.getItem('ds.hl.draft') === '1') {
      localStorage.setItem(`ds.hl.${sessionId}`, '1')
      localStorage.removeItem('ds.hl.draft')
    }
  } catch {
    // 无所谓。
  }
}

export const newHighlightId = createId
