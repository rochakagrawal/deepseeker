/**
 * Web Push, implemented directly on WebCrypto.
 *
 * A push message is not a plain POST: the payload is encrypted to the phone's
 * own key (RFC 8291) and the request is signed with our VAPID key (RFC 8292).
 * Browsers reject anything else, so this file does the real work rather than
 * pretending a fetch() is a notification.
 */

const enc = new TextEncoder();

function b64urlToBytes(value) {
  const padded = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToB64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/** The VAPID JWT: proves the push came from this server. */
async function vapidHeaders(env, endpoint) {
  const publicKey = b64urlToBytes(env.VAPID_PUBLIC_KEY);
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: bytesToB64url(publicKey.slice(1, 33)),
    y: bytesToB64url(publicKey.slice(33, 65)),
    d: String(env.VAPID_PRIVATE_KEY || "").trim(),
  };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const header = bytesToB64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bytesToB64url(
    enc.encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: String(env.VAPID_SUBJECT || "mailto:admin@example.com"),
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput)),
  );
  return {
    authorization: `vapid t=${signingInput}.${bytesToB64url(signature)}, k=${env.VAPID_PUBLIC_KEY}`,
    publicKey,
  };
}

/** Encrypts the payload to the phone's key pair (aes128gcm, single record). */
async function encryptPayload(subscription, payload) {
  const uaPublic = b64urlToBytes(subscription.keys.p256dh);
  const authSecret = b64urlToBytes(subscription.keys.auth);

  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, ephemeral.privateKey, 256),
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, ephemeralPublic);
  const prk = await hkdf(authSecret, shared, keyInfo, 32);
  const cek = await hkdf(salt, prk, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, prk, enc.encode("Content-Encoding: nonce\0"), 12);

  const plaintext = concat(enc.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const cekKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, cekKey, plaintext),
  );

  const header = new Uint8Array(21 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(ephemeralPublic, 21);
  return concat(header, ciphertext);
}

export async function sendPush(env, subscription, payload) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) {
    return { ok: false, error: "No VAPID keys on the Worker." };
  }
  const { authorization } = await vapidHeaders(env, subscription.endpoint);
  const body = await encryptPayload(subscription, payload);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      TTL: "86400",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      authorization,
    },
    body,
  });
  if (response.ok) return { ok: true };
  // 404/410 mean the subscription is dead; the caller removes it.
  return { ok: false, status: response.status, gone: response.status === 404 || response.status === 410 };
}

export async function ensurePushSchema(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS push_subscriptions (
       endpoint TEXT PRIMARY KEY,
       p256dh TEXT NOT NULL,
       auth TEXT NOT NULL,
       owner_id TEXT NOT NULL DEFAULT '',
       created_at INTEGER NOT NULL DEFAULT 0,
       platform TEXT NOT NULL DEFAULT ''
     )`,
  ).run();
  // Existing installs predate the column; add it in place.
  try {
    const info = await env.DB.prepare("PRAGMA table_info(push_subscriptions)").all();
    const has = (info.results || []).some((column) => column.name === "platform");
    if (!has) {
      await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN platform TEXT NOT NULL DEFAULT ''").run();
    }
  } catch {
    // A fresh table already has it.
  }
}

export async function saveSubscription(env, subscription, owner = "", platform = "") {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error("A push subscription needs an endpoint, p256dh and auth.");
  }
  await ensurePushSchema(env);
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, owner_id, created_at, platform)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
       owner_id = excluded.owner_id, platform = excluded.platform`,
  )
    .bind(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, owner, Date.now(), platform)
    .run();
  return { ok: true };
}

export async function removeSubscription(env, endpoint) {
  await ensurePushSchema(env);
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
  return { ok: true };
}

/** Sends to every registered device; drops the ones the push service retired. */
/**
 * Only the device the question came from. A turn started on the Mac must not
 * buzz the phone that is sitting in a pocket in another room.
 */
export async function pushToAll(env, payload, platform = "") {
  // Web subscribers (the /app PWA) open the new app on notification click;
  // the legacy shell's rows keep their own deep link.
  const message = platform === "web" ? { ...payload, url: "/app/" } : payload;
  let rows = [];
  try {
    await ensurePushSchema(env);
    const result = platform
      ? await env.DB.prepare(
          "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE platform = ? LIMIT 20",
        )
          .bind(platform)
          .all()
      : await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions LIMIT 20").all();
    rows = result.results || [];
  } catch {
    return { sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const outcome = await sendPush(env, {
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
      }, message);
      if (outcome.ok) sent += 1;
      else {
        failed += 1;
        if (outcome.gone) await removeSubscription(env, row.endpoint);
      }
    } catch {
      failed += 1;
    }
  }
  return { sent, failed };
}
