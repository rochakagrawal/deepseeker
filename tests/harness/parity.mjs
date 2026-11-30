import { createEnv, openAiStream } from "./env.mjs";

/**
 * Parity: the same turn, run by the one-invocation engine and by the state
 * machine, must produce the same events, the same text and the same row.
 *
 * The network is scripted, so the model's decisions are a pure function of the
 * request: whatever either engine asks for, it gets the same answer back.
 */

const json = (value) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "content-type": "application/json" },
});

/** Groq's classifier reply: an intent, not a tool execution. */
const routerReply = (decision) => {
  const map = {
    none: ["answer", "none", false],
    research: ["lookup", "web", true],
    web_search: ["lookup", "web", true],
    cloudflare: ["lookup", "cloudflare", true],
    github_search: ["lookup", "github", true],
    sg_data: ["lookup", "sg_data", true],
    flight: ["lookup", "flight", true],
    gmail_search: ["lookup", "gmail", true],
    market: ["lookup", "market", true],
    wolfram: ["lookup", "math", true],
  };
  const [intent, proposed, external] = map[decision.tool] || ["answer", "none", false];
  return json({
    choices: [
      {
        message: {
          content: JSON.stringify({
            intent,
            topic: decision.tool || "answer",
            requires_external_data: external,
            proposed,
            entities: decision.args || {},
            effort: decision.effort || "standard",
            reasoning: decision.reasoning || "",
            visual: decision.visual || "none",
            confidence: 1,
          }),
        },
      },
    ],
  });
};

const toolCall = (id, name, args) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});

/**
 * One scenario is: a question, a routing decision, a provider script, and the
 * tool results. `model` is called with the request the engine made.
 */
export const SCENARIOS = [
  {
    name: "plain",
    message: "What is the capital of France?",
    tools: false,
    model: () => ({ text: "Paris is the capital of France." }),
  },
  {
    name: "reasoning",
    message: "Why is the sky blue?",
    tools: false,
    reasoningMode: "high",
    model: () => ({ text: "Sunlight scatters off air molecules.", reasoning: "Rayleigh scattering." }),
  },
  {
    name: "search-round",
    message: "What did Cloudflare announce this week?",
    tools: true,
    router: { tool: "none", args: {}, effort: "standard", visual: "none" },
    model: ({ messages }) => {
      if (messages.some((message) => message.role === "tool")) {
        return { text: "Cloudflare shipped a new Workers release." };
      }
      return {
        toolCalls: [toolCall("call-1", "web_search", { query: "cloudflare workers release" })],
      };
    },
    toolResults: {
      web_search: "1. Workers release\nhttps://blog.cloudflare.com/workers-1\nA new release.",
    },
  },
  {
    name: "routed-research",
    message: "What is makhana?",
    tools: true,
    router: { tool: "research", args: { query: "makhana" }, effort: "standard", visual: "photo" },
    model: () => ({ text: "Makhana is foxnut, a popped lotus seed." }),
    toolResults: {
      research:
        "Makhana is foxnut.\nhttps://en.wikipedia.org/wiki/Makhana\nhttps://example.com/makhana.jpg",
    },
  },
  {
    name: "tool-error",
    message: "Search for the latest on the storm.",
    tools: true,
    router: { tool: "none", args: {}, effort: "standard", visual: "none" },
    model: ({ messages }) => {
      if (messages.some((message) => message.role === "tool")) {
        return { text: "The search failed, so I cannot confirm the storm's path." };
      }
      return { toolCalls: [toolCall("call-1", "web_search", { query: "storm path" })] };
    },
    toolResults: { web_search: { error: "the search provider is down" } },
  },
  {
    name: "two-calls",
    message: "Compare two sources on the new chip.",
    tools: true,
    router: { tool: "none", args: {}, effort: "standard", visual: "none" },
    model: ({ messages }) => {
      if (messages.some((message) => message.role === "tool")) {
        return { text: "Both sources describe the same chip." };
      }
      return {
        toolCalls: [
          toolCall("call-1", "web_search", { query: "new chip review" }),
          toolCall("call-2", "read_url", { url: "https://example.com/chip" }),
        ],
      };
    },
    toolResults: {
      web_search: "1. Review\nhttps://example.com/review\nA review of the chip.",
      read_url: "A long page about the chip. https://example.com/review",
    },
  },
  {
    name: "length-continuation",
    message: "Tell me a long story about a lighthouse.",
    tools: false,
    model: ({ messages }) => {
      const assistant = messages.filter((message) => message.role === "assistant");
      if (assistant.length > 0) return { text: " And the light went out.", finish: "stop" };
      return { text: "The lighthouse stood alone.", finish: "length" };
    },
  },
  {
    name: "fast",
    message: "Name a colour.",
    tools: false,
    fast: true,
    model: () => ({ text: "Blue." }),
  },
  {
    // Six tool calls over three rounds: the M2 fixture.
    name: "six-tools",
    message: "Collect six migration notes from Cloudflare.",
    tools: true,
    deep: true,
    router: { tool: "cloudflare", args: {}, effort: "deep", visual: "none" },
    model: ({ messages }) => {
      const done = messages.filter((message) => message.role === "tool").length;
      if (done >= 6) return { text: "Six notes collected." };
      const round = done / 3;
      return {
        toolCalls: [1, 2, 3].map((offset) =>
          toolCall(`call-${round}-${offset}`, "cloudflare", { query: `note ${round}-${offset}` }),
        ),
      };
    },
    toolResults: { cloudflare: "A migration note. https://developers.cloudflare.com/changelog" },
  },
  {
    // Four calls in one reply from an ordinary (non-deep) turn: the per-round
    // cap is 4, so all four run instead of two being dropped.
    name: "four-calls",
    message: "Check four Cloudflare changelog entries.",
    tools: true,
    router: { tool: "cloudflare", args: {}, effort: "standard", visual: "none" },
    model: ({ messages }) => {
      if (messages.some((message) => message.role === "tool")) {
        return { text: "Four entries checked." };
      }
      return {
        toolCalls: [0, 1, 2, 3].map((index) =>
          toolCall(`call-${index}`, "cloudflare", { query: `entry ${index}` }),
        ),
      };
    },
    toolResults: { cloudflare: "A changelog entry. https://developers.cloudflare.com/changelog" },
  },
  {
    // Sixty tool calls: the same loop past the single-invocation budget.
    name: "sixty-tools",
    message: "Collect sixty changelog entries from Cloudflare.",
    tools: true,
    deep: true,
    // Sixty lookups needs Max: 12 rounds x 8 lookups.
    reasoningMode: "max",
    deepThink: true,
    router: { tool: "cloudflare", args: {}, effort: "deep", visual: "none" },
    model: ({ messages }) => {
      const done = messages.filter((message) => message.role === "tool").length;
      if (done >= 60) return { text: "Sixty entries collected." };
      const count = Math.min(12, 60 - done);
      // Number the calls by how many have already run: the engine may take
      // fewer per round than the model asks for, and repeated signatures are
      // refused as a runaway.
      return {
        toolCalls: Array.from({ length: count }, (_, index) =>
          toolCall(`call-${done + index}`, "cloudflare", { query: `entry ${done + index}` }),
        ),
      };
    },
    toolResults: { cloudflare: "A changelog entry. https://developers.cloudflare.com/changelog" },
  },
  {
    // Twenty tool calls: the M3 fixture.
    name: "twenty-tools",
    message: "Collect twenty changelog entries from Cloudflare.",
    tools: true,
    deep: true,
    // Twenty lookups is a Deep Think budget under the new table.
    reasoningMode: "high",
    deepThink: true,
    router: { tool: "cloudflare", args: {}, effort: "deep", visual: "none" },
    model: ({ messages }) => {
      const done = messages.filter((message) => message.role === "tool").length;
      if (done >= 20) return { text: "Twenty entries collected." };
      const round = messages.filter(
        (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
      ).length;
      if (round >= 2) return { text: "Twenty entries collected." };
      const count = round === 0 ? 12 : 8;
      return {
        toolCalls: Array.from({ length: count }, (_, index) =>
          toolCall(`call-${round}-${index}`, "cloudflare", { query: `entry ${round}-${index}` }),
        ),
      };
    },
    toolResults: { cloudflare: "A changelog entry. https://developers.cloudflare.com/changelog" },
  },
];

export function setupScenario(scenario) {
  const { env, fetch, calls } = createEnv({
    values: scenario.tools
      ? {
          COMPOSIO_API_KEY: "test-composio-key",
          GROQ_API_KEY: "test-groq-key",
        }
      : {},
  });
  // What one invocation really costs the platform: every network call, whether
  // it is a model round, a router call or a tool.
  const network = { count: 0 };
  if (scenario.tools) {
    env.TOOL_OVERRIDE = async (name, args) => {
      network.count += 1;
      const result = scenario.toolResults?.[name];
      if (result && typeof result === "object" && result.error) throw new Error(result.error);
      return result || `no result for ${name}`;
    };
  }

  const provider = ({ body }) => {
    if (process.env.DEBUG_STEPS) {
      const last = (body?.messages || []).at(-1);
      console.log("  provider call: tools", (body?.tools || []).length, "last", last?.role, String(last?.content || "").slice(0, 40));
    }
    const reply = scenario.model({
      messages: body?.messages || [],
      tools: body?.tools || [],
      body,
    });
    if (body?.stream === true) {
      return openAiStream({
        text: reply.text || "",
        reasoning: reply.reasoning || "",
        toolCalls: reply.toolCalls || [],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    }
    // `callProvider` (the tool rounds) asks for one JSON reply, not a stream.
    const message = {
      role: "assistant",
      content: reply.text || null,
      ...(reply.toolCalls?.length
        ? {
            tool_calls: reply.toolCalls.map((call, index) => ({
              ...call,
              index,
              type: "function",
            })),
          }
        : {}),
    };
    return json({
      model: body?.model || "deepseek-v4.1-flash",
      choices: [
        {
          message,
          finish_reason: reply.toolCalls?.length ? "tool_calls" : reply.finish || "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  };

  globalThis.fetch = async (input, init = {}) => {
    network.count += 1;
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://opencode.ai/")) return provider({ body: JSON.parse(init.body) });
    if (url.startsWith("https://api.groq.com/")) {
      return routerReply(scenario.router || { tool: "none", args: {}, effort: "standard", visual: "none" });
    }
    throw new Error(`unscripted fetch: ${url}`);
  };

  const body = {
    message: scenario.message,
    id: "conv-parity",
    requestId: `turn-${scenario.name}`,
    ...(scenario.tools ? { tools: true } : {}),
    ...(scenario.fast ? { reasoningEffort: "none" } : {}),
    ...(scenario.reasoningMode ? { reasoningMode: scenario.reasoningMode } : {}),
    ...(scenario.deepThink ? { deepThink: true, thinking: { type: "enabled" } } : {}),
    ...(scenario.deep ? { deepResearch: true } : {}),
  };
  const request = () =>
    new Request("https://deepseeker.internal/v1/chat/stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { env, calls, body, request, network };
}

export async function runScenario(scenario, engine, { stepUnit = "round", maxSteps = Infinity } = {}) {
  const { env, calls, body, request } = setupScenario(scenario);

  const { streamChat, steppedChat } = await import("../../src/index.js");
  const response =
    engine === "stepped"
      ? await steppedChat(request(), env, "", null, { stepUnit, maxSteps, requestId: body.requestId })
      : await streamChat(request(), env, "", null);
  const text = await response.text();
  const events = [];
  for (const frame of text.split("\n\n")) {
    const line = frame.split("\n").find((part) => part.startsWith("data: "));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(6)));
    } catch {
      // ping / malformed
    }
  }
  const row = env.DB.row("SELECT * FROM conversations WHERE id = ?", "conv-parity");
  return {
    events,
    text: normalizeText(render(events)),
    row: normalizeRow(row),
    calls: calls.map((call) => call.url),
    writes: env.DB.counter.writes,
  };
}

function render(events) {
  let text = "";
  for (const event of events) {
    if (event.type === "delta") text += event.text;
    if (event.type === "reset") text = "";
  }
  return text;
}

/** The footer now names the model; the golden predates it. */
const stripModelNote = (text) =>
  String(text)
    .replace(/ · via OpenCode Go · [^_\n]+_/g, " · via OpenCode Go_")
    .replace(/ · via DeepSeek · [^_\n]+_/g, " · via DeepSeek_");

export function normalizeText(text) {
  return stripModelNote(text)
    // The tools line is new chrome added after the golden answers were frozen;
    // parity is about the answer text and the row, not this footer.
    .replace(/\n{2,}_Tools: [^_\n]*_/g, "")
    .replace(/_Answered in \d+ s/g, "_Answered in N s")
    .replace(/route \d+ s/g, "route N s")
    .replace(/tools \d+ s/g, "tools N s")
    .replace(/write \d+ s/g, "write N s");
}

export function normalizeRow(row) {
  if (!row) return null;
  const copy = { ...row };
  delete copy.created_at;
  delete copy.updated_at;
  if (copy.messages) {
    const messages = JSON.parse(copy.messages).map((message) => {
      const { timestamp, ...rest } = message;
      if (typeof rest.content === "string") {
        rest.content = stripModelNote(rest.content).replace(/\n{2,}_Tools: [^_\n]*_/g, "");
      }
      return rest;
    });
    copy.messages = JSON.stringify(messages);
  }
  return copy;
}
