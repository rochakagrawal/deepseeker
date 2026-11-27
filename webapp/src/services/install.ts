/**
 * 安装成应用（PWA）。
 *
 * Edge / Chrome 只在满足条件时派发 beforeinstallprompt，而且事件只发一次：
 * 捕获晚了就再也不会出现。所以监听放在入口，设置页只消费结果。
 */

type InstallEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallEvent | null = null
const listeners = new Set<() => void>()

const notify = () => {
  for (const listener of listeners) listener()
}

/** 入口调用一次；重复调用没有副作用。 */
export const captureInstallPrompt = () => {
  if (typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (event) => {
    // 默认行为是浏览器自己弹一个小条；拦下来，由设置页明确地问。
    event.preventDefault()
    deferred = event as InstallEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    notify()
  })
}

export const installAvailable = () => deferred !== null

export const subscribeInstall = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 已经在独立窗口里运行（或 iOS 主屏应用）。 */
export const isInstalled = () => {
  if (typeof window === 'undefined') return false
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

/** 打开浏览器自己的安装确认框。返回值用于给用户一句实话。 */
export const promptInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
  const event = deferred
  if (!event) return 'unavailable'
  deferred = null
  notify()
  await event.prompt()
  const choice = await event.userChoice
  return choice.outcome
}
