// Builds an OpenCode store under a scratch home from the hand-authored fixture rows, so every test reads and
// writes a database the fixture describes and never one a run recorded.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/opencode");

/** The fixture schema: the tables the plug-in touches and the migration ids a bootstrapped store records. */
export interface SchemaFixture {
  readonly statements: readonly string[];
  readonly migrations: readonly string[];
}

/** The fixture rows, one list per table, in insertion order. */
export type RowsFixture = Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;

/** Read a JSON fixture of this harness by file name. */
export function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
}

/**
 * Create the store under `home` from a schema and rows.
 *
 * @returns the database path
 */
export function buildStore(home: string, schema: SchemaFixture, rows: RowsFixture): string {
  const database = databasePath(home);
  mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    for (const statement of schema.statements) db.exec(statement);
    for (const id of schema.migrations) {
      db.prepare("INSERT INTO migration (id, time_completed) VALUES (?, ?)").run(id, 1736935200000);
    }

    for (const [table, list] of Object.entries(rows)) {
      for (const row of list) {
        const columns = Object.keys(row);
        const values = columns.map((column) => {
          const value = row[column];

          return typeof value === "object" && value !== null
            ? JSON.stringify(value)
            : (value as string | number | null);
        });
        db.prepare(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        ).run(...values);
      }
    }
  } finally {
    db.close();
  }

  return database;
}

/** Every row of a table as stored, in the order given. */
export function tableRows(
  database: string,
  table: string,
  order: string,
): Record<string, unknown>[] {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return (
      db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Record<string, unknown>[]
    ).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
