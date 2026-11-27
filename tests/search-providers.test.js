import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Five search providers, one chain. Brave and Tavily run through Composio;
 * Serper, Parallel and Firecrawl have their own keys. A provider that throws
 * must not end the chain — that is the whole point of having five.
 */
test("the extra search providers are used when the main ones fail (21 Nov)", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/search-providers.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /firecrawl=true/);
  // Exa also returns image links, which is why it is in the chain.
  assert.match(out, /exa=true/);
  assert.match(out, /parallel=true/);
  assert.match(out, /tried-composio-first=true/);
  assert.match(out, /tried-parallel=true/);
  // With no key at all it says so instead of throwing into the turn.
  assert.match(out, /no-key-message=true/);
});
