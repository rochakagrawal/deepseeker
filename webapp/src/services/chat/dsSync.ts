import { loadSession, saveSession } from './db.js'
import { useSettings } from '../settings.js'
import { logSync } from '../syncDebug.js'
import { linkAppended, sameUserText } from './mergeText.js'
import type { AssistantMessage, FileAttachment, Message, Session, UserMessage } from './types.js'

/**
 * DeepSeeker 的 D1 历史导入：把服务端已有的会话（旧 PWA、Mac 面板与既往
 * /app 轮次共用的那份 D1 数据）合并进本地 IndexedDB。只增不删，幂等：
 * 本地已存在的会话不动，失败时静默跳过，本地历史始终可用。
 *
 * 同步不再是"只在启动时做一次"：startSyncLoop 每分钟（不再看页面可见性——
 * WKWebView 的浮动面板常把自己报成 hidden，那会让同步永远停摆）和回到前台
 * 时用上次游标增量拉取。注意：同一账号下才互相可见（Mac 面板用主密钥，手机
 * 用 PIN 档案，二者是引擎里的不同归属）。
 *
 * 两条写入路径，区别在于本地会话是不是服务端镜像：
 *  - 从 D1 导入的副本是扁平镜像，整条覆盖；
 *  - 本机创建的会话带完整块结构、版本与高亮锚点，只能把另一端新增的消息
 *    追加进尾部（19 Nov：网页里追问的那条消息就是因为整条被跳过而永远不来）。
 */

type D1Message = {
  role?: string
  // Stored assistant messages carry the turn's request id as `id` (older rows
  // may only match through the `${conversation}:${index}` fallback).
  id?: unknown
  requestId?: unknown
  content?: unknown
  display?: unknown
  timestamp?: number
  files?: {
    name?: unknown
    kind?: unknown
    size?: unknown
    fileId?: unknown
    url?: unknown
    mimeType?: unknown
  }[]
}

type D1Conversation = {
  id?: unknown
  title?: unknown
  messages?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  deleted?: unknown
}

const asString = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)

const toLocalFiles = (conversationId: string, index: number, files: D1Message['files']): FileAttachment[] =>
  (Array.isArray(files) ? files : []).slice(0, 24).map((file, fileIndex) => ({
    id: `${conversationId}:${index}:${fileIndex}`,
    // The file id and the public image URL now travel with the message, so an
    // imported picture can be shown and opened instead of a dead 0-byte chip.
    serverId: asString(file?.fileId) || null,
    name: asString(file?.name, 'File').slice(0, 120),
    size: Number(file?.size) || 0,
    isImage: file?.kind === 'image',
    mimeType: asString(file?.mimeType),
    url: asString(file?.url) || null,
  }))

export const toLocalSession = (conversation: D1Conversation): Session | null => {
  const id = asString(conversation.id)
  if (!id || id.length > 200 || conversation.deleted === true) {
    return null
  }
  const rows = Array.isArray(conversation.messages) ? conversation.messages : []
  const messages: Message[] = []
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object') {
      return
    }
    const createdAt = Number(row.timestamp) || Number(conversation.updatedAt) || Date.now()
    if (row.role === 'user') {
      const content = asString(row.content).trim()
      if (!content) {
        return
      }
      const user: UserMessage = {
        id: `${id}:${index}`,
        role: 'user',
        content,
        files: toLocalFiles(id, index, row.files),
        createdAt,
      }
      messages.push(user)
      return
    }
    if (row.role === 'assistant') {
      const content = asString(row.content)
      if (!content.trim()) {
        return
      }
      const assistant: AssistantMessage = {
        id: `${id}:${index}`,
        // The trace log is keyed by this, not by the local id above.
        requestId: asString(row.requestId) || asString(row.id) || undefined,
        role: 'assistant',
        createdAt,
        model: null,
        prefix: false,
        status: 'done',
        blocks: [{ type: 'text', text: content }],
      }
      messages.push(assistant)
    }
  })
  if (messages.length === 0) {
    return null
  }
  return {
    id,
    title: asString(conversation.title, 'Imported conversation').slice(0, 200),
    createdAt: Number(conversation.createdAt) || Date.now(),
    updatedAt: Number(conversation.updatedAt) || Date.now(),
    messages,
  }
}

/** 上次成功合并的 updated_at 游标。必须是「已应用的最晚一行」，不能用服务端
 *  的 now：一页被字节预算截断时，now 会跳过本页还没取到的行，那些行从此再也
 *  不会出现在任何一次增量拉取里。 */
const SYNC_CURSOR_KEY = 'ds.sync.cursor'
let syncCursor = (() => {
  try {
    return Number(localStorage.getItem(SYNC_CURSOR_KEY)) || 0
  } catch {
    return 0
  }
})()

const rememberCursor = (upto: number) => {
  if (!Number.isFinite(upto) || upto <= syncCursor) {
    return
  }
  syncCursor = upto
  try {
    localStorage.setItem(SYNC_CURSOR_KEY, String(syncCursor))
  } catch {
    // 存储不可用时本次会话内仍然有效。
  }
}

const pullPage = async (
  since: number,
  backward = false
): Promise<{ conversations: D1Conversation[]; now: number; hasMore: boolean }> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey) {
    return { conversations: [], now: Date.now(), hasMore: false }
  }
  // Backward pages return the newest first, which is what a fresh device wants
  // and also what "show older" continues from.
  const query = backward
    ? `before=${encodeURIComponent(since > 0 ? since : Date.now() + 1)}&order=desc&limit=200`
    : `since=${encodeURIComponent(since)}&limit=200`
  const response = await fetch(`/v1/sync?${query}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  })
  if (!response.ok) {
    return { conversations: [], now: Date.now(), hasMore: false }
  }
  const body: unknown = await response.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return { conversations: [], now: Date.now(), hasMore: false }
  }
  const now = (body as { now?: unknown }).now
  const conversations = (body as { conversations?: unknown }).conversations
  const hasMore = (body as { hasMore?: unknown }).hasMore === true
  return {
    conversations: Array.isArray(conversations) ? (conversations as D1Conversation[]) : [],
    now: typeof now === 'number' ? now : Date.now(),
    hasMore,
  }
}

/**
 * 把服务端一行合并进已有本地会话：只追加本地还没有的消息，保留本地完整的块
 * 结构、版本选择和 id（高亮锚点挂在 id 上）。
 *
 * 对齐规则：本地已有的每一条都必须在服务端同一位置有相同角色，用户消息还要
 * 内容一致。不一致说明本地和这份镜像不是同一条时间线（本机有服务端没落库的
 * 轮次），这时宁可不合并也不猜——猜错就是把两段历史拼在一起。
 */
const mergeIntoSession = async (
  conversation: D1Conversation,
  existing: Session
): Promise<{ added: number; reason?: string }> => {
  const incoming = toLocalSession(conversation)
  if (!incoming) {
    return { added: 0, reason: 'empty' }
  }
  if (incoming.messages.length <= existing.messages.length) {
    return { added: 0, reason: 'nothing-new' }
  }
  for (let i = 0; i < existing.messages.length; i += 1) {
    const local = existing.messages[i]
    const remote = incoming.messages[i]
    if (!remote || local.role !== remote.role) {
      return { added: 0, reason: `role-mismatch@${i}` }
    }
    if (local.role === 'user' && remote.role === 'user' && !sameUserText(local.content, remote.content)) {
      return { added: 0, reason: `content-mismatch@${i}` }
    }
  }
  const added = incoming.messages.slice(existing.messages.length)
  // Append AND link: the UI walks rootMessageId → selectedChildId, so a message
  // that is only pushed into the array is stored but never rendered.
  await saveSession({
    ...existing,
    updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
    messages: linkAppended(existing.messages, added, existing.rootMessageId),
  })
  return { added: added.length }
}

/** 全量（启动时 since=0）或增量（同步循环带上游标）合并导入。
 * 服务端按字节预算分页且按时间升序返回：只读一页永远停在最老的会话上，
 * 必须按 hasMore 翻页，才能拿到另一端最近的对话。 */
let lastIdleLog = 0

/** First run on a device: the newest conversations, not the whole archive. */
export const importNewest = async (pages = 2): Promise<void> => {
  await importD1Conversations(false, { backward: true, pages })
}

/** "Show older": continue from the oldest conversation this device holds. */
export const importOlder = async (pages = 1): Promise<void> => {
  const { useChatStore } = await import('./store.js')
  const sessions = useChatStore.getState().sessions
  const oldest = sessions.reduce(
    (edge, session) => Math.min(edge, session.updatedAt),
    Number.MAX_SAFE_INTEGER
  )
  await importD1Conversations(false, {
    backward: true,
    pages,
    before: oldest === Number.MAX_SAFE_INTEGER ? 0 : oldest,
  })
}

/** One conversation by id, for a search hit this device has never downloaded. */
export const fetchConversation = async (id: string): Promise<boolean> => {
  const apiKey = useSettings.getState().apiKey
  if (!apiKey) return false
  const response = await fetch(`/v1/conversations/${encodeURIComponent(id)}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  })
  if (!response.ok) return false
  const body = await response.json().catch(() => null)
  const conversation = (body as { conversation?: D1Conversation } | null)?.conversation
  const session = conversation ? toLocalSession(conversation) : null
  if (!session) return false
  await saveSession(session)
  markImported(session.id)
  const { reloadSessionSummaries } = await import('./store.js')
  await reloadSessionSummaries()
  return true
}

export const importD1Conversations = async (
  incremental = false,
  options: { backward?: boolean; before?: number; pages?: number } = {}
): Promise<void> => {
  const started = Date.now()
  const backward = options.backward === true
  let cursor = backward
    ? options.before && options.before > 0
      ? options.before
      : Date.now() + 1
    : incremental
      ? syncCursor
      : 0
  const pageLimit = options.pages && options.pages > 0 ? options.pages : 12
  let applied = 0
  try {
    let changed = false
    for (let page = 0; page < pageLimit; page += 1) {
      const { conversations, hasMore } = await pullPage(cursor, backward)
      if (conversations.length === 0) {
        // 空闲时每轮都记一条会把环写满；十分钟一次心跳足够证明循环还活着。
        if (Date.now() - lastIdleLog > 10 * 60_000) {
          lastIdleLog = Date.now()
          logSync('sync-idle', { cursor, incremental, at: syncCursor })
        }
        break
      }
      let merged = 0
      let deferred: number | null = null
      for (const conversation of conversations.slice(0, 200)) {
        // 另一端删掉的会话：服务端只发一行墓碑，本地必须跟着删，否则它会
        // 永远留在这一台设备上（批量删除也靠这条路径传播）。
        if (conversation.deleted === true) {
          const id = asString(conversation.id)
          if (id) {
            // Ask the database, not the store: the boot import runs before the
            // store's session list is loaded, so a store lookup always said
            // "not here" and the tombstone was dropped on the floor.
            const existing = await loadSession(id)
            if (existing) {
              const { purgeLocalSession } = await import('./store.js')
              await purgeLocalSession(id).catch(() => {})
              changed = true
              applied += 1
            }
          }
          continue
        }
        const session = toLocalSession(conversation)
        if (!session) {
          continue
        }
        const existing = await loadSession(session.id)
        if (!existing) {
          await saveSession(session)
          markImported(session.id)
          changed = true
          applied += 1
          // 另一台设备的新会话：亮蓝点（正在看的会话除外）。
          const { useChatStore: chat } = await import('./store.js')
          if (chat.getState().activeId !== session.id) {
            const { useUnseen } = await import('./unseen.js')
            useUnseen.getState().mark(session.id)
          }
          continue
        }
        // 另一端在既有对话里发了新消息时，服务端行的时间更晚。
        if (session.updatedAt <= existing.updatedAt) {
          continue
        }
        const { useChatStore } = await import('./store.js')
        if (Object.hasOwn(useChatStore.getState().streaming, session.id)) {
          deferred = Math.min(deferred ?? Number.MAX_SAFE_INTEGER, session.updatedAt)
          logSync('sync-defer', { id: session.id.slice(0, 8), reason: 'streaming' })
          continue
        }
        let updated = false
        if (importedIds.has(session.id)) {
          // 导入的副本是服务端内容的扁平镜像：整条覆盖。
          await saveSession(session)
          markImported(session.id)
          updated = true
        } else {
          // 本机创建的会话：块结构、版本与高亮锚点都在本地，只能追加尾部的新消息。
          const result = await mergeIntoSession(conversation, existing)
          if (result.added > 0) {
            updated = true
            merged += 1
          } else {
            // A divergent local copy is permanent, not transient: pinning the
            // cursor on it froze every later conversation for hours (the
            // panel's cursor sat at one timestamp while pulls re-read the same
            // 12 rows). Log it and move on; a full import retries it at boot.
            logSync('sync-skip', {
              id: session.id.slice(0, 8),
              reason: result.reason ?? 'unknown',
              local: existing.messages.length,
              remote: session.messages.length,
            })
          }
        }
        if (!updated) {
          continue
        }
        changed = true
        applied += 1
        // 另一台设备更新了这条会话、而你没在看它：侧栏亮蓝点。
        if (useChatStore.getState().activeId !== session.id) {
          const { useUnseen } = await import('./unseen.js')
          useUnseen.getState().mark(session.id)
        }
        await refreshImportedView(session.id)
      }
      // A forward page moves the cursor to its newest row; a backward page
      // moves it to its oldest, because it is walking into the past.
      const stamps = conversations.map((row) => Number(row.updatedAt) || 0)
      const newest = stamps.length > 0 ? Math.max(...stamps) : cursor
      const oldest = stamps.length > 0 ? Math.min(...stamps) : cursor
      // 游标只推进到已应用的最晚一行；被推迟（正在生成）或被拒绝合并的行留在
      // 游标之后，下一轮重试，而不是被 now 一步跨过去、从此再也不出现。
      const upto =
        backward ? oldest : deferred === null ? newest : Math.min(newest, deferred - 1)
      const stalled = backward ? oldest >= cursor : newest <= cursor
      if (backward) {
        cursor = upto
      } else {
        rememberCursor(upto)
        cursor = newest
      }
      logSync('sync-page', {
        page,
        rows: conversations.length,
        applied,
        merged,
        from: cursor,
        upto,
        hasMore,
      })
      if (!hasMore || stalled || conversations.length === 0) {
        break
      }
    }
    if (changed) {
      // 新会话或更新过的会话进本地库后立刻刷新侧栏列表。
      const { reloadSessionSummaries } = await import('./store.js')
      await reloadSessionSummaries()
    }
    if (applied > 0) {
      logSync('sync-done', {
        incremental,
        ms: Date.now() - started,
        applied,
        cursor: syncCursor,
      })
    }
  } catch (error) {
    // 合并导入尽力而为：游标没有前进，下一轮重试同一段。
    logSync('sync-error', {
      message: error instanceof Error ? error.message : String(error),
      cursor,
      ms: Date.now() - started,
    })
  }
}

/**
 * 从 D1 导入过的会话 id 集合：只有这些副本允许被服务端的更新覆盖（它们本就
 * 是服务端内容的扁平镜像）。本机创建的会话带完整块结构，不由同步改写。
 */
const IMPORTED_KEY = 'ds.sync.imported'
const importedIds: Set<string> = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(IMPORTED_KEY) || '[]')
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
})()

const markImported = (id: string) => {
  importedIds.add(id)
  try {
    const trimmed = [...importedIds].slice(-500)
    localStorage.setItem(IMPORTED_KEY, JSON.stringify(trimmed))
  } catch {
    // 存储不可用时集合仍在内存里生效。
  }
}

const refreshImportedView = async (id: string): Promise<void> => {
  const { refreshSessionFromDb } = await import('./store.js')
  await refreshSessionFromDb(id)
}

let syncTimer: ReturnType<typeof setInterval> | null = null

/**
 * 手动「立即同步」：走一次全量导入（since=0），并把应用现在认为的最新一条
 * 报回去。列表因为任何原因没刷新时，这是用户手里的复位键。
 */
export const syncNow = async (): Promise<{ count: number; newestTitle: string; newestAt: number }> => {
  await importD1Conversations(false)
  const { useChatStore } = await import('./store.js')
  const sessions = useChatStore.getState().sessions
  const newest = sessions[0]
  return {
    count: sessions.length,
    newestTitle: newest?.title || '',
    newestAt: newest?.updatedAt || 0,
  }
}

/** 页面可见期间每 20 秒增量拉取；回到前台立即补一次 */
export const startSyncLoop = (): void => {
  if (syncTimer) {
    return
  }
  let pulling = false
  const pull = () => {
    if (pulling) {
      return
    }
    if (!useSettings.getState().apiKey) {
      logSync('sync-skip', { reason: 'no-key' })
      return
    }
    pulling = true
    void importD1Conversations(true).finally(() => {
      pulling = false
    })
  }
  // 不再用 document.visibilityState 提前返回：桌面壳的浮动面板在后台时会把
  // 自己报成 hidden，同步于是整段停摆（19 Nov：游标停在五小时前，网页里的
  // 追问一条都没进来）。每分钟一次请求的代价远小于静默失联。
  logSync('sync-loop-start', {
    cursor: syncCursor,
    visibility: typeof document === 'undefined' ? 'none' : document.visibilityState,
  })
  void pull()
  // 20 s, not 60: the cursor was frozen before, so this felt far slower than v1.
  // One small request per 20 s while the app is open is cheap, and a pull runs
  // immediately on focus/visibility anyway.
  syncTimer = setInterval(pull, 20_000)
  document.addEventListener('visibilitychange', pull)
}
