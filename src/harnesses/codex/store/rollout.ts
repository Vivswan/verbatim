// A rollout file taken apart at the boundary: the first line checked to be the header, which says the version
// that wrote the file, then each line held to the schema of what the verified codex-cli writes, and anything
// outside it refused with the file, the line, that version, and the verified one named. Nothing past the shape is
// interpreted here.

import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import pointer from "json-pointer";
import { deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { fileLines } from "../../../shared/lines.ts";
import { verifiedAt } from "../../contract/records.ts";
import {
  type BodyLine,
  CODEX_VERSION,
  type Rollout,
  type RolloutLine,
  type SessionMetaLine,
} from "../harness/records.ts";
import schema from "./rollout.schema.json" with { type: "json" };

// strictRequired is off as in the ATIF validator: a payload may require properties the shape it references declares.
const ajv = new Ajv2020({
  allErrors: false,
  strict: true,
  strictRequired: false,
  discriminator: true,
});
const validateLine = ajv.compile(schema);
const NOT_HEADER = "the first line is not session_meta";
const LINE_WORDS: FaultWords = {
  root: "the line",
  unknownType: "has a type this plug-in has no shape for",
  fallback: "is not as the schema has it",
};

/** The words a validator's fault is said in: what it validates, and how it names a type it never writes and a fault with no message. */
export interface FaultWords {
  readonly root: string;
  readonly unknownType: string;
  readonly fallback: string;
}

/** The one refusal: where in the file, why, the version that wrote the file where the header said, and the verified one. */
export function refusal(where: string, why: string, writtenBy?: string): Error {
  return new Error(`${where}: ${why}; ${verifiedAt(CODEX_VERSION, writtenBy)}`);
}

/** ajv's error, said the way the refusals are: the place (dotted, the root where it is the whole), then what is wrong there. */
export function describeFault(error: ErrorObject, words: FaultWords): string {
  const at = error.instancePath === "" ? words.root : pointer.parse(error.instancePath).join(".");
  if (error.keyword === "discriminator") {
    const tag = error.params as { readonly tagValue?: unknown };

    return `${at} ${words.unknownType}: ${JSON.stringify(tag.tagValue)}`;
  }
  if (error.keyword === "required") {
    return `${at} lacks "${String((error.params as { readonly missingProperty: string }).missingProperty)}"`;
  }

  return `${at} ${error.message ?? words.fallback}`;
}

function parseJson(where: string, text: string, writtenBy?: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw refusal(where, `not JSON (${messageOf(error)})`, writtenBy);
  }
}

// The version a line says it was written by, where it says one, whatever else is wrong with the line.
function stampOf(value: unknown): string | undefined {
  if (!isJsonObject(value) || !isJsonObject(value.payload)) return undefined;

  return typeof value.payload.cli_version === "string" ? value.payload.cli_version : undefined;
}

function checkLine(where: string, value: unknown, writtenBy?: string): RolloutLine {
  if (!isJsonObject(value))
    throw refusal(where, "not a rollout line {timestamp, ordinal, type, payload}", writtenBy);

  if (!validateLine(value)) {
    const error = deepestError(validateLine.errors);
    throw refusal(
      where,
      error === undefined ? "not a rollout line" : describeFault(error, LINE_WORDS),
      writtenBy,
    );
  }

  return value as unknown as RolloutLine;
}

// The version a body line's refusal names: a header-shaped line (a fork's history carries one) says its own or
// none, since the file's header did not write it; any other line says the file's.
function bodyStamp(value: unknown, fileStamp: string): string | undefined {
  const header = isJsonObject(value) && value.type === "session_meta";

  return header ? stampOf(value) : fileStamp;
}

// The header is named as such before it is held to the schema, so a file that is no rollout says so first, and
// its refusals say the version it says, whatever else is wrong with it.
function checkedHeader(where: string, value: unknown): SessionMetaLine {
  const stamp = stampOf(value);
  if (!isJsonObject(value) || value.type !== "session_meta" || !isJsonObject(value.payload)) {
    throw refusal(where, NOT_HEADER, stamp);
  }

  const line = checkLine(where, value, stamp);
  if (line.type !== "session_meta") throw refusal(where, NOT_HEADER, stamp);

  return line;
}

/**
 * Read a rollout file into its lines, the header first, line by line (a rollout can outgrow one string).
 *
 * @throws {Error} the file cannot be read, or a line is not one the verified codex-cli writes, in that line's shape
 */
export async function readRollout(path: string): Promise<Rollout> {
  await using rows = fileLines(path);
  const head = await rows.next();
  const meta = checkedHeader(`${path}:1`, parseJson(`${path}:1`, head.done ? "" : head.value));
  const writtenBy = meta.payload.cli_version;
  const lines: BodyLine[] = [];
  let number = 1;
  for await (const row of rows) {
    number += 1;
    const where = `${path}:${number}`;
    const parsed = parseJson(where, row, writtenBy);
    const line = checkLine(where, parsed, bodyStamp(parsed, writtenBy));
    if (line.type === "session_meta") {
      throw refusal(where, "a second session_meta line", line.payload.cli_version);
    }

    lines.push(line);
  }

  return { path, meta, lines };
}
