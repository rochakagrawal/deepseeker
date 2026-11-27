import test from "node:test";
import assert from "node:assert/strict";
import { PHASE, createLongTurn } from "../src/longTurn.js";

/**
 * The point of this machine is that each step runs in its own Durable Object
 * alarm, so each step gets a fresh subrequest/CPU budget. The tests therefore
 * build a NEW driver for every step, sharing only the storage — that is what a
 * new alarm invocation looks like.
 */

const memoryStorage = () => {
  const rows = new Map();
  return {
    get: async (key) => rows.get(key),
    set: async (key, value) => rows.set(key, value),
  };
};

/** One "alarm": a fresh driver over the same storage. */
const alarm = (storage, fakes) => createLongTurn({ storage, ...fakes }).step();

const collect = () => {
  const events = [];
  return { events, emit: (event) => events.push(event) };
};

test("a 5-tool turn completes across separate alarms, one tool per alarm", async () => {
  const storage = memoryStorage();
  const { events, emit } = collect();
  let modelCalls = 0;
  let toolCalls = 0;
  const fakes = {
    emit,
    model: async () => {
      modelCalls += 1;
      // Five searches, then a draft.
      if (modelCalls <= 5) return { toolCalls: [{ id: `t${modelCalls}`, name: "web_search", args: {} }] };
      return { text: "Draft from the evidence." };
    },
    tool: async () => {
      toolCalls += 1;
      return `result ${toolCalls}`;
    },
    write: async ({ draft }) => ({ text: `${draft} Final.` }),
    persist: async (state) => emit({ type: "done", conversation: { id: "c1" }, text: state.answer }),
    now: () => 1_000,
  };

  const driver = createLongTurn({ storage, ...fakes });
  await driver.start({ question: "q" });

  // Each iteration is a fresh driver = a fresh alarm invocation.
  let phase = null;
  let steps = 0;
  do {
    const before = { modelCalls, toolCalls };
    phase = await alarm(storage, fakes);
    steps += 1;
    // The budget property: at most one model call and one tool per step.
    assert.ok(modelCalls - before.modelCalls <= 1, "one model call per step");
    assert.ok(toolCalls - before.toolCalls <= 1, "one tool per step");
    assert.ok(steps < 20, "must terminate");
  } while (phase === "again");

  assert.equal(phase, PHASE.done);
  assert.equal(toolCalls, 5);
  assert.equal(modelCalls, 6); // 5 tool rounds + 1 draft
  assert.ok(steps >= 7, `work must span alarms, got ${steps}`);
  assert.ok(events.some((event) => event.type === "done"));
  const state = await storage.get("state");
  assert.match(state.answer, /Draft from the evidence\. Final\./);
});

test("the deadline stops a turn that would otherwise run forever", async () => {
  const storage = memoryStorage();
  let clock = 0;
  const fakes = {
    emit: () => {},
    model: async () => ({ toolCalls: [{ id: "x", name: "web_search", args: {} }] }),
    tool: async () => "never ends",
    write: async () => ({ text: "" }),
    persist: async () => {},
    now: () => clock,
    deadlineMs: 1_000,
  };
  await createLongTurn({ storage, ...fakes }).start({ question: "q" });
  clock = 5_000;
  const phase = await alarm(storage, fakes);
  assert.equal(phase, PHASE.error);
  assert.match((await storage.get("state")).error, /time budget/);
});

test("the step budget stops a runaway loop", async () => {
  const storage = memoryStorage();
  const fakes = {
    emit: () => {},
    model: async () => ({ toolCalls: [{ id: "x", name: "web_search", args: {} }] }),
    tool: async () => "again",
    write: async () => ({ text: "" }),
    persist: async () => {},
    now: () => 1_000,
    maxSteps: 3,
  };
  await createLongTurn({ storage, ...fakes }).start({ question: "q" });
  let phase = null;
  for (let index = 0; index < 10; index += 1) {
    phase = await alarm(storage, fakes);
    if (phase !== "again") break;
  }
  assert.equal(phase, PHASE.error);
  assert.match((await storage.get("state")).error, /step budget/);
});

test("a tool failure is reported and never persisted as an answer", async () => {
  const storage = memoryStorage();
  const persisted = [];
  const events = [];
  const fakes = {
    emit: (event) => events.push(event),
    model: async () => ({ toolCalls: [{ id: "x", name: "web_search", args: {} }] }),
    tool: async () => {
      throw new Error("search provider is down");
    },
    write: async () => ({ text: "" }),
    persist: async (state) => persisted.push(state),
    now: () => 1_000,
  };
  await createLongTurn({ storage, ...fakes }).start({ question: "q" });
  assert.equal(await alarm(storage, fakes), PHASE.error);
  assert.equal(persisted.length, 0);
  assert.ok(events.some((event) => event.type === "error" && /search provider/.test(event.message)));
});

test("a turn with no tools goes straight from draft to the streamed answer", async () => {
  const storage = memoryStorage();
  const persisted = [];
  const fakes = {
    emit: () => {},
    model: async () => ({ text: "Short answer." }),
    tool: async () => {
      throw new Error("no tool should run");
    },
    write: async ({ draft }) => ({ text: `${draft} (written)` }),
    persist: async (state) => persisted.push(state),
    now: () => 1_000,
  };
  await createLongTurn({ storage, ...fakes }).start({ question: "q" });
  assert.equal(await alarm(storage, fakes), "again");
  assert.equal(await alarm(storage, fakes), PHASE.done);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].answer, "Short answer. (written)");
});
