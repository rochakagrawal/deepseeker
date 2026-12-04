/**
 * Semantic claim verification, gated and cheap.
 *
 * The deterministic audit compares numbers and years. Whether a sentence is
 * actually supported by a page needs a reader; this asks a fast model to judge
 * only the claims of a high-stakes answer, returns structured verdicts, and
 * never rewrites the answer.
 *
 * It is deliberately optional: no key, a timeout or bad JSON means "not
 * verified", never "verified".
 */
import { GROQ_MODELS } from "./models.js";

const VERDICTS = ["supported", "unsupported", "contradicted"];

export function parseVerification(raw) {
  const match = /\{[\s\S]*\}/.exec(String(raw || ""));
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed.claims)) return null;
    const claims = parsed.claims
      .flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const claim = String(entry.claim || "").trim().slice(0, 200);
        const rawVerdict = String(entry.verdict || "").toLowerCase().trim();
        const verdict = VERDICTS.includes(rawVerdict)
          ? rawVerdict
          : rawVerdict.includes("contradict")
            ? "contradicted"
            : rawVerdict.includes("not supported") || rawVerdict.includes("unsupported")
              ? "unsupported"
              : rawVerdict.includes("support")
                ? "supported"
                : null;
        if (!claim || !verdict) return [];
        return [{ claim, verdict, reason: String(entry.reason || "").slice(0, 160) }];
      })
      .slice(0, 8);
    if (claims.length === 0) return null;
    return {
      claims,
      supported: claims.filter((entry) => entry.verdict === "supported").length,
      unsupported: claims.filter((entry) => entry.verdict === "unsupported").length,
      contradicted: claims.filter((entry) => entry.verdict === "contradicted").length,
    };
  } catch {
    return null;
  }
}

export const verificationPrompt = (answer, evidence) =>
  [
    "You are a strict claim verifier. Compare the answer's factual claims with the evidence.",
    "Check at most six claims: the ones a reader would check first.",
    "For each claim say supported, unsupported (evidence does not establish it) or contradicted (the evidence explicitly gives a different fact for the same subject, period, and definition). Equivalent units and ordinary rounding are supported unless the requested precision makes the difference material. For a contradiction, state the exact difference or corrected value in the reason.",
    "Do not use outside knowledge. A figure absent from the evidence is unsupported, not false.",
    'Return JSON only: {"claims":[{"claim":"...","verdict":"supported|unsupported|contradicted","reason":"..."}]}',
    "",
    "EVIDENCE:",
    String(evidence || "").slice(0, 4000),
    "",
    "ANSWER:",
    String(answer || "").slice(0, 2500),
  ].join("\n");

/**
 * Verification is a diagnostic. A bug in it must never fail an answer that has
 * already been written, which is exactly what a missing import did: the error
 * surfaced under a finished reply.
 */
export async function verifyClaimsWithModel(env, options = {}) {
  try {
    return await verifyClaimsWithModelUnsafe(env, options);
  } catch (error) {
    console.log(
      "claim verification crashed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

async function verifyClaimsWithModelUnsafe(env, { answer, evidence, signal, fetchImpl = fetch } = {}) {
  const key = String(env?.GROQ_API_KEY || "").trim();
  if (!key || !String(answer || "").trim() || !String(evidence || "").trim()) return null;
  // Same model fallback as the classifier: a key can lose one model without
  // losing the capability.
  for (const model of GROQ_MODELS) {
    try {
      const response = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: verificationPrompt(answer, evidence) }],
          temperature: 0,
          // Six short verdicts plus reasons. 700 truncated the JSON on a
          // long answer, which read as "verification unavailable".
          max_tokens: 1200,
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
      if (!response.ok) continue;
      const body = await response.json();
      const parsed = parseVerification(body?.choices?.[0]?.message?.content || "");
      if (parsed) return parsed;
    } catch (error) {
      // Try the next model, but leave a trace: a key that has lost a model and
      // a key that is dead look identical from a null return otherwise.
      console.log(
        `claim verification failed on ${model}:`,
        error instanceof Error ? error.message : String(error),
      );
      if (signal?.aborted) return null;
    }
  }
  return null;
}

/**
 * Per-citation checking: does the page a sentence cites actually say it?
 *
 * The inline [n] is the writer's attribution. Without this, it is a claim about
 * a source, not evidence of one. Each cited sentence is compared with the text
 * of the page it names; a marker that the page does not support is removed.
 */
const CITATION_VERDICTS = ["supported", "unsupported", "contradicted"];

export function parseCitationVerification(raw) {
  const match = /\{[\s\S]*\}/.exec(String(raw || ""));
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed.citations)) return null;
    const citations = parsed.citations.flatMap((entry) => {
      const index = Number(entry?.index);
      const verdict = String(entry?.verdict || "").toLowerCase().trim();
      if (!Number.isFinite(index) || !CITATION_VERDICTS.includes(verdict)) return [];
      return [{ index, verdict, reason: String(entry?.reason || "").slice(0, 160) }];
    });
    return citations.length > 0 ? { citations } : null;
  } catch {
    return null;
  }
}

export const citationPrompt = (entries) =>
  [
    "You are a strict citation checker. For each claim, decide whether the page text supports it.",
    "supported: the page states the same fact, in any wording.",
    "unsupported: the page does not establish it.",
    "contradicted: the page says otherwise.",
    "Use only the page text. Do not use outside knowledge.",
    'Return JSON only: {"citations":[{"index":0,"verdict":"supported|unsupported|contradicted","reason":"short"}]}',
    "",
    ...entries.map(
      (entry, index) =>
        `CITATION ${index}\nSOURCE: ${entry.url}\nPAGE TEXT:\n${String(entry.text || "").slice(0, 1800)}\nCLAIM: ${entry.sentence}`,
    ),
  ].join("\n\n");

async function verifyCitationsUnsafe(env, { entries, signal, fetchImpl = fetch } = {}) {
  const key = String(env?.GROQ_API_KEY || "").trim();
  if (!key || !Array.isArray(entries) || entries.length === 0) return null;
  for (const model of GROQ_MODELS) {
    try {
      const response = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: citationPrompt(entries) }],
          temperature: 0,
          max_tokens: 900,
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
      if (!response.ok) continue;
      const body = await response.json();
      const parsed = parseCitationVerification(body?.choices?.[0]?.message?.content || "");
      if (parsed) return parsed;
    } catch {
      // Try the next model; a null answer means "not checked", not "verified".
      if (signal?.aborted) return null;
    }
  }
  return null;
}

export async function verifyCitationsWithModel(env, options = {}) {
  try {
    return await verifyCitationsUnsafe(env, options);
  } catch (error) {
    console.log(
      "citation verification crashed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}
