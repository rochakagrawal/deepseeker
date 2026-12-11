/**
 * Intent, not tool choice.
 *
 * The old router was asked "which tool?" and answered with an execution
 * decision. A pasted employment questionnaire containing the word "status"
 * then ran a flight lookup, because the model had both the permission and the
 * context to guess. This layer only says what the message is about; a policy
 * decides whether anything may run.
 *
 * Deterministic checks come first, because "track AI 2381" and a 4,000 word
 * form do not need a model to classify them.
 */
import { flightDateFor, flightNumberFrom } from "./flightDate.js";
import { looksLikeQuestionnaire } from "./evidence.js";

export const FORM_LINES = 4;

/**
 * One definition, in evidence.js, because a form is an evidence policy before
 * it is a routing decision. This name stays for the callers that predate it.
 */
export function looksLikeForm(question) {
  return looksLikeQuestionnaire(question);
}

const result = (intent, topic, proposed, entities = {}, extra = {}) => ({
  intent,
  topic,
  proposed,
  entities,
  answerFrom: intent === "form" ? "conversation" : proposed === "none" ? "" : "web",
  requiresExternalData: intent === "lookup" || intent === "follow_up",
  confidence: 1,
  source: "heuristic",
  ...extra,
});

const PHOTO_NOUN = "(?:photos?|photographs?|pictures?|images?|galleries|gallery)";
const VAGUE_FOLLOW_UP =
  /^(?:(?:show|display|find|get|fetch|see|view)\s+(?:me\s+)?)?(?:(?:some\s+)?(?:photos?|photographs?|pictures?|images?|galleries|gallery)|(?:more|another)\s+(?:photos?|photographs?|pictures?|images?)|more|and|it|that|this|them|tell me more|go on|what about (?:it|that|them))(?:\s+of\s+(?:it|that|this|them))?[\s?!.,]*$/i;

const messageText = (content) => {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
    .join(" ")
    .trim();
};

/** The latest earlier user message that can supply a follow-up's subject. */
export function previousUserSubject(context = [], current = "") {
  const currentText = messageText(current).replace(/\s+/g, " ").trim();
  const messages = Array.isArray(context) ? context : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const text = messageText(message.content).replace(/\s+/g, " ").trim();
    if (!text || text.length <= 3 || text === currentText || VAGUE_FOLLOW_UP.test(text)) continue;
    return text;
  }
  return "";
}

const SHOW_ME_HOW = /\bshow\s+(?:me\s+)?how\b/i;
const EXPLANATION_HOW_TO = new RegExp(
  `${SHOW_ME_HOW.source}|^\\s*(?:please\\s+)?how\\s+to\\b|\\b(?:explain|describe|tell me)\\s+how\\s+to\\b`,
  "i",
);
const HOW_TO = new RegExp(
  `${EXPLANATION_HOW_TO.source}|\\bhow\\s+(?:do|can|should|would)\\s+i\\b`,
  "i",
);

const structuralAsk = (text, nouns) => {
  if (HOW_TO.test(text)) return false;
  const asked = new RegExp(
    `\\b(draw|create|make|build|design|render|produce|sketch|visuali[sz]e|illustrate|diagram|chart|plot|map out)\\b[^.!?]{0,45}\\b${nouns}\\b`,
    "i",
  );
  const shown = new RegExp(`\\bshow\\s+(?:me\\s+)?(?:a|an|the)?\\s*${nouns}\\b`, "i");
  return asked.test(text) || shown.test(text);
};

/**
 * Presentation requests in the current message. A classifier's subject or
 * visual hint is deliberately not an input: naming a person, place or product
 * is not a request for a photograph.
 */
export function presentationRequests(question = "", context = []) {
  const text = String(question || "").replace(/\s+/g, " ").trim();
  const createImage =
    !HOW_TO.test(text) &&
    (/\b(generate|draw|create|make|design|imagine|render|produce|sketch|paint)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:new\s+)?(?:image|picture|photo|photograph|illustration|logo|artwork|graphic)\b/i.test(
      text,
    ));
  const animateImage = !HOW_TO.test(text) && /\banimate\s+(?:me\s+)?(?:an?\s+|the\s+|this\s+|that\s+)?(?:image|picture|photo|graphic)\b/i.test(text);
  const editImage =
    !createImage &&
    !HOW_TO.test(text) &&
    (/\b(edit|change|modify|update|restyle)\b[^.!?]{0,40}\b(photo|picture|image|graphic)\b/i.test(text) ||
      /\b(remove|replace|add)\b[^.!?]{0,50}\b(?:from|in|on|to)\s+(?:this|that|the)\s+(?:photo|picture|image)\b/i.test(text));
  const generatedImage = createImage || editImage || animateImage;
  const imageAction = animateImage ? "unsupported" : createImage ? "generate" : editImage ? "edit" : "";
  const document =
    !HOW_TO.test(text) &&
    (/\b(create|make|build|generate|draft|write|prepare|produce)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:new\s+)?(?:one[- ]page\s+)?(?:pdf|docx|pptx|slides?|one[- ]pager|document|report|spreadsheet|xlsx?|excel|csv)\b/i.test(
      text,
    ) ||
      /\b(turn|convert|export|rewrite|redo|regenerate|reformat|package|compile|assemble)\b[^.!?]{0,65}\b(pdf|docx|pptx|slides?|one[- ]pager|document|report|spreadsheet|xlsx?|excel|csv)\b/i.test(
        text,
      ));
  const chart = !generatedImage && structuralAsk(text, "(?:bar|line|pie|column)?\\s*(?:chart|plot|graph)");
  const map =
    !generatedImage &&
    !HOW_TO.test(text) &&
    /\b(show|display|open|view|find|get|draw|create|build|generate|produce)\s+(?:me\s+)?(?:a|an|the)?\s*map\b/i.test(text);
  const infographic = !generatedImage && structuralAsk(text, "(?:infographic|one[- ]pager|visual summary|at a glance)");
  const architecture = !generatedImage && structuralAsk(text, "(?:architecture|layers?|platform stack)");
  const diagram =
    !generatedImage &&
    structuralAsk(text, "(?:flow\\s*chart|diagram|workflow|architecture|process map|org chart)");
  const action = generatedImage || document || chart || map || infographic || architecture || diagram;

  // "Show me how…" and how-to questions mention steps, maps and pictures, but
  // ask for an explanation rather than an asset.
  const asksToSee =
    new RegExp(
      `\\b(show|display|find|get|fetch|send|share|post|give|see|view|search(?:\\s+for)?|look up)\\b[^.!?]{0,55}\\b${PHOTO_NOUN}\\b`,
      "i",
    ).test(text) ||
    new RegExp(`\\b(?:i\\s+(?:want|need)|i'd like|i would like)\\b[^.!?]{0,40}\\b${PHOTO_NOUN}\\b`, "i").test(
      text,
    ) ||
    new RegExp(`^\\s*(?:please\\s+)?(?:a|an|the|some|more|any)?\\s*${PHOTO_NOUN}\\s+of\\s+\\S+`, "i").test(
      text,
    );
  const looksLike =
    /^\s*(?:please\s+)?what\s+(?:does|do|did)\s+.{2,90}?\s+look(?:s|ed)?\s+like\b/i.test(text) ||
    /\bshow\s+(?:me\s+)?what\s+.{2,90}?\s+look(?:s|ed)?\s+like\b/i.test(text);
  const bareFollowUp =
    VAGUE_FOLLOW_UP.test(text) &&
    (new RegExp(`^${PHOTO_NOUN}`, "i").test(text) ||
      new RegExp(`^(?:more|another)\\s+${PHOTO_NOUN}`, "i").test(text));
  const hasSubject = Boolean(previousUserSubject(context, text));
  const photo = !action && !HOW_TO.test(text) && (asksToSee || looksLike || (bareFollowUp && hasSubject));
  const gallery =
    photo &&
    (/\bgaller(?:y|ies)\b/i.test(text) ||
      /\b(?:photos|photographs|pictures|images)\b/i.test(text) ||
      /\b(?:multiple|several|more|many|a few|a couple of|couple of)\s+(?:of\s+)?(?:photos?|photographs?|pictures?|images?)\b/i.test(
        text,
      ) ||
      /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:photos?|photographs?|pictures?|images?)\b/i.test(
        text,
      ));
  return {
    photo,
    gallery,
    generatedImage,
    imageAction,
    document,
    chart,
    map,
    infographic,
    architecture,
    diagram,
    howTo: HOW_TO.test(text),
    explanationHowTo: EXPLANATION_HOW_TO.test(text),
  };
}

/**
 * The cases where the answer is obvious without a model call. Returning null
 * means "ask the classifier".
 */
export function heuristicIntent(question) {
  const text = String(question || "");
  if (!text.trim()) return result("answer", "empty", "none");
  if (looksLikeForm(text)) return result("form", "questionnaire", "none", {}, { confidence: 0.99 });

  const flight = flightNumberFrom(text);
  if (flight && /\b(track|where is|status|airborne|in the air|landed|land|depart|gate|terminal|delay)\b/i.test(text)) {
    return result("lookup", `flight ${flight}`, "flight", { flightNumber: flight }, { confidence: 0.98 });
  }
  // "Make a one-page PDF" is an action, deterministically. Left to the
  // classifier it became a text answer, and no document was produced.
  if (
    /\b(make|create|build|generate|draft|write|prepare|produce)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:new\s+)?(?:one[- ]page\s+)?(?:pdf|docx|pptx|slides?|one[- ]pager|document)\b/i.test(
      text,
    ) ||
    /\b(turn|convert|export|rewrite|redo|regenerate|reformat|package|compile|assemble)\b[\s\S]{0,60}\b(pdf|docx|pptx|slides?|one[- ]pager|document)\b/i.test(
      text,
    )
  ) {
    return result("action", "document", "document", {}, { confidence: 0.9 });
  }
  if (/\b(my|our)\s+(inbox|e-?mails?|mail|gmail)\b|\bunread\b|\bwhat needs (a )?response\b/i.test(text)) {
    return result("lookup", "email", "gmail", {}, { confidence: 0.9 });
  }
  if (/\b(my|our)\s+(calendar|schedule|meetings?|diary)\b|\bam i free\b|\bfree slots?\b/i.test(text)) {
    return result("lookup", "calendar", "calendar", {}, { confidence: 0.9 });
  }
  // Exact arithmetic goes to the calculator, not to mental maths: "17% of 240"
  // was answered directly and happened to be right, but the model can be wrong
  // on a decimal and the calculator cannot.
  //
  // A link is a source to read, not an expression: a date in a URL slug
  // ("...-november-28-2026/...") used to read as "28 - 2026" and sent a news
  // question to Wolfram with the whole message as the query.
  const withoutLinks = text.replace(/https?:\/\/\S+/gi, " ");
  const yearRange = /\b(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\b/.test(withoutLinks);
  // A hyphen between digits with no spaces is a date, range, phone or id, not
  // subtraction. Only a spaced hyphen is arithmetic.
  if (
    !yearRange &&
    /\b\d+(?:\.\d+)?\s*(?:%|percent)\s+of\s+\d+\b|\b\d+\s*[+*/^]\s*\d+\b|\b\d+\s+-\s+\d+\b/i.test(
      withoutLinks,
    )
  ) {
    return result("lookup", "calculation", "math", {}, { confidence: 0.9 });
  }
  // A named ticker with a market word is a quote, deterministically.
  if (/\b(stock|share price|trading at|market cap|ticker|quote)\b/i.test(text)) {
    const symbol = (text.match(/\$([A-Za-z]{1,5})\b/) || text.match(/\b([A-Z]{2,5})\b/) || [])[1];
    // A bare capitalised word is usually an acronym, not a listing.
    const looksLikeTicker = Boolean(symbol) && (/\$/.test(text) || /\b[A-Z]{2,5}\b/.test(text));
    if (looksLikeTicker) {
      return result("lookup", `quote ${symbol.toUpperCase()}`, "market", { symbol: symbol.toUpperCase() }, { confidence: 0.9 });
    }
  }
  // "Livia to Changi Airport Singapore" is a route even without "how do I
  // get". A bare A to B with no place cue is not (for example "ways to sleep").
  const barePair = text.match(
    /^\s*([\p{L}][\p{L}\p{N}\s'’.-]{1,60}?)\s+to\s+([\p{L}][\p{L}\p{N}\s'’.-]{1,60})\s*$/iu,
  );
  if (
    barePair &&
    !/^\s*(how|which|what|where|when|why|can|could|do|does|is|are|should)\b/i.test(text) &&
    /\b(singapore|airport|terminal|station|mrt|lrt|interchange|mall|hospital|university|polyclinic|road|avenue|drive|street|crescent|close|lane|park)\b/i.test(
      text,
    )
  ) {
    return result(
      "lookup",
      `route ${barePair[1].trim()} to ${barePair[2].trim()}`,
      "transit",
      { from: barePair[1].trim(), to: barePair[2].trim() },
      { confidence: 0.88 },
    );
  }

  // Directions are a pattern too: "from X to Y" is not a judgement call.
  if (
    /\b(how (?:do|can) (?:i|we) (?:get|go)|directions|mrt|lrt|bus stop|transit)\b/i.test(text) ||
    (/\b(?:route|bus|train)\b/i.test(text) &&
      /\b(singapore|mrt|lrt|interchange|station|terminal|bus stop)\b/i.test(text))
  ) {
    const pair =
      text.match(/\bfrom\s+(.+?)\s+to\s+(.+?)(?:[?.!]|$)/i) ||
      text.match(/\bbetween\s+(.+?)\s+and\s+(.+?)(?:[?.!]|$)/i);
    if (pair) {
      const clean = (value) =>
        value.trim().replace(/\s+by\s+(?:mrt|bus|train|taxi|car|foot|walk)$/i, "").trim();
      const from = clean(pair[1]);
      const to = clean(pair[2]);
      if (from && to) return result("lookup", "directions", "transit", { from, to }, { confidence: 0.9 });
    }
  }
  // A named landmark is still a text answer. This runs last so it cannot steal
  // directions, mail, maths or a flight, and it must not imply a photograph.
  const businessUse = /\b(market share|market outlook|revenue|loan|forecast|strategy|analysis|report|pricing)\b/i.test(
    text,
  );
  if (
    !/\b(from\b.+\bto\b|how (?:do|can) i (?:get|go)|directions|route)\b/i.test(text) &&
    !businessUse &&
    text.length < 160 &&
    /\b(tower|bridge|cathedral|basilica|church|museum|palace|castle|monument|statue|memorial|park|garden|zoo|stadium|arena|airport|station|beach|island|mountain|volcano|waterfall|river|lake|temple|shrine|mosque|market|square|fountain)\b/i.test(
      text,
    )
  ) {
    return result("answer", "place", "none", {}, { confidence: 0.7 });
  }
  return null;
}

export const INTENT_SCHEMA = `{"intent":"answer|lookup|form|action|follow_up|clarify","topic":"three to six words","requires_external_data":true|false,"proposed":"none|web|flight|gmail|calendar|market|math|map|transit|github|cloudflare|sg_data|document|image|other","entities":{"flight_number":"","symbol":"","location":"","url":""},"visual":"photo|diagram|none","evidence":"stable|current|reputation|verification|decision","subject":"physical|person|abstract|process|data|form","effort":"quick|standard|deep","reasoning":"none|low|normal|high","answer_from":"conversation|web|both (required)","queries":["2 to 4 short web searches, each a different source or angle; never rephrase the same query. For prices, promos, vouchers or availability, name the marketplace, the brand or retailer, and a bank or deal source separately."],"requirements":[{"label":"one explicit thing the user needs","query":"a precise public lookup for it"}],"confidence":0.0}`;

/** 300 characters of lead-in, 400 of the actual ask at the end. */
const excerpt = (question) => {
  const text = String(question || "");
  if (text.length <= 700) return text;
  return `${text.slice(0, 300)}\n…\n${text.slice(-400)}`;
};

export function intentPrompt(question, recent = "", region = "", { images = 0 } = {}) {
  return [
    "Classify one user message. Do not choose a tool and do not answer it; describe what it needs.",
    `Return JSON only, in this shape: ${INTENT_SCHEMA}`,
    "",
    `Current date: ${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date())} (Singapore).`,
    "Rules:",
    "- A pasted questionnaire, survey or form with numbered questions is intent form, requires_external_data false, proposed none.",
    "- Definitions, explanations, code, arithmetic, translations, opinions and settled facts are answer, false, none.",
    "- News, prices, scores, schedules, releases, current events or anything that changes are lookup, true, web.",
    "- The user's own email is gmail; their own calendar is calendar.",
    "- A flight number with track, where, status, land, gate or delay is flight.",
    "- A stock, ticker or exchange rate is market; an exact calculation is math.",
    "- evidence: reputation when judging a company, sender, domain or service; verification when checking whether a claim or story is true; decision when recommending, comparing options or weighing a choice; current for facts that change or a present state (\"still\", \"currently\", \"now\", rules, prices, routes); stable for definitions and settled knowledge.",
    // A specific real thing is checkable, even when the question sounds like an explanation.
    "- A question about a particular named place, exhibit, product, building or event — how it was built, what it is made of, whether it is natural or artificial, who made it — is verification, not stable: the venue or the maker has published the fact.",
    "- If the user says where they are or what they are looking at, the question is about that specific thing, not about the general category.",
    "- subject: physical for places, animals, plants, food and machines; person for a named or described individual; process for flows and architectures; data for numbers and lookups; form for questionnaires; abstract otherwise. Subject never implies a visual presentation.",
    "- visual: none by default. A named person, place, company, vehicle, animal, plant, dish, product or event is still a text answer unless the current message explicitly asks to see, find or show a real photograph, picture or image.",
    "- visual: photo only for an explicit current-turn real-photo request. A bare 'show me how…' is not one. Generate/draw/create image requests are actions, not photo searches; documents, charts, maps, flights and routes also take precedence over photographs. Reputation and verification questions never use photo.",
    "- visual: diagram only when the current message explicitly asks for a flowchart, diagram, workflow visualization or architecture. Otherwise visual none.",
    "- An attachment is material to read, not a request for another photo. Use visual none unless the current message explicitly asks for another photograph.",
    images > 0
      ? "- Photos are attached. For identification or troubleshooting of the pictured object, use the attachments as evidence. Do not ask for stock photographs or generic installation research. Search for a manual only if the user requests it or gives a specific model."
      : "",
    "- The user's own Cloudflare account is cloudflare; code on GitHub is github; official Singapore statistics is sg_data; a place on a map is map; a Singapore route is transit.",
    "- A request to produce a document or a picture is action, false, document or image.",
    "- The current message decides. The conversation only fills a missing reference, such as 'what about tomorrow' after a flight.",
    "- answer_from: conversation when the answer is in this conversation, the user's saved profile or notes, or their own words (recall, summarise, talking points, what did I say, prepare for my meeting, who am I). This holds even when those notes mention places, companies or people. web when it needs facts from outside. both only when it needs the conversation and an external fact.",
    region
      ? `- The user's selected region is ${region}. For a local question (an event, a venue, "near me", what is on this week), include that place in queries. Do not add it to a question about another country or a global topic.`
      : "",
    "- For research with multiple requested outcomes, list up to four distinct requirements and their public lookup queries. Separate independently checkable facts even if they refer to one entity. Preserve scope, dates, location, constraints, and named entities. Use an empty list for simple lookups and requests about private data. Queries must contain only details intended for public search.",
    "- If it is genuinely unclear, intent clarify, false, none.",
    "",
    recent ? `Recent conversation:\n${recent}` : "",
    `Message: ${excerpt(question)}`,
  ].join("\n");
}

const INTENTS = ["answer", "lookup", "form", "action", "follow_up", "clarify"];
const PROPOSED = ["none", "web", "flight", "gmail", "calendar", "market", "math", "map", "transit", "github", "cloudflare", "sg_data", "document", "image", "other"];

export function parseIntent(raw) {
  const match = /\{[\s\S]*\}/.exec(String(raw || ""));
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    const validIntent = INTENTS.includes(parsed.intent);
    const intent = validIntent ? parsed.intent : "answer";
    const proposed = PROPOSED.includes(parsed.proposed) ? parsed.proposed : "none";
    const confidence = Number(parsed.confidence);
    const sure = validIntent && Number.isFinite(confidence) && confidence >= 0.6;
    return {
      intent,
      topic: String(parsed.topic || "").slice(0, 60),
      proposed,
      // An invalid enum or a low confidence score is "unknown", and unknown
      // means look rather than assume. The old default answered from priors.
      requiresExternalData: sure ? parsed.requires_external_data === true : true,
      entities: parsed.entities && typeof parsed.entities === "object" ? parsed.entities : {},
      visual: ["photo", "diagram", "none"].includes(parsed.visual) ? parsed.visual : "none",
      evidence: sure && ["stable", "current", "reputation", "verification", "decision"].includes(parsed.evidence)
        ? parsed.evidence
        : "",
      subject: ["physical", "person", "abstract", "process", "data", "form"].includes(parsed.subject)
        ? parsed.subject
        : "",
      effort: ["quick", "standard", "deep"].includes(parsed.effort) ? parsed.effort : "standard",
      reasoning: ["none", "low", "normal", "high"].includes(parsed.reasoning) ? parsed.reasoning : "",
      answerFrom: ["conversation", "web", "both"].includes(parsed.answer_from) ? parsed.answer_from : "",
      // The planner's own decomposition of the question. Empty when the model
      // did not split it, in which case research falls back to its own angles.
      queries: Array.isArray(parsed.queries)
        ? [...new Set(parsed.queries.filter((entry) => typeof entry === "string" && entry.trim()))]
            .map((entry) => entry.trim().slice(0, 120))
            .slice(0, 4)
        : [],
      requirements: sure && Array.isArray(parsed.requirements)
        ? parsed.requirements.slice(0, 4).filter((item) => item && typeof item === "object").flatMap(({ label, query }) =>
            typeof label === "string" && label.trim() && typeof query === "string" && query.trim()
              ? [{ label: label.trim().slice(0, 140), query: query.trim().slice(0, 180) }]
              : [],
          )
        : [],
      confidence: Number.isFinite(confidence) ? confidence : 0.5,
      source: "classifier",
    };
  } catch {
    return null;
  }
}

/** A last-resort classification when the classifier is unavailable. */
export function fallbackIntent(question) {
  const text = String(question || "");
  if (looksLikeForm(text)) return result("form", "questionnaire", "none");
  if (/\b(news|latest|today|price|score|release[sd]?|schedule|weather)\b/i.test(text)) {
    return result("lookup", "current information", "web", {}, { confidence: 0.5 });
  }
  return result("answer", "general", "none", {}, { confidence: 0.5 });
}

export { flightDateFor };

/**
 * Whose answer wins: the classifier's, or the heuristics'.
 *
 * The model reads meaning; a regex reads vocabulary. So the parsed classifier
 * verdict is the authority, and `heuristicIntent` is the fallback for a missing
 * key, a timeout, or malformed JSON. `fallbackIntent` is the last resort and
 * always returns something.
 */
export function chooseIntent({ classified = null, question = "" } = {}) {
  const parsed = parseIntent(classified?.raw);
  if (parsed) return { intent: parsed, source: "model" };
  const heuristic = heuristicIntent(question);
  if (heuristic) return { intent: heuristic, source: "heuristic" };
  return { intent: fallbackIntent(question), source: "fallback" };
}
