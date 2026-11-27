import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { prettyModel } from "../src/lib/text.js";

test("the footer says which model reasoned and answered", () => {
  assert.equal(prettyModel("deepseek-v4.1-flash"), "DeepSeek V4.1 Flash");
  assert.equal(prettyModel("deepseek-flash"), "DeepSeek Flash");
  assert.equal(prettyModel("some-other-model"), "some-other-model");
  assert.equal(prettyModel(""), "");

  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /deps\.prettyModel\(answer\.model \|\| turn\.modelForTurn/);
  assert.match(stepped, /via \$\{providerLabel\}\$\{modelName/);
});
