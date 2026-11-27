import { executeTool } from "../../src/mcp.js";

/**
 * A search must not cost a minute when every provider is out.
 *
 * This was the reported symptom: a simple question took 62 s because the
 * fallback chain ran provider after provider with its own long timeout, and a
 * quota error did not bench the provider, so the next search paid it again.
 */
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const seen = [];
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  const host = new URL(url).hostname;
  seen.push(host);
  // Brave and Tavily go through Composio; both are out of allowance.
  if (host.includes("composio") || host.includes("serper")) {
    return json({ error: "monthly quota exhausted" }, 429);
  }
  if (host.includes("parallel.ai")) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return json({
      results: [{ url: "https://parallel.example/p", title: "Parallel hit", excerpts: ["Found."] }],
    });
  }
  return json({ error: "unscripted" }, 500);
};

const env = {
  COMPOSIO_API_KEY: "c",
  SERPER_API_KEY: "s",
  PARALLEL_API_KEY: "p",
  FIRECRAWL_API_KEY: "f",
  // Short budgets so the test is fast; production is 6 s / 15 s.
  SEARCH_ATTEMPT_MS: "150",
  SEARCH_TOTAL_MS: "600",
};

const started = Date.now();
const first = await executeTool(env, "web_search", { query: "cloudflare workers" }, {});
const firstMs = Date.now() - started;
const firstCalls = seen.length;

const secondStart = Date.now();
const second = await executeTool(env, "web_search", { query: "cloudflare d1" }, {});
const secondMs = Date.now() - secondStart;
const secondCalls = seen.length - firstCalls;

console.log(`answered-from=${/Parallel hit/.test(first) ? "parallel" : "none"}`);
console.log(`first-ms=${firstMs < 2000}`);
console.log(`second-skips-dead-providers=${secondCalls <= 1}`);
console.log(`second-ms=${secondMs < 2000}`);
console.log(`still-answers=${/Parallel hit/.test(second)}`);
