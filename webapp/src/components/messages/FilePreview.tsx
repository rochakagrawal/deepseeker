import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useFilePreview } from './filePreviewState.js'
import styles from './FilePreview.module.css'

/**
 * 文档预览浮层：PDF 直接内嵌；docx/pptx/xlsx 走微软 Office 在线查看器
 * （旧版同一服务）；文本文件读入 <pre>。带下载与关闭。
 */
export const FilePreview = () => {
  const t = useTranslate()
  const target = useFilePreview((state) => state.target)
  const close = useFilePreview((state) => state.close)
  const [textContent, setTextContent] = useState<string | null>(null)

  useEffect(() => {
    setTextContent(null)
    if (!target) return
    const extension = (target.url.split('?')[0].split('.').pop() || '').toLowerCase()
    if (['txt', 'md', 'csv', 'json', 'log', 'html', 'htm'].includes(extension)) {
      let alive = true
      void fetch(target.url)
        .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
        .then((text) => {
          if (alive) setTextContent(text.slice(0, 20000))
        })
        .catch(() => {
          // 读取失败时保留下载按钮，浮层正文显示占位说明。
          if (alive) setTextContent('')
        })
      return () => {
        alive = false
      }
    }
    return undefined
  }, [target])

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [target, close])

  if (!target) {
    return null
  }

  const extension = (target.url.split('?')[0].split('.').pop() || '').toLowerCase()
  let body: JSX.Element
  if (extension === 'pdf') {
    body = <iframe className={styles.frame} src={target.url} title={target.name} />
  } else if (['docx', 'doc', 'pptx', 'ppt', 'xlsx', 'xls'].includes(extension)) {
    body = (
      <iframe
        className={styles.frame}
        src={`https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(new URL(target.url, window.location.origin).toString())}`}
        title={target.name}
      />
    )
  } else if (textContent !== null) {
    body = textContent ? <pre className={styles.text}>{textContent}</pre> : <div className={styles.hint}>{t('filePreviewFailed')}</div>
  } else {
    body = <div className={styles.hint}>{t('filePreviewLoading')}</div>
  }

  return (
    <div
      className={styles.overlay}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className={styles.sheet}>
        <div className={styles.header}>
          <span className={styles.name}>{target.name}</span>
          <a className={styles.action} href={target.url} download>
            {t('filePreviewDownload')}
          </a>
          <button type="button" className={styles.action} onClick={close}>
            {t('filePreviewClose')}
          </button>
        </div>
        <div className={styles.body}>{body}</div>
      </div>
    </div>
  )
}
