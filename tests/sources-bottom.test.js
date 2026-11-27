import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { plainAnswerText, splitAnswerChrome } from "../webapp/src/services/chat/answerChrome.ts";

const MIDDLE_SOURCES = `First paragraph of the answer.

Sources:
- https://example.com/one
- https://example.com/two

Second paragraph, which used to come after the sources.

Sources:
- https://example.com/three

_Tools: Web research_

_(Verification: 8 figures in this answer could not be found in the sources.)_

_Answered in 19 s · write 18 s · via OpenCode Go · DeepSeek V4.1 Flash_`;

test("every sources list leaves the body, wherever the model wrote it", () => {
  const chrome = splitAnswerChrome(MIDDLE_SOURCES);
  assert.doesNotMatch(chrome.body, /Sources:/);
  assert.doesNotMatch(chrome.body, /https?:\/\//);
  assert.match(chrome.body, /Second paragraph/);
  assert.deepEqual(chrome.urls, [
    "https://example.com/one",
    "https://example.com/two",
    "https://example.com/three",
  ]);
  // Nothing is glued together by the removal.
  assert.match(chrome.body, /Second paragraph/);
});

test("copy and read-aloud keep the prose only", () => {
  const plain = plainAnswerText(MIDDLE_SOURCES);
  assert.match(plain, /First paragraph/);
  assert.match(plain, /Second paragraph/);
  assert.doesNotMatch(plain, /Sources:/);
  assert.doesNotMatch(plain, /https?:\/\//);
  assert.doesNotMatch(plain, /Tools:/);
  assert.doesNotMatch(plain, /Verification:/);
  assert.doesNotMatch(plain, /Answered in/);
});

test("the screen still shows the tool and verification notes", () => {
  const chrome = splitAnswerChrome(MIDDLE_SOURCES);
  assert.match(chrome.tools, /Tools: Web research/);
  assert.match(chrome.verify, /Verification: 8 figures/);
  assert.match(chrome.footer, /Answered in 19 s/);
  const view = readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8");
  assert.match(view, /display\.tools \+ display\.verify \+ display\.data \+ display\.footer/);
});

test("rich copy drops chrome paragraphs by their text", () => {
  const rich = readFileSync(new URL("../webapp/src/utils/richCopy.ts", import.meta.url), "utf8");
  const plain = rich.replace(/\\/g, '');
  assert.ok(plain.includes("Verification:"), "verification paragraph must be dropped");
  assert.ok(plain.includes("Tools|Data|Sources?|References?|Citations?"), "chrome paragraphs must be dropped");
});
