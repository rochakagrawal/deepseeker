import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// The DeepSeek research path (deep thinking search) costs money on the direct
// key. It must be impossible to reach while the provider is OpenCode Go,
// whatever the Deep Think or Search switches say.

const engine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
const provider = readFileSync(new URL("../src/provider.js", import.meta.url), "utf8");

test("native search exists only on the direct provider", () => {
  assert.match(
    engine,
    /nativeSearch: turn\.provider === "deepseek" && turn\.forceSearch === true && turn\.fastRequested !== true/,
  );
});

test("deep search needs both native search and Deep Think", () => {
  assert.match(
    engine,
    /deepSearch:\s*\n?\s*turn\.nativeSearch === true && \(turn\.reasoningMode === "high" \|\| turn\.reasoningMode === "max"\)/,
  );
});

test("the provider refuses the deep tools unless it is the direct native call", () => {
  assert.match(provider, /call\.nativeSearch === true && call\.provider === "deepseek"/);
  // A Go turn that falls back to DeepSeek does not carry nativeSearch, so it
  // cannot enter the research branch either.
  assert.match(engine, /fallbackFor\(io\.env, writerProvider\)/);
});
