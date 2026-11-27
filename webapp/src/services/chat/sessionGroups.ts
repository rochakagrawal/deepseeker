import { translate } from '../../i18n/index.js'
import { monthKey } from '../../utils/format.js'
import type { SessionSummary } from './types.js'

const DAY = 86_400_000

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0)

/**
 * 分组：置顶 / 今天 / 昨天 / 7 天内 / 30 天内 / 按月。
 * 置顶组在最上面（组内仍是最近更新在前），其余按时间分段——V1 的顺序。
 */
export const groupSessions = (
  sessions: SessionSummary[],
  now: number,
  t = translate,
  pinnedIds?: ReadonlySet<string>
) => {
  const groups: { key: string; label: string; sessions: SessionSummary[] }[] = []
  const pinned = pinnedIds ? sessions.filter((session) => pinnedIds.has(session.id)) : []
  if (pinned.length > 0) {
    groups.push({ key: 'pinned', label: t('pinnedSessionsLabel'), sessions: pinned })
  }
  const rest = pinned.length > 0 ? sessions.filter((session) => !pinnedIds?.has(session.id)) : sessions
  for (const session of rest) {
    const diff = Math.floor((now - startOfDay(session.updatedAt)) / DAY)
    const key =
      diff <= 0
        ? 'sessionHistoryTimelineLabelToday'
        : diff <= 1
          ? 'sessionHistoryTimelineLabelYesterday'
          : diff < 7
            ? 'sessionHistoryTimelineLabel7days'
            : diff < 30
              ? 'sessionHistoryTimelineLabel30days'
              : null
    const groupKey = key ?? monthKey(session.updatedAt) ?? ''
    const last = groups.at(-1)
    if (last?.key === groupKey) {
      last.sessions.push(session)
    } else {
      groups.push({ key: groupKey, label: key ? t(key) : groupKey, sessions: [session] })
    }
  }
  return groups
}
