import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/**
 * Deep research was a toggle that changed a number and nothing the user could
 * see: one pre-search, then the search tools were withdrawn, so the answer was
 * the same or shorter. These pin the parts that make it mean something.
 */
test("the chip owns the budget, and deep research keeps the search tools on", () => {
  // Budgets come from the mode table (Auto 4/4/4, High 8/6/8, Max 12/8/10),
  // not from deep research and not from ceilings stacked on top of each other.
  assert.match(engine, /search: plan\.searches/);
  assert.match(engine, /reads: plan\.reads/);
  assert.match(engine, /callsPerRound: plan\.perRound/);
  assert.match(engine, /rounds: plan\.rounds \+ \(isBuild \? 1 : 0\)/);
});

test("deep research keeps the search tools for the rest of the turn", () => {
  // A single pre-search and then no search tools is what made the toggle
  // invisible: the model could never look further.
  assert.match(engine, /state\.preSearched = !turn\.deepResearch/);
});

test("the router is told the mode, so its choice can follow it", () => {
  // The mode travels, and so does the attachment count: a plan must know a
  // picture is already attached before it asks for photographs of the words.
  assert.match(engine, /deps\.routeQuestion\(io\.env, question\.content, turn\.context, \{[\s\S]{0,160}deep: turn\.deepResearch/);
  assert.match(engine, /images: turn\.imageCount \|\| 0/);
  assert.match(engine, /async function routeQuestion\(env, question, context = \[\], options = \{\}\)/);
  // Deep mode is a policy input now: the classifier says the request needs the
  // web, and the policy asks for the deeper packet.
  const policy = readFileSync(new URL("../src/lib/policy.js", import.meta.url), "utf8");
  assert.match(policy, /pages: thorough \? 5 : effort === "quick" \? 2 : 3/);
  assert.match(engine, /deep: options\.deep === true/);
  assert.match(engine, /reasoningMode: options\.reasoningMode \|\| ""/);
});

test("Deep Think buys five pages while Auto stays at three", async () => {
  const { decide } = await import("../src/lib/policy.js");
  const intent = { intent: "lookup", proposed: "web", evidence: "current", confidence: 0.9, effort: "standard" };
  const question = "What are the current options?";
  const auto = decide({ intent, question }).routed.args.pages;
  const high = decide({ intent, question, reasoningMode: "high" }).routed.args.pages;
  const quick = decide({ intent: { ...intent, effort: "quick" }, question }).routed.args.pages;
  assert.equal(auto, 3);
  assert.equal(high, 5);
  assert.equal(quick, 2);
});

test("research costing includes the conservative search and page ceiling", async () => {
  const { toolCost } = await import("../src/mcp.js");
  assert.ok(toolCost("research", { deep: true, pages: 5 }) >= 40);
  assert.ok(toolCost("research", { deep: false, pages: 3 }) >= 32);
});

test("research page allocation covers every sub-question before deepening one", async () => {
  const { allocateResearchUrls } = await import("../src/mcp.js");
  const urls = allocateResearchUrls([
    ["https://a.test", "https://a2.test"],
    ["https://b.test", "https://b2.test"],
    ["https://c.test", "https://c2.test"],
    ["https://d.test", "https://d2.test"],
  ], 6);
  assert.deepEqual(urls.slice(0, 4), ["https://a.test", "https://b.test", "https://c.test", "https://d.test"]);
  assert.deepEqual(urls.slice(4), ["https://a2.test", "https://b2.test"]);
});

test("a researched answer shows where it came from, from both paths", () => {
  // research reads pages, so its URLs are citations. Leaving it out of the
  // source collector meant a researched answer showed no sources at all —
  // and the router does the first lookup outside the model's tool loop, so
  // both collectors have to count it.
  assert.match(
    engine,
    /addSources\(state, content\)/,
    "the model tool loop does not treat research as a source",
  );
  assert.match(
    engine,
    /addSources\(state, text\)/,
    "the router path does not collect its evidence as sources",
  );
});

test("the turn says it was deep, so the toggle is visible afterwards", () => {
  assert.match(engine, /if \(turn\.deepResearch\) state\.toolsUsed\.push\(\{ name: "deep_research", ok: true \}\)/);
  assert.match(pwa, /deep_research: \{ label: "Deep research", icon: "search" \}/);
  assert.match(pwa, /^\s{8}search:$/m, "the pill refers to an icon that does not exist");
});

test("the film lookup retains the Plot ending and skips unrelated article sections", async () => {
  const { readFilmPlot } = await import("../src/mcp.js");
  const subject = "the beast movie samuel jackson";
  const wrong = { title: "The Beast (2023 film)", extract: "An unrelated cast.\n== Plot ==\nWrong film." };
  const correct = { title: "The Beast (2026 film)", extract: "Samuel L. Jackson and Joel Kinnaman star.\n== Plot ==\nOscar escapes. Rosa calls from Marine One.\n== Reception ==\nA review." };
  const found = await readFilmPlot(subject, async (url) => {
    assert.match(url.searchParams.get("gsrsearch"), /intitle:"the beast" "samuel" "jackson"/);
    return Response.json({ query: { pages: [wrong, correct] } });
  });
  assert.match(found.url, /2026_film/);
  assert.match(found.text, /Rosa calls from Marine One/);
  assert.doesNotMatch(found.text, /A review/);
});
