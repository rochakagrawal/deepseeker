import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { conversationSnippet, searchWords } from "../src/lib/search.js";

// ⌘K reads the message bodies, not only the titles. These are the parts that
// decide what it finds and what line it shows.

test("a hyphen joins nothing: it separates words", () => {
  assert.deepEqual(searchWords("android-unified"), ["android", "unified"]);
  assert.deepEqual(searchWords("what's the branch?"), ["what", "the", "branch"]);
  // One letter and pure punctuation carry no meaning.
  assert.deepEqual(searchWords("a - b"), []);
  assert.deepEqual(searchWords("   "), []);
});

test("a query keeps at most six distinct words", () => {
  const words = searchWords("one two three four five six seven eight");
  assert.equal(words.length, 6);
  assert.deepEqual(searchWords("branch branch branch"), ["branch"]);
});

test("the newest message holding the most words is the one shown", () => {
  const messages = [
    { role: "user", content: "Tell me about the Vibe repo." },
    { role: "assistant", content: "The current branch is android-unified for Google TV and mobile." },
    { role: "user", content: "Thanks. Separately, android-unified again?" },
    { role: "assistant", content: "Unrelated closing remark." },
  ];
  const hit = conversationSnippet(messages, ["android", "unified"]);
  assert.ok(hit);
  // Both later messages contain neither word, so the second message wins.
  assert.match(hit.match, /android-unified/);
  assert.equal(hit.score, 2);
});

test("a snippet starts where the word is, and marks the match", () => {
  const long = "x".repeat(300) + " the booster seat rule" + " y".repeat(300);
  const hit = conversationSnippet([{ role: "assistant", content: long }], ["booster"]);
  assert.ok(hit);
  assert.match(hit.match, /^booster/);
  assert.ok(hit.before.length <= 61);
  assert.ok(hit.after.length <= 221);
});

test("a card fence is not what the snippet shows", () => {
  const messages = [
    {
      role: "assistant",
      content: 'Intro.\n```place {"name":"Pasir Ris"}\n{"a":1}\n```\nThen the answer about QuantumReady.',
    },
  ];
  const hit = conversationSnippet(messages, ["quantumready"]);
  assert.ok(hit);
  assert.doesNotMatch(hit.before + hit.match + hit.after, /```|"name"/);
});

test("no matching message means no hit, not an empty one", () => {
  assert.equal(conversationSnippet([{ role: "user", content: "hello" }], ["quantum"]), null);
  assert.equal(conversationSnippet([], ["quantum"]), null);
  assert.equal(conversationSnippet([{ role: "user", content: 42 }], ["quantum"]), null);
});

test("a second search engine is only used when it is a different engine", async () => {
  // The trace of a research turn showed the same query searched twice on exa:
  // the "second" engine was brave, brave has no key, and the chain fell back to
  // exa. One key must mean one search, not two identical ones.
  const { alternateSearchEngine } = await import("../src/mcp.js");
  assert.equal(alternateSearchEngine({ EXA_API_KEY: "k" }, "exa"), "");
  assert.equal(alternateSearchEngine({ EXA_API_KEY: "k", TAVILY_API_KEY: "k" }, "exa"), "tavily");
  assert.equal(alternateSearchEngine({ EXA_API_KEY: "k", TAVILY_API_KEY: "k" }, "tavily"), "exa");
});

test("the search query drops the answer's formatting instructions", async () => {
  // "…what are they paying? 120 words." was searched verbatim, so the length
  // instruction counted as a search term.
  const { cleanSearchQuery } = await import("../src/mcp.js");
  assert.equal(
    cleanSearchQuery("Which banks are hiring risk analysts? 120 words."),
    "Which banks are hiring risk analysts",
  );
  assert.equal(cleanSearchQuery("Compare UBS and SocGen, keep it to 250 words"), "Compare UBS and SocGen");
  assert.equal(cleanSearchQuery("Explain HTTPS"), "Explain HTTPS");
});

test("a destination is a place, not a mode of travel", async () => {
  // "Changi Airport by public transport" went to the geocoder verbatim.
  const { cleanPlaceName } = await import("../src/mcp.js");
  assert.equal(cleanPlaceName("Changi Airport by public transport"), "Changi Airport");
  assert.equal(cleanPlaceName("Livia, Pasir Ris"), "Livia, Pasir Ris");
  assert.equal(cleanPlaceName("Punggol via MRT"), "Punggol");
  assert.equal(cleanPlaceName("  Orchard Road.  "), "Orchard Road");
});

test("a comparison is split into one search per side", async () => {
  // One query per comparison gave one source's framing of both options.
  const { comparisonQueries } = await import("../src/mcp.js");
  assert.deepEqual(comparisonQueries("Compare Snowflake and Databricks for a bank's risk data platform"), [
    "Snowflake",
    "Databricks",
  ]);
  assert.deepEqual(comparisonQueries("UBS vs Societe Generale as employers"), ["UBS", "Societe Generale"]);
  assert.deepEqual(comparisonQueries("Which is better, tea or coffee?"), []);
  assert.deepEqual(comparisonQueries("Explain how HTTPS works"), []);
});

test("a search that never ran cannot be claimed", async () => {
  // The Mandai answer said "Googling… turned up nothing" with zero tool calls.
  const { claimsUnrunSearch } = await import("../src/lib/text.js");
  assert.equal(claimsUnrunSearch("Googling for the Cavern Crawl turned up nothing.", []), true);
  assert.equal(claimsUnrunSearch("I searched and found nothing on the site.", []), true);
  // A real search, or no claim at all, is fine.
  assert.equal(
    claimsUnrunSearch("Googling turned up nothing.", [{ name: "research", ok: true }]),
    false,
  );
  assert.equal(claimsUnrunSearch("The caves are man made.", []), false);
});

test("a new conversation keeps the window it was opened in", () => {
  // resetChatControls used to call setNativeFloat(false), so Cmd N in the
  // floating panel restored the full window and the sidebar.
    const source = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("export const resetChatControls"), source.indexOf("export const setToolGroup"));
  assert.doesNotMatch(block, /setNativeFloat/);
  assert.doesNotMatch(block, /useNativeFloat\.setState/);
});
