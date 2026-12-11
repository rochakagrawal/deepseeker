# DeepSeeker

A personal assistant that answers questions, researches the web, and produces
documents, running on a Cloudflare Worker with iOS, macOS and web clients.

This repository is published for an independent architecture review. The review
pack is [`REVIEW.md`](REVIEW.md); the diagnostics from real turns are in
[`logs/`](logs/).

## Hard constraints

- **Cloudflare free plan**: ~3 MiB gzip bundle, per request CPU limits, D1 and
  Durable Object daily write quotas.
- **No paid data providers, with one capped exception.** Search runs on free
  indexes (Exa / Tavily keys where present, DuckDuckGo as the keyless fallback).
  News searches may use the metered Webz.io index when `WEBZ_API_KEY` is set:
  it stops calling once the month's spend reaches `WEBZ_MONTHLY_CAP_USD`
  ($5), caches an identical query for a day, and falls back to the free
  engines on any error or empty balance. `WEBZ_ENABLED=0` removes the lane.
- **DeepSeek stays the default.** Tool rounds and the default writer use the
  provider's DeepSeek model. GPT-OSS 120B on Groq is an optional per-device
  writer; it is never offered as a research model.
- **No spend without approval.** Keep OpenCode Extra Usage off. The Worker
  only attempts a separately billed DeepSeek fallback when
  `ALLOW_PAID_PROVIDER_FALLBACK=true` is explicitly configured.

## What a turn does

```
POST /v1/chat/stream
  index.js: runTurnInRoom            one Durable Object alarm per step
    stepped.js: driveTurn → runStep
      prepare   attachments, memory, plan inputs
      route     classifier → policy → TurnPlan → budget
      gather    required evidence steps, then tool-only model rounds
      write     the selected writer streams the final contracted answer
      finish    sanitize, verify, store, record the trace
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
./check.sh          # syntax, full test suite, source guards
node bench/run.mjs quick frozen-research revision correction # small live chat suite
node bench/run.mjs explain place workflow # no visual, photo gallery, workflow
./trace.sh latest   # the newest turn's decision record, readable
```

Compare writers by running the same named cases with and without
`DEEPSEEKER_BENCH_WRITER` set to a configured writer ID. Each run makes real
provider calls. The synthesis case uses fixed evidence so both writers start
with the same facts.

## Diagnostics

`logs/traces.json` and `logs/traces.md` are exported from D1 by
`./scripts/export-logs.sh`. Each record contains the route, the plan, the
budget, every tool call, every search query and engine, every page read, each
model call with its model and reasoning effort, and the closing verification.

The log is capped at 300 turns a day on the free plan and is never pruned.

## Current known gaps

1. Verification checks structure (cards, numeric support) more than meaning; the
   semantic check runs only for reputation, verification and decision turns.
2. Research allocates pages across the classifier's sub-questions, but there is
   no open-ended claim planner for arbitrarily large projects.
3. The default writer is still DeepSeek Flash. GPT-OSS 120B is stronger for long
   free-tier answers, but its 8k TPM allowance requires multi-part continuations.
4. The free Groq tier can stop a continuation at its minute limit; the engine
   keeps the parts already written rather than failing the turn.

## The Mac panel

`desktop/` is the macOS wrapper: one Swift file compiled by `build.sh` into a
menu-bar app that opens the same web app in quick mode, with a floating panel.
It is part of this repository so the app and the engine share one history.

```sh
cd desktop && ./build.sh && open build/DeepSeeker.app
```

## Reviewing

This is the source-only public mirror of a private project. `HANDOFF.md`
is the entry point. Turn diagnostics and the private review notes are not
published: they contain real questions. Publishing happens in the private
repository, which rebuilds this copy from the same tree.
