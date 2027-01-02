// The lines of a byte stream, split on the newline alone, each chunk scanned once and a line's pieces joined once at
// its end: the JSON Lines split for a line-by-line reader, so a file past the runtime's string limit reads. Not a
// library, each measured wrong for the job:
//   node's readline              -> takes U+2028 and U+2029 for line endings too, which JSON leaves unescaped in a string
//   split2 4.2.0                 -> re-splits its kept remainder on every chunk, quadratic in a line's length (a 100 MB
//                                   line arrives in 1600 chunks of 64 KiB)
//   @std/streams DelimiterStream -> its npm distribution names no license, which the notices gate requires, and types
//                                   its streams as the DOM's, which neither typecheck takes for node's pipeThrough
import { constants as bufferConstants } from "node:buffer";
import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, chmod, lstat, open, rename, writeFile } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { comp, map, wordWrap } from "@thi.ng/transducers";
import { iterator } from "@thi.ng/transducers-async";
import { beside, hasLastComponent, isMissing } from "../shared/paths.ts";
import { stagedPath } from "../shared/temp.ts";

// How much text a piece gathers before it goes out, about one write stream buffer.
const CHUNK_CHARS = 64 * 1024;

/**
 * The JSON Lines frame of `values`: each spelled by `spell` with its newline, one chunk per value. No JSON Lines
 * library gives that chunk through JSON.stringify, where alone a kept number literal spells as its digits
 * (js-jsonl, stream-chain's jsonl stringer, json-stream-lite, and json-ext checked).
 */
export function* framed<T>(
  values: Iterable<T>,
  spell: (value: T) => string = JSON.stringify,
): Generator<string> {
  for (const value of values) yield `${spell(value)}\n`;
}

/** The entry at `path` itself, and how the write reaches it. */
type Destination =
  /** A regular file, or none yet: staged beside it and renamed into place, in its mode where it has one. */
  | { readonly kind: "staged"; readonly path: string; readonly mode: number | undefined }
  /** A link, a FIFO, a device, a socket, or no name at all: written through, the kernel resolving it. */
  | { readonly kind: "direct"; readonly path: string };

// The entry at `path` itself, a link as the link, or undefined where nothing is there.
async function entryAt(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

// lstat reads the entry itself: a rename replaces whatever sits at the path, so only a regular file, or none yet, is
// staged and renamed, and a link (`from --out /dev/stdout`, a FIFO a reader waits on) is written through, the kernel
// resolving it. Resolving it here would miss what the kernel knows: a relative target counts from the link's own
// directory, not from a path through a linked one, and a target name is bytes, not text.
async function destinationOf(path: string): Promise<Destination> {
  // No last component names nothing a sibling could stand beside.
  if (!hasLastComponent(path)) return { kind: "direct", path };

  const entry = await entryAt(path);
  if (entry === undefined) return { kind: "staged", path, mode: undefined };
  if (!entry.isFile()) return { kind: "direct", path };

  await access(path, constants.W_OK);

  return { kind: "staged", path, mode: entry.mode & 0o7777 };
}

/**
 * Writes `chunks` to `path` as node's writeFile streams them. A regular file, or none yet, is staged beside it as a
 * short-named sibling and renamed into place in its mode, so a failure or a signal mid-stream leaves `path` as it
 * was and no sibling, where writeFile alone truncates its destination first. A link, a FIFO, a device, or a socket
 * is written through as a direct write would, the kernel resolving it, and a failure there leaves what it left.
 *
 * @throws {Error} `path` is a file this process may not write, as a direct write would say, or its directory
 *   admits no new file or rename, which replacing a file there takes where a direct write took the file alone
 */
export async function writeStaged(
  path: string,
  chunks: Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array>,
): Promise<void> {
  const staged = await stageWrite(path, chunks);
  try {
    await staged.commit();
  } finally {
    staged.discard();
  }
}

/** A write staged and not yet in place: `commit` puts it there, `discard` removes what staging left, after a commit nothing. */
export interface StagedWrite {
  readonly commit: () => Promise<void>;
  readonly discard: () => void;
}

/**
 * Stages `chunks` for `path` as writeStaged would, without the final step: a regular file, or none yet, is written
 * beside its destination and renamed into place at `commit`; a link, a FIFO, a device, or a socket has nothing to
 * stage and is written through at `commit`. Several destinations staged first and committed after leave every one
 * as it was when any staging fails. Not a library: write-file-atomic, steno and their kind take the whole data in
 * memory, stage one file alone with no commit step to hold across a set, and write through no link or FIFO; the
 * stream, the two-phase commit across several files, and the direct passthrough are this function's.
 *
 * @throws {Error} as writeStaged throws, at staging
 */
export async function stageWrite(
  path: string,
  chunks: Iterable<string | Uint8Array> | AsyncIterable<string | Uint8Array>,
): Promise<StagedWrite> {
  const destination = await destinationOf(path);
  if (destination.kind === "direct") {
    return { commit: () => writeFile(destination.path, chunks), discard: () => {} };
  }

  const staged = beside(destination.path, `.${randomBytes(6).toString("hex")}.part`);
  const sibling = stagedPath(staged);
  try {
    // Not write-file-atomic: it takes the whole data in memory, the limit the stream removes.
    await writeFile(staged, chunks, { mode: destination.mode });
    if (destination.mode !== undefined) await chmod(staged, destination.mode);
  } catch (error) {
    sibling[Symbol.dispose]();
    throw error;
  }

  return {
    commit: () => rename(staged, destination.path),
    discard: () => sibling[Symbol.dispose](),
  };
}

/**
 * The text of `lines` in pieces of about `size` characters: lines gather until the next would pass the size, and
 * a line past it on its own is a piece of its own, so fewer chunks reach the destination than a line at a time
 * hands it (a write stream and writeFile submit each chunk they are given). The gathering is wordWrap over the
 * lines with no delimiter between them, each piece one partition, run over the async source by
 * @thi.ng/transducers-async's iterator.
 */
export function chunked(
  lines: AsyncIterable<string> | Iterable<string>,
  size = CHUNK_CHARS,
): AsyncIterableIterator<string> {
  return iterator(
    comp(
      wordWrap(size, { delim: 0 }),
      map((piece: readonly string[]) => piece.join("")),
    ),
    lines,
  );
}

/** The words for a line past `limit` UTF-16 code units, which this reader cannot hold as one string. */
export function tooLongText(limit: number): string {
  return `a line of more than ${limit} UTF-16 code units, more than this reader holds as one string`;
}

/** A line past what this reader holds as one string (the engine's maximum, in UTF-16 code units): named by its number in place of the engine's own RangeError. */
export class LineTooLongError extends RangeError {
  readonly line: number;
  readonly limit: number;
  /** The words without the line, for a reader that names the file and line itself. */
  readonly detail: string;

  constructor(line: number, limit: number) {
    const detail = tooLongText(limit);
    super(`line ${line}: ${detail}`);
    this.name = "LineTooLongError";
    this.line = line;
    this.limit = limit;
    this.detail = detail;
  }
}

/**
 * The lines of `lines` with a LineTooLongError raised among them replaced by `name` of it: a reader names the file
 * it reads in its own refusal, whichever draw of the lines (the first one included) meets the line.
 */
export async function* namedLines(
  lines: AsyncIterable<string>,
  name: (error: LineTooLongError) => Error,
): AsyncGenerator<string> {
  try {
    yield* lines;
  } catch (error) {
    throw error instanceof LineTooLongError ? name(error) : error;
  }
}

/**
 * The lines of `chunks` decoded as UTF-8, without their newlines: a carriage return stays, an empty line between two
 * newlines is given, a final newline ends the last line, and a last line without one is given as it stands.
 *
 * @throws {LineTooLongError} a line holds more than `limit` UTF-16 code units (the engine's maximum string, where
 *   none is given), named by its number before the engine refuses to join it
 */
export async function* lines(
  chunks: AsyncIterable<Buffer>,
  limit = bufferConstants.MAX_STRING_LENGTH,
): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  const pieces: string[] = [];
  let held = 0;
  let line = 1;
  const take = (text: string): void => {
    if (held + text.length > limit) throw new LineTooLongError(line, limit);
    held += text.length;
    pieces.push(text);
  };
  for await (const chunk of chunks) {
    let text = decoder.write(chunk);
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n")) {
      take(text.slice(0, at));
      yield pieces.join("");
      pieces.length = 0;
      held = 0;
      line += 1;
      text = text.slice(at + 1);
    }
    if (text.length > 0) take(text);
  }

  take(decoder.end());
  const last = pieces.join("");
  if (last.length > 0) yield last;
}

/**
 * The lines of the file at `path`, as `lines` gives them, read in pieces of `highWaterMark` bytes (the stream's
 * default when none) and held to `limit` UTF-16 code units each (the engine's maximum string when none); the file
 * is closed when the iteration ends, a refusal that ends it early included.
 */
export async function* fileLines(
  path: string,
  highWaterMark?: number,
  limit?: number,
): AsyncGenerator<string> {
  // autoClose is off: the stream's end leaves the descriptor open and the handle's disposal closes it; an early exit
  // destroys the stream, which closes it on its own.
  await using handle = await open(path);
  yield* lines(handle.createReadStream({ highWaterMark, autoClose: false }), limit);
}
