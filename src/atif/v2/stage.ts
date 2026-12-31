// A trajectories document written from its stream (AtifStream), so a document larger than the heap writes: each
// trajectory's steps are spelled as they arrive into a file under a temp root and a hydration summary of each is
// kept, the headers are hydrated and spelled when the stream ends (write.ts spells every record as it does for a
// document in memory), every line of the file goes through the writer's check in file order before any byte
// leaves, and the lines are then copied out, to the file, the archive, or a byte stream. Same document, same
// bytes as writeAtifV2 gives it whole.
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { JsonObject } from "../../shared/json.ts";
import { chunked, fileLines, framed } from "../../shared/lines.ts";
import { tempRoot } from "../../shared/temp.ts";
import { type Blobs, writeArchive } from "../document/blobs.ts";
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
import { writeCheck } from "./read.ts";
import {
  declaredOf,
  extensionRecord,
  namedFile,
  refusedForWrite,
  sessionRecord,
  stepRecord,
  stringifyRecord,
  trajectoryRecord,
  writeOut,
} from "./write.ts";

const STAGED_FILE = "steps.jsonl";

/** One trajectory after its steps streamed by: its ids, a hydration summary per step (one per line it staged), and its header. */
interface StagedTrajectory {
  readonly entry: StreamedTrajectory;
  readonly steps: Step[];
  readonly trajectory: Trajectory;
}

/** What staging gathers beside the staged file: each trajectory in order, and the stream's tail. */
interface Staging {
  readonly trajectories: StagedTrajectory[];
  tail: StreamTail | undefined;
}

/** The file's text in pieces, given as many times as asked, with its UTF-8 size (the check's count), the same text a line at a time, and the blobs the document names. */
interface StagedDocument extends AsyncIterable<string> {
  readonly byteLength: number;
  readonly lines: () => AsyncGenerator<string>;
  readonly blobs: Blobs;
}

// A compaction naming events is renumbered by hydration once the steps are known, after this writer spelled the
// step: no reader writes one, so the step is refused by name rather than spelled wrong.
function spelledStep(entry: StreamedTrajectory, step: Step, index: number): string {
  const { compaction } = step;
  if (compaction?.event_id_start !== undefined || compaction?.event_id_end !== undefined) {
    throw new Error(
      `the streaming writer spells step ${index + 1} of trajectory "${entry.trajectory_id}" as it arrives and resolves no compaction event range; write the document whole`,
    );
  }

  return stringifyRecord(
    stepRecord(
      { session_id: entry.session_id, trajectory_id: entry.trajectory_id, trajectory: entry },
      step,
      index,
    ),
  );
}

// The header's numbering is the one the steps were spelled under, or the file would number them apart from its record.
function numberedAlike(entry: StreamedTrajectory, trajectory: Trajectory): void {
  if ((entry.first_step_id ?? 1) === (trajectory.first_step_id ?? 1)) return;

  throw new Error(
    `trajectory "${entry.trajectory_id}" streamed its steps from ${entry.first_step_id ?? 1} and its header from ${trajectory.first_step_id ?? 1}`,
  );
}

/**
 * One trajectory's step lines as they are spelled, a summary of each kept on `steps`; the header given back when
 * they end. The steps are drawn through `await using`, so a refusal mid-way returns the store's generator and
 * what it holds open (a file) goes.
 */
async function* stepLines(
  entry: StreamedTrajectory,
  steps: Step[],
): AsyncGenerator<string, Trajectory> {
  await using given = entry.steps;
  let next = await given.next();
  while (!next.done) {
    yield `${spelledStep(entry, next.value, steps.length)}\n`;
    steps.push(hydrationStep(next.value));
    next = await given.next();
  }
  numberedAlike(entry, next.value);

  return next.value;
}

/** Every trajectory's step lines in order, each trajectory kept on `staging` as its steps end, the tail when the last does. */
async function* stagedLines(stream: AtifStream, staging: Staging): AsyncGenerator<string> {
  await using trajectories = stream.trajectories;
  let next = await trajectories.next();
  while (!next.done) {
    const steps: Step[] = [];
    const trajectory = yield* stepLines(next.value, steps);
    staging.trajectories.push({ entry: next.value, steps, trajectory });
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

// The file's lines in their order: the meta, the sessions, each trajectory's record then its staged step lines
// (as many as it kept summaries, read on from the one staged file), the extension records.
async function* fileLinesOf(
  meta: JsonObject,
  declared: AtifTrajectory,
  staged: readonly StagedTrajectory[],
  file: string,
): AsyncGenerator<string> {
  yield* framed([meta, ...declared.sessions.map(sessionRecord)], stringifyRecord);
  await using lines = fileLines(file);
  for (const [index, entry] of declared.trajectories.entries()) {
    yield `${stringifyRecord(trajectoryRecord(entry))}\n`;
    const count = staged[index]?.steps.length ?? 0;
    for (let at = 0; at < count; at += 1) {
      const line = await lines.next();
      if (line.done) {
        throw new Error(`the staged file ends before step ${at + 1} of trajectory ${index}`);
      }
      yield `${line.value}\n`;
    }
  }
  yield* framed(declared.extensions.map(extensionRecord), stringifyRecord);
}

// Every line through the writer's check in file order, before any byte leaves; the byte count sizes tar's document
// entry.
async function checkedLines(lines: () => AsyncGenerator<string>): Promise<number> {
  try {
    const check = writeCheck();
    let byteLength = 0;
    for await (const line of lines()) {
      byteLength += Buffer.byteLength(line);
      check.take(line.slice(0, -1));
    }
    check.finish();

    return byteLength;
  } catch (error) {
    return refusedForWrite(error);
  }
}

/**
 * Stages `stream` under `root`: every trajectory's steps to one file in order, the headers hydrated when the stream
 * ends, and every line of the document checked. The text given back reads the staged file again on each iteration,
 * so the root lives while it is read.
 *
 * @throws {AtifError} the document would not read back as valid ATIF; the rule and the offending line are named
 */
async function staged(root: string, stream: AtifStream): Promise<StagedDocument> {
  const file = join(root, STAGED_FILE);
  const staging: Staging = { trajectories: [], tail: undefined };
  await pipeline(Readable.from(chunked(stagedLines(stream, staging))), createWriteStream(file));
  const { tail, trajectories } = staging;
  if (tail === undefined) throw new Error("the stream ended without its tail");

  const { meta, declared } = declaredOf(hydrate(summaryDocument(stream, trajectories, tail)));
  const lines = () => fileLinesOf(meta, declared, trajectories, file);
  const byteLength = await checkedLines(lines);

  return { byteLength, lines, blobs: tail.blobs, [Symbol.asyncIterator]: () => chunked(lines()) };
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
 * The bytes of `stream` as an ATIF v2 file, the NDJSON text one line per chunk or, with `archive`, the .atif.tar.zst
 * holding the blobs too, given once the whole document is staged and checked; the text carries no blob. The temp
 * root the steps pass through lives until the bytes are consumed or the iteration returns early.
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

  yield* archive ? writeArchive(document, document.blobs) : utf8Lines(document.lines());
}
