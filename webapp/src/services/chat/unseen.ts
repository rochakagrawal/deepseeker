import { create } from 'zustand'

/**
 * 会话「有更新」蓝点（V1 的移植）：同步循环把另一台设备的新内容合并进来、
 * 而你还没打开那条会话时，侧栏标题前亮一个小蓝点；打开即清除。
 */

const KEY = 'ds.unseen'

const load = (): string[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

const save = (ids: string[]) => {
  try {
    if (ids.length === 0) {
      localStorage.removeItem(KEY)
    } else {
      localStorage.setItem(KEY, JSON.stringify(ids.slice(-200)))
    }
  } catch {
    // 存储不可用时只在内存里生效。
  }
}

type UnseenState = {
  ids: Set<string>
  mark: (id: string) => void
  clear: (id: string) => void
}

export const useUnseen = create<UnseenState>((set, get) => ({
  ids: new Set(load()),
  mark: (id) => {
    if (get().ids.has(id)) {
      return
    }
    const ids = new Set(get().ids)
    ids.add(id)
    save([...ids])
    set({ ids })
  },
  clear: (id) => {
    if (!get().ids.has(id)) {
      return
    }
    const ids = new Set(get().ids)
    ids.delete(id)
    save([...ids])
    set({ ids })
  },
}))
