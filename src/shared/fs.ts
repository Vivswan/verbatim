// What absence is on the file system: ENOENT alone. A parent that is a file, a permission refused, or any other
// failure is not a missing path and never reads as one, so a broken store never passes as an unwritten session.
// The one directory predicate adds one case: a file standing where a directory was asked for (ENOTDIR) is no
// directory there, since the callers that take a folder's contents take none from a file.
import { constants, lstatSync, readlinkSync, realpathSync, type Stats, statSync } from "node:fs";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, format, join, parse, resolve, sep } from "node:path";
import { up } from "empathic/walk";

// The kernel's limit on symlink hops in one path walk, 40 on Linux, which the walk below mirrors.
const MAX_LINK_HOPS = 40;

// What parse reads as the base of a path that names no entry of its own: nothing, or a dot segment.
const NO_NAME = new Set(["", ".", ".."]);

/** What marks a repository root: an entry by name, a directory alone where `directory` is set (a `.git` entry may be a linked worktree's file). */
export interface RepositoryMarker {
  readonly name: string;
  readonly directory?: boolean;
}

/** The `.git` entry, a directory or a linked worktree's file. */
export const GIT_MARKER: RepositoryMarker = { name: ".git" };

/** The mode a binary is given once placed: read and run by all, written by its owner. */
export const EXECUTABLE_MODE = 0o755;

/** The sidecars a WAL-mode SQLite database keeps beside its file, where the newest committed rows may still sit. */
export const SQLITE_SIDECARS = ["-wal", "-shm"] as const;

/** Whether an error says the path is not there, and nothing else. */
export function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Whether a file or directory is there.
 *
 * @throws {Error} the lookup failed for any reason but absence
 */
export function isPresent(path: string): boolean {
  try {
    statSync(path);

    return true;
  } catch (error) {
    if (isMissing(error)) return false;

    throw error;
  }
}

/**
 * Whether `path` is a directory: false when nothing is there, or when a parent on the way is a file.
 *
 * @throws {Error} the lookup failed for any reason but those
 */
export function isDirectorySync(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if (
      isMissing(error) ||
      (error instanceof Error && "code" in error && error.code === "ENOTDIR")
    ) {
      return false;
    }

    throw error;
  }
}

/**
 * Whether a regular file is at `path`; a missing one, or a directory, is not.
 *
 * @throws {Error} the lookup failed for any reason but absence
 */
export function isFileSync(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (isMissing(error)) return false;

    throw error;
  }
}

/** True when `path` is `ancestor` or sits under it; the root is the ancestor of every absolute path. */
export function within(ancestor: string, path: string): boolean {
  if (ancestor === sep) return path.startsWith(sep);

  return path === ancestor || path.startsWith(ancestor + sep);
}

/** The directories a walk upward visited, nearest first, and whether it ended at a directory `stop` accepted. */
export interface Ancestors {
  readonly directories: string[];
  readonly stopped: boolean;
}

/**
 * `start`, resolved, and its ancestors, nearest first, through the first one `stop` accepts, or to the filesystem
 * root when none does; `stopped` says which.
 */
export function ancestorsOf(start: string, stop: (directory: string) => boolean): Ancestors {
  const directories = up(resolve(start));
  const at = directories.findIndex(stop);

  return at === -1
    ? { directories, stopped: false }
    : { directories: directories.slice(0, at + 1), stopped: true };
}

// A marker a permission hides, or one reached through a file, is no marker: the lookup's failure never ends the walk.
function marks(directory: string, marker: RepositoryMarker): boolean {
  try {
    const entry = statSync(join(directory, marker.name), { throwIfNoEntry: false });

    return entry !== undefined && (marker.directory !== true || entry.isDirectory());
  } catch {
    return false;
  }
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

/**
 * Whether `path` ends in a component a sibling can replace: a name, not `.`, `..`, or a trailing separator (`/`, or
 * the platform's own). What comes before it is the kernel's to walk.
 */
export function hasLastComponent(path: string): boolean {
  const end = path.at(-1);

  return !NO_NAME.has(parse(path).base) && end !== "/" && end !== sep;
}

/**
 * The path of `name` beside `path`: `path` as spelled, its last component replaced, so the kernel reaches one
 * directory for both. parse and format keep the directory as spelled, so a `..` after a linked directory is walked
 * by the kernel and a name outside UTF-8 kept, where join would collapse the `..` lexically into another directory.
 * `path` has a last component (hasLastComponent); a caller refuses one without before calling.
 */
export function beside(path: string, name: string): string {
  return format({ ...parse(path), base: name });
}

/**
 * The directories from the repository root down to `workspace`, the root being the nearest of `workspace` and its
 * ancestors holding `.git`; `workspace` alone when none does. `statSync` looks for the marker: a `.git` a
 * permission hides is no root, not a failure. `markers` names what marks a root, the `.git` entry unless the
 * caller's harness reads another too.
 */
export function repositoryDirectories(
  workspace: string,
  markers: readonly RepositoryMarker[] = [GIT_MARKER],
): string[] {
  const climbed = ancestorsOf(workspace, (directory) =>
    markers.some((marker) => marks(directory, marker)),
  );

  return climbed.stopped ? climbed.directories.reverse() : [resolve(workspace)];
}

/**
 * Whether a regular file is at `path`; a missing one, or a directory, is not.
 *
 * @throws {Error} the lookup failed for any reason but absence
 */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (isMissing(error)) return false;

    throw error;
  }
}

/**
 * Whether a directory is at `path`, a link to one included; a missing path, or a file, is not.
 *
 * @throws {Error} the lookup failed for any reason but absence
 */
export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (isMissing(error)) return false;

    throw error;
  }
}

/**
 * Copy a SQLite database file to `target`, its parent made, with the WAL sidecars beside it when they are there;
 * nothing at the target is overwritten.
 *
 * @throws {Error} a file is already at `target` or at a sidecar's place, or the copy failed
 */
export async function copySqlite(file: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_EXCL);
  for (const suffix of SQLITE_SIDECARS) {
    if (isPresent(file + suffix)) {
      await copyFile(file + suffix, target + suffix, constants.COPYFILE_EXCL);
    }
  }
}
