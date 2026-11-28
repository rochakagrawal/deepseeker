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
