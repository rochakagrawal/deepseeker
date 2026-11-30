import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan } from "../src/lib/plan.js";
import { classifyEvidence } from "../src/lib/evidence.js";
import { linkCitations } from "../src/stepped.js";

// "The full story" was answered with the default short shape: a 200-word
// summary of a plot that needs a page. And a synopsis of a named work was
// treated as settled knowledge, which is how a film that does not exist got a
// detailed plot and a retraction one turn later.

test("a backstory request with no movie spoilers is a background briefing, not a full-story plot", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none", evidence: "verification", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "What is the backstory of Odysseus, Troy and Menelaus (no movie spoilers)?",
  });
  assert.equal(plan.longForm, "background");
  assert.equal(plan.prose.depth, "detailed");
  assert.equal(plan.prose.targetWords, 1400);
  assert.deepEqual(plan.prose.structure, [
    "how the stories connect",
    "origins of the conflict",
    "the main people and their roles",
    "the war and its aftermath",
    "the connection to the Odyssey",
    "history versus myth",
  ]);
  assert.equal(plan.evidence.allowKnowledge, true);
});

test("a full-story request asks for a long answer", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "Give me the full plot synopsis of the 2026 movie The Beast.",
  });
  assert.equal(plan.prose.depth, "detailed");
  assert.equal(plan.prose.targetWords, 1800);
  assert.equal(plan.prose.maxWords, 1800);
  assert.ok(plan.prose.minWords >= 1000);
  assert.deepEqual(plan.prose.structure, ["setup", "turning points", "ending", "what it means"]);
  assert.deepEqual(plan.prose.coverage, plan.prose.structure);
});

test("a normal question keeps the short shape", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "What is a bond?",
  });
  assert.ok(plan.prose.maxWords < 900);
});

test("a plot about a named work is checkable", () => {
  const evidence = classifyEvidence("Give me the full plot of the Beast movie, with spoilers.");
  assert.equal(evidence.mode, "verification");
  assert.equal(evidence.required, true);
});

test("a citation URL with parentheses stays a link", () => {
  const link = linkCitations("See [1].", ["https://en.wikipedia.org/wiki/Beast_(2026_film)"]);
  assert.equal(link, "See [[1]](https://en.wikipedia.org/wiki/Beast_%282026_film%29).");
});

test("an open question about options becomes a briefing", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question:
      "I'm building a ChatGPT replacement app. What other features are out there, and which agents or MCP servers can I integrate for free to enhance the value of my app?",
  });
  assert.equal(plan.longForm, "advisory");
  assert.equal(plan.prose.depth, "detailed");
  assert.equal(plan.prose.targetWords, 1800);
  assert.equal(plan.prose.maxWords, 1800);
  assert.deepEqual(plan.prose.structure, ["what matters", "named options", "trade-offs", "recommendation"]);
});

test("an explicit structured briefing is advisory even without the old trigger phrases", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "Give me a structured briefing on the best free MCP servers to add to a chat app in 2026.",
  });
  assert.equal(plan.longForm, "advisory");
  assert.equal(plan.prose.depth, "exhaustive");
  assert.equal(plan.prose.targetWords, 2400);
  assert.deepEqual(plan.prose.structure, ["what matters", "named options", "trade-offs", "recommendation"]);
});

test("an expansion follow-up never reduces the previous answer depth", () => {
  const plan = buildPlan({
    intent: { intent: "follow_up", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "Expand on that.",
    previousAnswerState: { depth: "exhaustive", targetWords: 2400 },
  });
  assert.equal(plan.prose.depth, "exhaustive");
  assert.equal(plan.prose.targetWords, 2400);
});

test("a chart can accompany an explicitly comprehensive explanation", () => {
  const plan = buildPlan({
    intent: { intent: "action", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "Draw a chart of revenue and explain the comprehensive trend, risks and implications.",
  });
  assert.equal(plan.presentation.kind, "chart");
  assert.equal(plan.prose.depth, "exhaustive");
  assert.equal(plan.prose.targetWords, 2400);
});

test("High/Max does not inflate a card-led flight answer", () => {
  const plan = buildPlan({
    intent: { intent: "lookup", proposed: "flight", effort: "deep" },
    routed: { tool: "flight", args: { flight: "AI2381" }, audit: {} },
    question: "Track AI 2381 and explain its status in depth.",
    reasoningMode: "max",
  });
  assert.equal(plan.presentation.kind, "flight");
  assert.equal(plan.prose.depth, "concise");
  assert.equal(plan.prose.targetWords, 60);
});

test("a simple question is not a briefing", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "What other features does the iPhone 17 have?",
  });
  assert.equal(plan.longForm, "");
  assert.ok(plan.prose.maxWords < 900);
});
