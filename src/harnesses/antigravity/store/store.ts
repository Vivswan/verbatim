// The SQLite side of the conversation store: the tables agy 1.6.7 creates (unchanged since 1.6.4), a conversation read whole from one
// database, side tables included, and one written as one. The tables are compared with that DDL before a row is read, so a database
// whose tables differ refuses and names the version this plug-in is verified at, while the user_version stamp is
// read past, since a stamp is no shape; a payload whose type or status disagrees with its row's columns refuses
// too, since the two are written together and differ only in a store this code does not understand.

import { closeSync, openSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { base64 } from "rfc4648";
import type { Mutable } from "../../../atif/document/util.ts";
import { messageOf } from "../../../shared/error.ts";
import { errorCode } from "../../../shared/paths.ts";
import { verifiedAt } from "../../contract/harness/harness.ts";
import type {
  Conversation,
  SideRow,
  SideTables,
  SizedRow,
  StepColumns,
  StepPayload,
  StoredStep,
  TrajectoryRow,
  UnsizedRow,
} from "../harness/records.ts";
import {
  BLOB_COLUMNS,
  SIDE_TABLES,
  SIZED_TABLE,
  STEP_STATUS_ENUM,
  STEP_TYPE_ENUM,
  STORE_VERSION,
} from "../harness/records.ts";
import { blobToBase64 } from "../session/util.ts";
import { enumNumber, STEP, STEP_METADATA, TRAJECTORY_METADATA } from "./schema.ts";

const USER_VERSION = 1;
const TABLES: readonly string[] = [
  "CREATE TABLE `trajectory_meta` (`trajectory_id` text,`cascade_id` text,`trajectory_type` integer,`source` integer,PRIMARY KEY (`trajectory_id`))",
  "CREATE TABLE `steps` (`idx` integer,`step_type` integer NOT NULL DEFAULT 0," +
    "`status` integer NOT NULL DEFAULT 0,`has_subtrajectory` numeric NOT NULL DEFAULT false," +
    "`metadata` blob,`error_details` blob,`permissions` blob,`task_details` blob,`render_info` blob," +
    "`step_payload` blob,`step_format` integer NOT NULL DEFAULT 0,PRIMARY KEY (`idx`))",
  "CREATE TABLE `gen_metadata` (`idx` integer,`data` blob,`size` integer NOT NULL DEFAULT 0,PRIMARY KEY (`idx`))",
  "CREATE TABLE `executor_metadata` (`idx` integer,`data` blob,PRIMARY KEY (`idx`))",
  "CREATE TABLE `parent_references` (`idx` integer,`data` blob,PRIMARY KEY (`idx`))",
  'CREATE TABLE `trajectory_metadata_blob` (`id` text DEFAULT "main",`data` blob,PRIMARY KEY (`id`))',
  "CREATE TABLE `battle_mode_infos` (`idx` integer,`data` blob,PRIMARY KEY (`idx`))",
];
const INDEXES: readonly string[] = [
  "CREATE INDEX `idx_steps_status` ON `steps`(`status`)",
  "CREATE INDEX `idx_steps_step_type` ON `steps`(`step_type`)",
];
const METADATA_ROW_ID = "main";
const INSERT_STEP =
  "INSERT INTO steps (idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

type BlobColumn = (typeof BLOB_COLUMNS)[number];
type SideTable = (typeof SIDE_TABLES)[number];
type UnsizedTable = Exclude<SideTable, typeof SIZED_TABLE>;

interface RawSideRow {
  readonly idx: number;
  readonly data: Uint8Array | null;
}

interface RawSizedRow extends RawSideRow {
  readonly size: number;
}

/** The raw row a table gives: the sized table's carries its size column. */
type RawRowOf<T extends SideTable> = T extends typeof SIZED_TABLE ? RawSizedRow : RawSideRow;

interface RawStepRow extends Record<BlobColumn, Uint8Array | null> {
  readonly idx: number;
  readonly step_type: number;
  readonly status: number;
  readonly has_subtrajectory: number;
  readonly metadata: Uint8Array | null;
  readonly step_payload: Uint8Array | null;
  readonly step_format: number;
}

// The two columns agy fills from the payload's enums, in the enums' numbers.
function stepTypeNumber(name: string): number {
  return enumNumber(STEP_TYPE_ENUM, name);
}

function stepStatusNumber(name: string): number {
  return enumNumber(STEP_STATUS_ENUM, name);
}

function refuse(path: string, detail: string): never {
  throw new Error(`${path}: ${detail}; ${verifiedAt(STORE_VERSION)}`);
}

// A blob the recovered `.proto` cannot decode, or an enum number it has no name for, is a shape this plug-in has
// not measured, refused as one.
function decoded<T>(path: string, what: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    return refuse(path, `${what} cannot be read: ${messageOf(error)}`);
  }
}

function checkSchema(db: DatabaseSync, path: string): void {
  const rows = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL ORDER BY sql")
    .all() as { readonly sql: string }[];
  const found = rows.map((row) => row.sql);
  const expected = [...TABLES].sort();
  if (!isDeepStrictEqual(found, expected)) {
    refuse(path, `the tables are not the ones agy ${STORE_VERSION} creates`);
  }
}

function readTrajectoryRow(db: DatabaseSync, path: string): TrajectoryRow {
  const rows = db.prepare("SELECT * FROM trajectory_meta").all() as unknown as TrajectoryRow[];
  const [row, ...extra] = rows;
  if (row === undefined) refuse(path, "trajectory_meta is empty");
  if (extra.length > 0) refuse(path, `trajectory_meta has ${rows.length} rows, not one`);

  return row;
}

function disagreement(row: RawStepRow, payload: StepPayload): string | undefined {
  if (stepTypeNumber(payload.type) !== row.step_type) {
    return `type ${payload.type} against column ${row.step_type}`;
  }
  if (stepStatusNumber(payload.status) !== row.status) {
    return `status ${payload.status} against column ${row.status}`;
  }

  return undefined;
}

function decodeStep(row: RawStepRow, path: string): StoredStep {
  if (row.step_payload === null) refuse(path, `step ${row.idx}: the payload column is NULL`);

  const bytes = row.step_payload;
  const step = decoded(path, `step ${row.idx}'s payload`, () => STEP.decode(bytes));
  const { type, status } = step;
  if (type === undefined || status === undefined) {
    refuse(path, `step ${row.idx}: payload names no type or status (the unspecified value)`);
  }

  const payload: StepPayload = { ...step, type, status };
  const metadata = row.metadata;
  const column =
    metadata === null
      ? undefined
      : decoded(path, `step ${row.idx}'s metadata column`, () => STEP_METADATA.decode(metadata));
  if (!isDeepStrictEqual(column, payload.metadata)) {
    refuse(path, `step ${row.idx}: the metadata column disagrees with the payload's metadata`);
  }

  const problem = decoded(path, `step ${row.idx}'s type and status`, () =>
    disagreement(row, payload),
  );
  if (problem !== undefined) refuse(path, `step ${row.idx}: payload ${problem}`);

  const blobs = BLOB_COLUMNS.flatMap((name) => {
    const blob = row[name];

    return blob === null ? [] : [[name, blobToBase64(blob)] as const];
  });
  const columns: StepColumns = {
    idx: row.idx,
    step_format: row.step_format,
    has_subtrajectory: row.has_subtrajectory,
    ...Object.fromEntries(blobs),
  };

  return { columns, payload };
}

function rawSideRows<T extends SideTable>(db: DatabaseSync, table: T): RawRowOf<T>[] {
  return db.prepare(`SELECT * FROM ${table} ORDER BY idx`).all() as unknown as RawRowOf<T>[];
}

function sideRowOf(row: RawSideRow): SideRow {
  const side: Mutable<SideRow> = { idx: row.idx };
  if (row.data !== null) side.data = blobToBase64(row.data);

  return side;
}

function readSideTable(db: DatabaseSync, table: UnsizedTable): UnsizedRow[] {
  return rawSideRows(db, table).map(sideRowOf);
}

// gen_metadata's size column is NOT NULL, so every row of it carries the count.
function readSizedTable(db: DatabaseSync): SizedRow[] {
  return rawSideRows(db, SIZED_TABLE).map((row) => ({
    ...sideRowOf(row),
    size: row.size,
  }));
}

function readSideTables(db: DatabaseSync): SideTables {
  return {
    gen_metadata: readSizedTable(db),
    executor_metadata: readSideTable(db, "executor_metadata"),
    parent_references: readSideTable(db, "parent_references"),
    battle_mode_infos: readSideTable(db, "battle_mode_infos"),
  };
}

function blobOf(row: SideRow): Uint8Array | null {
  return row.data === undefined ? null : base64.parse(row.data);
}

function insertSideTables(db: DatabaseSync, tables: SideTables): void {
  const sized = db.prepare(`INSERT INTO ${SIZED_TABLE} (idx, data, size) VALUES (?, ?, ?)`);
  for (const row of tables[SIZED_TABLE]) sized.run(row.idx, blobOf(row), row.size);
  for (const table of SIDE_TABLES) {
    if (table === SIZED_TABLE) continue;

    const insert = db.prepare(`INSERT INTO ${table} (idx, data) VALUES (?, ?)`);
    for (const row of tables[table]) insert.run(row.idx, blobOf(row));
  }
}

function blobColumn(columns: StepColumns, name: BlobColumn): Uint8Array | null {
  const text = columns[name];

  return text === undefined ? null : base64.parse(text);
}

function metadataBlob(payload: StepPayload): Uint8Array | null {
  return payload.metadata === undefined ? null : STEP_METADATA.encode(payload.metadata);
}

function insertAll(db: DatabaseSync, conversation: Conversation): void {
  for (const statement of [...TABLES, ...INDEXES]) db.exec(statement);
  db.exec(`PRAGMA user_version = ${USER_VERSION}`);

  const { trajectory, metadata, tables, steps } = conversation;
  db.prepare("INSERT INTO trajectory_meta VALUES (?, ?, ?, ?)").run(
    trajectory.trajectory_id,
    trajectory.cascade_id,
    trajectory.trajectory_type,
    trajectory.source,
  );
  db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?, ?)").run(
    METADATA_ROW_ID,
    TRAJECTORY_METADATA.encode(metadata),
  );

  insertSideTables(db, tables);

  const insert = db.prepare(INSERT_STEP);
  for (const { columns, payload } of steps) {
    insert.run(
      columns.idx,
      stepTypeNumber(payload.type),
      stepStatusNumber(payload.status),
      columns.has_subtrajectory,
      metadataBlob(payload),
      blobColumn(columns, "error_details"),
      blobColumn(columns, "permissions"),
      blobColumn(columns, "task_details"),
      blobColumn(columns, "render_info"),
      STEP.encode(payload),
      columns.step_format,
    );
  }
}

/**
 * Read one conversation database whole.
 *
 * @throws {Error} the file is not a conversation store with the tables this plug-in is verified at
 */
export function readConversation(path: string): Conversation {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    checkSchema(db, path);
    const trajectory = readTrajectoryRow(db, path);
    const blob = db
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = ?")
      .get(METADATA_ROW_ID) as { readonly data: Uint8Array | null } | undefined;
    if (blob === undefined) refuse(path, `trajectory_metadata_blob has no ${METADATA_ROW_ID} row`);
    if (blob.data === null) {
      refuse(path, `trajectory_metadata_blob's ${METADATA_ROW_ID} row has NULL data`);
    }

    const rows = db.prepare("SELECT * FROM steps ORDER BY idx").all() as unknown as RawStepRow[];

    const data = blob.data;

    return {
      trajectory,
      metadata: decoded(path, "the trajectory metadata", () => TRAJECTORY_METADATA.decode(data)),
      tables: readSideTables(db),
      steps: rows.map((row) => decodeStep(row, path)),
    };
  } finally {
    db.close();
  }
}

/**
 * Write one conversation as a new database at `path`, created exclusively, so a failure removes only the file this
 * call made.
 *
 * @throws {Error} a file is already at `path`, or a step names a type or status the schema lacks
 */
export function writeConversation(path: string, conversation: Conversation): void {
  try {
    closeSync(openSync(path, "wx"));
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      throw new Error(`${path}: a conversation is already there; nothing is overwritten`);
    }
    throw error;
  }

  const db = new DatabaseSync(path, { open: false });
  try {
    db.open();
    db.exec("BEGIN");
    insertAll(db, conversation);
    db.exec("COMMIT");
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    if (db.isOpen) db.close();
  }
}
