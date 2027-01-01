// What absence is on the file system: ENOENT alone. A parent that is a file, a permission refused, or any other
// failure is not a missing path and never reads as one, so a broken store never passes as an unwritten session.
// Three predicates, `isDirectorySync`, `isFile` and `isFileSync`, add one case: a file standing where a directory
// was asked for (ENOTDIR) is no directory there and holds no file, since the callers that take a folder's contents
// take none from a file; the asynchronous `isDirectory` raises it as any other failure.
import { isUtf8 } from "node:buffer";
import {
  constants,
  copyFileSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
} from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { dirname, format, join, parse, relative, resolve, sep } from "node:path";
import { ok } from "empathic/access";
import { up } from "empathic/walk";

/** The kernel's limit on symlink hops in one path resolution, 40 on Linux, which every walk here mirrors. */
const MAX_LINK_HOPS = 40;
// A walk nobody halts, the default for the walks that place a path.
const NEVER_HALTED = (): boolean => false;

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

/** A directory made as the kernel's mkdir makes it: its real path once it stands, and each directory made, by its physical path as bytes, in creation order. */
export interface MadeDirectory {
  readonly real: string;
  readonly made: readonly Buffer[];
}

/** The errno code the runtime put on a failed call, or nothing: a refusal of the program's own carries none. */
export function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error && "code" in error ? error.code : undefined;

  return typeof code === "string" ? code : undefined;
}

/** Whether an error says the path is not there, and nothing else. */
export function isMissing(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

/** Whether an error says a name on the path is a file, not a directory (ENOTDIR), so nothing stands under it. */
export function isUnderFile(error: unknown): boolean {
  return errorCode(error) === "ENOTDIR";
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

/** True when `path` is `ancestor` or sits under it; the root is the ancestor of every absolute path. */
export function within(ancestor: string, path: string): boolean {
  if (ancestor === sep) return path.startsWith(sep);

  return path === ancestor || path.startsWith(ancestor + sep);
}

/** `path` rebased from `from` onto `to`: the same path under `to` for one `from` holds, and any other path as it is. */
export function rebased(path: string, from: string, to: string): string {
  return within(from, path) ? join(to, relative(from, path)) : path;
}
// What sits at a real directory plus one name: its entry, nothing, or a name the kernel can never open.
function entryAt(path: string): Stats | "missing" | "unopenable" {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? "missing";
  } catch (error) {
    if (errorCode(error) === "ENAMETOOLONG") return "unopenable";

    throw error;
  }
}

// What a walk finds: a directory or a file at its end, a name of the path missing anywhere along it (under a file
// too), a link whose own target is missing or runs through a file (`dangling`), or a name the caller halted it before.
type Kind = "directory" | "file" | "missing" | "dangling" | "halted";

interface Walk {
  real: string;
  kind: Kind;
  hops: number;
  /** The real directory holding each link the walk passed, in order. */
  readonly holders: string[];
  /** The names still to walk in each open frame, the path's own first, then each link's target inside it. */
  readonly frames: number[];
  /** Whether the walk stops before reading a name at this real path, so a tree the caller refuses is never looked up. */
  readonly halt: (real: string) => boolean;
}

/** Where a walk ended: the real path reached and what stands there. */
export interface Placed {
  readonly real: string;
  readonly kind: Kind;
}

// One plain name applied to the real directory the walk reached: an entry moves the walk onto it, a missing name
// places the walk there, and a link hands back its target's names to be walked next, from the root for an absolute
// target. A name the kernel can never open, or a link past the hop limit, ends the walk with nothing; a name the
// caller halts at is not looked up.
function step(walk: Walk, name: string): readonly string[] | undefined {
  const candidate = walk.real === sep ? `${sep}${name}` : `${walk.real}${sep}${name}`;
  if (walk.halt(candidate)) {
    walk.real = candidate;
    walk.kind = "halted";
    return [];
  }

  const entry = entryAt(candidate);
  if (entry === "unopenable") return undefined;

  if (entry === "missing") {
    walk.real = candidate;
    // A name of a link's own target missing is the link dangling; one of the path's own is the path missing.
    walk.kind = walk.frames.length > 1 ? "dangling" : "missing";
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

// One name of the path applied to the walk: nothing for an empty name or `.`, the real parent for `..`, else the
// entry at it, a link's target names coming back to be walked next.
function advance(walk: Walk, name: string): readonly string[] | undefined {
  if (name === "" || name === ".") return [];
  if (name === "..") {
    walk.real = dirname(walk.real);
    return [];
  }

  return step(walk, name);
}

// Whether a walk took every name, its frames all consumed; one stopped short has names left in a frame.
function completed(walk: Walk): boolean {
  return walk.frames.length === 1 && walk.frames[0] === 0;
}

// A walk stopped at a file with names left: the kernel reports ENOTDIR for a name under a file, which for the
// path's own names is a missing path and for a link's target names is the link dangling.
function stoppedAtFile(walk: Walk): Walk {
  if (walk.kind === "file") walk.kind = walk.frames.length > 1 ? "dangling" : "missing";

  return walk;
}

// One name taken off the frame it belongs to, the frames emptied by it closed; a link's target opens a frame of its
// own over the rest.
function consume(walk: Walk, linked: readonly string[]): void {
  const top = walk.frames.length - 1;
  walk.frames[top] = (walk.frames[top] ?? 0) - 1;
  if (linked.length > 0) walk.frames.push(linked.length);
  while (walk.frames.length > 1 && walk.frames[walk.frames.length - 1] === 0) walk.frames.pop();
}

// Where the filesystem would place `path`, walked from the real directory `start` one name at a time as the kernel
// walks it: `.` is nothing, `..` is the real parent, and a name after a file or a missing name ends the walk as
// missing, with names unwalked. Only the split on the separator is lexical. What the filesystem refuses for other
// reasons (permission, I/O) is thrown.
//
// path.resolve and is-path-inside (path.relative) read `link/..` as the link's own parent, where the kernel reaches
// the target's parent.
// realpathSync.native walks a whole path at once, so it can neither stop at `halt` nor name the directories the
// links pass through.
function walked(
  start: string,
  path: string,
  halt: (real: string) => boolean = NEVER_HALTED,
): Walk | undefined {
  const names = path.split(sep);
  if (names[0] === "") names.shift();
  const walk: Walk = {
    real: path.startsWith(sep) ? sep : start,
    kind: "directory",
    hops: 0,
    holders: [],
    frames: [names.length],
    halt,
  };

  for (let index = 0; index < names.length; index += 1) {
    if (walk.kind !== "directory") return stoppedAtFile(walk);

    const linked = advance(walk, names[index] ?? "");
    if (linked === undefined) return undefined;

    consume(walk, linked);
    names.splice(index + 1, 0, ...linked);
  }

  return walk;
}

// Where the filesystem would place `path`, walked from the real directory `start`: the walk's end, or nothing for
// a walk that stopped short.
function placedBy(start: string, path: string): string | undefined {
  const walk = walked(start, path);

  return walk !== undefined && completed(walk) ? walk.real : undefined;
}

/**
 * The real directories a lookup of the absolute `path` passes through links in, as the kernel walks it (a link's
 * target before a `..` after it), one per link in order; nothing for a path the kernel cannot walk.
 */
export function linkHolders(path: string): string[] {
  const walk = walked(sep, path);

  return walk !== undefined && completed(walk) ? walk.holders : [];
}

/**
 * Where the filesystem would place the absolute `path`, walked from the root as the kernel walks it, each link read
 * before it is followed: the real path reached and what stands there (a name of the path missing anywhere, a file
 * on the way included, is a missing path; a link whose own target is missing or runs through a file is dangling);
 * nothing for a path the kernel
 * cannot walk (a loop of links, a name it can never open). `halt` stops the walk before any name under a real path
 * it refuses is looked up, the kind then `halted`.
 */
export function walkedPath(path: string, halt: (real: string) => boolean): Placed | undefined {
  const walk = walked(sep, path, halt);

  return walk === undefined ? undefined : { real: walk.real, kind: walk.kind };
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
 * Every directory from `start` upward, nearest first, through `stop`, the file system's root when none is given.
 *
 * @throws {Error} `stop` is neither `start` nor one of its ancestors, where the walk would pass it and run to the root
 */
export function ancestorDirectories(start: string, stop?: string): string[] {
  const from = resolve(start);
  if (stop === undefined) return up(from);

  const end = resolve(stop);
  if (!within(end, from)) throw new Error(`${stop} is not ${start} or a directory above it`);

  return up(from, { last: end });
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

/** `text` with its ASCII letters lowered and no other letter touched, as git's case folding of a path reads it (tolower, strncasecmp). */
export function asciiFolded(text: string): string {
  return text.replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
}
