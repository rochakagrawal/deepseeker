/**
 * 同步诊断日志：记录每一轮 D1 增量拉取是否发生、拉到了几条、为什么跳过。
 * 跨设备「另一端的提问没出现」只能靠这几行判断是没拉、拉到了没合并、还是
 * 合并被拒绝。常驻开启（每分钟最多一条），环形缓冲 300 条，持久化。
 * 控制台里也可用 window.__dsSyncLog 查看。
 */

const KEY = 'ds.synclog'
const LIMIT = 300

export type SyncEntry = {
  t: number
  event: string
  data?: Record<string, unknown>
}

let buffer: SyncEntry[] = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(raw) ? (raw as SyncEntry[]).slice(-LIMIT) : []
  } catch {
    return []
  }
})()

export const logSync = (event: string, data?: Record<string, unknown>): void => {
  buffer.push({ t: Date.now(), event, data })
  if (buffer.length > LIMIT) {
    buffer = buffer.slice(-LIMIT)
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(buffer))
  } catch {
    // 存储满了不影响同步本身。
  }
  if (typeof console !== 'undefined') {
    console.debug('[ds-sync]', event, data ?? '')
  }
}

export const syncLogAsText = (): string =>
  buffer
    .map((entry) => `${new Date(entry.t).toISOString()} ${entry.event} ${entry.data ? JSON.stringify(entry.data) : ''}`)
    .join('\n')

export const clearSyncLog = (): void => {
  buffer = []
  try {
    localStorage.removeItem(KEY)
  } catch {
    // 无所谓。
  }
}

/** 和滚动日志同一套复制路径：壳里走原生剪贴板桥，浏览器用 Clipboard API。 */
export const copySyncLog = async (): Promise<boolean> => {
  const text = syncLogAsText()
  if (!text) {
    return false
  }
  const bridge = (
    window as { webkit?: { messageHandlers?: { deepseeker?: { postMessage: (message: unknown) => void } } } }
  ).webkit?.messageHandlers?.deepseeker
  if (bridge) {
    try {
      const html = text
        .split('\n')
        .map((line) => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
        .join('<br>')
      bridge.postMessage({ type: 'copy', html: `<pre>${html}</pre>`, text })
      clearSyncLog()
      return true
    } catch {
      // 落到网页剪贴板再试一次。
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    clearSyncLog()
    return true
  } catch {
    return false
  }
}

if (typeof window !== 'undefined') {
  ;(window as { __dsSyncLog?: () => string }).__dsSyncLog = syncLogAsText
}
