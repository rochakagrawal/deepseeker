import test from "node:test";
import assert from "node:assert/strict";

import { buildDocument, documentOutline } from "../src/documents.js";

const outline = {
  title: "Post-Quantum Cryptography",
  subtitle: "A short brief",
  sections: [
    { heading: "Why now", bullets: ["Harvest now, decrypt later", "NIST standards are final"] },
    {
      heading: "Order of work",
      paragraphs: ["Start with a crypto inventory, then hybrid TLS."],
      bullets: ["Inventory", "Hybrid TLS", "Signatures"],
    },
  ],
};

/** ZIP entries are stored, so their names are visible in the raw bytes. */
function latin1(bytes) {
  return Buffer.from(bytes).toString("latin1");
}

test("outline is normalised and bounded", () => {
  const doc = documentOutline({ ...outline, format: "pptx", sections: Array(60).fill(outline.sections[0]) });
  assert.equal(doc.format, "pptx");
  assert.equal(doc.sections.length, 40);
  assert.equal(documentOutline({ format: "exe" }).format, "pdf");
});

test("pptx is a zip with the parts a reader needs", () => {
  const doc = buildDocument({ ...outline, format: "pptx" });
  assert.equal(doc.extension, "pptx");
  assert.match(doc.contentType, /presentationml/);
  const raw = latin1(doc.bytes);
  assert.equal(raw.slice(0, 4), "PK\x03\x04");
  for (const part of ["[Content_Types].xml", "ppt/presentation.xml", "ppt/slides/slide1.xml", "ppt/slides/slide3.xml"]) {
    assert.ok(raw.includes(part), `missing ${part}`);
  }
  assert.ok(raw.includes("Harvest now, decrypt later"));
});

test("docx is a zip with a document and styles", () => {
  const doc = buildDocument({ ...outline, format: "docx" });
  const raw = latin1(doc.bytes);
  assert.equal(raw.slice(0, 4), "PK\x03\x04");
  assert.ok(raw.includes("word/document.xml"));
  assert.ok(raw.includes("word/styles.xml"));
  assert.ok(raw.includes("Harvest now, decrypt later"));
});

test("pdf has a header, a catalog and an end marker", () => {
  const doc = buildDocument({ ...outline, format: "pdf" });
  const raw = latin1(doc.bytes);
  assert.ok(raw.startsWith("%PDF-1.4"));
  assert.ok(raw.includes("/Type /Catalog"));
  assert.ok(raw.trimEnd().endsWith("%%EOF"));
  assert.ok(raw.includes("Post-Quantum Cryptography"));
});

test("long content paginates instead of overflowing", () => {
  const sections = Array.from({ length: 12 }, (_, index) => ({
    heading: `Section ${index + 1}`,
    paragraphs: [("A long paragraph. ").repeat(30)],
  }));
  const raw = latin1(buildDocument({ format: "pdf", title: "Long", sections }).bytes);
  assert.ok((raw.match(/\/Type \/Page\b/g) || []).length >= 2);
});

test("a runaway outline is capped in total, not only field by field", () => {
  // Forty sections of ten 4,000-character paragraphs is ~1.6 MB, which is what
  // a Worker with a 128 MB isolate limit cannot lay out. The outline carries a
  // single budget of 100,000 characters (MAX_TOTAL_CHARS in documents.js).
  const huge = Array.from({ length: 40 }, (_, index) => ({
    heading: `Section ${index + 1}`,
    paragraphs: Array.from({ length: 10 }, () => "x".repeat(4000)),
    bullets: Array.from({ length: 14 }, () => "y".repeat(500)),
  }));

  const kept = documentOutline({ format: "pdf", title: "Huge", sections: huge });
  const chars = kept.sections.reduce(
    (total, section) =>
      total + section.heading.length + section.paragraphs.reduce((sum, text) => sum + text.length, 0) +
      section.bullets.reduce((sum, text) => sum + text.length, 0),
    kept.title.length,
  );
  assert.ok(chars <= 100_000, `outline kept ${chars} characters`);

  for (const format of ["pdf", "pptx", "docx"]) {
    const doc = buildDocument({ format, title: "Huge", sections: huge });
    assert.ok(doc.bytes.length > 0);
    assert.ok(doc.bytes.length < 600_000, `${format} came out at ${doc.bytes.length} bytes`);
  }
});

test("a diagram page is a picture, and its title is not the box list", () => {
  // Measured: a title written as "Object storage → Databricks → Delta tables →
  // BI and SQL" was drawn as "Object storage ? Databricks ? ..." — WinAnsi has
  // no arrow — and ran off the page.
  const doc = buildDocument({
    format: "pdf",
    title: "Object storage → Databricks → Delta tables → BI and SQL",
    sections: [],
    diagram: {
      title: "Object storage → Databricks → Delta tables → BI and SQL",
      boxes: [
        { label: "Object storage" },
        { label: "Databricks" },
        { label: "Delta tables" },
        { label: "BI and SQL" },
      ],
      arrows: [
        "Read and ingest",
        "Write as Delta",
        "Query via SQL warehouse, reads every version",
      ],
    },
  });
  const raw = latin1(doc.bytes);
  // The box list became the heading, so the heading is the two ends instead.
  assert.ok(raw.includes("Object storage to BI and SQL"));
  // The arrow is spelled out where a title needs one, never drawn as "?".
  assert.ok(!raw.includes("? Databricks"));
  // Arrow labels are drawn under the arrow, in full.
  assert.ok(raw.includes("Read and ingest"));
  // The whole label, wrapped over two lines, not cut after 40 characters.
  assert.ok(raw.includes("Query via SQL warehouse,"));
  assert.ok(raw.includes("reads every version"));
  // One page: the diagram is the page, not an attachment to a paragraph.
  assert.equal((raw.match(/\/Type \/Page\b/g) || []).length, 1);
});

test("a diagram title that is a list falls back to the two ends", () => {
  const doc = buildDocument({
    format: "pdf",
    title: "Ingest → Bronze → Silver → Gold → Serve",
    sections: [],
    diagram: {
      title: "Ingest → Bronze → Silver → Gold → Serve",
      boxes: ["Ingest", "Bronze", "Silver", "Gold", "Serve"].map((label) => ({ label })),
      arrows: ["land", "clean", "model", "publish"],
    },
  });
  const raw = latin1(doc.bytes);
  assert.ok(raw.includes("Ingest to Serve"));
  assert.ok(!raw.includes("Ingest -> Bronze"));
});

test("a diagram document is one page, not a picture plus prose", () => {
  const args = {
    format: "pdf",
    title: "Object storage to BI and SQL",
    sections: outline.sections,
    diagram: {
      title: "Object storage to BI and SQL",
      boxes: ["Object storage", "Databricks", "Delta tables", "BI and SQL"].map((label) => ({ label })),
      arrows: ["read", "write", "query"],
    },
  };
  // The prose sections are dropped: the diagram is the page.
  assert.equal(documentOutline(args).sections.length, 0);
  const raw = latin1(buildDocument(args).bytes);
  assert.equal((raw.match(/\/Type \/Page\b/g) || []).length, 1);
  assert.ok(!raw.includes("Harvest now, decrypt later"));
});

test("a diagram explains itself, not only its shape", () => {
  const doc = buildDocument({
    format: "pdf",
    title: "Why the lakehouse is shaped this way",
    sections: [],
    diagram: {
      title: "Why the lakehouse is shaped this way",
      boxes: ["Object storage", "Databricks", "Delta tables", "BI and SQL"].map((label) => ({ label })),
      arrows: ["read", "write", "query"],
      notes: [
        "Storage is decoupled from compute, so capacity grows without copying data.",
        "The transaction log is what makes plain files safe for concurrent readers.",
      ],
    },
  });
  const raw = latin1(doc.bytes);
  // The takeaways are on the page, with a heading that says what they are.
  assert.ok(raw.includes("What this means"));
  assert.ok(raw.includes("Storage is decoupled from compute"));
  assert.ok(raw.includes("safe for concurrent readers"));
  // Steps are numbered so the order is visible without reading the labels.
  assert.ok(raw.includes("(1) Tj") || raw.includes("(1)"));
});
