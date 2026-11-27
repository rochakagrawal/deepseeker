import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { identity, issueSession, pinDigest, readSession } from "../src/profiles.js";

const env = { SYNC_TOKEN: "test-owner-token" };
const source = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const pwa = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

test("a PIN is a keyed digest, so the same PIN always finds the same profile", async () => {
  const one = await pinDigest(env, "4821");
  const again = await pinDigest(env, "4821");
  const other = await pinDigest(env, "4822");
  assert.equal(one, again);
  assert.notEqual(one, other);
  // Keyed: the same PIN under a different Worker token is a different digest.
  assert.notEqual(one, await pinDigest({ SYNC_TOKEN: "another" }, "4821"));
});

test("session tokens round-trip, and tampering or expiry fails closed", async () => {
  const { token, expiresAt } = await issueSession(env, "prof-test-1");
  assert.ok(expiresAt > Date.now());
  assert.equal(await readSession(env, token), "prof-test-1");

  assert.equal(await readSession(env, `${token}x`), null);
  assert.equal(await readSession(env, token.replace("prof-test-1", "prof-test-2")), null);
  assert.equal(await readSession({ SYNC_TOKEN: "another" }, token), null);

  const expired = await issueSession(env, "prof-test-1", -Date.now() - 1000);
  assert.equal(await readSession(env, expired.token), null);
});

test("the owner token is admin; a PIN session is not", async () => {
  const request = (token) => new Request("https://example.test/v1/sync", { headers: { authorization: `Bearer ${token}` } });
  assert.deepEqual(await identity(request("test-owner-token"), env), { ownerId: "", admin: true });
  const session = await issueSession(env, "prof-test-1");
  assert.deepEqual(await identity(request(session.token), env), { ownerId: "prof-test-1", admin: false });
  assert.equal(await identity(request("nonsense"), env), null);
  assert.equal(await identity(request(""), env), null);
});

test("every owned table is filtered by owner on the server", () => {
  assert.match(source, /FROM conversations\s+WHERE owner_id = \? AND updated_at > \?/);
  assert.match(source, /WHERE id = \? AND owner_id = \?/);
  assert.match(source, /FROM memories WHERE owner_id = \? AND pinned = 1/);
  assert.match(source, /DELETE FROM memories WHERE id = \? AND owner_id = \?/);
  // A profile cannot overwrite a conversation it does not own.
  assert.match(source, /That conversation belongs to another profile\./);
  assert.match(
    readFileSync(new URL("../src/profiles.js", import.meta.url), "utf8"),
    /owner_id TEXT NOT NULL DEFAULT ''/,
  );
});

test("a profile cannot reach the owner's mail, calendar or turn log", () => {
  assert.match(source, /const admin = owner === ""/);
  assert.match(source, /gmail: false, calendar: false/);
  assert.match(source, /Only the owner can run tools directly\./);
  assert.match(source, /Only the owner can read the turn log\./);
});

test("the unlock screen asks for a PIN and never renders a name", () => {
  const gate = pwa.slice(pwa.indexOf('id="gate"'), pwa.indexOf('id="gate"') + 1800);
  assert.match(gate, /Enter PIN/);
  assert.match(gate, /data-key="1"/);
  assert.doesNotMatch(gate, /<select/);
  assert.doesNotMatch(gate, /profile-label/);
  assert.match(pwa, /fetch\("\/v1\/profile\/unlock"/);
  assert.match(pwa, /function authToken\(\)/);
  assert.match(pwa, /localStorage\.removeItem\(KEYS\.session\)/);
});
