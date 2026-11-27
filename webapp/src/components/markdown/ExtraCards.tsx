import { memo, useEffect, useMemo, useRef } from 'react'
import { useTheme } from '../../app/theme.js'
import { readCardJson } from './cardJson.js'
import { numberRepeatedCounters } from './statValues.js'

/**
 * The rest of the block library: compare, chart, timeline, gallery, stat,
 * callout, spec. Same contract as ```place / ```hours / ```flow — the engine
 * writes a fenced block with JSON, the client draws it, and anything that does
 * not parse falls back to a code block rather than a broken layout.
 */
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((item) => (text(item) ? [text(item) as string] : [])) : []

const image = (value: unknown): string | undefined => {
  const url = text(value)
  return url && /^https?:\/\//i.test(url) ? url : undefined
}

const Fallback = ({ value }: { value: string }) => <pre className="ds-card-fallback">{value}</pre>

/* ---------- compare: two subjects side by side ---------- */

type Side = { name: string; image?: string; tag?: string; facts: string[] }

const readSide = (value: unknown): Side | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const name = text(record.name)
  if (!name) return null
  return { name, image: image(record.image), tag: text(record.tag), facts: list(record.facts) }
}

export const CompareCard = memo(function CompareCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed) return null
    const left = readSide(parsed.left)
    const right = readSide(parsed.right)
    if (!left || !right) return null
    return { title: text(parsed.title), left, right, note: text(parsed.note) }
  }, [value])
  if (!data) return <Fallback value={value} />
  return (
    <section className="ds-compare">
      {data.title ? <h3 className="ds-compare-title">{data.title}</h3> : null}
      <div className="ds-compare-grid">
        {[data.left, data.right].map((side) => (
          <div className="ds-compare-side" key={side.name}>
            {side.image ? (
              <img
                className="ds-compare-image"
                src={side.image}
                alt={side.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={(event) => {
                  event.currentTarget.style.display = 'none'
                }}
              />
            ) : null}
            <p className="ds-compare-name">{side.name}</p>
            {side.tag ? <span className="ds-compare-tag">{side.tag}</span> : null}
            {side.facts.length > 0 ? (
              <ul className="ds-compare-facts">
                {side.facts.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </div>
      {data.note ? <p className="ds-compare-note">{data.note}</p> : null}
    </section>
  )
})

/* ---------- chart: real axes, compact labels, meaningful scale ---------- */

type ChartData = {
  title?: string
  unit: string
  labels: string[]
  values: number[]
  kind: 'line' | 'bar'
}

type ChartInstance = {
  setOption: (option: unknown) => void
  resize: () => void
  dispose: () => void
}

type ChartEngine = {
  init: (dom: HTMLElement, theme?: unknown, opts?: unknown) => ChartInstance
}

let chartEngine: Promise<ChartEngine> | null = null

/** Lazy-loaded: the full engine is paid for only when a chart is on screen. */
const loadChart = (): Promise<ChartEngine> => {
  chartEngine ??= import('echarts').then((module) => {
    // Rspack can expose a CommonJS bundle either as the module itself or as
    // its default export; on the wrong branch `.default` is undefined.
    const candidate = module as unknown as { default?: ChartEngine }
    return candidate.default || (module as unknown as ChartEngine)
  })
  return chartEngine
}

const compactUnit = (unit: string): string => {
  const normal = unit.toLowerCase().trim()
  if (normal.startsWith('million')) return 'M'
  if (normal.startsWith('billion')) return 'B'
  if (normal.startsWith('thousand')) return 'K'
  if (normal === '%' || normal === 'percent') return '%'
  return unit
}

const compactNumber = (value: number, unit: string): string => {
  const suffix = compactUnit(unit)
  const absolute = Math.abs(value)
  const number =
    absolute >= 1000
      ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
      : new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value)
  return suffix ? `${number}${suffix}` : number
}

const captionFor = (data: ChartData): string => {
  const first = data.values[0]
  const last = data.values[data.values.length - 1]
  if (!Number.isFinite(first) || !Number.isFinite(last) || data.values.length < 2) return ''
  const difference = last - first
  const percent = first !== 0 ? (difference / Math.abs(first)) * 100 : 0
  return `${data.labels[0]} → ${data.labels[data.labels.length - 1]}: ${compactNumber(difference, data.unit)} (${percent >= 0 ? '+' : ''}${percent.toFixed(1)}%)`
}

const readChart = (parsed: Record<string, unknown>): ChartData | null => {
  const labels = list(parsed.labels)
  const values = Array.isArray(parsed.values)
    ? parsed.values.flatMap((item) => (Number.isFinite(Number(item)) ? [Number(item)] : []))
    : []
  if (labels.length === 0 || values.length !== labels.length) return null
  return {
    title: text(parsed.title),
    unit: text(parsed.unit) ?? '',
    labels,
    values,
    kind: parsed.type === 'line' ? 'line' : 'bar',
  }
}

const EChart = memo(function EChart({ data }: { data: ChartData }) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<ChartInstance | null>(null)
  const theme = useTheme()
  const dark = theme === 'dark'

  useEffect(() => {
    let cancelled = false
    let observer: ResizeObserver | null = null
    let instance: ChartInstance | null = null
    void loadChart()
      .then((engine) => {
        if (cancelled || !host.current) return
        const computed = getComputedStyle(host.current)
        const ink = computed.getPropertyValue('--dsw-alias-label-primary').trim() || (dark ? '#e8e8e8' : '#222')
        const muted = computed.getPropertyValue('--dsw-alias-label-tertiary').trim() || (dark ? '#a8a8a8' : '#777')
        const grid = computed.getPropertyValue('--dsw-alias-border-l2').trim() || (dark ? '#3a3a3a' : '#e5e5e5')
        const accent = dark ? '#f0a46b' : '#d97a3b'

        const years = data.labels.length >= 3 && data.labels.every((label) => /^\d{4}$/.test(label))
        const range = Math.max(...data.values) - Math.min(...data.values)
        const magnitude = Math.max(...data.values.map(Math.abs), 1)
        const tinyRange = data.values.every((value) => value >= 0) && range / magnitude < 0.08
        const kind: 'line' | 'bar' = data.kind === 'line' || years || tinyRange ? 'line' : 'bar'
        const unit = compactUnit(data.unit)

        instance = engine.init(host.current, undefined, { renderer: 'canvas' })
        chart.current = instance
        const option: unknown = {
          animation: false,
          aria: { enabled: true },
          grid: { left: 10, right: 18, top: 34, bottom: 8, containLabel: true },
          tooltip: {
            trigger: 'axis',
            confine: true,
            backgroundColor: dark ? '#272727' : '#ffffff',
            borderColor: grid,
            textStyle: { color: ink },
            valueFormatter: (value: number) => compactNumber(Number(value), data.unit),
          },
          xAxis: {
            type: 'category',
            data: data.labels,
            boundaryGap: kind === 'bar',
            axisLine: { lineStyle: { color: grid } },
            axisTick: { show: false },
            axisLabel: { color: muted, fontSize: 11, hideOverlap: true },
          },
          yAxis: {
            type: 'value',
            // Non-zero scale for line charts: 4.03 and 4.21 must not render as
            // two identical bars. Bars keep the honest zero baseline.
            scale: kind === 'line',
            splitLine: { lineStyle: { color: grid, type: 'dashed', opacity: 0.6 } },
            axisLabel: {
              color: muted,
              fontSize: 10,
              formatter: (value: number) => compactNumber(value, unit),
            },
          },
          series: [
            {
              name: data.title || '',
              type: kind,
              data: data.values,
              smooth: false,
              symbol: 'circle',
              symbolSize: 6,
              lineStyle: { width: 2.5, color: accent },
              itemStyle: { color: accent, borderRadius: kind === 'bar' ? [5, 5, 0, 0] : 0 },
              areaStyle: kind === 'line' ? { color: accent, opacity: 0.1 } : undefined,
              barMaxWidth: 34,
              label: {
                show: true,
                position: 'top',
                color: ink,
                fontSize: 11,
                fontWeight: 600,
                formatter: (params: { value: number }) => compactNumber(params.value, data.unit),
              },
              emphasis: { focus: 'series' },
            },
          ],
        }
        instance.setOption(option)
        host.current?.querySelector('.ds-chart-loading')?.remove()
        observer = new ResizeObserver(() => instance?.resize())
        observer.observe(host.current)
      })
      .catch((error: unknown) => {
        if (!cancelled && host.current) {
          host.current.dataset.chartFailed = 'true'
          host.current.dataset.chartError = String((error as { message?: string })?.message || error)
        }
      })

    return () => {
      cancelled = true
      observer?.disconnect()
      instance?.dispose()
      chart.current = null
    }
  }, [data, dark])

  return (
    <div className="ds-chart-canvas" ref={host} role="img" aria-label={data.title || 'Chart'}>
      <span className="ds-chart-loading">Chart</span>
    </div>
  )
})

export const ChartCard = memo(function ChartCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    return parsed ? readChart(parsed) : null
  }, [value])
  if (!data) return <Fallback value={value} />
  const parsed = readCardJson(value) as Record<string, unknown> | null
  const caption = text(parsed?.caption) || captionFor(data)
  return (
    <figure className="ds-chart">
      {data.title ? <figcaption className="ds-chart-title">{data.title}</figcaption> : null}
      <EChart data={data} />
      {caption ? <p className="ds-chart-caption">{caption}</p> : null}
    </figure>
  )
})

/* ---------- timeline: dated events ---------- */

export const TimelineCard = memo(function TimelineCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed || !Array.isArray(parsed.events)) return null
    const events = parsed.events.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const record = entry as Record<string, unknown>
      const title = text(record.title)
      if (!title) return []
      return [{ date: text(record.date), title, detail: text(record.detail) }]
    })
    return events.length > 0 ? { title: text(parsed.title), events } : null
  }, [value])
  if (!data) return <Fallback value={value} />
  return (
    <section className="ds-timeline">
      {data.title ? <h3 className="ds-timeline-title">{data.title}</h3> : null}
      <ol className="ds-timeline-list">
        {data.events.map((event) => (
          <li key={`${event.date ?? ''}-${event.title}`}>
            {event.date ? <span className="ds-timeline-date">{event.date}</span> : null}
            <p className="ds-timeline-event">{event.title}</p>
            {event.detail ? <p className="ds-timeline-detail">{event.detail}</p> : null}
          </li>
        ))}
      </ol>
    </section>
  )
})

/* ---------- gallery: several photographs ---------- */

export const GalleryCard = memo(function GalleryCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed || !Array.isArray(parsed.images)) return null
    const images = parsed.images.flatMap((entry) => {
      if (typeof entry === 'string') {
        const url = image(entry)
        return url ? [{ url, caption: undefined }] : []
      }
      if (!entry || typeof entry !== 'object') return []
      const record = entry as Record<string, unknown>
      const url = image(record.url)
      return url ? [{ url, caption: text(record.caption) }] : []
    })
    return images.length > 0 ? { title: text(parsed.title), images: images.slice(0, 8) } : null
  }, [value])
  if (!data) return <Fallback value={value} />
  return (
    <section className="ds-gallery">
      {data.title ? <h3 className="ds-gallery-title">{data.title}</h3> : null}
      <div className="ds-gallery-grid">
        {data.images.map((entry) => (
          <figure key={entry.url}>
            <img
              src={entry.url}
              alt={entry.caption ?? ''}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(event) => {
                event.currentTarget.closest('figure')?.remove()
              }}
            />
            {entry.caption ? <figcaption>{entry.caption}</figcaption> : null}
          </figure>
        ))}
      </div>
    </section>
  )
})

/* ---------- stat: metric tiles ---------- */

export const StatCard = memo(function StatCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed || !Array.isArray(parsed.stats)) return null
    const stats = parsed.stats.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const record = entry as Record<string, unknown>
      const label = text(record.label)
      const value = text(record.value)
      if (!label || !value) return []
      return [{ label, value, delta: text(record.delta) }]
    })
    // "1 of 8" written into every item is a numbered list, not a measurement.
    return stats.length > 0
      ? { title: text(parsed.title), stats: numberRepeatedCounters(stats) }
      : null
  }, [value])
  if (!data) return <Fallback value={value} />
  return (
    <section className="ds-stats">
      {data.title ? <h3 className="ds-stats-title">{data.title}</h3> : null}
      <div className="ds-stats-grid">
        {data.stats.map((stat) => (
          <div className="ds-stat" key={stat.label}>
            <span className="ds-stat-value">{stat.value}</span>
            <span className="ds-stat-label">{stat.label}</span>
            {stat.delta ? <span className="ds-stat-delta">{stat.delta}</span> : null}
          </div>
        ))}
      </div>
    </section>
  )
})

/* ---------- callout: a tip, a warning, a note ---------- */

export const CalloutCard = memo(function CalloutCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed) return null
    const body = text(parsed.text)
    if (!body) return null
    const kind = parsed.kind === 'warning' || parsed.kind === 'tip' ? parsed.kind : 'note'
    return { title: text(parsed.title), body, kind }
  }, [value])
  if (!data) return <Fallback value={value} />
  const icon = data.kind === 'warning' ? '!' : data.kind === 'tip' ? '✓' : 'i'
  return (
    <aside className={`ds-callout ds-callout-${data.kind}`}>
      <span className="ds-callout-icon" aria-hidden>
        {icon}
      </span>
      <div>
        {data.title ? <p className="ds-callout-title">{data.title}</p> : null}
        <p className="ds-callout-text">{data.body}</p>
      </div>
    </aside>
  )
})

/* ---------- spec: key → value sheet ---------- */

export const SpecCard = memo(function SpecCard({ value }: { value: string }) {
  const data = useMemo(() => {
    const parsed = readCardJson(value)
    if (!parsed || !Array.isArray(parsed.rows)) return null
    const rows = parsed.rows.flatMap((row): Array<[string, string]> => {
      if (!Array.isArray(row) || row.length < 2) return []
      const label = text(row[0])
      const value = text(row[1])
      return label && value ? [[label, value]] : []
    })
    return rows.length > 0 ? { title: text(parsed.title), rows } : null
  }, [value])
  if (!data) return <Fallback value={value} />
  return (
    <section className="ds-spec">
      {data.title ? <h3 className="ds-spec-title">{data.title}</h3> : null}
      <dl className="ds-spec-rows">
        {data.rows.map(([label, value]) => (
          <div className="ds-spec-row" key={`${label}-${value}`}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
})

/**
 * A flight, drawn like a boarding card: the number and status first, the two
 * clocks, then the detail rows. The data comes from the flight tool, not from
 * the model's prose, so the card and the sentence cannot disagree.
 */
type FlightPort = {
  iata?: string
  city?: string
  time?: string
  kind?: string
  scheduled?: string
  terminal?: string
  gate?: string
  baggage?: string
}

type FlightCardData = {
  flight: string
  airline?: string
  status?: string
  date?: string
  from?: FlightPort
  to?: FlightPort
  aircraft?: string
  registration?: string
  delay?: number
  live?: { altitude?: string; speed?: string; heading?: string; position?: string; age?: string }
}

export const FlightCard = memo(function FlightCard({ value }: { value: string }) {
  const data = useMemo((): FlightCardData | null => {
    const parsed = readCardJson(value) as unknown as FlightCardData | null
    if (!parsed || typeof parsed.flight !== "string") return null
    return parsed
  }, [value])
  if (!data) return <Fallback value={value} />

  const status = String(data.status || "")
  const tone =
    status === "Landed"
      ? "landed"
      : status === "In the air" || status === "Departed"
        ? "air"
        : status === "On the ground"
          ? "ground"
          : "scheduled"
  const from = data.from || {}
  const to = data.to || {}
  const live = data.live || {}
  const code = String(data.flight).replace(/^([A-Z0-9]{2})(\d+)/, "$1 $2")

  const rows: Array<[string, string]> = []
  if (from.scheduled) rows.push(["Scheduled departure", `${from.scheduled}`])
  if (from.time && from.kind === "Actual") rows.push(["Actual departure", `${from.time}`])
  if (from.time && from.kind === "Estimated") rows.push(["Estimated departure", `${from.time}`])
  if (to.scheduled) rows.push(["Scheduled arrival", `${to.scheduled}`])
  if (to.time && to.kind === "Actual") rows.push(["Actual arrival", `${to.time}`])
  if (to.time && to.kind === "Estimated") rows.push(["Estimated arrival", `${to.time}`])
  if (data.aircraft) rows.push(["Aircraft", String(data.aircraft)])
  if (data.registration) rows.push(["Registration", String(data.registration)])
  if (to.baggage) rows.push(["Baggage belt", String(to.baggage)])
  if (live.altitude) rows.push(["Altitude", String(live.altitude)])
  if (live.speed) rows.push(["Ground speed", String(live.speed)])
  if (live.position) rows.push(["Position", String(live.position)])
  if (live.age) rows.push(["Fix age", String(live.age)])
  if (data.delay) rows.push(["Delayed", `${data.delay} min`])

  return (
    <section className="ds-flight">
      <header className="ds-flight-head">
        <h3 className="ds-flight-code">{code}</h3>
        <span className="ds-flight-badge" data-tone={tone}>
          {status}
        </span>
      </header>
      <p className="ds-flight-sub">
        {[data.airline, from.iata && to.iata ? `${from.iata} → ${to.iata}` : ""].filter(Boolean).join(" · ")}
      </p>
      {data.date ? <p className="ds-flight-date">{data.date}</p> : null}

      <div className="ds-flight-times">
        <div className="ds-flight-time">
          <div className="ds-flight-clock">{from.time || "--:--"}</div>
          <div className="ds-flight-port">{from.city || from.iata || "Departure"}</div>
          <div className="ds-flight-terminal">
            {[from.terminal ? `Terminal ${from.terminal}` : "", from.gate ? `Gate ${from.gate}` : ""]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div className="ds-flight-kind">
            {from.time ? `${from.kind}${from.scheduled && from.kind !== "Scheduled" ? ` · scheduled ${from.scheduled}` : ""}` : ""}
          </div>
        </div>
        <div className="ds-flight-time">
          <div className="ds-flight-clock">{to.time || "--:--"}</div>
          <div className="ds-flight-port">{to.city || to.iata || "Arrival"}</div>
          <div className="ds-flight-terminal">
            {[
              to.terminal ? `Terminal ${to.terminal}` : "",
              to.baggage ? `Belt ${to.baggage}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div className="ds-flight-kind">
            {to.time ? `${to.kind}${to.scheduled && to.kind !== "Scheduled" ? ` · scheduled ${to.scheduled}` : ""}` : ""}
          </div>
        </div>
      </div>

      {rows.length > 0 ? (
        <dl className="ds-flight-rows">
          {rows.map(([label, entry]) => (
            <div className="ds-flight-row" key={`${label}-${entry}`}>
              <dt>{label}</dt>
              <dd>{entry}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  )
})
