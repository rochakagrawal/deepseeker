import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));

/**
 * What the writer is allowed to call is decided by the router's toolkit. The
 * mala answer of 16 Nov made the gap measurable: the route log showed a
 * "where to eat near Bugis" question routed to research, and the research
 * toolkit offered no map at all — the writer named three eateries in prose
 * because drawing them was not on the table. And a follow-up turn the router
 * called "none" left the writer with no tools whatsoever, although the
 * ACTION_TOOLS comment promised those tools always stay.
 */
test("research can offer a map, while model-chosen images stay available", () => {
  assert.match(engine, /effectiveTool === "research" \? \["show_map"\] : \[\]/);
  assert.match(engine, /kind === "text" \|\| kind === "diagram"/);
  assert.match(engine, /\["generate_image", "edit_image", "show_map"\]/);
  assert.doesNotMatch(
    engine.slice(
      engine.indexOf('if (kind === "text"'),
      engine.indexOf('} else if (kind === "visual"')
    ),
    /"image_search"/
  );
  assert.match(engine, /for \(const name of forbiddenVisual\) allowed\.delete\(name\)/);
});

test("a none verdict still leaves the do-tools attached", () => {
  assert.match(engine, /routed\.tool === "none" \? \[\.\.\.ACTION_TOOLS, "web_search", "read_url"\] : \[\]/);
  // The comment and the set exist; now the set is consulted, so it must not be
  // dead code again.
  const uses = engine.match(/ACTION_TOOLS/g) || [];
  assert.ok(uses.length >= 2, `ACTION_TOOLS referenced ${uses.length} time(s)`);
});

test("the toolkit branch comes from the router's decision, not from the question's words", () => {
  // No keyword gate: the branch reads the routed tool, never the text.
  assert.doesNotMatch(
    engine.slice(engine.indexOf("const TOOLKIT"), engine.indexOf("offerPhotographs(state)")),
    /question\.content|\.toLowerCase\(\)\.includes\(|\/mala|\/restaurant/i,
  );
});
