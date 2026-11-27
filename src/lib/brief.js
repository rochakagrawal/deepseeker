/**
 * Decision briefs: a long, sectioned answer for questions that are really a
 * dossier (a move, an offer, a purchase, a strategy) rather than a lookup.
 *
 * The plan decides once; the writer gets the outline and the coverage rule; the
 * engine checks the sections exist and asks for any that were skipped. Nothing
 * here withholds the answer: the brief is written first, the clarifying
 * questions come last.
 */

const TOPICS = [
  {
    key: "role",
    match: /\b(role|title|managing director|chief officer|promotion|career|authority|scope)\b/i,
    title: "The role and the career case",
  },
  {
    key: "pay",
    match: /\b(salary|compensation|pay|package|bonus|base|remuneration|stock|equity)\b/i,
    title: "Pay: what to ask for",
  },
  {
    key: "tax",
    match: /\b(tax|taxes|expat|impatri|non[- ]?dom|residen\w*|social contributions?)\b/i,
    title: "Tax and the expat regimes",
  },
  {
    key: "cost",
    match: /\b(cost of living|rent|rental|housing|mortgage|expensive|afford)\b/i,
    title: "Cost of living and housing",
  },
  {
    key: "school",
    match: /\b(school|schooling|education|child|children|son|daughter|kid|kindergarten|university)\b/i,
    title: "Schooling and education",
  },
  {
    key: "benefits",
    match: /\b(medical|health|insurance|benefits?|pension|relocation|visa|allowance|spouse|partner)\b/i,
    title: "Benefits, healthcare and relocation",
  },
  {
    key: "life",
    match: /\b(community|lifestyle|indian|culture|language|food|temple|diwali|family life)\b/i,
    title: "Family life and community",
  },
  {
    key: "move",
    match: /\b(transition|relocat\w*|notice period|sequence|move|singapore|timeline)\b/i,
    title: "The transition and the sequence",
  },
  {
    key: "approach",
    match: /\b(present|position|negotiat\w*|decision|strategy|convince|persuade|make it (?:sound|look)|ask for)\b/i,
    title: "How to make it their decision",
  },
];

const questionMarks = (text) => (String(text || "").match(/\?/g) || []).length;

/** A decision question, not a request to recall or prepare talking points. */
const DECISION = /\b(should i|shall i|compare|which (?:one|city|option|role|offer)|decide|decision|offer|negotiate|choose|worth it|recommend|help me (?:decide|choose)|what should i (?:ask|take|do))\b/i;
/** "Recall these points", "prepare for my meeting", "summarise": short answer. */
const RECALL = /\b(recall|remind me|summari[sz]e|summary|talking points|agenda|meeting with|before (?:my|the|a) meeting|prepare (?:for|me)|key points|cheat sheet)\b/i;

/**
 * A brief is a decision with several parts, not a long message.
 *
 * Topic words alone are not enough: pasted notes about a move mention salary,
 * tax, schools and housing, and used to turn "help me recall these points for
 * my meeting" into a nine section relocation dossier. The question has to ask
 * for a decision, and it must not be a recall or meeting preparation request.
 */
export function wantsBrief(question) {
  const text = String(question || "");
  if (text.trim().length < 240) return false;
  // A brief is requested, not inferred. Length and topic density used to be
  // enough, so a long pasted questionnaire became a seven section brief with a
  // two minute wait. The word has to be there.
  if (!/\b(brief|memo|report|write.?up|white ?paper|decision paper)\b/i.test(text)) return false;
  if (!DECISION.test(text)) return false;
  if (RECALL.test(text)) return false;
  const topics = TOPICS.filter((topic) => topic.match.test(text)).length;
  const asks = questionMarks(text);
  if (topics >= 4 && text.length >= 260) return true;
  if (asks >= 3 && topics >= 3) return true;
  return false;
}

/** The headings the brief must contain, in the order it should argue. */
export function outlineFor(question) {
  const text = String(question || "");
  const sections = TOPICS.filter((topic) => topic.match.test(text)).map((topic) => topic.title);
  const outline = ["Bottom line", ...sections];
  if (!outline.includes("The transition and the sequence") && /\b(offer|join|accept|move)\b/i.test(text)) {
    outline.push("The transition and the sequence");
  }
  outline.push("What I could not verify");
  return outline;
}

/** Fixed, high-value unknowns for a relocation/offer decision; the writer may replace them. */
const DEFAULT_QUESTIONS = [
  "What is your current total compensation, so the uplift can be measured rather than guessed?",
  "Have you been tax resident in the destination country in the last five to ten years?",
  "Will your partner work after the move, and does that change the household income?",
  "When would you need to relocate, and does the school year fix the date?",
  "If the net numbers land close, which matters more: school, tax, or scope of the role?",
];

export function briefFor(question) {
  if (!wantsBrief(question)) return null;
  const outline = outlineFor(question);
  const wording = /\b(present|position|say|script|pitch|convince|persuade|make it (?:sound|look)|negotiat)\b/i.test(
    String(question || ""),
  );
  // The exact words are their own section, not a paragraph buried in strategy.
  if (wording && !outline.includes("What to say")) {
    outline.splice(outline.indexOf("What I could not verify"), 0, "What to say");
  }
  const sections = Math.max(1, outline.length - 2);
  // Roughly 700 words per section. The cap is the practical ceiling for the
  // free plan's ten-minute brief, not an arbitrary token limit: a section is
  // its own model call, so the answer can total more than one call's output.
  const targetWords = Math.min(10_000, Math.max(3_000, sections * 700));
  return {
    outline,
    targetWords,
    wording,
    questions: DEFAULT_QUESTIONS,
    // Two passes: the first writes the argument, the second fills sections the
    // first skipped. Both stream, so the reader starts long before the end.
    passes: targetWords > 3500 ? 2 : 1,
  };
}

/** The writer's contract for a brief turn. */
export function briefNote(brief) {
  if (!brief) return "";
  const outline = brief.outline.map((title) => `- ${title}`).join("\n");
  return [
    "This is a decision brief, not a short answer.",
    `Cover these sections in order, with these headings:\n${outline}`,
    `About ${brief.targetWords} words. Where the evidence is thin, say what is unknown rather than what is probable.`,
    "Write the brief before asking anything. After it, add \"Questions that would tighten this\" with three to five short questions — never instead of the brief.",
    brief.wording
      ? "Include a \"What to say\" section: the exact words to use, in quotation marks."
      : "",
    "Use the reader's professional facts (role, institution, remit) where they change the advice. Do not name family members or repeat personal details unless the question is about them.",
    "Label each figure as published, estimated or assumed; prefer a range to false precision.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The system contract for sectioned writing.
 *
 * `briefNote` tells the writer to produce the whole brief; used one section at
 * a time it made the model restart and produce a second copy. This contract
 * says: one section per message, nothing else.
 */
export function briefSectionSystem(brief) {
  return [
    "You write one section of a long decision brief per message.",
    "Write only that section, starting with its heading. Never write another section, never restart the brief, never add the questions section.",
    "Use the reader's professional facts (role, institution, remit) where they change the advice. Do not name family members or repeat personal details unless the question is about them.",
    "Label figures as published, estimated or assumed; prefer a range.",
    "If the section needs a fact you do not have, search now, then continue — do not invent it.",
    brief.wording
      ? "Where a section asks how to present something, give the exact words in quotation marks."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** How many words this section should get. */
export function sectionWords(brief, title) {
  if (title === "Bottom line") return 140;
  if (title === "What I could not verify") return 160;
  const sections = Math.max(1, (brief.outline || []).length - 2);
  return Math.max(180, Math.round(((brief.targetWords || 3000) - 300) / sections));
}

/**
 * One section per model call, so the first text reaches the screen in seconds
 * and each later section lands as it is finished. The previous sections are
 * passed as context for continuity, not to be repeated.
 */
export function briefSectionPrompt(brief, title, previous) {
  const words = sectionWords(brief, title);
  return [
    `Write only this section of the brief: "${title}".`,
    `Start with the heading exactly as: ## ${title}`,
    `Target about ${words} words.`,
    previous
      ? "The sections written so far are above. Continue the same argument; do not repeat sentences, figures or advice already given."
      : "This is the opening section: state the decision and the reason for it in the first two sentences.",
    brief.wording && title === "What to say"
      ? "Write the exact words to use, in quotation marks, ready to speak or send. One short paragraph of speech, not analysis."
      : "",
    "Do not write any other section, and do not add a preamble or a closing summary.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Does the answer contain this section? Headings vary, so compare the words. */
export function sectionPresent(text, title) {
  const body = String(text || "").toLowerCase();
  const words = String(title || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 3);
  if (words.length === 0) return true;
  const hits = words.filter((word) => body.includes(word)).length;
  return hits >= Math.ceil(words.length * 0.6);
}

/** Sections the writer skipped, ignoring the opening and closing ones. */
export function missingSections(text, outline) {
  return (outline || []).filter(
    (title) => title !== "Bottom line" && title !== "What I could not verify" && !sectionPresent(text, title),
  );
}

/** Ask for the skipped sections, without repeating what is already written. */
export function topUpPrompt(missing) {
  if (!missing || missing.length === 0) return "";
  return [
    "The brief above is missing these sections. Write only those sections now, each with its heading, and nothing else:",
    ...missing.map((title) => `- ${title}`),
    "Do not repeat the sections already written, do not add a preamble, and do not stop early.",
  ].join("\n");
}

/** A closing block when the writer forgot to ask its own questions. */
export function questionsBlock(brief, text) {
  if (!brief?.questions?.length) return "";
  if (/\bquestions? (?:that|to) (?:would )?tighten/i.test(String(text || ""))) return "";
  return `\n\n## Questions that would tighten this\n\n${brief.questions.map((question) => `- ${question}`).join("\n")}`;
}
