import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan } from "../src/lib/plan.js";
import { classifyEvidence } from "../src/lib/evidence.js";
import { linkCitations } from "../src/stepped.js";

// "The full story" was answered with the default short shape: a 200-word
// summary of a plot that needs a page. And a synopsis of a named work was
// treated as settled knowledge, which is how a film that does not exist got a
// detailed plot and a retraction one turn later.

test("a full-story request asks for a long answer", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none" },
    routed: { tool: "none", audit: {} },
    question: "Give me the full plot synopsis of the 2026 movie The Beast.",
  });
  assert.equal(plan.prose.maxWords, 900);
  assert.deepEqual(plan.prose.structure, ["setup", "turning points", "ending", "what it means"]);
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
  assert.equal(plan.prose.maxWords, 900);
  assert.deepEqual(plan.prose.structure, ["what matters", "named options", "trade-offs", "recommendation"]);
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
