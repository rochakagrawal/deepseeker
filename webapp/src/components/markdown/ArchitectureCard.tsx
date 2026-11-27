import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { readCardJson } from './cardJson.js'
import { useTheme } from '../../app/theme.js'
import { DiagramExportTools } from './DiagramExportTools.js'

/**
 * A layered architecture, drawn as SVG.
 *
 * This is the quality bar the chart set: rounded containers, a labelled layer,
 * a grid of cards and an arrow between layers. Data is structured; the layout
 * is ours, so it stays sharp and exports to PNG/PDF locally.
 */
type Item = { title: string; detail?: string }
type Layer = { name: string; items: Item[] }
type Data = { title?: string; subtitle?: string; layers: Layer[]; note?: string }

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const clamp = (value: string, max: number): string => {
  if (value.length <= max) return value
  const cut = value.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > 0 ? space : max).trimEnd()}…`
}

const readData = (raw: unknown): Data | null => {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const layers = Array.isArray(record.layers)
    ? record.layers.slice(0, 6).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const layer = entry as Record<string, unknown>
        const name = clamp(clean(layer.name), 40)
        const items = Array.isArray(layer.items)
          ? layer.items.slice(0, 8).flatMap((item) => {
              if (!item || typeof item !== 'object') return []
              const card = item as Record<string, unknown>
              const title = clamp(clean(card.title), 40)
              if (!title) return []
              return [{ title, detail: clamp(clean(card.detail), 90) || undefined }]
            })
          : []
        return name && items.length > 0 ? [{ name, items }] : []
      })
    : []
  if (layers.length === 0) return null
  return {
    title: clamp(clean(record.title), 90) || undefined,
    subtitle: clamp(clean(record.subtitle), 140) || undefined,
    layers,
    note: clamp(clean(record.note), 240) || undefined,
  }
}

const Fallback = { ink: '#1f2328', muted: '#6b7280', surface: '#f7f7f7', card: '#ffffff', border: '#d9d9d9', accent: '#d97a3b' }

const palette = () => {
  if (typeof window === 'undefined') return Fallback
  const css = getComputedStyle(document.body)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    ink: read('--dsw-alias-label-primary', Fallback.ink),
    muted: read('--dsw-alias-label-tertiary', Fallback.muted),
    surface: read('--dsw-alias-bg-layer-2', Fallback.surface),
    card: read('--dsw-alias-bg-layer-3', Fallback.card),
    border: read('--dsw-alias-border-l2', Fallback.border),
    accent: '#d97a3b',
  }
}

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
  kept[kept.length - 1] = `${kept[kept.length - 1].slice(0, Math.max(1, perLine - 1))}…`
  return kept
}

export const ArchitectureCard = memo(function ArchitectureCard({ value: raw }: { value: string }) {
  const theme = useTheme()
  const host = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const data = useMemo(() => readData(readCardJson(raw)), [raw])
  const colours = useMemo(() => palette(), [theme])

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

  if (!data) return <pre className="ds-card-fallback">{raw}</pre>

  const W = narrow ? 420 : 800
  const pad = narrow ? 18 : 30
  const columns = narrow ? 1 : 2
  const itemH = narrow ? 54 : 60
  const itemGap = 10
  const layerPad = narrow ? 12 : 16
  const headerH = narrow ? 30 : 34
  const titleLines = data.title ? wrap(data.title, 26, W - pad * 2, 2) : []
  const subtitleLines = data.subtitle ? wrap(data.subtitle, 14, W - pad * 2, 2) : []
  let y = 30 + titleLines.length * 30 + subtitleLines.length * 20 + 8

  const layers = data.layers.map((layer) => {
    const cols = Math.min(columns, layer.items.length)
    const rows = Math.ceil(layer.items.length / cols)
    const height = headerH + rows * itemH + (rows - 1) * itemGap + layerPad * 2
    const box = { layer, x: pad, y, width: W - pad * 2, height, cols, rows }
    y += height + 26
    return box
  })
  const noteTop = y - 26 + 6
  const height = (data.note ? noteTop + 78 : y + 8) + pad - 26

  return (
    <figure className="ds-infographic ds-architecture">
      <DiagramExportTools getSvg={() => host.current?.querySelector('svg') ?? null} />
      <div ref={host}>
        <svg
          viewBox={`0 0 ${W} ${height}`}
          width="100%"
          role="img"
          aria-label={data.title || 'Architecture'}
          xmlns="http://www.w3.org/2000/svg"
          style={{ display: 'block', borderRadius: 18 }}
        >
          <rect x="0" y="0" width={W} height={height} rx="18" fill={colours.surface} />

          {titleLines.map((line, index) => (
            <text key={line} x={pad} y={36 + index * 30} fill={colours.ink} fontSize="26" fontWeight="700" fontFamily="inherit">
              {line}
            </text>
          ))}
          {subtitleLines.map((line, index) => (
            <text
              key={line}
              x={pad}
              y={38 + titleLines.length * 30 + index * 20}
              fill={colours.muted}
              fontSize="14"
              fontFamily="inherit"
            >
              {line}
            </text>
          ))}

          {layers.map(({ layer, x, y: top, width, height: boxH, cols }, layerIndex) => {
            const innerW = width - layerPad * 2
            const cardW = (innerW - itemGap * (cols - 1)) / cols
            return (
              <g key={layer.name}>
                <rect x={x} y={top} width={width} height={boxH} rx="16" fill={colours.card} stroke={colours.border} />
                <text
                  x={x + layerPad}
                  y={top + (narrow ? 22 : 24)}
                  fill={colours.ink}
                  fontSize={narrow ? 12 : 13}
                  fontWeight="700"
                  letterSpacing="0.08em"
                  fontFamily="inherit"
                >
                  {layer.name.toUpperCase()}
                </text>
                {layer.items.map((item, index) => {
                  const col = index % cols
                  const row = Math.floor(index / cols)
                  const cx = x + layerPad + col * (cardW + itemGap)
                  const cy = top + headerH + layerPad - 6 + row * (itemH + itemGap)
                  return (
                    <g key={`${item.title}-${index}`}>
                      <rect x={cx} y={cy} width={cardW} height={itemH} rx="11" fill={colours.surface} stroke={colours.border} />
                      <text x={cx + 12} y={cy + 22} fill={colours.ink} fontSize={narrow ? 13 : 14.5} fontWeight="600" fontFamily="inherit">
                        {item.title}
                      </text>
                      {item.detail
                        ? wrap(item.detail, narrow ? 11 : 12, cardW - 24, 1).map((line, lineIndex) => (
                            <text
                              key={line}
                              x={cx + 12}
                              y={cy + 40 + lineIndex * 13}
                              fill={colours.muted}
                              fontSize={narrow ? 11 : 12}
                              fontFamily="inherit"
                            >
                              {line}
                            </text>
                          ))
                        : null}
                    </g>
                  )
                })}
                {layerIndex < layers.length - 1 ? (
                  <g>
                    <line
                      x1={W / 2}
                      y1={top + boxH + 4}
                      x2={W / 2}
                      y2={top + boxH + 20}
                      stroke={colours.muted}
                      strokeWidth="1.6"
                    />
                    <path
                      d={`M ${W / 2 - 5} ${top + boxH + 15} L ${W / 2} ${top + boxH + 22} L ${W / 2 + 5} ${top + boxH + 15}`}
                      fill="none"
                      stroke={colours.muted}
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                ) : null}
              </g>
            )
          })}

          {data.note ? (
            <g>
              <rect x={pad} y={noteTop} width={W - pad * 2} height="64" rx="12" fill={colours.card} stroke={colours.border} />
              <rect x={pad} y={noteTop} width="3.5" height="64" rx="2" fill={colours.accent} />
              {wrap(data.note, 13, W - pad * 2 - 32, 2).map((line, index) => (
                <text key={line} x={pad + 18} y={noteTop + 26 + index * 18} fill={colours.ink} fontSize="13" fontFamily="inherit">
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
