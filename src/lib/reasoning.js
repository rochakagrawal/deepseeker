/**
 * How much the model may deliberate, and how much work a turn may do.
 *
 * The chip has four positions: Auto (the default), Low, High, Max.
 *
 *  - Auto is a policy, not a level. Nothing has been looked up yet, so there is
 *    nothing to deliberate about: no tools → `none`. The moment a tool has put
 *    evidence on the table, the answer is worth a quick pass: `low`.
 *  - High and Max are the "Deep Think" states: the effort is fixed, and the
 *    turn buys a bigger budget.
 *  - Fast mode overrides everything: `none`, one pass, the small budget.
 *
 * The budget is a *table*, not three ceilings stacked on top of each other.
 * That stacking is what made Deep Think invisible: the engine's per-turn
 * minimums (12 rounds, 4 lookups, 60 reads) applied to every mode, so turning
 * the switch on changed the thinking and nothing else.
 *
 * The ladder must go up: turning Deep Think on at Low cannot give *less* work
 * than leaving it off. Off is the baseline, then Low < High < Max.
 *
 * | mode | rounds | lookups/round | lookups | searches | reads | deadline |
 * |------|--------|---------------|---------|----------|-------|----------|
 * | Fast (no globe) | 1 | 0    | 0       | 0        | 0     | 60 s     |
 * | Fast + globe    | 2 | 1    | 2       | 1        | 1     | 90 s     |
 * | Off (Auto)      | 4 | 4    | 16      | 4        | 8     | 3 min    |
 * | Low             | 6 | 5    | 30      | 6        | 12    | 6 min    |
 * | High            | 8 | 6    | 48      | 8        | 20    | 10 min   |
 * | Max             | 12| 8    | 96      | 10       | 30    | 20 min   |
 *
 * Fast is "answer from memory": no tools at all, and one search only if the
 * user turned the globe on themselves.
 *
 * This module is pure so the mapping can be tested without a turn.
 */
export const REASONING_MODES = ["auto", "low", "high", "max"];
export const DEFAULT_REASONING_MODE = "auto";

const BUDGETS = {
  // Fast without the globe: answer from what the model already knows.
  fast: { rounds: 1, perRound: 0, searches: 0, reads: 0, deadlineMs: 60_000 },
  // Fast with the globe: the user asked for a search, so allow exactly one.
  fastSearch: { rounds: 2, perRound: 1, searches: 1, reads: 1, deadlineMs: 90_000 },
  // Three searches, not six: a turn that searched four times spent forty
  // seconds re-reading the same org charts. Three is enough for one packet
  // plus two gap fills.
  auto: { rounds: 4, perRound: 4, searches: 3, reads: 10, deadlineMs: 3 * 60_000 },
  low: { rounds: 6, perRound: 5, searches: 6, reads: 12, deadlineMs: 6 * 60_000 },
  high: { rounds: 8, perRound: 6, searches: 8, reads: 20, deadlineMs: 10 * 60_000 },
  max: { rounds: 12, perRound: 8, searches: 10, reads: 30, deadlineMs: 20 * 60_000 },
};

export const budgetFor = (key) => {
  const budget = BUDGETS[key] || BUDGETS.auto;
  return { ...budget, calls: budget.rounds * budget.perRound };
};

export const cleanReasoningMode = (value) =>
  typeof value === "string" && REASONING_MODES.includes(value) ? value : "";

export const isDeepThink = (mode) => mode === "high" || mode === "max";

export function reasoningPlan(mode, { fast = false, deepThink = false, search = false } = {}) {
  const chosen = cleanReasoningMode(mode) || DEFAULT_REASONING_MODE;
  if (fast) {
    const key = search ? "fastSearch" : "fast";
    return {
      mode: chosen,
      key,
      effort: "none",
      replan: false,
      deepThink: false,
      ...budgetFor(key),
    };
  }
  // Deep Think is a switch, not a level: with the level on Auto it means
  // "always think properly" (High). A manual High/Max still wins, and Low is
  // the user asking for a brief pass even with the switch on.
  const thinking = deepThink && chosen !== "low";
  const deep = isDeepThink(chosen) || thinking;
  const key = thinking && chosen === "auto" ? "high" : chosen;
  return {
    mode: chosen,
    key,
    // "auto" is resolved per round by effortForRound; the others are fixed.
    effort: key === "auto" ? "auto" : key === "low" ? "low" : key === "max" ? "max" : "high",
    replan: deep,
    deepThink: deep,
    ...budgetFor(key),
  };
}

/**
 * The effort for one model round. `toolRan` is whether any tool has already
 * produced evidence in this turn. Auto also considers the requested answer
 * depth and recalculates effort before every call.
 */
export function effortForRound(plan, { toolRan = false, depth, researchItems = 0 } = {}) {
  if (!plan) {
    return "low";
  }
  if (plan.effort !== "auto") {
    return plan.effort;
  }
  if (depth === "exhaustive") return "high";
  return toolRan || depth === "detailed" || researchItems >= 2 ? "low" : "none";
}
