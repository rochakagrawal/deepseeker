import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { usePreview } from '../../services/preview.js'
import { useSettings } from '../../services/settings.js'
import { IconCloseFill14 } from '../base/icons.js'
import styles from './PreviewDialog.module.css'

/** An image, a PDF or a file, shown over the conversation and dismissed in place. */
export const PreviewDialog = () => {
  const t = useTranslate()
  const target = usePreview((state) => state.target)
  const close = usePreview((state) => state.close)
  const apiKey = useSettings((state) => state.apiKey)
  const [text, setText] = useState<{
    id: string
    value: string | null
    extraction: string
    pending: boolean
  } | null>(null)

  // A .docx cannot be rendered by a browser, so the readable version is the
  // text the Worker extracted at upload time. A scan is OCRed in the background
  // after upload, so this polls until the text lands or the attempts run out.
  useEffect(() => {
    if (!target || !target.fileId) return
    const id = target.fileId
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0

    const load = () => {
      void fetch(`/v1/files/${encodeURIComponent(id)}`, {
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: unknown) => {
          const data = body as { text?: unknown; extraction?: unknown; ocrPending?: unknown } | null
          if (!live) return
          const pending = data?.ocrPending === true
          setText({
            id,
            value: typeof data?.text === 'string' && data.text.trim() ? data.text : null,
            extraction: typeof data?.extraction === 'string' ? data.extraction : 'none',
            pending,
          })
          if (pending && attempts < 16) {
            attempts += 1
            timer = setTimeout(load, 2500)
          }
        })
        .catch(() => {
          if (live) setText({ id, value: null, extraction: 'none', pending: false })
        })
    }

    load()
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [target, apiKey])

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target, close])

  if (!target) return null
  const extracted = text && text.id === target.fileId ? text.value : null
  const pending = Boolean(text && text.id === target.fileId && text.pending)
  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={target.name} onClick={close}>
      <div className={styles.panel} onClick={(event) => event.stopPropagation()}>
        <header className={styles.header}>
          <span className={styles.name} title={target.name}>
            {target.name}
          </span>
          <a className={styles.openTab} href={target.url} target="_blank" rel="noreferrer">
            {t('previewOpenTab')}
          </a>
          <button type="button" className={styles.close} aria-label={t('close')} onClick={close}>
            <IconCloseFill14 />
          </button>
        </header>
        {target.kind === 'image' ? (
          <img className={styles.image} src={target.url} alt={target.name} />
        ) : target.kind === 'pdf' ? (
          <div className={styles.pdfWrap}>
            <iframe className={styles.pdf} src={target.url} title={target.name} />
            {pending ? <p className={styles.note}>{t('previewReadingScan')}</p> : null}
            {!pending && extracted ? (
              <details className={styles.ocrDetails}>
                <summary>{t('previewOcrText')}</summary>
                <pre className={styles.ocrText}>{extracted}</pre>
              </details>
            ) : null}
          </div>
        ) : (
          <div className={styles.fileBox}>
            {extracted ? (
              <pre className={styles.text}>{extracted}</pre>
            ) : (
              <>
                <p className={styles.fileName}>{target.name}</p>
                <p className={styles.note}>{t('previewNoText')}</p>
              </>
            )}
            <a className={styles.download} href={target.url} download={target.name}>
              {t('previewDownload')}
            </a>
          </div>
        )}
      </div>
    </div>
  )
}
