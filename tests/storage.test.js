import test from "node:test";
import assert from "node:assert/strict";

import { planEviction } from "../src/storage.js";

const MB = 1024 * 1024;

function objects() {
  return [
    { key: "media/a.png", size: 30 * MB, uploaded: new Date("2026-10-01") },
    { key: "media/b.png", size: 30 * MB, uploaded: new Date("2026-10-05") },
    { key: "media/c.png", size: 30 * MB, uploaded: new Date("2026-10-09") },
    { key: "media/d.png", size: 30 * MB, uploaded: new Date("2026-10-13") },
    { key: "media/e.png", size: 30 * MB, uploaded: new Date("2026-10-17") },
  ];
}

test("evicts the oldest files until back under the target", () => {
  const list = objects();
  const total = list.reduce((sum, object) => sum + object.size, 0);
  const plan = planEviction(list, total, 90 * MB);
  assert.deepEqual(plan.victims, ["media/a.png", "media/b.png"]);
  assert.equal(plan.remaining, 90 * MB);
});

test("does nothing while under the cap", () => {
  const list = objects();
  assert.deepEqual(planEviction(list, 80 * MB, 90 * MB).victims, []);
});

test("respects the per-run bound", () => {
  const list = objects();
  const total = list.reduce((sum, object) => sum + object.size, 0);
  assert.equal(planEviction(list, total, 0, 2).victims.length, 2);
});

test("sorts missing dates last instead of throwing", () => {
  const list = [
    { key: "media/unknown.png", size: 10 * MB },
    { key: "media/old.png", size: 10 * MB, uploaded: new Date("2026-01-01") },
  ];
  // The dated file goes first; the undated one is only evicted after it.
  assert.deepEqual(planEviction(list, 20 * MB, 5 * MB).victims, ["media/old.png", "media/unknown.png"]);
});
