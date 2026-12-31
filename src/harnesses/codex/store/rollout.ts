// A rollout file taken apart at the boundary: the first line checked to be the header, which says the version
// that wrote the file, then each line held to the schema of what the verified codex-cli writes, and anything
// outside it refused with the file, the line, that version, and the verified one named. A header's `history_base`
// is followed to the rollout it names, cut to the retained prefix, so a thread Codex reverted reads as Codex
// resumes it (`rollout_lineage.rs`, `model_context.rs`). Nothing past the shape is interpreted here.

import { type FileHandle, open } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import pointer from "json-pointer";
import { deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { fileLines, lines } from "../../../shared/lines.ts";
import { verifiedAt } from "../../contract/records.ts";
import {
  type BodyLine,
  CODEX_VERSION,
  type HistoryPosition,
  PAGINATED,
  type Rollout,
  type RolloutLine,
  type SessionMetaLine,
} from "../harness/records.ts";
import schema from "./rollout.schema.json" with { type: "json" };
import { lineageRootsOf, rolloutsUnder, uuidSpelled } from "./util.ts";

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

/** A line as the wire carries it: the placed line's shape with its ordinal optional, which Codex writes under a paginated header alone (`RolloutLine.ordinal`, an `Option<u64>`). */
type Wire<T extends RolloutLine> = T extends RolloutLine
  ? Omit<T, "ordinal"> & { readonly ordinal?: number }
  : never;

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

function checkLine(where: string, value: unknown, writtenBy?: string): Wire<RolloutLine> {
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

  return value as unknown as Wire<RolloutLine>;
}

// The version a body line's refusal names: a header-shaped line (a fork's history carries one) says its own or
// none, since the file's header did not write it; any other line says the file's.
function bodyStamp(value: unknown, fileStamp: string): string | undefined {
  const header = isJsonObject(value) && value.type === "session_meta";

  return header ? stampOf(value) : fileStamp;
}

// The header is named as such before it is held to the schema, so a file that is no rollout says so first, and
// its refusals say the version it says, whatever else is wrong with it.
function checkedHeader(where: string, value: unknown): Wire<SessionMetaLine> {
  const stamp = stampOf(value);
  if (!isJsonObject(value) || value.type !== "session_meta" || !isJsonObject(value.payload)) {
    throw refusal(where, NOT_HEADER, stamp);
  }

  const line = checkLine(where, value, stamp);
  if (line.type !== "session_meta") throw refusal(where, NOT_HEADER, stamp);

  return line;
}

// One body row held to the shape: a second header is no body line.
function bodyLine(where: string, row: string, writtenBy: string): Wire<BodyLine> {
  const parsed = parseJson(where, row, writtenBy);
  const line = checkLine(where, parsed, bodyStamp(parsed, writtenBy));
  if (line.type === "session_meta") {
    throw refusal(where, "a second session_meta line", line.payload.cli_version);
  }

  return line;
}

/**
 * Read a rollout file into its lines, the header first, line by line (a rollout can outgrow one string).
 *
 * @throws {Error} the file cannot be read, or a line is not one the verified codex-cli writes, in that line's shape
 */
export async function readRollout(path: string): Promise<Rollout> {
  await using rows = fileLines(path);

  // Awaited here, since the rows are disposed as this function returns.
  return await rolloutOf(path, rows);
}

// A line's place: under a paginated header the ordinal Codex wrote, under a legacy one (or none, Codex's default)
// the place after the line before it, the header's 0. Codex numbers every line of a paginated rollout and none of
// a legacy one (`RolloutOrdinalState`, ordinal.rs) and reads a line either way (`decode_rollout_line`, `Option<u64>`),
// but a line off its header's rule is one Codex never wrote, and a place made up for it could sort it away from
// the file order Codex reads, so it is refused by name.
function placed(
  line: Wire<SessionMetaLine>,
  previous: number,
  paginated: boolean,
  where: string,
  writtenBy?: string,
): SessionMetaLine;
function placed(
  line: Wire<BodyLine>,
  previous: number,
  paginated: boolean,
  where: string,
  writtenBy?: string,
): BodyLine;
function placed(
  line: Wire<RolloutLine>,
  previous: number,
  paginated: boolean,
  where: string,
  writtenBy?: string,
): RolloutLine {
  if (paginated && line.ordinal === undefined) {
    throw refusal(
      where,
      "no ordinal under a paginated header, where Codex numbers every line",
      writtenBy,
    );
  }
  if (!paginated && line.ordinal !== undefined) {
    throw refusal(
      where,
      `ordinal ${line.ordinal} under a legacy header, where Codex numbers no line`,
      writtenBy,
    );
  }

  return { ...line, ordinal: line.ordinal ?? previous + 1 } as RolloutLine;
}

// A rollout from its rows, each a line of the file: the first the header, held to its shape, the rest body lines
// held to theirs, numbered from 1 as the file numbers them; no string ever holds more than one row.
async function rolloutOf(path: string, rows: AsyncGenerator<string>): Promise<Rollout> {
  const head = await rows.next();
  const header = checkedHeader(`${path}:1`, parseJson(`${path}:1`, head.done ? "" : head.value));
  const paginated = header.payload.history_mode === PAGINATED;
  const writtenBy = header.payload.cli_version;
  const meta = placed(header, -1, paginated, `${path}:1`, writtenBy);
  const lines: BodyLine[] = [];
  let number = 1;
  let previous = meta.ordinal;
  for await (const row of rows) {
    number += 1;
    const where = `${path}:${number}`;
    const line = placed(bodyLine(where, row, writtenBy), previous, paginated, where, writtenBy);
    previous = line.ordinal;
    lines.push(line);
  }

  return { path, meta, lines };
}

// The newline, the byte the retained prefix must end on.
const NEWLINE = 0x0a;

// The first `bytes` of the file in chunks, read and no more, as Codex reads a base up to the offset
// (model_context.rs): a file that ends first is refused before anything is parsed, and a prefix whose last byte is
// no newline is refused as the stream ends, before the row the cut splits is given to be parsed.
async function* prefixChunks(
  path: string,
  handle: FileHandle,
  bytes: number,
): AsyncGenerator<Buffer> {
  const { size } = await handle.stat();
  if (size < bytes)
    throw refusal(path, `the file ends at byte ${size}, before end_byte_offset ${bytes}`);

  let last: number | undefined;
  for await (const chunk of handle.createReadStream({
    start: 0,
    end: bytes - 1,
    autoClose: false,
  })) {
    const piece = chunk as Buffer;
    if (piece.length > 0) last = piece.at(-1);
    yield piece;
  }
  if (last !== NEWLINE) throw refusal(path, `end_byte_offset ${bytes} does not end a line`);
}

// The retained prefix of a rollout another's header names: the lines before the offset, the last one ending at
// it, each held to the shape as it streams past, their ordinals before the cut and the last one the cut's
// predecessor, each reading held apart from the other (ordinal.rs numbers the lines, the recorder counts the
// bytes). An offset of 0 keeps no line, and this reader requires a retained prefix to hold its header (Codex
// refuses the ordinal cut at 0 and checks that the file reaches the offset, rollout_lineage.rs).
async function readRetained(path: string, position: HistoryPosition): Promise<Rollout> {
  const bytes = position.end_byte_offset;
  if (bytes === 0) throw refusal(path, "end_byte_offset 0 keeps no line, not even the header");

  await using handle = await open(path);
  await using rows = lines(prefixChunks(path, handle, bytes));
  const rollout = await rolloutOf(path, rows);
  const cut = position.end_ordinal_exclusive;
  if (rollout.meta.ordinal >= cut) {
    throw refusal(
      path,
      `header ordinal ${rollout.meta.ordinal} is not before end_ordinal_exclusive ${cut}, the first ordinal not retained`,
      rollout.meta.payload.cli_version,
    );
  }

  const last = rollout.lines.at(-1)?.ordinal ?? rollout.meta.ordinal;
  if (last !== cut - 1 || rollout.lines.some((line) => line.ordinal >= cut)) {
    throw refusal(
      path,
      `the ${rollout.lines.length + 1} lines before end_byte_offset ${bytes} end at ordinal ${last}, where end_ordinal_exclusive ${cut} names ${cut - 1} as the last retained`,
      rollout.meta.payload.cli_version,
    );
  }

  return rollout;
}

// A rollout whose header names a history base continues it: its mode paginated (the one Codex follows a base
// under), its header at the first ordinal not retained, its own lines after it, as Codex numbers them (ordinal.rs).
function checkContinues(rollout: Rollout, base: HistoryPosition): void {
  const { meta } = rollout;
  const mode = meta.payload.history_mode;
  const cut = base.end_ordinal_exclusive;
  if (mode !== PAGINATED) {
    throw refusal(
      `${rollout.path}:1`,
      `a history_base under history_mode ${JSON.stringify(mode)}, which Codex follows under "${PAGINATED}" alone`,
      meta.payload.cli_version,
    );
  }
  if (meta.ordinal !== cut) {
    throw refusal(
      `${rollout.path}:1`,
      `header ordinal ${meta.ordinal}, where its history_base's end_ordinal_exclusive ${cut} is the ordinal Codex gives the header`,
      meta.payload.cli_version,
    );
  }

  const behind = rollout.lines.findIndex((line) => line.ordinal <= cut);
  if (behind !== -1) {
    throw refusal(
      `${rollout.path}:${behind + 2}`,
      `ordinal ${rollout.lines[behind]?.ordinal}, which does not continue past end_ordinal_exclusive ${cut}`,
      meta.payload.cli_version,
    );
  }
}

// The base a rollout names is the thread's own earlier rollout, paginated: a fork's base is another thread's,
// which the reader does not follow.
function checkBase(prior: Rollout, successor: Rollout): void {
  const own = uuidSpelled(prior.meta.payload.id) ?? prior.meta.payload.id;
  const thread = uuidSpelled(successor.meta.payload.id) ?? successor.meta.payload.id;
  if (own !== thread) {
    throw refusal(
      `${prior.path}:1`,
      `the rollout belongs to another thread (${own}), a fork's base, which the reader does not follow`,
      prior.meta.payload.cli_version,
    );
  }
  if (prior.meta.payload.history_mode !== PAGINATED) {
    throw refusal(
      `${prior.path}:1`,
      `history_mode ${JSON.stringify(prior.meta.payload.history_mode)} on a rollout a history_base names, where Codex reads a base under "${PAGINATED}" alone`,
      prior.meta.payload.cli_version,
    );
  }
}

/**
 * The rollouts a thread's history is read from, oldest first: the file at `path`, and before it each rollout a
 * header's `history_base` names, found by the rollout id in its name under the home the file sits in (its
 * `sessions` and `archived_sessions` trees; the file's own directory outside a home), cut to its retained prefix.
 *
 * @throws {Error} a file cannot be read or holds a line out of its shape, a base is not under the roots, is named
 * twice there, is compressed, belongs to another thread, is not paginated, or ends elsewhere than the position
 * names, a successor's lines do not continue past the cut, or a base names a rollout already in the lineage
 */
export async function readLineage(path: string): Promise<Rollout[]> {
  // Resolved, so the files found under the roots and the leaf compare as one path each.
  const file = resolve(path);
  const leaf = await readRollout(file);
  const segments = [leaf];
  const { roots, depth } = lineageRootsOf(file);
  for (let newest = leaf; newest.meta.payload.history_base !== undefined; ) {
    const base = newest.meta.payload.history_base;
    const id = uuidSpelled(base.thread_id) ?? base.thread_id;
    const where = `${newest.path}:1`;
    const found = rolloutsUnder(roots, depth).filter((candidate) => candidate.rolloutId === id);
    const [first, ...rest] = found;
    if (first === undefined) {
      throw refusal(
        where,
        `no rollout ${id} under ${roots.join(" or ")}, which its history_base names`,
        newest.meta.payload.cli_version,
      );
    }
    if (rest.length > 0) {
      throw refusal(
        where,
        `rollout ${id}, which its history_base names, is ${found.length} files: ${found.map((candidate) => candidate.path).join(", ")}`,
        newest.meta.payload.cli_version,
      );
    }

    // The base is the file found, so a cycle is that file already in the lineage, whatever the leaf's own name.
    if (segments.some((segment) => segment.path === first.path)) {
      throw refusal(
        where,
        `a history_base naming rollout ${id}, the file ${first.path}, which is in its own lineage: a cycle`,
        newest.meta.payload.cli_version,
      );
    }
    if (first.compressed) {
      throw refusal(
        where,
        `rollout ${id}, which its history_base names, is kept compressed (${first.path}), which this plug-in does not read`,
        newest.meta.payload.cli_version,
      );
    }

    checkContinues(newest, base);
    const prior = await readRetained(first.path, base);
    checkBase(prior, newest);
    segments.unshift(prior);
    newest = prior;
  }

  return segments;
}
