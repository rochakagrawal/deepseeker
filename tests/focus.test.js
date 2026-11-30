import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { passages, rankPassages, focusedReading, readingNote } from "../src/lib/focus.js";

const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");

/**
 * Focused reading decides what the model sees of a page longer than the read
 * budget. The old behaviour — first 8,600 characters, then "… (truncated)" —
 * made the model answer from a page's navigation, or claim silence about text
 * it never saw. These pin the fix: the passages that answer the question come
 * back, in reading order, and every partial read names what was examined.
 */

/** A synthetic page: irrelevant navigation, then the answer, then more filler. */
function longPage() {
  const filler = (seed) =>
    Array.from({ length: 12 }, (_, i) =>
      `Paragraph ${seed}-${i} discusses unrelated topics such as shipping rates, cookie policies and newsletter signups. It continues at length about nothing the reader asked for. This sentence pads the paragraph so it is long enough to count as a real reading unit.`,
    ).join("\n\n");
  return [
    "Navigation Home Products Docs Pricing Blog Contact. Sign in. Get started free.",
    filler(1),
    "The retry budget is the answer. A request may be retried at most twice, and the second retry must use exponential backoff starting at 250 milliseconds. Retries are counted per request, not per connection, and the budget resets when a response is received.",
    filler(2),
  ].join("\n\n");
}

test("paragraph text splits into reading-sized passages", () => {
  const parts = passages(longPage(), 400);
  assert.ok(parts.length >= 4, `expected several passages, got ${parts.length}`);
  for (const part of parts) {
    assert.ok(part.length <= 700, `a passage is too big to select with: ${part.length}`);
  }
  assert.ok(parts.some((part) => part.includes("retry budget")), "the answer survived the split");
});

test("a page with no paragraph breaks still splits, by sentence", () => {
  // Some read tiers return the page as one enormous line.
  const oneLine = Array.from({ length: 40 }, (_, i) =>
    `Sentence number ${i} talks about unimportant things and ends with a period.`,
  ).join(" ");
  const parts = passages(oneLine, 300);
  assert.ok(parts.length >= 3, `expected sentence passages, got ${parts.length}`);
  assert.ok(parts.every((part) => part.length <= 600));
});

test("the passage that answers the question outranks the navigation", () => {
  const parts = passages(longPage(), 400);
  const order = rankPassages(parts, "what is the retry budget and backoff");
  assert.equal(parts[order[0]].includes("retry budget"), true, "the answer must rank first");
  assert.notEqual(parts[order[0]].includes("Sign in"), true, "navigation must not rank first");
});

test("stopwords and tiny words do not drive the ranking", () => {
  const parts = ["The the the and the of.", "The connection timeout is 30 seconds."];
  const order = rankPassages(parts, "what is the connection timeout?");
  assert.equal(order[0], 1, "the meaningful passage wins over repeated stopwords");
});

test("a page within the budget needs no selection", () => {
  assert.equal(focusedReading("short page", "anything", 8600), null);
  assert.equal(focusedReading("x".repeat(8600), "anything", 8600), null);
});

test("focused selection returns the answer, in reading order, within budget", () => {
  const page = longPage();
  const picked = focusedReading(page, "retry budget exponential backoff", 1600);
  assert.ok(picked, "a long page must be focused, not returned whole");
  assert.ok(picked.read < picked.total, "the note must know the read was partial");
  assert.ok(picked.text.includes("retry budget"), "the answer is in the selection");
  assert.ok(picked.text.length <= 1700, `selection must respect the budget: ${picked.text.length}`);
  // Document order is kept, so citations and context stay coherent.
  const answer = picked.text.indexOf("retry budget");
  const filler = picked.text.indexOf("Paragraph 1-0");
  if (filler !== -1) assert.ok(filler < answer, "earlier passages stay earlier");
});

test("the selection cannot be one enormous passage when nothing else fits", () => {
  // A single relevant block longer than the budget is sliced to the cap; the
  // caller's honesty note records that the rest was not examined.
  const page = `${"Irrelevant filler. ".repeat(600)}\n\n${"The answer is here: the quota is 5,000 operations per day. ".repeat(80)}`;
  const picked = focusedReading(page, "what is the quota", 800);
  assert.ok(picked, "selection must still run");
  assert.ok(picked.text.includes("quota"), "the best passage is still represented");
  assert.ok(picked.text.length <= 800, `selection was ${picked.text.length} characters`);
});

test("the honesty note is measurable, and absent only for a full read", () => {
  assert.equal(readingNote(4000, 4000, false), "", "a complete read makes no apology");
  const note = readingNote(8600, 42300, false);
  assert.match(note, /8,600 of 42,300 characters read \(20%\)/);
  assert.match(note, /unverified/, "the absence claim must be downgraded, not deleted");
  const focused = readingNote(1600, 42300, true);
  assert.match(focused, /best match the question/);
  assert.match(focused, /4% of this 42,300/);
});

test("read_url takes a question and answers with the matched passages", () => {
  assert.match(mcp, /async function runReadUrl\(env, url, focus = ""\)/);
  assert.match(mcp, /const picked = focusedReading\(text, focus, 8600\)/);
  assert.match(mcp, /readingNote\(picked\.read, picked\.total, true\)/);
  // The partial read that stays at the top of the page still carries the note.
  assert.match(mcp, /readingNote\(8600, text\.length, false\)/);
});

test("the read_url schema tells the model it can ask the page a question", () => {
  const schema = mcp.slice(mcp.indexOf("const READ_TOOL"));
  assert.match(schema, /focus: \{/);
  assert.match(schema, /the passages that match this are returned/);
});

test("research reads each page against the question, and says when text was cut", () => {
  assert.match(mcp, /focusedReading\(page\.text, question, 3200\)/);
  assert.match(mcp, /page\.text\.length\.toLocaleString\("en-US"\)\} characters/);
  assert.match(mcp, /does not mention something is unverified/);
});

test("every read tier reports whether it hit its cap", () => {
  assert.match(mcp, /const PAGE_TEXT_CHARS = 16000/);
  assert.match(mcp, /truncated: text\.length > PAGE_TEXT_CHARS/, "jina");
  assert.match(mcp, /truncated: markdown\.length > PAGE_TEXT_CHARS/, "firecrawl");
  assert.match(mcp, /truncated: text\.length > PAGE_TEXT_CHARS \};/, "pageText");
  assert.match(mcp, /truncated: own\.truncated/);
  assert.match(mcp, /truncated: jina\.truncated/);
  assert.match(mcp, /truncated: firecrawl\.truncated/);
});
