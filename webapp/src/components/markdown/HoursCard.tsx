import { memo, useMemo } from 'react'
import { readCardJson } from './cardJson.js'

/**
 * 引擎写进回答里的 ```hours 块：营业时间卡。
 *
 * 形状（JSON）：
 *   {"title":"Rainforest Wild Adventure","range":"9:00am – 6:00pm",
 *    "note":"Last admission: 5:00pm","badge":"Open daily",
 *    "rows":[["WEST zone","9am–6pm"],["Canopy Glider","9:30am–5pm"]]}
 *
 * 客户端画，与 ```map / ```place 同一套机制；数据坏了退回纯文本。
 */
type Hours = {
  title?: string
  range: string
  note?: string
  badge?: string
  rows: Array<[string, string]>
}

const readHours = (value: string): Hours | null => {
  {
    const parsed = readCardJson(value)
    if (!parsed) return null
    const range = typeof parsed.range === 'string' ? parsed.range.trim() : ''
    if (!range) return null
    const rows: Array<[string, string]> = Array.isArray(parsed.rows)
      ? parsed.rows
          .filter(
            (row): row is [string, string] =>
              Array.isArray(row) &&
              row.length >= 2 &&
              typeof row[0] === 'string' &&
              typeof row[1] === 'string' &&
              row[0].trim().length > 0,
          )
          .map((row) => [row[0].trim(), row[1].trim()])
      : []
    return {
      title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
      range,
      note: typeof parsed.note === 'string' ? parsed.note.trim() : undefined,
      badge: typeof parsed.badge === 'string' ? parsed.badge.trim() : undefined,
      rows,
    }
  }
}

export const HoursCard = memo(function HoursCard({ value }: { value: string }) {
  const hours = useMemo(() => readHours(value), [value])
  if (!hours) {
    return <pre className="ds-card-fallback">{value}</pre>
  }
  return (
    <section className="ds-hours">
      <header className="ds-hours-head">
        {hours.title ? <span className="ds-hours-title">{hours.title}</span> : null}
        {hours.badge ? <span className="ds-hours-badge">{hours.badge}</span> : null}
      </header>
      <p className="ds-hours-range">{hours.range}</p>
      {hours.note ? <p className="ds-hours-note">{hours.note}</p> : null}
      {hours.rows.length > 0 ? (
        <dl className="ds-hours-rows">
          {hours.rows.map(([label, time]) => (
            <div className="ds-hours-row" key={`${label}-${time}`}>
              <dt>{label}</dt>
              <dd>{time}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  )
})
