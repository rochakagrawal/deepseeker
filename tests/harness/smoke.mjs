import { createEnv, openAiStream, readFrames, renderedText } from "./env.mjs";

const { env, fetch, calls } = createEnv({
  scripts: [
    {
      match: "https://opencode.ai/",
      reply: () => openAiStream({ text: "The sea is a patient neighbour." }),
    },
  ],
});
globalThis.fetch = fetch;

const { streamChat } = await import("../../src/index.js");
const request = new Request("https://deepseeker.internal/v1/chat/stream", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    message: "Write one sentence about the sea.",
    id: "conv-smoke",
    requestId: "turn-smoke",
    reasoningEffort: "none",
    reasoningMode: "auto",
  }),
});

const response = await streamChat(request, env, "", null);
const events = await readFrames(response);
console.log("event types:", [...new Set(events.map((e) => e.type))].join(","));
console.log("text:", JSON.stringify(renderedText(events)));
console.log("fetch calls:", calls.map((call) => call.url).join(" | "));
console.log("conversation rows:", env.DB.rows("SELECT id, title, model FROM conversations").length);
const row = env.DB.row("SELECT messages, prompt_tokens, response_tokens FROM conversations WHERE id = ?", "conv-smoke");
console.log("stored messages:", row ? JSON.parse(row.messages).map((m) => m.role).join(",") : "none");
console.log("turn_log:", JSON.stringify(env.DB.row("SELECT status, rounds, tool_calls, duration_ms FROM turn_log")));
console.log("db counter:", JSON.stringify(env.DB.counter));
