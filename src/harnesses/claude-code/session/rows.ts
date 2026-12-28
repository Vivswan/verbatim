// The read boundary of a session file: each line parsed and checked against the one store version, or refused with
// the line and the version named. Every row keeps its unknown keys; only what the conversion reads is checked.

import { readFileSync } from "node:fs";
import { isJsonObject } from "../../../json.ts";
import {
  type ApiRequestBlobRow,
  type ApiRequestRow,
  type ApiRequestShapeRow,
  type AssistantRow,
  type AttachmentRow,
  type BookkeepingRow,
  type ChainFields,
  type ChainKind,
  COMPACT_BOUNDARY,
  isChainKind,
  isSideKind,
  type Row,
  type SideKind,
  STORE_VERSION,
  type StoreRow,
  type SystemRow,
  type UserRow,
} from "../records.ts";

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isStringOrNull = (value: unknown): boolean => value === null || isString(value);
const isBlock = (value: unknown): boolean => isJsonObject(value) && isString(value.type);
const isBlocks = (value: unknown): boolean => Array.isArray(value) && value.every(isBlock);
const isFragment = (value: unknown): boolean =>
  isJsonObject(value) && (isString(value.content) || isBlocks(value.content));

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

// One field by its dotted path, checked; a refusal names the row kind and the path.
function fieldOf(
  row: StoreRow,
  path: string,
  check: (value: unknown) => boolean,
  where: Where,
): void {
  const value = path
    .split(".")
    .reduce<unknown>((holder, key) => (isJsonObject(holder) ? holder[key] : undefined), row);
  if (check(value)) return;

  throw new StoreError(where, `row type ${row.type} lacks a valid ${path}`);
}

// The version first: a row from another version is refused as such, whatever else it lacks.
function chainFieldsOf(row: StoreRow, where: Where): ChainFields {
  if (row.version !== STORE_VERSION) {
    throw new StoreError(
      where,
      `row written by version ${String(row.version)}; this plug-in reads the ${STORE_VERSION} store`,
    );
  }

  for (const key of [
    "uuid",
    "timestamp",
    "sessionId",
    "cwd",
    "gitBranch",
    "userType",
    "entrypoint",
  ]) {
    fieldOf(row, key, isString, where);
  }

  fieldOf(row, "parentUuid", isStringOrNull, where);
  fieldOf(row, "isSidechain", isBoolean, where);

  return row as ChainFields;
}

function userRowOf(row: ChainFields, where: Where): UserRow {
  fieldOf(row, "message", isJsonObject, where);
  fieldOf(row, "message.role", (value) => value === "user", where);
  fieldOf(row, "message.content", (value) => isString(value) || isBlocks(value), where);

  return row as UserRow;
}

function assistantRowOf(row: ChainFields, where: Where): AssistantRow {
  fieldOf(row, "message", isJsonObject, where);
  fieldOf(row, "message.role", (value) => value === "assistant", where);
  fieldOf(row, "message.id", isString, where);
  fieldOf(row, "message.model", isString, where);
  fieldOf(row, "message.content", isBlocks, where);
  fieldOf(row, "message.usage", isJsonObject, where);
  fieldOf(row, "apiBlockIndex", (value) => value === undefined || isNumber(value), where);

  return row as AssistantRow;
}

function systemRowOf(row: ChainFields, where: Where): SystemRow {
  if (row.subtype !== COMPACT_BOUNDARY) {
    throw new StoreError(
      where,
      `system row subtype ${String(row.subtype)} is not ${COMPACT_BOUNDARY}`,
    );
  }

  fieldOf(row, "content", isString, where);
  fieldOf(row, "compactMetadata", isJsonObject, where);
  fieldOf(row, "compactMetadata.trigger", isString, where);
  fieldOf(row, "compactMetadata.preTokens", isNumber, where);
  fieldOf(row, "compactMetadata.postTokens", isNumber, where);

  return row as SystemRow;
}

function attachmentRowOf(row: ChainFields, where: Where): AttachmentRow {
  fieldOf(row, "attachment", isJsonObject, where);
  fieldOf(row, "attachment.type", isString, where);
  fieldOf(
    row,
    "rendered",
    (value) => value === undefined || (Array.isArray(value) && value.every(isFragment)),
    where,
  );

  return row as AttachmentRow;
}

function chainRowOf(row: StoreRow, kind: ChainKind, where: Where): Row {
  const fields = chainFieldsOf(row, where);
  switch (kind) {
    case "user":
      return userRowOf(fields, where);
    case "assistant":
      return assistantRowOf(fields, where);
    case "system":
      return systemRowOf(fields, where);
    case "attachment":
      return attachmentRowOf(fields, where);
  }
}

function apiRequestRowOf(row: StoreRow, where: Where): ApiRequestRow {
  fieldOf(row, "id", isString, where);
  fieldOf(row, "shapeHash", isString, where);
  fieldOf(row, "keep", isNumber, where);
  fieldOf(row, "tail", Array.isArray, where);
  fieldOf(row, "cacheControl", Array.isArray, where);
  fieldOf(row, "params", isJsonObject, where);

  return row as ApiRequestRow;
}

function apiRequestShapeRowOf(row: StoreRow, where: Where): ApiRequestShapeRow {
  fieldOf(row, "shapeHash", isString, where);
  fieldOf(row, "shape", isJsonObject, where);
  fieldOf(row, "shape.system", Array.isArray, where);
  fieldOf(row, "shape.tools", Array.isArray, where);

  return row as ApiRequestShapeRow;
}

function apiRequestBlobRowOf(row: StoreRow, where: Where): ApiRequestBlobRow {
  fieldOf(row, "hash", isString, where);
  fieldOf(row, "message", isJsonObject, where);
  fieldOf(row, "message.role", isString, where);
  fieldOf(row, "message.content", isBlocks, where);

  return row as ApiRequestBlobRow;
}

function sideRowOf(row: StoreRow, kind: SideKind, where: Where): Row {
  switch (kind) {
    case "api-request":
      return apiRequestRowOf(row, where);
    case "api-request-shape":
      return apiRequestShapeRowOf(row, where);
    case "api-request-blob":
      return apiRequestBlobRowOf(row, where);
    default:
      return row as BookkeepingRow;
  }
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
  if (isChainKind(row.type)) return chainRowOf(row, row.type, where);
  if (isSideKind(row.type)) return sideRowOf(row, row.type, where);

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
      throw new StoreError(
        where,
        `not JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    lines.push({ row: rowOf(value, where), line: where.line });
  });

  return lines;
}
