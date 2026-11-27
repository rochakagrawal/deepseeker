/**
 * What card is this JSON, if any?
 *
 * A model sometimes wraps card data in a ```text fence, or leaves an engine
 * marker in the body. The renderer uses this to draw the card anyway instead of
 * printing raw JSON as prose.
 */
export type CardKind =
  | 'transit'
  | 'flight'
  | 'chart'
  | 'architecture'
  | 'infographic'
  | 'place'
  | 'gallery'
  | 'spec'
  | 'compare'
  | 'timeline'
  | 'stat'
  | 'callout'

export function cardKind(value: string): CardKind | null {
  const body = String(value || '')
    .replace(/^(?:TRANSITBLOCK|FLIGHTBLOCK|MAPBLOCK|SPECBLOCK):\s*/m, '')
    .trim()
  if (!body.startsWith('{')) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(body) as Record<string, unknown>
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  if (typeof parsed.flight === 'string') return 'flight'
  if (parsed.from && parsed.to && Array.isArray(parsed.options)) return 'transit'
  if (Array.isArray(parsed.layers)) return 'architecture'
  if (Array.isArray(parsed.steps) && (parsed.hero || parsed.title)) return 'infographic'
  if (Array.isArray(parsed.labels) && Array.isArray(parsed.values)) return 'chart'
  if (typeof parsed.name === 'string' && (Array.isArray(parsed.facts) || parsed.image)) return 'place'
  if (Array.isArray(parsed.images)) return 'gallery'
  if (Array.isArray(parsed.rows)) return 'spec'
  if (parsed.left && parsed.right) return 'compare'
  if (Array.isArray(parsed.events)) return 'timeline'
  if (Array.isArray(parsed.stats)) return 'stat'
  if (parsed.kind && parsed.text) return 'callout'
  return null
}
