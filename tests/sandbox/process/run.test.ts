// The sandbox is the probe's and `request --live`'s whole path: the example harness through the temp tree, the
// fence, the inner program, and the recorder.
//
// A request that never reached requests.jsonl, a session the harness did not grow, an exit code that hid a failed
// plug-in, a placement file the script did not see or the derivation did not fold, a fence that broke loopback, a
// result accepted without the control its fence needs, or a derived request that drifted from the live one would
// each pass a probe that still ran.
//
// A fence that mounted a fetched codex's bin/ alone would leave the ripgrep and the resources it reads beside
// itself outside the container; one that mounted an npm launcher's package alone would leave the platform package
// it resolves outside; one that took any package.json above a binary as its package would mount a home; one that
// bound the package root at its host path alone would refuse a session recorded in the checkout verbatim runs from.
// A run whose workspace is a caller's directory that copied it would refuse a checkout by its size, and one that
// bound it writable would let the harness's writes reach the caller's files.
import { expect, onTestFinished, setDefaultTimeout, spyOn, test, vi } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { Subprocess } from "bun";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { USER_VARIABLE } from "../../../src/harnesses/contract/harness/launch.ts";
import { viewOf } from "../../../src/harnesses/contract/placement/view.ts";
import type {
  Binary,
  Placement,
  SessionDocument,
  Turn,
} from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_NAME,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
  EXAMPLE_VERSION,
} from "../../../src/harnesses/example/harness/records.ts";
import { PROBE } from "../../../src/harnesses/example/launch/probe.ts";
import {
  agentsText,
  deriveRequest,
  promptFor,
  requestOf,
} from "../../../src/harnesses/example/request/request.ts";
import { locate } from "../../../src/harnesses/example/session/locate.ts";
import { laidText } from "../../../src/profile/probe/runner/run.ts";
import type { Fence } from "../../../src/profile/store/records.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { readLog } from "../../../src/recorder/log.ts";
import { NONE_UNPLACED } from "../../../src/sandbox/fence/backends/none.ts";
import { planFor, treesFor } from "../../../src/sandbox/fence/select/plan.ts";
import { type FenceChoice, NoFenceError } from "../../../src/sandbox/fence/select/records.ts";
import { claimRoot, OWNER_FILE, sandboxPlacement } from "../../../src/sandbox/process/home.ts";
import {
  type RootOwner,
  rootOwnerFile,
  type SandboxOptions,
} from "../../../src/sandbox/process/records.ts";
import {
  commandResultOf,
  insideResultOf,
  mountsFor,
  openSandbox,
  type Sandbox,
} from "../../../src/sandbox/process/run.ts";
import { packageRoot } from "../../../src/sandbox/process/util.ts";
import { within } from "../../../src/shared/paths.ts";
import { isRunning } from "../../../src/shared/temp.ts";
import {
  documentWith,
  exampleProfile,
  HOOK_MARKER,
  MODEL,
  readFileTurn,
  scriptedRequests,
  sessionWith,
  textTurn,
} from "../../harnesses/example/harness/fixtures.ts";
import { documentRead } from "../../helpers/atif/stream.ts";
import { ownProfile } from "../../helpers/contract/profile-reads.ts";
import { SANDBOX_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope, withVariable } from "../../helpers/host/env.ts";
import { treeSnapshot } from "../../helpers/host/fs.ts";
import { exampleBinary } from "../../helpers/profile/example.ts";
import { withoutOrigins } from "../../request/fixtures.ts";
import { CLAIM, failedAs, measuredClaim } from "./fixtures.ts";

// Most tests run the example as the sandbox's process, so the file runs under the sandbox cap.
setDefaultTimeout(SANDBOX_CAP);

const HELLO: Turn = { type: "user", text: "--hello: say hello." };
// The child of the signal test: a sandbox of the example's opened under none, one turn held by its hook or let finish.
const CHILD = resolve(import.meta.dir, "run_child.ts");
const NOTES_QUESTION: Turn = { type: "user", text: "What does notes.txt say?" };
const COMPACT: Turn = { type: "compact" };
const BINARY = await exampleBinary();
const FILES = (placement: Placement) =>
  PROBE.flatMap((suite) => suite.files(placement)).map(laidText);
const PROFILE = exampleProfile();

function options(fence: FenceChoice, notices: string[], claim?: string): SandboxOptions {
  return {
    harness: example,
    homeLayout: "default",
    binary: BINARY,
    model: MODEL,
    configured: [],
    fence,
    workspace: { kind: "laid", ...(claim === undefined ? {} : { claim }), files: FILES },
    notice: (line) => notices.push(line),
  };
}

async function seeded(sandbox: Sandbox): Promise<string> {
  const written = await example.session.write(
    sessionWith([]),
    PROFILE,
    sandboxPlacement(sandbox),
    async () => new Map(),
  );

  return written.sessionId;
}

// The session as the plug-in reads it back after a run, which a run that exited 0 must have written.
function sessionAfter(sandbox: Sandbox, sessionId: string): Promise<SessionDocument> {
  return documentRead(example.session, sandbox.home, sessionId);
}

test("a user turn, its text opening with a dash: one scripted request in requests.jsonl, equal to the derived one with the placed AGENTS.md folded in, a session one turn longer, and nothing left under the temp root once disposed", async () => {
  using tmp = tmpdirScope("verbatim-run-test-");
  {
    const notices: string[] = [];
    await using sandbox = await openSandbox(options("none", notices));
    const sessionId = await seeded(sandbox);

    const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.fence).toBe("none");
    expect(run.check).toBeUndefined();
    expect(run.recorderUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const [request] = await scriptedRequests(run.requestsLog);
    expect(request).toEqual(
      withoutOrigins(
        deriveRequest(sessionWith([]), ownProfile(PROFILE), HELLO, sandboxPlacement(sandbox), {}),
      ),
    );
    expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
    expect((await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps).toEqual([
      { source: "user", content: [{ type: "text", text: "--hello: say hello." }] },
      { source: "agent", content: [{ type: "text", text: "Hello." }], stop_reason: "end_turn" },
    ]);
    expect(notices).toHaveLength(1);
    expect(tmp.leftovers()).toHaveLength(1);
  }

  expect(tmp.leftovers()).toEqual([]);
});

test("a tool turn: the tool reads the placed file, its result opens the second request, and both requests derive exactly", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn("notes.txt"), textTurn("It lists milk, eggs, and bread.")],
  });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const after = await sessionAfter(sandbox, sessionId);
  const steps = after.trajectory.trajectories[0]?.steps ?? [];
  expect(steps).toHaveLength(3);
  expect(steps[1]).toEqual({
    source: "agent",
    content: [
      { type: "text", text: "Reading it." },
      { type: "action", action_id: "call_1" },
    ],
    actions: [
      {
        action_id: "call_1",
        name: "read_file",
        arguments: { path: "notes.txt" },
        output: [{ type: "text", text: "Milk, eggs, bread.\n" }],
      },
    ],
    stop_reason: "tool_use",
  });

  const midway = documentWith(steps.slice(0, 2));
  const framing = {
    harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
    prompt: promptFor(EXAMPLE_PROMPT, agentsText(viewOf(sandboxPlacement(sandbox)))),
    tools: EXAMPLE_TOOLS,
    compactionPrompt: EXAMPLE_COMPACTION_PROMPT,
  };
  expect(await scriptedRequests(run.requestsLog)).toEqual([
    withoutOrigins(
      deriveRequest(
        sessionWith([]),
        ownProfile(PROFILE),
        NOTES_QUESTION,
        sandboxPlacement(sandbox),
        {},
      ),
    ),
    requestOf(midway, framing, undefined, MODEL),
  ]);
});

// The serials the run's recorder gave its calls, off the log's lines.
async function serialsLogged(log: string): Promise<number[]> {
  return (await readLog(log)).map((call) => call.serial);
}

test("a second run in one sandbox numbers its calls past the first's, so no answer id repeats within a session", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const first = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn("notes.txt"), textTurn("It lists milk, eggs, and bread.")],
  });
  const second = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

  expect(await serialsLogged(first.requestsLog)).toEqual([1, 2]);
  expect(await serialsLogged(second.requestsLog)).toEqual([3]);
});

test("a compaction turn: the request ends in the compaction prompt and the reply becomes a compaction step", async () => {
  await using sandbox = await openSandbox(options("none", []));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({ turn: COMPACT, sessionId, turns: [textTurn("Nothing yet.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request).toEqual(
    withoutOrigins(
      deriveRequest(sessionWith([]), ownProfile(PROFILE), COMPACT, sandboxPlacement(sandbox), {}),
    ),
  );
  expect(request?.messages?.at(-1)).toEqual({
    role: "user",
    parts: [{ type: "text", text: EXAMPLE_COMPACTION_PROMPT }],
  });
  expect((await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps).toEqual([
    {
      source: "system",
      compaction: { trigger: "manual", boundary: "replace", summary: "Nothing yet." },
      content: [{ type: "text", text: "Nothing yet." }],
    },
  ]);
});

test("through the fence auto picks here, the recorder answers from inside and the control is on record", async () => {
  const notices: string[] = [];
  await using sandbox = await openSandbox(options("auto", notices));
  const sessionId = await seeded(sandbox);

  const run = await sandbox.run({ turn: HELLO, sessionId, turns: [textTurn("Hello.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.fence).toBe(sandbox.fence);
  expect(run.os).not.toBe("");
  expect(await scriptedRequests(run.requestsLog)).toHaveLength(1);
  if (sandbox.fence !== "none") {
    expect(run.check).toMatchObject({ loopback: true, outbound: { reading: "unreachable" } });
  }
  expect(notices).toHaveLength(1);
});

test("a resume of a session the home holds none of starts one under that id, from an empty history", async () => {
  await using sandbox = await openSandbox(options("none", []));

  const run = await sandbox.run({ turn: HELLO, sessionId: "fresh-1", turns: [textTurn("Hello.")] });

  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.model).toBe(MODEL);
  expect(request?.messages).toEqual([
    { role: "user", parts: [{ type: "text", text: HELLO.text }] },
  ]);
  const after = (await sessionAfter(sandbox, "fresh-1")).trajectory;
  expect(after.sessions[0]?.session_id).toBe("fresh-1");
  expect(after.trajectories[0]?.steps).toHaveLength(2);
});

test("a plug-in that fails inside ends the run with exit 1 and the reason on stderr, the recorder having started, and nothing left under the temp root once disposed", async () => {
  using tmp = tmpdirScope("verbatim-run-test-");
  {
    await using sandbox = await openSandbox(options("none", []));
    const broken = locate(sandbox.home, "broken");
    mkdirSync(dirname(broken), { recursive: true });
    writeFileSync(broken, "not a session");

    const run = await sandbox.run({ turn: HELLO, sessionId: "broken", turns: [] });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("the example script exited 1");
    expect(run.recorderUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(existsSync(run.requestsLog)).toBe(false);
    expect(run.calls).toEqual([]);
  }

  expect(tmp.leftovers()).toEqual([]);
});

const SEED_REFUSES: Harness = {
  ...example,
  launch: {
    ...example.launch,
    seed: async () => {
      throw new Error("seed refused");
    },
  },
};

test("a seed the plug-in refused leaves nothing under the temp root", async () => {
  using tmp = tmpdirScope("verbatim-run-test-");

  await expect(openSandbox({ ...options("none", []), harness: SEED_REFUSES })).rejects.toThrow(
    "seed refused",
  );
  expect(tmp.leftovers()).toEqual([]);
});

/** The child started in `mode`; its first stdout line is the sandbox root it opened, its last the recorder's call count. */
function startChild(mode: "held" | "finishing"): Subprocess<"ignore", "pipe", "inherit"> {
  return Bun.spawn([process.execPath, CHILD, mode, BINARY.path, BINARY.version], {
    stdout: "pipe",
    stderr: "inherit",
  });
}

async function readLines(stdout: ReadableStream<Uint8Array>, count: number): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of createInterface({ input: Readable.from(stdout) })) {
    lines.push(line);
    if (lines.length === count) return lines;
  }

  throw new Error(`the child ended after ${lines.length} of ${count} lines`);
}

// The pid the held hook left in its marker, 0 until the file holds one.
function markerPid(marker: string): number {
  if (!existsSync(marker)) return 0;

  return Number.parseInt(readFileSync(marker, "utf8"), 10) || 0;
}

// The sandbox's spawn topology is what lets a signal take the root while a harness runs in it: the fenced program
// in a group of its own, registered as a writer, and the inner program's own handler stopping the harness. A change
// to any of the three leaves the root or the harness, which the temp module's tests, on children of their own,
// never reach. The control is the same run left to finish, its one recorder call on record.
test("SIGTERM to a process with a turn in flight ends the harness, removes the temp root, and ends the process by the signal; the same run left to finish leaves none either", async () => {
  await using held = startChild("held");
  const [root = ""] = await readLines(held.stdout, 1);
  const marker = join(root, "workspace", HOOK_MARKER);
  await expect.poll(() => markerPid(marker), { timeout: SANDBOX_CAP, interval: 20 }).not.toBe(0);
  const harness = markerPid(marker);
  expect(isRunning(harness)).toBe(true);
  expect(existsSync(root)).toBe(true);
  held.kill("SIGTERM");
  await held.exited;

  expect(held.signalCode).toBe("SIGTERM");
  expect(isRunning(harness)).toBe(false);
  expect(existsSync(root)).toBe(false);

  await using finishing = startChild("finishing");
  const [finished = "", calls = ""] = await readLines(finishing.stdout, 2);

  expect(await finishing.exited).toBe(0);
  expect(calls).toBe("calls=1");
  expect(existsSync(finished)).toBe(false);
});

// A temp root of a sandbox's kind planted where the open's own goes, with the owner its marker names, or no marker.
function planted(parent: string, name: string, owner?: RootOwner): string {
  const root = join(parent, name);
  mkdirSync(root);
  if (owner !== undefined) writeFileSync(join(root, OWNER_FILE), rootOwnerFile.write(owner));

  return root;
}

// An uncatchable stop (SIGKILL, a crash) leaves a root that no handler of the temp module sees, and the sweep at the
// next open is all that takes it. The rule's cases stand beside the root the open makes, whose own marker is read
// back: an owner that exited, this process under another start time (the pid the kernel gave a later process), this
// process as the live owner with its start time recorded and with none, and no marker at all.
test("at open, the root made is claimed, and a sibling root whose owner is gone is removed and named on stderr, a pid reused since the owner died included; one whose owner runs, its start time recorded or not, and one without a marker, stay", async () => {
  using tmp = tmpdirScope("verbatim-run-test-");
  const exited = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" });
  await exited.exited;
  const dead = planted(tmp.path, "verbatim-sandbox-dead", { pid: exited.pid, start: null });
  const live = planted(tmp.path, "verbatim-sandbox-live");
  claimRoot(live);
  const own = rootOwnerFile.read(readFileSync(join(live, OWNER_FILE), "utf8"));
  const unread = planted(tmp.path, "verbatim-sandbox-unread", { pid: process.pid, start: null });
  const reused = planted(tmp.path, "verbatim-sandbox-reused", {
    pid: process.pid,
    start: (own?.start ?? 0) + 1,
  });
  const bare = planted(tmp.path, "verbatim-sandbox-bare");
  using write = spyOn(process.stderr, "write").mockReturnValue(true);

  await using sandbox = await openSandbox(options("none", []));

  expect(own?.pid).toBe(process.pid);
  expect(rootOwnerFile.read(readFileSync(join(sandbox.root, OWNER_FILE), "utf8"))).toEqual(own);
  expect(tmp.leftovers()).toEqual(
    [basename(bare), basename(live), basename(unread), basename(sandbox.root)].sort(),
  );
  expect(write.mock.calls.map(([line]) => line).sort()).toEqual([
    `sandbox root ${dead} removed: its owner, pid ${exited.pid}, is gone\n`,
    `sandbox root ${reused} removed: its owner, pid ${process.pid}, is gone\n`,
  ]);
});

// The runtime directory often sits under another parent than the root (the user's runtime directory against the
// temp directory), so a sweep of the root's parent alone would never see one left behind: a parent of its own is
// the case the sweep exists for, and the root's own parent is the control, where both sweeps read one directory
// and neither takes the other's kind. Either parent is under the scope, so the planted runtime directories go with it.
const RUNTIME_PARENTS: readonly [parent: string, under: (tmp: string) => string][] = [
  ["the root's own parent", (tmp) => tmp],
  [
    "a parent of its own",
    (tmp) => {
      const parent = join(tmp, "runtime");
      mkdirSync(parent);

      return parent;
    },
  ],
];

test.each(RUNTIME_PARENTS)(
  "at open, the runtime directory made under %s is claimed, and a sibling runtime directory whose owner is gone is removed and named on stderr; one whose owner runs and one without a marker stay",
  async (_parent, under) => {
    using tmp = tmpdirScope("verbatim-run-test-");
    const parent = under(tmp.path);
    const exited = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" });
    await exited.exited;
    const dead = planted(parent, "vs-dead", { pid: exited.pid, start: null });
    const live = planted(parent, "vs-live", { pid: process.pid, start: null });
    const bare = planted(parent, "vs-bare");
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    await using sandbox = await withVariable("XDG_RUNTIME_DIR", parent, () =>
      openSandbox(options("none", [])),
    );

    expect(dirname(sandbox.root)).toBe(realpathSync(tmp.path));
    expect(dirname(sandbox.runtimeDir)).toBe(realpathSync(parent));
    expect(rootOwnerFile.read(readFileSync(join(sandbox.runtimeDir, OWNER_FILE), "utf8"))).toEqual(
      rootOwnerFile.read(readFileSync(join(sandbox.root, OWNER_FILE), "utf8")),
    );
    expect(
      readdirSync(parent)
        .filter((name) => name.startsWith("vs-"))
        .sort(),
    ).toEqual([basename(bare), basename(live), basename(sandbox.runtimeDir)].sort());
    expect(write.mock.calls.map(([line]) => line)).toEqual([
      `sandbox runtime directory ${dead} removed: its owner, pid ${exited.pid}, is gone\n`,
    ]);
  },
);

// Hand-written result records, read as the inner program's file would hold them.
const RECORDER = { url: "http://127.0.0.1:1", log: "/recorder/requests.jsonl" };
const PASSED = { loopback: true, outbound: { reading: "unreachable", code: "ENETUNREACH" } };
const FAILED = { loopback: true, outbound: { reading: "reachable", code: "ECONNREFUSED" } };
const SLOTS = { values: { cwd: "/sandbox/workspace", shell: "zsh" } };
const RAN_FENCED = {
  outcome: "ran",
  os: "linux 6.0",
  recorder: { ...RECORDER, check: PASSED },
  slots: SLOTS,
};
const RAN_BARE = { outcome: "ran", os: "linux 6.0", recorder: RECORDER, slots: SLOTS };

const MISFITS: readonly [name: string, record: unknown, fence: Fence, message: string][] = [
  ["a fenced result with no control", RAN_BARE, "unshare", "without the control it needs"],
  [
    "a fenced result whose control failed",
    { ...RAN_FENCED, recorder: { ...RECORDER, check: FAILED } },
    "unshare",
    "without the control it needs",
  ],
  ["an unfenced result carrying a control", RAN_FENCED, "none", "carrying a control"],
  [
    "a result without the slot reading taken where the harness ran",
    { outcome: "ran", os: "linux 6.0", recorder: { ...RECORDER, check: PASSED } },
    "unshare",
    "not a result the fenced run writes",
  ],
  [
    "a result whose slot values hold one that is no string",
    { ...RAN_FENCED, slots: { values: { shell: 1 } } },
    "unshare",
    "not a result the fenced run writes",
  ],
  [
    "a result whose reading is neither values nor a refusal",
    { ...RAN_FENCED, slots: { values: {}, refusal: "both" } },
    "unshare",
    "not a result the fenced run writes",
  ],
];

test.each(MISFITS)("%s is refused by the outer process", (_name, record, fence, message) => {
  expect(() => insideResultOf(JSON.stringify(record), fence)).toThrow(message);
});

const COMMAND_RAN = {
  outcome: "ran",
  os: "linux 6.0",
  check: PASSED,
  code: 3,
  stdout: "out",
  stderr: "",
};

test("a command result fits its fence as a run's does: a passing control under a fence, none under none, a refusal as it is, and anything else, a text that is no JSON included, is no result", () => {
  const text = (record: unknown): string => JSON.stringify(record);
  expect(commandResultOf(text(COMMAND_RAN), "unshare")).toMatchObject({ outcome: "ran", code: 3 });
  expect(commandResultOf(text({ ...COMMAND_RAN, check: undefined }), "none").outcome).toBe("ran");
  expect(
    commandResultOf(text({ outcome: "refused", os: "linux 6.0", failure: "no" }), "unshare"),
  ).toMatchObject({ failure: "no" });
  expect(() => commandResultOf(text({ ...COMMAND_RAN, check: undefined }), "unshare")).toThrow(
    "without the control it needs",
  );
  expect(() => commandResultOf(text({ ...COMMAND_RAN, check: FAILED }), "unshare")).toThrow(
    "without the control it needs",
  );
  expect(() => commandResultOf(text(COMMAND_RAN), "none")).toThrow("carrying a control");
  expect(() => commandResultOf(text({ ...COMMAND_RAN, code: "3" }), "unshare")).toThrow(
    "not a result the fenced command writes",
  );
  expect(() => commandResultOf("", "unshare")).toThrow("not a result the fenced command writes");
});

// The caller's account crosses the process boundary in the run's input file, which the inner program lays into the
// harness environment (`harnessEnvironment`): a hand-authored JavaScript stand-in started through `sandbox.run`
// under a planted example account prints the account it was started with, forwarded through the example launcher's
// stdout. No other case reaches this boundary: the command case hands the account to the command program's own
// file, and the inside test hands it to the inner program directly.
test("a run carries the caller's account across its input file into the harness environment, read back through the launcher's stdout", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-test-account-"));
  const standIn = join(scratch.path, "stand-in.js");
  writeFileSync(
    standIn,
    `process.stdout.write("account=" + (process.env[${JSON.stringify(USER_VARIABLE)}] ?? "") + "\\n");\n`,
  );
  vi.stubEnv(USER_VARIABLE, "example-user");
  onTestFinished(() => vi.unstubAllEnvs());
  await using sandbox = await openSandbox({
    ...options("none", []),
    binary: { path: standIn, version: "1" },
  });

  const run = await sandbox.run({ turn: HELLO, sessionId: "account", turns: [] });

  expect(run.stdout).toContain("account=example-user");
});

test("a command of the sandbox's binary runs inside the fence after the control, the binary by its canonical path behind the link it was given, the plug-in's variables over the sandbox's environment, its exit and output on record", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-test-command-"));
  const real = join(scratch.path, "real");
  const linked = join(scratch.path, "linked");
  mkdirSync(real);
  mkdirSync(linked);
  // A hand-authored stand-in for a harness binary: it prints the path it was started by, one plug-in variable, and
  // the caller's account as the fence laid it, which crosses the process boundary in the command's input file.
  const tool = join(real, "tool");
  writeFileSync(tool, '#!/bin/sh\nprintf "%s %s %s" "$0" "$VERBATIM_OWN" "$USER"\nexit 3\n', {
    mode: 0o755,
  });
  vi.stubEnv(USER_VARIABLE, "example-user");
  onTestFinished(() => vi.unstubAllEnvs());
  symlinkSync(tool, join(linked, "tool"));
  const notices: string[] = [];
  await using sandbox = await openSandbox({
    ...options("auto", notices),
    binary: { path: join(linked, "tool"), version: "1" },
  });

  const run = await sandbox.command({
    args: [],
    own: { VERBATIM_OWN: "own" },
    timeout: 20000,
  });

  expect(run).toMatchObject({
    fence: sandbox.fence,
    code: 3,
    stdout: `${realpathSync(tool)} own example-user`,
    stderr: "",
  });
  expect(run.os).not.toBe("");
  if (sandbox.fence !== "none") {
    expect(run.check).toMatchObject({ loopback: true, outbound: { reading: "unreachable" } });
  }
});

test("a result that fits its fence is accepted: a passing control under a fence, none under none, the reading as values or as a refusal", () => {
  expect(insideResultOf(JSON.stringify(RAN_FENCED), "unshare").outcome).toBe("ran");
  expect(insideResultOf(JSON.stringify(RAN_BARE), "none").outcome).toBe("ran");
  expect(
    insideResultOf(JSON.stringify({ ...RAN_BARE, slots: { refusal: "the rule refused" } }), "none"),
  ).toMatchObject({
    slots: { refusal: "the rule refused" },
  });
});

function binaryAt(path: string, root?: string): Binary {
  return root === undefined ? { path, version: "1" } : { path, version: "1", root };
}

// A system temp directory inside this checkout puts every layout below under the package root, which the bundle
// carries whole, so the layouts are not observable there.
const INSIDE_PACKAGE = within(packageRoot(), realpathSync(tmpdir()));

test.skipIf(INSIDE_PACKAGE)(
  "a fenced run mounts the binary's install by its layout: a declared root; an npm package with its installed optional dependencies; else its directory, or the file alone in an image bin directory; a cache inside is writable; the bundle carries its own",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-mounts-test-"));
    const real = realpathSync(scratch.path);
    const root = join(scratch.path, "root");
    const runtime = join(scratch.path, "runtime");
    const bundle = { from: packageRoot(), at: join(real, "root", "package") };
    const into = join(scratch.path, "into");
    const vendor = join(into, "package", "vendor", "t");
    const alone = join(scratch.path, "alone");
    const work = join(scratch.path, "work");
    const modules = join(scratch.path, "lib", "node_modules");
    const launcher = join(modules, "@example", "launcher");
    const store = join(scratch.path, "store", "launcher-plat");
    const tool = join(modules, "tool");
    const nested = join(tool, "node_modules", "@example", "nested");
    mkdirSync(join(root, "inside"), { recursive: true });
    mkdirSync(join(vendor, "bin"), { recursive: true });
    mkdirSync(alone);
    mkdirSync(runtime);
    mkdirSync(join(work, "tools"), { recursive: true });
    mkdirSync(join(launcher, "bin"), { recursive: true });
    mkdirSync(store, { recursive: true });
    mkdirSync(join(tool, "bin"), { recursive: true });
    writeFileSync(join(into, "package", "package.json"), "{}\n");
    writeFileSync(join(vendor, "bin", "codex"), "");
    symlinkSync(join("package", "vendor", "t", "bin", "codex"), join(into, "codex"));
    writeFileSync(join(alone, "claude"), "");
    writeFileSync(join(root, "inside", "tool"), "");
    writeFileSync(join(work, "package.json"), "{}\n");
    writeFileSync(join(work, "tools", "claude"), "");
    // An npm launcher as its package declares it: one optional dependency per platform, the host's installed beside
    // it, here through a link as pnpm lays it, the others absent.
    const optionalDependencies = {
      "@example/launcher-plat": "1.0.0",
      "@example/launcher-other": "1.0.0",
    };
    writeFileSync(join(launcher, "package.json"), JSON.stringify({ optionalDependencies }));
    writeFileSync(join(launcher, "bin", "launcher.js"), "");
    writeFileSync(join(store, "package.json"), "{}\n");
    symlinkSync(store, join(modules, "@example", "launcher-plat"));
    writeFileSync(join(tool, "package.json"), "{}\n");
    writeFileSync(join(tool, "bin", "tool"), "");
    // A launcher nested under another package, its platform package hoisted to the top, where node finds its
    // manifest; a nearer directory of that name without one is not the package.
    mkdirSync(join(nested, "bin"), { recursive: true });
    mkdirSync(join(nested, "node_modules", "@example", "nested-plat"), { recursive: true });
    mkdirSync(join(modules, "@example", "nested-plat"));
    writeFileSync(join(modules, "@example", "nested-plat", "package.json"), "{}\n");
    const hoisted = { "@example/nested-plat": "1.0.0" };
    writeFileSync(join(nested, "package.json"), JSON.stringify({ optionalDependencies: hoisted }));
    writeFileSync(join(nested, "bin", "nested.js"), "");
    mkdirSync(join(modules, ".bin"));
    writeFileSync(join(modules, ".bin", "shim"), "");

    const mounts = (binary: Binary) => mountsFor(root, runtime, binary, []);
    await withVariable("XDG_CACHE_HOME", join(scratch.path, "cache-home"), async () => {
      // The root and the runtime directory ride together, canonical, and the bundle stands under the root.
      expect(mounts(binaryAt(join(into, "codex"), vendor))).toEqual({
        writable: [join(real, "root"), join(real, "runtime")],
        readOnly: [join(real, "into", "package", "vendor", "t")],
        configured: [],
        bundle,
      });
      expect(mounts(binaryAt(join(launcher, "bin", "launcher.js"))).readOnly).toEqual([
        join(real, "lib", "node_modules", "@example", "launcher"),
        join(real, "lib", "node_modules", "@example", "launcher-plat"),
      ]);
      expect(mounts(binaryAt(join(tool, "bin", "tool"))).readOnly).toEqual([
        join(real, "lib", "node_modules", "tool"),
      ]);
      expect(mounts(binaryAt(join(nested, "bin", "nested.js"))).readOnly).toEqual([
        join(real, "lib", "node_modules", "tool", "node_modules", "@example", "nested"),
        join(real, "lib", "node_modules", "@example", "nested-plat"),
      ]);
      // A package.json above a bare binary, a project's or a home's, is not the binary's package.
      expect(mounts(binaryAt(join(work, "tools", "claude"))).readOnly).toEqual([
        join(real, "work", "tools"),
      ]);
      expect(mounts(binaryAt(join(alone, "claude"))).readOnly).toEqual([join(real, "alone")]);
      // /usr/bin is one of the image's own bin directories: a host keeping env there sees the file alone; one that
      // links it into a store has nothing of its own in those directories to show.
      if (realpathSync("/usr/bin/env") === "/usr/bin/env") {
        expect(mounts(binaryAt("/usr/bin/env")).readOnly).toEqual(["/usr/bin/env"]);
      }
      expect(mounts(binaryAt(join(modules, ".bin", "shim"))).readOnly).toEqual([
        join(real, "lib", "node_modules"),
      ]);
      // The example's script is a file of the bundle, which then stands at its host path too; a tool under the root
      // is under a writable mount already.
      expect(mounts(BINARY).readOnly).toEqual([packageRoot()]);
      expect(mounts(binaryAt(join(root, "inside", "tool"))).readOnly).toEqual([]);
    });

    // The cache under the binary's directory: both mounted, the directory read-only and the cache writable inside it.
    await withVariable("XDG_CACHE_HOME", join(alone, ".cache"), async () => {
      mkdirSync(cacheRoot(process.env), { recursive: true });

      expect(mounts(binaryAt(join(alone, "claude")))).toEqual({
        writable: [join(real, "root"), join(real, "runtime"), realpathSync(cacheRoot(process.env))],
        readOnly: [join(real, "alone")],
        configured: [],
        bundle,
      });
    });
  },
);

// A session recorded in the checkout verbatim runs from claims the package root, which every fence bound at its host
// path, so the plan refused the claim for covering it; the bundle now stands under the temp root, and the claim is
// planned through the table with nothing rebound at the package root. A binary that is a file of the bundle keeps
// the bundle at its host path, so the same claim is refused by that name: the overlap is real for it. The claim is
// this checkout's own root, so the case runs where the temp directory is outside it and where the planner holds
// that root over an empty table (a checkout under an entry the host's root provides is refused for the entry).
const OVER_NOTHING = planFor({
  at: packageRoot(),
  workspace: { kind: "bind", tree: "/tmp/verbatim-sandbox-abc/workspace" },
  root: "/tmp/verbatim-sandbox-abc",
  needed: [],
  readOnly: [],
  searched: [],
  configured: [],
  fresh: [],
});
const ENTRY_REFUSED = "refused" in OVER_NOTHING ? ` (skipped: ${OVER_NOTHING.refused})` : "";

test.skipIf(INSIDE_PACKAGE || ENTRY_REFUSED !== "")(
  `a claim at the package root is planned through the mount table, the bundle under the temp root and nothing rebound at the package root; with a binary that is a file of the bundle it is refused by name${ENTRY_REFUSED}`,
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claim-test-"));
    const real = realpathSync(scratch.path);
    const root = join(real, "root");
    const runtime = join(real, "runtime");
    const alone = join(real, "alone");
    mkdirSync(root);
    mkdirSync(runtime);
    mkdirSync(alone);
    writeFileSync(join(alone, "claude"), "");
    const at = packageRoot();
    const tree = join(root, "workspace");

    await withVariable("XDG_CACHE_HOME", join(real, "cache-home"), async () => {
      const outside = mountsFor(root, runtime, binaryAt(join(alone, "claude")), []);
      expect(outside).toEqual({
        writable: [root, runtime],
        readOnly: [alone],
        configured: [],
        bundle: { from: at, at: join(root, "package") },
      });
      const bind = { kind: "bind", tree } as const;
      const planned = planFor({ at, workspace: bind, root, ...treesFor("unshare", outside) });
      if ("refused" in planned)
        throw new Error(`the claim at the package root was refused: ${planned.refused}`);
      expect(planned.workspace).toEqual(bind);
      expect(planned.rebind.some((rebind) => within(at, rebind.at) || within(rebind.at, at))).toBe(
        false,
      );

      const carried = mountsFor(root, runtime, BINARY, []);
      expect(carried.readOnly).toEqual([at]);
      expect(planFor({ at, workspace: bind, root, ...treesFor("unshare", carried) })).toEqual({
        refused: `it covers ${at}`,
      });
    });
  },
);

// A run that claims a path for its workspace: under none the open refuses by name, since none shows no tree at
// another path; through the fence auto picks here, the script's cwd is the claim and holds the laid files, the host
// having nothing there, or the open refuses naming every fence's reason, each failure as the host gave it, nothing
// made. The case under auto measures the fence once, so it runs the branch that measurement names, never a guess,
// and neither case skips.
test("under none, a claimed workspace is refused by name before any tree is made, with no notice and nothing left behind; so is a caller's directory bound at its own path, which claims that path", async () => {
  using callers = mkdtempDisposableSync(join(tmpdir(), "verbatim-callers-"));
  using tmp = tmpdirScope("verbatim-run-test-");
  const notices: string[] = [];

  await expect(openSandbox(options("none", notices, CLAIM))).rejects.toThrow(
    `--fence none: ${NONE_UNPLACED}, so it shows no tree at ${CLAIM}`,
  );
  // A named workspace without a recorded cwd is bound at its own path, under the run's upper, so the fence is asked
  // for that path as for any claim: a tree the harness wrote into directly would be the caller's.
  const tree = realpathSync(callers.path);
  const bound: SandboxOptions = {
    ...options("none", notices),
    workspace: { kind: "bound", tree, claim: tree, files: () => [] },
  };
  await expect(openSandbox(bound)).rejects.toThrow(
    `--fence none: ${NONE_UNPLACED}, so it shows no tree at ${tree}`,
  );
  expect(notices).toEqual([]);
  expect(tmp.leftovers()).toEqual([]);
});

const CLAIMED =
  "through the fence auto picks here, a claimed workspace is shown at the claim (the script reads the laid files at its cwd there, the request derives for that placement, the host is left as it was), " +
  "or the open is refused naming every fence's reason, the refusal carrying each backend's failure as measured, with no notice and nothing left behind";

test(CLAIMED, async () => {
  const CLAIMING = await measuredClaim(CLAIM, BINARY, { kind: "bind" });
  if (!CLAIMING.placed) {
    using tmp = tmpdirScope("verbatim-run-test-");
    const notices: string[] = [];

    const opening = openSandbox(options("auto", notices, CLAIM));
    await expect(opening).rejects.toBeInstanceOf(NoFenceError);
    await expect(opening).rejects.toThrow(`no fence shows the workspace at ${CLAIM}: `);
    await expect(opening).rejects.toMatchObject({ at: CLAIM, probes: failedAs(CLAIMING.probes) });
    expect(notices).toEqual([]);
    expect(tmp.leftovers()).toEqual([]);
    return;
  }

  const stood = existsSync(CLAIM);
  const notices: string[] = [];
  await using sandbox = await openSandbox(options("auto", notices, CLAIM));

  expect(sandbox.workspace).toBe(CLAIM);
  expect(sandbox.tree).toBe(join(sandbox.root, "workspace"));
  expect(notices).toEqual([
    `fence: ${sandbox.fence} (${CLAIMING.tool}), the workspace at ${CLAIM}`,
  ]);
  const sessionId = await seeded(sandbox);
  // The file is asked for by the claim's own path: the script answers it only from a cwd at the claim, since it
  // reads nothing outside the workspace it stands in.
  const run = await sandbox.run({
    turn: NOTES_QUESTION,
    sessionId,
    turns: [readFileTurn(`${CLAIM}/notes.txt`), textTurn("It lists milk, eggs, and bread.")],
  });
  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  const [request] = await scriptedRequests(run.requestsLog);
  expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
  expect(request).toEqual(
    withoutOrigins(
      deriveRequest(
        sessionWith([]),
        ownProfile(PROFILE),
        NOTES_QUESTION,
        sandboxPlacement(sandbox),
        {},
      ),
    ),
  );
  const steps = (await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps ?? [];
  expect(steps[1]?.actions?.[0]?.output).toEqual([{ type: "text", text: "Milk, eggs, bread.\n" }]);
  expect(existsSync(CLAIM)).toBe(stood);
});

// The example's script wrapped by a launcher that writes a file into its cwd before every turn, as a harness that
// writes into its workspace does: the example reads nothing it did not have, so the request is the example's own.
// It sits in a directory of its own, apart from the caller's, which the fence mounts as the binary's, with the
// example's program bundled beside it as the example's own fetch lays one, since the fence shows the package at
// the bundle's path alone; the program runs nothing when imported.
async function writingLauncher(dir: string, binary: Binary): Promise<Binary> {
  await example.launch.fetch(binary.version, dir);
  const path = join(dir, "writing.mjs");
  writeFileSync(
    path,
    [
      'import { writeFileSync } from "node:fs";',
      'import { main } from "./program.mjs";',
      "",
      'writeFileSync("written-by-the-run.txt", "x");',
      `await main(process.argv.slice(2), process.env, process.cwd(), ${JSON.stringify(binary.version)});`,
      "",
    ].join("\n"),
  );

  return { path, version: binary.version };
}

// A run whose workspace is a caller's directory: the fence shows that directory at the claim as the lower of an
// overlay whose upper takes the run's writes, so the harness reads the caller's files there, writes beside them, and
// the caller's directory is byte for byte as it was; nothing of it is copied, so its size decides nothing. Where no
// fence shows it, the open refuses naming every fence's reason. The claim is the recorded cwd, a path every host's
// planner accepts; a directory claimed at its own path asks the fence the same way (the refusal under none above).
const BOUND_RUN =
  "through the fence auto picks here, a caller's directory bound at the recorded cwd is the harness's workspace: " +
  "it reads the caller's files, its write lands above them, the derived request is the live one, and the " +
  "directory is byte for byte as it was; or the open is refused naming every fence's reason";

test(BOUND_RUN, async () => {
  // The caller's directory and the launcher's stand under the run's temp directory, outside the scope the
  // sandbox's leftovers are read in.
  using callers = mkdtempDisposableSync(join(tmpdir(), "verbatim-callers-"));
  using launchers = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-"));
  using tmp = tmpdirScope("verbatim-run-test-");
  const tree = realpathSync(callers.path);
  writeFileSync(join(tree, "AGENTS.md"), "Keep every answer under ten words.\n");
  writeFileSync(join(tree, "notes.txt"), "Milk, eggs, bread.\n");
  const before = treeSnapshot(tree);
  const claim = CLAIM;
  const writing = await writingLauncher(launchers.path, BINARY);
  const bound = (notices: string[]): SandboxOptions => ({
    ...options("auto", notices),
    binary: writing,
    workspace: { kind: "bound", tree, claim, files: () => [] },
  });
  const CLAIMING = await measuredClaim(claim, writing, { kind: "overlay", lower: tree });
  if (!CLAIMING.placed) {
    const notices: string[] = [];

    const opening = openSandbox(bound(notices));
    await expect(opening).rejects.toBeInstanceOf(NoFenceError);
    await expect(opening).rejects.toMatchObject({ at: claim, probes: failedAs(CLAIMING.probes) });
    expect(notices).toEqual([]);
    expect(treeSnapshot(tree)).toEqual(before);
    return;
  }

  const notices: string[] = [];
  {
    await using sandbox = await openSandbox(bound(notices));

    expect(sandbox.workspace).toBe(claim);
    expect(sandbox.tree).toBe(tree);
    expect(existsSync(join(sandbox.root, "workspace"))).toBe(false);
    const sessionId = await seeded(sandbox);
    const run = await sandbox.run({
      turn: NOTES_QUESTION,
      sessionId,
      turns: [readFileTurn(`${claim}/notes.txt`), textTurn("It lists milk, eggs, and bread.")],
    });
    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    const [request] = await scriptedRequests(run.requestsLog);
    expect(request?.system?.[0]?.text).toContain("Keep every answer under ten words.");
    expect(request).toEqual(
      withoutOrigins(
        deriveRequest(
          sessionWith([]),
          ownProfile(PROFILE),
          NOTES_QUESTION,
          sandboxPlacement(sandbox),
          {},
        ),
      ),
    );
    const steps = (await sessionAfter(sandbox, sessionId)).trajectory.trajectories[0]?.steps ?? [];
    expect(steps[1]?.actions?.[0]?.output).toEqual([
      { type: "text", text: "Milk, eggs, bread.\n" },
    ]);
  }
  expect(treeSnapshot(tree)).toEqual(before);
  expect(tmp.leftovers()).toEqual([]);
});
