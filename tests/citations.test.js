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
  assert.match(engine, /\.map\(\(url, index\) => `\$\{index \+ 1\}\. \$\{url\}`\)/);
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
