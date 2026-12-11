import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { MUSE_EMBER_FREE_ID, MODEL_LABELS, WRITER_MODEL_IDS, effortForModel } from "../src/lib/models.js";
import { prettyModel } from "../src/lib/text.js";

const MUSE_ID = "muse-ember-1.1-free";

// Muse Ember 1.1 Free is an OpenCode Go model (free for a limited time). It is
// offered as a writer and, because it supports tools and vision, as the
// research model too — so a whole turn can run on it for assessment.
test("Muse Ember 1.1 Free is an accepted writer and research model", () => {
  assert.ok(WRITER_MODEL_IDS.includes(MUSE_ID));
  assert.equal(MODEL_LABELS[MUSE_ID], "Muse Ember 1.1 Free");
  assert.equal(prettyModel(MUSE_ID), "Muse Ember 1.1 Free");

  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  // The engine accepts any whitelisted id as the writer, on the Go provider,
  // and routes it to Go (not Groq).
  assert.match(index, /provider === "opencode-go" && WRITER_MODELS\.has\(askedWriter\)/);
  assert.match(index, /const writerProvider = writerModel === GROQ_WRITER_ID \? "groq" : provider/);
  // It is not text-only like DeepSeek V4 Pro, and not excluded from research
  // rounds the way Pro and the Groq writer are.
  assert.match(index, /const textOnly = askedWriter === "deepseek-v4-pro"/);
  assert.match(index, /askedResearch !== "deepseek-v4-pro"/);
  assert.match(index, /askedResearch !== GROQ_WRITER_ID/);
  assert.doesNotMatch(index, new RegExp(`muse-ember[^\\n]*deepseek-v4-pro|deepseek-v4-pro[^\\n]*muse-ember`));
});

test("the none effort is translated to minimal for Muse Ember only", () => {
  // Observed live on the Go gateway: "reasoning_effort 'none' is not supported
  // for model 'muse-ember-1.1-free'". Auto/Fast ask for none; minimal is its
  // floor. Other models keep their effort untouched.
  assert.equal(MUSE_EMBER_FREE_ID, MUSE_ID);
  assert.equal(effortForModel(MUSE_ID, "none"), "minimal");
  assert.equal(effortForModel(MUSE_ID, "low"), "low");
  assert.equal(effortForModel(MUSE_ID, "max"), "max");
  assert.equal(effortForModel("gpt-6-luna", "none"), "none");
  assert.equal(effortForModel("deepseek-v4.1-flash", "none"), "none");
});

test("Muse Ember is selectable in Settings on both clients", () => {
  // The web app: one WRITER_MODELS entry drives both the Writer setting and
  // the Research setting (which filters out only Pro and the Groq writer).
  const settings = readFileSync(new URL("../webapp/src/services/settings.ts", import.meta.url), "utf8");
  assert.match(settings, /id: 'muse-ember-1\.1-free', label: 'Muse Ember 1\.1 Free', note: 'Free on Go · vision'/);

  const dialog = readFileSync(new URL("../webapp/src/components/settings/SettingsDialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /WRITER_MODELS\.filter\(\(entry\) => entry\.id !== 'deepseek-v4-pro' && entry\.id !== 'openai\/gpt-oss-120b'\)/);
  assert.doesNotMatch(dialog, /muse-ember-1\.1-free.*!==|!==.*muse-ember-1\.1-free/);

  // The legacy PWA: the Settings Model dropdown and the model sheet share
  // this list, under the OpenCode Go provider.
  const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");
  assert.match(pwa, /\["muse-ember-1\.1-free", "Muse Ember 1\.1 Free"\]/);
});

test("the Go gateway call carries the Muse Ember id and effort through", async () => {
  const { callProvider } = await import("../src/provider.js");
  const originalFetch = globalThis.fetch;
  let url;
  let payload;
  let headers;
  globalThis.fetch = async (requestUrl, options) => {
    url = requestUrl;
    headers = options.headers;
    payload = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: "Fixture reply" }, finish_reason: "stop" }] });
  };
  try {
    const result = await callProvider({
      provider: "opencode-go",
      model: MUSE_ID,
      key: "fixture",
      conversationId: "fixture-conversation",
      messages: [{ role: "user", content: "Assess yourself in one sentence." }],
      systemPrompt: "Be brief.",
      reasoningEffort: "low",
    });
    assert.equal(result.text, "Fixture reply");
    assert.equal(result.model, MUSE_ID);
    assert.match(String(url), /^https:\/\/opencode\.ai\/inference\/go\/openai\/v1\/chat\/completions$/);
    assert.equal(payload.model, MUSE_ID);
    assert.equal(payload.reasoning_effort, "low");
    assert.equal(headers["x-opencode-session"], "ses_fixture-conversation");
    // The Auto/Fast "none" must reach the gateway as "minimal", not "none".
    await callProvider({
      provider: "opencode-go",
      model: MUSE_ID,
      key: "fixture",
      conversationId: "fixture-conversation",
      messages: [{ role: "user", content: "Quick answer." }],
      reasoningEffort: "none",
    });
    assert.equal(payload.reasoning_effort, "minimal");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("built-in web search stays off: the Go gateway ignores it (probed live)", () => {
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  // Probed 2026-12-11 against the deployed gateway: Responses + web_search
  // returned 200 with no web_search_call ("no live internet"), Messages
  // returned 200 with no server_tool_use, Chat Completions returned 400.
  // The probe endpoint itself is removed; the finding is recorded here and
  // at the directAgent definition so it is not re-probed by mistake.
  assert.doesNotMatch(index, /\/v1\/debug\/muse-probe/);
  assert.match(index, /silently ignored/);
  assert.match(index, /web_search_call/);
});

test("the benchmark can pin Muse Ember as writer, researcher, or both", () => {
  const bench = readFileSync(new URL("../bench/run.mjs", import.meta.url), "utf8");
  assert.match(bench, /writerModel: process\.env\.DEEPSEEKER_BENCH_WRITER/);
  assert.match(bench, /researchModel: process\.env\.DEEPSEEKER_BENCH_RESEARCH/);
});
