/**
 * Anthropic-compatible protocol bridge for the chat-demo web app at /app.
 *
 * Their client speaks the DeepSeek Messages API (Anthropic style): POST
 * /anthropic/v1/messages with {model, system, messages, thinking, tools},
 * and consumes block events (message_start / content_block_* / message_delta /
 * message_stop). Files go through /anthropic/v1/files with a file_id that is
 * later referenced inside user content blocks.
 *
 * The bridge never changes what the model is or how it behaves: requests are
 * translated onto the existing legacy turn engine (prepareTurn/streamChat), so
 * the personality, the router, the budgets and the D1 persistence are all the
 * code that already runs for the legacy PWA. Their `system` field is ignored —
 * the server owns the system prompt — and `latest_reminder` role messages are
 * dropped.
 */

import { officeExtract } from "./lib/office.js";
import { pdfExtract } from "./lib/pdf.js";
import { ocrPdf } from "./lib/ocr.js";
import { derivationAnswer, deriveFrom, isStandaloneDerivation } from "./lib/derive.js";

const FILE_PREFIX = "anthropicFile:";
const MAX_DOC_TEXT = 30_000;
const MAX_HISTORY_MESSAGES = 80;
const MAX_HISTORY_CHARS = 200_000;

const MIME_EXT = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

const TEXT_MIMES = [
  "text/",
  "application/json",
  "application/javascript",
  "application/typescript",
  "application/xml",
];

const looksTextual = (mime, name = "") =>
  TEXT_MIMES.some((t) => String(mime || "").startsWith(t)) ||
  /\.(txt|md|markdown|csv|json|xml|ya?ml|log|toml|ini|ts|tsx|js|jsx|py|rb|go|rs|java|c|h|cpp|sh|sql|html|css)$/i.test(name);

const extFor = (mime, name) => {
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  const name_ = String(name || "");
  const dot = name_.lastIndexOf(".");
  if (dot > 0 && dot < name_.length - 1 && name_.length - dot <= 12) {
    return name_.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  }
  return "bin";
};

/** ---------- Files API ---------- */

/**
 * POST /anthropic/v1/files — multipart with `purpose` and `file`. Bytes go to
 * R2 exactly like the legacy media path; a settings row maps file_id → key.
 * Textual files keep a decoded text excerpt so a message referencing the file
 * can inline the content without a second read.
 */
export async function anthropicFiles(request, env, owner, ctx, h) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return h.json({ error: { type: "invalid_request_error", message: "Expected multipart form data with a `file` field." } }, 400);
  }
  const file = form.get("file");
  if (!file || typeof file === "string") {
    return h.json({ error: { type: "invalid_request_error", message: "Missing `file` field." } }, 400);
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) {
    return h.json({ error: { type: "invalid_request_error", message: "The file is empty." } }, 400);
  }
  if (bytes.byteLength > 20_000_000) {
    return h.json({ error: { type: "invalid_request_error", message: "The file is larger than 20 MB." } }, 413);
  }
  // PDF.js may transfer the buffer while extracting; keep the size up front or
  // the upload reports 0 bytes after a successful read.
  const size = bytes.byteLength;
  const mime = String(file.type || "application/octet-stream");
  const name = String(file.name || "attachment").slice(0, 200);
  const ext = extFor(mime, name);
  const key = `media/${crypto.randomUUID()}.${ext}`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime } });
  await env.DB.prepare("INSERT OR IGNORE INTO media (key, created_at, owner_id) VALUES (?, ?, ?)")
    .bind(key, Date.now(), owner)
    .run();

  let text = "";
  let extraction = "";
  try {
  if (looksTextual(mime, name) && bytes.byteLength <= 200_000) {
    try {
      text = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes)
        .replace(/\u0000/g, "")
        .trim()
        .slice(0, MAX_DOC_TEXT);
    } catch {
      text = "";
    }
    if (text) extraction = "text";
  }
  if (!text && String(mime).startsWith("image/")) {
    extraction = "image";
  }
  // A .docx/.pptx/.xlsx is a ZIP of XML, not text: decode it now, at upload
  // time, so every later turn can inline the content. Without this a Word
  // survey arrived as "text could not be extracted" while the file was fine.
  if (!text && (/pdf/i.test(mime) || /\.pdf$/i.test(name))) {
    const result = await pdfExtract(new Uint8Array(bytes), MAX_DOC_TEXT);
    text = result.text;
    extraction = result.reason;
  }
  if (!text && !extraction.startsWith("image")) {
    const result = await officeExtract(new Uint8Array(bytes), mime, name, MAX_DOC_TEXT);
    if (result.text) {
      text = result.text;
      extraction = result.reason;
    } else if (!extraction) {
      extraction = result.reason;
    }
  }

  } catch (error) {
    // Extraction must never fail the upload: a file we cannot read is still a
    // file the user can download, and the turn will say it is unreadable
    // instead of the app returning a bare 1101.
    console.log("attachment extraction failed", error instanceof Error ? error.message : String(error));
    text = "";
    extraction = extraction || "unreadable";
  }

  const fileId = `file_${crypto.randomUUID().replace(/-/g, "")}`;
  const record = {
    key,
    mime,
    name,
    size,
    ownerId: owner,
    createdAt: Date.now(),
    text,
    extraction: extraction || "none",
  };
  // A scanned PDF has pictures, not text. Lifting those pictures out and
  // reading them is possible on the free plan, but it takes seconds, so it runs
  // after the upload has been answered. The text lands in the same record and
  // the preview polls for it.
  const scannedPdf =
    !text &&
    (/pdf/i.test(mime) || /\.pdf$/i.test(name)) &&
    (extraction === "no-text-layer" || extraction === "unreadable");
  if (scannedPdf) record.ocrPending = true;
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(FILE_PREFIX + fileId, JSON.stringify(record))
    .run();

  if (scannedPdf && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(ocrAttachment(env, fileId, key, name).catch(() => {}));
  }

  return h.json(
    {
      id: fileId,
      type: "file",
      size_bytes: size,
      created_at: new Date().toISOString(),
      filename: name,
      mime_type: mime,
      // Not part of the Anthropic shape, but the two fields that say whether a
      // document is readable at all, and why not when it is not.
      extracted_chars: text.length,
      extraction: extraction || "none",
      ocr_pending: scannedPdf === true,
    },
    200,
  );
}

/**
 * Read a scan in the background and write the text back into its record.
 *
 * The record is what the model reads on every later turn, so a successful OCR
 * turns "unreadable" into "read by OCR" without touching the conversation.
 */
async function ocrAttachment(env, fileId, key, name) {
  const object = await env.MEDIA.get(key);
  if (!object) return;
  const bytes = new Uint8Array(await object.arrayBuffer());
  const save = async (patch) => {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(FILE_PREFIX + fileId)
      .first();
    if (!row) return;
    let record = null;
    try {
      record = JSON.parse(row.value || "null");
    } catch {
      record = null;
    }
    if (!record) return;
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = ?")
      .bind(JSON.stringify({ ...record, ...patch }), FILE_PREFIX + fileId)
      .run();
  };
  const result = await ocrPdf(env, bytes, {
    onPage: (text) => save({ text, extraction: "ocr", ocrPending: true }),
  });
  if (result.text) {
    await save({ text: result.text, extraction: "ocr", ocrPending: false, ocrPages: result.pages });
  } else {
    await save({
      extraction: "no-text-layer",
      ocrPending: false,
      ocrReason: result.reason,
      // The reason a page failed is worth keeping: "model unavailable" and
      // "this scan is fax encoded" need different fixes.
      ocrError: String(result.error || "").slice(0, 300),
    });
    console.log("ocr gave nothing", name, result.reason, result.error || "");
  }
}

/** One fixed answer, streamed in the shape the client expects. */
function sseText(h, body) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (event) =>
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      send({ type: "message_start", message: { id: crypto.randomUUID(), role: "assistant", content: [] } });
      send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: body } });
      send({ type: "content_block_stop", index: 0 });
      send({ type: "message_delta", delta: { stop_reason: "end_turn" } });
      send({ type: "message_stop" });
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", ...h.CORS },
  });
}

/** DELETE /anthropic/v1/files/{id} */
export async function anthropicFileDelete(request, env, owner, _ctx, h, fileId) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(FILE_PREFIX + fileId)
    .first();
  if (row) {
    let record = null;
    try {
      record = JSON.parse(row.value || "null");
    } catch {
      record = null;
    }
    if (!record || (record.ownerId || "") !== owner) {
      return h.json({ error: { type: "not_found_error", message: "No such file." } }, 404);
    }
    if (record.key) await env.MEDIA.delete(record.key).catch(() => {});
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(FILE_PREFIX + fileId).run();
  }
  return new Response(null, { status: 204, headers: h.CORS });
}

async function readAnthropicFile(env, fileId, owner) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(FILE_PREFIX + fileId)
    .first();
  if (!row) return null;
  let record = null;
  try {
    record = JSON.parse(row.value || "null");
  } catch {
    record = null;
  }
  if (!record || (record.ownerId || "") !== owner) return null;
  return record;
}

async function fileDataUrl(env, record) {
  const object = await env.MEDIA.get(record.key);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${record.mime || "application/octet-stream"};base64,${btoa(binary)}`;
}

/** ---------- Messages API ---------- */

/** GET /models — used by their settings screen to verify the key. */
export async function handleModels(_request, _env, _owner, _ctx, h) {
  return h.json(
    {
      object: "list",
      data: [
        { id: "deepseek-flash", object: "model", owned_by: "deepseeker" },
      ],
    },
    200,
  );
}

/** Text out of a message content (string or block array). */
function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block && block.type === "text" && typeof block.text === "string") return block.text;
      if (block && block.type === "image") return "[photo attached]";
      if (block && block.type === "document") return "[document attached]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/** File blocks of one message, in order. */
function messageFiles(content) {
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block) => block && (block.type === "image" || block.type === "document") && block.source?.type === "file",
  );
}

/**
 * Linear text history for `overrideHistory`: their client owns branching, so
 * the selected branch's linear path is sent with the request and the engine
 * stores exactly that path. Assistant thinking/tool blocks contribute nothing;
 * user file blocks become short markers (their bytes were only vision input at
 * question time).
 */
function historyToLegacy(messages) {
  const out = [];
  for (const message of messages || []) {
    if (!message || typeof message !== "object") continue;
    if (message.role === "latest_reminder") continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = messageText(message.content).trim();
    if (!text) continue;
    out.push({ role: message.role, content: text.slice(0, 100_000) });
    if (out.length >= MAX_HISTORY_MESSAGES) break;
  }
  let chars = 0;
  const trimmed = [];
  for (let i = out.length - 1; i >= 0; i -= 1) {
    chars += out[i].content.length;
    if (chars > MAX_HISTORY_CHARS) break;
    trimmed.unshift(out[i]);
  }
  return trimmed;
}

export async function anthropicMessages(request, env, owner, ctx, h) {
  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    return h.json({ error: { type: "invalid_request_error", message: "Expected messages: []" } }, 400);
  }

  // The last user message is the question; everything before it is history the
  // engine already holds in D1 (write-through) or receives via overrideHistory.
  // Continue-after-stop: their client sends the stopped assistant reply as the
  // trailing message with no user message after it. The legacy app put the
  // streamed text back as a user message ending in "_(stopped)_" and the model
  // simply carried on — the same translation here.
  const lastMessage = body.messages[body.messages.length - 1];
  const continueMode = lastMessage?.role === "assistant";
  let questionIndex = -1;
  for (let i = body.messages.length - 1; i >= 0; i -= 1) {
    if (body.messages[i]?.role === "user") {
      questionIndex = i;
      break;
    }
  }
  if (questionIndex === -1 && !continueMode) {
    return h.json(
      { error: { type: "invalid_request_error", message: "A trailing user message is required." } },
      400,
    );
  }
  const questionMessage = body.messages[questionIndex];
  let questionText = continueMode
    ? `${messageText(lastMessage.content).trim()}\n\n_(stopped)_`
    : messageText(questionMessage.content).trim();
  const questionFiles = continueMode ? [] : messageFiles(questionMessage.content);
  if (!questionText && questionFiles.length === 0) {
    return h.json({ error: { type: "invalid_request_error", message: "The user message is empty." } }, 400);
  }

  // File blocks of the question: images go to the vision path as data URLs,
  // documents contribute their decoded text (or a placeholder when binary).
  const images = [];
  const files = [];
  // Public base for image URLs, also used in the notes below.
  const publicBase = String(env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const docNotes = [];
  /** True when something was attached that the model could not read at all. */
  let unreadable = false;
  let readableDocuments = 0;
  // This message's own attachment, as opposed to an unreadable file earlier in
  // the conversation: only the former may replace the turn with a refusal.
  let unreadableNow = "";
  const unreadableReason = [];
  const advice = (reason, name) => {
    switch (reason) {
      case "encrypted":
        return " It is password-protected or rights-managed (an encrypted Office container); save an unprotected .docx and send that.";
      case "legacy-doc":
        return " It is a legacy .doc; saving it as .docx fixes that.";
      case "not-a-zip":
      case "no-document-part":
      case "not-office":
      case "unsupported":
        return ` It is not a readable Word/PowerPoint/Excel package, whatever its name says (${name}).`;
      case "no-text-layer":
        return " It is a PDF with no text layer (a scan), so only page screenshots can be read.";
      case "empty":
        return " The file has no text in it.";
      default:
        return " The file could not be parsed.";
    }
  };
  for (const block of questionFiles) {
    const record = await readAnthropicFile(env, block.source?.file_id || "", owner);
    if (!record) {
      // The client referenced a file whose upload record is gone: the prompt
      // would otherwise carry a bare "[document attached]" and the model would
      // be free to invent its contents (that is exactly what happened once).
      unreadable = true;
      docNotes.push(
        "Attached document: the upload record could not be found, so its contents are not available.",
      );
      continue;
    }
    if (block.type === "image" || String(record.mime).startsWith("image/")) {
      try {
        const dataUrl = await fileDataUrl(env, record);
        if (dataUrl) {
          images.push(dataUrl);
          // The metadata travels with the message into D1, so a device that
          // imports the conversation can still show and open the picture. The
          // local original exists only on the device that sent it.
          files.push({
            name: record.name,
            kind: "image",
            size: record.size,
            fileId: block.source?.file_id || undefined,
            url: publicBase && record.key ? `${publicBase}/${record.key}` : undefined,
          });
          // A fact the model can act on: the image it was shown also has a
          // public URL, which is what edit_image needs to modify it.
          if (publicBase && record.key) {
            docNotes.push(`The attached image "${record.name}" is available at ${publicBase}/${record.key}.`);
          }
        }
      } catch {
        // A missing object must not fail the whole turn.
      }
    } else {
      files.push({
        name: record.name,
        kind: "file",
        size: record.size,
        fileId: block.source?.file_id || undefined,
      });
      if (publicBase && record.key && /pdf/i.test(String(record.mime || ""))) {
        docNotes.push(`The attached PDF "${record.name}" is available at ${publicBase}/${record.key}.`);
      }
      if (record.text) {
        readableDocuments += 1;
        // Facts about where the text came from. OCR text is still text, but a
        // misread decimal point is a misread decimal point, and the model is
        // told which kind it has.
        docNotes.push(
          record.extraction === "ocr"
            ? `The attached scanned document "${record.name}" was read by OCR from its page images, so individual words and figures may be wrong:\n\n${record.text}`
            : `The attached document "${record.name}" contains:\n\n${record.text}`,
        );
      } else {
        unreadable = true;
        unreadableNow = record.name;
        unreadableReason.push(
          record.extraction === "none" ? "no text was found in it" : advice(record.extraction, record.name).trim(),
        );
        docNotes.push(
          `Attached file "${record.name}": no text could be extracted, so its contents are not available.${advice(
            record.extraction,
            record.name,
          )}`,
        );
      }
    }
  }
  if (!unreadable && questionFiles.length === 0 && /\[document attached\]/i.test(questionText)) {
    // A document block arrived with no file reference at all.
    unreadable = true;
    docNotes.push(
      "A document was referenced in this message, but no file was attached, so its contents are not available.",
    );
  }
  // The user's own words, before the document notes are appended: the guard
  // below must look at what they asked, not at our own boilerplate.
  const ownQuestion = questionText;
  if (docNotes.length > 0) {
    questionText = `${questionText || "Here are my attachments."}\n\n${docNotes.join("\n\n")}`.trim();
  }
  if (!questionText.trim() && images.length === 0) {
    return h.json({ error: { type: "invalid_request_error", message: "The user message is empty." } }, 400);
  }
  // When the attachment is the whole request ("fill up this one") and it could
  // not be read, answering from memory is how a model invents a document. Say
  // so instead, deterministically, without spending a model call.
  if (unreadableNow && ownQuestion.trim().length < 200) {
    return sseText(
      h,
      [
        `I couldn't read **${unreadableNow}**. ${unreadableReason.join(" ")}`,
        "",
        "Its contents are unknown to me, so I can't fill it in or summarise it, and I won't guess from the conversation.",
        "Paste the text, or send a copy that has selectable text (an unprotected .docx, or a text-based PDF exported from Word).",
      ].join("\n"),
    );
  }
  // A pure "derive this code from these values" request is arithmetic, and it
  // is answered here, without a model call: no refusal, no miscount, no wait.
  const derived = deriveFrom(ownQuestion);
  if (
    derived &&
    !continueMode &&
    images.length === 0 &&
    files.length === 0 &&
    isStandaloneDerivation(ownQuestion)
  ) {
    return sseText(h, derivationAnswer(derived));
  }

  const legacyBody = {
    message: questionText,
    // The writer can run on a different model from the tool rounds. Absent
    // means the provider default (Flash); the engine validates the id.
    writerModel: typeof body.writer_model === "string" ? body.writer_model.slice(0, 60) : "",
    // The model for tool rounds (search, read, follow-ups). Routing stays on
    // the free classifier; this is the model that decides and reads.
    researchModel: typeof body.research_model === "string" ? body.research_model.slice(0, 60) : "",
    // The region chosen in Settings. Empty when the client has not set one.
    region: typeof body.region === "string" ? body.region.slice(0, 60) : "",
    // 客户端带上同一 request_id 时沿用它：iOS 切后台杀掉连接后，带着同键
    // 重连拿到的是同一轮的续播/回放，而不是再跑一遍。
    requestId:
      typeof body.request_id === "string" && body.request_id.trim()
        ? body.request_id.trim().slice(0, 64)
        : crypto.randomUUID(),
    // Their Deep Think toggle: disabled -> quick, enabled -> medium (user's
    // explicit choice; medium is approved for this toggle only). Fast mode is
    // the legacy "none": one model call, no tools unless the globe is on.
    // Fast mode is the only thing the bridge decides about effort. The chip's
    // own level (Auto/Low/High/Max) travels separately, and the engine turns it
    // into per-round effort and budgets.
    reasoningEffort: body.fast_mode === true ? "none" : "",
    reasoningMode:
      ["auto", "low", "high", "max"].includes(body.reasoning_mode) ? body.reasoning_mode : "auto",
    // The chip's own switch. Turning it on means "always think" (high on Auto)
    // plus the bigger evidence budget; turning it off leaves the Auto policy.
    deepThink: body.deep_think === true || body.thinking?.type === "enabled",
    // Their Search toggle = the globe: ON forces a web_search first call. The
    // router still decides freely when it is off; tools are always offered.
    forceSearch: Array.isArray(body.tools) && body.tools.some((tool) => tool?.type === "deepseek_web_search"),
    // The engine reads the tool groups from body.tools (selectedGroups), not
    // "groups" — this field name was wrong once and silently offered no tools.
    // Gmail and calendar are admin-only by engine design: the master key
    // unlocks them, PIN profiles keep them stripped (the engine re-checks).
    // The settings panel's toggles ride in on tool_groups when present.
    tools:
      body.tool_groups && typeof body.tool_groups === "object"
        ? {
            web: body.tool_groups.web !== false,
            code: body.tool_groups.code !== false,
            image: body.tool_groups.image !== false,
            gmail: body.tool_groups.gmail === true,
            calendar: body.tool_groups.calendar === true,
          }
        : owner === ""
          ? { web: true, code: true, image: true, gmail: true, calendar: true }
          : { web: true, code: true, image: true },
    // Watches created from /app deliver their events back to /app consumers
    // (platform "web"), not to the Mac panel's poll.
    platform: "web",
    // Include past conversations: their settings toggle, off by default. Fast
    // mode never reads other conversations (engine rule, kept intact).
    ...(body.reference_history === true ? { referenceHistory: true } : {}),
    // Provider choice: "deepseek" sends the turn straight to the paid API
    // (no automatic fallback beyond it); anything else keeps OpenCode Go.
    ...(body.provider === "deepseek" ? { provider: "deepseek" } : {}),
    // The server owns the system prompt; body.system is deliberately ignored.
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
    // The engine refuses document creation when a source could not be read,
    // and clears that note when this message carried a readable document.
    ...(unreadable ? { unreadableAttachment: true } : {}),
    ...(readableDocuments > 0 ? { attachmentReadable: true } : {}),
  };

  // Conversation continuity: the session id travels in x-ds-conversation, so
  // D1 context, compaction and the write-through all hit the same thread.
  const conversationId = String(request.headers.get("x-ds-conversation") || "").trim().slice(0, 200);
  if (conversationId) legacyBody.id = conversationId;

  // The selected branch's linear path replaces the stored thread, so edits and
  // regenerations land on exactly what the client shows. In continue mode the
  // stopped reply itself belongs in the thread (the engine sees it as its own
  // last answer), and the synthesized "_(stopped)_" user message is the turn.
  const override = historyToLegacy(
    continueMode ? body.messages.slice(0, -1) : body.messages.slice(0, questionIndex),
  );
  if (override.length > 0) legacyBody.overrideHistory = override;

  // A client that already showed part of the answer asks to continue after the
  // last frame it rendered. The turn is the same one (same request id).
  const resumeFrom = Number.isFinite(body.resume_from) ? Math.max(0, Math.floor(body.resume_from)) : 0;
  const legacyRequest = new Request(
    `https://deepseeker.internal/v1/chat/stream${resumeFrom > 0 ? `?from=${resumeFrom}` : ""}`,
    {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(request.headers.get("x-provider-key") ? { "x-provider-key": request.headers.get("x-provider-key") } : {}),
    },
      body: JSON.stringify(legacyBody),
    },
  );

  const requestId = legacyBody.requestId;
  // The turn must live in the Durable Object (as /v1/chat/stream does), so it
  // keeps running — and saves — when the app is closed mid-answer.
  const legacyResponse = await h.runTurnInRoom(legacyRequest, env, owner);

  // Errors before streaming are JSON {error: "..."} — re-wrap in their shape.
  const contentType = legacyResponse.headers.get("content-type") || "";
  if (!contentType.includes("text/event-stream")) {
    const text = await legacyResponse.text().catch(() => "");
    let message = text || "The answer failed. Please try again.";
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === "string") message = parsed.error;
      else if (parsed && parsed.error?.message) message = parsed.error.message;
    } catch {
      // Keep the raw text.
    }
    return h.json({ error: { type: "api_error", message } }, legacyResponse.status || 500);
  }

  return new Response(translateStream(legacyResponse.body, requestId, resumeFrom), {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "x-ds-request-id": requestId,
      ...h.CORS,
    },
  });
}

/**
 * Legacy event stream -> their block events. Legacy frames are `data: {json}`;
 * theirs are `event: <type>\ndata: {json}`. Unknown legacy events are dropped;
 * unknown block events are dropped by their client, so anything malformed
 * degrades to a plain answer rather than breaking the stream.
 */
export function translateStream(source, requestId, from = 0) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  const state = {
    started: false,
    thinkIndex: -1,
    textIndex: -1,
    nextIndex: 0,
    title: null,
    sawText: false,
    stopped: false,
    // What this connection has already sent as prose, and whether the engine
    // asked to replace it. The Anthropic protocol cannot rewrite a block the
    // client has already rendered, so a "re-send the whole answer" reset used
    // to arrive as a second full copy and the answer appeared twice.
    text: "",
    resetPending: false,
  };

  const stream = new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const dataLine = frame
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("");
        if (!dataLine) {
          // SSE comment (heartbeat) — keep their socket alive the same way.
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
          continue;
        }
        // The engine tags each frame with its index. On a resume, everything up
        // to and including the client's cursor is already on screen: skip it
        // instead of replaying (and re-rendering) the answer from the start.
        const idLine = frame.split("\n").find((line) => line.startsWith("id: "));
        const frameId = idLine ? Number(idLine.slice(4)) : null;
        let event = null;
        try {
          event = JSON.parse(dataLine);
        } catch {
          continue;
        }
        // Skipped frames still go *through* the translator: block indexes are
        // assigned per connection, so a text block that was index 1 before the
        // phone left has to still be index 1 when it comes back. Translating
        // them and dropping the output rebuilds exactly that state.
        const translated = translateEvent(event, state, requestId);
        if (from > 0 && Number.isFinite(frameId) && frameId !== null && frameId <= from) {
          continue;
        }
        const prefix = Number.isFinite(frameId) && frameId !== null ? `id: ${frameId}\n` : "";
        for (const out of translated) {
          controller.enqueue(
            encoder.encode(`${prefix}event: ${out.type}\ndata: ${JSON.stringify(out)}\n\n`),
          );
        }
      }
    },
    flush(controller) {
      if (state.stopped) return;
      // The socket died before done/error: end politely so their client
      // reports "interrupted" only when nothing at all arrived.
      if (!state.started) {
        // A resume that receives nothing is a finished turn. The phone already
        // has the answer on screen; calling it a failure appended "The answer
        // failed" under a complete reply whenever the connection dropped just
        // as the turn ended.
        if (from > 0) {
          controller.enqueue(
            encoder.encode(
              `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
            ),
          );
          state.stopped = true;
          return;
        }
        controller.enqueue(
          encoder.encode(
            `event: error\ndata: ${JSON.stringify({
              type: "error",
              error: { type: "api_error", message: "The answer failed. Please try again." },
            })}\n\n`,
          ),
        );
        return;
      }
      closeText(controller, encoder, state);
      controller.enqueue(
        encoder.encode(
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ),
      );
      state.stopped = true;
    },
  });
  return source.pipeThrough(stream);
}

function closeBlock(controller, encoder, state, index) {
  if (index < 0) return;
  if (index === state.textIndex) state.textIndex = -1;
  if (index === state.thinkIndex) state.thinkIndex = -1;
  controller.enqueue(encoder.encode(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index })}\n\n`));
}

function closeText(controller, encoder, state) {
  if (state.textIndex >= 0) closeBlock(controller, encoder, state, state.textIndex);
}

export function translateEvent(event, state, requestId) {
  const out = [];
  const push = (obj) => out.push(obj);

  switch (event?.type) {
    case "started": {
      if (state.started) break;
      state.started = true;
      push({
        type: "message_start",
        message: {
          id: requestId,
          type: "message",
          role: "assistant",
          content: [],
          model: "deepseek-flash",
          stop_reason: null,
        },
      });
      break;
    }
    case "status":
      // Their client shows tool progress from the tool blocks; legacy status
      // lines ("Working…") stay out of the answer.
      break;
    case "reasoning": {
      const text = String(event.text || "");
      if (!text) break;
      if (state.thinkIndex < 0) {
        state.thinkIndex = state.nextIndex++;
        push({
          type: "content_block_start",
          index: state.thinkIndex,
          content_block: { type: "thinking", thinking: "" },
        });
      }
      push({
        type: "content_block_delta",
        index: state.thinkIndex,
        delta: { type: "thinking_delta", thinking: text },
      });
      break;
    }
    case "delta": {
      let text = String(event.text || "");
      if (!text) break;
      let replaces = false;
      if (state.resetPending) {
        state.resetPending = false;
        // The engine re-sends the whole answer; only the part the client has
        // not seen is new. Appending just that keeps one block and no duplicate.
        if (state.text && text.startsWith(state.text)) {
          text = text.slice(state.text.length);
        } else {
          // A real edit (markup removed, prose capped): start a block that the
          // client treats as a replacement rather than an addition.
          replaces = true;
          if (state.textIndex >= 0) {
            push({ type: "content_block_stop", index: state.textIndex });
            state.textIndex = -1;
          }
          state.text = "";
        }
      }
      if (!text) break;
      if (state.textIndex < 0) {
        // Reasoning is over once prose starts; close the thinking block so
        // their collapsible folds it.
        if (state.thinkIndex >= 0) {
          push({ type: "content_block_stop", index: state.thinkIndex });
          state.thinkIndex = -1;
        }
        state.sawText = true;
        state.textIndex = state.nextIndex++;
        push({
          type: "content_block_start",
          index: state.textIndex,
          content_block: {
            type: "text",
            text: "",
            citations: [],
            ...(replaces ? { replaces_previous: true } : {}),
          },
        });
      }
      state.text += text;
      push({
        type: "content_block_delta",
        index: state.textIndex,
        delta: { type: "text_delta", text },
      });
      break;
    }
    case "reset":
      // Do not close the block yet: the next delta says whether the new text
      // extends what was shown (common) or replaces it (a real edit).
      state.resetPending = true;
      break;
    case "tool-activity": {
      for (const block of toolBlocks(event, state)) push(block);
      break;
    }
    case "title": {
      const title = String(event.title || "").trim();
      if (title) {
        state.title = title;
        push({
          type: "message_delta",
          delta: { stop_reason: "end_turn", title },
        });
      }
      break;
    }
    case "done": {
      const conversation = event.conversation || {};
      // Replayed turns (retry after a dropped connection) arrive as started +
      // done with no deltas: surface the stored answer as one text block.
      if (!state.sawText) {        const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === "assistant") {
            const text = String(messages[i].content || "");
            if (text.trim()) {
              state.textIndex = state.nextIndex++;
              // A replay of the finished answer replaces whatever the client
              // managed to show before the connection dropped.
              push({
                type: "content_block_start",
                index: state.textIndex,
                content_block: { type: "text", text: "", citations: [], replaces_previous: true },
              });
              push({
                type: "content_block_delta",
                index: state.textIndex,
                delta: { type: "text_delta", text },
              });
              state.text = text;
            }
            break;
          }
        }
      }
      const delta = { type: "message_delta", delta: { stop_reason: event.incomplete ? "max_tokens" : "end_turn" } };
      if (state.title) delta.delta.title = state.title;
      push(delta);
      // No message_stop yet: the engine names the chat after done (a model
      // round), and that title event arrives before the stream closes. The
      // client consumes every event until the stream ends, so the late title
      // goes out as a second end_turn delta carrying the title; flush sends
      // the final message_stop.
      break;
    }
    case "error":
      push({
        type: "error",
        error: { type: "api_error", message: String(event.message || "The answer failed. Please try again.") },
      });
      // Their client aborts on an error frame; still mark the stream complete
      // so flush does not fabricate a message_stop after it.
      state.stopped = true;
      break;
    default:
      break;
  }
  return out;
}

/**
 * Tool blocks for one engine tool execution. web_search/research become a
 * server_tool_use + web_search_tool_result pair, read_url becomes
 * deepseek_read_url + web_fetch_tool_result, image_search maps to the
 * web_search blocks with kind image_search (their UI keeps the image urls).
 */
function toolBlocks(event, state) {
  const out = [];
  const tool = String(event.tool || "");
  const kind = tool === "image_search" ? "image_search" : "search";
  const toolId = `srvtoolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 32)}`;

  if (tool === "read_url") {
    const url = String(event.url || "");
    const useIndex = state.nextIndex++;
    out.push({
      type: "content_block_start",
      index: useIndex,
      content_block: {
        type: "server_tool_use",
        id: toolId,
        name: "deepseek_read_url",
        input: { action: "read_link", url },
        kind: "read_link",
      },
    });
    out.push({ type: "content_block_stop", index: useIndex });
    const resultIndex = state.nextIndex++;
    out.push({
      type: "content_block_start",
      index: resultIndex,
      content_block: {
        type: "web_fetch_tool_result",
        tool_use_id: toolId,
        kind: "read_link",
        content: {
          type: "web_fetch_result",
          url,
          content: { type: "document", source: { type: "text", media_type: "text/plain", data: "" }, title: null },
          published_at: null,
        },
      },
    });
    out.push({ type: "content_block_stop", index: resultIndex });
    return out;
  }

  const queries = [String(event.query || "").slice(0, 300)].filter(Boolean);
  const useIndex = state.nextIndex++;
  out.push({
    type: "content_block_start",
    index: useIndex,
    content_block: {
      type: "server_tool_use",
      id: toolId,
      name: "deepseek_web_search",
      input: { action: "search", queries },
      kind,
    },
  });
  out.push({ type: "content_block_stop", index: useIndex });

  const results = Array.isArray(event.results) ? event.results : [];
  const content = results.slice(0, 8).map((result) => ({
    type: "web_search_result",
    title: String(result?.title || "").slice(0, 300),
    url: String(result?.url || "").slice(0, 2000),
    ...(result?.image_url ? { image_url: String(result.image_url).slice(0, 2000) } : {}),
    snippet: String(result?.snippet || "").slice(0, 900),
    site_icon: null,
    site_name: null,
    encrypted_content: "",
    page_age: null,
  }));
  const resultIndex = state.nextIndex++;
  out.push({
    type: "content_block_start",
    index: resultIndex,
    content_block: {
      type: "web_search_tool_result",
      tool_use_id: toolId,
      kind,
      content,
    },
  });
  out.push({ type: "content_block_stop", index: resultIndex });
  return out;
}
