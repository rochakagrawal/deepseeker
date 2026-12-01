import test from "node:test";
import assert from "node:assert/strict";
import { heuristicIntent, parseIntent } from "../src/lib/intent.js";
import { classifyEvidence } from "../src/lib/evidence.js";
import { buildPlan, verifyAnswer } from "../src/lib/plan.js";

/**
 * A table of the cases that have actually gone wrong, run through the pure
 * functions. Every entry here is a regression that shipped: the point is that a
 * change which reintroduces one fails `./check.sh` instead of being noticed a
 * day later in a conversation.
 */

const route = (text) => heuristicIntent(text);

test("the heuristic does not invent tools from loose patterns", () => {
  // "2022-2024" is a range, not arithmetic.
  assert.notEqual(route("Compare the 2022-2024 revenue")?.proposed, "math");
  // A date in a source link is not subtraction: this routed a news question to
  // Wolfram with the entire question as the query.
  assert.notEqual(
    route(
      "What is the context of the Deepam row?\n\nSource link: https://www.thehindu.com/news/national/thiruparankundram-deepam-issue-live-updates-november-28-2026/article71753437.ece/amp/",
    )?.proposed,
    "math",
  );
  // Real subtraction still reaches the calculator.
  assert.equal(route("What is 240 - 17?")?.proposed, "math");
  // "price of HDB flats" is not a quote for HDB.
  assert.notEqual(route("What is the price of HDB flats?")?.proposed, "market");
  // "AI market outlook" is not a photograph.
  assert.notEqual(route("What is the AI market outlook for banks")?.visual, "photo");
  // An API route is not public transport.
  assert.notEqual(route("API route from client to server")?.proposed, "transit");
  // The real ones still work.
  assert.equal(route("Track AI 2381")?.proposed, "flight");
  assert.equal(route("How do I get from Livia to Changi Airport by MRT?")?.proposed, "transit");
});

test("an unsure classifier cannot switch the search off", () => {
  // An invalid enum used to become answer/none, which is the skip-search
  // direction. Unknown now means look.
  const low = parseIntent('{"intent":"answer","confidence":0.2,"requires_external_data":false,"evidence":"stable"}');
  assert.equal(low.requiresExternalData, true);
  assert.equal(low.evidence, "");
  const evidence = classifyEvidence("Why is the sky blue?", { intent: low, modelMode: low.evidence });
  assert.equal(evidence.required, true);

  // A confident settled verdict still skips the search.
  const sure = parseIntent('{"intent":"answer","confidence":0.9,"requires_external_data":false,"evidence":"stable"}');
  const settled = classifyEvidence("Why is the sky blue?", { intent: sure, modelMode: sure.evidence });
  assert.equal(settled.required, false);
});

test("a questionnaire is text, no brief and no search", async () => {
  const questionnaire = [
    "You are helping me answer a consultant screening questionnaire.",
    "1. Describe your role in securing enterprise SaaS.",
    "2. Which geographies have you supported?",
    "3. How would you rate your familiarity?",
  ].join("\n");
  const intent = { intent: "form", proposed: "none", visual: "none", evidence: "stable", confidence: 0.9 };
  const plan = buildPlan({ intent, routed: { tool: "none", audit: {} }, question: questionnaire });
  assert.equal(plan.presentation.kind, "text");
  assert.equal(plan.brief, null);
  assert.equal(plan.steps.length, 0);
  assert.equal(plan.evidence.required, false);
});

test("three question marks are a question, not a form", () => {
  // A research prompt with three questions was answered as a form and skipped
  // the search entirely. It is still a current-events question that must be
  // checked — the engine gathers the evidence before the writer starts.
  const intent = { intent: "answer", proposed: "none", visual: "none", evidence: "current", confidence: 0.9 };
  const plan = buildPlan({
    intent,
    routed: { tool: "none", audit: {} },
    question: "What changed in Basel IV? Who does it bind? When does it apply?",
  });
  assert.equal(plan.intent, "answer");
  assert.equal(plan.evidence.required, true);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].why, "evidence");
});

test("a deep verdict buys more pages", async () => {
  const { decide } = await import("../src/lib/policy.js");
  const intent = { intent: "lookup", proposed: "web", evidence: "current", confidence: 0.9 };
  const question = "What are current deposit rates?";
  const pagesOf = (deep) => {
    const decided = decide({ intent, question, deep });
    const plan = buildPlan({ intent, routed: decided.routed, question });
    return plan.steps.find((step) => step.tool === "research")?.args?.pages || 0;
  };
  assert.ok(pagesOf(true) > pagesOf(false));
});

test("a self evident tool is not asked for citations", () => {
  const plan = buildPlan({
    intent: { intent: "lookup", proposed: "calendar", evidence: "stable", confidence: 0.9 },
    routed: { tool: "calendar_list_events", audit: {} },
    question: "What is on my calendar tomorrow?",
  });
  assert.equal(plan.evidence.required, false);
  assert.equal(plan.evidence.citationRequired, false);
  assert.deepEqual(plan.evidence.claimsToVerify, []);
});

test("a diagram drawn as mermaid satisfies an architecture card", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none", visual: "none", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "Draw the architecture of our platform.",
  });
  assert.equal(plan.presentation.kind, "diagram");
  assert.equal(verifyAnswer(plan, "```mermaid\nflowchart TD\n```").ok, true);
});

test("a document answer is not failed for having no card", () => {
  const plan = buildPlan({
    intent: { intent: "action", proposed: "document", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "Make a one page PDF of how HTTPS works.",
  });
  assert.equal(plan.presentation.kind, "document");
  // Text answers cannot carry a card, so the verifier must not demand one.
  assert.equal(verifyAnswer(plan, "Here is your PDF: /media/x.pdf").ok, true);
});

test("an explicit tool proposal survives an answer-shaped message", async () => {
  // The classifier described the message as an answer but proposed transit;
  // policy dropped it and the route question went to a web search.
  const { decide } = await import("../src/lib/policy.js");
  const { routed } = decide({
    intent: {
      intent: "answer",
      proposed: "transit",
      entities: { from: "Livia, Pasir Ris", to: "Changi Airport" },
      confidence: 0.9,
    },
    question: "How do I get from Livia to Changi Airport?",
  });
  assert.equal(routed.tool, "transit_route");
});

test("a malformed card is repaired or dropped, never shown as raw JSON", async () => {
  const { normalizeCardFences } = await import("../src/lib/text.js");
  // The exact error a model makes: a parenthesis where the bracket belongs.
  const bad = 'Text.\n\n```spec\n{"title":"x","rows":[["a","b")]}\n```\n\nEnd.';
  const fixed = normalizeCardFences(bad);
  assert.match(fixed, /```spec/);
  assert.match(fixed, /\[\["a","b"\]\]/);
  // Unrepairable: the block goes, the prose stays.
  const dropped = normalizeCardFences('Text.\n\n```spec\n{not json at all}\n```\n\nEnd.');
  assert.doesNotMatch(dropped, /not json at all/);
  assert.match(dropped, /Text\./);
});

test("the verification note names the figures it could not find", async () => {
  const { claimNote } = await import("../src/lib/text.js");
  assert.equal(claimNote([]), "");
  const note = claimNote([{ raw: "30 days" }, { raw: "15 years" }]);
  assert.match(note, /2 figures/);
  assert.match(note, /30 days, 15 years/);
});

test("the sidebar button works inside the floating panel", async () => {
  // Float mode hides the sider through shell state, so setting the user's
  // preference alone left the button doing nothing.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL("../webapp/src/components/sider/CollapsedSider.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /ds:expand-sider/);
  assert.match(source, /__dsFloat/);
});

test("thinking starts collapsed and is not reopened by a new turn", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL("../webapp/src/components/messages/ReplyArea.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /const \[open, setOpen\] = useState\(false\)/);
  assert.doesNotMatch(source, /setOpen\(true\)/);
});

test("the classifier's sub-questions reach the research step", async () => {
  const { parseIntent } = await import("../src/lib/intent.js");
  const { buildPlan } = await import("../src/lib/plan.js");
  const parsed = parseIntent(
    JSON.stringify({
      intent: "answer",
      proposed: "none",
      evidence: "decision",
      confidence: 0.9,
      queries: ["snowflake banking risk", "databricks banking risk", "bank data platform costs"],
    }),
  );
  assert.equal(parsed.queries.length, 3);
  const plan = buildPlan({
    intent: parsed,
    // The route is what asks for research; the classifier's decomposition
    // shapes that call rather than creating one.
    routed: { tool: "research", args: { query: "snowflake vs databricks banking", pages: 2 }, audit: {} },
    question: "Compare Snowflake and Databricks for a bank risk platform.",
  });
  const step = plan.steps.find((entry) => entry.tool === "research");
  assert.deepEqual(step.args.queries, parsed.queries);
});

test("a build or buy question is a decision even without the classifier", async () => {
  // With the classifier down, "should a mid sized bank build or buy" was
  // classified as settled knowledge and got a one page check.
  const { classifyEvidence } = await import("../src/lib/evidence.js");
  const evidence = classifyEvidence(
    "Should a mid sized Singapore bank build or buy its climate risk analytics, and what will it cost?",
  );
  assert.equal(evidence.mode, "decision");
  assert.equal(evidence.required, true);
});

test("Enter opens the highlighted row, not one below it", async () => {
  // The sidebar renders pinned first, then the date groups. The keyboard
  // indexed the raw sessions array, so a pinned conversation in front shifted
  // every Enter by one row.
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../webapp/src/app/App.tsx", import.meta.url), "utf8");
  const keys = readFileSync(
    new URL("../webapp/src/components/sider/siderKeys.ts", import.meta.url),
    "utf8",
  );
  assert.match(keys, /useSiderOrder/);
  assert.match(app, /useSiderOrder\.getState\(\)\.ids/);
  assert.match(app, /const targetId = order\[useSiderKeys\.getState\(\)\.index\]/);
  assert.doesNotMatch(app, /sessions\[useSiderKeys\.getState\(\)\.index\]/);
});

test("a classifier diagram suggestion does not enrich a text turn", () => {
  // "What is SocGen's group functions structure" got visual=diagram from the
  // classifier. The current message did not ask for a diagram, so prose remains
  // the contract and an unsolicited flow card is rejected.
  const plan = buildPlan({
    intent: { intent: "lookup", proposed: "web", visual: "diagram", evidence: "current", confidence: 0.9 },
    routed: { tool: "research", audit: {} },
    question: "what is socgen group functions structure",
  });
  assert.equal(plan.presentation.kind, "text");
  assert.equal(verifyAnswer(plan, "Group functions are Finance, Risk, Compliance…").ok, true);
  assert.equal(verifyAnswer(plan, "```flow\n{}\n```").ok, false);
});

test("tool availability is the user's switch, not the classifier's guess", () => {
  // The owner's Gmail switch decides whether mail tools exist. A web-shaped
  // question used to remove Gmail from the round, which is how a follow-up
  // about an email became a web search. An unused tool costs nothing.
  const plan = buildPlan({
    intent: { intent: "lookup", proposed: "web", evidence: "current", confidence: 0.9 },
    routed: { tool: "research", audit: {} },
    question: "what is socgen group functions structure",
  });
  assert.equal(plan.tools.deny.includes("gmail_search"), false);
  // A trust check still cannot pull photographs: that is about evidence.
  const trust = buildPlan({
    intent: { intent: "lookup", proposed: "web", evidence: "reputation", confidence: 0.9 },
    routed: { tool: "research", audit: {} },
    question: "is gspeakers.com reputable?",
  });
  assert.ok(trust.tools.deny.includes("image_search"));
});

test("the evidence brief tells the writer to prefer the newest source", async () => {
  // The SocGen answer described the 2017 organisation as current while the
  // packet also held the 2024 and 2025 documents.
  const { evidenceBrief } = await import("../src/lib/evidence.js");
  const brief = evidenceBrief(
    { required: true, mode: "current", claimsToVerify: ["current_fact"] },
    { sufficiency: "sufficient", domains: ["societegenerale.com"], reason: "one domain" },
  );
  assert.match(brief, /most recent published source/);
});

test("a code derived from the user's own values is not researched", async () => {
  // "calculate for S8584581J … ddmmyyyy" read seven web pages, and
  // "bday is 18081985" searched the date of birth.
  const { classifyEvidence } = await import("../src/lib/evidence.js");
  const derived = classifyEvidence(
    "calculate for S8584581J To access the bill, enter the last 4 alpha-numeric of the NRIC followed by the date of birth in ddmmyyyy",
    { intent: { intent: "clarify", requiresExternalData: false, confidence: 0.9 } },
  );
  assert.equal(derived.required, false);
  const followUp = classifyEvidence("bday is 18081985", {
    intent: { intent: "follow_up", requiresExternalData: false, confidence: 0.9 },
  });
  assert.equal(followUp.required, false);
});

test("a flight with no airline code is identified, not refused", async () => {
  // "flight 2381 status" used to resolve to Air India 2381 through a search.
  // Making it a hard clarification removed a working flow.
  const { decide } = await import("../src/lib/policy.js");
  const decided = decide({
    intent: { intent: "lookup", proposed: "flight", confidence: 0.9 },
    question: "flight 2381 status",
  });
  assert.equal(decided.routed.tool, "none");
  assert.match(decided.routed.hint, /identify the carrier/);
  assert.equal(decided.routed.clarify, undefined);
});

test("the view does not jump when a streamed answer finishes", async () => {
  // On iOS the reader scrolls down while the answer streams, and the
  // completion pass scrolled back to the start of the answer.
  const { readFileSync } = await import("node:fs");
  const list = readFileSync(
    new URL("../webapp/src/components/messages/MessageList.tsx", import.meta.url),
    "utf8",
  );
  assert.match(list, /if \(!streamingRef\.current && userScrolledRef\.current\) \{/);
  assert.match(list, /if \(messages\.at\(-1\)\?\.role === 'user'\) \{/);
});

test("a physical thing stays text by default but the model may choose a photo", () => {
  const plan = buildPlan({
    intent: { intent: "answer", proposed: "none", subject: "physical", evidence: "stable", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "What is durian",
  });
  assert.equal(plan.presentation.kind, "text");
  assert.equal(plan.steps.some((step) => step.tool === "image_search"), false);
  assert.equal(plan.presentation.forbiddenTools.includes("image_search"), false);
  assert.deepEqual(plan.presentation.allowedCards, ["place", "gallery"]);
});

test("a bare A to B is a route, not a model round", async () => {
  // "Livia to changi" went to the model, which then called transit_route,
  // costing a second model call before the answer.
  const { decide } = await import("../src/lib/policy.js");
  const decided = decide({
    intent: { intent: "lookup", proposed: "transit", confidence: 0.9 },
    question: "Livia to changi",
  });
  assert.equal(decided.routed.tool, "transit_route");
  assert.equal(decided.routed.args.from, "Livia");
  assert.equal(decided.routed.args.to, "changi");
});

test("the thinking text is collapsed until the reader expands it", async () => {
  const { readFileSync } = await import("node:fs");
  const list = readFileSync(
    new URL("../webapp/src/components/messages/ReplyArea.tsx", import.meta.url),
    "utf8",
  );
  assert.match(list, /const \[open, setOpen\] = useState\(false\)/);
  assert.doesNotMatch(list, /useState\(titleActive\)/);
  // Evidence rows stay visible; only the reasoning text hides.
  assert.match(list, /step\.type === 'thinking' && title && !open \? null :/);
});

test("an image query is about the subject, not the word Pictures", async () => {
  // "Pictures ?" searched for "Pictures ?" and returned stock photos of people
  // holding cameras.
  const { buildPlan } = await import("../src/lib/plan.js");
  const plan = buildPlan({
    intent: { intent: "action", proposed: "image", visual: "photo", topic: "spacex pictures request", confidence: 0.9 },
    routed: { tool: "none", audit: {} },
    question: "Pictures ?",
    context: [{ role: "user", content: "What is spacex" }],
  });
  const step = plan.steps.find((entry) => entry.tool === "image_search");
  assert.ok(step, "image step missing");
  assert.match(step.args.query, /spacex/i);
  assert.doesNotMatch(step.args.query, /^Pictures/i);
  assert.doesNotMatch(step.args.query, /^place$/i);
  assert.deepEqual(plan.presentation.allowedCards, ["place", "gallery"]);
});

test("a finished answer is scrolled into view on desktop", async () => {
  const { readFileSync } = await import("node:fs");
  const list = readFileSync(
    new URL("../webapp/src/components/messages/MessageList.tsx", import.meta.url),
    "utf8",
  );
  // A partially visible answer used to satisfy the check and the view stayed.
  assert.match(list, /const toAnswer = answerTop !== null && !userScrolledRef\.current/);
  assert.doesNotMatch(list, /answerVisible/);
});

test("an unverified figure is recorded, not printed in the answer", async () => {
  const { readFileSync } = await import("node:fs");
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.doesNotMatch(engine, /deps\.claimNote/);
  // The audit is still computed and reaches the trace.
  assert.match(engine, /state\.claimAudit = deps\.checkClaims/);
});
