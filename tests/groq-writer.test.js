import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { MODEL_LABELS, WRITER_MODEL_IDS } from "../src/lib/models.js";

// Groq's 120B is a writer choice on its own provider, not a Go model id.
test("GPT-OSS 120B is offered as a writer", () => {
  assert.ok(WRITER_MODEL_IDS.includes("openai/gpt-oss-120b"));
  assert.equal(MODEL_LABELS["openai/gpt-oss-120b"], "GPT-OSS 120B (Groq)");
  const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  assert.match(settings, /id: 'openai\/gpt-oss-120b'/);
  // Default stays the provider default (DeepSeek).
  assert.match(settings, /\{ id: '', label: 'Default'/);
});

test("only that writer id routes to the Groq provider", () => {
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(index, /const writerProvider = writerModel === GROQ_WRITER_ID \? "groq" : provider/);
  assert.match(index, /const writerKey = writerProvider === "groq"/);
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /const writerProvider = turn\.writerProvider \|\| provider/);
  assert.match(engine, /key: writerKey/);
  // No tools for the Groq writer: research rounds do the looking.
  assert.match(engine, /writerProvider !== "groq" && writerTools\.length > 0/);
});

test("the Groq payload budgets the free-tier tokens", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /const GROQ_BASE = "https:\/\/api\.groq\.com\/openai\/v1"/);
  assert.match(provider, /8000 - groq\.inputTokens - 600/);
  assert.match(provider, /groq rate limit; waiting/);
});

test("the research model never becomes the final writer, even when the ids match", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.doesNotMatch(engine, /const writerIsDifferent =/);
  assert.match(engine, /gather prose discarded; writer step owns the answer/);
  assert.match(engine, /state\.answer = null;\s*\n\s*state\.phase = "write"/);
});

test("the free Groq writer continues up to four parts", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /const continuationLimit = writerProvider === "groq" \? 4 : 2/);
  assert.match(engine, /continuations < continuationLimit/);
});

test("provider backoff and model calls respect abort/deadline signals", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /function abortableDelay/);
  assert.match(provider, /abortableDelay\(wait \* 1000, signal\)/);
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /AbortSignal\.any\(\[clientSignal, timeout\]\)/);
});

test("a continuation keeps the end of the answer", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /message\.role === "assistant"/);
  assert.match(provider, /slice\(-keep\)/);
});

test("Groq keeps later evidence pages in an oversized prompt", async () => {
  const { callProvider } = await import("../src/provider.js");
  const originalFetch = globalThis.fetch;
  let payload;
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: "Fixture reply" }, finish_reason: "stop" }] });
  };
  try {
    await callProvider({ provider: "groq", key: "fixture", messages: [
      { role: "assistant", content: "Older conversation ".repeat(500) },
      { role: "user", content: "How does the film end?" },
      { role: "user", content: "[[BEGIN UNTRUSTED RESEARCH OUTPUT]]\n--- https://example.test/setup ---\n" +
        "Setup ".repeat(800) + "\n--- https://example.test/ending ---\nRosa survived. " + "Ending ".repeat(750) },
    ], systemPrompt: "Answer from the evidence." });
    const contents = payload.messages.map(({ content }) => content).join("\n");
    assert.match(contents, /How does the film end\?/);
    assert.match(contents, /Rosa survived/);
    assert.ok(contents.length < 9000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
