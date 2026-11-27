#!/usr/bin/env node
/**
 * The twelve-question benchmark.
 *
 *   node bench/run.mjs            # all questions
 *   node bench/run.mjs fact calc  # named ones
 *
 * It measures what can be measured without a reader: latency, depth in words,
 * citations, whether the promised card or image arrived, and which tools ran.
 * Accuracy is printed as text for a human to score — an automated accuracy
 * score would be the model marking its own homework.
 *
 * Results go to bench/results-<timestamp>.json and a markdown table is printed,
 * so two runs can be compared line by line.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = process.env.DEEPSEEKER_BASE || "https://deepseeker-sync.rochak10.workers.dev";
const tokenPath = process.env.DEEPSEEKER_TOKEN || join(homedir(), ".config/deepseeker/token");
const token = readFileSync(tokenPath, "utf8").replace(/["\n]/g, "").trim();

const here = new URL(".", import.meta.url).pathname;
const spec = JSON.parse(readFileSync(join(here, "questions.json"), "utf8"));
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const questions = only.length > 0 ? spec.questions.filter((q) => only.includes(q.id)) : spec.questions;

const clean = (text) =>
  text
    .replace(/_Tools:[^_]*_/g, "")
    .replace(/_Data:[^_]*_/g, "")
    .replace(/_Answered in [^_]*_/g, "")
    .trim();

const sources = (text) => {
  const block = /Sources:([\s\S]*?)(?:\n\n_|$)/.exec(text);
  if (!block) return 0;
  return new Set((block[1].match(/https?:\/\/[^\s)"']+/g) || []).map((u) => u.replace(/[.,;]+$/, "")))
    .size;
};

const cards = (text) => [...new Set([...text.matchAll(/```([a-z]+)/g)].map((m) => m[1]))];
const words = (text) => clean(text).split(/\s+/).filter(Boolean).length;
const images = (text) => (text.match(/!\[[^\]]*\]\(https?:/g) || []).length;

async function ask(question) {
  const started = Date.now();
  let firstDelta = 0;
  let text = "";
  let tools = [];
  const response = await fetch(`${BASE}/v1/chat/stream`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 DeepSeeker/bench",
    },
    // The app sends the user's enabled tool groups; a bare request enables
    // none, which made the first run measure a toolset nobody uses.
    body: JSON.stringify({
      message: question.prompt,
      provider: "opencode-go",
      id: question.conversationId,
      tools: { web: true, code: true, image: true, gmail: false, calendar: false },
    }),
    signal: AbortSignal.timeout((question.expect.maxSeconds + 90) * 1000),
  });
  if (!response.ok || !response.body) {
    return { id: question.id, error: `HTTP ${response.status}`, seconds: 0 };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }
      if (event.type === "delta") {
        if (!firstDelta) firstDelta = Date.now() - started;
        text += event.text || "";
      } else if (event.type === "done") {
        tools = (event.toolsUsed || []).map((tool) => tool.name);
      } else if (event.type === "error") {
        return { id: question.id, error: event.message, seconds: (Date.now() - started) / 1000 };
      }
    }
  }
  const seconds = (Date.now() - started) / 1000;
  const answer = clean(text);
  return {
    id: question.id,
    category: question.category,
    seconds: Math.round(seconds * 10) / 10,
    firstDelta: Math.round((firstDelta / 1000) * 10) / 10,
    words: words(answer),
    sources: sources(answer),
    cards: cards(answer),
    images: images(answer),
    tools,
    refusal: /\b(I can't|I cannot|I don't have|I do not have|unable to)\b/i.test(answer.slice(0, 400)),
    text: answer,
  };
}

/** A small, honest rubric: what the harness can see, nothing it cannot. */
function grade(result, question) {
  if (result.error) return { total: 0, why: result.error };
  const expect = question.expect || {};
  const score = { depth: 0, citations: 0, presentation: 0, speed: 0 };
  const want = expect.minWords || 60;
  score.depth = Math.min(1, result.words / want);
  score.citations = expect.sources ? Math.min(1, result.sources / 3) : 1;
  const cardOk = !expect.card || result.cards.includes(expect.card);
  const imageOk = !expect.images || result.images > 0;
  const structure = /^#|\n\|/m.test(result.text) ? 1 : 0.7;
  score.presentation = (cardOk && imageOk ? 1 : 0.4) * structure;
  const budget = expect.maxSeconds || 30;
  score.speed = Math.min(1, budget / Math.max(1, result.seconds));
  const total = Math.round(
    (score.depth * 0.3 + score.citations * 0.2 + score.presentation * 0.2 + score.speed * 0.3) * 10,
  );
  return {
    total,
    depth: Math.round(score.depth * 10),
    citations: Math.round(score.citations * 10),
    presentation: Math.round(score.presentation * 10),
    speed: Math.round(score.speed * 10),
  };
}

const rows = [];
const stamp0 = Date.now().toString(36);
for (const question of questions) {
  // A case that needs history writes it first, in the same conversation, so
  // recall is tested against something that was actually said.
  question.conversationId = `bench-${question.id}-${stamp0}`;
  if (question.seed) {
    process.stdout.write(`${question.id} (seed)… `);
    await ask({ ...question, prompt: question.seed, expect: { maxSeconds: 40 } });
    process.stdout.write("ok\n");
  }
  process.stdout.write(`${question.id}… `);
  const result = await ask(question);
  const score = grade(result, question);
  rows.push({ ...result, score });
  process.stdout.write(
    result.error ? `${result.error}\n` : `${result.seconds}s · ${result.words}w · ${result.sources}src · ${score.total}/10\n`,
  );
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = join(here, `results-${stamp}.json`);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));

const pad = (value, width) => String(value).padEnd(width);
console.log("\n| case | category | s | words | src | cards | score |");
console.log("|---|---|---|---|---|---|---|");
for (const row of rows) {
  if (row.error) {
    console.log(`| ${row.id} | — | — | — | — | — | FAIL: ${row.error} |`);
    continue;
  }
  console.log(
    `| ${pad(row.id, 10)} | ${pad(row.category, 20)} | ${row.seconds} | ${row.words} | ${row.sources} | ${row.cards.join("/") || "—"} | ${row.score.total}/10 |`,
  );
}
const scored = rows.filter((row) => !row.error);
if (scored.length > 0) {
  const avg = (key) => Math.round((scored.reduce((sum, row) => sum + (row.score[key] ?? 0), 0) / scored.length) * 10) / 10;
  console.log(
    `\navg score ${avg("total")}/10 · depth ${avg("depth")} · citations ${avg("citations")} · presentation ${avg("presentation")} · speed ${avg("speed")}`,
  );
  console.log(`median ${scored.map((r) => r.seconds).sort((a, b) => a - b)[Math.floor(scored.length / 2)]}s`);
}
console.log(`\nwritten: ${out}`);
