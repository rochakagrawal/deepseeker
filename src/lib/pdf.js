/**
 * PDF text extraction.
 *
 * unpdf ships a serverless build of PDF.js, so this runs in the Worker itself:
 * the document never leaves our own infrastructure (no third-party converter),
 * and the extracted text is stored at upload time like a .docx's.
 *
 * A scanned PDF has no text layer; this returns "" and the caller says so
 * instead of handing the model an empty page.
 */
import { extractText, getDocumentProxy } from "unpdf";

export async function pdfExtract(bytes, limit = 30_000) {
  try {
    const pdf = await getDocumentProxy(bytes);
    const { text } = await extractText(pdf, { mergePages: true });
    const clean = String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!clean) {
      // A scan has pages but no text layer; that is a different answer from a
      // broken file, and the user is told which one it is.
      return { text: "", reason: "no-text-layer" };
    }
    return {
      text:
        clean.length > limit
          ? `${clean.slice(0, limit)}\n\n[${clean.length - limit} more characters of this document were not included]`
          : clean,
      reason: "ok",
    };
  } catch {
    return { text: "", reason: "unreadable" };
  }
}

/** Text only: callers that do not care why an extraction failed. */
export async function pdfText(bytes, limit = 30_000) {
  return (await pdfExtract(bytes, limit)).text;
}
