import { create } from 'zustand'

/** 移动端侧边栏抽屉：顶栏菜单按钮打开，点遮罩、切换会话或开启新对话后关闭 */
export const useMobileSider = create<{ open: boolean; index: number; closedAt: number }>(() => ({
  open: false,
  index: 0,
  // 刚收起的时间：Esc 连按的重复键不该让抽屉闪个不停。
  closedAt: 0,
}))

/** index 是打开时被选中的会话（Esc 打开时就是当前对话） */
export const openMobileSider = (index = 0) => useMobileSider.setState({ open: true, index })

export const closeMobileSider = () =>
  useMobileSider.setState((state) => (state.open ? { open: false, closedAt: Date.now() } : state))

/** 抽屉里的键盘选择：↑/↓ 移动，Enter 打开（V1 的列表导航） */
export const moveMobileSiderSelection = (delta: number, count: number) => {
  if (count <= 0) {
    return
  }
  useMobileSider.setState((state) => ({
    index: Math.min(Math.max(state.index + delta, 0), count - 1),
  }))
}

export const setMobileSiderSelection = (index: number) => {
  useMobileSider.setState({ index })
}
