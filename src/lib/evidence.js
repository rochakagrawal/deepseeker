/**
 * Evidence policy: what must be checked before the writer may assert.
 *
 * This is not a tool router. It answers one question: does this request make a
 * claim about the world that needs evidence, and how much evidence is enough?
 *
 * The classification is deterministic and inspectable; the assessment is
 * deterministic too (domains, counts, independence). It deliberately does not
 * pretend to judge truth: it says whether the evidence is sufficient, weak,
 * contradictory or unavailable, and the writer must qualify accordingly.
 */

export const EVIDENCE_MODES = ["stable", "current", "reputation", "verification", "decision"];

const TRUST =
  /\b(reputable|reputation|legit|legitimate|trustworthy|scam|fraud|phishing|genuine|authentic|vetted|suspicious|safe to (buy|use|trust))\b/i;
const TRUTH =
  /\b(is (this|that|it) (true|real|fake|genuine)|is (this|that|it) [^.?]{0,40}\b(true|real|fake|genuine|legit)\b|really (happen|happened)|fact.?check|hoax|misinformation|debunk)\b/i;
const DECISION =
  /\b(should (?:i|we|a|an|the|my|our)\s+(?!remember|recall|know|say|note|keep|forget|mention)|build or buy|buy or build|make or buy|worth (?:it|considering|buying|investing)|recommend|which .{2,40} (better|best)|compare .{2,40} (for|against)|is it a good (?:idea|time|buy))\b/i;
// "Help me recall these points for my meeting" is about this conversation, not
// a decision that needs fresh evidence.
const CONTEXT_REQUEST =
  /\b(recall|remind me|summari[sz]e|talking points|what should i remember|who am i|what do i do|my profile|about me|before (?:my|the|a) meeting)\b/i;
const CURRENT =
  /\b(latest|today|tonight|current|currently|right now|nowadays|these days|at the moment|as of|still|no longer|this (week|month|year)|most recent|who won|winner|yesterday|price|share price|score|release[sd]?|schedule|news|who is the (ceo|president|prime minister))\b/i;
// A procedure is not general knowledge: filing deadlines, thresholds and forms
// change, and an answer without the authority's page is a guess. This is the
// "how do I set up GST filing" case, which used to be answered with no sources.
const PROCEDURAL =
  /\b(how (?:do|can|should) (?:i|we)|what (?:do|must|should) (?:i|we) need|am i (?:required|allowed|liable)|do i need (?:to|a|an)|deadline|due date|file (?:it|the|my)|filing|submit|register|renew|apply for|licen[cs]e|permit|threshold|rebate|relief|declaration|audit requirement|process|procedure|steps|requirements?)\b/i;
const LOCAL_AUTHORITY =
  /\b(gst|iras|acra|cpf|mas|mom|hdb|pdpa|mom|singapore|sg)\b/i;
const DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|sg|io|co|org|net|ai|dev|gov|edu)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const SENDER = /\b(sender|from|email address|this email|the email)\b/i;
const TOWER_OR_PLACE =
  /\b(tower|bridge|cathedral|museum|palace|castle|monument|statue|park|island|mountain|beach|temple|mosque|airport|station)\b/i;

const claimsFor = (mode) => {
  switch (mode) {
    case "reputation":
      return ["business_existence", "independent_track_record", "complaints_or_misconduct", "reputation_conclusion"];
    case "verification":
      return ["claim_truth", "independent_corroboration", "original_source"];
    case "decision":
      return ["options", "evidence_for_each", "risks", "costs"];
    case "current":
      return ["current_fact", "recency"];
    default:
      return [];
  }
};

/**
 * Classify the request's evidence need.
 *
 * Priority is deliberate: a trust question with a domain is a reputation
 * question even if it also contains "latest"; a truth claim outranks a decision.
 */
export function requestsFreshEvidence(question) {
  return /\b(?:latest|as of (?:now|today)|still (?:true|current|available|valid|accurate|in effect|the case)|(?:has|have|did) .{0,75} (?:changed?|since)|check (?:again|for updates)|any (?:changes|updates)|what(?:'s| has) changed|what about today|how about (?:today|now))\b/i.test(String(question || ""));
}

/** A recall, summary or meeting preparation is answered from this conversation. */
export function answersFromContext(question) {
  const text = String(question || "");
  if (/https?:\/\//i.test(text)) return false;
  return CONTEXT_REQUEST.test(text);
}

/**
 * Is this a questionnaire to fill in, rather than a question to research?
 *
 * A pasted screening form is a list of questions about the user's own record.
 * It used to be treated as a decision brief and researched on the web, which
 * cost two minutes and cited strangers' LinkedIn profiles. A form needs the
 * user's facts, not sources.
 */
export function looksLikeQuestionnaire(text) {
  const value = String(text || "");
  const numbered = (value.match(/^\s*\d+[.)]\s+/gm) || []).length;
  if (numbered >= 3) return true;
  // Three question marks used to be enough, so a research prompt with three
  // questions was answered as a form and skipped the search.
  return /\b(questionnaire|screening questions?|answer (?:these|the following) questions|expert network|consultant screening)\b/i.test(
    value,
  );
}

export function classifyEvidence(question, { routed = null, modelMode = "", intent = null } = {}) {
  const text = String(question || "");
  const hasDomain = DOMAIN.test(text);
  const hasEmail = EMAIL.test(text) && SENDER.test(text);

  const entity =
    /\b(company|business|bureau|vendor|agency|employer|seller|site|website|sender|organisation|organization|email|service)\b/i.test(
      text,
    );
  // "Remind me of the exact process for filing GST F5" is a question about a
  // public procedure, not a request to recall this conversation. The recall
  // branch used to win, so a procedural question was answered from memory with
  // no sources. Recall still wins when the question is about what was decided.
  const conversationRecall = /\b(what did we|we decided|we discussed|our (plan|decision|meeting)|last (week|meeting|call))\b/i.test(
    text,
  );
  const procedural = PROCEDURAL.test(text) && LOCAL_AUTHORITY.test(text) && !conversationRecall;
  const physical = TOWER_OR_PLACE.test(text);

  /**
   * Only a question that is *positively* about this chat, a form, or settled
   * conceptual knowledge may skip the check. Everything else defaults to a
   * lightweight one-page verification instead of assuming prior knowledge —
   * that inversion is the difference between "we could not classify it, so we
   * guessed" and "we could not classify it, so we looked".
   */
  const confident = !Number.isFinite(Number(intent?.confidence)) || Number(intent?.confidence) >= 0.6;
  // A follow up or a clarifying question is answered from this conversation or
  // from the values the user just supplied. "bday is 18081985" was researched
  // on the web, which is both useless and a privacy problem.
  const inConversation =
    (intent?.intent === "follow_up" || intent?.intent === "clarify") &&
    intent?.requiresExternalData !== true;
  // A code derived from values the user typed needs no source: the answer is
  // arithmetic on their own data.
  const derivedFromUser =
    /\b(calculate|derive|compute|work out|enter|access code|passcode|pin|last \d|ddmmyyyy|date of birth)\b/i.test(text) &&
    (/[A-Za-z]\d{5,}[A-Za-z]/.test(text) || /\b\d{8}\b/.test(text));
  const selfContained =
    looksLikeQuestionnaire(text) ||
    conversationRecall ||
    routed?.answerFrom === "conversation" ||
    inConversation ||
    derivedFromUser ||
    (CONTEXT_REQUEST.test(text) && !procedural) ||
    intent?.intent === "form" ||
    (confident &&
      intent?.intent === "answer" &&
      intent?.requiresExternalData === false &&
      modelMode === "stable" &&
      !procedural &&
      !physical);

  let mode = "current";
  if ((intent?.intent === "follow_up" || intent?.intent === "clarify") && requestsFreshEvidence(text)) {
    mode = "current";
  } else if (selfContained) {
    mode = "stable";
  } else if (TRUST.test(text) && (entity || hasDomain || hasEmail)) {
    mode = "reputation";
  } else if (TRUTH.test(text)) {
    mode = "verification";
  } else if (DECISION.test(text)) {
    mode = "decision";
  } else if (procedural) {
    mode = "current";
  } else if (CURRENT.test(text) || routed?.tool === "research" || routed?.tool === "web_search") {
    mode = "current";
  }
  // The default is "current": a fast single-page check, not a deep survey.

  // A plot, synopsis or "what happens" about a named work is a claim about a
  // published thing, not settled knowledge. Without this the writer invented a
  // plot for a film that does not exist, then retracted it one turn later.
  const plotted =
    /\b(plot|synopsis|full story|ending explained|spoilers?|what happens)\b/i.test(text) &&
    /\b(film|movie|show|series|season|episode|novel|book|anime|documentary|game)\b/i.test(text);
  if (plotted) mode = "verification";

  // The classifier may name a trust or decision question; it may not talk a
  // checkable question back down to settled knowledge. It may not overrule the
  // turn type either: a follow-up or a clarifying question is answered from
  // this conversation, and a label of "verification" on it sent the previous
  // answer's own subject to the web.
  if (!inConversation && ["reputation", "verification", "decision"].includes(modelMode)) {
    mode = modelMode;
  }
  const required = mode !== "stable";
  const officialDomain = (text.match(DOMAIN) || [""])[0].toLowerCase() || "";

  return {
    mode,
    required,
    // A default check reads one page; an explicit current question or a deep
    // turn reads more. The budget is in plan.js.
    lightweight: mode === "current" && !CURRENT.test(text) && routed?.tool !== "research",
    freshness: mode === "current" ? "current" : mode === "stable" ? "none" : "recent",
    sourceQuality: mode === "reputation" || mode === "verification" ? "independent" : "credible",
    crossVerification: mode === "reputation" || mode === "verification" || mode === "decision",
    citationRequired: required,
    claimsToVerify: claimsFor(mode),
    minimumEvidence: mode === "reputation" || mode === "verification" ? "sufficient" : "any",
    officialDomain,
    // A place is a stable fact; it needs a photograph, not a trust judgement.
    physicalSubject: physical,
  };
}

const domainOf = (value) => {
  try {
    return new URL(value).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

const sameSite = (a, b) => Boolean(a && b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)));

// Social profiles, company-data aggregators and directories are not independent
// corroboration; they repeat what the subject published.
const SELF_PUBLISHED = [
  "linkedin.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "youtube.com",
  "crunchbase.com",
  "zoominfo.com",
  "signalhire.com",
  "apollo.io",
  "rocketreach.co",
];

// Press-release wires and company-data directories are not independent
// reporting; they exist to distribute or resell the subject's own claims.
const LOW_QUALITY = [
  "prlog.org",
  "prnewswire.com",
  "einpresswire.com",
  "businesswire.com",
  "globenewswire.com",
  "accesswire.com",
  "newsfilecorp.com",
  "leadiq.com",
  "xranks.com",
  "similarweb.com",
  "dnb.com",
  "zoominfo.com",
  "crunchbase.com",
  "apollo.io",
  "rocketreach.co",
  "signalhire.com",
];

const isIndependent = (domain, official) =>
  Boolean(domain) &&
  !sameSite(domain, official) &&
  !SELF_PUBLISHED.some((blocked) => sameSite(domain, blocked));

const isLowQuality = (domain) => LOW_QUALITY.some((blocked) => sameSite(domain, blocked));

/**
 * How good is what we actually gathered?
 *
 * Sources are URLs. Independence is the key signal: the subject's own site is
 * evidence of existence, not of reputation. This is intentionally conservative:
 * it would rather say "weak" than manufacture confidence.
 */
export function assessEvidence(evidence, sources = []) {
  const domains = [...new Set((sources || []).map(domainOf).filter(Boolean))];
  const official = evidence?.officialDomain || "";
  const independent = domains.filter((domain) => isIndependent(domain, official));
  const lowQuality = independent.filter(isLowQuality);
  const credible = independent.filter((domain) => !isLowQuality(domain));
  const base = {
    mode: evidence?.mode || "stable",
    totalDomains: domains.length,
    independentDomains: credible.length,
    lowQualityDomains: lowQuality.length,
    domains,
    checkedAt: Date.now(),
  };
  if (!evidence?.required) return { ...base, sufficiency: "not_required", reason: "stable knowledge" };
  if (domains.length === 0) {
    return { ...base, sufficiency: "unavailable", reason: "no sources were retrieved" };
  }
  // Only a current fact is satisfied by one reporting domain. A decision needs
  // options and risks from more than one place, and so does a reputation or a
  // truth check.
  const enough = evidence.mode === "current" ? 1 : 2;
  if (credible.length >= enough) {
    return {
      ...base,
      sufficiency: "sufficient",
      reason: `${credible.length} independent reporting domains`,
    };
  }
  return {
    ...base,
    sufficiency: "weak",
    reason:
      credible.length === 1
        ? "only one independent reporting domain"
        : lowQuality.length > 0
          ? "only the subject's own site, press releases or directories"
          : "no independent corroboration; sources are the subject's own",
  };
}

/**
 * What the writer is told about the evidence.
 *
 * This is the sufficiency gate in prose: sufficient may be stated; weak or
 * unavailable must be qualified, and the subject's own site never counts as
 * independent proof.
 */
export function evidenceBrief(evidence, assessment) {
  if (!evidence?.required) return "";
  const lines = [
    `Evidence check: ${assessment.sufficiency} (${assessment.reason}).`,
    `Sources: ${assessment.domains.join(", ") || "none"}.`,
  ];
  if (evidence.allowKnowledge) {
    lines.push(
      "This is explanatory background, not a fact-check. Use established knowledge to give a complete, readable account, and use the supplied sources to ground and cite key facts. Do not refuse a whole section merely because a fetched page does not contain every well-known detail.",
      "Separate mythological tradition from historical/archaeological claims. Be direct and concrete; mention uncertainty only where it materially changes the answer. Never narrate 'my evidence' or turn the answer into a source audit.",
    );
  } else {
    lines.push(
      `Required claims: ${evidence.claimsToVerify.join(", ")}.`,
      "Rules: use only what the sources establish. The subject's own website proves existence, not reputation. If sufficiency is weak or unavailable, say plainly what could not be verified and qualify the conclusion; never call it verified.",
      "Do not introduce a figure that is not in the sources or in the question. If the answer needs a number the evidence does not contain, write the answer without it or mark it as an estimate.",
      "The sources span different years. For anything that changes (structure, leadership, prices, rules) use the most recent published source, say when the change happened, and never present an older arrangement as the current one.",
    );
  }
  if (assessment.conflicts?.length) {
    lines.push(
      `Candidate numerical differences: ${assessment.conflicts
        .map(({ label, values, sourceNumbers }) => `${label} (${values.map((value, index) =>
          sourceNumbers?.[index] > 0 ? `${value} [${sourceNumbers[index]}]` : value).join(" vs ")})`)
        .join("; ")}.`,
      "Mention a difference only if it affects the answer and the passages disagree on the same subject, period, definition, and unit. Then state the exact values and cite their sources. Otherwise omit it.",
    );
  }
  return lines.join(" ");
}
