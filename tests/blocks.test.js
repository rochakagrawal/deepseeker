import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BLOCK_GUIDE } from "../src/lib/blocks.js";

/**
 * Every card the app can draw is listed for the model, in one place. A block
 * missing from the guide is a component nobody will ever see.
 */
test("the guide lists every card the renderer handles (21 Nov)", () => {
  const renderer = readFileSync(
    new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url),
    "utf8"
  );
  for (const block of ["place", "hours", "flow", "compare", "chart", "timeline", "gallery", "stat", "callout", "spec"]) {
    assert.ok(BLOCK_GUIDE.includes("```" + block), `guide is missing ${block}`);
    assert.ok(
      renderer.includes(`${block}:`) || renderer.includes(`'${block}'`),
      `renderer does not handle ${block}`
    );
  }
  // Shapes only: no instructions about behaviour.
  assert.doesNotMatch(BLOCK_GUIDE, /you must|you should/i);
});

test("the engine sends the guide on every turn (21 Nov)", () => {
  const engine = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(engine, /import \{ BLOCK_GUIDE \} from "\.\/lib\/blocks\.js"/);
  assert.match(engine, /VOICE_NOTE,\s*\n\s*BLOCK_GUIDE,/);
});

test("a flow is not used for parallel ideas", async () => {
  const { BLOCK_GUIDE } = await import("../src/lib/blocks.js");
  const guide = String(BLOCK_GUIDE);
  assert.match(guide, /A ```flow is a chain/);
  assert.match(guide, /Parallel ideas/);
  assert.match(guide, /never a flow/);
});
