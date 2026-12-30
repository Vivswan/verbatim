// The runner is what every probe fact rests on: a tool result that did not contain what its step expected but
// passed, a harness that called the model a different number of times than scripted but passed, a step list out
// of order accepted, a {workspace} placeholder handed to the harness unfilled, or a turn the harness answered with
// no model call dying on the log it never wrote instead of coming back with none, would each make the profile a
// record of the wrong run or no record at all.
import { beforeAll, expect, test } from "bun:test";
import { mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Binary } from "../../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import type { ProbeSuite } from "../../../../src/profile/probe/runner/records.ts";
import {
  keepEvidence,
  type ProbeCapture,
  type ProbeOptions,
  runProbe,
  runTurn,
} from "../../../../src/profile/probe/runner/run.ts";
import type { Answered } from "../../../../src/recorder/records.ts";
import type { Sandbox } from "../../../../src/sandbox/process/run.ts";

const NOTES = { root: "workspace", path: "notes.txt", text: "Milk, eggs, bread.\n" } as const;
// One scripted call as requests.jsonl keeps it, hand-written.
const CALL: Answered = {
  serial: 1,
  time: "2026-01-02T00:00:00.000Z",
  method: "POST",
  path: "/v1/messages",
  headers: {},
  authorization: false,
  body: "{}",
  answer: "scripted",
  dialect: "anthropic",
  request: { harness: { name: "example", version: "1.0.0" }, model: "probe-model", params: {} },
  streamed: false,
};

let binary: Binary;

// The stack must outlive the probe, so the probe is awaited inside the scope that owns it.
async function run(suite: ProbeSuite): Promise<ProbeCapture> {
  await using sandboxes = new AsyncDisposableStack();
  const options: ProbeOptions = {
    plugin: example,
    binary,
    model: "probe-model",
    fence: "auto",
    notice: () => {},
    sandboxes,
  };

  return await runProbe(suite, options);
}

beforeAll(async () => {
  const found = await example.launch.binary();
  if (found === undefined) throw new Error("the example binary is not installed");
  binary = found;
});

test("a suite's turns come back with the session before each, the first call, and the placeholders filled", async () => {
  const capture = await run({
    name: "placeholders",
    files: () => [NOTES],
    steps: [
      { type: "user", text: "The workspace is {workspace} and the home is {home}." },
      { type: "model", text: "Noted.", tool_calls: [] },
      { type: "user", text: "Read it." },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "read_file",
            arguments: { path: "notes.txt" },
            expect: { result_contains: "eggs" },
          },
        ],
      },
      { type: "model", text: "Milk, eggs, bread.", tool_calls: [] },
      { type: "compact" },
    ],
  });
  const [first, second, compaction] = capture.turns;

  expect(capture.turns.map((turn) => turn.turn.type)).toEqual(["user", "user", "compact"]);
  expect(first?.before.trajectory.trajectories[0]?.steps).toEqual([]);
  expect(JSON.stringify(first?.first?.request.messages)).toContain(
    `The workspace is ${capture.workspace} and the home is ${capture.home}.`,
  );
  expect(second?.before.trajectory.trajectories[0]?.steps.length).toBe(2);
  expect(second?.calls.length).toBe(2);
  expect(compaction?.first?.request.messages?.at(-1)?.parts[0]).toMatchObject({ type: "text" });
  expect(capture.files.paths.length).toBe(1);
}, 30_000);

test("a tool result that lacks what the step expects fails the probe by name", async () => {
  const suite: ProbeSuite = {
    name: "expectation",
    files: () => [NOTES],
    steps: [
      { type: "user", text: "Read it." },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "read_file",
            arguments: { path: "notes.txt" },
            expect: { result_contains: "caviar" },
          },
        ],
      },
      { type: "model", text: "Done.", tool_calls: [] },
    ],
  };

  await expect(run(suite)).rejects.toThrow(
    'the result of read_file (call_1_1_1) at segment 1 does not contain "caviar"',
  );
}, 30_000);

test("each tool call's expectation is held to its own result: a second call on a missing file fails by name", async () => {
  const suite: ProbeSuite = {
    name: "two-calls",
    files: () => [NOTES],
    steps: [
      { type: "user", text: "Read both." },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "read_file",
            arguments: { path: "notes.txt" },
            expect: { result_contains: "Milk" },
          },
          {
            name: "read_file",
            arguments: { path: "missing.txt" },
            expect: { result_contains: "Milk" },
          },
        ],
      },
      { type: "model", text: "Done.", tool_calls: [] },
    ],
  };

  await expect(run(suite)).rejects.toThrow(
    'the result of read_file (call_1_1_2) at segment 1 does not contain "Milk"',
  );
}, 30_000);

test("a user turn scripted with more replies than the harness draws fails the probe with both counts", async () => {
  const suite: ProbeSuite = {
    name: "overscripted",
    files: () => [],
    steps: [
      { type: "user", text: "Say hello." },
      { type: "model", text: "Hello.", tool_calls: [] },
      { type: "model", text: "Hello again.", tool_calls: [] },
    ],
  };

  await expect(run(suite)).rejects.toThrow("drew 1 model call(s) for 2 scripted replies");
}, 30_000);

// A sandbox whose one run exited 0 and left `requestsLog` where it says, taken or not.
function sandboxLeaving(root: string, requestsLog: string): Sandbox {
  const paths = {
    root,
    osHome: join(root, "home"),
    home: join(root, "home"),
    configDir: join(root, "config"),
    workspace: join(root, "workspace"),
    tree: join(root, "workspace"),
  };

  return {
    ...paths,
    fence: "none",
    probes: [],
    run: async () => ({
      paths,
      fence: "none",
      os: "linux 6.0",
      recorderUrl: "http://127.0.0.1:1",
      check: undefined,
      exitCode: 0,
      stdout: "",
      stderr: "",
      requestsLog,
    }),
    [Symbol.asyncDispose]: async () => {},
  };
}

test("a turn the harness answered with no model call left no requests.jsonl and comes back with no calls; the control reads the one call a log holds, and a log that cannot be read is raised, not read as none", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-turn-test-"));
  const log = join(scratch.path, "requests.jsonl");
  writeFileSync(log, `${JSON.stringify(CALL)}\n`);

  const silent = await runTurn(
    sandboxLeaving(scratch.path, join(scratch.path, "never-written.jsonl")),
    { type: "compact" },
    "ses",
    [],
    "silent",
  );
  const answered = await runTurn(
    sandboxLeaving(scratch.path, log),
    { type: "compact" },
    "ses",
    [],
    "answered",
  );

  expect(silent).toMatchObject({ calls: [], sideCalls: [] });
  expect(answered).toMatchObject({ calls: [CALL], sideCalls: [] });
  await expect(
    runTurn(
      sandboxLeaving(scratch.path, join(log, "under-a-file.jsonl")),
      { type: "compact" },
      "ses",
      [],
      "broken",
    ),
  ).rejects.toThrow();
});

test("a suite that starts with a model reply, or a user turn with no reply, is refused before anything runs", async () => {
  await expect(
    run({
      name: "reply-first",
      files: () => [],
      steps: [{ type: "model", text: "Hi.", tool_calls: [] }],
    }),
  ).rejects.toThrow("step 1 is a model reply before any user turn");
  await expect(
    run({ name: "no-reply", files: () => [], steps: [{ type: "user", text: "Hi." }] }),
  ).rejects.toThrow("the user turn at segment 1 scripts no reply");
});

test("evidence of a turn with no model call keeps the session files and no log; a turn with a log keeps both, under one folder per turn", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-evidence-test-"));
  const store = join(scratch.path, "store.db");
  const log = join(scratch.path, "requests.jsonl");
  writeFileSync(store, "rows");
  writeFileSync(log, `${JSON.stringify(CALL)}\n`);
  const evidence = join(scratch.path, "evidence");

  await keepEvidence(evidence, "suite/2-compact", join(scratch.path, "never-written.jsonl"), [
    store,
  ]);
  await keepEvidence(evidence, "suite/1-user", log, [store]);

  expect(readdirSync(join(evidence, "suite", "2-compact")).sort()).toEqual(["session"]);
  expect(readdirSync(join(evidence, "suite", "2-compact", "session"))).toEqual(["store.db"]);
  expect(readdirSync(join(evidence, "suite", "1-user")).sort()).toEqual([
    "requests.jsonl",
    "session",
  ]);
});
