// What every test gets from the launcher and never sees from inside it: the scratch HOME, the temp directory inside
// it, the tier's PATH, the two marks, the resolved VERBATIM_TEST_CAP_SCALE its declared cap goes through, and the
// sweep of homes left by killed runs. A drift in any of them goes unnoticed by the tests it launches.
//
// The unit tier's PATH is pinned by what crosses it: a harness on the caller's PATH stays out, bun and git get in.
// A group is pinned by the files that run under it, and the workflow's matrix by the launcher's groups: a group the
// matrix lacks would run nowhere in CI and stay unnoticed.
//
// The sweep is pinned on the two ways it crashed a run before any test: a dead home holding a directory without
// its owner's write or execute bit, and two launchers sweeping one dead home at once.
//
// A sweeper that meets another's lock on a dead home reads nothing of it: one that read the record first, gone with
// the other's removal, locked beside a runtime directory under its own parent that never stood.
//
// What the sweep judges a home by is pinned too, the lock beside it as well as the pid in its name: a sweep in
// another PID namespace reads every pid as gone, and one removed a live run's home mid-run.
//
// Rootless podman keys a pause process to XDG_RUNTIME_DIR, its pid under libpod/tmp there and _PODMAN_PAUSE=1 in its
// environment (catatonit or podman's own), and the process outlives the directory, so pause processes survived the
// launcher's cleanup: the launcher's runtime directory is pinned with the end of the process keyed to it, by the run
// and by the sweep, podman's for that directory alone, the directory compared as bytes.
//
// The run's runtime directory goes before its home: one that refuses removal keeps the home with the record a later
// sweep, under another runtime parent, finds the directory by.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  format,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import type { Subprocess } from "bun";
import { lockSync } from "proper-lockfile";
import { join as shellJoin } from "shlex";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parse } from "yaml";
import {
  FOLDER_GROUPS,
  GROUPS,
  HARNESS_GROUPS,
  makeRemovable,
  PID_NAMESPACE_FILE,
  RUNTIME_DIRECTORY_FILE,
  runDirOf,
  sweepStaleHomes,
} from "../../../scripts/run_tests.ts";
import { socketPathLength } from "../../../src/harnesses/opencode/launch/launch.ts";
import { MOST_SANDBOXES } from "../../../src/profile/build/pool.ts";
import { runtimeAbsent } from "../../../src/sandbox/fence/backends/container.ts";
import { toolAbsent } from "../../../src/sandbox/fence/select/util.ts";
import { RUNTIME_PREFIX } from "../../../src/sandbox/process/home.ts";
import { lastLine } from "../../../src/sandbox/process/util.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { isMissing } from "../../../src/shared/paths.ts";
import { isRunning, stagedPath } from "../../../src/shared/temp.ts";
import { CAP_SCALE, CHILD_CAP, scaled } from "../../helpers/host/constants.ts";
import { byteNamesTaken, spelledDirectory } from "../../helpers/host/fs.ts";

setDefaultTimeout(CHILD_CAP);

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
const HOLD_FILE = join("tests", "hold.test.ts");
const CONCURRENT_FILE = join("tests", "concurrent.test.ts");
// More concurrent tests than a default pool's ceiling, so a run with no lane set reads the ceiling on a wide host.
const CONCURRENT_TESTS = MOST_SANDBOXES + 2;
const PEAK_FILE = "peak.txt";
// Where the launcher's XDG_DATA_HOME puts a rootless container store, and the entry a run leaves unremovable in it.
const STORE_UNDER_HOME = join(".local", "share", "containers", "storage");
const HELD_STORE_ENTRY = join(STORE_UNDER_HOME, "held");
// The entry a run leaves unremovable in its runtime directory.
const HELD_RUNTIME_ENTRY = "held";
const SCALE_FILE = "scale.env";
const FOLDER_GROUP = FOLDER_GROUPS[0] ?? "";
const HARNESS_GROUP = HARNESS_GROUPS[0] ?? "";
const EMPTY_GROUP = HARNESS_GROUPS[1] ?? "";
const FOLDER_REPORT = join("tests", FOLDER_GROUP, "deep", "report.test.ts");
const HARNESS_REPORT = join("tests", "harnesses", HARNESS_GROUP, "report.test.ts");
const EXAMPLE_REPORT = join("tests", "harnesses", "example", "report.test.ts");
const FAKE_HARNESS = "fake-harness";
const PAUSE_PID = join("libpod", "tmp", "pause.pid");
// Rootless podman's runtime directory when it is given no usable XDG_RUNTIME_DIR: this name under the temp directory
// (containers/storage's homedir.GetRuntimeDir), the session of a run that ignored the directory it was given.
const FALLBACK_RUNTIME = `storage-run-${process.getuid?.() ?? 0}`;
// The variables that name a caller's container configuration files: the engine's, read by containers/common
// (pkg/config/new.go), and the storage's, read by containers/storage (types/options.go; the override by the current
// loader, containers/container-libs' storage/pkg/configfile/parse.go).
const CONTAINER_CONFIG_VARIABLES = [
  "CONTAINERS_CONF",
  "CONTAINERS_CONF_OVERRIDE",
  "CONTAINERS_STORAGE_CONF",
  "CONTAINERS_STORAGE_CONF_OVERRIDE",
] as const;
// A nested launch's runtime parent: the sandbox's own fallback root, short, since the launcher's runtime directory
// and a socket under it must fit a Unix socket path; a parent under this run's temp directory is too long for one,
// and under macOS's /private/tmp a four-digit uid and a five-digit pid leave room for one character of prefix.
const SHORT_ROOT = "/tmp";
const SHORT_PARENT_PREFIX = "t";
// The environment entry podman gives its pause process, catatonit or its own.
const PAUSE_MARK = "_PODMAN_PAUSE";
// A process that sleeps under whatever name it is run by: the running bun, through a link of that name, since the
// kernel names a process by the file it was started as.
const SLEEPER_ARGS = ["-e", "await Bun.sleep(300_000)"] as const;
// A wait on a process's start or end; a loaded box schedules and reaps late, so the deadline scales with the caps.
const POLL = { interval: 20, timeout: scaled(2000) };
// A test that runs the host's podman on fresh stores: each run opens a store and spawns or joins a pause process,
// and load stretches both.
const PODMAN_CAP = scaled(60_000);
// The process cases read /proc, which Linux has; the tier's own assertions run everywhere.
const PROCFS = process.platform === "linux";
// The sweep's scratch is named outside ASCII: the launcher compares the runtime directory as bytes, and a text
// comparison of its UTF-8 against a byte-decoded environment misses such a name.
const SWEEP_SCRATCH = "verbatim-launcher-test-\u00e9-";

// What the sweep finds in a dead run's pid file: podman's pause process for that home, under either name podman
// gives it and with the environment newer podman clears to the marker alone, which it ends; or a process without
// podman's marker, or one keyed to another runtime directory, which it leaves, since a dead run's file may name any
// process by the time of the sweep.
const SWEPT_PIDS = [
  ["podman's own pause process", "podman pause", "marked", true, false],
  ["catatonit as the pause process", "catatonit", "marked", true, false],
  [
    "a pause process whose environment was cleared to the marker",
    "podman pause",
    "cleared",
    true,
    false,
  ],
  ["a pause process whose home is already gone", "podman pause", "marked", false, false],
  ["a process without podman's marker", "podman pause", "unmarked", true, true],
  ["a pause process of another runtime directory", "podman pause", "elsewhere", true, true],
] as const;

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

// The parent's mode and whether the home stays: no write bit refuses the lock's mkdir beside the home, no search bit
// every lookup, so the home is named with that refusal.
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
// slow test, whose declared cap goes through `scaled`, see under each: the launcher hands down the scale it resolved,
// so an env file bun loads for the test process alone reaches no cap, and a tiny scale still times out, at 1 ms.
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
// environment names, one lane unset, never under 1, and the test process runs at most that many of a file's
// concurrent tests at once (a default pool's ceiling where the budget is over it); an empty count or one that is no
// whole number of 1 or more is refused. No lane set gives the host's own threads, at most that ceiling; half the
// host's threads in lanes gives a budget between one and the host's own on a host with four threads or more.
const HALF_LANES = Math.max(1, Math.floor(availableParallelism() / 2));
const HALF_THREADS = Math.floor(availableParallelism() / HALF_LANES);
const LANE_RUNS = [
  [
    "no variable",
    undefined,
    String(availableParallelism()),
    Math.min(availableParallelism(), MOST_SANDBOXES),
  ],
  [
    "half the host's threads in lanes",
    String(HALF_LANES),
    String(HALF_THREADS),
    Math.min(CONCURRENT_TESTS, HALF_THREADS),
  ],
  ["as many lanes as the host has threads", String(availableParallelism()), "1", 1],
  ["twice the host's threads in lanes", String(2 * availableParallelism()), "1", 1],
] as const;
const REFUSED_LANES = ["", "0", "abc", "1.5"];
const FAILING_TEST = `import { test } from "bun:test";

test("fails", () => {
  throw new Error("meant to fail");
});
`;
// A test that leaves an entry the launcher cannot remove, a directory without its owner's write bit holding a file:
// under the run's HOME a container store's entry, as a store's subordinate-id entries refuse the host user, or under
// the run's runtime directory.
// Only in the launch that asks for one by its mark, since every group discovers the file.
const HOLD_TEST = `import { test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HELD = {
  store: join(process.env.HOME ?? "", ${JSON.stringify(HELD_STORE_ENTRY)}),
  runtime: join(process.env.XDG_RUNTIME_DIR ?? "", ${JSON.stringify(HELD_RUNTIME_ENTRY)}),
};

test("hold", () => {
  const held = HELD[process.env.LAUNCHER_HOLD ?? ""];
  if (held === undefined) return;

  mkdirSync(held, { recursive: true });
  writeFileSync(join(held, "layer"), "");
  chmodSync(held, 0o500);
});
`;

// Concurrent tests that count how many of them are in flight at once, written where LAUNCHER_PEAK names once all
// have run: they start together under bun's bound and each holds its place long enough for the rest to be admitted.
const CONCURRENT_TEST = `import { afterAll, test } from "bun:test";
import { writeFileSync } from "node:fs";

let running = 0;
let peak = 0;

afterAll(() => {
  writeFileSync(process.env.LAUNCHER_PEAK ?? "", String(peak));
});

test.concurrent.each([${Array.from({ length: CONCURRENT_TESTS }, (_, i) => i + 1).join(", ")}])("in flight %d", async () => {
  running += 1;
  peak = Math.max(peak, running);
  await Bun.sleep(200);
  running -= 1;
});
`;

const SLOW_TEST = `import { setDefaultTimeout, test } from "bun:test";
import { scaled } from "./helpers/host/constants.ts";

setDefaultTimeout(scaled(5_000));

test("sleeps", async () => {
  await Bun.sleep(60);
});
`;

// What the planted probe saw of podman's pause process: podman's exit and last stderr line, then the pid and whether
// it reads as the pause process when the pid file was read, else what the read said.
type PauseReport = { exit: number | null; said: string } & (
  | { pid: number; alive: boolean }
  | { missing: string }
);

type Report = {
  file: string;
  env: Record<string, string | undefined>;
  tmpdir: string;
  tools: string[];
  lock: string;
  runtimeLock: string;
  pause: PauseReport | undefined;
  runtime: number | undefined;
  namespace: string | undefined;
  storageUnderTmp: string[];
  record: string | undefined;
};
type Launch = {
  code: number;
  pid: number;
  path: string;
  stderr: string;
  before: string[];
  kept: string[];
  left: string[];
  runtime: string;
  runtimeLeft: string[];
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
// What a launch may add: the scale the launcher is handed, a podman the report test probes (the planted stub with
// its sleeper, or the host's own), and the entry the planted hold test leaves unremovable, under the home's container
// store or under the runtime directory.
// A runtime hold is launchUnder's alone: launch disposes its own runtime parent, which the held entry would refuse.
type PodmanMode = "stub" | "real";
type Hold = "store" | "runtime";
type LaunchChoices = { scale?: string; lanes?: string; podman?: PodmanMode; hold?: Hold };
type OwnParentChoices = LaunchChoices & { hold?: "store" };
// A planted sleeper's environment: podman's as it stands, cleared to the marker, without the marker, or another home's.
type SleeperEnvironment = (typeof SWEPT_PIDS)[number][2];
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
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { lastLine } from ${JSON.stringify(relative(dirname(file), join("src", "sandbox", "process", "util.ts")))};
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockSync } from "proper-lockfile";

const KEYS = ["HOME", "TMPDIR", "TMP", "TEMP", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "BUN_TMPDIR", "VERBATIM_TEST_LAUNCHER", "VERBATIM_TEST_TIER", "VERBATIM_TEST_CAP_SCALE",
  "VERBATIM_THREADS", "LAUNCHER_ENV_FILE_MARK"];

// The pause process the podman on PATH keyed to the runtime directory: how podman's probe exited and the last line
// it said, then its pid and whether it is alive now as what it claims to be, or what reading either said.
// The host's podman may exit non-zero under a fresh HOME, its default store, with its pause process spawned all the
// same.
//
// A pid is alive as the stub's sleeper by its command line, as podman's own by its marker; never as a reused pid.
// The pid file sits under XDG_RUNTIME_DIR, else where rootless podman falls back to, storage-run-<uid> under the
// temp directory.
function pauseProcess(mode) {
  const info = Bun.spawnSync(["podman", "info"], { stderr: "pipe" });
  const exit = info.exitCode;
  const said = lastLine(info.stderr.toString());
  try {
    // The pause pid file where the runtime directory given puts it, else where podman's fallback under the temp
    // directory does when it ignored that directory; both are this run's, and the test ends whichever is found.
    const dirs = [process.env.XDG_RUNTIME_DIR, join(tmpdir(), "storage-run-" + process.getuid())].filter((dir) => dir);
    const found = dirs.map((dir) => join(dir, ${JSON.stringify(PAUSE_PID)}))
      .find((path) => statSync(path, { throwIfNoEntry: false }) !== undefined);
    if (found === undefined) return { exit, said, missing: "no pause.pid under " + dirs.join(" or ") };
    const pid = Number.parseInt(readFileSync(found, "utf8"), 10);
    const alive = mode === "stub"
      ? readFileSync(\`/proc/\${pid}/cmdline\`, "utf8").includes("Bun.sleep")
      : readFileSync(\`/proc/\${pid}/environ\`, "latin1").split("\\0").includes("_PODMAN_PAUSE=1");
    return { exit, said, pid, alive };
  } catch (error) {
    return { exit, said, missing: String(error) };
  }
}

function lockOn(path) {
  try {
    const release = lockSync(path, { realpath: false, stale: ${LOCK_WINDOW_MS} });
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
  const mode = process.env.LAUNCHER_PODMAN;
  const pause = mode === "stub" || mode === "real" ? pauseProcess(mode) : undefined;
  const runtime = statSync(process.env.XDG_RUNTIME_DIR ?? "", { throwIfNoEntry: false })?.mode;
  let namespace;
  try {
    namespace = readFileSync(join(process.env.XDG_RUNTIME_DIR ?? "", ${JSON.stringify(PID_NAMESPACE_FILE)}), "utf8").trim();
  } catch {}
  // Rootless podman given no runtime directory falls back to storage-run-<uid> under the temp directory.
  const storageUnderTmp = readdirSync(tmpdir()).filter((name) => name.startsWith("storage-")).sort();
  // The runtime directory the launcher recorded in the home, while it is alive.
  let record;
  try {
    record = readFileSync(join(process.env.HOME ?? "", ${JSON.stringify(RUNTIME_DIRECTORY_FILE)}), "utf8").trim();
  } catch {}
  const report = { file: ${JSON.stringify(file)}, env, tmpdir: tmpdir(), tools, lock: lockOn(process.env.HOME ?? ""),
    runtimeLock: lockOn(process.env.XDG_RUNTIME_DIR ?? ""), pause, runtime: runtime === undefined ? undefined : runtime & 0o777,
    namespace, storageUnderTmp, record };
  appendFileSync(process.env.LAUNCHER_REPORT ?? "", JSON.stringify(report) + "\\n");
});
`;
}

// A stub podman: it keys a sleeper to XDG_RUNTIME_DIR as rootless podman keys its pause process, under podman's name
// and marker, its pid in podman's file, once per directory, and leaves it running as podman does; it fails where the
// directory cannot be made, so a run without one reads as podman's failure, never as a pause process.
function stubPodman(hostbin: string): string {
  const sleeper = shellJoin([join(hostbin, "podman pause"), ...SLEEPER_ARGS]);

  return `#!/bin/sh
dir="$XDG_RUNTIME_DIR/libpod/tmp"
mkdir -p "$dir" || exit 1
if [ ! -f "$dir/pause.pid" ]; then
  ${PAUSE_MARK}=1 ${sleeper} </dev/null >/dev/null 2>&1 &
  echo $! > "$dir/pause.pid"
fi
`;
}

// A checkout holding what the launcher loads (the cap module it reads the scale from included) and the tests it
// will run, so the repository's own tests never run under a test.
//
// The tests: reporting files in core under two of bun's test names, in the example's folder, in a harness's folder,
// deep in a folder FOLDER_GROUPS names, and in the release tier; in core a failing file, a slow one, and one that
// leaves an entry unremovable; and an env file naming a scale.
//
// Returns the PATH to give the launcher: hostbin/, holding a harness, ahead of the caller's own.
function scratchCheckout(root: string, podman = false): string {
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
    [HOLD_FILE, HOLD_TEST],
    [CONCURRENT_FILE, CONCURRENT_TEST],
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
  if (podman) {
    symlinkSync(process.execPath, join(hostbin, "podman pause"));
    writeFileSync(join(hostbin, "podman"), stubPodman(hostbin), { mode: 0o755 });
  }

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

// What a planted sleeper carries, as podman's pause process would: its marker and the runtime directory of `home`,
// the marker alone, the directory without the marker, or another directory with it.
function sleeperEnvironment(
  root: string,
  home: string,
  kind: SleeperEnvironment,
): Record<string, string | undefined> {
  const own = runDirOf(root, home);
  if (kind === "cleared") return { [PAUSE_MARK]: "1" };

  if (kind === "unmarked") return { ...process.env, [PAUSE_MARK]: undefined, XDG_RUNTIME_DIR: own };

  const directory = kind === "marked" ? own : join(root, "other-runtime");

  return { ...process.env, [PAUSE_MARK]: "1", XDG_RUNTIME_DIR: directory };
}

// A process's environment as the kernel publishes it, by key: empty until the exec that started the process has
// laid the new image's strings, and Bun.spawn can return before then.
function environmentOf(pid: number): Map<string, string> {
  const entries = readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .filter((entry) => entry !== "");

  return new Map(
    entries.map((entry): [string, string] => {
      const at = entry.indexOf("=");

      return [entry.slice(0, at), entry.slice(at + 1)];
    }),
  );
}

// A sleeper started under `name` through a link in root, its environment as `kind` says, handed over once the
// kernel publishes the two entries the sweep identifies a pause process by: a sweep that read them inside the
// exec's window identified nothing and left the process.
async function spawnNamed(
  root: string,
  home: string,
  name: string,
  kind: SleeperEnvironment,
): Promise<Subprocess> {
  const link = join(root, name);
  symlinkSync(process.execPath, link);
  const env = sleeperEnvironment(root, home, kind);
  const sleeper = Bun.spawn([link, ...SLEEPER_ARGS], {
    env,
    stdio: ["ignore", "ignore", "ignore"],
    killSignal: "SIGKILL",
  });
  const published = (): boolean => {
    const environment = environmentOf(sleeper.pid);

    return (
      environment.get(PAUSE_MARK) === env[PAUSE_MARK] &&
      environment.get("XDG_RUNTIME_DIR") === env.XDG_RUNTIME_DIR
    );
  };

  try {
    await expect.poll(published, POLL).toBe(true);
  } catch (error) {
    sleeper.kill("SIGKILL");
    await sleeper.exited;
    throw error;
  }

  return sleeper;
}

// What a pause process of each kind is known by: the stub's sleeper by its command line, podman's own by the
// marker podman gives it; a pid that no longer reads as either is another process by now and is left.
const PAUSE_IDENTITY: Readonly<Record<PodmanMode, (pid: number) => boolean>> = {
  stub: (pid) => readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(SLEEPER_ARGS[1]),
  real: (pid) =>
    readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes("_PODMAN_PAUSE=1"),
};

// The pid a report names, where it read one.
function pidOf(pause: PauseReport | undefined): number | undefined {
  return pause !== undefined && "pid" in pause ? pause.pid : undefined;
}

// The pause process at `pid` ended when the test ends, whatever the launcher did with it, while it still reads as
// the kind the test started; a pid the kind no longer holds is left.
function pauseEnded(pid: number | undefined, mode: PodmanMode): Disposable {
  return {
    [Symbol.dispose]: () => {
      if (pid === undefined) return;

      try {
        if (PAUSE_IDENTITY[mode](pid)) process.kill(pid, "SIGKILL");
      } catch {
        return;
      }
    },
  };
}

// What one `podman info` under a runtime directory of its own leaves: whether a local rootless pause process was
// kept (a remote, CONTAINER_HOST, or rootful podman keeps none, and the launcher then has nothing to end), the
// directory, removed, and the `storage-*` entries under the temp directory after the run, podman's fallback where
// it ignored the directory given.
interface LocalPause {
  readonly kept: boolean;
  readonly runtime: string;
  readonly fallback: readonly string[];
  /** How podman's run exited, and the last line it said: a run that kept no pause process is a successful observation of none only when it exited 0. */
  readonly exit: number | null;
  readonly said: string;
}

// The caller's containers.conf override, if any (an empty variable is none to containers/common's reader), written back with
// the engine's state paths moved under this run: the state database and volume path under `root`, the temp
// directory under `runtime`. The caller's other settings stay, remote mode among them, so the mode a probe measures
// is the mode the launched tests run under.
function engineOverride(root: string, runtime: string): string {
  const given = process.env.CONTAINERS_CONF_OVERRIDE;
  const base = given ? (parseToml(readFileSync(given, "utf8")) as Record<string, unknown>) : {};
  const engine = (base.engine ?? {}) as Record<string, unknown>;
  const path = join(root, "containers.conf");
  writeFileSync(
    path,
    stringifyToml({
      ...base,
      engine: {
        ...engine,
        static_dir: join(root, "state"),
        volume_path: join(root, "volumes"),
        tmp_dir: join(runtime, "libpod", "tmp"),
      },
    }),
  );
  return path;
}

// The pid a pause pid file names, or none where there is no file.
function pidFileAt(path: string): number | undefined {
  try {
    return Number.parseInt(readFileSync(path, "utf8"), 10);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

// Whether `pid` is podman's pause process now; one gone between the pid read and this read is not.
function isPauseNow(pid: number): boolean {
  try {
    return PAUSE_IDENTITY.real(pid);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function podmanInfoUnderOwnRuntime(root: string): LocalPause {
  using runtime = mkdtempDisposableSync(join(SHORT_ROOT, SHORT_PARENT_PREFIX));
  const store = join(root, "store");
  const conf = join(root, "storage.conf");
  // The run's own storage.conf, named through CONTAINERS_STORAGE_CONF (podman(1)): the store, the run root under
  // the runtime directory, and vfs, the driver that needs nothing of the kernel; the caller's storage variables over
  // it are cleared.
  writeFileSync(
    conf,
    stringifyToml({
      storage: {
        driver: "vfs",
        graphroot: store,
        rootless_storage_path: store,
        runroot: join(runtime.path, "containers"),
      },
    }),
  );
  const info = Bun.spawnSync(["podman", "info"], {
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: runtime.path,
      CONTAINERS_STORAGE_CONF: conf,
      CONTAINERS_STORAGE_CONF_OVERRIDE: undefined,
      STORAGE_DRIVER: undefined,
      STORAGE_OPTS: undefined,
      CONTAINERS_CONF_OVERRIDE: engineOverride(root, runtime.path),
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  const fallback = readdirSync(tmpdir())
    .filter((name) => name.startsWith("storage-"))
    .sort();
  // The pause process under the directory given or, where podman ignored it, under its fallback: both are this run's
  // and ended, a fallback process counting as kept so the tests run and show it; podman's /run/user/<uid>, where
  // usable, is the user's own session and is left alone.
  let kept = false;
  for (const dir of [runtime.path, join(tmpdir(), FALLBACK_RUNTIME)]) {
    const pid = pidFileAt(join(dir, PAUSE_PID));
    if (pid === undefined) continue;
    using _ended = pauseEnded(pid, "real");
    kept = isPauseNow(pid) || kept;
  }

  return {
    kept,
    runtime: runtime.path,
    fallback,
    exit: info.exitCode,
    said: lastLine(info.stderr.toString()),
  };
}

// The capability probe: one `podman info` under a runtime directory and a store of its own, both removed.
function probeLocalPause(): LocalPause {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  return podmanInfoUnderOwnRuntime(root.path);
}

// Two readings, apart: the fence's own control on podman (the reading its pick refuses podman by, under this
// process's environment), and the probe's (whether podman keeps a local pause process here); `pauseSkip` reads the
// two together.
//
// The probe runs whenever podman is on PATH and /proc is there to read the process by, since the control's own
// `podman info` keeps one on a host where the pick then refuses podman for its storage, the leak the launcher ends.
const PODMAN_REFUSED: string | undefined = PROCFS
  ? runtimeAbsent("podman")
  : "no /proc to read the pause process by";
const LOCAL_PAUSE = PROCFS && toolAbsent("podman") === undefined ? probeLocalPause() : undefined;

// Why a test that needs a local pause process skips, when it does: no probe (podman off PATH, no /proc), the
// control's refusal with none kept, else a successful observation of none (a rootful or remote podman) or a failed
// run, which the probe test reports.
function pauseSkip(): string | undefined {
  if (LOCAL_PAUSE === undefined) return PODMAN_REFUSED ?? "podman is not on PATH";
  if (LOCAL_PAUSE.kept) return undefined;
  if (PODMAN_REFUSED !== undefined) return PODMAN_REFUSED;

  return LOCAL_PAUSE.exit === 0
    ? "podman keeps no local pause process under this environment"
    : `the capability probe's run failed: ${LOCAL_PAUSE.said}`;
}
const PAUSE_SKIP = pauseSkip();

// A test's title with why it skips, so the skip line names the reason.
function skipped(title: string, reason: string | undefined): string {
  return reason === undefined ? title : `${title} (skipped: ${reason})`;
}

// The pause pid file in a dead launcher's runtime directory under root, naming `pid`, the directory carrying this
// process's own PID namespace identity as a launcher of this namespace would have written it.
function plantPidFile(root: string, home: string, pid: number): void {
  const file = join(runDirOf(root, home), PAUSE_PID);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${pid}\n`);
  writeFileSync(
    join(runDirOf(root, home), PID_NAMESPACE_FILE),
    `${readlinkSync("/proc/self/ns/pid")}\n`,
  );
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

// Every directory under `root` gets u+rwx back when the test ends, by the launcher's own walk, which follows no link:
// the checkout's src and node_modules are links into the repository, whose directories a following walk would chmod.
// Registered before the launch, so a run that reports nothing still leaves a parent its disposal can take.
function removableOnDispose(root: string): Disposable {
  return {
    [Symbol.dispose]() {
      makeRemovable(Buffer.from(root));
    },
  };
}

// A caller's container configuration files keep their meaning under the nested launch's own working directory: an
// absolute spelling stays as given, a relative one takes this process's working directory in front, unnormalized,
// so a link followed by `..` still resolves on the kernel's side (node:path's resolve folds `..` lexically).
//
// An empty value stays as it is: containers/common reads an empty engine variable as none, containers/storage at
// 5.4.2 reads an empty CONTAINERS_STORAGE_CONF as a path.
function absoluteContainerConfig(): Record<string, string> {
  return Object.fromEntries(
    CONTAINER_CONFIG_VARIABLES.flatMap((name) => {
      const value = process.env[name];
      if (!value) return [];

      return [[name, isAbsolute(value) ? value : format({ dir: process.cwd(), base: value })]];
    }),
  );
}

// What a launcher runs under: the scratch checkout as its cwd, the PATH scratchCheckout gave, the checkout's tmp
// as the OS temp directory, a short runtime parent of the launch's own, and the marks cleared on the way in, so the
// report proves the launcher supplied them, not this run's own.
// The scale and the lane count are the test's own too, never the suite's.
//
// The podman mode tells the report test which podman to probe, and the hold tells the planted hold test what to
// leave unremovable, each in the launches that ask for it alone.
function launcherOptions(
  root: string,
  path: string,
  report: string,
  runtime: string,
  options: LaunchChoices,
): LaunchOptions {
  return {
    cwd: root,
    env: {
      ...process.env,
      ...absoluteContainerConfig(),
      PATH: path,
      TMPDIR: join(root, "tmp"),
      BUN_TMPDIR: join(root, "caller-bun-tmp"),
      XDG_RUNTIME_DIR: runtime,
      LAUNCHER_REPORT: report,
      LAUNCHER_PEAK: join(root, PEAK_FILE),
      LAUNCHER_PODMAN: options.podman,
      LAUNCHER_HOLD: options.hold,
      VERBATIM_TEST_LAUNCHER: undefined,
      VERBATIM_TEST_TIER: undefined,
      VERBATIM_TEST_CAP_SCALE: options.scale,
      VERBATIM_TEST_LANES: options.lanes,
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

function launch(root: string, args: readonly string[], options: OwnParentChoices = {}): Launch {
  using runtime = mkdtempDisposableSync(join(SHORT_ROOT, SHORT_PARENT_PREFIX));

  return launchUnder(root, runtime.path, args, options);
}

// A launch under `runtime` as its runtime parent, which the caller keeps: an entry a run leaves unremovable under
// it would fail the parent's disposal here, before the test reads what stayed.
function launchUnder(
  root: string,
  runtime: string,
  args: readonly string[],
  options: LaunchChoices = {},
): Launch {
  const path = scratchCheckout(root, options.podman === "stub");
  const tmp = join(root, "tmp");
  using laid = layHomes(tmp);
  const before = pathsUnder(tmp, () => true);
  const kept = before.filter((entry) => entry.split("/")[0] !== laid.swept);
  const report = join(root, "report.json");
  const run = Bun.spawnSync(
    [process.execPath, join(root, LAUNCHER), ...args],
    launcherOptions(root, path, report, runtime, options),
  );

  return {
    code: run.exitCode ?? -1,
    pid: run.pid,
    path,
    stderr: run.stderr.toString(),
    before,
    kept,
    left: pathsUnder(tmp, () => true),
    // As the kernel resolves it, the form the launcher works under: /tmp is a link into /private on macOS.
    runtime: realpathSync(runtime),
    runtimeLeft: readdirSync(runtime).sort(),
    reports: reportsIn(report),
  };
}

test.each(TIERS)(
  "the %s run gets a HOME named after the launcher, its tier's PATH and marks, and leaves every other entry of tmp and no pause process keyed to its runtime directory",
  async (tier, args, file) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, args, { podman: PROCFS ? "stub" : undefined });
    const home = run.reports[0]?.env.HOME ?? "";
    const runtimeDir = run.reports[0]?.env.XDG_RUNTIME_DIR ?? "";
    const pause = run.reports[0]?.pause;
    using _sleeper = pauseEnded(pidOf(pause), "stub");
    const unit = tier === "unit";

    expect(run.code).toBe(0);
    expect(run.left).toEqual(run.kept);
    // The launcher works under the temp directory as the kernel resolves it.
    expect(dirname(home)).toBe(realpathSync(join(scratch.path, "tmp")));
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
          // A bun-built binary reads BUN_TMPDIR before the platform temp directory: a caller's value, handed to the
          // launch, cannot carry a test's scratch elsewhere.
          BUN_TMPDIR: join(home, "tmp"),
          PATH: unit ? join(home, "bin") : run.path,
          XDG_CACHE_HOME: join(home, ".cache"),
          XDG_CONFIG_HOME: join(home, ".config"),
          XDG_DATA_HOME: join(home, ".local", "share"),
          XDG_STATE_HOME: join(home, ".local", "state"),
          XDG_RUNTIME_DIR: expect.any(String),
          VERBATIM_TEST_LAUNCHER: "1",
          VERBATIM_TEST_TIER: tier,
          VERBATIM_TEST_CAP_SCALE: "1",
          VERBATIM_THREADS: String(availableParallelism()),
        },
        tmpdir: join(home, "tmp"),
        tools: unit ? expect.arrayContaining(["bun", "git"]) : [],
        // The launcher holds both locks while the test runs, under the window a sweep reads them by.
        lock: "ELOCKED",
        runtimeLock: "ELOCKED",
        // The stub's pause process stood while the test ran, the control for its end below.
        pause: PROCFS
          ? { exit: 0, said: expect.any(String), pid: expect.any(Number), alive: true }
          : undefined,
        // The runtime directory stood private to the run, naming the launcher's PID namespace as the kernel does.
        runtime: 0o700,
        namespace: PROCFS ? readlinkSync("/proc/self/ns/pid") : undefined,
        storageUnderTmp: [],
        // The home records the runtime directory the test process received, for a sweep under another parent.
        record: runtimeDir,
      },
    ]);
    expect(run.reports[0]?.tools).not.toContain(FAKE_HARNESS);
    // The runtime directory: under the parent the launch was given, leaving a socket path under the sandbox's own
    // directory its room, gone with the run, its pause process ended.
    expect(dirname(runtimeDir)).toBe(run.runtime);
    const socket = socketPathLength(join(runtimeDir, `${RUNTIME_PREFIX}XXXXXX`));
    expect(socket.length).toBeLessThanOrEqual(socket.limit);
    expect(run.runtimeLeft).toEqual([]);
    await expect
      .poll(() => {
        const pid = pidOf(pause);
        return pid !== undefined && isRunning(pid);
      }, POLL)
      .toBe(false);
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

test.skipIf(!PROCFS).each(SWEPT_PIDS)(
  "the sweep of a dead launcher's home ends %s named in its runtime directory's pause pid file, or leaves it, and removes the home and the directory either way",
  async (_what, name, kind, homeStands, left) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), SWEEP_SCRATCH));
    const home = homeStands
      ? staleHome(scratch.path, 0)
      : join(scratch.path, `verbatim-test-home-${deadPid()}-abcdef`);
    await using sleeper = await spawnNamed(scratch.path, home, name, kind);
    plantPidFile(scratch.path, home, sleeper.pid);
    expect(isRunning(sleeper.pid)).toBe(true);

    sweepStaleHomes(scratch.path, scratch.path);

    await expect.poll(() => isRunning(sleeper.pid), POLL).toBe(left);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(runDirOf(scratch.path, home))).toBe(false);
  },
);

// How a directory comes to spell `$` once resolved as podman resolves it: the temp directory in its own path or in
// the target of the link it is given as, or the runtime parent in its path. Returns the two directories as given and
// the one the refusal names, resolved.
const DOLLAR_DIRS = [
  [
    "a temp directory spelling $ in its path",
    "temp",
    (scratch: string) => {
      const tmp = join(scratch, "tmp$NAME");
      mkdirSync(tmp);

      return { tmp, runtime: join(scratch, "run"), named: tmp };
    },
  ],
  [
    "a temp directory spelling $ in the target of the link it is given as",
    "temp",
    (scratch: string) => {
      const target = join(scratch, "target$NAME");
      const link = join(scratch, "tmp-link");
      mkdirSync(target);
      symlinkSync(target, link);

      return { tmp: link, runtime: join(scratch, "run"), named: target };
    },
  ],
  [
    "a runtime parent spelling $ in its path",
    "runtime",
    (scratch: string) => {
      const tmp = join(scratch, "tmp");
      const runtime = join(scratch, "run$NAME");
      mkdirSync(tmp);
      mkdirSync(runtime);

      return { tmp, runtime, named: runtime };
    },
  ],
] as const;

// containers/storage expands a `$name` in the roots it derives, so a home or runtime directory under such a path
// could leak files outside it; the launcher refuses the resolved path before the sweep, a home, or a test: a dead
// home planted under the temp directory stays.
test.each(DOLLAR_DIRS)(
  "%s is refused by its resolved name before the sweep, a home, or a test",
  (_how, what, lay) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const path = scratchCheckout(scratch.path);
    const { tmp, runtime, named } = lay(scratch.path);
    mkdirSync(runtime, { recursive: true });
    const dead = staleHome(realpathSync(tmp), 1);
    const report = join(scratch.path, "report.json");
    const options = launcherOptions(scratch.path, path, report, runtime, {});

    const run = Bun.spawnSync(
      [process.execPath, join(scratch.path, LAUNCHER), `./${UNIT_REPORT}`],
      {
        ...options,
        env: { ...options.env, TMPDIR: tmp },
      },
    );

    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain(
      `the ${what} directory ${realpathSync(named)} spells $`,
    );
    expect(readdirSync(realpathSync(tmp))).toEqual([basename(dead)]);
    expect(readdirSync(runtime)).toEqual([]);
    expect(reportsIn(report)).toEqual([]);
  },
);

// A home the run left unremovable (a container store's entries, which a release build's image pull owns through
// subordinate ids) is named with the command that removes it, and the runtime directory beside it goes all the same.
test.skipIf(process.getuid?.() === 0)(
  "a home holding a container store the run left unremovable is named with podman's command, its runtime directory removed",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    using _removable = removableOnDispose(scratch.path);
    const run = launch(scratch.path, [`./${HOLD_FILE}`, `./${UNIT_REPORT}`], { hold: "store" });
    const home = run.reports[0]?.env.HOME ?? "";

    expect(run.code).toBe(0);
    expect(run.stderr).toContain(`home ${home} left behind: `);
    expect(run.stderr).toContain(
      "the container store under it is podman's, which `podman unshare rm -rf` removes",
    );
    expect(existsSync(home)).toBe(true);
    expect(run.runtimeLeft).toEqual([]);
  },
);

// A runtime directory the run leaves unremovable keeps the home standing with its record, which the next sweep,
// under another runtime parent, finds the directory by; the home removed first took the record with it, and that
// sweep derived a directory under its own parent and left the real one.
test.skipIf(process.getuid?.() === 0)(
  "a runtime directory the run left unremovable is named and keeps the home with its record, which a later sweep under another parent takes both by",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    using runtimes = mkdtempDisposableSync(join(SHORT_ROOT, SHORT_PARENT_PREFIX));
    using _removable = removableOnDispose(runtimes.path);
    using other = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launchUnder(scratch.path, runtimes.path, [`./${HOLD_FILE}`, `./${UNIT_REPORT}`], {
      hold: "runtime",
    });
    const home = run.reports[0]?.env.HOME ?? "";
    const runDir = run.reports[0]?.env.XDG_RUNTIME_DIR ?? "";

    expect(run.code).toBe(0);
    expect(run.stderr).toContain(`runtime directory ${runDir} left behind: `);
    expect(run.stderr).toContain(`home ${home} left behind: its runtime directory stays`);
    expect(readFileSync(join(home, RUNTIME_DIRECTORY_FILE), "utf8")).toBe(`${runDir}\n`);
    expect(run.runtimeLeft).toEqual([basename(runDir)]);

    chmodSync(join(runDir, HELD_RUNTIME_ENTRY), 0o700);
    sweepStaleHomes(dirname(home), other.path);

    expect(existsSync(home)).toBe(false);
    expect(existsSync(runDir)).toBe(false);
  },
);

// A runtime parent too long for a socket path is refused by the measured length, like a `$`, before the sweep, a
// home, or a test: a dead home planted under the temp directory stays. The scratch under this run's temp directory
// is itself too long for one.
test("a runtime parent too long for a socket path is refused by the measured length before the sweep, a home, or a test", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const path = scratchCheckout(scratch.path);
  const tmp = join(scratch.path, "tmp");
  const runtime = join(scratch.path, "run");
  mkdirSync(tmp);
  mkdirSync(runtime);
  const dead = staleHome(realpathSync(tmp), 1);
  const report = join(scratch.path, "report.json");
  const { limit } = socketPathLength(runtime);

  const run = Bun.spawnSync(
    [process.execPath, join(scratch.path, LAUNCHER), `./${UNIT_REPORT}`],
    launcherOptions(scratch.path, path, report, runtime, {}),
  );

  expect(run.exitCode).toBe(2);
  expect(run.stderr.toString()).toMatch(
    new RegExp(
      `the runtime directory ${RegExp.escape(realpathSync(runtime))}/vr-\\d+-[0-9a-f]{6} leaves a socket path of \\d+ bytes, past the ${limit} a Unix socket path holds`,
    ),
  );
  expect(readdirSync(realpathSync(tmp))).toEqual([basename(dead)]);
  expect(readdirSync(runtime)).toEqual([]);
  expect(reportsIn(report)).toEqual([]);
});

// Launchers under different temp roots share a runtime parent, and one in a PID namespace of its own reads every
// pid as gone: a live run's runtime directory is known by the lock its launcher holds beside it, never by its home,
// which stands under the other launcher's root.
test("the sweep from another temp root leaves a runtime directory whose lock a launcher holds under a pid it cannot see, its home with it, and removes both once the lock is released", () => {
  using homes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  using runtimes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const home = join(homes.path, `verbatim-test-home-${deadPid()}-abcdef`);
  const runDir = runDirOf(runtimes.path, home);
  mkdirSync(home);
  mkdirSync(runDir);
  {
    using _held = heldLock(runDir);

    sweepStaleHomes(homes.path, runtimes.path);

    // The home waits with its runtime directory: its mode repair would run while the pause process stands.
    expect(existsSync(runDir)).toBe(true);
    expect(existsSync(home)).toBe(true);
  }

  sweepStaleHomes(homes.path, runtimes.path);

  expect(existsSync(runDir)).toBe(false);
  expect(existsSync(home)).toBe(false);
  expect(readdirSync(runtimes.path)).toEqual([]);
});

// A home records its runtime directory, so a sweep under another runtime parent (a launcher given another
// XDG_RUNTIME_DIR) still ends the pause process there before the home goes; without the record that sweep read the
// directory as absent and removed the home with the process alive.
test.skipIf(!PROCFS)(
  "the sweep under another runtime parent ends the pause process where the home's record says it is, then removes both",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), SWEEP_SCRATCH));
    using other = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const home = join(scratch.path, `verbatim-test-home-${deadPid()}-abcdef`);
    await using sleeper = await spawnNamed(scratch.path, home, "podman pause", "marked");
    plantPidFile(scratch.path, home, sleeper.pid);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, RUNTIME_DIRECTORY_FILE), `${runDirOf(scratch.path, home)}\n`);

    sweepStaleHomes(scratch.path, other.path);

    await expect.poll(() => isRunning(sleeper.pid), POLL).toBe(false);
    expect(existsSync(runDirOf(scratch.path, home))).toBe(false);
    expect(existsSync(home)).toBe(false);
  },
);

// A dead home whose recorded runtime parent is gone (the system's runtime parents go at logout) has nothing of the
// runtime to clean, so the sweep takes the home; a sweep deferring on the lock's ENOENT left it forever, silently.
test("the sweep takes a dead home whose recorded runtime parent is gone", () => {
  using homes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  using other = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const home = join(homes.path, `verbatim-test-home-${deadPid()}-abcdef`);
  mkdirSync(home);
  const gone = join(homes.path, "gone", basename(runDirOf(other.path, home)));
  writeFileSync(join(home, RUNTIME_DIRECTORY_FILE), `${gone}\n`);
  using write = spyOn(process.stderr, "write").mockReturnValue(true);

  sweepStaleHomes(homes.path, other.path);

  expect(existsSync(home)).toBe(false);
  expect(write).not.toHaveBeenCalled();
});

// A record that names no directory of this home's own, or none at all, is no ground to guess on: a derived or a
// borrowed directory had the sweep remove the home and leave the real one and its pause process behind, or remove a
// live run's directory; so the home is named with the record and kept, and the directory named is left alone.
const BAD_RECORDS = [
  ["names no directory (a launcher killed between truncating and flushing)", () => "  \n"],
  [
    "names another run's directory",
    // A live pid names the directory, so the sweep's own scan of the runtime root keeps it and only the record's
    // ownership check speaks.
    (other: string) => `${join(other, `vr-${process.pid}-fedcba`)}\n`,
  ],
] as const;

test.each(BAD_RECORDS)(
  "the sweep names and keeps a dead home whose runtime-directory record %s, the directory named untouched",
  (_what, record) => {
    using homes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    using other = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const home = join(homes.path, `verbatim-test-home-${deadPid()}-abcdef`);
    mkdirSync(home);
    const text = record(other.path);
    const named = text.trim();
    if (named !== "") mkdirSync(named);
    writeFileSync(join(home, RUNTIME_DIRECTORY_FILE), text);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(homes.path, other.path);

    expect(existsSync(home)).toBe(true);
    if (named !== "") expect(existsSync(named)).toBe(true);
    expect(write.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(
        new RegExp(
          `^stale home ${RegExp.escape(home)} left behind: .*names no runtime directory of this home.*\\n`,
        ),
      ),
    ]);
  },
);

// A pid is a name inside one PID namespace: a sweeper in another reads a foreign launcher's pause process as gone and
// would remove the directory with the pid file that names it, so the process would outlive every sweep. The
// directory records its launcher's namespace, and a sweeper from another leaves it to its own.
test.skipIf(!PROCFS)(
  "the sweep leaves a runtime directory another PID namespace's launcher made, its pause process with it",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), SWEEP_SCRATCH));
    const home = join(scratch.path, `verbatim-test-home-${deadPid()}-abcdef`);
    await using sleeper = await spawnNamed(scratch.path, home, "podman pause", "marked");
    plantPidFile(scratch.path, home, sleeper.pid);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(runDirOf(scratch.path, home), PID_NAMESPACE_FILE), "pid:[1]\n");

    sweepStaleHomes(scratch.path, scratch.path);

    expect(isRunning(sleeper.pid)).toBe(true);
    expect(existsSync(runDirOf(scratch.path, home))).toBe(true);
    expect(existsSync(home)).toBe(true);
  },
);

// The state letter of a process in /proc, "Z" for a zombie, or none when the process is gone.
function stateOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");

    return stat[stat.lastIndexOf(")") + 2];
  } catch {
    return undefined;
  }
}

// A launcher killed before its parent reaped it keeps its pid as a zombie, which kill(pid, 0) still reaches: a sweep
// judging the owner by that alone would keep its home and its pause process until the reap. The process's state
// decides.
//
// A child that exits at once under a parent that never reaps it: the shell forks it, prints its pid, and replaces
// itself with a sleeper, whose inherited children stay unwaited.
test.skipIf(!PROCFS)(
  "the sweep takes the home and runtime directory of a launcher left a zombie, ending its pause process",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), SWEEP_SCRATCH));
    await using parent = Bun.spawn(
      [
        "sh",
        "-c",
        '"$0" -e "" & echo $!; exec "$0" -e "await Bun.sleep(300_000)"',
        process.execPath,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore", killSignal: "SIGKILL" },
    );
    const printed = await parent.stdout.getReader().read();
    const zombie = Number.parseInt(new TextDecoder().decode(printed.value), 10);
    await expect.poll(() => stateOf(zombie), POLL).toBe("Z");
    expect(() => process.kill(zombie, 0)).not.toThrow();
    const home = join(scratch.path, `verbatim-test-home-${zombie}-abcdef`);
    mkdirSync(home);
    await using sleeper = await spawnNamed(scratch.path, home, "podman pause", "marked");
    plantPidFile(scratch.path, home, sleeper.pid);

    sweepStaleHomes(scratch.path, scratch.path);

    await expect.poll(() => isRunning(sleeper.pid), POLL).toBe(false);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(runDirOf(scratch.path, home))).toBe(false);
  },
);

// A runtime directory whose pid file names no pid is evidence the sweep keeps: the line names the directory, not a
// home that never stood.
test.skipIf(!PROCFS)(
  "a dead launcher's runtime directory whose pause pid file names no pid stays, named on stderr with its own path",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), SWEEP_SCRATCH));
    const home = join(scratch.path, `verbatim-test-home-${deadPid()}-abcdef`);
    const runDir = runDirOf(scratch.path, home);
    plantPidFile(scratch.path, home, 1);
    writeFileSync(join(runDir, PAUSE_PID), "not a pid\n");
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path, scratch.path);

    expect(write.mock.calls.map(([line]) => String(line))).toEqual([
      `stale runtime directory ${runDir} left behind: Error: ${PAUSE_PID} under ${runDir} names no pid: not a pid\n\n`,
    ]);
    expect(existsSync(join(runDir, PAUSE_PID))).toBe(true);
  },
);

// The probe's own podman run honored the runtime directory it was given: nothing of podman's fallback stands under
// the temp directory.
// Read apart from whether a pause process was kept, since a podman that fell back leaves its session there and the
// pid file the probe reads first elsewhere.
//
// A run that kept no pause process past a control that passed is a successful observation of none (a rootful
// podman) only when podman exited 0: a failed invocation (a rejected configuration) is reported with podman's last
// line instead of two silent skips.
// Under a control that refused, the skips name the refusal.
test.skipIf(LOCAL_PAUSE === undefined)(
  skipped(
    "the capability probe's podman run leaves nothing of podman's under the temp directory, and kept no pause process only by succeeding past the fence's control",
    LOCAL_PAUSE === undefined ? PODMAN_REFUSED : undefined,
  ),
  () => {
    expect(LOCAL_PAUSE?.fallback).toEqual([]);
    if (LOCAL_PAUSE !== undefined && !LOCAL_PAUSE.kept && PODMAN_REFUSED === undefined) {
      expect(LOCAL_PAUSE.exit, LOCAL_PAUSE.said).toBe(0);
    }
  },
);

// The host's own rootless podman, run by a test under the launcher, keys its pause process to the run's runtime
// directory, and the launcher ends it with the run; under a launcher that gives podman no runtime directory the
// process survives in the runner's temp home, blocking the removal of the worktree it was started in.
test.skipIf(PAUSE_SKIP !== undefined)(
  skipped("a run that reaches the host's podman leaves no pause process of it behind", PAUSE_SKIP),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [`./${UNIT_REPORT}`], {
      podman: "real",
      scale: String(CAP_SCALE),
    });
    const pause = run.reports[0]?.pause;
    using _ended = pauseEnded(pidOf(pause), "real");

    // Nothing of podman's under the test's temp directory: a launcher setting no XDG_RUNTIME_DIR has rootless podman
    // fall back to storage-run-<uid> there, which a test's own leftover census then reads.
    expect(run.reports[0]?.storageUnderTmp, run.stderr).toEqual([]);
    expect(pause, run.stderr).toEqual({
      exit: expect.any(Number),
      said: expect.any(String),
      pid: expect.any(Number),
      alive: true,
    });
    await expect
      .poll(() => {
        const pid = pidOf(pause);
        return pid !== undefined && isRunning(pid);
      }, POLL)
      .toBe(false);
    expect(run.code, run.stderr).toBe(0);
    expect(run.left).toEqual(run.kept);
    expect(run.runtimeLeft).toEqual([]);
  },
  PODMAN_CAP,
);

// The regression: a probe sharing a store with a later podman run had that run bring the probe's removed runtime
// directory back (podman's database restores the store's recorded temp and run roots, libpod/runtime.go
// mergeDBConfig); each run now names its own store and runtime directory (podman caches its storage driver check
// under the run root).
//
// The store the later run was given, opened under the driver named (containers/storage's `vfs-layers` directory in
// it), is the control that podman initialized it.
test.skipIf(PAUSE_SKIP !== undefined)(
  skipped(
    "the capability probe's runtime directory stays gone through a later podman run, each under the store it names",
    PAUSE_SKIP,
  ),
  () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const probe = probeLocalPause();
    using _gone = stagedPath(probe.runtime);
    const later = podmanInfoUnderOwnRuntime(root.path);

    expect(probe.kept).toBe(true);
    expect(later.kept).toBe(true);
    expect(existsSync(join(root.path, "store", "vfs-layers"))).toBe(true);
    expect(existsSync(probe.runtime)).toBe(false);
  },
  PODMAN_CAP,
);

// Root removes what no mode refuses, so it cannot see either sweep case.
test.skipIf(process.getuid?.() === 0).each(LOCKED_MODES)(
  "the sweep removes a dead launcher's home whose subdirectory has %s, which rmSync alone refuses, and says nothing",
  (_what, mode) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const home = staleHome(scratch.path, 1);
    using _locked = modeSet(join(home, LOCKED), mode);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path, scratch.path);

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

    sweepStaleHomes(scratch.path, scratch.path);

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

    sweepStaleHomes(scratch.path, scratch.path);

    expect(readdirSync(scratch.path)).toEqual(stays ? [entry] : []);
    const named = stays ? [`stale home ${home}`] : [];
    expect(write.mock.calls.map(([line]) => String(line))).toEqual(
      named.map((what) =>
        expect.stringMatching(new RegExp(`^${RegExp.escape(what)} left behind: .*EACCES.*\\n$`)),
      ),
    );
  },
);

// A dead launcher's runtime directory stands under the runtime root while its home is gone and the homes root is
// one this process may not write. The home's lock could not be made beside the home that was not there, and the
// sweep read the two as nothing to clean, leaving the runtime directory with no line on stderr. It goes under its
// own lock.
test.skipIf(process.getuid?.() === 0)(
  "a dead launcher's runtime directory whose home is gone goes under a homes root without the owner's write bit",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const homes = join(scratch.path, "homes");
    const runtime = join(scratch.path, "runtime");
    const runDir = runDirOf(runtime, join(homes, `verbatim-test-home-${deadPid()}-abcdef`));
    mkdirSync(homes);
    mkdirSync(runDir, { recursive: true });
    using _homes = modeSet(homes, 0o500);
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(homes, runtime);

    expect(readdirSync(runtime)).toEqual([]);
    expect(write.mock.calls).toEqual([]);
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
    using runtime = mkdtempDisposableSync(join(SHORT_ROOT, SHORT_PARENT_PREFIX));
    const reports = ["first", "second"].map((name) => join(scratch.path, `${name}.json`));
    const runs = reports.map((report) =>
      Bun.spawn(
        [process.execPath, join(scratch.path, LAUNCHER), `./${UNIT_REPORT}`],
        launcherOptions(scratch.path, path, report, runtime.path, {}),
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

// Two sweepers meet on one dead home: the one holding its lock is mid-removal, the runtime directory and the record
// gone already. The other reads nothing of the home; one that read the record first, and found none, derived a
// runtime directory under its own parent and locked beside it, a path that never stood.
//
// A directory's mtime moves with every entry made or removed in it, so the parent's unmoved mtime says no lock was
// made there; the control is a lock made and released under it, which moves the mtime off the planted time.
test("a sweeper meeting a dead home another sweeper holds leaves it unread, and makes no lock under its own runtime parent", () => {
  using homes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  using runtimes = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
  const home = join(homes.path, `verbatim-test-home-${deadPid()}-abcdef`);
  mkdirSync(home);
  using _holder = heldLock(home);
  const untouched = new Date("2020-01-01T00:00:00Z");
  utimesSync(runtimes.path, untouched, untouched);
  heldLock(join(runtimes.path, "control"))[Symbol.dispose]();
  expect(statSync(runtimes.path).mtime).not.toEqual(untouched);
  utimesSync(runtimes.path, untouched, untouched);
  using write = spyOn(process.stderr, "write").mockReturnValue(true);

  sweepStaleHomes(homes.path, runtimes.path);

  expect(statSync(runtimes.path).mtime).toEqual(untouched);
  expect(existsSync(home)).toBe(true);
  expect(write).not.toHaveBeenCalled();
});

// A sweep in another PID namespace reads every pid as gone, so the lock decides there: the one a launcher holds, by
// the library, or one touched inside the window.
// A launcher stopped from its terminal is alive by pid while its lock ages past the window, so the pid decides
// there. Only both gone remove a home.
//
// A fresh lock with no home beside it is a launcher between its lock and its mkdir, left alone; an old one is a kill
// between the two, swept like a home.
test.each(JUDGED_HOMES)(
  "%s: the sweep leaves a home whose lock is held or fresh, or whose pid is live, and removes one whose pid is gone and whose lock is old or absent, a lock with no home included",
  (_what, lock, stands, pid, stays) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const planted = plantHome(scratch.path, lock, stands, pid);
    using _hold = planted.hold;
    using write = spyOn(process.stderr, "write").mockReturnValue(true);

    sweepStaleHomes(scratch.path, scratch.path);

    expect(readdirSync(scratch.path).sort()).toEqual(stays ? planted.laid.sort() : []);
    expect(write).not.toHaveBeenCalled();
  },
);

test("checks.yml runs the unit tier as one job per group the launcher defines, so a harness added to the registry or a folder made a group gets its tests run in CI", () => {
  const workflow = parse(readFileSync(join(REPO_ROOT, CHECKS_WORKFLOW), "utf8")) as Workflow;

  expect(workflow.jobs.unit.strategy.matrix.group).toEqual([...GROUPS]);
});

test.each(SCALE_RUNS)(
  "%s: the report sees the scale the launcher resolved and whether the env file loaded, and the slow test's declared cap scales with it",
  (_route, flags, scale, code, report, timeout) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [...flags, `./${UNIT_REPORT}`, `./${SLOW_FILE}`], { scale });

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
  "%s: the report sees the host threads the run may use, the host's own divided by the lanes, and a file runs at most that many concurrent tests at once",
  (_route, lanes, threads, peak) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [`./${UNIT_REPORT}`, `./${CONCURRENT_FILE}`], { lanes });

    expect(run.code).toBe(0);
    expect(run.reports.map((entry) => entry.env.VERBATIM_THREADS)).toEqual([threads]);
    expect(readFileSync(join(scratch.path, PEAK_FILE), "utf8")).toBe(String(peak));
    expect(run.left).toEqual(run.kept);
  },
);

test.each(REFUSED_LANES)(
  "a lane count of %j is refused naming the variable and the value before the sweep, a home, or a test: tmp is as it was",
  (lanes) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-launcher-test-"));
    const run = launch(scratch.path, [`./${UNIT_REPORT}`], { lanes });

    expect(run.code).toBe(2);
    expect(run.stderr).toContain("VERBATIM_TEST_LANES");
    expect(run.stderr).toContain(JSON.stringify(lanes));
    expect(run.reports).toEqual([]);
    expect(run.left).toEqual(run.before);
  },
);
