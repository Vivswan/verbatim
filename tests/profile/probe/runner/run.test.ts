// The runner is what every probe fact rests on: a tool result that did not contain what its step expected but
// passed, a harness that called the model a different number of times than scripted but passed, a step list out
// of order accepted, a {workspace} placeholder handed to the harness unfilled, or a turn the harness answered with
// no model call dying on the log it never wrote instead of coming back with none, would each make the profile a
// record of the wrong run or no record at all. The step types it dispatches on are checked at compile time below.
import { beforeAll, expect, expectTypeOf, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Types } from "effect";
import type { Binary } from "../../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import type { ProbeStep, ProbeSuite } from "../../../../src/profile/probe/runner/records.ts";
import {
  keepEvidence,
  liveTurns,
  type ProbeCapture,
  type ProbeOptions,
  runProbe,
  runTurn,
  SUMMARY_TURN,
  scriptedTurns,
} from "../../../../src/profile/probe/runner/run.ts";
import { segmentsOf } from "../../../../src/profile/probe/runner/segments.ts";
import type { Answered } from "../../../../src/recorder/records.ts";
import { pickFence } from "../../../../src/sandbox/fence/select/pick.ts";
import type { PickedFence } from "../../../../src/sandbox/fence/select/records.ts";
import type { Sandbox } from "../../../../src/sandbox/process/run.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { SANDBOX_CAP, scaled } from "../../../helpers/host/constants.ts";

setDefaultTimeout(SANDBOX_CAP);

// The runner dispatches on a step's `type` alone, and TypeScript lets two union members share a tag: a second
// `compact` shape would narrow to a union of both, compile through an exhaustive switch, and run as the first with
// no error anywhere. The source cannot say "one shape per tag", so the typecheck says it here: no tag names a
// union of shapes, over a step union that has members at all (an empty union shares no tag either).
type SharedTag = {
  [T in ProbeStep["type"]]: Types.IsUnion<Extract<ProbeStep, { type: T }>> extends true ? T : never;
}[ProbeStep["type"]];

expectTypeOf<SharedTag>().toBeNever();
expectTypeOf<ProbeStep>().not.toBeNever();

const NOTES = { root: "workspace", path: "notes.txt", text: "Milk, eggs, bread.\n" } as const;
// One scripted call as requests.jsonl keeps it, hand-written.
const CALL: Answered = {
  serial: 1,
  time: "2026-01-02T00:00:00.000Z",
  method: "POST",
  path: "/v1/messages",
  headers: {},
  credentials: [],
  body: "{}",
  answer: "scripted",
  dialect: "anthropic",
  request: {
    harness: { name: "example", version: "1.0.0" },
    dialect: "anthropic",
    query: "",
    headers: {},
    model: "probe-model",
    params: {},
  },
  streamed: false,
};

let binary: Binary;
let picked: PickedFence;

// The stack must outlive the probe, so the probe is awaited inside the scope that owns it.
async function run(suite: ProbeSuite): Promise<ProbeCapture> {
  await using sandboxes = new AsyncDisposableStack();
  const options: ProbeOptions = {
    plugin: example,
    binary,
    model: "probe-model",
    fence: picked,
    sandboxes,
  };

  return await runProbe(suite, options);
}

beforeAll(async () => {
  picked = await pickFence("auto", () => {});
  const found = await example.launch.binary();
  if (found === undefined) throw new Error("the example binary is not installed");
  binary = found;
});

test(
  "a suite's turns come back with the session before each, the first call, and the placeholders filled",
  async () => {
    // The sandbox outlives this test's reads: each turn's tree copy lives under the sandbox's root.
    await using sandboxes = new AsyncDisposableStack();
    const capture = await runProbe(
      {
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
      },
      { plugin: example, binary, model: "probe-model", fence: picked, sandboxes },
    );
    const [first, second, compaction] = capture.turns;

    expect(capture.turns.map((turn) => turn.turn.type)).toEqual(["user", "user", "compact"]);
    expect(first?.before.trajectory.trajectories[0]?.steps).toEqual([]);
    expect(JSON.stringify(first?.first?.request.messages)).toContain(
      `The workspace is ${capture.workspace} and the home is ${capture.home}.`,
    );
    expect(second?.before.trajectory.trajectories[0]?.steps.length).toBe(2);
    expect(second?.scriptedCalls.length).toBe(2);
    // Each turn is derived under its own copy of the tree as the turn began, apart from the live tree and from the
    // other turns' copies, each holding the laid file.
    const trees = capture.turns.map((turn) => turn.tree);
    expect(new Set([...trees, capture.tree]).size).toBe(trees.length + 1);
    for (const tree of trees) expect(readdirSync(tree)).toEqual([NOTES.path]);
    expect(compaction?.first?.request.messages?.at(-1)?.parts[0]).toMatchObject({ type: "text" });
    expect(capture.files.paths.length).toBe(1);
  },
  scaled(30_000),
);

// Codex under its built-in provider compacts through the provider's route, which the recorder cannot answer (the
// compact turn exits on "Failed to run pre-sampling compact"), so a probe under a provider the plug-in declares as
// compacting remotely runs the suite up to its compact step; under the launcher's own provider, or a provider that
// compacts locally, the whole suite runs.
test(
  "under a provider that compacts remotely the probe stops before the compact step",
  async () => {
    const plugin = {
      ...example,
      providers: [{ id: "remote", compaction: "remote" as const }],
    };
    const suite: ProbeSuite = {
      name: "remote-compaction",
      files: () => [NOTES],
      steps: [
        { type: "user", text: "Hello." },
        { type: "model", text: "Noted.", tool_calls: [] },
        { type: "compact" },
        { type: "model", text: "Summary.", tool_calls: [] },
      ],
    };
    await using sandboxes = new AsyncDisposableStack();
    const capture = await runProbe(suite, {
      plugin,
      binary,
      model: "probe-model",
      provider: "remote",
      fence: picked,
      sandboxes,
    });

    expect(capture.turns.map((turn) => turn.turn.type)).toEqual(["user"]);
    expect(capture.turns[0]?.scriptedCalls.length).toBe(1);
    expect(capture.files.paths.length).toBe(1);
  },
  scaled(30_000),
);

test(
  "a tool result that lacks what the step expects fails the probe by name",
  async () => {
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
  },
  scaled(30_000),
);

test(
  "each tool call's expectation is held to its own result: a second call on a missing file fails by name",
  async () => {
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
  },
  scaled(30_000),
);

test(
  "a user turn scripted with more replies than the harness draws fails the probe with both counts",
  async () => {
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
  },
  scaled(30_000),
);

// A sandbox whose one run exited 0 with the calls given, its log where it says.
function sandboxLeaving(root: string, requestsLog: string, calls: readonly Answered[]): Sandbox {
  const paths = {
    root,
    userHome: join(root, "home"),
    home: join(root, "home"),
    configDir: join(root, "config"),
    tempDir: join(root, "tmp"),
    runtimeDir: join(root, "run"),
    workspace: join(root, "workspace"),
    tree: join(root, "workspace"),
  };

  return {
    ...paths,
    fence: "none",
    probes: [],
    command: async () => ({
      fence: "none",
      os: "linux 6.0",
      check: undefined,
      code: 0,
      stdout: "",
      stderr: "",
    }),
    run: async () => ({
      paths,
      fence: "none",
      os: "linux 6.0",
      recorderUrl: "http://127.0.0.1:1",
      check: undefined,
      calls,
      slots: { values: {} },
      exitCode: 0,
      stdout: "",
      stderr: "",
      requestsLog,
    }),
    drive: async () => {
      throw new Error("this sandbox takes turns alone");
    },
    [Symbol.asyncDispose]: async () => {},
  };
}

test("a turn the harness answered with no model call comes back with no calls; the control splits a run's calls into the scripted ones and the side calls", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-run-turn-test-"));
  const log = join(scratch.path, "requests.jsonl");
  const done: Answered = { ...CALL, serial: 2, answer: "done" };

  const silent = await runTurn(
    sandboxLeaving(scratch.path, log, []),
    { type: "compact" },
    "ses",
    [],
    "silent",
  );
  const answered = await runTurn(
    sandboxLeaving(scratch.path, log, [CALL, done]),
    { type: "compact" },
    "ses",
    [],
    "answered",
  );

  expect(silent).toMatchObject({ scriptedCalls: [], sideCalls: [] });
  expect(answered).toMatchObject({ scriptedCalls: [CALL], sideCalls: [done] });
});

// A suite's own refusal of its placement stops the probe before the harness starts, by the suite's words: a host
// condition the probe's listing would carry into the profile stays out of it. The control is the suite's one turn,
// whose scripted call expects what no tool result holds: reaching it fails the probe by the runner's own words, so
// the suite's words prove no turn ran.
test("a suite that refuses its placement stops the probe by its reason before any turn", async () => {
  const refusing: ProbeSuite = {
    name: "refusing",
    files: () => [],
    refusal: (placement) => `the probe's workspace ${placement.workspace} is refused by the suite`,
    steps: [
      { type: "user", text: "Hi." },
      {
        type: "model",
        text: "",
        tool_calls: [
          {
            name: "read_file",
            arguments: { path: "{workspace}/missing.txt" },
            expect: { result_contains: "never in any result" },
          },
        ],
      },
      { type: "model", text: "Done.", tool_calls: [] },
    ],
  };

  await expect(run(refusing)).rejects.toThrow(/^the probe's workspace .+ is refused by the suite$/);
  await expect(run({ ...refusing, refusal: () => undefined })).rejects.toThrow(
    /never in any result/,
  );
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
  await expect(
    run({
      name: "compact-first",
      files: () => [],
      steps: [
        { type: "compact" },
        { type: "user", text: "Hi." },
        { type: "model", text: "Hi.", tool_calls: [] },
      ],
    }),
  ).rejects.toThrow("opens with a compact turn, which no process has anything to compact at");
});

test("evidence of a turn with no model call keeps the session files and no log; a turn with a log keeps both, under one folder per turn", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-evidence-test-"));
  const home = join(scratch.path, "home");
  mkdirSync(home);
  const store = join(home, "store.db");
  const log = join(scratch.path, "requests.jsonl");
  writeFileSync(store, "rows");
  writeFileSync(log, `${JSON.stringify(CALL)}\n`);
  const evidence = join(scratch.path, "evidence");

  const tree = join(scratch.path, "tree");
  mkdirSync(tree);
  writeFileSync(join(tree, "notes.txt"), "probe notes\n");
  await keepEvidence(
    evidence,
    "suite/2-compact",
    join(scratch.path, "never-written.jsonl"),
    { home, files: [store] },
    tree,
  );
  await keepEvidence(evidence, "suite/1-user", log, { home, files: [store] }, tree);

  expect(readdirSync(join(evidence, "suite", "2-compact")).sort()).toEqual(["session", "tree"]);
  expect(readdirSync(join(evidence, "suite", "2-compact", "tree"))).toEqual(["notes.txt"]);
  expect(readdirSync(join(evidence, "suite", "2-compact", "session"))).toEqual(["store.db"]);
  expect(readdirSync(join(evidence, "suite", "1-user")).sort()).toEqual([
    "requests.jsonl",
    "session",
    "tree",
  ]);
});

// A session that lays files named alike in two of its folders (one output file per row, a subagent's file beside
// its parent's) had one of them in the evidence, the last copied, while the copy went by base name.
test("session files named alike in two folders are both kept, each at its path under the home", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-evidence-test-"));
  const home = join(scratch.path, "home");
  const first = join(home, "rows", "1", "output.txt");
  const second = join(home, "rows", "2", "output.txt");
  mkdirSync(dirname(first), { recursive: true });
  mkdirSync(dirname(second), { recursive: true });
  writeFileSync(first, "first row\n");
  writeFileSync(second, "second row\n");
  const tree = join(scratch.path, "tree");
  mkdirSync(tree);
  const evidence = join(scratch.path, "evidence");

  await keepEvidence(evidence, "suite/1-user", [], { home, files: [first, second] }, tree);

  const session = join(evidence, "suite", "1-user", "session");
  expect(pathsUnder(session, (entry) => entry.isFile())).toEqual([
    "rows/1/output.txt",
    "rows/2/output.txt",
  ]);
  expect(readFileSync(join(session, "rows", "1", "output.txt"), "utf8")).toBe("first row\n");
  expect(readFileSync(join(session, "rows", "2", "output.txt"), "utf8")).toBe("second row\n");
});

// A suite measures the harness's token arithmetic through the counts the recorder reports, so a reply's own counts
// must reach its answer over the base, and the plug-in's number must win on the last reply before a compact step
// whatever the step names; the harness's session is the only place the counts show, so the script is pinned here.
test("a model step's own counts reach the recorder's answer, the base stands where a step names none, and the plug-in's number wins on the last reply before a compact step", () => {
  const own = {
    input_tokens: 1500,
    output_tokens: 40,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
  };
  const compacting = { ...own, input_tokens: 90000 };
  const placement = placedAt("/h", "/w");
  const [segment] = segmentsOf({
    name: "counts",
    files: () => [],
    steps: [
      { type: "user", text: "Go." },
      { type: "model", text: "Own.", tool_calls: [], usage: own },
      { type: "model", text: "Base.", tool_calls: [] },
      { type: "model", text: "Last.", tool_calls: [], usage: own },
      { type: "compact" },
    ],
  });
  if (segment === undefined) throw new Error("the suite has no segment");

  const plain = scriptedTurns(segment, 0, undefined, placement).map((turn) => turn.usage);
  expect(plain).toEqual([own, { ...own, input_tokens: 1200 }, own]);
  const compacted = scriptedTurns(segment, 0, compacting, placement).map((turn) => turn.usage);
  expect(compacted).toEqual([own, { ...own, input_tokens: 1200 }, compacting]);
});

test("a live turn outside a suite gets the generic summary, and the probe's own reply after its compact step second only where the plug-in's compaction asks again", () => {
  const summary = "## Summary\n- The probe's own, which the template accepts.";
  const probe = (): ProbeSuite[] => [
    {
      name: "asks",
      files: () => [],
      steps: [
        { type: "user", text: "Go." },
        { type: "model", text: "Done.", tool_calls: [] },
        { type: "compact" },
        { type: "model", text: summary, tool_calls: [] },
      ],
    },
  ];
  // The example takes the first reply, so a second call of its turn gets the done turn, never the probe's summary.
  const once = { ...example, probe };
  expect(liveTurns(once, "example-model")).toEqual([SUMMARY_TURN]);

  const again = { ...once, launch: { ...example.launch, compactionAsksAgain: true } };
  expect(liveTurns(again, "example-model").map((turn) => turn.text)).toEqual([
    SUMMARY_TURN.text,
    summary,
  ]);
});
