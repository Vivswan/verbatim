// A line comes whole whatever the chunking: a text fed in pieces of every width from one byte up to its own length
// gives the same lines, a two-byte character split across two pieces included (the decoder carries the first byte
// over), U+2028 inside a line left where JSON leaves it, a carriage return kept, an empty line kept, a final newline
// ending the last line with no empty one after it, and a last line without a newline given as it stands.
import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { framed, lines, writeLines } from "../../src/shared/lines.ts";

// A child under node, the shipped runtime, writing lines that never end, so a signal finds the write in flight:
// the first line written, then a pause the signal lands in, then lines without end.
const ENDLESS_WRITE = `
  const { writeLines } = await import(${JSON.stringify(resolve(import.meta.dir, "../../src/shared/lines.ts"))});
  function* endless() {
    yield "1\\n";
    process.stdout.write("ready\\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    while (true) yield "more\\n";
  }
  await writeLines(process.argv[1], endless());
`;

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

// node's writeFile truncates its destination before it takes the first chunk, so a line source that fails midway
// would leave a partial file where a whole one stood; a sibling created with the default mode would publish a
// transcript the harness keeps private under 0600.
test("a line source that fails midway leaves the destination as it was and nothing staged beside it; one that finishes replaces it in its mode", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const path = join(scratch.path, "rows.jsonl");
  writeFileSync(path, "old\n", { mode: 0o600 });
  function* failing(): Generator<string> {
    yield "new\n";
    throw new Error("the source broke");
  }

  await expect(writeLines(path, failing())).rejects.toThrow("the source broke");
  expect(readFileSync(path, "utf8")).toBe("old\n");
  expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);

  await writeLines(path, framed([1, 2]));
  expect(readFileSync(path, "utf8")).toBe("1\n2\n");
  expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);
  expect(statSync(path).mode & 0o7777).toBe(0o600);
});

// A rename needs the directory alone, so a read-only transcript a direct write refuses would be replaced in
// silence; root, which no mode refuses, cannot see this.
test.skipIf(process.getuid?.() === 0)(
  "a destination this process may not write is refused as a direct write would refuse it, and stays",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
    const path = join(scratch.path, "rows.jsonl");
    writeFileSync(path, "old\n", { mode: 0o400 });

    await expect(writeLines(path, framed([1]))).rejects.toMatchObject({ code: "EACCES" });
    expect(readFileSync(path, "utf8")).toBe("old\n");
    expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);
  },
);

// A rename over a link replaces the link and leaves its target stale, where a direct write follows the link.
test("a destination that is a link keeps the link and updates its target", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const target = join(scratch.path, "real", "rows.jsonl");
  const link = join(scratch.path, "rows.jsonl");
  mkdirSync(dirname(target));
  writeFileSync(target, "old\n");
  symlinkSync(target, link);

  await writeLines(link, framed([1, 2]));
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, "utf8")).toBe("1\n2\n");
  expect([readdirSync(scratch.path).sort(), readdirSync(dirname(target))]).toEqual([
    ["real", "rows.jsonl"],
    ["rows.jsonl"],
  ]);
});

// A signal's default disposition unwinds nothing, so a staged sibling a thrown error removes would stay beside the
// untouched destination when the process is ended mid-stream; the staged path goes with the temp module's roots.
test("a process ended by SIGTERM mid-stream leaves the destination as it was and no sibling beside it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const path = join(scratch.path, "rows.jsonl");
  writeFileSync(path, "old\n");
  await using child = Bun.spawn(["node", "--input-type=module", "-e", ENDLESS_WRITE, path], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const ready = await child.stdout.getReader().read();
  expect(new TextDecoder().decode(ready.value)).toBe("ready\n");
  expect(readdirSync(scratch.path).length).toBe(2);

  child.kill("SIGTERM");
  await child.exited;
  expect([child.signalCode, await new Response(child.stderr).text()]).toEqual(["SIGTERM", ""]);
  expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);
  expect(readFileSync(path, "utf8")).toBe("old\n");
});
