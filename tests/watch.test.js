import test from "node:test";
import assert from "node:assert/strict";
import { watchFires } from "../src/lib/watches.js";

const air = { found: true, onGround: false, altitude: 38000 };
const ground = { found: true, onGround: true, altitude: null };
const gone = null;

test("a watch set before departure does not fire at the gate", () => {
  // The aircraft is sitting on the ground with its transponder on. "Landed"
  // must not fire, because it has not been anywhere yet.
  assert.equal(watchFires({ condition: "landed", saw_air: 0 }, ground).fire, false);
  // And a silent aircraft is not a landing until it has been seen in the air.
  assert.equal(watchFires({ condition: "landed", saw_air: 0 }, gone).fire, false);
});

test("departed fires on the first airborne sighting only", () => {
  const first = watchFires({ condition: "departed", saw_air: 0 }, air);
  assert.equal(first.fire, true);
  assert.equal(first.sawAir, true);
  // The same state one check later must not notify twice.
  assert.equal(watchFires({ condition: "departed", saw_air: 1 }, air).fire, false);
});

test("landed fires once, and a silent aircraft counts as landed", () => {
  assert.equal(watchFires({ condition: "landed", saw_air: 1 }, ground).fire, true);
  // Transponder off is the normal state after landing, so silence after flight
  // is the landing.
  assert.equal(watchFires({ condition: "landed", saw_air: 1 }, gone).fire, true);
  assert.equal(watchFires({ condition: "landed", saw_air: 1 }, air).fire, false);
});

test("sawAir is remembered so the transition is not re-rolled", () => {
  assert.equal(watchFires({ condition: "landed", saw_air: 0 }, air).sawAir, true);
  assert.equal(watchFires({ condition: "landed", saw_air: 0 }, gone).sawAir, false);
});

test("an unknown string in the condition falls back to landed behaviour", () => {
  // A route that stores a bad condition must not fire on every airborne check.
  assert.equal(watchFires({ condition: "sideways", saw_air: 1 }, air).fire, false);
  assert.equal(watchFires({ condition: "sideways", saw_air: 1 }, ground).fire, true);
});
