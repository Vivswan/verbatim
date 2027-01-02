// Every test run goes through here, with HOME, the temp directory, and the XDG directories under a scratch directory
// removed when it ends.
// The unit tier's PATH is one scratch bin, so no unit test can reach a harness installed on the machine.
//
// A run killed outright never reaches its cleanup, so each run starts by sweeping the homes of runs that are gone:
// the launcher's pid gone, and the lock it held beside its home for the run's whole life takeable.
// A sweep in a PID namespace of its own reads every pid as gone; a lock refreshed within its window it still reads
// as held.
//
// The unit tier runs in CI as groups, one per prefix GROUP_PATH_PREFIXES names (a harness's folder, or one whose
// builds would hold the gate alone) and core for every other file.
// A group's files go to `bun test` as a list, so each file runs in exactly one group.
//
// VERBATIM_TEST_CAP_SCALE is read once here (tests/helpers/host/constants.ts, which refuses an invalid value) and the
// resolved scale goes to the test process under the same name, so an env file bun loads for that process cannot set
// another under the caps every test file declares.
//
// The test process gets the host threads its run may use under VERBATIM_THREADS, the library's own variable: the
// host's divided by the test runs the machine runs at once, VERBATIM_TEST_LANES in the launcher's own environment,
// one lane when unset.
//
// The test process runs at most that many of a file's concurrent tests at once (bun's --max-concurrency, 20 unset),
// and never more than the ceiling a fence's pool has by default: a concurrent build test fills the pool by itself,
// so one admitted past the pool's permits only waits on them while its own clock runs, and a file's whole block of
// them would read as the block's wall time on each.
//
// A build asking no concurrency sizes its sandbox pool from it, one pool per fence in each process that builds (the
// test process, each worker of --parallel, and by default each CLI or release binary a test spawns, which a test may
// clear it for), so each such process holds, per fence, the run's share of the host.
//
// XDG_RUNTIME_DIR is the run's too, a short directory under the system runtime directory, else /tmp, since a Unix
// socket path under it has 108 bytes.
// Rootless podman keys its pause process to it (CONTRIBUTING.md, the paragraphs after the launcher's), so the home
// goes only once that process, identified as podman's for this directory, has.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type { Subprocess } from "bun";
import { lockSync } from "proper-lockfile";
import which from "which";
import { HARNESSES } from "../src/harnesses/contract/harness/registry.ts";
import { socketPathLength } from "../src/harnesses/opencode/launch/launch.ts";
import { MOST_SANDBOXES, THREADS_VARIABLE } from "../src/profile/build/pool.ts";
import { RUNTIME_PREFIX, runtimeParent } from "../src/sandbox/process/home.ts";
import { messageOf } from "../src/shared/error.ts";
import { directoryStandsAt, resolvedDirectory } from "../src/shared/fs.ts";
import { integerOf } from "../src/shared/json.ts";
import { errorCode, isMissing } from "../src/shared/paths.ts";
import { isRunning, tempVariables } from "../src/shared/temp.ts";
import { CAP_SCALE, SCALE_VARIABLE } from "../tests/helpers/host/constants.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const LAUNCHER_MARK = "VERBATIM_TEST_LAUNCHER";
// The test runs this machine runs at once, which share its threads; the lane shell that wraps every run sets it.
const LANES_VARIABLE = "VERBATIM_TEST_LANES";
const TIER_MARK = "VERBATIM_TEST_TIER";
// bun's bound on the concurrent tests a file runs at once: the run's thread budget, at most a default pool's ceiling.
const CONCURRENCY_FLAG = "--max-concurrency";
const UNIT_COMMAND = ["bun", "test"];
const E2E_COMMAND = ["bun", "--config=bunfig.e2e.toml", "test"];
// The fences' own tools among them: unshare's placement prelude runs mkdir, mount, dirname, umount, and rmdir
// through the same PATH, so a host that can mount shows it in the unit tier. mkfifo makes the FIFO destination
// the staged write's tests hand to a reader. taskset pins the CLI to one host thread for the one-permit build.
const UNIT_TOOLS = [
  "node",
  "git",
  "sh",
  "ip",
  "unshare",
  "bwrap",
  "docker",
  "podman",
  "mkdir",
  "mount",
  "dirname",
  "umount",
  "rmdir",
  "mkfifo",
  "taskset",
];
const HOME_PREFIX = "verbatim-test-home-";
// A run's runtime directory under the runtime root, by the home's own pid and draw, short since a Unix socket path
// under it has 108 bytes: the sandbox's own directory, named by its prefix and mkdtemp's six characters, and a
// harness's socket stand under it. Podman's pause pid file sits in the tmpdir podman(1) gives rootless.
const RUN_PREFIX = "vr-";
const SAMPLE_SANDBOX_RUNTIME = `${RUNTIME_PREFIX}XXXXXX`;
const PAUSE_PID = join("libpod", "tmp", "pause.pid");
/** The file under a runtime directory naming the PID namespace of the launcher that made it (namespaces(7)): a pid podman wrote there means nothing in another, so only a sweeper of the same namespace judges it. */
export const PID_NAMESPACE_FILE = "pid-namespace";
/** The file under a home naming the runtime directory its launcher made, so a sweep under another runtime parent finds it. */
export const RUNTIME_DIRECTORY_FILE = "runtime-directory";
// Where a rootless container store sits under a home, by the XDG_DATA_HOME the launcher gives it; its entries
// belong to subordinate ids.
const STORE_UNDER_HOME = join(".local", "share", "containers", "storage");
// The environment entry podman gives its pause process; a dead run's file may name another process by the sweep.
const PAUSE_MARK = "_PODMAN_PAUSE=1";
// This launcher's PID namespace, as the kernel names it; none where /proc does not stand, where no namespaces part
// the pids either.
const PID_NAMESPACE = pidNamespace();
const RUNTIME_DIR_KEY = "XDG_RUNTIME_DIR=";
// How long a killed pause process gets to go, polled, before the file it is named in is kept as evidence.
const END_WAIT_MS = 2_000;
const END_POLL_MS = 10;

// A home's name: the prefix, the owning launcher's pid, a dash, and the six hex characters drawn at the launch.
const HOME_NAME = new RegExp(`^${HOME_PREFIX}[1-9]\\d*-[0-9a-f]{6}$`);
const RUN_NAME = new RegExp(`^${RUN_PREFIX}[1-9]\\d*-[0-9a-f]{6}$`);

// proper-lockfile's default lock path is the locked path with this suffix, so a home's lock stands beside it.
const LOCK_SUFFIX = ".lock";

// The hold on a home for its run, its window wide enough for a launcher starved of its event loop under load.
const HOME_LOCK = { realpath: false, stale: 60_000, update: 15_000 };

// Why a home stays while its runtime directory does, in the sweep's line and the run's own.
const RUNTIME_STAYS = "its runtime directory stays";

const SEPARATOR = Buffer.from(sep);
const GROUP_FLAG = "--group";
const TESTS_FOLDER = "tests";
const E2E_FOLDER = "tests/e2e/";
const HARNESS_FOLDERS = "tests/harnesses/";
const CORE_GROUP = "core";
const EXAMPLE = "example";

/** The shipped plug-ins' names, sorted: the registry's less the example, each the unit tier's group of its own. */
export const HARNESS_GROUPS: readonly string[] = HARNESSES.map((plugin) => plugin.name)
  .filter((name) => name !== EXAMPLE)
  .sort();

/** Folders under tests/ run as their own unit group: each one's example-harness builds outlast the rest of core together. */
export const FOLDER_GROUPS: readonly string[] = ["cli", "profile"];

/** Every name bun's test discovery treats as a test file, under the folder a scan is rooted at. */
export const TEST_FILES = new Bun.Glob(
  "**/*{.test,_test,.spec,_spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}",
);

/** Each group's path prefix, relative to the repository root: a group runs the files under it. */
const GROUP_PATH_PREFIXES: ReadonlyMap<string, string> = new Map([
  ...FOLDER_GROUPS.map((name) => [name, `${TESTS_FOLDER}/${name}/`] as const),
  ...HARNESS_GROUPS.map((name) => [name, `${HARNESS_FOLDERS}${name}/`] as const),
]);

/** The unit tier's groups: core, the folder groups, then one per harness the registry names (the example's are core's). */
export const GROUPS: readonly string[] = [CORE_GROUP, ...GROUP_PATH_PREFIXES.keys()];

// What a sweep did with a dead launcher's runtime directory, and with a lock it could not take: gone (by this
// sweeper's hand, or nothing stood there to begin with), deferred to another (a sweeper holding its lock or
// removing it now, or a launcher of another PID namespace), or failed, named on stderr.
type SweepOutcome = "gone" | "deferred" | "failed";

/** One launch: the command and its arguments, the tier's environment, and the unit group whose files it runs. */
interface Run {
  readonly command: readonly string[];
  readonly args: readonly string[];
  readonly tier: "unit" | "release";
  readonly group: string | undefined;
}

/** The unit tier's test files as bunfig.toml discovers them, relative to the repository root, in code-unit order. */
function unitTestFiles(): string[] {
  return [...TEST_FILES.scanSync({ cwd: join(REPO_ROOT, TESTS_FOLDER) })]
    .map((file) => `${TESTS_FOLDER}/${file}`)
    .filter((file) => !file.startsWith(E2E_FOLDER))
    .sort();
}

/** The group a unit test file runs in: the group whose folder holds it, else core. */
function groupOf(file: string): string {
  for (const [group, prefix] of GROUP_PATH_PREFIXES) {
    if (file.startsWith(prefix)) return group;
  }

  return CORE_GROUP;
}

// A refusal is one line and no stack, since the message says what the argument may be.
function refuse(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** The run of one unit group, the name checked against GROUPS; any other is refused with the list. */
function groupRun(group: string, args: readonly string[]): Run {
  if (!GROUPS.includes(group)) {
    refuse(`${GROUP_FLAG} takes one of ${GROUPS.join(", ")}, not ${JSON.stringify(group)}`);
  }

  return { command: UNIT_COMMAND, args, tier: "unit", group };
}

/** A unit run: `--group <name>` or `--group=<name>` first selects a group, and the rest goes to `bun test`. */
function unitRun(argv: readonly string[]): Run {
  const [first = "", second = ""] = argv;
  if (first === GROUP_FLAG) return groupRun(second, argv.slice(2));
  if (first.startsWith(`${GROUP_FLAG}=`)) {
    return groupRun(first.slice(GROUP_FLAG.length + 1), argv.slice(1));
  }

  return { command: UNIT_COMMAND, args: argv, tier: "unit", group: undefined };
}

function e2eRun(args: readonly string[]): Run {
  return { command: E2E_COMMAND, args, tier: "release", group: undefined };
}

// A group's files reach `bun test` as a list in the scratch home, so bun itself refuses an empty group and a filter
// beside the list, while a `./path` argument still adds its file.
function groupArgs(group: string, home: string): string[] {
  const list = join(home, "test-files");
  const files = unitTestFiles().filter((file) => groupOf(file) === group);
  writeFileSync(list, files.map((file) => `${file}\n`).join(""));

  return [`--files-from=${list}`];
}

// The kernel's name for this process's PID namespace, `pid:[<inode>]` (namespaces(7)); none without /proc.
function pidNamespace(): string | undefined {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch (error) {
    if (isMissing(error)) return undefined;

    throw error;
  }
}

/** The lock beside `path`, a home or a runtime directory, held until disposed; throws ELOCKED when another launcher holds it fresh. */
function held(path: string): Disposable {
  const release = lockSync(path, HOME_LOCK);

  return { [Symbol.dispose]: release };
}

/** The runtime directory of the home at `home`, under `runtimeRoot`: named by the home's own pid and draw. */
export function runDirOf(runtimeRoot: string, home: string): string {
  return join(runtimeRoot, `${RUN_PREFIX}${basename(home).slice(HOME_PREFIX.length)}`);
}

// The home names the directories under root spell, each directory's or lock's name matching `pattern`, read as
// `home` says.
function listedHomes(root: string, pattern: RegExp, home: (name: string) => string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      entry.name.endsWith(LOCK_SUFFIX) ? entry.name.slice(0, -LOCK_SUFFIX.length) : entry.name,
    )
    .filter((name) => pattern.test(name))
    .map(home);
}

// The homes under root whose owners read as gone, named once each whether the home, its lock, its runtime
// directory under runtimeRoot, or any of them stand there. A pid reused by an unrelated process keeps that one home
// until the run after it.
function staleHomes(root: string, runtimeRoot: string): string[] {
  const names = new Set([
    ...listedHomes(root, HOME_NAME, (name) => name),
    ...listedHomes(
      runtimeRoot,
      RUN_NAME,
      (name) => `${HOME_PREFIX}${name.slice(RUN_PREFIX.length)}`,
    ),
  ]);

  // A launcher its parent has not reaped keeps its pid as a zombie, which a signal still reaches: isRunning reads
  // the state, and keeps a live process of another user (EPERM) as running.
  return [...names]
    .filter((name) => !isRunning(Number.parseInt(name.slice(HOME_PREFIX.length), 10)))
    .map((name) => join(root, name));
}

// Whether the launcher that made `runDir` shared this one's PID namespace, by the identity it wrote there: a pid in
// podman's file is read only then. A directory without the file was abandoned before anything ran under it.
function namespaceOwns(runDir: string): boolean {
  let written: string;
  try {
    written = readFileSync(join(runDir, PID_NAMESPACE_FILE), "utf8");
  } catch (error) {
    if (isMissing(error)) return true;

    throw error;
  }

  return written.trim() === PID_NAMESPACE;
}

// The pid a runtime directory's pause pid file names, or none when there is no file; a file that names no pid is
// reported.
function pausePid(runDir: string): number | undefined {
  let text: string;
  try {
    text = readFileSync(join(runDir, PAUSE_PID), "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;

    throw error;
  }

  const written = text.trim();
  if (!/^[1-9]\d*$/.test(written))
    throw new Error(`${PAUSE_PID} under ${runDir} names no pid: ${text}`);

  return Number(written);
}

// Whether a running process is podman's pause process for the runtime directory whose pid file named it: podman's
// marker in its environment, and the directory there when the environment still carries one (newer podman clears it
// to the marker alone, and the file's place under the directory binds).
//
// Each is compared as bytes, latin1 text standing for them, since a path may spell outside UTF-8.
// An environment that cannot be read is thrown: a process that is not identified is never signalled.
function isPauseOf(pid: number, runDir: string): boolean {
  const environment = readFileSync(`/proc/${pid}/environ`, "latin1").split("\0");
  if (!environment.includes(PAUSE_MARK)) return false;

  const directory = environment.find((entry) => entry.startsWith(RUNTIME_DIR_KEY));
  if (directory === undefined) return true;

  return directory === Buffer.from(`${RUNTIME_DIR_KEY}${runDir}`).toString("latin1");
}

// SIGKILL, then the process gone before the caller goes on; one still there past the wait is reported.
function endProcess(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (errorCode(error) === "ESRCH") return;

    throw error;
  }

  const deadline = Date.now() + END_WAIT_MS;
  while (isRunning(pid)) {
    if (Date.now() >= deadline) throw new Error(`pause process ${pid} still runs after SIGKILL`);

    Bun.sleepSync(END_POLL_MS);
  }
}

// Ends the pause process a runtime directory's pid file names, once it is identified as podman's for that
// directory, and removes the file after it is gone. A pid no longer running has nothing to end; a process that is
// another's is left, its file with it; one that cannot be read or ended is thrown, the file kept as evidence.
function stopPauseProcess(runDir: string): void {
  const pid = pausePid(runDir);
  if (pid === undefined || !isRunning(pid)) return;

  if (!isPauseOf(pid, runDir)) return;

  endProcess(pid);
  rmSync(join(runDir, PAUSE_PID), { force: true });
}

/**
 * Every directory under `dir` given u+rwx on the way down, each before it is read, since rmSync refuses a directory
 * without the owner's write or execute bit (a read-only-sandbox test that died mid-run leaves one). No link under
 * `dir` is followed. Names stay the bytes the kernel has: one outside UTF-8 read as text is another name, of a path
 * that is not there.
 */
export function makeRemovable(dir: Buffer): void {
  // Not rimraf, whose POSIX removal changes no mode, nor chmodr, which reads a directory before it changes its mode:
  // each throws EACCES on a mode-000 subdirectory.
  chmodSync(dir, 0o700);
  for (const name of readdirSync(dir, { encoding: "buffer" })) {
    const path = Buffer.concat([dir, SEPARATOR, name]);
    if (lstatSync(path).isDirectory()) makeRemovable(path);
  }
}

// Whether a home is there: ENOENT alone says it is not. A lookup refused for another reason (a parent without the
// owner's search bit) says nothing, and the home's own error stands; existsSync would answer false to both.
function isThere(home: string): boolean {
  try {
    return lstatSync(home, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

// The line for a directory that stays, with its error; a home holding a rootless container store (one a release
// build pulled the image into) has entries podman's subordinate ids own, so the line names what removes them.
function leftBehind(what: string, dir: string, error: unknown): string {
  const store = directoryStandsAt(join(dir, STORE_UNDER_HOME))
    ? "; the container store under it is podman's, which `podman unshare rm -rf` removes"
    : "";

  return `${what} ${dir} left behind: ${String(error)}${store}\n`;
}

// Removes the directory, naming it on stderr when it stays.
function removed(what: string, dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    process.stderr.write(leftBehind(what, dir, error));
  }
}

// What a failure at `path`'s lock, or under it, means.
//   ELOCKED                               -> deferred: a live launcher's lock, fresh where its pid read as gone
//   the path and its lock both gone       -> gone: nothing to clean, or another sweeper took it all
//   ENOENT, the path or its lock standing -> deferred: another launcher sweeps it now, naming what it leaves
//   anything else                         -> failed: this sweeper's own, to be named
function failureAt(error: unknown, path: string): SweepOutcome {
  const code = errorCode(error);
  if (code === "ELOCKED") return "deferred";
  if (!isThere(path) && !isThere(`${path}${LOCK_SUFFIX}`)) return "gone";
  if (code === "ENOENT") return "deferred";

  return "failed";
}

// The runtime directory of the home at `home`: the one its launcher recorded there, when the record is readable,
// absolute, and this home's own by pid and draw (only its parent may differ).
// None recorded derives it under `runtimeRoot`: a home killed before the record, or a runtime directory listed
// without its home.
//
// Any other record is thrown, for the home to be named and kept: a guess would leave the real directory and its
// pause process behind, and another run's directory is not this home's to remove.
function recordedRunDir(home: string, runtimeRoot: string): string {
  let text: string;
  try {
    text = readFileSync(join(home, RUNTIME_DIRECTORY_FILE), "utf8");
  } catch (error) {
    if (isMissing(error)) return runDirOf(runtimeRoot, home);

    throw error;
  }

  const recorded = text.trim();
  if (!isAbsolute(recorded) || basename(recorded) !== basename(runDirOf(runtimeRoot, home))) {
    throw new Error(
      `${RUNTIME_DIRECTORY_FILE} names no runtime directory of this home: ${JSON.stringify(text)}`,
    );
  }

  return recorded;
}

// A dead launcher's runtime directory: under its lock, its pause process ends and the directory goes, when the
// launcher shared this PID namespace. A lock that cannot be made beside a directory that is not there is nothing
// to clean; one another sweeper holds, or a directory gone under it, is that sweeper's.
function removeStaleRuntime(runDir: string): SweepOutcome {
  try {
    using _held = held(runDir);
    if (!isThere(runDir)) return "gone";
    if (!namespaceOwns(runDir)) return "deferred";

    stopPauseProcess(runDir);
    removed("stale runtime directory", runDir);

    return isThere(runDir) ? "failed" : "gone";
  } catch (error) {
    const outcome = failureAt(error, runDir);
    if (outcome === "failed") {
      process.stderr.write(leftBehind("stale runtime directory", runDir, error));
    }

    return outcome;
  }
}

// A dead launcher's run, under the home's lock from the record's read to the home's removal: the runtime directory
// first (the one the home records, else the one under `runtimeRoot`), its pause process ended, then every mode
// under the home repaired and the home removed.
//
// The lock comes before the read: a record read outside it may be one another sweeper unlinked meanwhile, whose
// absence derives a directory under this sweeper's own runtime parent and locks beside a path that never stood.
//
// While the runtime directory stays, the home is named on stderr and left untouched with its record, since its
// repair would run with the pause process standing; one that is another sweeper's waits for that sweeper.
// A lock with no home beside it is a launcher killed between the two; the release takes it.
// A lock that cannot be made beside a home that is not there (a homes root this process may not write) leaves
// the runtime directory listed without its home to its own lock; a failure past the lock never sweeps a runtime
// directory guessed under this sweeper's own parent, since the home's record, not the guess, names the real one.
function removeStaleRun(home: string, runtimeRoot: string): void {
  let release: Disposable;
  try {
    release = held(home);
  } catch (error) {
    const outcome = failureAt(error, home);
    if (outcome === "deferred") return;
    if (outcome === "failed") {
      process.stderr.write(leftBehind("stale home", home, error));

      return;
    }

    removeStaleRuntime(runDirOf(runtimeRoot, home));

    return;
  }

  try {
    using _held = release;
    const runtime = removeStaleRuntime(recordedRunDir(home, runtimeRoot));
    if (runtime === "deferred" || !isThere(home)) return;
    if (runtime === "failed") {
      process.stderr.write(leftBehind("stale home", home, RUNTIME_STAYS));

      return;
    }

    makeRemovable(Buffer.from(home));
    removed("stale home", home);
  } catch (error) {
    if (failureAt(error, home) !== "failed") return;

    process.stderr.write(leftBehind("stale home", home, error));
  }
}

/**
 * Removes every home under `root` whose launcher is gone, and its runtime directory before it, each under the home's
 * lock; a home whose lock another sweeper holds is that sweeper's and is left unread, and whatever stays is named on
 * stderr with its error. A runtime directory listed without its home, where no lock can be made beside the home
 * that is not there, goes under its own lock.
 */
export function sweepStaleHomes(root: string, runtimeRoot: string): void {
  for (const home of staleHomes(root, runtimeRoot)) removeStaleRun(home, runtimeRoot);
}

// The home at `path`; on dispose the pause process keyed to `runDir` ends, that directory goes, then the home, and
// whichever stays is named on stderr and left for the next sweep.
// The home goes last: while the runtime directory stays, the home keeps the record a sweep under another runtime
// parent finds the directory by.
//
// Not mkdtemp, which names a home only once it stands: the lock is taken on the name first, so no sweep reads a
// home without its lock.
function madeHome(path: string, runDir: string): Disposable {
  mkdirSync(path, { mode: 0o700 });

  return {
    [Symbol.dispose]: () => {
      try {
        stopPauseProcess(runDir);
      } catch (error) {
        process.stderr.write(leftBehind("home", path, error));

        return;
      }

      removed("runtime directory", runDir);
      if (isThere(runDir)) {
        process.stderr.write(leftBehind("home", path, RUNTIME_STAYS));

        return;
      }

      removed("home", path);
    },
  };
}

/** The unit tier's whole PATH: one scratch bin holding the running bun and the UNIT_TOOLS found on the host. */
function unitPath(home: string): string {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "bun"));
  for (const tool of UNIT_TOOLS) {
    const found = which.sync(tool, { nothrow: true });
    if (found !== null) symlinkSync(resolve(found), join(bin, tool));
  }
  return bin;
}

/** The host threads this run may use: the host's own divided by the lanes, one lane when the variable is unset, never under 1; an empty or other invalid lane count refuses the run naming it. */
function threadBudget(): number {
  const raw = process.env[LANES_VARIABLE];
  if (raw === undefined) return availableParallelism();
  const lanes = integerOf(raw);
  if (lanes === undefined || lanes < 1) {
    refuse(
      `${LANES_VARIABLE} is the test runs this machine runs at once and must be a whole number of 1 or more, not ${JSON.stringify(raw)}`,
    );
  }

  return Math.max(1, Math.floor(availableParallelism() / lanes));
}

function launcherEnv(
  home: string,
  runDir: string,
  tier: "unit" | "release",
  threads: number,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }

  const tmp = join(home, "tmp");
  mkdirSync(tmp);
  // The runtime directory the user's own, as XDG asks; made here, under the home's disposable, as tmp is, and named
  // with this launcher's PID namespace before anything runs under it.
  mkdirSync(runDir, { mode: 0o700 });
  if (PID_NAMESPACE !== undefined)
    writeFileSync(join(runDir, PID_NAMESPACE_FILE), `${PID_NAMESPACE}\n`);
  writeFileSync(join(home, RUNTIME_DIRECTORY_FILE), `${runDir}\n`);

  return Object.assign(env, {
    HOME: home,
    ...tempVariables(tmp),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_RUNTIME_DIR: runDir,
    PATH: tier === "unit" ? unitPath(home) : (process.env.PATH ?? ""),
    [LAUNCHER_MARK]: "1",
    [TIER_MARK]: tier,
    // The scale and the thread budget as resolved here win over any env file bun loads for the test process.
    [SCALE_VARIABLE]: String(CAP_SCALE),
    [THREADS_VARIABLE]: String(threads),
  });
}

// A directory as the kernel resolves it, the directory podman works under: it resolves the runtime directory's
// links before containers/storage expands a `$name` in the run and graph roots it derives (types/utils.go, as
// vendored at 5.4.2; upstream expands only the roots storage.conf configures); a resolved name outside UTF-8 has no
// text for the paths built under it.
function resolvedDir(given: string, variable: string): string {
  try {
    return resolvedDirectory(given, `set ${variable} to a directory whose resolved path is UTF-8`);
  } catch (error) {
    return refuse(`the ${variable} directory cannot be used: ${messageOf(error)}`);
  }
}

async function runTests(run: Run, threads: number): Promise<number> {
  // A home or runtime directory under a resolved path that spells `$` would have podman write outside it; the paths
  // are UTF-8, so the one byte `$` is read exactly. The runtime root is the system runtime directory, else /tmp, as
  // the sandbox picks it, else the temp root, and the run's directory under it must leave a socket path its room.
  const root = resolvedDir(tmpdir(), "TMPDIR");
  const runtimeRoot = resolvedDir(runtimeParent() ?? root, "XDG_RUNTIME_DIR");
  for (const [what, dir] of [
    ["temp", root],
    ["runtime", runtimeRoot],
  ] as const) {
    if (dir.includes("$")) {
      refuse(
        `the ${what} directory ${dir} spells $, which podman's storage expands; set TMPDIR and XDG_RUNTIME_DIR to paths without it`,
      );
    }
  }

  const home = join(root, `${HOME_PREFIX}${process.pid}-${randomBytes(3).toString("hex")}`);
  const runDir = runDirOf(runtimeRoot, home);
  const { length, limit } = socketPathLength(join(runDir, SAMPLE_SANDBOX_RUNTIME));
  if (length > limit) {
    refuse(
      `the runtime directory ${runDir} leaves a socket path of ${length} bytes, past the ${limit} a Unix socket path holds; set XDG_RUNTIME_DIR to a shorter directory`,
    );
  }

  sweepStaleHomes(root, runtimeRoot);
  using _held = held(home);
  using _heldRun = held(runDir);
  using _made = madeHome(home, runDir);
  const files = run.group === undefined ? [] : groupArgs(run.group, home);
  let child: Subprocess | undefined;
  const forward = (signal: NodeJS.Signals): void => {
    child?.kill(signal);
  };

  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    const concurrency = Math.min(threads, MOST_SANDBOXES);
    child = Bun.spawn(
      [...run.command, `${CONCURRENCY_FLAG}=${concurrency}`, ...run.args, ...files],
      {
        cwd: REPO_ROOT,
        env: launcherEnv(home, runDir, run.tier, threads),
        stdio: ["inherit", "inherit", "inherit"],
      },
    );
    return await child.exited;
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const run = argv[0] === "--e2e" ? e2eRun(argv.slice(1)) : unitRun(argv);
  const threads = threadBudget();

  process.exit(await runTests(run, threads));
}
