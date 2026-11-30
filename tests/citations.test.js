import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { linkCitations } from "../src/stepped.js";

const sources = [
  "https://www.mas.gov.sg/notice.pdf",
  "https://www.bbc.com/news/story",
  "https://www.reuters.com/world/story",
];

test("an inline marker becomes a link to the source it names", () => {
  const answer = "Singapore's floor starts at 72.5% [1]. The EU applies it from 2025 [[2]].";
  assert.equal(
    linkCitations(answer, sources),
    "Singapore's floor starts at 72.5% [[1]](https://www.mas.gov.sg/notice.pdf). The EU applies it from 2025 [[2]](https://www.bbc.com/news/story).",
  );
});

test("a marker outside the list, or a legal citation, is left alone", () => {
  assert.equal(linkCitations("as held in [2024] 1 SLR 55", sources), "as held in [2024] 1 SLR 55");
  assert.equal(linkCitations("see [[9]]", sources), "see [[9]]");
  // An existing markdown link is not a marker.
  assert.equal(linkCitations("see [1](https://x.test)", sources), "see [1](https://x.test)");
});

test("the writer is given numbered sources and asked for [n]", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /FINAL FORMAT RULE/);
  assert.match(engine, /marker like \[2\]/);
  assert.match(engine, /stripCitationsFromCards\(linkCitations\(answer\.text, state\.sources\)\)/);
  // The footer is numbered so the marker and the list agree.
  assert.match(engine, /\.map\(\(url, index\) => `\$\{index \+ 1\}\. \[\$\{url\}\]\(\$\{markdownUrl\(url\)\}\)`\)/);
});

test("a tool round's preamble is not merged into the answer", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // Merging the preamble with the final answer produced two answers and two
  // "Answered in" footers in one bubble.
  assert.match(engine, /answer = \{ \.\.\.part, text: String\(part\.text \|\| ""\) \}/);
  const gap = engine.slice(engine.indexOf("const partStarted = Date.now();") - 700, engine.indexOf("const partStarted = Date.now();"));
  assert.match(gap, /io\.send\(\{ type: "reset" \}\)/);
});

test("a citation that leaked into a card is removed, not printed raw", async () => {
  const { stripCitationsFromCards } = await import("../src/stepped.js");
  const answer = [
    "The UK starts later [[2]](https://x.test).",
    "",
    "```timeline {\"events\":[{\"date\":\"2027\",\"title\":\"UK starts [2](https://x.test)\"}]}```",
    "",
    "After 2030 both are at 72.5% [[1]](https://y.test).",
  ].join("\n");
  const cleaned = stripCitationsFromCards(answer);
  assert.match(cleaned, /The UK starts later \[\[2\]\]\(https:\/\/x\.test\)/);
  assert.doesNotMatch(cleaned.split("```")[1], /\[\[?2\]?\]/);
  assert.match(cleaned, /72\.5% \[\[1\]\]/);
});

test("the numbered source list is kept even when the body cites inline", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  const block = engine.slice(engine.indexOf("A researched answer shows"), engine.indexOf("A researched answer shows") + 300);
  // The old guard skipped the list as soon as the answer contained any link,
  // which left the reader with numbers and no mapping.
  assert.doesNotMatch(block, /\]\\\(https\?:/);
  assert.match(block, /!\/\\nSources:\\n\\d\+\\\. \//);
});

test("a citation is paired with the page text it names", async () => {
  const { collectCitationEntries } = await import("../src/stepped.js");
  const evidence = [
    "--- https://a.test (A) ---",
    "The UK left the EU in 2020.",
    "",
    "--- https://b.test (B) ---",
    "The UK starts the output floor in 2027.",
  ].join("\n");
  const entries = collectCitationEntries(
    "The UK starts in 2027 [[2]]. It left in 2020 [[1]].",
    evidence,
    ["https://a.test", "https://b.test"],
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0].url, "https://b.test");
  assert.match(entries[0].text, /starts the output floor in 2027/);
  assert.equal(entries[1].url, "https://a.test");
});

test("a direct read_url page is paired with its full text", async () => {
  const { collectCitationEntries } = await import("../src/stepped.js");
  const evidence = "https://page.test/read\n\nThe direct page says the rate is 9%.";
  const entries = collectCitationEntries("The rate is 9% [1].", evidence, ["https://page.test/read"]);
  assert.equal(entries.length, 1);
  assert.match(entries[0].text, /direct page says the rate is 9%/);
});

test("a citation that leaked into an architecture card is removed", async () => {
  const { stripCitationsFromCards } = await import("../src/stepped.js");
  const answer = "```architecture\n{\"layers\":[{\"name\":\"Layer [1](https://x.test)\"}]}\n```";
  assert.doesNotMatch(stripCitationsFromCards(answer), /\[1\]/);
});

test("a citation inside an inferred plain-fence card is removed", async () => {
  const { stripCitationsFromCards } = await import("../src/stepped.js");
  const answer = "```plaintext\n{\"images\":[{\"url\":\"https://x.test\",\"caption\":\"Photo [1](https://x.test)\"}]}\n```";
  assert.doesNotMatch(stripCitationsFromCards(answer), /\[1\]/);
});

test("the citation checker parses verdicts and never invents support", async () => {
  const { parseCitationVerification, citationPrompt } = await import("../src/lib/verify.js");
  const parsed = parseCitationVerification(
    '{"citations":[{"index":0,"verdict":"contradicted","reason":"says 2025"},{"index":1,"verdict":"supported","reason":"same"}]}',
  );
  assert.equal(parsed.citations[0].verdict, "contradicted");
  assert.equal(parsed.citations[1].verdict, "supported");
  assert.equal(parseCitationVerification("not json"), null);
  const prompt = citationPrompt([
    { url: "https://x.test", text: "The rate is 9%.", sentence: "The rate is 9% [1]." },
  ]);
  assert.match(prompt, /The rate is 9%/);
  assert.match(prompt, /supported/);
});

test("the source list covers every number the answer cites", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // [9] and [10] used to sit in the text with no matching line, because the
  // list was capped at eight.
  assert.match(engine, /const cited = \[\.\.\.answer\.text\.matchAll/);
  assert.match(engine, /Math\.max\(8, \.\.\.cited\)/);
  assert.match(engine, /sources\.slice\(0, 12\)/);
});
