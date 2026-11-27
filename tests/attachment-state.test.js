import test from "node:test";
import assert from "node:assert/strict";
import { isAttachmentUnreadable } from "../src/lib/attachmentState.js";

/**
 * The sticky-flag bug: once any past message mentioned an unreadable
 * attachment, every short question in that chat kept the "contents are not
 * available" note — even when a perfectly readable survey was attached. The
 * model then refused to fill a document it could actually read.
 */
test("a readable document clears an earlier unreadable attachment (21 Nov)", () => {
  const history = [
    { role: "user", content: "fill up this one\n\nA file \"old.docx\" is attached, but no text could be extracted from it. It is not a readable Word file." },
    { role: "assistant", content: "I couldn't read it." },
  ];
  // Before: the past mention alone poisoned the turn.
  assert.equal(
    isAttachmentUnreadable({ question: "fill up this one", messages: history }),
    true,
    "a short follow-up to a genuinely unreadable file is still flagged",
  );
  // Now: a readable attachment in this message wins.
  assert.equal(
    isAttachmentUnreadable({ currentReadable: true, question: "fill up this one", messages: history }),
    false,
    "a readable document must clear the note",
  );
  // An unreadable one still wins over everything.
  assert.equal(
    isAttachmentUnreadable({ currentUnreadable: true, currentReadable: true, question: "fill up this one", messages: history }),
    true,
  );
});

test("the old note does not leak past the recent turns (21 Nov)", () => {
  const old = { role: "user", content: "no text could be extracted from this file" };
  const recent = Array.from({ length: 6 }, (_, index) => ({ role: "user", content: `later question ${index}` }));
  assert.equal(isAttachmentUnreadable({ question: "fill in the new form", messages: [old, ...recent] }), false);
  // Pasted text lifts it too.
  assert.equal(
    isAttachmentUnreadable({ question: "x".repeat(700), messages: [old] }),
    false,
  );
});
