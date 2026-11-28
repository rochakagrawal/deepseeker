import { createEnv } from "./env.mjs";

/**
 * The safety net: when DeepSeek rejects a call because the thinking trace
 * cannot be echoed back (an older chat, or a client that sent text only), the
 * turn retries that call once without thinking instead of showing an error.
 */
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const attempts = [];
const env = createEnv({
  values: { DEEPSEEK_API_KEY: "test-key", COMPOSIO_API_KEY: "test-composio" },
});

let failed = false;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.includes("deepseek.com")) throw new Error(`unscripted: ${url}`);
  const body = JSON.parse(init.body);
  // The router's last resort is this same API with thinking disabled and no
  // tools. It is not part of the retry script, so answer it directly.
  if (body.thinking?.type === "disabled" && !body.tools && (body.max_tokens || 0) <= 500) {
    return json({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            intent: "answer",
            proposed: "none",
            requires_external_data: false,
            evidence: "stable",
            visual: "none",
            confidence: 0.9,
            topic: "test",
          }),
        },
      ],
    });
  }
  attempts.push(body.reasoning_effort ?? "(none)");
  if (!failed) {
    failed = true;
    return json(
      { error: { message: "The `reasoning_content` in the thinking mode must be passed back to the API." } },
      400,
    );
  }
  return json({
    model: "deepseek-chat",
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Recovered without thinking." } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
};

const { streamChat } = await import("../../src/index.js");
const request = new Request("https://deepseeker.internal/v1/chat/stream", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    message: "Name one colour.",
    id: "conv-retry",
    requestId: `retry-${Date.now()}`,
    provider: "deepseek",
    thinking: { type: "enabled" },
    reasoningMode: "high",
  }),
});
const body = await (await streamChat(request, env.env, "", null)).text();
const events = body
  .split("\n\n")
  .map((frame) => frame.split("\n").find((line) => line.startsWith("data: ")))
  .filter(Boolean)
  .map((line) => JSON.parse(line.slice(6)));
const text = events.filter((event) => event.type === "delta").reduce((sum, event) => sum + event.text, "");

console.log(`attempts=${attempts.join(",")}`);
console.log(`answered=${/Recovered without thinking/.test(text)}`);
console.log(`no-error-frame=${!events.some((event) => event.type === "error")}`);
