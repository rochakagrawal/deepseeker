/** Fences the renderer draws as cards, rather than printing as code. */
const CARD_FENCES = new Set([
  'place', 'chart', 'timeline', 'spec', 'compare', 'gallery', 'stat', 'callout',
  'hours', 'map', 'transit', 'flight', 'infographic', 'architecture',
])

const usable = (lang: string, json: string): boolean => {
  if (lang && !CARD_FENCES.has(lang.toLowerCase())) return false
  try {
    JSON.parse(json)
    return true
  } catch {
    return false
  }
}

/**
 * Repair a card written on the fence line:
 *
 *   ```place {"name":"…"}
 *   ```
 *
 * and the one-line form ```` ```place {"name":"…"}``` ````. Markdown reads the
 * one-line form as an *inline code span*, and the other keeps the JSON as the
 * fence's info string, so the card JSON was printed as monospace text. Rewrite
 * both as a real fenced block with the JSON on its own line. Only lines whose
 * remainder is valid JSON are touched, so ordinary inline code is left alone.
 */
export const normalizeCardFences = (text: string): string => {
  const value = String(text || '')
  if (!value.includes('```')) return value
  const lines = value.split('\n')
  const out: string[] = []
  let changed = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const sameLine = line.match(/^(\s*)```([A-Za-z][\w-]*)?\s*(\{.*\})\s*```\s*$/)
    if (sameLine) {
      const [, indent, lang = '', json] = sameLine
      if (usable(lang, json)) {
        changed = true
        out.push(`${indent}\`\`\`${lang}`, `${indent}${json}`, `${indent}\`\`\``)
        continue
      }
    }
    // The JSON can sit on the opening fence line with the closing fence on the
    // next line, which is the other shape the model writes.
    const openLine = line.match(/^(\s*)```([A-Za-z][\w-]*)?\s*(\{.*\})\s*$/)
    if (openLine && /^\s*```\s*$/.test(lines[i + 1] || '')) {
      const [, indent, lang = '', json] = openLine
      if (usable(lang, json)) {
        changed = true
        out.push(`${indent}\`\`\`${lang}`, `${indent}${json}`, `${indent}\`\`\``)
        i += 1
        continue
      }
    }
    out.push(line)
  }
  return changed ? out.join('\n') : value
}
