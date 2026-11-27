import { create } from 'zustand'
import { getDraft, setDraftText } from './drafts.js'
import { sendMessage, stopReply, useChatStore } from './store.js'

/**
 * DeepSeeker 的追问队列（旧版 ds.queue.v1 的移植）：回答进行中输入的文字先排队，
 * 回答结束后自动发出；每条可以点「⚡ 现在回答」——中断当前回答、立刻发出这条。
 * 只排队文字（旧版同样如此），附件仍要求等当前回答结束后再发。
 */

const KEY = 'ds.queue.v1'
/** 中断当前回答后留给流收尾的时间；期间自动补发保持沉默，避免抢在「现在回答」前发下一条 */
const ABORT_GRACE_MS = 3000
/** 回答结束到自动发出下一条的间隔：给落库和重绘留一口气 */
const DRAIN_DELAY_MS = 400

export type QueuedItem = {
  id: string
  text: string
  at: number
}

type QueueState = {
  items: Record<string, QueuedItem[]>
  enqueue: (sessionId: string, text: string) => void
  remove: (sessionId: string, id: string) => void
  /** ⚡ 现在回答：中断当前流并立刻发出这一条 */
  sendNow: (sessionId: string, id: string) => void
}

const load = (): Record<string, QueuedItem[]> => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

const save = (items: Record<string, QueuedItem[]>) => {
  try {
    const empty = Object.values(items).every((list) => list.length === 0)
    if (empty) {
      localStorage.removeItem(KEY)
    } else {
      localStorage.setItem(KEY, JSON.stringify(items))
    }
  } catch {
    // 存储不可用（隐私模式）时队列只保留在内存里。
  }
}

const createId = () => `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** sendNow 之后短期内抑制自动补发，防止抢发队首 */
const suppressUntil = new Map<string, number>()
const pendingDrain = new Map<string, ReturnType<typeof setTimeout>>()

export const useDsQueue = create<QueueState>((set, get) => ({
  items: load(),

  enqueue: (sessionId, text) => {
    const value = text.trim()
    if (!value) return
    set((state) => {
      const items = {
        ...state.items,
        [sessionId]: [...(state.items[sessionId] ?? []), { id: createId(), text: value, at: Date.now() }],
      }
      save(items)
      return { items }
    })
  },

  remove: (sessionId, id) => {
    set((state) => {
      const items = {
        ...state.items,
        [sessionId]: (state.items[sessionId] ?? []).filter((item) => item.id !== id),
      }
      save(items)
      return { items }
    })
  },

  sendNow: (sessionId, id) => {
    const item = (get().items[sessionId] ?? []).find((entry) => entry.id === id)
    if (!item) return
    get().remove(sessionId, id)
    suppressUntil.set(sessionId, Date.now() + ABORT_GRACE_MS)
    const existing = pendingDrain.get(sessionId)
    if (existing) {
      clearTimeout(existing)
      pendingDrain.delete(sessionId)
    }
    // 中断当前回答，等流收尾（状态落库）后再发出。
    stopReply(sessionId)
    setTimeout(() => {
      if (useChatStore.getState().importingHistory) return
      if (Object.hasOwn(useChatStore.getState().streaming, sessionId)) return
      setDraftText(sessionId, item.text)
      if (!sendMessage(sessionId)) {
        // 发不出去（会话正在删除等）就还回队首，不丢字。
        set((state) => {
          const items = {
            ...state.items,
            [sessionId]: [item, ...(state.items[sessionId] ?? [])],
          }
          save(items)
          return { items }
        })
      }
    }, 250)
  },
}))

/** 回答结束后自动发出下一条：订阅会话流状态的 true→false 转变 */
const drain = (sessionId: string) => {
  const queue = useDsQueue.getState()
  const list = queue.items[sessionId] ?? []
  if (list.length === 0) return
  if (Date.now() < (suppressUntil.get(sessionId) ?? 0)) return
  if (Object.hasOwn(useChatStore.getState().streaming, sessionId)) return
  if (useChatStore.getState().importingHistory) return
  // 用户已经开始输入新内容（文字或附件）时不自动补发，避免覆盖正在输入的草稿。
  const draft = getDraft(sessionId)
  if (draft.text.trim() || draft.attachments.length > 0) return
  const item = list[0]
  queue.remove(sessionId, item.id)
  setDraftText(sessionId, item.text)
  if (!sendMessage(sessionId)) {
    // 发不出去就还回队首，等下一次回答结束再试。
    setDraftText(sessionId, '')
    useDsQueue.setState((state) => {
      const items = {
        ...state.items,
        [sessionId]: [item, ...(state.items[sessionId] ?? [])],
      }
      save(items)
      return { items }
    })
  }
}

useChatStore.subscribe((state, previous) => {
  for (const sessionId of Object.keys(useDsQueue.getState().items)) {
    const was = Object.hasOwn(previous.streaming, sessionId)
    const is = Object.hasOwn(state.streaming, sessionId)
    if (was && !is) {
      const existing = pendingDrain.get(sessionId)
      if (existing) clearTimeout(existing)
      pendingDrain.set(
        sessionId,
        setTimeout(() => {
          pendingDrain.delete(sessionId)
          drain(sessionId)
        }, DRAIN_DELAY_MS)
      )
    }
  }
})
