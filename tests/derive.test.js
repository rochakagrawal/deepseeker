import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  derivationAnswer,
  deriveFrom,
  formatBirthDate,
  isStandaloneDerivation,
  parseBirthDate,
} from "../src/lib/derive.js";

// The same question once refused and once dropped a digit. Anything with one
// correct answer is computed here, for every format a portal actually prints.

const base = `calculate this for shagun, her nric is S8584581J and birthday is 18th august 1985.
To access the bill, enter last 4 alpha-numeric of patient's NRIC followed by the date of birth in FORMAT.`;

test("the four date formats portals print", () => {
  assert.equal(deriveFrom(base.replace("FORMAT", "ddmmyyyy")).code, "581J18081985");
  assert.equal(deriveFrom(base.replace("FORMAT", "ddmmyy")).code, "581J180885");
  assert.equal(deriveFrom(base.replace("FORMAT", "yyyymmdd")).code, "581J19850818");
  assert.equal(deriveFrom(base.replace("FORMAT", "mmddyyyy")).code, "581J08181985");
});

test("the length of the suffix is read from the question", () => {
  const three = base.replace("last 4", "last 3").replace("FORMAT", "ddmmyyyy");
  assert.equal(deriveFrom(three).code, "81J18081985");
  const six = base.replace("last 4", "last six").replace("FORMAT", "ddmmyyyy");
  assert.equal(deriveFrom(six).code, "84581J18081985");
});

test("a passport number works the same way", () => {
  const passport = `My passport is E12345678, date of birth 1 September 1990.
    The portal wants the last 5 characters followed by the date in yyyymmdd.`;
  assert.equal(deriveFrom(passport).code, "4567819900901");
});

test("dates in words, numbers and ISO", () => {
  assert.deepEqual(parseBirthDate("18th August 1985"), { day: 18, month: 8, year: 1985 });
  assert.deepEqual(parseBirthDate("18/08/1985"), { day: 18, month: 8, year: 1985 });
  assert.deepEqual(parseBirthDate("1985-08-18"), { day: 18, month: 8, year: 1985 });
  assert.equal(formatBirthDate({ day: 1, month: 9, year: 1990 }, "ddmmyy"), "010990");
});

test("nothing is derived unless every part is explicit", () => {
  // No format named.
  assert.equal(deriveFrom(base.replace(" in FORMAT", "")), null);
  // No date of birth.
  assert.equal(deriveFrom("last 4 of my NRIC S8584581J, what is it?"), null);
  // No identifier.
  assert.equal(deriveFrom("last 4 characters followed by 18 August 1985 in ddmmyyyy"), null);
  // An unrelated question.
  assert.equal(deriveFrom("what is the capital of Australia?"), null);
});

test("a standalone request can skip the model; a mixed one cannot", () => {
  assert.equal(isStandaloneDerivation(base.replace("FORMAT", "ddmmyyyy")), true);
  assert.equal(
    isStandaloneDerivation(`${base.replace("FORMAT", "ddmmyyyy")} Also explain what the bill covers.`),
    false
  );
  // Two questions means there is more to answer.
  assert.equal(isStandaloneDerivation("code? and what is the bill for?"), false);
});

test("the deterministic answer states the code and the rule", () => {
  const result = deriveFrom(base.replace("FORMAT", "ddmmyyyy"));
  const answer = derivationAnswer(result);
  assert.match(answer, /581J18081985/);
  assert.match(answer, /Last 4 characters of S8584581J: 581J/);
  assert.match(answer, /personal data/);
});

test("the bridge answers a pure derivation without a model call", () => {
  const source = readFileSync(new URL("../src/anthropic.js", import.meta.url), "utf8");
  assert.match(source, /const derived = deriveFrom\(ownQuestion\)/);
  assert.match(source, /isStandaloneDerivation\(ownQuestion\)/);
  assert.match(source, /return sseText\(h, derivationAnswer\(derived\)\)/);
});
