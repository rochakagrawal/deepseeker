import test from "node:test";
import assert from "node:assert/strict";

import {
  deriveTitle,
  documentRequest,
  evidenceNote,
  imageRequest,
  looksLikePromise,
  stripToolText,
  tidyTitle,
} from "../src/lib/text.js";

const DSML_BLOCK = `<|DSML| calls>
<|DSML| invoke name="run_python">
<|DSML| parameter name="code" string="true">
print(1)
</|DSML| parameter>
</|DSML| invoke>
</|DSML| calls>`;

test("stripToolText removes a written-out tool call", () => {
  assert.equal(stripToolText("<tool><run_python>print(1)</run_python></tool>"), "");
  assert.equal(stripToolText(DSML_BLOCK), "");
  assert.equal(stripToolText(`Here is the answer.\n\n${DSML_BLOCK}`), "Here is the answer.");
});

test("stripToolText handles the fullwidth pipe and truncated blocks", () => {
  const fullwidth = DSML_BLOCK.replace(/\|/g, "\uff5c");
  assert.equal(stripToolText(fullwidth), "");
  assert.equal(stripToolText('Working on it.\n<|DSML| invoke name="run_python">\nprint(1)'), "Working on it.");
  assert.equal(stripToolText("Working on it.\n<tool>\n<gmail_search>"), "Working on it.");
  // Some models write the call in a <tool_call> block instead.
  const toolCall = '<tool_call>\n{"name": "image_search", "arguments": {"query": "x"}}\n</tool_call>';
  assert.equal(stripToolText(toolCall), "");
  assert.equal(stripToolText(`Here is the answer.\n\n${toolCall}`), "Here is the answer.");
});

test("stripToolText keeps real prose and code fences", () => {
  const answer = "Two invoices are unpaid.\n\n```python\nprint(1)\n```";
  assert.equal(stripToolText(answer), answer);
});

test("evidenceNote names the failed tool", () => {
  assert.equal(evidenceNote([]), "");
  const note = evidenceNote(["gmail_read"]);
  assert.match(note, /A Gmail read failed/);
  assert.match(note, /only the results that came back/);
  assert.equal(evidenceNote(["gmail_read", "gmail_read"]).match(/A Gmail read/g).length, 1);
});

test("looksLikePromise catches announcements, not answers", () => {
  assert.equal(
    looksLikePromise(
      "Let me read the remaining three Third Bridge payment emails plus the remittance advices, parsing from the saved details directly.",
    ),
    true,
  );
  assert.equal(
    looksLikePromise("IDR is now much clearer. Let me check the Hyperwallet emails and the latest payment."),
    true,
  );
  assert.equal(looksLikePromise("Here are the results: IDR paid 12,000,000 on 3 March. Two invoices remain."), false);
  assert.equal(looksLikePromise("I will assume 3 full days in Kyoto in late March."), false);
  assert.equal(looksLikePromise("Let me know if you want the slide version too."), false);
});

test("tidyTitle trims quotes, punctuation and length", () => {
  assert.equal(tidyTitle('"Postgres Vs SQLite Trade-Offs."'), "Postgres Vs SQLite Trade-Offs");
  assert.equal(tidyTitle("  one   two   three  "), "one two three");
  assert.equal(tidyTitle("a b c d e f g h").split(" ").length, 5);
  assert.equal(tidyTitle(""), "");
});

test("deriveTitle falls back and truncates", () => {
  assert.equal(deriveTitle("first line\nsecond line"), "first line");
  assert.equal(deriveTitle("   "), "Untitled conversation");
  const long = "x".repeat(120);
  assert.equal(deriveTitle(long).length, 80);
  assert.match(deriveTitle(long), /\.\.\.$/);
});

test("documentRequest sees an ask for a file, not a mention of one", () => {
  // The exact phrasing that silently produced chat text instead of a PDF.
  assert.equal(documentRequest("pls create a new pdf at the end"), true);
  assert.equal(
    documentRequest(
      "this pdf report is written in a language hard for me to follow, can you use simpler language to rewrite the pdf please .. and expalnation of compelx terms",
    ),
    true,
  );
  assert.equal(documentRequest("make the deck shorter"), true);
  assert.equal(documentRequest("turn this into a one-pager"), true);
  assert.equal(documentRequest("export it as a docx"), true);
  assert.equal(documentRequest("give me the spreadsheet as csv"), true);

  // Talking about a format is not asking for one.
  assert.equal(documentRequest("what is a pdf?"), false);
  assert.equal(documentRequest("explain how xlsx files store dates"), false);
  assert.equal(documentRequest(""), false);
  // A long paste mentions the report throughout without asking for anything;
  // only the tail of a message is treated as the instruction.
  const paste = `The vendor report says ${"the report covers latency and depth. ".repeat(200)}`;
  assert.equal(documentRequest(paste), false);
});

test("a document ask is never an image request", () => {
  // The regression: "create a new pdf" has a drawing verb and no code word, so
  // it used to be treated as a picture. That pre-generated an image and pinned
  // tool_choice to generate_image, which is why no PDF was ever produced.
  assert.equal(imageRequest("pls create a new pdf at the end"), false);
  assert.equal(imageRequest("make the deck shorter"), false);
  assert.equal(imageRequest("turn this into a one-pager"), false);
  assert.equal(imageRequest("rewrite the report in simpler language"), false);

  // Ordinary work verbs must not spend image credits.
  assert.equal(imageRequest("update my memory and create a profile"), false);
  assert.equal(imageRequest("create a profile for UBS"), false);
  assert.equal(imageRequest("make a note in my memory"), false);
  assert.equal(imageRequest("design a plan for the migration"), false);
  assert.equal(imageRequest("generate a summary of the call"), false);

  // Pictures are still pictures.
  assert.equal(imageRequest("create an image of a cat"), true);
  assert.equal(imageRequest("generate a logo"), true);
  assert.equal(imageRequest("draw a cat"), true);
  assert.equal(imageRequest("sketch a portrait"), true);
  // A diagram is a mermaid block now, not a generated picture.
  assert.equal(imageRequest("draw a network diagram"), false);
  // An explicit image word wins over a passing mention of a document.
  assert.equal(imageRequest("create an image of a pdf icon"), true);
  // The code exclusion still applies.
  assert.equal(imageRequest("create a python script"), false);
});
