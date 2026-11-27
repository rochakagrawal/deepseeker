import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("iOS can queue a follow-up while an answer is running", () => {
  const input = readFileSync(
    new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url),
    "utf8",
  );
  // While streaming, a typed message still gets its own send button; the stop
  // button stays next to it. Without this, iOS showed only stop.
  assert.match(input, /text\.trim\(\) \? \(\s*<button[\s\S]{0,220}aria-label=\{t\('queueSend'\)\}/);
  assert.match(input, /aria-label=\{t\('queueSend'\)\}[\s\S]{0,200}onClick=\{send\}/);
  assert.match(input, /aria-label=\{t\('chatInputStopButtonTooltip'\)\}/);
  // Enter does the same thing, which is the desktop path.
  assert.match(input, /if \(sessionId !== null && streaming\) \{[\s\S]{0,200}useDsQueue\.getState\(\)\.enqueue/);
  const en = readFileSync(new URL("../webapp/src/i18n/en.ts", import.meta.url), "utf8");
  assert.match(en, /queueSend:/);
  assert.match(en, /queueSendTooltip:/);
});
