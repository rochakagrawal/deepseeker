import { readFileSync } from "node:fs";
import { SCENARIOS, runScenario } from "./parity.mjs";

/**
 * The engine against its own frozen answers.
 *
 * `tests/harness/golden.json` was captured from the single-invocation engine
 * before it was deleted (M5). Every scenario in it must still produce the same
 * text, the same stored row and the same model calls.
 *
 * `sixty-tools` is deliberately absent: the old engine could not finish that
 * turn (its own 42-subrequest guard stopped it), so there is no behaviour to
 * preserve — the state machine's whole purpose is that turn.
 */
// Token totals are deliberately outside parity: the state machine adds every
// model round of a turn, where the old engine stored only the last one. With a
// tool round that is 20/10 against 10/5, and the new number is the one the
// provider actually billed.
// The sources list changed from bullets to numbers so an inline citation can
// point at it. It is chrome, not content, so both forms compare equal.
const normalizeSources = (text) =>
  String(text || "")
    .replace(/^(\d+)\. \[(https?:\/\/\S+)\]\(\2\)$/gm, "- $2")
    .replace(/^(\d+)\. (https?:\/\/\S+)$/gm, "- $2");

const withoutTokens = (row) => {
  if (!row) return row;
  const { prompt_tokens, response_tokens, messages, ...rest } = row;
  // `evidence` (which source answered, what was looked up) and `tools` (which
  // calls ran) are turn metadata. The frozen engine had no equivalent, and this
  // change deliberately moves a research call from the engine to the writer, so
  // the same evidence can come from a different named tool. Text, message
  // content and model calls stay inside the comparison. `id` is the same kind
  // of metadata: the turn's request id, stored so imported history can fetch
  // its trace (the frozen rows predate it).
  let cleaned = messages;
  if (typeof messages === "string") {
    try {
      cleaned = JSON.stringify(
        JSON.parse(messages).map(({ id, evidence, tools, answerState, ...message }) => ({
          ...message,
          ...(typeof message.content === "string"
            ? { content: normalizeSources(message.content) }
            : {}),
        }))
      );
    } catch {
      cleaned = messages;
    }
  }
  return { ...rest, messages: cleaned };
};

const golden = JSON.parse(
  readFileSync(new URL("./golden.json", import.meta.url), "utf8")
);

const only = process.argv[2];
let failures = 0;
let ran = 0;
for (const scenario of SCENARIOS) {
  if (only && scenario.name !== only) continue;
  // `sixty-tools` is not a parity case in either direction: the old engine and
  // the one-invocation driver both stop at the 42-subrequest guard, so their
  // shared failure would compare equal and prove nothing. The 60-tool turn is
  // measured in steps-run.mjs, which drives one alarm per step.
  // `sixty-tools` and `four-calls` are post-M5 behaviours (the old engine
  // capped a round at two calls and a turn at 48), so there is no golden to
  // match; they are measured in round-cap.mjs and steps-run.mjs instead.
  if (!golden[scenario.name] || scenario.name === "sixty-tools" || scenario.name === "four-calls") continue;
  ran += 1;
  const actual = await runScenario(scenario, "stepped", {
    stepUnit: process.argv[3] || "round",
  });
  const expected = golden[scenario.name];
  const same = {
    text: normalizeSources(actual.text) === normalizeSources(expected.text),
    row: JSON.stringify(withoutTokens(actual.row)) === JSON.stringify(withoutTokens(expected.row)),
    calls: JSON.stringify(actual.calls) === JSON.stringify(expected.calls),
  };
  const ok = same.text && same.row && same.calls;
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${scenario.name} ${JSON.stringify(same)}`);
  if (!same.text) {
    console.log("  expected:", JSON.stringify(expected.text.slice(0, 300)));
    console.log("  actual:  ", JSON.stringify(actual.text.slice(0, 300)));
  }
  if (!same.row) {
    console.log("  expected row:", JSON.stringify(expected.row).slice(0, 400));
    console.log("  actual row:  ", JSON.stringify(actual.row).slice(0, 400));
  }
  if (!same.calls) {
    console.log("  expected calls:", expected.calls.join(" | "));
    console.log("  actual calls:  ", actual.calls.join(" | "));
  }
}
console.log(failures === 0 ? `PARITY OK (${ran} scenarios)` : `${failures} scenario(s) differ`);
process.exit(failures === 0 ? 0 : 1);
