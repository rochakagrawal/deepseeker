import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * A connection that dies mid-stream is WebKit's `TypeError: Load failed.` It
 * used to reach the store unclassified: the bubble printed that raw string and
 * nothing retried. This runs the real modules (TypeScript via Node's transform
 * flag) against a stream that errors after the first event.
 */
test("a dropped stream is classified as interrupted and says so (20 Nov)", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}stream-drop-check.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /kind=interrupted/);
  assert.match(out, /shown=Connection lost — reconnecting/);
});
