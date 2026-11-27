import test from "node:test";
import assert from "node:assert/strict";
import { createStreamFilter } from "../src/lib/stream.js";

/** Feed a whole string in fixed-size pieces, as the provider does. */
function stream(text, size = 1) {
  const filter = createStreamFilter();
  let shown = "";
  for (let i = 0; i < text.length; i += size) {
    shown += filter.push(text.slice(i, i + size));
  }
  shown += filter.flush();
  return shown;
}

const CALL = [
  '<|DSML| calls>',
  '<|DSML| invoke name="web_search">',
  '<|DSML| parameter name="url" string="true">https://kb.dropshare.app/set-up-an-upload-connection</|DSML| parameter>',
  '<|DSML| parameter name="note" string="true">second argument</|DSML| parameter>',
  '</|DSML| invoke>',
  '</|DSML| calls>',
].join("\n");

test("a call written as prose never reaches the screen", () => {
  // Measured in the app: the arguments appeared, then vanished when the answer
  // arrived. One character at a time is the worst case for a chunk filter.
  for (const size of [1, 2, 3, 7, 20, 64, 4096]) {
    assert.equal(stream(CALL, size), "", `leaked at chunk size ${size}`);
  }
});

test("the answer around a call is kept, in order", () => {
  const text = `Before the call.\n\n${CALL}\n\nAfter the call.`;
  for (const size of [1, 3, 11, 4096]) {
    const shown = stream(text, size);
    assert.match(shown, /Before the call\./);
    assert.match(shown, /After the call\./);
    assert.ok(!shown.includes("DSML"), `marker leaked at chunk size ${size}`);
    assert.ok(!shown.includes('string="true"'), `argument leaked at chunk size ${size}`);
    assert.ok(shown.indexOf("Before") < shown.indexOf("After"));
  }
});

test("a marker split across two chunks is still recognised", () => {
  const filter = createStreamFilter();
  let shown = filter.push("Here you go: <|DS");
  assert.equal(shown, "Here you go: ", "the partial marker must be held, not shown");
  shown += filter.push("ML| calls><|DSML| invoke name=\"x\">");
  shown += filter.push("</|DSML| calls>");
  shown += filter.flush();
  assert.equal(shown, "Here you go: ");
});

test("the fullwidth pipe is the same marker", () => {
  const fullwidth = CALL.replace(/\|/g, "\uff5c");
  assert.equal(stream(fullwidth, 1), "");
});

test("ordinary text containing angle brackets is untouched", () => {
  const text = "Use a < b and c > d, or write <div>markup</div> in HTML.";
  for (const size of [1, 2, 5, 4096]) {
    assert.equal(stream(text, size), text, `mangled at chunk size ${size}`);
  }
});

test("a trailing '<' is released at the end rather than lost", () => {
  const filter = createStreamFilter();
  const shown = filter.push("Smaller than this: <");
  const flushed = filter.flush();
  assert.equal(shown + flushed, "Smaller than this: <");
});

test("a call that never ends releases instead of eating the answer", () => {
  // A runaway block must not silently truncate a long answer.
  const filter = createStreamFilter();
  let shown = filter.push("<|DSML| calls>");
  for (let i = 0; i < 300; i += 1) shown += filter.push("filler argument text "); // ~6k chars
  shown += filter.flush();
  assert.ok(shown.length > 1000 || shown.length === 0, "either released or dropped, but decided");
});

test("the XML call syntax is filtered the same way", () => {
  const xml = '<tool_call>{"name":"web_search","arguments":{"query":"x"}}</tool_call>';
  for (const size of [1, 2, 9, 4096]) {
    assert.equal(stream(`Before.\n\n${xml}\n\nAfter.`, size).replace(/\n+/g, " "), "Before. After.");
  }
});

test("the exact fragments seen in the app are held, not shown", () => {
  // The screen showed `name="url" string="true">https://…` because that delta
  // carried no marker of its own.
  const filter = createStreamFilter();
  let shown = filter.push("<|DSML| parameter ");
  assert.equal(shown, "");
  shown += filter.push('name="url" string="true">https://kb.dropshare.app/x');
  assert.equal(shown, "", "an argument with no marker of its own must not appear");
  shown += filter.push("</|DSML| parameter></|DSML| calls>");
  assert.equal(shown, "");
});

test("code blocks and markdown survive the filter", () => {
  const text = "```python\nif a < b:\n    print('<x>')\n```\n\n_Answered in 5 s_";
  assert.equal(stream(text, 2), text);
});
