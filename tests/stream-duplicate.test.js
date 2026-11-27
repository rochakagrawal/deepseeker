import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { translateEvent } from "../src/anthropic.js";
import { applyEvent } from "../webapp/src/services/chat/reply.ts";
import { collapseRepeatedAnswer } from "../src/lib/text.js";

const freshState = () => ({
  started: false,
  thinkIndex: -1,
  textIndex: -1,
  nextIndex: 0,
  title: null,
  sawText: false,
  stopped: false,
  text: "",
  resetPending: false,
});

const collect = (events) => {
  const state = freshState();
  const out = [];
  for (const event of events) out.push(...translateEvent(event, state, "req"));
  const text = out
    .filter((event) => event.type === "content_block_delta")
    .map((event) => event.delta?.text ?? "")
    .join("");
  return { out, text };
};

test("re-sending the whole answer only appends what is new", () => {
  const answer = "Yes to (a) and (b). I have run provider switches.";
  const withSources = `${answer} Sources: https://example.com`;
  const { out, text } = collect([
    { type: "delta", text: answer },
    { type: "reset" },
    { type: "delta", text: withSources },
  ]);
  assert.equal(text, withSources);
  // One text block, not two: no duplicate copy on screen.
  assert.equal(out.filter((event) => event.type === "content_block_start").length, 1);
});

test("an unchanged re-send adds nothing at all", () => {
  const answer = "The answer, complete.";
  const { text } = collect([
    { type: "delta", text: answer },
    { type: "reset" },
    { type: "delta", text: answer },
  ]);
  assert.equal(text, answer);
});

test("a real edit starts a block the client replaces", () => {
  const { out, text } = collect([
    { type: "delta", text: "Let me search for that. Real answer." },
    { type: "reset" },
    { type: "delta", text: "Real answer." },
  ]);
  const starts = out.filter((event) => event.type === "content_block_start");
  assert.equal(starts.length, 2);
  assert.equal(starts[1].content_block.replaces_previous, true);
  assert.equal(text, "Let me search for that. Real answer.Real answer.");
});

test("a replayed finished turn replaces what was on screen", () => {
  const { out } = collect([
    {
      type: "done",
      conversation: { messages: [{ role: "assistant", content: "Final answer." }] },
    },
  ]);
  const start = out.find((event) => event.type === "content_block_start");
  assert.equal(start.content_block.replaces_previous, true);
});

test("the client drops the earlier text for a replacement block", () => {
  const blocks = new Map();
  let reply = { blocks: [], status: "streaming" };
  reply = applyEvent(reply, { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: [] } }, 1, blocks);
  reply = applyEvent(reply, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "First copy." } }, 1, blocks);
  reply = applyEvent(
    reply,
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "", citations: [], replaces_previous: true } },
    1,
    blocks,
  );
  reply = applyEvent(reply, { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Second copy." } }, 1, blocks);
  assert.deepEqual(
    reply.blocks.map((block) => block.text),
    ["Second copy."],
  );
});

test("a retry without a cursor clears the half-answer before replaying", () => {
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /A retry with no cursor replays the turn from its first frame/);
  assert.match(store, /!resuming && reply\.blocks\.some\(\(block\) => block\.type === 'text'\)/);
  assert.match(store, /blocks: reply\.blocks\.filter\(\(block\) => block\.type !== 'text'\)/);
});

test("a stored answer that came back twice is collapsed to one copy", () => {
  const body = Array.from(
    { length: 12 },
    (_, i) =>
      `Point ${i + 1}: the answer explains trade-off ${i + 1}, cutover risk ${i + 1} and data migration ${i + 1} in detail.`,
  ).join(" ");
  const first = `**1. Do you have direct experience?**\n\n${body}`;
  // The second copy restarted and lost the bold markers.
  const second = `1. Do you have direct experience?\n\n${body}`;
  const notes = "\n\n_(Verification: 8 figures in this answer could not be found in the sources.)_\n\n_Tools: Web research_";
  const doubled = `${first}${second}${notes}`;
  const single = collapseRepeatedAnswer(doubled);
  assert.equal(single.split("Do you have direct experience").length - 1, 1);
  assert.match(single, /Tools: Web research/);
  assert.match(single, /Verification: 8 figures/);
  // A normal answer is untouched.
  assert.equal(collapseRepeatedAnswer(first), first);
});

test("the client collapses a doubled stored answer when it renders", () => {
  const view = readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8");
  assert.match(view, /collapseRepeatedAnswer/);
  const chrome = readFileSync(
    new URL("../webapp/src/services/chat/answerChrome.ts", import.meta.url),
    "utf8",
  );
  assert.match(chrome, /export const collapseRepeatedAnswer/);
});
