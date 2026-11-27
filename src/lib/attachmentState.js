/**
 * Is a document in this turn unreadable?
 *
 * The rule exists because "fill it up" as a follow-up used to be answered by
 * inventing the whole survey. Two cases carry it:
 *
 *   - the message being answered carries a file whose text could not be read;
 *   - the message is a short follow-up ("fill it up") and the previous turn
 *     was the unreadable one.
 *
 * It must be cleared by a readable file. The earlier version scanned the whole
 * conversation, so once *any* past message mentioned an unreadable attachment,
 * every short question in that chat kept the "do not fill in any document"
 * note — including turns where a perfectly readable survey was attached. That
 * is a sticky flag, and it is why a readable Word file was refused.
 */
export function isAttachmentUnreadable({ currentUnreadable = false, currentReadable = false, question = "", messages = [] } = {}) {
  if (currentUnreadable) return true;
  // A readable document now is the answer to any earlier "I could not read it".
  if (currentReadable) return false;
  // Pasted content lifts it too: once the text is in the conversation there is
  // something real to work from, which is why only short messages count.
  if (String(question || "").length >= 600) return false;
  const recent = (Array.isArray(messages) ? messages : []).slice(-6);
  return recent.some(
    (message) =>
      message?.role === "user" &&
      /no text could be extracted|could not be read|upload could not be found/i.test(
        String(message.content || ""),
      ),
  );
}
