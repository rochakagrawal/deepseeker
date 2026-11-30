import assert from "node:assert/strict";
import test from "node:test";
import { contextMessages, evidenceNote, sourceOfTools } from "../src/lib/context.js";

// A follow-up is only as good as what the previous turn left behind. These
// tests cover the state that the router used to lack: which source answered,
// and what was looked up.

test("the source of a turn is derived from the tools it ran", () => {
  assert.equal(sourceOfTools([{ name: "gmail_search", ok: true }]), "gmail");
  assert.equal(sourceOfTools([{ name: "gmail_read", ok: true }, { name: "research", ok: true }]), "gmail");
  assert.equal(sourceOfTools([{ name: "calendar_list_events", ok: true }]), "calendar");
  assert.equal(sourceOfTools([{ name: "research", ok: true }]), "web");
  assert.equal(sourceOfTools([{ name: "web_search", ok: true }, { name: "read_url", ok: true }]), "web");
  assert.equal(sourceOfTools([{ name: "market", ok: true }]), "market");
  // A failed tool did not answer anything.
  assert.equal(sourceOfTools([{ name: "gmail_search", ok: false }]), "");
  assert.equal(sourceOfTools([]), "");
});

test("the note names the source and the lookups, not the evidence", () => {
  assert.equal(evidenceNote(null), "");
  assert.equal(
    evidenceNote({
      source: "gmail",
      lookups: [{ name: "gmail_search", args: { query: "Third Bridge", max_results: 25 } }],
    }),
    `[This turn's sources: gmail; lookups: gmail_search({"query":"Third Bridge","max_results":25})]`,
  );
  // Page bodies and tokens are not arguments worth carrying.
  assert.equal(
    evidenceNote({ source: "web", lookups: [{ name: "research", args: { query: "basel iv", body: "x".repeat(500) } }] }),
    `[This turn's sources: web; lookups: research({"query":"basel iv"})]`,
  );
});

test("the next turn's context carries the previous source", () => {
  const context = contextMessages([
    { role: "user", content: "Third Bridge: Survey on Financial Data (50 USD, 12 minutes grace neary.." },
    {
      role: "assistant",
      content: "The payment is in transit; the payout email says 5 to 10 business days.",
      evidence: {
        source: "gmail",
        lookups: [{ name: "gmail_search", args: { query: "Third Bridge" } }],
      },
    },
    { role: "user", content: "Which invitation are you referring to?" },
  ]);
  assert.equal(context.length, 3);
  assert.equal(context[0].content.includes("sources:"), false);
  assert.match(context[1].content, /^The payment is in transit/);
  assert.match(context[1].content, /\[This turn's sources: gmail; lookups: gmail_search\(\{"query":"Third Bridge"\}\)\]$/);
  // The question itself is untouched: the note belongs to the turn it describes.
  assert.equal(context[2].content, "Which invitation are you referring to?");
});

test("the newest answer carries its depth so an expansion follow-up stays expansive", () => {
  const context = contextMessages([
    {
      role: "assistant",
      content: "A detailed answer.",
      answerState: { depth: "detailed", longForm: "advisory", targetWords: 1800, structure: ["options", "trade-offs"] },
    },
    { role: "user", content: "Go deeper." },
  ]);
  assert.match(context[0].content, /Previous answer shape: detailed advisory; target about 1800 words; sections: options, trade-offs/);
  assert.match(context[0].content, /follow-up asking to expand or go deeper should keep or increase this depth/);
});

test("an assistant message without a recorded source is unchanged", () => {
  const context = contextMessages([
    { role: "assistant", content: "A plain answer." },
    { role: "tool", content: "raw output" },
  ]);
  assert.deepEqual(context, [{ role: "assistant", content: "A plain answer." }]);
});

test("only the newest answer carries what it read", () => {
  const messages = [
    { role: "user", content: "first" },
    {
      role: "assistant",
      content: "an older answer",
      evidence: {
        source: "gmail",
        digests: [{ name: "gmail_read", args: { message_id: "old" }, digest: "older mail body" }],
      },
    },
    { role: "user", content: "second" },
    {
      role: "assistant",
      content: "the newest answer",
      evidence: {
        source: "gmail",
        lookups: [{ name: "gmail_search", args: { query: "Third Bridge" } }],
        digests: [
          {
            name: "gmail_read",
            args: { message_id: "1a20f42c" },
            digest: "Third Bridge: payment processed on 24 Nov, allow 5 to 10 business days.",
          },
        ],
      },
    },
    { role: "user", content: "Which invitation?" },
  ];
  const context = contextMessages(messages);
  const older = context[1].content;
  const newest = context[3].content;
  assert.match(older, /sources: gmail/);
  assert.equal(older.includes("What it read"), false);
  assert.match(newest, /\[What it read:/);
  assert.match(newest, /gmail_read\(\{"message_id":"1a20f42c"\}\) → Third Bridge: payment processed/);
});

test("the digest block is bounded", () => {
  const evidence = {
    source: "web",
    digests: Array.from({ length: 8 }, (_, index) => ({
      name: "research",
      args: { query: `q${index}` },
      digest: "x".repeat(700),
    })),
  };
  const note = evidenceNote(evidence, { digests: true });
  // The carry is larger now (full passages, not names), but still bounded.
  assert.ok(note.length < 6000, `note was ${note.length} characters`);
});
