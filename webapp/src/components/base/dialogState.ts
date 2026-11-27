import { create } from 'zustand'

/**
 * 应用内输入/确认对话框：WKWebView（macOS 面板）不实现 JavaScript 的
 * prompt/confirm，window.prompt 会静默返回 null——设置里的"设置 PIN、
 * 添加档案、重置 PIN、移除"因此在面板里全是死的。统一改用这里的 Promise
 * 对话框，浏览器与面板行为一致。
 */

type DialogRequest = {
  kind: 'text' | 'confirm'
  title: string
  message?: string
  placeholder?: string
  defaultValue?: string
  /** 只允许数字（PIN 输入框用） */
  numeric?: boolean
  /** 多行文本（笔记） */
  multiline?: boolean
  confirmLabel: string
  cancelLabel: string
  resolve: (value: string | null | boolean) => void
}

type DialogState = {
  request: DialogRequest | null
  open: (request: DialogRequest) => void
  close: (value: string | null | boolean) => void
}

export const useDialog = create<DialogState>((set, get) => ({
  request: null,
  open: (request) => set({ request }),
  close: (value) => {
    const request = get().request
    set({ request: null })
    request?.resolve(value)
  },
}))

/** 文本输入；取消返回 null */
export const askText = (options: {
  title: string
  message?: string
  placeholder?: string
  defaultValue?: string
  numeric?: boolean
  multiline?: boolean
  confirmLabel: string
  cancelLabel: string
}): Promise<string | null> =>
  new Promise((resolve) => {
    useDialog.getState().open({
      kind: 'text',
      ...options,
      resolve: (value) => resolve(typeof value === 'string' ? value : null),
    })
  })

/** 确认；返回 true/false */
export const askConfirm = (options: {
  title: string
  message?: string
  confirmLabel: string
  cancelLabel: string
}): Promise<boolean> =>
  new Promise((resolve) => {
    useDialog.getState().open({
      kind: 'confirm',
      ...options,
      resolve: (value) => resolve(value === true),
    })
  })
