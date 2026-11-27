/**
 * Document builders: PPTX, DOCX and PDF from one small outline.
 *
 * The obvious way to do this is Python in the Composio sandbox, but a binary
 * file cannot come back through that channel: the workbench answers with text
 * and a deck is ~40 KB of base64, which would need several round trips and
 * several seconds. So the three formats are written here instead.
 *
 * PPTX and DOCX are ZIP packages of XML parts, and PDF is a handful of plain
 * objects. ZIP entries are stored rather than deflated: every reader accepts
 * that, and it avoids needing a compressor that exists both in Workers and in
 * Node for the tests. A ten-slide deck is around 60 KB.
 */

const MAX_SECTIONS = 40;
const MAX_BULLETS = 14;
const MAX_PARAGRAPHS = 10;
/**
 * The per-field caps above do not bound the document: forty sections of ten
 * four-thousand-character paragraphs is 1.6 MB of text, which lays out to
 * hundreds of pages and a lot of intermediate strings on a Worker with a
 * 128 MB isolate limit. The outline as a whole gets a budget instead.
 */
const MAX_TOTAL_CHARS = 100_000;

const CONTENT_TYPES = {
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

const encoder = new TextEncoder();

/* ------------------------------------------------------------------ outline */

function clean(value, limit) {
  if (value === undefined || value === null) return "";
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
    .trim()
    .slice(0, limit);
}

function cleanList(value, limit, length) {
  if (!Array.isArray(value)) return [];
  // Slice before mapping: a runaway tool call must not be turned into strings
  // item by item before the cap is applied.
  return value
    .slice(0, limit)
    .map((item) => clean(item, length))
    .filter((item) => item.length > 0);
}

/**
 * The model writes one shape for all three formats: a title, an optional
 * subtitle, and sections that each carry prose and/or bullets. PPTX turns each
 * section into a slide; DOCX and PDF flow them as headed blocks.
 *
 * Every string in the result is drawn from a shared character budget, so a
 * document is bounded in total and not only field by field.
 */
export function documentOutline(args) {
  const format = Object.keys(CONTENT_TYPES).includes(args?.format) ? args.format : "pdf";
  const title = clean(args?.title, 200) || "Document";
  const subtitle = clean(args?.subtitle, 400);
  let budget = Math.max(0, MAX_TOTAL_CHARS - title.length - subtitle.length);
  const take = (text) => {
    if (!text || budget <= 0) return "";
    const kept = text.slice(0, budget);
    budget -= kept.length;
    return kept;
  };

  const sections = [];
  for (const section of Array.isArray(args?.sections) ? args.sections : []) {
    if (sections.length >= MAX_SECTIONS || budget <= 0) break;
    const built = {
      heading: take(clean(section?.heading, 200)),
      paragraphs: cleanList(section?.paragraphs, MAX_PARAGRAPHS, 4000).map(take).filter(Boolean),
      bullets: cleanList(section?.bullets, MAX_BULLETS, 500).map(take).filter(Boolean),
    };
    if (built.heading || built.bullets.length > 0 || built.paragraphs.length > 0) sections.push(built);
  }

  // A flow diagram is structured data, not prose. The PDF draws it; the model
  // otherwise describes four boxes and three arrows in words, which is what
  // "one page diagram" turned into: a page with no diagram on it.
  let diagram = null;
  const rawDiagram = args?.diagram;
  if (rawDiagram && Array.isArray(rawDiagram.boxes)) {
    const boxes = rawDiagram.boxes
      .slice(0, 6)
      .map((box) => ({
        label: clean(box?.label, 60),
        detail: clean(box?.detail, 90),
      }))
      .filter((box) => box.label);
    if (boxes.length >= 2) {
      // A diagram document is the diagram page. The model also fills `sections`
      // with prose, which turned "one-page diagram" into two pages, the second
      // restating the picture in words.
      diagram = {
        title: clean(rawDiagram.title, 120),
        boxes,
        // Drawn over up to three short lines, so the cap is generous: at 40
        // characters "…then silver lake" lost its last word in the render.
        arrows: Array.isArray(rawDiagram.arrows)
          ? rawDiagram.arrows.slice(0, 5).map((label) => clean(label, 90))
          : [],
        // What the picture means. Boxes alone describe a shape; these say why
        // the shape is right, which is the part a reader cannot get from boxes.
        notes: cleanList(rawDiagram.notes, 3, 260).map((note) =>
          note.length >= 260 ? `${note.slice(0, note.lastIndexOf(" "))}…` : note,
        ),
      };
    }
  }

  return { format, title, subtitle, sections: diagram ? [] : sections, diagram };
}

/* ---------------------------------------------------------------------- zip */

let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** DOS time, fixed so the same outline produces the same bytes. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/**
 * Build a ZIP with every entry stored (method 0). Entries are written in the
 * given order and no extra fields are emitted, which is all a reader needs.
 */
function zip(entries) {
  const files = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    data: typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data,
  }));

  let size = 0;
  for (const file of files) size += 30 + file.name.length + file.data.length + 46 + file.name.length + 22;

  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let offset = 0;

  const write = (bytes) => {
    out.set(bytes, offset);
    offset += bytes.length;
  };
  const u16 = (value) => {
    view.setUint16(offset, value, true);
    offset += 2;
  };
  const u32 = (value) => {
    view.setUint32(offset, value >>> 0, true);
    offset += 4;
  };

  const directory = [];
  for (const file of files) {
    const crc = crc32(file.data);
    const start = offset;
    u32(0x04034b50);
    u16(20);
    u16(0x0800);
    u16(0);
    u16(DOS_TIME);
    u16(DOS_DATE);
    u32(crc);
    u32(file.data.length);
    u32(file.data.length);
    u16(file.name.length);
    u16(0);
    write(file.name);
    write(file.data);
    directory.push({ file, crc, start });
  }

  const directoryStart = offset;
  for (const entry of directory) {
    u32(0x02014b50);
    u16(20);
    u16(20);
    u16(0x0800);
    u16(0);
    u16(DOS_TIME);
    u16(DOS_DATE);
    u32(entry.crc);
    u32(entry.file.data.length);
    u32(entry.file.data.length);
    u16(entry.file.name.length);
    u16(0);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(entry.start);
    write(entry.file.name);
  }
  const directorySize = offset - directoryStart;

  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(files.length);
  u16(files.length);
  u32(directorySize);
  u32(directoryStart);
  u16(0);

  return out.slice(0, offset);
}

/* --------------------------------------------------------------------- pptx */

function xml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const SLIDE_W = 12192000;
const SLIDE_H = 6858000;

function emptyTree() {
  return `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
}

function textShape({ id, name, x, y, cx, cy, paragraphs, anchor = "t" }) {
  return `<p:sp>
<p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr wrap="square" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody>
</p:sp>`;
}

function run(text, { size, bold = false, color = "1F2937" }) {
  return `<a:r><a:rPr lang="en-US" sz="${size}" b="${bold ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t xml:space="preserve">${xml(text)}</a:t></a:r>`;
}

function para(text, options, { bullet = false, spaceBefore = 0 } = {}) {
  const properties = bullet
    ? `<a:pPr marL="342900" indent="-342900"${spaceBefore ? ` spcBef="${spaceBefore}"` : ""}><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/></a:pPr>`
    : `<a:pPr${spaceBefore ? ` spcBef="${spaceBefore}"` : ""}/>`;
  return `<a:p>${properties}${run(text, options)}</a:p>`;
}

function slideXml(slide, index, total) {
  const shapes = [
    // Accent bar across the top, so every slide reads as one deck.
    `<p:sp>
<p:nvSpPr><p:cNvPr id="2" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${SLIDE_W}" cy="110000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E4572E"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody>
</p:sp>`,
  ];

  if (index === 0) {
    shapes.push(
      textShape({
        id: 3,
        name: "Title",
        x: 838200,
        y: 2057400,
        cx: 10515600,
        cy: 1600000,
        paragraphs: para(slide.title, { size: 4400, bold: true }, { spaceBefore: 0 }),
        anchor: "b",
      }),
    );
    if (slide.subtitle) {
      shapes.push(
        textShape({
          id: 4,
          name: "Subtitle",
          x: 838200,
          y: 3740000,
          cx: 10515600,
          cy: 1200000,
          paragraphs: para(slide.subtitle, { size: 2000, color: "6B7280" }),
        }),
      );
    }
  } else {
    shapes.push(
      textShape({
        id: 3,
        name: "Title",
        x: 838200,
        y: 480000,
        cx: 10515600,
        cy: 1100000,
        paragraphs: para(slide.title, { size: 3000, bold: true }),
        anchor: "b",
      }),
    );

    const body = [];
    for (const paragraph of slide.paragraphs) {
      body.push(para(paragraph, { size: 1800 }, { spaceBefore: body.length ? 1200 : 0 }));
    }
    for (const bullet of slide.bullets) {
      body.push(para(bullet, { size: 1800 }, { bullet: true, spaceBefore: body.length ? 600 : 0 }));
    }
    if (body.length > 0) {
      shapes.push(
        textShape({
          id: 4,
          name: "Body",
          x: 838200,
          y: 1750000,
          cx: 10515600,
          cy: 4400000,
          paragraphs: body.join(""),
        }),
      );
    }
  }

  const footer = `<p:sp>
<p:nvSpPr><p:cNvPr id="9" name="Footer"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="838200" y="6250000"/><a:ext cx="10515600" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:pPr algn="r"/>${run(`${index + 1} / ${total}`, { size: 1000, color: "9CA3AF" })}</a:p></p:txBody>
</p:sp>`;

  return `${XML_HEAD}<p:sld ${NS}><p:cSld><p:spTree>${emptyTree()}${shapes.join("")}${footer}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function themeXml() {
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  return `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="DeepSeeker"><a:themeElements>
<a:clrScheme name="DeepSeeker">
<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="1F2937"/></a:dk2>
<a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
<a:accent1><a:srgbClr val="E4572E"/></a:accent1>
<a:accent2><a:srgbClr val="1F2937"/></a:accent2>
<a:accent3><a:srgbClr val="6B7280"/></a:accent3>
<a:accent4><a:srgbClr val="0F766E"/></a:accent4>
<a:accent5><a:srgbClr val="7C3AED"/></a:accent5>
<a:accent6><a:srgbClr val="B45309"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink>
<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="DeepSeeker">
<a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
</a:fontScheme>
<a:fmtScheme name="DeepSeeker">
<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>
<a:lnStyleLst>
<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>
</a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>
</a:fmtScheme>
</a:themeElements></a:theme>`;
}

function buildPptx(doc) {
  const slides = [{ title: doc.title, subtitle: doc.subtitle, bullets: [], paragraphs: [] }];
  for (const section of doc.sections) {
    // A section with only prose still becomes a slide: the prose is the body.
    slides.push({
      title: section.heading || doc.title,
      subtitle: "",
      bullets: section.bullets,
      paragraphs: section.paragraphs,
    });
  }
  if (slides.length === 1) {
    slides[0].bullets = ["Add sections to fill this deck."];
  }

  const total = slides.length;
  const entries = [
    {
      name: "[Content_Types].xml",
      data:
        `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
        '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
        '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
        '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
        slides
          .map(
            (_, index) =>
              `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
          )
          .join("") +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
        "</Relationships>",
    },
    {
      name: "ppt/presentation.xml",
      data:
        `${XML_HEAD}<p:presentation ${NS}>` +
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
        `<p:sldIdLst>${slides
          .map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`)
          .join("")}</p:sldIdLst>` +
        `<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/>` +
        "</p:presentation>",
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
        slides
          .map(
            (_, index) =>
              `<Relationship Id="rId${index + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`,
          )
          .join("") +
        "</Relationships>",
    },
    {
      name: "ppt/slideMasters/slideMaster1.xml",
      data:
        `${XML_HEAD}<p:sldMaster ${NS}><p:cSld>` +
        `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
        `<p:spTree>${emptyTree()}</p:spTree>` +
        "</p:cSld>" +
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
        "<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>" +
        "</p:sldMaster>",
    },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
        "</Relationships>",
    },
    {
      name: "ppt/slideLayouts/slideLayout1.xml",
      data:
        `${XML_HEAD}<p:sldLayout ${NS} type="blank" preserve="1">` +
        '<p:cSld name="Blank"><p:spTree>' +
        emptyTree() +
        "</p:spTree></p:cSld>" +
        "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>",
    },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
        "</Relationships>",
    },
    { name: "ppt/theme/theme1.xml", data: themeXml() },
  ];

  slides.forEach((slide, index) => {
    entries.push({ name: `ppt/slides/slide${index + 1}.xml`, data: slideXml(slide, index, total) });
    entries.push({
      name: `ppt/slides/_rels/slide${index + 1}.xml.rels`,
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        "</Relationships>",
    });
  });

  return zip(entries);
}

/* --------------------------------------------------------------------- docx */

function wordParagraph(text, style) {
  const properties = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${properties}<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`;
}

function buildDocx(doc) {
  const body = [];
  body.push(wordParagraph(doc.title, "Title"));
  if (doc.subtitle) body.push(wordParagraph(doc.subtitle, "Subtitle"));

  for (const section of doc.sections) {
    if (section.heading) body.push(wordParagraph(section.heading, "Heading1"));
    for (const paragraph of section.paragraphs) body.push(wordParagraph(paragraph));
    for (const bullet of section.bullets) body.push(wordParagraph(`\u2022  ${bullet}`, "ListParagraph"));
  }

  const document = `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const styles = `${XML_HEAD}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="56"/><w:szCs w:val="56"/><w:color w:val="1F2937"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:sz w:val="28"/><w:szCs w:val="28"/><w:color w:val="6B7280"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/><w:color w:val="E4572E"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567" w:hanging="283"/></w:pPr></w:style>
</w:styles>`;

  return zip([
    {
      name: "[Content_Types].xml",
      data:
        `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        "</Relationships>",
    },
    {
      name: "word/_rels/document.xml.rels",
      data:
        `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        "</Relationships>",
    },
    { name: "word/document.xml", data: document },
    { name: "word/styles.xml", data: styles },
  ]);
}

/* ---------------------------------------------------------------------- pdf */

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 56;

/** WinAnsi is what the base PDF fonts use; anything else becomes a space. */
const WIN_ANSI = {
  "\u2018": 0x91,
  "\u2019": 0x92,
  "\u201c": 0x93,
  "\u201d": 0x94,
  "\u2022": 0x95,
  "\u2013": 0x96,
  "\u2014": 0x97,
  "\u2026": 0x85,
  "\u20ac": 0x80,
  "\u2122": 0x99,
};

function latin1(text) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes[index] = code;
    else if (WIN_ANSI[text[index]] !== undefined) bytes[index] = WIN_ANSI[text[index]];
    else if (code >= 0xa0 && code <= 0xff) bytes[index] = code;
    else bytes[index] = 0x3f; // '?'
  }
  return bytes;
}

function pdfText(text) {
  return String(text)
    // WinAnsi has no arrow glyph. A "→" became "?" in a diagram title, which
    // read as "Object storage ? Databricks". Spell the arrow out instead.
    .replace(/\u2192/g, " -> ")
    .replace(/\u2190/g, " <- ")
    .replace(/\u2194/g, " <-> ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[\r\n]+/g, " ");
}

/** Greedy wrap on an approximate character budget for the given font size. */
function wrap(text, size, width) {
  const perLine = Math.max(12, Math.floor(width / (size * 0.5)));
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let piece = word;
      // A single unbroken token longer than a line is cut, not overflowed.
      while (piece.length > perLine) {
        if (current) {
          lines.push(current);
          current = "";
        }
        lines.push(piece.slice(0, perLine));
        piece = piece.slice(perLine);
      }
      if (!current) current = piece;
      else if (`${current} ${piece}`.length <= perLine) current = `${current} ${piece}`;
      else {
        lines.push(current);
        current = piece;
      }
    }
    lines.push(current);
  }
  return lines;
}

/**
 * Lay the outline out as pages of positioned lines. Keeping this separate from
 * the PDF bytes makes the wrapping testable on its own.
 */
function layoutPdf(doc, { skipHeader = false } = {}) {
  const width = PAGE_W - MARGIN * 2;
  const pages = [];
  let lines = [];
  let y = PAGE_H - MARGIN;

  const push = (text, { size = 11, bold = false, color = "0 0 0", gap = 0, indent = 0 }) => {
    if (gap) y -= gap;
    for (const line of wrap(text, size, width - indent)) {
      if (y < MARGIN + 28) {
        pages.push(lines);
        lines = [];
        y = PAGE_H - MARGIN;
      }
      lines.push({ text: line, size, bold, color, x: MARGIN + indent, y });
      y -= Math.round(size * 1.42);
    }
  };

  if (!skipHeader) {
    push(doc.title, { size: 24, bold: true, gap: 0 });
    if (doc.subtitle) push(doc.subtitle, { size: 12, color: "0.42 0.45 0.5", gap: 8 });
  }

  for (const section of doc.sections) {
    if (section.heading) push(section.heading, { size: 15, bold: true, color: "0.89 0.34 0.18", gap: 18 });
    for (const paragraph of section.paragraphs) push(paragraph, { gap: 6 });
    for (const bullet of section.bullets) push(`\u2022  ${bullet}`, { gap: 4, indent: 12 });
  }

  pages.push(lines);
  return pages.filter((page) => page.length > 0);
}

const pdfLine = (value, size, x, y, bold, color = "0.10 0.11 0.13") =>
  `BT /${bold ? "F2" : "F1"} ${size} Tf ${color} rg 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${pdfText(clean(value, 200))}) Tj ET`;

const centered = (value, size, x, width, y, bold, color) => {
  const text = clean(value, 200);
  const estimate = text.length * size * 0.52;
  return pdfLine(text, size, Math.max(x + 2, x + (width - estimate) / 2), y, bold, color);
};

/** Break a label into at most two short lines that fit a box. */
const boxLines = (value, maxChars, maxLines = 2) => {
  const words = clean(value, 200).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) current = word;
    else if (`${current} ${word}`.length <= maxChars) current = `${current} ${word}`;
    else {
      lines.push(current);
      current = word;
    }
    if (lines.length === maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === 0) lines.push(clean(value, maxChars));
  return lines.map((line) => (line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line));
};

/**
 * One page, boxes in order, an arrow between each pair.
 *
 * Four or fewer boxes run across the page; five or six run down it. The drawing
 * is plain rectangles and lines, which every PDF reader renders without fonts
 * or images and keeps the file tiny.
 */
function diagramOps(doc) {
  const diagram = doc.diagram;
  const ops = [];
  const boxes = diagram.boxes;
  // A model sometimes writes the flow itself into the title ("A → B → C").
  // That duplicates the boxes and overflows the page; keep a short heading.
  const named = boxes.filter((box) => doc.title.toLowerCase().includes(box.label.toLowerCase())).length;
  const duplicates = boxes.length >= 3 && named >= Math.min(3, boxes.length);
  // The replacement must not be the same problem: a diagram title like
  // "A → B → C → D" is the box list again, and it overflowed the page.
  const candidate = String(diagram.title || "").trim();
  const listLike =
    /→|->|=>/.test(candidate) ||
    boxes.filter((box) => candidate.toLowerCase().includes(box.label.toLowerCase())).length >= 2 ||
    candidate.split(/\s+/).length > 8;
  // "Ingest to Serve" says what the flow does; "Flow" says nothing.
  const ends = `${boxes[0]?.label || "Start"} to ${boxes[boxes.length - 1]?.label || "End"}`;
  const title = listLike ? ends.trim() : duplicates ? candidate || ends.trim() : doc.title;
  const titleLines = wrap(title, 22, PAGE_W - MARGIN * 2).slice(0, 2);
  let titleY = PAGE_H - 82;
  for (const line of titleLines) {
    ops.push(pdfLine(line, 22, MARGIN, titleY, true));
    titleY -= 26;
  }
  // A subtitle that repeats the box list ("Ingest to Bronze to Silver...") is
  // the same fact twice; the diagram below already says it.
  const subtitleLine = String(doc.subtitle || "").trim();
  const subtitleIsList =
    /→|->|=>/.test(subtitleLine) ||
    boxes.filter((box) => subtitleLine.toLowerCase().includes(box.label.toLowerCase())).length >= 2;
  if (subtitleLine && !subtitleIsList) {
    for (const line of wrap(subtitleLine, 10, PAGE_W - MARGIN * 2).slice(0, 2)) {
      ops.push(pdfLine(line, 10, MARGIN, titleY - 4, false, "0.42 0.45 0.5"));
      titleY -= 14;
    }
  }

  const n = boxes.length;
  const labelColor = "0.10 0.11 0.13";
  const detailColor = "0.42 0.45 0.5";
  const arrow = (x1, y1, x2, y2, label, labelX, labelY) => {
    ops.push(`q 0.45 0.48 0.52 RG 1.2 w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S Q`);
    if (y1 === y2) {
      ops.push(
        `q 0.45 0.48 0.52 rg ${x2.toFixed(1)} ${y2.toFixed(1)} m ${(x2 - 7).toFixed(1)} ${(y2 + 3.5).toFixed(1)} l ` +
          `${(x2 - 7).toFixed(1)} ${(y2 - 3.5).toFixed(1)} l f Q`,
      );
    } else {
      ops.push(
        `q 0.45 0.48 0.52 rg ${x2.toFixed(1)} ${y2.toFixed(1)} m ${(x2 + 3.5).toFixed(1)} ${(y2 + 7).toFixed(1)} l ` +
          `${(x2 - 3.5).toFixed(1)} ${(y2 + 7).toFixed(1)} l f Q`,
      );
    }
    if (label) ops.push(centered(label, 7, labelX, 1, labelY, false, "0.45 0.48 0.52"));
  };

  let lowest = PAGE_H;
  if (n <= 4) {
    // The gap has to hold the arrow and its label. At 28pt the label was cut
    // to "Read an" because there was nowhere to draw the rest of it.
    const gap = 46;
    const boxW = Math.min(132, (PAGE_W - MARGIN * 2 - gap * (n - 1)) / n);
    const boxH = 92;
    const total = boxW * n + gap * (n - 1);
    let x = (PAGE_W - total) / 2;
    const y = 520;
    boxes.forEach((box, index) => {
      ops.push(`q 0.965 0.97 0.98 rg ${x.toFixed(1)} ${y} ${boxW.toFixed(1)} ${boxH} re f Q`);
      ops.push(`q 0.80 0.82 0.86 RG 1 w ${x.toFixed(1)} ${y} ${boxW.toFixed(1)} ${boxH} re S Q`);
      // The step number sits above the box, not inside it: inside, it collided
      // with a centred label in a narrow column.
      ops.push(pdfLine(String(index + 1), 8.5, x, y + boxH + 10, true, "0.55 0.59 0.66"));
      const labels = boxLines(box.label, Math.max(10, Math.floor(boxW / 6.4)));
      let ty = y + boxH - 20;
      for (const line of labels) {
        ops.push(centered(line, 9.5, x, boxW, ty, true, labelColor));
        ty -= 12;
      }
      if (box.detail) {
        const details = boxLines(box.detail, Math.max(12, Math.floor(boxW / 4.4)), 3);
        let dy = y + 26;
        for (const line of details.reverse()) {
          ops.push(centered(line, 7, x, boxW, dy, false, detailColor));
          dy += 9;
        }
      }
      if (index < n - 1) {
        const midY = y + boxH / 2;
        arrow(x + boxW + 3, midY, x + boxW + gap - 3, midY, "", 0, 0);
        // Under the arrow, on the empty belt below the boxes: the label has
        // the width to be read instead of the 46pt slot between two boxes.
        const label = String(diagram.arrows[index] || "").trim();
        if (label) {
          // Width is bounded by the arrow spacing (box + gap): a wider label
          // runs into its neighbour and gets cut at the page edge.
          const lines = wrap(label, 7, 96).slice(0, 3);
          const centreX = x + boxW + gap / 2;
          let labelY = y - 14;
          for (const line of lines) {
            ops.push(centered(line, 7, centreX - 48, 96, labelY, false, "0.45 0.48 0.52"));
            labelY -= 9;
          }
          lowest = Math.min(lowest, labelY + 9 - 14);
        }
      }
      x += boxW + gap;
    });
  } else {
    const boxW = 300;
    // Shorter steps leave room for the explanation under the flow, which the
    // page needs more than it needs a taller box.
    const boxH = 46;
    const gap = 30;
    const x = (PAGE_W - boxW) / 2;
    let y = PAGE_H - 200 - boxH;
    boxes.forEach((box, index) => {
      ops.push(`q 0.965 0.97 0.98 rg ${x} ${y} ${boxW} ${boxH} re f Q`);
      ops.push(`q 0.80 0.82 0.86 RG 1 w ${x} ${y} ${boxW} ${boxH} re S Q`);
      ops.push(centered(box.label, 10, x, boxW, y + boxH / 2 + 3, true, labelColor));
      ops.push(pdfLine(String(index + 1), 8.5, x, y + boxH + 9, true, "0.55 0.59 0.66"));
      if (box.detail) ops.push(centered(box.detail, 7.5, x, boxW, y + 12, false, detailColor));
      if (index < n - 1) {
        const cx = x + boxW / 2;
        arrow(cx, y - 3, cx, y - gap + 4, "", 0, 0, 0);
        const label = String(diagram.arrows[index] || "").trim();
        if (label) {
          const lines = wrap(label, 7, 150).slice(0, 2);
          let labelY = y - gap / 2 + (lines.length > 1 ? 4 : 0);
          for (const line of lines) {
            ops.push(pdfLine(line, 7, cx + 10, labelY, false, "0.45 0.48 0.52"));
            labelY -= 9;
          }
        }
      }
      y -= boxH + gap;
      lowest = Math.min(lowest, y + boxH + gap - 30);
    });
  }

  // The explanation, under the flow. This is what turns a box diagram into a
  // one-pager that answers "why this shape", instead of a shape alone.
  if (diagram.notes?.length > 0) {
    let noteY = lowest - 26;
    const room = noteY - MARGIN - 12;
    if (room > 26) {
      ops.push(pdfLine("What this means", 9.5, MARGIN, noteY, true, labelColor));
      noteY -= 16;
      for (const note of diagram.notes) {
        const lines = wrap(note, 8.5, PAGE_W - MARGIN * 2 - 12).slice(0, 4);
        lines.forEach((line, index) => {
          if (noteY < MARGIN + 8) return;
          // Continuation lines align with the first word, not with the bullet.
          const text = index === 0 ? `• ${line}` : line;
          ops.push(pdfLine(text, 8.5, MARGIN + (index === 0 ? 4 : 16), noteY, false, "0.30 0.33 0.38"));
          noteY -= 12;
        });
        noteY -= 4;
      }
    }
  }
  return ops.join("\n");
}

function buildPdf(doc) {
  const diagram = doc.diagram ? diagramOps(doc) : "";
  // When a diagram page exists, it carries the title; text pages continue the
  // document without repeating it.
  const pages = layoutPdf(doc, { skipHeader: Boolean(diagram) });
  const pageContents = [];
  if (diagram) pageContents.push(diagram);
  pages.forEach((lines, index) => {
    const pageNumber = index + (diagram ? 2 : 1);
    const total = pages.length + (diagram ? 1 : 0);
    const parts = [];
    for (const line of lines) {
      parts.push(
        `BT /${line.bold ? "F2" : "F1"} ${line.size} Tf ${line.color} rg ` +
          `1 0 0 1 ${line.x} ${line.y} Tm (${pdfText(line.text)}) Tj ET`,
      );
    }
    if (total > 1) {
      parts.push(
        `BT /F1 9 0.6 0.62 0.66 rg 1 0 0 1 ${MARGIN} 30 Tm (${pageNumber} / ${total}) Tj ET`,
      );
    }
    pageContents.push(parts.join("\n"));
  });
  if (pageContents.length === 0) pageContents.push("");

  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length; // object numbers start at 1
  };

  const catalog = add(""); // filled in once the page ids are known
  const pageTree = add("");

  const fontRegular = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontBold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  const pageIds = [];
  pageContents.forEach((stream) => {
    const pageId = objects.length + 1;
    pageIds.push(pageId);
    add(
      `<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> ` +
        `/Contents ${pageId + 1} 0 R >>`,
    );
    add(`<< /Length ${latin1(stream).length} >>\nstream\n${stream}\nendstream`);
  });

  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pageTree} 0 R >>`;
  objects[pageTree - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  // Header, bodies, xref, trailer.
  const header = latin1(`%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n`);
  const chunks = [header];
  let length = header.length;
  const offsets = [0];
  objects.forEach((body, index) => {
    const text = latin1(`${index + 1} 0 obj\n${body}\nendobj\n`);
    offsets.push(length);
    chunks.push(text);
    length += text.length;
  });

  const startxref = length;
  const xref = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n"];
  for (let index = 1; index <= objects.length; index += 1) {
    xref.push(`${String(offsets[index]).padStart(10, "0")} 00000 n \n`);
  }
  xref.push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${startxref}\n%%EOF\n`);
  const tail = latin1(xref.join(""));
  chunks.push(tail);
  length += tail.length;

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/* ------------------------------------------------------------------ exported */

export function buildDocument(args) {
  const doc = documentOutline(args);
  const bytes =
    doc.format === "pptx" ? buildPptx(doc) : doc.format === "docx" ? buildDocx(doc) : buildPdf(doc);
  return { bytes, contentType: CONTENT_TYPES[doc.format], extension: doc.format, title: doc.title };
}
