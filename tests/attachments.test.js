import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));

test("a message carries up to twenty images, not four", () => {
  // Five photos used to arrive as four: resolveImages stopped at four and the
  // fifth was silently dropped, so the model answered about the wrong set.
  assert.match(source, /const MAX_IMAGES_PER_MESSAGE = 20;/);
  assert.doesNotMatch(source, /for \(const image of images\.slice\(0, 4\)\)/);
});

test("every attached image is kept and shown, even past the inline limit", () => {
  // The bubble must list what the user attached; only the provider payload is
  // capped. Truncating `urls` too is what made photos vanish from the message.
  assert.match(source, /urls\.push\(stored\.url\);\s*\n\s*keys\.push\(stored\.key\);\s*\n\s*if \(parts\.length < MAX_IMAGES_PER_MESSAGE\)/);
});

test("stepped state keeps media references and hydrates bytes only for a model call", () => {
  assert.match(source, /questionContentRefs/);
  assert.match(source, /hydrateImageMessages\(io\.env, options\.messages, imageCache\)/);
  assert.match(source, /url\.startsWith\("\/media\/"\)/);
  assert.doesNotMatch(source, /questionContent: turn\.questionContent,/);
});

test("the attachment byte budget leaves room for twenty photos", () => {
  const budget = source.match(/const MAX_ATTACHMENT_BYTES = (\d+) \* 1024 \* 1024;/);
  assert.ok(budget, "budget constant is missing");
  assert.ok(Number(budget[1]) >= 24, `budget is ${budget[1]} MB, expected 24 or more`);
});
