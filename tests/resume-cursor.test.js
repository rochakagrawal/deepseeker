import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Leaving the app mid-answer and coming back must look like a continuation, not
 * a restart: the client stores the last frame it rendered, asks the server for
 * everything after it, and appends to the block it was already writing. This
 * runs the real modules against a simulated mid-answer disconnect.
 */
test("a resumed answer continues instead of restarting (20 Nov)", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}resume-cursor-check.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);

  // The first request has no cursor; the second asks to continue after frame 2.
  assert.match(out, /requested=\[0,2\]/);
  assert.match(out, /cursor-after-first=2/);
  // The half answer was kept, and only the missing tail was appended.
  assert.match(out, /text-after-first="Hello "/);
  assert.match(out, /text-final="Hello world"/);
  assert.match(out, /blocks-final=1/);
  assert.match(out, /first-run-error=interrupted/);

  // The bridge replayed the already-shown frames through the translator (so
  // block indices stay stable) but emitted nothing at or below the cursor.
  assert.match(out, /resumed-has-hello=false/);
  assert.match(out, /resumed-no-start=true/);
  // The text block was index 1 before the phone left and is still index 1.
  assert.match(out, /resumed-first-delta-index=1/);
  // A full replay is unchanged: it still emits the opening and the whole text.
  assert.match(out, /bridge-full-has-start=true/);
  assert.match(out, /bridge-full-text=.*Hello /);
});

test("the reply keeps its blocks on resume and clears them only without a cursor (20 Nov)", () => {
  const store = readFileSync(
    new URL("../webapp/src/services/chat/store.ts", import.meta.url),
    "utf8"
  );
  // Known cursor: keep what is already on screen and continue from it.
  assert.match(store, /const keep = typeof reply\.cursor === 'number' && reply\.cursor > 0/);
  assert.match(store, /blocks: keep \? reply\.blocks : \[\]/);
  assert.match(store, /cursorBlocks: keep \? reply\.cursorBlocks : undefined/);
  // Where the cursor comes from, and that it only advances after a merge.
  assert.match(store, /\.\.\.\(resuming && reply\.cursor \? \{ resume_from: reply\.cursor \} : \{\}\)/);
  assert.match(store, /cursor: applied/);
  // Continuation and re-upload are new turns, not resumes: no cursor, and a
  // continuation must not reuse the finished turn's idempotency key (the server
  // would replay the old answer instead of continuing it).
  assert.match(store, /cursor: undefined,\n    cursorBlocks: undefined,\n    \/\/ 幂等键也一样/);
  assert.match(store, /requestId: undefined,\n  \}/);
});
