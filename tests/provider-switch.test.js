import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("the composer has a provider switch, not only Settings", () => {
  const input = readFileSync(
    new URL("../webapp/src/components/chatInput/ChatInput.tsx", import.meta.url),
    "utf8",
  );
  assert.match(input, /setProvider/);
  assert.match(input, /aria-label=\{t\('providerSwitch'\)\}/);
  assert.match(input, /setProvider\('opencode-go'\)/);
  assert.match(input, /setProvider\('deepseek'\)/);
  assert.match(input, /styles\.segmentActive/);
  assert.match(input, /t\('providerGoShort'\)/);
  assert.match(input, /t\('providerDirectShort'\)/);
  const en = readFileSync(new URL("../webapp/src/i18n/en.ts", import.meta.url), "utf8");
  assert.match(en, /providerSwitchHint:/);
  // The setting is what the request reads when a new reply is created.
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /const \{ thinking, reasoningMode, deepThink, search, fast, reference, provider(?:, writerModel)?(?:, researchModel)? \} = useSettings\.getState\(\)/);
  assert.match(store, /provider,/);
});
