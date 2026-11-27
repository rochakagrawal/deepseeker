/**
 * Claim-level checks, deterministic.
 *
 * This does not judge meaning; it checks the one class of claim that can be
 * compared mechanically: a number or a year in the answer must appear in the
 * evidence. That catches invented figures, which is the most common failure.
 *
 * It deliberately reports "unsupported", not "false": a figure can be correct
 * and absent from the retrieved pages.
 */

const sizeOf = (unit, money) => {
  const value = String(unit || "").toLowerCase();
  if (value === "billion" || value === "bn") return 1e9;
  if (value === "million" || value === "mn") return 1e6;
  if (value === "trillion") return 1e12;
  // A bare "m" is million in money ("$60.9m") and metres elsewhere ("330 m").
  if (value === "m" && money) return 1e6;
  if (value === "k" && money) return 1e3;
  return 1;
};

/** 4.18 million · $60.9B · 330 m · 17% · 1,234 */
export function normaliseNumber(raw) {
  const text = String(raw || "").replace(/,/g, "").trim();
  const match = /(-?\d+(?:\.\d+)?)\s*([a-z%]*)/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] || "").toLowerCase();
  const money = /[$€£]/.test(text);
  const scaled = Math.round(value * sizeOf(unit, money) * 1e6) / 1e6;
  return { value: scaled, unit: unit === "percent" ? "%" : unit };
}

// Longest unit first: "metres" must not be read as "m".
const NUMBER =
  /[$€£]?\s?-?\d[\d,]*(?:\.\d+)?\s*(?:%|percent|million|billion|trillion|metres?|meters?|bn|mn|km|kg|feet|ft|m|k)?(?![a-zA-Z])/gi;

const labelBefore = (source, index) => {
  const prefix = source.slice(Math.max(0, index - 56), index);
  const words = prefix
    .replace(/[$€£0-9.,:;()[\]%]/g, " ")
    .split(/\s+/)
    .filter((word) => /^[a-z][a-z-]{1,}$/i.test(word));
  const label = words.slice(-3).join(" ").toLowerCase();
  return label.length >= 3 ? label : "";
};

/**
 * Numbers with a short label before them, e.g. "Height: 330 m" or
 * "revenue for 2024: $60.9 billion". The label is only used for contradiction
 * grouping, never for meaning.
 */
export function extractNumericClaims(text) {
  const source = String(text || "");
  const claims = [];
  let match = NUMBER.exec(source);
  while (match && claims.length < 40) {
    const value = normaliseNumber(match[0]);
    if (value) {
      const label = labelBefore(source, match.index);
      if (label) claims.push({ label, raw: match[0].trim(), value: value.value, unit: value.unit });
    }
    match = NUMBER.exec(source);
  }
  return claims;
}

const evidenceNumbers = (text) => {
  const values = [];
  let match = NUMBER.exec(String(text || ""));
  while (match) {
    const parsed = normaliseNumber(match[0]);
    if (parsed) values.push(parsed.value);
    match = NUMBER.exec(String(text || ""));
  }
  return values;
};

/**
 * Which numeric claims are present in the evidence?
 *
 * A claim is supported when its value (after scaling) appears in the evidence,
 * within a half-percent tolerance for rounding differences. A year must appear
 * exactly.
 */
export function checkClaims(answer, evidenceText) {
  const claims = extractNumericClaims(answer);
  const values = evidenceNumbers(evidenceText);
  const unsupported = [];
  for (const claim of claims) {
    const isYear = claim.value >= 1900 && claim.value <= 2100 && !claim.unit;
    const supported = values.some((value) =>
      isYear ? value === claim.value : Math.abs(value - claim.value) <= Math.max(0.005, Math.abs(claim.value) * 0.005),
    );
    if (!supported) unsupported.push(claim);
  }
  return {
    total: claims.length,
    supported: claims.length - unsupported.length,
    unsupported: unsupported.slice(0, 8),
  };
}

/**
 * Two pieces of evidence giving different numbers for the same label.
 *
 * Conservative: it needs the same short label and two distinct values in the
 * retrieved text. It is a signal for the writer to qualify, not a verdict.
 */
export function findContradictions(...texts) {
  const byLabel = new Map();
  for (const text of texts) {
    for (const claim of extractNumericClaims(text)) {
      const key = claim.label.split(/\s+/).slice(-2).join(" ");
      if (!key) continue;
      const set = byLabel.get(key) || new Set();
      set.add(claim.value);
      byLabel.set(key, set);
    }
  }
  const conflicts = [];
  for (const [label, values] of byLabel) {
    const all = [...values];
    // A year and a figure share a label ("revenue for 2024"); compare like with
    // like, so the year does not look like a disagreement about revenue.
    const figures = all.filter((value) => !(value >= 1900 && value <= 2100));
    const shown = figures.length > 1 ? figures : all;
    if (shown.length <= 1) continue;
    // Unrelated figures sharing a generic label ("year", "revenue") are not a
    // contradiction: require the same order of magnitude.
    const largest = Math.max(...shown.map(Math.abs));
    const smallest = Math.min(...shown.map(Math.abs));
    if (smallest > 0 && largest / smallest > 10) continue;
    conflicts.push({ label, values: shown.slice(0, 4) });
  }
  return conflicts.slice(0, 5);
}
