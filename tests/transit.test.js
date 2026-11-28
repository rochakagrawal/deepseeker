import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lineCode, pickPlace } from "../src/mcp.js";
import { capProse, leadingCards } from "../src/stepped.js";

const mcp = readFileSync(new URL("../src/mcp.js", import.meta.url), "utf8");
const renderer = readFileSync(
  new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url),
  "utf8",
);
const card = readFileSync(
  new URL("../webapp/src/components/markdown/TransitCard.tsx", import.meta.url),
  "utf8",
);

test("a route is drawn from the tool's own legs, not from prose", () => {
  // The card is the answer. A model-drawn one appeared 0 times in 3 runs, and a
  // spec sheet is the wrong shape for a journey.
  assert.match(mcp, /TRANSITBLOCK:/);
  assert.match(mcp, /options: itineraries\.slice\(0, 3\)\.map/);
  assert.match(mcp, /legs: \(itinerary\?\.legs \|\| \[\]\)\.map/);
  // The app registers the fence and colours the lines by their network codes.
  assert.match(renderer, /'transit'/);
  assert.match(renderer, /transit: TransitCard/);
  assert.match(card, /EW: '#009645'/);
  assert.match(card, /NE: '#9900aa'/);
  assert.match(card, /DT: '#005ec4'/);
});

test("line names become the codes the network uses", () => {
  assert.equal(lineCode("East West Line", "SUBWAY"), "EW");
  assert.equal(lineCode("North South Line", "RAIL"), "NS");
  assert.equal(lineCode("Thomson-East Coast Line", "SUBWAY"), "TE");
  assert.equal(lineCode("Downtown Line", "SUBWAY"), "DT");
  // A short code already in the service string is kept.
  assert.equal(lineCode("NS", "SUBWAY"), "NS");
  // A bus gets a badge, not a rail colour.
  assert.equal(lineCode("12", "BUS"), "BUS");
});

test("a flight or a route opens the answer", () => {
  // Stored text and stream must agree on the order, or the card jumps to the
  // bottom on reload.
  const prefix = leadingCards({
    flightBlocks: ['{"flight":"AI2381"}'],
    transitBlocks: [],
  });
  assert.equal(prefix, '```flight\n{"flight":"AI2381"}\n```\n\n');
  const route = leadingCards({ flightBlocks: [], transitBlocks: ['{"from":"A"}'] });
  assert.match(route, /^```transit/);
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /state\.cardPrefix = prefix/);
  // The writer must be told the card exists, or it writes the answer twice.
  assert.match(stepped, /already drawn ABOVE your text/);
  assert.match(stepped, /Write at most 40 words/);
  assert.match(stepped, /Write at most 25 words/);
  assert.match(stepped, /`\$\{state\.cardPrefix \|\| ""\}\$\{answer\.text\}`/);
  // The prose brief tells the writer not to repeat the card.
  const blocks = readFileSync(new URL("../src/lib/blocks.js", import.meta.url), "utf8");
  assert.match(blocks, /Two sentences at most/);
});

test("OneMap's first hit is not always the place", () => {
  // Measured: "Changi Airport" became an aircraft flyover, so a rail journey
  // started at a flyover and took 72 minutes.
  const changi = [
    { SEARCHVAL: "CHANGI AIRPORT AIRCRAFT FLYOVER", LATITUDE: "1.36", LONGITUDE: "103.99" },
    { SEARCHVAL: "CHANGI AIRPORT MRT STATION", LATITUDE: "1.357", LONGITUDE: "103.988" },
    { SEARCHVAL: "CHANGI AIRPORT TERMINAL 3", LATITUDE: "1.356", LONGITUDE: "103.986" },
  ];
  assert.equal(pickPlace(changi, "Changi Airport").SEARCHVAL, "CHANGI AIRPORT MRT STATION");

  const marina = [
    { SEARCHVAL: "MARINA BAY CRUISE CENTRE SINGAPORE", LATITUDE: "1.27", LONGITUDE: "103.86" },
    { SEARCHVAL: "MARINA BAY MRT STATION", LATITUDE: "1.276", LONGITUDE: "103.854" },
  ];
  assert.equal(pickPlace(marina, "Marina Bay").SEARCHVAL, "MARINA BAY MRT STATION");

  // The bus terminal and the fire station both contain a good word; neither
  // is where a rail journey starts or ends.
  const mixed = [
    { SEARCHVAL: "CHANGI AIRPORT BUS TERMINAL 1", LATITUDE: "1.36", LONGITUDE: "103.99" },
    { SEARCHVAL: "MARINA BAY FIRE STATION", LATITUDE: "1.27", LONGITUDE: "103.86" },
  ];
  assert.equal(pickPlace(mixed, "Changi Airport").SEARCHVAL, "CHANGI AIRPORT BUS TERMINAL 1");
  assert.equal(pickPlace(mixed, "Marina Bay").SEARCHVAL, "MARINA BAY FIRE STATION");

  // A specific origin is honoured: asking for Terminal 1 does not silently
  // become the MRT station two terminals away.
  const terminal = [
    { SEARCHVAL: "CHANGI AIRPORT MRT STATION", LATITUDE: "1.357", LONGITUDE: "103.988" },
    { SEARCHVAL: "CHANGI AIRPORT TERMINAL 1", LATITUDE: "1.362", LONGITUDE: "103.989" },
  ];
  assert.equal(
    pickPlace(terminal, "Changi Airport Terminal 1").SEARCHVAL,
    "CHANGI AIRPORT TERMINAL 1",
  );

  // A place with no station still resolves to its own name.
  const flyer = [
    { SEARCHVAL: "SINGAPORE FLYER", LATITUDE: "1.289", LONGITUDE: "103.863" },
    { SEARCHVAL: "SINGAPORE FLYER CARPARK", LATITUDE: "1.29", LONGITUDE: "103.864" },
  ];
  assert.equal(pickPlace(flyer, "Singapore Flyer").SEARCHVAL, "SINGAPORE FLYER");
  // Nothing usable is nothing, not the first row.
  assert.equal(pickPlace([{ SEARCHVAL: "X" }], "X"), null);
});

test("the writer is not told Mermaid is missing when the app renders it", () => {
  // The brief said "There is no ```mermaid block in this client" for months,
  // which forced every diagram into the weaker flow card.
  const blocks = readFileSync(new URL("../src/lib/blocks.js", import.meta.url), "utf8");
  assert.doesNotMatch(blocks, /There is no ```mermaid/);
  assert.match(blocks, /```mermaid \(flowchart TD or LR\)/);
  const renderer = readFileSync(
    new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url),
    "utf8",
  );
  assert.match(renderer, /'mermaid'/);
});

test("the prose under a card is capped, deterministically", () => {
  // Measured: route answers ran 38–55 words against a 25-word budget, because
  // a word budget in a prompt is a request. The cap is the guarantee.
  const long = "Take the East West Line to Tanah Merah. Change to the city bound train. At City Hall change to the North South Line. Use exit A for the mall.";
  assert.equal(
    capProse(long, 2),
    "Take the East West Line to Tanah Merah. Change to the city bound train.",
  );
  // Fenced cards are not prose and are never trimmed.
  const withCard = '```flight\n{"flight":"AI2381"}\n```\n\nOne sentence. Two sentences. Three sentences.';
  const capped = capProse(withCard, 1);
  assert.match(capped, /```flight/);
  assert.equal(capped.split("\n\n").pop(), "One sentence.");
  // No limit, no change.
  assert.equal(capProse(long, 0), long);
});

test("an infographic is a designed SVG one-pager", () => {
  const renderer = readFileSync(
    new URL("../webapp/src/components/markdown/MarkdownAstRenderer.tsx", import.meta.url),
    "utf8",
  );
  const card = readFileSync(
    new URL("../webapp/src/components/markdown/InfographicCard.tsx", import.meta.url),
    "utf8",
  );
  const blocks = readFileSync(new URL("../src/lib/blocks.js", import.meta.url), "utf8");
  const policy = readFileSync(new URL("../src/lib/policy.js", import.meta.url), "utf8");
  assert.match(renderer, /infographic: InfographicCard/);
  assert.match(renderer, /'infographic'/);
  assert.match(card, /hero/);
  assert.match(card, /DiagramExportTools/);
  assert.match(card, /steps\.map/);
  assert.match(blocks, /```infographic/);
  // An infographic request gets the designed block, not a Mermaid flow.
  assert.match(policy, /wantsInfographic/);
});

test("image results become cards even when the writer forgets them", () => {
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  assert.match(stepped, /function collectPhotoBlocks/);
  assert.match(stepped, /name === "image_search" && entry\.ok/);
  assert.match(stepped, /state\.photoBlocks/);
  // Both card fences are appended when the answer lacks them.
  assert.match(stepped, /block\.lang/);
  assert.match(stepped, /const fence =/);
  // Verification runs after those appends: a photo turn whose cards came from
  // the engine was recorded as missing both, because the check ran first.
  const appended = stepped.indexOf("for (const block of state.photoBlocks");
  const verified = stepped.indexOf("deps.verifyAnswer(state.plan, answer.text)");
  assert.ok(appended > 0 && verified > 0, "both the append and the check must exist");
  assert.ok(
    verified > appended,
    "the answer must be verified after engine-supplied cards are appended",
  );
});
