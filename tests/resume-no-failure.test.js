import assert from "node:assert/strict";
import test from "node:test";
import { translateStream } from "../src/anthropic.js";

/**
 * A resume that arrives after the turn ended gets no frames. That is a
 * finished answer, not a failure: saying otherwise put "The answer failed.
 * Please try again." under an answer that was already on screen.
 */
const readAll = async (stream) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
};

test("an empty resume closes cleanly instead of reporting a failure", async () => {
  const source = new ReadableStream({
    start(controller) {
      controller.close();
    },
  }).pipeThrough(new TextEncoderStream());
  const text = await readAll(translateStream(source, "req-1", 12));
  assert.match(text, /message_stop/);
  assert.doesNotMatch(text, /The answer failed/);
});

test("an empty first connection still reports a failure", async () => {
  const source = new ReadableStream({
    start(controller) {
      controller.close();
    },
  }).pipeThrough(new TextEncoderStream());
  const text = await readAll(translateStream(source, "req-2", 0));
  assert.match(text, /The answer failed/);
});
