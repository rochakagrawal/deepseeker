import { createD1 } from "./d1.mjs";

/**
 * A Worker-shaped environment and a scripted `fetch`, so a whole turn can run
 * in Node: the same engine, the same SQL, the same SSE frames.
 *
 * `scripts` maps a URL prefix to a function returning either a Response or a
 * plain object that the caller turns into one. Anything unmatched throws, so a
 * turn that reaches for a network it was not given fails loudly instead of
 * quietly returning an empty string.
 */
export function createEnv({ values = {}, scripts = [] } = {}) {
  const DB = createD1();
  const env = {
    DB,
    PLAN: "free",
    OPENCODE_API_KEY: "test-opencode-key",
    DEEPSEEK_API_KEY: "test-deepseek-key",
    ...values,
  };

  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, method: init.method || "GET", body: init.body });
    for (const script of scripts) {
      if (url.startsWith(script.match)) {
        return script.reply({ url, init, body: init.body ? JSON.parse(init.body) : null, calls });
      }
    }
    throw new Error(`unscripted fetch: ${init.method || "GET"} ${url}`);
  };

  return { env, fetch, calls, DB };
}

/** An OpenAI-compatible streaming reply, the shape `provider.js` parses. */
export function openAiStream({ text, model = "deepseek-v4.1-flash", reasoning = "", toolCalls = [], usage = null }) {
  const encoder = new TextEncoder();
  const chunks = [];
  const push = (delta) =>
    chunks.push(`data: ${JSON.stringify({ choices: [{ delta, index: 0, finish_reason: null }] })}\n\n`);
  if (reasoning) push({ reasoning_content: reasoning });
  // Split the prose into a few deltas so the stream looks like a stream.
  for (let i = 0; i < text.length; i += 40) push({ content: text.slice(i, i + 40) });
  if (toolCalls.length > 0) push({ tool_calls: toolCalls, content: null });
  const finish = toolCalls.length > 0 ? "tool_calls" : "stop";
  chunks.push(
    `data: ${JSON.stringify({ choices: [{ delta: {}, index: 0, finish_reason: finish }], usage })}\n\n`,
  );
  chunks.push("data: [DONE]\n\n");
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

/** Collect the engine's SSE frames into events. */
export async function readFrames(response) {
  const events = [];
  const text = await response.text();
  for (const frame of text.split("\n\n")) {
    const line = frame.split("\n").find((part) => part.startsWith("data: "));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(6)));
    } catch {
      // ignore
    }
  }
  return events;
}

/** What the client would see: the answer exactly as streamed, resets applied. */
export function renderedText(events) {
  let text = "";
  for (const event of events) {
    if (event.type === "delta") text += event.text;
    if (event.type === "reset") text = "";
  }
  return text;
}
