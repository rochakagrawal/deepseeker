/**
 * Small HTTP and configuration helpers shared by the router and the handlers.
 */

import { GO_DEFAULT_MODEL, DEEPSEEK_DEFAULT_MODEL } from "./provider.js";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-provider-key",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
};

export const ICON_HEADERS = { "cache-control": "public, max-age=86400", ...CORS };

export function pngResponse(bytes) {
  return new Response(bytes, { headers: { "content-type": "image/png", ...ICON_HEADERS } });
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}

export function authorized(request, env) {
  const header = request.headers.get("authorization") || "";
  return Boolean(env.SYNC_TOKEN) && header === `Bearer ${env.SYNC_TOKEN}`;
}

export function providerKey(request) {
  return (request.headers.get("x-provider-key") || "").trim();
}

export function defaultProvider(env) {
  return env.DEFAULT_PROVIDER === "deepseek" ? "deepseek" : "opencode-go";
}

const REASONING_EFFORTS = new Set(["default", "none", "low", "medium", "high", "max"]);

export function cleanEffort(value) {
  return typeof value === "string" && REASONING_EFFORTS.has(value) ? value : "";
}

export function defaultModel(env, provider) {
  if (typeof env.DEFAULT_MODEL === "string" && env.DEFAULT_MODEL.trim()) return env.DEFAULT_MODEL.trim();
  return provider === "deepseek" ? DEEPSEEK_DEFAULT_MODEL : GO_DEFAULT_MODEL;
}
