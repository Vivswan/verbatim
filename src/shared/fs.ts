// What absence is on the file system: ENOENT alone. A parent that is a file, a permission refused, or any other
// failure is not a missing path and never reads as one, so a broken store never passes as an unwritten session.
// Three predicates, `isDirectorySync`, `isFile` and `isFileSync`, add one case: a file standing where a directory
// was asked for (ENOTDIR) is no directory there and holds no file, since the callers that take a folder's contents
// take none from a file; the asynchronous `isDirectory` raises it as any other failure.
import { isUtf8 } from "node:buffer";
import {
  accessSync,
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
// The kernel's limit on a whole pathname, NUL included (PATH_MAX, 4096 on Linux): one as long is refused before any
// name of it is read.
const PATH_MAX = 4096;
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
/** Which tree of a view holds an entry: this host's, a directory the fence makes fresh, or the laid tree the fence shows at the workspace. */
export type Layer = "host" | "fresh" | "laid";

/**
 * A place in a view: its path as the view spells it, the layer holding it, and the host path backing it (the path
 * itself on the host, its place under the laid tree); a directory the fence makes fresh has no host path, nothing
 * on this host standing for it.
 */
export type Place = { readonly path: string } & (
  | { readonly layer: "host" | "laid"; readonly hostPath: string }
  | { readonly layer: "fresh"; readonly hostPath?: undefined }
);

/** A link a walk read: its place, and the text the walk followed (as written on this host; as the placement lays a link in the tree). */
export type Link = Place & { readonly target: string };

/** What no walk opens: a loop of links, a name or a path too long for the kernel, a link text outside UTF-8 (EILSEQ, which no path string carries), an empty path, a NUL byte. */
export type UnopenableCode = "ELOOP" | "ENAMETOOLONG" | "EILSEQ" | "ENOENT" | "EINVAL";

/** What one name holds in a view: a directory, a file, a link, nothing, or a name no walk opens. */
export type Entry =
  | (Place & { readonly kind: "directory" | "file" | "missing" })
  | (Link & { readonly kind: "symlink" })
  | (Place & { readonly kind: "unopenable"; readonly code: "ENAMETOOLONG" | "EILSEQ" });

/** Whether a walk stops before reading the name at this view path, so a tree the caller refuses is never looked up. */
export type Halt = (path: string) => boolean;

/**
 * A mount namespace as a walk reads it, one name at a time: the root, and the entry at each path one name under a
 * directory the walk reached there. This host's is `HOST_VIEW`; a fenced run's, the host with the fence's fresh
 * directories and the laid tree over it, is `fencedView`.
 */
export interface View {
  readonly root: Place;
  /** The entry at `path`, one name under the directory `parent`, which the walk reached in this view; `halt` is the walk's, for a view that walks this host to read an entry. */
  readonly entry: (parent: Place, path: string, halt: Halt) => Entry;
}

/** The kernel's code for a walk that stopped short: nothing at a name, a name under a file, a trailing separator over one. */
export type StopCode = "ENOENT" | "ENOTDIR";

interface Walked {
  /** The links the walk read on its way, in order. */
  readonly links: readonly Link[];
  /** The directories the walk entered on its way, in order, one a `..` left included; not the root, nor the directory a relative walk starts in. */
  readonly passed: readonly Place[];
  /** The directories a `..` left, in order, each the one the walk stood in as it took the `..`. */
  readonly climbed: readonly Place[];
  /** The names left unwalked where the walk stopped short, a link's target's first; none for a walk that took every name. */
  readonly rest: readonly string[];
}

/**
 * Where a walk of a path ended in a view, as the kernel walks it (path_resolution(7)): a directory or a file
 * standing at its end; a name of the path's own missing, or under a file (`missing`); a name of a link's target
 * missing or under a file, that link dangling (`dangling`); a name the caller halted it before (`halted`); a path
 * no walk opens (`unopenable`).
 */
export type ResolvedPath =
  | (Walked & Place & { readonly kind: "directory" | "file" })
  | (Walked & Place & { readonly kind: "missing"; readonly code: StopCode })
  | (Walked & Place & { readonly kind: "dangling"; readonly code: StopCode; readonly link: Link })
  | (Walked & { readonly path: string; readonly kind: "halted" })
  | (Walked & {
      readonly path: string;
      readonly kind: "unopenable";
      readonly code: UnopenableCode;
    });

/** Whether something the kernel can open stands where the walk ended: a directory or a file, not a missing or dangling name nor a halt. */
export function isStanding(
  placed: ResolvedPath,
): placed is Extract<ResolvedPath, { readonly kind: "directory" | "file" }> {
  return placed.kind === "directory" || placed.kind === "file";
}

// A place this host holds, the path itself backing it: the root, and each name under a reached host directory.
function hostPlace(path: string): Place {
  return { path, layer: "host", hostPath: path };
}

// The places of `directory` and every directory above it on this host, the root first, where a walk started in it
// finds the parent a `..` names.
function hostTrail(directory: string): Place[] {
  return up(directory).toReversed().map(hostPlace);
}

// Whether this user may search the directory at `hostPath`: look a name up in it, `.` and `..` included, which the
// kernel refuses in one closed to the user (EACCES); a directory that is not there refuses nothing.
function searchable(hostPath: string): boolean {
  try {
    accessSync(hostPath, constants.X_OK);

    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EACCES") return false;
    if (code === "ENOENT") return true;

    throw error;
  }
}

// What this host holds at `hostPath`, read without following a link there, placed at `path` in `layer`: a name
// the kernel can never open is said so, as is a link whose text no path string carries; what the file system
// refuses for another reason (permission, I/O) is thrown.
function hostEntry(path: string, layer: "host" | "laid", hostPath: string): Entry {
  let stats: Stats | undefined;
  try {
    stats = lstatSync(hostPath, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENAMETOOLONG") throw error;

    return { path, layer, hostPath, kind: "unopenable", code: "ENAMETOOLONG" };
  }
  if (stats === undefined) return { path, layer, hostPath, kind: "missing" };
  if (!stats.isSymbolicLink()) {
    return { path, layer, hostPath, kind: stats.isDirectory() ? "directory" : "file" };
  }

  const text = readlinkSync(hostPath, { encoding: "buffer" });
  if (!isUtf8(text)) return { path, layer, hostPath, kind: "unopenable", code: "EILSEQ" };

  return { path, layer, hostPath, kind: "symlink", target: text.toString() };
}

/** This host as the kernel walks it: every name read where it stands. */
export const HOST_VIEW: View = {
  root: hostPlace(sep),
  entry: (_parent, path) => hostEntry(path, "host", path),
};

// Whether a directory this user may search stands at `path` on this host, no link followed: what the fence keeps
// when it makes the claim's ancestors (a link, a file, nothing, or a directory closed to this user is replaced by a
// fresh directory).
function searchableDirectoryAt(path: string): boolean {
  try {
    return (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false) && searchable(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EACCES" || code === "ENAMETOOLONG") return false;

    throw error;
  }
}

// Whether a regular file stands at the resolved host path `path`: what a placement copies, where a fifo, a socket
// or a device is laid as nothing.
function regularFileAt(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

// The real path of `path`, or `path` as spelled where nothing stands to resolve.
function realOrSpelled(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/**
 * A fenced run's view of this host, the claim of `workspace` (read normalized, as the fence claims it) showing the
 * laid `tree` there: a path under the workspace is the tree's at the same place, the workspace itself the tree
 * (never this host's directory there, which may be absent, a link, or closed to this user), a link in the tree read
 * as the placement lays it; an ancestor of the workspace is a directory whatever this host holds there, this host's
 * where a directory this user may search stands (its other entries the host's), else one the fence makes fresh,
 * holding the claim's next name alone; every other path is this host's.
 */
export function fencedView(workspace: string, tree: string): View {
  const root = resolve(workspace);
  let real: string | undefined;
  const treeReal = (): string => (real ??= realOrSpelled(tree));
  const laid = (path: string): Place => ({
    path,
    layer: "laid",
    hostPath: rebased(path, root, tree),
  });
  const fresh = (path: string): Place => ({ path, layer: "fresh" });
  // What a link in the tree at `place` is laid as, by where the walk of its own host path ended (`laidEntry`).
  const laidLink = (place: Place, reached: ResolvedPath): Entry => {
    if (!isStanding(reached) || (reached.kind === "file" && !regularFileAt(reached.path))) {
      return { ...place, kind: "missing" };
    }
    if (within(treeReal(), reached.path)) {
      return { ...place, kind: "symlink", target: rebased(reached.path, treeReal(), root) };
    }

    return { path: place.path, layer: "laid", hostPath: reached.path, kind: reached.kind };
  };
  // The tree's entry at `path`: what stands there, a link as the placement lays it (the link's own host path
  // walked whole, as the placement's realpath walks it, every hop on the way counted toward the kernel's limit, the
  // walk's halt kept): one reaching a directory or a regular file in the tree is the same link, spelled to its
  // target's place in the view; one reaching either outside is the copy of what it reaches; one halted keeps its
  // text, for the walk to halt on; one reaching nothing, nothing the kernel opens, or what is never laid (a fifo,
  // a socket) is nothing, as the placement lays nothing for it.
  const laidEntry = (path: string, halt: Halt): Entry => {
    const backing = rebased(path, root, tree);
    const entry = hostEntry(path, "laid", backing);
    if (entry.kind !== "symlink") return entry;

    const reached = walked(HOST_VIEW, [HOST_VIEW.root], backing, halt);
    if (reached.kind === "halted") return entry;
    if (reached.kind === "unopenable" && reached.code !== "ELOOP") {
      return {
        ...laid(path),
        kind: "unopenable",
        code: reached.code === "EILSEQ" ? "EILSEQ" : "ENAMETOOLONG",
      };
    }

    return laidLink(laid(path), reached);
  };

  return {
    root: root === sep ? laid(sep) : hostPlace(sep),
    entry(parent, path, halt) {
      if (path === root) return { ...laid(path), kind: "directory" };
      if (within(root, path)) return laidEntry(path, halt);
      if (within(path, root)) {
        return parent.layer !== "fresh" && searchableDirectoryAt(path)
          ? { ...hostPlace(path), kind: "directory" }
          : { ...fresh(path), kind: "directory" };
      }
      if (parent.layer === "fresh") return { ...fresh(path), kind: "missing" };

      return hostEntry(path, "host", path);
    },
  };
}

// The names of `path` as the kernel takes them: the empty name before an absolute path's root and one between two
// separators nothing, a trailing separator one empty name, which asks a directory of what stands before it.
function namesOf(path: string): string[] {
  const names = path.split(sep).filter((name) => name !== "");

  return path.length > 1 && path.endsWith(sep) ? [...names, ""] : names;
}

// The names still to take in one frame of a walk: the path's own, or a link's target's, opened by that link.
interface Frame {
  left: number;
  readonly link: Link | undefined;
}

// A walk in progress: where it stands and what stands there, the directories from the root down to the one it
// stands in (the parent a `..` names, in the view's own coordinates), the names still to take (a link's target's
// spliced ahead of the rest), the frames those names belong to, the links read, and the directories entered.
interface Walk {
  here: Place & { readonly kind: "directory" | "file" };
  readonly dirs: Place[];
  readonly names: string[];
  readonly frames: Frame[];
  readonly links: Link[];
  readonly passed: Place[];
  readonly climbed: Place[];
}

// The name at the front of the walk taken off its frame, the frames it empties closed; the path's own stays open.
function take(walk: Walk): void {
  walk.names.shift();
  const top = walk.frames.at(-1);
  if (top !== undefined) top.left -= 1;
  while (walk.frames.length > 1 && walk.frames.at(-1)?.left === 0) walk.frames.pop();
}

// The place alone of an entry or a link: its path, layer and host path, without what stands there.
function placeOf(place: Place): Place {
  return place.layer === "fresh"
    ? { path: place.path, layer: "fresh" }
    : { path: place.path, layer: place.layer, hostPath: place.hostPath };
}

// What a walk carries out: its links, the directories it entered and left upward, the names it left.
function carried(walk: Walk): Walked {
  return { links: walk.links, passed: walk.passed, climbed: walk.climbed, rest: walk.names };
}

// A walk stopped short at `place`: a name of a link's target, while a link's frame is open, is that link dangling;
// a name of the path's own is the path missing.
function stopped(walk: Walk, place: Place, code: StopCode): ResolvedPath {
  const link = walk.frames.length > 1 ? walk.frames.at(-1)?.link : undefined;

  return link === undefined
    ? { ...placeOf(place), kind: "missing", code, ...carried(walk) }
    : { ...placeOf(place), kind: "dangling", code, link, ...carried(walk) };
}

// The walk moved into the directory `dirs` ends in.
function enter(walk: Walk, dirs: readonly Place[]): void {
  walk.dirs.splice(0, walk.dirs.length, ...dirs);
  walk.here = { ...(dirs.at(-1) ?? walk.here), kind: "directory" };
}

// A link read: its target's names opened as a frame of their own, walked from the root for an absolute target and
// from the link's directory for a relative one; a link past the kernel's hop limit ends the walk, one with no text
// dangles.
function follow(walk: Walk, view: View, link: Link): ResolvedPath | undefined {
  walk.links.push(link);
  if (walk.links.length > MAX_LINK_HOPS) {
    take(walk);

    return { path: link.path, kind: "unopenable", code: "ELOOP", ...carried(walk) };
  }
  if (link.target === "") {
    walk.names.shift();

    return { ...placeOf(link), kind: "dangling", code: "ENOENT", link, ...carried(walk) };
  }

  take(walk);
  const names = namesOf(link.target);
  if (link.target.startsWith(sep)) enter(walk, [view.root]);
  if (names.length > 0) walk.frames.push({ left: names.length, link });
  walk.names.unshift(...names);

  return undefined;
}

// `.` or `..` taken where the walk stands: a lookup in that directory, which the kernel refuses where this user
// may not search it (EACCES, thrown as the access check throws it), a directory the fence makes fresh searched by all.
function searched(here: Place): void {
  if (here.layer === "fresh") return;
  if (!searchable(here.hostPath)) accessSync(here.hostPath, constants.X_OK);
}

// A dot name taken where the walk stands, a directory: `.` looks it up there, `..` moves to the parent in the
// view's coordinates, either refused where this user may not search the directory. The walk's end when the parent
// is a path the caller halts at.
function dotted(walk: Walk, name: string, halt: Halt): ResolvedPath | undefined {
  searched(walk.here);
  take(walk);
  if (name === "..") {
    walk.climbed.push(placeOf(walk.here));
    enter(walk, walk.dirs.length > 1 ? walk.dirs.slice(0, -1) : walk.dirs);
  }

  return halt(walk.here.path)
    ? { path: walk.here.path, kind: "halted", ...carried(walk) }
    : undefined;
}

// One name of the walk taken: an empty name asks a directory of where the walk stands; a dot name is looked up
// there (`dotted`); another name is halted before it is read, or read in the view and the walk moved onto what
// stands there, a link's target opened ahead. The walk's end when the name ends it.
function step(walk: Walk, view: View, halt: Halt): ResolvedPath | undefined {
  const name = walk.names[0] ?? "";
  if (walk.here.kind === "file") return stopped(walk, walk.here, "ENOTDIR");
  if (name === "") {
    take(walk);

    return undefined;
  }
  if (name === "." || name === "..") return dotted(walk, name, halt);

  const path = walk.here.path === sep ? `${sep}${name}` : `${walk.here.path}${sep}${name}`;
  if (halt(path)) {
    walk.names.shift();

    return { path, kind: "halted", ...carried(walk) };
  }
  const entry = view.entry(walk.here, path, halt);
  switch (entry.kind) {
    case "unopenable":
      walk.names.shift();

      return { path, kind: "unopenable", code: entry.code, ...carried(walk) };
    case "missing":
      walk.names.shift();

      return stopped(walk, entry, "ENOENT");
    case "symlink":
      return follow(walk, view, { ...placeOf(entry), target: entry.target });
    default:
      take(walk);
      walk.here = { ...placeOf(entry), kind: entry.kind };
      if (entry.kind === "directory") {
        walk.dirs.push(placeOf(entry));
        walk.passed.push(placeOf(entry));
      }

      return undefined;
  }
}

// Why the kernel refuses a pathname whole, before any name of it is read: empty, a NUL byte (which node refuses
// for it), or as long as its limit; nothing for one it reads.
function refusedWhole(path: string): UnopenableCode | undefined {
  if (path === "") return "ENOENT";
  if (path.includes("\0")) return "EINVAL";

  return Buffer.byteLength(path) >= PATH_MAX ? "ENAMETOOLONG" : undefined;
}

// `path` walked in `view` as the kernel walks it, from the root for an absolute path and from the directory
// `trail` ends in for a relative one (`trail` being that directory's places from the root down): each name read
// in the view before the next, a link's target walked where the link stands, `..` the parent in the view's own
// coordinates, and the walk ended at the first name it cannot take. Only the split on the separator is lexical; a
// path the kernel refuses whole (empty, a NUL byte, as long as its limit) is refused before any name is read.
function walked(view: View, trail: readonly Place[], path: string, halt: Halt): ResolvedPath {
  const whole = refusedWhole(path);
  if (whole !== undefined) {
    return { path, kind: "unopenable", code: whole, links: [], passed: [], climbed: [], rest: [] };
  }

  const names = namesOf(path);
  const dirs = path.startsWith(sep) ? [view.root] : [...trail];
  const walk: Walk = {
    here: { ...(dirs.at(-1) ?? view.root), kind: "directory" },
    dirs,
    names,
    frames: [{ left: names.length, link: undefined }],
    links: [],
    passed: [],
    climbed: [],
  };
  if (halt(walk.here.path)) return { path: walk.here.path, kind: "halted", ...carried(walk) };

  while (walk.names.length > 0) {
    const end = step(walk, view, halt);
    if (end !== undefined) return end;
  }

  return { ...walk.here, ...carried(walk) };
}

/**
 * Where the kernel would place the absolute `path` in `view`, walked from the root one name at a time as
 * path_resolution(7) walks it, each link read before it is followed: what stands at its end, or where and how it
 * stopped short (`ResolvedPath`). `halt` stops the walk before the name at any view path it refuses is read, the
 * kind then `halted`.
 *
 * @throws {Error} the file system refuses a lookup for a reason no result names: a directory closed to this user on the way, an I/O failure
 */
export function resolvePath(path: string, view: View, halt: Halt = NEVER_HALTED): ResolvedPath {
  return walked(view, [view.root], path, halt);
}

// Whether a walk took every name: one that stopped short, was halted, or met a name no walk opens did not.
function complete(placed: ResolvedPath): boolean {
  return placed.kind !== "halted" && placed.kind !== "unopenable" && placed.rest.length === 0;
}

/**
 * The real directories a lookup of the absolute `path` passes through links in, as the kernel walks it (a link's
 * target before a `..` after it), one per link in order; nothing for a path the kernel cannot walk.
 */
export function linkHolders(path: string): string[] {
  const placed = resolvePath(path, HOST_VIEW);

  return complete(placed) ? placed.links.map((link) => dirname(link.path)) : [];
}

/**
 * `path` under `root` as the kernel would place it, when that sits strictly inside the real `root`, else nothing: a
 * path that climbs out, a link that points out, a dangling link that points out, a name under a file, a name after a
 * missing one, a loop of links, a name the kernel can never open, and a path with a NUL byte are all nothing.
 */
export function realInside(root: string, path: string): string | undefined {
  const realRoot = realpathSync.native(root);
  const placed = walked(HOST_VIEW, hostTrail(realRoot), path, NEVER_HALTED);

  return complete(placed) && placed.path !== realRoot && within(realRoot, placed.path)
    ? placed.path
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
