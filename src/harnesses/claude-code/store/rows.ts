// The read boundary of a session file: each line parsed and held to the one shape of its row kind, whatever
// version wrote it, or refused with the line, the row's version, and the verified one named. Every row keeps its
// unknown keys; what the conversion reads is the row shape record.schema.json declares, the same shape the walk
// holds a retained row to.

import { open } from "node:fs/promises";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { verifiedAt } from "../../contract/records.ts";
import {
  type ChainKind,
  isChainKind,
  isSideKind,
  type Row,
  STORE_VERSION,
  type StoreRow,
} from "../harness/records.ts";
import { faultOf } from "./schema.ts";

/** The line reader's highWaterMark; a test sets it small to see lines assembled across the stream's pieces. */
const CHUNK_BYTES = 1024 * 1024;

/** A row with the line it came from, for refusals downstream of the parse. */
export interface Line {
  readonly row: Row;
  readonly line: number;
}

/** Where a refusal points: the file, the line, and the version the row there says it was written by, when it says one. */
export interface Where {
  readonly file: string;
  readonly line: number;
  readonly version?: string;
}

/** A refusal at the store boundary: a row out of the one shape of its kind, or a field it never leaves out, the versions named. */
export class StoreError extends Error {
  constructor(where: Where, detail: string) {
    super(`${where.file}:${where.line}: ${detail}; ${verifiedAt(STORE_VERSION, where.version)}`);
    this.name = "StoreError";
  }
}

// The row shapes of record.schema.json, one per chain kind and one for every side kind.
const CHAIN_ROWS: Readonly<Record<ChainKind, string>> = {
  user: "userRow",
  assistant: "assistantRow",
  system: "systemRow",
  attachment: "attachmentRow",
};
const SIDE_ROW = "sideRow";

/** The place of `row` at `line` of `file`, with the version the row says it was written by. */
export function whereOf(file: string, line: number, row: Readonly<Record<string, unknown>>): Where {
  return typeof row.version === "string" ? { file, line, version: row.version } : { file, line };
}

function checkedRow(row: StoreRow, shape: string, where: Where): Row {
  const fault = faultOf(shape, row);
  if (fault !== undefined)
    throw new StoreError(where, `row type ${row.type} lacks a valid ${fault}`);

  return row as Row;
}

/**
 * One parsed line as a row of the store.
 *
 * @throws {StoreError} the line is not a row of a kind the store has, in that kind's shape
 */
export function rowOf(value: unknown, where: Where): Row {
  const at = isJsonObject(value) ? whereOf(where.file, where.line, value) : where;
  if (!isJsonObject(value) || typeof value.type !== "string") {
    throw new StoreError(at, "a line is not an object with a string type");
  }

  const row: StoreRow = { ...value, type: value.type };
  if (isChainKind(row.type)) return checkedRow(row, CHAIN_ROWS[row.type], at);
  if (isSideKind(row.type)) return checkedRow(row, SIDE_ROW, at);

  throw new StoreError(at, `unknown row type ${row.type}`);
}

/**
 * The effort the last response row among `rows` carries as `perTurnEffort`, the field the harness reads a turn's
 * effort back from (GAPS `per-turn-control`); none where no row carries it. The launcher and the derive read it
 * through this one function, so a response whose rows disagree reads the same on both sides.
 */
export function lastPerTurnEffort(rows: Iterable<StoreRow>): string | undefined {
  let effort: string | undefined;
  for (const row of rows) {
    if (row.type === "assistant" && typeof row.perTurnEffort === "string")
      effort = row.perTurnEffort;
  }

  return effort;
}

/**
 * Every row of a session file, in file order, read line by line (a session file can outgrow one string); blank
 * lines are skipped.
 *
 * @throws {StoreError} a line is not JSON, or not a row of a kind the store has in that kind's shape
 */
export async function readRows(file: string, highWaterMark = CHUNK_BYTES): Promise<Line[]> {
  await using handle = await open(file);
  const lines: Line[] = [];
  let line = 0;
  for await (const raw of handle.readLines({ encoding: "utf8", highWaterMark, autoClose: false })) {
    line += 1;
    if (raw.trim() === "") continue;

    const where = { file, line };
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw new StoreError(where, `not JSON: ${messageOf(error)}`);
    }

    lines.push({ row: rowOf(value, where), line });
  }

  return lines;
}
