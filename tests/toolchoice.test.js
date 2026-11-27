import test from "node:test";
import assert from "node:assert/strict";
import { safeToolChoice } from "../src/lib/toolchoice.js";

const webSearch = { type: "function", function: { name: "web_search" } };
const offered = (...names) => names.map((name) => ({ type: "function", function: { name } }));

test("a forced tool that is offered stays forced", () => {
  const choice = safeToolChoice(webSearch, offered("web_search", "read_url"));
  assert.deepEqual(choice, webSearch);
});

test("a forced tool that is not offered falls back to auto", () => {
  // The exact failure seen in the app: globe on, router narrowed the round to
  // a market lookup, and the gateway rejected the whole request.
  assert.equal(safeToolChoice(webSearch, offered("market", "wolfram")), "auto");
  assert.equal(safeToolChoice(webSearch, []), "auto");
});

test("plain choices pass through untouched", () => {
  assert.equal(safeToolChoice("auto", offered("web_search")), "auto");
  assert.equal(safeToolChoice("required", offered("web_search")), "required");
  assert.equal(safeToolChoice(undefined, offered("web_search")), "auto");
});

test("a bare tool list without function wrappers is understood", () => {
  assert.deepEqual(safeToolChoice(webSearch, [{ name: "web_search" }]), webSearch);
});

test("a malformed choice cannot be forwarded", () => {
  assert.equal(safeToolChoice({ type: "function" }, offered("web_search")), "auto");
  assert.equal(safeToolChoice({ type: "function", function: {} }, offered("web_search")), "auto");
});
