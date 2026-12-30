// The lines of a byte stream, split on the newline alone, each chunk scanned once and a line's pieces joined once at
// its end: the JSON Lines split for a line-by-line reader, so a file past the runtime's string limit reads. Not a
// library, each measured wrong for the job:
//   node's readline              -> takes U+2028 and U+2029 for line endings too, which JSON leaves unescaped in a string
//   split2 4.2.0                 -> re-splits its kept remainder on every chunk, quadratic in a line's length (a 100 MB
//                                   line arrives in 1600 chunks of 64 KiB)
//   @std/streams DelimiterStream -> its npm distribution names no license, which the notices gate requires, and types
//                                   its streams as the DOM's, which neither typecheck takes for node's pipeThrough
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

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
