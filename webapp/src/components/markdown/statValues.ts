export type StatValue = { label: string; value: string; delta?: string }

/** "1 of 8", "2 / 8", "3 of 8" — a counter, not a measurement. */
const COUNTER = /^\s*(\d+)\s*(?:of|\/)\s*(\d+)\s*$/i

/**
 * A model sometimes uses a stat card as a numbered list and writes the same
 * counter ("1 of 8") into every item, so the card reads "1 of 8, 1 of 8, 1 of 8".
 * When every value is the same counter, number them in order instead. Real
 * repeated measurements are left untouched.
 */
export const numberRepeatedCounters = (stats: StatValue[]): StatValue[] => {
  if (stats.length < 2) return stats
  const first = stats[0].value
  if (!stats.every((stat) => stat.value === first)) return stats
  const counter = first.match(COUNTER)
  if (!counter) return stats
  const total = Math.max(Number(counter[2]) || 0, stats.length)
  return stats.map((stat, index) => ({ ...stat, value: `${index + 1} of ${total}` }))
}
