import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_EVENTS, newTrace, pushEvent, traceOutcome, traceRoute, traceText } from "../src/lib/trace.js";

test("a trace records the route, the plan and the budget before any work", () => {
  const state = { requestId: "turn-1", startedAt: 1000, trace: newTrace(1000) };
  const turn = {
    provider: "opencode-go",
    modelForTurn: "deepseek-v4.1-flash",
    reasoningMode: "auto",
    question: { content: "Compare UBS and SocGen" },
    tools: [{ function: { name: "research" } }, { function: { name: "web_search" } }],
  };
  const routed = {
    tool: "research",
    visual: "none",
    delegate: ["research"],
    audit: { intent: "answer", topic: "", decision: "research", rejected: [] },
  };
  const plan = {
    presentation: { kind: "text", cards: [], required: false },
    evidence: { mode: "decision", required: true },
    steps: [{ tool: "research", why: "evidence", args: { query: "ubs socgen" } }],
    prose: { maxWords: 0 },
    tools: { allow: [], deny: [] },
  };
  state.plan = plan;
  traceRoute(state, turn, routed, { rounds: 4, calls: 16, callsPerRound: 4, search: 6, reads: 10, images: 1, toolMs: 180000 });

  assert.equal(state.trace.route.decision, "research");
  assert.equal(state.trace.tools.offered, 2);
  assert.equal(state.trace.budget.rounds, 4);
  assert.equal(state.trace.plan.steps[0].tool, "research");
  assert.match(state.trace.question.text, /Compare UBS/);
});

test("events are time-stamped and capped, keeping the opening of the turn", () => {
  const trace = newTrace(5000);
  pushEvent(trace, { kind: "tool", name: "research" }, 6200);
  assert.equal(trace.events[0].t, 1200);
  for (let index = 0; index < MAX_EVENTS + 5; index += 1) pushEvent(trace, { kind: "tool", name: "x" }, 7000);
  assert.equal(trace.events.length, MAX_EVENTS);
  assert.equal(trace.dropped, 6);
  // The first event is the one that explains the rest, so it stays.
  assert.equal(trace.events[0].name, "research");
});

test("the outcome counts what the answer actually contained", () => {
  const state = {
    trace: newTrace(1000),
    startedAt: 1000,
    answerText: "One two three\n```transit\n{}\n```",
    round: 2,
    executed: 3,
    promptTokens: 1200,
    responseTokens: 300,
    sources: ["https://example.com"],
    verification: { ok: false, missing: ["transit"] },
    stageMs: { route: 10, tools: 2000, model: 4000 },
  };
  const trace = traceOutcome(state, { status: "done" });
  assert.equal(trace.outcome.answerWords, 6);
  assert.deepEqual(trace.outcome.cards, ["transit"]);
  assert.equal(trace.outcome.verification.missing[0], "transit");
  assert.equal(trace.outcome.tokens.in, 1200);
});

test("the text form answers 'was the search appropriate' without a JSON reader", () => {
  const trace = {
    turn: "t1",
    at: 1700000000000,
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    mode: { reasoning: "auto" },
    question: { text: "best data platforms for a bank" },
    route: { intent: "answer", decision: "research", tool: "research", rejected: [] },
    plan: { presentation: "text", evidence: { mode: "decision", required: true }, steps: [] },
    budget: { rounds: 4, calls: 16, perRound: 4, searches: 6, reads: 10, images: 1, deadlineMs: 180000 },
    tools: { offered: 22, denied: [] },
    events: [
      { t: 0, kind: "tool", name: "research", args: { query: "data platforms bank" } },
      { t: 400, kind: "search", engine: "brave", query: "data platforms bank", chars: 900 },
      { t: 900, kind: "read", url: "https://example.com/a", chars: 3200, mode: "focused" },
    ],
    outcome: { status: "done", ms: 12000, rounds: 2, calls: 1, tokens: { in: 900, out: 400 }, answerWords: 320, cards: [], verification: { ok: true, missing: [] } },
  };
  const text = traceText(trace);
  assert.match(text, /ROUTE .*research/);
  assert.match(text, /BUDGET rounds=4/);
  assert.match(text, /engine=brave/);
  assert.match(text, /mode=focused/);
  assert.match(text, /END {2}done/);
});

test("diagnostic logging is capped and never prunes", () => {
  // The user's constraint: diagnostics may cost at most a hundred D1 rows a
  // day, must fail silently, and must not delete history to save writes —
  // deleting rows is itself a write.
  const source = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(source, /const LOG_WRITES_PER_DAY = 300;/);
  assert.match(source, /if \(\(await logWritesToday\(env\)\) >= LOG_WRITES_PER_DAY\) return;/);
  assert.doesNotMatch(source, /DELETE FROM trace_log/);
});

test("a brief is recorded with its real outline, not with fields it does not have", () => {
  // briefFor returns { outline, targetWords, ... }. Reading `sections` and
  // `words` logged "0 sections, 0 words" for every brief.
  const state = { requestId: "t-brief", startedAt: 1000, trace: newTrace(1000) };
  state.plan = {
    presentation: { kind: "text", cards: [], required: false },
    evidence: { mode: "decision", required: true },
    brief: { outline: ["Bottom line", "Costs", "Timeline", "What I could not verify"], targetWords: 2500, passes: 1, questions: [] },
    steps: [],
    prose: { maxWords: 0 },
    tools: { allow: [], deny: [] },
  };
  traceRoute(
    state,
    { provider: "opencode-go", modelForTurn: "deepseek-v4.1-flash", question: { content: "A brief" }, tools: [] },
    { tool: "none", audit: { decision: "answer_directly" } },
    { rounds: 4, calls: 16, callsPerRound: 4, search: 6, reads: 10, images: 1, toolMs: 180000 },
  );
  assert.equal(state.trace.plan.brief.sections, 4);
  assert.equal(state.trace.plan.brief.words, 2500);
  assert.match(traceText(state.trace), /brief=4 sections/);
});

test("the outcome keeps the full page-read count and verification categories", () => {
  const state = {
    trace: newTrace(1000),
    startedAt: 1000,
    answerText: "Answer.",
    evidencePages: [{ url: "https://one.test" }],
    pagesRead: 15,
    verification: { ok: false, missing: [], forbidden: ["gallery"], unexpected: [] },
  };
  const trace = traceOutcome(state);
  assert.equal(trace.outcome.readPages, 15);
  assert.match(traceText(trace), /forbidden=\[gallery\]/);
});

test("the claim layer is visible in the trace", () => {
  // "Was the figure checked?" had no answer in the record before this.
  const state = {
    trace: newTrace(1000),
    startedAt: 1000,
    answerText: "Revenue was $60.9 billion in 2024.",
    claimAudit: { unsupported: [1, 2] },
    claimVerification: { claims: [{ verdict: "contradicted" }, { verdict: "supported" }] },
  };
  const trace = traceOutcome(state);
  assert.equal(trace.outcome.claims.unsupported, 2);
  assert.equal(trace.outcome.claims.contradicted, 1);
  assert.equal(trace.outcome.claims.modelCheck, "ran");
});
