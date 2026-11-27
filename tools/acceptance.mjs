#!/usr/bin/env node
/**
 * Acceptance run: the questions this app is actually used for, three times each.
 *
 * Not a unit test. It calls the deployed Worker the way the app does and prints
 * pass, limit or fail per run, so a single lucky run cannot be reported as a fix.
 *
 *   node tools/acceptance.mjs
 *
 * Requires the admin token at ~/.config/deepseeker/token (or TOKEN in the env).
 * The flight and image checks use live third party data, so a "limit" can mean
 * the provider had nothing, which is reported as a limit rather than a pass.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = "https://deepseeker-sync.rochak10.workers.dev";
const TOKEN = (
  process.env.TOKEN ||
  readFileSync(path.join(os.homedir(), ".config/deepseeker/token"), "utf8")
)
  .trim()
  .replace(/^"|"$/g, "");
const RUNS = 3;

const sgtDate = (offsetDays = 0) => {
  const now = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(now);
};

const auth = { authorization: `Bearer ${TOKEN}` };

/**
 * The same endpoint the app uses: the Anthropic-shaped bridge, not the legacy
 * stream. Testing the other one measured a code path the reader never hits.
 */
async function chat(message) {
  const started = Date.now();
  const response = await fetch(`${BASE}/anthropic/v1/messages`, {
    method: "POST",
    headers: {
      ...auth,
      "content-type": "application/json",
      "x-ds-conversation": `acc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    },
    body: JSON.stringify({
      model: "deepseek-v4.1-flash",
      max_tokens: 1400,
      stream: false,
      messages: [{ role: "user", content: [{ type: "text", text: message }] }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const raw = await response.text();
  let text = "";
  for (const frame of raw.split("\n\n")) {
    const line = frame.split("\n").find((entry) => entry.startsWith("data: "));
    if (!line) continue;
    let event = null;
    try {
      event = JSON.parse(line.slice(6));
    } catch {
      continue;
    }
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
      text += event.delta.text;
    }
  }
  return {
    text,
    tools: [],
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

async function upload(filePath, mime) {
  const form = new FormData();
  form.append("file", new Blob([readFileSync(filePath)], { type: mime }), path.basename(filePath));
  const response = await fetch(`${BASE}/anthropic/v1/files`, {
    method: "POST",
    headers: auth,
    body: form,
  });
  return response.json();
}

async function fileText(id, tries = 20) {
  for (let i = 0; i < tries; i += 1) {
    const response = await fetch(`${BASE}/v1/files/${encodeURIComponent(id)}`, { headers: auth });
    if (response.ok) {
      const body = await response.json();
      if (body.text || !body.ocrPending) return body;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return { text: "" };
}

function imageSize(filePath) {
  const [width, height] = execFileSync("python3", [
    "-c",
    `from PIL import Image; im=Image.open(${JSON.stringify(filePath)}); print(im.size[0], im.size[1])`,
  ])
    .toString()
    .trim()
    .split(" ")
    .map(Number);
  return { width, height };
}

const scenarios = [
  {
    name: "flight today (AI 2381)",
    async run() {
      const result = await chat("Track AI 2381. Where is it and what are the times?");
      return {
        ...result,
        pass: /```flight/.test(result.text) && /(Landed|Scheduled|In the air|Departed)/i.test(result.text),
      };
    },
  },
  {
    name: "flight tomorrow (AI 2381)",
    async run() {
      const result = await chat(`Track AI 2381 for tomorrow, ${sgtDate(1)}.`);
      const dated = new RegExp(sgtDate(1).slice(0, 4)).test(result.text);
      const limitation = /not publish|only upcoming|no schedule|does not publish|not available/i.test(result.text);
      return {
        ...result,
        pass: (/```flight/.test(result.text) && dated) || limitation,
        limit: limitation && !dated,
        note: limitation ? "no dated source" : "",
      };
    },
  },
  {
    name: "unknown flight (ZZ 9999)",
    async run() {
      const result = await chat("Track flight ZZ9999.");
      return {
        ...result,
        pass: /no flight|nothing to track|not a real flight|no record|can.t find|couldn.t find|cannot find|doesn.t match/i.test(result.text),
      };
    },
  },
  {
    name: "access code from NRIC",
    async run() {
      const result = await chat(
        "calculate this for shagun, her nric is S8584581J and birthday is 18th august 1985. " +
          "To access the bill, enter last 4 alpha-numeric of patient's NRIC followed by the date of birth in ddmmyyyy."
      );
      return { ...result, pass: result.text.includes("581J18081985") && result.seconds < 10 };
    },
  },
  {
    name: "memory: who am I",
    async run() {
      const result = await chat("In one sentence, who am I and what do I do?");
      return { ...result, pass: /rochak|ubs|singapore/i.test(result.text) };
    },
  },
  {
    name: "general fact",
    async run() {
      const result = await chat("What is the capital of Australia? One word.");
      return { ...result, pass: /canberra/i.test(result.text) };
    },
  },
  {
    name: "search past conversations",
    async run() {
      const started = Date.now();
      const response = await fetch(`${BASE}/v1/search?q=booster%20seat&limit=5`, { headers: auth });
      const body = await response.json().catch(() => ({}));
      const results = body.results || [];
      return {
        text: `${results.length} hits`,
        tools: [],
        seconds: Math.round((Date.now() - started) / 1000),
        pass: response.ok && results.length > 0,
      };
    },
  },
  {
    name: "OCR a scanned PDF",
    async run() {
      if (!existsSync("/tmp/scanned-form.pdf")) {
        return { pass: false, note: "missing /tmp/scanned-form.pdf", seconds: 0, text: "", tools: [] };
      }
      const file = await upload("/tmp/scanned-form.pdf", "application/pdf");
      const record = await fileText(file.id);
      await fetch(`${BASE}/anthropic/v1/files/${file.id}`, { method: "DELETE", headers: auth }).catch(() => {});
      return {
        text: (record.text || "").slice(0, 80),
        tools: [],
        seconds: 0,
        pass: /QUARTERLY REVIEW FORM/i.test(record.text || ""),
      };
    },
  },
  {
    name: "image edit keeps the photo shape",
    async run() {
      const source = "https://deepseeker-sync.rochak10.workers.dev/media/58193188-7938-422d-a8ef-0f430716c7de.jpg";
      const response = await fetch(`${BASE}/v1/tools/execute`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({
          name: "edit_image",
          arguments: { prompt: "make the woman's apron black like the men", image: source },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const body = await response.json().catch(() => ({}));
      const text = body.text || "";
      const url = /(https?:\/\/\S+\.png)/.exec(text)?.[1] || "";
      if (!url) return { pass: false, text, tools: [], seconds: 0 };
      const file = `/tmp/acceptance-edit-${Date.now()}.png`;
      const bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
      const { writeFileSync } = await import("node:fs");
      writeFileSync(file, bytes);
      const { width, height } = imageSize(file);
      return {
        pass: Math.abs(width / height - 1200 / 1600) < 0.05,
        note: `${width}x${height}`,
        text,
        tools: [],
        seconds: 0,
      };
    },
  },
  {
    name: "currency is not maths",
    async run() {
      try {
        execFileSync("node", ["--test", "tests/currency.test.js"], { stdio: "ignore" });
        return { pass: true, text: "parser tests pass", tools: [], seconds: 0 };
      } catch {
        return { pass: false, text: "parser tests failed", tools: [], seconds: 0 };
      }
    },
  },
];

const only = process.argv[2] || "";
const results = [];
for (const scenario of scenarios) {
  if (only && !scenario.name.includes(only)) continue;
  const runs = [];
  for (let run = 1; run <= RUNS; run += 1) {
    try {
      const result = await scenario.run();
      runs.push(result);
      console.log(
        `${scenario.name} #${run}: ${result.pass ? (result.limit ? "LIMIT" : "pass") : "FAIL"}` +
          ` (${result.seconds}s${result.note ? `, ${result.note}` : ""})` +
          (result.pass || !result.text ? "" : ` :: ${result.text.slice(0, 110).replace(/\\s+/g, " ")}`)
      );
    } catch (error) {
      runs.push({ pass: false, seconds: 0, text: String(error.message || error) });
      console.log(`${scenario.name} #${run}: FAIL (${error.message || error})`);
    }
  }
  results.push({ name: scenario.name, runs });
}

console.log("\n| Scenario | Run 1 | Run 2 | Run 3 |");
console.log("|---|---|---|---|");
for (const { name, runs } of results) {
  const cell = (run) => (run.pass ? (run.limit ? "limit" : "pass") : "fail");
  console.log(`| ${name} | ${runs.map(cell).join(" | ")} |`);
}
const failed = results.filter(({ runs }) => runs.some((run) => !run.pass));
const limited = results.filter(({ runs }) => runs.every((run) => run.limit));
console.log(`\n${results.length} scenarios, ${failed.length} with a failure, ${limited.length} limited by data.`);
process.exit(failed.length > 0 ? 1 : 0);
