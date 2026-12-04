import assert from "node:assert/strict";
import test from "node:test";
import { fallbackFor } from "../src/provider.js";

test("separately billed fallback is disabled unless explicitly enabled", () => {
  const env = { DEEPSEEK_API_KEY: "test-key" };
  assert.equal(fallbackFor(env, "opencode-go"), null);
  assert.equal(fallbackFor({ ...env, ALLOW_PAID_PROVIDER_FALLBACK: "false" }, "opencode-go"), null);
  assert.equal(fallbackFor({ ...env, ALLOW_PAID_PROVIDER_FALLBACK: "true" }, "opencode-go")?.key, "test-key");
});
