import assert from "node:assert/strict";
import test from "node:test";
import { acceptanceFailures, answerFailures, applyAnswerEvent, countVisualImages } from "../bench/acceptance.mjs";

const fresh = () => ({ visible: "", saved: null, tools: [], done: false });
const done = (content, incomplete = false) => ({
  type: "done", incomplete, conversation: { messages: [{ role: "assistant", content }] },
});

test("release acceptance measures the final answer after a stream replacement", () => {
  const state = fresh();
  applyAnswerEvent(state, { type: "delta", text: "Old draft" });
  applyAnswerEvent(state, { type: "reset" });
  applyAnswerEvent(state, { type: "delta", text: "Final" });
  applyAnswerEvent(state, done("Final"));
  assert.deepEqual(answerFailures(state), []);
});

test("release acceptance flags unfinished and divergent responses", () => {
  const state = fresh();
  assert.match(answerFailures(state)[0], /before completion/);
  applyAnswerEvent(state, done("Recovered text", true));
  assert.deepEqual(answerFailures(state), ["answer is marked incomplete", "streamed and saved answers differ"]);
});

test("a long response fails when it omits the expected answer or calls a tool", () => {
  const failures = acceptanceFailures({ text: "The computer has many parts.".repeat(90), cards: [], tools: ["research"] },
    { requiredContent: { "CPU expansion": "central processing unit" }, noTools: true });
  assert.deepEqual(failures, ["missing CPU expansion", "called tools for a direct question"]);
});


test("release acceptance counts visual cards and flags slow first text", () => {
  const body = 'See this.\n\n```gallery\n{"images":[{"url":"https://example.test/sky.jpg"}]}\n```';
  const images = countVisualImages(body);
  assert.equal(images, 1);
  assert.deepEqual(acceptanceFailures({ text: body, images, firstDelta: 0 }, { maxFirstSeconds: 15 }), []);
  assert.deepEqual(acceptanceFailures({ text: body, images, firstDelta: 20 },
    { images: true, maxFirstSeconds: 15 }), ["first text exceeded 15s"]);
});

test("chat acceptance catches format, ordering and stale content", () => {
  const result = { text: "Safety first. Speed is next. Room Ash.", words: 7, images: 0 };
  assert.deepEqual(acceptanceFailures(result, {
    maxWords: 5,
    singleSentence: true,
    contentOrder: ["Speed", "Safety"],
    forbiddenContent: { "old room": "Room Ash" },
  }), [
    "unexpected old room",
    "exceeded 5 words",
    "expected one sentence without headings or lists",
    "missing or out of order: Safety",
  ]);
});

test("live grading accepts nonbreaking typography and catches an extra paragraph", () => {
  const result = { text: "Speed\nA 4‑day improvement.\n\nSafety\nRoom Elm.", words: 8 };
  const expect = { paragraphs: 2, requiredContent: { improvement: "4-day", room: "Room Elm" } };
  assert.deepEqual(acceptanceFailures(result, expect), []);
  assert.deepEqual(acceptanceFailures({ ...result, text: result.text + "\n\nConclusion." }, expect), ["expected 2 paragraphs"]);
});

test("research benchmark distinguishes inline citations from a bibliography and enforces opted-in deadlines", () => {
  const result = { text: "First claim.\n\nSources:\n1. [Example](https://example.test)", seconds: 54 };
  const expect = { minInlineCitations: 1, enforceMaxSeconds: true, maxSeconds: 45 };
  assert.deepEqual(acceptanceFailures(result, expect), ["verified inline citations missing", "completion exceeded 45s"]);
  assert.deepEqual(acceptanceFailures({ text: "First claim [[1]](https://example.test).", seconds: 40 }, expect), []);
});
