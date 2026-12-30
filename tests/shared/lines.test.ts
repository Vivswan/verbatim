// A line comes whole whatever the chunking: a text fed in pieces of every width from one byte up to its own length
// gives the same lines, a two-byte character split across two pieces included (the decoder carries the first byte
// over), U+2028 inside a line left where JSON leaves it, a carriage return kept, an empty line kept, a final newline
// ending the last line with no empty one after it, and a last line without a newline given as it stands.
import { expect, test } from "bun:test";
import { lines } from "../../src/shared/lines.ts";

const TEXT = 'first\r\n{"text":"\u00e9\u2028\u00e8"}\n\nlast';
const LINES = ["first\r", '{"text":"\u00e9\u2028\u00e8"}', "", "last"];

async function* pieces(text: string, width: number): AsyncGenerator<Buffer> {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += width) yield bytes.subarray(at, at + width);
}

const WIDTHS = Array.from({ length: Buffer.byteLength(TEXT) }, (_, index) => index + 1);

test.each(WIDTHS)("the lines come whole from pieces of %d bytes", async (width) => {
  expect(await Array.fromAsync(lines(pieces(TEXT, width)))).toEqual(LINES);
});

test("a final newline ends the last line with no empty one after it, and nothing gives no line", async () => {
  expect(await Array.fromAsync(lines(pieces("a\nb\n", 1)))).toEqual(["a", "b"]);
  expect(await Array.fromAsync(lines(pieces("", 1)))).toEqual([]);
});
