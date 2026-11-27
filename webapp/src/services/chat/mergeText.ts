/**
 * 判断两条用户消息是不是同一条。
 *
 * 两端存的不是同一份文本：
 *  - 客户端存用户打的原话（附件在 files 里，正文里没有标记）；
 *  - 服务端存的是「[document attached] / [photo attached] 标记 + 原话 + 注入的
 *    附件正文」（解出来的 .docx 文字要留在历史里，模型下一轮才看得到）。
 *
 * 严格比较会把这类对话永久判成「不是同一条时间线」，另一端的新消息再也合并不
 * 进来——同步游标也因此卡在它后面。所以先去掉标记，再看一方是不是另一方的前缀。
 */
const stripAttachments = (value: string) =>
  String(value || '')
    .replace(/\[(?:document|photo) attached\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export const sameUserText = (local: string, remote: string): boolean => {
  const a = stripAttachments(local)
  const b = stripAttachments(remote)
  if (a === b) return true
  if (!a || !b) return false
  return b.startsWith(a) || a.startsWith(b)
}

export type ChainMessage = {
  id: string
  parentId?: string | null
  selectedChildId?: string
  [key: string]: unknown
}

/**
 * 把从服务端追加进来的消息接进会话的分支链。
 *
 * 界面只渲染 rootMessageId → selectedChildId 这一条链（branches.ts 的
 * getVisibleMessages）。合并时只 push 进数组、不接链，消息就在数据库里却永远
 * 显示不出来——这正是「另一台设备的新回答同步了却看不到」的原因。
 *
 * 只接在没有后继的尾巴上；尾巴已经有别的分支（用户自己分过叉）时不猜，原样返回。
 */
export const linkAppended = <T extends ChainMessage>(
  existing: T[],
  added: T[],
  rootMessageId?: string | null
): T[] => {
  if (added.length === 0) return existing
  // A session without a root id renders linearly: every message is visible.
  if (rootMessageId === undefined) return [...existing, ...added]
  const last = existing[existing.length - 1]
  if (last?.selectedChildId) return [...existing, ...added]
  const head = existing.map((message, index) =>
    index === existing.length - 1 ? { ...message, selectedChildId: added[0].id } : message
  )
  const chain = added.map((message, index) => ({
    ...message,
    parentId: index === 0 ? (last?.id ?? null) : added[index - 1].id,
    selectedChildId: added[index + 1]?.id,
  }))
  return [...head, ...chain]
}

/**
 * Repair a session whose appended tail was never linked into the branch chain.
 * Earlier merges pushed the messages into the array only, so they sat in the
 * database and never rendered. Only a tail after the visible end whose first
 * message has no parent is repaired: that is the shape a merge leaves behind,
 * while a real branch always carries its parent.
 *
 * Returns true when it changed something (the caller should persist).
 */
export const relinkAppendedTail = (session: {
  messages: ChainMessage[]
  rootMessageId?: string | null
}): boolean => {
  if (session.rootMessageId === undefined) return false
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  let id: string | null = session.rootMessageId ?? null
  let lastIndex = -1
  let last: ChainMessage | undefined
  while (id) {
    const message = byId.get(id)
    if (!message) break
    lastIndex = session.messages.indexOf(message)
    last = message
    id = message.selectedChildId ?? null
  }
  const tail = session.messages.slice(lastIndex + 1)
  if (tail.length === 0 || tail[0].parentId) return false
  if (last) last.selectedChildId = tail[0].id
  tail.forEach((message, index) => {
    message.parentId = index === 0 ? last?.id ?? null : tail[index - 1].id
    message.selectedChildId = tail[index + 1]?.id
  })
  return true
}
