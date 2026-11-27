/**
 * One row per turn.
 *
 * Two jobs, both about not losing work:
 *
 *  - A log of what happened: provider, model, rounds, tool calls, whether the
 *    paid fallback was used, how long it took, and the error if it failed. One
 *    row, so a failure can be diagnosed with a single query instead of by
 *    inference.
 *  - An idempotency key. The client sends a request id; if the same id arrives
 *    again (a retry after a dropped connection), the stored answer is replayed
 *    instead of running the whole turn a second time.
 */

/** A row older than this with status "running" belongs to a dead request. */
const STALE_RUNNING_MS = 3 * 60 * 1000;

function cleanId(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, 64) : "";
}

/**
 * Claim a turn.
 *
 * Returns `{ duplicate: false }` when the id is new, or `{ duplicate: true,
 * status, conversationId }` when it has been seen before.
 */
export async function beginTurn(env, requestId, conversationId) {
  const id = cleanId(requestId);
  if (!id) return { duplicate: false, id: "" };

  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO turn_log (id, conversation_id, status, started_at)
     VALUES (?, ?, 'running', ?)
     ON CONFLICT(id) DO NOTHING`,
  )
    .bind(id, conversationId || "", now)
    .run();

  if ((result.meta?.changes ?? 0) > 0) return { duplicate: false, id };

  const row = await env.DB.prepare(
    "SELECT status, conversation_id, started_at FROM turn_log WHERE id = ?",
  )
    .bind(id)
    .first();

  if (!row) return { duplicate: false, id };

  const stale = Number(row.started_at || 0) < now - STALE_RUNNING_MS;
  if (row.status === "running" && stale) {
    // The first attempt died without finishing; let this one take over.
    await env.DB.prepare("UPDATE turn_log SET status = 'running', started_at = ? WHERE id = ?")
      .bind(now, id)
      .run();
    return { duplicate: false, id };
  }

  if (row.status === "error") {
    // A failed turn may be retried with the same id.
    await env.DB.prepare("UPDATE turn_log SET status = 'running', started_at = ?, error = '' WHERE id = ?")
      .bind(now, id)
      .run();
    return { duplicate: false, id };
  }

  return {
    duplicate: true,
    id,
    status: row.status || "running",
    conversationId: row.conversation_id || "",
  };
}

/** Close the row with the outcome. Never throws: logging must not fail a turn. */
export async function finishTurn(env, requestId, patch = {}) {
  const id = cleanId(requestId);
  if (!id) return;
  try {
    await env.DB.prepare(
      `UPDATE turn_log
          SET status = ?, ended_at = ?, provider = ?, model = ?, rounds = ?,
              tool_calls = ?, fallback = ?, error = ?, first_token_ms = ?, duration_ms = ?
        WHERE id = ?`,
    )
      .bind(
        patch.status || "done",
        Date.now(),
        String(patch.provider || "").slice(0, 40),
        String(patch.model || "").slice(0, 80),
        Number(patch.rounds || 0),
        Number(patch.toolCalls || 0),
        patch.fallback ? 1 : 0,
        String(patch.error || "").slice(0, 500),
        Number(patch.firstTokenMs || 0),
        Number(patch.durationMs || 0),
        id,
      )
      .run();
  } catch (error) {
    console.log("turn log write failed", error instanceof Error ? error.message : String(error));
  }
}

/** Keep the log small: one row per turn is cheap, but not forever. */
export async function pruneTurnLog(env, olderThanMs) {
  await env.DB.prepare("DELETE FROM turn_log WHERE started_at < ?").bind(olderThanMs).run();
}

/** The last few turns, for a quick look at what has been failing. */
export async function recentTurns(env, limit = 20) {
  const { results } = await env.DB.prepare(
    `SELECT id, conversation_id, status, provider, model, rounds, tool_calls, fallback,
            error, first_token_ms, duration_ms, started_at, ended_at
       FROM turn_log ORDER BY started_at DESC LIMIT ?`,
  )
    .bind(Math.min(Math.max(Number(limit) || 20, 1), 100))
    .all();
  return results;
}
