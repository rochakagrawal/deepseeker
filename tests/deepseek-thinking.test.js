import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * DeepSeek's thinking mode requires the reasoning trace back with every
 * assistant message. Without it the live API answers:
 *   "The `reasoning_content` in the thinking mode must be passed back to the API."
 * which is exactly the error the app showed on a follow-up in direct mode.
 */
const here = fileURLToPath(new URL(".", import.meta.url));

const run = (script) =>
  spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/${script}`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );

test("the thinking trace is echoed back on a tool round and stored for the next turn (21 Nov)", () => {
  const result = run("deepseek-thinking.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /tool-message-has-trace=true/);
  assert.match(out, /stored-answer-has-trace=true/);
});

test("a history that cannot provide the trace retries without thinking (21 Nov)", () => {
  const result = run("deepseek-retry.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  // high first, then the retry with thinking off; then the title/memory calls.
  assert.match(out, /attempts=high,none/);
  assert.match(out, /answered=true/);
  assert.match(out, /no-error-frame=true/);
});
