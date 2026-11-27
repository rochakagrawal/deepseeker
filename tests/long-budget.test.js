import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LONG_STEP_BUDGET, dayKey, longStepsKey, parseSteps, withinBudget } from "../src/lib/budget.js";

/** The daily long-turn allowance: the only guard between a runaway loop and
 *  the free plan's 100,000 Durable Object rows written per day. */
test("the counter key is per owner and per UTC day (limits reset at 00:00 UTC)", () => {
  const morning = Date.UTC(2026, 10, 20, 8, 0, 0);
  const evening = Date.UTC(2026, 10, 20, 23, 59, 0);
  const tomorrow = Date.UTC(2026, 10, 21, 0, 1, 0);
  assert.equal(dayKey(morning), "2026-11-20");
  assert.equal(longStepsKey("", morning), "longsteps::2026-11-20");
  assert.equal(longStepsKey("prof-x", morning), "longsteps:prof-x:2026-11-20");
  assert.equal(longStepsKey("", evening), longStepsKey("", morning), "same day, same counter");
  assert.notEqual(longStepsKey("", tomorrow), longStepsKey("", morning), "new day, new counter");
});

test("usage is parsed defensively and the budget is a hard stop", () => {
  assert.equal(parseSteps(undefined), 0);
  assert.equal(parseSteps("12"), 12);
  assert.equal(parseSteps("-3"), 0);
  assert.equal(parseSteps("abc"), 0);
  assert.equal(DEFAULT_LONG_STEP_BUDGET, 2000);
  assert.equal(withinBudget(0, 2000), true);
  assert.equal(withinBudget(1999, 2000), true);
  assert.equal(withinBudget(2000, 2000), false);
  assert.equal(withinBudget(2001, 2000), false);
  // A malformed budget falls back to the default rather than granting infinity.
  assert.equal(withinBudget(2000, "nonsense"), false);
});
