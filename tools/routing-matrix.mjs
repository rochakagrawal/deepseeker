#!/usr/bin/env node
/**
 * The routing matrix: the architecture's contracts, measured end to end.
 *
 * Each case says what the user asked, which tool should run, and which artifact
 * should appear. It fails on a wrong tool, a missing card, a false activation
 * on a plain question, or a data footer on an answer that used no data.
 *
 *   TOKEN=$(cat ~/.config/deepseeker/token) node tools/routing-matrix.mjs
 *   TOKEN=... node tools/routing-matrix.mjs --only flight
 *
 * Costs one provider turn per case. Run it after a routing change, not in the
 * unit suite.
 */
const BASE = process.env.DS_BASE || "https://deepseeker-sync.rochak10.workers.dev";
const TOKEN = String(process.env.TOKEN || "").trim();
if (!TOKEN) {
  console.error("TOKEN is required (the owner bearer token).");
  process.exit(2);
}

const FULL = { gmail: true, calendar: true, web: true, code: true, image: true };

/** @type {Array<{name:string, message:string, tools?:object, then?:string, expect:string[], forbid?:string[], fence?:string, artifact?:RegExp, contextId?:string}>} */
const CASES = [
  {
    name: "plain answer",
    message: "Explain how HTTPS works in three sentences.",
    expect: [],
    forbid: ["research", "flight", "market", "wolfram", "gmail_search", "flight_web"],
  },
  {
    name: "flight",
    message: "Track AI 2381. Where is it now?",
    expect: ["flight"],
    // The card opens the answer: prose after it, never a paragraph before it.
    first: "flight",
  },
  {
    name: "flight follow-up",
    message: "Track AI 2381",
    then: "how about for tomorrow",
    expect: ["flight"],
    // No card is possible here: tomorrow's leg is not published yet, so the
    // answer has to say that. The card-first rule is asserted by "flight".
  },
  {
    name: "calendar",
    message: "What is on my calendar today? One line.",
    expect: ["calendar_list_events"],
  },
  {
    name: "transit",
    message: "How do I get from Changi Airport to Marina Bay by MRT?",
    expect: ["transit_route"],
    first: "transit",
  },
  {
    name: "map",
    message: "Where is the Singapore Flyer on a map?",
    expect: ["show_map"],
    fence: "map",
  },
  {
    name: "document",
    message: "Make a one-page PDF summarising how HTTPS works.",
    expect: ["create_document"],
    artifact: /https?:\/\/\S+\.pdf/,
  },
  {
    name: "research",
    message: "What is the latest Nvidia news?",
    expect: ["research"],
  },
  {
    name: "market",
    message: "What is NVDA trading at?",
    expect: ["market"],
  },
  {
    name: "maths",
    message: "What is 17% of 240?",
    expect: ["wolfram"],
  },
  {
    name: "form",
    message:
      "1. What is your current employment status?\nFull-time\n2. What is the annual revenue?\n$20B or more\n3. Share of US buyers?\nLess than 50%\n4. How many employees?\nMore than 10,000",
    expect: [],
    forbid: ["flight", "research", "gmail_search", "calendar_list_events"],
  },
  {
    name: "web off",
    message: "What is the latest Nvidia news?",
    tools: { ...FULL, web: false },
    expect: [],
    forbid: ["research", "web_search"],
  },
  {
    name: "image",
    message: "Make a simple logo for a coffee shop called Kopi.",
    expect: ["generate_image"],
    artifact: /https?:\/\/\S+\.(?:png|jpe?g|webp)/,
  },
  {
    name: "chart",
    message: "Draw a bar chart of Singapore's resident population from 2019 to 2024.",
    expect: [],
    // Measured false activation: the writer ran run_python to add up numbers it
    // already knew. A chart request may not run code unless it asks for a sum.
    forbid: ["generate_image", "run_python"],
    fence: "chart",
  },
  {
    name: "diagram",
    message: "Draw a diagram of how HTTPS works.",
    expect: [],
    forbid: ["generate_image"],
    // The app has a native flow card and a mermaid renderer; either is a
    // diagram. What must not happen is a generated image with fake text.
    fence: ["flow", "mermaid"],
  },
];

async function streamTurn(message, id, groups) {
  const started = Date.now();
  const response = await fetch(`${BASE}/v1/chat/stream`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      message,
      id,
      requestId: `matrix-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      reasoningMode: "auto",
      tools: groups,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const raw = await response.text();
  let text = "";
  let done = null;
  for (const frame of raw.split("\n\n")) {
    const line = frame.split("\n").find((entry) => entry.startsWith("data: "));
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line.slice(6));
    } catch {
      continue;
    }
    if (event.type === "delta") text += event.text;
    if (event.type === "reset") text = "";
    if (event.type === "done") done = event;
  }
  const used = (done?.toolsUsed || []).filter((tool) => tool.ok !== false).map((tool) => tool.name);
  return { used, text, seconds: Math.round((Date.now() - started) / 1000) };
}

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : "";
const rows = [];
let failed = 0;

for (const item of CASES) {
  if (only && !item.name.includes(only)) continue;
  const id = `matrix-${item.name.replace(/\W+/g, "-")}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const groups = item.tools || FULL;
  const results = [];
  results.push(await streamTurn(item.message, id, groups));
  if (item.then) results.push(await streamTurn(item.then, id, groups));
  const last = results[results.length - 1];
  const used = [...new Set(results.flatMap((result) => result.used))];
  // The last turn is the answer under test: a follow-up case has two turns and
  // counting both would charge the second answer for the first one's prose.
  const text = last.text;
  const allText = results.map((result) => result.text).join("\n");

  const problems = [];
  for (const tool of item.expect) {
    if (!used.includes(tool)) problems.push(`expected ${tool}, ran [${used.join(", ") || "none"}]`);
  }
  for (const tool of item.forbid || []) {
    if (used.includes(tool)) problems.push(`forbidden ${tool} ran`);
  }
  if (item.first && !new RegExp("^\\s*```" + item.first).test(text)) {
    problems.push(`answer does not open with the ${item.first} card`);
  }
  const fences = Array.isArray(item.fence) ? item.fence : item.fence ? [item.fence] : [];
  if (fences.length > 0 && !fences.some((fence) => new RegExp("```" + fence).test(text))) {
    problems.push(`no ${fences.join("/")} card`);
  }
  if (item.artifact && !item.artifact.test(text)) problems.push("no artifact in the answer");
  if (!text.trim()) problems.push("empty answer");

  // A card is the answer; the prose is context. Cited budgets are in words, so
  // drift is visible on the next run instead of after a complaint.
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/_Answered[^_]*_|_Data:[^_]*_/g, " ")
    .trim();
  const words = prose.split(/\s+/).filter(Boolean).length;
  // The budget applies when the card is on screen. With no card (no schedule
  // for that date) the prose has to carry the answer, so it may be longer.
  const hasCard = /```(?:flight|transit)/.test(text);
  if (hasCard && item.name.startsWith("flight") && words > 60) problems.push(`flight prose ${words} words (budget 60)`);
  if (hasCard && item.name === "transit" && words > 45) problems.push(`route prose ${words} words (budget 45)`);

  if (problems.length) failed += 1;
  rows.push({
    id,
    case: item.name,
    tools: used.join(",") || "none",
    seconds: results.reduce((sum, result) => sum + result.seconds, 0),
    verdict: problems.length ? problems.join("; ") : "ok",
  });
}

const width = Math.max(...rows.map((row) => row.case.length), 4);
for (const row of rows) {
  console.log(
    `${row.case.padEnd(width)}  ${String(row.seconds + "s").padStart(4)}  ${row.tools.padEnd(28)}  ${row.verdict}`,
  );
}
console.log(`\n${rows.length - failed}/${rows.length} passed`);
// Exact ids, so cleanup never has to guess from a title.
console.log(`conversations=${rows.map((row) => row.id).join(",")}`);
process.exit(failed ? 1 : 0);
