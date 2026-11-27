import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalizeCardFences } from "../src/lib/text.js";

const LEAKED =
  'Text before.\n\n```place {"name":"Leaning Tower of Pisa","facts":["a","b"],"stat":"x"}```\n\n## Why it leans\nMore.';

test("a card written on the fence line becomes a real fenced block", () => {
  const fixed = normalizeCardFences(LEAKED);
  assert.match(fixed, /```place\n\{"name":"Leaning Tower of Pisa"/);
  assert.match(fixed, /"stat":"x"\}\n```/);
  // The stored answer keeps its prose and heading.
  assert.match(fixed, /^Text before\./);
  assert.match(fixed, /## Why it leans/);
});

test("the opening-line shape keeps a single closing fence", () => {
  const diamond = '```place {"name":"x","facts":["a"]}\n```';
  assert.equal(normalizeCardFences(diamond), '```place\n{"name":"x","facts":["a"]}\n```');
  // No double closing fence, and the text after it survives.
  const withTail = `Intro.\n\n${diamond}\n\n## After\nMore.`;
  const fixed = normalizeCardFences(withTail);
  assert.equal((fixed.match(/^```$/gm) || []).length, 1);
  assert.match(fixed, /## After/);
});

test("ordinary inline code and unknown languages are left alone", () => {
  for (const text of [
    "Use `npm run build` to build.",
    '```bash echo {"a":1}```',
    "```place not json```",
    "A sentence with {} braces.",
  ]) {
    assert.equal(normalizeCardFences(text), text);
  }
});

test("the renderer parses the repaired block as a card, not inline code", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/card-fence.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  // The old answer, straight from storage, no longer becomes an inline code span.
  assert.match(out, /^types=paragraph,code,heading,paragraph$/m);
  assert.match(out, /^lang=place$/m);
  assert.match(out, /^name=Leaning Tower of Pisa$/m);
  assert.match(out, /^inline=paragraph$/m);
});
