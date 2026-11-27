import { create } from 'zustand'
import { useSettings } from '../settings.js'

/**
 * 置顶会话（V1 的功能）：服务端 `/v1/pins` 存一组会话 id（settings 表，
 * 按 owner 分开），所以换设备也一致，和侧栏的分组、键盘导航都用同一份顺序。
 *
 * 交互按 V1：点了立刻改本地顺序（乐观），POST 失败再回滚并提示——置顶是
 * 便利功能，网络抖动不该让列表跳来跳去。
 */
type PinsState = {
  ids: Set<string>
  loaded: boolean
}

export const usePins = create<PinsState>(() => ({ ids: new Set(), loaded: false }))

const authorization = () => {
  const apiKey = useSettings.getState().apiKey
  return apiKey ? { authorization: `Bearer ${apiKey}` } : undefined
}

export const isPinned = (id: string) => usePins.getState().ids.has(id)

export const loadPins = async (): Promise<void> => {
  try {
    const response = await fetch('/v1/pins', { headers: authorization() })
    if (!response.ok) {
      return
    }
    const body: unknown = await response.json().catch(() => null)
    const list = (body as { ids?: unknown } | null)?.ids
    const ids = Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
    usePins.setState({ ids: new Set(ids), loaded: true })
  } catch {
    // 离线时保留当前这一份（首屏就是空集合，列表照常可用）。
  }
}

const savePins = async (ids: string[]): Promise<boolean> => {
  try {
    const response = await fetch('/v1/pins', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authorization() },
      body: JSON.stringify({ ids }),
    })
    return response.ok
  } catch {
    return false
  }
}

export const setPinned = async (id: string, pinned: boolean): Promise<boolean> => {
  const before = usePins.getState().ids
  if (before.has(id) === pinned) {
    return true
  }
  const next = new Set(before)
  if (pinned) {
    next.add(id)
  } else {
    next.delete(id)
  }
  usePins.setState({ ids: next })
  if (await savePins([...next])) {
    return true
  }
  usePins.setState({ ids: before })
  return false
}

export const togglePinned = async (id: string): Promise<boolean> =>
  setPinned(id, !usePins.getState().ids.has(id))

/** 删除会话时顺手取消置顶：留下一个悬空 id 会让置顶组指向不存在的对话。 */
export const forgetPin = (id: string) => {
  if (!usePins.getState().ids.has(id)) {
    return
  }
  const next = new Set(usePins.getState().ids)
  next.delete(id)
  usePins.setState({ ids: next })
  void savePins([...next])
}
