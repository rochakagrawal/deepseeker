import { create } from 'zustand'

/**
 * DeepSeeker 桌面壳（deepseeker-desktop，Swift 面板）的桥：页面通过
 * window.webkit.messageHandlers.deepseeker 与原生壳通信。在普通浏览器里
 * 这些函数全部是安静的无操作，同一份页面代码两端通用。
 *
 * 壳侧协议（Sources/main.swift 的 ScriptBridge）：
 * - {type:'done', title, preview}  回答完成 → 系统通知
 * - {type:'watch', title, body, at} 监视命中 → 系统通知
 * - {type:'busy', value}           生成中保持面板活跃、防止休眠
 * - {type:'drag'}                  从页头拖动窗口（WKWebView 吞掉鼠标事件）
 * - {type:'float', value}          悬浮状态变化（页头固定针读取 __dsFloat）
 * - 字符串消息                     视图切换（list/chat），控制手势
 */

export const isQuickMode = () =>
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('quick')

type NativeBridge = { postMessage: (message: unknown) => void }

type NativeWindow = Window & {
  webkit?: { messageHandlers?: { deepseeker?: NativeBridge } }
  __dsFloat?: boolean
}

const native = (): NativeBridge | null =>
  (window as Partial<NativeWindow> as NativeWindow | undefined)?.webkit?.messageHandlers?.deepseeker ?? null

/** 桌面壳是否在场（面板内运行） */
export const hasNative = () => native() !== null

/** 壳启动时注入 window.__dsFloat，页头据此显示悬浮针的实际状态 */
export const nativeFloatState = (): boolean =>
  (window as Partial<NativeWindow> as NativeWindow | undefined)?.__dsFloat === true

export const nativeSend = (message: Record<string, unknown> | string) => {
  try {
    native()?.postMessage(message)
  } catch {
    // 壳不存在或拒绝时安静跳过；浏览器里永远走不到。
  }
}

export const notifyAnswerReady = (title: string, preview: string) =>
  nativeSend({ type: 'done', title, preview })

export const notifyWatchFired = (title: string, body: string, at: number) =>
  nativeSend({ type: 'watch', title, body, at })

export const setNativeBusy = (value: boolean) => nativeSend({ type: 'busy', value })

export const requestNativeDrag = () => nativeSend({ type: 'drag' })

/** 关闭面板窗口（X 按钮）：与 ⌥⌘K 收起等价 */
export const requestPanelClose = () => nativeSend({ type: 'hide' })

export const setNativeFloat = (value: boolean) => nativeSend({ type: 'float', value })

/** 面板内 Ctrl+P：切换悬浮置顶（壳的 panel level 与集合行为），返回新状态 */
export const toggleNativeFloat = (): boolean => {
  // 以页面自己的状态为准：壳注入的 __dsFloat 只在加载时写一次，用它做
  // 基准会在漏事件时反向切换（按一下反而关掉）。
  const next = !useNativeFloat.getState().on
  setNativeFloat(next)
  // 本地先置位；壳会回发 ds:float 事件确认。
  useNativeFloat.setState({ on: next })
  return next
}

/** 面板悬浮置顶的实时状态：壳在每次变化时回发 ds:float */
export const useNativeFloat = create<{ on: boolean }>(() => ({ on: nativeFloatState() }))

// `window` exists in a test harness too, without a DOM's methods.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('ds:float', () => {
    useNativeFloat.setState({ on: nativeFloatState() })
  })
}

/**
 * 浏览器里的悬浮小窗（Document Picture-in-Picture，旧版 Ctrl+P 的移植）：
 * Chromium 支持；在面板内不需要（面板本身就是悬浮窗）。PiP 窗口加载
 * /app 的 quick 模式。
 */

type PipWindow = Window & { documentPictureInPicture?: { requestWindow: (options?: { width?: number; height?: number }) => Promise<Window> } }

export const pipSupported = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as Partial<PipWindow> as PipWindow | undefined)?.documentPictureInPicture?.requestWindow === 'function'

let pipWindow: Window | null = null
const pipListeners = new Set<(open: boolean) => void>()

export const onPipChange = (listener: (open: boolean) => void): (() => void) => {
  pipListeners.add(listener)
  return () => pipListeners.delete(listener)
}

const setPipOpen = (value: boolean) => {
  for (const listener of pipListeners) listener(value)
}

export const pipOpen = (): boolean => pipWindow !== null

export const togglePipWindow = async (sessionId: string | null): Promise<boolean> => {
  if (!pipSupported()) return false
  if (pipWindow) {
    pipWindow.close()
    pipWindow = null
    setPipOpen(false)
    return true
  }
  try {
    const pip = await (
      window as Partial<PipWindow> as PipWindow
    ).documentPictureInPicture!.requestWindow!({ width: 430, height: 640 })
    pipWindow = pip
    const frame = pip.document.createElement('iframe')
    const params = new URLSearchParams({ quick: '1', pip: '1' })
    if (sessionId) params.set('chat', sessionId)
    frame.src = `/app/?${params.toString()}`
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0'
    pip.document.title = 'DeepSeeker'
    pip.document.body.style.cssText = 'margin:0;overflow:hidden'
    pip.document.body.appendChild(frame)
    pip.addEventListener('pagehide', () => {
      pipWindow = null
      setPipOpen(false)
    })
    setPipOpen(true)
    return true
  } catch {
    return false
  }
}
