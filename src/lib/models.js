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

export const WRITER_MODEL_IDS = [
  "gpt-6-luna",
  "claude-haiku-5-5",
  "glm-5.3-flash",
  "deepseek-v4-pro",
  // Groq's free 120B model. Long-form and free; rate-limited per minute.
  GROQ_WRITER_ID,
];

/** Display names for the writer models, so the footer does not show an id. */
export const MODEL_LABELS = {
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.6-luna": "GPT-5.6 Luna",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "glm-5.3-flash": "GLM 5.3 Flash",
  "openai/gpt-oss-120b": "GPT-OSS 120B (Groq)",
};
