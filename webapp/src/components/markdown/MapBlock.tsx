import { memo, useMemo } from 'react'

/**
 * 引擎写进回答里的 ```map 块：`lat, lon, 标签, zoom`。
 *
 * 地图由客户端画，模型从不写坐标，所以语法再错也不会丢地图。这里直接嵌
 * OpenStreetMap 的只读视图（无需 API key），并把整块标成 data-copy-strip：
 * 复制回答时不会把 iframe 或坐标带进剪贴板。
 */
export const MapBlock = memo(function MapBlock({ value }: { value: string }) {
  const point = useMemo(() => {
    const parts = String(value || '')
      .trim()
      .split('\n')[0]
      .split(',')
      .map((part) => part.trim())
    const lat = Number(parts[0])
    const lon = Number(parts[1])
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    let label = parts.slice(2).join(', ')
    let zoom = 6
    // Zoom is the trailing numeric field; the label may itself contain commas.
    if (parts.length > 2 && /^\d+(?:\.\d+)?$/.test(parts[parts.length - 1])) {
      zoom = Math.min(Math.max(Number(parts[parts.length - 1]), 2), 15)
      label = parts.slice(2, -1).join(', ')
    }
    // A square-ish window: longitude shrinks towards the poles.
    const latSpan = 180 / 2 ** zoom
    const lonSpan = latSpan / Math.max(Math.cos((lat * Math.PI) / 180), 0.2)
    const bbox = [lon - lonSpan, lat - latSpan, lon + lonSpan, lat + latSpan]
      .map((n) => n.toFixed(4))
      .join(',')
    return {
      label,
      src: `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat.toFixed(4)},${lon.toFixed(4)}`,
      link: `https://www.openstreetmap.org/?mlat=${lat.toFixed(4)}&mlon=${lon.toFixed(4)}#map=${zoom}/${lat.toFixed(4)}/${lon.toFixed(4)}`,
    }
  }, [value])

  if (!point) {
    return null
  }

  return (
    <figure className="ds-map" data-copy-strip>
      <iframe
        className="ds-map-frame"
        title={point.label || 'Map'}
        src={point.src}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
      <figcaption className="ds-map-caption">
        <span>{point.label}</span>
        <a href={point.link} target="_blank" rel="noreferrer">
          OpenStreetMap
        </a>
      </figcaption>
    </figure>
  )
})
