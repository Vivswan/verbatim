// What every sandbox module spawns with and resolves scripts by: a spawn that collects both streams and the exit
// code, the package root, the sandbox's own scripts and the shipped copy of any script, which is dist/ in the
// published package and src/ on a checkout, and the first line of a stream for a diagnostic.

import { existsSync, lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execa, execaSync, type Result, type SyncResult } from "execa";
import { packageDirectorySync } from "package-directory";
import { within } from "../../shared/fs.ts";
import { rootWriter, stopGroup } from "../../shared/temp.ts";

// The kernel's limit on symlink hops in one path walk, 40 on Linux, which the walk below mirrors.
const MAX_LINK_HOPS = 40;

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

/** `path` resolved against `root` when it stays inside it, else nothing; `root` itself does not count. */
export function resolveInside(root: string, path: string): string | undefined {
  const target = resolve(root, path);
  const inside = relative(root, target);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return undefined;
  }

  return target;
}

// What sits at a real directory plus one name: its entry, nothing, or a name the kernel can never open.
function entryAt(path: string): Stats | "missing" | "unopenable" {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? "missing";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG") return "unopenable";

    throw error;
  }
}

type Kind = "directory" | "file" | "missing";

interface Walk {
  real: string;
  kind: Kind;
  hops: number;
  /** The real directory holding each link the walk passed, in order. */
  readonly holders: string[];
}

// One plain name applied to the real directory the walk reached: an entry moves the walk onto it, a missing name
// places the walk there, and a link hands back its target's names to be walked next, from the root for an absolute
// target. A name the kernel can never open, or a link past the hop limit, ends the walk with nothing.
function step(walk: Walk, name: string): readonly string[] | undefined {
  const candidate = walk.real === sep ? `${sep}${name}` : `${walk.real}${sep}${name}`;
  const entry = entryAt(candidate);
  if (entry === "unopenable") return undefined;

  if (entry === "missing") {
    walk.real = candidate;
    walk.kind = "missing";
    return [];
  }

  if (entry.isSymbolicLink()) {
    walk.hops += 1;
    if (walk.hops > MAX_LINK_HOPS) return undefined;

    walk.holders.push(walk.real);
    const target = readlinkSync(candidate).split(sep);
    if (target[0] === "") {
      walk.real = sep;
      target.shift();
    }

    return target;
  }

  walk.real = candidate;
  walk.kind = entry.isDirectory() ? "directory" : "file";

  return [];
}

// Where the filesystem would place `path`, walked from the real directory `start` one name at a time as the kernel
// walks it: `.` is nothing, `..` is the real parent, and anything after a file or a missing name is nothing. Only
// the split on the separator is lexical. What the filesystem refuses for other reasons (permission, I/O) is thrown.
function walked(start: string, path: string): Walk | undefined {
  const names = path.split(sep);
  const walk: Walk = {
    real: names[0] === "" ? sep : start,
    kind: "directory",
    hops: 0,
    holders: [],
  };
  if (names[0] === "") names.shift();

  for (let index = 0; index < names.length; index += 1) {
    const name = names[index] ?? "";
    if (walk.kind !== "directory") return undefined;
    if (name === "" || name === ".") continue;

    if (name === "..") {
      walk.real = dirname(walk.real);
      continue;
    }

    const linked = step(walk, name);
    if (linked === undefined) return undefined;

    names.splice(index + 1, 0, ...linked);
  }

  return walk;
}

// Where the filesystem would place `path`, walked from the real directory `start`: the walk's end, or nothing.
function placedBy(start: string, path: string): string | undefined {
  return walked(start, path)?.real;
}

/**
 * The real directories a lookup of the absolute `path` passes through links in, as the kernel walks it (a link's
 * target before a `..` after it), one per link in order; nothing for a path the kernel cannot walk.
 */
export function linkHolders(path: string): string[] {
  return walked(sep, path)?.holders ?? [];
}

/**
 * `path` under `root` as the kernel would place it, when that sits strictly inside the real `root`, else nothing: a
 * path that climbs out, a link that points out, a dangling link that points out, a name under a file, a name after a
 * missing one, a loop of links, a name the kernel can never open, and a path with a NUL byte are all nothing.
 */
export function realInside(root: string, path: string): string | undefined {
  if (path === "" || path.includes("\0")) return undefined;

  const realRoot = realpathSync.native(root);
  const placed = placedBy(realRoot, path);

  return placed !== undefined && placed !== realRoot && within(realRoot, placed)
    ? placed
    : undefined;
}

/** The first non-blank line of a stream, or an empty string. */
export function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "") ?? "";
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
