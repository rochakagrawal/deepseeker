import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { claimLabel, splitSourcesBlock } from "../src/stepped.js";

test("a quoted claim is cut on a word boundary, and says that it was cut", () => {
  const claim =
    "Singapore taxes withdrawals, with only 50% of a post retirement age withdrawal taxable, and investment returns inside SRS are tax free until then";
  const label = claimLabel(claim);
  assert.ok(label.length <= 101, `too long: ${label.length}`);
  assert.ok(label.endsWith("…"));
  assert.doesNotMatch(label, /\s…$/, "the cut must not leave a dangling space");
  // The label is a prefix of the claim, cut exactly at a space: the old slice
  // ended in "withdrawal t", in the middle of a word.
  const head = label.slice(0, -1);
  assert.ok(claim.startsWith(head));
  assert.equal(claim.charAt(head.length), " ");
});

test("a short claim is quoted as written", () => {
  assert.equal(claimLabel(" Revenue was $60.9B\n in 2024 "), "Revenue was $60.9B in 2024");
});

test("the numbered source list the app writes is recognised and preserved", () => {
  const answer = [
    "The body of the answer.",
    "",
    "Sources:",
    "1. [https://a.test/x](https://a.test/x)",
    "2. [https://b.test/y](https://b.test/y)",
  ].join("\n");
  const { body, sources } = splitSourcesBlock(answer);
  assert.equal(body, "The body of the answer.");
  assert.match(sources, /Sources:\n1\. [^\n]*\n2\. /);
});

test("a bullet source list written by the model is recognised too", () => {
  const answer = "Body.\n\nSources:\n- https://a.test/x\n- https://b.test/y";
  const { body, sources } = splitSourcesBlock(answer);
  assert.equal(body, "Body.");
  assert.match(sources, /^- https:\/\/a\.test\/x/m);
});

test("an answer with no source list is left whole", () => {
  const answer = "Just prose.\n\nSources:\nnot a list";
  assert.deepEqual(splitSourcesBlock(answer), { body: answer, sources: "" });
});

test("the handler labels contradicted claims for the caveat, with no rewrite", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /\.map\(\(\{ claim, reason \}\) =>/);
  assert.match(engine, /claimLabel\(claim\)/);
  assert.doesNotMatch(engine, /entry\.claim\.replace\(\/\\s\+\/g, " "\)\.slice\(0, 80\)/);
  // The correction rewrite (and its sources-block split) is gone: the answer
  // stands and the caution heading carries the labelled claims.
  assert.doesNotMatch(engine, /splitSourcesBlock\(answer\.text\)/);
  assert.match(engine, /Claims to treat with caution/);
  // Which path a contradiction took is in the trace, not only in the answer.
  assert.match(engine, /contradicted claims were noted, not corrected/);
});
