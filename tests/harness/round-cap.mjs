import { SCENARIOS, runScenario } from "./parity.mjs";

// The per-round tool cap for an ordinary turn is 4: a reply that asks for four
// lookups must get all four, not two.
const scenario = SCENARIOS.find((item) => item.name === "four-calls");
const result = await runScenario(scenario, "stepped");
const done = result.events.find((event) => event.type === "done");
const tools = (done?.toolsUsed || []).filter((tool) => tool.ok !== false).map((tool) => tool.name);
// Five: the router executes one cloudflare lookup itself, then the model's
// single reply asks for four more. Before the change the fourth was dropped.
console.log(`tools=${tools.length}`);
console.log(`done=${Boolean(done)}`);
