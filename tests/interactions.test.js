import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/**
 * Interactions compared against LibreChat and adopted where they close a real
 * gap (17 Nov 2026): a durable queue, an always-reachable stop, answer-now
 * escalation, continue-after-stop, kept regenerate versions, a tail button
 * while streaming, and chat export. UI-only: no model, router or prompt
 * changes, and no keyword gates anywhere.
 */
test("the queued queue survives a reload", () => {
  // The queue used to be an in-memory Map keyed by a random per-load id: a
  // reload silently dropped every queued follow-up.
  assert.match(pwa, /const QUEUE_KEY = "ds\.queue\.v1";/);
  assert.match(pwa, /function loadQueue\(\)/);
  // Loaded at startup, saved from the one place every mutation repaints.
  assert.match(pwa, /^\s*loadQueue\(\);$/m);
  assert.match(pwa, /function saveQueue\(\)/);
  const renderQueue = pwa.slice(pwa.indexOf("function renderQueue()"), pwa.indexOf("function takeQueued"));
  assert.match(renderQueue, /saveQueue\(\);/);
  // The key is stable across reloads: the local id is remembered per server id.
  assert.match(pwa, /const known = conversation\.id \? localIds\[conversation\.id\] : "";/);
  assert.match(pwa, /const LOCAL_IDS_KEY = "ds\.localIds\.v1";/);
  assert.match(pwa, /localIds\[result\.id\] = target\.localId;/);
});

test("stop lives on the send button alone — no second stop control", () => {
  // A separate stop chip next to send showed two stop buttons at once during
  // a run (reported on the phone, 17 Nov). The existing affordance stays: the
  // send button becomes stop while busy, and an empty field means stop.
  assert.doesNotMatch(pwa, /stopChip/);
  assert.doesNotMatch(pwa, /stop-chip/);
  // The two-meaning send button is untouched: empty field stops.
  const start = pwa.indexOf("async function send(explicitText, options = {}) {");
  const head = pwa.slice(start, start + 1200);
  assert.match(head, /if \(!pending\) \{\s*stopStreaming\(\);/);
});

test("a queued row can be answered now, interrupting the current run", () => {
  assert.match(pwa, /data-queue-now=/);
  const handler = pwa.slice(pwa.indexOf('$("queueStrip").addEventListener("click"'), pwa.indexOf('$("queueStrip").addEventListener("click"') + 1600);
  // Busy: stop the running answer, then the finally block takes over.
  assert.match(handler, /stopStreaming\(\);/);
  // Idle: send immediately.
  assert.match(handler, /void send\(answerNow\);/);
  // The finally block drains it; if the slot was taken it rejoins the front.
  const drain = pwa.slice(pwa.indexOf("if (answerNow) {"), pwa.indexOf("if (answerNow) {") + 900);
  assert.match(drain, /list\.unshift\(\{ text \}\);/);
});

test("a stopped answer can be continued, not only re-asked", () => {
  assert.match(pwa, /class="cont" type="button"/);
  assert.match(pwa, /\\\(\\\.\.\.|Continue exactly where you left off/s);
  const cont = pwa.match(/void send\(\s*"Continue exactly where you left off[^"]*"\s*,\s*\{ displayText: "Continue" \},?\s*\);/);
  assert.ok(cont, "Continue sends a carry-on prompt with a tidy display text");
  // Only offered on the message that actually stopped.
  assert.match(pwa, /\?\s*`<button class="cont"/);
});

test("regenerate keeps the replaced answers as paged variants", () => {
  const regen = pwa.slice(pwa.indexOf("async function regenerate()"), pwa.indexOf("const READ_SCALES"));
  // Older-to-newer order preserved, content travels with the request.
  assert.match(regen, /replaced\.unshift\(messages\.pop\(\)\.content\);/);
  assert.match(regen, /variants: replaced/);
  // The done handler attaches them to the fresh answer and syncs.
  const attach = pwa.slice(pwa.indexOf("fresh.variants = options.variants;") - 400, pwa.indexOf("fresh.variants = options.variants;") + 300);
  assert.match(attach, /fresh\?\.role === "assistant"/);
  assert.match(attach, /fresh\.vi = options\.variants\.length;/);
  assert.match(attach, /persistMessages\(\);/);
  // The switcher swaps content with the paged variant and persists.
  const vnav = pwa.slice(pwa.indexOf("button.vnav"), pwa.indexOf("button.vnav") + 1400);
  assert.match(vnav, /message\.content = shown;/);
  assert.match(vnav, /message\.vi = next;/);
  assert.match(vnav, /persistMessages\(\);/);
  assert.match(pwa, /class="variants"/);
});

test("a tail button returns to the newest answer only while streaming", () => {
  // The old floating jump bar (message-to-message navigation) stays gone; this
  // is a single ↓ that only exists mid-stream when the reader scrolled away.
  assert.doesNotMatch(pwa, /id="jumpBar"/);
  assert.match(pwa, /id="tailBtn"/);
  const logic = pwa.slice(pwa.indexOf("function updateTailBtn()"), pwa.indexOf("function updateTailBtn()") + 700);
  // Gated on busy: no button while reading settled content.
  assert.match(logic, /view === "chat" && busy && dist > 280/);
  assert.match(pwa, /\$\("tailBtn"\)\.addEventListener\("click"/);
});

test("a conversation can be exported as text", () => {
  // Reachable from the swipe strip (the touch path), not only the row menu.
  assert.match(pwa, /class="act exp" data-action="export"/);
  assert.match(pwa, /<button type="button" data-act="export" role="menuitem">Export chat<\/button>/);
  const exp = pwa.slice(pwa.indexOf("async function exportChat("), pwa.indexOf("async function exportChat(") + 2200);
  assert.match(exp, /await loadConversations\(\);/, "a byte-budgeted stub is refetched whole");
  assert.match(exp, /withoutTiming\(m\.content/, "the export leaves the timing footer out");
  assert.match(exp, /navigator\.canShare\?\.\(\{ files: \[file\] \}\)/);
  assert.match(exp, /copyMessage\(text\)/, "no share sheet means copy, not silence");
  // Three swipe actions now: the reveal distance grew with them (3 × 84px).
  assert.match(pwa, /translateX\(-252px\)/);
});

test("no keyword gates crept into any of it", () => {
  // Tool and feature choices read state, never the question's words.
  for (const marker of ["data-queue-now", "class=\"cont\"", "button.vnav", "data-act=\"export\""]) {
    const at = pwa.indexOf(marker);
    const region = pwa.slice(Math.max(0, at - 200), at + 400);
    assert.doesNotMatch(region, /\.toLowerCase\(\)\.includes\(/, `${marker} must not be keyword-gated`);
  }
});
