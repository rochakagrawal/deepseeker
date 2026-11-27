import test from "node:test";
import assert from "node:assert/strict";
import { executeTool, flightProgress, toolCost } from "../src/mcp.js";

/**
 * A flight answer is read like a boarding card: what it is, where it is, how
 * high and how fast, then times and gates. No feed names, no diagnostics, no
 * aircraft registration, and never a "landed" row from yesterday passed off as
 * tonight's flight.
 */

const nowSeconds = () => Math.floor(Date.now() / 1000);

const adsbdbRoute = {
  response: {
    flightroute: {
      callsign: "UAE354",
      callsign_iata: "EK354",
      airline: { name: "Emirates" },
      origin: { iata_code: "DXB", name: "Dubai International Airport", latitude: 25.2528, longitude: 55.3644 },
      destination: { iata_code: "SIN", name: "Singapore Changi Airport", latitude: 1.35019, longitude: 103.994 },
    },
  },
};

const asJson = (body) => ({ ok: true, json: async () => body });

const withFetch = async (handler, run) => {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
};

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());

const airlabsRow = (overrides = {}) => ({
  response: {
    flight_iata: "EK354",
    status: "scheduled",
    dep_iata: "DXB",
    dep_time: `${today()} 03:15`,
    dep_terminal: "3",
    dep_gate: "C11",
    arr_iata: "SIN",
    arr_time: `${today()} 14:50`,
    arr_terminal: "1",
    ...overrides,
  },
});

const network = ({ adsb = [], airlabs = null } = {}) => {
  const seen = [];
  const handler = async (url) => {
    const text = String(url);
    seen.push(text);
    if (text.includes("api.adsbdb.com")) return asJson(adsbdbRoute);
    if (text.includes("api.adsb.lol")) return asJson({ ac: adsb, total: adsb.length });
    if (text.includes("airlabs.co")) return airlabs ? asJson(airlabs) : asJson({ response: null });
    throw new Error(`unexpected fetch: ${text}`);
  };
  return { handler, seen };
};

const airborne = {
  flight: "UAE354 ",
  r: "A6-EVK",
  t: "B77W",
  alt_baro: 33000,
  gs: 480,
  track: 120,
  lat: 12.5,
  lon: 88.2,
  seen: 5,
};

test("an airborne flight reads as position, altitude, speed, times and gates", async () => {
  const { handler } = network({ adsb: [airborne], airlabs: airlabsRow() });
  const output = await withFetch(handler, () =>
    executeTool({ AIRLABS_KEY: "test" }, "flight", { flight: "EK354" })
  );
  assert.match(output, /^FLIGHTBLOCK:\{/m);
  assert.match(output, /EK354 · DXB → SIN/);
  assert.match(output, /In the air\./);
  assert.match(output, /33,000 ft · 480 kt · heading 120°/);
  assert.match(output, /Position 12\.50, 88\.20 · fix 5s old/);
  assert.match(output, /Scheduled departure 03:15 · T3 gate C11/);
  assert.match(output, /Scheduled arrival 14:50 · T1/);
  // Nothing about feeds, sources, registration or callsigns.
  assert.doesNotMatch(output, /adsb\.lol|OpenSky|AirLabs|Aviationstack/);
  assert.doesNotMatch(output, /A6-EVK|B77W|Callsign/);
  assert.doesNotMatch(output, /do not|never|call it|report it/);
});

test("AirLabs' position is used when there is no ADS-B fix", async () => {
  const row = airlabsRow({
    status: "en-route",
    lat: 17.5,
    lng: 78.2,
    alt: 10668,
    speed: 880,
    dir: 105,
    updated: nowSeconds() - 40,
  });
  const { handler } = network({ adsb: [], airlabs: row });
  const output = await withFetch(handler, () =>
    executeTool({ AIRLABS_KEY: "test" }, "flight", { flight: "EK354" })
  );
  assert.match(output, /In the air\./);
  assert.match(output, /35,000 ft · 475 kt · heading 105°/);
  assert.match(output, /Position 17\.50, 78\.20 · fix 4\ds old/);
  assert.match(output, /MAPBLOCK:/);
});

test("a scheduled flight says Scheduled and shows the times", async () => {
  const { handler } = network({ adsb: [], airlabs: airlabsRow() });
  const output = await withFetch(handler, () =>
    executeTool({ AIRLABS_KEY: "test" }, "flight", { flight: "EK354" })
  );
  assert.match(output, /EK354 · DXB → SIN/);
  assert.match(output, /Scheduled\./);
  assert.doesNotMatch(output, /No live position/);
  assert.match(output, /Scheduled departure 03:15 · T3 gate C11/);
  assert.match(output, /Scheduled arrival 14:50 · T1/);
  // The provider's status field is not repeated: it belongs to the rotation.
  assert.doesNotMatch(output, /landed|scheduled\b.*status|status scheduled/);
  assert.doesNotMatch(output, /Feed check|feeds lack|may not be operating/);
  assert.doesNotMatch(output, /MAPBLOCK:/);
});

test("a stale fix is not drawn on a map", async () => {
  const stale = { ...airborne, seen: 300 };
  const { handler } = network({ adsb: [stale], airlabs: airlabsRow() });
  const output = await withFetch(handler, () =>
    executeTool({ AIRLABS_KEY: "test" }, "flight", { flight: "EK354" })
  );
  assert.match(output, /fix 300s old/);
  assert.doesNotMatch(output, /MAPBLOCK:/);
});

test("no position and no timetable still names the route", async () => {
  const { handler } = network({ adsb: [] });
  const output = await withFetch(handler, () => executeTool({}, "flight", { flight: "EK354" }));
  assert.match(output, /EK354 · DXB → SIN/);
  assert.match(output, /No live position right now\./);
});

test("an unknown number is not dressed up as a flight", async () => {
  const handler = async (url) => {
    const text = String(url);
    if (text.includes("api.adsbdb.com")) return asJson({ response: {} });
    if (text.includes("api.adsb.lol")) return asJson({ ac: [] });
    if (text.includes("airlabs.co")) return asJson({ response: null });
    throw new Error(`unexpected fetch: ${text}`);
  };
  const output = await withFetch(handler, () => executeTool({}, "flight", { flight: "ZZ9999" }));
  assert.match(output, /No flight found for ZZ9999/);
});

test("the arrival estimate is derived from the measured position", () => {
  const progress = flightProgress({
    found: true,
    lat: 12.5,
    lon: 88.2,
    speed: 480,
    callsign: "EK354",
    route: { destination: "SIN", destinationLat: 1.35019, destinationLon: 103.994, destinationName: "Singapore" },
  });
  assert.ok(progress.remainingNm > 500 && progress.remainingNm < 2500);
  assert.ok(progress.remainingMinutes > 60);
  assert.match(progress.map, /^MAPBLOCK:/);
  // The map line is data, not an instruction to the writer.
  assert.doesNotMatch(progress.map, /do not|automatically/);
});

test("a flight call is budgeted as two lookups", () => {
  assert.equal(toolCost("flight"), 2);
});

test("a pasted questionnaire never routes to flight", async () => {
  const { readFileSync } = await import("node:fs");
  const stepped = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  const policy = readFileSync(new URL("../src/lib/policy.js", import.meta.url), "utf8");
  // The rule moved into the policy when the engine stopped being a second
  // authority: a form is checked before flight evidence, and the engine may not
  // override a verdict any more.
  assert.match(policy, /!\["form", "action", "follow_up"\]\.includes\(intent\.intent\)/);
  assert.match(policy, /if \(intent\.intent === "form"\)/);
  assert.doesNotMatch(stepped, /routed\s*=\s*\{\s*tool:/);
  const formStart = policy.indexOf('if (intent.intent === "form")');
  const evidenceStart = policy.indexOf("const flight = flightIntent(text)");
  assert.ok(evidenceStart > 0 && evidenceStart < formStart, "evidence must not outrank a form");
});
