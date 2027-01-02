// This host's file system read and made by path: what stands at a path, the repository root above one, the
// directories a write makes and takes back. What a reader knows of a path without asking the host (its relation to
// another, the errno a lookup failed with) is src/shared/paths.ts, which the plug-ins' reading modules import where
// this module is banned to them. Absence is ENOENT alone (paths.ts `isMissing`); three predicates, `isDirectorySync`,
// `isFile` and `isFileSync`, add one case: a file standing where a directory was asked for (ENOTDIR) is no directory
// there and holds no file, since the callers that take a folder's contents take none from a file; the asynchronous
// `isDirectory` raises it as any other failure.
import { isUtf8 } from "node:buffer";
import {
  constants,
  copyFileSync,
  type Dirent,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ok } from "empathic/access";
import { up } from "empathic/walk";
import { errorCode, GIT_MARKER, isMissing, isUnderFile, type RepositoryMarker } from "./paths.ts";

/** The mode a binary is given once placed: read and run by all, written by its owner. */
export const EXECUTABLE_MODE = 0o755;

/** The sidecars a WAL-mode SQLite database keeps beside its file, where the newest committed rows may still sit. */
export const SQLITE_SIDECARS = ["-wal", "-shm"] as const;

/** A directory made as the kernel's mkdir makes it: its real path once it stands, and each directory made, by its physical path as bytes, in creation order. */
export interface MadeDirectory {
  readonly real: string;
  readonly made: readonly Buffer[];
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
    if (isMissing(error) || isUnderFile(error)) {
      return false;
    }

    throw error;
  }
}

/**
 * Whether a regular file is at `path`; a missing one, a directory, or a name under a file is not.
 *
 * @throws {Error} the lookup failed for any reason but absence or a name under a file
 */
export function isFileSync(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (error) {
    if (isMissing(error) || isUnderFile(error)) return false;

    throw error;
  }
}

/**
 * Whether a directory stands at `path`, a link to one followed. A path a permission hides (the kernel's mode, Node's
 * permission model), a name under a file, or nothing there is none, never a failure: empathic's access answers
 * false on the throw, and the stat for the kind is read under the same swallow.
 */
export function directoryStandsAt(path: string): boolean {
  try {
    return ok(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// Whether `marker` stands in `directory`: an entry by name (empathic's access, false on any throw), a directory
// where the marker asks one.
function marks(directory: string, marker: RepositoryMarker): boolean {
  const entry = join(directory, marker.name);

  return marker.directory === true ? directoryStandsAt(entry) : ok(entry);
}

/**
 * The repository root of `directory`: the nearest of it and its ancestors holding one of `markers`, the `.git`
 * entry unless the caller's harness reads another too; nothing when none does. A marker spelled as a relative path
 * (`nested/marker`) marks the directory it is joined under.
 */
export function repositoryRoot(
  directory: string,
  markers: readonly RepositoryMarker[] = [GIT_MARKER],
): string | undefined {
  return up(resolve(directory)).find((candidate) =>
    markers.some((marker) => marks(candidate, marker)),
  );
}

/**
 * The directories from the repository root (repositoryRoot) down to `workspace`; `workspace` alone when it is in no
 * repository. `markers` names what marks a root, the `.git` entry unless the caller's harness reads another too.
 */
export function repositoryDirectories(
  workspace: string,
  markers: readonly RepositoryMarker[] = [GIT_MARKER],
): string[] {
  const from = resolve(workspace);
  const root = repositoryRoot(from, markers);

  return root === undefined ? [from] : up(from, { last: root }).reverse();
}

/**
 * Whether a regular file is at `path`; a missing one, a directory, or a name under a file is not.
 *
 * @throws {Error} the lookup failed for any reason but absence or a name under a file
 */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (isMissing(error) || isUnderFile(error)) return false;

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
 * The directory at `given` as the kernel resolves it, so a path joined under it reaches the directory the kernel
 * reached: node 24's own realpath collapses a `..` lexically before it resolves the link ahead of it, so the native
 * one is asked, over bytes. A resolved name outside UTF-8 has no text a join can carry, so it is refused by name,
 * `remedy` naming the way out.
 *
 * @throws {Error} the path resolves to a name outside UTF-8; the kernel's own error, its code and path kept, when the path cannot be resolved
 */
export function resolvedDirectory(given: string, remedy: string): string {
  const real = realpathSync.native(Buffer.from(given), { encoding: "buffer" });
  if (!isUtf8(real)) {
    throw new Error(
      `${given} resolves to a name outside UTF-8, which no path string carries; ${remedy}`,
    );
  }

  return real.toString();
}

// The spellings of `path` one name longer at a time, so each is made or found standing as the kernel reads the
// spelling; the empty head before an absolute path's root is left out, as is a trailing separator (the same
// directory, which macOS's mkdir answers with EISDIR rather than EEXIST), and a `.`, `..`, or empty name spells a
// directory the kernel already has. An empty path keeps its one empty head, which the mkdir refuses with ENOENT.
function headsOf(path: string): string[] {
  const names = path.split(sep);
  if (names.length > 1 && names.at(-1) === "") names.pop();
  const heads = names.map((_, index) => names.slice(0, index + 1).join(sep));

  return path.startsWith(sep) ? heads.slice(1) : heads;
}

// Whether the mkdir made a directory at `head`: a name already standing is passed, a regular file at the last name
// included (the write under it then fails, as before), and every other refusal of the kernel's is raised.
function makes(head: string): boolean {
  try {
    mkdirSync(head);

    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;

    throw error;
  }
}

/** Takes back what `madeDirectory` made, in reverse creation order, whatever a failed write left under it. */
export function unmade(made: readonly Buffer[]): void {
  for (const directory of made.toReversed()) rmSync(directory, { recursive: true, force: true });
}

/**
 * The directory at `path` made as the kernel's mkdir makes it, one name of the spelling at a time, then resolved
 * once it stands (resolvedDirectory), so a spelling the kernel refuses is its own error before anything lands.
 * `made` is every directory this call made, by its physical path read as it was made, in creation order, for
 * `unmade`; Node's recursive mkdir reports only its first, and a spelling read later may name another directory.
 *
 * @throws {Error} the kernel refuses a name, or the whole resolves to a name outside UTF-8, `remedy` naming the way out; what was made is taken back first
 */
export function madeDirectory(path: string, remedy: string): MadeDirectory {
  const made: Buffer[] = [];
  try {
    for (const head of headsOf(path)) {
      if (makes(head)) made.push(realpathSync.native(head, { encoding: "buffer" }));
    }

    return { real: resolvedDirectory(path, remedy), made };
  } catch (error) {
    unmade(made);
    throw error;
  }
}

/**
 * A directory a caller claims: the kernel's path where a directory stands at `path` (resolvedDirectory), else
 * `path` as spelled (a cwd of another machine, a regular file, a name under one), since the claim is a word of
 * the session first and a place to read second. realpath-missing resolves where present but decodes a name
 * outside UTF-8 lossily, where this refuses it by name.
 *
 * @throws {Error} the path resolves to a name outside UTF-8, `remedy` naming the way out; the lookup failed for any reason but absence or a file on the way
 */
export function claimedDirectory(path: string, remedy: string): string {
  return isDirectorySync(path) ? resolvedDirectory(path, remedy) : path;
}

/**
 * The directory a caller hands over to be filled: made when absent, refused unless empty, and handed back as the
 * kernel resolves it (resolvedDirectory), so what fills it lands in the directory checked and never beside an
 * earlier run's files. `filling` names what fills it, for the refusal.
 *
 * @throws {Error} the directory holds anything (`<path> is not empty; <filling>`), resolves to a name outside UTF-8, or could not be made
 */
export async function freshDirectory(path: string, filling: string): Promise<string> {
  await mkdir(path, { recursive: true });
  const real = resolvedDirectory(path, "name a directory whose resolved path is UTF-8");
  if ((await readdir(real)).length > 0) throw new Error(`${path} is not empty; ${filling}`);

  return real;
}

/**
 * Copy a SQLite database file to `target`, its parent made, with the WAL sidecars beside it when they are there;
 * nothing at the target is overwritten.
 *
 * The copy is physical, byte for byte, through no connection. node:sqlite's backup wants the source open as a
 * DatabaseSync and writes one consolidated file. A reader here wants the writer's uncheckpointed rows as the
 * `-wal` holds them, and a placement wants the sidecars laid as the harness left them.
 *
 * @throws {Error} a file is already at `target` or at a sidecar's place, or the copy failed
 */
export function copySqlite(file: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(file, target, constants.COPYFILE_EXCL);
  for (const suffix of SQLITE_SIDECARS) {
    if (isPresent(file + suffix))
      copyFileSync(file + suffix, target + suffix, constants.COPYFILE_EXCL);
  }
}

/** Paths under `root`, relative and forward-slashed, of the entries `keep` accepts at any depth, sorted. */
export function pathsUnder(root: string, keep: (entry: Dirent) => boolean): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(keep)
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}
