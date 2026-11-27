import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

/**
 * The reported symptom: a simple question took 62 s because the search
 * fallback chain ran each dead provider with its own long timeout, and a
 * quota/auth error did not take that provider out of rotation.
 */
test("a dead search chain answers quickly and benches the dead providers (21 Nov)", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/search-latency.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /answered-from=parallel/);
  assert.match(out, /first-ms=true/);
  // The second search must not pay the dead providers again.
  assert.match(out, /second-skips-dead-providers=true/);
  assert.match(out, /still-answers=true/);
});

test("Firecrawl is on v2: v1 returns HTTP 410 after 10 Dec 2026", () => {
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.doesNotMatch(mcp, /api\.firecrawl\.dev\/v1/);
  assert.match(mcp, /api\.firecrawl\.dev\/v2\/scrape/);
  assert.match(mcp, /api\.firecrawl\.dev\/v2\/search/);
});
