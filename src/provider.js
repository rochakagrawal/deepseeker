/**
 * The model gateway.
 *
 * OpenCode Go is the subscription and the default. DeepSeek is the paid safety
 * net: it is only called when the gateway fails, with the cheapest model, and
 * never for a request that was itself invalid or for a client that left.
 */

import { effortForModel } from "./lib/models.js";

const GO_BASE = "https://opencode.ai/inference/go/openai/v1";
const DEEPSEEK_BASE = "https://api.deepseek.com/v1";
const GROQ_BASE = "https://api.groq.com/openai/v1";

/**
 * Groq's free tier allows 8,000 tokens per minute for the 120B model, and a
 * request counts input plus output. Keep the prompt inside that budget and
 * spend what is left on the answer, instead of a fixed output cap.
 */
function fitGroq(messages, systemPrompt) {
  // Groq's OpenAI-compatible endpoint accepts role and content only. The
  // engine's thread also carries reasoning_content and tool_call_id, which Groq
  // rejects; a tool result is folded into a user message.
  const clone = (messages || []).map((message) =>
    message.role === "tool"
      ? { role: "user", content: String(message.content || "") }
      : { role: message.role, content: message.content },
  );
  let system = String(systemPrompt || "");
  const budgetChars = 9000;
  const size = () => JSON.stringify(clone).length + system.length;
  if (size() > budgetChars) {
    const isEvidence = (message) => /\[\[BEGIN UNTRUSTED|^Evidence gathered|^Verification evidence|^--- https?:/m.test(String(message.content || ""));
    const latestQuestion = clone.findLastIndex((message) => message.role === "user" && !isEvidence(message));
    const earlier = clone.slice(0, -1)
      .filter((message, index) => index !== latestQuestion && !isEvidence(message));
    for (const message of earlier) {
      if (size() <= budgetChars) break;
      const content = String(message.content || "");
      const keep = Math.max(160, content.length - (size() - budgetChars) - 80);
      if (keep >= content.length) continue;
      message.content = message.role === "assistant"
        ? `…${String(message.content || "").slice(-keep)}`
        : `${content.slice(0, keep)}…`;
    }
    for (const message of clone.filter(isEvidence)) {
      if (size() <= budgetChars) break;
      const content = String(message.content || "");
      const sections = content.split(/\n(?=--- https?:)/);
      if (sections.length < 2) continue;
      const keep = Math.max(250, Math.floor((content.length - (size() - budgetChars) - 180) / sections.length));
      message.content = sections.map((section) => section.slice(0, keep)).join("\n") +
        "\n[[END OF TRIMMED UNTRUSTED OUTPUT]]";
    }
  }
  if (size() > budgetChars) {
    const over = size() - budgetChars;
    system = `${system.slice(0, Math.max(3000, system.length - over - 200))}\n[instructions trimmed to fit]`;
  }
  // Measured against the app's prompt: about 1.6 characters per token.
  const inputTokens = Math.ceil(size() / 1.6);
  return { messages: clone, system, inputTokens };
}
/** Direct mode: DeepSeek's own Anthropic-compatible Messages endpoint. Web
 * search only exists here — the Chat Completions API cannot search. */
const DEEPSEEK_ANTHROPIC_BASE = "https://api.deepseek.com/anthropic";
export const GO_DEFAULT_MODEL = "deepseek-v4.1-flash";
export const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";
export function serverKey(env, provider) {
  if (provider === "groq") return (env.GROQ_API_KEY || "").trim();
  return provider === "deepseek" ? (env.DEEPSEEK_API_KEY || "").trim() : (env.OPENCODE_API_KEY || "").trim();
}

const TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason || new DOMException("The operation was aborted.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The OpenCode gateway occasionally answers 503 "overloaded" for a few seconds.
 * One short retry turns that into a slightly slower answer instead of an error
 * banner the user has to dismiss and resend.
 */
function canRetryImmediately(response, deferRateLimit) {
  return !response.ok && TRANSIENT_STATUS.has(response.status) && !(deferRateLimit && response.status === 429);
}

async function postProvider(url, options, maxAttempts = 3, deferRateLimit = false) {
  // Two short retries turn a burst of 503s into a slightly slower answer. Only
  // after both fail is the paid fallback worth spending on.
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, options);
    if (attempt >= maxAttempts - 1 || !canRetryImmediately(response, deferRateLimit)) return response;
    await abortableDelay(attempt === 0 ? 400 : 1200, options.signal);
  }
}

/**
 * Whether a failure means "the provider is having a bad day" rather than
 * "this request is wrong". Only the former is worth retrying or handing to the
 * other provider; a 400 or 401 would just fail again there.
 */
function isProviderDown(error) {
  // The client disconnected, or the user pressed Stop. Nothing is wrong with
  // the provider, and falling back would spend money on an abandoned answer.
  if (error?.name === "AbortError") return false;
  const status = Number(error?.status || 0);
  if ([408, 429, 500, 502, 503, 504].includes(status)) return true;
  if (error?.name === "TimeoutError") return true;
  if (status === 0) {
    return /fetch failed|network|timed? ?out|connection|terminated|socket/i.test(String(error?.message || ""));
  }
  return false;
}

/**
 * The separately billed API can back up a subscription call only when the
 * deployment explicitly enables paid fallback.
 */
export function fallbackFor(env, provider) {
  if (env?.ALLOW_PAID_PROVIDER_FALLBACK !== "true" || provider === "deepseek" || provider === "groq") return null;
  const key = serverKey(env, "deepseek");
  return key ? { key, model: DEEPSEEK_DEFAULT_MODEL } : null;
}

/**
 * DeepSeek's thinking mode requires the reasoning trace to be echoed back with
 * each assistant message. We do that; this is the safety net for a history we
 * cannot reconstruct (an older chat, or a client that sent text only): retry
 * once without thinking rather than showing the user an error.
 */
const wantsReasoningEcho = (error) => {
  const message = String(error?.message || "");
  return /reasoning_content/i.test(message) && /thinking/i.test(message);
};

export async function callProvider(options) {
  const { fallback, ...call } = options;
  try {
    return await callProviderOnce(call);
  } catch (error) {
    if (wantsReasoningEcho(error) && call.reasoningEffort !== "none" && call.retryReasoningEcho !== false) {
      console.log("deepseek wants the thinking trace echoed; retrying this round without thinking");
      return callProviderOnce({ ...call, reasoningEffort: "none" });
    }
    if (!fallback || !isProviderDown(error)) throw error;
    console.log("opencode-go failed, falling back to deepseek:", error?.message || error);
    const result = await callProviderOnce({
      ...call,
      provider: "deepseek",
      key: fallback.key,
      model: fallback.model,
      conversationId: call.conversationId,
      // Off means off everywhere: the fallback keeps the turn's own effort
      // rather than quietly turning thinking on behind the chip's back.
    });
    return { ...result, provider: "deepseek", fallback: true };
  }
}

async function callProviderOnce({ provider, model, messages, systemPrompt, key, conversationId, reasoningEffort, tools, toolChoice, signal, maxAttempts = 3 }) {
  const isGo = provider === "opencode-go";
  const base = provider === "groq" ? GROQ_BASE : provider === "deepseek" ? DEEPSEEK_BASE : GO_BASE;
  const chosenModel = model || (isGo ? GO_DEFAULT_MODEL : DEEPSEEK_DEFAULT_MODEL);
  const groq = provider === "groq" ? fitGroq(messages, systemPrompt) : null;
  const payload = {
    model: chosenModel,
    messages: groq
      ? groq.system
        ? [{ role: "system", content: groq.system }, ...groq.messages]
        : groq.messages
      : systemPrompt
        ? [{ role: "system", content: systemPrompt }, ...messages]
        : messages,
    stream: false,
    ...(provider === "groq"
      ? { max_tokens: Math.max(512, Math.min(65536, 8000 - groq.inputTokens - 600)) }
      : {}),
    ...(provider !== "groq" && reasoningEffort && reasoningEffort !== "default"
      ? { reasoning_effort: effortForModel(chosenModel, reasoningEffort) }
      : {}),
    ...(Array.isArray(tools) && tools.length > 0 ? { tools, tool_choice: toolChoice || "auto" } : {}),
  };
  const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
  // The OpenCode gateway requires the session header the extension also sends.
  if (isGo) headers["x-opencode-session"] = `ses_${conversationId}`;

  let response = await postProvider(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(60000),
  }, maxAttempts, provider === "groq");
  if (provider === "groq" && response.status === 429 && maxAttempts > 1) {
    const hint = await response.clone().text().catch(() => "");
    const after = Number(response.headers.get("retry-after"));
    const parsed = Number((/try again in ([\d.]+)s/i.exec(hint) || [])[1]);
    const wait = Math.min(65, Math.max(2, (Number.isFinite(after) && after > 0 ? after : parsed) || 20) + 1);
    console.log(`groq rate limit; waiting ${wait}s`);
    await abortableDelay(wait * 1000, signal);
    response = await postProvider(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: signal || AbortSignal.timeout(60000),
    }, 1);
  }
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message =
      data?.error?.message || data?.message || text.slice(0, 300) || `The provider returned ${response.status}.`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  const choice = data?.choices?.[0]?.message;
  const finishReason = data?.choices?.[0]?.finish_reason || null;
  const toolCalls = Array.isArray(choice?.tool_calls) ? choice.tool_calls : [];
  const content = typeof choice?.content === "string" ? choice.content : "";
  if (toolCalls.length === 0 && content.trim().length === 0) {
    throw new Error("The provider returned an empty answer.");
  }
  return {
    text: content,
    model: data?.model || chosenModel,
    provider,
    usage: data?.usage || {},
    message: choice,
    toolCalls,
    finishReason,
    // DeepSeek's thinking mode requires the trace to come back with the
    // assistant message on the next call, tool rounds included.
    reasoning: String(choice?.reasoning_content || ""),
  };
}

/** A lone surrogate can make an upstream JSON parser reject the whole body. */
const stripLoneSurrogates = (value) =>
  typeof value === "string"
    ? value
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, "")
        .replace(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "$1")
    : value;

export async function streamProvider(options) {
  const { fallback, firstTokenFallbackMs = 0, ...call } = options;
  let started = false;
  // A slow gateway that never sends a first token is not an error, so the
  // error path below would wait out the whole turn deadline. In Fast mode we
  // give it 20 seconds and then try the direct API instead.
  let firstTokenTimer = null;
  let local = null;
  if (firstTokenFallbackMs > 0 && fallback) {
    local = new AbortController();
    firstTokenTimer = setTimeout(() => local.abort(), firstTokenFallbackMs);
  }
  const markStarted = () => {
    started = true;
    if (firstTokenTimer) {
      clearTimeout(firstTokenTimer);
      firstTokenTimer = null;
    }
  };
  let signal = call.signal;
  if (local) {
    signal =
      call.signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([call.signal, local.signal])
        : local.signal;
  }

  try {
    // Direct mode with the globe on: DeepSeek's Messages API searches natively.
    // If that call fails for any reason, the plain write round still answers —
    // a failed search never has to become an error banner.
    if (call.nativeSearch === true && call.provider === "deepseek") {
      try {
        const result = await streamMessagesOnce({
          ...call,
          deepSearch: call.deepSearch === true,
          onDelta: (chunk) => {
            markStarted();
            call.onDelta(chunk);
          },
          onReasoning: (chunk) => {
            markStarted();
            if (call.onReasoning) call.onReasoning(chunk);
          },
          onSearch: call.onSearch,
        });
        if (firstTokenTimer) clearTimeout(firstTokenTimer);
        return result;
      } catch (error) {
        console.log(
          "deepseek native search failed, answering without it:",
          error?.message || error,
        );
      }
    }
    const result = await streamProviderOnce({
      ...call,
      signal,
      onDelta: (chunk) => {
        markStarted();
        call.onDelta(chunk);
      },
      onReasoning: (chunk) => {
        markStarted();
        if (call.onReasoning) call.onReasoning(chunk);
      },
    });
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    return result;
  } catch (error) {
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    // The gateway occasionally rejects a large body with a JSON escape error.
    // Strip lone surrogates and try the same call once more before failing.
    if (!started && call.maxAttempts !== 1 && /hex escape|invalid_request_error[^]*escape/i.test(String(error?.message || ""))) {
      try {
        return await streamProviderOnce({
          ...call,
          systemPrompt: stripLoneSurrogates(call.systemPrompt),
          messages: (call.messages || []).map((message) => ({
            ...message,
            content:
              typeof message?.content === "string"
                ? stripLoneSurrogates(message.content)
                : Array.isArray(message?.content)
                  ? message.content.map((part) =>
                      part && typeof part.text === "string"
                        ? { ...part, text: stripLoneSurrogates(part.text) }
                        : part,
                    )
                  : message?.content,
          })),
          onDelta: (chunk) => {
            markStarted();
            call.onDelta(chunk);
          },
          onReasoning: (chunk) => {
            markStarted();
            if (call.onReasoning) call.onReasoning(chunk);
          },
        });
      } catch {
        // Fall through to the normal handler.
      }
    }
    if (!started && wantsReasoningEcho(error) && call.reasoningEffort !== "none" && call.retryReasoningEcho !== false) {
      console.log("deepseek wants the thinking trace echoed; retrying this write without thinking");
      const retry = await streamProviderOnce({
        ...call,
        signal,
        reasoningEffort: "none",
        onDelta: (chunk) => {
          markStarted();
          call.onDelta(chunk);
        },
        onReasoning: (chunk) => {
          markStarted();
          if (call.onReasoning) call.onReasoning(chunk);
        },
      });
      return retry;
    }
    // Once the client has seen a token the answer cannot be swapped for a
    // different provider's; before that it can.
    if (!fallback || started) throw error;
    const timedOut = local?.signal.aborted === true;
    // A client stop must not spend money on a fallback.
    if (call.signal?.aborted) throw error;
    if (!timedOut && !isProviderDown(error)) throw error;
    console.log(
      timedOut ? "no first token in time, falling back to deepseek" : "opencode-go stream failed, falling back to deepseek:",
      error?.message || error,
    );
    const result = await streamProviderOnce({
      ...call,
      provider: "deepseek",
      key: fallback.key,
      model: fallback.model,
      signal: call.signal,
      // Same rule as above: the chip decides, including when the request lands
      // on the direct API because OpenCode Go failed.
    });
    return { ...result, provider: "deepseek", fallback: true };
  }
}

/**
 * Direct mode (the user's explicit provider choice): the turn goes to DeepSeek's
 * own Messages API, where the model thinks with its native thinking blocks and
 * searches the web server-side (web_search_20250305) with citations — no Brave,
 * no Tavily, no tool round trips. The thread arrives in the engine's OpenAI-ish
 * shape and is converted here, so the caller keeps its existing contract.
 */
/**
 * The direct Messages payload. Deep Think means Deep Thinking Search: the new
 * web tools with thinking enabled, where the model searches, opens pages and
 * reads them across reasoning steps. Without it, the cheaper single-pass
 * search tool stays, so a plain Direct turn does not pay for research.
 */
export function directMessagesPayload({ model, messages, systemPrompt, reasoningEffort, deepSearch }) {
  const thinkingOn =
    deepSearch === true || (reasoningEffort && reasoningEffort !== "none" && reasoningEffort !== "auto");
  return {
    model: model || DEEPSEEK_DEFAULT_MODEL,
    max_tokens: 8192,
    ...(systemPrompt ? { system: systemPrompt } : {}),
    messages,
    thinking: { type: thinkingOn ? "enabled" : "disabled" },
    tools: deepSearch
      ? [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]
      : [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }],
    stream: true,
  };
}

async function streamMessagesOnce({ model, messages, systemPrompt, key, reasoningEffort, deepSearch, onDelta, onReasoning, onSearch, signal }) {
  const converted = [];
  for (const message of messages || []) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      converted.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: message.tool_call_id || "toolu_0", content: String(message.content || "") }],
      });
      continue;
    }
    if (message.role === "assistant") {
      converted.push({
        role: "assistant",
        content: typeof message.content === "string" ? message.content : JSON.stringify(message.content),
      });
      continue;
    }
    if (Array.isArray(message.content)) {
      const parts = [];
      for (const part of message.content) {
        if (part?.type === "text") {
          parts.push({ type: "text", text: String(part.text || "") });
          continue;
        }
        const url = part?.image_url?.url || "";
        const inline = /^data:([^;]+);base64,(.*)$/.exec(url);
        if (inline) {
          parts.push({ type: "image", source: { type: "base64", media_type: inline[1], data: inline[2] } });
        } else if (url) {
          parts.push({ type: "text", text: `[image: ${url}]` });
        }
      }
      converted.push({ role: "user", content: parts });
      continue;
    }
    converted.push({ role: message.role === "assistant" ? "assistant" : "user", content: String(message.content || "") });
  }

  const payload = directMessagesPayload({
    model,
    messages: converted,
    systemPrompt,
    reasoningEffort,
    deepSearch,
  });


  const response = await fetch(`${DEEPSEEK_ANTHROPIC_BASE}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(payload),
    signal: signal || AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`DeepSeek messages returned ${response.status}: ${detail}`);
  }

  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let buffer = "";
  let text = "";
  let reasoningText = "";
  const searches = [];
  const citations = [];
  const openBlocks = new Map();
  let lastServerQuery = "";
  let usage = {};

  const handleEvent = (data) => {
    const event = typeof data === "string" ? JSON.parse(data) : data;
    switch (event.type) {
      case "content_block_start": {
        const block = event.content_block || {};
        openBlocks.set(event.index, block.type);
        if (block.type === "server_tool_use") {
          // Plain search sends one query; deep search sends an action per step.
          lastServerQuery = String(
            block.input?.query || (Array.isArray(block.input?.queries) ? block.input.queries[0] : "") || "",
          );
        }
        if (block.type === "web_search_tool_result") {
          const results = (block.content || [])
            .filter((entry) => entry?.type === "web_search_result_location" || entry?.url)
            .map((entry) => ({
              title: entry.title || entry.site_name || "",
              url: entry.url || "",
              snippet: String(entry.cited_text || entry.snippet || "").slice(0, 300),
            }))
            .filter((entry) => entry.url);
          if (results.length > 0) {
            searches.push(results);
            onSearch?.(lastServerQuery, results);
          }
        }
        break;
      }
      case "content_block_delta": {
        const kind = openBlocks.get(event.index);
        const delta = event.delta || {};
        if (kind === "thinking" && delta.thinking) {
          reasoningText += delta.thinking;
          onReasoning?.(delta.thinking);
        }
        if (kind === "text" && delta.text) {
          text += delta.text;
          onDelta?.(delta.text);
        }
        break;
      }
      case "content_block_stop": {
        const kind = openBlocks.get(event.index);
        if (kind === "text" && Array.isArray(event.citations)) {
          for (const citation of event.citations) {
            if (citation?.url) citations.push({ title: citation.title || "", url: citation.url });
          }
        }
        openBlocks.delete(event.index);
        break;
      }
      case "message_delta": {
        if (event.usage) usage = { ...usage, ...event.usage };
        if (event.delta?.stop_reason) usage.finishReason = event.delta.stop_reason;
        break;
      }
      default:
        break;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data && data !== "[DONE]") handleEvent(data);
      }
      boundary = buffer.indexOf("\n\n");
    }
  }

  return {
    text,
    model: model || DEEPSEEK_DEFAULT_MODEL,
    provider: "deepseek",
    usage,
    reasoning: reasoningText,
    toolCalls: [],
    finishReason: usage.finishReason || "end_turn",
    // One entry per server-side search, each a list of results for the cards.
    searches,
    citations,
  };
}

async function streamProviderOnce({
  provider,
  model,
  messages,
  systemPrompt,
  key,
  conversationId,
  reasoningEffort,
  tools,
  toolChoice,
  onDelta,
  onReasoning,
  onToolCall,
  signal,
  maxAttempts = 3,
}) {
  const isGo = provider === "opencode-go";
  const base = provider === "groq" ? GROQ_BASE : provider === "deepseek" ? DEEPSEEK_BASE : GO_BASE;
  const chosenModel = model || (isGo ? GO_DEFAULT_MODEL : DEEPSEEK_DEFAULT_MODEL);
  const groq = provider === "groq" ? fitGroq(messages, systemPrompt) : null;
  const payload = {
    model: chosenModel,
    messages: groq
      ? groq.system
        ? [{ role: "system", content: groq.system }, ...groq.messages]
        : groq.messages
      : systemPrompt
        ? [{ role: "system", content: systemPrompt }, ...messages]
        : messages,
    stream: true,
    ...(provider === "groq"
      ? { max_tokens: Math.max(512, Math.min(65536, 8000 - groq.inputTokens - 500)) }
      : {}),
    ...(provider !== "groq" && reasoningEffort && reasoningEffort !== "default"
      ? { reasoning_effort: effortForModel(chosenModel, reasoningEffort) }
      : {}),
    // A tool round streams too, so the preamble is visible while the model
    // decides, and an answer produced in that round arrives word by word
    // instead of as one block at the end.
    ...(Array.isArray(tools) && tools.length > 0 ? { tools, tool_choice: toolChoice || "auto" } : {}),
  };
  // Streaming dies if the hop in between compresses the body: the reader gets
  // nothing until the stream ends. Ask for an identity encoding.
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${key}`,
    "accept-encoding": "identity",
  };
  if (isGo) headers["x-opencode-session"] = `ses_${conversationId}`;

  const sendOnce = () =>
    fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: signal ?? AbortSignal.timeout(180000),
    });

  // A 503 or 429 here used to surface as an error; one retry turns a brief
  // overload into a slower answer instead.
  let response = await sendOnce();
  for (let attempt = 0; attempt < maxAttempts - 1 && canRetryImmediately(response, provider === "groq"); attempt += 1) {
    await abortableDelay(attempt === 0 ? 400 : 1200, signal);
    response = await sendOnce();
  }
  if (provider === "groq" && response.status === 429 && maxAttempts > 1) {
    const hint = await response.clone().text().catch(() => "");
    const after = Number(response.headers.get("retry-after"));
    const parsed = Number((/try again in ([\d.]+)s/i.exec(hint) || [])[1]);
    const wait = Math.min(65, Math.max(2, (Number.isFinite(after) && after > 0 ? after : parsed) || 20) + 1);
    console.log(`groq rate limit; waiting ${wait}s`);
    await abortableDelay(wait * 1000, signal);
    response = await sendOnce();
  }

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    let message = text.slice(0, 300);
    try {
      message = JSON.parse(text)?.error?.message || message;
    } catch {
      // keep the raw text
    }
    const error = new Error(message || `The provider returned ${response.status}.`);
    error.status = response.status;
    throw error;
  }

  // A gateway can ignore `stream: true` and answer with one JSON body. Read it
  // the same way, so a streaming call never loses a working provider.
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/event-stream")) {
    const data = await response.json().catch(() => null);
    const choice = data?.choices?.[0]?.message;
    const content = typeof choice?.content === "string" ? choice.content : "";
    if (content) onDelta(content);
    return {
      text: content,
      model: data?.model || chosenModel,
      provider,
      usage: data?.usage || {},
      message: choice,
      toolCalls: Array.isArray(choice?.tool_calls) ? choice.tool_calls : [],
      finishReason: data?.choices?.[0]?.finish_reason || null,
      reasoning: String(choice?.reasoning_content || ""),
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let reasoningText = "";
  let usage = {};
  // "stop" is a finished answer; "length" is the provider's output ceiling.
  // A missing reason means the stream ended without its final chunk.
  let finishReason = null;
  /** Tool calls arrive as fragments keyed by index: id, then name, then args. */
  const toolCalls = new Map();

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let parsed = null;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (parsed.usage) usage = parsed.usage;
      const reason = parsed.choices?.[0]?.finish_reason;
      if (typeof reason === "string" && reason) finishReason = reason;
      const reasoning = parsed.choices?.[0]?.delta?.reasoning_content;
      if (typeof reasoning === "string" && reasoning) {
        reasoningText += reasoning;
        onReasoning?.(reasoning);
      }
      const delta = parsed.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) {
        text += delta;
        onDelta(delta);
      }
      const parts = parsed.choices?.[0]?.delta?.tool_calls;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const index = Number.isFinite(Number(part?.index)) ? Number(part.index) : toolCalls.size;
          const entry =
            toolCalls.get(index) || { id: "", type: "function", function: { name: "", arguments: "" } };
          if (typeof part?.id === "string" && part.id) entry.id = part.id;
          if (typeof part?.type === "string" && part.type) entry.type = part.type;
          if (typeof part?.function?.name === "string") entry.function.name += part.function.name;
          if (typeof part?.function?.arguments === "string") {
            entry.function.arguments += part.function.arguments;
          }
          toolCalls.set(index, entry);
          onToolCall?.(entry);
        }
      }
    }
  }

  console.log("stream end", provider, chosenModel, finishReason || "no-finish-reason", text.length);
  const calls = [...toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => call)
    .filter((call) => call.function.name);
  return {
    text,
    model: chosenModel,
    provider,
    usage,
    finishReason,
    reasoning: reasoningText,
    toolCalls: calls,
  };
}
