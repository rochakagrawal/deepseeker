import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  escapeCurrencyDollars,
  looksLikeCurrency,
} from "../webapp/src/services/markdown/currency.ts";

// Money and inline maths use the same symbol. Treating an amount as a formula
// swallowed the words around it and turned "122,560.50 of the 516,393.29" into
// "122, 560.50ofthe516,393.29" in italics.

test("an amount is not a formula", () => {
  assert.equal(looksLikeCurrency("122,560.50 of the "), true);
  assert.equal(looksLikeCurrency("1,234"), true);
  assert.equal(looksLikeCurrency("516,393.29 shown"), true);
  assert.equal(looksLikeCurrency("x^2"), false);
  assert.equal(looksLikeCurrency("\\frac{a}{b}"), false);
  assert.equal(looksLikeCurrency("a + b"), false);
});

test("currency dollars are escaped, maths is left alone", () => {
  const money = "**Short answer:** the column is $122,560.50 of the $516,393.29 shown (about 24%).";
  const escaped = escapeCurrencyDollars(money);
  assert.match(escaped, /\\\$122,560\.50/);
  assert.match(escaped, /\\\$516,393\.29/);
  // The bold markers survive, which is what made the sentence unreadable.
  assert.match(escaped, /\*\*Short answer:\*\*/);

  assert.equal(escapeCurrencyDollars("$x^2$ and $\\frac{a}{b}$"), "$x^2$ and $\\frac{a}{b}$");
  assert.equal(escapeCurrencyDollars("$$\\int_0^1 x\\,dx$$"), "$$\\int_0^1 x\\,dx$$");
  assert.equal(escapeCurrencyDollars("run `echo $HOME` now"), "run `echo $HOME` now");
});

test("one amount and a later price do not start a runaway span", () => {
  const text = "It costs $1,204.50 today and $99.00 tomorrow.";
  const escaped = escapeCurrencyDollars(text);
  assert.equal((escaped.match(/\\\$/g) || []).length, 2);
});

test("the parser runs the guard before it reads math", () => {
  const parse = readFileSync(
    new URL("../webapp/src/services/markdown/parse.ts", import.meta.url),
    "utf8"
  );
  // The card-fence repair runs first, then the currency guard, both before maths.
  assert.match(parse, /const source = escapeCurrencyDollars\(normalizeCardFences\(input\)\)/);
  assert.match(parse, /fromMarkdown\(source, \{/);
  // Positions must slice the escaped string, or every link and reference that
  // reads the raw source points one character off.
  assert.match(parse, /source\.slice\(node\.position\?\.start\.offset/);
});
