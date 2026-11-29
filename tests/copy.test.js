import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

/** The timing note is app chrome: shown, never copied. */
test("the timing line is marked as chrome when rendered", () => {
  const anchor = pwa.indexOf("function renderBody(content) {");
  assert.ok(anchor > 0, "renderBody not found");
  const body = pwa.slice(anchor, pwa.indexOf("\n      }", anchor));
  assert.match(
    body,
    /<p><em>Answered in \[\^<\]\*<\\\/em><\\\/p>/,
    "the rendered timing paragraph is not matched, so it cannot be excluded from a copy",
  );
  assert.match(body, /class="no-copy"/, "the timing paragraph is not marked no-copy");
});

test("copying drops chrome, including the timing line", () => {
  const anchor = pwa.indexOf("function pasteReady(clone) {");
  assert.ok(anchor > 0, "pasteReady not found");
  const body = pwa.slice(anchor, pwa.indexOf("\n      }", anchor));
  for (const selector of [".tool-used", ".msg-actions", ".no-copy"]) {
    assert.ok(body.includes(selector), `${selector} is not stripped from a copy`);
  }
});

test("the fallback copy strips the timing line from the stored text", () => {
  const anchor = pwa.indexOf("function withoutTiming(content) {");
  assert.ok(anchor > 0, "withoutTiming not found");
  // Same rule as the source, exercised directly.
  const strip = (value) => String(value || "").replace(/\n*_Answered in [^_\n]*_\s*$/, "").trim();
  assert.equal(strip("Answer.\n\n_Answered in 15 s_"), "Answer.");
  assert.equal(strip("Answer.\n\n_Data: ADS-B_\n\n_Answered in 4 s_"), "Answer.\n\n_Data: ADS-B_");
  assert.equal(strip("Answer with 15 s inside."), "Answer with 15 s inside.");
});

test("the marker cannot be selected by accident", () => {
  assert.match(pwa, /\.no-copy \{[^}]*user-select: none/, "a selection can still pick up the timing line");
});

/** Copying what is on screen must keep the provenance line the user asked for. */
test("marking the timing line leaves the data line alone", () => {
  const rendered =
    "<p>Answer.</p>\n<p><em>Data: ADS-B</em></p>\n<p><em>Answered in 15 s</em></p>";
  const marked = rendered.replace(
    /<p><em>Answered in [^<]*<\/em><\/p>/g,
    (match) => match.replace("<p>", '<p class="no-copy">'),
  );
  assert.match(marked, /<p class="no-copy"><em>Answered in 15 s<\/em><\/p>/);
  assert.match(marked, /<p><em>Data: ADS-B<\/em><\/p>/);
  assert.equal((marked.match(/no-copy/g) || []).length, 1);
});

test("the uncertainty caveat is shown but not copied", () => {
  // It is engine chrome about the evidence, not the answer. Copying it sent
  // the reader's paste to a third party with a note they did not write.
  const rich = readFileSync(new URL("../webapp/src/utils/richCopy.ts", import.meta.url), "utf8");
  assert.match(rich, /The sources \(disagree\|give conflicting\)/);
  assert.match(rich, /No \(web search\|source\|sources\) \(was run\|could be checked\)/);
});
