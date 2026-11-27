import assert from "node:assert/strict";
import test from "node:test";
import { pdfJpegImages } from "../src/lib/pdfImages.js";
import { ocrBudget, ocrPdf } from "../src/lib/ocr.js";

// Scanned PDFs store each page as a JPEG. Pulling those out is what makes OCR
// possible without a browser or a paid service.

const jpeg = (size = 5000) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(size, 0x41),
    Buffer.from([0xff, 0xd9]),
  ]);

const pdfWith = (images) => {
  const parts = [Buffer.from("%PDF-1.4\n")];
  for (const [index, image] of images.entries()) {
    parts.push(
      Buffer.from(
        `${index + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width 1200 /Height 1600 /Filter /DCTDecode >>\nstream\n`,
      ),
      image,
      Buffer.from("\nendstream\nendobj\n"),
    );
  }
  parts.push(Buffer.from("%%EOF\n"));
  return Buffer.concat(parts);
};

test("the page pictures come out of a scanned PDF", () => {
  const page = jpeg();
  const images = pdfJpegImages(pdfWith([page, jpeg(6000)]));
  assert.equal(images.length, 2);
  // Real JPEG bounds, not the PDF's own line breaks.
  assert.equal(images[0][0], 0xff);
  assert.equal(images[0][1], 0xd8);
  assert.equal(images[0].at(-2), 0xff);
  assert.equal(images[0].at(-1), 0xd9);
});

test("a PDF with no JPEG pages yields nothing, so nothing is invented", () => {
  assert.deepEqual(pdfJpegImages(Buffer.from("%PDF-1.4\n1 0 obj << /Subtype /XML >>\nstream\nx\nendstream")), []);
  // Tiny images are logos and icons, not pages.
  assert.deepEqual(pdfJpegImages(pdfWith([jpeg(500)])), []);
});

test("only the capped number of pages is read", () => {
  const images = pdfJpegImages(pdfWith([jpeg(), jpeg(), jpeg(), jpeg(), jpeg()]), 2);
  assert.equal(images.length, 2);
});

test("no AI binding means no OCR, not a guess", async () => {
  const result = await ocrPdf({}, jpeg());
  assert.deepEqual(result, { text: "", pages: 0, reason: "no-model" });
});

test("the daily page budget is read from one key", async () => {
  const calls = [];
  const env = {
    DB: {
      prepare(sql) {
        calls.push(sql);
        return {
          bind() {
            return this;
          },
          first: async () => ({ value: "7" }),
        };
      },
    },
  };
  const budget = await ocrBudget(env);
  assert.equal(budget.used, 7);
  assert.equal(budget.limit, 20);
  assert.equal(budget.left, 13);
  assert.match(calls[0], /SELECT value FROM settings WHERE key = \?/);
});
