import { memo, useMemo } from 'react'
import { readCardJson } from './cardJson.js'

/**
 * Route card: the directions, drawn from the route tool's own legs.
 *
 * The alternative was a key-to-value sheet, which is what a route is not: a
 * journey is a sequence of lines and stops, and the reader needs to see the
 * order, the line to take and how long each part is. Singapore's rail lines are
 * coloured by their network codes, the way they are on the map in the station.
 */
type Leg = {
  mode?: string
  line?: string
  service?: string
  from?: string
  to?: string
  minutes?: number
}

type RouteOption = { minutes?: number; fare?: string; currency?: string; legs?: Leg[] }

type RouteData = {
  from?: string
  to?: string
  departure?: string
  source?: string
  options?: RouteOption[]
}

/** MRT line colours, by the code the tool reports. */
const LINE_COLOURS: Record<string, string> = {
  EW: '#009645',
  CG: '#009645',
  NS: '#d42e12',
  NE: '#9900aa',
  CC: '#fa9e0d',
  DT: '#005ec4',
  TE: '#9d5b25',
  BP: '#6b6b6b',
  SK: '#6b6b6b',
  PG: '#6b6b6b',
  BUS: '#4a5568',
}

const value = (input: unknown): string =>
  typeof input === 'string' && input.trim().length > 0 ? input.trim() : ''

/**
 * OneMap names are shouted ("CHANGI AIRPORT MRT STATION"). A card should read
 * like a place, not a database row, while keeping MRT, LRT and codes like CG2.
 */
const SMALL_WORDS = new Set(['and', 'of', 'the', 'at', 'to', 'by'])
const ACRONYMS: Record<string, string> = { mrt: 'MRT', lrt: 'LRT', hdb: 'HDB', ica: 'ICA', cbd: 'CBD' }
const pretty = (input: string): string => {
  if (!input) return ''
  if (input !== input.toUpperCase()) return input
  return input
    .toLowerCase()
    .split(/\s+/)
    .map((word) => {
      if (/\d/.test(word)) return word.toUpperCase()
      if (ACRONYMS[word]) return ACRONYMS[word]
      if (SMALL_WORDS.has(word)) return word
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}

const readLegs = (input: unknown): Leg[] => {
  if (!Array.isArray(input)) return []
  return input.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const leg: Leg = {
      mode: value(record.mode) || 'leg',
      line: value(record.line).toUpperCase(),
      service: value(record.service),
      from: value(record.from),
      to: value(record.to),
    }
    const minutes = Number(record.minutes)
    if (Number.isFinite(minutes) && minutes > 0) leg.minutes = Math.round(minutes)
    return [leg]
  })
}

const readOptions = (input: unknown): RouteOption[] => {
  if (!Array.isArray(input)) return []
  return input.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const legs = readLegs(record.legs)
    if (legs.length === 0) return []
    const option: RouteOption = { legs, fare: value(record.fare), currency: value(record.currency) }
    const minutes = Number(record.minutes)
    if (Number.isFinite(minutes) && minutes > 0) option.minutes = Math.round(minutes)
    return [option]
  })
}

const legColour = (leg: Leg) =>
  (leg.line && LINE_COLOURS[leg.line]) || (leg.mode === 'walk' ? '#8b949e' : '#4a5568')

const legBadge = (leg: Leg) => {
  if (leg.mode === 'walk') return 'walk'
  if (leg.line) return leg.line
  if (leg.mode === 'bus') return 'bus'
  return leg.mode === 'mrt' ? 'MRT' : 'go'
}

const legTitle = (leg: Leg) => {
  const line = leg.service || (leg.mode === 'walk' ? 'Walk' : leg.mode === 'bus' ? 'Bus' : 'MRT')
  return pretty(line)
}

const legRoute = (leg: Leg) => {
  if (leg.from && leg.to) return `${pretty(leg.from)} → ${pretty(leg.to)}`
  return pretty(leg.from || leg.to || '')
}

export const TransitCard = memo(function TransitCard({ value: raw }: { value: string }) {
  const data = useMemo((): RouteData | null => {
    const parsed = readCardJson(raw) as unknown as RouteData | null
    if (!parsed) return null
    const options = readOptions(parsed.options)
    if (options.length === 0) return null
    return {
      from: value(parsed.from),
      to: value(parsed.to),
      departure: value(parsed.departure),
      source: value(parsed.source),
      options,
    }
  }, [raw])

  if (!data || !data.options) return <pre className="ds-card-fallback">{raw}</pre>

  return (
    <section className="ds-transit">
      <header className="ds-transit-head">
        <div className="ds-transit-ends">
          <span className="ds-transit-end">{pretty(data.from || '') || 'Start'}</span>
          <span className="ds-transit-arrow" aria-hidden="true">
            →
          </span>
          <span className="ds-transit-end">{pretty(data.to || '') || 'Destination'}</span>
        </div>
        {data.departure ? <p className="ds-transit-meta">Depart {data.departure}</p> : null}
      </header>

      <ol className="ds-transit-options">
        {data.options.map((option, index) => (
          <li className="ds-transit-option" key={`${option.minutes}-${index}`}>
            <div className="ds-transit-option-head">
              <span className="ds-transit-duration">
                {option.minutes ? `${option.minutes} min` : 'Route'}
              </span>
              {index === 0 ? <span className="ds-transit-chip">Fastest</span> : null}
              {option.fare ? <span className="ds-transit-fare">{option.currency || '$'}{option.fare}</span> : null}
            </div>
            <ol className="ds-transit-legs">
              {(option.legs || []).map((leg, legIndex) => (
                <li className="ds-transit-leg" key={`${leg.line}-${legIndex}`}>
                  <span
                    className="ds-transit-badge"
                    data-walk={leg.mode === 'walk' ? 'true' : undefined}
                    style={{ backgroundColor: legColour(leg) }}
                  >
                    {legBadge(leg)}
                  </span>
                  <span className="ds-transit-leg-body">
                    <span className="ds-transit-leg-title">{legTitle(leg)}</span>
                    <span className="ds-transit-leg-route">{legRoute(leg)}</span>
                  </span>
                  <span className="ds-transit-leg-time">{leg.minutes ? `${leg.minutes} min` : ''}</span>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>

      <p className="ds-transit-note">Times and fares from {data.source || 'OneMap'}.</p>
    </section>
  )
})
