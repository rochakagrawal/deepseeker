import { createEnv } from "./env.mjs";

/**
 * DeepSeek's thinking mode requires the reasoning trace to be echoed back with
 * each assistant message — including the tool-call message inside a turn.
 *
 * This runs a real turn against a scripted DeepSeek endpoint and inspects the
 * second request: if the assistant message has no `reasoning_content`, the
 * live API answers "The `reasoning_content` in the thinking mode must be passed
 * back to the API", which is the error the app showed.
 */
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const bodies = [];
const env = createEnv({
  values: {
    DEEPSEEK_API_KEY: "test-key",
    GROQ_API_KEY: "test-groq",
    COMPOSIO_API_KEY: "test-composio",
  },
});
env.env.TOOL_OVERRIDE = async () => "tool output";

let round = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.includes("groq.com")) {
    return json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              intent: "answer",
              proposed: "none",
              requires_external_data: true,
              visual: "none",
              evidence: "stable",
              topic: "test",
              confidence: 0.9,
            }),
          },
        },
      ],
    });
  }
  if (url.includes("deepseek.com")) {
    const body = JSON.parse(init.body);
    bodies.push(body);
    round += 1;
    if (round === 1) {
      return json({
        model: "deepseek-chat",
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              reasoning_content: "TRACE-ONE",
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "run_python", arguments: '{"code":"1+1"}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }
    return json({
      model: "deepseek-chat",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "The answer is 2.", reasoning_content: "TRACE-TWO" },
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  }
  throw new Error(`unscripted: ${url}`);
};

const { streamChat } = await import("../../src/index.js");
const request = new Request("https://deepseeker.internal/v1/chat/stream", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    message: "What is 1+1? Use the calculator.",
    id: "conv-ds",
    requestId: `ds-${Date.now()}`,
    provider: "deepseek",
    thinking: { type: "enabled" },
    reasoningMode: "high",
    tools: { web: true, code: true, image: true },
  }),
});
const response = await streamChat(request, env.env, "", null);
await response.text();

const second = bodies[1]?.messages || [];
const assistant = second.find((message) => message.role === "assistant" && Array.isArray(message.tool_calls));
const row = env.DB.row("SELECT messages FROM conversations WHERE id = ?", "conv-ds");
const stored = row ? JSON.parse(row.messages).filter((message) => message.role === "assistant") : [];

console.log(`requests=${bodies.length}`);
console.log(`tool-message-has-trace=${assistant?.reasoning_content === "TRACE-ONE"}`);
console.log(`stored-answer-has-trace=${stored.some((message) => message.reasoning_content === "TRACE-TWO")}`);
