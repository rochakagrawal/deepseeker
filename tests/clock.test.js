import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("the answering clock keeps the turn's real elapsed time on resume", () => {
  const view = readFileSync(
    new URL("../webapp/src/components/session/SessionView.tsx", import.meta.url),
    "utf8",
  );
  // The start is the active reply's creation time, not the component mount.
  assert.match(view, /message\.role === 'assistant'/);
  assert.match(view, /message\.status === 'pending' \|\| message\.status === 'streaming'/);
  assert.match(view, /const turnStartedAt = activeReply\?\.createdAt/);
  assert.match(view, /const startedAt = turnStartedAt \|\| Date\.now\(\)/);
  // Returning from the background corrects immediately.
  assert.match(view, /addEventListener\('visibilitychange', tick\)/);
  assert.doesNotMatch(view, /const startedAt = Date\.now\(\)\n/);
});
