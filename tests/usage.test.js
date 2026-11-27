import assert from "node:assert/strict";
import test from "node:test";
import { addUsage } from "../src/stepped.js";
import { periodRange, usageBlockedMessage } from "../src/usage.js";

// Saturday 22 November 2026, 14:00 in Singapore (06:00 UTC).
const NOON_SGT = Date.UTC(2026, 10, 22, 6, 0, 0);

test("a day runs from midnight in Singapore, not in UTC", () => {
  const { start, end } = periodRange("day", NOON_SGT);
  assert.equal(new Date(start).toISOString(), "2026-11-21T16:00:00.000Z");
  assert.equal(new Date(end).toISOString(), "2026-11-22T16:00:00.000Z");
  assert.equal(end - start, 24 * 60 * 60 * 1000);
});

test("a week starts on Monday in Singapore", () => {
  const { start, end } = periodRange("week", NOON_SGT);
  // Monday 16 November 2026, 00:00 SGT.
  assert.equal(new Date(start).toISOString(), "2026-11-15T16:00:00.000Z");
  assert.equal(new Date(end).toISOString(), "2026-11-22T16:00:00.000Z");
});

test("sunday night is still the same week; monday morning is the next", () => {
  const sundayLate = Date.UTC(2026, 10, 22, 15, 59, 0); // Sunday 23:59 SGT
  const mondayEarly = Date.UTC(2026, 10, 22, 16, 1, 0); // Monday 00:01 SGT
  assert.equal(
    new Date(periodRange("week", sundayLate).start).toISOString(),
    "2026-11-15T16:00:00.000Z",
  );
  // The next window opens exactly at midnight on the 23rd.
  assert.equal(
    new Date(periodRange("week", mondayEarly).start).toISOString(),
    "2026-11-22T16:00:00.000Z",
  );
});

test("tokens from every model round are added, in either API's shape", () => {
  const state = { promptTokens: 0, responseTokens: 0 };
  addUsage(state, { prompt_tokens: 10, completion_tokens: 5 });
  addUsage(state, { input_tokens: 7, output_tokens: 3 });
  addUsage(state, null);
  addUsage(state, {});
  assert.deepEqual(state, { promptTokens: 17, responseTokens: 8 });
});

test("the block message states the numbers and when it lifts", () => {
  const message = usageBlockedMessage({
    period: "day",
    used: 120000,
    limit: 100000,
    resetsAt: Date.UTC(2026, 10, 22, 16, 0, 0),
  });
  assert.match(message, /daily usage limit is reached/);
  assert.match(message, /120,000 of 100,000 tokens/);
  assert.match(message, /2026-11-22 16:00 UTC/);
  assert.match(message, /Settings, Usage limit/);
});
