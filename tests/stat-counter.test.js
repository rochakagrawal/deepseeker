import assert from "node:assert/strict";
import test from "node:test";
import { numberRepeatedCounters } from "../webapp/src/components/markdown/statValues.ts";

test('a repeated "1 of 8" becomes a numbered list', () => {
  const stats = ["Sleep", "Body", "Attention", "Money"].map((label) => ({ label, value: "1 of 8" }));
  assert.deepEqual(
    numberRepeatedCounters(stats).map((stat) => stat.value),
    ["1 of 8", "2 of 8", "3 of 8", "4 of 8"],
  );
});

test("genuinely repeated measurements are left alone", () => {
  const money = [
    { label: "iPhone", value: "$999" },
    { label: "Pixel", value: "$999" },
  ];
  assert.deepEqual(numberRepeatedCounters(money), money);
  const distinct = [
    { label: "Sleep", value: "1 of 8" },
    { label: "Body", value: "2 of 8" },
  ];
  assert.deepEqual(numberRepeatedCounters(distinct), distinct);
  // A single stat is never renumbered.
  assert.deepEqual(numberRepeatedCounters([{ label: "x", value: "1 of 8" }]), [{ label: "x", value: "1 of 8" }]);
});
