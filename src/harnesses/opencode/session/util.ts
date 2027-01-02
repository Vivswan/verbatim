// What the session modules share: the store opened on a copy of the database file and its WAL sidecars, the
// schema check that refuses tables other than the verified ones by name, the model a row's JSON names, and the
// two parts of an id the writer spells from a digest.

import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { copySqlite, isPresent } from "../../../shared/fs.ts";
import { tempRoot } from "../../../shared/temp.ts";
import { verifiedAt } from "../../contract/harness/harness.ts";
import {
  DATA_DIR,
  DATABASE_FILE,
  type MessageModel,
  OPENCODE_VERSION,
  TABLE_COLUMNS,
  type Table,
} from "../harness/records.ts";
import { isMessageModel } from "../store/record-schema.ts";

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_TAIL_LENGTH = 14;
const ID_TIME_BYTES = 6;

/** An id the writer spells: its time part as the 12 hex digits the harness's ids open with, and the 14-character tail. */
export interface SpelledId {
  readonly time: number;
  readonly tail: string;
}

/**
 * An id's two parts from `seed`'s digest, so the writer and the derive spell one id for one thing (a session for a
 * trajectory, a saved output's file for a call). The harness's Identifier.create draws random bytes and a process
 * counter and cannot. A byte's remainder into the alphabet is as even as an id needs.
 */
export function derivedParts(seed: string): SpelledId {
  const digest = createHash("sha256").update(seed).digest();
  const time = digest.subarray(0, ID_TIME_BYTES).readUIntBE(0, ID_TIME_BYTES);
  let tail = "";
  for (let index = 0; index < ID_TAIL_LENGTH; index++) {
    tail += ID_ALPHABET[(digest[ID_TIME_BYTES + index] ?? 0) % ID_ALPHABET.length];
  }

  return { time, tail };
}

/** `prefix` then the id spelled from `time` (an instant in milliseconds) and `tail`, in the 12-hex-then-tail form of the harness's ids. */
export function spelledId(prefix: string, time: number, tail: string): string {
  return `${prefix}${time.toString(16).padStart(12, "0")}${tail}`;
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
  copySqlite(database, copy);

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
