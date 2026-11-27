/**
 * The two pure parts of conversation search.
 *
 * They live here rather than inside the Worker so they can be tested with real
 * messages instead of by reading the route's source.
 */

/** Spelled-out numbers and punctuation do not narrow anything; words do. */
const MIN_WORD = 2;

/**
 * The words a query is made of.
 *
 * Split on anything that is not a letter or a digit: "android-unified" is two
 * words, and "what's" is one. Joining across punctuation would ask the database
 * for a string no message contains.
 */
export function searchWords(query, limit = 6) {
  return [
    ...new Set(
      String(query || "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length >= MIN_WORD),
    ),
  ].slice(0, limit);
}

/** A card fence or a run of spaces would make the snippet unreadable. */
const readable = (text) =>
  String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The line to show for a hit.
 *
 * The message holding the most of the query's words wins, and the most recent
 * wins among equals: that is the one the user remembers, not the greeting above
 * it. Returns null when no message contains a single word.
 */
export function conversationSnippet(messages, words) {
  if (!Array.isArray(messages) || words.length === 0) return null;
  let best = "";
  let bestScore = 0;
  for (const message of messages) {
    const content = typeof message?.content === "string" ? message.content : "";
    if (!content) continue;
    const lower = content.toLowerCase();
    let score = 0;
    for (const word of words) if (lower.includes(word)) score += 1;
    if (score >= bestScore) {
      best = content;
      bestScore = score;
    }
  }
  if (!best || bestScore === 0) return null;

  const plain = readable(best);
  const lower = plain.toLowerCase();
  // Centre on the earliest of the words, so the snippet starts where the
  // question's own word does rather than sixty characters before it.
  let at = -1;
  for (const word of words) {
    const found = lower.indexOf(word);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  if (at < 0) at = 0;
  const start = Math.max(0, at - 60);
  const before = (start > 0 ? "…" : "") + plain.slice(start, at);
  const match = plain.slice(at, at + 80);
  const after = plain.slice(at + 80, at + 220) + (plain.length > at + 220 ? "…" : "");
  return { before, match, after, score: bestScore };
}
