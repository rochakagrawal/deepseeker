import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { limitsFor } from "../src/limits.js";

test("no product quotas: tools stay available and budgets are runaway guards", () => {
  const free = limitsFor({ PLAN: "free" });
  assert.ok(free.search >= 50 && free.reads >= 50 && free.calls >= 200);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // toolsForRound no longer hides a tool because a counter reached a number.
  const guard = stepped.slice(stepped.indexOf("export function toolsForRound"), stepped.indexOf("export function addUsage"));
  assert.doesNotMatch(guard, /counts\.web_search <|counts\.read_url <|counts\.image_search <|counts\.show_map </);
  assert.match(guard, /return tools\.filter\(filter\)/);
  // The only message left is the platform ceiling for one invocation.
  assert.doesNotMatch(stepped, /Search budget for this answer is used/);
  assert.match(stepped, /This step's request budget is used/);
});

test("the writer can call a tool mid answer and continue", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /const writerTools =\s*\n\s*state\.routed\?\.noTools \|\| state\.plan\?\.intent === "form" \|\| state\.routed\?\.answerFrom === "conversation"/);
  assert.match(stepped, /\.\.\.\(writerProvider !== "groq" && writerTools\.length > 0 \? \{ tools: writerTools, toolChoice: "auto" \} : \{\}\)/);
  assert.match(stepped, /while \(\s*Array\.isArray\(answer\.toolCalls\)/);
  assert.match(stepped, /role: "assistant",\s*\n\s*content: answer\.text \|\| null,\s*\n\s*tool_calls: answer\.toolCalls/);
  // The prose before a tool call is a preamble, not the answer: merging it
  // with the final answer put two answers and two footers in one bubble.
  assert.match(stepped, /answer = \{ \.\.\.part, text: String\(part\.text \|\| ""\) \}/);
  assert.match(stepped, /The prose before a tool call is a preamble/);
  // A tool failure is written into the thread, not swallowed.
  assert.match(stepped, /The \$\{name\} tool failed: .*Say so plainly/);
});
