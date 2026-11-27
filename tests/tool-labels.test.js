import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
const text = readFileSync(new URL("../src/lib/text.js", import.meta.url), "utf8");
const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/** Keys of a plain object literal in the source. */
function keysOf(source, name) {
  const start = source.indexOf(`const ${name} = {`);
  assert.ok(start >= 0, `${name} not found`);
  const end = source.indexOf("\n};", start);
  const block = source.slice(start, end);
  return [...block.matchAll(/^\s{2}([a-z_][a-z0-9_]*):/gm)].map((match) => match[1]);
}

test("every tool the model can call has a visible label", () => {
  // Hard requirement: anything that is not the model's own memory must be
  // labelled in the answer. A tool added without a label is a bug.
  const tools = keysOf(mcp, "TOOL_GROUPS");
  const labels = new Set(keysOf(text, "TOOL_LABELS"));
  assert.ok(tools.length >= 10, `expected the tool list, found ${tools.length}`);
  const missing = tools.filter((tool) => !labels.has(tool));
  assert.deepEqual(missing, [], `tools without a label: ${missing.join(", ")}`);
});

test("deterministic providers are named in the answer", () => {
  // OneMap, Finnhub, Wolfram and Mapbox answer from a system, not from memory,
  // so the reply carries a _Data:_ line naming them.
  const providers = keysOf(text, "DATA_PROVIDERS");
  // transit_route is not here: its card names the provider ("Times and fares
  // from Google Routes" / OneMap), so a second _Data:_ line contradicted it.
  for (const tool of ["market", "wolfram", "mapbox_route", "sg_bus_arrivals", "sg_data", "cloudflare", "flight"]) {
    assert.ok(providers.includes(tool), `${tool} is missing from DATA_PROVIDERS`);
  }
  assert.doesNotMatch(text, /transit_route: "OneMap"/);
  assert.match(text, /_Data: \$\{names\.join/);
});

test("every non-deterministic tool has a pill", () => {
  // research was missing here, so a web lookup rendered no pill at all.
  const tools = keysOf(mcp, "TOOL_GROUPS");
  const chipsBlock = pwa.slice(pwa.indexOf("const TOOL_CHIPS = {"), pwa.indexOf("};", pwa.indexOf("const TOOL_CHIPS = {")));
  const chipped = [...chipsBlock.matchAll(/^\s{8}([a-z_][a-z0-9_]*):/gm)].map((m) => m[1]);
  const deterministic = ["transit_route", "market", "wolfram", "mapbox_route", "sg_bus_arrivals", "sg_data", "cloudflare", "flight"];
  const missing = tools.filter((tool) => !deterministic.includes(tool) && !chipped.includes(tool));
  assert.deepEqual(missing, [], `tools with no pill: ${missing.join(", ")}`);
});

test("the client never renders a chip without text", () => {
  // Even an unknown tool falls back to its own name rather than an empty chip.
  assert.match(pwa, /TOOL_LABELS\[tool\.name\] \|\| tool\.name/);
});

test("the answer says which tools ran", async () => {
  const { toolsNote } = await import("../src/lib/text.js");
  assert.equal(
    toolsNote([
      { name: "web_search", ok: true },
      { name: "read_url", ok: true },
      { name: "save_memory", ok: true },
    ]),
    "\n\n_Tools: Web search · Page read · Memory saved_",
  );
  // A data provider already has its own line; do not say it twice.
  assert.equal(toolsNote([{ name: "flight", ok: true }]), "");
  // A failed tool is reported by the failure note, not as a used tool.
  assert.equal(toolsNote([{ name: "web_search", ok: false }]), "");
  // No tools, no line.
  assert.equal(toolsNote([]), "");
});
