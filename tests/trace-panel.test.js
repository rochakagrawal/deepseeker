import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseImportedMessageId, pickTraceForMessage } from "../src/lib/trace.js";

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

test("no revision passes remain: drafts stand, labelled when unchecked", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // The rewrite-after-the-fact passes that replaced grounded drafts with
  // worse rewrites (measured live with Muse Ember) are gone entirely.
  assert.doesNotMatch(stepped, /reviseWithSearch|reviseAnswer|revisionIsUsable/);
  assert.doesNotMatch(stepped, /researchDraftPrompt|deepenedForProse/);
  assert.doesNotMatch(stepped, /one deepening pass ran|Checking the full answer/);
  // The honest labels remain.
  assert.match(stepped, /state\.evidenceUnchecked = true/);
  assert.match(stepped, /state\.phantomSearchUncorrected = true/);
  assert.match(stepped, /Claims to treat with caution/);
});

test("direct agent mode is Muse-to-Muse only and skips the engine chain", () => {
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(index, /writerModel === MUSE_EMBER_FREE_ID &&\s*\n\s*researchModel === MUSE_EMBER_FREE_ID/);
  assert.match(index, /fastRequested !== true/);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /directAgent: turn\.directAgent === true/);
  // No classifier route, no planner pass, no gather rounds, no coverage review.
  assert.match(stepped, /!turn\.nativeSearch && !turn\.directAgent/);
  assert.match(stepped, /!turn\.directAgent &&\s*\n\s*!turn\.nativeSearch/);
  assert.match(stepped, /if \(turn\.directAgent\) \{\s*\n\s*state\.phase = "write";/);
  assert.match(stepped, /return !turn\.directAgent &&/);
  // The writer loop gets the plan's round budget instead of two gap rounds.
  assert.match(stepped, /turn\.directAgent \? Math\.max\(2, Number\(state\.limits\?\.rounds\)/);
  // No classifier verdict in direct mode: the heuristic lightweight default
  // must not caveat stable answers the model chose not to search for.
  assert.match(stepped, /!\(turn\.directAgent && state\.plan\?\.evidence\?\.lightweight === true\)/);
  // Media is the model's choice in direct mode: the heuristic text plan must
  // not deny image tools or strip gallery/map/chart cards (measured live on
  // "who is bill clinton": text-only solely because of the text plan's denies).
  assert.match(stepped, /allowedCards: \[\.\.\.STRUCTURED_CARDS\]/);
  assert.match(stepped, /if \(turn\.directAgent\) \{\s*\n {4}\/\/ Direct mode: presentation is heuristic only/);
  assert.match(stepped, /state\?\.turn\?\.directAgent\) \{\n {6}const available/);
  assert.match(stepped, /call image_search in the same first round as your evidence search/);
  assert.match(stepped, /call image_search in your first round alongside your evidence search/);
  assert.match(stepped, /if \(!state\.turn\?\.directAgent && !\["visual", "photo", "gallery"\]\.includes\(kind\)\) return;/);
});
