import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("the orange generating dot lives in the clock, not behind the message tools", () => {
  const message = readFileSync(
    new URL("../webapp/src/components/messages/AssistantMessage.tsx", import.meta.url),
    "utf8",
  );
  const css = readFileSync(
    new URL("../webapp/src/components/messages/AssistantMessage.module.css", import.meta.url),
    "utf8",
  );
  // One stray pulse at the message's top-right showed up as an extra dot on iOS.
  assert.doesNotMatch(message, /answerPulse/);
  assert.doesNotMatch(css, /\.answerPulse/);
  // The three waiting dots stay.
  assert.match(message, /styles\.waitingDot/);
  // The clock shows the pulse instead.
  const view = readFileSync(
    new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(view, /styles\.clockDot/);
});
