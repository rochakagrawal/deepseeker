import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

/**
 * A D1-compatible shim over Node's own SQLite, so the engine can be run, and
 * counted, without a network or a Cloudflare account.
 *
 * D1 is SQLite, so the SQL the Worker runs is the SQL here. The shim exists to
 * count what a turn costs: queries, rows written, and subrequests per step.
 */
const clean = (values) =>
  values.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value instanceof Date) return value.getTime();
    return value;
  });

class Statement {
  constructor(db, sql, params = [], counter) {
    this.db = db;
    this.sql = sql;
    this.params = params;
    this.counter = counter;
  }

  bind(...params) {
    return new Statement(this.db, this.sql, clean(params), this.counter);
  }

  run() {
    this.counter.queries += 1;
    const result = this.db.prepare(this.sql).run(...this.params);
    // D1 reports rows *written*; SQLite reports changes. For INSERT/UPDATE they
    // agree, which is what the free plan's limit counts.
    const changes = Number(result.changes || 0);
    this.counter.writes += changes;
    return { success: true, meta: { changes, last_row_id: Number(result.lastInsertRowid || 0) } };
  }

  first(column) {
    this.counter.queries += 1;
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    return column ? (row[column] ?? null) : row;
  }

  all() {
    this.counter.queries += 1;
    const rows = this.db.prepare(this.sql).all(...this.params);
    return { success: true, results: rows };
  }
}

export function createD1({ schema = true } = {}) {
  const db = new DatabaseSync(":memory:");
  if (schema) {
    const sql = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
    for (const chunk of sql.split(/;\s*\n/)) {
      // Leading comment lines belong to the statement that follows them.
      const statement = chunk
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim();
      if (!statement) continue;
      try {
        db.exec(statement);
      } catch (error) {
        throw new Error(`schema: ${error.message}\n${statement}`);
      }
    }
  }
  const counter = { queries: 0, writes: 0 };
  const reset = () => {
    counter.queries = 0;
    counter.writes = 0;
  };
  return {
    db,
    counter,
    reset,
    prepare(sql) {
      return new Statement(db, sql, [], counter);
    },
    async batch(statements) {
      const out = [];
      for (const statement of statements) out.push(statement.run());
      return out;
    },
    async exec(sql) {
      counter.queries += 1;
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    /** Test helper: read rows without going through the shim's counters. */
    rows(sql, ...params) {
      return db.prepare(sql).all(...params);
    },
    row(sql, ...params) {
      return db.prepare(sql).get(...params) ?? null;
    },
  };
}
