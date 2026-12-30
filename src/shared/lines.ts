// The lines of a byte stream, split on the newline alone, each chunk scanned once and a line's pieces joined once at
// its end: the JSON Lines split for a line-by-line reader, so a file past the runtime's string limit reads. Not a
// library, each measured wrong for the job:
//   node's readline              -> takes U+2028 and U+2029 for line endings too, which JSON leaves unescaped in a string
//   split2 4.2.0                 -> re-splits its kept remainder on every chunk, quadratic in a line's length (a 100 MB
//                                   line arrives in 1600 chunks of 64 KiB)
//   @std/streams DelimiterStream -> its npm distribution names no license, which the notices gate requires, and types
//                                   its streams as the DOM's, which neither typecheck takes for node's pipeThrough
import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, chmod, lstat, open, rename, writeFile } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { isMissing } from "./fs.ts";
import { stagedFile } from "./temp.ts";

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
  /** A regular file, or none yet: staged in `directory` and renamed into place, in its mode where it has one. */
  | {
      readonly kind: "staged";
      readonly path: string;
      readonly directory: string;
      readonly mode: number | undefined;
    }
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
  // The directory as spelled, up to the last separator, so the kernel reaches one directory for the sibling and the
  // destination; dirname and join would collapse a `..` after a linked directory lexically, into another directory.
  const directory = path.slice(0, path.lastIndexOf("/") + 1);
  if (directory === path) return { kind: "direct", path };

  const entry = await entryAt(path);
  if (entry === undefined) return { kind: "staged", path, directory, mode: undefined };
  if (!entry.isFile()) return { kind: "direct", path };

  await access(path, constants.W_OK);

  return { kind: "staged", path, directory, mode: entry.mode & 0o7777 };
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
  const destination = await destinationOf(path);
  if (destination.kind === "direct") {
    await writeFile(destination.path, chunks);
    return;
  }

  const staged = `${destination.directory}.${randomBytes(6).toString("hex")}.part`;
  using _sibling = stagedFile(staged);
  // Not write-file-atomic: it takes the whole data in memory, the limit the stream removes.
  await writeFile(staged, chunks, { mode: destination.mode });
  if (destination.mode !== undefined) await chmod(staged, destination.mode);
  await rename(staged, destination.path);
}

/**
 * The lines of `chunks` decoded as UTF-8, without their newlines: a carriage return stays, an empty line between two
 * newlines is given, a final newline ends the last line, and a last line without one is given as it stands.
 */
export async function* lines(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  const pieces: string[] = [];
  for await (const chunk of chunks) {
    let text = decoder.write(chunk);
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n")) {
      pieces.push(text.slice(0, at));
      yield pieces.join("");
      pieces.length = 0;
      text = text.slice(at + 1);
    }
    if (text.length > 0) pieces.push(text);
  }

  const last = pieces.join("") + decoder.end();
  if (last.length > 0) yield last;
}

/**
 * The lines of the file at `path`, as `lines` gives them, read in pieces of `highWaterMark` bytes (the stream's
 * default when none); the file is closed when the iteration ends, a refusal that ends it early included.
 */
export async function* fileLines(path: string, highWaterMark?: number): AsyncGenerator<string> {
  // autoClose is off: the stream's end leaves the descriptor open and the handle's disposal closes it; an early exit
  // destroys the stream, which closes it on its own.
  await using handle = await open(path);
  yield* lines(handle.createReadStream({ highWaterMark, autoClose: false }));
}
