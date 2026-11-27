/**
 * Usage budget.
 *
 * Three facts, all measured, never inferred:
 *
 *  - how many tokens a turn actually used, from the provider's own usage
 *    report (prompt and completion separately);
 *  - how many were used today or this week, summed from those rows;
 *  - whether that is over the limit the user set in Settings.
 *
 * The unit is tokens, not dollars: the app talks to several providers and a
 * subscription, and a price per million tokens would be a guess presented as a
 * bill. Tokens are what the provider reports, so they are what this can state.
 */

/** Days start at midnight in Singapore, where the owner is. */
const DAY_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const USAGE_PERIODS = ["day", "week"];
export const USAGE_ACTIONS = ["warn", "block"];

/** No limit until the user sets one. */
export const DEFAULT_USAGE_LIMIT = { period: "day", tokens: 0, action: "warn" };

const key = (owner) => `usageLimit:${owner || ""}`;

/** The window a period covers, in epoch milliseconds. */
export function periodRange(period, now = Date.now()) {
  const local = now + DAY_OFFSET_MS;
  const dayStart = Math.floor(local / DAY_MS) * DAY_MS;
  if (period === "week") {
    // getUTCDay on the shifted clock is the local weekday: 0 is Sunday.
    const weekday = new Date(dayStart).getUTCDay();
    const sinceMonday = (weekday + 6) % 7;
    const start = dayStart - sinceMonday * DAY_MS;
    return { start: start - DAY_OFFSET_MS, end: start + 7 * DAY_MS - DAY_OFFSET_MS };
  }
  return { start: dayStart - DAY_OFFSET_MS, end: dayStart + DAY_MS - DAY_OFFSET_MS };
}

export async function ensureUsageSchema(env) {
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS usage_log (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL DEFAULT '',
         provider TEXT NOT NULL DEFAULT '',
         model TEXT NOT NULL DEFAULT '',
         prompt_tokens INTEGER NOT NULL DEFAULT 0,
         response_tokens INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL DEFAULT 0
       )`,
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_usage_owner_time ON usage_log(owner_id, created_at)",
    ),
  ]);
}

/** One row per turn, keyed by the request id that already identifies the turn. */
export async function recordUsage(env, usage = {}) {
  const id = String(usage.id || "").trim().slice(0, 64);
  if (!id) return;
  const prompt = Math.max(0, Math.round(Number(usage.prompt) || 0));
  const response = Math.max(0, Math.round(Number(usage.response) || 0));
  if (prompt === 0 && response === 0) return;
  try {
    await env.DB.prepare(
      `INSERT INTO usage_log (id, owner_id, provider, model, prompt_tokens, response_tokens, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         prompt_tokens = excluded.prompt_tokens,
         response_tokens = excluded.response_tokens,
         provider = excluded.provider,
         model = excluded.model`,
    )
      .bind(
        id,
        String(usage.owner || ""),
        String(usage.provider || "").slice(0, 40),
        String(usage.model || "").slice(0, 80),
        prompt,
        response,
        Number(usage.at) || Date.now(),
      )
      .run();
  } catch (error) {
    // A budget that fails a turn because its own bookkeeping failed is worse
    // than a budget that is a turn behind.
    console.log("usage write failed", error instanceof Error ? error.message : String(error));
  }
}

export async function getUsageLimit(env, owner) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key(owner)).first();
  if (!row) return { ...DEFAULT_USAGE_LIMIT };
  try {
    const saved = JSON.parse(row.value || "{}");
    return {
      period: USAGE_PERIODS.includes(saved.period) ? saved.period : DEFAULT_USAGE_LIMIT.period,
      // A limit of zero means "off", which is the honest default.
      tokens: Math.max(0, Math.min(1_000_000_000, Math.round(Number(saved.tokens) || 0))),
      action: USAGE_ACTIONS.includes(saved.action) ? saved.action : DEFAULT_USAGE_LIMIT.action,
    };
  } catch {
    return { ...DEFAULT_USAGE_LIMIT };
  }
}

export async function saveUsageLimit(env, owner, input = {}) {
  const current = await getUsageLimit(env, owner);
  const next = {
    period: USAGE_PERIODS.includes(input.period) ? input.period : current.period,
    tokens: Math.max(0, Math.min(1_000_000_000, Math.round(Number(input.tokens ?? current.tokens) || 0))),
    action: USAGE_ACTIONS.includes(input.action) ? input.action : current.action,
  };
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(key(owner), JSON.stringify(next))
    .run();
  return next;
}

/** Tokens used by this owner inside the current period. */
export async function usageSummary(env, owner, now = Date.now()) {
  const limit = await getUsageLimit(env, owner);
  const range = periodRange(limit.period, now);
  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT COALESCE(SUM(prompt_tokens), 0) AS prompt,
              COALESCE(SUM(response_tokens), 0) AS response,
              COUNT(*) AS turns
         FROM usage_log
        WHERE owner_id = ? AND created_at >= ? AND created_at < ?`,
    )
      .bind(owner || "", range.start, range.end)
      .first();
  } catch (error) {
    // No ledger yet (first run, or a schema that is still being created): the
    // spend is unknown, so the turn is allowed. Blocking on a failure to read
    // the ledger would stop every request after a storage hiccup.
    console.log("usage read failed", error instanceof Error ? error.message : String(error));
    row = null;
  }
  const prompt = Number(row?.prompt) || 0;
  const response = Number(row?.response) || 0;
  const used = prompt + response;
  return {
    period: limit.period,
    limit: limit.tokens,
    action: limit.action,
    used,
    prompt,
    response,
    turns: Number(row?.turns) || 0,
    // True only when the user chose to block: a warning never stops a turn.
    blocked: limit.tokens > 0 && limit.action === "block" && used >= limit.tokens,
    periodStart: range.start,
    resetsAt: range.end,
  };
}

/** The sentence a user sees when the block is in force. */
export function usageBlockedMessage(summary) {
  const when = new Date(summary.resetsAt).toISOString().slice(0, 16).replace("T", " ");
  const period = summary.period === "week" ? "weekly" : "daily";
  return `The ${period} usage limit is reached (${summary.used.toLocaleString("en-SG")} of ${summary.limit.toLocaleString("en-SG")} tokens). It resets at ${when} UTC. Change it in Settings, Usage limit.`;
}
