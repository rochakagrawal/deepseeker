# DeepSeeker target architecture

This document is the blueprint. A change is in scope when it maps to a system
here; if it does not, either the document is missing a requirement or the change
is a patch. The status table is an honest assessment of this repository, not an
aspiration.

## 1. Principles

1. **The application owns the workflow; the model owns language.** Models
   interpret and write. The plan, permissions, evidence requirements and
   post-conditions are code.
2. **One plan per turn.** Understanding produces data; policy produces a
   `TurnPlan`; the engine executes it; the writer composes within it; the
   verifier checks it.
3. **One authority per decision.** Tool permission, evidence need and
   presentation are decided once, in the plan.
4. **Evidence before assertion.** A claim about the world is checked before the
   writer may state it as fact, and the writer is told how strong the evidence
   is.
5. **No silent loss.** Every field the writer depends on is required by the
   contract and covered by a test.
6. **Cheap by default.** Search, images and multi-step execution are paid for
   when the plan requires them, not on every turn.

## 2. Turn lifecycle

```
Ingest → Resolve context → Understand → Evidence policy → Plan → Validate
      → Execute (parallel where possible) → Compose → Verify → Render
      → Observe
```

- **Ingest**: text, files, images, audio.
- **Resolve context**: conversation, memory, attachments.
- **Understand**: intent, entities, subject kind.
- **Evidence policy**: does this need checking, what quality, how much?
- **Plan**: `TurnPlan` — steps, tools, evidence, presentation, prose budget.
- **Validate**: permissions, group switches, evidence prerequisites.
- **Execute**: pre-run required evidence; writer tool calls limited to the plan.
- **Compose**: model writes the answer inside the prose budget.
- **Verify**: deterministic checks (required cards, evidence sufficiency).
- **Render**: text, cards, sources, chrome (tools/data/time).
- **Observe**: route log, plan-vs-actual, latency.

## 3. Contracts

### TurnPlan

```json
{
  "version": 1,
  "intent": "answer | lookup | form | action | follow_up | clarify",
  "topic": "short label",
  "subject": { "kind": "physical | abstract | process | data | form | person" },
  "steps": [{ "tool": "image_search", "args": {}, "why": "presentation | evidence | routed", "required": true }],
  "tools": { "allow": [], "deny": [] },
  "evidence": {
    "mode": "stable | current | reputation | verification | decision",
    "required": true,
    "freshness": "current | recent | none",
    "sourceQuality": "independent | credible",
    "crossVerification": true,
    "citationRequired": true,
    "claimsToVerify": ["business_existence", "independent_track_record"],
    "minimumEvidence": "sufficient | any",
    "officialDomain": "example.com"
  },
  "presentation": {
    "kind": "text | photo | chart | diagram | infographic | flight | route | map | document | image",
    "required": true,
    "cards": ["place", "gallery"],
    "source": "engine | writer"
  },
  "prose": { "maxWords": 220, "structure": ["..." ] },
  "audit": {}
}
```

### Evidence modes

| Mode | Example | Behaviour |
|---|---|---|
| stable | What is HTTPS? | Answer directly; no citation |
| current | Nvidia's latest revenue | Research, cite, recency matters |
| reputation | Is this company reputable? | Research; independent corroboration; qualify |
| verification | Is this news genuine? | Independent corroboration; original source |
| decision | Should I invest in X? | Research, compare, state risks |

### Evidence sufficiency

Computed from what was actually retrieved, not from the number of URLs:

- `unavailable` — no sources; the writer must say it could not verify.
- `weak` — only the subject's own site, or one independent domain; qualify.
- `sufficient` — at least two independent domains for trust questions.
- `contradictory` — reserved for a future semantic pass.

The subject's own website proves existence, never reputation.

### Response

The current response is text plus fenced cards (`place`, `gallery`, `chart`,
`mermaid`, `infographic`, `architecture`, `flight`, `transit`, `map`, `spec`,
`flow`) and interface chrome (`Tools:`, `Data:`, timing). A single response
envelope (`answer`, `artifacts`, `citations`, `execution`, `metadata`) is a
planned change; the client currently derives this from the text.

## 4. Systems and current status

| # | System | Status | What exists | Missing |
|---|---|---|---|---|
| 1 | Intelligence | Partial | Intent classifier + deterministic heuristics; subject kinds; no decomposition | Question decomposition; ambiguity detection; multi-step reasoning plans |
| 2 | Orchestration | Partial | `TurnPlan`, single engine, evidence steps, verification, budget, capability registry | Execution graph/dependencies; controlled replanning; parallel steps |
| 3 | Research & evidence | Partial | Search chain, page reads, citations, evidence modes, sufficiency gate, numeric claim audit, numeric contradiction check | Semantic claim support; recency extraction; non-numeric contradiction |
| 4 | Tools | Partial | 20+ tools, one capability registry, group switches, budgets, permission enforcement | JSON-schema validation per registry row; parallel calls; per-tool retries |
| 5 | Memory & context | Partial | Durable memories, recall, short profile, history search | Retrieval index; project memory; correction/merge; retrieval scoring beyond keywords |
| 6 | Multimodal | Partial | Image search/edit/generation, OCR, PDF/DOCX/PPTX, TTS/STT | Video; robust vision on screenshots; table extraction with page citations |
| 7 | Presentation | Good | Cards, ECharts, Mermaid+ELK, architecture/infographic, PNG/PDF export | Unified artifact schema; more designed templates |
| 8 | Model management | Missing | Single provider chain with fallback on error | Task-based model selection; registry with capabilities/cost/latency; capability-safe fallback |
| 9 | Quality & safety | Partial | Evidence gate, tool permission, injection note to treat evidence as data | Claim verification, output schema validation, prompt-injection defence beyond instruction, PII controls |
| 10 | Performance | Partial | SSE streaming, status, stop, budgets | Parallel tools, first-token targets, caching, per-stage latency budgets |
| 11 | Product | Good | History, edit/regenerate, branching, copy/read aloud, settings, memory editor, export | Temporary chat, feedback loop |
| 12 | Observability | Partial | Route log, 371 tests, 15-case matrix, plan in done event | Evaluation datasets per capability; production metrics; cost dashboards |

## 5. Capability registry (target)

One row per capability replaces `TOOLKIT`, `ACTION_TOOLS`, `delegate` and `deny`:

```js
{
  id: "flight",
  group: "web",
  tools: ["flight"],
  preRun: [{ tool: "flight", args: "routed" }],
  evidence: { mode: "current", required: true },
  presentation: { kind: "flight", cards: ["flight"], required: true },
  validate: (args) => args.flight ? [] : ["a flight number"],
  cost: 2,
  timeoutMs: 15000
}
```

The plan is then a projection of registry rows plus the evidence policy; the
engine reads only the plan.

## 6. Roadmap

**Release 1 — foundation (done)**
- TurnPlan contract, evidence policy, evidence sufficiency, tool permission
  enforcement, deterministic verification. *Done.*
- Capability registry is the single source for toolkits and action tools. *Done.*

**Release 2 — evidence**
- Claim extraction from the draft answer; support check per claim.
- Source ranking: official, independent, recency; contradiction detection.
- Evidence-mode evaluation set (queries with known ground truth).

**Release 3 — memory & files**
- Retrieval index; project memory; chunked documents with page citations.

**Release 4 — multimodal**
- Screenshot understanding, table extraction, video frames.

**Release 5 — product**
- Unified response envelope; temporary chat; feedback capture.

**Release 6 — production**
- Model registry and task routing; parallel execution; metrics; injection tests.

## 7. Testing strategy

- **Unit**: contracts (`plan`, `evidence`), cards, tools.
- **Route matrix**: 15 end-to-end prompts, each asserting tools, cards and prose
  budget.
- **Evidence suite**: reputation, verification, decision, stable and current
  queries; assert mode and sufficiency, not prose.
- **UI**: desktop and 343px; iOS settings; export bytes.
- **Regression rule**: every production failure becomes a test at the layer that
  should have prevented it, not just at the surface where it appeared.

## 8. How to add a capability

1. Add the registry row (tools, pre-run, evidence, presentation, validation).
2. Add or reuse a card renderer; add export if it is visual.
3. Add the plan mapping if the request shape is new.
4. Add tests: plan contract, one matrix case, one renderer/export check.
5. Update this document's status table.
