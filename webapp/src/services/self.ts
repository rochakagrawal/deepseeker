import { create } from 'zustand'
import { useSettings } from './settings.js'

/**
 * DeepSeeker 当前登录身份：哪个 PIN 档案（或管理员 SYNC_TOKEN）。设置面板的
 * 「同步密钥」一栏显示它；加载失败保持 null，不影响其它功能。
 */

export type Self = {
  id: string
  label: string
  admin: boolean
}

type SelfState = {
  self: Self | null
  load: () => Promise<void>
}

export const useSelf = create<SelfState>(() => ({
  self: null,
  load: async () => {
    const apiKey = useSettings.getState().apiKey
    if (!apiKey) {
      return
    }
    try {
      const response = await fetch('/v1/profile/self', {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      if (!response.ok) {
        return
      }
      const body: unknown = await response.json().catch(() => null)
      if (
        body &&
        typeof body === 'object' &&
        typeof (body as { label?: unknown }).label === 'string' &&
        typeof (body as { admin?: unknown }).admin === 'boolean'
      ) {
        useSelf.setState({
          self: body as Self,
        })
      }
    } catch {
      // 离线或网络失败时保持上次结果。
    }
  },
}))
