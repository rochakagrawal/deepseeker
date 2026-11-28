/**
 * Text handling shared by the turn loop: titles, preamble detection, and the
 * stripping of tool calls that models write as prose instead of making.
 *
 * These are pure functions, which is why they live here: they are the part of
 * the Worker that can be tested without a provider, a database or a network.
 */

export function deriveTitle(text) {
  // A first line can carry markdown, a bullet, "1." or a stray asterisk. None
  // of that belongs in a title, even when it is only the fallback.
  const firstLine = String(text || "")
    .trim()
    .split("\n")[0]
    .replace(/^(?:\d+[.)]\s*|[-*•#>]+\s*)+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine || "Untitled conversation";
}

export function tidyTitle(text) {
  return String(text || "")
    .replace(/^(?:\d+[.)]\s*|[-*•#>]+\s*)+/, "")
    .replace(/^[\s"'“”‘’]+/, "")
    .replace(/[\s"'“”‘’.!]+$/, "")
    .replace(/\s+/g, " ")
    .split(" ")
    .slice(0, 5)
    .join(" ")
    .slice(0, 60)
    .trim();
}

/**
 * "Let me read the key payment emails in full." is not an answer: the model
 * announced the next step instead of taking it. Treat a short reply that
 * announces one as unfinished so the loop can give it another turn.
 */
export function looksLikePromise(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 400) return false;
  // It can open with a sentence of preamble ("IDR is clearer. Let me check…"),
  // so look for the announcement anywhere in a short reply, not just at the top.
  return /\b(let me|i'?ll|i will|i'?m going to|i am going to|next,? i|now i)\b[^.!?]{0,90}\b(read|check|look|pull|open|search|fetch|review|gather|examine|scan|list|compare|calculate|work out)\b/i.test(
    value,
  );
}

export const CONTINUE_PROMPT = "Go ahead and do it now with the tools, then answer with what you find.";

/**
 * Does this message ask for a document, rather than talking about one?
 *
 * This exists because a keyword gate used to decide whether the model was even
 * *shown* the create_document tool, and it only knew the shape "create a pdf".
 * "pls create a new pdf at the end" therefore never reached the model with a
 * tool attached, so no amount of judgement on its part could produce a file.
 *
 * A noun plus a request verb is the test. Only the tail of a message counts:
 * a long paste mentions "the report" throughout without ever asking for one.
 */
const DOCUMENT_NOUN =
  /\b(pdf|docx|pptx|doc|word\s+document|powerpoint|keynote|slide\s*deck|deck|presentation|slides?|one-?pager|report|brief|proposal|memo|letter|spreadsheet|xlsx?|excel|csv)\b/i;
const DOCUMENT_VERB =
  /\b(create|make|build|write|draft|prepare|produce|generate|export|turn|convert|rewrite|redo|regenerate|reformat|package|compile|assemble|give|send|need|want)\b/i;

export function documentRequest(message) {
  const text = String(message || "");
  const tail = text.slice(-600);
  return DOCUMENT_NOUN.test(tail) && DOCUMENT_VERB.test(tail);
}

/**
 * Does this message ask for a picture?
 *
 * The last branch is the vague one: "draw me a network diagram" has no image
 * noun, so a drawing verb with no analysis intent is treated as visual. It used
 * to swallow document asks too — "pls create a new pdf at the end" has the verb
 * *create* and no code word, so the Worker pre-generated a picture of that
 * sentence and pinned tool_choice to generate_image. A document is not a
 * drawing, so a document request is never an image request.
 */
export function imageRequest(message) {
  const lower = String(message || "").toLowerCase();
  // An explicit visual noun with a creation verb is the strong signal.
  if (
    /\b(generate|create|draw|make|render|design|produce|paint|sketch)\s+(an?\s+)?(image|picture|photo|illustration|logo|card|icon|graphic|artwork|drawing)\b/.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\b(image|picture|photo|illustration|logo|card|icon)\s+(of|showing|with)\b/.test(lower)) return true;
  if (documentRequest(message)) return false;
  // Only verbs that are visual by themselves. "Create", "make" and "design"
  // appear in ordinary requests — "create a profile", "update my memory",
  // "design a plan" — and must never spend image credits. A diagram is not a
  // picture either: that is a mermaid block.
  if (
    /\b(draw|sketch|illustrate|paint)\b/.test(lower) &&
    !/\b(code|script|function|python|sql|explain|summarise|summarize|analyse|analyze|calculate|diagram|flowchart|chart|table)\b/.test(
      lower,
    )
  ) {
    return true;
  }
  return false;
}

export const ANSWER_NOW_PROMPT =
  "Do not describe what you are about to do. Write the answer now from the results above.";
// Better than storing "Let me check…" as if it were an answer.
export const UNFINISHED_NOTE =
  "I didn't finish this one — I kept describing the next step instead of taking it. Send “continue” and I'll pick up from the results I already have.";

/**
 * Deterministic sources: when one of these answered, the numbers in the reply
 * came from a system, not from the model's memory. The answer says so.
 */
export const DATA_PROVIDERS = {
  market: "Finnhub · ECB rates",
  wolfram: "Wolfram|Alpha",
  mapbox_route: "Mapbox",
  sg_bus_arrivals: "LTA DataMall",
  sg_data: "data.gov.sg",
  cloudflare: "Cloudflare",
  flight: "Flight tracking",
};

export function dataNote(toolsUsed) {
  const names = [
    ...new Set(
      (toolsUsed || [])
        .filter((tool) => tool && tool.ok !== false && DATA_PROVIDERS[tool.name])
        .map((tool) => DATA_PROVIDERS[tool.name]),
    ),
  ];
  if (names.length === 0) return "";
  return `\n\n_Data: ${names.join(" · ")}_`;
}

/** Fences the client draws as cards, rather than printing as code. */
const CARD_FENCES = new Set([
  "place", "chart", "timeline", "spec", "compare", "gallery", "stat", "callout",
  "hours", "map", "transit", "flight", "infographic", "architecture",
]);

/**
 * Repair a card written on the fence line:
 *
 *   ```place {"name":"…"}```
 *
 * Markdown reads a fence that opens and closes on one line as an *inline code
 * span*, so the card JSON was printed to the reader as monospace text. Rewrite
 * it as a real fenced block with the JSON on its own line. Only lines whose
 * remainder is valid JSON are touched, so ordinary inline code is left alone.
 */
export function normalizeCardFences(text) {
  const value = String(text || "");
  if (!value.includes("```")) return value;
  const parses = (json) => {
    try {
      JSON.parse(json);
      return json;
    } catch {
      return "";
    }
  };
  // Flash closes an array with a parenthesis often enough to be worth a repair:
  // the text is intact and only the bracket is wrong.
  const repair = (json) => {
    const fixed = json.replace(/"\)/g, '"]').replace(/,\s*([\]}])/g, "$1");
    return parses(fixed);
  };
  const usable = (lang, json) =>
    (!lang || CARD_FENCES.has(lang.toLowerCase())) && Boolean(parses(json) || repair(json));
  const lines = value.split("\n");
  const out = [];
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const sameLine = line.match(/^(\s*)```([A-Za-z][\w-]*)?\s*(\{.*\})\s*```\s*$/);
    if (sameLine) {
      const [, indent, lang = "", json] = sameLine;
      if (usable(lang, json)) {
        changed = true;
        out.push(`${indent}\`\`\`${lang}`, `${indent}${json}`, `${indent}\`\`\``);
        continue;
      }
    }
    // The JSON can sit on the opening fence line with the closing fence on the
    // next line, which is the other shape the model writes.
    const openLine = line.match(/^(\s*)```([A-Za-z][\w-]*)?\s*(\{.*\})\s*$/);
    if (openLine && /^\s*```\s*$/.test(lines[i + 1] || "")) {
      const [, indent, lang = "", json] = openLine;
      if (usable(lang, json)) {
        changed = true;
        out.push(`${indent}\`\`\`${lang}`, `${indent}${json}`, `${indent}\`\`\``);
        i += 1;
        continue;
      }
    }
    // A card fence whose body spans lines.
    const blockOpen = line.match(/^(\s*)```([A-Za-z][\w-]*)\s*$/);
    if (blockOpen && CARD_FENCES.has(blockOpen[2].toLowerCase())) {
      const indent = blockOpen[1];
      const lang = blockOpen[2];
      let close = i + 1;
      while (close < lines.length && !/^\s*```\s*$/.test(lines[close])) close += 1;
      if (close < lines.length) {
        const body = lines.slice(i + 1, close).join("\n").trim();
        const good = parses(body);
        if (good) {
          out.push(`${indent}\`\`\`${lang}`, ...lines.slice(i + 1, close), `${indent}\`\`\``);
          i = close;
          continue;
        }
        const fixed = repair(body);
        if (fixed) {
          changed = true;
          out.push(`${indent}\`\`\`${lang}`, `${indent}${fixed}`, `${indent}\`\`\``);
          i = close;
          continue;
        }
        // Unrepairable: drop the block rather than show the user its source.
        changed = true;
        i = close;
        continue;
      }
    }
    out.push(line);
  }
  return changed ? out.join("\n") : value;
}

/**
 * Some turns come back with the whole answer twice: the model restarted, or a
 * retry replayed a completed answer and both copies were stored. Markdown
 * formatting can differ between the copies, so compare the prose, not the raw
 * text. Only a near-exact restart is collapsed; a legitimately repeated
 * heading is left alone.
 */
export function collapseRepeatedAnswer(text) {
  const value = String(text || "");
  if (value.length < 600) return value;
  const normalized = [];
  const map = [];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (/[\s*_`#>~\-]/.test(ch)) continue;
    normalized.push(ch.toLowerCase());
    map.push(i);
  }
  const flat = normalized.join("");
  if (flat.length < 400) return value;
  const head = flat.slice(0, 120);
  const second = flat.indexOf(head, 40);
  if (second < Math.floor(flat.length * 0.25)) return value;
  // The middle must repeat too, or this is just a common opening.
  const probe = flat.slice(120, 260);
  if (probe.length < 80 || flat.slice(second + 120, second + 260) !== probe) return value;
  const cut = map[second];
  if (!Number.isFinite(cut) || cut < 200) return value;
  // Keep the engine's own tail (sources, verification, tools, footer) that was
  // appended after the second copy.
  const rest = value.slice(cut);
  const chrome = ["\n\n_(Verification:", "\n\n_Tools:", "\n\n_Data:", "\n\n_Answered in"];
  let tailAt = -1;
  for (const marker of chrome) {
    const at = rest.indexOf(marker);
    if (at !== -1 && (tailAt === -1 || at < tailAt)) tailAt = at;
  }
  const sourcesAt = rest.indexOf("\n\nSources:");
  if (sourcesAt !== -1 && (tailAt === -1 || sourcesAt < tailAt)) tailAt = sourcesAt;
  const tail = tailAt === -1 ? "" : rest.slice(tailAt);
  return `${value.slice(0, cut).trimEnd()}${tail}`;
}

/**
 * A model sometimes writes its own instructions into the answer:
 *
 *   - The user wants a summary of the page in bullet points. Keep compact.
 *
 * That is a restatement of the task, not a finding. Remove a leading line or a
 * bullet that is one, and leave the real answer. The patterns are narrow on
 * purpose: they only match a task restatement, never a factual sentence that
 * happens to contain "the user".
 */
const INSTRUCTION_ECHO =
  /^(?:the user (?:wants|asked|is asking|would like)|keep (?:it )?(?:compact|short|brief|concise)|use (?:bullet points|bullets)|no preamble|the assistant (?:should|will|must)|as requested[,:]?)/i;

/**
 * A claim that a search happened, which is only honest when one did.
 *
 * This is not sentiment analysis: it matches the handful of sentences a model
 * writes when it narrates a lookup it did not run ("I searched and found
 * nothing", "Googling turned up nothing"). The answer is either revised with
 * real evidence or labelled; it is never left as an unqualified claim.
 */
const PHANTOM_SEARCH =
  /\b(?:i\s+(?:just\s+)?(?:searched|googled|looked\s+(?:it\s+)?up|browsed)|googling\b[^.!?]{0,60}\b(?:turned\s+up|found|returned)\s+nothing|(?:the\s+)?(?:web\s+)?search\s+(?:turned\s+up|returned|found)\s+nothing|my\s+search\s+(?:turned\s+up|returned|found)\s+nothing)\b/i;

const SEARCH_TOOLS = new Set(["web_search", "research", "read_url"]);

/** Did the answer claim a search that no tool in this turn performed? */
export function claimsUnrunSearch(text, toolsUsed = []) {
  const ran = (toolsUsed || []).some((tool) => tool && SEARCH_TOOLS.has(tool.name) && tool.ok !== false);
  if (ran) return false;
  return PHANTOM_SEARCH.test(String(text || ""));
}

/**
 * The one line a reader gets when a figure is not in the sources.
 *
 * "3 figures could not be verified" is noise: it names nothing and leaves the
 * reader unable to judge. The values are cheap to include and make the note
 * actionable.
 */
export function claimNote(unsupported = []) {
  const missing = (unsupported || []).length;
  if (missing === 0) return "";
  const named = (unsupported || [])
    .slice(0, 3)
    .map((claim) => claim?.raw)
    .filter(Boolean);
  const which = named.length > 0 ? `: ${named.join(", ")}` : "";
  return `\n\n_(Verification: ${missing} figure${missing === 1 ? "" : "s"} in this answer could not be found in the sources${which}.)_`;
}

export function stripInstructionEcho(text) {
  const value = String(text || "");
  if (!value) return value;
  const lines = value.split("\n");
  const echoes = (line) => {
    const bare = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim();
    return INSTRUCTION_ECHO.test(bare);
  };
  // Every matching line is removed, not only a leading run: the pattern is
  // anchored to a task restatement, so a match anywhere is the model narrating
  // its instructions rather than answering. A line that merely contains "the
  // user" does not match. The old comment claimed top-only; the behaviour was
  // always global, and global is the one that keeps the leak out.
  const kept = lines.filter((line) => !echoes(line));
  if (kept.length === lines.length) return value;
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}


import { MODEL_LABELS } from "./models.js";

/** "deepseek-v4.1-flash" -> "DeepSeek V4.1 Flash"; other ids stay as they are. */
export function prettyModel(model) {
  const raw = String(model || "").trim();
  if (!raw) return "";
  if (MODEL_LABELS[raw]) return MODEL_LABELS[raw];
  if (!/^deepseek/i.test(raw)) return raw;
  return raw
    .replace(/^deepseek[-_]?/i, "DeepSeek ")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => (/^v\d/i.test(word) ? word.replace(/^v/, "V") : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");
}

/** Short names for the line that says which tools actually ran. */
export const TOOL_SHORT_LABELS = {
  web_search: "Web search",
  research: "Web research",
  read_url: "Page read",
  image_search: "Image search",
  run_python: "Python",
  create_document: "Document",
  create_file: "File",
  generate_image: "Image generated",
  edit_image: "Image edited",
  save_memory: "Memory saved",
  recall_memory: "Memory read",
  gmail_search: "Gmail search",
  gmail_read: "Gmail read",
  calendar_list_events: "Calendar",
  calendar_free_slots: "Calendar",
  show_map: "Map",
  wolfram: "Calculation",
  github_search: "GitHub search",
  cloudflare: "Cloudflare",
  sg_data: "Singapore data",
  sg_bus_arrivals: "Bus arrivals",
  watch: "Watch",
};

/**
 * Which tools ran, in order.
 *
 * The data providers already have their own line; this one is for the work
 * that is not a data source: a search, a page read, a memory write. A reader
 * should be able to see that the answer used something, and what.
 */
export function toolsNote(toolsUsed) {
  const labels = [];
  for (const tool of toolsUsed || []) {
    if (!tool || tool.ok === false) continue;
    if (DATA_PROVIDERS[tool.name]) continue;
    const label = TOOL_SHORT_LABELS[tool.name];
    if (label && !labels.includes(label)) labels.push(label);
  }
  if (labels.length === 0) return "";
  return `\n\n_Tools: ${labels.join(" · ")}_`;
}

export const TOOL_LABELS = {
  gmail_search: "A Gmail search",
  gmail_read: "A Gmail read",
  calendar_list_events: "A calendar read",
  calendar_free_slots: "A calendar check",
  web_search: "A web search",
  read_url: "A page read",
  run_python: "Python",
  create_file: "File creation",
  create_document: "Document creation",
  edit_pdf: "PDF edit",
  generate_image: "Image generation",
  edit_image: "Image editing",
  research: "Web search",
  transit_route: "Transit directions",
  market: "Finnhub",
  wolfram: "Wolfram|Alpha",
  mapbox_route: "Mapbox",
  image_search: "Image search",
  show_map: "Map",
  save_memory: "Memory",
  recall_memory: "Memory",
  github_search: "A GitHub search",
  cloudflare: "A Cloudflare lookup",
  sg_data: "A data.gov.sg lookup",
  sg_bus_arrivals: "A bus arrival check",
  flight: "A flight lookup",
  watch: "A watch",
};

/**
 * A failed tool is a gap in the evidence, so the answer says so even when the
 * model forgets to. Deterministic, not hoped for.
 */
export function evidenceNote(failed) {
  if (!Array.isArray(failed) || failed.length === 0) return "";
  const labels = [...new Set(failed.map((name) => TOOL_LABELS[name] || name))];
  return `\n\n_(${labels.join(" and ")} failed during this answer — it uses only the results that came back.)_`;
}

const TOOL_TAGS = [
  "tool",
  "run_python",
  "gmail_search",
  "gmail_read",
  "calendar_list_events",
  "calendar_free_slots",
  "web_search",
  "read_url",
  "create_file",
  "create_document",
  "generate_image",
  "edit_image",
  "vision",
  "tool_call",
  "recall_memory",
  "tool_calls",
];
const TOOL_BLOCK = new RegExp(`<(${TOOL_TAGS.join("|")})>[\\s\\S]*?</\\1>`, "gi");
const TOOL_OPEN = new RegExp(`<(${TOOL_TAGS.join("|")})\\b[^>]*>[\\s\\S]*$`, "i");

// DeepSeek models also write their native call format as prose:
//   <|DSML| calls> <|DSML| invoke name="run_python"> <|DSML| parameter …>
// The pipe arrives as ASCII or as a fullwidth solidus (U+FF5C), as one pipe or
// two, and some gateways space the whole marker out — `< | | DSML | | calls>` —
// which is what reached a reader as raw markup. All of those match here.
const DSML_MARK = `[|\uff5c](?:\\s*[|\uff5c])*\\s*DSML\\s*[|\uff5c](?:\\s*[|\uff5c])*`;
const DSML_TAG_START = `<\\s*${DSML_MARK}`;
const DSML_BLOCK = new RegExp(
  `${DSML_TAG_START}\\s*calls?>[\\s\\S]*?<\\/\\s*${DSML_MARK}\\s*calls?>`,
  "gi",
);
const DSML_OPEN = new RegExp(
  `${DSML_TAG_START}\\s*(?:calls?|invoke|parameter)\\b[\\s\\S]*$`,
  "i",
);
const DSML_MARKER = new RegExp(`<\\/?\\s*${DSML_MARK}[^>]*>`, "gi");

/** Engine markers belong to the renderer, not to the model's evidence. */
export function stripEngineMarkers(text) {
  return String(text || "")
    .replace(/^MAPBLOCK:[^\n]*$/gim, "")
    .replace(/^FLIGHTBLOCK:\{[^\n]*$/gim, "")
    .replace(/^SPECBLOCK:\{[^\n]*$/gim, "")
    .replace(/^TRANSITBLOCK:\{[^\n]*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function stripToolText(text) {
  return String(text || "")
    // Leftover parameter fragments from a call written as prose:
    //   ="query" string="true">MOT press release
    .replace(/\b[a-z_]+="[^"]*"\s*(?:string|number|boolean)="true"\s*>?/gi, " ")
    // The tag name is often stripped first, leaving ="filename" string="true">
    .replace(/="[^"]*"\s*(?:string|number|boolean)="true"\s*>?/gi, " ")
    .replace(/>"?\s*(?:string|number|boolean)="true"\s*>?/gi, " ")
    // A map marker belongs to the renderer, never to the prose.
    .replace(/^MAPBLOCK:[^\n]*$/gim, "")
    // Same for the flight card data: the renderer gets it from the block.
    .replace(/^FLIGHTBLOCK:\{[^\n]*$/gim, "")
    .replace(/^SPECBLOCK:\{[^\n]*$/gim, "")
    .replace(/^TRANSITBLOCK:\{[^\n]*$/gim, "")
    .replace(DSML_BLOCK, "")
    .replace(TOOL_BLOCK, "")
    .replace(DSML_OPEN, "")
    .replace(DSML_MARKER, "")
    .replace(TOOL_OPEN, "")
    // Self-correction narration about the tooling is machinery, not an answer:
    // "Wrong tool; I intended to fetch the models endpoint. Let me use
    // read_url…" reached the reader and looked like a malfunction.
    .replace(
      /^(?:use (?:the )?search tool instead\.?|wrong tool\b[^\n]*|let me (?:use|try|fetch|read|check|search)\b[^\n]*|i (?:intended|meant|should|need) to (?:use|fetch|read|check|search)\b[^\n]*|i'?ll (?:use|try|fetch|read) (?:the )?(?:read_url|web_search|research|tool)\b[^\n]*)\.?\s*$/gim,
      "",
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const VERIFY_STOP = new Set([
  "the","and","that","with","from","this","have","were","which","their","there","about","would","could",
  "been","they","into","than","then","also","more","most","such","some","when","what","where","while",
  "after","before","under","over","between","because","other","these","those","being","does","did","for",
  "but","not","are","was","has","had","you","your","its","according","reported","said","says",
]);

/**
 * A quiet check that the numbers and named facts in the answer actually appear
 * in the text we fetched. It compares content words, so a paraphrase can pass —
 * this is a smoke test for invented figures, not a proof.
 */
export function verifyClaims(answer, evidence) {
  const source = String(evidence || "").toLowerCase().replace(/[^a-z0-9\s.%$]/g, " ");
  if (source.length < 800) return "";
  const words = new Set(source.split(/\s+/).filter(Boolean));
  const sentences = String(answer || "")
    .split(/(?<=[.!?])\s+/)
    .filter((line) => /\d/.test(line) && line.trim().split(/\s+/).length >= 6)
    .slice(0, 6);
  if (sentences.length < 2) return "";

  let supported = 0;
  let counted = 0;
  for (const sentence of sentences) {
    const content = sentence
      .toLowerCase()
      .replace(/[^a-z0-9\s.%$]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length > 3 && !VERIFY_STOP.has(word));
    if (content.length === 0) continue;
    counted += 1;
    const hits = content.filter((word) => words.has(word)).length;
    if (hits / content.length >= 0.6) supported += 1;
  }
  if (counted < 2) return "";

  const missing = counted - supported;
  // Silent when everything checks out: a clean answer does not need a badge,
  // and "all matched" still reads like a caveat.
  if (missing === 0) return "";
  return `${missing} of ${counted} figures could not be matched to the sources — worth a second look.`;
}

export const NO_TOOL_PROSE =
  "Answer from what was already gathered. Reply in plain prose only: never write a tool call, XML, DSML, or a code block as the answer.";
