/**
 * OCR for scanned PDFs, on the free plan.
 *
 * The pages are already pictures inside the PDF, so this lifts the JPEGs out
 * and asks a vision model to transcribe each one. No browser, no paid OCR API.
 *
 * Two rules keep it honest:
 *  - the text is labelled as OCR everywhere it is used, because a vision model
 *    can misread a stamp, a handwritten figure or a decimal point;
 *  - there is a hard daily page cap, so a long scan cannot spend the whole
 *    Workers AI allowance without anybody noticing.
 */
import { pdfJpegImages } from "./pdfImages.js";

/**
 * The model that reads the page picture.
 *
 * Moondream advertises OCR but returns an empty object through this binding,
 * and Llama 3.2 vision requires accepting Meta's licence before it answers.
 * Mistral Small 3.1 takes an image in the ordinary chat shape and read a test
 * form correctly, with no licence gate.
 */
const OCR_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const MAX_PAGES = 4;
const DAILY_PAGES = 20;
const PAGE_TIMEOUT_MS = 25_000;

const PROMPT =
  "Transcribe every word of text in this image exactly, line by line. " +
  "Keep numbers, dates and punctuation as printed. Do not add commentary, headings or explanations. " +
  "If the image has no readable text, answer with an empty string.";

const dayKey = (now = Date.now()) => `ocrPages:${new Date(now).toISOString().slice(0, 10)}`;

/** How many pages are left in today's allowance. */
export async function ocrBudget(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(dayKey())
    .first();
  const used = Math.max(0, Number(row?.value) || 0);
  return { used, limit: DAILY_PAGES, left: Math.max(0, DAILY_PAGES - used) };
}

async function spendPages(env, pages) {
  const key = dayKey();
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  const used = Math.max(0, Number(row?.value) || 0) + pages;
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(key, String(used))
    .run();
}

/**
 * OCR the pages of one scanned PDF. Returns the text, or "" when there is
 * nothing to read (fax style scans, a full daily budget, a model error).
 *
 * `onPage` is called after each page so a partial result can be stored and
 * shown before the whole document is done.
 */
export async function ocrPdf(env, bytes, { maxPages = MAX_PAGES, onPage } = {}) {
  if (!env?.AI) return { text: "", pages: 0, reason: "no-model" };
  const images = pdfJpegImages(bytes, maxPages);
  if (images.length === 0) return { text: "", pages: 0, reason: "no-page-images" };

  const budget = await ocrBudget(env);
  if (budget.left <= 0) return { text: "", pages: 0, reason: "daily-limit" };

  const take = images.slice(0, Math.min(images.length, maxPages, budget.left));
  const parts = [];
  const errors = [];
  let done = 0;

  // Three pages at a time: a page takes a few seconds, and the whole job has to
  // finish inside the background window after the upload response. Batches keep
  // page order and stay inside the model's rate.
  for (let start = 0; start < take.length; start += 3) {
    const batch = take.slice(start, start + 3);
    const answers = await Promise.all(
      batch.map(async (jpeg) => {
        try {
          const result = await env.AI.run(OCR_MODEL, {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: PROMPT },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/jpeg;base64,${toBase64(jpeg)}` },
                  },
                ],
              },
            ],
            max_tokens: 2048,
            temperature: 0,
          });
          const answer = String(result?.choices?.[0]?.message?.content || "").trim();
          if (!answer) {
            errors.push(`empty:${JSON.stringify(result).slice(0, 200)}`);
            return "";
          }
          done += 1;
          return answer;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(message);
          console.log("ocr page failed", message);
          return "";
        }
      }),
    );
    for (const [index, answer] of answers.entries()) {
      if (!answer) continue;
      parts.push(take.length > 1 ? `[page ${start + index + 1}]\n${answer}` : answer);
    }
    if (parts.length > 0 && typeof onPage === "function") {
      await onPage(parts.join("\n\n"));
    }
  }

  if (done > 0) await spendPages(env, done).catch(() => {});
  return {
    text: parts.join("\n\n"),
    pages: done,
    reason: done > 0 ? "ok" : errors.length > 0 ? "model-error" : "unreadable",
    error: errors[0] || "",
  };
}

/** Binary base64 without spreading megabytes into String.fromCharCode. */
const toBase64 = (bytes) => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};
