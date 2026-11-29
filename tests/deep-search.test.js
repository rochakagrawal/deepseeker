import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { directMessagesPayload } from "../src/provider.js";

// Direct + Deep Think used one search pass with the old tool, even though
// DeepSeek's own research mode (deep thinking search) was available.
test("Deep Think in Direct mode uses the research tools", () => {
  const payload = directMessagesPayload({
    messages: [{ role: "user", content: "hi" }],
    reasoningEffort: "high",
    deepSearch: true,
  });
  assert.deepEqual(payload.tools, [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]);
  assert.deepEqual(payload.thinking, { type: "enabled" });
});

test("plain Direct keeps the cheap single-pass search", () => {
  const payload = directMessagesPayload({
    messages: [{ role: "user", content: "hi" }],
    reasoningEffort: "none",
    deepSearch: false,
  });
  assert.deepEqual(payload.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }]);
  assert.deepEqual(payload.thinking, { type: "disabled" });
});

test("the engine asks for deep search only on Deep Think", () => {
  const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(engine, /turn\.nativeSearch === true && \(turn\.reasoningMode === "high" \|\| turn\.reasoningMode === "max"\)/);
});
