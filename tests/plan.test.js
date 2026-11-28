import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { heuristicIntent } from "../src/lib/intent.js";
import { decide } from "../src/lib/policy.js";
import { assertPlanShape, buildPlan, verifyAnswer } from "../src/lib/plan.js";

// The plan is the contract every downstream stage reads. These tests fail if a
// decision can exist without saying what the answer must contain, which is how
// "visual: photo" used to disappear between the classifier and the engine.

const planFor = (question, intent = heuristicIntent(question)) => {
  const { routed } = decide({ intent, question });
  return buildPlan({ intent, routed, question });
};

/** The classifier's verdict for a settled concept: answer, no external data. */
const settled = (question) => ({
  intent: "answer",
  proposed: "none",
  ...(heuristicIntent(question) || {}),
  requiresExternalData: false,
  evidence: "stable",
});

const form = "1. Employment status?\n2. Revenue?\n3. Employees?\n4. Track AI 2381?";

test("every decision yields a complete plan", () => {
  const questions = [
    "what is eiffel tower",
    "track AI 2381",
    "draw a bar chart of the population",
    "draw a flowchart of the request",
    "make an infographic of the pipeline",
    "draw the architecture of the platform",
    "explain how https works",
    form,
  ];
  for (const question of questions) {
    const plan = planFor(question);
    assert.deepEqual(assertPlanShape(plan), [], question);
    assert.equal(typeof plan.presentation.kind, "string", question);
    assert.ok(plan.presentation.source, question);
  }
});

test("a landmark plans its own photograph", () => {
  const plan = planFor("what is eiffel tower");
  assert.equal(plan.presentation.kind, "photo");
  assert.equal(plan.presentation.source, "engine");
  assert.equal(plan.presentation.required, true);
  const step = plan.steps.find((entry) => entry.tool === "image_search");
  assert.ok(step, "image search is a plan step");
  assert.equal(step.why, "presentation");
  assert.match(plan.prose.structure[0], /one-sentence definition/);
});

test("a flight, a chart, a diagram and an infographic each name their card", () => {
  const flight = planFor("track AI 2381");
  assert.equal(flight.presentation.kind, "flight");
  assert.deepEqual(flight.presentation.cards, ["flight"]);

  const chart = planFor("draw a bar chart of the population");
  assert.equal(chart.presentation.kind, "chart");
  assert.deepEqual(chart.presentation.cards, ["chart"]);

  const diagram = planFor("draw a flowchart of the request");
  assert.equal(diagram.presentation.kind, "diagram");

  const infographic = planFor("make an infographic of the pipeline");
  assert.equal(infographic.presentation.kind, "infographic");
  assert.deepEqual(infographic.presentation.cards, ["infographic"]);
});

test("an explanation is text, and a form has no steps", () => {
  const text = planFor("explain how https works", settled("explain how https works"));
  assert.equal(text.presentation.kind, "text");
  assert.equal(text.presentation.required, false);
  assert.equal(text.steps.length, 0);

  const questionnaire = planFor(form);
  assert.equal(questionnaire.steps.length, 0);
  assert.equal(questionnaire.presentation.kind, "text");
});

test("verification is deterministic and names what is missing", () => {
  const plan = planFor("what is eiffel tower");
  const incomplete = verifyAnswer(plan, "A tower in Paris.");
  assert.equal(incomplete.ok, false);
  assert.deepEqual(incomplete.missing, ["place", "gallery"]);

  const complete = verifyAnswer(plan, "```place\n{}\n```\n\n```gallery\n{}\n```");
  assert.equal(complete.ok, true);

  // A diagram may be either a native flow card or a Mermaid block.
  const diagram = planFor("draw a flowchart of the request");
  assert.equal(verifyAnswer(diagram, "```mermaid\nflowchart TD\n```").ok, true);
  assert.equal(verifyAnswer(diagram, "```flow\n{}\n```").ok, true);
  assert.equal(verifyAnswer(diagram, "just words").ok, false);
});

test("the engine reads the plan, not the scattered routing fields", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /state\.plan\?\.presentation\?\.kind === "photo"/);
  assert.match(stepped, /state\.plan\?\.tools\?\.allow/);
  assert.match(stepped, /state\.plan\?\.tools\?\.deny/);
  assert.match(stepped, /deps\.verifyAnswer\(state\.plan/);
});

test("a layered architecture plans the architecture card", () => {
  const plan = planFor("draw the architecture of our platform in layers");
  assert.equal(plan.presentation.kind, "diagram");
  assert.deepEqual(plan.presentation.cards, ["architecture"]);
  assert.equal(verifyAnswer(plan, "```architecture\n{}\n```").ok, true);
  // A Flash model draws mermaid more reliably than a bespoke fence, so a
  // mermaid diagram now satisfies the architecture card too.
  assert.equal(verifyAnswer(plan, "```mermaid\nflowchart TD\n```").ok, true);
});

test("a reputation question requires a check without pre-running one", () => {
  // The requirement is the writer's instruction and the verifier's contract.
  // The engine no longer searches before the writer, because a classifier's
  // "this is checkable" is not the same as knowing where to look.
  const plan = planFor("Is gspeakers.com a reputable speaker bureau?");
  assert.equal(plan.evidence.mode, "reputation");
  assert.equal(plan.evidence.required, true);
  assert.equal(plan.evidence.citationRequired, true);
  assert.equal(plan.steps.some((entry) => entry.why === "evidence"), false);

  // An explanation still needs no external check.
  const https = planFor("explain how https works", settled("explain how https works"));
  assert.equal(https.steps.some((entry) => entry.why === "evidence"), false);
  assert.equal(https.evidence.required, false);
});

test("a PDF request is a document, and routed research counts as verification", () => {
  const document = planFor("Make a one-page PDF of how HTTPS works");
  assert.equal(document.presentation.kind, "document");

  // When the route itself asks for research, the step it planned is the
  // evidence step; the evidence layer only relabels it, never invents one.
  const reputation = buildPlan({
    intent: { intent: "lookup", proposed: "web", evidence: "verification", confidence: 0.9 },
    routed: { tool: "research", args: { query: "gspeakers.com" }, audit: {} },
    question: "Is gspeakers.com a reputable speaker bureau?",
  });
  const step = reputation.steps.find((entry) => entry.tool === "research");
  assert.equal(step.why, "evidence");
});

test("a reputation check cannot pull photographs", () => {
  const plan = planFor("Is gspeakers.com a reputable speaker bureau?");
  assert.ok(plan.tools.deny.includes("image_search"));
  assert.ok(plan.tools.deny.includes("generate_image"));
});

test("a tool the plan denied cannot be executed by the writer", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /permitted\.size > 0 && !permitted\.has\(name\)/);
  assert.match(stepped, /refused: true/);
  assert.match(stepped, /if \(entry\.refused\)/);
});

test("show me what a real place looks like is a photograph, not a generation", async () => {
  // "Show me what Marina Bay Sands looks like at night" was answered with text
  // and a memory lookup, because the classifier's "image" became "generate".
  const { buildPlan } = await import("../src/lib/plan.js");
  const routed = { tool: "none", audit: {} };
  const shown = buildPlan({
    intent: { intent: "action", proposed: "image" },
    routed,
    question: "Show me what Marina Bay Sands looks like at night.",
  });
  assert.equal(shown.presentation.kind, "photo");
  assert.ok(shown.steps.some((step) => step.tool === "image_search"));
  // A request to invent a picture still generates.
  const drawn = buildPlan({
    intent: { intent: "action", proposed: "image" },
    routed,
    question: "Generate an image of a futuristic Singapore skyline.",
  });
  assert.equal(drawn.presentation.kind, "image");
});


test("a local procedure needs the authority's page, not memory", async () => {
  // "How do I set up GST filing" was answered with 426 words and zero sources.
  const { classifyEvidence } = await import("../src/lib/evidence.js");
  const gst = classifyEvidence("How do I set up a Singapore company's accounting so GST filing is painless?");
  assert.equal(gst.required, true);
  assert.equal(gst.mode, "current");
  // A coding how-to is not a regulatory procedure.
  const css = classifyEvidence("How do I centre a div in CSS?", {
    intent: { intent: "answer", requiresExternalData: false },
    modelMode: "stable",
  });
  assert.equal(css.required, false);
  // "Remind me" about a public process is not a conversation recall.
  const remind = classifyEvidence("Remind me of the exact process for filing a GST F5 return.");
  assert.equal(remind.required, true);
  // ...but a question about what was decided here still is.
  const decision = classifyEvidence("Remind me what we decided about the GST filing approach last week.");
  assert.equal(decision.required, false);
});

test("the classifier's visual verdict outranks the keyword rules", async () => {
  // "Diagram this workflow" used to be decided by the word "diagram" alone.
  // The model's verdict is now consulted first, with the regex as fallback.
  const { buildPlan } = await import("../src/lib/plan.js");
  const routed = { tool: "none", audit: {} };
  const chosen = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "diagram" },
    routed,
    question: "Walk me through how a payment settles.",
  });
  assert.equal(chosen.presentation.kind, "diagram");
  // With no verdict from the model, the words still decide.
  const fallback = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "none" },
    routed,
    question: "Draw a bar chart of revenue by year.",
  });
  assert.equal(fallback.presentation.kind, "chart");
});

test("a pasted questionnaire is answered, not turned into a brief or a diagram", async () => {
  // A 5,000 word screening form once became a seven section brief with a
  // research step and an architecture card, which took two minutes and did not
  // answer the form.
  const { buildPlan } = await import("../src/lib/plan.js");
  const questionnaire = [
    "You are helping me answer a consultant screening questionnaire.",
    "Professional background: assume I lead technology in a bank.",
    "1. Have you managed infrastructure and AI related costs?",
    "2. Have you handled cross business unit allocation and spillover?",
    "3. Have you driven cost transparency and deviation tracking?",
    "4. Have you enabled efficiency levers through a centre of excellence?",
    "5. Have you shaped decision rights and incentives?",
  ].join("\n");
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "none" },
    routed: { tool: "none", audit: {} },
    question: questionnaire,
  });
  assert.equal(plan.presentation.kind, "text");
  assert.equal(plan.brief, null);
  assert.equal(plan.evidence.required, false);
  assert.equal(plan.steps.length, 0);

  // A verbal mention of architecture is not a request to draw it.
  const explained = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "none" },
    routed: { tool: "none", audit: {} },
    question: "Explain the architecture of our platform in the pasted notes.",
  });
  assert.equal(explained.presentation.kind, "text");

  const drawn = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "none" },
    routed: { tool: "none", audit: {} },
    question: "Draw the architecture of our platform.",
  });
  assert.equal(drawn.presentation.kind, "diagram");
});

test("an attached picture is the subject, not a reason to fetch photographs", () => {
  // The classifier saw a card in a Chinese payment screenshot and said "photo".
  // Read as a search, that meant photographs of "card removal": a gallery of
  // Apple Pay screens, a shop front and moving cars, plus a place card.
  const question = "What the hell do I remove this stupid card? I cannot say Chinese.";
  const intent = {
    intent: "clarify",
    proposed: "none",
    subject: "physical",
    visual: "photo",
    requiresExternalData: false,
    evidence: "stable",
  };
  const { routed } = decide({ intent, question });
  const attached = buildPlan({ intent, routed, question, images: 1 });
  assert.equal(attached.presentation.kind, "text");
  assert.equal(attached.presentation.required, false);
  assert.equal(attached.steps.some((step) => step.tool === "image_search"), false);

  // The same verdict without an attachment still asks for the photograph.
  const alone = buildPlan({ intent, routed, question });
  assert.equal(alone.presentation.kind, "photo");

  // An explicit ask for a picture survives the attachment guard.
  const asked = buildPlan({
    intent,
    routed,
    question: "Show me a picture of this fruit.",
    images: 1,
  });
  assert.equal(asked.presentation.kind, "photo");
});

test("the plan may not add a web check the route decided against", () => {
  // The user pasted a Third Bridge subject line and asked whether the payment
  // had arrived. The follow-up — "how do you know this is related?" — was sent
  // to the web, which returned four unrelated women named Grace Neary, while
  // Gmail (where the link actually was) was denied. Policy had already said
  // "answer directly": the evidence layer must not overrule it.
  const questions = [
    "How do you know this is related to the Grace Neary survey?",
    "Which invitation are you referring to? I am referring to a survey I sent you in the subject line.",
  ];
  for (const question of questions) {
    // The classifier called both clarify, but named the evidence verification —
    // that verdict used to override the conversation and start a web search.
    const intent = {
      intent: "clarify",
      proposed: "none",
      requiresExternalData: true,
      evidence: "verification",
      confidence: 0.9,
    };
    const { routed } = decide({ intent, question });
    const plan = buildPlan({ intent, routed, question });
    assert.equal(routed.tool, "none", question);
    assert.equal(plan.evidence.required, false, question);
    assert.equal(plan.evidence.mode, "stable", question);
    assert.equal(plan.steps.some((step) => step.tool === "research"), false, question);
    assert.equal(plan.tools.deny.includes("gmail_search"), false, question);
  }

  // A trust question about a thing in the world still checks the web.
  const claim = "Is this survey legit?";
  const trusting = {
    intent: "answer",
    proposed: "none",
    requiresExternalData: false,
    evidence: "verification",
    confidence: 0.9,
  };
  const { routed } = decide({ intent: trusting, question: claim });
  const checked = buildPlan({ intent: trusting, routed, question: claim });
  assert.equal(checked.evidence.mode, "verification");
  assert.equal(checked.evidence.required, true);
  // Checkable is a requirement, not a search the engine runs for the writer.
  assert.equal(checked.steps.some((step) => step.tool === "research"), false);
});
