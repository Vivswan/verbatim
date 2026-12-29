// The read boundary of a session file: each line parsed and checked against the one store version, or refused with
// the line and the version named. Every row keeps its unknown keys; what the conversion reads is the row shape
// record.schema.json declares, the same shape the walk holds a retained row to.

import { readFileSync } from "node:fs";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  type ChainKind,
  isChainKind,
  isSideKind,
  type Row,
  STORE_VERSION,
  type StoreRow,
} from "../harness/records.ts";
import { faultOf } from "./schema.ts";

/** A row with the line it came from, for refusals downstream of the parse. */
export interface Line {
  readonly row: Row;
  readonly line: number;
}

/** Where a refusal points: the file and the line. */
export interface Where {
  readonly file: string;
  readonly line: number;
}

/** A refusal at the store boundary: a row the one store version does not have, or a field it never leaves out. */
export class StoreError extends Error {
  constructor(where: Where, detail: string) {
    super(`${where.file}:${where.line}: ${detail}`);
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

// The version first: a row from another version is refused as such, whatever else it lacks.
function checkedRow(row: StoreRow, shape: string, where: Where): Row {
  if (isChainKind(row.type) && row.version !== STORE_VERSION) {
    throw new StoreError(
      where,
      `row written by version ${String(row.version)}; this plug-in reads the ${STORE_VERSION} store`,
    );
  }

  const fault = faultOf(shape, row);
  if (fault !== undefined)
    throw new StoreError(where, `row type ${row.type} lacks a valid ${fault}`);

  return row as Row;
}

/**
 * One parsed line as a row of the store.
 *
 * @throws {StoreError} the line is not a row of this store version
 */
export function rowOf(value: unknown, where: Where): Row {
  if (!isJsonObject(value) || typeof value.type !== "string") {
    throw new StoreError(where, "a line is not an object with a string type");
  }

  const row: StoreRow = { ...value, type: value.type };
  if (isChainKind(row.type)) return checkedRow(row, CHAIN_ROWS[row.type], where);
  if (isSideKind(row.type)) return checkedRow(row, SIDE_ROW, where);

  throw new StoreError(
    where,
    `unknown row type ${row.type}; this plug-in reads the ${STORE_VERSION} store`,
  );
}

/**
 * Every row of a session file, in file order; blank lines are skipped.
 *
 * @throws {StoreError} a line is not JSON or not a row of this store version
 */
export function readRows(file: string): Line[] {
  const text = readFileSync(file, "utf8");
  const lines: Line[] = [];
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return;

    const where = { file, line: index + 1 };
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw new StoreError(where, `not JSON: ${messageOf(error)}`);
    }

    lines.push({ row: rowOf(value, where), line: where.line });
  });

  return lines;
}
