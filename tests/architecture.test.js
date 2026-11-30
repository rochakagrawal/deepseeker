import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { decide, CAPABILITIES } from "../src/lib/policy.js";
import { toolDefinitions } from "../src/mcp.js";
import { toolsForRound } from "../src/stepped.js";
import { heuristicIntent } from "../src/lib/intent.js";
import { stripEngineMarkers, stripToolText } from "../src/lib/text.js";

// The architecture is a set of contracts, not a diagram. These tests fail when
// a contract is broken, so "approved" means "the tests accept it", not "nobody
// meant to do that".

const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const policy = readFileSync(new URL("../src/lib/policy.js", import.meta.url), "utf8");
const srcFiles = readdirSync(new URL("../src/", import.meta.url))
  .filter((name) => name.endsWith(".js") && name !== "mcp.js");

const ALL_GROUPS = { gmail: true, calendar: true, web: true, code: true, image: true };
const knownTools = new Set(toolDefinitions(ALL_GROUPS).map((tool) => tool.function.name));

test("contract: the policy is the only module that names an execution decision", () => {
  // routeQuestion classifies and delegates. If it ever returns a tool of its
  // own again, the classifier is choosing execution and the bug class returns.
  const start = index.indexOf("async function routeQuestion(");
  const end = index.indexOf("/**", start + 10);
  const route = index.slice(start, end);
  assert.match(route, /decide\(/);
  assert.doesNotMatch(route, /tool:\s*"(flight|research|gmail_search|market|wolfram)"/);
  // And the engine may not overwrite the policy's verdict. The old flight
  // "router miss" override lived here and could undo a form's noTools.
  assert.doesNotMatch(engine, /routed\s*=\s*\{\s*tool:/);
  assert.doesNotMatch(engine, /routed\s*\?\?\s*\{\s*tool:/);
  // Only policy assigns a capability to a tool.
  for (const name of srcFiles) {
    const source = readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
    const assignments = [...source.matchAll(/tool:\s*"(flight|research|gmail_search|market|wolfram|github_search|cloudflare|sg_data|transit_route|show_map)"/g)];
    assert.equal(assignments.length, 0, `${name} assigns a tool outside the policy`);
  }
});

test("contract: every capability and every delegate names a real tool", () => {
  for (const [name, capability] of Object.entries(CAPABILITIES)) {
    if (capability.tool === "none") continue;
    assert.ok(knownTools.has(capability.tool), `capability ${name} names unknown tool ${capability.tool}`);
  }

  // Every branch that hands a tool to the writer must name a real one: a typo
  // in a delegate reads exactly like "I have no calendar access".
  const branches = [
    { intent: { intent: "lookup", proposed: "calendar", requiresExternalData: true }, q: "what is on my calendar" },
    { intent: { intent: "lookup", proposed: "transit" }, q: "how do I get from A to B" },
    { intent: { intent: "action", proposed: "document" }, q: "make a pdf" },
    { intent: { intent: "action", proposed: "image" }, q: "make a logo" },
  ];
  for (const branch of branches) {
    const { routed } = decide({ intent: branch.intent, question: branch.q });
    for (const tool of routed.delegate || []) {
      assert.ok(knownTools.has(tool), `delegate names unknown tool ${tool}`);
    }
    // A hint may only mention tools that exist, whichever one it names.
    for (const word of String(routed.hint || "").match(/[a-z]+_[a-z_]+/g) || []) {
      assert.ok(knownTools.has(word), `hint names unknown tool ${word}`);
    }
  }
});

test("contract: a tool reaches the writer only through the round filter", () => {
  const tools = [
    { type: "function", function: { name: "calendar_list_events" } },
    { type: "function", function: { name: "create_document" } },
    { type: "function", function: { name: "flight" } },
  ];
  // A policy verdict of "none" limits the round to the action tools it approved
  // plus its delegates. The flight tool is offered by the caller and still
  // dropped: offering is not permission.
  const state = { allowed: ["create_document", "calendar_list_events"], routed: { tool: "none" } };
  const offered = toolsForRound(state, tools).map((tool) => tool.function.name).sort();
  assert.deepEqual(offered, ["calendar_list_events", "create_document"]);
});

test("contract: a switched-off tool group is not run by the policy", () => {
  // Policy says what is needed; the settings say what is permitted. Measured
  // bug: with Web off, a news question still ran research, because the policy's
  // pre-run never consulted the group.
  assert.match(engine, /turn\.groups\?\.\[group\] !== true/);
  assert.match(engine, /rejected_group_off/);
  assert.match(index, /toolGroupFor,/);
});

test("contract: history resolves a reference, it never creates a requirement", () => {
  const flightContext = [
    { role: "user", content: "Track AI 2381" },
    { role: "assistant", content: "AI 2381 is over the Bay of Bengal." },
  ];
  // A new subject in the same thread runs nothing.
  const explain = decide({ intent: { intent: "answer", proposed: "none" }, question: "Explain how HTTPS works", context: flightContext });
  assert.equal(explain.routed.tool, "none");
  // The reference is only used by a real follow-up.
  const follow = decide({ intent: { intent: "follow_up", proposed: "none" }, question: "how about for tomorrow", context: flightContext });
  assert.equal(follow.routed.tool, "flight");
  assert.equal(follow.routed.args.flight, "AI2381");
});

test("contract: flight evidence is checked by the policy, not by the engine", () => {
  // The classifier said "answer" and was wrong. The policy still runs flight,
  // because a number and a tracking word are evidence, not opinion.
  const missed = decide({ intent: { intent: "answer", proposed: "none" }, question: "Track AI 2381. Where is it now?" });
  assert.equal(missed.routed.tool, "flight");
  assert.equal(missed.audit.decision, "flight_evidence");

  // The same words inside a form run nothing: a questionnaire mentions status
  // and may mention flights; it is still a form.
  const form = "1. Employment status?\n2. Annual revenue?\n3. Track AI 2381?\n4. Employees?";
  const formDecision = decide({ intent: heuristicIntent(form), question: form });
  assert.equal(formDecision.routed.tool, "none");
  assert.equal(formDecision.routed.noTools, true);
});

test("contract: a card travels as a marker, never as prose", () => {
  // A route card drawn by the model appeared 0 times in 3 measured runs. The
  // tool now emits its own rows and the renderer appends the fence, the way the
  // flight card already worked.
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcp, /TRANSITBLOCK:/);
  assert.match(index, /```transit/);
  assert.equal(stripEngineMarkers('Route\nTRANSITBLOCK:{"options":[]}\nDone'), "Route\n\nDone");
  assert.equal(stripToolText('x\nTRANSITBLOCK:{"options":[]}'), "x");
});

test("a flight verdict without a flight number is not a flight", () => {
  // A photo attachment once made the classifier say "flight" about a document
  // task; the answer then carried "Data: Flight tracking" for no reason.
  const { routed, audit } = decide({
    intent: { intent: "lookup", proposed: "flight", topic: "graphic" },
    question: "[document attached]\n[photo attached]\nembed the graphic at the rigth place",
  });
  assert.equal(routed.tool, "none");
  assert.equal(audit.decision, "rejected_no_evidence");
  assert.match(audit.rejected[0].reason, /no flight number/);
  // A real flight number and a tracking word still route.
  const real = decide({ intent: { intent: "lookup", proposed: "flight" }, question: "Track AI 2381, where is it now?" });
  assert.equal(real.routed.tool, "flight");
});
