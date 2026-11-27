import { create } from 'zustand'

/**
 * 文档预览浮层：点击回答里指向 /media 文件的链接时打开（旧版 fileSheet 的
 * 移植）。PDF 用内嵌 iframe，Office 文档走微软的在线查看器，文本直接读取。
 */

const PREVIEWABLE = /\.(pdf|docx?|pptx?|xlsx?|txt|md|csv|json|log|html?)$/i

export type FilePreviewTarget = { url: string; name: string }

type PreviewState = {
  target: FilePreviewTarget | null
  open: (url: string, name?: string) => void
  close: () => void
}

const fileNameFromUrl = (url: string): string => {
  const raw = decodeURIComponent(url.split('?')[0].split('/').pop() || 'file')
  return raw.slice(0, 80)
}

export const useFilePreview = create<PreviewState>((set) => ({
  target: null,
  open: (url, name) => set({ target: { url, name: name?.trim() || fileNameFromUrl(url) } }),
  close: () => set({ target: null }),
}))

/** 该链接是否值得打开预览浮层（图片在回答里本来就内联渲染，不拦截） */
export const isPreviewableDocument = (url: string): boolean => {
  try {
    const path = new URL(url, window.location.origin).pathname
    return PREVIEWABLE.test(path)
  } catch {
    return false
  }
}
