// The inner program is what the outer process reads a result file from: a failure that escaped as a throw instead
// of a result would leave the outer with "no result" and no reason, which is the fence's own failure mode.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { runInside } from "../../../src/sandbox/process/inside.ts";
import { MODEL, textTurn } from "../../harnesses/example/harness/fixtures.ts";

// A zone no machine of the tests sits in, so the harness's TZ is seen to come from the input, never the machine.
const ZONE = "Pacific/Kiritimati";

test("an unknown harness comes back as a failure result with its reason, never a throw", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-inside-test-"));
  const home = join(scratch.path, "home");

  const result = await runInside({
    harness: "no-such-harness",
    binary: { path: "/nowhere", version: "0" },
    model: MODEL,
    fence: "none",
    callsBefore: 0,
    zone: ZONE,
    paths: {
      root: scratch.path,
      osHome: home,
      home,
      configDir: join(home, ".config"),
      workspace: join(scratch.path, "workspace"),
      tree: join(scratch.path, "workspace"),
    },
    logDirectory: join(scratch.path, "recorder"),
    run: { turn: { type: "user", text: "hi" }, sessionId: "s", turns: [] },
  });

  expect(result).toEqual({
    outcome: "refused",
    os: result.os,
    failure: 'unknown harness "no-such-harness"; `verbatim harnesses` lists them',
  });
  expect(result.os).not.toBe("");
});

// The launchers spawn the harness with process.env, so after an in-process run that object is the environment the
// harness saw. A variable of the caller's that survived once reached a request's billing header.
test("the harness starts from the sandbox's environment alone: a caller's variable is gone, the sandbox's paths, the zone handed it, and the plug-in's own stand", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-inside-test-"));
  const home = join(scratch.path, "home");
  const workspace = join(scratch.path, "workspace");
  mkdirSync(example.launch.homeUnder(home), { recursive: true });
  mkdirSync(workspace, { recursive: true });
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
      paths: {
        root: scratch.path,
        osHome: home,
        home: example.launch.homeUnder(home),
        configDir: join(home, ".config"),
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
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      TMPDIR: before.TMPDIR,
      LANG: "C.UTF-8",
      TERM: "dumb",
      TZ: ZONE,
    });
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, before);
  }
});
