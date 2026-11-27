import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");

// "Have the woman wear the same apron" produced three new faces. The request
// named the input image with a field the model ignores, so every edit was a
// fresh text-to-image generation.

test("the reference image uses the field the model actually reads", () => {
  assert.match(source, /form\.append\("input_image_0", new Blob\(\[source\]/);
  assert.doesNotMatch(source, /form\.append\("input_image",/);
  // The edit must be told to keep the rest, or the model redraws the scene.
  assert.match(source, /keep everything else/);
  assert.match(source, /same people, faces, poses, clothing and background/);
});

test("the edited picture keeps the photo's shape", () => {
  assert.match(source, /form\.append\("width", String\(round16\(size\.width\)\)\)/);
  assert.match(source, /form\.append\("height", String\(round16\(size\.height\)\)\)/);
  assert.match(source, /function imageSize\(bytes\)/);
});
