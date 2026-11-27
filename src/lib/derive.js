/**
 * Turning the user's own values into a string.
 *
 * A portal asks for "the last 4 characters of the NRIC followed by the date of
 * birth in ddmmyyyy". That has one correct answer, so the server computes it:
 * the model has refused this exact request once and silently dropped a digit on
 * another run.
 *
 * The rules are deliberately small and explicit. Every format here is a format
 * a portal actually prints; anything else returns null and the model answers,
 * rather than a helper guessing at a rule it did not understand.
 */

const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10,
  november: 11, nov: 11, december: 12, dec: 12,
};

const DATE_FORMATS = ["ddmmyyyy", "ddmmyy", "yyyymmdd", "mmddyyyy"];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };

const pad = (value) => String(value).padStart(2, "0");

/** Parse "18th August 1985", "18 aug 1985", "18/08/1985", "1985-08-18". */
export function parseBirthDate(text) {
  const words = /(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?\s+(\d{4})/i.exec(text);
  if (words) {
    const month = MONTHS[words[2].toLowerCase()];
    const day = Number(words[1]);
    const year = Number(words[3]);
    if (month && day >= 1 && day <= 31) return { day, month, year };
  }
  const ymd = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(text);
  if (ymd) {
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { day, month, year: Number(ymd[1]) };
    }
  }
  const numeric = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(text);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { day, month, year: Number(numeric[3]) };
    }
  }
  return null;
}

/** The date in the format the portal asked for. */
export function formatBirthDate(date, format) {
  const dd = pad(date.day);
  const mm = pad(date.month);
  const yyyy = String(date.year);
  switch (format) {
    case "ddmmyyyy":
      return `${dd}${mm}${yyyy}`;
    case "ddmmyy":
      return `${dd}${mm}${yyyy.slice(-2)}`;
    case "yyyymmdd":
      return `${yyyy}${mm}${dd}`;
    case "mmddyyyy":
      return `${mm}${dd}${yyyy}`;
    default:
      return null;
  }
}

/** "last 4", "last four", "final 3". */
function takeCount(text) {
  const match = /\b(?:last|final)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight)\b/i.exec(text);
  if (!match) return null;
  const value = NUMBER_WORDS[match[1].toLowerCase()] ?? Number(match[1]);
  return value >= 1 && value <= 12 ? value : null;
}

/** The identifier: the token after "NRIC"/"passport" if there is one. */
function findIdentifier(text, count) {
  const named = /\b(?:nric|fin|passport|passport number)\b[^\n]{0,24}?\b([A-Z0-9]{6,12})\b/i.exec(text);
  if (named && /[A-Z]/i.test(named[1]) && /\d/.test(named[1])) return named[1];
  const candidates = [...text.matchAll(/\b([A-Z0-9]{6,12})\b/gi)]
    .map((match) => match[1])
    .filter((value) => value.length > count)
    // A date, a year or a word in capitals is not an identifier.
    .filter((value) => /[A-Z]/i.test(value) && /\d/.test(value))
    .filter((value) => !/^\d{6,8}$/.test(value));
  return candidates[0] || null;
}

/**
 * The derivation, or null.
 *
 * Requires all four parts to be present and explicit: how many characters, an
 * identifier, a date of birth, and the date format. A vague question gets
 * nothing attached to it.
 */
export function deriveFrom(text) {
  const question = String(text || "");
  if (!question.trim()) return null;

  // No "code" keyword is required: a portal often just says "enter the last 4
  // characters ... followed by the date". The four structural parts below are
  // the real test.
  const looksLikeId = /\b(nric|fin|passport|identity|id)\b/i.test(question);
  const looksLikeBirth = /\b(date of birth|birthday|dob)\b/i.test(question);
  if (!looksLikeBirth || !looksLikeId) return null;

  const count = takeCount(question);
  if (!count) return null;

  const format = DATE_FORMATS.find((name) => new RegExp(`\\b${name}\\b`, "i").test(question));
  if (!format) return null;

  const id = findIdentifier(question, count);
  if (!id) return null;

  const date = parseBirthDate(question);
  if (!date) return null;

  const suffix = id.slice(-count).toUpperCase();
  const dateString = formatBirthDate(date, format);
  if (!suffix || !dateString) return null;

  return {
    code: `${suffix}${dateString}`,
    suffix,
    dateString,
    format,
    count,
    id,
    date,
  };
}

/** The fact handed to the model when the message asks for more than the code. */
export const derivationNote = (result) =>
  result
    ? `Computed from the values in this message: the last ${result.count} characters of ${result.id} are ` +
      `${result.suffix}, the date of birth as ${result.format} is ${result.dateString}, so the access string ` +
      `is ${result.code}.`
    : "";

/** The whole answer, when the code is all that was asked for. */
export const derivationAnswer = (result) =>
  [
    `The access code is **${result.code}**.`,
    "",
    `Last ${result.count} characters of ${result.id}: ${result.suffix}. Date of birth ${pad(result.date.day)}/${pad(result.date.month)}/${result.date.year} as ${result.format}: ${result.dateString}.`,
    "",
    "That is personal data, so keep it out of shared threads.",
  ].join("\n");

/**
 * Is the message only this request? Then it can be answered without a model.
 *
 * A second question, a request to explain, or a long prompt means the turn has
 * more to do, and the model gets the computed value as a fact instead.
 */
export function isStandaloneDerivation(question) {
  const text = String(question || "");
  if (text.length > 400) return false;
  if ((text.match(/\?/g) || []).length > 1) return false;
  if (/\b(also|then|explain|summar|why|when|compare|remind|draft|write|email)\b/i.test(text)) return false;
  return true;
}
