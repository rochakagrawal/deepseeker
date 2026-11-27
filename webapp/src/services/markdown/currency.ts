/**
 * Keep money out of the maths parser.
 *
 * Inline maths is written `$...$`, and so is a price. A line like
 * "$122,560.50 of the $516,393.29 shown" therefore opened a maths span and
 * swallowed the words: the spaces vanish, the letters go italic, and the bold
 * around a figure stops working. That is what made a money answer unreadable.
 *
 * This escapes the dollar signs of anything that looks like an amount, so the
 * rest of the line is ordinary markdown again. Real maths, which has no
 * thousands separators and no English words, is left alone.
 */

const CURRENCY_WORDS = /[a-z]{2,}/i;

/** Is the text between two dollars an amount rather than a formula? */
export const looksLikeCurrency = (span: string): boolean => {
  // 1,234 or 12,345.67: a thousands separator never appears in a formula.
  if (/\d,\d{3}/.test(span)) return true;
  // "of the", "shown", "plus": formulas do not contain English words with a
  // space in front of them.
  if (/\s/.test(span) && CURRENCY_WORDS.test(span)) return true;
  // A dollar pair that crosses a line break is a sentence, not an equation.
  if (span.includes("\n")) return true;
  return false;
};

/** Split out code, where a dollar sign is always literal. */
const segments = (text: string): { code: boolean; value: string }[] => {
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .filter((value) => value.length > 0)
    .map((value) => ({ code: value.startsWith("`"), value }));
};

export const escapeCurrencyDollars = (text: string): string => {
  if (!text.includes("$")) return text;
  return segments(text)
    .map(({ code, value }) => (code ? value : escapePlain(value)))
    .join("");
};

const escapePlain = (text: string): string => {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf("$", index);
    if (open < 0) {
      out += text.slice(index);
      break;
    }
    // Display maths $$...$$ is never currency.
    if (text[open + 1] === "$") {
      out += text.slice(index, open + 2);
      index = open + 2;
      continue;
    }
    const close = findClose(text, open + 1);
    if (close < 0) {
      out += text.slice(index);
      break;
    }
    const span = text.slice(open + 1, close);
    if (looksLikeCurrency(span)) {
      out += `${text.slice(index, open)}\\$${span}\\$`;
    } else {
      out += text.slice(index, close + 1);
    }
    index = close + 1;
  }
  return out;
};

/** The next single dollar, skipping $$ pairs. */
const findClose = (text: string, from: number): number => {
  let at = from;
  while (at < text.length) {
    const found = text.indexOf("$", at);
    if (found < 0) return -1;
    if (text[found + 1] === "$") {
      at = found + 2;
      continue;
    }
    return found;
  }
  return -1;
};
