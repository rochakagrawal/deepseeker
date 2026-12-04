/**
 * The policy engine: the only place allowed to say "run a tool".
 *
 * The classifier describes the message; this decides what may execute. Every
 * decision is explainable: allowed, answered directly, or rejected with a
 * reason that goes into the route log.
 */
import { CAPABILITIES as REGISTRY } from "./capabilities.js";
import { answersFromContext } from "./evidence.js";
import { requestsPhotoAnnotation } from "./vision.js";
import {
  flightDateFor,
  flightFollowUp,
  flightIntent,
  flightNumberFrom,
  lastFlightNumber,
} from "./flightDate.js";

/** Capability metadata is the registry; `tool` is kept for audits. */
export const CAPABILITIES = Object.fromEntries(
  Object.entries(REGISTRY)
    .filter(([id]) => id !== "none")
    .map(([id, capability]) => [id, { ...capability, tool: capability.tools[0] || "none" }]),
);

const none = (audit, decision, reason = "") => ({
  routed: { tool: "none", args: {}, noTools: decision === "form_no_tools" },
  audit: { ...audit, decision, rejected: reason ? [{ name: audit.proposed, reason }] : [] },
});

/** Tools the classifier can name explicitly, whatever it called the message. */
const EXPLICIT_TOOLS = [
  "flight",
  "gmail",
  "market",
  "math",
  "calendar",
  "transit",
  "map",
  "document",
  "image",
];

// Skip the classifier only for tightly bounded, self-contained requests.
export function directChat(question, { deep = false, reasoningMode = "", images = 0, forceSearch = false } = {}) {
  if (deep || images || forceSearch || ["low", "high", "max"].includes(reasoningMode)) return "";
  const text = String(question || "").trim();
  if (/^[Ww]hat does [A-Z][A-Z0-9]{1,9} stand for\?(?:\s+[Aa]nswer in one (?:short )?sentence\.?)?$/.test(text)) return "direct_terminology";
  if (/^(?:hi|hello|hey|thanks|thank you|many thanks)[.!]*$/i.test(text)) return "direct_greeting";
  if (/^(?:fix (?:the )?(?:spelling|grammar)|proofread)(?: in (?:this|the following) (?:text|sentence))?:\s+\S[\s\S]{0,600}$/i.test(text)) return "direct_proofread";
  return "";
}

function decideCore({ intent, question, context = [], deep = false, reasoningMode = "", images = 0, forceSearch = false } = {}) {
  const audit = {
    intent: intent?.intent || "answer",
    topic: intent?.topic || "",
    proposed: intent?.proposed || "none",
    decision: "answer_directly",
    rejected: [],
  };
  if (images > 0 && requestsPhotoAnnotation(question)) {
    return {
      routed: { tool: "none", args: {}, noTools: true, answerFrom: "conversation" },
      audit: { ...audit, decision: "photo_annotation" },
    };
  }
  const direct = directChat(question, { deep, reasoningMode, images, forceSearch });
  if (direct) {
    return {
      routed: { tool: "none", args: {}, noTools: true, answerFrom: "conversation" },
      audit: { ...audit, decision: direct },
    };
  }
  if (!forceSearch && /^\s*(?:use|rely on) only (?:these|the) (?:(?:one|two|three|four|five|[0-9]+) )?(?:following |supplied |provided )?(?:notes|passages|excerpts|text)\s*[.:]/i.test(question || "")) {
    return {
      routed: { tool: "none", args: {}, noTools: true, answerFrom: "conversation" },
      audit: { ...audit, decision: "supplied_evidence_only" },
    };
  }
  if (!intent) return none(audit, "answer_directly");

  const text = String(question || "");
  // Deep Think is a research-depth signal too, not only a longer model thought.
  // A four-part question needs at least one full page per part; High/Max gets
  // five pages rather than the same three-page packet as Auto.
  const thorough = deep || reasoningMode === "high" || reasoningMode === "max" || intent.effort === "deep";
  const effort = thorough ? "deep" : intent.effort || "standard";
  const reasoning = intent.reasoning || "";
  const visual = intent.visual || "none";

  // Deterministic evidence, before the classifier's opinion is consulted: a
  // flight number with a tracking word, or a short date-word follow-up right
  // after a flight. This rule used to live in the engine as a "router miss"
  // override, which made the engine a second authority that could undo the
  // policy's noTools verdict. It belongs here, where it is the same authority.
  const intentSaysFlight = intent.intent === "lookup" && intent.proposed === "flight";
  // A classifier can call a photo attachment a flight. Without a flight number
  // in the message or the recent thread there is nothing to look up, and the
  // wrong route also stamped "Data: Flight tracking" on a document answer.
  if (intentSaysFlight && !flightNumberFrom(text) && !flightFollowUp(text, context)) {
    // A bare number can usually be identified: "flight 2381" resolves to one
    // carrier in almost every search. Look it up and name what was found,
    // rather than making the reader supply a code the app can derive.
    return {
      routed: {
        tool: "none",
        args: {},
        hint: "The user gave a flight number without an airline. Search for that number, identify the carrier, and answer with its status only if exactly one flight matches. If several flights share the number, name the candidates and ask which one. Never invent a status.",
      },
      audit: {
        ...audit,
        decision: "rejected_no_evidence",
        rejected: [{ name: "flight", reason: "no flight number in the question or the conversation" }],
      },
    };
  }
  if (!intentSaysFlight && !["form", "action", "follow_up"].includes(intent.intent)) {
    const flight = flightIntent(text) || flightFollowUp(text, context);
    if (flight) {
      return {
        routed: {
          tool: "flight",
          args: { flight: flight.toUpperCase().slice(0, 12), date: flightDateFor(text) },
          effort: "quick",
          reasoning: "",
          visual: "",
        },
        audit: { ...audit, decision: "flight_evidence" },
      };
    }
  }

  if (intent.intent === "form") {
    // A form is answered from the user's own details. No lookup, and no tools
    // offered to the writer either: this is the case that ran a flight search.
    return {
      routed: { tool: "none", args: {}, noTools: true, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "form_no_tools" },
    };
  }
  if (
    (intent.intent === "answer" || intent.intent === "clarify") &&
    !EXPLICIT_TOOLS.includes(intent.proposed || "none")
  ) {
    return none(audit, "answer_directly");
  }
  if (intent.intent === "action") {
    // Documents, images and files are produced by the model calling its own
    // tools with content; the policy does not pre-run them, but it does tell
    // the writer which tool the request needs. Without this the writer answered
    // "I cannot create a PDF", which is false.
    const proposed = intent.proposed;
    const wantsDocument = proposed === "document" || /\b(pdf|docx|pptx|document|slide|report|one[- ]pager)\b/i.test(text);
    const wantsImage = proposed === "image" || /\b(image|picture|logo|photo)\b/i.test(text);
    const hint = wantsDocument
      ? "The user asked for a document. Call create_document with the full content now, then give the download link."
      : wantsImage
        ? "The user asked for a picture. Call generate_image, or edit_image when they mean a change to an existing photo, then show the result."
        : "";
    // A hint names a tool the writer must actually be able to call. The engine
    // builds the round's allow-list from the policy, so an unlisted tool is
    // invisible however clear the hint is.
    const delegate = wantsDocument
      ? ["create_document", "create_file"]
      : wantsImage
        ? ["generate_image", "edit_image"]
        : [];
    return {
      routed: { tool: "none", args: {}, hint, delegate },
      audit: { ...audit, decision: "action_model_tools" },
    };
  }

  // A follow-up may only use a reference that is actually in the conversation.
  if (intent.intent === "follow_up") {
    const flight = lastFlightNumber(text, context) || intent.entities?.flight_number || "";
    if (flight && /(tomorrow|today|tonight|gate|terminal|land|landed|depart|delay|status)/i.test(text)) {
      return {
        routed: {
          tool: "flight",
          args: { flight: String(flight).toUpperCase().slice(0, 12), date: flightDateFor(text) },
          effort: "quick",
          reasoning: "",
          visual: "",
        },
        audit: { ...audit, decision: "follow_up_flight" },
      };
    }
    return none(audit, "follow_up_without_reference", "no active reference for this follow-up");
  }

  const proposed = intent.proposed || "none";
  // An explicit tool proposal is the classifier's decision about what the
  // message needs, even when it called the message an "answer". Requiring
  // intent lookup here dropped every transit request the model labelled
  // answer, which then went to the web instead of the route planner.
  const explicitTool = EXPLICIT_TOOLS.includes(proposed);
  if (intent.intent !== "lookup" && !explicitTool) return none(audit, "answer_directly");

  if (proposed === "flight") {
    const flight =
      String(intent.entities?.flight_number || "").trim() ||
      flightNumberFrom(text) ||
      flightFollowUp(text, context);
    if (!flight) {
      // A flight status question without an airline code cannot be searched
      // usefully: the web does not know which "2381" the user means. Ask.
      return {
        routed: {
          tool: "none",
          args: {},
          answerFrom: "conversation",
          clarify: true,
          hint: "Ask which flight they mean (the airline code and the number, e.g. AI 2381). Do not search the web for a bare number and do not guess a status.",
        },
        audit: {
          ...audit,
          decision: "rejected_no_evidence",
          rejected: [{ name: "flight", reason: "no flight number in the question or the conversation" }],
        },
      };
    }
    return {
      routed: {
        tool: "flight",
        args: { flight: flight.toUpperCase().slice(0, 12), date: flightDateFor(text) },
        effort: "quick",
        reasoning: "",
        visual: "",
      },
      audit: { ...audit, decision: "flight" },
    };
  }

  if (proposed === "gmail") {
    return {
      routed: { tool: "gmail_search", args: { query: text }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "gmail" },
    };
  }

  if (proposed === "market") {
    const symbol = String(intent.entities?.symbol || "").trim();
    if (!symbol) return none(audit, "rejected_no_evidence", "no ticker or pair to look up");
    return {
      routed: { tool: "market", args: { kind: "quote", symbol: symbol.toUpperCase() }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "market" },
    };
  }

  if (proposed === "math") {
    return {
      routed: { tool: "wolfram", args: { query: text }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "math" },
    };
  }

  if (proposed === "github") {
    return {
      routed: { tool: "github_search", args: { query: text }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "github" },
    };
  }

  if (proposed === "cloudflare") {
    const kind = ["zones", "dns", "workers"].includes(intent.entities?.kind) ? intent.entities.kind : "zones";
    return {
      routed: { tool: "cloudflare", args: { kind, domain: String(intent.entities?.domain || "") }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "cloudflare" },
    };
  }

  if (proposed === "sg_data") {
    return {
      routed: { tool: "sg_data", args: { kind: "search", query: text }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "sg_data" },
    };
  }

  if (proposed === "map") {
    return {
      routed: { tool: "show_map", args: { place: String(intent.entities?.location || text) }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "map" },
    };
  }

  if (proposed === "transit") {
    // The classifier often names transit without extracting the two places.
    // The sentence usually has them, so read the pair rather than handing the
    // turn to a model that then forgets to call the planner.
    // "Livia to changi" has no "from" and no verb. It is still a route: the
    // classifier said so. A question ("Which MRT line goes to the airport?")
    // is not a pair, so that shape is excluded.
    const bare = !/[?]/.test(text) &&
      !/^\s*(which|what|how|where|when|who|why|is|are|can|should|do|does|will)\b/i.test(text)
      ? /^\s*(.{2,60}?)\s+to\s+(.{2,60}?)\s*$/i.exec(text)
      : null;
    const pair =
      /\bfrom\s+(.+?)\s+to\s+(.+?)(?:\s+by\s+[\w ]+)?(?:[?.!]|$)/i.exec(text) ||
      /\bbetween\s+(.+?)\s+and\s+(.+?)(?:\s+by\s+[\w ]+)?(?:[?.!]|$)/i.exec(text) ||
      bare;
    const from = String(intent.entities?.from || pair?.[1]?.trim() || "");
    const to = String(intent.entities?.to || pair?.[2]?.trim() || "");
    if (!from || !to) {
      return {
        routed: {
          tool: "none",
          args: {},
          hint: "The user asked for directions. Call transit_route with from and to before answering; do not guess the route.",
          delegate: ["transit_route", "mapbox_route", "show_map"],
        },
        audit: { ...audit, decision: "model_tools" },
      };
    }
    return {
      routed: { tool: "transit_route", args: { from, to }, effort: "quick", reasoning: "", visual: "" },
      audit: { ...audit, decision: "transit" },
    };
  }


  if (proposed === "calendar") {
    // Calendar needs a date range the writer has in context; it gets a hint and
    // its own tool round rather than a pre-emptive call with guessed arguments.
    return {
      routed: {
        tool: "none",
        args: {},
        hint: "The user asked about their own calendar. Call calendar_list_events with an explicit date range before answering; never say you have no calendar access.",
        delegate: ["calendar_list_events", "calendar_free_slots"],
      },
      audit: { ...audit, decision: "model_tools" },
    };
  }

  if (proposed === "web" || proposed === "other" || intent.requiresExternalData) {
    return {
      routed: {
        tool: "research",
        args: { query: text, pages: thorough ? 5 : effort === "quick" ? 2 : 3, deep: thorough },
        effort,
        reasoning,
        visual,
      },
      audit: { ...audit, decision: "research" },
    };
  }

  return none(audit, "answer_directly");
}

/**
 * The policy's answer, plus a permission refinement.
 *
 * A chart of numbers the model already knows needs no code runner: the writer
 * reached for run_python anyway, which spent a sandbox turn adding up six known
 * figures. Denial is narrower than switching the tool group off — research is
 * still allowed when the numbers have to be fetched.
 */
export function decide(options = {}) {
  const result = decideCore(options);
  const text = String(options?.question || "");

  // The classifier's `visual` verdict used to die inside the "answer directly"
  // branch: `none()` returned no visual, so the engine never offered
  // image_search and every landmark or animal was answered in words alone.
  if (result?.routed) {
    result.routed.visual = result.routed.visual || options?.intent?.visual || "";
    // The classifier also says where the answer lives: this conversation and
    // the profile, or the web. The engine uses it to skip the tool round.
    // Two signals, both model judgements: the explicit answer_from, and the
    // older requires_external_data flag. A plain answer that needs no outside
    // data is answered from the conversation, the profile or the model's own
    // knowledge; it does not need a tool round.
    const intentSignals = options?.intent || {};
    // A comparison or a choice needs sources even when the classifier calls it
    // a plain answer: "compare these two" cannot be answered from memory.
    const needsSources = /\b(compare|versus|vs\.?|which|should i|better value|best|worth it)\b/i.test(
      String(options?.question || ""),
    );
    // A route that already decided this turn is answerable from the
    // conversation (a flight with no code to look up) keeps its decision.
    result.routed.answerFrom =
      result.routed.answerFrom ||
      answersFromContext(options?.question) ||
      intentSignals.answerFrom === "conversation" ||
      (intentSignals.intent === "answer" &&
        intentSignals.requiresExternalData === false &&
        !needsSources)
        ? "conversation"
        : intentSignals.answerFrom || "";
    result.audit = {
      ...(result.audit || {}),
      visual: result.routed.visual || "-",
      answerFrom: result.routed.answerFrom || "-",
    };
  }
  const wantsChart = /\b(bar|line|pie|column)?\s*(chart|plot|graph)\b/i.test(text);
  const needsComputation =
    /\b(calculate|compute|simulate|solve|derive|convert|percentage|compound|regress|what is \d)/i.test(text);
  // A chart of numbers the question already states does not need a code
  // runner. The denial merges with whatever the route already denied; it used
  // to replace the list, which dropped an earlier restriction.
  if (wantsChart && !needsComputation && result?.routed) {
    result.routed.deny = [...new Set([...(result.routed.deny || []), "run_python"])];
  }

  // A diagram is not an illustration. The image model cannot place exact text
  // or connected nodes, so an infographic request that reaches generate_image
  // produces a bucket. Deny the image tools for this turn; the writer draws a
  // Mermaid block (real layout) or a flow card instead.
  const wantsDiagram = /\b(flow\s*chart|diagram|infographic|architecture|workflow|process map|org chart)\b/i.test(text);
  if (wantsDiagram && result?.routed) {
    const wantsInfographic = /\b(infographic|one[- ]pager|visual summary|snapshot|at a glance)\b/i.test(text);
    const wantsArchitecture = /\b(architecture|layers?|platform stack)\b/i.test(text);
    result.routed.deny = [...new Set([...(result.routed.deny || []), "generate_image", "edit_image"])];
    result.routed.hint = wantsInfographic
      ? "The user asked for an infographic. Gather the facts and figures only; do not generate or search for an image. The writer will draw the planned infographic."
      : wantsArchitecture
        ? "The user asked for a layered architecture. Gather the components and relationships only; do not call image tools. The writer will draw the planned architecture."
        : "The user asked for a diagram or flowchart. Gather the steps, labels and branches only; do not call image tools. The writer will draw the planned diagram.";
  }
  return result;
}
