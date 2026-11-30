import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

/**
 * The JSON inside a ```flow / ```place / ```hours fence is written by a model,
 * so it has edges: a trailing comma, a sentence before it, a brace inside a
 * string. A strict parse turns those into a raw code block — the "unreadable
 * diagram" a reader reported. The parser is forgiving on purpose.
 */
test("card JSON tolerates the edges a model writes (21 Nov)", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/card-json.mjs`,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /^plain=x/m);
  assert.match(out, /^trailing=x/m);
  assert.match(out, /^wrapped=x/m);
  assert.match(out, /^bracesInString=a \} b/m);
  // Genuinely broken stays broken: it falls back, never guesses.
  assert.match(out, /^broken=null/m);
});

test("place images preserve portrait/headshot aspect ratio instead of cropping", () => {
  const css = readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf(".ds-place-image {"), css.indexOf(".ds-place-body"));
  assert.match(block, /aspect-ratio: auto/);
  assert.match(block, /object-fit: contain/);
  assert.doesNotMatch(block, /aspect-ratio: 16 \/ 9/);
});

test("every card uses the forgiving parser (21 Nov)", async () => {
  const { readFileSync } = await import("node:fs");
  for (const name of ["PlaceCard", "HoursCard", "FlowCard"]) {
    const source = readFileSync(
      new URL(`../webapp/src/components/markdown/${name}.tsx`, import.meta.url),
      "utf8"
    );
    assert.match(source, /readCardJson\(value\)/, `${name} does not use readCardJson`);
    assert.doesNotMatch(source, /JSON\.parse\(String\(value/, `${name} still parses strictly`);
  }
});

test("a semicolon in a Mermaid message does not blank the diagram", () => {
  // Measured: "sequenceDiagram … Finished (encrypted; both sides …)" failed to
  // parse, and the answer showed "Mermaid rendering failed" instead of a
  // diagram. Mermaid treats ; as a statement separator.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["--experimental-transform-types", "--experimental-loader", `${here}ts-loader.mjs`, `${here}harness/mermaid-sanitize.mjs`],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /^message=clean/m);
  assert.match(out, /^arrow=kept/m);
  assert.match(out, /^other=kept/m);
  assert.match(out, /^untouched=true/m);
  assert.match(out, /^image=true/m);
});

test("a diagram downloads as PNG and PDF on the device", () => {
  // The Mermaid SVG is already in the browser, so the export is local. The PDF
  // is written by hand: one page, one JPEG, fitted to A4.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["--experimental-transform-types", "--experimental-loader", `${here}ts-loader.mjs`, `${here}harness/diagram-export.mjs`],
    { encoding: "utf8", timeout: 60_000 }
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /^jpeg=800x600/m);
  assert.match(out, /^header=ok/m);
  assert.match(out, /^width=ok/m);
  assert.match(out, /^height=ok/m);
  assert.match(out, /^filter=ok/m);
  assert.match(out, /^pages=1/m);
  assert.match(out, /^landscape=yes/m);
  assert.match(out, /^xref=ok/m);
  assert.match(out, /^png=800x600/m);
  assert.match(out, /^bigScale=capped/m);
  assert.match(out, /^smallScale=three/m);
});

test("a two-column card never prints a label one letter per line", () => {
  // Measured in the narrow panel: a spec row was a flex line and the global
  // break-anywhere rule squeezed "Existence" to "Exi / ste / nc / e". The hard
  // rule is container-responsive cards: a real label column, and stacking when
  // the card itself is narrow.
  const css = readFileSync(new URL("../webapp/src/components/markdown/markdown.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.ds-spec-row \{[^}]*display:\s*flex/);
  assert.match(css, /\.ds-spec-row \{[^}]*display:\s*grid/);
  assert.match(css, /grid-template-columns:\s*minmax\(110px,\s*32%\)/);
  assert.match(css, /@container \(max-width:\s*520px\)/);
  assert.match(css, /\.ds-spec-row dt \{[^}]*overflow-wrap:\s*normal/);
  // Tables break long words only when needed, and scroll as a whole.
  assert.match(css, /\.ds-markdown th,\s*\n?\.ds-markdown td \{[^}]*overflow-wrap:\s*break-word/);
  assert.match(css, /\.markdown-table-wrapper \{[^}]*overflow-x:\s*auto/);
});

test("an infographic with four steps uses two rows, not four squeezed columns", () => {
  // Measured: four cards across 800px gave each 175px, which cut every title
  // (“1 · Where data i…”) and looked clipped at the right edge.
  const card = readFileSync(
    new URL("../webapp/src/components/markdown/InfographicCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(card, /data\.steps\.length <= 3 \? data\.steps\.length : 2/);
  assert.match(card, /const rows = Math\.ceil\(data\.steps\.length \/ columns\)/);
  // Titles get two lines on the wide layout instead of one ellipsised line.
  assert.match(card, /wrap\(step\.title, 15, stepWidth - 32, 2\)/);
  assert.match(card, /narrow \? y \+ 34 : y \+ 82/);
});

test("card JSON in a text fence is drawn, never printed", () => {
  // A model once wrapped the route JSON in a ```text block (or left the marker
  // line). The renderer now recognises the shape and draws the card.
  const here = fileURLToPath(new URL(".", import.meta.url));
  const result = spawnSync(
    process.execPath,
    ["--experimental-transform-types", "--experimental-loader", `${here}ts-loader.mjs`, `${here}harness/card-kind.mjs`],
    { encoding: "utf8", timeout: 60_000 },
  );
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /^transit=transit/m);
  assert.match(out, /^flight=flight/m);
  assert.match(out, /^chart=chart/m);
  assert.match(out, /^architecture=architecture/m);
  assert.match(out, /^plain=null/m);
  assert.match(out, /^marker=transit/m);
});
