import assert from "node:assert/strict";
import test from "node:test";
import { assessEvidence, classifyEvidence, evidenceBrief } from "../src/lib/evidence.js";

// Evidence is a policy, not a keyword patch: the mode decides what the answer
// owes the reader, and the assessment decides whether it may be asserted.

const SETTLED = { intent: { intent: "answer", requiresExternalData: false }, modelMode: "stable" };

test("the five evidence modes are distinguished", () => {
  assert.equal(classifyEvidence("What is HTTPS?", SETTLED).mode, "stable");
  assert.equal(classifyEvidence("What is Nvidia's latest revenue?").mode, "current");
  assert.equal(classifyEvidence("Is gspeakers.com a reputable speaker bureau?").mode, "reputation");
  assert.equal(classifyEvidence("Is this news story genuine?").mode, "verification");
  assert.equal(classifyEvidence("Should I invest in Nvidia?").mode, "decision");
});

test("reputation and verification demand independent corroboration", () => {
  const reputation = classifyEvidence("Is gspeakers.com reputable?");
  assert.equal(reputation.required, true);
  assert.equal(reputation.officialDomain, "gspeakers.com");
  assert.equal(reputation.crossVerification, true);
  assert.ok(reputation.claimsToVerify.includes("independent_track_record"));

  const stable = classifyEvidence("What is HTTPS?", SETTLED);
  assert.equal(stable.required, false);
  assert.equal(stable.citationRequired, false);
  assert.deepEqual(stable.claimsToVerify, []);
});

test("the subject's own site is not independent proof", () => {
  const evidence = classifyEvidence("Is gspeakers.com reputable?");
  const own = assessEvidence(evidence, ["https://gspeakers.com/about", "https://www.gspeakers.com/contact"]);
  assert.equal(own.sufficiency, "weak");
  assert.equal(own.independentDomains, 0);

  const corroborated = assessEvidence(evidence, [
    "https://gspeakers.com/about",
    "https://www.straitstimes.com/business/speakers",
    "https://www.channelnewsasia.com/business/speakers",
  ]);
  assert.equal(corroborated.sufficiency, "sufficient");
  assert.equal(corroborated.independentDomains, 2);

  assert.equal(assessEvidence(evidence, []).sufficiency, "unavailable");
});

test("the brief tells the writer how strong the evidence is", () => {
  const evidence = classifyEvidence("Is gspeakers.com reputable?");
  const weak = evidenceBrief(evidence, assessEvidence(evidence, ["https://gspeakers.com"]));
  assert.match(weak, /weak/);
  assert.match(weak, /own website proves existence, not reputation/);
  assert.match(weak, /never call it verified/);

  const stable = classifyEvidence("What is HTTPS?", SETTLED);
  assert.equal(evidenceBrief(stable, assessEvidence(stable, [])), "");
});

test("explanatory background may use established knowledge without refusing sections", () => {
  const evidence = { ...classifyEvidence("What is the backstory of the Odyssey?"), allowKnowledge: true };
  const brief = evidenceBrief(evidence, assessEvidence(evidence, ["https://example.com"]));
  assert.match(brief, /Use established knowledge/);
  assert.match(brief, /Do not refuse a whole section/);
  assert.doesNotMatch(brief, /use only what the sources establish/i);
});

test("press releases and directories are not independent reporting", () => {
  const evidence = classifyEvidence("Is gspeakers.com reputable?");
  const thin = assessEvidence(evidence, [
    "https://gspeakers.com",
    "https://prlog.org/123",
    "https://www.leadiq.com/company/gspeakers",
  ]);
  assert.equal(thin.sufficiency, "weak");
  assert.equal(thin.independentDomains, 0);
  assert.equal(thin.lowQualityDomains, 2);
});

test("a present-state question is current, not stable", () => {
  const q = "with the strait closed, how is Kuwait and Qatar still able to send their petroleum products out?";
  const evidence = classifyEvidence(q, { modelMode: "stable" });
  assert.equal(evidence.mode, "current");
  assert.equal(evidence.required, true);
  // The classifier may upgrade a stable question to a trust question.
  assert.equal(classifyEvidence("Is this company reputable?", { modelMode: "reputation" }).mode, "reputation");
});

test("without a classifier verdict, the default is a check, not a guess", () => {
  // The inversion: a question nothing positively identifies as self-contained
  // gets a lightweight verification instead of an answer from priors.
  const unknown = classifyEvidence("What is HTTPS?");
  assert.equal(unknown.mode, "current");
  assert.equal(unknown.required, true);
  assert.equal(unknown.lightweight, true);
});
