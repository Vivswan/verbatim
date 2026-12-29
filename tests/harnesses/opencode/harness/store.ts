// Builds an OpenCode store under a scratch home from the hand-authored fixture rows, so every test reads and
// writes a database the fixture describes and never one a run recorded. The store is built without durability,
// synchronous off and every row in one transaction: a test home is thrown away, and a store that fsynced each
// row made a test slow enough to pass bun's per-test timeout beside other suites.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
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
 * Create the store under `home` from a schema and rows, in the harness's WAL mode with the fsync per write off.
 *
 * @returns the database path
 */
export function buildStore(home: string, schema: SchemaFixture, rows: RowsFixture): string {
  const database = databasePath(home);
  mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = OFF");
    db.exec("BEGIN");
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

    db.exec("COMMIT");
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

/** A document with verbatim's namespace taken out of every `extensions`, so a round trip compares to the edit alone. */
export function stripNamespace(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNamespace);
  if (typeof value !== "object" || value === null) return value;

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === "extensions" && !Array.isArray(inner)) {
      const kept = Object.fromEntries(
        Object.entries(inner as Record<string, unknown>).filter(
          ([name]) => name !== VERBATIM_EXTENSION_NAMESPACE,
        ),
      );
      if (Object.keys(kept).length > 0) out[key] = kept;
      continue;
    }

    out[key] = stripNamespace(inner);
  }

  return out;
}

/**
 * A reasoning row on the fixture's third response (2.6.7 AssistantReasoning), which the fixture's rows lack: the
 * one row kind the reader gives back as a data part.
 */
export const REASONING_ROW = {
  message_id: "msg_example0000000000000000a3",
  session_id: "ses_example000000000000000000root",
  ordinal: 1,
  type: "reasoning",
  call_id: null,
  time_created: 1736935206100,
  time_updated: 1736935206400,
  data: {
    type: "reasoning",
    text: "Weighing the fix.",
    native: { signature: "sig" },
    time: { created: 1736935206100, completed: 1736935206400 },
  },
} as const;

/** The fixture rows with the reasoning row added. */
export function withReasoningRow(
  rows: RowsFixture = fixture<RowsFixture>("session.json"),
): RowsFixture {
  return { ...rows, session_part: [...(rows.session_part ?? []), REASONING_ROW] };
}

/** The fixture store read through the plug-in: built under a scratch home that is removed before this returns. */
export async function fixtureDocument(
  rows: RowsFixture = fixture<RowsFixture>("session.json"),
): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-fixture-"));
  try {
    buildStore(home, fixture<SchemaFixture>("schema.json"), rows);

    return await read(locate(home));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
