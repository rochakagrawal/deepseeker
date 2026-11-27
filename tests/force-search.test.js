import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));

test("a per-chat search override turns web tools on and forces the first call", () => {
  assert.match(source, /const forceSearch = body\.forceSearch === true/);
  // Force search is the one case that opens tools even in Fast mode.
  assert.match(source, /const useTools = tools\.length > 0 && \(!fastRequested \|\| forceSearch\)/);
  assert.match(source, /forceSearch && groups\?\.web/);
  assert.match(source, /name: "web_search"/);
  // Only the first round is forced; the model then answers from the result.
  // The forced name is checked against the round's toolkit first: forcing a
  // tool the round does not offer made the provider reject the request.
  assert.match(source, /state\.round === 0 \? deps\.safeToolChoice\(turn\.toolChoice, offered\) : "auto"/);
});

test("an attached text keeps a short preview through a sync", () => {
  assert.match(source, /typeof file\?\.preview === "string" && file\.preview\.trim\(\)/);
  assert.match(source, /preview: file\.preview\.slice\(0, 160\)/);
});
