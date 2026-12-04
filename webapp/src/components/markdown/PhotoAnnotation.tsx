import { readCardJson } from './cardJson.js'

export function PhotoAnnotation({ value }: { value: string }) {
  const payload = readCardJson(value)
  const image = payload?.image
  if (typeof image !== 'string' || !/^\/media\/[a-z0-9_-]+\.(?:jpe?g|png|webp|gif|avif|heic)$/i.test(image)) return null
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
  const marks = Array.isArray(payload?.marks) ? payload.marks.slice(0, 6).flatMap((mark) => {
    if (!['circle', 'arrow', 'label'].includes(mark?.kind) || !valid(mark.x) || !valid(mark.y)) return []
    return [{ kind: mark.kind, x: mark.x, y: mark.y, label: typeof mark.label === 'string' ? mark.label.slice(0, 64) : '' }]
  }) : []
  if (!marks.length) return null

  return (
    <figure className="ds-photo-annotation">
      <div className="ds-photo-annotation-image">
        <img src={image} alt="Original photo with locations marked" loading="lazy" />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {marks.map((mark, index) => {
            const x = mark.x * 100
            const y = mark.y * 100
            const offset = x > 50 ? -1 : 1
            return mark.kind === 'arrow' ? (
              <path key={index} d={`M ${x + 8 * offset} ${y < 8 ? y + 7 : y - 7} L ${x} ${y} M ${x + offset * 4} ${y} L ${x} ${y} L ${x + offset} ${y < 8 ? y + 4 : y - 4}`} />
            ) : mark.kind === 'circle' ? <circle key={index} cx={x} cy={y} r="2.8" /> : null
          })}
        </svg>
        {marks.map((mark, index) => mark.label ? (
          <span className="ds-photo-annotation-label" key={index} style={{
            left: `${Math.max(9, Math.min(91, mark.x * 100))}%`,
            top: `${Math.max(4, Math.min(94, mark.y * 100 + 4))}%`,
          }}>{mark.label}</span>
        ) : null)}
      </div>
      <figcaption>
        {marks.map(({ label }) => label).filter(Boolean).join(' · ')}{' '}
        <a href={image} target="_blank" rel="noreferrer">Open original photo</a>
      </figcaption>
    </figure>
  )
}
