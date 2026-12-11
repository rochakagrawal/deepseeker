import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseImportedMessageId, pickTraceForMessage } from "../src/lib/trace.js";
import { revisionIsUsable } from "../src/stepped.js";

// The Components panel 404'd for every message: traces are keyed by the
// turn's request id, but the panel fetched by the client's message id — a
// different random id for local messages, and `${conversation}:${index}`
// for imported ones. Neither ever equals a turn_id.

test("imported message ids parse to conversation and index", () => {
  assert.deepEqual(parseImportedMessageId("smoke-muse-ember-2:1"), { conversationId: "smoke-muse-ember-2", index: 1 });
  assert.deepEqual(parseImportedMessageId("a:b:3"), { conversationId: "a:b", index: 3 });
  assert.equal(parseImportedMessageId("da8f1e10-6e52-4e3b-8bf3-d67d22c7405f"), null);
  assert.equal(parseImportedMessageId("conv:notanumber"), null);
  assert.equal(parseImportedMessageId(""), null);
});

test("a legacy imported message resolves to its own trace, not a neighbour's", () => {
  const messages = [
    { role: "user", content: "q1", timestamp: 90_000 },
    { role: "assistant", content: "a1", timestamp: 100_000 },
    { role: "user", content: "q2", timestamp: 190_000 },
    { role: "assistant", content: "a2", timestamp: 200_000 },
  ];
  const traces = [
    { turn: "t1", outcome: { endedAt: 101_500 } },
    { turn: "t2", outcome: { endedAt: 201_000 } },
  ];
  assert.equal(pickTraceForMessage(traces, messages, 1).turn, "t1");
  assert.equal(pickTraceForMessage(traces, messages, 3).turn, "t2");
  // A user message has no trace of its own.
  assert.equal(pickTraceForMessage(traces, messages, 0), null);
  assert.equal(pickTraceForMessage([], messages, 1), null);
});

test("the legacy match refuses a trace outside the timestamp window", () => {
  const messages = [{ role: "assistant", content: "a", timestamp: 100_000 }];
  const traces = [{ turn: "far-away", outcome: { endedAt: 100_000 + 3_600_000 } }];
  assert.equal(pickTraceForMessage(traces, messages, 0), null);
});

test("the panel and the stored history carry the turn's request id", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const panel = read("../webapp/src/components/messages/TracePanel.tsx");
  assert.match(panel, /const traceId = requestId \|\| messageId/);
  const message = read("../webapp/src/components/messages/AssistantMessage.tsx");
  assert.match(message, /<TracePanel messageId=\{message\.id\} requestId=\{message\.requestId\} \/>/);
  const sync = read("../webapp/src/services/chat/dsSync.ts");
  assert.match(sync, /requestId: asString\(row\.requestId\) \|\| asString\(row\.id\)/);
  // Stored assistant messages now carry the turn id the trace is keyed by.
  assert.match(read("../src/stepped.js"), /id: state\.requestId,/);
  assert.match(read("../src/index.js"), /id: requestId,/);
  // And the endpoint falls back to the conversation match for older imports.
  const index = read("../src/index.js");
  assert.match(index, /parseImportedMessageId\(id\)/);
  assert.match(index, /pickTraceForMessage\(traces, conversation\?\.messages/);
});

test("a degraded revision cannot replace the grounded draft", () => {
  const draft =
    "Today in Singapore is Friday, 11 December 2026 [1][2].\n\n" +
    "Current CNA headline: HDB to launch more two-room flexi flats [1]. " +
    " ".repeat(1) +
    Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  // The live failure: meta-talk about its inputs, every citation gone.
  const degraded =
    "Today is Friday, 11 December 2026.\n\n" +
    "I cannot verify a current Singapore news headline from the supplied revision excerpt or supporting source for that item.";
  assert.equal(revisionIsUsable(draft, degraded), false);
  // Shrinking to a stub is not a repair either.
  assert.equal(revisionIsUsable(draft, "A much shorter answer [1]."), false);
  assert.equal(revisionIsUsable(draft, ""), false);
  // A revision that keeps citations and covers the missing item stands.
  const repaired = `${draft}\n\nThe headline is reported by CNA today [1].`;
  assert.equal(revisionIsUsable(draft, repaired), true);
});
