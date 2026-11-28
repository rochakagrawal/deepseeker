import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// On iOS the edit button did nothing while an answer was streaming: it was
// disabled, and a disabled 28px icon looks exactly like an enabled one when
// there is no hover to reveal the state. Editing a question is "stop that
// answer and let me change it", which is what ChatGPT does too.

test("the edit button works while an answer is streaming", () => {
  const message = read("../webapp/src/components/messages/UserMessage.tsx");
  assert.match(message, /editMessage, retryUpload, stopReply/);
  // The edit button is not disabled by the busy flag.
  const at = message.lastIndexOf("IconEditOutline16");
  const end = message.indexOf("<BranchSwitcher", at);
  const edit = message.slice(at, end > at ? end : at + 700);
  assert.doesNotMatch(edit, /disabled=\{busy\}/);
  // Opening the editor stops the live reply.
  assert.match(edit, /if \(busy\) stopReply\(sessionId\)/);
  // Send is not gated on the stream either; saving the edit aborts it.
  assert.match(message, /const canSend = draft\.trim\(\) !== '' \|\| message\.files\.length > 0/);
});

test("editing a streaming question aborts the reply instead of refusing", () => {
  const store = read("../webapp/src/services/chat/store.ts");
  const edit = store.slice(store.indexOf("export const editMessage"), store.indexOf("export const selectMessageVersion"));
  assert.match(edit, /const live = getStreamController\(sessionId\)/);
  assert.match(edit, /live\.abort\(\)/);
  assert.doesNotMatch(edit, /if \(!session \|\| getStreamController\(sessionId\)\)/);
});

test("the edit target is finger-sized on touch screens", () => {
  const css = read("../webapp/src/components/messages/UserMessage.module.css");
  assert.match(css, /@media \(pointer: coarse\)/);
  assert.match(css, /\.actions button \{[\s\S]*min-width: 44px;[\s\S]*min-height: 44px;/);
});

test("opening the editor does not jump the list to the composer", () => {
  // The keyboard event is also fired by the edit textarea. The list jumped to
  // the bottom for it, which scrolled the editor off the top of the screen.
  const list = read("../webapp/src/components/messages/MessageList.tsx");
  assert.match(list, /data-message-editor/);
  const handler = list.slice(list.indexOf("const onKeyboard"), list.indexOf("const onCompose"));
  assert.match(handler, /active\.closest\('\[data-message-editor\]'\)/);

  const message = read("../webapp/src/components/messages/UserMessage.tsx");
  assert.match(message, /data-message-editor/);
  // And the editor brings itself into view once the keyboard has settled.
  assert.match(message, /scrollIntoView\(\{ block: 'center' \}\)/);
});
