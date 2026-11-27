import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { readCardJson } from './cardJson.js'
import { useTheme } from '../../app/theme.js'
import { DiagramExportTools } from './DiagramExportTools.js'

/**
 * A designed one-pager, drawn as SVG.
 *
 * The chart card got its quality from a real engine; this gets it from layout:
 * a headline number, a row of steps with icons, and one takeaway. SVG is the
 * format because it stays sharp at any width and the app already exports SVG to
 * PNG and PDF locally, with no server.
 */
type Step = { icon?: string; title: string; detail?: string }

type InfographicData = {
  title?: string
  subtitle?: string
  hero?: { value: string; label?: string; detail?: string }
  steps: Step[]
  note?: string
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** Cut on a word boundary, with an ellipsis: a cap must not lop off a word. */
const clamp = (value: string, max: number): string => {
  const clean = value.trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > 0 ? space : max).trimEnd()}…`
}

const readData = (raw: unknown): InfographicData | null => {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const steps = Array.isArray(record.steps)
    ? record.steps
        .slice(0, 4)
        .flatMap((entry) => {
          if (!entry || typeof entry !== 'object') return []
          const step = entry as Record<string, unknown>
          const title = clamp(text(step.title), 40)
          if (!title) return []
          return [{ icon: text(step.icon), title, detail: clamp(text(step.detail), 160) }]
        })
    : []
  if (steps.length === 0) return null
  const hero = record.hero && typeof record.hero === 'object' ? (record.hero as Record<string, unknown>) : null
  const heroValue = clamp(text(hero?.value), 16)
  return {
    title: clamp(text(record.title), 90) || undefined,
    subtitle: clamp(text(record.subtitle), 140) || undefined,
    hero: heroValue
      ? {
          value: heroValue,
          label: clamp(text(hero?.label), 60) || undefined,
          detail: clamp(text(hero?.detail), 140) || undefined,
        }
      : undefined,
    steps,
    note: clamp(text(record.note), 240) || undefined,
  }
}

const FALLBACK = {
  ink: '#1f2328',
  muted: '#6b7280',
  surface: '#f7f7f7',
  card: '#ffffff',
  border: '#d9d9d9',
  accent: '#d97a3b',
  note: '#fdf1e6',
}

const readColours = () => {
  if (typeof window === 'undefined') return FALLBACK
  const css = getComputedStyle(document.body)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    ink: read('--dsw-alias-label-primary', FALLBACK.ink),
    muted: read('--dsw-alias-label-tertiary', FALLBACK.muted),
    surface: read('--dsw-alias-bg-layer-2', FALLBACK.surface),
    card: read('--dsw-alias-bg-layer-3', '#ffffff'),
    border: read('--dsw-alias-border-l2', FALLBACK.border),
    accent: '#d97a3b',
    note: read('--dsw-alias-bg-layer-3', FALLBACK.note),
  }
}

/** Character-budget wrapping: enough for short card text, no measurement API. */
const wrap = (value: string, size: number, width: number, maxLines: number): string[] => {
  const perLine = Math.max(8, Math.floor(width / (size * 0.54)))
  const lines: string[] = []
  let current = ''
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (!current) current = word
    else if (`${current} ${word}`.length <= perLine) current = `${current} ${word}`
    else {
      lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  const last = kept[kept.length - 1]
  kept[kept.length - 1] = `${last.slice(0, Math.max(1, perLine - 1))}…`
  return kept
}

type IconName =
  | 'database'
  | 'cloud'
  | 'layers'
  | 'bolt'
  | 'chart'
  | 'shield'
  | 'server'
  | 'users'
  | 'check'
  | 'route'
  | 'key'
  | 'spark'

const iconFor = (value: string): IconName => {
  const name = value.toLowerCase().replace(/[^a-z]/g, '')
  if (/data|store|bucket|s3/.test(name)) return 'database'
  if (/cloud|azure|aws|gcp/.test(name)) return 'cloud'
  if (/layer|delta|table/.test(name)) return 'layers'
  if (/bolt|fast|power|energy/.test(name)) return 'bolt'
  if (/chart|report|bi|analytic/.test(name)) return 'chart'
  if (/shield|secur|govern|trust/.test(name)) return 'shield'
  if (/server|compute|worker|engine/.test(name)) return 'server'
  if (/user|team|people|person/.test(name)) return 'users'
  if (/check|done|ok|valid/.test(name)) return 'check'
  if (/route|flow|pipe|path/.test(name)) return 'route'
  if (/key|auth|token|credential/.test(name)) return 'key'
  return 'spark'
}

const Icon = ({ name, x, y, colour }: { name: IconName; x: number; y: number; colour: string }) => {
  const common = {
    fill: 'none',
    stroke: colour,
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  return (
    <g transform={`translate(${x} ${y})`} {...common}>
      {name === 'database' ? (
        <>
          <ellipse cx="12" cy="5.5" rx="7.5" ry="3" />
          <path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6" />
          <path d="M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6" />
        </>
      ) : null}
      {name === 'cloud' ? (
        <path d="M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.2 9.4 4.5 4.5 0 0 0 7 18Z" />
      ) : null}
      {name === 'layers' ? (
        <>
          <path d="m12 3 8.5 4.7L12 12.4 3.5 7.7 12 3Z" />
          <path d="m4 12 8 4.4 8-4.4" />
          <path d="m4 16.2 8 4.4 8-4.4" />
        </>
      ) : null}
      {name === 'bolt' ? <path d="M13 2 5 13h5.5L10 22l8-11h-5.5L13 2Z" /> : null}
      {name === 'chart' ? (
        <>
          <path d="M4 20V10" />
          <path d="M10 20V4" />
          <path d="M16 20v-7" />
          <path d="M22 20H2" />
        </>
      ) : null}
      {name === 'shield' ? (
        <>
          <path d="M12 3 5 6v5.2c0 4.4 3 7.9 7 9.8 4-1.9 7-5.4 7-9.8V6l-7-3Z" />
          <path d="m9 12 2 2 4-4" />
        </>
      ) : null}
      {name === 'server' ? (
        <>
          <rect x="4" y="4" width="16" height="7" rx="2" />
          <rect x="4" y="13" width="16" height="7" rx="2" />
          <path d="M8 7.5h.01M8 16.5h.01" />
        </>
      ) : null}
      {name === 'users' ? (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3 20c0-3 2.7-5 6-5s6 2 6 5" />
          <path d="M16 5a3 3 0 0 1 0 6" />
          <path d="M18.5 20c0-2.4-1-4.2-3-5" />
        </>
      ) : null}
      {name === 'check' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 3 3 5-6" />
        </>
      ) : null}
      {name === 'route' ? (
        <>
          <circle cx="6" cy="6" r="2" />
          <circle cx="18" cy="18" r="2" />
          <path d="M8 6h6a4 4 0 0 1 0 8H8a2 2 0 0 0 0 4h8" />
        </>
      ) : null}
      {name === 'key' ? (
        <>
          <circle cx="8" cy="8" r="4" />
          <path d="m11 11 9 9" />
          <path d="m16 16 2-2" />
        </>
      ) : null}
      {name === 'spark' ? <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" /> : null}
    </g>
  )
}

export const InfographicCard = memo(function InfographicCard({ value: raw }: { value: string }) {
  const theme = useTheme()
  // Container width, not viewport: the card also goes narrow in a split view.
  const [narrow, setNarrow] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const data = useMemo(() => readData(readCardJson(raw)), [raw])

  useEffect(() => {
    const node = host.current
    if (!node) return
    const measure = () => {
      const width = node.getBoundingClientRect().width
      if (width > 0) setNarrow(width < 520)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const colours = useMemo(() => readColours(), [theme])
  if (!data) return <pre className="ds-card-fallback">{raw}</pre>

  const W = narrow ? 420 : 800
  const pad = narrow ? 20 : 32
  const gap = 12
  // Four cards across an 800px page gives each 175px and cuts every title.
  // Two rows of two keeps the text whole; three or fewer stay on one row.
  const columns = narrow ? 1 : data.steps.length <= 3 ? data.steps.length : 2
  const rows = Math.ceil(data.steps.length / columns)
  const cardH = narrow ? 92 : 176
  const stepGap = narrow ? 10 : 12
  const noteH = narrow ? 96 : 84
  const stepWidth = narrow
    ? W - pad * 2
    : (W - pad * 2 - gap * (columns - 1)) / columns

  const titleLines = data.title ? wrap(data.title, 26, W - pad * 2, 2) : []
  const subtitleLines = data.subtitle ? wrap(data.subtitle, 14, W - pad * 2, 2) : []
  const headerBottom = 34 + titleLines.length * 30 + subtitleLines.length * 20
  const heroTop = headerBottom + 6
  const stepsTop = (data.hero ? heroTop + (narrow ? 132 : 106) : headerBottom + 10) + 12
  const stepsHeight = rows * cardH + (rows - 1) * stepGap
  const noteTop = stepsTop + stepsHeight + 18
  const height = (data.note ? noteTop + noteH : stepsTop + stepsHeight) + pad

  return (
    <figure className="ds-infographic">
      <DiagramExportTools getSvg={() => host.current?.querySelector('svg') ?? null} />
      <div ref={host}>
        <svg
          viewBox={`0 0 ${W} ${height}`}
          width="100%"
          role="img"
          aria-label={data.title || 'Infographic'}
          xmlns="http://www.w3.org/2000/svg"
          style={{ display: 'block', borderRadius: 18 }}
        >
          <rect x="0" y="0" width={W} height={height} rx="18" fill={colours.surface} />

          {titleLines.map((line, index) => (
            <text
              key={line}
              x={pad}
              y={38 + index * 30}
              fill={colours.ink}
              fontSize="26"
              fontWeight="700"
              fontFamily="inherit"
            >
              {line}
            </text>
          ))}
          {subtitleLines.map((line, index) => (
            <text
              key={line}
              x={pad}
              y={40 + titleLines.length * 30 + index * 20}
              fill={colours.muted}
              fontSize="14"
              fontFamily="inherit"
            >
              {line}
            </text>
          ))}

          {data.hero ? (
            <g>
              <text x={pad} y={heroTop + 58} fill={colours.accent} fontSize={narrow ? 44 : 54} fontWeight="750" fontFamily="inherit">
                {data.hero.value}
              </text>
              <text x={pad + (narrow ? 132 : 190)} y={heroTop + 30} fill={colours.ink} fontSize={narrow ? 14 : 16} fontWeight="650" fontFamily="inherit">
                {data.hero.label || ''}
              </text>
              {wrap(
                data.hero.detail || '',
                12.5,
                narrow ? W - pad * 2 : W - pad * 2 - 190,
                3,
              ).map((line, index) => (
                <text
                  key={line}
                  x={narrow ? pad : pad + 190}
                  y={narrow ? heroTop + 82 + index * 15 : heroTop + 52 + index * 16}
                  fill={colours.muted}
                  fontSize="12.5"
                  fontFamily="inherit"
                >
                  {line}
                </text>
              ))}
            </g>
          ) : null}

          {data.steps.map((step, index) => {
            const column = index % columns
            const row = Math.floor(index / columns)
            const x = pad + column * (stepWidth + gap)
            const y = stepsTop + row * (cardH + stepGap)
            const iconSize = narrow ? 32 : 38
            const iconPad = narrow ? 14 : 16
            const textX = narrow ? x + 58 : x + 16
            const detailWidth = narrow ? stepWidth - 72 : stepWidth - 32
            return (
              <g key={`${step.title}-${index}`}>
                <rect x={x} y={y} width={stepWidth} height={cardH} rx="16" fill={colours.card} stroke={colours.border} strokeWidth="1" />
                <rect x={x + iconPad} y={y + iconPad} width={iconSize} height={iconSize} rx="10" fill={colours.accent} fillOpacity="0.13" />
                <g transform={`translate(${x + iconPad + 5} ${y + iconPad + 5}) scale(${iconSize / 28})`}>
                  <Icon name={iconFor(step.icon || step.title)} x={0} y={0} colour={colours.accent} />
                </g>
                {(narrow
                  ? wrap(step.title, 14, stepWidth - 72, 1)
                  : wrap(step.title, 15, stepWidth - 32, 2)
                ).map((line, lineIndex) => (
                  <text
                    key={`${line}-${lineIndex}`}
                    x={textX}
                    y={(narrow ? y + 34 : y + 82) + lineIndex * (narrow ? 14 : 16)}
                    fill={colours.ink}
                    fontSize={narrow ? 14 : 15}
                    fontWeight="650"
                    fontFamily="inherit"
                  >
                    {line}
                  </text>
                ))}
                {(step.detail ? wrap(step.detail, narrow ? 12 : 12.5, detailWidth, narrow ? 2 : 3) : []).map((line, lineIndex) => (
                  <text
                    key={line}
                    x={textX}
                    y={(narrow ? y + 52 : y + 120) + lineIndex * (narrow ? 14 : 15)}
                    fill={colours.muted}
                    fontSize={narrow ? 12 : 12.5}
                    fontFamily="inherit"
                  >
                    {line}
                  </text>
                ))}
              </g>
            )
          })}

          {data.note ? (
            <g>
              <rect x={pad} y={noteTop} width={W - pad * 2} height={noteH} rx="12" fill={colours.note} stroke={colours.border} />
              <rect x={pad} y={noteTop} width="3.5" height={noteH} rx="2" fill={colours.accent} />
              {wrap(data.note, 13, W - pad * 2 - 32, narrow ? 4 : 3).map((line, index) => (
                <text
                  key={line}
                  x={pad + 18}
                  y={noteTop + 28 + index * 18}
                  fill={colours.ink}
                  fontSize="13"
                  fontFamily="inherit"
                >
                  {line}
                </text>
              ))}
            </g>
          ) : null}
        </svg>
      </div>
    </figure>
  )
})
