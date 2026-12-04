import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseVerification } from "../src/lib/verify.js";

test("semantic verification returns counted verdicts", () => {
  const parsed = parseVerification(
    '{"claims":[{"claim":"Revenue was $60.9B","verdict":"supported","reason":"table"},{"claim":"It employs 10,000","verdict":"unsupported","reason":"absent"},{"claim":"Founded 1990","verdict":"contradicted","reason":"says 1989"}]}',
  );
  assert.equal(parsed.claims.length, 3);
  assert.equal(parsed.supported, 1);
  assert.equal(parsed.unsupported, 1);
  assert.equal(parsed.contradicted, 1);
});

test("bad or unusable verification is null, never 'verified'", () => {
  assert.equal(parseVerification("no json"), null);
  assert.equal(parseVerification('{"claims":[]}'), null);
  assert.equal(parseVerification('{"claims":[{"claim":"x","verdict":"maybe"}]}'), null);
});

test("the verifier is gated to evidence-required trust and decision turns", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /verifyClaimsWithModel/);
  assert.match(stepped, /\["reputation", "verification", "decision"\]\.includes/);
  assert.match(stepped, /state\.plan\?\.evidence\?\.required/);
  // A contradiction is shown, not silently kept.
  assert.match(stepped, /Claims to treat with caution/);
  assert.doesNotMatch(stepped, /The sources give conflicting figures for this subject/);
});
