/**
 * Daily step budget for alarm-driven long turns.
 *
 * Each step of a long turn is one Durable Object alarm, and each alarm re-arms
 * itself (one row written) and stores state (another row written). On the free
 * plan that is 100,000 Durable Object rows written per day, so a runaway turn
 * would be the only thing that could ever approach the quota. A per-owner daily
 * step allowance makes that impossible by construction: 2,000 steps is roughly
 * 15–30 long turns, i.e. about 1% of the free write quota.
 *
 * Pure helpers so the day boundary and the counter format are testable.
 */
export const DEFAULT_LONG_STEP_BUDGET = 2000;

/** UTC day, because Cloudflare's free daily limits reset at 00:00 UTC. */
export const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

export const longStepsKey = (owner, now) => `longsteps:${owner || ""}:${dayKey(now)}`;

export const parseSteps = (value) => {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
};

export const withinBudget = (used, budget) => parseSteps(used) < parseSteps(budget || DEFAULT_LONG_STEP_BUDGET);
