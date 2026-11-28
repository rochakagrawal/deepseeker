# DeepSeeker

A personal assistant that answers questions, researches the web, and produces
documents, running on a Cloudflare Worker with iOS, macOS and web clients.

This repository is published for an independent architecture review. The review
pack is [`REVIEW.md`](REVIEW.md); the diagnostics from real turns are in
[`logs/`](logs/).

## Hard constraints

- **Cloudflare free plan**: ~3 MiB gzip bundle, per request CPU limits, D1 and
  Durable Object daily write quotas.
- **No paid data providers.** Search runs on free indexes (Exa / Tavily keys
  where present, DuckDuckGo as the keyless fallback).
- **One model family.** `deepseek-v4.1-flash` on both providers (OpenCode Go and
  the direct API). The stronger model is not wired: it was removed after the
  cost discussion.
- **No spend without approval.**

## What a turn does

```
POST /v1/chat/stream
  index.js: runTurnInRoom            one Durable Object alarm per step
    stepped.js: driveTurn → runStep
      prepare   attachments, memory, plan inputs
      route     classifier → policy → TurnPlan → budget
      gather    required evidence steps, then model tool rounds
      write     the writer streams inside the plan's budget
      finish    store, verify, record the trace
```

Decisions are produced once and recorded:

- `src/lib/intent.js` — the classifier prompt and the fallback heuristics.
- `src/lib/evidence.js` — does this answer need sources, and how many.
- `src/lib/policy.js` — which tool may run, and what is denied.
- `src/lib/plan.js` — the `TurnPlan`: steps, presentation, budget, prose.
- `src/lib/reasoning.js` — the budget table and per round effort.
- `src/lib/trace.js` — the per turn decision record.
- `src/lib/text.js` — rendering and the model's known leak patterns.

## Checks

```sh
./check.sh          # syntax, 457 tests, source guards
./bench/run.mjs     # twelve question benchmark against the live Worker
./trace.sh latest   # the newest turn's decision record, readable
```

## Diagnostics

`logs/traces.json` and `logs/traces.md` are exported from D1 by
`./scripts/export-logs.sh`. Each record contains the route, the plan, the
budget, every tool call, every search query and engine, every page read, each
model call with its model and reasoning effort, and the closing verification.

The log is capped at 300 turns a day on the free plan and is never pruned.

## Current known gaps

1. Verification checks structure (cards, numeric support) more than meaning; the
   semantic check runs only for reputation, verification and decision turns.
2. Research is one packet of 1–5 pages; comparisons are split per side but there
   is no general sub-question planner.
3. The writer is a Flash model. That is the largest remaining quality gap.
4. Prompt over-specification still exists in the brief instructions, though it
   has been trimmed.

## The Mac panel

`desktop/` is the macOS wrapper: one Swift file compiled by `build.sh` into a
menu-bar app that opens the same web app in quick mode, with a floating panel.
It is part of this repository so the app and the engine share one history.

```sh
cd desktop && ./build.sh && open build/DeepSeeker.app
```

## Reviewing

`REVIEW.md` contains the ten modules that carry the architecture, outlines of
the three large ones, and a written self-assessment. Point a reviewer at that
file plus `logs/`, and ask:

1. Where does this lose quality compared with a frontier assistant, structurally?
2. Which decisions belong in code and which are wrongly delegated to the model?
3. What is a defect rather than a gap?

## Publishing

```sh
./scripts/publish.sh "what changed"
```

Exports the newest turns into `logs/`, commits, and pushes to
`origin/main` (private repository). It then rebuilds the public source-only
repository, `github.com/rochakagrawal/deepseeker`, from the same tree and
pushes that too, so the two never drift.

The public copy omits `logs/` and the review bundle: both contain real
questions. Everything else — source, tests, desktop app, documentation — is
the same.
