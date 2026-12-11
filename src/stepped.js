/**
 * The engine's turn as a state machine.
 *
 * A normal turn is one Durable Object invocation, so it is bounded by that
 * invocation's budget: 150 s and ~40 subrequests on the free plan. That is
 * enough for a lookup and not enough for research that needs 60 tool calls.
 *
 * This module expresses the *same* turn as a sequence of steps whose inputs and
 * outputs are plain JSON:
 *
 *   prepare → route → gather (one step per round, or per tool call) → write → finish
 *
 * Each step is a fresh invocation's worth of work when it is driven by an
 * alarm, and they all run in one invocation when it is not. The engine's own
 * helpers are injected (`deps`) so this file stays free of Worker APIs and can
 * be driven to completion in tests with fakes.
 *
 * Parity is the contract: the steps are a direct transcription of the
 * single-invocation path, and `tests/stepped.test.js` holds the two to the same
 * text, the same stored row and the same footers.
 */

import { newTrace, pushEvent, traceOutcome, traceRoute } from "./lib/trace.js";
import { sourceOfTools } from "./lib/context.js";
import { cardKindForFence } from "./lib/plan.js";
import { finalizePhotoAnnotation, requestsPhotoAnnotation, PHOTO_ANNOTATION_GUIDANCE, PHOTO_GUIDANCE } from "./lib/vision.js";
import { missingResearchItems, researchDraftPrompt, researchReviewPrompt, validateResearchReview } from "./lib/researchCoverage.js";

export const STEP_VERSION = 4;

/** How much work one `gather` step is allowed to do. */
export const STEP_UNIT = { round: "round", call: "call" };

/**
 * The hook a tool call reports its decisions to.
 *
 * A closure rather than a field on `state`: state is serialised between alarms,
 * and a function cannot survive that. The trace itself is plain JSON, so it
 * does.
 */
const traceHook = (state) => (event) => pushEvent(state.trace, event);

/**
 * Every model invocation, recorded where it happens.
 *
 * Wrapping the injected functions rather than each call site is the difference
 * between "we log the writer" and "we log every invitation the model receives":
 * the gather round, the brief opening, each brief section, the writer, a gap
 * round, a verification pass. When the writer is escalated to a stronger model,
 * that call carries its own provider, model and effort without any new plumbing.
 */
const modelMeta = (state, options) => ({
  provider: String(options?.provider || state.turn?.provider || ""),
  model: String(options?.model || state.turn?.modelForTurn || ""),
  mode: String(state.turn?.reasoningMode || "auto"),
  effort: (options?.provider || state.turn?.provider) === "groq" ? "provider default" : String(options?.reasoningEffort || "none"),
});

function turnDeadlineSignal(state, io, clientSignal) {
  const remaining = Number(state.deadlineAt || 0) - Date.now();
  if (remaining <= 0) throw new DOMException("The turn deadline was reached.", "AbortError");
  const timeout = AbortSignal.timeout(Math.max(1, remaining));
  return clientSignal ? AbortSignal.any([clientSignal, timeout]) : timeout;
}

function optionalTurnDeadlineSignal(state, io) {
  try {
    return turnDeadlineSignal(state, io, io.signal);
  } catch {
    return null;
  }
}

function withModelTrace(deps, state, io) {
  const imageCache = new Map();
  const report = (fn, call) => async (options) => {
    if (typeof fn !== "function") throw new Error(`No ${call} function`);
    const started = Date.now();
    try {
      const toolRound = Array.isArray(options.tools) && options.tools.length > 0;
      // Tool rounds get one attempt. Writer calls reserve three subrequests
      // for recovery, including a Groq retry after its rate-limit window.
      const review = options.purpose === "research-evidence" || options.purpose === "research-draft";
      state.subrequests += toolRound || review ? 1 : 3;
      const signal = turnDeadlineSignal(state, io, options.signal);
      const messages = typeof deps.hydrateImageMessages === "function"
        ? await deps.hydrateImageMessages(io.env, options.messages, imageCache)
        : options.messages;
      const result = await fn({
        ...options,
        messages,
        signal,
        maxAttempts: options.provider === "groq" && !toolRound && !review ? 2 : 1,
        retryReasoningEcho: !toolRound && !review,
        ...(toolRound || review ? { fallback: null } : {}),
      });
      const meta = modelMeta(state, options);
      pushEvent(state.trace, {
        kind: "model",
        call,
        ...(options.purpose ? { purpose: options.purpose } : {}),
        ...meta,
        ms: Date.now() - started,
        ...(result?.usage
          ? {
              tokens: {
                in: result.usage.input_tokens ?? result.usage.prompt_tokens ?? 0,
                out: result.usage.output_tokens ?? result.usage.completion_tokens ?? 0,
              },
            }
          : {}),
      });
      // The level of the call that most recently produced text is the level
      // the answer was written at. Gather prose is discarded, so in a completed
      // turn this is the writer (or its final correction/continuation).
      state.writerEffort = meta.effort;
      state.trace.efforts = [...new Set([...(state.trace.efforts || []), meta.effort])];
      return result;
    } catch (error) {
      pushEvent(state.trace, {
        kind: "model",
        call,
        ...modelMeta(state, options),
        ms: Date.now() - started,
        failed: true,
        error: String(error instanceof Error ? error.message : error).slice(0, 160),
      });
      throw error;
    }
  };
  return {
    ...deps,
    callProvider: report(deps.callProvider, "call"),
    streamProvider: report(deps.streamProvider, "stream"),
  };
}

const MAX_STEPS_PER_TURN = 400;

/**
 * The soft deadline for a stepped turn.
 *
 * The 150 s in `limits.js` exists because one invocation cannot outlive its
 * budget. A stepped turn has no such limit — each alarm is a fresh invocation —
 * so the only ceiling is how long a person will wait for an answer. This is
 * that ceiling, and it is enforced by the same guard the single-invocation
 * path uses, so a runaway turn still stops.
 */
export const STEPPED_DEADLINE_MS = 30 * 60 * 1000;

export function initialState({ body, owner, requestId, stepUnit = STEP_UNIT.round, now = Date.now() }) {
  return {
    v: STEP_VERSION,
    phase: "prepare",
    stepUnit,
    requestId,
    owner,
    body,
    // The turn's decision record: routing, budget, every tool call, every
    // search query, every page read. Written once at the end, never per step.
    trace: newTrace(now),
    startedAt: now,
    deadlineAt: 0,
    steps: 0,
    // Timing, reported in the footer exactly as the one-invocation path does.
    stageMs: { route: 0, tools: 0, model: 0 },
    firstDeltaMs: 0,
    // Gather state.
    roundsUsed: 0,
    toolCallsUsed: 0,
    round: 0,
    counts: { web_search: 0, image_search: 0, show_map: 0, read_url: 0, wolfram: 0 },
    executed: 0,
    subrequests: 0,
    extensions: 0,
    preSearched: false,
    seen: [],
    allowed: [],
    photographsOffered: false,
    visualVerdict: "",
    visualNote: "",
    pendingCalls: [],
    pendingRoutedTool: null,
    gatherStage: "model",
    gatherStartedAt: 0,
    routed: null,
    planPending: false,
    plan: null,
    photoStarted: false,
    verificationStarted: false,
    verification: null,
    toolsUsed: [],
    // What each tool actually returned, condensed. Tool names alone let the
    // next turn know a mailbox was read; the digest lets it quote what the
    // mailbox said.
    digests: [],
    sources: [],
    // Full-page extracts are tracked separately from search snippets. Citations
    // and evidence sufficiency must describe pages actually read first.
    evidencePages: [],
    seenPageUrls: [],
    pagesRead: 0,
    answerState: null,
    mapBlocks: [],
    flightBlocks: [],
    photoBlocks: [],
    imageCandidates: [],
    specBlocks: [],
    transitBlocks: [],
    // Cards that lead the answer, sent before the prose starts writing.
    cardPrefix: "",
    evidenceText: "",
    streamedText: "",
    answer: null,
    // Write/finish state.
    answerText: "",
    closingNotes: "",
    titleForTurn: "",
    limitNote: "",
    // Tokens across every model round of this turn, from the provider's own
    // usage report. One number per turn is what the usage limit is read from.
    promptTokens: 0,
    responseTokens: 0,
  };
}

/** The serialisable half of a prepared turn: no key, no Response, no class. */
export function packTurn(turn) {
  return {
    provider: turn.provider,
    groups: turn.groups,
    tools: turn.tools,
    useTools: turn.useTools,
    webProvider: turn.webProvider,
    toolChoice: turn.toolChoice,
    generatedImageUrl: turn.generatedImageUrl,
    conversation: turn.conversation,
    reasoningEffort: turn.reasoningEffort,
    // The chip's own value (auto/low/high/max). Without it the trace could
    // report the resolved effort but not the setting that produced it.
    reasoningMode: turn.reasoningMode,
    effortForTurn: turn.effortForTurn,
    // Shape guidance is stored separately from durable context so the gather
    // prompt does not carry a second copy of memory/security/date text.
    systemText: turn.shapeText || "",
    contextText: turn.contextText || "",
    context: turn.context,
    modelForTurn: turn.modelForTurn,
    writerModel: turn.writerModel || turn.modelForTurn,
    // The writer can live on a different provider (Groq) from the turn.
    writerProvider: turn.writerProvider || turn.provider,
    researchModel: turn.researchModel || turn.modelForTurn,
    question: turn.question,
    // Short /media references only; provider calls rehydrate bytes transiently.
    questionContent: Array.isArray(turn.questionContentRefs)
      ? turn.questionContentRefs
      : typeof turn.questionContent === "string"
        ? turn.questionContent
        : String(turn.question?.content || ""),
    // Counts only: attachment bytes/resolved URLs do not belong in DO state.
    imageCount: Number(turn.imageCount ?? turn.resolved?.parts?.length ?? 0),
    previousAnswerState: turn.conversation?.messages?.findLast?.((message) => message?.role === "assistant")?.answerState || null,
    visionUsed: turn.visionUsed,
    photoInput: turn.photoInput || "",
    photoReferences: turn.photoReferences || turn.question?.images || [],
    memory: turn.memory,
    reference: turn.reference,
    fastRequested: turn.fastRequested,
    deepResearch: turn.deepResearch,
    forceSearch: turn.forceSearch,
    region: turn.region || "",
    // Computed in one place, as the engine does: direct mode + globe + not Fast.
    nativeSearch: turn.provider === "deepseek" && turn.forceSearch === true && turn.fastRequested !== true &&
      !(turn.imageCount && requestsPhotoAnnotation(turn.question?.content)),
    unreadableAttachment: turn.unreadableAttachment,
    plan: turn.plan,
    // Only what a later step reads. The full body can carry attachments as
    // base64, and the state has to fit in Durable Object storage.
    body: {
      message: turn.body?.message,
      title: turn.body?.title,
      platform: turn.body?.platform,
    },
  };
}

const unique = (values) => [...new Set(values)];

/** The few arguments worth remembering: what was searched, which message read. */
const LOOKUP_ARG_KEYS = ["query", "queries", "pages", "deep", "focus", "objective", "message_id", "thread_id", "url", "flight", "base", "quote", "from", "to", "date", "count", "max_results"];

function compactArgs(args) {
  const out = {};
  for (const key of LOOKUP_ARG_KEYS) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) out[key] = value.slice(0, 160);
    else if (Array.isArray(value)) out[key] = value.filter((entry) => typeof entry === "string").slice(0, 4).map((entry) => entry.slice(0, 120));
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

/**
 * Where this turn looked, so the next turn can continue instead of guessing.
 *
 * A follow-up used to be classified from a 300-character slice of the previous
 * answer with no record of which tools produced it. "Which invitation do you
 * mean?" therefore looked like a fresh web question. This summary travels with
 * the assistant message and is put back into the next turn's context: Gmail
 * stays Gmail, and the writer can reopen the exact search it used.
 */
function evidenceSummary(state) {
  const used = (state.toolsUsed || []).filter((tool) => tool.ok !== false);
  const source = sourceOfTools(state.toolsUsed);
  if (!source) return null;
  const lookups = used
    .filter((tool) => /^gmail_|^calendar_|^(research|web_search|read_url|market|transit_route|flight)$/.test(tool.name))
    .slice(-6)
    .map((tool) => ({ name: tool.name, args: compactArgs(tool.args) }));
  return {
    source,
    ...(lookups.length > 0 ? { lookups } : {}),
    ...(state.digests?.length > 0 ? { digests: state.digests.slice(-DIGEST_COUNT) } : {}),
  };
}

function evidenceSources(state) {
  return (state.evidencePages || []).length > 0
    ? state.evidencePages.map((page) => page.url)
    : state.sources || [];
}

function answerStateFor(plan) {
  if (!plan?.prose) return null;
  return {
    depth: plan.prose.depth || "standard",
    longForm: plan.longForm || "",
    structure: Array.isArray(plan.prose.structure) ? plan.prose.structure.slice(0, 8) : [],
    targetWords: Number(plan.prose.targetWords || plan.prose.maxWords || 0),
  };
}

const DIGEST_COUNT = 6;
// Enough of a page or an email to quote from, not just to name it.
const DIGEST_CHARS = 2400;

/** Keep a short, cleaned copy of what a tool returned, for the next turn. */
function noteDigest(state, name, args, content) {
  const text = digestFor(name, content);
  if (!text) return;
  state.digests.push({ name, args: compactArgs(args), digest: text });
  if (state.digests.length > DIGEST_COUNT) state.digests.shift();
}

/**
 * Link inline citation markers to the sources collected for this turn.
 *
 * The writer is given the numbered list and asked for [[n]]. A link is what the
 * reader can open; a bare number is not. Markers outside the list are left
 * alone, so a legal citation like [2024] cannot be rewritten by accident.
 */
/**
 * The citation rule and the numbered list, rebuilt whenever sources change.
 *
 * It has to travel with the round that writes the answer. The first tool round
 * often writes it directly, and that round's prompt was built before this.
 */
function citationNoteFor(state) {
  const sources = state.sources || [];
  if (sources.length === 0) return "";
  return [
    "",
    "",
    "FINAL FORMAT RULE, which overrides any habit of pasting URLs: every sentence that states a figure, a date, a quotation or a fact taken from a page must end with a marker like [2].",
    'Example: "GST rose to 9% on 1 January 2024 [2]."',
    "Cite the page that directly establishes the claim. Narrow the claim or state uncertainty when the supplied passage only supports part of it. Avoid citing search-result navigation or an unread page as evidence.",
    "The number is the source's position in this list:",
    ...sources.slice(0, 12).map((url, index) => `${index + 1}. ${markdownUrl(url)}`),
    "Write the marker as the number in square brackets. Never put a raw URL in the body, and do not add a Sources section: the app adds the numbered list.",
  ].join("\n");
}

/** The text around a URL: a search result's snippet, when no page was read. */
function snippetAround(evidenceText, url) {
  const index = String(evidenceText || "").indexOf(url);
  if (index < 0) return "";
  return String(evidenceText).slice(Math.max(0, index - 160), index + 900);
}

/**
 * The sentences that carry a citation, paired with the page each names.
 *
 * The research text marks every page with a "--- URL ---" heading, so the page
 * a marker refers to can be recovered exactly, not guessed from the topic.
 */
export function collectCitationEntries(text, evidenceText, sources) {
  const pages = new Map();
  for (const page of researchPages(evidenceText)) {
    if (!pages.has(page.url)) pages.set(page.url, `--- ${page.url} ---\n${page.text}`);
  }
  const entries = [];
  const markers = /\[\[(\d{1,2})\]\](?:\([^\s)]+\))?|\[(\d{1,2})\](?:\([^\s)]+\))?|【(\d{1,2})】/g;
  for (const match of text.matchAll(markers)) {
    if (entries.length >= 6) break;
    const number = Number(match[1] || match[2] || match[3]);
    const url = sources[number - 1];
    if (!url) continue;
    const page = pages.get(url) || snippetAround(evidenceText, url);
    if (!page) continue;
    const start = Math.max(text.lastIndexOf("\n", match.index), text.lastIndexOf(". ", match.index - 1)) + 1;
    const sentence = text.slice(start, match.index).trim();
    entries.push({ number, sentence, url, text: page, offset: match.index });
  }
  return entries;
}

const REVISION_META_LEAK =
  /\b(?:supplied|provided|given)\s+(?:revision|evidence|excerpt|checklist|material)\b|\brevision\s+(?:excerpt|evidence|checklist)\b/i;

/**
 * Whether a repair rewrite may replace the draft it was asked to revise.
 *
 * Measured live (Muse Ember, researched turn): the checker flagged one
 * review item, the revision answered "I cannot verify … from the supplied
 * revision excerpt", dropped every citation marker and replaced a sourced
 * draft with a hedged one. A repair that talks about its own inputs, loses
 * all of the draft's citations, or shrinks to under half its length has not
 * repaired anything — the grounded draft (and its caveat) stays.
 */
export function revisionIsUsable(original, revised) {
  const next = String(revised || "").trim();
  if (!next) return false;
  if (REVISION_META_LEAK.test(next)) return false;
  const prev = String(original || "");
  const markers = (text) => (String(text || "").match(/\[{1,2}\d{1,2}\]{1,2}/g) || []).length;
  if (markers(prev) > 0 && markers(next) === 0) return false;
  const words = (text) => String(text || "").trim().split(/\s+/).filter(Boolean).length;
  const before = words(prev);
  if (before >= 40 && words(next) < before / 2) return false;
  return true;
}

/**
 * A card is structured data, not prose: a marker inside it is printed raw.
 * Citation beacons belong in sentences, so they are removed from card JSON,
 * including cards the renderer infers from plain/unlabelled fences.
 */
export function stripCitationsFromCards(text) {
  return String(text || "").replace(
    /```([A-Za-z][\w-]*)?[^\S\r\n]*(?:\r?\n)?([\s\S]*?)```/g,
    (block, language, body) => {
      if (!cardKindForFence(language || "", body)) return block;
      return block.replace(/\[{1,2}\d{1,2}\]{1,2}(?:\([^)]*\))?/g, "");
    },
  );
}

/** A URL that survives markdown: parentheses would end the destination. */
export function markdownUrl(url) {
  return String(url || "")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/ /g, "%20");
}

export function linkCitations(text, sources) {
  return String(text || "").replace(
    /\[\[(\d{1,2})\]\]|\[(\d{1,2})\](?!\()/g,
    (match, double, single) => {
      const number = double || single;
      const url = (sources || [])[Number(number) - 1];
      // Brackets inside the label so the renderer can tell a citation from an
      // ordinary link, and draw it small and raised.
      return url ? `[[${number}]](${markdownUrl(url)})` : match;
    },
  );
}

/**
 * A contradicted claim, quoted back to the reader.
 *
 * The caveat used to slice the claim at 80 characters, mid-word, so a reader
 * saw "…post retirement age withdrawal t." Cut on a space and mark the cut:
 * a fragment that looks like a fragment is honest, a fragment that looks like
 * a sentence is not.
 */
export function claimLabel(claim, limit = 100) {
  const flat = String(claim || "").replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  const head = (space > limit * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "");
  return `${head}…`;
}

/**
 * The numbered source list is chrome the answer must keep, even when the
 * body is rewritten. It is written here as `1. [url](url)` and by the writer as
 * `- url`; matching only the bullet form meant a correction silently dropped
 * the list it was told to preserve.
 */
export function splitSourcesBlock(text) {
  const value = String(text || "");
  const match = /\n\nSources:\n((?:(?:- |\d+\. ).*\n?)+)$/.exec(value);
  if (!match) return { body: value, sources: "" };
  return { body: value.slice(0, match.index), sources: match[0] };
}

const EVIDENCE_CHARS = 80_000;

/** Keep a bounded citation corpus. New research is packed pages-first when the
 * remaining space is small, so old snippets cannot crowd out fresh full pages. */
export function appendEvidence(state, text) {
  const value = String(text || "").trim();
  if (!value) return;
  const coverageLine = /^Research:[^\n]*\nResearch coverage: ([^\n]+)\n/.exec(value)?.[1];
  if (coverageLine) {
    try {
      for (const { topic, read } of JSON.parse(coverageLine).slice(0, 4)) {
        if (typeof topic === "string") {
          state.researchCoverage ||= {};
          const key = topic.slice(0, 240);
          if (key === "__proto__") continue;
          state.researchCoverage[key] = read === true || state.researchCoverage[key] === true;
        }
      }
    } catch {
      // Older packets and non-research tools have no coverage metadata.
    }
  }
  let corpus = String(state.evidenceText || "");
  let room = EVIDENCE_CHARS - corpus.length;
  if (value.length > room) {
    // Evict the oldest corpus in tandem with its citations. New research is
    // packed pages-first, so retained source numbers always have text to check.
    const oldRoom = Math.max(0, EVIDENCE_CHARS - Math.min(value.length, EVIDENCE_CHARS) - 1);
    corpus = oldRoom > 0 ? corpus.slice(-oldRoom) : "";
    room = EVIDENCE_CHARS - corpus.length;
  }
  if (room <= 0) return;
  const directPage = /^(https?:\/\/[^\s]+)\n\n([\s\S]*)$/.exec(value);
  const normalized = directPage ? `--- ${directPage[1]} ---\n${directPage[2]}` : value;
  const packed = normalized.length > room ? evidenceForContext(normalized, room) : normalized;
  state.evidenceText = `${corpus}${corpus ? "\n\n" : ""}${packed.slice(0, room)}`.slice(0, EVIDENCE_CHARS);
  if (state.evidenceText !== corpus) {
    const retainedUrls = new Set([
      ...researchPages(state.evidenceText).map((page) => page.url),
      ...(state.evidenceText.match(/https?:\/\/[^\s)"']+/g) || []).map((url) => url.replace(/[.,;]+$/, "")),
    ]);
    state.sources = (state.sources || []).filter((url) => retainedUrls.has(url));
    state.evidencePages = (state.evidencePages || []).filter((page) => retainedUrls.has(page.url));
  }
}

/** Full-page sections in a research packet, distinct from search snippets. */
export function researchPages(text) {
  const raw = String(text || "");
  const pages = [];
  for (const chunk of raw.split(/\n\n(?=--- )/)) {
    const match = /^--- (https?:\/\/\S+?)(?: \([^\n]*\))? ---\n([\s\S]*)$/.exec(chunk.trimStart());
    if (!match) continue;
    pages.push({ url: match[1].replace(/[),.;]+$/, ""), text: match[2].trim() });
  }
  // read_url returns "<url>\n\n<page text>" rather than a research packet.
  if (pages.length === 0) {
    const direct = /^(https?:\/\/\S+)\n\n([\s\S]+)$/.exec(raw.trimStart());
    if (direct) pages.push({ url: direct[1].replace(/[),.;]+$/, ""), text: direct[2].trim() });
  }
  return pages;
}

function addSources(state, text, limit = 12) {
  state.evidencePages ||= [];
  state.seenPageUrls ||= [];
  const pages = researchPages(text);
  for (const page of pages) {
    if (!state.seenPageUrls.includes(page.url)) {
      // Keep provenance/counts in serialised turn state, not a second copy of
      // every page body; evidenceText already carries the citation corpus.
      state.evidencePages.push({ url: page.url, chars: page.text.length });
      state.seenPageUrls.push(page.url);
      state.pagesRead = (state.pagesRead || 0) + 1;
    }
  }
  // Snippets are useful fallbacks, but never outrank pages the engine opened —
  // including pages read after an earlier snippet-only search in the same turn.
  const candidates = [
    ...pages.map((page) => page.url),
    ...(state.sources || []),
    ...(String(text || "").match(/https?:\/\/[^\s)"']+/g) || []).map((url) => url.replace(/[.,;]+$/, "")),
  ];
  state.sources = [...new Set(candidates)]
    .filter((url) => !/\.(jpe?g|png|gif|svg|webp|ico|mp3|mp4|wav|ogg|webm|zip|exe|dmg)(\?|$)/i.test(url))
    .slice(0, limit);
  if (state.evidencePages.length > 12) state.evidencePages = state.evidencePages.slice(-12);
}

/** Put page extracts before snippets when a tool packet must fit a context cap. */
export function evidenceForContext(text, limit = 12_000) {
  const raw = String(text || "").trim();
  const pages = researchPages(raw);
  if (pages.length === 0) return raw.slice(0, limit);
  const pageText = pages.map((page) => `--- ${page.url} ---\n${page.text}`).join("\n\n");
  const snippets = pages.length === 1 && !raw.trimStart().startsWith("---")
    ? ""
    : raw
        .split(/\n\n(?=--- )/)
        .filter((chunk) => !/^--- https?:\/\//.test(chunk.trimStart()))
        .join("\n\n")
        .trim();
  const packed = `${pageText}${snippets ? `\n\nSearch snippets:\n${snippets}` : ""}`;
  if (packed.length <= limit) return packed;
  // Preserve the beginning of every page before spending the remainder on
  // snippets. A single huge page may still be cut, but later pages are not lost
  // behind the search-result block.
  const perPage = Math.max(80, Math.floor((limit - 300) / pages.length));
  const keptPages = pages.map((page) => `--- ${page.url} ---\n${page.text.slice(0, perPage)}`).join("\n\n");
  const room = Math.max(0, limit - keptPages.length - 40);
  return `${keptPages}${room && snippets ? `\n\nSearch snippets:\n${snippets.slice(0, room)}` : ""}`.slice(0, limit);
}

/** A follow-up digest must retain the pages, not only the search-result prefix. */
function digestFor(name, content) {
  const raw = String(content || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return (name === "research" || name === "web_search" ? evidenceForContext(content, DIGEST_CHARS) : raw)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DIGEST_CHARS);
}

/** Harnesses inject their own deps; a missing cleaner must not break the turn. */
const cleanEvidence = (deps, value) =>
  typeof deps.stripEngineMarkers === "function" ? deps.stripEngineMarkers(value) : value;

function addMapBlock(state, text) {
  const marker = /MAPBLOCK:([^\n]+)/.exec(String(text || ""));
  if (marker) state.mapBlocks.push(marker[1].trim());
  // A flight card travels as one line of JSON; the client draws it. Route
  // options travel the same way, from the tool's own numbers.
  const flight = /FLIGHTBLOCK:(\{[^\n]+\})/.exec(String(text || ""));
  if (flight) state.flightBlocks.push(flight[1].trim());
  const spec = /SPECBLOCK:(\{[^\n]+\})/.exec(String(text || ""));
  if (spec) state.specBlocks.push(spec[1].trim());
  // Directions travel the same way: legs, lines and fares from the tool, drawn
  // by the app as a route card.
  const transit = /TRANSITBLOCK:(\{[^\n]+\})/.exec(String(text || ""));
  if (transit) state.transitBlocks.push(transit[1].trim());
}

/**
 * The card that leads the answer.
 *
 * A flight or route question used to open with a paragraph and put the card at
 * the bottom, where it read as an appendix. The card is the answer; the prose
 * is the context. So the fence goes first, in the stored text and in the
 * stream, before the writer's first token.
 */
export function leadingCards(state) {
  const fence = (name, block) => `\`\`\`${name}\n${block}\n\`\`\``;
  const parts = [];
  if (state.flightBlocks?.length) parts.push(fence("flight", state.flightBlocks[state.flightBlocks.length - 1]));
  if (state.transitBlocks?.length) parts.push(fence("transit", state.transitBlocks[state.transitBlocks.length - 1]));
  return parts.length > 0 ? `${parts.join("\n\n")}\n\n` : "";
}

/**
 * Keep at most `sentences` sentences of prose, leaving fenced blocks untouched.
 *
 * The writer is told the card is the answer, but a word budget in a prompt is a
 * request, not a guarantee: measured transit answers ran 38–55 words against a
 * 25-word budget. This is the guarantee, applied to the finished text.
 */
export function capProse(text, sentences) {
  if (!sentences || sentences <= 0) return text;
  return String(text || "")
    .split(/(```[\s\S]*?```)/)
    .map((part) => {
      if (part.startsWith("```")) return part;
      const trimmed = part.trim();
      if (!trimmed) return part;
      const pieces = trimmed.match(/[^.!?]+[.!?]+(?:["')\]]+)?|\S[^.!?]*$/g) || [trimmed];
      return pieces
        .slice(0, sentences)
        .map((piece) => piece.trim())
        .join(" ")
        .trim();
    })
    .filter((part) => part.length > 0)
    .join("\n\n");
}

/** Words in an answer, counted the way the trace and the diagnostics count them. */
const proseWords = (value) => String(value || "").split(/\s+/).filter(Boolean).length;

/** Keep ranked image candidates for the writer. The engine never chooses how
 * many to show or auto-appends a place/gallery card; that is model judgment. */
function collectPhotoBlocks(state, query, content) {
  if (state.imageCandidates?.length) return;
  const items = [];
  const pattern = /^\d+\.\s*(.*)\nimage:\s*(\S+)(?:\npage:\s*(\S+))?/gm;
  let match = pattern.exec(String(content || ""));
  while (match && items.length < 8) {
    items.push({ title: match[1].trim(), image: match[2], page: match[3] || "" });
    match = pattern.exec(String(content || ""));
  }
  state.imageCandidates = items.map((item) => ({ ...item, query }));
  state.photoStarted = true;
}

/**
 * Attach the evidence assessment to the message the writer will read.
 *
 * The assessment has to travel with the evidence, not with a later system
 * prompt: most turns answer in the same round the evidence is gathered.
 */
function attachEvidenceBrief(state, deps) {
  if (!state.plan?.evidence?.required) return;
  let assessment;
  try {
    assessment = deps.assessEvidence(state.plan.evidence, evidenceSources(state));
  } catch {
    return;
  }
  // Only separately read pages can supply a candidate disagreement.
  try {
    const pages = [...new Map(researchPages(state.evidenceText).map((page) => [page.url, page])).values()];
    const conflicts = deps.findContradictions(...pages.map(({ text }) => text));
    if (conflicts.length) {
      assessment = { ...assessment, conflicts: conflicts.map(({ sourceIndexes, ...conflict }) => ({
        ...conflict,
        sourceNumbers: sourceIndexes.map((index) => state.sources.indexOf(pages[index].url) + 1),
      })) };
    }
  } catch {
    // Candidate detection is best-effort.
  }
  state.evidenceAssessment = assessment;
  let brief = "";
  try {
    brief = deps.evidenceBrief(state.plan.evidence, assessment);
  } catch {
    brief = "";
  }
  if (!brief) return;
  const last = state.thread[state.thread.length - 1];
  if (last && last.role === "user" && typeof last.content === "string") {
    state.thread[state.thread.length - 1] = { ...last, content: `${last.content}\n\n${brief}` };
  }
}

/**
 * Put one line of prose before a leading card.
 *
 * A card-first answer to "what is the Eiffel Tower" opens with a photograph and
 * no sentence saying what the thing is. The writer was told; this enforces it.
 */
export function leadWithProse(text) {
  const leading = /^\s*(?:(?:```[\s\S]*?```)\s*)+/.exec(String(text || ""));
  if (!leading) return text;
  const cards = leading[0].trim();
  const rest = String(text).slice(leading[0].length).trimStart();
  const paragraph = rest.split(/\n{2,}/)[0]?.trim();
  if (!paragraph || paragraph.startsWith("```")) return text;
  const remainder = rest.slice(paragraph.length).trimStart();
  return `${paragraph}\n\n${cards}${remainder ? `\n\n${remainder}` : ""}`;
}

/**
 * Join a continuation without duplicating the answer.
 *
 * If the model restarts (its new text begins with the partial's opening), take
 * the new text. Otherwise remove the longest overlap between the end of the
 * partial and the start of the continuation.
 */
export function mergeContinuation(partial, more) {
  const a = String(partial || "");
  const b = String(more || "");
  if (!a) return b;
  if (!b) return a;
  // Compare prose, not markdown: a restart usually changes the formatting
  // ("**1. Do you…**" becomes "1. Do you…"), which defeated an exact compare
  // and the engine concatenated two complete copies of the answer.
  const prose = (text) =>
    String(text || "")
      .replace(/[*_`#>~]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const plain = prose(a);
  const head = plain.slice(0, 80);
  if (head && prose(b).startsWith(head)) {
    // The model restarted. Its latest attempt is the answer; keep the older
    // copy only when the new one is clearly truncated.
    return b.length >= a.length * 0.6 ? b : a;
  }
  const lead = b.length - b.trimStart().length;
  const content = b.slice(lead);
  if (a.slice(0, 120).trim() && content.startsWith(a.slice(0, 120).trim())) return content;
  const limit = Math.min(a.length, content.length, 600);
  for (let length = limit; length >= 8; length -= 1) {
    if (a.slice(-length) === content.slice(0, length)) {
      return a + content.slice(length);
    }
  }
  return a + b;
}

/** The photograph note, added once and only when the evidence has a picture. */
export function offerPhotographs(state) {
  if (state.photographsOffered) return;
  const kind = state.plan?.presentation?.kind;
  if (!["visual", "photo", "gallery"].includes(kind)) return;
  const hasImages = Boolean(state.imageCandidates?.length || /https?:\/\/[^\s)"']+\.(?:jpe?g|png|webp)/i.test(state.evidenceText || ""));
  if (!hasImages) return;
  state.photographsOffered = true;
  state.toolSystem +=
    "\n\nRelevant image candidates are available. Choose none, one, or several according to what genuinely helps this answer. Use a place card for a primary image or a gallery for multiple images; never add irrelevant stock imagery.";
}

/**
 * Tools whose output is the user's own private material. Links inside a mail
 * body or a calendar invite are not sources for an answer.
 */
export const PRIVATE_EVIDENCE_TOOLS = new Set([
  "gmail_search",
  "gmail_read",
  "calendar_list_events",
  "calendar_free_slots",
  "save_memory",
  "recall_memory",
]);

/** Tools whose output is web pages, and therefore has sources to cite. */
export const WEB_SOURCE_TOOLS = new Set([
  "web_search",
  "research",
  "read_url",
]);

/** The tools this round may use. Mirrors the one-invocation rule exactly. */
export function toolsForRound(state, tools) {
  const allowed = new Set(state.allowed);
  const filter = (tool) => {
    const name = tool.function?.name;
    if (name === "image_search" && state.photoStarted) return false;
    return allowed.has(name);
  };
  if (state.routed && state.routed.tool === "none") {
    return tools.filter(filter);
  }
  // Every enabled tool stays available for the whole turn. A tool disappearing
  // after N calls taught the model to stop asking; the platform guard below
  // is the real ceiling.
  return tools.filter(filter);
}

/** Read a step limit out of the state, for the driver's per-alarm budget. */
/** Both API shapes: OpenAI says prompt/completion, Anthropic says input/output. */
export function addUsage(state, usage) {
  if (!usage || typeof usage !== "object") return;
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const response = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  state.promptTokens += prompt;
  state.responseTokens += response;
}

export const stepsUsed = (state) => state.steps;

export function canStep(state) {
  return state.phase !== "done" && state.phase !== "error" && state.steps < MAX_STEPS_PER_TURN;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/**
 * One step of the turn. Returns `{ done }` when the turn is finished, `{ replay }`
 * when the request id belongs to a finished turn (the answer is replayed, not
 * re-run), or `{ waitFor }` when another invocation is still running it.
 */
export async function runStep({ state, io, deps }) {
  if (!canStep(state)) return { done: true };
  state.steps += 1;
  // The subrequest guard is a *per-invocation* ceiling (Workers Free allows 42
  // per request). When every step is its own alarm, the count starts over;
  // across a turn the bound is the tool-call budget instead.
  if (io.stepped === true) state.subrequests = 0;
  switch (state.phase) {
    case "prepare":
      return prepareStep(state, io, deps);
    case "route":
      return routeStep(state, io, deps);
    case "route_tool":
      return runPendingRoutedTool(state, io, deps);
    case "gather":
      return gatherStep(state, io, deps);
    case "write":
      return reviewResearchBeforeWriting(state, io, deps);
    case "finish":
      return finishStep(state, io, deps);
    default:
      return { done: true };
  }
}

async function prepareStep(state, io, deps) {
  const turn = await deps.prepareTurn(io.request, io.env, state.owner);
  if (turn instanceof Response) {
    const body = await turn.json().catch(() => ({}));
    return { error: body?.error || "The request was refused." };
  }
  state.turn = packTurn(turn);
  // The provider key is resolved per step and never stored: a Durable Object
  // that is evicted mid-turn must fail cleanly rather than resume as somebody.
  state.key = deps.providerKey(io.request) || deps.serverKey(io.env, turn.provider);
  const { body, conversation, question } = turn;
  state.requestId =
    typeof body.requestId === "string" && body.requestId.trim()
      ? body.requestId.trim().slice(0, 64)
      : state.requestId || crypto.randomUUID();

  // The same daily step budget that guards long turns: a stepped turn is a
  // chain of alarms, and an alarm is a Durable Object request plus writes.
  const usage = await deps.longStepUsage(io.env, state.owner);
  if (!deps.withinBudget(usage.used, usage.budget)) {
    return {
      error: `The daily long-turn budget is used (${usage.used} of ${usage.budget} steps today). It resets at 00:00 UTC.`,
    };
  }
  // The limit the user set in Settings. Checked before any provider call, so a
  // blocked turn costs nothing at all.
  const spent = await deps.usageSummary(io.env, state.owner);
  if (spent.blocked) return { error: deps.usageBlockedMessage(spent) };

  const began = await deps.beginTurn(io.env, state.requestId, conversation.id);
  if (began.duplicate) {
    const stored = began.conversationId
      ? await deps.loadConversation(io.env, began.conversationId, state.owner)
      : null;
    if (["done", "partial"].includes(began.status) && stored) return { replay: stored, incomplete: began.status === "partial" };
    // A "running" row normally means another invocation owns this turn. Inside
    // the Durable Object that owns it (`io.own`), it means an earlier attempt
    // died after claiming the row: the turn is ours to continue.
    if (began.status === "running" && !io.own) return { waitFor: began };
  }

  const turnLimits = deps.limitsFor(io.env);
  state.turnLimits = turnLimits;
  // The budget table owns the deadline: a one-invocation turn is bounded by the
  // platform, a stepped one by what the chip promised.
  const baseDeadline =
    io.stepped === true ? Math.min(turn.plan.deadlineMs, STEPPED_DEADLINE_MS) : turnLimits.turnMs;
  // A decision brief is several thousand words plus a coverage pass; three
  // minutes would cut it in half. The stepped turn makes this safe: each step
  // is its own alarm, so a longer soft deadline costs no platform budget.
  state.deadlineAt = Date.now() + (turn.plan.brief ? Math.max(baseDeadline, 12 * 60_000) : baseDeadline);
  // Same rule as the non-streaming path: the question lands in history before
  // the model is asked anything, and a retry must not add it twice.
  const lastStored = conversation.messages[conversation.messages.length - 1];
  const alreadyStored = Boolean(
    lastStored && lastStored.role === "user" && lastStored.content === question.content,
  );
  state.alreadyStored = alreadyStored;
  state.storedThread = alreadyStored ? conversation.messages : [...conversation.messages, question];
  state.thread = [...turn.context, { role: "user", content: state.turn.questionContent }];
  state.toolSystem = [
    state.routed?.clarify
      ? "This request is missing one detail. Ask for it in a single short sentence and stop: do not answer, do not search, and do not guess."
      : "",
    turn.contextText || "",
    deps.toolInstructions(turn.groups, { imageReady: Boolean(turn.generatedImageUrl) }),
    "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();
  state.toolsUsed = [
    ...(turn.generatedImageUrl ? [{ name: "generate_image", ok: true }] : []),
    ...(turn.visionUsed ? [{ name: "vision", ok: true }] : []),
  ];
  // Gather and write are different jobs. The research model may request tools,
  // but its prose is never the final answer: the selected writer owns shape,
  // evidence assessment, citations and continuations in the next step.
  if (turn.useTools) {
    state.toolSystem +=
      "\n\nGATHER STEP ONLY. Do not write the final answer. Call a tool only when it would materially improve the evidence. When the evidence is sufficient, stop with no tool call and no prose; the writer step will answer.";
  }
  // A bigger ceiling nobody spends is not a feature. On High/Max the model is
  // told to keep gathering until the question is covered, so the extra rounds
  // are actually available to it rather than merely permitted.
  if (turn.useTools && (turn.plan.key === "high" || turn.plan.key === "max")) {
    state.toolSystem +=
      "\n\nThis turn is set to gather thoroughly: do not stop at the first result. Use another targeted lookup when it would materially improve coverage, then stop for the writer.";
  }
  if (turn.plan.brief) {
    // A brief is long: the tool round must not try to write it, or the answer
    // arrives in one silent block at the end instead of streaming, and the
    // writer never sees the outline. Gather, then write.
    state.toolSystem +=
      "\n\nThis turn is a decision brief. Do not write the answer in this step: call the tools the evidence needs, then stop with at most one sentence of preamble. The brief itself is written in the next step against a section outline.";
  }

  io.send({ type: "started", id: conversation.id });
  io.send({ type: "status", text: "Reasoning…" });

  const pending = {
    ...conversation,
    provider: turn.provider,
    model: turn.modelForTurn,
    reasoningEffort:
      turn.reasoningEffort && turn.reasoningEffort !== "default" ? turn.reasoningEffort : undefined,
    title:
      conversation.messages.length === 0
        ? deps.deriveTitle(
            typeof body.title === "string" && body.title.trim() ? body.title : body.message,
          )
        : conversation.title,
    messages: state.storedThread,
    updatedAt: Date.now(),
    deleted: false,
  };
  const statement = deps.upsertStatement(io.env, pending, state.owner);
  if (statement) await io.env.DB.batch([statement]);

  state.phase = "route";
  return {};
}

function routeHintFor(state, turn) {
  const hint = String(state.routed?.hint || "").trim();
  if (!hint) return "";
  const kind = state.plan?.presentation?.kind;
  const allowed = new Set(state.allowed || []);
  const namedTools = hint.match(/[a-z]+_[a-z_]+/g) || [];
  if (namedTools.some((name) => !allowed.has(name))) return "";
  if (/diagram|infographic|architecture|flowchart/i.test(hint) && !["diagram", "infographic"].includes(kind)) return "";
  if (/create_document/i.test(hint) && (kind !== "document" || state.document || !documentBuildAllowed(turn))) return "";
  if (/generate_image|edit_image/i.test(hint) && (kind !== "image" || state.toolsUsed?.some((tool) => tool.ok !== false && ["generate_image", "edit_image"].includes(tool.name)))) return "";
  if (/image_search/i.test(hint) && (!["visual", "photo", "gallery"].includes(kind) || state.photoStarted)) return "";
  if (/show_map/i.test(hint) && (kind !== "map" || state.mapBlocks?.length)) return "";
  return hint;
}

function documentBuildAllowed(turn) {
  return (
    turn?.useTools === true &&
    turn?.unreadableAttachment !== true &&
    turn?.groups?.code === true &&
    (turn.tools || []).some((tool) => tool.function?.name === "create_document")
  );
}

/**
 * Build the document the user asked for, deterministically.
 *
 * The model supplies the content as JSON; the engine calls create_document,
 * uploads the file and keeps the link. The writer then says one sentence and
 * links it. Previously the model was expected to call the tool itself, and when
 * it wrote the JSON as prose the reader got a code block and a contradiction.
 */
async function buildRequestedDocument(state, io, deps) {
  const turn = state.turn;
  const question = String(turn.question?.content || "").slice(0, 1200);
  try {
    io.send({ type: "status", text: "Preparing the document…" });
    const prepared = await deps.callProvider({
      provider: turn.provider,
      model: turn.modelForTurn,
      messages: [
        ...state.thread,
        {
          role: "user",
          content: [
            "Return the content for the requested document as JSON only, no code fence and no commentary:",
            '{"title":"...","subtitle":"...","format":"pdf|docx|pptx","sections":[{"heading":"...","paragraphs":["..."],"bullets":["..."]}]}',
            "Use four to eight sections. Each section needs a heading and at least one paragraph or bullet. Format: pdf unless the user asked for slides or Word.",
            `Request: ${question}`,
          ].join("\n"),
        },
      ],
      systemPrompt:
        "You prepare document content. Answer with the JSON object only. Do not describe the document, do not use markdown fences, and do not add fields that were not asked for.",
      key: state.key,
      conversationId: turn.conversation.id,
      reasoningEffort: "none",
      signal: io.signal,
    });
    const raw = String(prepared?.text || "").replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed?.sections) || parsed.sections.length === 0) return null;
    const format = ["pdf", "docx", "pptx"].includes(parsed.format) ? parsed.format : "pdf";
    const title = String(parsed.title || "Document").slice(0, 180);
    const filename =
      title
        .replace(/[^\w.-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "document";
    const created = await deps.executeTool(io.env, "create_document", {
      filename,
      format,
      title,
      subtitle: String(parsed.subtitle || "").slice(0, 300),
      sections: parsed.sections.slice(0, 8),
      ...(parsed.diagram ? { diagram: parsed.diagram } : {}),
    }, {
      unreadableAttachment: turn.unreadableAttachment,
      onTrace: traceHook(state),
    });
    const url = String(created || "").match(/https?:\/\/\S+|\/media\/\S+/)?.[0];
    if (!url) return null;
    return { url, filename, format, title };
  } catch (error) {
    console.log("document build failed", error instanceof Error ? error.message : String(error));
    return null;
  }
}

async function routeStep(state, io, deps) {
  const turn = state.turn;
  const question = turn.question;
  const routeStartedAt = Date.now();
  if (turn.useTools && !turn.nativeSearch) state.gatherStartedAt = Date.now();
  let routed = null;
  if (turn.useTools && !turn.nativeSearch) {
    routed = await deps.routeQuestion(io.env, question.content, turn.context, {
      deep: turn.deepResearch,
      forceSearch: turn.forceSearch,
      images: turn.imageCount || 0,
      reasoningMode: turn.reasoningMode || "",
      previousAnswerState: turn.previousAnswerState || null,
      region: turn.region || "",
      researchModel: turn.researchModel && turn.researchModel !== turn.modelForTurn ? turn.researchModel : "",
    });
    state.subrequests += 1;
  }
  // The engine does not decide: policy has already checked flight evidence, a
  // form, a follow-up reference and every required parameter. If the classifier
  // is unavailable the policy still answers directly rather than guessing.
  //
  // Permission is the engine's half of the contract. The policy says what the
  // question needs; the settings say what the user allows. A user who turns Web
  // off must not have the policy run research for them anyway, which it did
  // until this check: the pre-run bypassed the tool group entirely.
  const group = routed && routed.tool !== "none" ? deps.toolGroupFor(routed.tool) : "";
  if (group && turn.groups?.[group] !== true) {
    routed = {
      ...routed,
      tool: "none",
      args: {},
      audit: {
        ...(routed.audit || {}),
        decision: "rejected_group_off",
        rejected: [{ name: routed.tool, reason: `${group} tools are switched off` }],
      },
    };
  }
  state.stageMs.route += Date.now() - routeStartedAt;
  state.routed = routed;
  if (routed?.intent) {
    pushEvent(state.trace, {
      kind: "classifier",
      model: routed.model || "",
      intent: routed.intent.intent || "",
      evidence: routed.intent.evidence || "",
      queries: (routed.intent.queries || []).slice(0, 4),
    });
  }
  // Native search and tools-off turns still need an answer-shape/evidence
  // contract. They simply do not ask the router to choose an execution tool.
  state.plan =
    routed?.plan ||
    (typeof deps.planWithoutRouting === "function"
      ? deps.planWithoutRouting(question.content, turn.context, {
          images: turn.imageCount || 0,
          region: turn.region || "",
          reasoningMode: turn.reasoningMode || "",
          deepResearch: turn.deepResearch,
          previousAnswerState: turn.previousAnswerState || null,
        })
      : turn.plan);
  const offeredNames = new Set((turn.tools || []).map((tool) => tool.function?.name).filter(Boolean));
  if (typeof deps.planWithAvailableTools === "function") {
    state.plan = deps.planWithAvailableTools(state.plan, offeredNames);
    // Native search can answer a flight/route in prose, but cannot produce our
    // structured flight/transit cards without the regular tool loop.
    if (turn.nativeSearch && ["flight", "route"].includes(state.plan?.presentation?.kind)) {
      state.plan = deps.planWithAvailableTools(state.plan, new Set());
    }
  }
  state.visualVerdict = routed?.visual || "";
  try {
    await io.env.DB.prepare("UPDATE route_log SET visual = ? WHERE turn_id = ?")
      .bind(state.visualVerdict || "-", String(state.requestId).slice(0, 64))
      .run();
  } catch {
    // Logging must not break a turn.
  }
  if (state.plan?.evidence?.required && !state.plan?.evidence?.selfEvident) {
    state.toolSystem += turn.useTools
      ? "\n\nThis answer is checkable. Gather research or web_search evidence before the writer asserts a current, contested or verifiable fact. If a check cannot be run, say so rather than presenting it as verified."
      : "\n\nExternal tools are off for this turn. Answer from the conversation and established knowledge, and clearly qualify any current or contested fact that cannot be checked.";
  }
  const effectiveTool = routed?.tool;
  const plan = turn.plan;
  // The budget table is the single source of truth. Stacking the plan on top
  // of `budgetFor` and then raising the result to a per-turn minimum is what
  // made every mode behave the same.
  const isBuild = effectiveTool === "document" || effectiveTool === "image";
  const limits = {
    ...state.turnLimits,
    rounds: plan.rounds + (isBuild ? 1 : 0),
    calls: plan.calls + (isBuild ? plan.perRound : 0),
    callsPerRound: plan.perRound,
    search: plan.searches,
    reads: plan.reads,
    // One image search returns six pictures: enough for the hero and the
    // gallery, and a second search adds tens of seconds for nothing.
    images: 1,
    // A stepped turn is bounded by the plan's deadline, not by one invocation.
    toolMs: io.stepped === true ? plan.deadlineMs : state.turnLimits.toolMs,
  };
  state.limits = limits;
  state.effectiveTool = effectiveTool;
  // The routing decision, the plan that followed it and the budget the turn
  // was given. Recorded before any work, so an answer can always be explained
  // by the rules that produced it.
  traceRoute(state, turn, routed, limits);

  const buildRequest = routed && (routed.tool === "document" || routed.tool === "image");
  // A document request is built by the engine: the model supplies the content,
  // create_document makes the file, and the writer only links it.
  if (state.plan?.presentation?.kind === "document" && documentBuildAllowed(turn)) {
    const document = await buildRequestedDocument(state, io, deps);
    if (document) {
      state.document = document;
      state.phase = "write";
      return {};
    }
  }
  // Pre-run only the tools whose data must exist before the prose: a card, a
  // photo, a document. A research/search tool is no longer run behind a blank
  // screen; the model chooses it in the tool round and the reader sees why.
  // A photo answer needs the pictures before the prose, even when the router
  // calls the evidence tool "research".
  const photoRequest = state.plan?.presentation?.kind === "visual";
  const needsPreRun =
    routed &&
    routed.tool !== "none" &&
    (photoRequest ||
      (routed.tool !== "research" && routed.tool !== "web_search")) &&
    !buildRequest;
  if (needsPreRun) {
    await runRoutedTool(state, io, deps, routed);
  }

  // The plan's required evidence step is a contract, not advice to the writer.
  //
  // The router said "answer directly", so nothing above ran — but the plan
  // still says this answer needs sources. That gap is how a comparison of data
  // platforms came back in eleven seconds from memory: the plan recorded
  // "evidence required", the writer was free to ignore it, and the trace showed
  // zero tool calls. A required evidence step runs here, before the prose.
  const evidenceStep = (state.plan?.steps || []).find(
    (step) => step.why === "evidence" && (step.tool === "research" || step.tool === "web_search"),
  );
  // The router's own choice of research is a decision, not a hint. It used to
  // be excluded here ("the model will ask in its tool round"), and when the
  // model did not ask, a "hiring right now, what are they paying" question was
  // answered from memory in seven seconds with no sources at all.
  const wantsResearch = routed?.tool === "research" || routed?.tool === "web_search";
  const evidenceUnrun =
    !needsPreRun &&
    !buildRequest &&
    turn.useTools &&
    !turn.nativeSearch &&
    (wantsResearch || (routed?.tool === "none" && evidenceStep && state.plan?.evidence?.required === true));
  if (evidenceUnrun) {
    // Research can use most of a fresh invocation's subrequest ceiling. Run it
    // in its own alarm after classification/brief opening, never in the same
    // invocation as those model calls.
    state.pendingRoutedTool = {
      tool: wantsResearch ? routed.tool : evidenceStep.tool,
      args: evidenceStep?.tool === routed?.tool || !wantsResearch ? evidenceStep?.args || {} : routed.args || {},
      visual: routed?.visual || "",
    };
  }
  // Toolkits, exactly as the one-invocation path composes them.
  const TOOLKIT = deps.toolkit;
  const ACTION_TOOLS = deps.actionTools;
  const forced = turn.forceSearch ? ["web_search"] : [];
  const allowed = routed
    ? new Set([
        // Every enabled tool, not only the router's category. A route question
        // classified as "answer" used to hide transit_route from the model, so
        // it invented bus numbers instead of calling the planner it had.
        ...(Array.isArray(turn.tools) ? turn.tools.map((tool) => tool.function?.name).filter(Boolean) : []),
        ...(TOOLKIT[effectiveTool] || []),
        ...(effectiveTool === "research" ? ["show_map"] : []),
        // A "no lookup needed" verdict still lets the writer search once if it
        // disagrees; the router is allowed to be wrong, and a refused search
        // used to come back as "I have no access".
        ...(routed.tool === "none" ? [...ACTION_TOOLS, "web_search", "read_url"] : []),
        // The policy may point at a tool without pre-running it (calendar,
        // directions, a document). Those tools have to reach the writer or the
        // hint names something it cannot call.
        ...(Array.isArray(state.plan?.tools?.allow)
          ? state.plan.tools.allow
          : Array.isArray(routed?.delegate)
            ? routed.delegate
            : []),
        // Whatever the plan says it will run. A photo presentation plans an
        // image_search step, and without its tool on this list the engine
        // skipped the step and the answer came back as text.
        ...(Array.isArray(state.plan?.steps) ? state.plan.steps.map((step) => step.tool) : []),
        ...forced,
      ])
    : new Set([...turn.tools.map((tool) => tool.function?.name).filter(Boolean), ...forced]);
  // Permissions are the intersection of policy, presentation and the schemas
  // actually offered to this request. A stale route step can never add a tool
  // back after its group was rejected.
  for (const name of [...allowed]) if (!offeredNames.has(name)) allowed.delete(name);
  // A denial is a tool that must not run for this turn, even though the group
  // offers it: a chart request does not need a code runner to add up numbers
  // that are already known.
  const denied = new Set(
    Array.isArray(state.plan?.tools?.deny)
      ? state.plan.tools.deny
      : Array.isArray(routed?.deny)
        ? routed.deny
        : [],
  );
  for (const name of denied) allowed.delete(name);
  // The presentation plan is a ceiling for visual tools, not merely a request
  // to add the ones it needs. A text turn cannot quietly become a stock-photo
  // turn because image_search belongs to the enabled Web group.
  const kind = state.plan?.presentation?.kind;
  const forbiddenVisual = new Set(state.plan?.presentation?.forbiddenTools || []);
  if (kind === "text" || kind === "diagram" || kind === "chart" || kind === "infographic") {
    for (const name of ["generate_image", "edit_image", "show_map"]) forbiddenVisual.add(name);
  } else if (kind === "visual" || kind === "photo" || kind === "gallery") {
    forbiddenVisual.add("generate_image");
    forbiddenVisual.add("edit_image");
  } else if (kind === "image") {
    forbiddenVisual.add("image_search");
  }
  for (const name of forbiddenVisual) allowed.delete(name);
  state.allowed = [...allowed];
  // Inject policy hints only after permissions are known, so a disabled or
  // denied tool cannot leave an instruction to call it.
  const routeHint = routeHintFor(state, turn);
  if (routeHint) state.toolSystem = [state.toolSystem, routeHint].filter(Boolean).join("\n\n");
  offerPhotographs(state);
  // Native search skips the router, but an explicit photo/gallery request still
  // gets its planned image. Text-only native searches never fetch stock photos.
  if (turn.nativeSearch) {
    const photoStep = (state.plan?.steps || []).find((entry) => entry.tool === "image_search");
    const currentPersonPhoto =
      ["visual", "photo", "gallery"].includes(state.plan?.presentation?.kind) &&
      /\b(current|now|incumbent|who is|who's|present)\b/i.test(question.content) &&
      /\b(prime minister|president|minister|ceo|chairman|king|queen|leader)\b/i.test(question.content);
    const currentPersonEvidence = (state.plan?.steps || []).find(
      (step) => step.why === "evidence" && ["research", "web_search"].includes(step.tool),
    );
    if (currentPersonPhoto && currentPersonEvidence && (state.evidencePages || []).length === 0) {
      // Resolve the officeholder from evidence before choosing a face; a role
      // alone ("current Prime Minister") also matches predecessors in image search.
      await runRoutedTool(state, io, deps, {
        ...currentPersonEvidence,
        args: { ...(currentPersonEvidence.args || {}), query: question.content, pages: 2, deep: false },
        visual: "",
      });
    }
    if (photoStep) await ensurePhotoEvidence(state, io, deps, photoStep.args || {});
    // DeepSeek's native payload cannot call our map/image schemas. Execute those
    // explicit actions through the regular tool path before the native writer.
    if (["map", "image"].includes(state.plan?.presentation?.kind)) {
      const actionTools = (state.plan.presentation.allowedTools || []).filter((tool) => state.allowed.includes(tool));
      let actionTool = actionTools[0];
      let args = state.plan.presentation.kind === "map" ? { place: question.content } : { prompt: question.content };
      if (state.plan.presentation.kind === "image") {
        if (state.plan.presentation.imageAction === "unsupported") actionTool = "";
        const editAsk = state.plan.presentation.imageAction === "edit";
        const attached = turn.question?.images?.[0] || "";
        const contextImage = [...(turn.context || [])].reverse().map((message) => String(message.content || "")).find((text) => /!\[[^\]]*\]\((?:https?:\/\/|\/media\/)/i.test(text));
        const source = attached || String(contextImage?.match(/!\[[^\]]*\]\(((?:https?:\/\/|\/media\/)[^)]+)\)/i)?.[1] || "");
        if (editAsk && source && actionTools.includes("edit_image")) {
          actionTool = "edit_image";
          args = { image: source, prompt: question.content };
        } else if (editAsk && !source) {
          actionTool = "";
        } else if (state.plan.presentation.imageAction !== "unsupported") {
          actionTool = actionTools.find((tool) => tool === "generate_image") || "";
        }
      }
      if (actionTool) await runRoutedTool(state, io, deps, { tool: actionTool, args, visual: "" });
    }
  }

  // The planning pass runs once, in its own alarm, before the first gather
  // round. Only a turn that will actually research gets one.
  state.planPending = Boolean(
    turn.useTools &&
      !turn.nativeSearch &&
      (state.plan?.steps || []).some(
        (entry) => entry.tool === "research" && Array.isArray(entry.args?.queries) && entry.args.queries.length > 0,
      ),
  );
  state.phase = state.pendingRoutedTool ? "route_tool" : "gather";
  return {};
}

function photoSearchArgs(state, args = {}, kind = "photo") {
  const asked = String(state.turn?.question?.content || "");
  const current = /\b(current|now|today|incumbent|who is|who's|present)\b/i.test(asked);
  const pageTitle = String(state.evidenceText || "").match(/--- https?:\/\/\S+ \(([^)]+)\) ---/)?.[1] || "";
  const focus = pageTitle || asked;
  let query = String(args.query || asked).slice(0, 200);
  if (current && !/\b(?:19|20)\d{2}\b/.test(query) && !/\bcurrent\b/i.test(query)) {
    query = `${query} current ${new Date().getFullYear()}`.slice(0, 200);
  }
  return {
    query,
    focus,
    current,
    count: kind === "gallery" ? 6 : Math.max(4, Number(args.count) || 1),
  };
}

/** Fetch a planned photograph exactly once, whichever path asks first. */
async function ensurePhotoEvidence(state, io, deps, args = {}) {
  const kind = state.plan?.presentation?.kind;
  if (state.photoStarted || (!state.plan?.presentation?.poster && !["visual", "photo", "gallery"].includes(kind))) return false;
  if ((state.plan?.tools?.deny || []).includes("image_search")) return false;
  if (state.turn?.groups?.web !== true) return false;
  const offered = new Set((state.turn?.tools || []).map((tool) => tool.function?.name).filter(Boolean));
  if (!offered.has("image_search")) return false;
  state.photoStarted = true;
  const step = (state.plan?.steps || []).find((entry) => entry.tool === "image_search");
  const imageArgs = photoSearchArgs(state, state.plan?.presentation?.poster ? step?.args : { ...(step?.args || {}), ...args }, kind);
  if (state.subrequests + 1 > state.limits.subrequests - (io.stepped === true ? 1 : 2)) return false;
  state.subrequests += 1;
  state.executed += 1;
  state.toolCallsUsed = state.executed;
  try {
    io.send({ type: "status", text: deps.TOOL_STATUS.image_search || "Finding photographs…" });
    const started = Date.now();
    const content = String(await deps.executeTool(io.env, "image_search", imageArgs, {
      webProvider: state.turn.webProvider,
      conversationId: state.turn.conversation.id,
      onTrace: traceHook(state),
    }) || "").trim();
    state.stageMs.tools += Date.now() - started;
    state.toolsUsed.push({ name: "image_search", ok: true, args: imageArgs });
    state.counts.image_search = (state.counts.image_search || 0) + 1;
    collectPhotoBlocks(state, imageArgs.query, content);
    if (state.plan?.presentation?.poster) return true;
    appendEvidence(state, content);
    state.thread.push({
      role: "user",
      content: `Photographs available for this question:\n\n${deps.wrapUntrusted("image_search", content)}`,
    });
    deps.searchResultFrames(io.send, "image_search", imageArgs, content);
    offerPhotographs(state);
    return true;
  } catch (error) {
    state.toolsUsed.push({
      name: "image_search",
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

async function runPendingRoutedTool(state, io, deps) {
  const routed = state.pendingRoutedTool;
  state.pendingRoutedTool = null;
  if (routed) await runRoutedTool(state, io, deps, routed);
  state.phase = "gather";
  return {};
}

/** The router's own tool call: it runs once, before the model's first round. */
async function runRoutedTool(state, io, deps, routed) {
  const turn = state.turn;
  const body = turn.body;
  const question = turn.question;
  // The specific query is a better wait than "Researching…": it says what is
  // being checked, and it is decided here rather than by a second model call.
  if (routed.tool !== "research" && routed.tool !== "web_search") {
    io.send({ type: "status", text: deps.TOOL_STATUS[routed.tool] || "Working…" });
  }
  try {
    const raw = { ...(routed.args || {}) };
    const first = (...values) =>
      values.map((value) => (typeof value === "string" ? value.trim() : "")).find(Boolean) || "";
    let routedArgs = raw;
    if (routed.tool === "research") {
      // A long pasted message is not a query. Searching the whole thing returns
      // strangers' profiles; the question inside it is what to look up.
      const ask = String(question.content || "");
      const lastQuestion =
        ask.length > 400
          ? (ask.match(/[^?\n]{10,200}\?/g) || []).pop() || ask.slice(-200)
          : ask;
      const thorough =
        turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max";
      routedArgs = {
        ...raw,
        query: first(raw.query, raw.q, raw.input, raw.search, lastQuestion).slice(0, 300),
        // Auto gets three pages; Deep Think/Deep Research gets five. The research
        // tool raises this further when sub-questions need one page each.
        pages: Number(raw.pages) > 0 ? Math.min(Number(raw.pages), 5) : thorough ? 5 : 3,
        deep: thorough,
        visual: routed.visual || "",
      };
    } else if (routed.tool === "wolfram") {
      routedArgs = { ...raw, query: first(raw.query, raw.input, raw.q, raw.expression, question.content) };
    } else if (routed.tool === "show_map") {
      routedArgs = { ...raw, place: first(raw.place, raw.location, raw.query, question.content) };
    } else if (routed.tool === "market") {
      routedArgs = {
        ...raw,
        kind: ["quote", "news", "fx"].includes(raw.kind) ? raw.kind : "quote",
        symbol: first(raw.symbol, raw.ticker, raw.query).toUpperCase(),
        base: first(raw.base, raw.from).toUpperCase(),
        quote: first(raw.quote, raw.to).toUpperCase(),
      };
    } else if (routed.tool === "flight") {
      routedArgs = { ...raw, flight: first(raw.flight, raw.callsign, raw.target, raw.query, question.content) };
    } else if (routed.tool === "watch") {
      routedArgs = {
        ...raw,
        kind: "flight",
        target: first(raw.target, raw.flight, raw.callsign, raw.query, question.content),
        condition: String(raw.condition || "").toLowerCase().includes("depart") ? "departed" : "landed",
      };
    } else if (routed.tool === "flight") {
      // A follow-up ("how about tomorrow") has no number of its own: take the
      // most recent one in the conversation, and the day from the words.
      routedArgs = {
        ...raw,
        flight: String(raw.flight || raw.callsign || deps.lastFlightNumber(question.content, turn.context || []))
          .toUpperCase()
          .slice(0, 12),
        date: String(raw.date || deps.flightDateFor(question.content)).slice(0, 10),
      };
    } else if (routed.tool === "gmail_search") {
      // The router often returns no query, which searches the whole mailbox
      // and cannot answer "any unread?". The question supplies the clause.
      routedArgs = {
        ...raw,
        query: deps.gmailQueryFor(question.content, raw.query),
      };
    } else if (routed.tool === "transit_route" || routed.tool === "mapbox_route") {
      routedArgs = {
        ...raw,
        from: first(raw.from, raw.origin, raw.start),
        to: first(raw.to, raw.destination, raw.end),
      };
    }
    if (routed.tool === "image_search") {
      routedArgs = photoSearchArgs(state, routedArgs, state.plan?.presentation?.kind || "photo");
    }
    if (routed.tool === "research" || routed.tool === "web_search") {
      io.send({
        type: "status",
        text: `Checking sources: ${String(routedArgs.query || question.content || "").slice(0, 90)}`,
      });
    }
    const missing =
      routed.tool === "mapbox_route" || routed.tool === "transit_route"
        ? !routedArgs.from || !routedArgs.to
        : false;
    let evidence = null;
    if (!missing) {
      const thorough = turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max";
      const cost = deps.toolCost(routed.tool, { deep: thorough, pages: routedArgs.pages, queries: routedArgs.queries, film: routedArgs.film });
      if (state.subrequests + cost > state.limits.subrequests - (io.stepped === true ? 1 : 2)) {
        pushEvent(state.trace, { kind: "note", note: `${routed.tool} skipped for request budget` });
        return;
      }
      state.subrequests += cost;
      state.executed += 1;
      state.toolCallsUsed = state.executed;
      state.seen.push(typeof deps.toolSignature === "function"
        ? deps.toolSignature({ function: { name: routed.tool, arguments: JSON.stringify(routedArgs) } })
        : `${routed.tool}:${JSON.stringify(routedArgs)}`);
      if (routed.tool === "image_search") state.photoStarted = true;
      const toolStartedAt = Date.now();
      evidence = await deps.executeTool(io.env, routed.tool, routedArgs, {
        webProvider: turn.webProvider,
        conversationId: turn.conversation.id,
        platform: String(body.platform || ""),
        unreadableAttachment: turn.unreadableAttachment,
        saveMemory: (toolArgs) => deps.saveMemoryTool(io.env, state.owner, toolArgs),
        recallMemory: (toolArgs) => deps.recallMemories(io.env, state.owner, toolArgs),
        onTrace: traceHook(state),
      });
      state.stageMs.tools += Date.now() - toolStartedAt;
    }
    const text = String(evidence || "").trim();
    if (text) {
      state.thread = [
        ...state.thread,
        {
          role: "user",
          // The marker line (TRANSITBLOCK/FLIGHTBLOCK/…) is for the renderer, not
          // the writer. Research packets are reordered so full pages survive the
          // untrusted-content cap instead of being cut behind search snippets.
          content:
            routed.tool === "research" || routed.tool === "web_search"
              ? deps.wrapUntrusted(routed.tool, evidenceForContext(cleanEvidence(deps, text)))
              : `Evidence gathered for this question. Use it, and do not repeat the same lookup:\n\n${cleanEvidence(deps, text)}`,
        },
      ];
      if (routed.tool === "research" || routed.tool === "web_search") {
        state.counts.web_search += 1;
        state.preSearched = !turn.deepResearch;
      }
      appendEvidence(state, text);
      deps.searchResultFrames(io.send, routed.tool, routedArgs, text);
      addMapBlock(state, text);
      // A Gmail result is full of unsubscribe and tracking links; collecting
      // them made "do I have unread emails" answer with five unrelated
      // websites under a "web pages" chip. Private mail and calendar output is
      // never a source; a lookup that returns real pages still is.
      if (!PRIVATE_EVIDENCE_TOOLS.has(routed.tool)) {
        addSources(state, text);
        attachEvidenceBrief(state, deps);
      }
      if (routed.tool === "wolfram") state.counts.wolfram = 1;
      if (routed.tool === "read_url") state.counts.read_url += 1;
      if (routed.tool === "show_map") state.counts.show_map += 1;
      if (routed.tool === "image_search") state.counts.image_search += 1;
      state.toolsUsed.push({ name: routed.tool, ok: true, args: routedArgs });
      noteDigest(state, routed.tool, routedArgs, text);
      if (routed.tool === "image_search") {
        collectPhotoBlocks(state, String(routedArgs.query || ""), text);
        offerPhotographs(state);
      }
      if (routed.tool === "research" || routed.tool === "web_search") {
        await ensurePhotoEvidence(state, io, deps, routedArgs);
      }
    }
  } catch (error) {
    state.toolsUsed.push({
      name: routed.tool,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** One gather step: the model round, one tool call, or the round's settle. */
async function gatherStep(state, io, deps) {
  const turn = state.turn;
  // The second planning pass gets its own invocation: one network call, inside
  // the per-alarm ceiling. It rewrites the research queries with the model the
  // user chose, before any search runs.
  if (state.planPending) {
    state.planPending = false;
    const step = (state.plan?.steps || []).find(
      (entry) => entry.tool === "research" && Array.isArray(entry.args?.queries),
    );
    if (step && typeof deps.planQueries === "function") {
      // A follow-up is not a subject. "What about BOC DEAL?" carries the phone
      // only in the conversation, so the planner gets the last exchange as
      // context; without it it searched the two words and found nothing.
      const contextLine = (turn.context || [])
        .filter((message) => message && (message.role === "user" || message.role === "assistant"))
        .slice(-2)
        .map((message) => `${message.role}: ${String(message.content || "").replace(/\s+/g, " ").slice(0, 280)}`)
        .join("\n");
      const planQuestion = contextLine
        ? `Conversation so far:\n${contextLine}\n\nNew question: ${turn.question.content}`
        : turn.question.content;
      const planned = await deps.planQueries(
        io.env,
        planQuestion,
        {
          intent: state.plan?.intent || "",
          evidence: state.plan?.evidence?.mode || "",
          requirements: state.plan?.requirements || [],
          queries: step.args.queries,
        },
        turn.region || "",
        turn.researchModel || turn.modelForTurn || "",
      );
      if (planned) {
        step.args.queries = planned;
        step.args.pages = Math.max(Number(step.args.pages) || 0, planned.length);
        step.args.prioritizePlanned = true;
        pushEvent(state.trace, {
          kind: "plan",
          source: "planner",
          model: turn.researchModel || turn.modelForTurn || "",
          queries: planned,
        });
      }
    }
    return {};
  }
  // Direct mode with the globe on searches inside the writer; nothing to gather.
  if (!turn.useTools || turn.nativeSearch) {
    state.phase = "write";
    return {};
  }

  // A claim about the world (is this sender legitimate?) is verified before
  // the writer is asked. The plan says so; this runs the step.
  const verifyStep = (state.plan?.steps || []).find(
    (entry) => entry.why === "evidence" || entry.why === "verification",
  );
  // The routed tool may already have run the same evidence call. Running it
  // again doubled the search time and the sources.
  const alreadyRan = (state.toolsUsed || []).some(
    (tool) => tool.ok !== false && tool.name === verifyStep?.tool,
  );
  if (verifyStep && !state.verificationStarted && !alreadyRan) {
    state.verificationStarted = true;
    const offered = new Set(turn.tools.map((tool) => tool.function?.name).filter(Boolean));
    if (offered.has(verifyStep.tool)) {
      io.send({ type: "status", text: deps.TOOL_STATUS[verifyStep.tool] || "Checking the sources…" });
      const started = Date.now();
      try {
        const content = await deps.executeTool(io.env, verifyStep.tool, verifyStep.args, {
          webProvider: turn.webProvider,
          conversationId: turn.conversation.id,
          deep: turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max",
          onTrace: traceHook(state),
        });
        state.stageMs.tools += Date.now() - started;
        state.toolsUsed.push({ name: verifyStep.tool, ok: true, args: verifyStep.args || {} });
        noteDigest(state, verifyStep.tool, verifyStep.args, content);
        // The evidence is in hand; offering the same search again invited a
        // duplicate research round that added seconds for nothing.
        if (verifyStep.tool === "research" || verifyStep.tool === "web_search") {
          state.counts.web_search += 1;
          state.allowed = (state.allowed || []).filter(
            (tool) => tool !== "research" && tool !== "web_search",
          );
        }
        if (verifyStep.tool === "read_url") state.counts.read_url += 1;
        appendEvidence(state, content);
        state.thread.push({
          role: "user",
          content:
            verifyStep.tool === "research" || verifyStep.tool === "web_search"
              ? deps.wrapUntrusted(verifyStep.tool, evidenceForContext(cleanEvidence(deps, content)))
              : `Verification evidence:\n\n${cleanEvidence(deps, content)}`,
        });
        try {
          addSources(state, content);
        } catch {
          // Source extraction is best-effort; the evidence is still in context.
        }
        attachEvidenceBrief(state, deps);
        deps.searchResultFrames(io.send, verifyStep.tool, verifyStep.args, content);
      } catch (error) {
        state.stageMs.tools += Date.now() - started;
        state.toolsUsed.push({
          name: verifyStep.tool,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // Presentation is a plan step, not a writer preference. The same helper is
  // used by routed research and gather, so a photo turn searches at most once.
  const photoStep = (state.plan?.steps || []).find((entry) => entry.tool === "image_search");
  if (photoStep) await ensurePhotoEvidence(state, io, deps, photoStep.args || {});

  state.gatherStage ||= "model";
  if (state.gatherStage === "model") return gatherModel(state, io, deps);
  if (state.gatherStage === "calls") return gatherCalls(state, io, deps);
  return gatherSettle(state, io, deps);
}

async function gatherModel(state, io, deps) {
  const turn = state.turn;
  const limits = state.limits;
  state.roundsUsed = state.round + 1;
  const outOfTime =
    Date.now() - state.gatherStartedAt > limits.toolMs || Date.now() > state.deadlineAt;
  if (state.round >= limits.rounds || outOfTime) {
    // The table already gives a stepped turn 4–12 rounds; asking a second
    // model for "one more" would make the promised budget untrue.
    const canExtend =
      io.stepped !== true &&
      !outOfTime &&
      state.extensions < 2 &&
      (await deps.allowMoreWork(io.env, turn.question.content, state.toolsUsed, state.round));
    if (canExtend) {
      limits.rounds += 1;
      state.extensions += 1;
      io.send({ type: "status", text: "Working…" });
    } else {
      io.send({ type: "status", text: deps.TOOL_GUARD_NOTE });
      state.phase = "write";
      return {};
    }
  }
  if (state.subrequests + 2 > limits.subrequests) {
    io.send({ type: "status", text: deps.TOOL_GUARD_NOTE });
    state.phase = "write";
    return {};
  }

  // The router says the answer is in the conversation or the profile: skip the
  // tool round and stream the writer directly. No search, no extra model call.
  if (state.routed?.answerFrom === "conversation" && state.plan?.evidence?.required !== true) {
    state.phase = "write";
    return {};
  }

  // A routed research packet already contains full pages. Asking the research
  // model to "gather" again produced a complete discarded draft on many turns;
  // the writer can still run a bounded gap round if it finds a real omission.
  if (
    state.round === 0 &&
    state.preSearched &&
    state.sources.length > 0 &&
    (state.evidencePages || []).length > 0 &&
    (canReviewPlannedResearch(state) ||
      ((!state.plan?.evidence?.required || state.evidenceAssessment?.sufficiency === "sufficient") &&
        Object.values(state.researchCoverage || {}).every(Boolean))) &&
    !(state.plan?.tools?.allow || []).some((tool) => !["research", "web_search", "read_url"].includes(tool))
  ) {
    pushEvent(state.trace, { kind: "note", note: "pre-run evidence ready for review; skipped redundant gather draft" });
    state.phase = "write";
    return {};
  }

  // The policy can forbid tools for this turn (a pasted form, for example):
  // the writer then answers from the conversation and its own knowledge only.
  if (state.routed?.noTools) {
    state.phase = "write";
    return {};
  }
  const offered =
    state.routed?.noTools || (state.routed?.answerFrom === "conversation" && !state.plan?.evidence?.required)
      ? []
      : toolsForRound(state, turn.tools);
  if (offered.length === 0) {
    state.phase = "write";
    return {};
  }
  const modelStartedAt = Date.now();
  // Tool rounds use the non-streaming call: it returns the complete tool calls
  // in one message. Any prose returned without a call is discarded below; the
  // selected writer streams the final answer in the next step.
  const result = await deps.callProvider({
    provider: turn.provider,
    // Tool rounds use the research model; the final prose uses the writer.
    model: turn.researchModel || turn.modelForTurn,
    messages: state.thread,
    systemPrompt: `${state.toolSystem}${citationNoteFor(state)}`,
    key: state.key,
    conversationId: turn.conversation.id,
    reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
    tools: offered,
    toolChoice:
      state.round === 0 ? deps.safeToolChoice(turn.toolChoice, offered) : "auto",
    fallback: deps.fallbackFor(io.env, turn.provider),
    signal: io.signal,
  });
  state.stageMs.model += Date.now() - modelStartedAt;
  addUsage(state, result.usage);

  if (result.toolCalls.length === 0) {
    // A gather round may decide that no more tools are needed. Its prose is not
    // the answer: accepting it here skipped the selected writer, final prompt,
    // evidence assessment, gap rounds and length continuations on 42% of turns.
    if (String(result.text || "").trim()) {
      pushEvent(state.trace, { kind: "note", note: "gather prose discarded; writer step owns the answer" });
    }
    state.answer = null;
    state.phase = "write";
    return {};
  }

  const room = Math.max(0, limits.subrequests - state.subrequests - 1);
  // One number per mode, from the budget table (Auto 4, High 6, Max 8).
  const perRound = limits.callsPerRound;
  const calls = result.toolCalls.slice(0, Math.min(perRound, room));
  if (
    calls.length === 0 ||
    state.executed + calls.length > limits.calls ||
    calls.some((call) => state.seen.includes(deps.toolSignature(call)))
  ) {
    io.send({ type: "status", text: deps.TOOL_GUARD_NOTE });
    state.phase = "write";
    return {};
  }

  // DeepSeek's thinking mode rejects the next round unless the trace that
  // produced these tool calls comes back with them.
  state.thread = [
    ...state.thread,
    {
      ...result.message,
      tool_calls: calls,
      ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
    },
  ];

  const prepared = [];
  const permitted = new Set(Array.isArray(state.allowed) ? state.allowed : []);
  for (const call of calls) {
    const name = call?.function?.name || "";
    // Permission is enforced here, not only when the tools are offered. A model
    // can emit a call for a tool it was not given; image search on a reputation
    // check was exactly that. Refuse it and tell the writer to use what it has.
    if (permitted.size > 0 && !permitted.has(name)) {
      prepared.push({
        call,
        name,
        args: {},
        content:
          "That tool is not enabled for this answer. Use the tools you were given, or answer from the evidence already gathered.",
        ok: true,
        error: "",
        run: false,
        refused: true,
      });
      continue;
    }
    let args = {};
    try {
      args = JSON.parse(call?.function?.arguments || "{}");
    } catch {
      args = {};
    }
    if (name === "gmail_search") {
      args = { ...args, query: deps.gmailQueryFor(turn.question.content, args.query) };
    }
    if (name === "web_search" || name === "research") {
      // The model often leaves the optional goal empty; the user's question is
      // exactly what Exa's objective ranking wants, so pass it rather than
      // searching on keywords alone. Deep Think buys deeper evidence here too.
      const thorough = turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max";
      args = {
        ...args,
        objective: args.objective || String(turn.question.content || "").slice(0, 300),
        ...(name === "research"
          ? {
              pages: Number(args.pages) > 0 ? Math.min(Number(args.pages), 5) : thorough ? 5 : 3,
              deep: thorough,
            }
          : {}),
      };
    }
    if (name === "flight") {
      args = {
        ...args,
        flight: String(
          args.flight || deps.lastFlightNumber(turn.question.content, turn.context || [])
        ).toUpperCase(),
        date: String(args.date || deps.flightDateFor(turn.question.content)).slice(0, 10),
      };
    }
    const signature = deps.toolSignature(call);
    const entry = { call, name, args, content: "", ok: true, error: "", run: false };
    // A research call opens several pages, so it is priced as more than one
    // subrequest: without this a deep turn ran past the platform's limit.
    const cost = deps.toolCost(name, {
      deep: turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max",
      pages: args.pages,
      queries: args.queries,
    });
    if (state.subrequests + cost > limits.subrequests - (io.stepped === true ? 1 : 2)) {
      // This is the platform ceiling for one invocation, not a product quota:
      // the turn continues in the next step with a fresh budget.
      entry.content =
        "This step's request budget is used. The tool result will be available in the next step; continue from there rather than guessing.";
      entry.skipped = true;
    } else {
      state.subrequests += cost;
      state.seen.push(signature);
      state.executed += 1;
      state.toolCallsUsed = state.executed;
      if (name === "web_search" || name === "research") state.counts.web_search += 1;
      if (name === "image_search") state.counts.image_search += 1;
      if (name === "show_map") state.counts.show_map += 1;
      if (name === "read_url") state.counts.read_url += 1;
      if (name === "wolfram") state.counts.wolfram += 1;
      if (name === "image_search") state.photoStarted = true;
      entry.run = true;
    }
    prepared.push(entry);
  }

  state.pendingCalls = prepared;
  state.gatherStage = "calls";
  // One call per step is the point of the "call" unit: the model round ends
  // this step, and each tool call gets its own alarm.
  if (state.stepUnit === "call") return {};
  return gatherCalls(state, io, deps);
}

async function gatherCalls(state, io, deps) {
  const turn = state.turn;
  if (state.stepUnit === "call") {
    // One tool call per step: the alarm boundary a 60-tool turn needs.
    const entry = state.pendingCalls.find((item) => item.done !== true);
    if (entry) {
      if (entry.run) {
        io.send({ type: "status", text: deps.TOOL_STATUS[entry.name] || "Working…" });
        await runOneTool(state, io, deps, entry);
      }
      entry.done = true;
    }
    if (state.pendingCalls.every((item) => item.done === true)) state.gatherStage = "settle";
    return {};
  }

  const running = state.pendingCalls.filter((entry) => entry.run);
  if (running.length > 0) {
    io.send({ type: "status", text: deps.TOOL_STATUS[running[0].name] || "Working…" });
  }
  await Promise.all(running.map((entry) => runOneTool(state, io, deps, entry)));
  for (const entry of state.pendingCalls) entry.done = true;
  state.gatherStage = "settle";
  return gatherSettle(state, io, deps);
}

async function runOneTool(state, io, deps, entry) {
  const turn = state.turn;
  const toolStartedAt = Date.now();
  try {
    entry.content = await deps.executeTool(io.env, entry.name, entry.args, {
      webProvider: turn.webProvider,
      conversationId: turn.conversation.id,
      platform: String(turn.body?.platform || ""),
      deep: turn.deepResearch,
      unreadableAttachment: turn.unreadableAttachment,
      saveMemory: (toolArgs) => deps.saveMemoryTool(io.env, state.owner, toolArgs),
        recallMemory: (toolArgs) => deps.recallMemories(io.env, state.owner, toolArgs),
      onTrace: traceHook(state),
    });
  } catch (error) {
    entry.ok = false;
    entry.error = error instanceof Error ? error.message : String(error);
    entry.content = `The ${entry.name} tool failed: ${entry.error}. That piece of evidence is missing — say so plainly in your answer instead of working around it silently.`;
  } finally {
    state.stageMs.tools += Date.now() - toolStartedAt;
  }
  return entry;
}

async function gatherSettle(state, io, deps) {
  const prepared = state.pendingCalls;
  state.pendingCalls = [];
  for (const entry of prepared) {
    const { call, name, content } = entry;
    if (entry.refused || entry.skipped) {
      // The call was not permitted or did not fit this invocation, so it is not
      // part of the answer's successful tool usage.
      if (entry.skipped) pushEvent(state.trace, { kind: "note", note: `${name} skipped for request budget` });
      state.thread.push({
        role: "tool",
        tool_call_id: call.id,
        content,
      });
      continue;
    }
    state.toolsUsed.push(
      entry.ok ? { name, ok: true, args: entry.args || {} } : { name, ok: false, error: entry.error },
    );
    if (entry.ok) noteDigest(state, name, entry.args, content);
    addMapBlock(state, content);
    if (name === "image_search" && entry.ok) {
      collectPhotoBlocks(state, String(entry.args?.query || ""), content);
    }
    if (WEB_SOURCE_TOOLS.has(name)) {
      addSources(state, content);
      appendEvidence(state, content);
    }
    attachEvidenceBrief(state, deps);
    if (entry.run) deps.searchResultFrames(io.send, name, entry.args, content);
    offerPhotographs(state);
    const contextText =
      name === "research" || name === "web_search"
        ? evidenceForContext(cleanEvidence(deps, content || "(no output)"))
        : cleanEvidence(deps, content || "(no output)");
    state.thread.push({
      role: "tool",
      tool_call_id: call.id,
      content: deps.wrapUntrusted(name, contextText),
    });
  }
  io.send({ type: "status", text: "Reasoning…" });
  state.round += 1;
  state.gatherStage = "model";
  return {};
}

/** Server-side ceiling: the client renders cards, but the plan decides them. */
export function sanitizePresentation(text, plan) {
  const kind = plan?.presentation?.kind || "text";
  const defaults = {
    text: [],
    visual: ["place", "gallery"],
    photo: ["place", "gallery"],
    gallery: ["place", "gallery"],
    diagram: ["flow", "architecture", "mermaid"],
    chart: ["chart"],
    map: ["map"],
    flight: ["flight"],
    route: ["transit"],
    transit: ["transit"],
    infographic: ["infographic"],
    image: [],
    document: [],
  };
  const allowed = new Set(Array.isArray(plan?.presentation?.allowedCards) ? plan.presentation.allowedCards : defaults[kind] || []);
  let out = String(text || "").replace(
    /```([A-Za-z][\w-]*)?[^\S\r\n]*\r?\n([\s\S]*?)```/g,
    (block, language, body) => {
      const kind = cardKindForFence(language || "", body);
      return kind && !allowed.has(kind) ? "" : block;
    },
  );
  return out.trim();
}

function presentationNoteFor(plan, state = null) {
  const kind = plan?.presentation?.kind || "text";
  if (kind === "text") {
    return "Use plain Markdown for this answer. Use a short list for steps or options, a table when it makes comparison easier, and headings only when they help the reader scan. Leave out photographs and galleries.";
  }
  if (kind === "visual" || kind === "photo" || kind === "gallery") {
    const available = Boolean(state?.imageCandidates?.length || /https?:\/\/[^\s)"']+\.(?:jpe?g|png|webp)/i.test(state?.evidenceText || ""));
    return available
      ? "Presentation: the user asked for pictures. Choose however many genuinely help — one, several, or a gallery — using the supplied candidates. Do not feel obliged to use every image, and never add an irrelevant or wrong-person photo."
      : "Presentation: the user asked for pictures, but no candidates could be fetched. Say that briefly; do not invent an image URL or gallery.";
  }
  if (kind === "diagram" || kind === "infographic") {
    return `Presentation: the user asked for a ${kind}. Include the planned ${kind === "diagram" ? "flow/architecture" : "infographic"} card and explain it briefly in prose.`;
  }
  if (kind === "chart") return "Presentation: include the planned chart card and state what the numbers mean.";
  if (kind === "map") {
    return state?.mapBlocks?.length
      ? "Presentation: include the supplied map and add only the practical context it cannot show."
      : "Presentation: no map has been supplied. If a map tool is available, call it once for the requested place; otherwise say briefly that the map is unavailable. Never invent coordinates or a map link.";
  }
  if (kind === "image") {
    if (plan?.imageAction === "unsupported") {
      return "Presentation: animation is not supported. Say so briefly; do not generate a different static image or claim an animation was made.";
    }
    const available = Boolean(state?.turn?.generatedImageUrl || state?.toolsUsed?.some((tool) => tool.ok !== false && ["generate_image", "edit_image"].includes(tool.name)));
    return available
      ? "Presentation: the requested generated/edited image is already supplied. Link or show it; do not replace it with stock photography."
      : "Presentation: no generated image exists yet. If an image tool is available, call it once for the requested picture; otherwise say it cannot be produced. Never invent an image URL or substitute a stock photo.";
  }
  if (kind === "document") {
    return state?.document
      ? "Presentation: link the prepared document and summarize it briefly; do not repeat the whole file in chat."
      : "Presentation: no document has been built. If a document tool is available and the attachment is readable, call it once; otherwise say the file cannot be produced. Never invent a download link.";
  }
  if (kind === "flight" || kind === "route") {
    const available = kind === "flight" ? Boolean(state?.flightBlocks?.length) : Boolean(state?.transitBlocks?.length);
    return available
      ? `Presentation: the planned ${kind} card is already drawn above the prose. Do not repeat its fields.`
      : `Presentation: the ${kind} lookup did not produce a card. Say what could not be confirmed; do not invent times, routes, gates or status.`;
  }
  return `Presentation: follow the planned ${kind} card and keep the prose focused on what the card cannot show.`;
}

function proseNoteFor(plan) {
  const prose = plan?.prose || {};
  const depth = prose.depth || (prose.targetWords >= 1200 ? "detailed" : "standard");
  const lines = [
    `Answer depth: ${depth}.`,
    "Follow the order the user requested. Otherwise lead with the answer or recommendation. Address every distinct request, then stop. Explain the reasons, trade-offs, or examples that matter to this question. Avoid a generic introduction, repeated summary, or filler.",
    "Honor explicit counts of paragraphs, bullets, or sections. Put any requested conclusion inside that structure and do not append extra paragraphs. When a user requests a specific edit, preserve the unaffected wording and formatting. Apply explicit corrections from the current turn and carry over the details the user did not change.",
  ];
  if (prose.singleSentence) lines.push("Use exactly one sentence with no heading or list.");
  if (depth === "concise") lines.push("Keep the answer brief while preserving essential qualifications.");
  if (depth === "detailed" || depth === "exhaustive") {
    const coverage = prose.coverage || prose.structure || [];
    if (coverage.length) lines.push(`Develop the relevant parts: ${coverage.join(", ")}. Use headings that fit the subject.`);
  }
  if (plan?.longForm === "story") {
    lines.push("Tell the plot chronologically through the ending, including important reversals and the fate of the major characters. A trailer or marketing premise cannot establish the middle or the ending. If no source covers a requested part, say which part you could not establish.");
  } else if (plan?.longForm === "background") {
    lines.push("Write this as a clear background briefing for someone new to the subject: connect the stories, explain causes and character roles, give a compact chronology, and distinguish myth from history. Do not discuss film adaptations unless asked, and do not turn source coverage into a section of the answer.");
  }
  if (plan?.longForm === "advisory") {
    lines.push("For every named option, explain what it does, its cost, constraints and fit for this reader before giving a recommendation.");
  }
  return lines.join(" ");
}

/** Final-writer prompt, built once in outer scope so corrections can reuse it. */
function buildWriterSystem(state, turn, deps, { writerProvider, briefPlan, cardNote = "" } = {}) {
  let assessment;
  try {
    assessment = deps.assessEvidence(state.plan?.evidence, evidenceSources(state));
  } catch {
    assessment = null;
  }
  if (state.evidenceAssessment?.conflicts?.length && assessment) {
    assessment.conflicts = state.evidenceAssessment.conflicts;
  }
  state.evidenceAssessment = assessment;
  let brief = "";
  try {
    brief = deps.evidenceBrief(state.plan?.evidence, state.evidenceAssessment);
  } catch {
    brief = "";
  }
  const uncovered = Object.entries(state.researchCoverage || {}).filter(([, read]) => !read).map(([topic]) => topic);
  const coverageNote = uncovered.length
    ? `\nThe research could not read pages for ${uncovered.length} planned search topic(s). Use supplied evidence where it addresses the request and state which parts could not be established.`
    : "";
  const evidenceNote = brief ? `\n\n${brief}${coverageNote}` : coverageNote;
  const researchNote = state.researchReview?.length
    ? "Address every item in the research review supplied with the sources. Keep each recommendation and trade-off concise, and omit optional sections unless the user requests depth. Use its excerpts to support the answer. If an item lacks support, answer only what the evidence establishes and name the remaining uncertainty without reciting the review."
    : "";
  const briefContract = !briefPlan
    ? ""
    : typeof deps.briefSectionSystem === "function"
      ? `\n\n${deps.briefSectionSystem(briefPlan)}`
      : typeof deps.briefNote === "function"
        ? `\n\n${deps.briefNote(briefPlan)}`
        : "";
  const depth = state.plan?.prose?.depth || "standard";
  const compactNote =
    state.routed?.answerFrom === "conversation" &&
    !briefPlan &&
    !["detailed", "exhaustive"].includes(depth) &&
    !state.plan?.longForm
      ? "\n\nThis recalls or summarizes material already in the conversation. Keep it compact and useful; do not announce a search or pad it into an essay."
      : "";
  const writerNoTools = state.routed?.noTools === true || state.plan?.intent === "form";
  const citationNote =
    citationNoteFor(state) ||
    (turn.nativeSearch && !writerNoTools
      ? "\n\nCite facts from the web search with small [n] markers in the order the results are returned. Do not paste raw URLs or add a Sources section; the engine appends the numbered list."
      : "");
  if (citationNote) pushEvent(state.trace, { kind: "note", note: `citation list: ${state.sources.length} sources` });
  const shapeNote = `\n\n${proseNoteFor(state.plan)}`;
  const presentationNote = `\n\n${presentationNoteFor(state.plan, state)}`;
  const evidenceRequirement =
    state.plan?.evidence?.required && !state.plan?.evidence?.selfEvident
      ? "\n\nGround checkable claims in the supplied evidence and cite them. If evidence is missing or contradictory, say so plainly."
      : "";
  const hint = routeHintFor(state, turn);
  const routeHint = hint ? `\n\n${hint}` : "";
  const writerToolPolicy = writerNoTools
    ? state.routed?.audit?.decision === "supplied_evidence_only"
      ? "\n\nUse only the evidence the user supplied. Flag gaps or conflicts and keep the requested order. Do not call tools or add outside facts."
      : "\n\nThis turn is a form or policy no-tools answer. Write from the conversation, any supplied photos, and established knowledge. Do not call or announce any tool."
    : turn.nativeSearch
      ? "\n\nUse the provider's web search first, then write the answer from its results. Follow the presentation instructions below."
      : turn.useTools && writerProvider !== "groq"
      ? "\n\nWrite the final answer now from the gathered evidence. You may call a provided tool only for a material evidence gap; otherwise call no tool. Markdown structure and planned cards are allowed. Never emit tool-call XML or a code block as a substitute for prose."
      : turn.useTools
        ? "\n\nWrite the final answer now from the gathered evidence. This writer has no tools; do not announce or invent a lookup. Markdown structure and planned cards are allowed."
        : "\n\nExternal tools are off. Write the answer from the conversation and established knowledge; qualify facts that cannot be checked.";
  const toolGuide =
    turn.useTools && !writerNoTools && !turn.nativeSearch && writerProvider !== "groq"
      ? `\n\n${deps.toolInstructions(turn.groups, { imageReady: Boolean(turn.generatedImageUrl) })}`
      : "";
  const base = writerProvider === "groq"
    ? turn.contextText || ""
    : [turn.contextText || "", turn.systemText || ""].filter(Boolean).join("\n\n");
  return [
    shapeNote,
    turn.imageCount || turn.photoInput === "unavailable" ? PHOTO_GUIDANCE : "",
    turn.photoInput === "pixels" && (turn.photoReferences || turn.question?.images)?.length ? PHOTO_ANNOTATION_GUIDANCE : "",
    presentationNote,
    evidenceRequirement,
    researchNote,
    base,
    toolGuide,
    cardNote,
    writerToolPolicy,
    routeHint,
    briefContract,
    compactNote,
    evidenceNote,
    citationNote,
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function canReviewPlannedResearch(state) {
  const turn = state.turn;
  return (state.plan?.researchRequirements?.length || 0) >= 2 && turn.useTools && !turn.nativeSearch &&
    !turn.fastRequested && !state.routed?.noTools && state.plan?.evidence?.required &&
    turn.groups?.web === true &&
    !(state.plan.tools?.deny || []).includes("research") &&
    (state.plan.steps || []).some(({ tool }) => tool === "research");
}

async function reviewResearchBeforeWriting(state, io, deps) {
  const turn = state.turn;
  if (!canReviewPlannedResearch(state) || state.researchReviewDone) return writeStep(state, io, deps);
  const requirements = state.plan.researchRequirements;

  const signal = optionalTurnDeadlineSignal(state, io);
  if (!signal || state.subrequests + 4 > state.limits.subrequests || Date.now() > state.deadlineAt - 20_000) {
    state.researchReviewDone = true;
    pushEvent(state.trace, { kind: "note", note: "research coverage check skipped for budget" });
    return writeStep(state, io, deps);
  }

  // The lookup and the audit can run in separate alarms on Workers Free. Only
  // the original plan can supply the query. Evidence and model output cannot.
  if (state.pendingResearchGap) {
    const { query, label } = state.pendingResearchGap;
    state.pendingResearchGap = null;
    const args = { query, focus: label, pages: 1, targeted: true };
    const count = state.counts.web_search || 0;
    const cost = deps.toolCost("research", args);
    if (count < state.limits.search && state.executed < state.limits.calls &&
        state.subrequests + cost <= state.limits.subrequests - 4) {
      io.send({ type: "status", text: "Checking a missing detail…" });
      state.subrequests += cost;
      state.counts.web_search = count + 1;
      state.executed += 1;
      state.toolCallsUsed = state.executed;
      const start = Date.now();
      try {
        const text = await deps.executeTool(io.env, "research", args, {
          webProvider: turn.webProvider,
          conversationId: turn.conversation.id,
          onTrace: traceHook(state),
        });
        appendEvidence(state, text);
        addSources(state, text);
        noteDigest(state, "research", args, text);
        state.toolsUsed.push({ name: "research", ok: true, args });
        state.thread.push({
          role: "user",
          content: deps.wrapUntrusted("research", evidenceForContext(cleanEvidence(deps, text))),
        });
        attachEvidenceBrief(state, deps);
        deps.searchResultFrames(io.send, "research", args, text);
      } catch (error) {
        state.toolsUsed.push({ name: "research", ok: false, error: String(error?.message || error) });
      } finally {
        state.stageMs.tools += Date.now() - start;
      }
      return {};
    }
    state.researchReviewDone = true;
    return writeStep(state, io, deps);
  }

  const pages = researchPages(state.evidenceText).filter((page) =>
    !page.text.includes("[This page could not be rendered"),
  ).slice(0, 8).map(({ url, text }) => ({
    url,
    text: text.length > 2200 ? `${text.slice(0, 1450)}\n[excerpt break]\n${text.slice(-700)}` : text,
  }));
  let review = pages.length ? null : requirements.map((item) => ({ ...item, evidence: null }));
  if (pages.length > 0) {
    io.send({ type: "status", text: "Checking coverage of your question…" });
    const started = Date.now();
    try {
      const result = await deps.callProvider({
        ...researchReviewPrompt(turn.question.content, requirements, pages),
        purpose: "research-evidence",
        provider: turn.provider,
        model: turn.researchModel || turn.modelForTurn,
        key: state.key,
        conversationId: turn.conversation.id,
        reasoningEffort: "none",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      addUsage(state, result.usage);
      review = validateResearchReview(result.text, requirements, pages);
    } catch {
      pushEvent(state.trace, { kind: "note", note: "research coverage check unavailable" });
    } finally {
      state.stageMs.model += Date.now() - started;
    }
  }
  if (review) state.researchReview = review;
  const gap = review?.find(({ evidence }) => !evidence);
  if (gap && !state.researchRepairAttempted) {
    state.researchRepairAttempted = true;
    state.pendingResearchGap = gap;
  } else {
    state.researchReviewDone = true;
  }
  return {};
}

async function writeStep(state, io, deps) {
  const photoReferences = state.turn.photoReferences || state.turn.question?.images || [];
  const canAnnotate = state.turn.photoInput === "pixels" && photoReferences.length > 0;
  const stageResearchAnswer = Boolean(state.researchReview?.length);
  const stageFinalAnswer = canAnnotate || stageResearchAnswer;
  if (stageResearchAnswer) {
    state.thread.push({
      role: "user",
      content: deps.wrapUntrusted("research review", JSON.stringify(state.researchReview.map(({ label, evidence }) => ({
        label,
        source: evidence ? (state.sources.indexOf(evidence.url) + 1 || evidence.url) : null,
        excerpt: evidence?.quote || "",
      })))),
    });
  }
  let displayed = state.streamedText || "";
  const send = io.send;
  io = { ...io, send(event) {
    if (event.type === "reset") displayed = "";
    if (event.type === "delta") displayed += event.text;
    if (!stageFinalAnswer || !["delta", "reset"].includes(event.type)) send(event);
  } };

  const turn = state.turn;
  const provider = turn.provider;
  // The writer can be a different provider from the research rounds: the Groq
  // 120B model is chosen as a writer while the turn itself is Go or DeepSeek.
  const writerProvider = turn.writerProvider || provider;
  // The DO packs the turn without a key, so the Groq key is resolved from the
  // environment rather than carried in state.
  const writerKey =
    writerProvider === "groq"
      ? turn.writerKey || deps.serverKey(io.env, "groq")
      : turn.writerKey || state.key;
  // The routed plan owns the brief (routeStep stores it on state.plan); the
  // turn's budget copy is the fallback for turns that skip routing.
  const briefPlan = state.plan?.brief || turn.plan?.brief || null;
  let sectioned = false;
  // A built document already has its file: the answer is the link, not prose.
  const documentAnswer = state.document
    ? {
        text: `Your ${String(state.document.format).toUpperCase()} is ready: [Download ${state.document.filename}.${state.document.format}](${state.document.url})\n\n${state.document.title}`,
        model: turn.writerModel || turn.modelForTurn,
        provider: turn.provider,
        usage: {},
        finishReason: "stop",
      }
    : null;
  // A brief must be written by the writer (contract + outline + streaming);
  // a draft produced during the tool round would bypass all three.
  let answer = documentAnswer || (briefPlan ? null : state.answer);
  let firstToken = false;
  const stall = io.stall
    ? setTimeout(() => {
        if (!firstToken) io.send({ type: "status", text: "Reasoning through this…" });
      }, 12000)
    : null;
  const markFirst = () => {
    firstToken = true;
    if (stall) clearTimeout(stall);
    if (!stageFinalAnswer && !state.firstDeltaMs) state.firstDeltaMs = Date.now() - state.startedAt;
  };
  // The card leads: emit it before the model's first token so the reader sees
  // the flight or the route immediately, not after a page of prose.
  if (!state.cardPrefix && !state.streamedText) {
    const prefix = leadingCards(state);
    if (prefix) {
      state.cardPrefix = prefix;
      state.streamedText += prefix;
      io.send({ type: "delta", text: prefix });
    }
  }
  /**
   * Reveal a finished answer at reading speed.
   *
   * A model call that returns the whole answer at once (a tool round that ends
   * in prose, or a gateway that buffers) would otherwise appear as one block.
   * Pacing the same bytes gives the reader the same signal a token stream does,
   * without pretending the text is still being generated.
   */
  const revealText = async (text) => {
    const value = String(text || "");
    if (!value) return;
    const size = 28;
    const chunks = Math.ceil(value.length / size);
    // About twelve seconds at most, after which the rest is sent at once.
    const delay = Math.max(0, Math.min(14, Math.round(12000 / Math.max(1, chunks))));
    for (let index = 0; index < value.length; index += size) {
      const piece = value.slice(index, index + size);
      state.streamedText += piece;
      io.send({ type: "delta", text: piece });
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  };
  const streamFilter = deps.createStreamFilter();
  const sendDelta = (text) => {
    const shown = streamFilter.push(text);
    if (shown) {
      state.streamedText += shown;
      io.send({ type: "delta", text: shown });
    }
  };
  // The writer contract is outer-scope: every correction and continuation uses
  // the same system, and no path can silently fall back to the gather prompt.
  const cardNote = state.flightBlocks?.length
    ? "A flight card with the flight number, status, times, terminals, gates and live position is already drawn ABOVE your text. Do not repeat any of those facts, and do not rebuild the flight in a table. Write at most 40 words, in two sentences: what changed, and what the reader should do."
    : state.transitBlocks?.length
      ? "A route card with every leg, line, fare and duration is already drawn ABOVE your text. Do not repeat the legs, the lines, the fare or the total time. Write at most 25 words, one sentence, and only if it adds what the card cannot show, such as which exit to use."
      : "";
  let writerSystem = buildWriterSystem(state, turn, deps, { writerProvider, briefPlan, cardNote });

  try {
    if (answer) {
      // Reveal the finished text in small pieces; a single huge delta reads as
      // a wall and gives no sign that anything is happening.
      if (!answer.streamed) {
        await revealText(answer.text);
      }
    } else {
      const writeStartedAt = Date.now();
      if (briefPlan && typeof deps.briefSectionPrompt === "function") {
        // One call per section: the reader sees the bottom line in seconds,
        // then each section as it finishes, instead of one silent block.
        const pieces = [];
        let last = null;
        for (const title of briefPlan.outline || []) {
          if (Date.now() > state.deadlineAt - 45_000) break;
          const previous = pieces.join("\n\n");
          if (pieces.length > 0) sendDelta("\n\n");
          const startedPart = Date.now();
          let part;
          try {
            part = await deps.streamProvider({
              provider: writerProvider,
              model: turn.writerModel || turn.modelForTurn,
              messages: [
                ...state.thread,
                ...(previous ? [{ role: "assistant", content: previous }] : []),
                { role: "user", content: deps.briefSectionPrompt(briefPlan, title, previous) },
              ],
              systemPrompt: writerSystem,
              key: writerKey,
              conversationId: turn.conversation.id,
              reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
              signal: io.signal,
              fallback: deps.fallbackFor(io.env, writerProvider),
              onDelta: (text) => {
                markFirst();
                sendDelta(text);
              },
              onReasoning: (text) => io.send({ type: "reasoning", text }),
            });
          } catch (error) {
            if (!pieces.length) throw error;
            state.incomplete = true;
            break;
          }
          state.stageMs.model += Date.now() - startedPart;
          addUsage(state, part.usage);
          const body = String(part.text || "").trim();
          if (!body) continue;
          if (part.finishReason === "length") state.incomplete = true;
          last = part;
          const heading = new RegExp(
            `^#{1,3}\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
            "i",
          );
          pieces.push(heading.test(body) ? body : `## ${title}\n\n${body}`);
        }
        answer = { ...(last || {}), text: pieces.join("\n\n") };
        sectioned = pieces.length > 0;
      } else {
      // The writer can call tools too. When it notices a gap mid answer it asks
      // for the lookup, the engine runs it, and the same conversation continues
      // with the result in context.
      const writerTools =
        state.routed?.noTools || state.plan?.intent === "form" || state.routed?.answerFrom === "conversation"
          ? []
          : toolsForRound(state, turn.tools);
      const writeOnce = () =>
        deps.streamProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: state.thread,
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: stageResearchAnswer && turn.plan?.effort === "auto" &&
            !["detailed", "exhaustive"].includes(state.plan?.prose?.depth)
            ? "none"
            : deps.effortForRound(turn.plan, {
            toolRan: state.toolsUsed.length > 0,
            depth: state.plan?.prose?.depth,
            researchItems: state.plan?.researchRequirements?.length,
          }),
          ...(writerProvider !== "groq" && writerTools.length > 0 ? { tools: writerTools, toolChoice: "auto" } : {}),
          nativeSearch: turn.nativeSearch && !(state.routed?.noTools || state.plan?.intent === "form"),
          // Deep Think in Direct mode is Deep Thinking Search: search, open
          // pages and read them across reasoning steps, not one search pass.
          deepSearch:
            turn.nativeSearch === true && (turn.reasoningMode === "high" || turn.reasoningMode === "max"),
          onSearch: (query, results) => {
            const content = results
              .map((entry, index) => `${index + 1}. ${entry.title || entry.url}\n${entry.url}\n${entry.snippet}`)
              .join("\n\n");
            if (content.trim()) deps.searchResultFrames(io.send, "web_search", { query }, content);
            state.counts.web_search += 1;
            appendEvidence(state, content);
            addSources(state, content, 12);
            state.toolsUsed.push({ name: "web_search", ok: true, args: { query } });
            noteDigest(state, "web_search", { query }, content);
          },
          firstTokenFallbackMs: turn.fastRequested ? 20_000 : 0,
          signal: io.signal,
          fallback: deps.fallbackFor(io.env, writerProvider),
          onDelta: (text) => {
            markFirst();
            sendDelta(text);
          },
          onReasoning: (text) => io.send({ type: "reasoning", text }),
        });
      answer = await writeOnce();
      state.stageMs.model += Date.now() - writeStartedAt;
      addUsage(state, answer.usage);

      // Gap rounds: the writer asked for a tool instead of finishing. Run it,
      // put the result in the same thread, and let it continue. Two extra
      // rounds cover a missing figure and a follow-up read.
      let gapRounds = 0;
      while (
        Array.isArray(answer.toolCalls) &&
        answer.toolCalls.length > 0 &&
        gapRounds < 2 &&
        Date.now() < state.deadlineAt - 30_000
      ) {
        gapRounds += 1;
        state.thread.push({
          role: "assistant",
          content: answer.text || null,
          tool_calls: answer.toolCalls,
        });
        let researchRan = false;
        for (const call of answer.toolCalls) {
          const name = String(call?.function?.name || "");
          let args = {};
          try {
            args = JSON.parse(call?.function?.arguments || "{}");
          } catch {
            args = {};
          }
          const permitted = new Set(state.allowed || []);
          if (!permitted.has(name) || (name === "image_search" && state.photoStarted)) {
            state.thread.push({
              role: "tool",
              tool_call_id: call?.id || `call-${gapRounds}-${state.toolsUsed.length}`,
              content: `The ${name} tool is not enabled for this answer's presentation plan. Use the evidence already gathered.`,
            });
            continue;
          }
          if (name === "research" || name === "web_search") {
            const thorough = turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max";
            args = {
              ...args,
              objective: args.objective || String(turn.question.content || "").slice(0, 300),
              pages: Number(args.pages) > 0 ? Math.min(Number(args.pages), 5) : thorough ? 5 : 3,
              deep: thorough,
            };
          }
          const thorough = turn.deepResearch === true || turn.reasoningMode === "high" || turn.reasoningMode === "max";
          const cost = deps.toolCost(name, { deep: thorough, pages: args.pages, queries: args.queries });
          const signature = typeof deps.toolSignature === "function" ? deps.toolSignature(call) : `${name}:${JSON.stringify(args)}`;
          const withinBudget =
            state.subrequests + cost <= state.limits.subrequests - 2 &&
            state.executed < state.limits.calls &&
            !state.seen.includes(signature) &&
            !(name === "research" && researchRan);
          if (!withinBudget) {
            state.thread.push({
              role: "tool",
              tool_call_id: call?.id || `call-${gapRounds}-${state.toolsUsed.length}`,
              content: "This step's request budget is used. Use the evidence already gathered and write the answer without another lookup.",
            });
            continue;
          }
          state.subrequests += cost;
          state.executed += 1;
          state.toolCallsUsed = state.executed;
          state.seen.push(signature);
          if (name === "research") researchRan = true;
          if (name === "image_search") state.photoStarted = true;
          io.send({ type: "status", text: deps.TOOL_STATUS[name] || "Working…" });
          let content = "";
          let ok = true;
          try {
            content = await deps.executeTool(io.env, name, args, {
              webProvider: turn.webProvider,
              conversationId: turn.conversation.id,
              platform: String(turn.body?.platform || ""),
              deep: thorough,
              unreadableAttachment: turn.unreadableAttachment,
              saveMemory: (toolArgs) => deps.saveMemoryTool(io.env, state.owner, toolArgs),
              recallMemory: (toolArgs) => deps.recallMemories(io.env, state.owner, toolArgs),
              onTrace: traceHook(state),
            });
          } catch (error) {
            ok = false;
            content = `The ${name} tool failed: ${error instanceof Error ? error.message : String(error)}. Say so plainly; do not work around it silently.`;
          }
          state.toolsUsed.push({ name, ok, ...(ok ? { args } : {}) });
          if (ok) noteDigest(state, name, args, content);
          addMapBlock(state, content);
          if (name === "research" || name === "web_search") state.counts.web_search += 1;
          if (name === "read_url") state.counts.read_url += 1;
          if (name === "image_search") {
            state.counts.image_search += 1;
            if (ok) collectPhotoBlocks(state, String(args.query || ""), content);
          }
          if (name === "show_map") state.counts.show_map += 1;
          if (WEB_SOURCE_TOOLS.has(name)) {
            addSources(state, content);
            // The page text is what the citation checker compares against;
            // a gap-round search used to add the links but not the text.
            appendEvidence(state, content);
          }
          const contextText =
            name === "research" || name === "web_search"
              ? evidenceForContext(cleanEvidence(deps, content || "(no output)"))
              : cleanEvidence(deps, content || "(no output)");
          state.thread.push({
            role: "tool",
            tool_call_id: call?.id || `call-${gapRounds}-${state.toolsUsed.length}`,
            content: deps.wrapUntrusted(name, contextText),
          });
        }
        // A gap round may add pages and change the numbered citation list.
        // Rebuild the writer contract before asking for the final prose.
        writerSystem = buildWriterSystem(state, turn, deps, { writerProvider, briefPlan, cardNote });
        offerPhotographs(state);
        // The prose before a tool call is a preamble ("let me check the
        // figures"), not the answer. Merging it with the answer produced two
        // answers in one bubble — and therefore two "Answered in" footers.
        if (String(answer.text || "").trim()) {
          io.send({ type: "reset" });
          state.streamedText = state.cardPrefix || "";
          if (state.cardPrefix) io.send({ type: "delta", text: state.cardPrefix });
        }
        const partStarted = Date.now();
        const part = await writeOnce();
        state.stageMs.model += Date.now() - partStarted;
        addUsage(state, part.usage);
        answer = { ...part, text: String(part.text || "") };
      }
      // If two tool rounds produced no prose, ask once more with no tools: a
      // turn that built a file must still tell the reader where it is.
      if (!String(answer.text || "").trim()) {
        const finalStarted = Date.now();
        const final = await deps.streamProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [
            ...state.thread,
            {
              role: "user",
              content:
                "Write the final answer now, in plain prose. If a file was created, give its markdown download link and one sentence about it. Do not call any more tools.",
            },
          ],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
          signal: io.signal,
          fallback: deps.fallbackFor(io.env, writerProvider),
          onDelta: (text) => {
            markFirst();
            sendDelta(text);
          },
          onReasoning: (text) => io.send({ type: "reasoning", text }),
        });
        state.stageMs.model += Date.now() - finalStarted;
        addUsage(state, final.usage);
        answer = final;
      }

      let continuations = 0;
      // Only a reported length cut gets a continuation. A missing finish_reason
      // used to trigger one too, and the model often restarted the answer; the
      // engine then concatenated two complete copies.
      // The free Groq tier needs a minute between parts, so an exhaustive
      // answer arrives in more, shorter continuations. Other providers keep
      // the two they had.
      const continuationLimit = writerProvider === "groq" ? 4 : 2;
      while (
        answer.finishReason === "length" &&
        continuations < continuationLimit &&
        Date.now() < state.deadlineAt - 20_000
      ) {
        continuations += 1;
        const partial = answer.text;
        const moreStartedAt = Date.now();
        let more;
        try {
          more = await deps.streamProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [
            ...state.thread,
            {
              role: "assistant",
              content: partial,
              ...(answer.reasoning ? { reasoning_content: answer.reasoning } : {}),
            },
            {
              role: "user",
              content:
                "Continue the answer from the exact point it stopped. Do not repeat any text already written, do not add a preamble, and do not restart the answer.",
            },
          ],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
          signal: io.signal,
          fallback: deps.fallbackFor(io.env, writerProvider),
          onDelta: (text) => {
            markFirst();
            sendDelta(text);
          },
            onReasoning: (text) => io.send({ type: "reasoning", text }),
          });
        } catch (error) {
          // A rate-limited continuation must not discard the parts already
          // written: keep them and finish the answer.
          console.log(
            "continuation stopped:",
            error instanceof Error ? error.message : String(error),
          );
          break;
        }
        state.stageMs.model += Date.now() - moreStartedAt;
        addUsage(state, more.usage);
        if (!more.text.trim()) break;
        const joined = partial + more.text;
        const merged = mergeContinuation(partial, more.text);
        answer = { ...more, text: merged };
        if (merged !== joined) {
          // The model repeated itself. Replace the bubble rather than showing
          // the answer twice.
          state.streamedText = merged;
          io.send({ type: "reset" });
          io.send({ type: "delta", text: merged });
        }
      }
      }

      // What the filter held back can be ordinary text: release it now.
      const tail = streamFilter.flush();
      if (tail) {
        state.streamedText += tail;
        io.send({ type: "delta", text: tail });
      }

      let cleaned = deps.stripToolText(deps.withMapBlock(`${state.cardPrefix || ""}${answer.text}`, state.mapBlocks, state.flightBlocks, state.specBlocks, state.transitBlocks));
      if (!cleaned) {
        // Markup only, or a "Let me…" that is not an answer. One plain retry,
        // and the client replaces what it streamed rather than appending.
        const retryStartedAt = Date.now();
        const retry = await deps.callProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [...state.thread, { role: "user", content: deps.ANSWER_NOW_PROMPT }],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
          fallback: deps.fallbackFor(io.env, writerProvider),
          signal: io.signal,
        });
        state.stageMs.model += Date.now() - retryStartedAt;
        addUsage(state, retry.usage);
        const again = deps.stripToolText(retry.text);
        if (again) {
          cleaned = again;
          io.send({ type: "reset" });
          io.send({ type: "delta", text: cleaned });
          answer = { ...retry, text: cleaned };
        }
      }
      if (!cleaned) throw new Error("The model did not produce an answer.");
      answer.text = deps.stripInstructionEcho ? deps.stripInstructionEcho(cleaned) : cleaned;
    }

    /**
     * One search, one revision, then replace the bubble.
     *
     * Used when an answer claims a search that never ran, and when a turn the
     * evidence policy called checkable arrives with no source at all. Bounded
     * by the turn budget: when the check cannot run, the footer says so rather
     * than the answer pretending it was verified.
     */
    const reviseWithSearch = async ({ query, pages: wantedPages, instruction }) => {
      const canSearch =
        turn.useTools === true &&
        turn.nativeSearch !== true &&
        state.routed?.noTools !== true &&
        state.plan?.intent !== "form" &&
        turn.groups?.web === true &&
        (turn.tools || []).some((tool) => ["research", "web_search"].includes(tool.function?.name)) &&
        state.counts.web_search < state.limits.search &&
        Date.now() < state.deadlineAt - 30_000;
      if (!canSearch) return "";
      const asked = String(query || "").slice(0, 300);
      const pages = Number(wantedPages) > 0 ? Math.min(6, Number(wantedPages)) : 3;
      const cost = deps.toolCost("research", { deep: false, pages });
      const signature = typeof deps.toolSignature === "function"
        ? deps.toolSignature({ function: { name: "research", arguments: JSON.stringify({ query: asked }) } })
        : `research:${asked}`;
      if (
        state.subrequests + cost > state.limits.subrequests - (io.stepped === true ? 3 : 4) ||
        state.executed >= state.limits.calls ||
        state.seen.includes(signature)
      ) return "";
      state.subrequests += cost;
      state.executed += 1;
      state.toolCallsUsed = state.executed;
      state.seen.push(signature);
      try {
        const found = await deps.executeTool(
          io.env,
          "research",
          { query: asked, pages: pages || 2 },
          {
            webProvider: turn.webProvider,
            conversationId: turn.conversation.id,
            deep: false,
            onTrace: traceHook(state),
          },
        );
        const text = String(found || "").trim();
        if (!text) return "";
        state.counts.web_search += 1;
        appendEvidence(state, text);
        state.toolsUsed.push({ name: "research", ok: true, args: { query: asked } });
        try {
          addSources(state, text);
        } catch {
          // Source extraction is best effort; the evidence is still in context.
        }
        writerSystem = buildWriterSystem(state, turn, deps, { writerProvider, briefPlan, cardNote });
        const fixedStartedAt = Date.now();
        const fixed = await deps.callProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [
            ...state.thread,
            { role: "assistant", content: answer.text },
            { role: "user", content: `${instruction}\n\n${deps.wrapUntrusted("research", evidenceForContext(text))}` },
          ],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: true }),
          fallback: deps.fallbackFor(io.env, writerProvider),
          signal: io.signal,
        });
        state.stageMs.model += Date.now() - fixedStartedAt;
        addUsage(state, fixed.usage);
        const again = deps.stripToolText(String(fixed.text || "").trim());
        return again ? (deps.stripInstructionEcho ? deps.stripInstructionEcho(again) : again) : "";
      } catch {
        // A failed correction leaves the footer below.
        return "";
      }
    };

    /**
     * Revise an answer against evidence already in hand, without searching.
     *
     * Used when the claim verifier finds a contradiction and the answer has no
     * cards or sections to lose. Bounded like the search correction: one call,
     * and the caller keeps the caveat when it returns nothing.
     */
    const reviseAnswer = async ({ body, instruction, evidence }) => {
      try {
        const startedAt = Date.now();
        const fixed = await deps.callProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [
            ...state.thread,
            { role: "assistant", content: body },
            {
              role: "user",
              content: `${instruction}\n\n${deps.wrapUntrusted("revision evidence", evidence, 4000)}`,
            },
          ],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: true }),
          fallback: deps.fallbackFor(io.env, writerProvider),
          signal: io.signal,
        });
        state.stageMs.model += Date.now() - startedAt;
        addUsage(state, fixed.usage);
        const again = deps.stripToolText(String(fixed.text || "").trim());
        return again ? (deps.stripInstructionEcho ? deps.stripInstructionEcho(again) : again) : "";
      } catch {
        return "";
      }
    };

    // A search that never ran cannot be claimed. Detection is deterministic;
    // the correction is one bounded check and one revision when the budget
    // allows, and an honest label when it does not.
    if (
      typeof deps.claimsUnrunSearch === "function" &&
      deps.claimsUnrunSearch(answer.text, state.toolsUsed)
    ) {
      pushEvent(state.trace, { kind: "note", note: "answer claimed a search that did not run" });
      const revised = await reviseWithSearch({
        query: turn.question.content,
        pages: 2,
        instruction:
          "A web search has now been run. Rewrite the answer using it. Do not claim any search beyond this one, and do not say a search found nothing unless the evidence really contains nothing.",
      });
      if (revised) {
        answer = { ...answer, text: revised };
        io.send({ type: "reset" });
        io.send({ type: "delta", text: revised });
      } else {
        state.phantomSearchUncorrected = true;
      }
    }

    // The evidence contract, checked afterwards.
    //
    // The classifier may say an answer is checkable, but the engine no longer
    // searches behind the writer's back: the writer has the thread, the tools
    // and the requirement, and decides. If it answers anyway with no source at
    // all, this runs the check once and asks for one revision — never a silent
    // unchecked answer presented as verified.
    if (
      turn.useTools === true &&
      state.plan?.evidence?.required &&
      !state.plan?.evidence?.selfEvident &&
      !state.correctedForEvidence &&
      state.sources.length === 0 &&
      state.counts.web_search === 0 &&
      !state.toolsUsed.some(
        (tool) => tool.ok !== false && /^gmail_|^calendar_|^(research|web_search|read_url|firecrawl)$/.test(tool.name),
      )
    ) {
      state.correctedForEvidence = true;
      pushEvent(state.trace, { kind: "note", note: "answer had no source; one correction ran" });
      const revised = await reviseWithSearch({
        query: turn.question.content,
        pages: state.plan.evidence.mode === "current" ? 2 : 3,
        instruction:
          "This answer needed a source and was written without one. A search has now been run. Rewrite the answer using the evidence: keep what it supports, drop or qualify what it does not, and do not invent citations.",
      });
      if (revised) {
        answer = { ...answer, text: revised };
        io.send({ type: "reset" });
        io.send({ type: "delta", text: revised });
      } else {
        state.evidenceUnchecked = state.sources.length === 0;
        state.evidenceRewriteFailed = state.sources.length > 0;
      }
    }

    // A brief is checked for coverage, not for length: sections the writer
    // skipped are asked for once, and the closing questions are added if it
    // forgot them. Both go on the same answer, before the sources.
    if (briefPlan) {
      // A sectioned brief already asked for every section one at a time. Running
      // the coverage pass on top of it made the model write the brief again, so
      // it is only for the single-call path.
      let missing =
        !sectioned && typeof deps.missingSections === "function"
          ? deps.missingSections(answer.text, briefPlan.outline)
          : [];
      if (missing.length > 0 && Date.now() < state.deadlineAt - 60_000) {
        state.streamedText += "\n\n";
        io.send({ type: "delta", text: "\n\n" });
        const moreStartedAt = Date.now();
        try {
          const more = await deps.streamProvider({
            provider: writerProvider,
            model: turn.writerModel || turn.modelForTurn,
            messages: [
              ...state.thread,
              { role: "assistant", content: answer.text },
              { role: "user", content: deps.topUpPrompt(missing) },
            ],
            systemPrompt: writerSystem,
            key: writerKey,
            conversationId: turn.conversation.id,
            reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
            signal: io.signal,
            fallback: deps.fallbackFor(io.env, writerProvider),
            onDelta: (text) => {
              markFirst();
              sendDelta(text);
            },
            onReasoning: (text) => io.send({ type: "reasoning", text }),
          });
          state.stageMs.model += Date.now() - moreStartedAt;
          addUsage(state, more.usage);
          if (more.text.trim()) {
            answer.text = `${answer.text}\n\n${more.text.trim()}`;
            state.streamedText += more.text;
          }
        } catch {
          // A coverage top-up that fails must not lose the brief already written.
        }
        missing = deps.missingSections(answer.text, briefPlan.outline);
        if (missing.length > 0) {
          console.log("brief coverage:", missing.join(", "));
        }
      }
      // Coverage is not the same as substance: a brief can mention every
      // section in one sentence each. One deepening pass when the answer is
      // far short of the target, still inside the deadline.
      const wordCount = (value) => String(value || "").split(/\s+/).filter(Boolean).length;
      if (
        !sectioned &&
        wordCount(answer.text) < briefPlan.targetWords * 0.55 &&
        Date.now() < state.deadlineAt - 90_000
      ) {
        state.streamedText += "\n\n";
        io.send({ type: "delta", text: "\n\n" });
        const deepStartedAt = Date.now();
        try {
          const deeper = await deps.streamProvider({
            provider: writerProvider,
            model: turn.writerModel || turn.modelForTurn,
            messages: [
              ...state.thread,
              { role: "assistant", content: answer.text },
              {
                role: "user",
                content:
                  "The brief above is thinner than it needs to be. Deepen every section with the specifics that make it usable: named sources, numbers with their basis, ranges instead of single figures, and the exact words to use where the question asks how to present something. Keep the same headings, do not repeat sentences already written, and do not add a preamble.",
              },
            ],
            systemPrompt: writerSystem,
            key: writerKey,
            conversationId: turn.conversation.id,
            reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
            signal: io.signal,
            fallback: deps.fallbackFor(io.env, writerProvider),
            onDelta: (text) => {
              markFirst();
              sendDelta(text);
            },
            onReasoning: (text) => io.send({ type: "reasoning", text }),
          });
          state.stageMs.model += Date.now() - deepStartedAt;
          addUsage(state, deeper.usage);
          if (deeper.text.trim()) {
            answer.text = `${answer.text}\n\n${deeper.text.trim()}`;
            state.streamedText += deeper.text;
          }
        } catch {
          // Keep what is written.
        }
      }
      if (typeof deps.questionsBlock === "function") {
        const block = deps.questionsBlock(briefPlan, answer.text);
        if (block) {
          answer.text = `${answer.text}${block}`;
          state.streamedText += block;
          io.send({ type: "delta", text: block });
        }
      }
    }

    // The prose floor is a contract, so a plain answer is held to it too.
    //
    // `prose.minWords` is declared by the plan, asserted by assertPlanShape and
    // tested as executable — but only a brief ever had a length pass, so a
    // detailed text answer could ship at a third of its target with no headings
    // and nothing in the turn would notice. One deepening pass, bounded exactly
    // like the brief's: a single call, inside the deadline, and the answer
    // already written is kept if it cannot run.
    const proseMin = Number(state.plan?.prose?.minWords || 0);
    if (
      !briefPlan &&
      !state.deepenedForProse &&
      proseMin > 0 &&
      state.plan?.presentation?.kind === "text" &&
      !state.plan?.prose?.singleSentence &&
      proseWords(answer.text) < proseMin &&
      Date.now() < state.deadlineAt - 90_000
    ) {
      state.deepenedForProse = true;
      pushEvent(state.trace, {
        kind: "note",
        note: `answer was ${proseWords(answer.text)} words of a ${proseMin}-word floor; one deepening pass ran`,
      });
      const deeperStartedAt = Date.now();
      try {
        const coverage = state.plan?.prose?.coverage || state.plan?.prose?.structure || [];
        // Not streamed: the rewrite is only shown once it is known to be longer
        // than what the reader already has.
        const deeper = await deps.callProvider({
          provider: writerProvider,
          model: turn.writerModel || turn.modelForTurn,
          messages: [
            ...state.thread,
            { role: "assistant", content: answer.text },
            {
              role: "user",
              content:
                `The answer above is thinner than the question needs: about ${proseWords(answer.text)} words where this answer is planned at roughly ${Number(state.plan?.prose?.targetWords || proseMin)} words.` +
                (coverage.length ? ` Develop these parts: ${coverage.join(", ")}.` : "") +
                " Rewrite the whole answer at that length, under headings that fit the subject. Keep what is already correct, do not repeat sentences already written, do not invent facts or citations, and do not add a preamble or a closing summary.",
            },
          ],
          systemPrompt: writerSystem,
          key: writerKey,
          conversationId: turn.conversation.id,
          reasoningEffort: deps.effortForRound(turn.plan, { toolRan: state.toolsUsed.length > 0, depth: state.plan?.prose?.depth }),
          fallback: deps.fallbackFor(io.env, writerProvider),
          signal: io.signal,
        });
        state.stageMs.model += Date.now() - deeperStartedAt;
        addUsage(state, deeper.usage);
        const raw = deps.stripToolText ? deps.stripToolText(String(deeper.text || "").trim()) : String(deeper.text || "").trim();
        const deeperText = deps.stripInstructionEcho ? deps.stripInstructionEcho(raw) : raw;
        // A rewrite may only replace the answer if it is actually longer: a
        // deepening pass that returns less must not cost the reader anything.
        if (deeperText && proseWords(deeperText) > proseWords(answer.text)) {
          io.send({ type: "reset" });
          io.send({ type: "delta", text: deeperText });
          answer.text = deeperText;
          state.streamedText = deeperText;
        } else {
          pushEvent(state.trace, { kind: "note", note: "deepening pass returned nothing longer; kept the original answer" });
        }
      } catch {
        // A deepening pass that fails must not lose the answer already written.
      }
    }

    // Check the deliverable before exposing it. A repair reuses the evidence
    // already read and runs only for an answerable omission.
    const reviewSignal = stageResearchAnswer ? optionalTurnDeadlineSignal(state, io) : null;
    if (reviewSignal && state.subrequests + 4 <= state.limits.subrequests &&
        Date.now() < state.deadlineAt - 16_000 && state.plan?.presentation?.kind === "text" && !briefPlan) {
      io.send({ type: "status", text: "Checking the full answer…" });
      let missing = null;
      const started = Date.now();
      try {
        const check = await deps.callProvider({
          ...researchDraftPrompt(turn.question.content, state.researchReview, answer.text),
          purpose: "research-draft",
          provider: turn.provider,
          model: turn.researchModel || turn.modelForTurn,
          key: state.key,
          conversationId: turn.conversation.id,
          reasoningEffort: "none",
          signal: AbortSignal.any([reviewSignal, AbortSignal.timeout(10000)]),
        });
        addUsage(state, check.usage);
        missing = missingResearchItems(check.text, state.researchReview);
      } catch {
        // Keep the grounded draft if a checker is unavailable.
      } finally {
        state.stageMs.model += Date.now() - started;
      }
      state.researchDraftMissing = missing?.length ?? null;
      if (missing?.length) {
        const checklist = missing.map(({ label, evidence }) => ({
          label,
          source: evidence ? state.sources.indexOf(evidence.url) + 1 || evidence.url : null,
          excerpt: evidence?.quote || null,
        }));
        const revised = await reviseAnswer({
          body: answer.text,
          instruction: "Revise this answer once. Address each omitted item using the supplied excerpt and cite its source. If an item has no support, state that specific uncertainty. Preserve the useful parts and present one complete answer.",
          evidence: deps.wrapUntrusted("omitted items and evidence", JSON.stringify(checklist)),
        });
        if (revised && !revisionIsUsable(answer.text, revised)) {
          // The rewrite talks about its inputs, lost the draft's citations or
          // shrank away: keep the grounded draft rather than the repair.
          pushEvent(state.trace, { kind: "note", note: "revision rejected as degraded; kept the grounded draft" });
        } else if (revised) {
          answer.text = revised;
          state.researchDraftRepaired = true;
        } else {
          state.incomplete = true;
        }
      }
    }

    answer.text = await deps.materialiseDataUrls(io.env, answer.text);
    if (turn.unreadableAttachment !== true && typeof deps.materialiseDocumentBlocks === "function") {
      const built = await deps.materialiseDocumentBlocks(io.env, answer.text);
      if (built !== answer.text) {
        answer.text = built;
        io.send({ type: "reset" });
        io.send({ type: "delta", text: answer.text });
      }
    }
    // The user asked for a document and the writer answered in prose: still
    // give them the file, built from that prose.
    const wantsDocument =
      state.routed?.tool === "document" || state.plan?.presentation?.kind === "document";
    if (wantsDocument && documentBuildAllowed(turn) && typeof deps.ensureDocumentLink === "function") {
      const withLink = await deps.ensureDocumentLink(
        io.env,
        answer.text,
        state.plan?.presentation?.format || "pdf",
        String(turn.question.content || "Document").slice(0, 90),
      );
      if (withLink !== answer.text) {
        const added = withLink.slice(answer.text.length);
        answer.text = withLink;
        state.streamedText += added;
        io.send({ type: "delta", text: added });
      }
    }
    answer.text = deps.withMapBlock(`${state.cardPrefix || ""}${answer.text}`, state.mapBlocks, state.flightBlocks, state.specBlocks, state.transitBlocks);
    // A card written as ```place {json}``` on one line is inline code to a
    // markdown parser, so the JSON was printed instead of drawn. Repair it in
    // the stored text, then replace the streamed bubble.
    if (deps.normalizeCardFences) {
      const fenced = deps.normalizeCardFences(answer.text);
      if (fenced !== answer.text) {
        answer.text = fenced;
        io.send({ type: "reset" });
        io.send({ type: "delta", text: answer.text });
      }
    }
    // The model can restart mid-answer and leave two complete copies.
    if (typeof deps.collapseRepeatedAnswer === "function") {
      const single = deps.collapseRepeatedAnswer(answer.text);
      if (single !== answer.text) answer.text = single;
    }
    // A researched answer shows where it came from. Inline [n] links are
    // convenient, but the reader also needs the list that says what each
    // number is; it used to be skipped whenever the body had any link.
    if (state.sources.length > 0 && !/\nSources:\n\d+\. /.test(answer.text)) {
      // Numbered, so an inline [3] points at the same line a reader sees.
      // The list must cover every number the answer actually cites: capping it
      // at eight left [9] and [10] in the text with no line to explain them.
      const cited = [...answer.text.matchAll(/\[\[?(\d{1,2})\]?\]/g)]
        .map((match) => Number(match[1]))
        .filter((number) => number > 0);
      const shown = Math.min(state.sources.length, Math.max(8, ...cited));
      const list = state.sources
        .slice(0, shown)
        .map((url, index) => `${index + 1}. [${url}](${markdownUrl(url)})`)
        .join("\n");
      const block = `\n\nSources:\n${list}`;
      answer.text = `${answer.text}${block}`;
      io.send({ type: "delta", text: block });
    }
    if (turn.deepResearch) state.toolsUsed.push({ name: "deep_research", ok: true });

    const succeeded = unique(
      state.toolsUsed.filter((tool) => tool.ok !== false).map((tool) => tool.name),
    );
    const failed = unique(
      state.toolsUsed
        .filter((tool) => tool.ok === false && !succeeded.includes(tool.name))
        .map((tool) => tool.name),
    );
    const answerImages = (answer.text.match(/!\[/g) || []).length;
    const packetImages = (
      state.evidenceText.match(/https?:\/\/[^\s)"']+\.(?:jpe?g|png|webp|gif)/gi) || []
    ).length;

    // The card is the answer; the prose is capped so a card cannot arrive with
    // a page of text under it. A word budget in the prompt is a request, so the
    // guarantee is applied here, with the same reset the markup cleanup uses.

    // Which numeric claims are actually present in the evidence? Recorded for
    // the audit; a number with no support is a signal, not a falsehood.
    if (state.plan?.evidence?.required && typeof deps.checkClaims === "function") {
      // The question is part of the corpus: a figure the user supplied is not
      // an invention, and counting it as unverified was most of the noise.
      state.claimAudit = deps.checkClaims(
        answer.text,
        `${turn.question.content || ""}\n${state.evidenceText}`,
      );
    }

    // Unsupported figures are user-visible, not only audit data. The note is
    // short and disappears from a copy like the rest of the chrome.
    // The unsupported figures are recorded, not printed. A note in the answer
    // body ("2 figures could not be found: 1.48, 3.4") is copied into whatever
    // the reader pastes, and it tells them nothing they can act on. The audit
    // lives in the trace; the answer stays the answer.
    // `state.claimAudit.unsupported` is what `trace.sh` reports.

    // Semantic claim verification, only where a wrong claim is costly and only
    // when evidence was required. A contradiction gets one correction against
    // the same evidence; if that cannot run, a visible caveat. Either way every
    // verdict goes into the audit.
    if (
      state.plan?.evidence?.required &&
      ["reputation", "verification", "decision"].includes(state.plan.evidence.mode) &&
      typeof deps.verifyClaimsWithModel === "function"
    ) {
      const expired = new AbortController();
      expired.abort();
      const canVerifyClaims = state.subrequests + 3 <= state.limits.subrequests;
      if (canVerifyClaims) state.subrequests += 3;
      const claimSignal = canVerifyClaims ? optionalTurnDeadlineSignal(state, io) || expired.signal : expired.signal;
      const verified = await deps.verifyClaimsWithModel(io.env, {
        answer: answer.text,
        evidence: state.evidenceText,
        signal: claimSignal,
      });
      if (!verified) state.claimVerificationUnavailable = true;
      if (verified) {
        state.claimVerification = verified;
        const contradicted = verified.claims.filter((entry) => entry.verdict === "contradicted");
        if (contradicted.length > 0) {
          const labels = contradicted
            .slice(0, 2)
            .map((entry) => claimLabel(entry.claim))
            .join("; ");
          // One correction where a rewrite cannot lose structure: plain text,
          // no brief, and the sources list put back afterwards.
          const { body, sources: sourcesBlock } = splitSourcesBlock(answer.text);
          const correctable =
            state.plan.presentation?.kind === "text" && !briefPlan && !state.correctedForClaims;
          let revised = "";
          if (correctable) {
            state.correctedForClaims = true;
            revised = await reviseAnswer({
              body,
              instruction: `The evidence contradicts these claims in your answer: ${labels} — rewrite the answer using only the evidence. Correct or remove those claims, keep everything else that is supported, and do not add new claims or a Sources list.`,
              evidence: state.evidenceText,
            });
          }
          if (revised) {
            pushEvent(state.trace, { kind: "note", note: "contradicted claims were corrected" });
            answer.text = /\n\nSources:\n/.test(revised) ? revised : `${revised}${sourcesBlock}`;
            state.contradictionCorrected = true;
          } else {
            // Say which path was taken. Without this the trace shows a
            // contradiction and no outcome, so a failed correction and a
            // skipped one are indistinguishable.
            pushEvent(state.trace, { kind: "note", note: "contradicted claims were noted, not corrected" });
            const details = contradicted.slice(0, 2).map(({ claim, reason }) =>
              `- “${claimLabel(claim)}”${reason ? ` — ${reason}` : " — contradicted by the retrieved evidence"}`,
            );
            answer.text += `\n\n**Claims to treat with caution**\n\n${details.join("\n")}`;
          }
          io.send({ type: "reset" });
          io.send({ type: "delta", text: answer.text });
        }
      }
    }

    const proseLimit = state.flightBlocks.length > 0 ? 3 : state.transitBlocks.length > 0 ? 2 : 0;
    if (proseLimit > 0) {
      const capped = capProse(answer.text, proseLimit);
      if (capped !== answer.text) {
        answer.text = capped;
        io.send({ type: "reset" });
        io.send({ type: "delta", text: answer.text });
      }
    }

    // If the stream carried call markup, the bubble now holds fragments of a
    // tool call: replace it with the model's own text, markup removed.
    if (state.streamedText && deps.stripToolText(state.streamedText) !== state.streamedText.trim()) {
      io.send({ type: "reset" });
      io.send({ type: "delta", text: answer.text });
    }
    if (state.mapBlocks.length > 0 && !state.streamedText.includes("```map")) {
      io.send({
        type: "delta",
        text: `\n\n\`\`\`map\n${state.mapBlocks[state.mapBlocks.length - 1]}\n\`\`\``,
      });
    }
    if (state.flightBlocks.length > 0 && !state.streamedText.includes("```flight")) {
      io.send({
        type: "delta",
        text: `\n\n\`\`\`flight\n${state.flightBlocks[state.flightBlocks.length - 1]}\n\`\`\``,
      });
    }
    if (state.transitBlocks.length > 0 && !state.streamedText.includes("```transit")) {
      io.send({
        type: "delta",
        text: `\n\n\`\`\`transit\n${state.transitBlocks[state.transitBlocks.length - 1]}\n\`\`\``,
      });
    }
    if (state.specBlocks.length > 0 && !state.streamedText.includes("```spec")) {
      io.send({
        type: "delta",
        text: `\n\n\`\`\`spec\n${state.specBlocks[state.specBlocks.length - 1]}\n\`\`\``,
      });
    }

    // A marker means "this sentence came from that page". Check it against the
    // page before the reader sees it: a marker the page does not support is
    // removed, so a citation is evidence, not decoration.
    const citationEntries = collectCitationEntries(answer.text, state.evidenceText, state.sources);
    const citationSignal = optionalTurnDeadlineSignal(state, io);
    const supportedOffsets = new Map();
    if (citationEntries.length && citationSignal && state.subrequests + 3 <= state.limits.subrequests &&
        typeof deps.verifyCitationsWithModel === "function") {
      state.subrequests += 3;
      const checked = await deps.verifyCitationsWithModel(io.env, { entries: citationEntries, signal: citationSignal });
      state.citationCheck = checked;
      for (const verdict of checked?.citations || []) {
        const entry = citationEntries[verdict.index];
        if (entry && verdict.verdict === "supported") supportedOffsets.set(entry.offset, entry);
      }
      pushEvent(state.trace, { kind: "note", note: `citations supported: ${supportedOffsets.size}/${citationEntries.length}` });
    }
    const linked = stripCitationsFromCards(answer.text.replace(
      /\[\[(\d{1,2})\]\](?:\([^\s)]+\))?|\[(\d{1,2})\](?:\([^\s)]+\))?|【(\d{1,2})】/g,
      (_marker, _double, _single, _wide, offset) => {
        const entry = supportedOffsets.get(offset);
        return entry ? `[[${entry.number}]](${markdownUrl(entry.url)})` : "";
      },
    ));
    if (linked !== answer.text) {
      answer.text = linked;
      state.streamedText = linked;
      io.send({ type: "reset" });
      io.send({ type: "delta", text: linked });
    }
    // Enforce the presentation ceiling before storing or streaming the final
    // bubble. Unexpected model-written cards are removed even when the client
    // knows how to render them.
    if (state.plan?.presentation?.poster) {
      answer.text = answer.text.replace(/!\[[^\]\n]*\]\([^\n)]*\)/g, "");
      const candidate = (state.imageCandidates || []).find((item) =>
        /^https:\/\//i.test(item.image) && /\b(?:poster|one[- ]sheet)\b/i.test(item.title),
      );
      if (candidate) answer.text = `![Film poster](${markdownUrl(candidate.image)})\n\n${answer.text}`;
    }
    const annotation = finalizePhotoAnnotation(answer.text, canAnnotate ? photoReferences.slice(0, turn.imageCount) : []);
    const sanitized = sanitizePresentation(annotation, state.plan);
    if (sanitized !== answer.text) {
      answer.text = sanitized;
      state.streamedText = sanitized;
      io.send({ type: "reset" });
      io.send({ type: "delta", text: sanitized });
    }

    // Deterministic verification: did the answer contain what the plan said it
    // must? It runs after the block appends above, because an engine-supplied
    // card (a photo's place and gallery, a flight, a map) is part of the answer
    // too; checking first recorded a delivered card as missing.
    if (state.plan && typeof deps.verifyAnswer === "function") {
      const presentation = deps.verifyAnswer(state.plan, answer.text);
      const grounding = state.plan.evidence?.required && !state.plan.evidence?.selfEvident
        ? { checked: Boolean(state.citationCheck), supported: supportedOffsets.size, sampled: citationEntries.length }
        : null;
      state.verification = { ...presentation, grounding };
      if (!state.verification.ok) {
        console.log("plan verification:", JSON.stringify(state.verification.missing));
      }
    }

    const seconds = Math.max(1, Math.round((Date.now() - state.startedAt) / 1000));
    const stageNote = [
      state.stageMs.route >= 1000 ? `route ${Math.round(state.stageMs.route / 1000)} s` : "",
      state.stageMs.tools >= 1000 ? `tools ${Math.round(state.stageMs.tools / 1000)} s` : "",
      state.stageMs.model >= 1000 ? `write ${Math.round(state.stageMs.model / 1000)} s` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const answerProvider = answer.provider || provider;
    const providerLabel =
      answerProvider === "opencode-go" ? "OpenCode Go" : answerProvider === "groq" ? "Groq" : "DeepSeek";
    // The provider alone does not say which model reasoned and answered.
    const modelName = deps.prettyModel ? deps.prettyModel(answer.model || turn.modelForTurn || "") : "";
    // Which level actually wrote this answer. "Auto" is a policy, not a level,
    // so this reports the resolved one: off, low, high or max.
    const level = String(state.writerEffort || turn.effortForTurn || "none");
    const levelNote = answerProvider === "groq" ? "provider default thinking" : level === "none" ? "thinking off" : `thinking ${level}`;
    const phantomNote = state.phantomSearchUncorrected
      ? "_(No web search was run for this answer.)_\n\n"
      : state.evidenceUnchecked
        ? "_(No source could be checked for this answer.)_\n\n"
        : state.evidenceRewriteFailed
          ? "_(Sources were found, but the answer could not be rewritten from them.)_\n\n"
          : "";
    state.incomplete = ["length", "max_tokens"].includes(answer.finishReason) || Boolean(state.incomplete) ||
      Boolean(briefPlan && typeof deps.missingSections === "function" && deps.missingSections(answer.text, briefPlan.outline).length);
    const completionNote = state.incomplete ? "\n\n_(This answer is incomplete. Ask me to continue from here.)_" : "";
    const closingNotes = `${completionNote}${phantomNote}${deps.toolsNote(state.toolsUsed)}${deps.dataNote(state.toolsUsed)}\n\n_Answered in ${seconds} s${stageNote ? ` · ${stageNote}` : ""} · via ${providerLabel}${modelName ? ` · ${modelName}` : ""} · ${levelNote}_`;
    const alreadyFooted = /_Answered in [^_]*_\s*$/.test(String(answer.text || "").trimEnd());
    const isContinuation = String(turn.body?.message || "").trimEnd().endsWith("_(stopped)_");
    // Last line of defence: collapse a doubled answer before it is stored,
    // whatever produced the second copy.
    let text =
      typeof deps.collapseRepeatedAnswer === "function"
        ? deps.collapseRepeatedAnswer(answer.text)
        : answer.text;
    if (closingNotes && !alreadyFooted && !isContinuation) {
      text = `${text}${closingNotes}`;
    }

    if (stageFinalAnswer) {
      if (text) {
        state.firstDeltaMs ||= Date.now() - state.startedAt;
        send({ type: "delta", text });
      }
    } else if (text.startsWith(displayed)) {
      if (text.length > displayed.length) io.send({ type: "delta", text: text.slice(displayed.length) });
    } else {
      io.send({ type: "reset" });
      io.send({ type: "delta", text });
    }
    state.answer = answer;
    state.answerText = text;
    state.answerState = answerStateFor(state.plan);
    state.succeeded = succeeded;
    state.evidenceSummary = evidenceSummary(state);
    state.failed = failed;
    state.titleForTurn =
      turn.conversation.messages.length === 0
        ? deps.deriveTitle(
            typeof turn.body?.title === "string" && turn.body.title.trim()
              ? turn.body.title
              : turn.body?.message,
          )
        : turn.conversation.title;
    state.phase = "finish";
    return {};
  } finally {
    if (stall) clearTimeout(stall);
  }
}

async function finishStep(state, io, deps) {
  const turn = state.turn;
  const answer = state.answer;
  const conversation = turn.conversation;
  const updated = {
    ...conversation,
    provider: turn.provider,
    model: answer.model,
    reasoningEffort:
      turn.reasoningEffort && turn.reasoningEffort !== "default" ? turn.reasoningEffort : undefined,
    title: state.titleForTurn,
    messages: [
      ...state.storedThread,
      {
        // The turn's request id: the key the trace log is stored under.
        // Clients that import this history use it to fetch the trace — their
        // own message ids are local inventions and never match a turn.
        id: state.requestId,
        role: "assistant",
        content: state.answerText,
        timestamp: Date.now(),
        // The trace is only needed to echo back into a later tool round. A
        // plain answer does not carry it, which also keeps both engines equal.
        ...(answer.reasoning && state.toolsUsed.length > 0
          ? { reasoning_content: answer.reasoning }
          : {}),
        ...(answer.fallback ? { provider: "deepseek", fallback: true } : {}),
        ...(state.succeeded.length > 0 ? { tools: state.succeeded } : {}),
        // Which source answered, for the next turn's context.
        ...(state.evidenceSummary ? { evidence: state.evidenceSummary } : {}),
        ...(state.answerState ? { answerState: state.answerState } : {}),
        ...(state.failed.length > 0 ? { toolErrors: state.failed } : {}),
        ...(state.failed.length > 0
          ? { toolErrorDetails: state.toolsUsed.filter((tool) => tool.ok === false) }
          : {}),
      },
    ],
    promptTokens: conversation.promptTokens + state.promptTokens,
    responseTokens: conversation.responseTokens + state.responseTokens,
    updatedAt: Date.now(),
    deleted: false,
  };
  const statement = deps.upsertStatement(io.env, updated, state.owner);
  if (statement) await io.env.DB.batch([statement]);
  await deps.linkMedia(io.env, updated.id, updated.messages, state.owner);
  await deps.recordUsage(io.env, {
    id: state.requestId,
    owner: state.owner,
    provider: answer.provider || turn.provider,
    model: answer.model,
    prompt: state.promptTokens,
    response: state.responseTokens,
    at: Date.now(),
  });
  await deps.finishTurn(io.env, state.requestId, {
    status: state.incomplete ? "partial" : "done",
    provider: answer.provider || turn.provider,
    model: answer.model,
    rounds: state.roundsUsed,
    toolCalls: state.toolCallsUsed,
    fallback: answer.fallback === true,
    firstTokenMs: state.firstDeltaMs,
    durationMs: Date.now() - state.startedAt,
  });
  // One row per turn, written after the answer is stored: the decision record
  // a person can read to check whether the search this turn did was the right
  // search. Best effort; a failed insert must never fail a delivered answer.
  try {
    const trace = traceOutcome(state, { status: state.incomplete ? "partial" : "done" });
    if (trace && typeof deps.saveTrace === "function") {
      await deps.saveTrace(io.env, {
        ...trace,
        provider: answer.provider || turn.provider,
        model: answer.model,
      });
    }
  } catch {
    // Diagnostics are not a deliverable.
  }
  io.send({
    type: "done",
    incomplete: Boolean(state.incomplete),
    conversation: updated,
    toolsUsed: state.toolsUsed,
    memoryUsed: turn.memory?.used?.length ?? 0,
    referenced: turn.reference?.references ?? [],
    // How many steps (and therefore alarms) this turn took. The app ignores
    // it; it is here so the mechanism is measurable from the outside.
    steps: state.steps,
    // The plan and what actually happened: measurable from outside, and the
    // audit trail the plan architecture promised.
    plan: state.plan
      ? {
          presentation: state.plan.presentation,
          steps: (state.plan.steps || []).map((step) => step.tool),
          deny: state.plan.tools?.deny || [],
          allowed: state.allowed,
          evidence: state.plan.evidence,
          assessment: state.evidenceAssessment,
          claims: state.claimAudit,
          claimsVerified: state.claimVerification
            ? {
                supported: state.claimVerification.supported,
                unsupported: state.claimVerification.unsupported,
                contradicted: state.claimVerification.contradicted,
              }
            : state.claimVerificationUnavailable
              ? { unavailable: true }
              : null,
          verification: state.verification,
        }
      : null,
  });
  // One D1 row per turn, not per step: the steps themselves cost no D1 writes.
  await deps.addLongSteps(io.env, state.owner, state.steps);
  state.finished = true;
  state.phase = "done";

  // Off the critical path, as before: name the chat, then learn from it.
  if (conversation.messages.length === 0) {
    try {
      const written = await deps.conversationTitle({
        provider: turn.provider,
        key: state.key,
        model: turn.writerModel || turn.modelForTurn,
        question: turn.body?.message,
        answer: state.answerText,
        fallback: state.titleForTurn,
      });
      if (written && written !== state.titleForTurn) {
        await io.env.DB.prepare("UPDATE conversations SET title = ? WHERE id = ?")
          .bind(written, updated.id)
          .run();
        io.send({ type: "title", id: updated.id, title: written });
      }
    } catch {
      // The fallback title is already saved.
    }
  }
  // Nothing is written to memory here on purpose.
  //
  // A cheap model used to mine every exchange after it finished and save what
  // looked worth remembering. That is how the store reached its 80-entry cap
  // without anyone asking: a format preference from one answer became a memory.
  // Memory is now explicit — the `save_memory` tool when the user asks to be
  // remembered, or the Memory screen when they add one themselves.
  return { done: true };
}

/**
 * Drive steps until the turn finishes, the step budget for this invocation is
 * spent, or a replay/wait/refusal is the right answer.
 *
 * With `maxSteps: Infinity` this is the one-invocation path; with `maxSteps: 1`
 * it is one alarm's worth of work.
 */
export async function driveTurn({ state, io, deps, maxSteps = 1000 }) {
  let ran = 0;
  while (canStep(state)) {
    if (ran >= maxSteps) return { state, suspended: true };
    ran += 1;
    let result;
    try {
      result = await runStep({ state, io, deps: withModelTrace(deps, state, io) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await deps.finishTurn(io.env, state.requestId, {
          status: "error",
          provider: state.turn?.provider || "",
          model: state.turn?.modelForTurn || "",
          rounds: state.roundsUsed,
          toolCalls: state.toolCallsUsed,
          durationMs: Date.now() - state.startedAt,
          error: message,
        });
      } catch {
        // Logging must not replace the real failure.
      }
      // A failed turn is exactly the one worth explaining afterwards: record
      // what it had decided and how far it got before it broke.
      try {
        const trace = traceOutcome(state, { status: "error", error: message });
        if (trace && typeof deps.saveTrace === "function") await deps.saveTrace(io.env, trace);
      } catch {
        // Diagnostics are not a deliverable.
      }
      io.send({ type: "error", message });
      state.phase = "error";
      return { state, failed: message };
    }
    if (result.replay) return { state, replay: result.replay, incomplete: result.incomplete };
    if (result.waitFor) return { state, waitFor: result.waitFor };
    if (result.error) {
      io.send({ type: "error", message: result.error });
      state.phase = "error";
      return { state, failed: result.error };
    }
    if (result.done) return { state, done: true };
  }
  return { state, done: state.phase === "done" };
}
