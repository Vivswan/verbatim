// What absence is on the file system: ENOENT alone. A parent that is a file, a permission refused, or any other
// failure is not a missing path and never reads as one, so a broken store never passes as an unwritten session.
// The one directory predicate adds one case: a file standing where a directory was asked for (ENOTDIR) is no
// directory there, since the callers that take a folder's contents take none from a file.
import { constants, existsSync, statSync } from "node:fs";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, format, join, parse, resolve, sep } from "node:path";

// The directory that marks a repository's root.
const REPOSITORY_MARKER = ".git";
// What parse reads as the base of a path that names no entry of its own: nothing, or a dot segment.
const NO_NAME = new Set(["", ".", ".."]);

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
 * ancestors holding one of `markers` (`.git` by default); `workspace` alone when none does, or when the list is
 * empty. `existsSync` looks for a marker: one a permission hides is no root, not a failure.
 */
export function repositoryDirectories(
  workspace: string,
  markers: readonly string[] = [REPOSITORY_MARKER],
): string[] {
  const start = resolve(workspace);
  if (markers.length === 0) return [start];

  const directories: string[] = [];
  for (let directory = start; ; directory = dirname(directory)) {
    directories.unshift(directory);
    if (markers.some((marker) => existsSync(join(directory, marker)))) return directories;
    if (dirname(directory) === directory) return [start];
  }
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
