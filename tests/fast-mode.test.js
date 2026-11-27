import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const client = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");
const turnlog = readFileSync(new URL("../src/turnlog.js", import.meta.url), "utf8");

test("Fast mode is one call: no tools and no past conversations", () => {
  assert.match(server, /const fastRequested = requestedEffort === "none"/);
  assert.match(server, /!fastRequested && toolsAvailable\(env\) \? selectedGroups\(body\.tools\) : null/);
  // The globe is the only exception, and only the web tool survives it.
  assert.match(server, /web: true, code: false, image: false/);
  assert.match(server, /body\.referenceHistory === true && !fastRequested/);
});

test("a stalled stream is retried on a fresh connection after 20 seconds", () => {
  assert.match(client, /if \(Date\.now\(\) - lastByteAt < 20000\) return;/);
  assert.match(client, /No response in 20s — retrying on a fresh connection…/);
  assert.match(client, /retried: true, reuseLast: true, requestId/);
  // Heartbeats received while the model thinks keep the watchdog quiet.
  assert.match(client, /lastByteAt = Date\.now\(\);\s*\n\s*buffer \+= decoder\.decode/);
});

test("a retry during a running turn waits for it and replays the answer", () => {
  assert.match(server, /function waitForRunningTurn\(env, requestId, conversationId, owner = ""\)/);
  assert.match(server, /if \(began\.status === "running" && !io\.own\) return \{ waitFor: began \}/);
  assert.match(server, /send\(\{ type: "status", text: "Waiting for the answer already in progress…" \}\)/);
});

test("first-token time is recorded for diagnosis", () => {
  assert.match(server, /firstTokenMs: state\.firstDeltaMs/);
  assert.match(turnlog, /first_token_ms = \?/);
  assert.match(turnlog, /Number\(patch\.firstTokenMs \|\| 0\)/);
});

test("Fast mode falls back to the direct API when no first token arrives", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /firstTokenFallbackMs = 0/);
  assert.match(provider, /setTimeout\(\(\) => local\.abort\(\), firstTokenFallbackMs\)/);
  assert.match(provider, /const timedOut = local\?\.signal\.aborted === true/);
  assert.match(provider, /no first token in time, falling back to deepseek/);
  assert.match(server, /firstTokenFallbackMs: turn\.fastRequested \? 20_000 : 0/);
});

test("the Mac panel is kept awake only while an answer is pending", () => {
  assert.match(client, /function postBusy\(busy\)/);
  assert.match(client, /busy = true;\s*\n\s*postBusy\(true\)/);
  assert.match(client, /postBusy\(false\);/);
});

test("the Fast labels describe one call with no tools", () => {
  assert.match(client, /Fast mode: one quick call, no tools or past chats/);
  assert.match(client, /Fast — one call, no tools or past chats/);
  assert.match(client, /Fast mode: one call, no tools, no past chats/);
  assert.doesNotMatch(client, /reasoning off, even during tool use/);
  assert.doesNotMatch(client, /including tool use/);
});
