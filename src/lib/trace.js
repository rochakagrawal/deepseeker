/**
 * One turn's decision record, in the order the decisions were made.
 *
 * The route log says *what* the router chose; this says *why*, and what the
 * turn then did with that: which budget it was given, which tools were offered
 * and denied, every tool call with its arguments and result size, every search
 * query actually issued and which engine answered it, every page read and how
 * much of it was kept, and what the answer was checked against at the end.
 *
 * The point is to make "is this search appropriate?" a question with evidence
 * rather than an opinion. It is one JSON object per turn, written once, so the
 * free-plan write budget is untouched: a hundred turns cost a hundred rows.
 *
 * Pure: no database, no network. The engine builds it, stores it, prints it.
 */

export const TRACE_VERSION = 1;
/** Enough for the busiest turn, small enough to stay one cheap row. */
export const MAX_EVENTS = 120;
export const MAX_TEXT = 300;

const clip = (value, length = MAX_TEXT) => {
  const text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
  return text.length > length ? `${text.slice(0, length)}…` : text;
};

/** A fresh record. `at` is the turn's start, so event offsets are readable. */
export function newTrace(now = Date.now()) {
  return { v: TRACE_VERSION, startedAt: now, events: [] };
}

/**
 * Append one event, time-stamped in milliseconds since the turn began.
 *
 * Old events are kept, new ones are dropped once the cap is reached: the start
 * of a turn is what explains the rest of it, and a runaway loop is better
 * represented by "240 events, then nothing" than by losing the opening.
 */
export function pushEvent(trace, event, now = Date.now()) {
  if (!trace || !event) return trace;
  if (!Array.isArray(trace.events)) trace.events = [];
  if (trace.events.length >= MAX_EVENTS) {
    trace.dropped = (trace.dropped || 0) + 1;
    return trace;
  }
  trace.events.push({
    t: now - (trace.startedAt || now),
    ...event,
  });
  return trace;
}

/** The routing half: intent, audit, plan, budget. Recorded before any work. */
export function traceRoute(state, turn, routed, limits) {
  const trace = state.trace || newTrace(state.startedAt);
  state.trace = trace;
  const plan = state.plan || {};
  const offered = Array.isArray(turn?.tools)
    ? turn.tools.map((tool) => tool?.function?.name).filter(Boolean)
    : [];
  trace.turn = String(state.requestId || "");
  // Retention is per conversation, not per turn: the plan is "the six most
  // recent conversations", and a turn cannot be pruned without knowing which.
  trace.conversation = String(turn?.conversation?.id || "");
  trace.at = state.startedAt || Date.now();
  trace.provider = turn?.provider || "";
  trace.model = turn?.modelForTurn || "";
  // The writer can differ from the tool rounds; record both so an answer can
  // be explained without guessing which one wrote it.
  trace.writer = turn?.writerModel || turn?.modelForTurn || "";
  trace.research = turn?.researchModel || turn?.modelForTurn || "";
  trace.mode = {
    reasoning: turn?.reasoningMode || "",
    effort: turn?.effortForTurn || "",
    fast: turn?.fastRequested === true,
    // Direct agent mode (Muse Ember for the whole turn): no classifier
    // route, no planner/coverage/draft checks — the writer loop drives tools.
    agent: turn?.directAgent === true,
    globe: turn?.forceSearch === true,
    deep: turn?.deepResearch === true,
  };
  trace.question = {
    text: clip(turn?.question?.content || state.questionText || "", 600),
    chars: String(turn?.question?.content || "").length,
    images: Number(turn?.imageCount || (Array.isArray(turn?.resolved?.urls) ? turn.resolved.urls.length : 0)),
    files: Array.isArray(turn?.body?.files) ? turn.body.files.length : 0,
  };
  trace.route = {
    intent: routed?.audit?.intent || "",
    topic: routed?.audit?.topic || "",
    proposed: routed?.audit?.proposed || "",
    visual: routed?.visual || "",
    decision: routed?.audit?.decision || "",
    rejected: routed?.audit?.rejected || [],
    tool: routed?.tool || "none",
    // Which classifier produced the route: a model id, "heuristic", or
    // "fallback". The inversion is only verifiable if the trace says so.
    classifier: routed?.model || "",
    delegate: routed?.delegate || [],
  };
  trace.plan = {
    presentation: plan?.presentation?.kind || "",
    ...(turn?.photoInput || turn?.imageCount ? { photoInput: turn.photoInput || "unknown", imageCount: turn.imageCount } : {}),
    cards: plan?.presentation?.cards || [],
    required: plan?.presentation?.required === true,
    evidence: plan?.evidence || {},
    // briefFor returns { outline, targetWords, wording, questions, passes }.
    // Reading `sections` and `words` here reported "0 sections, 0 words" for
    // every brief, which is worse than no field at all.
    brief: plan?.brief
      ? {
          sections: (plan.brief.outline || []).length,
          words: plan.brief.targetWords || 0,
          passes: plan.brief.passes || 0,
          questions: (plan.brief.questions || []).length,
        }
      : null,
    prose: plan?.prose || {},
    steps: (plan?.steps || []).map((step) => ({
      tool: step.tool,
      why: step.why,
      args: clip(step.args, 200),
    })),
  };
  trace.budget = limits
    ? {
        rounds: limits.rounds,
        calls: limits.calls,
        perRound: limits.callsPerRound,
        searches: limits.search,
        reads: limits.reads,
        images: limits.images,
        deadlineMs: limits.toolMs,
      }
    : null;
  trace.tools = {
    offered: offered.length,
    names: offered,
    denied: plan?.tools?.deny || [],
    allow: plan?.tools?.allow || [],
  };
  trace.attribution = {
    footer: (turn?.toolsUsed || []).length ? "planned" : "none",
  };
  return trace;
}

/** The closing half: what happened, in numbers. */
export function traceOutcome(state, { status = "done", error = "" } = {}) {
  const trace = state.trace;
  if (!trace) return null;
  const answer = String(state.answerText || "");
  trace.outcome = {
    status,
    error: clip(error, 400),
    endedAt: Date.now(),
    ms: Date.now() - (trace.startedAt || Date.now()),
    rounds: state.round,
    // Model rounds and the engine's own pre-run steps are different things: a
    // turn whose research ran before the first round has zero model rounds and
    // still made a tool call. Both numbers are reported.
    calls: state.executed,
    preRunCalls: (state.trace?.events || []).filter((event) => event.kind === "tool").length,
    tokens: { in: state.promptTokens || 0, out: state.responseTokens || 0 },
    answerChars: answer.length,
    answerWords: answer.trim() ? answer.trim().split(/\s+/).length : 0,
    sections: (answer.match(/^#{1,3}\s+/gm) || []).length,
    citationMarkers: (answer.match(/\[\[?\d{1,2}\]?\]/g) || []).length,
    cards: [...new Set([...answer.matchAll(/```([a-z]+)/g)].map((match) => match[1]))],
    sources: (state.sources || []).length,
    readPages: Number(state.pagesRead ?? (state.evidencePages || []).length),
    verification: state.verification || null,
    researchCoverage: state.researchCoverage || null,
    researchReview: state.researchReview?.map(({ label, evidence }) => ({ label, source: evidence?.url || null })) || null,
    researchRepairAttempted: Boolean(state.researchRepairAttempted),
    researchDraftMissing: state.researchDraftMissing ?? null,
    researchDraftRepaired: Boolean(state.researchDraftRepaired),
    grounding: { supportedCitations: (state.citationCheck?.citations || []).filter((entry) => entry.verdict === "supported").length, checked: Boolean(state.citationCheck) },
    // The claim layer was invisible in the trace, so "was the figure checked?"
    // could not be answered. Numeric audit, the model's contradiction verdict,
    // and whether that model check even ran.
    claims: {
      unsupported: Array.isArray(state.claimAudit?.unsupported) ? state.claimAudit.unsupported.length : 0,
      contradicted: Array.isArray(state.claimVerification?.claims)
        ? state.claimVerification.claims.filter((entry) => entry.verdict === "contradicted").length
        : 0,
      modelCheck: state.claimVerification
        ? "ran"
        : state.claimVerificationUnavailable
          ? "unavailable"
          : "not run",
    },
    stageMs: state.stageMs || {},
    droppedEvents: trace.dropped || 0,
  };
  return trace;
}

/**
 * History imported from the server carries client-invented message ids of the
 * form `${conversationId}:${index}` (see dsSync in the web app), while traces
 * are keyed by the turn's request id. Those strings never meet, which is why
 * the Components panel 404'd for every imported message. For ids in that
 * legacy shape, the trace is recovered from the conversation's own traces:
 * the n-th assistant message belongs to the n-th trace, cross-checked against
 * the message timestamp so a capped or failed turn cannot silently hand the
 * neighbour's trace to the wrong answer.
 */
export function parseImportedMessageId(id) {
  const text = String(id || "");
  const at = text.lastIndexOf(":");
  if (at <= 0) return null;
  const index = Number(text.slice(at + 1));
  if (!Number.isInteger(index) || index < 0) return null;
  return { conversationId: text.slice(0, at), index };
}

export function pickTraceForMessage(tracesAsc, messages, index) {
  const list = Array.isArray(messages) ? messages : [];
  const message = list[index];
  if (!message || message.role !== "assistant") return null;
  const rows = (Array.isArray(tracesAsc) ? tracesAsc : []).filter((trace) => trace && typeof trace === "object");
  if (!rows.length) return null;
  const ordinal = list.slice(0, index + 1).filter((entry) => entry?.role === "assistant").length - 1;
  const endedAt = (trace) => Number(trace?.outcome?.endedAt || trace?.at || trace?.startedAt) || 0;
  const at = Number(message.timestamp) || 0;
  const inWindow = (trace) => {
    if (!at) return true;
    const ended = endedAt(trace);
    return ended > 0 && ended >= at - 60_000 && ended <= at + 600_000;
  };
  const byOrdinal = rows[ordinal];
  if (byOrdinal && inWindow(byOrdinal)) return byOrdinal;
  if (!at) return byOrdinal || null;
  let best = null;
  let bestGap = Infinity;
  for (const trace of rows) {
    if (!inWindow(trace)) continue;
    const gap = Math.abs(endedAt(trace) - at);
    if (gap < bestGap) {
      best = trace;
      bestGap = gap;
    }
  }
  return best;
}

const ms = (value) => {
  const number = Number(value) || 0;
  return number >= 1000 ? `${(number / 1000).toFixed(1)}s` : `${Math.round(number)}ms`;
};

const label = (event) => {
  switch (event.kind) {
    case "tool":
      return event.ok === false ? `✗ ${event.name}` : `${event.name}`;
    case "search":
      return event.failed ? `search failed (${event.engine})` : `search · ${event.engine}`;
    case "read":
      return event.failed ? `read failed ${event.url}` : `read ${event.url}`;
    case "model":
      return `model · ${event.effort}${event.model ? ` · ${event.model}` : ""}${event.call ? ` · ${event.call}` : ""}`;
    case "verify":
      return "verify";
    case "refuse":
      return `refused ${event.name || ""}`.trim();
    case "note":
      return "note";
    default:
      return event.kind || "event";
  }
};

/**
 * A turn as a block of text. This is what makes the record useful to a person:
 * JSON answers the machine, this answers "was the search appropriate?".
 */
export function traceText(trace) {
  if (!trace) return "No trace for that turn.";
  const lines = [];
  const question = trace.question?.text || "";
  lines.push(
    `TURN ${trace.turn || "?"} · ${new Date(trace.at || trace.startedAt || Date.now()).toISOString()}`,
  );
  lines.push(`  ${trace.provider || "?"} · ${trace.model || "?"} · ${JSON.stringify(trace.mode || {})}`);
  lines.push(`  Q: ${question.replace(/\s+/g, " ").slice(0, 240)}`);
  if (trace.route) {
    lines.push(
      `ROUTE  intent=${trace.route.intent} topic=${trace.route.topic} proposed=${trace.route.proposed || "-"} → ${trace.route.decision} tool=${trace.route.tool}${trace.route.classifier ? ` · classifier=${trace.route.classifier}` : ""}`,
    );
    const rejected = trace.route.rejected || [];
    if (rejected.length > 0) {
      lines.push(`  rejected: ${rejected.map((item) => `${item.name} (${item.reason})`).join("; ")}`);
    }
    if ((trace.route.delegate || []).length > 0) {
      lines.push(`  delegated: ${trace.route.delegate.join(", ")}`);
    }
  }
  if (trace.plan) {
    const evidence = trace.plan.evidence || {};
    lines.push(
      `PLAN  presentation=${trace.plan.presentation || "-"} required=${trace.plan.required === true} evidence=${evidence.mode || "-"} need=${evidence.required === true}${trace.plan.brief ? ` brief=${trace.plan.brief.sections} sections` : ""}`,
    );
    if ((trace.plan.steps || []).length > 0) {
      lines.push(
        `  steps: ${trace.plan.steps.map((step) => `${step.tool}(${step.why})${step.args ? ` ${step.args}` : ""}`).join(" | ")}`,
      );
    }
    if (trace.plan.prose && (trace.plan.prose.targetWords || trace.plan.prose.maxWords)) {
      const target = trace.plan.prose.targetWords || trace.plan.prose.maxWords;
      lines.push(`  prose: ${trace.plan.prose.depth || "standard"} · about ${target} words`);
    }
  }
  if (trace.budget) {
    const b = trace.budget;
    lines.push(
      `BUDGET rounds=${b.rounds} calls=${b.calls} (${b.perRound}/round) searches=${b.searches} reads=${b.reads} images=${b.images} deadline=${ms(b.deadlineMs)}`,
    );
  }
  if (trace.tools) {
    lines.push(
      `TOOLS  offered=${trace.tools.offered} denied=[${(trace.tools.denied || []).join(", ")}]`,
    );
  }
  lines.push("EVENTS");
  for (const event of trace.events || []) {
    const parts = [`  ${String(event.t).padStart(6)}ms  ${label(event)}`];
    if (event.tool && event.kind === "tool") parts.push(`tool=${event.name}`);
    if (event.args && Object.keys(event.args || {}).length > 0) {
      parts.push(Object.entries(event.args).map(([key, value]) => `${key}=${clip(String(value), 120)}`).join(" "));
    }
    if (event.query) parts.push(`q="${clip(event.query, 140)}"`);
    if (event.engine) parts.push(`engine=${event.engine}`);
    if (event.hits != null) parts.push(`hits=${event.hits}`);
    if (event.chars != null) parts.push(`chars=${event.chars}`);
    if (event.mode) parts.push(`mode=${event.mode}`);
    if (event.truncated === true) parts.push("truncated");
    if (event.pages != null) parts.push(`pages=${event.pages}`);
    if (event.provider) parts.push(`via=${event.provider}`);
    if (event.tokens) parts.push(`tok=${event.tokens.in}/${event.tokens.out}`);
    if (event.ms != null) parts.push(`ms=${event.ms}`);
    if (event.ok === false || event.failed === true) {
      parts.push(`FAILED${event.error ? `: ${clip(event.error, 160)}` : ""}`);
    }
    if (event.text) parts.push(clip(event.text, 200));
    if (event.note) parts.push(clip(event.note, 200));
    lines.push(parts.join("  "));
  }
  if (trace.dropped) lines.push(`  (${trace.dropped} later events dropped)`);
  const outcome = trace.outcome;
  if (outcome) {
    lines.push(
      `END  ${outcome.status} · ${ms(outcome.ms)} · rounds=${outcome.rounds} calls=${outcome.calls + (outcome.preRunCalls || 0)} · in=${outcome.tokens?.in} out=${outcome.tokens?.out} · ${outcome.answerWords} words`,
    );
    if ((outcome.cards || []).length > 0) lines.push(`  cards: ${outcome.cards.join(", ")}`);
    if (outcome.verification) {
      lines.push(
        `  verify: ok=${outcome.verification.ok === true} missing=[${(outcome.verification.missing || []).join(", ")}] forbidden=[${(outcome.verification.forbidden || []).join(", ")}] unexpected=[${(outcome.verification.unexpected || []).join(", ")}]`,
      );
    }
    if (outcome.sources) lines.push(`  sources: ${outcome.sources}`);
    if (outcome.claims) {
      lines.push(
        `  claims: unsupported ${outcome.claims.unsupported} · contradicted ${outcome.claims.contradicted} · model check ${outcome.claims.modelCheck}`,
      );
    }
    if (outcome.stageMs) {
      lines.push(
        `  stages: route ${ms(outcome.stageMs.route)} · tools ${ms(outcome.stageMs.tools)} · model ${ms(outcome.stageMs.model)}`,
      );
    }
    if (outcome.error) lines.push(`  error: ${outcome.error}`);
  } else {
    lines.push("END  (turn did not finish; this is a partial record)");
  }
  return lines.join("\n");
}
