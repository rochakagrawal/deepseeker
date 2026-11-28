import { create } from 'zustand'

/**
 * 面板（quick 模式）里的会话列表键盘模式：Esc 打开左侧栏，选中当前对话，
 * ↑/↓ 在会话之间移动，回车打开，再按 Esc 收起。
 *
 * 它只描述「哪一行被键盘选中」，不负责侧栏的展开与否（那是 siderCollapsed）；
 * 选择顺序与侧栏渲染顺序一致 = store 里 sessions 的顺序（分组只加标题，不重排）。
 */
export const useSiderKeys = create<{ active: boolean; index: number; closedAt: number }>(() => ({
  active: false,
  index: 0,
  // 刚收起的时间：长按/连按 Esc 的重复键不该让列表又闪出来。
  closedAt: 0,
}))

const clamp = (value: number, count: number) => Math.min(Math.max(value, 0), Math.max(count - 1, 0))

export const openSiderKeys = (index: number, count: number) =>
  useSiderKeys.setState({ active: true, index: clamp(index, count) })

export const closeSiderKeys = () => {
  if (useSiderKeys.getState().active) {
    useSiderKeys.setState({ active: false, closedAt: Date.now() })
  }
}

/** ↑/↓：一次一行，到两端就停住，不循环。 */
export const moveSiderKeys = (delta: number, count: number) =>
  useSiderKeys.setState((state) => ({ index: clamp(state.index + delta, count) }))

/**
 * The order the sidebar actually renders, pinned first then the date groups.
 *
 * The keyboard used to index the raw `sessions` array, which is not that order:
 * one pinned conversation in front was enough to make Enter open the row below
 * the highlight. The Sider publishes this list and the keyboard reads it, so
 * there is one order.
 */
export const useSiderOrder = create<{ ids: string[] }>(() => ({ ids: [] }))

export const setSiderOrder = (ids: string[]) => {
  const next = ids || []
  const current = useSiderOrder.getState().ids
  if (current.length === next.length && current.every((id, index) => id === next[index])) return
  useSiderOrder.setState({ ids: next })
}
