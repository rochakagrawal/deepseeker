import { create } from 'zustand'

/** ⌘K 会话查找浮层（旧版 find 的移植）：输入即过滤，回车打开选中会话 */
type FinderState = {
  open: boolean
  query: string
  /** 上一次关闭的时间：刚关闭时不立刻重开，连按/长按 Esc 不再闪烁 */
  closedAt: number
  show: () => void
  hide: () => void
  setQuery: (query: string) => void
}

export const useConversationFinder = create<FinderState>((set) => ({
  open: false,
  query: '',
  closedAt: 0,
  show: () => set({ open: true, query: '' }),
  hide: () => set({ open: false, closedAt: Date.now() }),
  setQuery: (query) => set({ query }),
}))
