// A rollout file taken apart at the boundary: the first line checked and its version compared before anything
// else is read, then each line held to the schema of what codex-cli 0.179.0 writes, and anything outside it
// refused with the file, the line, and the version named. Nothing past the shape is interpreted here.

import { readFile } from "node:fs/promises";
import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import { pointerSegments } from "../../../atif/schema/validate.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  type BodyLine,
  CODEX_VERSION,
  type Rollout,
  type RolloutLine,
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

/** The one refusal: where in the file, why, and which version this reader knows. */
export function refusal(where: string, why: string): Error {
  return new Error(`${where}: ${why}; this reader knows the rollout of codex-cli ${CODEX_VERSION}`);
}

// The keywords whose fault says only that the value is not some other branch of a union.
const OTHER_BRANCH: ReadonlySet<string> = new Set(["type", "enum", "const", "oneOf", "anyOf"]);

/**
 * The error deepest in the value among those ajv reports: a union (a usage record null or whole, an item id a
 * string or a structured one) fails on every branch, and the first branch's error names a shape the value never
 * meant; the deepest is the one the value was closest to.
 */
export function deepestError(
  errors: readonly ErrorObject[] | null | undefined,
): ErrorObject | undefined {
  // At one depth a fault inside the branch the value meant (a key missing, a key over) comes before the faults
  // that only say the value is not another branch (its type, an enum, the union itself): a usage record lacking
  // thread_id, or a source carrying a key too many, is a record, not a null or a word.
  const shape = (error: ErrorObject): number => (OTHER_BRANCH.has(error.keyword) ? 1 : 0);

  return [...(errors ?? [])].sort(
    (a, b) => b.instancePath.length - a.instancePath.length || shape(a) - shape(b),
  )[0];
}

/** The words a validator's fault is said in: what it validates, and how it names a type it never writes and a fault with no message. */
export interface FaultWords {
  readonly root: string;
  readonly unknownType: string;
  readonly fallback: string;
}

/** ajv's error, said the way the refusals are: the place (dotted, the root where it is the whole), then what is wrong there. */
export function describeFault(error: ErrorObject, words: FaultWords): string {
  const at = error.instancePath === "" ? words.root : pointerSegments(error.instancePath).join(".");
  if (error.keyword === "discriminator") {
    const tag = error.params as { readonly tagValue?: unknown };

    return `${at} ${words.unknownType}: ${JSON.stringify(tag.tagValue)}`;
  }
  if (error.keyword === "required") {
    return `${at} lacks "${String((error.params as { readonly missingProperty: string }).missingProperty)}"`;
  }

  return `${at} ${error.message ?? words.fallback}`;
}

const LINE_WORDS: FaultWords = {
  root: "the line",
  unknownType: "has a type this version does not write",
  fallback: "is not as the schema has it",
};

// The version is read before the header is held to the schema, so another version's file is named as such
// whatever else it lacks.
function parseJson(where: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw refusal(where, `not JSON (${messageOf(error)})`);
  }
}

function checkHeader(where: string, value: unknown): void {
  const payload = isJsonObject(value) && isJsonObject(value.payload) ? value.payload : undefined;
  if (!isJsonObject(value) || value.type !== "session_meta" || payload === undefined) {
    throw refusal(where, "the first line is not session_meta");
  }

  if (typeof payload.cli_version !== "string")
    throw refusal(where, "session_meta has no cli_version");

  if (payload.cli_version !== CODEX_VERSION) {
    throw refusal(where, `the rollout was written by codex-cli ${payload.cli_version}`);
  }
}

function checkLine(where: string, value: unknown): RolloutLine {
  if (!isJsonObject(value))
    throw refusal(where, "not a rollout line {timestamp, ordinal, type, payload}");

  if (!validateLine(value)) {
    const first = deepestError(validateLine.errors);
    throw refusal(
      where,
      first === undefined ? "not a rollout line" : describeFault(first, LINE_WORDS),
    );
  }

  return value as unknown as RolloutLine;
}

/**
 * Read a rollout file into its lines, the header first.
 *
 * @throws {Error} the file cannot be read, another codex-cli version wrote it, or a line is not one this
 * version writes
 */
export async function readRollout(path: string): Promise<Rollout> {
  const rows = (await readFile(path, "utf8")).split("\n");
  if (rows.at(-1) === "") rows.pop();

  const [head, ...rest] = rows;
  const first = parseJson(`${path}:1`, head ?? "");
  checkHeader(`${path}:1`, first);
  const meta = checkLine(`${path}:1`, first);
  if (meta.type !== "session_meta")
    throw refusal(`${path}:1`, "the first line is not session_meta");

  const lines: BodyLine[] = [];
  for (const [index, row] of rest.entries()) {
    const where = `${path}:${index + 2}`;
    const line = checkLine(where, parseJson(where, row));
    if (line.type === "session_meta") throw refusal(where, "a second session_meta line");

    lines.push(line);
  }

  return { path, meta, lines };
}
