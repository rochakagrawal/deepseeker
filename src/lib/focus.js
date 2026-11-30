/**
 * Focused reading: what a page returns when it is longer than the budget.
 *
 * The old reader kept the first N characters and wrote "… (truncated)". For a
 * long docs page that is navigation and headings, and the model then answered
 * from the wrong half of the document — or claimed a page "does not mention"
 * something that sat 9,000 characters in. This module does two things about
 * that:
 *
 *   1. With a question, it returns the passages that answer it, best passages
 *      first by score but document order preserved, so the model reads the
 *      right half instead of the first half.
 *   2. It always says how much of the page was actually examined, so an
 *      absence claim over an unread portion stays unverified rather than
 *      becoming a confident false negative.
 *
 * Pure functions, no network: this is the part of the reader that can be
 * tested without a provider or a database.
 */

/** Words that carry no meaning for scoring a page against a question. */
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "than", "that", "this",
  "these", "those", "for", "from", "with", "without", "about", "into", "over",
  "under", "how", "what", "when", "where", "which", "who", "why", "does", "did",
  "is", "are", "was", "were", "be", "been", "being", "can", "could", "will",
  "would", "should", "shall", "may", "might", "must", "not", "no", "yes", "do",
  "you", "your", "our", "their", "its", "it", "of", "on", "in", "to", "at", "by",
  "as", "up", "out", "so", "such", "there", "here", "more", "most", "some",
  "any", "all", "get", "has", "have", "had",
]);

/** Query words worth scoring a passage against. */
function queryTerms(query) {
  return String(query || "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .match(/[a-z0-9][a-z0-9'+.-]{1,}/g)
    ?.filter((word) => !STOPWORDS.has(word) && word.length >= 3) || [];
}

/**
 * Sentences from text that has no paragraph breaks. Some tiers return the page
 * as one enormous line, and packing that by sentence is the only way to select
 * from it at all.
 */
function sentences(text) {
  return String(text)
    .split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/)
    .map((piece) => piece.trim())
    .filter(Boolean);
}

/**
 * Reading passages: blocks near `target` characters, cut on paragraph breaks
 * when the text has them and on sentences when it does not. A passage is the
 * unit of selection, so it has to be small enough that picking one does not
 * drag two screens of unrelated text with it.
 */
export function passages(text, target = 420) {
  const blocks = String(text || "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  // Oversized blocks (tables, minified markdown, one-line pages) split again
  // by sentence, so no single unit can swallow the whole budget.
  const units = blocks.flatMap((block) =>
    block.length <= target * 2 ? [block] : sentences(block),
  );
  const out = [];
  let current = "";
  for (const unit of units) {
    if (current && current.length + unit.length + 1 > target * 1.5) {
      out.push(current);
      current = unit;
      continue;
    }
    current = current ? `${current}\n${unit}` : unit;
  }
  if (current) out.push(current);
  return out;
}

/**
 * Score passages against the question, BM25-shaped: rare terms count more,
 * and a long passage does not win just by containing a common word twice.
 */
export function rankPassages(parts, query) {
  const terms = queryTerms(query);
  if (terms.length === 0) return parts.map((_, index) => index);
  const counts = parts.map((part) => {
    const lower = ` ${part.toLowerCase().replace(/[^a-z0-9'+.\s-]/g, " ")} `;
    const hits = new Map();
    for (const term of terms) {
      const found = lower.split(term).length - 1;
      if (found > 0) hits.set(term, found);
    }
    return hits;
  });
  const total = parts.length;
  const average =
    parts.reduce((sum, part) => sum + part.length, 0) / Math.max(1, total);
  const documentFrequency = new Map();
  for (const hits of counts) for (const term of hits.keys()) {
    documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
  }
  const idf = (term) => Math.log(1 + total / (1 + (documentFrequency.get(term) || 0)));
  const K = 1.2;
  const B = 0.75;
  return counts
    .map((hits, index) => {
      let score = 0;
      const length = parts[index].length || 1;
      for (const [term, tf] of hits) {
        score +=
          (idf(term) * tf * (K + 1)) /
          (tf + K * (1 - B + (B * length) / Math.max(1, average)));
      }
      // The whole phrase landing together is worth more than its words apart.
      if (terms.length > 2) {
        const joined = parts[index].toLowerCase();
        if (terms.every((term) => joined.includes(term))) score *= 1.5;
      }
      return { index, score };
    })
    // Earlier wins a tie: document order is the reading order.
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.index);
}

/**
 * The passages that answer `query`, within `budget` characters.
 *
 * Returns `null` when the text already fits: then the caller has the whole
 * page and must not claim otherwise. The shape carries how much of the
 * document was examined, because that is what makes an absence claim honest.
 */
export function focusedReading(text, query, budget = 8600) {
  const source = String(text || "");
  if (source.length <= budget) return null;
  const parts = passages(source);
  const order = rankPassages(parts, query);
  const picked = [];
  let size = 0;
  for (const index of order) {
    const separator = picked.length > 0 ? 2 : 0;
    const room = budget - size - separator;
    if (room <= 0) break;
    const piece = parts[index].slice(0, room);
    picked.push({ index, text: piece });
    size += piece.length + separator;
    if (size >= budget) break;
  }
  picked.sort((a, b) => a.index - b.index);
  return {
    text: picked.map((entry) => entry.text).join("\n\n"),
    // Characters actually returned, not the document's length: the note is a
    // claim about what was examined, so it has to be measurable.
    read: size,
    total: source.length,
  };
}

/**
 * The honesty note that travels with a partial read. Nothing else in the
 * reader may imply the whole page was seen when it was not.
 */
export function readingNote(read, total, focused) {
  if (total <= 0 || read >= total) return "";
  const percent = Math.max(1, Math.round((read / total) * 100));
  return focused
    ? `[Showing the ${read.toLocaleString("en-US")} characters that best match the question — ${percent}% of this ${total.toLocaleString("en-US")}-character page. If something is not above, treat it as unverified rather than absent.]`
    : `[${read.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} characters read (${percent}%). If something is not above, treat it as unverified rather than absent.]`;
}
