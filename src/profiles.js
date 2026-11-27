/**
 * Profiles: a PIN names a person without naming them.
 *
 * The gate shows a keypad and nothing else. A PIN maps to exactly one profile,
 * so the number itself selects the person; no list of names is ever sent to the
 * device. Each profile owns its conversations, memories and media rows, and the
 * server checks that ownership on every request. Hiding rows in the page would
 * not be a boundary, so it is not relied on.
 *
 * A profile session is an HMAC-signed token derived from the Worker's
 * SYNC_TOKEN. No new secret is required, and the token cannot be forged without
 * the token that already protects the API. The owner's own device uses the raw
 * SYNC_TOKEN and is treated as the admin (owner id "").
 */

const PIN_RE = /^\d{4,8}$/;
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const FAILURE_WINDOW = 15 * 60 * 1000;
const MAX_FAILURES = 8;
const LOCK_TIME = 5 * 60 * 1000;
const GUARD_KEY = "pin_guard";
/** 主密钥身份的 PIN 摘要存在 settings 表里（管理员从设置里设定，代码里没有明文） */
const MASTER_PIN_KEY = "master_pin_hash";
/** 主密钥身份在会话里的哨兵 id：identity() 见到它就按 Admin 处理 */
const MASTER_SESSION_ID = "master";

const encoder = new TextEncoder();

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(text) {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

/** One cold start pays for the DDL; the rest of the isolate reuses the result. */
let schemaPromise = null;
export function ensureProfileSchema(env) {
  if (!env?.DB) return Promise.resolve();
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS profiles (
           id TEXT PRIMARY KEY,
           label TEXT NOT NULL DEFAULT '',
           pin_hash TEXT NOT NULL UNIQUE,
           created_at INTEGER NOT NULL,
           last_seen_at INTEGER NOT NULL DEFAULT 0
         )`,
      ).run();
      // SQLite has no ADD COLUMN IF NOT EXISTS; the only acceptable failure is
      // the column already being there.
      for (const sql of [
        "ALTER TABLE conversations ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE memories ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE media ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE turn_log ADD COLUMN first_token_ms INTEGER NOT NULL DEFAULT 0",
      ]) {
        try {
          await env.DB.prepare(sql).run();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/duplicate column|already exists/i.test(message)) throw error;
        }
      }
      await env.DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id, updated_at)",
      ).run();
      await env.DB.prepare(
        "CREATE INDEX IF NOT EXISTS idx_memories_owner ON memories(owner_id, updated_at)",
      ).run();
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

const keyCache = new Map();
function sessionKey(env) {
  const token = env?.SYNC_TOKEN;
  if (!token) return Promise.reject(new Error("SYNC_TOKEN is not configured."));
  if (!keyCache.has(token)) {
    keyCache.set(
      token,
      crypto.subtle.importKey(
        "raw",
        encoder.encode(`deepseeker-profile-v1:${token}`),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      ),
    );
  }
  return keyCache.get(token);
}

/** Deterministic so a PIN can find its profile without a list of names. */
export async function pinDigest(env, pin) {
  const key = await sessionKey(env);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`pin:${pin}`));
  return b64url(new Uint8Array(signature));
}

export async function issueSession(env, profileId, ttl = SESSION_TTL) {
  const key = await sessionKey(env);
  const expiresAt = Date.now() + ttl;
  const payload = `session:${profileId}:${expiresAt}`;
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return { token: `${profileId}.${expiresAt}.${b64url(new Uint8Array(signature))}`, expiresAt };
}

/** Returns the profile id, or null for a forged, truncated or expired token. */
export async function readSession(env, token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [profileId, expiresText, signature] = parts;
  if (!/^(master|prof-[A-Za-z0-9-]{1,64})$/.test(profileId)) return null;
  const expiresAt = Number(expiresText);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  let signatureBytes;
  try {
    signatureBytes = unb64url(signature);
  } catch {
    return null;
  }
  const key = await sessionKey(env);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    encoder.encode(`session:${profileId}:${expiresAt}`),
  ).catch(() => false);
  return valid ? profileId : null;
}

/**
 * The one place that decides who is calling.
 * Admin (the raw SYNC_TOKEN, used by the Mac panel) owns the legacy rows, whose
 * owner_id is the empty string.
 */
export async function identity(request, env) {
  const header = request.headers.get("authorization") || "";
  // The chat-demo client authenticates with `x-api-key` (Anthropic style);
  // treat it exactly like `Authorization: Bearer`.
  const token =
    header.startsWith("Bearer ") ? header.slice(7).trim() : (request.headers.get("x-api-key") || "").trim();
  if (!token) return null;
  if (env.SYNC_TOKEN && token === env.SYNC_TOKEN) return { ownerId: "", admin: true };
  const profileId = await readSession(env, token);
  if (!profileId) return null;
  // 用主密钥 PIN 解锁的设备：与 SYNC_TOKEN 同等的 Admin 身份。
  if (profileId === "master") return { ownerId: "", admin: true };
  return { ownerId: profileId, admin: false };
}

async function readGuard(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(GUARD_KEY).first();
  try {
    const parsed = JSON.parse(row?.value || "{}");
    return {
      failures: Number(parsed.failures) || 0,
      windowStart: Number(parsed.windowStart) || 0,
      until: Number(parsed.until) || 0,
    };
  } catch {
    return { failures: 0, windowStart: 0, until: 0 };
  }
}

async function writeGuard(env, guard) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(GUARD_KEY, JSON.stringify(guard))
    .run();
}

async function recordFailure(env) {
  const guard = await readGuard(env);
  const now = Date.now();
  const fresh = now - guard.windowStart > FAILURE_WINDOW;
  const failures = (fresh ? 0 : guard.failures) + 1;
  const locked = failures >= MAX_FAILURES;
  await writeGuard(env, {
    failures: locked ? 0 : failures,
    windowStart: fresh || locked ? now : guard.windowStart,
    until: locked ? now + LOCK_TIME : 0,
  });
}

export async function unlockProfile(request, env) {
  await ensureProfileSchema(env);
  if (!env.SYNC_TOKEN) return json({ error: "Profiles are not configured on this Worker." }, 503);
  const body = await request.json().catch(() => null);
  const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
  if (!PIN_RE.test(pin)) return json({ error: "Enter a 4 to 8 digit PIN." }, 400);

  const guard = await readGuard(env);
  const now = Date.now();
  if (guard.until > now) {
    return json({ error: "Too many attempts. Try again in a minute.", retryAfter: guard.until - now }, 429);
  }

  const digest = await pinDigest(env, pin);
  // 主密钥 PIN（管理员设定的 4–8 位数字）→ Admin 身份的会话。
  const master = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(MASTER_PIN_KEY)
    .first();
  if (master?.value && master.value === digest) {
    await writeGuard(env, { failures: 0, windowStart: 0, until: 0 });
    const session = await issueSession(env, MASTER_SESSION_ID);
    return json({ ...session, master: true });
  }
  const row = await env.DB.prepare("SELECT id FROM profiles WHERE pin_hash = ?").bind(digest).first();
  if (!row) {
    await recordFailure(env);
    // Blunt rather than eliminate enumeration; the lockout above is the real cap.
    await new Promise((resolve) => setTimeout(resolve, 350));
    return json({ error: "PIN not recognised." }, 403);
  }

  await writeGuard(env, { failures: 0, windowStart: 0, until: 0 });
  const session = await issueSession(env, row.id);
  await env.DB.prepare("UPDATE profiles SET last_seen_at = ? WHERE id = ?").bind(now, row.id).run();
  return json(session);
}

function profileId() {
  return `prof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function pinTaken(env, digest, exceptId = "") {
  const row = await env.DB.prepare("SELECT id FROM profiles WHERE pin_hash = ?").bind(digest).first();
  return Boolean(row && row.id !== exceptId);
}

/** Admin-only endpoints. Returns null for anything else, so the router continues. */
export async function handleProfiles(request, url, env, who) {
  if (!url.pathname.startsWith("/v1/profiles")) return null;
  if (!who?.admin) return json({ error: "Only the owner can manage profiles." }, 403);
  await ensureProfileSchema(env);

  if (url.pathname === "/v1/profiles/master-pin" && request.method === "GET") {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(MASTER_PIN_KEY).first();
    return json({ set: Boolean(row?.value) });
  }

  if (url.pathname === "/v1/profiles/master-pin" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
    if (!PIN_RE.test(pin)) return json({ error: "A PIN is 4 to 8 digits." }, 400);
    const digest = await pinDigest(env, pin);
    const taken = await pinTaken(env, digest);
    if (taken) return json({ error: "That PIN is already in use by a profile." }, 409);
    await env.DB.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
      .bind(MASTER_PIN_KEY, digest)
      .run();
    return json({ set: true });
  }

  if (url.pathname === "/v1/profiles/master-pin" && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(MASTER_PIN_KEY).run();
    return json({ set: false });
  }

  if (url.pathname === "/v1/profiles" && request.method === "GET") {
    const { results } = await env.DB.prepare(
      "SELECT id, label, created_at, last_seen_at FROM profiles ORDER BY created_at ASC",
    ).all();
    return json({
      profiles: results.map((row) => ({
        id: row.id,
        label: row.label || "",
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
      })),
    });
  }

  if (url.pathname === "/v1/profiles" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
    if (!PIN_RE.test(pin)) return json({ error: "A PIN is 4 to 8 digits." }, 400);
    const digest = await pinDigest(env, pin);
    if (await pinTaken(env, digest)) return json({ error: "That PIN is already in use." }, 409);
    const now = Date.now();
    const id = profileId();
    await env.DB.prepare(
      "INSERT INTO profiles (id, label, pin_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, 0)",
    )
      .bind(id, String(body?.label || "").trim().slice(0, 40), digest, now)
      .run();
    return json({ id, createdAt: now });
  }

  const reset = url.pathname.match(/^\/v1\/profiles\/([^/]+)\/pin$/);
  if (reset && request.method === "POST") {
    const id = decodeURIComponent(reset[1]);
    const body = await request.json().catch(() => null);
    const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
    if (!PIN_RE.test(pin)) return json({ error: "A PIN is 4 to 8 digits." }, 400);
    const digest = await pinDigest(env, pin);
    if (await pinTaken(env, digest, id)) return json({ error: "That PIN is already in use." }, 409);
    const existing = await env.DB.prepare("SELECT id FROM profiles WHERE id = ?").bind(id).first();
    if (!existing) return json({ error: "No such profile." }, 404);
    await env.DB.prepare("UPDATE profiles SET pin_hash = ? WHERE id = ?").bind(digest, id).run();
    await writeGuard(env, { failures: 0, windowStart: 0, until: 0 });
    return json({ id, updated: true });
  }

  const one = url.pathname.match(/^\/v1\/profiles\/([^/]+)$/);
  if (one && request.method === "DELETE") {
    const id = decodeURIComponent(one[1]);
    const existing = await env.DB.prepare("SELECT id FROM profiles WHERE id = ?").bind(id).first();
    if (!existing) return json({ error: "No such profile." }, 404);
    // Files first: once the rows are gone nothing points at the R2 objects, so
    // deleting the rows first would leak the bytes.
    const media = await env.DB.prepare("SELECT key FROM media WHERE owner_id = ?").bind(id).all();
    const keys = media.results.map((row) => row.key);
    for (let index = 0; index < keys.length; index += 900) {
      await env.MEDIA.delete(keys.slice(index, index + 900));
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM memories WHERE owner_id = ?").bind(id),
      env.DB.prepare("DELETE FROM conversations WHERE owner_id = ?").bind(id),
      env.DB.prepare("DELETE FROM media WHERE owner_id = ?").bind(id),
      env.DB.prepare("DELETE FROM profiles WHERE id = ?").bind(id),
      env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(`pinned_conversations:${id}`),
    ]);
    return json({ deleted: id });
  }

  return json({ error: "Not found" }, 404);
}
