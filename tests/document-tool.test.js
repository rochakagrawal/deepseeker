import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Why this file exists.
 *
 * "pls create a new pdf at the end" produced no PDF and a Cloudflare 1102 kill.
 * The cause was routing, not the model: imageRequest() treated the sentence as a
 * picture ("create" plus no code word), so prepareTurn pre-generated an image
 * before the question was even saved, forced tool_choice to generate_image, and
 * decoded the returned base64 with Uint8Array.from (measured: 73 MB of heap for
 * a 2 MB image). These assertions keep the routing honest.
 */
const server = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");

test("tools are offered to the model and an image is never assumed", () => {
  // The model decides whether a tool is needed; there is no keyword gate that
  // can miss a name it has never seen ("FX8").
  assert.match(server, /const useTools = tools\.length > 0 && \(!fastRequested \|\| forceSearch\)/);
  assert.doesNotMatch(server, /likelyNeedsTools/);
  // Images are the model's call too: nothing is generated before it is asked,
  // and no regex decides whether the tool is offered.
  assert.doesNotMatch(server, /wantsImage/);
  assert.doesNotMatch(server, /imageRequest/);
  assert.doesNotMatch(server, /if \(wantsImage && groups\?\.image\)/);
  assert.match(server, /const generatedImageUrl = ""/);
  // Only the globe pins a tool_choice; everything else is auto.
  assert.match(server, /useTools && forceSearch && groups\?\.web/);
});

test("PDF is a supported output, and the model is told so (20 Nov)", () => {
  // It once answered "I can't produce PDFs" while create_document's enum
  // included pdf all along. The instruction line that should have reminded it
  // was dead code (its `documentFormats` condition was never passed).
  assert.match(server, /All three are supported — never tell the user you cannot make a PDF/);
  const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
  assert.match(mcp, /never claim you cannot produce a PDF/);
  assert.match(mcp, /enum: \["pptx", "docx", "pdf"\]/);
  // A survey with tick boxes needs docx; a PDF cannot carry editable fields.
  assert.match(mcp, /if the user must tick boxes, use docx/);
});

test("the tool group switches stay the user's decision", () => {
  // An earlier attempt force-enabled the code group for a document ask, which
  // overrode a switch the user controls. It is gone on purpose.
  assert.doesNotMatch(server, /documentAsked/);
  // Fast mode still means one call with no tools: the plan forces "none".
  assert.match(server, /reasoningPlan\(reasoningMode, \{/);
  // Auto is the default and thinks only after evidence: no fixed "low" anymore.
  assert.match(server, /const effortForTurn = effortForRound\(plan, \{ toolRan: false \}\)/);
  assert.match(server, /!fastRequested && toolsAvailable\(env\) \? selectedGroups\(body\.tools\) : null/);
});

test("the image decode cannot take the isolate down", () => {
  // The 73 MB expression must not come back.
  assert.doesNotMatch(mcp, /Uint8Array\.from\(atob\(/);
  assert.match(mcp, /function decodeImageBase64\(value\)/);
  assert.match(mcp, /const bytes = new Uint8Array\(binary\.length\);/);
  // Bounded before and after the decode.
  assert.match(mcp, /const MAX_IMAGE_BYTES = 8 \* 1024 \* 1024;/);
  assert.match(mcp, /if \(text\.length > MAX_IMAGE_BYTES \* 2\) throw new Error/);
  assert.match(mcp, /if \(binary\.length > MAX_IMAGE_BYTES\) throw new Error/);
});
