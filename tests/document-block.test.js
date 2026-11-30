import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("a document written as JSON becomes a file, not a code block", () => {
  const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.match(index, /async function materialiseDocumentBlocks/);
  assert.match(index, /```\(\?:document\|pdf\)/);
  assert.match(index, /htmlToSections\(parsed\.content\)/);
  assert.match(index, /\[Download \$\{filename\}\.\$\{document\.extension\}\]/);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /deps\.materialiseDocumentBlocks\(io\.env, answer\.text\)/);
  // The writer is told to call the tool instead of writing the payload.
  const blocks = readFileSync(new URL("../src/lib/blocks.js", import.meta.url), "utf8");
  assert.match(blocks, /Never write a ```document block/);
});

test("engine document builds require the code group and preserve the unreadable-attachment guard", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /function documentBuildAllowed\(turn\)[\s\S]{0,260}turn\?\.groups\?\.code === true/);
  assert.match(stepped, /turn\?\.unreadableAttachment !== true/);
  assert.match(stepped, /unreadableAttachment: turn\.unreadableAttachment/);
  assert.match(stepped, /wantsDocument && documentBuildAllowed\(turn\) && typeof deps\.ensureDocumentLink/);
  assert.match(stepped, /turn\.unreadableAttachment !== true && typeof deps\.materialiseDocumentBlocks/);
});

test("the renderer never prints document JSON as code", () => {
  const renderer = readFileSync(
    new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url),
    "utf8",
  );
  assert.match(renderer, /node\.lang === 'document' \|\| node\.lang === 'pdf'/);
  assert.match(renderer, /This document block was not generated/);
});
