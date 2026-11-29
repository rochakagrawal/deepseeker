/**
 * One plan per turn.
 *
 * Everything downstream reads this object and nothing else: the engine runs
 * `steps`, the writer gets `tools.allow` and `prose`, the renderer is told what
 * the answer must contain, and the verifier checks it did.
 *
 * The plan is built from the existing intent/policy decision, but it is not a
 * copy of it: a field the classifier produced cannot be silently dropped here,
 * because `presentation` is required and the contract tests reject a plan
 * without one.
 */

import { classifyEvidence, looksLikeQuestionnaire } from "./evidence.js";
import { briefFor } from "./brief.js";

const CARD_FOR = {
  flight: { kind: "flight", cards: ["flight"], required: true },
  transit: { kind: "route", cards: ["transit"], required: true },
  map: { kind: "map", cards: ["map"], required: false },
  document: { kind: "document", cards: [], required: false },
  image: { kind: "image", cards: [], required: false },
  chart: { kind: "chart", cards: ["chart"], required: true },
  diagram: { kind: "diagram", cards: ["flow"], required: true },
  infographic: { kind: "infographic", cards: ["infographic"], required: true },
  photo: { kind: "photo", cards: ["place", "gallery"], required: true },
  text: { kind: "text", cards: [], required: false },
};

const chartRequest = (text) => /\b(bar|line|pie|column)?\s*(chart|plot|graph)\b/i.test(text);
// "Show me what Marina Bay Sands looks like" is a request for a photograph of
// a real place, not for a generated picture of it. The classifier reads the
// word "image" and proposes generation; the words say otherwise.
const photoRequest = (text) =>
  /\b(show me|what does .{2,60} look like|what do .{2,60} look like|show a (?:photo|picture)|photos? of|pictures? of)\b/i.test(
    text,
  );
const generateRequest = (text) =>
  /\b(generate|draw|create|make|design|imagine)\b[^.]{0,30}\b(image|picture|illustration|logo|artwork)\b/i.test(text);
const infographicRequest = (text) =>
  /\b(infographic|one[- ]pager|visual summary|at a glance)\b/i.test(text);
const architectureRequest = (text) => /\b(architecture|layers?|platform stack)\b/i.test(text);
const diagramRequest = (text) =>
  /\b(flow\s*chart|diagram|workflow|architecture|process map|org chart)\b/i.test(text);

/**
 * What the answer is supposed to contain, decided once.
 *
 * `source` says who supplies the data: the engine pre-runs it, or the writer
 * composes it. A required presentation with `engine` source is guaranteed.
 */
const presentationFor = ({ routed, intent, question, hasImages = false }) => {
  const text0 = String(question || "");
  // Does the sentence ask for a picture, rather than merely mention one?
  const visualAsk = /\b(draw|show|design|create|make|build|render|produce|sketch|visuali[sz]e|diagram|chart|plot|map out|illustrate)\b/i.test(
    text0,
  );
  // A questionnaire is answered as text even if the router wanted a card.
  if (looksLikeQuestionnaire(text0)) return { ...CARD_FOR.text, source: "writer" };
  const kind = routed?.tool;
  if (kind === "flight") return { ...CARD_FOR.flight, source: "engine" };
  if (kind === "transit_route" || kind === "mapbox_route") {
    return { ...CARD_FOR.transit, source: "engine" };
  }
  if (kind === "show_map") return { ...CARD_FOR.map, source: "engine" };
  if (kind === "create_document") return { ...CARD_FOR.document, source: "engine" };
  if (kind === "generate_image" || kind === "edit_image") {
    return { ...CARD_FOR.image, source: "engine" };
  }

  const text = text0;
  // The attachment is the subject of this turn, so its picture is already here.
  // "What the hell do I remove this stupid card?" over a screenshot of a Chinese
  // payment sheet used to be read as "photographs of card removal": an image
  // search on the words, a gallery of whatever the keywords matched (Apple Pay
  // screens, a shop front, moving cars) and a place card. Reading the
  // attachment is the answer; the words name no subject to photograph.
  if (hasImages && !visualAsk) return { ...CARD_FOR.text, source: "writer" };
  // A physical thing — a fruit, an animal, a dish, a building — is answered
  // better with a photograph. The classifier already says physical; using that
  // is cheaper and more reliable than a list of nouns. "What is durian" was
  // answered in fifty two words and no picture.
  if (intent?.subject === "physical" || intent?.subject === "person") {
    return { ...CARD_FOR.photo, source: "engine" };
  }
  // The classifier's visual verdict comes first: it read the sentence, the
  // regexes only read words. These branches are the fallback for when the
  // model said nothing useful, which is common on short or ambiguous asks.
  if (intent?.visual === "photo" && !generateRequest(text)) {
    return { ...CARD_FOR.photo, source: "engine" };
  }
  if (intent?.visual === "diagram") {
    // The classifier suggested a diagram; it did not ask for one. A writer that
    // explains the structure in prose has still answered, and marking the card
    // required failed the turn (missing=[mermaid]) when it chose words.
    return { ...CARD_FOR.diagram, required: false, source: "writer" };
  }
  // A real subject photographed, not invented: the "show me" case, which was
  // answered with text before this rule existed.
  if (photoRequest(text) && !generateRequest(text)) {
    return { ...CARD_FOR.photo, source: "engine" };
  }
  if (intent?.intent === "action" && intent?.proposed === "document") {
    return { ...CARD_FOR.document, source: "writer" };
  }
  if (intent?.intent === "action" && intent?.proposed === "image") {
    return { ...CARD_FOR.image, source: "writer" };
  }
  // A word is not a request. "The architecture spans three regions" in a pasted
  // background used to force a diagram the writer never drew, and the verifier
  // then failed the turn. A visual answer needs a verb that asks for one.
  const pastedBackground = text.length > 800;
  if (!pastedBackground && visualAsk) {
    if (infographicRequest(text)) return { ...CARD_FOR.infographic, source: "writer" };
    if (architectureRequest(text)) {
      return { kind: "diagram", cards: ["architecture"], required: true, source: "writer" };
    }
    if (diagramRequest(text)) {
      return { ...CARD_FOR.diagram, source: "writer" };
    }
    if (chartRequest(text)) return { ...CARD_FOR.chart, source: "writer" };
  }
  return { ...CARD_FOR.text, source: "writer" };
};

/**
 * What to search an image engine for.
 *
 * "Pictures ?" is a follow up, not a subject: searching it returns stock
 * photographs of people holding cameras. The subject is what the previous
 * message was about.
 */
export function photoQuery({ question = "", intent = null, context = [] } = {}) {
  const text = String(question || "").trim();
  const words = text.split(/\s+/).filter(Boolean);
  const vague = words.length <= 3 || /^(pictures?|photos?|images?|show me|more|and)\b/i.test(text);
  const previous = [...(Array.isArray(context) ? context : [])]
    .reverse()
    .find((message) => message?.role === "user" && String(message.content || "").trim().length > 3);
  const topic = String(intent?.topic || "").trim();
  const chosen = vague
    ? String(previous?.content || topic || text)
    : topic || text;
  return chosen
    .replace(/^\s*(what|who|where|when|why|how)\s+(is|are|was|were)\s+/i, "")
    .replace(/\b(pictures?|photos?|images?)\s*(request|please)?\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/** The steps the engine runs before the writer is asked to answer. */
const stepsFor = ({ routed, presentation, question, evidence, intent, context = [], region = "" }) => {
  const steps = [];
  if (routed?.tool && routed.tool !== "none") {
    const args = { ...(routed.args || {}), ...(region ? { region } : {}) };
    // The classifier's decomposition of a multi-part question: one search per
    // part. It only shapes the routed research call; it does not create one.
    if (
      (routed.tool === "research" || routed.tool === "web_search") &&
      Array.isArray(intent?.queries) &&
      intent.queries.length > 0 &&
      !args.queries
    ) {
      args.queries = intent.queries;
    }
    steps.push({ tool: routed.tool, args, why: "routed", required: true });
  }
  // A landmark without a photograph is an incomplete answer, not a style
  // choice. One search returns six pictures: the hero and the grid.
  // Evidence is a step, not advice in a prompt. The evidence policy decides
  // whether the answer needs checking; this runs it before the writer.
  if (evidence.required) {
    for (const step of steps) {
      if (step.tool === "research" && step.why === "routed") step.why = "evidence";
    }
  }
  // The router may ask for research; the evidence layer may not. It used to
  // add a required search here whenever it judged the question checkable, which
  // is how a follow-up about the user's own mailbox was sent to the web before
  // the writer — the one model that had the thread — was allowed to look at it.
  // The requirement now travels in `plan.evidence` for the writer and the
  // verifier, and a correction runs if the answer arrives with no source.
  if (presentation.kind === "photo" && !steps.some((step) => step.tool === "image_search")) {
    steps.push({
      tool: "image_search",
      args: { query: photoQuery({ question, intent, context }), count: 6 },
      why: "presentation",
      required: true,
    });
  }
  return steps;
};

const subjectKind = ({ intent, presentation }) => {
  if (intent?.subject) return intent.subject;
  if (intent?.intent === "form") return "form";
  if (presentation.kind === "photo") return "physical";
  if (presentation.kind === "chart") return "data";
  if (presentation.kind === "diagram" || presentation.kind === "infographic") return "process";
  if (presentation.kind === "flight" || presentation.kind === "route") return "data";
  return "abstract";
};

const proseFor = (presentation) => {
  switch (presentation.kind) {
    case "flight":
      return { maxWords: 60, structure: ["what changed", "what to do next"] };
    case "route":
      return { maxWords: 45, structure: ["one practical sentence"] };
    case "photo":
      return {
        maxWords: 220,
        structure: ["one-sentence definition", "key facts", "why it matters", "what to do there"],
      };
    case "chart":
      return { maxWords: 120, structure: ["what the numbers say", "the change"] };
    case "diagram":
    case "infographic":
      return { maxWords: 120, structure: ["one-sentence explanation", "the picture"] };
    default:
      return { maxWords: 0, structure: [] };
  }
};

/**
 * Build the plan. `decide()` remains the policy authority; this shapes its
 * answer into the contract the engine and renderer read.
 */
export function buildPlan({ intent, routed, question, context = [], images = 0, region = "" } = {}) {
  // The intent travels too: "is this positively about this conversation or
  // settled knowledge?" is a judgement only the classifier can make.
  const evidence = classifyEvidence(question, { routed, modelMode: intent?.evidence, intent });
  /**
   * The plan may not contradict the route.
   *
   * Policy already decided that this turn can be answered directly, and for a
   * follow-up that it refers to what was just said. The evidence layer used to
   * add a required web check on top of that decision — the follow-up "how do
   * you know this is related to the Grace Neary survey?" was sent to the
   * internet, which returned four unrelated women with that name, while Gmail,
   * where the link actually lived, was denied as an irrelevant personal tool.
   *
   * A conversational turn is answered from the conversation and the tools that
   * produced it. Every tool the user has switched on stays available; the
   * writer may look again if it decides it needs to.
   */
  const noToolRouted = !routed?.tool || routed.tool === "none";
  const conversational = intent?.intent === "clarify" || intent?.intent === "follow_up";
  if (noToolRouted && conversational) {
    Object.assign(evidence, {
      mode: "stable",
      required: false,
      lightweight: false,
      freshness: "none",
      citationRequired: false,
      crossVerification: false,
      claimsToVerify: [],
      minimumEvidence: "any",
    });
  }
  let presentation = presentationFor({ routed, intent, question, hasImages: Number(images) > 0 });
  // A trust question is an evidence question, not a picture question.
  const trustQuestion = evidence.mode === "reputation" || evidence.mode === "verification";
  if (trustQuestion && presentation.kind === "photo") {
    presentation = { ...CARD_FOR.text, source: "writer" };
  }
  // A private or provider-backed tool is its own evidence: the calendar, the
  // inbox, a flight feed or a market quote does not need web corroboration, and
  // telling the writer "no sources" for a calendar answer is wrong.
  const selfEvidentTools = [
    "gmail_search",
    "gmail_read",
    "calendar_list_events",
    "calendar_free_slots",
    "flight",
    "transit_route",
    "mapbox_route",
    "show_map",
    "wolfram",
    "market",
  ];
  // Calendar and mail arrive as delegates on a "none" verdict, so check the
  // allow-list as well as the routed tool.
  const selfEvident =
    selfEvidentTools.includes(routed?.tool) ||
    (routed?.delegate || []).some((tool) => selfEvidentTools.includes(tool));
  if (selfEvident) {
    evidence.required = false;
    evidence.selfEvident = true;
    // The calendar does not need a citation, and leaving these set told the
    // writer to cite a source that does not exist for a private lookup.
    evidence.citationRequired = false;
    evidence.claimsToVerify = [];
    evidence.freshness = "none";
    evidence.crossVerification = false;
  }
  // Tools are permissioned by the user's switches, not by a judgement about
  // the question. A web-shaped question used to remove Gmail here, which turned
  // "which invitation do you mean?" — a follow-up about mail just read — into a
  // web search. An unused tool costs nothing; a missing one costs the answer.
  const steps = stepsFor({ routed, presentation, question, evidence, intent, context, region });
  // A multi-part decision gets a sectioned brief instead of a compact answer.
  // A questionnaire is never a brief: its sections are the user's questions,
  // not an argument to build.
  const brief = looksLikeQuestionnaire(question) ? null : briefFor(String(question || ""));
  // "The full story" is a shape request, not a topic. Compressing a synopsis
  // into the default short answer is what made a plot summary shallow.
  const questionText = String(question || "");
  const fullStory =
    /\b(full (?:story|plot|synopsis)|plot synopsis|detailed (?:plot|synopsis|story)|ending explained|spoilers?|what happens in)\b/i.test(
      questionText,
    );
  // An open question about options ("what other features are out there",
  // "what would you recommend") is a briefing, not a paragraph. The default
  // shape compressed it into a three row table.
  const advisory =
    !fullStory &&
    questionText.length > 80 &&
    /\b(what (?:other )?(?:features|options|tools|servers|apis|integrations) (?:are|is) (?:out there|available)|what else (?:is|is there|are there)|what are the options|recommend|suggest|what would you|how would you|help me (?:choose|decide|plan)|landscape|ecosystem|best way to|what should i (?:build|integrate|use))\b/i.test(
      questionText,
    );
  const longForm = fullStory ? "story" : advisory ? "advisory" : "";
  const plan = {
    version: 1,
    intent: intent?.intent || "answer",
    topic: routed?.audit?.topic || intent?.topic || "",
    subject: { kind: subjectKind({ intent, presentation }) },
    steps,
    tools: {
      allow: Array.isArray(routed?.delegate) ? [...routed.delegate] : [],
      // Only the policy's own reasons remain: a form takes no tools, a trust
      // question takes no pictures. Nothing here is decided by the classifier.
      deny: [...new Set([...(Array.isArray(routed?.deny) ? routed.deny : [])])],
    },
    presentation,
    evidence,
    brief,
    prose: longForm
      ? {
          maxWords: 900,
          structure:
            longForm === "story"
              ? ["setup", "turning points", "ending", "what it means"]
              : ["what matters", "named options", "trade-offs", "recommendation"],
        }
      : proseFor(presentation),
    longForm,
    audit: routed?.audit || {},
  };
  // A trust check is about evidence, not pictures: a photograph of the sender
  // proves nothing and costs a search.
  if (trustQuestion) {
    plan.tools.deny = [
      ...new Set([...plan.tools.deny, "image_search", "generate_image", "edit_image"]),
    ];
  }
  return plan;
}

/** Fenced blocks present in an answer, by language. */
export function cardsIn(text) {
  return new Set([...String(text || "").matchAll(/```([a-z]+)/g)].map((match) => match[1]));
}

/**
 * Does the answer contain what the plan said it must?
 *
 * This is deterministic: no second model call, no opinion. A missing required
 * card is a failed post-condition, and the route log records it.
 */
export function verifyAnswer(plan, text) {
  const cards = cardsIn(text);
  const required = plan?.presentation?.required ? plan.presentation.cards : [];
  // A native flow card and a Mermaid block are both a diagram.
  const alternatives = {
    mermaid: ["mermaid", "flow"],
    flow: ["flow", "mermaid"],
    architecture: ["architecture", "mermaid", "flow"],
  };
  const missing = required.filter(
    (card) => !(alternatives[card] || [card]).some((name) => cards.has(name)),
  );
  return {
    ok: missing.length === 0,
    cards: [...cards],
    missing,
  };
}

/** Contract guard: every plan must say what the answer contains. */
export function assertPlanShape(plan) {
  const problems = [];
  if (!plan || typeof plan !== "object") problems.push("plan is not an object");
  if (!plan?.presentation?.kind) problems.push("no presentation kind");
  if (!Array.isArray(plan?.steps)) problems.push("no steps array");
  if (!plan?.tools || !Array.isArray(plan.tools.allow) || !Array.isArray(plan.tools.deny)) {
    problems.push("no tools allow/deny");
  }
  if (!plan?.prose || typeof plan.prose.maxWords !== "number") problems.push("no prose budget");
  if (!plan?.evidence || typeof plan.evidence.mode !== "string") problems.push("no evidence policy");
  return problems;
}
