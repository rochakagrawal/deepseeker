import { setupScenario, normalizeText, normalizeRow } from "./parity.mjs";

/**
 * Runs a scenario the way the Durable Object would: one `driveTurn` call per
 * invocation, a fresh request and a fresh signal each time, and the state
 * carried between them exactly as JSON.
 *
 * Returns what each invocation cost, which is what the milestones are about:
 * how many steps it needed, and how many subrequests each alarm spends.
 */
export async function runInInvocations(scenario, { stepUnit = "round", maxSteps = 1 } = {}) {
  const { env, body, request, network } = setupScenario(scenario);
  const { initialState, driveTurn } = await import("../../src/stepped.js");
  const { STEP_DEPS } = await import("../../src/index.js");

  let state = initialState({ owner: "", requestId: body.requestId, stepUnit });
  const events = [];
  const invocations = [];
  for (let index = 0; index < 400; index += 1) {
    const before = {
      steps: state.steps,
      subrequests: state.subrequests,
      writes: env.DB.counter.writes,
      queries: env.DB.counter.queries,
      network: network.count,
    };
    const io = {
      env,
      owner: "",
      request: request(),
      send: (event) => events.push(event),
      signal: new AbortController().signal,
      stepped: true,
      stall: false,
    };
    const result = await driveTurn({ state, io, deps: STEP_DEPS, maxSteps });
    // A Durable Object persists the state as JSON between alarms; do the same,
    // so a field that cannot survive the round trip fails the test here.
    state = JSON.parse(JSON.stringify(state));
    invocations.push({
      steps: state.steps - before.steps,
      subrequests: state.subrequests - before.subrequests,
      network: network.count - before.network,
      writes: env.DB.counter.writes - before.writes,
      phase: state.phase,
    });
    if (result.done || result.failed || result.replay || result.waitFor || result.error) break;
    if (result.suspended && state.steps === before.steps) break;
  }

  const failure = events.find((event) => event.type === "error");
  if (failure) console.log("STEP FAILURE:", failure.message);
  let text = "";
  for (const event of events) {
    if (event.type === "delta") text += event.text;
    if (event.type === "reset") text = "";
  }
  const row = env.DB.row("SELECT * FROM conversations WHERE id = ?", "conv-parity");
  return {
    events,
    text: normalizeText(text),
    row: normalizeRow(row),
    invocations,
    state,
  };
}
