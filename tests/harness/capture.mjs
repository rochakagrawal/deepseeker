import { writeFileSync } from "node:fs";
import { SCENARIOS, runScenario } from "./parity.mjs";

// A snapshot of the engine's answers, used as a regression net.
//
// Before M5 this file held the deleted engine's output. After the budget table
// replaced the stacked limits, the numbers here are the *new* intended
// behaviour: re-capture deliberately when a budget changes, and never to make
// a failing test pass by accident.
const golden = {};
for (const scenario of SCENARIOS) {
  const result = await runScenario(scenario, "single");
  golden[scenario.name] = { text: result.text, row: result.row, calls: result.calls };
}
writeFileSync(new URL("./golden.json", import.meta.url), JSON.stringify(golden, null, 2) + "\n");
console.log(`captured ${Object.keys(golden).length} scenarios`);
