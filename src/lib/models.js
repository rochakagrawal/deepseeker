/**
 * One list of helper models, used by every caller.
 *
 * The router, query expansion and claim verification all call the same free
 * models. They had three separate copies of the list, so when two Groq ids were
 * retired the classifier fell back to heuristics, query expansion silently
 * stopped, and nobody noticed for days. One list, ordered by measured latency,
 * with the empty-content model last.
 */
export const GROQ_MODELS = ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"];

/** Gemini, fastest first. 3.1-flash-lite takes 4.5 s and belongs last. */
export const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-3.1-flash-lite"];

/**
 * Frontier writers, used only by the owner diagnostic and, later, by the
 * judgement-heavy answer path. Kept here so no route hard-codes a model id.
 */
export const GEMINI_WRITERS = ["gemini-3.1-pro-preview", "gemini-3.6-flash", "gemini-3.5-flash"];

/**
 * Models the writer may be switched to. Tool rounds stay on the provider
 * default, so this list only affects the answer itself. Ids only: the client
 * carries the labels and prices, because those are shown to the user.
 */
/** The one writer id that is not served by the OpenCode Go gateway. */
export const GROQ_WRITER_ID = "openai/gpt-oss-120b";

/** Meta's Muse Ember 1.1 Free, on the OpenCode Go gateway. */
export const MUSE_EMBER_FREE_ID = "muse-ember-1.1-free";

/**
 * Muse Ember rejects `reasoning_effort: "none"` — the Go models list gives
 * its floor as "minimal" (low/medium/high/xhigh/max above that). DeepSeeker's
 * Auto and Fast policies ask for "none" when there is nothing to deliberate
 * about, so translate that one value for this model instead of failing the
 * call. Measured live: the coverage check failed with
 * "reasoning_effort 'none' is not supported for model 'muse-ember-1.1-free'".
 */
const NONE_EFFORT_ALTERNATIVES = { [MUSE_EMBER_FREE_ID]: "minimal" };

/** The effort a model will actually accept for a requested effort level. */
export function effortForModel(model, effort) {
  return effort === "none" ? NONE_EFFORT_ALTERNATIVES[model] || effort : effort;
}

export const WRITER_MODEL_IDS = [
  "gpt-6-luna",
  "claude-haiku-5-5",
  "glm-5.3-flash",
  "deepseek-v4-pro",
  // Meta's Muse Ember 1.1 on OpenCode Go: free for a limited time, vision and
  // tool-capable, so it can be assessed as both researcher and writer. Go
  // retains requests for 30 days (no training), unlike the 0-day defaults.
  MUSE_EMBER_FREE_ID,
  // Groq's free 120B model. Long-form and free; rate-limited per minute.
  GROQ_WRITER_ID,
];

/** Display names for the writer models, so the footer does not show an id. */
export const MODEL_LABELS = {
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.6-luna": "GPT-5.6 Luna",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "glm-5.3-flash": "GLM 5.3 Flash",
  "muse-ember-1.1-free": "Muse Ember 1.1 Free",
  "openai/gpt-oss-120b": "GPT-OSS 120B (Groq)",
};
