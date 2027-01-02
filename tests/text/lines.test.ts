// A line comes whole whatever the chunking: a text fed in pieces of every width from one byte up to its own length
// gives the same lines, a two-byte character split across two pieces included (the decoder carries the first byte
// over), U+2028 inside a line left where JSON leaves it, a carriage return kept, an empty line kept, a final newline
// ending the last line with no empty one after it, and a last line without a newline given as it stands.
import { expect, setDefaultTimeout, test } from "bun:test";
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
import {
  chunked,
  fileLines,
  framed,
  LineTooLongError,
  lines,
  namedLines,
  writeStaged,
} from "../../src/text/lines.ts";
import { fifoReader, interruptedWrite, READY_THEN_HOLD } from "../helpers/host/child.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

// A child under node, the shipped runtime, writing lines that never end, so a signal finds the write in flight:
// the first line written, then a pause the signal lands in, then lines without end.
const ENDLESS_WRITE = `
  const { writeStaged } = await import(${JSON.stringify(resolve(import.meta.dir, "../../src/text/lines.ts"))});
  function* endless() {
    yield "1\\n";
    ${READY_THEN_HOLD}
    while (true) yield "more\\n";
  }
  await writeStaged(process.argv[1], endless());
`;
// A child under node writing two lines to /dev/stdout, as `verbatim from --out /dev/stdout` does, behind a shell's
// pipe into a second node that forwards them: a spawned child's own stdout is a socket, which no open reaches.
const STDOUT_WRITE = `
  const { framed, writeStaged } = await import(${JSON.stringify(resolve(import.meta.dir, "../../src/text/lines.ts"))});
  await writeStaged("/dev/stdout", framed([1, 2]));
`;
const FORWARD = "process.stdin.pipe(process.stdout);";
const PIPED_STDOUT_WRITE = 'node --input-type=module -e "$0" | node -e "$1"';

const TEXT = 'first\r\n{"text":"\u00e9\u2028\u00e8"}\n\nlast';
const LINES = ["first\r", '{"text":"\u00e9\u2028\u00e8"}', "", "last"];
const WIDTHS = Array.from({ length: Buffer.byteLength(TEXT) }, (_, index) => index + 1);

async function* pieces(text: string, width: number): AsyncGenerator<Buffer> {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += width) yield bytes.subarray(at, at + width);
}

test.each(WIDTHS)("the lines come whole from pieces of %d bytes", async (width) => {
  expect(await Array.fromAsync(lines(pieces(TEXT, width)))).toEqual(LINES);
});

// A line past what one string holds is named by its number before the engine's own RangeError at the join: a
// line at the limit passes, one code unit past it throws, the count restarts at each newline, and the decoder's
// last bytes (an incomplete sequence ending the file, read back as U+FFFD) count toward the last line.
test("a line past the limit throws LineTooLongError naming its line, at the limit's edge and at the decoder's last bytes", async () => {
  async function* chunks(parts: readonly Buffer[]): AsyncGenerator<Buffer> {
    yield* parts;
  }
  const all = (parts: readonly Buffer[], limit: number) =>
    Array.fromAsync(lines(chunks(parts), limit));

  await expect(all([Buffer.from("abcdefgh\nij")], 8)).resolves.toEqual(["abcdefgh", "ij"]);
  await expect(all([Buffer.from("abcdefghi\n")], 8)).rejects.toThrow(new LineTooLongError(1, 8));
  await expect(all([Buffer.from("ab\ncdefghijk")], 8)).rejects.toThrow(new LineTooLongError(2, 8));
  await expect(
    all([Buffer.from("abcd"), Buffer.from("efgh"), Buffer.from([0xe2])], 8),
  ).rejects.toThrow(new LineTooLongError(1, 8));
  await expect(all([Buffer.from("abcdefg"), Buffer.from([0xe2])], 8)).resolves.toEqual([
    "abcdefg\ufffd",
  ]);
});

// A reader names the file in its own refusal through namedLines, whichever draw meets the line: the first draw
// (an opening line past the limit) and a later one map alike, another error passes through as it is, and a file
// read through fileLines at a limit names the line it meets.
test("namedLines maps LineTooLongError from the first draw and a later one, passes other errors through, and fileLines holds its lines to the limit", async () => {
  async function* tooLong(after: readonly string[]): AsyncGenerator<string> {
    yield* after;
    throw new LineTooLongError(after.length + 1, 8);
  }
  async function* broken(): AsyncGenerator<string> {
    yield "a";
    throw new Error("the disk went away");
  }
  const name = (error: LineTooLongError) => new Error(`file.jsonl:${error.line}: ${error.detail}`);

  await expect(namedLines(tooLong([]), name).next()).rejects.toThrow(
    `file.jsonl:1: ${new LineTooLongError(1, 8).detail}`,
  );
  await expect(Array.fromAsync(namedLines(tooLong(["a", "b"]), name))).rejects.toThrow(
    "file.jsonl:3: a line of more than 8 UTF-16 code units",
  );
  await expect(Array.fromAsync(namedLines(broken(), name))).rejects.toThrow(
    new Error("the disk went away"),
  );

  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const file = join(dir.path, "rows.jsonl");
  writeFileSync(file, "ab\ncdefghijk\n");
  await expect(Array.fromAsync(fileLines(file, undefined, 8))).rejects.toThrow(
    new LineTooLongError(2, 8),
  );
  await expect(Array.fromAsync(fileLines(file))).resolves.toEqual(["ab", "cdefghijk"]);
});

// The pieces gather whole lines up to the size and split none: a piece reaching the size exactly ends there, the
// lines pending in a part-filled piece go out before a line that would pass the size, that line goes out alone
// when it is past the size itself, and nothing gives no piece.
test("lines gather into pieces of about the size, never split, a line past the size alone after the lines pending before it", async () => {
  async function* given(items: readonly string[]): AsyncGenerator<string> {
    yield* items;
  }

  expect(
    await Array.fromAsync(
      chunked(given(["aa\n", "bb\n", "d\n", "e\n", "cccccccccc\n", "fffff\n"]), 6),
    ),
  ).toEqual(["aa\nbb\n", "d\ne\n", "cccccccccc\n", "fffff\n"]);
  expect(await Array.fromAsync(chunked(["aaaaaa", "b", "cccccc", "dd"], 6))).toEqual([
    "aaaaaa",
    "b",
    "cccccc",
    "dd",
  ]);
  expect(await Array.fromAsync(chunked([], 6))).toEqual([]);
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

  await expect(writeStaged(path, failing())).rejects.toThrow("the source broke");
  expect(readFileSync(path, "utf8")).toBe("old\n");
  expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);

  await writeStaged(path, framed([1, 2]));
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

    await expect(writeStaged(path, framed([1]))).rejects.toMatchObject({ code: "EACCES" });
    expect(readFileSync(path, "utf8")).toBe("old\n");
    expect(readdirSync(scratch.path)).toEqual(["rows.jsonl"]);
  },
);

// A rename over a link replaces the link and leaves its target stale, or absent, where a direct write goes through
// the link to the target; the kernel resolves the link, so the write reaches what a direct write would.
test.each([
  ["present", "old\n"],
  ["absent", undefined],
])(
  "a destination that is a link to a target that is %s keeps the link and writes the target",
  async (_kind, before) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
    const target = join(scratch.path, "real", "rows.jsonl");
    const link = join(scratch.path, "rows.jsonl");
    mkdirSync(dirname(target));
    if (before !== undefined) writeFileSync(target, before);
    symlinkSync(target, link);

    await writeStaged(link, framed([1, 2]));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("1\n2\n");
    expect([readdirSync(scratch.path).sort(), readdirSync(dirname(target))]).toEqual([
      ["real", "rows.jsonl"],
      ["rows.jsonl"],
    ]);
  },
);

// The sibling must sit in the directory the kernel reaches for the destination: a `..` after a linked directory
// steps out of the link's target, where a lexical collapse of the spelling steps out of the link itself.
test("a destination spelled through a linked directory and `..` is staged where the kernel puts it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const out = join(scratch.path, "real", "out");
  mkdirSync(join(scratch.path, "real", "sub"), { recursive: true });
  mkdirSync(out);
  writeFileSync(join(out, "rows.jsonl"), "old\n");
  symlinkSync(join(scratch.path, "real", "sub"), join(scratch.path, "linked"));

  await writeStaged(`${scratch.path}/linked/../out/rows.jsonl`, framed([1, 2]));

  expect(readFileSync(join(out, "rows.jsonl"), "utf8")).toBe("1\n2\n");
  expect([readdirSync(scratch.path).sort(), readdirSync(out)]).toEqual([
    ["linked", "real"],
    ["rows.jsonl"],
  ]);
});

// A link's target is the kernel's to resolve: a relative `..` counts from the link's own directory, not from a path
// that reaches it through a linked directory, and a target name is bytes, not text. Reading the link and resolving
// it in the process would put the file elsewhere, or under a name with the bytes replaced.
test("a link is written through as the kernel resolves it: a relative target under a linked directory, and a target name outside UTF-8", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const physical = join(scratch.path, "real", "sub");
  const linkedDirectory = join(scratch.path, "linked");
  mkdirSync(physical, { recursive: true });
  symlinkSync(physical, linkedDirectory);
  symlinkSync(join("..", "rows.jsonl"), join(physical, "rows.jsonl"));

  await writeStaged(join(linkedDirectory, "rows.jsonl"), framed([1, 2]));

  expect(readFileSync(join(scratch.path, "real", "rows.jsonl"), "utf8")).toBe("1\n2\n");
  expect([readdirSync(scratch.path).sort(), readdirSync(physical)]).toEqual([
    ["linked", "real"],
    ["rows.jsonl"],
  ]);

  const bytesName = Buffer.from([0x74, 0xff, 0x2e, 0x6a, 0x73, 0x6f, 0x6e, 0x6c]);
  const bytesLink = join(scratch.path, "bytes.jsonl");
  symlinkSync(bytesName, bytesLink);

  await writeStaged(bytesLink, framed([3]));

  expect(readFileSync(Buffer.concat([Buffer.from(`${scratch.path}/`), bytesName]), "utf8")).toBe(
    "3\n",
  );
  expect([
    lstatSync(bytesLink).isSymbolicLink(),
    readdirSync(scratch.path, { encoding: "buffer" }).length,
  ]).toEqual([true, 4]);
});

// A path with no last component names nothing a sibling could stand beside: staging one would write it under a
// name of its own (the directory's, or one in the working directory) before the rename failed.
test.each([
  ["an empty path", () => ""],
  ["a path ending in a separator", (scratch: string) => `${scratch}/rows.jsonl/`],
])("%s is refused before a chunk is read, with nothing staged anywhere", async (_kind, pathOf) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  let pulled = false;
  function* source(): Generator<string> {
    pulled = true;
    yield "1\n";
  }

  await expect(writeStaged(pathOf(scratch.path), source())).rejects.toThrow();

  expect([pulled, readdirSync(scratch.path)]).toEqual([false, []]);
  expect(readdirSync(process.cwd()).filter((name) => name.endsWith(".part"))).toEqual([]);
});

// A rename over a FIFO would put a file where a reader's pipe was and leave the reader nothing; /dev/stdout, a link
// to the pipe, is written through the same way.
test("a destination that is a FIFO, /dev/stdout behind a pipe included, is written as it stands with nothing staged beside it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const fifo = join(scratch.path, "rows.jsonl");
  await using reader = fifoReader(fifo);

  await writeStaged(fifo, framed([1, 2]));

  expect([await new Response(reader.stdout).text(), await reader.exited]).toEqual(["1\n2\n", 0]);
  expect([readdirSync(scratch.path), lstatSync(fifo).isFIFO()]).toEqual([["rows.jsonl"], true]);

  await using child = Bun.spawn(["sh", "-c", PIPED_STDOUT_WRITE, STDOUT_WRITE, FORWARD], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect([
    await new Response(child.stdout).text(),
    await new Response(child.stderr).text(),
    await child.exited,
  ]).toEqual(["1\n2\n", "", 0]);
});

// A signal's default disposition unwinds nothing, so a staged sibling a thrown error removes would stay beside the
// untouched destination when the process is ended mid-stream; the staged path goes with the temp module's roots.
test("a process ended by SIGTERM mid-stream leaves the destination as it was and no sibling beside it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-lines-"));
  const path = join(scratch.path, "rows.jsonl");
  writeFileSync(path, "old\n");

  const left = await interruptedWrite(ENDLESS_WRITE, path);

  expect(left.besideAtReady).toHaveLength(2);
  expect(left).toMatchObject({
    ready: "ready\n",
    ended: ["SIGTERM", ""],
    beside: ["rows.jsonl"],
    content: "old\n",
  });
});
