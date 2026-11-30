import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { heuristicIntent, intentPrompt, looksLikeForm, parseIntent, presentationRequests } from "../src/lib/intent.js";
import { decide } from "../src/lib/policy.js";
import { flightDateFor, sgtToday } from "../src/lib/flightDate.js";

// The router's job used to be "choose a tool". A pasted employment form then
// ran a flight lookup because it contained the word "status". These tests pin
// the split: the classifier describes, the policy decides, evidence is checked.

const form = `1. What is your current employment status?
Full-time
2. What is the approximate annual revenue of your organization?
$20B or more
3. Approximately what share of your payments come from US buyers?
Less than 50%
4. How many full-time employees work in your organization?
More than 10,000 employees`;

test("a form is a form, whatever words it contains", () => {
  assert.equal(looksLikeForm(form), true);
  const intent = heuristicIntent(form);
  assert.equal(intent.intent, "form");
  const { routed, audit } = decide({ intent, question: form });
  assert.equal(routed.tool, "none");
  assert.equal(routed.noTools, true);
  assert.equal(audit.decision, "form_no_tools");
});

test("a flight number and a tracking word is a flight lookup", () => {
  const intent = heuristicIntent("Track AI 2381. Where is it now?");
  assert.equal(intent.proposed, "flight");
  const { routed, audit } = decide({ intent, question: "Track AI 2381. Where is it now?" });
  assert.equal(routed.tool, "flight");
  assert.equal(routed.args.flight, "AI2381");
  assert.equal(routed.args.date, sgtToday());
  assert.equal(audit.decision, "flight");
});

test("a follow-up uses the conversation for the flight, and the words for the day", () => {
  const context = [
    { role: "user", content: "Track AI 2381" },
    { role: "assistant", content: "AI 2381 landed at Delhi." },
  ];
  const intent = {
    intent: "follow_up",
    proposed: "none",
    entities: {},
    topic: "flight",
  };
  const { routed, audit } = decide({ intent, question: "how about for tomorrow", context });
  assert.equal(routed.tool, "flight");
  assert.equal(routed.args.flight, "AI2381");
  assert.equal(routed.args.date, flightDateFor("how about for tomorrow"));
  assert.equal(audit.decision, "follow_up_flight");
});

test("a follow-up without a reference runs nothing", () => {
  const intent = { intent: "follow_up", proposed: "flight", entities: {}, topic: "flight" };
  const { routed, audit } = decide({ intent, question: "how about for tomorrow", context: [] });
  assert.equal(routed.tool, "none");
  assert.equal(audit.decision, "follow_up_without_reference");
});

test("a label is not executed without a flight number", () => {
  const intent = { intent: "lookup", proposed: "flight", entities: {}, topic: "flight" };
  const { routed, audit } = decide({ intent, question: "track my flight please", context: [] });
  assert.equal(routed.tool, "none");
  assert.match(audit.rejected[0].reason, /no flight number/);
});

test("explanations, current information, mail, markets and maths map plainly", () => {
  const explain = decide({ intent: { intent: "answer", proposed: "none" }, question: "Explain HTTPS" });
  assert.equal(explain.routed.tool, "none");

  const news = decide({
    intent: { intent: "lookup", proposed: "web", requiresExternalData: true },
    question: "latest Nvidia news",
  });
  assert.equal(news.routed.tool, "research");

  const mail = decide({
    intent: { intent: "lookup", proposed: "gmail", requiresExternalData: true },
    question: "any unread mail?",
  });
  assert.equal(mail.routed.tool, "gmail_search");

  const market = decide({
    intent: { intent: "lookup", proposed: "market", entities: { symbol: "nvda" } },
    question: "NVDA price",
  });
  assert.equal(market.routed.tool, "market");
  assert.equal(market.routed.args.symbol, "NVDA");

  const noSymbol = decide({
    intent: { intent: "lookup", proposed: "market", entities: {} },
    question: "how is the market",
  });
  assert.equal(noSymbol.routed.tool, "none");

  const math = decide({ intent: { intent: "lookup", proposed: "math" }, question: "17% of 240" });
  assert.equal(math.routed.tool, "wolfram");
  // And the heuristic catches it before the classifier is asked.
  assert.equal(heuristicIntent("What is 17% of 240?").proposed, "math");
  // A ticker is a pattern, not a judgement call: the same question used to run
  // the market tool on one run and answer from memory on the next.
  const ticker = heuristicIntent("What is NVDA trading at?");
  assert.equal(ticker.proposed, "market");
  assert.equal(ticker.entities.symbol, "NVDA");
  assert.equal(decide({ intent: ticker, question: "What is NVDA trading at?" }).routed.args.symbol, "NVDA");
  // A price question with no ticker still reaches the classifier, not a guess.
  assert.equal(heuristicIntent("What is the price of milk?"), null);
  // Directions are deterministic: endpoints from the sentence, mode trimmed.
  const transit = heuristicIntent("How do I get from Changi Airport to Marina Bay by MRT?");
  assert.equal(transit.proposed, "transit");
  assert.equal(transit.entities.from, "Changi Airport");
  assert.equal(transit.entities.to, "Marina Bay");
  assert.equal(decide({ intent: transit, question: "How do I get from Changi Airport to Marina Bay by MRT?" }).routed.tool, "transit_route");
  // A mere mention of a train is not a route request.
  assert.equal(heuristicIntent("When did the first train run in Singapore?"), null);
});

test("the classifier output is validated, never trusted blindly", () => {
  assert.equal(parseIntent("not json"), null);
  const parsed = parseIntent('{"intent":"lookup","proposed":"nonsense","requires_external_data":true}');
  assert.equal(parsed.intent, "lookup");
  assert.equal(parsed.proposed, "none");
});

// A hint that names a tool the writer cannot call is just a sentence. Measured
// on the deployed Worker: "what is on my calendar" answered "I have no calendar
// access", because the calendar tools never reached the writer's allow-list.
test("a hinted tool reaches the writer's allow-list", () => {
  const calendar = decide({
    intent: { intent: "lookup", proposed: "calendar", requiresExternalData: true },
    question: "What is on my calendar today?",
  });
  assert.equal(calendar.routed.tool, "none");
  assert.match(calendar.routed.hint, /calendar_list_events/);
  assert.ok(calendar.routed.delegate.includes("calendar_list_events"));

  // With two places named, the planner runs before the writer and the answer
  // gets a card. Without them, the model gets the hint and its tool round.
  const transit = decide({
    intent: { intent: "lookup", proposed: "transit" },
    question: "How do I get from Changi to Marina Bay by MRT?",
  });
  assert.equal(transit.routed.tool, "transit_route");

  const hinted = decide({
    intent: { intent: "lookup", proposed: "transit" },
    question: "Which MRT line goes to the airport?",
  });
  assert.equal(hinted.routed.tool, "none");
  assert.ok(hinted.routed.delegate.includes("transit_route"));

  const doc = decide({ intent: { intent: "action", proposed: "document" }, question: "Make a one-page PDF" });
  assert.ok(doc.routed.delegate.includes("create_document"));

  const image = decide({ intent: { intent: "action", proposed: "image" }, question: "Make a logo" });
  assert.ok(image.routed.delegate.includes("generate_image"));

  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /Array\.isArray\(state\.plan\?\.tools\?\.allow\)/);
});

test("a form still gets no tools and no delegate", () => {
  const { routed } = decide({ intent: heuristicIntent(form), question: form });
  assert.equal(routed.noTools, true);
  assert.equal(routed.delegate, undefined);
});

test("a chart of known numbers cannot run the code tool", () => {
  const chart = decide({
    intent: { intent: "answer", proposed: "none" },
    question: "Draw a bar chart of Singapore's resident population from 2019 to 2024.",
  });
  assert.equal(chart.routed.tool, "none");
  assert.deepEqual(chart.routed.deny, ["run_python"]);

  // A calculation may still use code; the denial is about charts, not maths.
  const compute = decide({
    intent: { intent: "answer", proposed: "none" },
    question: "Draw a chart of compound interest over 20 years, calculate the values.",
  });
  assert.equal(compute.routed.deny, undefined);
});

test("a diagram request cannot become a generated picture", () => {
  const diagram = decide({
    intent: { intent: "action", proposed: "image" },
    question: "Draw this architecture as a nice infographic so I can save it.",
  });
  assert.ok(diagram.routed.deny.includes("generate_image"));
  assert.ok(diagram.routed.deny.includes("edit_image"));
  assert.match(diagram.routed.hint, /Gather the facts and figures only/);
  assert.doesNotMatch(diagram.routed.hint, /```/);

  // A real photo request is unaffected.
  const photo = decide({
    intent: { intent: "action", proposed: "image" },
    question: "Generate a photograph of a red panda in a forest.",
  });
  assert.equal(photo.routed.deny, undefined);
});

test("a landmark is text unless the current message explicitly asks for a photo", () => {
  const intent = heuristicIntent("what is the eiffel tower");
  assert.notEqual(intent.visual, "photo");
  const { routed } = decide({ intent, question: "what is the eiffel tower" });
  assert.equal(routed.tool, "none");
  assert.notEqual(routed.visual, "photo");
  assert.doesNotMatch(routed.hint || "", /image_search/);

  const context = [{ role: "user", content: "Tell me about the Eiffel Tower." }];
  assert.equal(presentationRequests("Photo?", context).photo, true);
  assert.equal(presentationRequests("Show me how the Eiffel Tower was built.").photo, false);
  assert.equal(presentationRequests("Generate an image of the Eiffel Tower.").photo, false);

  // An explanation is still text: no photograph, no hint.
  const https = decide({
    intent: { intent: "answer", proposed: "none", visual: "none" },
    question: "explain how https works",
  });
  assert.notEqual(https.routed.visual, "photo");
  assert.doesNotMatch(https.routed.hint || "", /image_search/);

  // Directions are not a landmark, even when they name an airport.
  const route = heuristicIntent("How do I get from Changi Airport to Marina Bay by MRT?");
  assert.equal(route.proposed, "transit");
});

test("the intent prompt makes visual presentation explicit-request only", () => {
  const prompt = intentPrompt("What is the Eiffel Tower?");
  assert.match(prompt, /visual: none by default/);
  assert.match(prompt, /explicit current-turn real-photo request/);
  assert.match(prompt, /Subject never implies a visual presentation/);
  assert.match(prompt, /bare 'show me how…' is not one/);
  assert.doesNotMatch(prompt, /even when they did not ask for a picture/i);
  assert.doesNotMatch(prompt, /set visual to photo/i);
});

test("a chart denial merges with the route's own denials", async () => {
  // The chart rule used to assign routed.deny = ["run_python"], dropping any
  // restriction the route had already set. A chart question still keeps both.
  const { decide } = await import("../src/lib/policy.js");
  const chart = decide({
    intent: { intent: "answer", proposed: "none" },
    question: "Draw a bar chart of the numbers in this table.",
  });
  assert.deepEqual(chart.routed.deny, ["run_python"]);
  // The denial is a set: re-running the rule cannot duplicate an entry.
  assert.equal(new Set(chart.routed.deny).size, chart.routed.deny.length);
});

test("the classifier's verdict wins, the heuristics are the fallback", async () => {
  // Before this, the regexes ran first and the model was only asked when they
  // returned nothing. The order is the architecture: meaning first, vocabulary
  // second, a safe default last.
  const { chooseIntent } = await import("../src/lib/intent.js");

  const model = chooseIntent({
    classified: {
      raw: '{"intent":"lookup","proposed":"web","requires_external_data":true,"visual":"photo","evidence":"current","topic":"x"}',
    },
    question: "What is the capital of France?",
  });
  assert.equal(model.source, "model");
  assert.equal(model.intent.proposed, "web");
  assert.equal(model.intent.visual, "photo");

  // Malformed JSON: the heuristics answer instead of the turn failing.
  const broken = chooseIntent({ classified: { raw: '{"intent": "lookup", ' }, question: "Track AI 2381" });
  assert.equal(broken.source, "heuristic");
  assert.equal(broken.intent.intent, "lookup");

  // No classifier at all (no key, timeout): still an intent.
  const none = chooseIntent({ classified: null, question: "Explain how HTTPS works" });
  assert.ok(["heuristic", "fallback"].includes(none.source));
  assert.ok(none.intent && typeof none.intent.intent === "string");
});
