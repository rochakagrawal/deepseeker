import assert from "node:assert/strict";
import test from "node:test";
import { splitAnswerChrome } from "../webapp/src/services/chat/answerChrome.ts";

// The on-screen footers are interface chrome. Copying an answer selected
// "_Data: Flight tracking_" on a questionnaire that had nothing to do with
// flights, which is both wrong and useless in a pasted answer.

test("the data line is chrome, not answer text", () => {
  const text = "Full-time.\n\n_Data: Flight tracking_\n\n_Answered in 6 s · via OpenCode Go_";
  const chrome = splitAnswerChrome(text);
  assert.equal(chrome.body, "Full-time.");
  assert.match(chrome.data, /_Data: Flight tracking_/);
  assert.match(chrome.footer, /_Answered in/);
  // The copy path uses body; the screen rebuilds body + data + footer.
  assert.doesNotMatch(chrome.body, /Data:|Answered in/);
});

test("an answer with no footers is unchanged", () => {
  const chrome = splitAnswerChrome("Just the answer.");
  assert.equal(chrome.body, "Just the answer.");
  assert.equal(chrome.data, "");
  assert.equal(chrome.footer, "");
});

test("the tools line is visible on screen and absent from a copy", async () => {
  const { plainAnswerText } = await import("../webapp/src/services/chat/answerChrome.ts");
  const text =
    "Artichokes are thistles.\n\n_Tools: Web search · Memory saved_\n\n_Data: OneMap_\n\n_Answered in 4 s · via OpenCode Go_";
  const chrome = splitAnswerChrome(text);
  assert.equal(chrome.body, "Artichokes are thistles.");
  assert.match(chrome.tools, /_Tools: Web search · Memory saved_/);
  assert.match(chrome.data, /_Data: OneMap_/);
  // Copy and read-aloud keep only the answer.
  assert.equal(plainAnswerText(text), "Artichokes are thistles.");
});

test("engine marker lines never reach the visible answer", async () => {
  const { stripEngineLeaks } = await import("../webapp/src/services/chat/answerChrome.ts");
  const text = "Route below.\nTRANSITBLOCK:{\"from\":\"A\"}\nFLIGHTBLOCK:{\"flight\":\"AI2381\"}\nThen prose.";
  assert.equal(stripEngineLeaks(text), "Route below.\n\nThen prose.");
});
