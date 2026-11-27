/**
 * Text extraction for Office files (docx, pptx, xlsx).
 *
 * These are ZIP packages of XML, and the Worker already has everything needed
 * to read them: the ZIP directory is parsed here, and DEFLATE comes from the
 * platform's DecompressionStream (Workers and Node both have it). Nothing extra
 * ships in the bundle, which matters on the free plan.
 *
 * Word in particular matters: before this, a .docx was uploaded, stored, and
 * handed to the model as "text could not be extracted", so a survey attached as
 * a Word file was unreadable while the file itself was perfectly fine.
 */

const decoder = new TextDecoder("utf-8");

const decodeXml = (value) =>
  value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return "";
      }
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** ---------- ZIP ---------- */

const u16 = (view, offset) => view.getUint16(offset, true);
const u32 = (view, offset) => view.getUint32(offset, true);

/**
 * Read the central directory. Returns a map of entry name → raw bytes for the
 * entries we ask for. Stored (0) and deflated (8) are the only methods Office
 * writes; anything else is skipped rather than guessed.
 */
async function unzip(bytes, wanted) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: search backwards for signature 0x06054b50.
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= Math.max(0, bytes.byteLength - 66_000); offset -= 1) {
    if (u32(view, offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return new Map();
  const count = u16(view, eocd + 10);
  let pointer = u32(view, eocd + 16);
  const out = new Map();
  for (let index = 0; index < count; index += 1) {
    if (u32(view, pointer) !== 0x02014b50) break;
    const method = u16(view, pointer + 10);
    const compressedSize = u32(view, pointer + 20);
    const size = u32(view, pointer + 24);
    const nameLength = u16(view, pointer + 28);
    const extraLength = u16(view, pointer + 30);
    const commentLength = u16(view, pointer + 32);
    const localOffset = u32(view, pointer + 42);
    const name = decoder.decode(bytes.subarray(pointer + 46, pointer + 46 + nameLength));
    pointer += 46 + nameLength + extraLength + commentLength;
    if (!wanted(name) || out.has(name)) continue;
    // Local header repeats the name/extra lengths, which may differ.
    const localName = u16(view, localOffset + 26);
    const localExtra = u16(view, localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const raw = bytes.subarray(start, start + (compressedSize || size));
    if (method === 0) {
      out.set(name, raw);
    } else if (method === 8) {
      try {
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        out.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
      } catch {
        // A corrupted entry must not lose the rest of the document.
      }
    }
  }
  return out;
}

const xmlOf = (entries, name) => (entries.get(name) ? decoder.decode(entries.get(name)) : "");

/** ---------- XML → text ---------- */

/** Text nodes are pulled out first, so stripping the remaining tags cannot eat a literal "<". */
const textFrom = (xml, pattern, structure) => {
  const parts = [];
  let body = xml.replace(pattern, (_, text) => {
    parts.push(decodeXml(text));
    return `\u0001${parts.length - 1}\u0002`;
  });
  for (const [find, replacement] of structure) {
    body = body.replace(find, replacement);
  }
  body = body.replace(/<[^>]*>/g, "");
  body = body.replace(/\u0001(\d+)\u0002/g, (_, index) => parts[Number(index)] ?? "");
  return body
    // A paragraph break at the end of a table cell is cell layout, not a line:
    // Word writes </w:p> inside every </w:tc>, which would put every cell on
    // its own line and destroy the table's shape.
    .replace(/\n+\t/g, "\t")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\t+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\t{3,}/g, "\t\t")
    .trim();
};

/** Word: paragraphs, tabs and table cells are the structure a survey lives in. */
export const docxText = (xml) =>
  textFrom(xml, /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g, [
    [/<w:(?:tab|ptab)\b[^>]*\/>/g, "\t"],
    [/<w:(?:br|cr)\b[^>]*\/>/g, "\n"],
    [/<\/w:p>/g, "\n"],
    [/<\/w:tc>/g, "\t"],
    [/<\/w:tr>/g, "\n"],
    [/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, ""],
    [/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g, ""],
  ]);

/** PowerPoint: one block per slide, one line per paragraph. */
export const pptxText = (slides) =>
  slides
    .map((xml) => textFrom(xml, /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g, [[/<\/a:p>/g, "\n"]]))
    .filter(Boolean)
    .join("\n\n");

/** Excel: shared strings, then each sheet as tab-separated rows. */
export const xlsxText = (sheetXml, sharedXml) => {
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) =>
    [...match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((part) => decodeXml(part[1])).join("")
  );
  const rows = [];
  for (const row of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cell[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] || "";
      if (type === "inlineStr") {
        cells.push([...cell[2].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join(""));
        continue;
      }
      const raw = /<v>([\s\S]*?)<\/v>/.exec(cell[2])?.[1] ?? "";
      cells.push(type === "s" ? shared[Number(raw)] ?? "" : decodeXml(raw));
    }
    if (cells.some((value) => value !== "")) {
      rows.push(cells.join("\t"));
    }
  }
  return rows.join("\n").trim();
};

/**
 * What went wrong, in terms the user can act on. A 36 KB "docx" that yields
 * nothing is usually one of these, and the difference decides the advice:
 * encrypted (needs saving unencrypted), not really a Word file, or a package
 * with no document part.
 */
const ENCRYPTED = [0xd0, 0xcf, 0x11, 0xe0]; // OLE2 header: Office encryption / legacy .doc

const looksEncrypted = (bytes) => ENCRYPTED.every((byte, index) => bytes[index] === byte);

const looksZip = (bytes) =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5 || bytes[2] === 7);

/** ---------- dispatch ---------- */

const officeKind = (mime, name) => {
  const lower = String(name || "").toLowerCase();
  const type = String(mime || "");
  if (/\.docx$/.test(lower) || type.includes("wordprocessingml")) return "docx";
  if (/\.pptx$/.test(lower) || type.includes("presentationml")) return "pptx";
  if (/\.xlsx$/.test(lower) || type.includes("spreadsheetml")) return "xlsx";
  if (/\.doc$/.test(lower) || type === "application/msword") return "doc";
  return "";
};

/**
 * Extract readable text from an Office file. Returns "" when the format is not
 * supported (legacy .doc, PDF) or nothing readable was found — the caller says
 * so plainly rather than pretending the file was read.
 */
export async function officeExtract(bytes, mime, name, limit = 20_000) {
  /** Never truncate silently: the model has to be able to say the tail is missing. */
  const clip = (value) =>
    value.length > limit
      ? `${value.slice(0, limit)}\n\n[${value.length - limit} more characters of this document were not included]`
      : value;
  const kind = officeKind(mime, name);
  if (!kind || kind === "doc") {
    return { text: "", reason: kind === "doc" ? "legacy-doc" : "not-office" };
  }
  if (looksEncrypted(bytes)) {
    // Password-protected / rights-managed Office files are OLE containers, not
    // ZIP packages. No amount of parsing will open them without the password.
    return { text: "", reason: "encrypted" };
  }
  if (!looksZip(bytes)) {
    return { text: "", reason: "not-a-zip" };
  }
  try {
    if (kind === "docx") {
      const entries = await unzip(bytes, (entry) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(entry));
      const main = entries.get("word/document.xml");
      if (!main) return { text: "", reason: "no-document-part" };
      const xml = docxText(decoder.decode(main));
      const extras = [...entries.entries()]
        .filter(([entry]) => !/document\.xml$/.test(entry))
        .map(([, data]) => docxText(decoder.decode(data)))
        .filter(Boolean);
      const text = clip([xml, ...extras].filter(Boolean).join("\n\n"));
      return text ? { text, reason: "ok" } : { text: "", reason: "empty" };
    }
    if (kind === "pptx") {
      const entries = await unzip(bytes, (entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry));
      const slides = [...entries.entries()]
        .sort((a, b) => Number(/(\d+)\.xml$/.exec(a[0])?.[1] || 0) - Number(/(\d+)\.xml$/.exec(b[0])?.[1] || 0))
        .map(([, data]) => decoder.decode(data));
      const text = clip(pptxText(slides));
      return text ? { text, reason: "ok" } : { text: "", reason: "empty" };
    }
    if (kind === "xlsx") {
      const entries = await unzip(
        bytes,
        (entry) => entry === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(entry)
      );
      const shared = xmlOf(entries, "xl/sharedStrings.xml");
      const sheets = [...entries.entries()]
        .filter(([entry]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry))
        .sort((a, b) => Number(/(\d+)\.xml$/.exec(a[0])?.[1] || 0) - Number(/(\d+)\.xml$/.exec(b[0])?.[1] || 0))
        .map(([, data]) => xlsxText(decoder.decode(data), shared))
        .filter(Boolean);
      const text = clip(sheets.join("\n\n"));
      return text ? { text, reason: "ok" } : { text: "", reason: "empty" };
    }
  } catch {
    return { text: "", reason: "unreadable" };
  }
  return { text: "", reason: "unsupported" };
}

/** Text only: callers that do not care why an extraction failed. */
export async function officeText(bytes, mime, name, limit = 20_000) {
  return (await officeExtract(bytes, mime, name, limit)).text;
}
