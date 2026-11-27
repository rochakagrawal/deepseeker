import test from "node:test";
import assert from "node:assert/strict";
import { stripToolText } from "../src/lib/text.js";
import { createStreamFilter } from "../src/lib/stream.js";

/**
 * A gateway can space DeepSeek's call marker out: `< | | DSML | | calls>`.
 * That form slipped past both the finished-answer cleaner and the streaming
 * filter, so a book summary showed raw tool-call markup to the reader
 * (21 Nov). Both forms must be swallowed, and the filter must not leak them
 * while they are being streamed.
 */
const spaced = [
  "< | | DSML | | calls>",
  '< | | DSML | | invoke name="search">',
  '< | | DSML | | parameter name="query" string="true">"Micro-Habits" review</ | | DSML | | parameter>',
  '< | | DSML | | parameter name="count" string="false">8</ | | DSML | | parameter>',
  "</ | | DSML | | invoke>",
  "</ | | DSML | | calls>",
].join("\n");

const tight = [
  "<|DSML| calls>",
  '<|DSML| invoke name="search">',
  '<|DSML| parameter name="q" string="true">x</|DSML| parameter>',
  "</|DSML| invoke>",
  "</|DSML| calls>",
].join("\n");

test("spaced and tight DSML call blocks never reach the reader (21 Nov)", () => {
  const cleanedSpaced = stripToolText(`Use search tool instead.\n\n${spaced}\n\nSources:\n- https://example.com`);
  assert.equal(cleanedSpaced, "Sources:\n- https://example.com");
  assert.equal(stripToolText(tight), "");
  // The machinery line goes too, so the empty-answer retry can fire.
  assert.equal(stripToolText("Use search tool instead."), "");
});

test("the streaming filter swallows both forms while they arrive (21 Nov)", () => {
  for (const raw of [spaced, tight]) {
    const filter = createStreamFilter();
    let shown = "";
    for (const chunk of raw.match(/[\s\S]{1,5}/g) ?? []) shown += filter.push(chunk);
    shown += filter.flush();
    assert.equal(shown, "", `leaked: ${shown.slice(0, 80)}`);
  }
  // Prose around a call still arrives.
  const filter = createStreamFilter();
  let shown = filter.push("Here is the answer. ");
  for (const chunk of tight.match(/[\s\S]{1,4}/g) ?? []) shown += filter.push(chunk);
  shown += filter.push(" Done.");
  shown += filter.flush();
  assert.match(shown, /Here is the answer\./);
  assert.match(shown, /Done\./);
  assert.doesNotMatch(shown, /DSML/);
});
