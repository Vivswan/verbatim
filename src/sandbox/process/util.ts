// What every sandbox module spawns with and resolves scripts by: a spawn that collects both streams and the exit
// code, the environment a git reading of a tree runs under, the package root, the sandbox's own scripts and the
// shipped copy of any script, which is dist/ in the published package and src/ on a checkout, the first or the
// last line of a stream for a diagnostic, and the lock a process waits for on a folder another process holds.

import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execa, execaSync, type Result, type SyncResult } from "execa";
import pRetry from "p-retry";
import { packageDirectorySync } from "package-directory";
import type { LockOptions } from "proper-lockfile";
import { within } from "../../shared/fs.ts";
import { rootWriter, stopGroup } from "../../shared/temp.ts";

// Where this module runs: src/sandbox/process/ on a checkout, or the directory of the dist/ bundle it was inlined into.
const HERE = realpathSync(dirname(fileURLToPath(import.meta.url)));

// How git separates the paths it prints, one per line.
const LINE_END = /\r?\n/;
/** The arguments of the one git reading of a tree's directories: git's own directory, the repository's common one, and the work tree's top level. */
export const GIT_DIRECTORIES_ARGS = [
  "rev-parse",
  "--git-dir",
  "--git-common-dir",
  "--show-toplevel",
] as const;
// An exit code or a signal is an outcome, never a throw, and the caller's env is the whole environment.
const COLLECT_OPTIONS = {
  extendEnv: false,
  stdin: "ignore",
  stripFinalNewline: false,
  maxBuffer: Number.POSITIVE_INFINITY,
  reject: false,
} as const;

/** The two files a fenced program speaks through: what it reads its input from, and what it writes its result as. */
export interface ProgramFiles<Input, Result> {
  readonly input: { read(text: string): Input | undefined };
  readonly result: { write(record: Result): string };
}

/**
 * A shipped program's main, the file protocol both fenced programs speak: the input file read through the program's
 * input codec, `run` applied, the result written through its result codec, and exit 1 with the failure on stderr
 * where the outcome is not `ran`.
 *
 * @throws {Error} the two paths are not both given, or the input file is not the program's input
 */
export async function answerFiles<
  Input,
  Result extends
    | { readonly outcome: "ran" }
    | { readonly outcome: string; readonly failure: string },
>(
  script: string,
  argv: readonly string[],
  files: ProgramFiles<Input, Result>,
  run: (input: Input) => Promise<Result>,
): Promise<void> {
  const [inputPath, resultPath] = argv;
  if (inputPath === undefined || resultPath === undefined) {
    throw new Error(`usage: ${script} <input.json> <result.json>`);
  }

  const input = files.input.read(readFileSync(inputPath, "utf8"));
  if (input === undefined) throw new Error(`${inputPath} is not the input ${script} takes`);

  const result = await run(input);
  writeFileSync(resultPath, `${files.result.write(result)}\n`);
  if ("failure" in result) {
    process.stderr.write(`${result.failure}\n`);
    process.exitCode = 1;
  }
}

// A waiter tries a lock every half second for as long as another process holds it, and for that alone: any other
// failure to make the lock (a folder this process cannot write) is the caller's at once. A holder that died leaves
// a lock the library reads as stale after its ten seconds without a touch.
const LOCK_WAIT = {
  retries: Number.POSITIVE_INFINITY,
  factor: 1,
  minTimeout: 500,
  maxTimeout: 500,
};
const HELD = "ELOCKED";

/** The sandbox's own shipped scripts, each named by its path under src/ without the extension. */
export const SANDBOX_SCRIPTS = {
  inside: "sandbox/process/inside",
  command: "sandbox/process/command",
  check: "sandbox/fence/control/check",
  place: "sandbox/fence/control/place",
} as const;

/** What a collected spawn ends with; `code` is -1 when a signal or the timeout ended the process. */
export interface Collected {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Where a collected spawn runs, and how long it may. */
export interface CollectOptions {
  /** The working directory. */
  readonly cwd: string;

  /** The whole environment the command sees. */
  readonly env: Readonly<Record<string, string | undefined>>;

  /** Milliseconds the command may run before it is killed; unbounded when absent. */
  readonly timeout?: number;

  /** Whether the command leads a process group of its own, so a stop or the timeout ends what it spawned too. */
  readonly ownGroup?: boolean;
}

/** Git's own directory for a tree, the repository's common one, and the work tree's top level, as absolute paths. */
export interface GitDirectories {
  readonly own: string;
  readonly common: string;
  readonly top: string;
}

/** A spawn's result as either entry point hands it over, the streams as text under the collector's options. */
type SpawnOutcome = Result<typeof COLLECT_OPTIONS> | SyncResult<typeof COLLECT_OPTIONS>;

/**
 * A child spoken to one line at a time, as a harness reads a person's turns in headless: a line in on its stdin,
 * its lines out read as they come. `ask` writes `line` (its newline added) and resolves with the first line out that
 * `answered` accepts after it; `close` ends the input and resolves once the child exited 0. Either rejects naming
 * the exit and what the child wrote to stderr when it ends first, or ends otherwise than 0.
 */
export interface LineDriven {
  /** Writes `line` and resolves with the first stdout line `answered` takes; a child that ends first, or an `answered` that throws, ends the child and rejects; a line asked after `close` or `kill` rejects up front. */
  ask(line: string, answered: (line: string) => boolean): Promise<string>;
  /** Ends the child's input and waits for it to exit on its own within `closeWithin`; rejects where it had to end the child (the bound, or the collector's timeout), whatever the exit, and where the exit was other than 0. */
  close(): Promise<void>;
  /** Ends the child at once (SIGTERM, then SIGKILL after execa's delay) for a caller whose own work failed and awaits nothing of it; never rejects. */
  kill(): Promise<void>;
}

/** `driveLines`' options: the collector's, and how long a closed child may take to exit on its own. */
export interface DriveOptions extends CollectOptions {
  /** Milliseconds a child whose input ended may take to exit before it is ended; ten seconds when absent. */
  readonly closeWithin?: number;
}

// A harness that has written its last turn exits on its input's end within moments; one that ignores the end is
// ended, since a close that waits on it would hold the caller for good.
const CLOSE_WITHIN_MS = 10_000;

/**
 * The directory holding package.json, whether this module runs from src/ or from the dist/ bundle.
 *
 * @throws {Error} no package.json sits above this module
 */
export function packageRoot(): string {
  const root = packageDirectorySync({ cwd: HERE });
  if (root === undefined) throw new Error(`no package.json above ${HERE}`);

  return realpathSync(root);
}

/** The shipped copy of a script: the bundle's, a program of its own, or a checkout's source, which imports the tree around it. */
export interface ShippedCopy {
  readonly path: string;
  readonly bundled: boolean;
}

/**
 * The shipped copy of a script named by its path under src/ without the extension, in the tree this module runs
 * in, one lookup: the bundle under dist/ reads dist/, and a checkout reads src/, so a stale build beside the source
 * is never what a run spawns.
 */
export function shippedCopy(name: string): ShippedCopy {
  const root = packageRoot();
  const bundled = within(join(root, "dist"), HERE);

  return {
    path: bundled ? join(root, "dist", `${name}.js`) : join(root, "src", `${name}.ts`),
    bundled,
  };
}

/** The shipped copy of a script named by its path under src/ without the extension, or none. */
export function findShippedScript(name: string): string | undefined {
  const { path } = shippedCopy(name);

  return existsSync(path) ? path : undefined;
}

/**
 * The shipped copy of a script named by its path under src/ without the extension, `SANDBOX_SCRIPTS.check` say.
 *
 * @throws {Error} the copy in this module's tree does not exist
 */
export function shippedScript(name: string): string {
  const { path } = shippedCopy(name);
  if (!existsSync(path)) throw new Error(`no shipped copy of ${name} at ${path}`);

  return path;
}

/**
 * The three paths `GIT_DIRECTORIES_ARGS` printed to `stdout` at `cwd`, each resolved against it: git 2.13 and later
 * prints a path relative to the cwd where it can (`.git` at the main checkout's top, the common directory below
 * it) and the physical path otherwise. Only each line's terminator goes, so a trailing space in a path stays the
 * path's own. Nothing where the output is not three paths, which the caller refuses or reads as no repository by
 * its own policy.
 */
export function gitDirectoriesOf(stdout: string, cwd: string): GitDirectories | undefined {
  const lines = stdout.split(LINE_END);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== 3 || lines.some((line) => line === "")) return undefined;

  const [own, common, top] = lines as [string, string, string];

  return { own: resolve(cwd, own), common: resolve(cwd, common), top: resolve(cwd, top) };
}

/**
 * The environment of a git reading a plug-in still takes through the binary (a project id and a top level; the
 * reminder and the git slots read the files in-process, src/git/): `path` to find git, `home` for a
 * `~` in the repository's own configuration, and the user's and the system's configuration files at the null
 * device, so the repository's own alone speaks; an invalid global file would fail every command under it.
 */
export function gitEnvironment(path: string | undefined, home: string): Record<string, string> {
  return {
    PATH: path ?? "",
    HOME: home,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

/** The first non-blank line of a stream, or an empty string. */
export function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "") ?? "";
}

/** The last non-blank line of a stream, or an empty string: where a tool puts its reason after its warnings or a trace. */
export function lastLine(text: string): string {
  return text.split("\n").findLast((line) => line.trim() !== "") ?? "";
}

/**
 * The refusal of a path a listing named and a later read found missing, `error` being that read's ENOENT: by the
 * path the error names (the entry a stat lost, the directory a listing lost), else `listed`. The tree changed under
 * the run, so nothing laid from it is trusted.
 */
export function listedThenMissing(error: unknown, listed: string): Error {
  const named = error instanceof Error && "path" in error ? error.path : undefined;
  const path = typeof named === "string" ? named : listed;

  return new Error(`${path} is gone: the tree changed since the walk listed it`);
}

function argvOf(argv: readonly string[], caller: string): [string, string[]] {
  const [command, ...args] = argv;
  if (command === undefined) throw new Error(`${caller}: empty argv`);

  return [command, args];
}

/** Whether execa's result says the command never ran: neither an exit code nor a signal, the result being its error. */
export function neverRan(result: Pick<Result, "exitCode" | "signal">): boolean {
  return result.exitCode === undefined && result.signal === undefined;
}

// A command that never ran is thrown as execa's error saying why; one the timeout ended is no success, whatever it
// exits with on the signal.
function collectedOf(result: SpawnOutcome): Collected {
  if (neverRan(result)) throw result;

  const code = result.timedOut ? -1 : (result.exitCode ?? -1);

  return { code, stdout: result.stdout, stderr: result.stderr };
}

// Execa's synchronous methods do not support killDescendants.
function spawnOptions(
  options: Omit<CollectOptions, "ownGroup">,
): typeof COLLECT_OPTIONS & Pick<CollectOptions, "cwd" | "env" | "timeout"> {
  return { ...COLLECT_OPTIONS, cwd: options.cwd, env: options.env, timeout: options.timeout };
}

/**
 * Run `argv` to its end, or to `options.timeout` when it has one, and collect what it wrote; a command that cannot
 * start rejects. One collector with two entry points: `runCollectedSync` is this one on the calling thread.
 *
 * @throws {Error} the command could not be spawned
 */
export async function runCollected(
  argv: readonly string[],
  options: CollectOptions,
): Promise<Collected> {
  const [command, args] = argvOf(argv, "runCollected");

  // The command writes under the sandbox's roots, so a signal stops it before they go; one group per run, made by
  // the outermost spawn, so a harness the driver spawns inside a fence stays in the group a signal reaches, where
  // the fence ends the driver before it can stop the harness itself.
  const child = execa(command, args, {
    ...spawnOptions(options),
    killDescendants: options.ownGroup === true,
  });
  const writer = rootWriter(child);
  try {
    return collectedOf(await child);
  } finally {
    if (options.ownGroup === true) stopGroup(child);
    writer[Symbol.dispose]();
  }
}

/**
 * Start `argv` as a line-driven child (LineDriven): stdout is read line by line as it comes and never buffered
 * whole, stderr is kept for a failure's message, and the writer and the group are held as `runCollected` holds them
 * until the child has ended, on every path: a close, a kill, an ask the child ended under or one that threw. A
 * command that could not be spawned surfaces as execa's own error, the rejection of the first `ask` or `close`.
 *
 * @throws {Error} `argv` is empty
 */
export function driveLines(argv: readonly string[], options: DriveOptions): LineDriven {
  const [command, args] = argvOf(argv, "driveLines");
  const child = execa(command, args, {
    ...spawnOptions(options),
    stdin: "pipe",
    buffer: { stdout: false, stderr: true },
    killDescendants: options.ownGroup === true,
  });
  const writer = rootWriter(child);
  // execa's own line iteration over stdout, as it comes.
  const out = child.iterable({ from: "stdout" })[Symbol.asyncIterator]();
  let released = false;
  // Set once the input ended or the child was ended: no line is asked of it after, and none written to it.
  let ending = false;
  // Set where close had to end a child still running at the bound: no exit code makes that close clean.
  let endedAtBound = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (options.ownGroup === true) stopGroup(child);
    writer[Symbol.dispose]();
  };
  // The child's end, the writer and the group released with it; a child that never ran is execa's own error.
  const exited = async (): Promise<Result> => {
    try {
      const result = await child;
      if (neverRan(result)) throw result;

      return result;
    } finally {
      release();
    }
  };
  // The child's end as a failure names what it wrote: the exit code or the signal, then its stderr.
  const failure = (result: Result, what: string): Error => {
    const exit = result.signal ?? String(result.exitCode ?? -1);
    const stderr = String(result.stderr ?? "").trim();

    return new Error(`${command} ${what}: exit ${exit}${stderr === "" ? "" : `: ${stderr}`}`);
  };
  const kill = async (): Promise<void> => {
    ending = true;
    child.kill();
    await exited().catch(() => undefined);
  };

  return {
    async ask(line, answered) {
      if (ending) throw new Error(`${command}: a line asked after its input ended`);
      try {
        child.stdin?.write(`${line}\n`);
        for (;;) {
          const next = await out.next();
          if (next.done) throw failure(await exited(), "ended before answering a line");
          if (answered(next.value)) return next.value;
        }
      } catch (error) {
        if (!released) await kill();
        throw error;
      }
    },
    async close() {
      ending = true;
      child.stdin?.end();
      const within = options.closeWithin ?? CLOSE_WITHIN_MS;
      // A child that exited before the bound, its promise not yet settled, is not ended: node has its exit by then.
      const bound = setTimeout(() => {
        const { exitCode, signalCode } = child.nodeChildProcess;
        if (exitCode !== null || signalCode !== null) return;
        endedAtBound = true;
        child.kill();
      }, within);
      try {
        const result = await exited();
        if (endedAtBound || result.timedOut) {
          throw failure(
            result,
            `did not exit on its input's end within ${within} ms and was ended`,
          );
        }
        if (result.exitCode !== 0) throw failure(result, "ended otherwise than 0");
      } finally {
        clearTimeout(bound);
      }
    },
    kill,
  };
}

/**
 * The sync entry point of `runCollected`: the command has ended when the caller continues, so there is no group to
 * lead or stop and no writer to register.
 *
 * @throws {Error} the command could not be spawned
 */
export function runCollectedSync(
  argv: readonly string[],
  options: Omit<CollectOptions, "ownGroup"> & { readonly ownGroup?: never },
): Collected {
  const [command, args] = argvOf(argv, "runCollectedSync");

  return collectedOf(execaSync(command, args, spawnOptions(options)));
}

/**
 * `folder`'s lock, taken through proper-lockfile once no other process holds it and released when disposed;
 * `lockfilePath` puts the lock file elsewhere than beside the folder, and `held` is told once when the first try
 * finds it held.
 *
 * @throws {Error} the lock could not be made for any reason but a holder
 */
export async function lockedFolder(
  folder: string,
  options: { readonly lockfilePath?: string; readonly held?: () => void } = {},
): Promise<AsyncDisposable> {
  const isHeld = (error: Error): boolean => "code" in error && error.code === HELD;
  const lockOptions: LockOptions = { realpath: false };
  if (options.lockfilePath !== undefined) lockOptions.lockfilePath = options.lockfilePath;

  // proper-lockfile installs a signal and exit listener of its own (signal-exit) when it loads, so it loads in the
  // one process that locks, not in every process that imports this module.
  const { lock } = await import("proper-lockfile");
  const release = await pRetry(() => lock(folder, lockOptions), {
    ...LOCK_WAIT,
    shouldRetry: ({ error }) => isHeld(error),
    onFailedAttempt: ({ error, attemptNumber }) => {
      if (attemptNumber === 1 && isHeld(error)) options.held?.();
    },
  });

  return { [Symbol.asyncDispose]: release };
}
