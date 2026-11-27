import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './Settings.module.css'

type Memory = {
  id: string
  title: string
  content: string
  pinned?: boolean
}

const auth = (apiKey: string | null | undefined, json = false) => ({
  ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  ...(json ? { 'content-type': 'application/json' } : {}),
})

/**
 * 记忆编辑器：改标题和内容，或者删掉一条。
 *
 * 之前只有「全部清空」，想改一个字都得靠接口。服务端 POST /v1/memory 本来就
 * 接受 id 做更新，这里只是把它做成能用的界面。
 */
export const MemoryEditor = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const [items, setItems] = useState<Memory[] | null>(null)
  const [note, setNote] = useState('')
  const [busyId, setBusyId] = useState('')

  useEffect(() => {
    if (!open) return
    setNote('')
    void fetch('/v1/memory', { headers: auth(apiKey) })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const list = (body as { memories?: unknown } | null)?.memories
        setItems(Array.isArray(list) ? (list as Memory[]) : [])
      })
      .catch(() => setItems([]))
  }, [open, apiKey])

  const patch = (id: string, change: Partial<Memory>) =>
    setItems((current) =>
      current ? current.map((item) => (item.id === id ? { ...item, ...change } : item)) : current
    )

  const save = (memory: Memory) => {
    setBusyId(memory.id)
    setNote('')
    void fetch('/v1/memory', {
      method: 'POST',
      headers: auth(apiKey, true),
      body: JSON.stringify({ id: memory.id, title: memory.title, content: memory.content }),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => setNote(body ? t('memorySaved') : t('memorySaveFailed')))
      .catch(() => setNote(t('memorySaveFailed')))
      .finally(() => setBusyId(''))
  }

  const remove = (memory: Memory) => {
    setBusyId(memory.id)
    setNote('')
    void fetch(`/v1/memory/${encodeURIComponent(memory.id)}`, {
      method: 'DELETE',
      headers: auth(apiKey),
    })
      .then(async (response) => {
        if (!response.ok) {
          setNote(t('memorySaveFailed'))
          return
        }
        setItems((current) => (current ? current.filter((item) => item.id !== memory.id) : current))
        setNote(t('memoryDeleted'))
      })
      .catch(() => setNote(t('memorySaveFailed')))
      .finally(() => setBusyId(''))
  }

  if (!open) return null

  return (
    <Modal
      title={t('memoryEditorTitle')}
      onClose={onClose}
      footer={
        <Button variant="outlined" onClick={onClose}>
          {t('close')}
        </Button>
      }
    >
      {note ? <p className={styles.description}>{note}</p> : null}
      {items === null ? <p className={styles.description}>{t('memoryLoading')}</p> : null}
      {items?.length === 0 ? <p className={styles.description}>{t('memoryEmpty')}</p> : null}
      {items?.map((memory) => (
        <div key={memory.id} className={styles.memoryItem}>
          <div className={styles.memoryHead}>
            <input
              className={styles.usageInput}
              value={memory.title}
              aria-label={t('memoryTitleLabel')}
              onChange={(event) => patch(memory.id, { title: event.target.value })}
            />
            {memory.pinned ? <span className={styles.memoryPinned}>{t('memoryPinned')}</span> : null}
          </div>
          <textarea
            className={styles.memoryText}
            value={memory.content}
            rows={5}
            aria-label={t('memoryContentLabel')}
            onChange={(event) => patch(memory.id, { content: event.target.value })}
          />
          <div className={styles.usageActions}>
            <Button
              variant="primary"
              size="m"
              disabled={busyId === memory.id}
              onClick={() => save(memory)}
            >
              {t('memorySave')}
            </Button>
            <Button
              variant="outlined"
              size="m"
              disabled={busyId === memory.id}
              onClick={() => remove(memory)}
            >
              {t('memoryDelete')}
            </Button>
          </div>
        </div>
      ))}
    </Modal>
  )
}
