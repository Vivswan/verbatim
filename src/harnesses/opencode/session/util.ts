// What read, write, and locate share: a session location, the store opened on a copy of the database file and its
// WAL sidecars, the schema check that refuses tables other than the verified ones by name, and the model a row's
// JSON names.

import { copyFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { isPresent } from "../../../shared/fs.ts";
import { tempRoot } from "../../../shared/temp.ts";
import { verifiedAt } from "../../contract/records.ts";
import {
  DATA_DIR,
  DATABASE_FILE,
  DATABASE_SIDECARS,
  type MessageModel,
  OPENCODE_VERSION,
  TABLE_COLUMNS,
  type Table,
} from "../harness/records.ts";
import { isMessageModel } from "../store/record-schema.ts";

const LOCATION_SEPARATOR = "#";

/** Where a session is: the database file and the session's id in it. */
export interface SessionLocation {
  readonly database: string;
  readonly sessionId: string;
}

/** The model a row's JSON column names, as the record schema spells one; none for a null column or a value off that shape. */
export function sessionModelOf(column: string | null): MessageModel | undefined {
  if (column === null) return undefined;

  const value: unknown = JSON.parse(column);

  return isMessageModel(value) ? value : undefined;
}

/** A store opened for reading on a private copy; disposing it removes the copy. */
export interface StoreCopy extends Disposable {
  readonly db: DatabaseSync;
}

function columnsOf(db: DatabaseSync, table: Table): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];

  return rows.map((row) => row.name);
}

/** The database file under a home. */
export function databasePath(home: string): string {
  return join(home, ...DATA_DIR, DATABASE_FILE);
}

/** Print a location as one path string, `<database>#<session id>`. */
export function printLocation(location: SessionLocation): string {
  return `${location.database}${LOCATION_SEPARATOR}${location.sessionId}`;
}

/**
 * Split a location string back into its database and session id.
 *
 * @throws {Error} the string has no `#<session id>` suffix
 */
export function parseLocation(path: string): SessionLocation {
  const at = path.lastIndexOf(LOCATION_SEPARATOR);
  if (at <= 0 || at === path.length - 1) {
    throw new Error(
      `malformed OpenCode session location ${JSON.stringify(path)}; expected <database>#<session id>`,
    );
  }

  return { database: path.slice(0, at), sessionId: path.slice(at + 1) };
}

/**
 * Refuse a store whose tables are not the ones this plug-in is verified at; the version its rows carry is no shape.
 *
 * @throws {Error} a table is missing or its columns differ, naming the version this plug-in is verified at
 */
export function checkSchema(db: DatabaseSync): void {
  for (const table of Object.keys(TABLE_COLUMNS) as Table[]) {
    const expected: readonly string[] = TABLE_COLUMNS[table];
    const actual = columnsOf(db, table);
    if (actual.length === 0) {
      throw new Error(`OpenCode store has no table ${table}; ${verifiedAt(OPENCODE_VERSION)}`);
    }

    if (!isDeepStrictEqual(actual, expected)) {
      throw new Error(
        `OpenCode table ${table} has columns [${actual.join(", ")}], not the verified set [${expected.join(", ")}]; ${verifiedAt(OPENCODE_VERSION)}`,
      );
    }
  }
}

/**
 * Open the store read-only on a temp copy of the file and its sidecars, so a live writer's rows in the WAL are
 * seen and the live file is never locked. The copy is removed when the result is disposed, or at once when the
 * schema check refuses it.
 *
 * @throws {Error} the file is missing, or its tables are not the verified ones
 */
export function openStoreCopy(database: string): StoreCopy {
  if (!isPresent(database)) {
    throw new Error(`no OpenCode store at ${database}`);
  }

  using stack = new DisposableStack();
  const dir = stack.use(tempRoot("verbatim-opencode-")).path;
  const copy = join(dir, basename(database));
  copyFileSync(database, copy);
  for (const suffix of DATABASE_SIDECARS) {
    if (isPresent(database + suffix)) copyFileSync(database + suffix, copy + suffix);
  }

  const db = stack.use(new DatabaseSync(copy, { readOnly: true }));
  checkSchema(db);
  const kept = stack.move();

  return {
    db,
    [Symbol.dispose]() {
      kept.dispose();
    },
  };
}
