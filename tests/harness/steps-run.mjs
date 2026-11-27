import { SCENARIOS, runScenario } from "./parity.mjs";
import { runInInvocations } from "./steps.mjs";

const byName = (name) => SCENARIOS.find((scenario) => scenario.name === name);

async function main() {
  let failures = 0;
  for (const name of ["six-tools", "twenty-tools", "sixty-tools"]) {
    const scenario = byName(name);
    const unit = name === "six-tools" ? "round" : "call";
    const single = await runScenario(scenario, "single");
    const stepped = await runInInvocations(scenario, { stepUnit: unit, maxSteps: 1 });
    const maxNet = Math.max(...stepped.invocations.map((item) => item.network));
    const totalNet = stepped.invocations.reduce((sum, item) => sum + item.network, 0);
    console.log(
      JSON.stringify({
        name,
        unit,
        invocations: stepped.invocations.length,
        maxNetworkPerInvocation: maxNet,
        totalNetwork: totalNet,
        sameText: stepped.text === single.text,
        sameRow: JSON.stringify(stepped.row) === JSON.stringify(single.row),
        phases: stepped.invocations.map((item) => item.phase).join(","),
      }),
    );
    // Parity holds inside the single-invocation budget. A 60-tool turn has no
    // one-invocation baseline: it is exactly the turn the old path cannot run.
    if (name !== "sixty-tools" && (stepped.text !== single.text || JSON.stringify(stepped.row) !== JSON.stringify(single.row))) {
      failures += 1;
    }
  }
  process.exit(failures === 0 ? 0 : 1);
}

await main();
