// The inner program is what the outer process reads a result file from: a failure that escaped as a throw instead
// of a result would leave the outer with "no result" and no reason, which is the fence's own failure mode.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USER_VARIABLE } from "../../../src/harnesses/contract/harness/launch.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { runInside } from "../../../src/sandbox/process/inside.ts";
import { type InsideInput, insideInputFile } from "../../../src/sandbox/process/records.ts";
import { MODEL, textTurn } from "../../harnesses/example/harness/fixtures.ts";
import { SANDBOX_CAP } from "../../helpers/host/constants.ts";

// The environment test runs the example harness as a process, so the file runs under the sandbox cap.
setDefaultTimeout(SANDBOX_CAP);

// A zone no machine of the tests sits in, so the harness's TZ is seen to come from the input, never the machine.
const ZONE = "Pacific/Kiritimati";

// One user turn of a harness no plug-in declares, laid out under `root`.
function unknownHarnessAt(root: string): InsideInput {
  const home = join(root, "home");

  return {
    harness: "no-such-harness",
    binary: { path: "/nowhere", version: "0" },
    model: MODEL,
    fence: "none",
    callsBefore: 0,
    zone: ZONE,
    user: "example-user",
    paths: {
      root,
      userHome: home,
      home,
      configDir: join(home, ".config"),
      tempDir: join(root, "tmp"),
      runtimeDir: join(root, "run"),
      workspace: join(root, "workspace"),
      tree: join(root, "workspace"),
    },
    logDirectory: join(root, "recorder"),
    run: { turn: { type: "user", text: "hi" }, sessionId: "s", turns: [] },
  };
}

test("an unknown harness comes back as a failure result with its reason, never a throw", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-inside-test-"));

  const result = await runInside(unknownHarnessAt(scratch.path));

  expect(result).toEqual({
    outcome: "refused",
    os: result.os,
    failure: 'unknown harness "no-such-harness"; `verbatim harnesses` lists them',
  });
  expect(result.os).not.toBe("");
});

// The settings stage's report drive crosses the process boundary inside the input file: a codec that dropped it had
// the inner program drive the plain turn, and every value the binary refuses read as quiet.
test("the input file carries a run's report drive through its codec, and a run without one reads back without", () => {
  const input = unknownHarnessAt("/scratch");
  const driven = { ...input, run: { ...input.run, drive: "report" as const } };

  expect(insideInputFile.read(insideInputFile.write(driven))?.run).toEqual(driven.run);
  expect(insideInputFile.read(insideInputFile.write(input))?.run).toEqual(input.run);
});

// The launchers spawn the harness with process.env, so after an in-process run that object is the environment the
// harness saw. A variable of the caller's that survived once reached a request's billing header, and the caller's
// temp directory, kept, had the harness's own scratch directories outlive the sandbox on the host.
test("the harness starts from the sandbox's environment alone: a caller's variable is gone, the sandbox's paths and its temp directory under all three spellings, the zone handed it, and the plug-in's own stand", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-inside-test-"));
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  const temp = join(scratch.path, "tmp");
  mkdirSync(example.launch.homeUnder(home), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(temp);
  const binary = await example.launch.binary();
  if (binary === undefined) throw new Error("the example binary is not where the package ships it");

  const before = { ...process.env };
  process.env.VERBATIM_CALLER_MARKER = "leaked";
  process.env.SHELL = "/bin/example-shell";
  try {
    const result = await runInside({
      harness: example.name,
      binary,
      model: MODEL,
      fence: "none",
      callsBefore: 0,
      zone: ZONE,
      user: "example-user",
      paths: {
        root: scratch.path,
        userHome: home,
        home: example.launch.homeUnder(home),
        configDir: join(home, ".config"),
        tempDir: temp,
        runtimeDir: join(scratch.path, "run"),
        workspace,
        tree: workspace,
      },
      logDirectory: join(scratch.path, "recorder"),
      run: {
        turn: { type: "user", text: "Say hello." },
        sessionId: example.session.mint(),
        turns: [textTurn("Hello.")],
      },
    });

    // The reading is taken inside, from the environment the harness got: the shell slot names the SHELL laid there.
    expect(result).toMatchObject({
      outcome: "ran",
      slots: {
        values: expect.objectContaining({ cwd: workspace, model: MODEL, shell: "example-shell" }),
      },
    });
    expect(process.env.VERBATIM_CALLER_MARKER).toBeUndefined();
    expect(process.env).toMatchObject({
      PATH: before.PATH,
      SHELL: "/bin/example-shell",
      [USER_VARIABLE]: "example-user",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      BUN_TMPDIR: temp,
      LANG: "C.UTF-8",
      TERM: "dumb",
      TZ: ZONE,
    });
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, before);
  }
});
