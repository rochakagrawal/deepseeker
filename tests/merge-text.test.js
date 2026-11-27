import test from "node:test";
import assert from "node:assert/strict";
import { sameUserText } from "../webapp/src/services/chat/mergeText.ts";

/**
 * The server stores the question WITH the extracted attachment text appended;
 * the client stores only what the user typed. Strict equality called those two
 * different conversations, so the cross-device merge refused every file-backed
 * conversation and the sync cursor froze behind it.
 */
test("a question and the same question plus injected file text are one message", () => {
  assert.equal(
    sameUserText(
      "[document attached]\ncan you answer this survey",
      '[document attached]\ncan you answer this survey\n\nThe attached document "Dialectica_Survey Follow up.docx" contains:\n\nExpert Follow-up Survey…'
    ),
    true
  );
});

test("the client's copy has no attachment markers, the server's does", () => {
  // What the panel actually stores for that survey question, and what the
  // server stores for the same turn.
  assert.equal(
    sameUserText(
      "can you answer this survey",
      '[document attached]\ncan you answer this survey\n\nThe attached document "…" contains:\n\nExpert…'
    ),
    true
  );
  assert.equal(sameUserText("[photo attached] what is this", "what is this"), true);
});

test("whitespace and identical text still match; different text does not", () => {
  assert.equal(sameUserText("hello", "  hello \n"), true);
  assert.equal(sameUserText("hello", "hello there"), true);
  assert.equal(sameUserText("hello there", "hello"), true);
  assert.equal(sameUserText("hello", "goodbye"), false);
  // An empty side is never a prefix match (two different messages can both be empty).
  assert.equal(sameUserText("", "anything"), false);
});

import { linkAppended } from "../webapp/src/services/chat/mergeText.ts";

/**
 * The UI renders a branch: rootMessageId → selectedChildId → … A merged message
 * that is only pushed into the array is in IndexedDB and invisible on screen —
 * which is exactly what "the iPhone's answer synced but never appeared" was.
 */
test("merged messages are linked into the visible branch", () => {
  const existing = [
    { id: "a", parentId: null, selectedChildId: "b" },
    { id: "b", parentId: "a", selectedChildId: undefined },
  ];
  const added = [
    { id: "c", parentId: null, selectedChildId: undefined },
    { id: "d", parentId: null, selectedChildId: undefined },
  ];
  const merged = linkAppended(existing, added, "a");
  assert.deepEqual(merged.map((m) => m.id), ["a", "b", "c", "d"]);
  assert.equal(merged[1].selectedChildId, "c", "the old tail must point at the first new message");
  assert.equal(merged[2].parentId, "b");
  assert.equal(merged[2].selectedChildId, "d");
  assert.equal(merged[3].selectedChildId, undefined);
});

test("a linear session stays linear, and a branched tail is left alone", () => {
  const linear = [{ id: "a" }, { id: "b" }];
  assert.equal(linkAppended(linear, [{ id: "c" }], undefined).length, 3);
  // The tail already points at its own child (the user branched there): do not
  // silently switch the visible branch to the merged copy.
  const branched = [{ id: "a", selectedChildId: "b" }, { id: "b", selectedChildId: "x" }];
  const out = linkAppended(branched, [{ id: "c" }], "a");
  assert.equal(out[1].selectedChildId, "x");
});

import { relinkAppendedTail } from "../webapp/src/services/chat/mergeText.ts";

test("a stored-but-unlinked appended tail is repaired on read", () => {
  // Exactly the damaged shape left in IndexedDB by the old merge.
  const session = {
    rootMessageId: "a",
    messages: [
      { id: "a", selectedChildId: "b" },
      { id: "b" },
      { id: "c", parentId: null },
      { id: "d", parentId: null },
    ],
  };
  assert.equal(relinkAppendedTail(session), true);
  assert.equal(session.messages[1].selectedChildId, "c");
  assert.equal(session.messages[2].parentId, "b");
  assert.equal(session.messages[2].selectedChildId, "d");
  assert.equal(session.messages[3].parentId, "c");
  // Idempotent: a second read changes nothing.
  assert.equal(relinkAppendedTail(session), false);
  // A real branch (parent present) is never relinked.
  const branched = {
    rootMessageId: "a",
    messages: [
      { id: "a", selectedChildId: "b" },
      { id: "b", selectedChildId: "x" },
      { id: "c", parentId: "a" },
    ],
  };
  assert.equal(relinkAppendedTail(branched), false);
});
