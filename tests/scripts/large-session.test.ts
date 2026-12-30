// V8 refuses a string past 0x1fffffe8 characters (node's buffer.constants.MAX_STRING_LENGTH), and a real
// claude-code session ran past it: a file read as one string, or an output joined into one, stops there while
// every line fits. The shipped program runs under node, the one runtime with that limit, so the built CLI reads
// and writes such a session here, each planted line by line; node's whole read of each file is the control.
//   read  -> one row and six 100 MB blank lines: the reader skips a blank line, so the measure is the read alone
//   write -> six rows of 100 MB of text each, which the reader gives back step by step
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWriteStream, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { projectSlug } from "../../src/harnesses/claude-code/session/locate.ts";
import { buildPackage, PACKAGE_BUILD_CAP } from "./fixtures.ts";

const V8_MAX_STRING_LENGTH = 0x1fffffe8;
const READ_SESSION_ID = "33333333-3333-4333-8333-333333333333";
const WRITE_SESSION_ID = "44444444-4444-4444-8444-444444444444";
const WORKSPACE = "/home/example/project";
const PAD_BYTES = 100 * 1024 * 1024;
const PAD_LINES = 6;
const RETAINED_ROWS = 6;
const RETAINED_BYTES = 100 * 1024 * 1024;
const WHOLE_READ = "require('node:fs').readFileSync(process.argv[1], 'utf8')";
const TOO_LONG = "Cannot create a string longer than 0x1fffffe8 characters";
// The read-back of the written document through the reader, by the source under node: no shipped operation reads an
// ATIF file back without a session writer or a profile.
const READ_BACK = `
  const { readAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../src/atif/v2/read.ts"))});
  const { document } = await readAtifFile(process.argv[1]);
  process.stdout.write(JSON.stringify(document.trajectories.map((entry) => entry.steps.map((step) => step.content?.[0]?.text?.length))));
`;
// The write's peak over the output's size: the rows as read, the document, and the reader's copy of it on the way
// out are each the text's size, and the runtime's slack is the rest.
const WRITE_RSS_FACTOR = 6;
// The cap holds the package build, the 629 MB write and read, and the 629 MB document written, read whole, and
// read back.
const CAP = PACKAGE_BUILD_CAP + 300_000;
const USER_ROW = {
  parentUuid: null,
  isSidechain: false,
  type: "user",
  message: { role: "user", content: "hello" },
  uuid: "00000000-0000-4000-8000-000000000001",
  timestamp: "2026-03-04T09:00:00.000Z",
  userType: "external",
  entrypoint: "cli",
  cwd: WORKSPACE,
  sessionId: READ_SESSION_ID,
  version: "2.1.353",
  gitBranch: "main",
};

let scratch: ReturnType<typeof mkdtempDisposableSync>;
let dist: string;

/** A run of node with `args` from the built package, and what it printed, exited with, and peaked at. */
interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly maxRSS: number;
}

// The read's lines: one row, then PAD_LINES blank lines of PAD_BYTES.
function* paddedLines(): Generator<string> {
  yield `${JSON.stringify(USER_ROW)}\n`;
  const pad = " ".repeat(PAD_BYTES);
  for (let index = 0; index < PAD_LINES; index += 1) yield `${pad}\n`;
}

// The write's lines: RETAINED_ROWS user rows chained by uuid, each carrying RETAINED_BYTES of text the reader keeps.
function* retainedLines(): Generator<string> {
  const text = "a".repeat(RETAINED_BYTES);
  let parentUuid: string | null = null;
  for (let index = 0; index < RETAINED_ROWS; index += 1) {
    const uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    const row = {
      ...USER_ROW,
      parentUuid,
      uuid,
      timestamp: `2026-03-04T09:00:${String(index).padStart(2, "0")}.000Z`,
      sessionId: WRITE_SESSION_ID,
      message: { role: "user", content: text },
    };
    yield `${JSON.stringify(row)}\n`;
    parentUuid = uuid;
  }
}

/** The session file of `sessionId` under `home`, its lines streamed so no string holds the file. */
async function plantSession(
  home: string,
  sessionId: string,
  lines: Iterable<string>,
): Promise<string> {
  const dir = join(home, "projects", projectSlug(WORKSPACE));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  await pipeline(Readable.from(lines), createWriteStream(path));

  return path;
}

function node(args: readonly string[]): Run {
  const child = Bun.spawnSync(["node", ...args], { cwd: dist, stdout: "pipe", stderr: "pipe" });
  if (child.resourceUsage === undefined) throw new Error("the child's resource usage was not read");

  return {
    code: child.exitCode ?? -1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    maxRSS: child.resourceUsage.maxRSS,
  };
}

beforeAll(() => {
  scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-large-session-"));
  dist = buildPackage(scratch.path, "0.0.0-built");
}, PACKAGE_BUILD_CAP);

afterAll(() => {
  scratch[Symbol.dispose]();
});

test(
  "the built CLI under node reads a session file past the engine's maximum string length, which node's whole-file read refuses",
  async () => {
    const home = join(scratch.path, "read-home");
    const path = await plantSession(home, READ_SESSION_ID, paddedLines());
    expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);

    const whole = node(["-e", WHOLE_READ, path]);
    expect([whole.code, whole.stderr]).toEqual([1, expect.stringContaining(TOO_LONG)]);

    const read = node([
      join(dist, "cli.js"),
      "from",
      "claude-code",
      "--home",
      home,
      "--id",
      READ_SESSION_ID,
    ]);
    expect(read.stderr).toBe("");
    expect(read.code).toBe(0);
    const records = read.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string });
    expect(records.filter((record) => record.type === "step")).toHaveLength(1);
  },
  CAP,
);

test(
  "the built CLI under node writes a session whose retained text sums past the engine's maximum string length, which node's whole read of the output refuses, and the reader gives every step back",
  async () => {
    const home = join(scratch.path, "write-home");
    await plantSession(home, WRITE_SESSION_ID, retainedLines());
    const out = join(scratch.path, "written.atif.jsonl");

    const written = node([
      join(dist, "cli.js"),
      "from",
      "claude-code",
      "--home",
      home,
      "--id",
      WRITE_SESSION_ID,
      "--out",
      out,
    ]);
    expect([written.stderr, written.code, written.stdout]).toEqual(["", 0, `${out}\n`]);
    const { size } = statSync(out);
    expect(size).toBeGreaterThan(V8_MAX_STRING_LENGTH);
    expect(written.maxRSS).toBeGreaterThan(size);
    expect(written.maxRSS).toBeLessThan(WRITE_RSS_FACTOR * size);

    const whole = node(["-e", WHOLE_READ, out]);
    expect([whole.code, whole.stderr]).toEqual([1, expect.stringContaining(TOO_LONG)]);

    const back = node(["--input-type=module", "-e", READ_BACK, out]);
    expect([back.stderr, back.code]).toEqual(["", 0]);
    expect(JSON.parse(back.stdout)).toEqual([
      Array.from({ length: RETAINED_ROWS }, () => RETAINED_BYTES),
    ]);
  },
  CAP,
);
