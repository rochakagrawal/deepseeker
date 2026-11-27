import { executeTool } from "../../src/mcp.js";

/**
 * Five search providers in one chain. The two new free ones (Parallel,
 * Firecrawl) are used only when their key is set, and a provider that throws
 * must not end the chain.
 *
 * The network is scripted: Composio (Brave/Tavily) always fails, so what is
 * asserted is the fallback, not the happy path.
 */
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const hosts = [];
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  hosts.push(new URL(url).hostname);
  if (url.includes("composio")) return json({ error: "upstream down" }, 500);
  if (url.includes("firecrawl.dev/v2/search")) {
    return json({
      success: true,
      data: {
        web: [
          {
            url: "https://firecrawl.example/page",
            title: "Firecrawl result",
            description: "Found by Firecrawl.",
            position: 1,
          },
        ],
      },
    });
  }
  if (url.includes("api.exa.ai/search")) {
    return json({
      results: [
        {
          url: "https://exa.example/page",
          title: "Exa result",
          text: "Found by Exa.",
          extras: { imageLinks: ["https://exa.example/photo.jpg"] },
        },
      ],
    });
  }
  if (url.includes("parallel.ai/v1/search")) {
    return json({
      search_id: "s1",
      results: [
        {
          url: "https://parallel.example/page",
          title: "Parallel result",
          excerpts: ["Found by Parallel."],
        },
      ],
    });
  }
  return json({ error: "unscripted" }, 500);
};

const base = {};

const firecrawl = await executeTool(
  { ...base, FIRECRAWL_API_KEY: "fc-test" },
  "web_search",
  { query: "what changed at cloudflare" },
  {},
);
const exa = await executeTool(
  { ...base, EXA_API_KEY: "e-test" },
  "web_search",
  { query: "what changed at cloudflare" },
  {},
);
const parallel = await executeTool(
  { ...base, PARALLEL_API_KEY: "p-test" },
  "web_search",
  { query: "what changed at cloudflare" },
  {},
);

let none = "";
try {
  none = await executeTool({ ...base }, "web_search", { query: "what changed" }, {});
} catch (error) {
  none = error instanceof Error ? error.message : String(error);
}

console.log(`firecrawl=${/Firecrawl result/.test(firecrawl) && /firecrawl\.example/.test(firecrawl)}`);
console.log(`exa=${/Exa result/.test(exa) && /exa\.example\/photo\.jpg/.test(exa)}`);
console.log(`parallel=${/Parallel result/.test(parallel) && /parallel\.example/.test(parallel)}`);
console.log(`no-key-message=${/Every search provider failed/.test(none)}`);
console.log(`tried-composio-first=${hosts[0]?.includes("composio") === true}`);
console.log(`tried-parallel=${hosts.some((host) => host.includes("parallel.ai"))}`);
