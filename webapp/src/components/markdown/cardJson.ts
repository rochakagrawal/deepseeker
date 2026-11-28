/**
 * Read the JSON inside a ```place / ```hours / ```flow fence.
 *
 * Models are good at the shape and careless about the edges: a trailing comma,
 * a sentence before the object, or a fence that ends a character early. A
 * strict JSON.parse turns that into a raw code block, which is worse than a
 * slightly-forgiving parse — the card is a rendering of data the model already
 * produced, not a place to be pedantic.
 */
export const readCardJson = (value: string): Record<string, unknown> | null => {
  const text = String(value || '').trim()
  if (!text) return null
  const candidates: string[] = [text]
  // The first balanced {...} in the fence, when the model wrapped it in prose.
  const start = text.indexOf('{')
  if (start >= 0) {
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const char = text[index]
      if (inString) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') inString = false
        continue
      }
      if (char === '"') inString = true
      else if (char === '{') depth += 1
      else if (char === '}') {
        depth -= 1
        if (depth === 0) {
          candidates.push(text.slice(start, index + 1))
          break
        }
      }
    }
  }
  for (const candidate of candidates) {
    // A trailing comma is common; so is closing an array with a parenthesis
    // ("non-Singaporean")]). Both are cheap to repair, and a repair is far
    // better than showing the reader the model's JSON.
    const tidy = (value: string) => value.replace(/,\s*([}\]])/g, '$1').replace(/"\)/g, '"]')
    for (const form of [candidate, tidy(candidate)]) {
      try {
        const parsed = JSON.parse(form) as unknown
        if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
      } catch {
        // try the next form
      }
    }
  }
  return null
}
