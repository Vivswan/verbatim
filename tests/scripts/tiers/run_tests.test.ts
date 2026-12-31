// What every test gets from the launcher and never sees from inside it: the scratch HOME, the temp directory inside
// it, the tier's PATH, the two marks, bun's default cap under VERBATIM_TEST_CAP_SCALE, and the sweep of homes left
// by killed runs. A drift in any of them goes unnoticed by the tests it launches.
// The unit tier's PATH is pinned by what crosses it: a harness on the caller's PATH stays out, bun and git get in.
// A group is pinned by the files that run under it, and the workflow's matrix by the launcher's groups: a group the
// matrix lacks would run nowhere in CI and stay unnoticed.
// The sweep is pinned on the two ways it crashed a run before any test: a dead home holding a directory without
// its owner's write or execute bit, and two launchers sweeping one dead home at once. And on what it judges a home
// by, the lock beside it as well as the pid in its name: a sweep in another PID namespace reads every pid as gone,
// and one removed a live run's home mid-run.
import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { lockSync } from "proper-lockfile";
import { parse } from "yaml";
import {
  FOLDER_GROUPS,
  GROUPS,
  HARNESS_GROUPS,
  sweepStaleHomes,
} from "../../../scripts/run_tests.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { byteNamesTaken, spelledDirectory } from "../../helpers/host/fs.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const LAUNCHER = join("scripts", "run_tests.ts");
const CAPS = join("tests", "helpers", "host", "constants.ts");
const CHECKS_WORKFLOW = join(".github", "workflows", "checks.yml");
const MARKER = join("bin", "marker");
const UNIT_REPORT = join("tests", "report.test.ts");
const SPEC_REPORT = join("tests", "report.spec.ts");
const E2E_REPORT = join("tests", "e2e", "report.test.ts");
const FAILING_FILE = join("tests", "failing.test.ts");
const SLOW_FILE = join("tests", "slow.test.ts");
const SCALE_FILE = "scale.env";
const FOLDER_GROUP = FOLDER_GROUPS[0] ?? "";
const HARNESS_GROUP = HARNESS_GROUPS[0] ?? "";
const EMPTY_GROUP = HARNESS_GROUPS[1] ?? "";
const FOLDER_REPORT = join("tests", FOLDER_GROUP, "deep", "report.test.ts");
const HARNESS_REPORT = join("tests", "harnesses", HARNESS_GROUP, "report.test.ts");
const EXAMPLE_REPORT = join("tests", "harnesses", "example", "report.test.ts");
const FAKE_HARNESS = "fake-harness";

// The sweep's cases: what a dead home holds, and the modes that directory or the home's parent may carry.

// The locked subdirectory's name under a dead home.
const LOCKED = "locked";

// Enough files that two launchers' removals of one dead home overlap.
const RACE_FILES = 2000;

// The owner permissions a directory under a dead home may lack, one case each; rmSync refuses every one.
const LOCKED_MODES = [
  ["no bits", 0o000],
  ["no write bit", 0o500],
  ["no execute bit", 0o600],
] as const;

// The parent's mode and whether the home stays: no write bit refuses the removal, no search bit the home's lookup.
const PARENT_MODES = [
  ["with every owner bit", 0o700, false],
  ["without the owner's write bit", 0o500, true],
  ["without the owner's search bit", 0o400, true],
] as const;

// What a dead launcher left under the parent: its home, or its lock alone from a kill before the home was made.
const LEFT_BEHIND = ["a home", "a lone lock"] as const;

// Each kind of leaving under each parent mode.
const LEFT_UNDER_PARENT = PARENT_MODES.flatMap(([what, mode, stays]) =>
  LEFT_BEHIND.map((kind) => [kind, what, mode, stays] as const),
);

// Whether the file system takes a name outside UTF-8; the byte-name case is skipped where it does not.
const BYTE_NAMES = byteNamesTaken();

// The sweep's judgment of a home, by the lock beside it and the pid in its name: what is laid, and whether it stays.

// The minute CONTRIBUTING.md names: a lock touched inside it reads as held, one past it as stale.
const LOCK_WINDOW_MS = 60_000;

// The lock laid (the library's hold, planted at an age, or none), whether the home stands, whose pid, whether it stays.
const JUDGED_HOMES = [
  ["a lock the library holds, a dead pid", "held", true, "dead", true],
  ["a lock touched inside the window, a dead pid", LOCK_WINDOW_MS / 2, true, "dead", true],
  ["a lock older than the window, a live pid", LOCK_WINDOW_MS * 2, true, "live", true],
  ["a lock older than the window, a dead pid", LOCK_WINDOW_MS * 2, true, "dead", false],
  ["no lock, a dead pid", undefined, true, "dead", false],
  [
    "a lock touched inside the window and no home yet, a dead pid",
    LOCK_WINDOW_MS / 2,
    false,
    "dead",
    true,
  ],
  [
    "a lock older than the window and no home, a dead pid",
    LOCK_WINDOW_MS * 2,
    false,
    "dead",
    false,
  ],
] as const;

const TIERS = [
  ["unit", [`./${UNIT_REPORT}`], UNIT_REPORT],
  ["release", ["--e2e", "report"], E2E_REPORT],
] as const;
// Each group's files in the scratch checkout, and the run's exit: core holds the failing file, so it exits 1.
const GROUP_RUNS = [
  ["--group core", ["--group", "core"], [EXAMPLE_REPORT, SPEC_REPORT, UNIT_REPORT], 1],
  [`--group ${FOLDER_GROUP}`, ["--group", FOLDER_GROUP], [FOLDER_REPORT], 0],
  [`--group=${HARNESS_GROUP}`, [`--group=${HARNESS_GROUP}`], [HARNESS_REPORT], 0],
] as const;
const REFUSED_GROUPS = [
  ["no name", ["--group"]],
  ["a name no group has", ["--group", "nope"]],
  ["the example, whose tests are core's", ["--group=example"]],
] as const;
// The scale's routes into a run, and what the report (the scale the test process saw, the env file's mark) and the
// slow test see under each: the launcher hands down the scale it resolved, so an env file bun loads for the test
// process alone reaches neither the caps nor the default timeout, and a tiny scale still times out, at 1 ms.
const SCALE_RUNS = [
  ["no variable", [], undefined, 0, ["1", undefined], undefined],
  ["the environment at 0.002", [], "0.002", 1, ["0.002", undefined], "timed out after 10ms"],
  [
    "an env file at 0.002 forwarded with --env-file",
    [`--env-file=${SCALE_FILE}`],
    undefined,
    0,
    ["1", "loaded"],
    undefined,
  ],
  [
    "the environment at a tiny 0.0000001",
    [],
    "0.0000001",
    1,
    ["1e-7", undefined],
    "timed out after 1ms",
  ],
] as const;
// The lanes' routes into the budget: the launcher hands down the host's threads divided by the lanes its own
// environment names, one lane unset, never under 1; an empty count or one that is no whole number of 1 or more is
// refused.
const LANE_RUNS = [
  ["no variable", undefined, String(availableParallelism())],
  ["as many lanes as the host has threads", String(availableParallelism()), "1"],
  ["twice the host's threads in lanes", String(2 * availableParallelism()), "1"],
] as const;
const REFUSED_LANES = ["", "0", "abc", "1.5"];
const FAILING_TEST = `import { test } from "bun:test";

test("fails", () => {
  throw new Error("meant to fail");
});
`;
const SLOW_TEST = `import { test } from "bun:test";

test("sleeps", async () => {
  await Bun.sleep(60);
});
`;

type Report = {
  file: string;
  env: Record<string, string | undefined>;
  tmpdir: string;
  tools: string[];
  lock: string;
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
type LaunchOptions = {
  cwd: string;
  env: Record<string, string | undefined>;
  stdout: "pipe";
  stderr: "pipe";
};
// What layHomes laid under tmp: the name the sweep takes, and the hold on the one it leaves, released on dispose.
type LaidHomes = Disposable & { swept: string };
type LeftBehind = (typeof LEFT_BEHIND)[number];
// One JUDGED_HOMES row laid: the names under the scratch directory, and the library's hold when the row has one.
type PlantedHome = { laid: string[]; hold: Disposable | undefined };

// A test that appends what it sees of the launcher's environment, which file it is, and what taking its HOME's lock
// under the launcher's window gives (the error's code, or "acquired" and released at once), as one line of the file
// LAUNCHER_REPORT names, so a run of several files reports each.
function reportTest(file: string): string {
  return `import { test } from "bun:test";
import { appendFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockSync } from "proper-lockfile";

const KEYS = ["HOME", "TMPDIR", "TMP", "TEMP", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "XDG_STATE_HOME", "VERBATIM_TEST_LAUNCHER", "VERBATIM_TEST_TIER", "VERBATIM_TEST_CAP_SCALE",
  "VERBATIM_THREADS", "LAUNCHER_ENV_FILE_MARK"];

function homeLock() {
  try {
    const release = lockSync(process.env.HOME ?? "", { realpath: false, stale: ${LOCK_WINDOW_MS} });
    release();
    return "acquired";
  } catch (error) {
    return error.code;
  }
}

test("report", () => {
  const bin = join(process.env.HOME ?? "", "bin");
  const env = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const tools = statSync(bin, { throwIfNoEntry: false }) === undefined ? [] : readdirSync(bin).sort();
  const report = { file: ${JSON.stringify(file)}, env, tmpdir: tmpdir(), tools, lock: homeLock() };
  appendFileSync(process.env.LAUNCHER_REPORT ?? "", JSON.stringify(report) + "\\n");
});
`;
}

// A checkout holding what the launcher loads (the cap module it reads the scale from included) and the tests it
// will run, so the repository's own tests never run under a test: reporting files in core under two of bun's test
// names, in the example's folder, in a harness's folder, deep in a folder FOLDER_GROUPS names, and in the release
// tier, and in core a failing file and a slow one, and an env file naming a scale. Returns the PATH to give the
// launcher: hostbin/, holding a harness, ahead of the caller's own.
function scratchCheckout(root: string): string {
  for (const [file, content] of [
    ["bunfig.toml", '[test]\nroot = "tests"\npathIgnorePatterns = ["tests/e2e/**"]\n'],
    ["bunfig.e2e.toml", '[test]\nroot = "tests/e2e"\n'],
    [SCALE_FILE, "VERBATIM_TEST_CAP_SCALE=0.002\nLAUNCHER_ENV_FILE_MARK=loaded\n"],
    [UNIT_REPORT, reportTest(UNIT_REPORT)],
    [SPEC_REPORT, reportTest(SPEC_REPORT)],
    [E2E_REPORT, reportTest(E2E_REPORT)],
    [FOLDER_REPORT, reportTest(FOLDER_REPORT)],
    [HARNESS_REPORT, reportTest(HARNESS_REPORT)],
    [EXAMPLE_REPORT, reportTest(EXAMPLE_REPORT)],
    [FAILING_FILE, FAILING_TEST],
    [SLOW_FILE, SLOW_TEST],
  ] as const) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(REPO_ROOT, LAUNCHER), join(root, LAUNCHER));
  mkdirSync(dirname(join(root, CAPS)), { recursive: true });
  copyFileSync(join(REPO_ROOT, CAPS), join(root, CAPS));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
  symlinkSync(join(REPO_ROOT, "src"), join(root, "src"));

  const hostbin = join(root, "hostbin");
  mkdirSync(hostbin);
  writeFileSync(join(hostbin, FAKE_HARNESS), "#!/bin/sh\n", { mode: 0o755 });

  return `${hostbin}${delimiter}${process.env.PATH}`;
}

// The pid of a process that has ended, so a home named by it is a dead launcher's.
function deadPid(): number {
  return Bun.spawnSync([process.execPath, "--version"]).pid;
}

// A dead launcher's home under root, with `files` files in its LOCKED subdirectory; returns the home.
function staleHome(root: string, files: number): string {
  const home = join(root, `verbatim-test-home-${deadPid()}-abcdef`);
  mkdirSync(join(home, LOCKED), { recursive: true });
  for (let n = 0; n < files; n += 1) writeFileSync(join(home, LOCKED, `file-${n}`), "");

  return home;
}

// The lock a live launcher holds on `home`, taken by the library at its default path beside the home; released on
// dispose.
function heldLock(home: string): Disposable {
  const release = lockSync(home, { realpath: false });

  return { [Symbol.dispose]: release };
}

// The lock a launcher held on `home` and last touched `age` milliseconds ago.
function plantedLock(home: string, age: number): void {
  const lock = `${home}.lock`;
  const touched = new Date(Date.now() - age);
  mkdirSync(lock);
  utimesSync(lock, touched, touched);
}

// What a dead launcher left under root, by kind: its home, or its lock alone past the window; returns the entry's name.
function leftBehind(root: string, kind: LeftBehind): string {
  if (kind === "a home") return basename(staleHome(root, 1));

  const home = join(root, `verbatim-test-home-${deadPid()}-abcdef`);
  plantedLock(home, LOCK_WINDOW_MS * 2);

  return `${basename(home)}.lock`;
}

// One JUDGED_HOMES row laid under root: the home when it stands, and beside it the lock the library holds, one
// touched `lock` milliseconds ago, or none.
function plantHome(
  root: string,
  lock: "held" | number | undefined,
  stands: boolean,
  pid: "dead" | "live",
): PlantedHome {
  const owner = pid === "live" ? process.pid : deadPid();
  const name = `verbatim-test-home-${owner}-abcdef`;
  const home = join(root, name);
  const laid: string[] = [];
  if (stands) {
    mkdirSync(home);
    laid.push(name);
  }
  if (lock !== undefined) laid.push(`${name}.lock`);
  if (typeof lock === "number") plantedLock(home, lock);

  return { laid, hold: lock === "held" ? heldLock(home) : undefined };
}

// Sets `mode` on path, and gives u+rwx back when the test ends, however it ends, so the scratch directory can go:
// its disposal refuses a directory without the owner's write or execute bit and leaves the whole scratch behind.
function modeSet(path: string | Buffer, mode: number): Disposable {
  chmodSync(path, mode);

  return {
    [Symbol.dispose]() {
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) chmodSync(path, 0o700);
    },
  };
}

// What a launcher runs under: the scratch checkout as its cwd, the PATH scratchCheckout gave, the checkout's tmp
// as the OS temp directory, and the marks cleared on the way in, so the report proves the launcher supplied them,
// not this run's own; the scale and the lane count are the test's own too, never the suite's.
function launcherOptions(
  root: string,
  path: string,
  report: string,
  scale?: string,
  lanes?: string,
): LaunchOptions {
  return {
    cwd: root,
    env: {
      ...process.env,
      PATH: path,
      TMPDIR: join(root, "tmp"),
      LAUNCHER_REPORT: report,
      VERBATIM_TEST_LAUNCHER: undefined,
      VERBATIM_TEST_TIER: undefined,
      VERBATIM_TEST_CAP_SCALE: scale,
      VERBATIM_TEST_LANES: lanes,
      VERBATIM_THREADS: undefined,
    },
    stdout: "pipe",
    stderr: "pipe",
  };
}

// What the sweep must judge: the home of a run that is gone, which goes, and beside it what stays: a live run's
// home by its pid (this process), a live run's home by the lock this process holds under a dead pid, the shape with
// no pid, another prefix with a dead pid, a name running past the shape, and a file of the exact name.
function layHomes(tmp: string): LaidHomes {
  const dead = deadPid();
  const swept = `verbatim-test-home-${dead}-abcdef`;
  const held = `verbatim-test-home-${dead}-bcdefa`;
  for (const name of [
    swept,
    held,
    `verbatim-test-home-${process.pid}-abcdef`,
    "verbatim-test-home-abcdef",
    `verbatim-build-test-${dead}-abcdef`,
    `verbatim-test-home-${dead}-abcdef-copy`,
  ]) {
    mkdirSync(dirname(join(tmp, name, MARKER)), { recursive: true });
    writeFileSync(join(tmp, name, MARKER), "");
  }
  writeFileSync(join(tmp, `verbatim-test-home-${dead}-fedcba`), "");

  return { swept, ...heldLock(join(tmp, held)) };
}

function reportsIn(file: string): Report[] {
  if (!existsSync(file)) return [];

  return readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Report);
}

function launch(root: string, args: readonly string[], scale?: string, lanes?: string): Launch {
  const path = scratchCheckout(root);
  const tmp = join(root, "tmp");
  using laid = layHomes(tmp);
  const before = pathsUnder(tmp, () => true);
  const kept = before.filter((entry) => entry.split("/")[0] !== laid.swept);
  const report = join(root, "report.json");
  const run = Bun.spawnSync(
    [process.execPath, join(root, LAUNCHER), ...args],
    launcherOptions(root, path, report, scale, lanes),
  );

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
    // The sweep keys on this whole shape, and on the lock's name beside it, so the name is pinned whole.
    expect(basename(home)).toMatch(new RegExp(`^verbatim-test-home-${run.pid}-[0-9a-f]{6}$`));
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
          VERBATIM_TEST_CAP_SCALE: "1",
          VERBATIM_THREADS: String(availableParallelism()),
        },
        tmpdir: join(home, "tmp"),
        tools: unit ? expect.arrayContaining(["bun", "git"]) : [],
        // The launcher holds the lock while the test runs, under the window a sweep reads it by.
        lock: "ELOCKED",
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
  "%s runs exactly its files under the unit tier's marks: a folder FOLDER_GROUPS names, a harness's folder, or for core every other file bun would discover, the example's included, and never the release tier's",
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

// Root removes what no mode refuses, so it cannot see either sweep case.
test.skipIf(process.getuid?.() === 0).each(LOCKED_MODES)(
  "the sweep removes a dead launcher's home whose subdirectory has %s, which rmSync alone refuses, and says nothing",
  (_what, mode) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const home = staleHome(scratch.path, 1);
    using _locked = modeSet(join(home, LOCKED), mode);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path);

    expect(existsSync(home)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  },
);

// Read as text, a name outside UTF-8 is another name, so a walk in text names a path that is not there.
test.skipIf(process.getuid?.() === 0 || !BYTE_NAMES)(
  "the sweep removes a dead launcher's home whose locked directory is named outside UTF-8, which read as text is a path that is not there",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const home = staleHome(scratch.path, 1);
    const bytes = Buffer.from(spelledDirectory(home, "bytes through a link").physical);
    writeFileSync(Buffer.concat([bytes, Buffer.from("/file")]), "");
    using _locked = modeSet(bytes, 0o000);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path);

    expect(existsSync(home)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  },
);

test.skipIf(process.getuid?.() === 0).each(LEFT_UNDER_PARENT)(
  "%s of a dead launcher under a parent %s goes, or stays named on stderr with the error, and the sweep returns for the run to go on",
  (kind, _what, mode, stays) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const entry = leftBehind(scratch.path, kind);
    const home = join(scratch.path, entry.replace(/\.lock$/, ""));
    using _parent = modeSet(scratch.path, mode);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path);

    expect(readdirSync(scratch.path)).toEqual(stays ? [entry] : []);
    expect(write.mock.calls.map(([line]) => String(line))).toEqual(
      stays
        ? [
            expect.stringMatching(
              new RegExp(`^stale home ${RegExp.escape(home)} left behind: .*EACCES.*\\n$`),
            ),
          ]
        : [],
    );
  },
);

// Two launchers started together sweep the same dead home: the lock one takes keeps the other off it, and neither
// names the home, which went.
test.skipIf(process.getuid?.() === 0)(
  "two launchers sweeping one dead home at once both run their tests and leave tmp empty",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const path = scratchCheckout(scratch.path);
    const tmp = join(scratch.path, "tmp");
    const home = staleHome(tmp, RACE_FILES);
    using _locked = modeSet(join(home, LOCKED), 0o000);
    const reports = ["first", "second"].map((name) => join(scratch.path, `${name}.json`));
    const runs = reports.map((report) =>
      Bun.spawn(
        [process.execPath, join(scratch.path, LAUNCHER), `./${UNIT_REPORT}`],
        launcherOptions(scratch.path, path, report),
      ),
    );
    const outputs = await Promise.all(
      runs.map(async (run) => ({
        code: await run.exited,
        stderr: await new Response(run.stderr).text(),
        stdout: await new Response(run.stdout).text(),
      })),
    );

    expect(outputs.map((output) => output.code)).toEqual([0, 0]);
    expect(outputs.map((output) => output.stderr + output.stdout)).not.toContainEqual(
      expect.stringContaining("stale home"),
    );
    expect(reports.map((report) => reportsIn(report).map((entry) => entry.file))).toEqual([
      [UNIT_REPORT],
      [UNIT_REPORT],
    ]);
    expect(pathsUnder(tmp, () => true)).toEqual([]);
  },
);

// A sweep in another PID namespace reads every pid as gone, so the lock decides there: the one a launcher holds, by
// the library, or one touched inside the window. A launcher stopped from its terminal is alive by pid while its lock
// ages past the window, so the pid decides there. Only both gone remove a home. A fresh lock with no home beside it
// is a launcher between its lock and its mkdir, left alone; an old one is a kill between the two, swept like a home.
test.each(JUDGED_HOMES)(
  "%s: the sweep leaves a home whose lock is held or fresh, or whose pid is live, and removes one whose pid is gone and whose lock is old or absent, a lock with no home included",
  (_what, lock, stands, pid, stays) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const planted = plantHome(scratch.path, lock, stands, pid);
    using _hold = planted.hold;
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path);

    expect(readdirSync(scratch.path).sort()).toEqual(stays ? planted.laid.sort() : []);
    expect(write).not.toHaveBeenCalled();
  },
);

test("checks.yml runs the unit tier as one job per group the launcher defines, so a harness added to the registry or a folder made a group gets its tests run in CI", () => {
  const workflow = parse(readFileSync(join(REPO_ROOT, CHECKS_WORKFLOW), "utf8")) as Workflow;

  expect(workflow.jobs.unit.strategy.matrix.group).toEqual([...GROUPS]);
});

test.each(SCALE_RUNS)(
  "%s: the report sees the scale the launcher resolved and whether the env file loaded, and the slow test runs under bun's default scaled by it",
  (_route, flags, scale, code, report, timeout) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [...flags, `./${UNIT_REPORT}`, `./${SLOW_FILE}`], scale);

    expect(run.code).toBe(code);
    expect(
      run.reports.map((entry) => [
        entry.env.VERBATIM_TEST_CAP_SCALE,
        entry.env.LAUNCHER_ENV_FILE_MARK,
      ]),
    ).toEqual([[...report]]);
    if (timeout === undefined) expect(run.stderr).not.toContain("timed out");
    else expect(run.stderr).toContain(timeout);
    expect(run.left).toEqual(run.kept);
  },
);

test.each(LANE_RUNS)(
  "%s: the report sees the host threads the run may use, the host's own divided by the lanes",
  (_route, lanes, threads) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [`./${UNIT_REPORT}`], undefined, lanes);

    expect(run.code).toBe(0);
    expect(run.reports.map((entry) => entry.env.VERBATIM_THREADS)).toEqual([threads]);
    expect(run.left).toEqual(run.kept);
  },
);

test.each(REFUSED_LANES)(
  "a lane count of %j is refused naming the variable and the value before the sweep, a home, or a test: tmp is as it was",
  (lanes) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [`./${UNIT_REPORT}`], undefined, lanes);

    expect(run.code).toBe(2);
    expect(run.stderr).toContain("VERBATIM_TEST_LANES");
    expect(run.stderr).toContain(JSON.stringify(lanes));
    expect(run.reports).toEqual([]);
    expect(run.left).toEqual(run.before);
  },
);
