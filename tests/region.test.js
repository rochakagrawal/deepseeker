import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildPlan } from "../src/lib/plan.js";
import { intentPrompt } from "../src/lib/intent.js";

// The region in Settings used to be decorative: the bridge dropped the
// latest_reminder row that carried it. A Gardens by the Bay question was
// answered correctly, but the search looked in the UK and New Zealand.

test("the selected region reaches the research step", () => {
  const plan = buildPlan({
    intent: { intent: "lookup", proposed: "web", requiresExternalData: true },
    routed: { tool: "research", args: { query: "gardens by the bay event" }, audit: {} },
    question: "What event is on at Gardens by the Bay this weekend?",
    region: "Singapore",
  });
  const step = plan.steps.find((entry) => entry.tool === "research");
  assert.equal(step.args.region, "Singapore");
  assert.equal(step.args.query, "gardens by the bay event");
});

test("the classifier is told the region, with a local-only rule", () => {
  const prompt = intentPrompt("What event is on at Gardens by the Bay?", "", "Singapore");
  assert.match(prompt, /selected region is Singapore/);
  assert.match(prompt, /include that place in queries/);
  assert.match(prompt, /Do not add it to a question about another country/);
  // Absent region changes nothing.
  assert.doesNotMatch(intentPrompt("What event is on?", ""), /selected region/);
});

test("the client and the bridge carry the region", () => {
  const store = readFileSync(new URL("../webapp/src/services/chat/store.ts", import.meta.url), "utf8");
  assert.match(store, /getRegionName\(settingsNow\.location\.region/);
  assert.match(store, /\.\.\.\(regionName \? \{ region: regionName \} : \{\}\)/);
  const bridge = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(bridge, /region: typeof body\.region === "string"/);
  const engine = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(engine, /The user's selected region is/);
});

test("research uses the region in its objective and query rewrites", () => {
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcp, /const region = String\(args\?\.region \|\| ""\)/);
  assert.match(mcp, /expandQueries\(env, `\$\{query\} \$\{focus\}`\.trim\(\), region\)/);
  assert.match(mcp, /The user is in \$\{region\}/);
});
