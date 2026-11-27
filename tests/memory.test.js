import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memoryToolDefinitions, wantsMemory } from "../src/mcp.js";

const source = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const client = readFileSync(new URL("../src/pwa.html", import.meta.url), "utf8");

test("requests to remember are recognised as a tools turn", () => {
  for (const message of [
    "remember that I prefer short answers",
    "Please memorise my son's birthday is 4 May",
    "From now on, use Singapore dates",
    "Keep in mind that I am vegetarian",
    "Don't forget my office is in Tampines",
  ]) {
    assert.equal(wantsMemory(message), true, message);
  }
  assert.equal(wantsMemory("What is the capital of France?"), false);
  assert.equal(wantsMemory("I cannot remember my password"), false);
});

test("the memory tools are offered without any external key", () => {
  const tools = memoryToolDefinitions();
  // save_memory writes; recall_memory reads the detail behind the short
  // profile, so the 6,000-character page is not sent with every question.
  assert.equal(tools.length, 2);
  assert.equal(tools[0].function.name, "save_memory");
  assert.deepEqual(tools[0].function.parameters.required, ["title", "content"]);
  // Its description must steer the model away from secrets.
  assert.match(tools[0].function.description, /password|token|card/i);
  assert.equal(tools[1].function.name, "recall_memory");
  assert.deepEqual(tools[1].function.parameters.required, ["query"]);
});

test("a placeholder or a note about the turn is refused", () => {
  // Measured: a model that could not do the job saved "Placeholder" three
  // times, and every later reply would have carried it.
  assert.match(source, /placeholder\|todo\|tbd/);
  assert.match(source, /not a lasting preference or fact/);
  assert.match(memoryToolDefinitions()[0].function.description, /never save a note about the current turn/);
});

test("the long profile detail is a lookup, not a per-turn tax", () => {
  // The short profile is pinned and travels with every turn; the 6,000
  // character page behind it must only be sent when the question matches it.
  assert.match(source, /MAX_MEMORY_CONTENT = 12000/);
  assert.match(source, /tag\.trim\(\)\.toLowerCase\(\) === "detail"/);
  assert.match(source, /detailTag && hits < 3/);
  assert.match(source, /tags NOT LIKE '%detail%'/);
  assert.match(source, /recall_memory/);
});

test("a tool-saved memory belongs to the caller and stays unpinned", () => {
  assert.match(source, /async function saveMemoryTool\(env, owner = "", args = \{\}\)/);
  assert.match(source, /saveMemory: \(args\) => saveMemoryTool\(env, owner, args\)/);
  // Unpinned: a pinned tool note sorts ahead of the profile memory and
  // crowded it out, which is why the app "forgot" who the user was.
  assert.match(source, /VALUES \(\?, \?, \?, \?, NULL, 0, \?, \?, \?\)/);
  // The tool exists only when a request carries the memory writer.
  assert.match(source, /saveMemory: \(toolArgs\) => saveMemoryTool\(env, owner, toolArgs\)/);
  assert.match(client, /save_memory: \{ label: "Saved to memory"/);
});

test("a personal-details tag is not the long-profile detail tag", () => {
  // Measured: the NRIC/passport memory was saved, but "what is my NRIC" got no
  // context because "personal details".includes("detail") was true.
  assert.match(source, /\.some\(\(tag\) => tag\.trim\(\)\.toLowerCase\(\) === "detail"\)/);
  assert.doesNotMatch(source, /includes\("detail"\) && hits < 3/);
});

test("date of birth is recalled through the DOB label", () => {
  assert.match(source, /if \(\/ \(birth\|dob\|born\) \/\.test\(joined\)\) words\.push\("dob"\)/);
});
