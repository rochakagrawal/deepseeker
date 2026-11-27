import { useSettings } from './settings.js'

/**
 * DeepSeeker 的 Web Push（旧版 PWA 的推送能力移植到 /app）：注册同一个 /sw.js，
 * 以 platform "web" 订阅，应用关闭时也能收到监视命中与新回答通知。用户明确
 * 开启才请求权限；注册与订阅都是尽力而为，失败安静返回。
 */

const FLAG = 'ds.push.enabled'
const SUBSCRIBE_PATH = '/v1/push/subscribe'

export const pushSupported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window

export const pushEnabled = () => {
  try {
    return localStorage.getItem(FLAG) === 'true'
  } catch {
    return false
  }
}

const urlBase64ToUint8Array = (base64: string): Uint8Array => {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/** 应用启动时静默注册 service worker（不请求权限） */
export const registerServiceWorker = async (): Promise<void> => {
  if (!pushSupported()) return
  try {
    await navigator.serviceWorker.register('/sw.js')
  } catch {
    // 无 SW 时推送不可用，聊天不受影响。
  }
}

/** 请求权限并订阅：成功后令牌随身份上报，监视命中可推到这台设备 */
export const enablePush = async (): Promise<'granted' | 'denied' | 'unsupported'> => {
  if (!pushSupported()) return 'unsupported'
  try {
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return 'denied'
    const registration = await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
    const apiKey = useSettings.getState().apiKey
    const config: unknown = await fetch('/v1/config', {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
    })
      .then((r) => r.json())
      .catch(() => null)
    const key = (config as { pushPublicKey?: string } | null)?.pushPublicKey
    if (!key) return 'unsupported'
    const existing = await registration.pushManager.getSubscription()
    const subscription =
      existing ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        // Safari 需要 BufferSource；两种类型都接受。
        applicationServerKey: urlBase64ToUint8Array(key) as BufferSource,
      }))
    const response = await fetch(SUBSCRIBE_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ subscription: subscription.toJSON(), platform: 'web' }),
    })
    if (!response.ok) return 'unsupported'
    try {
      localStorage.setItem(FLAG, 'true')
    } catch {
      // 存储不可用时本次会话仍然生效。
    }
    return 'granted'
  } catch {
    return 'unsupported'
  }
}

/** 关闭推送：退订并通知服务端清除 */
export const disablePush = async (): Promise<void> => {
  try {
    localStorage.setItem(FLAG, 'false')
  } catch {
    // 存储不可用时跳过记录。
  }
  if (!pushSupported()) return
  try {
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
    if (!subscription) return
    const apiKey = useSettings.getState().apiKey
    await fetch(SUBSCRIBE_PATH, {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => {})
    await subscription.unsubscribe().catch(() => {})
  } catch {
    // Nothing to undo.
  }
}
