import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * A new conversation starts clean: OpenCode Go, float off, search off,
 * Deep Think off, Fast off. The toggles are global preferences, so without an
 * explicit reset the next chat inherits the last one's switches.
 */
const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");

test("a new chat resets every composer control (21 Nov)", () => {
  assert.match(settings, /export const resetChatControls = \(\) => \{/);
  // All four switches off.
  assert.match(settings, /write\(KEYS\.search, 'false'\)/);
  assert.match(settings, /write\(KEYS\.deepThink, 'false'\)/);
  assert.match(settings, /write\(KEYS\.thinking, 'false'\)/);
  assert.match(settings, /write\(KEYS\.fast, 'false'\)/);
  // Level back to Auto.
  assert.match(settings, /write\(KEYS\.reasoningMode, 'auto'\)/);
  // The provider is a deliberate Settings choice and is NOT reset.
  assert.doesNotMatch(settings.slice(settings.indexOf("export const resetChatControls")), /KEYS\.provider/);
  // The panel's float state is shell state and a new chat must not touch it:
  // doing so dropped the user out of the floating panel into the full window.
  assert.doesNotMatch(settings, /setNativeFloat\(/);
  assert.doesNotMatch(settings, /useNativeFloat\.setState/);
});

test("New chat and a cold start both reset, an opened chat does not (21 Nov)", () => {
  assert.match(store, /export const newChat = \(\) => \{[\s\S]{0,200}resetChatControls\(\)/);
  // After the shared ?chat= link is handled: only when nothing was opened.
  assert.match(app, /else if \(useChatStore\.getState\(\)\.activeId === null\) \{[\s\S]{0,200}resetChatControls\(\)/);
});
