import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  attachmentUrlFromText,
  displayUserText,
} from "../webapp/src/services/chat/displayText.ts";

// The screenshot showed two problems at once: the image chip was dead because
// the imported message had no local original, and the server's note about the
// image was printed inside the user's own bubble.

const bubble = `[photo attached]
explain these concepts and what i will lose if i resign within 2 years

The attached image "Screendrop_2026-11-22-23-55-26.png" is available at https://deepseeker-sync.rochak10.workers.dev/media/1de68580-1cbe-45e6-b107-221e6fcdd0ee.png.`;

test("the note the server wrote for the model is not shown in the bubble", () => {
  const shown = displayUserText(bubble);
  assert.equal(shown, "[photo attached]\nexplain these concepts and what i will lose if i resign within 2 years");
  assert.doesNotMatch(shown, /available at|workers\.dev/);
});

test("a document's extracted text is not dumped into the bubble", () => {
  const text = displayUserText(
    "fill this in\n\nThe attached document \"survey.docx\" contains:\n\nDIALECTICA SURVEY\n\n1. Which region…"
  );
  assert.equal(text, "fill this in");
});

test("the image address is still recoverable for the preview", () => {
  assert.equal(
    attachmentUrlFromText(bubble),
    "https://deepseeker-sync.rochak10.workers.dev/media/1de68580-1cbe-45e6-b107-221e6fcdd0ee.png"
  );
  assert.equal(attachmentUrlFromText("no attachments here"), null);
});

test("new messages carry the url and file id with the attachment", () => {
  const source = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(source, /files\.push\(\{\s*\n\s*name: record\.name,\s*\n\s*kind: "image",\s*\n\s*size: record\.size,\s*\n\s*fileId: block\.source\?\.file_id \|\| undefined,\s*\n\s*url: publicBase/);
  const sync = readFileSync(
    new URL("../webapp/src/services/chat/dsSync.ts", import.meta.url),
    "utf8"
  );
  assert.match(sync, /serverId: asString\(file\?\.fileId\) \|\| null/);
  assert.match(sync, /url: asString\(file\?\.url\) \|\| null/);
});
