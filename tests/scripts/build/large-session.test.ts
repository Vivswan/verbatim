// node refuses a string past its buffer.constants.MAX_STRING_LENGTH characters (V8's cap), and a real
// claude-code session ran past it: a file read as one string, or an output joined into one, stops there while
// every line fits. The shipped program runs under node, the one runtime with that limit, so the built CLI reads
// and writes such a session here, each planted line by line; node's whole read of the read case's input is the
// control.
//   read  -> one row and six 100 MB blank lines: the reader skips a blank line, so the measure is the read alone
//   write -> eighteen rows of 100 MB of text each, streamed under a heap below the output with a bounded peak, which
//            the reader gives back step by step; a writer holding the staged output whole, in Buffers or in the
//            heap, is the control
//   to    -> six steps of 100 MB of text each into every store, row by row, each read back as given; the
//            example's file is one JSON string, so it refuses the document, or a blob whose base64 alone passes,
//            by name with the limit
//   lineage -> a reverted codex thread whose retained prefix is six 100 MB rows: the prefix is read up to the
//              offset line by line, and the writer lays each file line by line, the base offset counted as emitted
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sha256Urn } from "../../../src/atif/document/blobs.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
} from "../../../src/atif/document/records.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { EXIT_USAGE } from "../../../src/cli/app/records.ts";
import { HARNESSES, harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { cacheRoot, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { tempVariables } from "../../../src/shared/temp.ts";
import { CHILD_CAP, scaled } from "../../helpers/host/constants.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { buildPackage, PACKAGE_BUILD_CAP, PACKAGE_BUILD_MS } from "../../helpers/repo/build.ts";
import {
  GENERATED_SESSION_ID,
  type GeneratedShape,
  plantLines,
  plantSession,
  writeGeneratedSession,
} from "../../helpers/sessions/claude_code.ts";

setDefaultTimeout(CHILD_CAP);

// node's cap, read from node: the shipped program runs under it, and bun's own cap is wider.
const NODE_CAP = Bun.spawnSync([
  "node",
  "-p",
  "require('node:buffer').constants.MAX_STRING_LENGTH",
]);
const V8_MAX_STRING_LENGTH = Number(NODE_CAP.stdout.toString());
if (
  NODE_CAP.exitCode !== 0 ||
  !Number.isSafeInteger(V8_MAX_STRING_LENGTH) ||
  V8_MAX_STRING_LENGTH <= 0
) {
  throw new Error("node's string cap could not be read, so no fixture here can be sized");
}
const V8_CAP_HEX = `0x${V8_MAX_STRING_LENGTH.toString(16)}`;
const READ_SESSION_ID = "33333333-3333-4333-8333-333333333333";
const WRITE_SESSION_ID = "44444444-4444-4444-8444-444444444444";
const FLOOR_SESSION_ID = "44444444-4444-4444-8444-444444444445";
const LONG_LINE_SESSION_ID = "55555555-5555-4555-8555-555555555556";
const WIDE_STEP_SESSION_ID = "55555555-5555-4555-8555-555555555557";
// The side rows a response carries on its record: each a file-history snapshot holding SNAPSHOT_BYTES of text,
// SNAPSHOT_ROWS of them past the cap together, SNAPSHOT_CONTROL_ROWS well under it.
const SNAPSHOT_BYTES = 2 * 1024 * 1024;
const SNAPSHOT_ROWS = Math.floor(V8_MAX_STRING_LENGTH / SNAPSHOT_BYTES) + 2;
const SNAPSHOT_CONTROL_ROWS = 3;
// The whole writer's bytes for a session read whole, written by the source under node.
const WHOLE_WRITE = `
  const { readSession } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/harnesses/claude-code/session/read.ts"))});
  const { writeAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/write.ts"))});
  const document = await readSession(process.argv[1]);
  await writeAtifFile(process.argv[2], document.trajectory, document.blobs);
`;
// The pieces of the one line past the cap: 1 MiB of text each, one more than the cap holds.
const LONG_LINE_PIECE = 1024 * 1024;
const LONG_LINE_PIECES = Math.floor(V8_MAX_STRING_LENGTH / LONG_LINE_PIECE) + 1;
const WORKSPACE = "/home/example/project";
const PAD_BYTES = 100 * 1024 * 1024;
const PAD_LINES = 6;
const RETAINED_ROWS = 6;
const RETAINED_BYTES = 100 * 1024 * 1024;
const WHOLE_READ = "require('node:fs').readFileSync(process.argv[1], 'utf8')";
const TOO_LONG = `Cannot create a string longer than ${V8_CAP_HEX} characters`;
// The read-back of the written document through the reader, by the source under node (no shipped operation reads an
// ATIF file back without a session writer or a profile): per trajectory, each step's source, start time and parts,
// a text part by the digest of its text and any other by its type, so a step whose text or time came back changed
// shows whatever the text's length; what the store's reader adds of its own (the step's extensions, codex's end
// time) is left out.
const STEPS_BACK = `
  const { createHash } = await import("node:crypto");
  const { readAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/read.ts"))});
  const { document } = await readAtifFile(process.argv[1]);
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  process.stdout.write(JSON.stringify(document.trajectories.map((entry) => entry.steps.map((step) =>
    [step.source, step.start_time, (step.content ?? []).map((part) => part.type === "text" ? digest(part.text) : part.type)]))));
`;
// The lineage's write-back by the source under node: the leaf read with its base, laid into another home through
// the writer under the hand profile, the written files' paths printed.
const WRITE_BACK = `
  const { readFileSync } = await import("node:fs");
  const { read } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/harnesses/codex/session/read.ts"))});
  const { write } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/harnesses/codex/session/write.ts"))});
  const profile = JSON.parse(readFileSync(process.argv[3], "utf8"));
  const document = await read(process.argv[1]);
  const files = await write(document, profile, { home: process.argv[2], workspace: ${JSON.stringify(WORKSPACE)} });
  process.stdout.write(JSON.stringify(files.paths));
`;
const CODEX_PROFILE = resolve(import.meta.dir, "../../fixtures/sessions/codex/profile.json");
const LINEAGE_THREAD = "55555555-5555-4555-8555-555555555555";
const LINEAGE_ROLLOUT = "00000000-0000-7000-8000-000000000055";
const LINEAGE_ROWS = 6;
const LINEAGE_LAST = "Last question.";
const LINEAGE_LAST_TIME = "2026-03-04T09:10:01.000Z";
// The write's memory, pinned two ways: a heap under its output, so a writer holding the output in the heap dies at
// the limit, and a peak RSS under that heap plus a one-row write plus what the streams hold outside the heap, so
// a writer holding the output in Buffers reads over it. The write's rows are the retained rows three times, so the
// output alone is past both, while the lines in flight (one read, one spelled, one parsed back) stay well under.

// The rows of the write's session.
const WRITE_ROWS = 3 * RETAINED_ROWS;

// The old space the write runs under, in MiB.
const WRITE_HEAP_MIB = 1024;

// What node's heap holds under that flag, read from node: the old space plus the spaces V8 sizes itself.
const HEAP_LIMIT = Bun.spawnSync([
  "node",
  `--max-old-space-size=${WRITE_HEAP_MIB}`,
  "-p",
  "require('node:v8').getHeapStatistics().heap_size_limit",
]);
const WRITE_HEAP_LIMIT = Number(HEAP_LIMIT.stdout.toString());
if (HEAP_LIMIT.exitCode !== 0 || !Number.isSafeInteger(WRITE_HEAP_LIMIT) || WRITE_HEAP_LIMIT <= 0) {
  throw new Error(
    "node's heap limit under the write's flag could not be read, so its bound cannot be set",
  );
}

// Outside the heap at the write's peak, in bytes: a few chunks on each stream and the allocator's slack, with room.
const WRITE_OFF_HEAP = 128 * 1024 * 1024;

// What node prints when the heap limit stops it.
const HEAP_EXHAUSTED = "JavaScript heap out of memory";

// Every run's trampoline: a child this process spawns directly reads this process's high-water mark as its own
// floor, so each run is a fresh bun's child.
const MEASURED = `
  const child = Bun.spawnSync(Bun.argv.slice(1), { stdout: "pipe", stderr: "pipe" });
  if (child.resourceUsage === undefined) throw new Error("the child's resource usage was not read");
  process.stdout.write(JSON.stringify({
    code: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    maxRSS: child.resourceUsage.maxRSS,
  }));
`;

// The write's control by the source under node: the staged output's pieces held whole, as bytes or as text.
const HOLDING_WRITE = `
  const { writeFile } = await import("node:fs/promises");
  const { readById } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/harnesses/claude-code/session/read.ts"))});
  const { serializeAtifStream } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/stage.ts"))});
  const [home, id, out, how] = process.argv.slice(1);
  const decoder = new TextDecoder();
  const hold = how === "buffers" ? (piece) => piece : (piece) => decoder.decode(piece);
  const held = await Array.fromAsync(serializeAtifStream(await readById(home, id), false), hold);
  await writeFile(out, held);
`;

// A store write's peak over the store's size: the holders (the document as read, a writer's own copy of its rows,
// one row's spelling, SQLite's pages of one transaction, and the runtime's slack) sum to about four times the
// store, and the factor leaves the rest as headroom.
const TO_RSS_FACTOR = 10;
// The cap holds the package build, the 1.9 GB write with its floor and two controls and its read, and the 629 MB
// document written into a store and read back; the setup's build with its two retained documents written runs
// under it too.
const CAP = scaled(PACKAGE_BUILD_MS + 300_000);
const TO_TRAJECTORY_ID = "55555555-5555-4555-8555-555555555555";
// The bytes whose base64 is exactly the limit: one more byte spells past it alone, three fewer fit alone.
const BASE64_LIMIT_BYTES = (V8_MAX_STRING_LENGTH / 4) * 3;
// The fraction a reader spells a step's start time back with: the thousandths the fixture lays, or the nanoseconds
// antigravity's store keeps.
const MILLIS = ".000";
const NANOS = ".000000000";
// Every shipped store, with whether its writer needs the document to name a model (codex writes one on every
// turn context; the other three carry none for a session no response wrote) and the fraction its reader spells a
// step's start time back with.
const STORES: readonly (readonly [name: string, modeled: boolean, fraction: string])[] = [
  ["claude-code", false, MILLIS],
  ["codex", true, MILLIS],
  ["opencode", false, MILLIS],
  ["antigravity", false, NANOS],
];
const EXAMPLE = "example";
// The lineage case reads its 629 MB prefix three times (the CLI, the source's read-back, the write-back's read) and
// writes it twice.
const LINEAGE_CAP = PACKAGE_BUILD_CAP + 600_000;
// A claude-code session of many small rows and a thousand sidechains, the shape that ran a real one out of the
// heap, at a size this test picks: about a hundred megabytes.
const GENERATED_SHAPE: GeneratedShape = {
  turns: 6000,
  sidechains: 1000,
  sidechainTurns: 3,
  textBytes: 1024,
};
// The heap the CLI gets for it, in megabytes: under the document itself (the whole read held every step, over the
// session's bytes), over what the stream holds (the chain index, the open steps, the headers' summaries).
const GENERATED_HEAP_MB = 160;
// The steps the generated rows fold into: the main file's two attachments, then a prompt, a response with its call,
// and a closing response per turn, and a spawning response per sidechain; a sidechain's prompt and environment, a
// response with its call per turn, and its closing response.
const GENERATED_MAIN_STEPS = 2 + 3 * GENERATED_SHAPE.turns + GENERATED_SHAPE.sidechains;
const GENERATED_SIDECHAIN_STEPS = 3 + GENERATED_SHAPE.sidechainTurns;
// The written document's step count per trajectory, read back by the source under node.
const STEP_COUNTS = `
  const { readAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/read.ts"))});
  const { document } = await readAtifFile(process.argv[1]);
  process.stdout.write(JSON.stringify(document.trajectories.map((entry) => entry.steps.length)));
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
  // The verified version: a row of another would draw the version notice the empty-stderr assertions refuse.
  version: harnessNamed("claude-code").lines.current,
  gitBranch: "main",
};

let scratch: ReturnType<typeof mkdtempDisposableSync>;
let dist: string;
// The cache every `to` runs with, each shipped plug-in's fixture profile planted so no binary is probed.
let cache: string;
// The digest of each retained step's text, in step order, for as many steps as the write lays.
let retainedDigests: string[];
// The two retained documents `to` writes from, each past the string limit: one naming no model (the stores that need
// none) and one naming a model (codex's).
let retainedAtifs: readonly [unmodeled: string, modeled: string];

/** A run of node with `args` from the built package, and what it printed, exited with, and peaked at. */
interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly maxRSS: number;
}

// The text of retained step `index`, RETAINED_BYTES long and opening with the index, so a step lost or moved
// shows in the digests.
function retainedText(index: number): string {
  return String(index).padEnd(RETAINED_BYTES, "a");
}

// The start time of retained step `index`, one second apart, with `fraction` after the seconds.
function retainedTime(index: number, fraction = MILLIS): string {
  return `2026-03-04T09:00:${String(index).padStart(2, "0")}${fraction}Z`;
}

// The sha256 of `text` in hex, as the read-back prints a text part.
function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// The read-back of a user step of one text part: its source, its start time and the part's digest.
function userStep(time: string, digest: string): readonly [string, string, readonly string[]] {
  return ["user", time, [digest]];
}

// The read's lines: one row, then PAD_LINES blank lines of PAD_BYTES.
function* paddedLines(): Generator<string> {
  yield `${JSON.stringify(USER_ROW)}\n`;
  const pad = " ".repeat(PAD_BYTES);
  for (let index = 0; index < PAD_LINES; index += 1) yield `${pad}\n`;
}

// The long line's pieces: the first row, then a second user row whose text runs past the cap, spelled in pieces so
// no string here holds the line either.
function* longLinePieces(): Generator<string> {
  const first = { ...USER_ROW, sessionId: LONG_LINE_SESSION_ID };
  yield `${JSON.stringify(first)}\n`;
  const second = {
    ...first,
    parentUuid: first.uuid,
    uuid: "00000000-0000-4000-8000-000000000002",
    timestamp: "2026-03-04T09:00:01.000Z",
    message: { role: "user", content: "MARK" },
  };
  const [head = "", tail = ""] = JSON.stringify(second).split('"MARK"');
  yield `${head}"`;
  const piece = "x".repeat(LONG_LINE_PIECE);
  for (let index = 0; index < LONG_LINE_PIECES; index += 1) yield piece;
  yield `"${tail}\n`;
}

// A session whose one response carries `snapshots` side rows of SNAPSHOT_BYTES each on its record: the user row,
// the snapshot rows, then the response, each line under the cap, the response's step record past it when the rows
// sum past it.
function* wideStepLines(sessionId: string, snapshots: number): Generator<string> {
  const user = { ...USER_ROW, sessionId };
  yield `${JSON.stringify(user)}\n`;
  const text = "x".repeat(SNAPSHOT_BYTES);
  for (let index = 0; index < snapshots; index += 1) {
    yield `${JSON.stringify({
      type: "file-history-snapshot",
      messageId: user.uuid,
      snapshot: {
        messageId: user.uuid,
        trackedFileBackups: {
          [`/w/file-${index}`]: {
            backupFileName: `${index}@v1`,
            backupTime: "2026-03-04T09:00:00.500Z",
            version: 1,
            content: text,
          },
        },
        timestamp: "2026-03-04T09:00:00.500Z",
      },
      isSnapshotUpdate: false,
    })}\n`;
  }
  yield `${JSON.stringify({
    ...user,
    parentUuid: user.uuid,
    uuid: "00000000-0000-4000-8000-000000000002",
    timestamp: "2026-03-04T09:00:01.000Z",
    type: "assistant",
    requestId: "req_1",
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text: "done" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  })}\n`;
}

// The write's lines: `rows` user rows chained by uuid, each carrying its index's retained text, which the reader keeps.
function* retainedLines(rows: number): Generator<string> {
  let parentUuid: string | null = null;
  for (let index = 0; index < rows; index += 1) {
    const uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    const row = {
      ...USER_ROW,
      parentUuid,
      uuid,
      timestamp: retainedTime(index),
      sessionId: WRITE_SESSION_ID,
      message: { role: "user", content: retainedText(index) },
    };
    yield `${JSON.stringify(row)}\n`;
    parentUuid = uuid;
  }
}

// A codex rollout header at `ordinal`, as the verified version writes one, with `extra` fields (a successor's
// history_base).
function codexHeader(ordinal: number, timestamp: string, extra: Record<string, unknown>): string {
  const payload = {
    account_scoped: true,
    session_id: LINEAGE_THREAD,
    id: LINEAGE_THREAD,
    timestamp,
    cwd: WORKSPACE,
    runtime_workspace_roots: [WORKSPACE],
    originator: "codex_exec",
    cli_version: harnessNamed("codex").lines.current,
    source: "exec",
    thread_source: "user",
    model_provider: "verbatim",
    history_mode: "paginated",
    context_window: { window_id: "00000000-0000-7000-8000-0000000000b5" },
    ...extra,
  };

  return `${JSON.stringify({ timestamp, ordinal, type: "session_meta", payload })}\n`;
}

// A user message line at `ordinal` carrying `text`.
function codexUserLine(ordinal: number, timestamp: string, text: string): string {
  const payload = {
    type: "message",
    id: `msg_user_${ordinal}`,
    role: "user",
    content: [{ type: "input_text", text }],
  };

  return `${JSON.stringify({ timestamp, ordinal, type: "response_item", payload })}\n`;
}

// The turn context the base opens with, naming the model the writer requires of the thread.
function codexTurnContext(ordinal: number, timestamp: string): string {
  const payload = {
    turn_id: "00000000-0000-4000-8000-0000000000b1",
    root_turn_id: "00000000-0000-4000-8000-0000000000b1",
    disabled_plugin_ids: [],
    cwd: WORKSPACE,
    approval_policy: "never",
    approvals_reviewer: "user",
    permission_profile: { type: "disabled" },
    model: "example-model",
    multi_agent_version: "v1",
    realtime_active: false,
    summary: "none",
    sandbox_policy: { type: "danger-full-access" },
  };

  return `${JSON.stringify({ timestamp, ordinal, type: "turn_context", payload })}\n`;
}

// The base rollout's lines: its header, a turn context, then LINEAGE_ROWS user rows of the retained text, all
// retained.
function* baseLines(): Generator<string> {
  yield codexHeader(0, "2026-03-04T09:00:00.000Z", {});
  yield codexTurnContext(1, "2026-03-04T09:00:00.500Z");
  for (let index = 1; index <= LINEAGE_ROWS; index += 1) {
    yield codexUserLine(index + 1, retainedTime(index), retainedText(index - 1));
  }
}

// The reverted rollout's lines: its header continuing the base at the first ordinal after its rows, naming the
// base whole by its rollout id (the thread's) and its byte count, then one user row of its own.
function childText(baseBytes: number): string {
  const cut = LINEAGE_ROWS + 2;
  const header = codexHeader(cut, "2026-03-04T09:10:00.000Z", {
    history_base: {
      thread_id: LINEAGE_THREAD,
      end_ordinal_exclusive: cut,
      end_byte_offset: baseBytes,
    },
  });

  return header + codexUserLine(cut + 1, LINEAGE_LAST_TIME, LINEAGE_LAST);
}

function node(args: readonly string[], env: Readonly<Record<string, string>> = {}): Run {
  const measured = Bun.spawnSync([process.execPath, "-e", MEASURED, "node", ...args], {
    cwd: dist,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (measured.exitCode !== 0) {
    throw new Error(`the run was not measured: ${measured.stderr.toString()}`);
  }
  const run = JSON.parse(measured.stdout.toString()) as Omit<Run, "code"> & {
    readonly code: number | null;
  };

  return { ...run, code: run.code ?? -1 };
}

beforeAll(async () => {
  scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-large-session-"));
  dist = await buildPackage(scratch.path, "0.0.0-built");
  cache = join(scratch.path, "cache");
  for (const harness of HARNESSES) {
    await writeProfile(cacheRoot({ XDG_CACHE_HOME: cache }), fixtureProfile(harness));
  }
  retainedDigests = Array.from({ length: WRITE_ROWS }, (_, index) => digestOf(retainedText(index)));
  retainedAtifs = [
    await writeRetainedAtif("retained-unmodeled", false),
    await writeRetainedAtif("retained-modeled", true),
  ];
}, CAP);

// The scratch holds gigabytes by the end, which the removal takes seconds over; the digests and the retained
// documents' paths go with it, so nothing of this file's outlives it in the runner's process.
afterAll(() => {
  scratch[Symbol.dispose]();
  retainedDigests = [];
  retainedAtifs = ["", ""];
}, scaled(60_000));

test(
  "the built CLI under node reads a session file past the engine's maximum string length, which node's whole-file read refuses",
  async () => {
    const home = join(scratch.path, "read-home");
    const path = await plantSession(home, WORKSPACE, READ_SESSION_ID, paddedLines());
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

// A line past what one string holds here stopped the reader with the engine's own RangeError at the line join; the
// store refuses it at its file and line instead, the named boundary a file past the cap (the test above) stands
// inside of; lines.test.ts pins the limit's edge, the line number and the decoder's last bytes at a small limit.
test(
  "the built CLI under node refuses a session file whose one line is past the engine's maximum string length, naming the file and the line",
  async () => {
    const home = join(scratch.path, "long-line-home");
    const path = await plantSession(home, WORKSPACE, LONG_LINE_SESSION_ID, longLinePieces());
    expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);

    const read = node([
      join(dist, "cli.js"),
      "from",
      "claude-code",
      "--home",
      home,
      "--id",
      LONG_LINE_SESSION_ID,
    ]);
    expect(read.code).toBe(EXIT_USAGE);
    expect(read.stderr).toContain(
      `${path}:2: a line of more than ${V8_MAX_STRING_LENGTH} UTF-16 code units, more than this reader holds as one string`,
    );
    expect(read.stderr).not.toContain("Invalid string length");

    rmSync(home, { recursive: true, force: true });
  },
  CAP,
);

// A step whose rows sum past the engine's maximum string (hundreds of snapshot side rows on one response's record)
// stopped the staged writer in JSON.stringify; the record is spelled in pieces and the file writes, its step line
// past what one string holds, which this reader refuses by number on the way back. The control under the cap is the
// whole writer's bytes.
test(
  "the built CLI under node writes a session whose one step's rows sum past the engine's maximum string length, the step's line refused by number on the way back, and matches the whole writer under the cap",
  async () => {
    const home = join(scratch.path, "wide-step-home");
    const control = join(scratch.path, "wide-step-control-home");
    const cli = join(scratch.path, "wide-step-control.atif.jsonl");
    const whole = join(scratch.path, "wide-step-whole.atif.jsonl");
    const out = join(scratch.path, "wide-step.atif.jsonl");
    try {
      const controlPath = await plantSession(
        control,
        WORKSPACE,
        WIDE_STEP_SESSION_ID,
        wideStepLines(WIDE_STEP_SESSION_ID, SNAPSHOT_CONTROL_ROWS),
      );
      const read = node([
        join(dist, "cli.js"),
        "from",
        "claude-code",
        "--home",
        control,
        "--id",
        WIDE_STEP_SESSION_ID,
        "--out",
        cli,
      ]);
      expect([read.stderr, read.code, read.stdout]).toEqual(["", 0, `${cli}\n`]);
      const written = node(["--input-type=module", "-e", WHOLE_WRITE, controlPath, whole]);
      expect([written.stderr, written.code]).toEqual(["", 0]);
      expect(readFileSync(cli).equals(readFileSync(whole))).toBe(true);

      const path = await plantSession(
        home,
        WORKSPACE,
        WIDE_STEP_SESSION_ID,
        wideStepLines(WIDE_STEP_SESSION_ID, SNAPSHOT_ROWS),
      );
      expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);
      const wide = node([
        join(dist, "cli.js"),
        "from",
        "claude-code",
        "--home",
        home,
        "--id",
        WIDE_STEP_SESSION_ID,
        "--out",
        out,
      ]);
      expect([wide.stderr, wide.code, wide.stdout]).toEqual(["", 0, `${out}\n`]);
      expect(statSync(out).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);
      const back = node(["--input-type=module", "-e", STEP_COUNTS, out]);
      expect(back.code).toBe(1);
      expect(back.stderr).toContain("line 5:");
      expect(back.stderr).toContain("invalid-document-framing");
    } finally {
      for (const target of [home, control, cli, whole, out]) {
        rmSync(target, { recursive: true, force: true });
      }
    }
  },
  CAP,
);

// The reader held the whole document, every step of every file, until the writer had spelled it, so a session a
// fraction of the heap ran out of it (the fatal "Ineffective mark-compacts near heap limit"); now the steps stream
// from the store to the staged file. The budget is this test's own parameter.
test(
  "the built CLI under node reads a generated session of a thousand sidechains under a heap budget below the document it would hold whole, and every step reads back",
  async () => {
    const home = join(scratch.path, "generated-home");
    const { path, sidechains } = await writeGeneratedSession(home, GENERATED_SHAPE);
    const size = [path, ...sidechains].reduce((sum, file) => sum + statSync(file).size, 0);
    expect(size).toBeGreaterThan(GENERATED_HEAP_MB * 1024 * 1024 * 0.25);
    const out = join(scratch.path, "generated.atif.jsonl");

    const read = node([
      `--max-old-space-size=${GENERATED_HEAP_MB}`,
      join(dist, "cli.js"),
      "from",
      "claude-code",
      "--home",
      home,
      "--id",
      GENERATED_SESSION_ID,
      "--out",
      out,
    ]);
    expect([read.stderr, read.code, read.stdout]).toEqual(["", 0, `${out}\n`]);

    const back = node(["--input-type=module", "-e", STEP_COUNTS, out]);
    expect([back.stderr, back.code]).toEqual(["", 0]);
    expect(JSON.parse(back.stdout)).toEqual([
      GENERATED_MAIN_STEPS,
      ...Array.from({ length: GENERATED_SHAPE.sidechains }, () => GENERATED_SIDECHAIN_STEPS),
    ]);

    for (const target of [home, out]) rmSync(target, { recursive: true, force: true });
  },
  CAP,
);

// The write streams: it runs under a heap below its output, and its peak stays under that heap plus the one-row
// write's (the baseline) plus what the streams hold outside it. An empty node is the measurement's control: it reads
// under one row's text, which this process, having laid the rows, is over. Each control holds the staged output
// whole: in Buffers, which reads over the bound by the output's own size; in the heap, which the limit stops.
test(
  "the built CLI under node writes a session whose retained text sums past the engine's maximum string length under a heap below its output, and the reader gives every step back",
  async () => {
    const home = join(scratch.path, "write-home");
    await plantSession(home, WORKSPACE, WRITE_SESSION_ID, retainedLines(WRITE_ROWS));
    await plantSession(home, WORKSPACE, FLOOR_SESSION_ID, [
      `${JSON.stringify({ ...USER_ROW, sessionId: FLOOR_SESSION_ID })}\n`,
    ]);
    const out = join(scratch.path, "written.atif.jsonl");
    const floorOut = join(scratch.path, "floor.atif.jsonl");
    const from = (id: string, to: string): string[] => [
      `--max-old-space-size=${WRITE_HEAP_MIB}`,
      join(dist, "cli.js"),
      "from",
      "claude-code",
      "--home",
      home,
      "--id",
      id,
      "--out",
      to,
    ];

    try {
      const written = node(from(WRITE_SESSION_ID, out));
      expect([written.stderr, written.code, written.stdout]).toEqual(["", 0, `${out}\n`]);
      const { size } = statSync(out);
      expect(size).toBeGreaterThan(V8_MAX_STRING_LENGTH);
      // The empty node's reading is not floored at this process's peak: this process, having laid the rows, peaks
      // over one row's text (resourceUsage reports kilobytes), and the node under it reads below that.
      expect(process.resourceUsage().maxRSS * 1024).toBeGreaterThan(RETAINED_BYTES);
      expect(node(["-e", ""]).maxRSS).toBeLessThan(RETAINED_BYTES);
      const floor = node(from(FLOOR_SESSION_ID, floorOut));
      expect([floor.stderr, floor.code]).toEqual(["", 0]);
      const bound = WRITE_HEAP_LIMIT + floor.maxRSS + WRITE_OFF_HEAP;
      expect(written.maxRSS).toBeLessThan(bound);
      expect(size).toBeGreaterThan(bound);

      {
        using temp = mkdtempDisposableSync(join(scratch.path, "holding-"));
        const holding = (how: string): Run =>
          node(
            [
              `--max-old-space-size=${WRITE_HEAP_MIB}`,
              "--input-type=module",
              "-e",
              HOLDING_WRITE,
              home,
              WRITE_SESSION_ID,
              join(temp.path, `${how}.atif.jsonl`),
              how,
            ],
            tempVariables(temp.path),
          );
        const buffered = holding("buffers");
        expect([buffered.stderr, buffered.code]).toEqual(["", 0]);
        expect(buffered.maxRSS).toBeGreaterThan(bound);
        rmSync(join(temp.path, "buffers.atif.jsonl"));
        const held = holding("strings");
        expect(held.code).not.toBe(0);
        expect(held.stderr).toContain(HEAP_EXHAUSTED);
      }

      const back = node(["--input-type=module", "-e", STEPS_BACK, out]);
      expect([back.stderr, back.code]).toEqual(["", 0]);
      expect(JSON.parse(back.stdout)).toEqual([
        retainedDigests.map((digest, index) => userStep(retainedTime(index), digest)),
      ]);
    } finally {
      for (const target of [home, out, floorOut]) rmSync(target, { recursive: true, force: true });
    }
  },
  CAP,
);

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
    start_time: retainedTime(index),
  }));

  return toDocument(steps, modeled);
}

/** The retained document written as `<name>.atif.jsonl` under the scratch, line by line, past the string limit. */
async function writeRetainedAtif(name: string, modeled: boolean): Promise<string> {
  const path = join(scratch.path, `${name}.atif.jsonl`);
  await writeAtifFile(path, retainedDocument(modeled));
  expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);

  return path;
}

/** The retained document the setup wrote for a store that needs a model or one that does not. */
function retainedAtif(modeled: boolean): string {
  return retainedAtifs[modeled ? 1 : 0];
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
  const ref = `${name}@${harnessNamed(name).lines.current}`;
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
  async (name, modeled, fraction) => {
    const written = to(name, retainedAtif(modeled), join(scratch.path, `to-${name}-home`));
    expectWrittenPastTheLimit(written);

    const back = join(scratch.path, `to-${name}-back.atif.jsonl`);
    const ref = `${name}@${harnessNamed(name).lines.current}`;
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
    expect(JSON.parse(steps.stdout)).toEqual([
      retainedDigests
        .slice(0, RETAINED_ROWS)
        .map((digest, index) => userStep(retainedTime(index, fraction), digest)),
    ]);

    for (const path of [back, written.home]) rmSync(path, { recursive: true, force: true });
  },
  CAP,
);

// The example's file holds the session as one JSON string, the format's own cap: the writer names the limit
// instead of dying at the join, and leaves no file.
test(
  "the built CLI under node refuses to write a document whose text sums past the engine's maximum string length as the example's one-string file, naming the limit",
  async () => {
    const written = to(EXAMPLE, retainedAtif(false), join(scratch.path, `to-${EXAMPLE}-home`));

    expect(written.run.code).toBe(2);
    expect(written.run.stdout).toBe("");
    expect(written.run.stderr).toMatch(
      new RegExp(`^verbatim to: .*one JSON string.*${V8_CAP_HEX}`),
    );
    expect(existsSync(join(written.home, ".example"))).toBe(false);

    rmSync(written.home, { recursive: true, force: true });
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
      `refuses blob ${digest}: its base64 is ${V8_MAX_STRING_LENGTH + 4} characters, and the runtime`,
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
    expect(written.run.stderr).toMatch(new RegExp(`^verbatim to: example refuses .*${V8_CAP_HEX}`));
    expect(existsSync(join(dir, "home", ".example"))).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  },
  CAP,
);

test(
  "the built CLI under node reads a reverted codex thread whose retained prefix sums past the engine's maximum string length, and the source under node writes the lineage back line by line",
  async () => {
    const home = join(scratch.path, "lineage-home");
    const day = join(home, "sessions", "2026", "03", "04");
    const base = join(day, `rollout-2026-03-04T09-00-00-${LINEAGE_THREAD}.jsonl`);
    await plantLines(base, baseLines());
    const baseBytes = statSync(base).size;
    expect(baseBytes).toBeGreaterThan(V8_MAX_STRING_LENGTH);
    const child = join(
      day,
      `rollout-2026-03-04T09-10-00-${LINEAGE_THREAD}_${LINEAGE_ROLLOUT}.jsonl`,
    );
    writeFileSync(child, childText(baseBytes));

    const steps = [
      ...retainedDigests
        .slice(0, LINEAGE_ROWS)
        .map((digest, index) => userStep(retainedTime(index + 1), digest)),
      userStep(LINEAGE_LAST_TIME, digestOf(LINEAGE_LAST)),
    ];
    const out = join(scratch.path, "lineage.atif.jsonl");
    const read = node([
      join(dist, "cli.js"),
      "from",
      "codex",
      "--home",
      home,
      "--id",
      LINEAGE_THREAD,
      "--out",
      out,
    ]);
    expect([read.stderr, read.code, read.stdout]).toEqual(["", 0, `${out}\n`]);
    const back = node(["--input-type=module", "-e", STEPS_BACK, out]);
    expect([back.stderr, back.code]).toEqual(["", 0]);
    expect(JSON.parse(back.stdout)).toEqual([steps]);

    const target = join(scratch.path, "lineage-target");
    const written = node(["--input-type=module", "-e", WRITE_BACK, child, target, CODEX_PROFILE]);
    expect([written.stderr, written.code]).toEqual(["", 0]);
    const [writtenBase, writtenChild] = JSON.parse(written.stdout) as string[];
    const writtenBaseBytes = statSync(writtenBase ?? "").size;
    expect(writtenBaseBytes).toBeGreaterThan(V8_MAX_STRING_LENGTH);
    const childHeader = JSON.parse(
      readFileSync(writtenChild ?? "", "utf8").split("\n")[0] ?? "",
    ) as {
      payload: { history_base: { end_byte_offset: number } };
    };
    expect(childHeader.payload.history_base.end_byte_offset).toBe(writtenBaseBytes);

    const again = join(scratch.path, "lineage-again.atif.jsonl");
    const reread = node([
      join(dist, "cli.js"),
      "from",
      "codex",
      "--home",
      target,
      "--id",
      LINEAGE_THREAD,
      "--out",
      again,
    ]);
    expect([reread.stderr, reread.code]).toEqual(["", 0]);
    const backAgain = node(["--input-type=module", "-e", STEPS_BACK, again]);
    expect(JSON.parse(backAgain.stdout)).toEqual([steps]);
  },
  LINEAGE_CAP,
);
