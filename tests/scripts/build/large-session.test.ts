// V8 refuses a string past 0x1fffffe8 characters (node's buffer.constants.MAX_STRING_LENGTH), and a real
// claude-code session ran past it: a file read as one string, or an output joined into one, stops there while
// every line fits. The shipped program runs under node, the one runtime with that limit, so the built CLI reads
// and writes such a session here, each planted line by line; node's whole read of each file is the control.
//   read  -> one row and six 100 MB blank lines: the reader skips a blank line, so the measure is the read alone
//   write -> six rows of 100 MB of text each, which the reader gives back step by step
//   to    -> six steps of 100 MB of text each into every store, row by row, each read back as given; the
//            example's file is one JSON string, so it refuses the document, or a blob whose base64 alone passes,
//            by name with the limit
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { sha256Urn } from "../../../src/atif/document/blobs.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
} from "../../../src/atif/document/records.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { projectSlug } from "../../../src/harnesses/claude-code/session/locate.ts";
import { HARNESSES, harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { cacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { buildPackage, PACKAGE_BUILD_CAP, PACKAGE_BUILD_MS } from "../../helpers/repo/build.ts";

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
  const { readAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/read.ts"))});
  const { document } = await readAtifFile(process.argv[1]);
  process.stdout.write(JSON.stringify(document.trajectories.map((entry) => entry.steps.map((step) => step.content?.[0]?.text?.length))));
`;
// The write's peak over the output's size: the rows as read, the document, and the reader's copy of it on the way
// out are each the text's size, and the runtime's slack is the rest.
const WRITE_RSS_FACTOR = 6;
// A store write's peak over the store's size, far over the peaks measured (the document as read, a writer's own copy
// of its rows, one row's spelling, SQLite's pages of one transaction, and the runtime's slack): a writer buffering
// copies of the whole file shows past it.
const TO_RSS_FACTOR = 10;
// The cap holds the package build, the 629 MB write and read, and the 629 MB document written, read whole, and
// read back.
const CAP = scaled(PACKAGE_BUILD_MS + 300_000);
const TO_TRAJECTORY_ID = "55555555-5555-4555-8555-555555555555";
// The bytes whose base64 is exactly the limit: one more byte spells past it alone, three fewer fit alone.
const BASE64_LIMIT_BYTES = (V8_MAX_STRING_LENGTH / 4) * 3;
// Every shipped store, with whether its writer needs the document to name a model (codex writes one on every
// turn context; the other three carry none for a session no response wrote).
const STORES: readonly (readonly [name: string, modeled: boolean])[] = [
  ["claude-code", false],
  ["codex", true],
  ["opencode", false],
  ["antigravity", false],
];
const EXAMPLE = "example";
// The written document's steps read back by the source under node: each step's source, the length of its text,
// and its digest.
const STEPS_BACK = `
  const { createHash } = await import("node:crypto");
  const { readAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/read.ts"))});
  const { document } = await readAtifFile(process.argv[1]);
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  process.stdout.write(JSON.stringify(document.trajectories.flatMap((entry) => entry.steps.map((step) => {
    const text = step.content?.[0]?.text ?? "";
    return [step.source, text.length, digest(text)];
  }))));
`;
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
// The cache every `to` runs with, each shipped plug-in's fixture profile planted so no binary is probed.
let cache: string;
// The digest of each retained step's text, in step order.
let retainedDigests: string[];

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

function node(args: readonly string[], env: Readonly<Record<string, string>> = {}): Run {
  const child = Bun.spawnSync(["node", ...args], {
    cwd: dist,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.resourceUsage === undefined) throw new Error("the child's resource usage was not read");

  return {
    code: child.exitCode ?? -1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    maxRSS: child.resourceUsage.maxRSS,
  };
}

beforeAll(async () => {
  scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-large-session-"));
  dist = buildPackage(scratch.path, "0.0.0-built");
  cache = join(scratch.path, "cache");
  for (const harness of HARNESSES) {
    await writeProfile(cacheRoot({ XDG_CACHE_HOME: cache }), fixtureProfile(harness));
  }
  retainedDigests = Array.from({ length: RETAINED_ROWS }, (_, index) =>
    createHash("sha256").update(retainedText(index)).digest("hex"),
  );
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

// The text of retained step `index`, RETAINED_BYTES long and opening with the index, so a step lost or moved
// shows in the digests.
function retainedText(index: number): string {
  return `${index}${"a".repeat(RETAINED_BYTES - 1)}`;
}

// The document `to` writes: `steps` under a header naming no model (claude-code, opencode, and antigravity carry
// none for a session no response wrote) unless `modeled`, which codex needs, writing one on every turn.
function toDocument(steps: readonly Step[], modeled: boolean): AtifTrajectory {
  const agent = modeled
    ? { name: "verbatim-probe", version: "0", model: { name: PROBE_MODEL } }
    : { name: "verbatim-probe", version: "0" };

  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      { type: "trajectory", trajectory_id: TO_TRAJECTORY_ID, trajectory: { agent }, steps },
    ],
    extensions: [],
  };
}

// RETAINED_ROWS user steps of RETAINED_BYTES each.
function retainedDocument(modeled: boolean): AtifTrajectory {
  const steps = Array.from({ length: RETAINED_ROWS }, (_, index) => ({
    source: "user" as const,
    content: [{ type: "text" as const, text: retainedText(index) }],
    start_time: `2026-03-04T09:00:${String(index).padStart(2, "0")}.000Z`,
  }));

  return toDocument(steps, modeled);
}

/** The retained document written as `<name>.atif.jsonl` under the scratch, line by line, past the string limit. */
async function retainedAtif(name: string, modeled: boolean): Promise<string> {
  const path = join(scratch.path, `${name}.atif.jsonl`);
  await writeAtifFile(path, retainedDocument(modeled));
  expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);

  return path;
}

/** What `to` wrote under its home: the session id, the files, and the run itself. */
interface Written {
  readonly home: string;
  readonly sessionId: string;
  readonly paths: readonly string[];
  readonly run: Run;
}

// `to <name>@<verified>` of `atif` under `home`, from the planted cache.
function to(name: string, atif: string, home: string): Written {
  const ref = `${name}@${harnessNamed(name).verifiedVersion}`;
  const run = node(
    [join(dist, "cli.js"), "to", ref, "--atif", atif, "--home", home, "--workspace", WORKSPACE],
    { XDG_CACHE_HOME: cache },
  );
  const [summary = "", ...paths] = run.stdout.trimEnd().split("\n");
  const sessionId = /^\S+ session (\S+) under /.exec(summary)?.[1] ?? "";

  return { home, sessionId, paths, run };
}

// The write under node succeeded, the store outgrew one string, and the write's memory stayed within its factor.
function expectWrittenPastTheLimit(written: Written): void {
  expect([written.run.stderr, written.run.code]).toEqual(["", 0]);
  expect(written.sessionId).not.toBe("");
  const size = written.paths.reduce((sum, path) => sum + statSync(path).size, 0);
  expect(size).toBeGreaterThan(V8_MAX_STRING_LENGTH);
  expect(written.run.maxRSS).toBeLessThan(TO_RSS_FACTOR * size);
}

test.each(STORES)(
  "the built CLI under node writes a document whose text sums past the engine's maximum string length into the %s store, and `from` reads every step back as given",
  async (name, modeled) => {
    const atif = await retainedAtif(`to-${name}`, modeled);
    const written = to(name, atif, join(scratch.path, `to-${name}-home`));
    expectWrittenPastTheLimit(written);

    const back = join(scratch.path, `to-${name}-back.atif.jsonl`);
    const ref = `${name}@${harnessNamed(name).verifiedVersion}`;
    const read = node(
      [
        join(dist, "cli.js"),
        "from",
        ref,
        "--home",
        written.home,
        "--id",
        written.sessionId,
        "--out",
        back,
      ],
      { XDG_CACHE_HOME: cache },
    );
    expect([read.stderr, read.code, read.stdout]).toEqual(["", 0, `${back}\n`]);
    const steps = node(["--input-type=module", "-e", STEPS_BACK, back]);
    expect([steps.stderr, steps.code]).toEqual(["", 0]);
    expect(JSON.parse(steps.stdout)).toEqual(
      retainedDigests.map((digest) => ["user", RETAINED_BYTES, digest]),
    );

    for (const path of [atif, back, written.home]) rmSync(path, { recursive: true, force: true });
  },
  CAP,
);

// The example's file holds the session as one JSON string, the format's own cap: the writer names the limit
// instead of dying at the join, and leaves no file.
test(
  "the built CLI under node refuses to write a document whose text sums past the engine's maximum string length as the example's one-string file, naming the limit",
  async () => {
    const atif = await retainedAtif(`to-${EXAMPLE}`, false);
    const written = to(EXAMPLE, atif, join(scratch.path, `to-${EXAMPLE}-home`));

    expect(written.run.code).toBe(2);
    expect(written.run.stdout).toBe("");
    expect(written.run.stderr).toMatch(/^verbatim to: .*one JSON string.*0x1fffffe8/);
    expect(existsSync(join(written.home, ".example"))).toBe(false);

    for (const path of [atif, written.home]) rmSync(path, { recursive: true, force: true });
  },
  CAP,
);

// The example's file holds each blob as base64 inside its one JSON string: a blob whose base64 alone passes the
// limit is refused by its digest before the conversion, whose own error is no RangeError, and one three bytes
// shorter, whose base64 fits alone, is refused as the file that cannot hold it beside the text.
test.each([
  [
    "passes the limit alone",
    BASE64_LIMIT_BYTES + 1,
    (digest: string) =>
      `refuses blob ${digest}: its base64 is 536870892 characters, and the runtime`,
  ],
  [
    "fits alone and not beside the text",
    BASE64_LIMIT_BYTES - 3,
    () => "refuses the document: its file holds the session as one JSON string",
  ],
])(
  "the built CLI under node refuses an example blob whose base64 %s, naming the limit and creating nothing",
  async (_name, byteLength, refusal) => {
    const bytes = new Uint8Array(byteLength);
    const digest = sha256Urn(bytes);
    const dir = join(scratch.path, `blob-${byteLength}`);
    mkdirSync(dir);
    const atif = join(dir, "in.atif.jsonl");
    const step: Step = {
      source: "user",
      content: [{ type: "image", source: { digest, media_type: "image/png" } }],
      start_time: "2026-03-04T09:00:00.000Z",
    };
    await writeAtifFile(atif, toDocument([step], false), new Map([[digest, bytes]]));
    const written = to(EXAMPLE, atif, join(dir, "home"));

    expect([written.run.code, written.run.stdout]).toEqual([2, ""]);
    expect(written.run.stderr).toContain(refusal(digest));
    expect(written.run.stderr).toMatch(/^verbatim to: example refuses .*0x1fffffe8/);
    expect(existsSync(join(dir, "home", ".example"))).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  },
  CAP,
);
