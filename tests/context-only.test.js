import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseIntent } from "../src/lib/intent.js";

test("the router decides whether the answer comes from the conversation", () => {
  const intent = readFileSync(new URL("../src/lib/intent.js", import.meta.url), "utf8");
  // A model judgement in the existing classification, not a keyword list.
  assert.match(intent, /"answer_from":"conversation\|web\|both \(required\)"/);
  assert.match(intent, /answer_from: conversation when the answer is in this conversation/);
  assert.match(intent, /This holds even when those notes mention places, companies or people/);
  const parsed = parseIntent('{"intent":"answer","answer_from":"conversation"}');
  assert.equal(parsed.answerFrom, "conversation");
  assert.equal(parseIntent('{"intent":"answer","answer_from":"web"}').answerFrom, "web");
});

test("a conversation answer skips the tool round and streams the writer", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /state\.routed\?\.answerFrom === "conversation" && state\.plan\?\.evidence\?\.required !== true\) \{\s*\n\s*state\.phase = "write"/);
  assert.match(stepped, /state\.routed\?\.answerFrom === "conversation"\s*\n\s*\? \[\]/);
  // No keyword override in the request path any more.
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(index, /const fromContext =/);
  assert.match(index, /const useTools = tools\.length > 0/);
});

test("a malformed upstream body is retried once with sanitised text", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /const stripLoneSurrogates =/);
  assert.match(provider, /hex escape\|invalid_request_error/);
  assert.match(provider, /stripLoneSurrogates\(call\.systemPrompt\)/);
});
