import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  briefFor,
  briefNote,
  briefSectionPrompt,
  missingSections,
  questionsBlock,
  sectionWords,
  wantsBrief,
} from "../src/lib/brief.js";
import { buildPlan } from "../src/lib/plan.js";

const DECISION = `I think I'm going to get an offer from Societe Generale to join as a chief officer, a managing director.
My options are Singapore first, then Paris or London. Compare the salary before and after tax, the expat tax
advantages, the cost of living, schooling for my six year old, housing and medical benefits, and the Indian
community. My preference is London. I also need to present the strategy so the decision sounds like theirs.
Which should I take, and what should I ask for in Paris and London? Write this as a decision brief.`;

test("a multi-part decision becomes a brief; a lookup does not", () => {
  assert.equal(wantsBrief(DECISION), true);
  assert.equal(wantsBrief("What is the capital of France?"), false);
  assert.equal(wantsBrief("Remind me of my NRIC number"), false);
});

test("the outline covers every part of the question", () => {
  const brief = briefFor(DECISION);
  const outline = brief.outline.join(" | ");
  for (const section of [
    "Bottom line",
    "Pay",
    "Tax",
    "Cost of living",
    "Schooling",
    "Benefits",
    "Family life",
    "The transition",
    "How to make it their decision",
    "What to say",
    "What I could not verify",
  ]) {
    assert.match(outline, new RegExp(section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.ok(brief.targetWords >= 3000);
  assert.equal(brief.wording, true);
});

test("the writer is told to finish the answer before asking anything", () => {
  const note = briefNote(briefFor(DECISION));
  assert.match(note, /before asking anything/);
  assert.match(note, /Questions that would tighten this/);
  assert.match(note, /What to say/);
  assert.match(note, /Label each figure as published, estimated or assumed/);
});

test("skipped sections are detected and asked for once", () => {
  const brief = briefFor(DECISION);
  const partial = "## Bottom line\nTake London.\n\n## Pay: what to ask for\nAsk for 380k.\n";
  const missing = missingSections(partial, brief.outline);
  assert.ok(missing.includes("Tax and the expat regimes"));
  assert.ok(!missing.includes("Bottom line"));
  const full = `${brief.outline.map((title) => `## ${title}`).join("\n")}`;
  assert.deepEqual(missingSections(full, brief.outline), []);
});

test("the closing questions are added when the writer forgets them", () => {
  const brief = briefFor(DECISION);
  const block = questionsBlock(brief, "## Bottom line\nTake London.");
  assert.match(block, /Questions that would tighten this/);
  assert.match(block, /current total compensation/);
  // Not duplicated when the writer already asked.
  assert.equal(questionsBlock(brief, "## Questions that would tighten this\n- one"), "");
});

test("the plan carries the brief and the engine reads it", () => {
  const plan = buildPlan({
    intent: { intent: "answer", topic: "relocation" },
    routed: { tool: "none", args: {}, audit: { topic: "relocation" } },
    question: DECISION,
  });
  assert.ok(plan.brief);
  assert.ok(plan.brief.outline.length >= 8);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /deps\.briefNote\(briefPlan\)/);
  assert.match(stepped, /deps\.missingSections\(answer\.text, briefPlan\.outline\)/);
  assert.match(stepped, /12 \* 60_000/);
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(index, /briefNote,\n  briefSectionPrompt,\n  briefSectionSystem,\n  missingSections,\n  topUpPrompt,\n  questionsBlock,/);
});

test("a brief is written one section at a time so text appears early", () => {
  const brief = briefFor(DECISION);
  const first = briefSectionPrompt(brief, "Bottom line", "");
  assert.match(first, /Write only this section/);
  assert.match(first, /## Bottom line/);
  assert.match(first, /opening section/);
  assert.ok(sectionWords(brief, "Bottom line") <= 160);
  const later = briefSectionPrompt(brief, "Tax and the expat regimes", "## Bottom line\nTake London.");
  assert.match(later, /do not repeat sentences/i);
  assert.ok(sectionWords(brief, "Tax and the expat regimes") > 150);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /const briefPlan = turn\.directAgent \? null : state\.plan\?\.brief \|\| turn\.plan\?\.brief/);
  assert.match(stepped, /deps\.briefSectionPrompt\(briefPlan, title, previous\)/);
  assert.match(stepped, /sectioned = pieces\.length > 0/);
  // One call per section, then no deepening pass.
  assert.match(stepped, /if \(\s*!sectioned &&/);
});

test("length scales with the brief, up to ten thousand words", () => {
  const brief = briefFor(DECISION);
  const sections = brief.outline.length - 2;
  assert.equal(brief.targetWords, Math.min(10_000, Math.max(3_000, sections * 700)));
  // A section is a 700-word call, so the total is not capped by one response.
  assert.ok(brief.targetWords >= 6_000);
});

test("the tool round streams, so an answer written there is word by word", () => {
  const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");
  assert.match(provider, /Array\.isArray\(tools\) && tools\.length > 0 \? \{ tools, tool_choice/);
  assert.match(provider, /delta\?\.tool_calls/);
  assert.match(provider, /const calls = \[\.\.\.toolCalls\.entries\(\)\]/);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // A finished answer is revealed in small pieces, so it never lands as one
  // silent block.
  assert.match(stepped, /const revealText = async \(text\) =>/);
  assert.match(stepped, /const size = 28/);
  assert.match(stepped, /await revealText\(answer\.text\)/);
});

test("recall and meeting preparation never become a brief", () => {
  const meeting = `I have a meeting with Krzysztof tomorrow. Help me recall these points: more than 80 KYC agents
  in production, the demo to Sergio, the consortium seat, and the two questions. The role is based in Paris or
  London, and the package includes salary, tax, schooling for my son and housing. What should I remember?`;
  assert.equal(wantsBrief(meeting), false);
  assert.equal(briefFor(meeting), null);
  // A decision with several parts still becomes a brief.
  assert.equal(wantsBrief(DECISION), true);
  // Topic words with no decision do not.
  assert.equal(
    wantsBrief(
      "The salary, tax, schooling, housing and relocation package were all discussed. Here are my notes from the call with HR about the Paris and London options and the expat regime.",
    ),
    false,
  );
});

test("a brief never invites naming the family", async () => {
  // A professional brief named the reader's wife and six year old son because
  // the prompt told it to "use the reader's own facts".
  const { briefNote, briefSectionSystem } = await import("../src/lib/brief.js");
  const { MEMORY_PRIVACY_NOTE } = await import("../src/lib/personalData.js");
  for (const text of [briefNote(briefFor(DECISION)), briefSectionSystem(briefFor(DECISION))]) {
    assert.doesNotMatch(text, /name them/i);
    assert.match(text, /professional facts|Do not name family members/);
  }
  assert.match(MEMORY_PRIVACY_NOTE, /Never name a family member/);
});

test("a brief is requested by name, not inferred from length", () => {
  // A long pasted questionnaire met every length and topic threshold and became
  // a seven section brief. The word has to be there.
  const questionnaire = [
    "You are helping me answer an expert network screening questionnaire.",
    "1. Describe your role in securing enterprise SaaS.",
    "2. Which geographies have you supported?",
    "3. How would you rate your familiarity with network inspection?",
    "4. Describe the cost and compliance trade offs you have handled.",
    "5. What decision rights did you hold?",
  ].join("\n");
  assert.equal(briefFor(questionnaire), null);
  assert.ok(briefFor(DECISION));
});
