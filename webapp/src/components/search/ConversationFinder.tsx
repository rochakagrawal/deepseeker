import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { fetchConversation, importD1Conversations } from '../../services/chat/dsSync.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { useConversationFinder } from './conversationFinderState.js'
import styles from './ConversationFinder.module.css'

type Snippet = { before: string; match: string; after: string }

type Row = {
  id: string
  title: string
  updatedAt: number
  /** The line that matched, when the hit came from the message body. */
  snippet?: Snippet
}

/** One content hit from GET /v1/search. */
type ServerHit = {
  id: string
  title: string
  updatedAt: number
  before: string
  match: string
  after: string
}

const MIN_QUERY = 2
const DEBOUNCE_MS = 180

/** ⌘K 查找会话：标题即时过滤，正文从服务端全文检索，↑/↓ 选择，回车打开 */
export const ConversationFinder = () => {
  const t = useTranslate()
  const open = useConversationFinder((state) => state.open)
  const query = useConversationFinder((state) => state.query)
  const hide = useConversationFinder((state) => state.hide)
  const setQuery = useConversationFinder((state) => state.setQuery)
  const sessions = useChatStore((state) => state.sessions)
  const [selected, setSelected] = useState(0)
  const [hits, setHits] = useState<ServerHit[]>([])
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // 浮层弹出时如果鼠标正好停在列表上，浏览器会立刻派发 mouseenter，把选择从
  // 第一行抢到光标底下那一行——看起来就是「自己跳一下又跳回去」。只有鼠标真的
  // 移动过（人或触控板动了）才允许悬停改变选择。
  const pointerMoved = useRef(false)

  const needle = query.trim().toLowerCase()

  // 标题命中是本地、即时的；正文命中要问服务端，因为它有全部设备的历史。
  const matches = useMemo<Row[]>(() => {
    const pool = sessions
    const byTitle = needle
      ? pool.filter((session) => (session.title || t('untitledChat')).toLowerCase().includes(needle))
      : pool.slice(0, 40)
    const rows: Row[] = byTitle.map((session) => ({
      id: session.id,
      title: session.title,
      updatedAt: session.updatedAt,
    }))
    if (!needle || needle.length < MIN_QUERY) return rows
    const seen = new Set(rows.map((row) => row.id))
    for (const hit of hits) {
      if (seen.has(hit.id)) continue
      seen.add(hit.id)
      rows.push({
        id: hit.id,
        title: hit.title,
        updatedAt: hit.updatedAt,
        snippet: { before: hit.before, match: hit.match, after: hit.after },
      })
    }
    return rows
  }, [sessions, needle, hits, t])

  useEffect(() => {
    if (open) {
      pointerMoved.current = false
      setSelected(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    } else {
      setHits([])
      setSearching(false)
    }
  }, [open])

  // Whole-conversation search, debounced and abortable: typing must not queue
  // one D1 query per keystroke, and a stale response must not overwrite a
  // newer one.
  useEffect(() => {
    if (!open || needle.length < MIN_QUERY) {
      setHits([])
      setSearching(false)
      return
    }
    const apiKey = useSettings.getState().apiKey
    if (!apiKey) {
      setHits([])
      return
    }
    const controller = new AbortController()
    let live = true
    setSearching(true)
    const timer = setTimeout(() => {
      fetch(`/v1/search?q=${encodeURIComponent(needle)}&limit=20`, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((body: unknown) => {
          if (!live) return
          const results = (body as { results?: unknown })?.results
          const list = Array.isArray(results) ? (results as ServerHit[]) : []
          setHits(list.filter((hit) => hit && typeof hit.id === 'string'))
        })
        .catch(() => {
          // 服务端不可达时保留标题命中；不清空已经显示的结果。
        })
        .finally(() => {
          if (live) setSearching(false)
        })
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, needle])

  // 键盘走到看不见的行时把它带进视野（只滚动列表本身，不动整页）。
  useEffect(() => {
    if (!open) {
      return
    }
    listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, selected, matches.length])

  if (!open) {
    return null
  }

  const choose = (id: string) => {
    if (!useChatStore.getState().sessions.some((session) => session.id === id)) {
      // 另一台设备的新会话，或早于本地这批历史的老会话：先同步变化，找不到
      // 就单独取这一条，然后再打开。
      void importD1Conversations(true).then(async () => {
        if (!useChatStore.getState().sessions.some((session) => session.id === id)) {
          await fetchConversation(id).catch(() => false)
        }
        selectSession(id)
      })
    } else {
      selectSession(id)
    }
    closeMobileSider()
    hide()
  }

  return (
    <div
      className={styles.overlay}
      onMouseMove={() => {
        pointerMoved.current = true
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) hide()
      }}
    >
      <div className={styles.panel}>
        <input
          ref={inputRef}
          className={styles.input}
          value={query}
          placeholder={t('findConversationPlaceholder')}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value)
            setSelected(0)
          }}
          onKeyDown={(event) => {
            // 这些键由查找器自己消化：不冒泡到全局 Esc 处理器，否则刚关闭
            // 就会被它重新打开。
            if (['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
              event.stopPropagation()
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              hide()
              return
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setSelected((value) => Math.min(value + 1, matches.length - 1))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setSelected((value) => Math.max(value - 1, 0))
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              const match = matches[selected]
              if (match) choose(match.id)
            }
          }}
        />
        <div className={styles.list} ref={listRef}>
          {matches.map((row, index) => (
            <button
              type="button"
              key={row.id}
              className={index === selected ? styles.itemActive : styles.item}
              data-active={index === selected || undefined}
              data-index={index}
              onMouseEnter={() => {
                if (pointerMoved.current) {
                  setSelected(index)
                }
              }}
              onClick={() => choose(row.id)}
            >
              <span className={styles.itemBody}>
                <span className={styles.itemTitle}>{row.title || t('untitledChat')}</span>
                {row.snippet ? (
                  <span className={styles.itemSnippet}>
                    {row.snippet.before}
                    <mark className={styles.itemMatch}>{row.snippet.match}</mark>
                    {row.snippet.after}
                  </span>
                ) : null}
              </span>
              <span className={styles.itemTime}>
                {new Date(row.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
              </span>
            </button>
          ))}
          {matches.length === 0 && !searching ? (
            <div className={styles.empty}>{t('findConversationEmpty')}</div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
