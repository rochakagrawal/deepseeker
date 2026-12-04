import assert from "node:assert/strict";
import test from "node:test";
import { checkClaims, extractNumericClaims, findContradictions, normaliseNumber } from "../src/lib/claims.js";
import { assessEvidence, classifyEvidence, evidenceBrief } from "../src/lib/evidence.js";

test("numbers are compared in one unit", () => {
  assert.equal(normaliseNumber("4.18 million").value, 4_180_000);
  assert.equal(normaliseNumber("$60.9 billion").value, 60_900_000_000);
  assert.equal(normaliseNumber("17%").value, 17);
  assert.equal(normaliseNumber("nonsense"), null);
});

test("a numeric claim is supported only when the evidence contains it", () => {
  const answer = "The tower is 330 metres tall and was completed in 1889. It weighs about 10,100 tonnes.";
  const evidence = "Height: 330 m. Completed 1889 for the World's Fair.";
  const audit = checkClaims(answer, evidence);
  assert.equal(audit.total, 3);
  assert.equal(audit.supported, 2);
  assert.equal(audit.unsupported.length, 1);
  assert.match(audit.unsupported[0].raw, /10,100/);
});

test("conflicting figures for the same label are reported", () => {
  const conflicts = findContradictions(
    "revenue for 2024: $60.9 billion",
    "revenue for 2024: $64.2 billion",
  );
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0], { label: "revenue for 2024", values: ["$60.9 billion", "$64.2 billion"], sourceIndexes: [0, 1] });
});

test("a contradiction becomes the evidence sufficiency and the brief", () => {
  const evidence = classifyEvidence("Is this company reputable?");
  const base = assessEvidence(evidence, ["https://a.com", "https://b.com"]);
  const contradictory = { ...base, sufficiency: "contradictory", conflicts: [{ label: "revenue", values: [1, 2] }] };
  const brief = evidenceBrief(evidence, contradictory);
  assert.match(brief, /revenue \(1 vs 2\)/);
  assert.match(brief, /only if it affects the answer/);
});

test("claims are extracted with a short label", () => {
  const claims = extractNumericClaims("The population was 4.18 million in 2024.");
  assert.ok(claims.some((claim) => Math.abs(claim.value - 4_180_000) < 1));
});

test("candidate differences exclude rounding, different periods, currencies, and a single source", () => {
  assert.deepEqual(findContradictions("revenue for 2024: $60.9 billion", "revenue for 2024: $61.2 billion"), []);
  assert.deepEqual(findContradictions("revenue for 2024: $60.9 billion", "revenue for 2025: $64.2 billion"), []);
  assert.deepEqual(findContradictions("revenue for 2024: $60.9 billion", "revenue for 2024: €64.2 billion"), []);
  assert.deepEqual(findContradictions("previous revenue: $60.9 billion", "current revenue: $64.2 billion"), []);
  assert.deepEqual(findContradictions("revenue: $60.9 billion\nrevenue: $64.2 billion"), []);
});
