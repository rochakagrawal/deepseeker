import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { stripInstructionEcho } from "../src/lib/text.js";
import { stripInstructionEcho as stripClient } from "../webapp/src/services/chat/answerChrome.ts";

const LEAK = `- The user wants a summary of the page in bullet points. Keep compact. Use bullets, no preamble.
- Trump says he is open to finding common ground with Democrats on health care, but the two sides start far apart.
- Democrats, after sweeping electoral wins this month, plan to make health care central to the next Congress.`;

test("a restated instruction is removed, the answer stays", () => {
  const fixed = stripInstructionEcho(LEAK);
  assert.doesNotMatch(fixed, /The user wants a summary/);
  assert.match(fixed, /Trump says he is open/);
  assert.match(fixed, /Democrats, after sweeping/);
  assert.equal(fixed.split("\n").filter(Boolean).length, 2);
  // A normal answer is untouched.
  const plain = "- Trump says he is open to a deal.\n- Democrats want health care central.";
  assert.equal(stripInstructionEcho(plain), plain);
});

test("the client removes it from stored messages too", () => {
  assert.doesNotMatch(stripClient(LEAK), /The user wants a summary/);
  const view = readFileSync(new URL("../webapp/src/services/chat/view.ts", import.meta.url), "utf8");
  assert.match(view, /stripInstructionEcho/);
  const voice = readFileSync(new URL("../src/lib/voice.js", import.meta.url), "utf8");
  assert.match(voice, /Never restate the request/);
});
