/**
 * Context compaction.
 *
 * A long conversation eventually costs more than it is worth: every turn sends
 * the whole history, so prompt tokens grow with the chat and the model starts
 * losing the thread in a wall of old messages. ChatGPT solves this by folding
 * old turns into a summary; this is the same idea, smaller.
 *
 * The full history stays in the database — nothing is deleted, and reopening a
 * chat still shows every message. Only what is sent to the model is compacted:
 * a summary of the older turns, plus the most recent ones verbatim.
 */

export const SUMMARY_AFTER = 30;
export const SUMMARY_KEEP = 20;

export function summaryKey(owner, conversationId) {
  return `context_summary:${owner || ""}:${conversationId}`;
}

/**
 * Fold everything before the last `keep` messages into `previous`, using the
 * cheap model. Returns the new summary, or "" when the call fails.
 */
export async function foldSummary({ previous, messages, callModel, keep = SUMMARY_KEEP }) {
  if (!Array.isArray(messages) || messages.length <= keep) return "";
  const cut = messages.length - keep;
  const chunk = messages.slice(0, cut);
  if (chunk.length === 0) return previous || "";
  const transcript = chunk
    .map((message) => `${message.role === "assistant" ? "Assistant" : "User"}: ${String(message.content || "").slice(0, 1200)}`)
    .join("\n\n");
  try {
    const result = await callModel({
      systemPrompt:
        "You compress a chat for its own future context. Keep every decision, fact, name, number, preference and open question; drop pleasantries and repetition. Write plain prose, at most 250 words. Do not add commentary.",
      messages: [
        {
          role: "user",
          content: `${previous ? `Summary so far:\n${previous}\n\n` : ""}Conversation to fold in:\n${transcript}`,
        },
      ],
    });
    return String(result?.text || "").trim();
  } catch {
    return previous || "";
  }
}
