// What every sandbox module spawns with and resolves scripts by: a spawn that collects both streams and the exit
// code, the environment a git reading of a tree runs under, the package root, the sandbox's own scripts and the
// shipped copy of any script, which is dist/ in the published package and src/ on a checkout, and the first line
// of a stream for a diagnostic.

import { existsSync, realpathSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa, execaSync, type Result, type SyncResult } from "execa";
import { packageDirectorySync } from "package-directory";
import { within } from "../../shared/fs.ts";
import { rootWriter, stopGroup } from "../../shared/temp.ts";

// Where this module runs: src/sandbox/process/ on a checkout, or the directory of the dist/ bundle it was inlined into.
const HERE = realpathSync(dirname(fileURLToPath(import.meta.url)));

// An exit code or a signal is an outcome, never a throw, and the caller's env is the whole environment.
const COLLECT_OPTIONS = {
  extendEnv: false,
  stdin: "ignore",
  stripFinalNewline: false,
  maxBuffer: Number.POSITIVE_INFINITY,
  reject: false,
} as const;

/** The sandbox's own shipped scripts, each named by its path under src/ without the extension. */
export const SANDBOX_SCRIPTS = {
  inside: "sandbox/process/inside",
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

/** A spawn's result as either entry point hands it over, the streams as text under the collector's options. */
type SpawnOutcome = Result<typeof COLLECT_OPTIONS> | SyncResult<typeof COLLECT_OPTIONS>;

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
 * The environment of a git reading of a tree, one for every reading verbatim takes (the git slot's rule, a plug-in's
 * own): `path` to find git, `home` for a `~` in the repository's own configuration, and the user's and the system's
 * configuration files at the null device, so the repository's own alone speaks; an invalid global file would fail
 * every command under it, and a live placement lays none under its homes.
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
