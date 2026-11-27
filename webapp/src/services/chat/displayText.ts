/**
 * What the user actually wrote.
 *
 * The server appends facts about attachments to the user message so the model
 * still has them on later turns: the public URL of an image, the extracted text
 * of a document, or why a file could not be read. Those notes are for the model,
 * not for the bubble. A conversation imported from another device stores the
 * server's copy, which is why they used to appear as part of the question.
 */

const NOTE_PATTERNS: RegExp[] = [
  // A fact about an image, on its own line.
  /\n\nThe attached image "[^"]*" is available at https?:\/\/\S+\./g,
  // A file that could not be read.
  /\n\nAttached file "[^"]*": no text could be extracted[^\n]*/g,
  /\n\nAttached document: the upload record could not be found[^\n]*/g,
  /\n\nA document was referenced in this message, but no file was attached[^\n]*/g,
  // Document text blocks run to the end of the message.
  /\n\nThe attached document "[^"]*" contains:\n\n[\s\S]*$/,
  /\n\nThe attached scanned document "[^"]*" was read by OCR[^\n]*\n\n[\s\S]*$/,
];

export const displayUserText = (content: string): string => {
  if (!content) return "";
  let out = content;
  for (const pattern of NOTE_PATTERNS) out = out.replace(pattern, "");
  return out.trimEnd();
};

/**
 * The public URL tucked into an image note.
 *
 * Messages stored before the file metadata carried a URL still have the address
 * in their text, so an older imported picture can be made clickable without
 * re-uploading it.
 */
export const attachmentUrlFromText = (content: string): string | null => {
  const match = /The attached image "[^"]*" is available at (https?:\/\/\S+?)\.(?:\s|$)/.exec(content);
  return match ? match[1] : null;
};
