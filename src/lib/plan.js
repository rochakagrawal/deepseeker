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

import { classifyEvidence, looksLikeQuestionnaire, requestsFreshEvidence } from "./evidence.js";
import { briefFor } from "./brief.js";
import { presentationRequests } from "./intent.js";
import { requestsPhotoAnnotation } from "./vision.js";

/** Every fenced language the client can turn into a structured card. */
export const STRUCTURED_CARDS = Object.freeze([
  "place",
  "hours",
  "flow",
  "mermaid",
  "compare",
  "chart",
  "timeline",
  "gallery",
  "stat",
  "callout",
  "spec",
  "infographic",
  "architecture",
  "map",
  "transit",
  "flight",
  "document",
  "pdf",
]);
const IMAGE_TOOLS = Object.freeze(["image_search", "generate_image", "edit_image"]);

const TRUST_ASK =
  /\b(reputation|reputable|legit(?:imate)?|trustworthy|scam|fraud|phishing|genuine|authentic|fact[- ]?check|hoax|misinformation|debunk|verify|verification|is\s+.{1,50}\s+(?:true|real|fake))\b/i;

const cardPolicy = ({
  kind,
  cards = [],
  required = false,
  allowedCards = cards,
  allowTools = [],
  denyTools = ["generate_image", "edit_image", "show_map"],
  source = "writer",
}) => ({
  kind,
  cards: [...cards],
  required,
  source,
  allowedCards: [...allowedCards],
  forbiddenCards: STRUCTURED_CARDS.filter((card) => !allowedCards.includes(card)),
  allowedTools: [...allowTools],
  forbiddenTools: [...denyTools],
  tools: {
    allow: [...allowTools],
    deny: [...denyTools],
  },
});

const CARD_FOR = {
  flight: cardPolicy({
    kind: "flight",
    cards: ["flight"],
    required: true,
    allowTools: ["flight"],
    source: "engine",
  }),
  transit: cardPolicy({
    kind: "route",
    cards: ["transit"],
    required: true,
    allowTools: ["transit_route", "mapbox_route"],
    denyTools: ["image_search", "generate_image", "edit_image", "show_map"],
    source: "engine",
  }),
  map: cardPolicy({
    kind: "map",
    cards: ["map"],
    allowTools: ["show_map"],
    denyTools: ["image_search", "generate_image", "edit_image"],
    source: "engine",
  }),
  document: cardPolicy({
    kind: "document",
    allowTools: ["create_document", "create_file"],
    source: "engine",
  }),
  image: cardPolicy({
    kind: "image",
    allowTools: ["generate_image", "edit_image"],
    denyTools: ["image_search", "show_map"],
    source: "engine",
  }),
  chart: cardPolicy({ kind: "chart", cards: ["chart"], required: true }),
  diagram: cardPolicy({
    kind: "diagram",
    cards: ["flow"],
    required: true,
    allowedCards: ["flow", "architecture", "mermaid"],
  }),
  architecture: cardPolicy({
    kind: "diagram",
    cards: ["architecture"],
    required: true,
    allowedCards: ["architecture", "flow", "mermaid"],
  }),
  infographic: cardPolicy({ kind: "infographic", cards: ["infographic"], required: true }),
  text: cardPolicy({
    kind: "text",
    denyTools: [
      "image_search",
      "generate_image",
      "edit_image",
      "show_map",
      "create_document",
      "create_file",
      "flight",
      "transit_route",
      "mapbox_route",
    ],
  }),
};

const photoPresentation = (gallery = false) => ({
  ...cardPolicy({
    kind: "visual",
    cards: [],
    required: false,
    allowedCards: ["place", "gallery"],
    allowTools: ["image_search"],
    denyTools: ["generate_image", "edit_image", "show_map"],
    source: "engine",
  }),
  layout: "model-choice",
  gallery,
});

/**
 * What the answer is supposed to contain, decided once.
 *
 * `source` says who supplies the data: the engine pre-runs it, or the writer
 * composes it. A required presentation with `engine` source is guaranteed.
 * Classifier subject/visual hints are advisory only: the current message must
 * explicitly request an asset before a visual presentation is planned.
 */
const presentationFor = ({ routed, intent, question, context = [] }) => {
  const text = String(question || "");
  // A questionnaire is answered as text even if the router wanted a card.
  if (looksLikeQuestionnaire(text)) return { ...CARD_FOR.text, source: "writer" };
  // A long paste is background, not a fresh request. Only its tail can ask for
  // an asset, which keeps a quoted "draw a chart" from becoming this turn's card.
  const requestText = text.length > 800 ? text.slice(-500) : text;
  const requests = presentationRequests(requestText, context);
  // "Show me how…" is an explanation, even when the steps mention creating a
  // file, drawing a chart or finding a picture.
  if (requests.explanationHowTo) return { ...CARD_FOR.text, source: "writer" };

  // Deterministic actions win before any visual-enrichment rule. In particular,
  // a generated picture of a place is not a stock-photo search for that place.
  const kind = routed?.tool;
  if (kind === "flight") return { ...CARD_FOR.flight, source: "engine" };
  if (kind === "transit_route" || kind === "mapbox_route") {
    return { ...CARD_FOR.transit, source: "engine" };
  }
  if (kind === "show_map") return { ...CARD_FOR.map, source: "engine" };
  if (kind === "create_document" || kind === "document") {
    return { ...CARD_FOR.document, source: "engine" };
  }
  if (kind === "generate_image" || kind === "edit_image" || kind === "image") {
    return { ...CARD_FOR.image, imageAction: kind === "edit_image" ? "edit" : "generate", source: "engine" };
  }

  if (requests.document) return { ...CARD_FOR.document, source: "writer" };
  if (requests.infographic) return { ...CARD_FOR.infographic, source: "writer" };
  if (requests.architecture) return { ...CARD_FOR.architecture, source: "writer" };
  if (requests.diagram) return { ...CARD_FOR.diagram, source: "writer" };
  if (requests.chart) return { ...CARD_FOR.chart, source: "writer" };
  if (requests.map) return { ...CARD_FOR.map, source: "writer" };
  if (requests.generatedImage) {
    if (requests.imageAction === "unsupported") {
      const denied = ["generate_image", "edit_image", "image_search", "show_map"];
      return {
        ...CARD_FOR.image,
        imageAction: "unsupported",
        allowedTools: [],
        forbiddenTools: denied,
        tools: { allow: [], deny: denied },
        source: "writer",
      };
    }
    return { ...CARD_FOR.image, imageAction: requests.imageAction, source: "writer" };
  }
  if (requests.photo && photoQuery({ question, intent, context })) {
    return photoPresentation(requests.gallery);
  }

  // Explicit tool proposals remain supported when the wording is sparse, but
  // they cannot override an explicit current-turn photo request above.
  if (intent?.proposed === "document") return { ...CARD_FOR.document, source: "writer" };
  if (intent?.proposed === "map") return { ...CARD_FOR.map, source: "writer" };
  if (intent?.proposed === "image") return { ...CARD_FOR.image, imageAction: requests.imageAction || "generate", source: "writer" };
  return { ...CARD_FOR.text, source: "writer" };
};

const GENERIC_TOPICS = new Set([
  "place",
  "person",
  "physical",
  "thing",
  "subject",
  "topic",
  "general",
  "unknown",
  "current information",
  "landmark",
  "attraction",
  "entity",
  "product",
  "company",
  "animal",
  "vehicle",
  "event",
  "photo",
  "picture",
  "image",
  "gallery",
]);
const VAGUE_PHOTO_QUERY =
  /^(?:(?:show|display|find|get|fetch|see|view)\s+(?:me\s+)?)?(?:(?:some|more|another)\s+)?(?:photos?|photographs?|pictures?|images?|galleries|gallery)(?:\s+(?:please|of\s+(?:it|that|this|them)))?[\s?!.,]*$/i;
const VAGUE_CONTEXT =
  /^(?:more|and|it|that|this|them|tell me more|go on|what about (?:it|that|them))[\s?!.,]*$/i;
const ACTION_QUERY =
  /\b(generate|draw|create|make|design|render|produce|sketch|paint|edit|change|modify|update|animate|write|draft|build|prepare|export|turn|convert)\b/i;
const ACTION_ASSET =
  /\b(image|picture|photo|photograph|illustration|logo|artwork|graphic|pdf|docx|pptx|document|report|chart|graph|map|flowchart|diagram|infographic|architecture)\b/i;

const contextText = (content) => {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
    .join(" ")
    .trim();
};

const cleanPhotoSubject = (value) =>
  String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\s*(?:please\s+)?(?:can|could|would|will)\s+(?:you\s+)?/i, "")
    .replace(/^\s*(?:i\s+(?:want|need)(?:\s+to\s+see)?|i'd like to see|i would like to see)\s+/i, "")
    .replace(/^\s*(?:show|display|find|get|fetch|send|share|post|give|see|view|search(?:\s+for)?|look up)\s+(?:me\s+)?/i, "")
    .replace(/^\s*(?:(?:a|an|the|some|more|another)\s+)?(?:photo\s+gallery|gallery|photos?|photographs?|pictures?|images?)\s*(?:of|showing|for)?\s*/i, "")
    .replace(/^what\s+(?:does|do|did)\s+(.+?)\s+look(?:s|ed)?\s+like$/i, "$1")
    .replace(/^what\s+(.+?)\s+look(?:s|ed)?\s+like$/i, "$1")
    .replace(/^\s*(?:what|who|where|when|why|how)\s+(?:is|are|was|were)\s+/i, "")
    .replace(/^\s*(?:tell me about|tell me|describe|explain)\s+/i, "")
    .replace(/^\s*(?:a|an|the)\s+/i, "")
    .replace(/\b(?:photos?|photographs?|pictures?|images?)\s+(?:request|please|search)\b/gi, "")
    .replace(/[\s?!.,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

const usableSubject = (value) => {
  const subject = cleanPhotoSubject(value);
  return subject && !GENERIC_TOPICS.has(subject.toLowerCase()) ? subject : "";
};

/**
 * What to search an image engine for.
 *
 * "Pictures ?" is a follow up, not a subject: searching it returns stock
 * photographs of people holding cameras. The subject is what the previous
 * user message was about, never a generic classifier topic such as "place".
 * Generation/action requests are returned intact; photo-word cleanup applies
 * only to real-photo lookup wording.
 */
export function photoQuery({ question = "", intent = null, context = [] } = {}) {
  const text = String(question || "").replace(/\s+/g, " ").trim();
  if (ACTION_QUERY.test(text) && ACTION_ASSET.test(text)) {
    return text.replace(/[\s?!.,]+$/g, "").slice(0, 120);
  }

  const vague = VAGUE_PHOTO_QUERY.test(text);
  const previous = [];
  const messages = Array.isArray(context) ? context : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const content = contextText(message.content).replace(/\s+/g, " ").trim();
    if (!content || content === text || VAGUE_PHOTO_QUERY.test(content) || VAGUE_CONTEXT.test(content)) continue;
    const subject = usableSubject(content);
    if (subject) previous.push(subject);
  }

  const topic = usableSubject(intent?.topic);
  const chosen = vague ? previous[0] || topic || text : topic || text;
  return usableSubject(chosen || text).slice(0, 120);
}

/** The steps the engine runs before the writer is asked to answer. */
const stepsFor = ({ routed, presentation, question, evidence, intent, context = [], region = "", reasoningMode = "", deepResearch = false, longForm = "" }) => {
  const steps = [];
  const deniedTools = new Set(presentation.tools?.deny || []);
  if (routed?.tool && routed.tool !== "none" && !deniedTools.has(routed.tool)) {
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
    if (routed.tool === "image_search" && presentation.kind === "visual") {
      args.count = presentation.gallery ? 6 : 4;
    }
    steps.push({ tool: routed.tool, args, why: "routed", required: true });
  }
  // Evidence is a step, not advice in a prompt. The evidence policy decides
  // whether the answer needs checking; this runs it before the writer.
  if (evidence.required) {
    let evidenceStep = steps.find((step) => step.tool === "research" || step.tool === "web_search");
    if (!evidenceStep) {
      // A checkable answer must gather before writing. Answer-first followed by
      // a rewrite is slower, can hit a provider's minute limit, and used to fail
      // silently on the Groq writer path.
      const thorough =
        deepResearch === true ||
        reasoningMode === "high" ||
        reasoningMode === "max" ||
        intent?.effort === "deep" ||
        Boolean(longForm);
      const pages = thorough ? 5 : intent?.effort === "quick" ? 2 : 3;
      const args = {
        query: String(question || "").slice(0, 300),
        pages,
        deep: thorough,
        ...(Array.isArray(intent?.queries) && intent.queries.length > 0 ? { queries: intent.queries } : {}),
        ...(region ? { region } : {}),
      };
      evidenceStep = { tool: "research", args, why: "evidence", required: true };
      steps.push(evidenceStep);
    } else if (evidenceStep.tool === "research" && evidenceStep.why === "routed") {
      evidenceStep.why = "evidence";
    }
    if (longForm === "story" && evidenceStep.tool === "research") {
      const subject = String(question || "")
        .replace(/^.*?\b(?:full\s+(?:plot(?:\s+synops\w*)?|story|synops\w*)|plot\s+synops\w*|ending explained)\s*(?:of|for)?\s*/i, "")
        .trim().slice(0, 180) || String(question || "").slice(0, 180);
      evidenceStep.args = {
        ...evidenceStep.args,
        query: `${subject} full plot recap`,
        queries: [`${subject} plot key events spoilers`, `${subject} ending explained final scene`],
        pages: 3,
        ...(/\b(?:film|movie)\b/i.test(question) ? { film: subject } : {}),
      };
    }
  }
  // The router may ask for research; the evidence layer may not. It used to
  // add a required search here whenever it judged the question checkable, which
  // is how a follow-up about the user's own mailbox was sent to the web before
  // the writer — the one model that had the thread — was allowed to look at it.
  // The requirement now travels in `plan.evidence` for the writer and the
  // verifier, and a correction runs if the answer arrives with no source.
  if (presentation.poster) {
    const subject = String(question || "").replace(/^.*?\b(?:full\s+(?:plot(?:\s+synops\w*)?|story|synops\w*)|plot\s+synops\w*|ending explained)\s*(?:of|for)?\s*/i, "").trim().slice(0, 160);
    steps.push({ tool: "image_search", args: { query: `${subject || question} official film poster`, count: 4 }, why: "presentation", required: false });
  }
  if (
    presentation.kind === "visual" &&
    !steps.some((step) => step.tool === "image_search")
  ) {
    steps.push({
      tool: "image_search",
      args: {
        query: photoQuery({ question, intent, context }),
        count: presentation.gallery ? 6 : 4,
      },
      why: "presentation",
      required: true,
    });
  }
  return steps;
};

const subjectKind = ({ intent, presentation }) => {
  if (intent?.subject) return intent.subject;
  if (intent?.intent === "form") return "form";
  if (presentation.kind === "visual") return "physical";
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
    case "visual":
      return { maxWords: 0, structure: [] };
    case "chart":
      return { maxWords: 120, structure: ["what the numbers say", "the change"] };
    case "diagram":
    case "infographic":
      return { maxWords: 120, structure: ["one-sentence explanation", "the picture"] };
    default:
      return { maxWords: 0, structure: [] };
  }
};

const DEPTH_TARGETS = Object.freeze({ concise: 220, standard: 550, detailed: 1000, exhaustive: 2400 });
const DEPTH_COVERAGE = Object.freeze({
  concise: ["direct answer", "essential context"],
  standard: ["direct answer", "reasoning", "concrete example", "practical next step"],
  detailed: [
    "direct answer",
    "developed reasoning",
    "specific examples",
    "trade-offs and caveats",
    "practical implications",
  ],
  exhaustive: [
    "executive summary",
    "key concepts and findings",
    "detailed analysis",
    "examples and implementation detail",
    "alternatives and trade-offs",
    "risks and caveats",
    "recommendation and next steps",
  ],
});

const proseContract = ({ presentation, question, deepResearch = false, longForm = "", previousAnswerState = null }) => {
  const base = proseFor(presentation);
  // Flight/route prose has a hard card-led cap. Other cards (chart, photo,
  // infographic) may still accompany an explicitly comprehensive explanation.
  if (presentation.kind === "flight" || presentation.kind === "route") {
    return {
      depth: "concise",
      targetWords: base.maxWords,
      minWords: 0,
      structure: [...base.structure],
      coverage: [...base.structure],
      maxWords: base.maxWords,
    };
  }
  const text = String(question || "");
  const exhaustiveAsk =
    /\b(structured briefing|explain comprehensively|comprehensively|comprehensive|exhaustive(?:ly)?)\b/i.test(
      text,
    );
  const detailedAsk =
    /\b(compare in depth|in depth|pros and cons|detailed guide|more details?|expand(?:ed|ing)?(?:\s+(?:on|that|this|it))?|go deeper|deep dive)\b/i.test(
      text,
    );
  const singleSentence = /(?:^|[.!?]\s*)(?:please\s+)?(?:answer|respond|reply) in one (?:short )?sentence[.!]?\s*$/i.test(text.trim());
  const conciseAsk = singleSentence || /^(?:briefly|keep it (?:brief|short)|in (?:one sentence|a few words))\b|\b(?:short answer|answer briefly|keep (?:it|the answer) (?:brief|short))\b/i.test(text.trim());
  const expansionAsk = /\b(expand(?:ed|ing)?(?:\s+(?:on|that|this|it))?|more details?|go deeper|tell me more)\b/i.test(text);
  let depth = "standard";
  if (conciseAsk) depth = "concise";
  else if (exhaustiveAsk || deepResearch) depth = "exhaustive";
  else if (detailedAsk || expansionAsk || longForm) depth = "detailed";
  if (!conciseAsk && expansionAsk && previousAnswerState?.depth === "exhaustive") depth = "exhaustive";
  const depthRequested = conciseAsk || exhaustiveAsk || detailedAsk || expansionAsk || deepResearch;

  let targetWords;
  if (conciseAsk) targetWords = DEPTH_TARGETS.concise;
  else if (longForm === "background") targetWords = depth === "exhaustive" ? DEPTH_TARGETS.exhaustive : 1400;
  else if (longForm) targetWords = depth === "exhaustive" ? DEPTH_TARGETS.exhaustive : 1800;
  else if (depthRequested || presentation.kind === "text") targetWords = DEPTH_TARGETS[depth];
  else targetWords = base.maxWords;

  let structure = [...base.structure];
  if (longForm === "story") structure = ["setup", "turning points", "ending", "what it means"];
  else if (longForm === "background") {
    structure = [
      "how the stories connect",
      "origins of the conflict",
      "the main people and their roles",
      "the war and its aftermath",
      "the connection to the Odyssey",
      "history versus myth",
    ];
  } else if (longForm === "advisory") {
    structure = ["what matters", "named options", "trade-offs", "recommendation"];
  } else if (structure.length === 0) {
    structure = [...DEPTH_COVERAGE[depth]];
  }
  const minWords =
    targetWords >= 1800
      ? Math.round((targetWords * 0.65) / 50) * 50
      : targetWords >= 1000
        ? 650
        : 0;
  return {
    depth,
    ...(singleSentence ? { singleSentence } : {}),
    targetWords,
    minWords,
    structure,
    coverage: [...structure],
    // Kept for older callers. The engine treats this as a target alongside
    // targetWords, never as a hard truncation point.
    maxWords: targetWords,
  };
};

/**
 * Build the plan. `decide()` remains the policy authority; this shapes its
 * answer into the contract the engine and renderer read.
 */
export function buildPlan({
  intent,
  routed,
  question,
  context = [],
  images = 0,
  region = "",
  reasoningMode = "",
  deepResearch = false,
  previousAnswerState = null,
} = {}) {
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
  const photoAnnotation = images > 0 && requestsPhotoAnnotation(question);
  if (routed?.noTools || photoAnnotation || (noToolRouted && conversational && !requestsFreshEvidence(question))) {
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
  let presentation = photoAnnotation ? CARD_FOR.text : presentationFor({ routed, intent, question, context });
  // A trust question is an evidence question, not a picture question. Check the
  // wording as well as the evidence mode: a conversational follow-up can be
  // forced to stable evidence while still asking whether a sender is genuine.
  const trustQuestion =
    evidence.mode === "reputation" || evidence.mode === "verification" || TRUST_ASK.test(String(question || ""));
  if (trustQuestion && presentation.kind === "visual") {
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
    "github_search",
    "cloudflare",
    "sg_data",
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
  // "The full story" and open option questions are shape requests, not topics.
  // They also buy a deeper evidence packet before the writer starts.
  const questionText = String(question || "");
  const fullStory =
    /\b(full (?:story|plot|synopsis)|plot synopsis|detailed (?:plot|synopsis|story)|ending explained)\b/i.test(
      questionText,
    );
  const advisory =
    !fullStory &&
    questionText.length > 80 &&
    /\b(what (?:other )?(?:features|options|tools|servers|apis|integrations) (?:are|is) (?:out there|available)|what else (?:is|is there|are there)|what are the options|recommend|suggest|what would you|how would you|help me (?:choose|decide|plan)|landscape|ecosystem|best way to|what should i (?:build|integrate|use)|structured briefing|pros and cons|compare\b.{0,80}\bin depth)\b/i.test(
      questionText,
    );
  const background =
    !fullStory &&
    !advisory &&
    /\b(backstory|background|origins?|how (?:do|does|are|is) .{0,80}connect(?:ed)?|relationship between)\b/i.test(questionText);
  const longForm = fullStory ? "story" : advisory ? "advisory" : background ? "background" : "";
  if (longForm === "story" && presentation.kind === "text" &&
      /\b(film|movie)\b/i.test(questionText) && !/\b(?:no|without) (?:a |the )?(?:images?|pictures?|posters?)\b/i.test(questionText)) {
    const deny = presentation.forbiddenTools.filter((tool) => tool !== "image_search");
    presentation = { ...presentation, poster: true, forbiddenTools: deny, tools: { allow: [], deny } };
  }
  if (longForm === "background") {
    // Explanatory background is not a fact-check. Sources support citations,
    // but well-established mythological/historical background may be explained
    // from model knowledge instead of refusing entire sections.
    evidence.allowKnowledge = true;
    evidence.explanatory = true;
  }
  // Tools are permissioned by the user's switches, not by a judgement about
  // the question. A web-shaped question used to remove Gmail here, which turned
  // "which invitation do you mean?" — a follow-up about mail just read — into a
  // web search. An unused tool costs nothing; a missing one costs the answer.
  const deniedTools = new Set([
    ...(Array.isArray(routed?.deny) ? routed.deny : []),
    ...(presentation.forbiddenTools || presentation.tools?.deny || []),
    ...(trustQuestion && !presentation.poster ? IMAGE_TOOLS : []),
  ]);
  const allowedTools = new Set([
    ...(Array.isArray(routed?.delegate) ? routed.delegate : []),
    ...(presentation.allowedTools || presentation.tools?.allow || []),
  ]);
  for (const tool of deniedTools) allowedTools.delete(tool);
  const steps = stepsFor({
    routed,
    presentation,
    question,
    evidence,
    intent,
    context,
    region,
    reasoningMode,
    deepResearch,
    longForm,
  }).filter((step) => !deniedTools.has(step.tool));
  const publicResearch = steps.find(({ tool }) => tool === "research");
  const privateInput = /\b(?:my|our)\s+(?:emails?|inbox|calendar|account|files?|documents?|messages?)\b/i.test(questionText);
  const eligibleResearch = publicResearch && !privateInput && !looksLikeQuestionnaire(question) &&
    [undefined, "none", "research", "web_search"].includes(routed?.tool);
  const researchRequirements = eligibleResearch
    ? (intent?.requirements || []).filter(({ label, query }) => label && query).slice(0, 4)
    : [];
  if (eligibleResearch && fullStory && researchRequirements.length < 2) {
    researchRequirements.push(
      { label: "The setup and major turning points", query: publicResearch.args.queries?.[0] || publicResearch.args.query },
      { label: "The ending and fates of the main characters", query: publicResearch.args.queries?.[1] || publicResearch.args.query },
    );
  }
  if (researchRequirements.length >= 2 && !fullStory) {
    publicResearch.args.queries = [...new Set([
      ...researchRequirements.map(({ query }) => query),
      ...(publicResearch.args.queries || []),
    ])].slice(0, 4);
    publicResearch.args.pages = Math.max(Number(publicResearch.args.pages) || 0, publicResearch.args.queries.length);
    publicResearch.args.prioritizePlanned = true;
  }
  // A multi-part decision gets a sectioned brief instead of a compact answer.
  // A questionnaire is never a brief: its sections are the user's questions,
  // not an argument to build.
  const brief = looksLikeQuestionnaire(question) ? null : briefFor(String(question || ""));
  const prose = proseContract({
    presentation,
    question: questionText,
    deepResearch: deepResearch === true,
    longForm,
    previousAnswerState,
  });
  const plan = {
    version: 1,
    intent: intent?.intent || "answer",
    topic: routed?.audit?.topic || intent?.topic || "",
    subject: { kind: subjectKind({ intent, presentation }) },
    steps,
    tools: {
      allow: [...allowedTools],
      deny: [...deniedTools],
    },
    presentation,
    evidence,
    researchRequirements,
    brief,
    prose,
    longForm,
    audit: routed?.audit || {},
  };
  return plan;
}

/** Remove steps/tools the request did not actually offer. If a required asset
 * tool is unavailable, fall back to text rather than promising a missing card. */
export function planWithAvailableTools(plan, offeredNames) {
  if (!plan) return plan;
  const offered = offeredNames instanceof Set ? offeredNames : new Set(Array.isArray(offeredNames) ? offeredNames : []);
  const steps = (plan.steps || []).filter((step) => offered.has(step.tool));
  const allow = (plan.tools?.allow || []).filter((tool) => offered.has(tool));
  let presentation = plan.presentation;
  const assetKinds = new Set(["visual", "image", "document", "map", "flight", "route"]);
  const requiredTools = presentation?.allowedTools || presentation?.tools?.allow || [];
  const missingAssetTool =
    presentation?.kind === "image"
      ? !["generate_image", "edit_image"].some((tool) => offered.has(tool))
      : presentation?.kind === "document"
        ? !["create_document", "create_file"].some((tool) => offered.has(tool))
        : presentation?.kind === "route"
          ? !["transit_route", "mapbox_route"].some((tool) => offered.has(tool))
          : requiredTools.some((tool) => !offered.has(tool));
  if (assetKinds.has(presentation?.kind) && missingAssetTool) {
    presentation = { ...CARD_FOR.text, source: "writer" };
  }
  return {
    ...plan,
    steps,
    presentation,
    tools: { allow, deny: [...new Set(plan.tools?.deny || [])] },
  };
}

/** Fenced blocks present in an answer, by language. */
export function cardsIn(text) {
  return new Set(
    [...String(text || "").matchAll(/```([A-Za-z][\w-]*)/g)].map((match) => match[1].toLowerCase()),
  );
}

const PLAIN_FENCES = new Set(["", "text", "txt", "plain", "plaintext"]);
const inferredCard = (body) => {
  const value = String(body || "").replace(/^(?:TRANSITBLOCK|FLIGHTBLOCK|MAPBLOCK|SPECBLOCK):\s*/m, "").trim();
  if (!value.startsWith("{")) return "";
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return "";
    if (typeof parsed.flight === "string") return "flight";
    if (parsed.from && parsed.to && Array.isArray(parsed.options)) return "transit";
    if (Array.isArray(parsed.layers)) return "architecture";
    if (Array.isArray(parsed.steps) && (parsed.hero || parsed.title)) return "infographic";
    if (Array.isArray(parsed.labels) && Array.isArray(parsed.values)) return "chart";
    if (typeof parsed.name === "string" && (Array.isArray(parsed.facts) || parsed.image)) return "place";
    if (Array.isArray(parsed.images)) return "gallery";
    if (Array.isArray(parsed.rows)) return "spec";
    if (parsed.left && parsed.right) return "compare";
    if (Array.isArray(parsed.events)) return "timeline";
    if (Array.isArray(parsed.stats)) return "stat";
    if (parsed.kind && parsed.text) return "callout";
  } catch {
    return "";
  }
  return "";
};

/** The renderer and sanitizer must agree on what a fence means. */
export function cardKindForFence(language, body) {
  const lang = String(language || "").toLowerCase();
  if (STRUCTURED_CARDS.includes(lang)) return lang;
  return PLAIN_FENCES.has(lang) ? inferredCard(body) : "";
}

/** Structured cards, including card JSON the renderer guesses from a plain fence. */
const structuredCardsIn = (text) => {
  const cards = new Set();
  const pattern = /```([A-Za-z][\w-]*)?[^\S\r\n]*\r?\n([\s\S]*?)```/g;
  let match = pattern.exec(String(text || ""));
  while (match) {
    const kind = cardKindForFence(match[1] || "", match[2]);
    if (kind) cards.add(kind);
    match = pattern.exec(String(text || ""));
  }
  return cards;
};

/**
 * Does the answer contain what the plan said it must, and only what it allowed?
 *
 * This is deterministic: no second model call, no opinion. A missing required
 * card, a forbidden card, or an unsolicited structured card in a text answer is
 * a failed post-condition. Ordinary markdown and ordinary code fences are not
 * cards and remain valid.
 */
export function verifyAnswer(plan, text) {
  const fenced = cardsIn(text);
  const cards = structuredCardsIn(text);
  const presentation = plan?.presentation || {};
  const required = presentation.required && Array.isArray(presentation.cards) ? presentation.cards : [];
  const allowed = Array.isArray(presentation.allowedCards)
    ? presentation.allowedCards
    : presentation.kind === "text"
      ? []
      : required;
  const forbiddenPolicy = Array.isArray(presentation.forbiddenCards)
    ? presentation.forbiddenCards
    : presentation.kind === "text"
      ? STRUCTURED_CARDS
      : [];
  // A native flow card and a Mermaid block are both a diagram.
  const alternatives = {
    mermaid: ["mermaid", "flow"],
    flow: ["flow", "mermaid"],
    architecture: ["architecture", "mermaid", "flow"],
  };
  const missing = required.filter(
    (card) => !(alternatives[card] || [card]).some((name) => cards.has(name)),
  );
  const forbidden = [...new Set(forbiddenPolicy.filter((card) => cards.has(card)))];
  const unexpected =
    presentation.kind === "text" ? [...cards].filter((card) => !allowed.includes(card)) : [];
  return {
    ok: missing.length === 0 && forbidden.length === 0 && unexpected.length === 0,
    cards: [...new Set([...fenced, ...cards])],
    missing,
    forbidden,
    unexpected,
  };
}

/** Contract guard: every plan must say what the answer contains. */
export function assertPlanShape(plan) {
  const problems = [];
  if (!plan || typeof plan !== "object") problems.push("plan is not an object");
  if (!plan?.presentation?.kind) problems.push("no presentation kind");
  if (
    !Array.isArray(plan?.presentation?.cards) ||
    !Array.isArray(plan?.presentation?.allowedCards) ||
    !Array.isArray(plan?.presentation?.forbiddenCards)
  ) {
    problems.push("no presentation card allow/forbid policy");
  }
  if (
    !Array.isArray(plan?.presentation?.allowedTools) ||
    !Array.isArray(plan?.presentation?.forbiddenTools)
  ) {
    problems.push("no presentation tool allow/forbid policy");
  }
  if (!Array.isArray(plan?.steps)) problems.push("no steps array");
  if (!plan?.tools || !Array.isArray(plan.tools.allow) || !Array.isArray(plan.tools.deny)) {
    problems.push("no tools allow/deny");
  }
  if (!plan?.prose || typeof plan.prose.maxWords !== "number") problems.push("no prose budget");
  if (!["concise", "standard", "detailed", "exhaustive"].includes(plan?.prose?.depth)) {
    problems.push("no prose depth");
  }
  if (
    typeof plan?.prose?.targetWords !== "number" ||
    typeof plan?.prose?.minWords !== "number" ||
    !Array.isArray(plan?.prose?.coverage)
  ) {
    problems.push("no executable prose coverage contract");
  }
  if (!plan?.evidence || typeof plan.evidence.mode !== "string") problems.push("no evidence policy");
  return problems;
}
