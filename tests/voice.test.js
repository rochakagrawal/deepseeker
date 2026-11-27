import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VOICE_NOTE } from "../src/lib/voice.js";

/**
 * The voice contract: form rules only. It exists because the same model reads
 * clearly in one harness and rambles in another, and the difference was the
 * absence of any instruction about how to answer.
 */
test("the voice contract is form only and says the six things (21 Nov)", () => {
  for (const rule of [
    "Lead with the answer",
    "the detail that makes it useful",
    "a short question still deserves",
    "what you do not know",
    "what you read in the user's material",
    "No preamble, no flattery, no emoji",
    "use a table",
    "numbered lists",
    "include every one that supports a point",
    "lead with it",
    "fence and its JSON are required",
    "say so and correct it",
  ]) {
    assert.ok(VOICE_NOTE.includes(rule), `missing rule: ${rule}`);
  }
  // No task instructions: this file must not name a tool, a document or a domain.
  assert.doesNotMatch(VOICE_NOTE, /tool|document|survey|create|generate/i);
});

test("the engine sends it on every turn (21 Nov)", () => {
  const engine = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(engine, /import \{ VOICE_NOTE \} from "\.\/lib\/voice\.js"/);
  assert.match(engine, /\/\/ Form, not content: how an answer should be shaped/);
  assert.match(engine, /VOICE_NOTE,/);
});
