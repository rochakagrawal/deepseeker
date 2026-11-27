import { create } from 'zustand'

/**
 * In-app attachment preview.
 *
 * Clicking a photo or a document used to open a new tab (`window.open`), which
 * the Mac panel's WebView swallows and a phone turns into a separate page you
 * have to come back from. A dialog keeps the conversation where it was and
 * works the same on both.
 */
export type PreviewKind = 'image' | 'pdf' | 'file'

export type PreviewTarget = {
  url: string
  name: string
  kind: PreviewKind
  /** Anthropic file id, when the app has one: the server can return the text
   *  it extracted at upload time, which is the only readable form of a .docx. */
  fileId?: string
}

type PreviewState = {
  target: PreviewTarget | null
  open: (target: PreviewTarget) => void
  close: () => void
}

export const usePreview = create<PreviewState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}))
