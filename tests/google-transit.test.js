import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("Google Routes is asked for transit before OneMap", () => {
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcp, /async function googleTransitRoute/);
  assert.match(mcp, /routes\.googleapis\.com\/directions\/v2:computeRoutes/);
  assert.match(mcp, /X-Goog-Api-Key/);
  assert.match(mcp, /"X-Goog-FieldMask":/);
  // The call order: Google first, OneMap after a null.
  const route = mcp.slice(mcp.indexOf("async function runTransitRoute"), mcp.indexOf("async function runPython"));
  assert.ok(route.indexOf("await transitRoute(env, args)") < route.indexOf("onemapToken(env)"));
  // Mode mapping names the card's modes.
  assert.match(mcp, /BUS.*\|.*INTERCITY_BUS/);
  assert.match(mcp, /return "bus"/);
  assert.match(mcp, /return "ferry"/);
  assert.match(mcp, /return "mrt"/);
  // Fare carries its currency, and the card says which provider supplied it.
  assert.match(mcp, /currency: symbol/);
  assert.match(mcp, /source: "Google Routes"/);
  assert.match(mcp, /source: "OneMap"/);
  const card = readFileSync(new URL("../webapp/src/components/markdown/TransitCard.tsx", import.meta.url), "utf8");
  assert.match(card, /option\.currency \|\| '\$'/);
  assert.match(card, /data\.source \|\| 'OneMap'/);
});
