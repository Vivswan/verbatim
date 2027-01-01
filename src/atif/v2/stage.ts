// A trajectories document written from its stream (AtifStream), so a document larger than the heap writes: each
// trajectory's steps are spelled as they arrive into a file under a temp root, in pieces where one string would not
// hold a step's record, each held to the record rules as it is spelled and a hydration summary of each kept; the
// headers are hydrated and spelled when the stream ends, the document's records go through the writer's check in
// file order before any byte leaves, and the bytes are then copied out, the staged steps as they lie. Same
// document, same bytes as writeAtifV2 gives it whole.

import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { stringifyChunked } from "@discoveryjs/json-ext";
import { transform } from "neotraverse/safe";
import { isNumberLiteral, type JsonObject, type JsonValue } from "../../shared/json.ts";
import { chunked, framed } from "../../shared/lines.ts";
import { tempRoot } from "../../shared/temp.ts";
import { type Blobs, writeArchive } from "../document/blobs.ts";
import { numberedAlike } from "../document/model.ts";
import type {
  AtifStream,
  AtifTrajectory,
  Step,
  StreamedTrajectory,
  StreamTail,
  Trajectory,
  TrajectoryWithSteps,
} from "../document/records.ts";
import { utf8Lines } from "../document/util.ts";
import { hydrate, hydrationStep } from "./hydrate.ts";
import { checkedLine, checkedRecord, writeCheck } from "./read.ts";
import {
  declaredOf,
  extensionRecord,
  namedFile,
  refusedForWrite,
  type StepEnvelope,
  sessionRecord,
  stepRecord,
  stringifyRecord,
  trajectoryRecord,
  writeOut,
} from "./write.ts";

const STAGED_FILE = "steps.jsonl";

// The magnitude from which JSON.stringify spells an integer as an exponent, as stringifyRecord spells every unsafe one.
const EXPONENT_FROM = 1e21;

/** One trajectory after its steps streamed by: its ids, a hydration summary per step, its header, and where its step lines lie in the staged file. */
interface StagedTrajectory {
  readonly entry: StreamedTrajectory;
  readonly steps: Step[];
  readonly trajectory: Trajectory;
  readonly start: number;
  readonly end: number;
}

/** What staging gathers beside the staged file: each trajectory in order, the bytes staged so far, the line of the last record staged, and the stream's tail. */
export interface Staging {
  readonly trajectories: StagedTrajectory[];
  bytes: number;
  line: number;
  tail: StreamTail | undefined;
}

/** The file's text in pieces, given as many times as asked, with its UTF-8 size (the check's count) and the blobs the document names. */
interface StagedDocument extends AsyncIterable<string> {
  readonly byteLength: number;
  readonly pieces: () => AsyncGenerator<string>;
  readonly blobs: Blobs;
}

/** How a record is spelled as one string: stringifyRecord, or, in a test, a spelling that raises the engine's refusal. */
type Spell = (record: JsonObject) => string;

function envelopeOf(entry: StreamedTrajectory): StepEnvelope {
  return { session_id: entry.session_id, trajectory_id: entry.trajectory_id, trajectory: entry };
}

// A compaction naming events is renumbered by hydration once the steps are known, after this writer spelled the
// step: no reader writes one, so the step is refused by name rather than spelled wrong.
function withoutEventRange(entry: StreamedTrajectory, step: Step, index: number): void {
  const { compaction } = step;
  if (compaction?.event_id_start !== undefined || compaction?.event_id_end !== undefined) {
    throw new Error(
      `the streaming writer spells step ${index + 1} of trajectory "${entry.trajectory_id}" as it arrives and resolves no compaction event range; write the document whole`,
    );
  }
}

// A value as a JSON spelling reads it back: a property left undefined is absent, an array slot left undefined is
// null (JSON.stringify and stringifyChunked alike), so a record spelled in pieces is held to the rules in that
// shape, as the one-string branch holds its parsed spelling. A kept number literal is a leaf, an object to the
// library.
function spelledShape(value: JsonValue): JsonValue {
  return transform(value, (node, edit) => {
    if (isNumberLiteral(node.value)) return edit.skip();
    if (node.value !== undefined) return undefined;

    return typeof node.key === "number" ? edit.replace(null) : edit.remove();
  });
}

/** A record's line as spelled: one string, or, where the engine holds none that long, pieces that concatenate to it. */
export type RecordSpelling = { readonly text: string } | { readonly pieces: Iterable<string> };

// The pieces' refusal of a leaf stringifyChunked spells otherwise than `spell` does.
function noPieceHolds(leaf: string): Error {
  return new Error(
    `the streaming writer spells a record past the engine's maximum string in pieces, and no piece holds ${leaf}`,
  );
}

/**
 * A record's line: the one string `spell` gives, or, where the engine refuses to build it (a RangeError, the record
 * past the engine's maximum string), the pieces @discoveryjs/json-ext's stringifyChunked spells it in, the same
 * text. The pieces take no raw JSON, so an integer past the safe range and below 1e21, which `spell` writes in
 * exponent notation where the pieces would write digits, is refused by name there; from 1e21 both spell the
 * exponent. A kept number literal, which `spell` writes as its text, is refused by name there too.
 */
export function recordSpelling(record: JsonObject, spell: Spell = stringifyRecord): RecordSpelling {
  try {
    return { text: spell(record) };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }

  // stringifyChunked's replacer returns a value, never a spelling, so no return keeps the text of every literal
  // (1.1.0: replaceValue in src/utils.js, printEntry and pushPrimitive in src/stringify-chunked.js).
  //   the literal itself -> walked as the object {"rawJSON":"-0"}
  //   a number           -> String(value): "0" for -0, rounded past 2^53
  //   a string           -> quoted
  const replacer = (_key: string, value: unknown): unknown => {
    if (isNumberLiteral(value)) throw noPieceHolds(`the kept number literal ${value.rawJSON}`);
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      !Number.isSafeInteger(value) &&
      Math.abs(value) < EXPONENT_FROM
    ) {
      throw noPieceHolds(`the integer ${value}, past the safe range`);
    }

    return value;
  };

  return { pieces: stringifyChunked(record, { replacer }) };
}

/**
 * One trajectory's step lines in pieces as they are spelled, each record held to the record rules as its spelled
 * line (checkedLine) or, in pieces, as the record (checkedRecord), a summary of each kept on `steps`, the bytes
 * counted on `staging`; the header given back when the steps end. The steps are drawn through `await using`, so a
 * refusal mid-way returns the store's generator and what it holds open (a file) goes.
 */
async function* stepPieces(
  entry: StreamedTrajectory,
  steps: Step[],
  staging: Staging,
  spell: Spell,
): AsyncGenerator<string, Trajectory> {
  await using given = entry.steps;
  const envelope = envelopeOf(entry);
  let next = await given.next();
  while (!next.done) {
    withoutEventRange(entry, next.value, steps.length);
    const record = stepRecord(envelope, next.value, steps.length);
    staging.line += 1;
    const spelling = recordSpelling(record, spell);
    if ("text" in spelling) {
      checkedLine(spelling.text, staging.line);
      staging.bytes += Buffer.byteLength(spelling.text);
      yield spelling.text;
    } else {
      checkedRecord(spelledShape(record) as JsonObject, staging.line);
      for (const piece of spelling.pieces) {
        staging.bytes += Buffer.byteLength(piece);
        yield piece;
      }
    }
    staging.bytes += 1;
    yield "\n";
    steps.push(hydrationStep(next.value));
    next = await given.next();
  }
  numberedAlike(entry, next.value);

  return next.value;
}

/**
 * Every trajectory's step lines in order, each trajectory kept on `staging` with its byte range as its steps end,
 * the tail when the last does. Each trajectory's steps are delegated to (yield*), so a return from below (the
 * staging write failed) reaches the steps and the store's generators go. `spell` is a test's stand-in for the
 * engine's refusal to spell a record as one string.
 */
export async function* stagedPieces(
  stream: AtifStream,
  staging: Staging,
  spell: Spell = stringifyRecord,
): AsyncGenerator<string> {
  await using trajectories = stream.trajectories;
  let next = await trajectories.next();
  while (!next.done) {
    const steps: Step[] = [];
    const start = staging.bytes;
    staging.line += 1;
    const trajectory = yield* stepPieces(next.value, steps, staging, spell);
    staging.trajectories.push({ entry: next.value, steps, trajectory, start, end: staging.bytes });
    next = await trajectories.next();
  }

  staging.tail = next.value;
}

/** The document the headers are hydrated and declared from: every trajectory with its header and its steps' summaries. */
function summaryDocument(
  stream: AtifStream,
  staged: readonly StagedTrajectory[],
  tail: {
    readonly meta: AtifTrajectory["meta"];
    readonly extensions: AtifTrajectory["extensions"];
  },
): AtifTrajectory {
  const trajectories: TrajectoryWithSteps[] = staged.map(({ entry, trajectory, steps }) => ({
    type: "trajectory",
    ...(entry.session_id === undefined ? {} : { session_id: entry.session_id }),
    trajectory_id: entry.trajectory_id,
    trajectory,
    steps,
  }));

  return { meta: tail.meta, sessions: stream.sessions, trajectories, extensions: tail.extensions };
}

// The bytes of the staged file from `start` up to `end`, decoded as the UTF-8 this writer staged, in the stream's
// pieces; nothing for an empty range.
async function* rangePieces(file: string, start: number, end: number): AsyncGenerator<string> {
  if (end <= start) return;

  const decoder = new StringDecoder("utf8");
  for await (const chunk of createReadStream(file, { start, end: end - 1 })) {
    yield decoder.write(chunk as Buffer);
  }
  const last = decoder.end();
  if (last.length > 0) yield last;
}

/** The document's header and extension lines, in file order around the staged steps. */
interface Framing {
  readonly head: readonly string[];
  readonly trajectories: readonly { readonly line: string; readonly staged: StagedTrajectory }[];
  readonly tail: readonly string[];
}

// The meta, the sessions, each trajectory's record, and the extension records, spelled as lines, and the staged
// trajectories each beside its line.
function framingOf(
  meta: JsonObject,
  declared: AtifTrajectory,
  staged: readonly StagedTrajectory[],
): Framing {
  return {
    head: [...framed([meta, ...declared.sessions.map(sessionRecord)], stringifyRecord)],
    trajectories: declared.trajectories.map((entry, index) => {
      const own = staged[index];
      if (own === undefined) throw new Error(`no staged steps for trajectory ${index}`);

      return { line: `${stringifyRecord(trajectoryRecord(entry))}\n`, staged: own };
    }),
    tail: [...framed(declared.extensions.map(extensionRecord), stringifyRecord)],
  };
}

// The document check, before any byte leaves: every record goes through the writer's check in file order as the
// writer spells it, so a spelling the reader refuses (an integer summed past the safe range, in exponent notation)
// is refused here as the whole writer refuses it. The headers and extensions go as their lines; each step goes as
// its summary spelled, which carries what the rules over the whole document read of the step and no payload
// (hydrationStep). The record check is the step's own line's, met as it was staged (stepPieces). The byte count
// sizes tar's document entry.
function checkedFraming(framing: Framing): number {
  try {
    const check = writeCheck();
    let byteLength = 0;
    const take = (line: string): void => {
      byteLength += Buffer.byteLength(line);
      check.take(line.slice(0, -1));
    };
    for (const line of framing.head) take(line);
    for (const { line, staged } of framing.trajectories) {
      take(line);
      const envelope = envelopeOf(staged.entry);
      staged.steps.forEach((summary, at) => {
        check.take(stringifyRecord(stepRecord(envelope, summary, at)));
      });
      byteLength += staged.end - staged.start;
    }
    for (const line of framing.tail) take(line);
    check.finish();

    return byteLength;
  } catch (error) {
    return refusedForWrite(error);
  }
}

// The file's text in pieces in their order: the meta and session lines, each trajectory's record then its staged
// step bytes as they lie, the extension lines.
async function* documentPieces(framing: Framing, file: string): AsyncGenerator<string> {
  yield* framing.head;
  for (const { line, staged } of framing.trajectories) {
    yield line;
    yield* rangePieces(file, staged.start, staged.end);
  }
  yield* framing.tail;
}

/**
 * Stages `stream` under `root`: every trajectory's steps to one file in order, each record held to the record
 * rules at its line as it is spelled, the headers hydrated when the stream ends, and the document's records
 * checked in file order. The text given back reads the staged file again on each iteration, so the root lives
 * while it is read.
 *
 * @throws {AtifError} the document would not read back as valid ATIF; the rule and the offending line are named
 */
async function staged(root: string, stream: AtifStream): Promise<StagedDocument> {
  const file = join(root, STAGED_FILE);
  const staging: Staging = {
    trajectories: [],
    bytes: 0,
    line: 1 + stream.sessions.length,
    tail: undefined,
  };
  try {
    await pipeline(Readable.from(chunked(stagedPieces(stream, staging))), createWriteStream(file));
  } catch (error) {
    return refusedForWrite(error);
  }
  const { tail, trajectories } = staging;
  if (tail === undefined) throw new Error("the stream ended without its tail");

  const { meta, declared } = declaredOf(hydrate(summaryDocument(stream, trajectories, tail)));
  const framing = framingOf(meta, declared, trajectories);
  const byteLength = checkedFraming(framing);
  const pieces = () => documentPieces(framing, file);

  return { byteLength, pieces, blobs: tail.blobs, [Symbol.asyncIterator]: () => chunked(pieces()) };
}

/**
 * Writes `stream` to `path` as writeAtifFile writes a document: a .atif.tar.zst archive holding the document and
 * its blobs, or a .atif.jsonl file with the blobs stored in a blobs/ tree beside it, checked whole before the
 * first byte is written, and replaced through a sibling renamed into place. The steps pass through a temp root
 * (src/shared/temp.ts), removed on every path.
 *
 * @throws {Error} `path` names no file (empty, ending in a separator, `.`, or `..`, or a directory), before any
 *   read of the stream
 * @throws {AtifError} the document would not read back as valid ATIF, or a blob does not hash to its digest
 */
export async function writeAtifStream(path: string, stream: AtifStream): Promise<void> {
  await namedFile(path);

  using root = tempRoot("verbatim-atif-");
  const document = await staged(root.path, stream);
  await writeOut(path, document, document.blobs);
}

/**
 * The bytes of `stream` as an ATIF v2 file, the NDJSON text in pieces of UTF-8 cut where the staged file's reads
 * fall (a piece may hold several lines, a line may span pieces) or, with `archive`, the .atif.tar.zst holding the
 * blobs too, given once the whole document is staged and checked; the text carries no blob. The temp root the steps
 * pass through lives until the bytes are consumed or the iteration returns early.
 *
 * @throws {AtifError} the document would not read back as valid ATIF, or, for the archive, a blob does not hash to
 *   its digest; thrown before anything is given back
 */
export async function* serializeAtifStream(
  stream: AtifStream,
  archive: boolean,
): AsyncGenerator<Uint8Array> {
  using root = tempRoot("verbatim-atif-");
  const document = await staged(root.path, stream);

  yield* archive ? writeArchive(document, document.blobs) : utf8Lines(document.pieces());
}
