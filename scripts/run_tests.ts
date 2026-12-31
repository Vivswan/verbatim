// Every test run goes through here, with HOME, the temp directory, and the XDG directories under a scratch directory
// removed when it ends.
// The unit tier's PATH is one scratch bin, so no unit test can reach a harness installed on the machine.
// A run killed outright never reaches its cleanup, so each run starts by sweeping the homes of runs that are gone:
// the launcher's pid gone, and the lock it held beside its home for the run's whole life takeable. A sweep in a PID
// namespace of its own reads every pid as gone; a lock refreshed within its window it still reads as held.
// The unit tier runs in CI as groups, one per prefix GROUP_PATH_PREFIXES names (a harness's folder, or one whose builds
// would hold the gate alone) and core for every other file; a group's files go to `bun test` as a list, so each file
// runs in exactly one group.
// Under VERBATIM_TEST_CAP_SCALE, bun's default per-test cap is raised by the same scale as the files' own caps. The
// variable is read once here (tests/helpers/host/constants.ts, which refuses an invalid value) and the resolved scale
// goes to the test process under the same name, so an env file bun loads for that process cannot split the two.
// The test process gets the host threads its run may use under VERBATIM_THREADS, the library's own variable: the
// host's divided by the test runs the machine runs at once, VERBATIM_TEST_LANES in the launcher's own environment,
// one lane when unset. A build asking no concurrency sizes its sandbox pool from it, one pool per fence in each
// process that builds (the test process, each worker of --parallel, and by default each CLI or release binary a
// test spawns, which a test may clear it for), so each such process holds, per fence, the run's share of the host.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { Subprocess } from "bun";
import { lockSync } from "proper-lockfile";
import which from "which";
import { HARNESSES } from "../src/harnesses/contract/harness/registry.ts";
import { THREADS_VARIABLE } from "../src/profile/build/build.ts";
import { integerOf } from "../src/shared/json.ts";
import { CAP_SCALE, SCALE_VARIABLE, scaled } from "../tests/helpers/host/constants.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const LAUNCHER_MARK = "VERBATIM_TEST_LAUNCHER";
// The test runs this machine runs at once, which share its threads; the lane shell that wraps every run sets it.
const LANES_VARIABLE = "VERBATIM_TEST_LANES";
const TIER_MARK = "VERBATIM_TEST_TIER";
const UNIT_COMMAND = ["bun", "test"];
const E2E_COMMAND = ["bun", "--config=bunfig.e2e.toml", "test"];
// bun's own per-test cap, which --timeout replaces for the files that set none; a file's setDefaultTimeout wins over both.
const BUN_DEFAULT_TIMEOUT = 5_000;
// At 1 bun keeps its own default.
const TIMEOUT_ARGS: readonly string[] =
  CAP_SCALE === 1 ? [] : ["--timeout", String(scaled(BUN_DEFAULT_TIMEOUT))];
// The fences' own tools among them: unshare's placement prelude runs mkdir, mount, dirname, mountpoint, umount, and
// rmdir through the same PATH, so a host that can mount shows it in the unit tier. mkfifo makes the FIFO destination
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
  "mountpoint",
  "umount",
  "rmdir",
  "mkfifo",
  "taskset",
];
const HOME_PREFIX = "verbatim-test-home-";

// A home's name: the prefix, the owning launcher's pid, a dash, and the six hex characters drawn at the launch.
const HOME_NAME = new RegExp(`^${HOME_PREFIX}[1-9]\\d*-[0-9a-f]{6}$`);

// proper-lockfile's default lock path is the locked path with this suffix, so a home's lock stands beside it.
const LOCK_SUFFIX = ".lock";

// The hold on a home for its run, its window wide enough for a launcher starved of its event loop under load.
const HOME_LOCK = { realpath: false, stale: 60_000, update: 15_000 };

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

// Only ESRCH says the owner is gone: EPERM is a live process of another user, and any other answer keeps the home.
function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The lock on `home`, held until disposed; throws ELOCKED when another launcher holds it fresh. */
function heldHome(home: string): Disposable {
  const release = lockSync(home, HOME_LOCK);

  return { [Symbol.dispose]: release };
}

// The homes under root whose owners read as gone, named once each whether the home, its lock, or both stand there.
// A pid reused by an unrelated process keeps that one home until the run after it.
function staleHomes(root: string): string[] {
  const homes = new Set<string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const name = entry.name;
    const home = name.endsWith(LOCK_SUFFIX) ? name.slice(0, -LOCK_SUFFIX.length) : name;
    if (!HOME_NAME.test(home) || !entry.isDirectory()) continue;
    if (isGone(Number.parseInt(home.slice(HOME_PREFIX.length), 10))) homes.add(join(root, home));
  }

  return [...homes];
}

// rmSync refuses a directory that lost its owner's write or execute bit (a read-only-sandbox test that died
// mid-run leaves one), so every directory under a stale home gets u+rwx on the way down, each before it is read.
// Names stay the bytes the kernel has: one outside UTF-8 read as text is another name, of a path that is not there.
// Not rimraf, whose POSIX removal changes no mode, nor chmodr, which reads a directory before it changes its mode:
// each throws EACCES on a mode-000 subdirectory.
function makeRemovable(dir: Buffer): void {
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

// A home that will not go is named on stderr and left, a lone lock the same, and the run goes on. ELOCKED is a live
// launcher's lock, held fresh where its pid read as gone, and nothing is said. ENOENT under a home this launcher
// listed, or a home and its lock both gone by the time the error is read, is another launcher sweeping the same
// home at once: that one names what it leaves. A lock with no home beside it is a launcher killed between the two;
// the release takes it.
function removeStaleHome(home: string): void {
  try {
    using _held = heldHome(home);
    if (!isThere(home)) return;
    makeRemovable(Buffer.from(home));
    rmSync(home, { recursive: true, force: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const gone = !isThere(home) && !isThere(`${home}${LOCK_SUFFIX}`);
    if (code === "ELOCKED" || code === "ENOENT" || gone) return;

    process.stderr.write(`stale home ${home} left behind: ${String(error)}\n`);
  }
}

/** Removes every home under `root` whose launcher is gone; one that stays is named on stderr with its error. */
export function sweepStaleHomes(root: string): void {
  for (const home of staleHomes(root)) removeStaleHome(home);
}

// The home at `path`, removed on dispose. Not mkdtemp, which names a home only once it stands: the lock is taken on
// the name first, so no sweep reads a home without its lock.
function madeHome(path: string): Disposable {
  mkdirSync(path, { mode: 0o700 });

  return { [Symbol.dispose]: () => rmSync(path, { recursive: true, force: true }) };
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
  tier: "unit" | "release",
  threads: number,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }

  const tmp = join(home, "tmp");
  mkdirSync(tmp);

  return Object.assign(env, {
    HOME: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    PATH: tier === "unit" ? unitPath(home) : (process.env.PATH ?? ""),
    [LAUNCHER_MARK]: "1",
    [TIER_MARK]: tier,
    // The scale and the thread budget as resolved here win over any env file bun loads for the test process.
    [SCALE_VARIABLE]: String(CAP_SCALE),
    [THREADS_VARIABLE]: String(threads),
  });
}

async function runTests(run: Run, threads: number): Promise<number> {
  sweepStaleHomes(tmpdir());
  const home = join(tmpdir(), `${HOME_PREFIX}${process.pid}-${randomBytes(3).toString("hex")}`);
  using _held = heldHome(home);
  using _made = madeHome(home);
  const files = run.group === undefined ? [] : groupArgs(run.group, home);
  let child: Subprocess | undefined;
  const forward = (signal: NodeJS.Signals): void => {
    child?.kill(signal);
  };

  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    child = Bun.spawn([...run.command, ...TIMEOUT_ARGS, ...run.args, ...files], {
      cwd: REPO_ROOT,
      env: launcherEnv(home, run.tier, threads),
      stdio: ["inherit", "inherit", "inherit"],
    });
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
