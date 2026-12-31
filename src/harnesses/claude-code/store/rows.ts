// The read boundary of a session file: each line parsed and held to the one shape of its row kind, whatever
// version wrote it, or refused with the line, the row's version, and the verified one named. Every row keeps its
// unknown keys; what the conversion reads is the row shape record.schema.json declares, the same shape the walk
// holds a retained row to.

import { readFileSync } from "node:fs";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  fileLines,
  type LineTooLongError,
  namedLines,
  tooLongText,
} from "../../../shared/lines.ts";
import { verifiedAt } from "../../contract/harness/harness.ts";
import {
  type ChainKind,
  type ChainRow,
  isChainKind,
  isSideKind,
  type Row,
  STORE_VERSION,
  type StoreRow,
} from "../harness/records.ts";
import { type Fault, faultOf, faultText } from "./schema.ts";

/** The line reader's highWaterMark; a test sets it small to see lines assembled across the stream's pieces. */
const CHUNK_BYTES = 1024 * 1024;

// The row shapes of record.schema.json, one per chain kind and one for every side kind.
const CHAIN_ROWS: Readonly<Record<ChainKind, string>> = {
  user: "userRow",
  assistant: "assistantRow",
  system: "systemRow",
  attachment: "attachmentRow",
};
const SIDE_ROW = "sideRow";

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

/**
 * What the store refuses at a line, by the rule a file, a line, a row, or a result broke, with the facts the rule
 * read: the read's or the parser's words, the row kind, the field out of shape and what is said of it, the call or
 * response a result names. `refusalText` spells each.
 */
export type StoreRefusal =
  | { readonly rule: "unreadable"; readonly detail: string }
  | { readonly rule: "line-too-long"; readonly limit: number }
  | { readonly rule: "not-json"; readonly detail: string }
  | { readonly rule: "no-row" }
  | { readonly rule: "unknown-row"; readonly row: string }
  | ({ readonly rule: "row-shape"; readonly row: string } & Fault)
  | ({ readonly rule: "meta-shape" } & Fault)
  | { readonly rule: "no-chain-rows" }
  | { readonly rule: "result-after-blocks" }
  | { readonly rule: "result-two-responses" }
  | { readonly rule: "result-no-id" }
  | { readonly rule: "unknown-call"; readonly call: string }
  | { readonly rule: "second-result-in-row"; readonly call: string }
  | { readonly rule: "second-result-row"; readonly call: string }
  | { readonly rule: "block-twice"; readonly response: string; readonly block: number };

// The words of a refusal, from its facts.
function refusalText(refusal: StoreRefusal): string {
  switch (refusal.rule) {
    case "unreadable":
      return `cannot be read: ${refusal.detail}`;
    case "line-too-long":
      return tooLongText(refusal.limit);
    case "not-json":
      return `not JSON: ${refusal.detail}`;
    case "no-row":
      return "a line is not an object with a string type";
    case "unknown-row":
      return `unknown row type ${refusal.row}`;
    case "row-shape":
      return `row type ${refusal.row} lacks a valid ${faultText(refusal)}`;
    case "meta-shape":
      return `subagent meta ${faultText(refusal)}`;
    case "no-chain-rows":
      return "session file has no chain rows";
    case "result-after-blocks":
      return "a tool result row with a tool_result block after its other blocks";
    case "result-two-responses":
      return "a tool result row answering two responses";
    case "result-no-id":
      return "tool result names no tool_use_id";
    case "unknown-call":
      return `tool result for unknown call ${refusal.call}`;
    case "second-result-in-row":
      return `a second result for call ${refusal.call} in one row`;
    case "second-result-row":
      return `two result rows of the chain answer call ${refusal.call}`;
    case "block-twice":
      return `response ${refusal.response} has two rows for block ${refusal.block}`;
  }
}

/** A refusal at the store boundary: where it points, the rule broken with its facts, and the versions named in the message. */
export class StoreError extends Error {
  readonly where: Where;
  readonly refusal: StoreRefusal;

  constructor(where: Where, refusal: StoreRefusal) {
    super(
      `${where.file}:${where.line}: ${refusalText(refusal)}; ${verifiedAt(STORE_VERSION, where.version)}`,
    );
    this.name = "StoreError";
    this.where = where;
    this.refusal = refusal;
  }
}

/** The place of `row` at `line` of `file`, with the version the row says it was written by. */
export function whereOf(file: string, line: number, row: Readonly<Record<string, unknown>>): Where {
  return typeof row.version === "string" ? { file, line, version: row.version } : { file, line };
}

function checkedRow(row: StoreRow, shape: string, where: Where): Row {
  const fault = faultOf(shape, row);
  if (fault !== undefined)
    throw new StoreError(where, { rule: "row-shape", row: row.type, ...fault });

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
    throw new StoreError(at, { rule: "no-row" });
  }

  const row: StoreRow = { ...value, type: value.type };
  if (isChainKind(row.type)) return checkedRow(row, CHAIN_ROWS[row.type], at);
  if (isSideKind(row.type)) return checkedRow(row, SIDE_ROW, at);

  throw new StoreError(at, { rule: "unknown-row", row: row.type });
}

/**
 * The first chain row among `rows`, which names the session, the version its rows were written by, and the
 * entrypoint the launcher hands a resume; none where no row is a chain row. Rows the reader validated come back as
 * the chain row they are; rows the writer planned come back as planned, their fields unvalidated.
 */
export function firstChainRow(rows: Iterable<Row>): ChainRow | undefined;
export function firstChainRow(rows: Iterable<StoreRow>): StoreRow | undefined;
export function firstChainRow(rows: Iterable<StoreRow>): StoreRow | undefined {
  return Iterator.from(rows).find((row) => isChainKind(row.type));
}

/**
 * The effort the last response row among `rows` records, as the harness reads a turn's effort back (GAPS
 * `per-turn-control`), or none when no row records one. The launcher and the derive share this one reading.
 */
export function lastRowEffort(rows: Iterable<StoreRow>): string | undefined {
  let effort: string | undefined;
  for (const row of rows) {
    if (row.type !== "assistant") continue;

    const own = "perTurnEffort" in row ? row.perTurnEffort : row.effort;
    if (typeof own === "string") effort = own;
  }

  return effort;
}

/**
 * The JSON a whole file holds, as a sidechain's meta file is read; `where` names the file and the version the
 * refusal carries.
 *
 * @throws {StoreError} the file cannot be read, or its text is not JSON
 */
export function readJson(where: Where): unknown {
  let text: string;
  try {
    text = readFileSync(where.file, "utf8");
  } catch (error) {
    throw new StoreError(where, { rule: "unreadable", detail: messageOf(error) });
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new StoreError(where, { rule: "not-json", detail: messageOf(error) });
  }
}

/**
 * The rows of a session file, in file order, each given as its line is read (a session file can outgrow one string,
 * and a reader that keeps none holds no more than one row); blank lines are skipped.
 *
 * @throws {StoreError} a line holds more UTF-16 code units than this reader holds as one string, is not JSON, or
 *   is not a row of a kind the store has in that kind's shape
 */
export async function* readRows(file: string, highWaterMark = CHUNK_BYTES): AsyncGenerator<Line> {
  const tooLong = (error: LineTooLongError): Error =>
    new StoreError({ file, line: error.line }, { rule: "line-too-long", limit: error.limit });
  let line = 0;
  for await (const raw of namedLines(fileLines(file, highWaterMark), tooLong)) {
    line += 1;
    if (raw.trim() === "") continue;

    const where = { file, line };
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw new StoreError(where, { rule: "not-json", detail: messageOf(error) });
    }

    yield { row: rowOf(value, where), line };
  }
}
