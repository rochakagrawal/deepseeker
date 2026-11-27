import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { docxText, officeExtract, officeText, pptxText, xlsxText } from "../src/lib/office.js";
import { executeTool } from "../src/mcp.js";

/**
 * Office uploads are read as ZIP + XML. Real Word/PowerPoint/Excel files
 * DEFLATE their parts (the in-house builder stores them), so the test fixture
 * deflates too — otherwise the case that actually happens in production would
 * never be exercised.
 */

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** A minimal but real ZIP: local headers, central directory, EOCD. */
const makeZip = (files) => {
  const encoder = new TextEncoder();
  const chunks = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of files) {
    const raw = encoder.encode(content);
    const packed = new Uint8Array(deflateRawSync(raw));
    const nameBytes = encoder.encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 8, true); // deflate
    view.setUint32(14, crc32(raw), true);
    view.setUint32(18, packed.length, true);
    view.setUint32(22, raw.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, packed);
    directory.push({ name: nameBytes, crc: crc32(raw), packed: packed.length, size: raw.length, offset });
    offset += local.length + packed.length;
  }
  const central = [];
  for (const entry of directory) {
    const header = new Uint8Array(46 + entry.name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(10, 8, true);
    view.setUint32(16, entry.crc, true);
    view.setUint32(20, entry.packed, true);
    view.setUint32(24, entry.size, true);
    view.setUint16(28, entry.name.length, true);
    view.setUint32(42, entry.offset, true);
    header.set(entry.name, 46);
    central.push(header);
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, directory.length, true);
  view.setUint16(10, directory.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...chunks, ...central, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
};

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const docx = (body) =>
  makeZip([
    ["[Content_Types].xml", '<?xml version="1.0"?><Types/>'],
    ["word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`],
  ]);

test("a Word survey becomes readable text, including tables", async () => {
  // Word's own XML is compact; this fixture is too, so indentation cannot be
  // mistaken for document text.
  const body =
    "<w:p><w:r><w:t>Part 1 — Employment history</w:t></w:r></w:p>" +
    "<w:p><w:r><w:t>Role:</w:t></w:r><w:r><w:tab/><w:t>Executive Director</w:t></w:r></w:p>" +
    "<w:tbl>" +
    "<w:tr><w:tc><w:p><w:r><w:t>Question</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Rating 1–5</w:t></w:r></w:p></w:tc></w:tr>" +
    "<w:tr><w:tc><w:p><w:r><w:t>Murex experience</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>5</w:t></w:r></w:p></w:tc></w:tr>" +
    "</w:tbl>" +
    "<w:p><w:r><w:t>AT&amp;T &amp; co — 5 &lt; 6</w:t></w:r></w:p>" +
    "<w:p><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:delText>deleted text</w:delText></w:r></w:p>";
  const bytes = docx(body);
  const text = await officeText(bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "survey.docx");
  assert.match(text, /Part 1 — Employment history/);
  assert.match(text, /Role:\tExecutive Director/);
  assert.match(text, /Question\tRating 1–5/);
  assert.match(text, /Murex experience\t5/);
  // Entities are decoded, and field codes / deleted runs never reach the model.
  assert.match(text, /AT&T & co — 5 < 6/);
  assert.doesNotMatch(text, /PAGE/);
  assert.doesNotMatch(text, /deleted text/);
});

test("a PowerPoint deck keeps slide order and paragraph breaks", async () => {
  const slide = (lines) =>
    `<?xml version="1.0"?><p:sld><p:cSld><p:spTree>${lines
      .map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`)
      .join("")}</p:spTree></p:cSld></p:sld>`;
  const bytes = makeZip([
    ["[Content_Types].xml", "<Types/>"],
    ["ppt/slides/slide10.xml", slide(["Last slide"])],
    ["ppt/slides/slide2.xml", slide(["Second slide", "line two"])],
  ]);
  const text = await officeText(bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation", "deck.pptx");
  // Numeric order, not string order ("slide10" must not come second).
  assert.equal(text, "Second slide\nline two\n\nLast slide");
});

test("a spreadsheet keeps rows and columns from shared strings", async () => {
  const shared = `<sst><si><t>Name</t></si><si><t>Score</t></si><si><t>Murex</t></si></sst>`;
  const sheet = `<worksheet><sheetData>
    <row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
    <row><c t="s"><v>2</v></c><c><v>5</v></c></row>
  </sheetData></worksheet>`;
  const bytes = makeZip([
    ["[Content_Types].xml", "<Types/>"],
    ["xl/sharedStrings.xml", shared],
    ["xl/worksheets/sheet1.xml", sheet],
  ]);
  const text = await officeText(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "grid.xlsx");
  assert.equal(text, "Name\tScore\nMurex\t5");
});

test("unreadable formats say nothing rather than inventing text", async () => {
  assert.equal(await officeText(new Uint8Array([1, 2, 3]), "application/pdf", "scan.pdf"), "");
  assert.equal(await officeText(new Uint8Array([1, 2, 3]), "application/msword", "old.doc"), "");
  // A ZIP with no document part is not silently turned into garbage.
  assert.equal(await officeText(makeZip([["[Content_Types].xml", "<Types/>"]]), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "empty.docx"), "");
});

test("an unreadable Office file says exactly why", async () => {
  const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  // OLE2 header: a password-protected / rights-managed Office file, which is
  // what Word writes instead of a ZIP when the document is encrypted.
  const encrypted = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  assert.equal((await officeExtract(encrypted, docxMime, "survey.docx")).reason, "encrypted");
  // A .docx extension on something that is not a ZIP at all.
  assert.equal((await officeExtract(new TextEncoder().encode("not a zip"), docxMime, "survey.docx")).reason, "not-a-zip");
  // A real ZIP with no word/document.xml part.
  const emptyPackage = makeZip([["[Content_Types].xml", "<Types/>"]]);
  assert.equal((await officeExtract(emptyPackage, docxMime, "survey.docx")).reason, "no-document-part");
  // Legacy .doc is never guessed at.
  assert.equal((await officeExtract(new Uint8Array([1]), "application/msword", "old.doc")).reason, "legacy-doc");
});

test("a document cannot be created from an attachment nobody could read", async () => {
  // The turn that produced a "filled survey" had no readable file at all: the
  // model invented the questions and the answers. The tool layer refuses now.
  const refused = await executeTool(
    {},
    "create_document",
    { format: "docx", title: "Filled survey", sections: [] },
    { unreadableAttachment: true }
  );
  assert.match(refused, /Refused: an attached file in this conversation could not be read/);
  assert.match(refused, /Do not invent its contents/);
});

test("the XML helpers survive stray markup", () => {
  assert.equal(docxText("<w:p><w:r><w:t>plain</w:t></w:r></w:p>"), "plain");
  assert.equal(pptxText(["<a:p><a:r><a:t>a</a:t></a:r></a:p>"]), "a");
  assert.equal(xlsxText("<sheetData></sheetData>", ""), "");
});
