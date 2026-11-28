import type { Image, Link as LinkNode } from 'mdast'
import { memo, type ReactNode } from 'react'
import { isPreviewableDocument, useFilePreview } from '../messages/filePreviewState.js'

const sanitizeUrl = (url: string) => {
  // 如果URL没有协议，添加默认的https协议
  if (url && !url.match(/^[a-zA-Z]+:\/\//) && !url.startsWith('mailto:')) {
    url = `https://${url}`
  }

  try {
    const parsedUrl = new URL(url)
    if (['http:', 'https:', 'mailto:'].includes(parsedUrl.protocol)) {
      return parsedUrl.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

export const Link = memo(function Link({
  node,
  children,
}: {
  node: LinkNode
  children: ReactNode
}) {
  // 页内锚点显示链接文字。
  if (node.url.startsWith('#')) {
    return children
  }

  // 邮件地址显示链接文字。
  if (node.url.startsWith('mailto:')) {
    return children
  }

  // URL 解析失败时 href 为空，链接文字仍可显示。
  const href = sanitizeUrl(node.url)

  // Inline citation: the engine writes the label as [n]. It is marked up
  // small and raised so a number in a sentence reads as a note, not as a
  // dropped digit.
  const citation =
    node.children.length === 1 &&
    node.children[0].type === 'text' &&
    /^\[\d{1,2}\]$/.test(node.children[0].value)

  // 引擎创建的文档链接（/media/*.pdf|docx|…）打开预览浮层而不是跳走。
  const previewable = href !== undefined && isPreviewableDocument(href)

  return (
    <a
      href={href}
      title={node.title || undefined}
      target="_blank"
      rel="noreferrer"
      className={citation ? 'ds-citation' : undefined}
      onClick={(event) => {
        if (!previewable) return
        event.preventDefault()
        useFilePreview.getState().open(href, node.title || undefined)
      }}
    >
      {children}
    </a>
  )
})

/** Markdown 图片与旧版一致：内联显示，点击在新标签页看原图 */
export function ImageAsLink({ node }: { node: Image }) {
  const url = sanitizeUrl(node.url)
  if (!url) {
    return null
  }
  return (
    <a href={url} title={node.title ?? ''} target="_blank" rel="noreferrer" className="ds-md-image">
      <img src={url} alt={node.alt || ''} loading="lazy" />
    </a>
  )
}
