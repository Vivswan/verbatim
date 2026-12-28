// What every test gets from the launcher and never sees from inside it: the scratch HOME, the temp directory inside
// it, the tier's PATH, the two marks, and the sweep of homes left by killed runs. A drift in any of them goes
// unnoticed by the tests it launches.
// The unit tier's PATH is pinned by what crosses it: a harness on the caller's PATH stays out, bun and git get in.
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { pathsUnder } from "./shared/paths_under.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const LAUNCHER = join("scripts", "run_tests.ts");
const MARKER = join("bin", "marker");
const UNIT_REPORT = join("tests", "report.test.ts");
const E2E_REPORT = join("tests", "e2e", "report.test.ts");
const FAKE_HARNESS = "fake-harness";
const TIERS = [
  ["unit", [UNIT_REPORT], UNIT_REPORT],
  ["e2e", ["--e2e", "report"], E2E_REPORT],
] as const;
const FAILING_TEST = `import { test } from "bun:test";

test("fails", () => {
  throw new Error("meant to fail");
});
`;

type Report = {
  file: string;
  env: Record<string, string | undefined>;
  tmpdir: string;
  tools: string[];
};
type Launch = {
  code: number;
  pid: number;
  path: string;
  kept: string[];
  left: string[];
  report: Report | undefined;
};

// A test that writes what it sees of the launcher's environment, and which file it is, where LAUNCHER_REPORT points.
function reportTest(file: string): string {
  return `import { test } from "bun:test";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "TMPDIR", "TMP", "TEMP", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "XDG_STATE_HOME", "VERBATIM_TEST_LAUNCHER", "VERBATIM_TEST_TIER"];

test("report", () => {
  const bin = join(process.env.HOME ?? "", "bin");
  const env = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const tools = statSync(bin, { throwIfNoEntry: false }) === undefined ? [] : readdirSync(bin).sort();
  const report = { file: ${JSON.stringify(file)}, env, tmpdir: tmpdir(), tools };
  writeFileSync(process.env.LAUNCHER_REPORT ?? "", JSON.stringify(report));
});
`;
}

// A checkout holding what the launcher loads and the tests it will run, so the repository's own tests never run
// under a test. Returns the PATH to give the launcher: hostbin/, holding a harness, ahead of the caller's own.
function scratchCheckout(root: string): string {
  for (const [file, content] of [
    ["bunfig.toml", '[test]\nroot = "tests"\npathIgnorePatterns = ["tests/e2e/**"]\n'],
    ["bunfig.e2e.toml", '[test]\nroot = "tests/e2e"\n'],
    [UNIT_REPORT, reportTest(UNIT_REPORT)],
    [E2E_REPORT, reportTest(E2E_REPORT)],
    [join("tests", "failing.test.ts"), FAILING_TEST],
  ] as const) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(REPO_ROOT, LAUNCHER), join(root, LAUNCHER));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));

  const hostbin = join(root, "hostbin");
  mkdirSync(hostbin);
  writeFileSync(join(hostbin, FAKE_HARNESS), "#!/bin/sh\n", { mode: 0o755 });

  return `${hostbin}${delimiter}${process.env.PATH}`;
}

// What the sweep must judge: the home of a run that is gone, which goes, and beside it what stays: a live run's
// home (this process), the shape with no pid, another prefix with a dead pid, a name running past the shape, and
// a file of the exact name. Returns the name that goes.
function layHomes(tmp: string): string {
  const dead = Bun.spawnSync([process.execPath, "--version"]).pid;
  const swept = `verbatim-test-home-${dead}-abcdef`;
  for (const name of [
    swept,
    `verbatim-test-home-${process.pid}-abcdef`,
    "verbatim-test-home-abcdef",
    `verbatim-build-test-${dead}-abcdef`,
    `verbatim-test-home-${dead}-abcdef-copy`,
  ]) {
    mkdirSync(dirname(join(tmp, name, MARKER)), { recursive: true });
    writeFileSync(join(tmp, name, MARKER), "");
  }
  writeFileSync(join(tmp, `verbatim-test-home-${dead}-fedcba`), "");

  return swept;
}

function launch(root: string, args: readonly string[]): Launch {
  const path = scratchCheckout(root);
  const tmp = join(root, "tmp");
  const swept = layHomes(tmp);
  const kept = pathsUnder(tmp, () => true).filter((entry) => entry.split("/")[0] !== swept);
  const report = join(root, "report.json");

  // The marks are cleared on the way in, so the report proves the launcher supplied them, not this run's own.
  const run = Bun.spawnSync([process.execPath, join(root, LAUNCHER), ...args], {
    cwd: root,
    env: {
      ...process.env,
      PATH: path,
      TMPDIR: tmp,
      LAUNCHER_REPORT: report,
      VERBATIM_TEST_LAUNCHER: undefined,
      VERBATIM_TEST_TIER: undefined,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: run.exitCode ?? -1,
    pid: run.pid,
    path,
    kept,
    left: pathsUnder(tmp, () => true),
    report: existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")) as Report) : undefined,
  };
}

test.each(TIERS)(
  "the %s run gets a HOME named after the launcher, its tier's PATH and marks, and leaves every other entry of tmp",
  (tier, args, file) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, args);
    const home = run.report?.env.HOME ?? "";
    const unit = tier === "unit";

    expect(run.code).toBe(0);
    expect(run.left).toEqual(run.kept);
    expect(dirname(home)).toBe(join(scratch.path, "tmp"));
    // The sweep keys on this whole shape, the pid and mkdtemp's six characters, so the name is pinned whole.
    expect(basename(home)).toMatch(new RegExp(`^verbatim-test-home-${run.pid}-[A-Za-z0-9]{6}$`));
    expect(run.report).toEqual({
      file,
      env: {
        HOME: home,
        TMPDIR: join(home, "tmp"),
        TMP: join(home, "tmp"),
        TEMP: join(home, "tmp"),
        PATH: unit ? join(home, "bin") : run.path,
        XDG_CACHE_HOME: join(home, ".cache"),
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_DATA_HOME: join(home, ".local", "share"),
        XDG_STATE_HOME: join(home, ".local", "state"),
        VERBATIM_TEST_LAUNCHER: "1",
        VERBATIM_TEST_TIER: tier,
      },
      tmpdir: join(home, "tmp"),
      tools: unit ? expect.arrayContaining(["bun", "git"]) : [],
    });
    expect(run.report?.tools).not.toContain(FAKE_HARNESS);
  },
);

test("a failing test command fails the run, and the launcher's home still goes with it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const run = launch(scratch.path, [join("tests", "failing.test.ts")]);

  expect(run.code).toBe(1);
  expect(run.report).toBeUndefined();
  expect(run.left).toEqual(run.kept);
});
