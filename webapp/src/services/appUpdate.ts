import { create } from 'zustand'
import { nativeSend } from './native.js'

/**
 * 应用更新提示（ChatGPT 式）：定期检查服务端的 application-version，与当前
 * 加载的版本不同时，在会话列表底部显示一条"有更新"的行，点击后应用——
 * 桌面壳由壳侧重载（会避开正在生成的回答），纯浏览器整页刷新。
 * 检查频率：启动一次，之后每天一次；壳检测到新版本时也会推事件进来。
 */

declare const __APP_VERSION__: string

type UpdateState = {
  available: boolean
  show: () => void
  hide: () => void
}

export const useAppUpdate = create<UpdateState>((set) => ({
  available: false,
  show: () => set({ available: true }),
  hide: () => set({ available: false }),
}))

const servedVersion = async (): Promise<string | null> => {
  const response = await fetch(`/app/?cb=${Date.now()}`, { cache: 'no-store' })
  if (!response.ok) {
    return null
  }
  const html = await response.text()
  const match = /<meta content="([^"]+)" name="application-version">/.exec(html)
  return match?.[1] ?? null
}

/**
 * 与当前运行版本比较；不同时，空闲就自己刷新，正在回答才亮出更新行。
 *
 * 以前的实现只亮一行，等用户点。结果是一份新答案里的 ```hours 卡片被旧
 * 客户端画成了代码块——用户看到的是「没渲染」，其实是没更新。
 */
let autoReloaded = ""

const reloadWhenIdle = (version: string) => {
  const busy = (window as { busy?: boolean }).busy === true
  if (busy) {
    // 正在生成：不能刷新，等用户自己点那一行。
    useAppUpdate.getState().show()
    return
  }
  if (autoReloaded === version) return
  autoReloaded = version
  // 给当前这一帧一点时间落定，避免和首次渲染抢。
  setTimeout(() => window.location.reload(), 1500)
}

/** 与当前运行版本比较；不同则更新，必要时亮出更新行 */
export const checkForAppUpdate = async (): Promise<void> => {
  try {
    const version = await servedVersion()
    if (version && version !== __APP_VERSION__) {
      reloadWhenIdle(version)
      // 刷新前先把「有更新」标出来：正在回答的用户看得见可点的入口。
      if ((window as { busy?: boolean }).busy) useAppUpdate.getState().show()
    }
  } catch {
    // 离线时保持安静，下一次检查再试。
  }
}

let started = false

export const startAppUpdateCheck = (): void => {
  if (started) {
    return
  }
  started = true
  // 桌面壳检测到新版本时把事件推进页面。
  window.addEventListener('ds:update-available', () => {
    useAppUpdate.getState().show()
  })
  void checkForAppUpdate()
  // 一天一次，按用户的要求。
  setInterval(() => void checkForAppUpdate(), 24 * 60 * 60 * 1000)
}

/** 点击更新行：桌面壳重载（避开生成中），浏览器直接刷新整页 */
export const applyAppUpdate = (): void => {
  useAppUpdate.getState().hide()
  if ((window as { webkit?: object }).webkit) {
    nativeSend({ type: 'update' })
    return
  }
  window.location.reload()
}
