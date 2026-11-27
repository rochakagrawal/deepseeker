import test from "node:test";
import assert from "node:assert/strict";

import { limitsFor } from "../src/limits.js";

test("the free plan stays under the 50-subrequest ceiling", () => {
  const limits = limitsFor({ PLAN: "free" });
  assert.equal(limits.subrequests, 42);
  assert.equal(limits.turnMs, 150_000);
  // No product quotas on sources: the model decides how many lookups it needs.
  assert.ok(limits.calls >= 200, "a turn may use as many tool calls as the task needs");
  assert.ok(limits.search >= 50, "search is not capped below what a question needs");
  assert.ok(limits.reads >= 50, "page reads are not capped below what a question needs");
  assert.ok(limits.rounds >= 20, "rounds are a runaway guard, not a working limit");
  assert.ok(limits.subrequests < 50, "Workers Free allows 50 subrequests per request");
});

test("the paid plan allows a multi-minute turn", () => {
  const limits = limitsFor({ PLAN: "paid" });
  assert.equal(limits.subrequests, 900);
  assert.equal(limits.turnMs, 600_000);
  assert.ok(limits.calls >= 400);
  assert.equal(limits.rounds, 80);
  assert.ok(limits.subrequests < 1000, "Workers Paid allows 1,000 subrequests per request");
  assert.ok(limits.turnMs > 120_000, "a long task needs more than two minutes");
});

test("an unset or unknown plan is treated as free", () => {
  const free = limitsFor({ PLAN: "free" });
  assert.deepEqual(limitsFor({}), free);
  assert.deepEqual(limitsFor({ PLAN: "business" }), free);
});
