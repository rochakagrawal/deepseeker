import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REASONING_MODE,
  REASONING_MODES,
  cleanReasoningMode,
  effortForRound,
  isDeepThink,
  reasoningPlan,
} from "../src/lib/reasoning.js";

/**
 * The reasoning chip, as a mapping table. No slider: the model's effort is
 * discrete, so the only thing worth testing is that each chip position produces
 * one effort and one budget, and that Auto reacts to evidence per round.
 */

test("the chip has four positions and defaults to Auto", () => {
  assert.deepEqual(REASONING_MODES, ["auto", "low", "high", "max"]);
  assert.equal(DEFAULT_REASONING_MODE, "auto");
  assert.equal(cleanReasoningMode("medium"), "", "medium is not a position any more");
  assert.equal(cleanReasoningMode("max"), "max");
  assert.equal(isDeepThink("high"), true);
  assert.equal(isDeepThink("low"), false);
});

test("Auto thinks only once evidence exists", () => {
  const plan = reasoningPlan("auto");
  assert.equal(plan.effort, "auto");
  // Before a tool has produced anything there is nothing to deliberate about.
  assert.equal(effortForRound(plan, { toolRan: false }), "none");
  assert.equal(effortForRound(plan, { toolRan: true }), "low");
  // Recomputing after every round is the point: same plan, different answers.
  assert.equal(effortForRound(plan, { toolRan: true }), "low");
});

test("High and Max are Deep Think: fixed effort, bigger budget", () => {
  const high = reasoningPlan("high");
  assert.equal(high.effort, "high");
  assert.equal(high.rounds, 8);
  assert.equal(high.perRound, 6);
  assert.equal(high.calls, 48);
  assert.equal(high.searches, 8);
  assert.equal(high.reads, 20);
  assert.equal(high.deadlineMs, 10 * 60_000);
  assert.equal(high.replan, true);
  assert.equal(effortForRound(high, { toolRan: false }), "high", "manual level does not need a tool");

  const max = reasoningPlan("max");
  assert.equal(max.effort, "max");
  assert.equal(max.rounds, 12);
  assert.equal(max.perRound, 8);
  assert.equal(max.calls, 96);
  assert.equal(max.searches, 10);
  assert.equal(max.reads, 30);
  assert.equal(max.deadlineMs, 20 * 60_000);

  // The ladder must go up: Deep Think on at Low cannot be less than off.
  const off = reasoningPlan("auto");
  const low = reasoningPlan("low", { deepThink: true });
  assert.equal(low.effort, "low");
  assert.equal(low.rounds, 6);
  assert.equal(low.perRound, 5);
  assert.equal(low.calls, 30);
  assert.equal(low.searches, 6);
  assert.equal(low.reads, 12);
  assert.equal(low.replan, false);
  assert.ok(off.calls < low.calls, "off must look up less than on at Low");
  assert.ok(low.calls < high.calls, "Low must look up less than High");
  assert.ok(high.calls < max.calls, "High must look up less than Max");
});

test("Auto + Deep Think is High, and Max is still available by hand", () => {
  const auto = reasoningPlan("auto", { deepThink: true });
  assert.equal(auto.effort, "high");
  assert.equal(auto.key, "high");
  assert.equal(auto.rounds, 8);
  assert.equal(auto.reads, 20);
  assert.equal(auto.replan, true);
  // The switch does not cap a manual choice.
  assert.equal(reasoningPlan("max", { deepThink: true }).effort, "max");
  // Low is the user asking for a brief pass even with the switch on.
  assert.equal(reasoningPlan("low", { deepThink: true }).effort, "low");
});

test("on the direct provider the switch is a real switch", () => {
  // Auto with the switch off means no thinking, exactly as on OpenCode Go, so
  // "On" and "Off" cannot look identical in the UI and behave the same.
  assert.equal(reasoningPlan("auto", { deepThink: false }).effort, "auto");
  assert.equal(effortForRound(reasoningPlan("auto", { deepThink: false }), { toolRan: false }), "none");
  // On is High, and Max is still reachable by hand.
  assert.equal(reasoningPlan("auto", { deepThink: true }).effort, "high");
  assert.equal(reasoningPlan("max", { deepThink: true }).effort, "max");
});

test("Fast answers from memory: no tools at all unless the globe is on", () => {
  for (const mode of REASONING_MODES) {
    const plan = reasoningPlan(mode, { fast: true });
    assert.equal(plan.effort, "none");
    assert.equal(plan.rounds, 1);
    assert.equal(plan.perRound, 0);
    assert.equal(plan.calls, 0);
    assert.equal(plan.searches, 0);
    assert.equal(plan.reads, 0);
    assert.equal(plan.deepThink, false);
    // The globe is the user asking for a search; then exactly one is allowed.
    const withSearch = reasoningPlan(mode, { fast: true, search: true });
    assert.equal(withSearch.calls, 2);
    assert.equal(withSearch.searches, 1);
    assert.equal(withSearch.reads, 1);
  }
});

test("an unknown or missing mode falls back to Auto, never to a bigger budget", () => {
  for (const value of ["", "medium", "highish", undefined, null]) {
    const plan = reasoningPlan(value);
    assert.equal(plan.mode, "auto");
    assert.equal(plan.rounds, 4);
    assert.equal(plan.calls, 16);
    assert.equal(plan.searches, 3);
  }
});

test("Auto grants bounded effort for identified multi-part research even before evidence arrives", () => {
  const auto = reasoningPlan("auto");
  assert.equal(effortForRound(auto, { researchItems: 1 }), "none");
  assert.equal(effortForRound(auto, { researchItems: 2 }), "low");
  assert.equal(effortForRound(reasoningPlan("auto", { fast: true }), { researchItems: 4 }), "none");
});
