import { useEffect, useRef, useState } from 'react'
import { useDialog } from './dialogState.js'
import { Button } from './Button.js'
import styles from './Dialog.module.css'

/** 应用内对话框的宿主：挂在页面根部一次即可 */
export const DialogHost = () => {
  const request = useDialog((state) => state.request)
  const close = useDialog((state) => state.close)
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (request) {
      setValue(request.defaultValue ?? '')
      if (request.kind === 'text') {
        requestAnimationFrame(() => inputRef.current?.focus())
      }
    }
  }, [request])

  if (!request) {
    return null
  }

  const submit = () => {
    if (request.kind === 'text') {
      close(value.trim() || '')
    } else {
      close(true)
    }
  }

  return (
    <div
      className={styles.overlay}
      onClick={(event) => {
        if (event.target === event.currentTarget) close(request.kind === 'text' ? null : false)
      }}
    >
      <form
        className={styles.card}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className={styles.title}>{request.title}</div>
        {request.message ? <div className={styles.message}>{request.message}</div> : null}
        {request.kind === 'text' ? (
          request.multiline ? (
            <textarea
              ref={inputRef as unknown as React.RefObject<HTMLTextAreaElement>}
              className={styles.textarea}
              rows={6}
              autoComplete="off"
              spellCheck={false}
              placeholder={request.placeholder}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <input
              ref={inputRef}
              className={styles.input}
              type={request.numeric ? 'password' : 'text'}
              inputMode={request.numeric ? 'numeric' : undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder={request.placeholder}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          )
        ) : null}
        <div className={styles.actions}>
          <Button variant="outlined" size="m" onClick={() => close(request.kind === 'text' ? null : false)}>
            {request.cancelLabel}
          </Button>
          <Button variant="primary" size="m" type="submit">
            {request.confirmLabel}
          </Button>
        </div>
      </form>
    </div>
  )
}
