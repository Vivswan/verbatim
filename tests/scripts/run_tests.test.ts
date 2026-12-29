// What every test gets from the launcher and never sees from inside it: the scratch HOME, the temp directory inside
// it, the tier's PATH, the two marks, and the sweep of homes left by killed runs. A drift in any of them goes
// unnoticed by the tests it launches.
// The unit tier's PATH is pinned by what crosses it: a harness on the caller's PATH stays out, bun and git get in.
// A group is pinned by the files that run under it, and the partition by the whole tree: a file in no group would
// run nowhere in CI and stay unnoticed, and so would a group the workflow's matrix lacks.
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
import { parse } from "yaml";
import { GROUPS, groupOf, unitTestFiles } from "../../scripts/run_tests.ts";
import { pathsUnder } from "../helpers/paths_under.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const LAUNCHER = join("scripts", "run_tests.ts");
const CHECKS_WORKFLOW = join(".github", "workflows", "checks.yml");
const MARKER = join("bin", "marker");
const UNIT_REPORT = join("tests", "report.test.ts");
const SPEC_REPORT = join("tests", "report.spec.ts");
const E2E_REPORT = join("tests", "e2e", "report.test.ts");
const FAILING_FILE = join("tests", "failing.test.ts");
const HARNESS_GROUP = GROUPS[1] ?? "";
const EMPTY_GROUP = GROUPS[2] ?? "";
const HARNESS_REPORT = join("tests", "harnesses", HARNESS_GROUP, "report.test.ts");
const EXAMPLE_REPORT = join("tests", "harnesses", "example", "report.test.ts");
const FAKE_HARNESS = "fake-harness";
const TIERS = [
  ["unit", [`./${UNIT_REPORT}`], UNIT_REPORT],
  ["e2e", ["--e2e", "report"], E2E_REPORT],
] as const;
// Each group's files in the scratch checkout, and the run's exit: core holds the failing file, so it exits 1.
const GROUP_RUNS = [
  ["--group core", ["--group", "core"], [EXAMPLE_REPORT, SPEC_REPORT, UNIT_REPORT], 1],
  [`--group=${HARNESS_GROUP}`, [`--group=${HARNESS_GROUP}`], [HARNESS_REPORT], 0],
] as const;
const REFUSED_GROUPS = [
  ["no name", ["--group"]],
  ["a name no group has", ["--group", "nope"]],
  ["the example, whose tests are core's", ["--group=example"]],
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
  stderr: string;
  before: string[];
  kept: string[];
  left: string[];
  reports: Report[];
};
type Workflow = {
  jobs: { unit: { strategy: { matrix: { group: string[] } } } };
};

// A test that appends what it sees of the launcher's environment, and which file it is, as one line of the file
// LAUNCHER_REPORT names, so a run of several files reports each.
function reportTest(file: string): string {
  return `import { test } from "bun:test";
import { appendFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "TMPDIR", "TMP", "TEMP", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "XDG_STATE_HOME", "VERBATIM_TEST_LAUNCHER", "VERBATIM_TEST_TIER"];

test("report", () => {
  const bin = join(process.env.HOME ?? "", "bin");
  const env = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const tools = statSync(bin, { throwIfNoEntry: false }) === undefined ? [] : readdirSync(bin).sort();
  const report = { file: ${JSON.stringify(file)}, env, tmpdir: tmpdir(), tools };
  appendFileSync(process.env.LAUNCHER_REPORT ?? "", JSON.stringify(report) + "\\n");
});
`;
}

// A checkout holding what the launcher loads and the tests it will run, so the repository's own tests never run
// under a test: reporting files in core under two of bun's test names, in the example's folder, in a harness's
// folder, and in the end-to-end tier, and a failing file in core. Returns the PATH to give the launcher: hostbin/,
// holding a harness, ahead of the caller's own.
function scratchCheckout(root: string): string {
  for (const [file, content] of [
    ["bunfig.toml", '[test]\nroot = "tests"\npathIgnorePatterns = ["tests/e2e/**"]\n'],
    ["bunfig.e2e.toml", '[test]\nroot = "tests/e2e"\n'],
    [UNIT_REPORT, reportTest(UNIT_REPORT)],
    [SPEC_REPORT, reportTest(SPEC_REPORT)],
    [E2E_REPORT, reportTest(E2E_REPORT)],
    [HARNESS_REPORT, reportTest(HARNESS_REPORT)],
    [EXAMPLE_REPORT, reportTest(EXAMPLE_REPORT)],
    [FAILING_FILE, FAILING_TEST],
  ] as const) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(REPO_ROOT, LAUNCHER), join(root, LAUNCHER));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
  symlinkSync(join(REPO_ROOT, "src"), join(root, "src"));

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

function reportsIn(file: string): Report[] {
  if (!existsSync(file)) return [];

  return readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Report);
}

function launch(root: string, args: readonly string[]): Launch {
  const path = scratchCheckout(root);
  const tmp = join(root, "tmp");
  const swept = layHomes(tmp);
  const before = pathsUnder(tmp, () => true);
  const kept = before.filter((entry) => entry.split("/")[0] !== swept);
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
    stderr: run.stderr.toString(),
    before,
    kept,
    left: pathsUnder(tmp, () => true),
    reports: reportsIn(report),
  };
}

test.each(TIERS)(
  "the %s run gets a HOME named after the launcher, its tier's PATH and marks, and leaves every other entry of tmp",
  (tier, args, file) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, args);
    const home = run.reports[0]?.env.HOME ?? "";
    const unit = tier === "unit";

    expect(run.code).toBe(0);
    expect(run.left).toEqual(run.kept);
    expect(dirname(home)).toBe(join(scratch.path, "tmp"));
    // The sweep keys on this whole shape, the pid and mkdtemp's six characters, so the name is pinned whole.
    expect(basename(home)).toMatch(new RegExp(`^verbatim-test-home-${run.pid}-[A-Za-z0-9]{6}$`));
    expect(run.reports).toEqual([
      {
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
      },
    ]);
    expect(run.reports[0]?.tools).not.toContain(FAKE_HARNESS);
  },
);

test("a failing test command fails the run, and the launcher's home still goes with it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const run = launch(scratch.path, [`./${FAILING_FILE}`]);

  expect(run.code).toBe(1);
  expect(run.reports).toEqual([]);
  expect(run.left).toEqual(run.kept);
});

test.each(GROUP_RUNS)(
  "%s runs exactly its files under the unit tier's marks: a harness's folder, or for core every other file bun would discover, the example's included, and never the end-to-end tier's",
  (_form, args, files, code) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, args);

    expect(run.code).toBe(code);
    expect(run.reports.map((entry) => entry.file).sort()).toEqual([...files]);
    expect(run.reports.map((entry) => entry.env.VERBATIM_TEST_TIER)).toEqual(
      files.map(() => "unit"),
    );
    expect(run.left).toEqual(run.kept);
  },
);

test("a group with no file in the tree fails on bun's own refusal of an empty list, never as a run of the whole tier", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const run = launch(scratch.path, ["--group", EMPTY_GROUP]);

  expect(run.code).toBe(1);
  expect(run.stderr).toMatch(/lists no test files/);
  expect(run.reports).toEqual([]);
  expect(run.left).toEqual(run.kept);
});

test.each(REFUSED_GROUPS)(
  "--group with %s is refused with the list before the sweep, a home, or a test: tmp is as it was",
  (_what, args) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, args);

    expect(run.code).toBe(2);
    expect(run.stderr).toContain(`--group takes one of ${GROUPS.join(", ")}`);
    expect(run.reports).toEqual([]);
    expect(run.left).toEqual(run.before);
  },
);

test("every file the launcher lists is in exactly one group, so none runs nowhere or twice across the CI matrix", () => {
  const files = unitTestFiles();
  const grouped = GROUPS.flatMap((group) => files.filter((file) => groupOf(file) === group));

  expect(files).toContain("tests/scripts/run_tests.test.ts");
  expect(new Set(files).size).toBe(files.length);
  expect(grouped.sort()).toEqual(files);
});

test("checks.yml runs the unit tier as one job per group the launcher defines, so a harness added to the registry gets its tests run in CI", () => {
  const workflow = parse(readFileSync(join(REPO_ROOT, CHECKS_WORKFLOW), "utf8")) as Workflow;

  expect(workflow.jobs.unit.strategy.matrix.group).toEqual([...GROUPS]);
});
