/**
 * Alarm-driven long turns.
 *
 * A normal turn runs inside one Durable Object invocation and is therefore
 * bounded by that invocation's budget (free plan: 50 subrequests, 10 ms CPU).
 * This module turns the same turn into a **state machine whose steps run in
 * separate alarms**: each alarm is a fresh invocation with a fresh budget, so
 * the total work is bounded only by the soft deadline below. That is how a
 * 60-tool, ten-minute research run becomes possible without a paid plan.
 *
 * The module is deliberately free of Worker APIs: storage, streaming, the model
 * call and the tool runner are injected, so the machine can be driven to
 * completion in tests with fakes.
 */

export const DEFAULT_DEADLINE_MS = 30 * 60 * 1000;
export const DEFAULT_MAX_STEPS = 200;

/** Phases of one turn. */
export const PHASE = {
  plan: "plan",
  write: "write",
  done: "done",
  error: "error",
};

/**
 * @param {object} options
 * @param {{ get: (key: string) => Promise<any>, set: (key: string, value: any) => Promise<void> }} options.storage
 * @param {(event: object) => void} options.emit            stream events to whoever is attached
 * @param {(request: object) => Promise<{ text?: string, toolCalls?: Array<{id: string, name: string, args: object}> }>} options.model
 * @param {(call: {id: string, name: string, args: object}) => Promise<string>} options.tool
 * @param {(request: object) => Promise<{ text: string }>} options.write
 * @param {(state: object) => Promise<void>} options.persist  save the finished answer
 * @param {number} [options.deadlineMs]
 * @param {number} [options.maxSteps]
 * @param {() => number} [options.now]
 */
export const createLongTurn = ({
  storage,
  emit,
  model,
  tool,
  write,
  persist,
  deadlineMs = DEFAULT_DEADLINE_MS,
  maxSteps = DEFAULT_MAX_STEPS,
  now = Date.now,
}) => {
  const load = async () => {
    const state = await storage.get("state");
    return state ?? null;
  };

  const save = (state) => storage.set("state", state);

  const finish = async (state, phase, extra = {}) => {
    const done = { ...state, ...extra, phase };
    await save(done);
    if (phase === PHASE.done) {
      // `persist` owns the terminal event: it is the only place that knows the
      // stored conversation, and emitting a second bare `done` here made the
      // client see two completions (one with no conversation).
      await persist(done);
    } else {
      emit({ type: "error", message: done.error || "The long turn failed." });
    }
    return phase;
  };

  /**
   * Run exactly one step. Returns "again" when another alarm should be
   * scheduled, or the terminal phase. One step performs at most one model call
   * and one tool call, which is what keeps each invocation inside the free plan.
   */
  const step = async () => {
    const state = await load();
    if (!state) {
      return PHASE.error;
    }
    if (now() - state.startedAt > deadlineMs) {
      return finish(state, PHASE.error, { error: "The turn ran past its time budget." });
    }
    if (state.steps >= maxSteps) {
      return finish(state, PHASE.error, { error: "The turn ran past its step budget." });
    }
    const next = { ...state, steps: state.steps + 1, thread: [...state.thread] };
    try {
      if (next.phase === PHASE.plan) {
        const reply = await model({ messages: next.thread, tools: next.tools });
        const calls = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
        if (calls.length > 0) {
          // Exactly one tool per step: each tool is a subrequest, and the next
          // alarm gives it a fresh budget.
          const [call, ...rest] = calls;
          next.pending = rest;
          next.thread.push({ role: "assistant", toolCalls: [call] });
          const output = await tool(call);
          next.thread.push({ role: "tool", toolCallId: call.id, content: output });
          next.used = (next.used ?? 0) + 1;
          emit({ type: "status", text: `Step ${next.used + 1}: ${call.name}` });
        } else if (typeof reply.text === "string" && reply.text.trim()) {
          // The model answered without tools: that text is the draft, and the
          // write step turns it into the streamed answer.
          next.draft = reply.text;
          next.phase = PHASE.write;
        } else {
          return finish(next, PHASE.error, { error: "The model returned nothing to work with." });
        }
      } else if (next.phase === PHASE.write) {
        const answer = await write({ messages: next.thread, draft: next.draft, state: next });
        next.answer = String(answer.text ?? "");
        await save(next);
        return finish(next, PHASE.done);
      } else {
        return next.phase;
      }
      await save(next);
      return "again";
    } catch (error) {
      return finish(next, PHASE.error, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const start = async (initial) => {
    const state = {
      phase: PHASE.plan,
      thread: [],
      steps: 0,
      used: 0,
      startedAt: now(),
      tools: [],
      ...initial,
    };
    await save(state);
    return state;
  };

  return { start, step, load, phase: () => load().then((state) => state?.phase ?? null) };
};
