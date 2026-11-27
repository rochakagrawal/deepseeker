/**
 * 滚动诊断日志：记录每一次定位、滚动与流状态变化，带滚动几何数据。
 * 常驻开启（开销很小），环形缓冲 400 条，持久化到 localStorage，刷新后仍在。
 * 控制台里也可用 window.__dsScrollLog 查看。
 */

const KEY = 'ds.scrolllog'
const LIMIT = 400

export type ScrollEntry = {
  t: number
  event: string
  data?: Record<string, unknown>
}

let buffer: ScrollEntry[] = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(raw) ? (raw as ScrollEntry[]).slice(-LIMIT) : []
  } catch {
    return []
  }
})()

export const logScroll = (event: string, data?: Record<string, unknown>): void => {
  buffer.push({ t: Date.now(), event, data })
  if (buffer.length > LIMIT) {
    buffer = buffer.slice(-LIMIT)
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(buffer))
  } catch {
    // 存储满了也不影响滚动本身。
  }
  if (typeof console !== 'undefined') {
    console.debug('[ds-scroll]', event, data ?? '')
  }
}

/** 滚动容器的几何快照：定位问题靠这几组数 */
export const scrollMetrics = (el: HTMLElement | null, extra?: Record<string, unknown>) => {
  if (!el) {
    return { el: 'none', ...extra }
  }
  return {
    top: Math.round(el.scrollTop),
    height: Math.round(el.scrollHeight),
    view: Math.round(el.clientHeight),
    max: Math.round(el.scrollHeight - el.clientHeight),
    nearBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 40,
    ...extra,
  }
}

export const readScrollLog = (): ScrollEntry[] => buffer.slice()

export const clearScrollLog = (): void => {
  buffer = []
  try {
    localStorage.removeItem(KEY)
  } catch {
    // 无所谓。
  }
}

export const scrollLogAsText = (): string =>
  buffer
    .map((entry) => `${new Date(entry.t).toISOString()} ${entry.event} ${entry.data ? JSON.stringify(entry.data) : ''}`)
    .join('\n')

/**
 * 复制日志：桌面壳的 WKWebView 会拦截 navigator.clipboard 写入（空剪贴板），
 * 所以壳在场时走原生剪贴板桥；浏览器里用 Clipboard API。成功后才清空。
 */
export const copyScrollLog = async (): Promise<boolean> => {
  const text = scrollLogAsText()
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
        .map((line) =>
          line
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;'),
        )
        .join('<br>')
      bridge.postMessage({ type: 'copy', html: `<pre>${html}</pre>`, text })
      clearScrollLog()
      return true
    } catch {
      // 落到网页剪贴板再试一次。
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    clearScrollLog()
    return true
  } catch {
    return false
  }
}

if (typeof window !== 'undefined') {
  ;(window as { __dsScrollLog?: () => string }).__dsScrollLog = scrollLogAsText
}
