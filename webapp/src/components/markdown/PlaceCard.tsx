import { memo, useMemo } from 'react'
import { readCardJson } from './cardJson.js'

/**
 * 引擎写进回答里的 ```place 块：一个地点、动物或产品的照片卡。
 *
 * 形状（JSON，只取需要的字段）：
 *   {"name":"EAST zone","image":"https://…","tag":"Best for unusual animals",
 *    "facts":["1.5 hours","5 highlights"],"stat":"1.5 hours","note":"…"}
 *
 * 由客户端画，和 ```map 一样：数据坏了就退回纯文本，不丢内容。
 */
type Place = {
  name: string
  image?: string
  tag?: string
  facts: string[]
  stat?: string
  note?: string
}

const readPlace = (value: string): Place | null => {
  {
    const parsed = readCardJson(value)
    if (!parsed) return null
    const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
    if (!name) return null
    const facts = Array.isArray(parsed.facts)
      ? parsed.facts.filter((fact): fact is string => typeof fact === 'string' && fact.trim().length > 0)
      : []
    return {
      name,
      image: typeof parsed.image === 'string' && /^https?:\/\//i.test(parsed.image) ? parsed.image : undefined,
      tag: typeof parsed.tag === 'string' ? parsed.tag.trim() : undefined,
      facts,
      stat: typeof parsed.stat === 'string' ? parsed.stat.trim() : undefined,
      note: typeof parsed.note === 'string' ? parsed.note.trim() : undefined,
    }
  }
}

export const PlaceCard = memo(function PlaceCard({ value }: { value: string }) {
  const place = useMemo(() => readPlace(value), [value])
  if (!place) {
    return <pre className="ds-card-fallback">{value}</pre>
  }
  return (
    <section className="ds-place">
      {place.image ? (
        <img
          className="ds-place-image"
          src={place.image}
          alt={place.name}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(event) => {
            event.currentTarget.style.display = 'none'
          }}
        />
      ) : null}
      <div className="ds-place-body">
        <h3 className="ds-place-name">{place.name}</h3>
        {place.tag ? <span className="ds-place-tag">{place.tag}</span> : null}
        {place.stat ? <p className="ds-place-stat">{place.stat}</p> : null}
        {place.facts.length > 0 ? (
          <ul className="ds-place-facts">
            {place.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        ) : null}
        {place.note ? <p className="ds-place-note">{place.note}</p> : null}
      </div>
    </section>
  )
})
