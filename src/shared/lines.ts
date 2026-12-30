// The lines of a byte stream, split on the newline alone, each chunk scanned once and a line's pieces joined once at
// its end: the JSON Lines split for a line-by-line reader, so a file past the runtime's string limit reads. Not a
// library, each measured wrong for the job:
//   node's readline              -> takes U+2028 and U+2029 for line endings too, which JSON leaves unescaped in a string
//   split2 4.2.0                 -> re-splits its kept remainder on every chunk, quadratic in a line's length (a 100 MB
//                                   line arrives in 1600 chunks of 64 KiB)
//   @std/streams DelimiterStream -> its npm distribution names no license, which the notices gate requires, and types
//                                   its streams as the DOM's, which neither typecheck takes for node's pipeThrough
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, open, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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

/** The file a write of `path` would reach: a link followed, a file the write may open, with its permission bits. */
interface Destination {
  readonly path: string;
  readonly mode: number | undefined;
}

// A rename needs the directory alone, so the destination is held to what a direct write needs: a link is followed
// to the file it names, and an existing file refuses a write it would refuse itself.
async function destinationOf(path: string): Promise<Destination> {
  try {
    const target = await realpath(path);
    await access(target, constants.W_OK);

    return { path: target, mode: (await stat(target)).mode & 0o7777 };
  } catch (error) {
    if (isMissing(error)) return { path, mode: undefined };
    throw error;
  }
}

/**
 * Writes `lines` to `path` through a short-named sibling renamed into place, in the mode and at the file `path`
 * already has, so a failure or a signal mid-stream leaves `path` as it was and no sibling: node's writeFile takes
 * the iterable chunk by chunk but truncates its destination first. write-file-atomic takes the whole data in memory,
 * the limit the stream removes.
 *
 * @throws {Error} `path` is a file this process may not write, as a direct write would say, or its directory
 *   admits no new file or rename, which replacing a file there takes where a direct write took the file alone
 */
export async function writeLines(path: string, lines: Iterable<string>): Promise<void> {
  const destination = await destinationOf(path);
  const staged = join(dirname(destination.path), `.${randomBytes(6).toString("hex")}.part`);
  using _sibling = stagedFile(staged);
  await writeFile(staged, lines, { mode: destination.mode });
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
