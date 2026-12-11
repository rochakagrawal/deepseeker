import assert from "node:assert/strict";
import test from "node:test";
import {
  formatWebzResults,
  looksLikeNewsQuery,
  recordWebzSpend,
  webzFilters,
  webzPeriod,
  webzQuery,
  webzSpentThisMonth,
} from "../src/mcp.js";

/** Enough of D1 for the spend ledger: one row per (provider, period). */
class FakeDB {
  constructor() {
    this.rows = new Map();
  }
  prepare(sql) {
    const rows = this.rows;
    return {
      args: [],
      bind(...args) {
        this.args = args;
        return this;
      },
      async run() {
        if (sql.includes("INSERT INTO provider_spend")) {
          const [period, usd] = this.args;
          const row = rows.get(period) || { usd: 0, calls: 0 };
          row.usd += usd;
          row.calls += 1;
          rows.set(period, row);
        }
        return {};
      },
      async first() {
        const [period] = this.args;
        const row = rows.get(period);
        return row ? { usd: row.usd, calls: row.calls } : null;
      },
    };
  }
}

test("webzQuery stays inside the provider's 100-word and 750-character limits", () => {
  const long = Array.from({ length: 140 }, (_, index) => `word${index}`).join(" ");
  const trimmed = webzQuery(long);
  assert.equal(trimmed.split(" ").length, 100);
  const wide = "x".repeat(900);
  assert.equal(webzQuery(wide).length, 750);
  assert.equal(webzQuery("   "), "");
});

test("webzFilters defaults to trusted news from the last week", () => {
  const now = Date.UTC(2026, 11, 5);
  const filters = webzFilters({}, now);
  assert.deepEqual(filters.trust_category, ["trusted_news"]);
  assert.equal(filters.published_from, "2026-11-28");
  assert.ok(filters.domain_rank_lte >= 100000);
});

test("webzFilters follows the requested freshness window", () => {
  const now = Date.UTC(2026, 11, 5);
  assert.equal(webzFilters({ freshness: "day" }, now).published_from, "2026-12-04");
  assert.equal(webzFilters({ freshness: "month" }, now).published_from, "2026-11-05");
  assert.equal(webzFilters({ freshness: "year" }, now).published_from, "2025-12-05");
});

test("news wording selects the news lane without catching product queries", () => {
  assert.equal(looksLikeNewsQuery("latest semiconductor export news"), true);
  assert.equal(looksLikeNewsQuery("breaking: chip rules change"), true);
  assert.equal(looksLikeNewsQuery("today's headlines in Singapore"), true);
  assert.equal(
    looksLikeNewsQuery("What did the US announce about chip export controls this week?"),
    true,
  );
  assert.equal(looksLikeNewsQuery("what happened yesterday in parliament"), true);
  assert.equal(looksLikeNewsQuery("latest iPhone price in Singapore"), false);
  assert.equal(looksLikeNewsQuery("what is the weather today"), false);
  assert.equal(looksLikeNewsQuery("how does a heat pump work"), false);
});

test("webzPeriod is the UTC billing month", () => {
  assert.equal(webzPeriod(Date.UTC(2026, 0, 31, 23, 59)), "2026-01");
  assert.equal(webzPeriod(Date.UTC(2026, 11, 1)), "2026-12");
});

test("formatWebzResults keeps the date, host and trust rating", () => {
  const text = formatWebzResults({
    results: [
      {
        score: 8.4,
        article: {
          title: "Chip rules tighten",
          url: "https://www.example.com/story",
          published_at: "2026-12-04T09:00:00Z",
        },
        chunk: { text: "A new licence  requirement\napplies." },
        metadata: { trust_category: ["trusted_news"], country: "US" },
      },
      { article: { title: "No url" } },
    ],
  });
  assert.match(text, /^1\. Chip rules tighten \(example\.com\)/);
  assert.match(text, /2026-12-04 · trusted_news · US/);
  assert.match(text, /A new licence requirement applies\./);
  assert.equal(text.split("\n\n").length, 1);
});

test("the spend ledger adds charges and resets with the month", async () => {
  const env = { DB: new FakeDB() };
  const november = Date.UTC(2026, 10, 20);
  const december = Date.UTC(2026, 11, 2);
  assert.equal((await webzSpentThisMonth(env, november)).usd, 0);
  await recordWebzSpend(env, 0.0035, november);
  await recordWebzSpend(env, 0.004, november);
  const spent = await webzSpentThisMonth(env, november);
  assert.ok(Math.abs(spent.usd - 0.0075) < 1e-9);
  assert.equal(spent.calls, 2);
  assert.equal((await webzSpentThisMonth(env, december)).usd, 0);
});

test("a missing ledger never blocks the lane", async () => {
  assert.equal(await webzSpentThisMonth({}), null);
  await recordWebzSpend({}, 0.01);
});
