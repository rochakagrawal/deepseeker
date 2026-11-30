/**
 * The conversation as the model and the router see it.
 *
 * A turn's answer is prose, and prose loses the thing a follow-up needs most:
 * where it came from. "Which invitation do you mean?" cannot be answered from
 * a summary of the mailbox — it has to know the answer was read from the
 * mailbox. So each assistant message carries a short source note derived from
 * the tools that produced it, and this puts that note back into the context.
 *
 * The note is metadata, not content: it is added when the context is built and
 * never stored in the message itself.
 */

/** Keep the useful arguments; drop tokens, keys and page bodies. */
const ARG_KEYS = ["query", "queries", "pages", "deep", "focus", "objective", "message_id", "thread_id", "url", "flight", "base", "quote", "from", "to", "date", "max_results", "count"];

function compactArgs(args) {
  const out = {};
  for (const key of ARG_KEYS) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) out[key] = value.slice(0, 160);
    else if (Array.isArray(value)) out[key] = value.filter((entry) => typeof entry === "string").slice(0, 4).map((entry) => entry.slice(0, 120));
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

/**
 * Which source answered a turn, from the tools it ran.
 *
 * Order matters: a turn that searched the web and also read mail is a mail
 * turn for the purpose of "what was I just looking at".
 */
export function sourceOfTools(toolsUsed = []) {
  const used = (toolsUsed || []).filter((tool) => tool.ok !== false);
  const has = (pattern) => used.some((tool) => pattern.test(String(tool.name || "")));
  if (has(/^gmail_/)) return "gmail";
  if (has(/^calendar_/)) return "calendar";
  if (has(/^(research|web_search|read_url|firecrawl|deep_research)$/)) return "web";
  if (used.some((tool) => tool.name === "market")) return "market";
  return "";
}

const NOTE_DIGEST_CHARS = 1200;
const NOTE_DIGEST_TOTAL = 4500;

/**
 * The note appended to an assistant message in the next turn's context.
 *
 * The source and the lookups are always cheap. The digests — what the tools
 * actually returned — only travel with the most recent assistant turn: older
 * turns are already represented by the prose that was written from them.
 */
export function evidenceNote(evidence, { digests = false } = {}) {
  if (!evidence?.source) return "";
  const lookups = (evidence.lookups || [])
    .map((lookup) => `${lookup.name}(${JSON.stringify(compactArgs(lookup.args || {}))})`)
    .join(", ");
  const lines = [`[This turn's sources: ${evidence.source}${lookups ? `; lookups: ${lookups}` : ""}]`];
  if (digests && Array.isArray(evidence.digests) && evidence.digests.length > 0) {
    let budget = NOTE_DIGEST_TOTAL;
    const read = [];
    for (const entry of evidence.digests) {
      if (budget <= 0) break;
      const text = String(entry.digest || "").replace(/\s+/g, " ").trim().slice(0, NOTE_DIGEST_CHARS);
      if (!text) continue;
      budget -= text.length;
      read.push(`- ${entry.name}(${JSON.stringify(compactArgs(entry.args || {}))}) → ${text}`);
    }
    if (read.length > 0) lines.push(`[What it read:\n${read.join("\n")}]`);
  }
  return lines.join("\n");
}

function answerStateNote(answerState) {
  if (!answerState?.depth) return "";
  const structure = Array.isArray(answerState.structure) ? answerState.structure.filter(Boolean).join(", ") : "";
  return `[Previous answer shape: ${answerState.depth}${answerState.longForm ? ` ${answerState.longForm}` : ""}${answerState.targetWords ? `; target about ${answerState.targetWords} words` : ""}${structure ? `; sections: ${structure}` : ""}. A follow-up asking to expand or go deeper should keep or increase this depth.]`;
}

/** Messages for the model and the router: text, plus each turn's source. */
export function contextMessages(messages, { filter = true } = {}) {
  const kept = (Array.isArray(messages) ? messages : []).filter(
    (message) =>
      message &&
      (!filter ||
        ((message.role === "user" || message.role === "assistant") &&
          typeof message.content === "string")),
  );
  // Only the last answer needs its full digests; the turn before it is already
  // summarised by the prose it produced.
  const lastAssistant = kept.reduce(
    (at, message, index) => (message.role === "assistant" ? index : at),
    -1,
  );
  return kept.map((message, index) => {
    const note =
      message.role === "assistant"
        ? evidenceNote(message.evidence, { digests: index === lastAssistant })
        : "";
    const shape =
      message.role === "assistant" && index === lastAssistant ? answerStateNote(message.answerState) : "";
    const notes = [note, shape].filter(Boolean).join("\n");
    return {
      role: message.role,
      content: notes ? `${message.content}\n\n${notes}` : message.content,
    };
  });
}
