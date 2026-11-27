import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Parity for the stepped engine (M1).
 *
 * The same turn is run twice against a scripted network — once by the
 * one-invocation engine, once by the state machine — and the two must produce
 * the same streamed text, the same stored row and the same model calls.
 *
 * The row is compared with timestamps removed and the `_Answered in …_` footer
 * normalised, because both legitimately differ there.
 */
const here = fileURLToPath(new URL(".", import.meta.url));

const run = (script, args = []) =>
  spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--experimental-loader",
      `${here}ts-loader.mjs`,
      `${here}harness/${script}`,
      ...args,
    ],
    { encoding: "utf8", timeout: 120_000 }
  );

test("the stepped engine answers exactly like the one-invocation engine (20 Nov)", () => {
  const result = run("compare.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  assert.match(out, /PARITY OK/);
  // Every named scenario must have run, not just the easy ones.
  for (const name of [
    "plain",
    "reasoning",
    "search-round",
    "routed-research",
    "tool-error",
    "two-calls",
    "length-continuation",
    "fast",
    "six-tools",
    "twenty-tools",
  ]) {
    assert.match(out, new RegExp(`ok\\s+${name} `));
  }
});

test("a 6-tool turn runs across at least 6 invocations, and 20 tools stay under 2 calls each (20 Nov)", () => {
  const result = run("steps-run.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);

  // M2: one alarm per step of a 6-tool turn, with the same answer and row.
  const six = JSON.parse(out.split("\n").find((line) => line.includes('"name":"six-tools"')));
  assert.ok(six.invocations >= 6, `6-tool turn used ${six.invocations} invocations`);
  assert.equal(six.sameText, true);
  assert.equal(six.sameRow, true);

  // M3: one tool call per alarm, so no alarm makes more than two network calls.
  const twenty = JSON.parse(out.split("\n").find((line) => line.includes('"name":"twenty-tools"')));
  assert.ok(twenty.invocations >= 20, `20-tool turn used ${twenty.invocations} invocations`);
  assert.ok(
    twenty.maxNetworkPerInvocation <= 2,
    `an alarm made ${twenty.maxNetworkPerInvocation} network calls`
  );
  assert.equal(twenty.sameText, true);
  assert.equal(twenty.sameRow, true);

  // 60 tool calls: more than one invocation's 42-subrequest ceiling, which is
  // the case the whole machine exists for. There is no single-invocation
  // baseline for it — the old path is stopped by its own guard — so the test
  // is completion, call count and the per-alarm ceiling.
  const sixty = JSON.parse(out.split("\n").find((line) => line.includes('"name":"sixty-tools"')));
  assert.ok(sixty.invocations >= 60, `60-tool turn used ${sixty.invocations} invocations`);
  assert.ok(sixty.totalNetwork >= 60, `60-tool turn made ${sixty.totalNetwork} network calls`);
  assert.ok(
    sixty.maxNetworkPerInvocation <= 2,
    `an alarm made ${sixty.maxNetworkPerInvocation} network calls`
  );
});

test("a stepped turn is not bounded by one invocation's 150 s (20 Nov)", () => {
  const machine = readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8");
  // The 150 s in limits.js exists because one invocation cannot outlive its
  // budget. A stepped turn can, so it uses the soft deadline instead — and the
  // tool-time guard has to move with it, or the turn still stops at 120 s.
  assert.match(machine, /export const STEPPED_DEADLINE_MS = 30 \* 60 \* 1000/);
  assert.match(machine, /io\.stepped === true \? Math\.min\(turn\.plan\.deadlineMs, STEPPED_DEADLINE_MS\) : turnLimits\.turnMs/);
  assert.match(machine, /toolMs: io\.stepped === true \? plan\.deadlineMs : state\.turnLimits\.toolMs/);
});

test("the Durable Object drives one step per alarm and survives an eviction (20 Nov)", () => {
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  // The mode is re-derived from storage: an alarm can arrive at a new instance.
  assert.match(engine, /this\.stepped \|\| \(await this\.state\.storage\.get\("stepmeta"\)\)/);
  assert.match(engine, /await this\.saveStepState\(state\)/);
  assert.match(engine, /await this\.state\.storage\.setAlarm\(Date\.now\(\) \+ 50\)/);
  // Frames are persisted in parts, so a reconnect on a new instance still has
  // the answer that already streamed.
  assert.match(engine, /await this\.persistNewFrames\(\)/);
  assert.match(engine, /await this\.hydrateFrames\(\)/);
  // Per-request opt-in, and a deployment-wide switch that is not a deploy.
  // Since M5 there is one engine: every request goes to the stepped path.
  assert.match(engine, /stepped: true,\s*\n\s*\.\.\.\(body\.stepUnit === "call"/);
});

test("a retried alarm cannot stream the answer twice, and a finished turn frees its frames (20 Nov)", () => {
  const result = run("room-check.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  // Two uncommitted frames from a crashed attempt are dropped, not re-appended.
  assert.match(out, /after-retry=3/);
  // A new instance still has the frames that were committed.
  assert.match(out, /hydrated=3/);
  assert.match(out, /cleared=yes/);
  // A body with images is megabytes: it is chunked, not stored as one value.
  assert.match(out, /body-roundtrip=true/);
  assert.match(out, /body-cleared=yes/);
});

test("a step keeps the socket warm and starts from committed frames (20 Nov)", () => {
  const engine = (readFileSync(new URL("../src/index.js", import.meta.url), "utf8") + readFileSync(new URL("../src/stepped.js", import.meta.url), "utf8"));
  assert.match(engine, /await this\.restoreFrames\(\)/);
  // The next alarm is armed before the work, so a killed invocation retries.
  assert.match(engine, /await this\.state\.storage\.setAlarm\(Date\.now\(\) \+ 90_000\)/);
  assert.match(engine, /await this\.state\.storage\.deleteAlarm\(\)/);
  assert.match(engine, /this\.push\(": ping\\n\\n"\), 15000\)/);
  assert.match(engine, /if \(!this\.listening\) await this\.clearFrames\(\)/);
  assert.match(engine, /if \(self\.finished\) self\.state\.waitUntil\(self\.clearFrames\(\)\)/);
});

test("Stop aborts the step that is running, not the one after it (20 Nov)", () => {
  const engine = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  // A stepped turn runs one model call per alarm; polling the turn row only at
  // the start of an alarm would let the answer finish and save after a Stop.
  assert.match(engine, /const controller = new AbortController\(\);/);
  assert.match(engine, /signal: controller\.signal/);
  assert.match(engine, /SELECT status FROM turn_log WHERE id = \?/);
  assert.match(engine, /if \(row\?\.status === "stopped"\) controller\.abort\(\)/);
  assert.match(engine, /clearInterval\(stopWatch\)/);
});

test("an ordinary turn may issue four tool calls in one round (20 Nov)", () => {
  const result = run("round-cap.mjs");
  const out = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 0, out);
  // It used to be two: the router's own lookup plus four from one reply.
  assert.match(out, /tools=5/);
  assert.match(out, /done=true/);
});

test("a continuation never duplicates the answer", async () => {
  const { mergeContinuation } = await import("../src/stepped.js");
  const partial = "The ones you missed are the quiet ones: blood pressure, blood sugar.";
  // A model restart: the new text begins with the partial's opening.
  assert.equal(mergeContinuation(partial, `${partial} Liver fat improves.`), `${partial} Liver fat improves.`);
  // A genuine continuation with an overlap.
  assert.equal(mergeContinuation("The first half. The second", " The second half."), "The first half. The second half.");
  // A clean continuation is simply joined.
  assert.equal(mergeContinuation("Start.", " More."), "Start. More.");
});
