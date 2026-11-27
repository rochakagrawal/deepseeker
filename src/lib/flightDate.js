/**
 * Which day a flight question means.
 *
 * "How about tomorrow" arrives with no flight number and no date; both have to
 * come from the conversation. The router carries the number, and this decides
 * the date from the words, in Singapore time, so the tool asks the provider for
 * the right day instead of answering today's rotation again.
 */

export const sgtToday = (now = Date.now()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date(now));

export function flightDateFor(question, now = Date.now()) {
  const text = String(question || "").toLowerCase();
  const today = sgtToday(now);
  if (/\btomorrow\b|\bnext day\b/.test(text)) {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  }
  return today;
}

/** "AI 2381", "SQ322", "AIC2381": two or three letters, then the number. */
export function flightNumberFrom(text) {
  const match = /\b([A-Z]{2,3}\s?\d{1,4})\b/i.exec(String(text || "").toUpperCase());
  return match ? match[1].replace(/\s+/g, "") : "";
}

/**
 * The flight a follow-up is about: named in the question, or the last one
 * named in the conversation. "How about tomorrow" carries neither.
 */
export function lastFlightNumber(question, messages = []) {
  const direct = flightNumberFrom(question);
  if (direct) return direct;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const found = flightNumberFrom(messages[index]?.content || "");
    if (found) return found;
  }
  return "";
}

/**
 * A flight question the router must not wave away.
 *
 * "Track AI 2381" was once answered with "I don't have live flight tracking
 * here", because the router returned none. A flight number plus a tracking word
 * is enough evidence to run the tool even when the router fails.
 */
export function flightIntent(text) {
  const value = String(text || "");
  if (!/\b(track|where is|status|airborne|in the air|landed|land|depart|departure|gate|terminal|delay)\b/i.test(value)) {
    return "";
  }
  return flightNumberFrom(value);
}

/**
 * A short follow-up about the flight just discussed.
 *
 * "How about for tomorrow" carries no number and no noun; the only thing that
 * makes it a flight question is the previous turn. The router sent it to memory
 * once and the model then said it had no flight lookup. This check is narrow on
 * purpose: short question, a day or tracking word, and a flight number in the
 * last few messages.
 */
export function flightFollowUp(question, messages = []) {
  const text = String(question || "");
  if (!text.trim() || text.length > 90) return "";
  if (!/\b(tomorrow|today|tonight|next day|gate|terminal|delay|land|landed|depart|departed)\b/i.test(text)) {
    return "";
  }
  const recent = (Array.isArray(messages) ? messages : []).slice(-3);
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const found = flightNumberFrom(recent[index]?.content || "");
    if (found) return found;
  }
  return "";
}
