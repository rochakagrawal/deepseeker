import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { heuristicIntent } from "../src/lib/intent.js";
import { decide } from "../src/lib/policy.js";
import { assertPlanShape, buildPlan, photoQuery, verifyAnswer } from "../src/lib/plan.js";

// The plan is the contract every downstream stage reads. These tests fail if a
// decision can exist without saying what the answer must contain, or if a
// classifier hint can silently turn a text answer into a visual one.

const planFor = (question, intent = heuristicIntent(question), options = {}) => {
  const { routed } = decide({ intent, question, context: options.context });
  return buildPlan({ intent, routed, question, ...options });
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

test("a named landmark defaults to text", () => {
  const plan = planFor("what is eiffel tower");
  assert.equal(plan.presentation.kind, "text");
  assert.equal(plan.presentation.source, "writer");
  assert.equal(plan.presentation.required, false);
  assert.deepEqual(plan.presentation.cards, []);
  assert.deepEqual(plan.presentation.allowedCards, []);
  assert.deepEqual(plan.presentation.allowedTools, []);
  assert.ok(plan.tools.deny.includes("image_search"));
  assert.equal(plan.presentation.forbiddenCards.includes("place"), true);
  assert.equal(plan.presentation.forbiddenCards.includes("gallery"), true);
  assert.ok(plan.presentation.forbiddenCards.includes("map"));
  assert.equal(plan.presentation.forbiddenTools.includes("image_search"), true);
  assert.equal(plan.steps.some((step) => step.tool === "image_search"), false);
  assert.equal(verifyAnswer(plan, "The Eiffel Tower is in Paris.").ok, true);
  assert.equal(verifyAnswer(plan, "```place\n{}\n```").ok, false);
  assert.equal(verifyAnswer(plan, "```gallery\n{}\n```").ok, false);
  assert.equal(verifyAnswer(plan, "```map\n{}\n```").ok, false);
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

test("verification permits the model's chosen image count", () => {
  const photo = planFor("Show me a photo of the Eiffel Tower.");
  assert.equal(photo.presentation.kind, "visual");
  assert.deepEqual(photo.presentation.allowedCards, ["place", "gallery"]);
  assert.equal(verifyAnswer(photo, "A tower in Paris.").ok, true);
  assert.equal(verifyAnswer(photo, "```place\n{}\n```").ok, true);
  assert.equal(verifyAnswer(photo, "```place\n{}\n```\n\n```gallery\n{}\n```").ok, true);

  const gallery = planFor("Show me a gallery of the Eiffel Tower.");
  assert.equal(gallery.presentation.kind, "visual");
  assert.deepEqual(gallery.presentation.allowedCards, ["place", "gallery"]);
  assert.equal(verifyAnswer(gallery, "```place\n{}\n```").ok, true);
  assert.equal(verifyAnswer(gallery, "```place\n{}\n```\n\n```gallery\n{}\n```").ok, true);

  // A diagram may be either a native flow card or a Mermaid block.
  const diagram = planFor("draw a flowchart of the request");
  assert.equal(verifyAnswer(diagram, "```mermaid\nflowchart TD\n```").ok, true);
  assert.equal(verifyAnswer(diagram, "```flow\n{}\n```").ok, true);
  assert.equal(verifyAnswer(diagram, "just words").ok, false);
});

test("the engine reads the plan, not the scattered routing fields", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /state\.plan\?\.presentation\?\.kind === "visual"/);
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

test("a reputation question gathers evidence before the writer", () => {
  // Checkable answers must not write first and hope a later rewrite succeeds.
  const plan = planFor("Is gspeakers.com a reputable speaker bureau?");
  assert.equal(plan.evidence.mode, "reputation");
  assert.equal(plan.evidence.required, true);
  assert.equal(plan.evidence.citationRequired, true);
  assert.equal(plan.steps.some((entry) => entry.why === "evidence" && entry.tool === "research"), true);

  // An explanation still needs no external check.
  const https = planFor("explain how https works", settled("explain how https works"));
  assert.equal(https.steps.some((entry) => entry.why === "evidence"), false);
  assert.equal(https.evidence.required, false);
});

test("a checkable answer-directly question gets a real pre-writer evidence step", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none", evidence: "verification", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "What is the backstory of the Odyssey, Troy and Menelaus without movie spoilers?",
  });
  const evidence = plan.steps.find((step) => step.why === "evidence");
  assert.ok(evidence);
  assert.equal(evidence.tool, "research");
  assert.equal(evidence.required, true);
  assert.ok(evidence.args.pages >= 3);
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
  assert.match(stepped, /if \(entry\.refused \|\| entry\.skipped\)/);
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
  assert.equal(shown.presentation.kind, "visual");
  assert.deepEqual(shown.presentation.allowedCards, ["place", "gallery"]);
  const search = shown.steps.find((step) => step.tool === "image_search");
  assert.ok(search);
  assert.equal(search.args.count, 4);
  assert.equal(shown.tools.allow.includes("generate_image"), false);
  assert.equal(shown.tools.allow.includes("edit_image"), false);
  assert.ok(shown.tools.deny.includes("generate_image"));
  // A request to invent a picture still generates.
  const drawn = buildPlan({
    intent: { intent: "action", proposed: "image" },
    routed,
    question: "Generate an image of a futuristic Singapore skyline.",
  });
  assert.equal(drawn.presentation.kind, "image");
});


test("animating an existing image is not silently replaced by static generation", () => {
  const plan = planFor("Animate this image.");
  assert.equal(plan.presentation.kind, "image");
  assert.equal(plan.presentation.imageAction, "unsupported");
  assert.ok(plan.tools.deny.includes("generate_image"));
  assert.ok(plan.tools.deny.includes("edit_image"));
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

test("a classifier visual hint cannot override a text-default turn", async () => {
  const { buildPlan } = await import("../src/lib/plan.js");
  const routed = { tool: "none", audit: {} };
  const chosen = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "diagram" },
    routed,
    question: "Walk me through how a payment settles.",
  });
  assert.equal(chosen.presentation.kind, "text");
  // An explicit request in the current message still decides.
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

  // The same verdict without an attachment is also text: neither a physical
  // subject nor visual=photo is an explicit request.
  const alone = buildPlan({ intent, routed, question });
  assert.equal(alone.presentation.kind, "text");

  // An explicit ask for a picture survives the attachment default.
  const asked = buildPlan({
    intent,
    routed,
    question: "Show me a picture of this fruit.",
    images: 1,
  });
  assert.equal(asked.presentation.kind, "visual");
  assert.deepEqual(asked.presentation.allowedCards, ["place", "gallery"]);
});

test("named people, places, companies, vehicles, animals and products stay text", () => {
  const cases = [
    ["Who is Ada Lovelace?", "person"],
    ["What is Kyoto?", "physical"],
    ["What is Acme?", "physical"],
    ["What is a Toyota Prius?", "physical"],
    ["What is a red panda?", "physical"],
    ["What is the iPhone 17?", "physical"],
  ];
  for (const [question, subject] of cases) {
    const plan = buildPlan({
      intent: {
        intent: "answer",
        proposed: "none",
        subject,
        visual: "photo",
        evidence: "stable",
        confidence: 0.9,
      },
      routed: { tool: "none", audit: {} },
      question,
    });
    assert.equal(plan.presentation.kind, "text", question);
    assert.equal(plan.steps.some((step) => step.tool === "image_search"), false, question);
    assert.deepEqual(plan.presentation.allowedCards, [], question);
    assert.equal(plan.tools.deny.includes("image_search"), true, question);
  }
});

test("bare show-me-how is text, while precise photo follow-ups use the prior subject", () => {
  for (const question of [
    "Show me how HTTPS works.",
    "Show me how to file a GST return.",
    "Show me how to create a PDF.",
    "Show me how to draw a chart.",
    "Show me how to generate an image.",
  ]) {
    const plan = planFor(question);
    assert.equal(plan.presentation.kind, "text", question);
    assert.equal(plan.steps.some((step) => step.tool === "image_search"), false, question);
    assert.equal(plan.tools.allow.includes("create_document"), false, question);
    assert.equal(plan.tools.allow.includes("generate_image"), false, question);
  }

  const context = [{ role: "user", content: "Tell me about the red panda." }];
  const intent = { intent: "follow_up", proposed: "none", topic: "place", requiresExternalData: false };
  const single = planFor("Photo?", intent, { context });
  assert.equal(single.presentation.kind, "visual");
  assert.equal(single.steps.find((step) => step.tool === "image_search").args.query, "red panda");
  assert.equal(single.steps.find((step) => step.tool === "image_search").args.count, 4);

  const gallery = planFor("Photos?", intent, { context });
  assert.equal(gallery.presentation.kind, "visual");
  assert.equal(gallery.steps.find((step) => step.tool === "image_search").args.query, "red panda");
  assert.equal(gallery.steps.find((step) => step.tool === "image_search").args.count, 6);

  const subjectless = planFor("Photos?", intent, { context: [] });
  assert.equal(subjectless.presentation.kind, "text");
  assert.equal(subjectless.steps.some((step) => step.tool === "image_search"), false);
});

test("deterministic actions take precedence over stock-photo enrichment", () => {
  const cases = [
    [
      "Generate an image of the Eiffel Tower.",
      { intent: "action", proposed: "image", confidence: 0.9 },
      "image",
    ],
    ["Create a PDF with photos of the Eiffel Tower.", heuristicIntent("Create a PDF with photos of the Eiffel Tower."), "document"],
    ["Draw a chart of Toyota Prius sales.", { intent: "answer", proposed: "none" }, "chart"],
    [
      "Show me a map of Paris.",
      { intent: "lookup", proposed: "map", entities: { location: "Paris" }, confidence: 0.9 },
      "map",
    ],
    ["Track AI 2381.", heuristicIntent("Track AI 2381."), "flight"],
    [
      "How do I get from Changi Airport to Marina Bay by MRT?",
      heuristicIntent("How do I get from Changi Airport to Marina Bay by MRT?"),
      "route",
    ],
  ];
  for (const [question, intent, kind] of cases) {
    const plan = planFor(question, intent);
    assert.equal(plan.presentation.kind, kind, question);
    assert.equal(plan.steps.some((step) => step.tool === "image_search"), false, question);
    assert.equal(plan.tools.allow.includes("image_search"), false, question);
  }
});

test("trust and verification turns never search images", () => {
  const questions = [
    "Is gspeakers.com reputable? Show me a photo of its office.",
    "Is this photo genuine?",
    "Fact-check this claim about the Eiffel Tower.",
  ];
  for (const question of questions) {
    const plan = buildPlan({
      intent: {
        intent: "answer",
        proposed: "none",
        visual: "photo",
        subject: "physical",
        evidence: "verification",
        confidence: 0.9,
      },
      routed: { tool: "none", audit: {} },
      question,
    });
    assert.equal(plan.presentation.kind, "text", question);
    assert.equal(plan.steps.some((step) => step.tool === "image_search"), false, question);
    assert.ok(plan.tools.deny.includes("image_search"), question);
  }
});

test("photoQuery uses the previous user subject and preserves action wording", () => {
  const context = [
    { role: "user", content: "Tell me about SpaceX." },
    { role: "assistant", content: "SpaceX builds rockets." },
    { role: "user", content: "more" },
  ];
  assert.equal(photoQuery({ question: "Photos?", intent: { topic: "place" }, context }), "SpaceX");
  assert.equal(photoQuery({ question: "Pictures ?", intent: { topic: "place" }, context }), "SpaceX");
  assert.equal(
    photoQuery({ question: "Show me a photo of the Eiffel Tower.", intent: { topic: "place" }, context }),
    "Eiffel Tower",
  );
  assert.equal(photoQuery({ question: "Photos?", intent: { topic: "place" }, context: [] }), "");
  assert.equal(
    photoQuery({ question: "Generate an image of a red panda.", intent: { topic: "place" }, context }),
    "Generate an image of a red panda",
  );
  assert.equal(
    photoQuery({ question: "Create a document with photos of red pandas.", intent: { topic: "place" }, context }),
    "Create a document with photos of red pandas",
  );
});

test("presentation allow/forbid fields match the renderer contract", () => {
  const cases = [
    ["What is a bond?", "text", []],
    ["Show me a photo of Mars.", "visual", ["place", "gallery"]],
    ["Show me a gallery of Mars.", "visual", ["place", "gallery"]],
    ["Draw a flowchart of checkout.", "diagram", ["flow", "architecture", "mermaid"]],
    ["Draw a chart of revenue.", "chart", ["chart"]],
    ["Show me a map of Paris.", "map", ["map"]],
    ["Track AI 2381.", "flight", ["flight"]],
    ["How do I get from Changi Airport to Marina Bay by MRT?", "route", ["transit"]],
    ["Make an infographic of the pipeline.", "infographic", ["infographic"]],
    ["Generate an image of a red panda.", "image", []],
    ["Create a PDF of HTTPS.", "document", []],
  ];
  for (const [question, kind, allowedCards] of cases) {
    const plan = planFor(question);
    assert.equal(plan.presentation.kind, kind, question);
    assert.deepEqual(plan.presentation.allowedCards, allowedCards, question);
    assert.ok(Array.isArray(plan.presentation.forbiddenCards), question);
    assert.ok(Array.isArray(plan.presentation.forbiddenTools), question);
  }

  const text = planFor("What is a bond?");
  const ordinary = [
    "| Item | Value |\n| --- | --- |\n| A | B |",
    "1. First\n2. Second",
    "```js\nconst answer = 42;\n```",
    "```bash\nnpm test\n```",
    '```json\n{"name":"ordinary data","facts":[]}\n```',
  ];
  for (const answer of ordinary) assert.equal(verifyAnswer(text, answer).ok, true, answer);
  assert.equal(verifyAnswer(text, "```place\n{}\n```").ok, false);
  assert.equal(verifyAnswer(text, "```gallery\n{\"images\":[]}\n```").ok, false);
  assert.equal(verifyAnswer(text, "```flow\n{}\n```").ok, false);
  assert.equal(verifyAnswer(text, '```text\n{"name":"Mars","facts":[]}\n```').ok, false);
});

test("prose depth is an executable coverage contract", () => {
  const cases = [
    ["Give me a structured briefing on bank risk.", "exhaustive", 2400],
    ["Compare Snowflake and Databricks in depth.", "detailed", 1000],
    ["Give me the pros and cons of SQLite.", "detailed", 1000],
    ["Write a detailed guide to HTTPS.", "detailed", 1000],
    ["Explain HTTPS comprehensively.", "exhaustive", 2400],
    ["Expand on the second point.", "detailed", 1000],
    ["Give me more detail about caching.", "detailed", 1000],
    ["Go deeper on the failure modes.", "detailed", 1000],
  ];
  for (const [question, depth, targetWords] of cases) {
    const plan = buildPlan({
      intent: { intent: "follow_up", proposed: "none", requiresExternalData: false, effort: "standard" },
      routed: { tool: "none", audit: {} },
      question,
    });
    assert.equal(plan.prose.depth, depth, question);
    assert.equal(plan.prose.targetWords, targetWords, question);
    assert.equal(plan.prose.maxWords, targetWords, question);
    assert.ok(plan.prose.minWords > 0, question);
    assert.deepEqual(plan.prose.coverage, plan.prose.structure, question);
    assert.ok(plan.prose.coverage.length > 0, question);
  }

  const deep = buildPlan({
    intent: { intent: "answer", proposed: "none", effort: "standard" },
    routed: { tool: "none", audit: {} },
    question: "What is a bond?",
    deepResearch: true,
  });
  assert.equal(deep.prose.depth, "exhaustive");
  assert.equal(deep.prose.targetWords, 2400);

  const high = buildPlan({
    intent: { intent: "answer", proposed: "none", effort: "standard" },
    routed: { tool: "none", audit: {} },
    question: "What is a bond?",
    reasoningMode: "high",
  });
  assert.equal(high.prose.depth, "standard");
  assert.equal(high.prose.targetWords, 550);

  for (const [effort, reasoningMode] of [["deep", "max"], ["quick", "low"]]) {
    const plan = buildPlan({
      intent: { intent: "answer", proposed: "none", effort },
      routed: { tool: "none" },
      question: "What is a bond?",
      reasoningMode,
    });
    assert.equal(plan.prose.depth, "standard");
  }
  assert.equal(planFor("Briefly explain the background of HTTPS.").prose.depth, "concise");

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
  // A world-facing trust claim gathers its evidence before writing.
  assert.equal(checked.steps.some((step) => step.tool === "research" && step.why === "evidence"), true);
});

test("a cast-qualified full film synopsis looks up the ending and one optional poster", () => {
  const question = "tell me full plot synopsys of the beast movie samuel jackson";
  const plan = planFor(question);
  const research = plan.steps.find(({ tool }) => tool === "research");
  const poster = plan.steps.find(({ tool }) => tool === "image_search");
  assert.equal(plan.longForm, "story");
  assert.equal(research.args.film, "the beast movie samuel jackson");
  assert.equal(research.args.queries.at(-1), "the beast movie samuel jackson ending explained final scene");
  assert.equal(plan.presentation.poster, true);
  assert.equal(poster.required, false);
  assert.match(poster.args.query, /official film poster/);
  assert.equal(planFor(question + " without pictures").presentation.poster, undefined);
});

test("a conversation follow-up keeps an explicit freshness request", () => {
  const context = [{ role: "assistant", content: "The rule took effect in July." }];
  const plan = buildPlan({
    intent: { intent: "follow_up", requiresExternalData: false },
    routed: { tool: "none", answerFrom: "conversation" },
    question: "Is that still true today?",
    context,
  });
  assert.equal(plan.evidence.required, true);
  assert.equal(plan.evidence.mode, "current");
  assert.ok(plan.steps.some(({ tool }) => tool === "research"));
});

test("marking the supplied photo uses an overlay instead of image generation", () => {
  const input = {
    question: "Add a label and circle the mount in the previous photo.",
    images: 1,
    intent: { intent: "action", proposed: "image" },
  };
  const { routed, audit } = decide(input);
  assert.equal(audit.decision, "photo_annotation");
  assert.equal(routed.noTools, true);
  const plan = buildPlan({ ...input, routed });
  assert.equal(plan.presentation.kind, "text");
  assert.equal(plan.evidence.required, false);
  assert.ok(plan.tools.deny.includes("generate_image"));
  assert.equal(plan.steps.length, 0);
});

test("simple terminology skips tool work and honors the one-sentence format", () => {
  const question = "What does CPU stand for? Answer in one short sentence.";
  const { routed } = decide({ question });
  assert.equal(routed.noTools, true);
  const plan = buildPlan({ question, routed });
  assert.equal(plan.prose.depth, "concise");
  assert.equal(plan.prose.singleSentence, true);
  for (const options of [{ deep: true }, { images: 1 }, { forceSearch: true }, { reasoningMode: "high" }]) {
    assert.notEqual(decide({ question, ...options }).audit.decision, "direct_terminology");
  }
  assert.notEqual(decide({ question: question + " Cite the original standard." }).audit.decision, "direct_terminology");
});

test("exclusive supplied evidence overrides a classifier asking for research", () => {
  const question = "Can you compare these two supplied notes and search for corroboration?";
  const supported = "Use only these two supplied notes. Explain which service is faster.";
  const intent = { intent: "lookup", proposed: "research" };
  const { routed, audit } = decide({ question: supported, intent });
  assert.equal(audit.decision, "supplied_evidence_only");
  assert.equal(buildPlan({ question: supported, routed, intent }).evidence.required, false);
  assert.notEqual(decide({ question, intent }).audit.decision, "supplied_evidence_only");
  assert.notEqual(decide({ question: supported, intent, forceSearch: true }).audit.decision, "supplied_evidence_only");
});

test("greetings and inline proofreading take the short route without affecting mixed requests", () => {
  assert.equal(decide({ question: "Thanks!" }).audit.decision, "direct_greeting");
  assert.equal(decide({ question: "Fix the grammar: They was late." }).audit.decision, "direct_proofread");
  assert.notEqual(decide({ question: "Thanks! Who won today?" }).audit.decision, "direct_greeting");
  assert.notEqual(decide({ question: "Proofread my attachment." }).audit.decision, "direct_proofread");
});
