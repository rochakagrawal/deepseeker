# Handoff: DeepSeeker, a personal ChatGPT replacement on a free Cloudflare plan

Written 28 November 2026. This document is self contained: a reviewer with no
prior context should be able to read it, then the attached review bundle, and
give a grounded opinion.

---

## 1. Who and what

I am Rochak Agrawal, a senior technology leader in a global bank in Singapore.
I am building **DeepSeeker**, a personal assistant I use daily on macOS, iPhone
and the web. It is not a product and has no users other than me.

It runs on a **Cloudflare Worker** (free plan) with D1, R2 and one Durable
Object, and a React client served at `/app`.

- App: https://deepseeker-sync.rochak10.workers.dev/app/
- Source: https://github.com/rochakagrawal/deepseeker (public, source only)

The repository contains the source, the tests and the architecture notes. Turn
diagnostics are deliberately not published: they contain real questions.

## 2. Hard constraints (please review inside these)

- **Free Cloudflare plan**: about 3 MiB gzip bundle, per request CPU limits, D1
  and Durable Object daily write quotas. No Workers Paid, no Browser Rendering.
- **No paid data providers.** Free search indexes only; DuckDuckGo as the keyless
  fallback.
- **One model family**: DeepSeek Flash class (`deepseek-v4.1-flash` via an
  OpenAI compatible gateway). A stronger model exists but is deliberately not
  wired, because I do not want unmeasured cost.
- **No spend without approval.**

## 3. How a turn works

```
POST /v1/chat/stream
  Durable Object, one alarm per step
    prepare  attachments, memory, plan inputs
    route    classifier -> policy -> TurnPlan -> budget
    gather   the steps the route asked for, then model tool rounds
    write    the writer streams inside the plan's budget
    finish   store, verify, record the trace
```

The plan carries the evidence requirement; it does not pre-run a search the
route did not ask for. The writer has the thread, the tools and the
requirement, and decides where to look. If a checkable answer arrives with no
source at all, one bounded correction runs (search, revise) before the answer
is stored; if that is impossible, the footer says the answer was not checked.

Each assistant message records which source answered it, what was looked up,
and a short digest of what the tools actually returned. The next turn's context
carries the source and lookups for every turn, and the digest for the most
recent one, so a follow-up can quote the mailbox instead of searching again.
The classifier reads the whole recent thread (up to 6,000 characters) rather
than a 300-character slice per message; its remaining job is the shape of the
answer and an optional tool proposal, not permission and not evidence.

A researched answer is checked against its own evidence by a small verifier.
Contradicted claims get one correction against the same evidence; if that
cannot run, the answer carries a caveat instead of being presented as settled.

Every turn writes one diagnostic row: route, plan, budget, every tool call, every
search query and engine, every page read, each model call with model and
reasoning effort, and the verification result.

## 4. The problem

The app is fast now (5 to 20 seconds for most questions) and research works, but
**the quality is still not close to ChatGPT**, which I use side by side on the
same questions. My own rating is 5 out of 10 against 9 out of 10.

Concrete symptoms, all observed:

1. **Shape is sometimes wrong.** A long pasted questionnaire produced a seven
   section decision brief with a two minute wait, instead of five answers. Two
   causes were found and fixed (a brief computed twice, and briefs triggered by
   message length rather than an explicit request), but the underlying question
   remains: how much of the shape should be inferred rather than asked.
2. **Unrequested personal detail.** A professional brief named my wife and my
   six year old son, because profile memory is injected into every turn and the
   brief prompt told the writer to use "the reader's own facts". Fixed with a
   privacy rule, but it shows how close memory sits to the output.
3. **Inconsistent search.** The same question searched on one attempt and not on
   another. Cause: the classifier is a free tier model and intermittently
   unavailable; the fallback then defaults to checking. Mitigated with a cached
   verdict per question, not eliminated.
4. **Depth is shallower than ChatGPT** on comparisons and decisions. Research
   now takes up to four queries — the classifier's decomposition of a multi-part
   question, both sides of a named comparison, and rephrased angles — and reads
   3 to 5 pages. It is still one research call and one writing pass, not a loop
   that notices a gap and goes back for it. ChatGPT reads more, in more rounds.
5. **Reasoning is visible and expensive.** Deep Think shows the model's thinking
   in the client, and at Max it produced 36 to 51 second turns.
6. **Citations are a footer list**, not inline claims. A reader cannot see which
   sentence came from which source.

## 5. What has already been tried

- A router (classifier model) choosing a tool, then an engine running it, then a
  writer. It exists and works, but routing was regex first and model second; that
  order has been inverted.
- Evidence policy: deterministic rules plus the classifier's verdict, with a
  default of checking rather than assuming.
- Tool loop with budgets (rounds, calls, searches, reads, deadline).
- Per turn trace with 300 turns a day retained.
- Twelve question benchmark (`bench/`) measuring latency, words, sources, cards
  and a mechanical score. It does not measure correctness.
- A stronger model (DeepSeek Pro) was evaluated and removed for cost reasons.

## 6. What I want from you

Please read `REVIEW-BUNDLE.md` (architecture, the ten core modules, and the turn
traces) and answer:

1. **Where does this structurally lose quality** compared with a frontier
   assistant, in order of impact? I am looking for causes, not a list of features.
2. **Which decisions belong in code and which in the model?** I have too much in
   regexes and too much shape forced by prompts, but I also cannot afford
   nondeterminism in permissions, budgets or arithmetic.
3. **What is a defect rather than a gap?** Something the code claims to do and
   does not, or a case where the design contradicts itself.
4. **What would you change first** given the constraints above, and what would
   you explicitly not build?

Please be specific about files and functions where you can. I would rather have
three uncomfortable, precise findings than a redesign.

## 7. What not to suggest

- Paid infrastructure (Workers Paid, Browser Rendering, hosted vector databases).
- A multi agent architecture. I have one orchestrator by choice; more agents have
  made this slower and less consistent every time I tried.
- Replacing the model. I know a frontier model would answer better; the question
  is what the architecture can do without one.

---

Contact: Rochak Agrawal, Singapore. Repository and logs are private; upload the
bundle and the trace export.
