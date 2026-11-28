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
const ARG_KEYS = ["query", "message_id", "thread_id", "url", "flight", "base", "quote", "max_results", "count"];

function compactArgs(args) {
  const out = {};
  for (const key of ARG_KEYS) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) out[key] = value.slice(0, 160);
    else if (typeof value === "number") out[key] = value;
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

/** The note appended to an assistant message in the next turn's context. */
export function evidenceNote(evidence) {
  if (!evidence?.source) return "";
  const lookups = (evidence.lookups || [])
    .map((lookup) => `${lookup.name}(${JSON.stringify(compactArgs(lookup.args || {}))})`)
    .join(", ");
  return `[This turn's sources: ${evidence.source}${lookups ? `; lookups: ${lookups}` : ""}]`;
}

/** Messages for the model and the router: text, plus each turn's source. */
export function contextMessages(messages, { filter = true } = {}) {
  return (Array.isArray(messages) ? messages : [])
    .filter(
      (message) =>
        message &&
        (!filter ||
          ((message.role === "user" || message.role === "assistant") &&
            typeof message.content === "string")),
    )
    .map((message) => {
      const note = message.role === "assistant" ? evidenceNote(message.evidence) : "";
      return {
        role: message.role,
        content: note ? `${message.content}\n\n${note}` : message.content,
      };
    });
}
