// The tree a harness sees over a placement, read as the kernel reads it. The view is one mount table the contract's
// resolver walks (../view/resolve.ts, zenfs's resolver over backends of this host): a sandbox's placement carries
// the table the fence applied (the plan's blanked entries and its binds, or an image's blank root and its mounts,
// with the tree bound at the claim), so a derive there reads what the fenced harness reads by construction; this
// host's own placement has this host as it is with the tree bound at the claim, or this host alone where the tree
// already stands there. A name is looked up inside its directory as the kernel looks it up, a link in the bound
// tree walked from the claim's coordinates, as the kernel walks it inside the fence. What a read reaches on this
// host outside the tree and every bind is kept on the view, so a launch can declare it for the fence to show where
// it stands; a home is read through a view of its own (`homeViewOf`), whose record no launch declares.

import { closeSync, lstatSync, openSync, readFileSync, readSync, type Stats } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { uniq } from "es-toolkit";
import { findAll } from "tree-visit";
import { readEntrySync } from "../../../sandbox/process/placement.ts";
import { type LaidView, viewOf as laidViewOf, viewCanonical } from "../../../sandbox/view/view.ts";
import {
  ancestorDirectories,
  errorCode,
  hasLastComponent,
  isDenied,
  type RepositoryMarker,
  within,
} from "../../../shared/paths.ts";
import {
  type HomePath,
  type HomeRoot,
  normalizedClaim,
  type Placement,
  type Rebind,
  spelledUnder,
} from "../records/records.ts";
import {
  boundAt,
  claimedView,
  HOST_VIEW,
  isStanding,
  namesIn,
  namesToward,
  type ResolvedPath,
  resolvePath,
  type View as Table,
  tableView,
  treeAt,
} from "../view/resolve.ts";

// The codes a place of the view cannot be settled under: a missing name, a denied one, a loop, a name too long.
const UNRESOLVED = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);
// The chunk a ranged read takes at a time.
const CHUNK = 64 * 1024;
// The mark an identity under a laid home entry carries, which no path of this host or the view equals or holds: the
// fence lays the homes under the sandbox's root, apart from every other path a derive compares.
const LAID_MARK = "laid:";
// The home view of each placement view, built once from the entries the plug-in lays.
const HOME_VIEWS = new WeakMap<View, View>();

/** A directory the fence makes fresh: a name above a bind where the base shows nothing, or something else. */
export const FRESH = Symbol("a directory the fence makes fresh");

/** The tree the harness sees over a placement: the claim, the user home its global paths hang from, the table the resolver walks, the binds of the table other than the claim's, and what its reads reached. */
export interface View {
  readonly claim: string;
  /** Where the table shows the tree: the claim itself, or, on this host, the claim's name under where the kernel puts its parent. */
  readonly claimAt: string;
  readonly userHome: string;
  readonly table: Table;
  /**
   * The mount points of the table's binds other than the claim's (`boundAt`: a fence's binds, or the tree at its own
   * real path beside the claim, as the fence's plan binds a layered tree apart from it): what the fence shows there,
   * so a read landing under one declares nothing.
   */
  readonly binds: readonly string[];

  /** The paths of this host a read reached outside the tree and every bind, each from its real place at its spelling, in the order reached: what a fence must show for a run inside it to read the same bytes. */
  readonly reached: Map<string, Rebind>;
  /** The home entries the plug-in lays (`placementPaths`), from which the home view's identities are told (`identityOf`). */
  readonly homePaths: readonly HomePath[];
  /** The laid entries held as the fence lays them, for the home view (`homeViewOf`); none on the placement's own view. */
  readonly laid: readonly LaidRoot[];
}

/**
 * A home entry the fence lays under the sandbox's root: its path under the home as the plug-in names it, under one
 * spelling of the home (`named`, the spelling a path is matched by) and under the home's real path (`key`, the
 * spelling its identities carry, one whatever spelling matched), and the fence's own laying of it held in memory,
 * in which a link inside the entry's tree stays a link and one out of it is a copy.
 */
interface LaidRoot {
  readonly named: string;
  readonly key: string;
  readonly view: LaidView;
}

/** The kind of an entry as a derive tells them apart: a directory (a fresh one included), a regular file, a link not followed, or anything else. */
export type EntryKind = "directory" | "file" | "link" | "other";

/** One entry of a directory of the view, named and kinded. */
export interface ListedEntry {
  readonly name: string;
  readonly kind: EntryKind;
}

/** The roots a view is made of: the claimed workspace, the tree behind it, the user home, and a sandbox's mounts. */
export type ViewRoots = Pick<Placement, "workspace" | "tree" | "userHome" | "mounts"> &
  Partial<Pick<Placement, "home">>;

/** What stands at a path of the view: the host's entry and where it was read, or a fresh directory. */
export type Entry = { readonly stats: Stats; readonly host: string } | typeof FRESH;

/** One entry of a directory of the view: its name and what stands there, a link not followed. */
export interface Listed {
  readonly name: string;
  readonly entry: Stats | typeof FRESH;
}

/** Where a path of the view resolves: the real path reached, in the view's own coordinates, and what stands there (a link at the last name where it was not followed). */
export interface Resolved {
  readonly real: string;
  readonly kind: "directory" | "file" | "link";
}

/** An error as node reports one for `path`: its code, the syscall, and the path. */
function errnoError(code: string, syscall: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code, syscall, path });
}

/** Whether a failed lookup found nothing at the name or a file where a directory was needed. */
export function isMissingCode(cause: unknown): boolean {
  const code = errorCode(cause);

  return code === "ENOENT" || code === "ENOTDIR";
}

/** Whether a failed lookup is one the kernel cannot settle: a missing name, a denied one, a loop, a name too long. */
export function isUnresolved(cause: unknown): boolean {
  const code = errorCode(cause);

  return code !== undefined && UNRESOLVED.has(code);
}

// A walk's end the kernel can open: a directory or a file of the view.
type Standing = Extract<ResolvedPath, { readonly kind: "directory" | "file" }>;

// Where the resolver places `path` over the view's table, every link followed.
function placedIn(view: View, path: string): ResolvedPath {
  return resolvePath(path, view.table);
}

// The error a walk that stopped short raises, as the kernel's utilities raise it: `ENOENT` for a missing name or a
// dangling link, `ENOTDIR` for a name under a file, a loop's or an unopenable path's own code.
function stopped(
  placed: Exclude<ResolvedPath, { readonly kind: "directory" | "file" }>,
  path: string,
): NodeJS.ErrnoException {
  if (placed.kind === "halted") return errnoError("ENOENT", "realpath", path);

  return errnoError(placed.code, "realpath", path);
}

// What stands where a walk ended: the host's entry behind it, or a fresh directory the fence makes.
function standingEntry(placed: Standing): Entry {
  return placed.hostPath === undefined
    ? FRESH
    : { stats: lstatSync(placed.hostPath), host: placed.hostPath };
}

/**
 * Where the kernel puts the host `path`, every link followed: its real path and what stands there, else nothing
 * where the walk ends short (a missing name, a dangling link, a loop) or the kernel refuses it.
 */
export function hostRealOf(path: string): Resolved | undefined {
  try {
    const placed = resolvePath(path, HOST_VIEW);

    return isStanding(placed) ? { real: placed.path, kind: placed.kind } : undefined;
  } catch (cause) {
    if (isUnresolved(cause)) return undefined;

    throw cause;
  }
}

/**
 * The `path` of the view as the kernel resolves it there, every link followed name by name, the last name's too.
 *
 * @throws {NodeJS.ErrnoException} `ENOTDIR` for a name left under a file, which the harness's utilities fail on,
 *   `ENOENT` for a missing name or a dangling link, which they fall back on, `ELOOP` for a loop of links, and this
 *   host's own refusal of a lookup on the way
 */
export function resolveIn(view: View, path: string): Resolved {
  const placed = placedIn(view, path);
  if (!isStanding(placed)) throw stopped(placed, path);

  return { real: placed.path, kind: placed.kind };
}

// The `path` of the view with its directory resolved and its last name looked up once in it, a link there not
// followed (`childOf`); a path without a last component (a dot name, a trailing separator) names a directory,
// resolved whole.
function lookedUp(view: View, path: string): { readonly real: string; readonly entry: Entry } {
  if (!hasLastComponent(path)) {
    const placed = placedIn(view, path);
    if (!isStanding(placed)) throw stopped(placed, path);

    return { real: placed.path, entry: standingEntry(placed) };
  }

  const parent = placedIn(view, dirname(path));
  if (!isStanding(parent)) throw stopped(parent, path);
  if (parent.kind !== "directory") throw errnoError("ENOTDIR", "lstat", path);
  const name = basename(path);

  return { real: join(parent.path, name), entry: childOf(view, parent, name) };
}

/** The `path` of the view resolved, else as spelled where the kernel cannot settle it. */
export function resolvedOf(view: View, path: string): string {
  try {
    return resolveIn(view, path).real;
  } catch (cause) {
    if (isUnresolved(cause)) return resolve(path);

    throw cause;
  }
}

// The entry named `name` in the standing directory `parent` of the view, a link there not followed: a mount point
// is what the table stands there; under a fresh directory the next name toward a mount stands, a directory of the
// fence's; elsewhere the host's own entry behind the directory, looked up without a walk of its own (a link under a
// directory this user cannot search is read as a link, never followed into the refusal; a link on the way down to a
// bind is a link), and the fence's own directory where the host lacks a name a mount sits under; the bound tree's
// entries are the host's as they stand, a link as a link.
function childOf(view: View, parent: Standing, name: string): Entry {
  const path = join(parent.path, name);
  if (view.table.mounts[path] !== undefined) {
    const placed = placedIn(view, path);
    if (!isStanding(placed)) throw stopped(placed, path);

    return standingEntry(placed);
  }
  const leading = namesToward(parent.path, view.table).includes(name);
  if (parent.hostPath === undefined) {
    if (leading) return FRESH;

    throw errnoError("ENOENT", "lstat", path);
  }

  const host = join(parent.hostPath, name);
  const stats = lstatSync(host, { throwIfNoEntry: false });
  if (stats === undefined) {
    if (leading) return FRESH;

    throw errnoError("ENOENT", "lstat", path);
  }

  return { stats, host };
}

/**
 * What stands at the `path` of the view, links followed, declared for the fence (`reached`) where it lies outside
 * the tree: a caller that keeps whatever stands there.
 *
 * @throws {NodeJS.ErrnoException} as `resolveIn`
 */
export function statOf(view: View, path: string): Entry {
  const placed = placedIn(view, path);
  if (!isStanding(placed)) throw stopped(placed, path);

  noteReached(view, path, placed);

  return standingEntry(placed);
}

/**
 * What stands at the `path` of the view, links followed, declared for nothing: a caller that keeps the entry only
 * where it is of a kind declares it through `statOf` or a kind test, so a probe of a link above the workspace that
 * leads to the wrong kind (a marker that is a file, an instruction file that is a directory) binds nothing.
 *
 * @throws {NodeJS.ErrnoException} as `resolveIn`
 */
export function lookupAt(view: View, path: string): Entry {
  const placed = placedIn(view, path);
  if (!isStanding(placed)) throw stopped(placed, path);

  return standingEntry(placed);
}

/**
 * What stands at the `path` of the view, a link at its last name not followed: the last name looked up in its
 * resolved directory as the kernel's lstat looks it up, on the host behind the directory, a mount point as the
 * table's entry, a link as the link it is (`childOf`).
 *
 * @throws {NodeJS.ErrnoException} `ENOENT` where nothing stands, `ENOTDIR` for a name under a file, and the host's
 *   own failure elsewhere
 */
export function lstatOf(view: View, path: string): Entry {
  return lookedUp(view, path).entry;
}

/**
 * The entries of the real directory `real` of the view: the host's where the view shows them, and under it the way
 * down to each bind; the directory is declared (`reached`) at `spelled`, the spelling it was walked by.
 *
 * @throws {NodeJS.ErrnoException} `ENOENT` where nothing stands, `ENOTDIR` for a file, and the host's own failure elsewhere
 */
export function listedAt(view: View, real: string, spelled = real): Listed[] {
  const placed = placedIn(view, real);
  if (!isStanding(placed)) throw stopped(placed, real);
  if (placed.kind !== "directory") throw errnoError("ENOTDIR", "scandir", real);

  noteReached(view, spelled, placed);
  // The names as a listing inside the fence reads them (`namesIn`): the layer's own and the next toward each mount.
  const names = namesIn(real, view.table) ?? [];

  return names.flatMap((name): Listed[] => {
    try {
      const entry = childOf(view, placed, name);

      return [{ name, entry: entry === FRESH ? FRESH : entry.stats }];
    } catch (cause) {
      // One gone between the listing and its lookup is none.
      if (isMissingCode(cause)) return [];

      throw cause;
    }
  });
}

/**
 * The entries of the directory at `path` of the view, links followed.
 *
 * @throws {NodeJS.ErrnoException} as `resolveIn` and `listedAt`
 */
export function entriesOf(view: View, path: string): Listed[] {
  return listedAt(view, resolveIn(view, path).real, path);
}

// A read that stood on this host is kept for a launch to declare, from the host entry behind it: an entry outside
// the tree and every bind (a file read, a directory probed or listed, a link on the way standing in the spelling) at
// the spelling the read walked, `spelled`; a link out of the bound workspace, spelled inside the tree, at the real
// place it landed (the fence binds the workspace as it stands, so the run inside follows the link there too); and a
// spelling above the tree that leads into it (for the fence's plan to refuse by name). Nothing is kept for the
// tree's own files, for a read landing under a bind of the table (what the fence shows there, the tree at its own
// path beside the claim included) or in a directory the fence makes fresh, nor for a directory the claim sits
// under, since the fence makes the claim's ancestors itself. The table alone says what the fence shows: a read
// landing in the tree's own directory around a claim it holds, which no mount of the table shows there, is kept.
function noteReached(
  view: View,
  spelled: string,
  placed: Extract<ResolvedPath, { readonly kind: "directory" | "file" }>,
): void {
  const inTree = within(view.claim, placed.path) || within(view.claimAt, placed.path);
  if (inTree && within(view.claim, spelled)) return;
  if (!inTree && within(placed.path, view.claim)) return;
  if (placed.hostPath === undefined) return;
  if (!inTree && view.binds.some((at) => within(at, placed.path))) return;

  const at = !inTree && within(view.claim, spelled) ? placed.path : spelled;
  if (!view.reached.has(at)) view.reached.set(at, { at, from: placed.hostPath });
}

/**
 * The host side of the file at `path` of the view, its links followed; a read reaching outside the tree is kept.
 *
 * @throws {NodeJS.ErrnoException} `EISDIR` for a directory, as the kernel refuses reading one; else as `resolveIn`
 */
export function hostFileOf(view: View, path: string): string {
  const placed = placedIn(view, path);
  if (!isStanding(placed)) throw stopped(placed, path);
  if (placed.kind !== "file" || placed.hostPath === undefined) {
    throw errnoError("EISDIR", "read", path);
  }

  noteReached(view, path, placed);

  return placed.hostPath;
}

/** The bytes of the host file at `host`. */
export function hostBytes(host: string): Uint8Array {
  return readFileSync(host);
}

/**
 * The bytes of the host file at `host` from `offset`, read until the end or `limit` bytes, whatever its size says (a
 * file the kernel sizes at zero may still give bytes, which a harness's own reader reads the same way).
 */
export function bytesOf(host: string, offset: number, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const fd = openSync(host, "r");
  try {
    while (total < limit) {
      const chunk = new Uint8Array(Math.min(CHUNK, limit - total));
      const count = readSync(fd, chunk, 0, chunk.length, offset + total);
      if (count === 0) break;

      chunks.push(chunk.subarray(0, count));
      total += count;
    }
  } finally {
    closeSync(fd);
  }

  return Buffer.concat(chunks, total);
}

/**
 * The view of a placement: a sandbox's placement carries the fence's own table, its bind at the claim read from the
 * placement's tree as it stands (a check hands the caller's own directory, or a laid tree's snapshot); this host's
 * placement has the tree bound where the kernel puts the claim on this host (`claimedView`: the claim's ancestors
 * this host's as far as they lead, a link on the way followed as the harness resolves its cwd, and fresh from where
 * they stop short; the tree at its own real path too), or this host alone where the tree is the claim's own
 * directory. The tree stands whole at the claim, a home the caller keeps inside it included: the fence binds the
 * tree as it stands and lays the home under the sandbox's root, so a home's files are read through `homeViewOf`.
 *
 * `homePaths` are the entries the plug-in lays under the homes, which the home view tells its identities by.
 *
 * @throws {Error} the workspace is not a normalized absolute path
 */
export function viewOf(placement: ViewRoots, homePaths: readonly HomePath[] = []): View {
  const claim = normalizedClaim(placement.workspace);
  const userHome = resolve(placement.userHome);
  const { mounts } = placement;
  if (mounts === undefined) {
    const own = resolve(placement.tree) === claim;
    const table = own ? HOST_VIEW : claimedView(claim, placement.tree);

    return {
      claim,
      claimAt: treeAt(table) ?? hostRealOf(claim)?.real ?? claim,
      userHome,
      table,
      binds: boundAt(table),
      reached: new Map(),
      homePaths,
      laid: [],
    };
  }
  const table = tableView(mounts, claim, placement.tree);

  return {
    claim,
    claimAt: claim,
    userHome,
    table,
    binds: boundAt(table),
    reached: new Map(),
    homePaths,
    laid: [],
  };
}

// The entries of `placement`'s homes the fence lays, each as it lays it (`readEntrySync`: a link inside the entry's
// tree kept, one out of it the copy of what it reaches, a missing entry nothing), named under the root's normalized
// spelling and, where the kernel resolves the root elsewhere (a home under a linked directory), under its real path
// too, so a path spelled either way is the entry's; a root the roots lack lays nothing. A sandbox's placement takes
// none of this: its homes are the fence's own (`homeViewOf`), and verbatim builds no sandbox placement whose home
// stands inside the workspace under the mounts.
function laidRootsOf(placement: ViewRoots, homePaths: readonly HomePath[]): LaidRoot[] {
  const spellings = new Map<HomeRoot, readonly string[]>();
  const rootSpellings = (root: HomeRoot): readonly string[] => {
    const held = spellings.get(root);
    if (held !== undefined) return held;
    const given = placement[root];
    const found =
      given === undefined ? [] : uniq([resolve(given), hostRealOf(given)?.real ?? resolve(given)]);
    spellings.set(root, found);

    return found;
  };

  return homePaths.flatMap((entry) => {
    const given = placement[entry.root];
    if (given === undefined) return [];
    const laid = readEntrySync(entry.root, given, entry.path);
    const spellings = rootSpellings(entry.root);
    const key = join(spellings.at(-1) ?? resolve(given), entry.path);

    return spellings.map((spelled) => {
      const named = join(spelled, entry.path);

      return { named, key, view: laidViewOf(key, laid) };
    });
  });
}

/** Whether an identity (`identityOf`) is a laid home entry's: a path the fence lays under the sandbox's root, not one it binds. */
export function isLaidIdentity(identity: string): boolean {
  return identity.startsWith(LAID_MARK);
}

/** The identity of a path under a laid home entry `named`, at `canonical` inside the entry's laying: marked so no path of this host or the view equals or holds it. */
export function laidIdentityOf(named: string, canonical: string): string {
  return `${LAID_MARK}${spelledUnder(named, canonical)}`;
}

/**
 * The identity of `path` inside the fence, by which two spellings naming one file there are told from two files:
 * under a home entry the fence lays (`view.laid`, the home view's), the laid copy's place (a link inside the entry's
 * tree resolved within it, one out of it the copy at the link's own path), marked so no host path equals or holds
 * it, since the fence lays the homes under the sandbox's root; elsewhere the path resolved in the view (the bound
 * tree at the claim, this host above it, as the kernel resolves it inside the fence), as spelled where the view
 * cannot settle it.
 */
export function identityOf(view: View, path: string): string {
  const clean = resolve(path);
  const root = view.laid.find((laid) => within(laid.named, clean));
  if (root === undefined) return resolvedOf(view, clean);

  const canonical = viewCanonical(root.view, relative(root.named, clean).split(sep).join("/"));
  if (canonical === undefined) return `${LAID_MARK}${join(root.key, relative(root.named, clean))}`;

  return laidIdentityOf(root.key, canonical);
}

/** Whether `path` is `root` or stands under it inside the fence, by their identities (`identityOf`). */
export function holdsIn(view: View, root: string, path: string): boolean {
  return within(identityOf(view, root), identityOf(view, path));
}

/**
 * The view a plug-in reads its homes through, beside `view`, the placement's own, built once per view: on this host
 * the homes as they stand here, the tree unbound, since the fence lays each home under its own roots from this
 * host's files, a link in a home followed here (one into the claimed workspace's own directory included), so a home
 * file is the host's whatever the tree holds at the same spelling, while the placement's view shows the tree's
 * files at a home inside the claim; its identities are the laid entries' (`identityOf`); a sandbox placement's
 * homes are the fence's own, read through its table. What a read through it reaches is declared nowhere: every
 * home path a plug-in reads is one the fence lays as a copy (`placementPaths`), a link out of it as what it
 * reaches, so a bind would show the fence nothing new.
 */
export function homeViewOf(view: View, placement: ViewRoots): View {
  if (placement.mounts !== undefined) return view;

  const held = HOME_VIEWS.get(view);
  if (held !== undefined) return held;

  const homes: View = {
    ...viewOf({ ...placement, tree: placement.workspace }, view.homePaths),
    laid: laidRootsOf(placement, view.homePaths),
  };
  HOME_VIEWS.set(view, homes);

  return homes;
}

/**
 * This host as it stands, no tree shown anywhere: the view a path the fence's own lookup has already placed on this
 * host (a configured prompt file's host path) is read through, so no claim maps it into the tree a second time.
 */
export function hostView(): View {
  return viewOf({ workspace: sep, tree: sep, userHome: sep });
}

/** The kind of what stands at an entry, as a derive tells them apart. */
export function kindOfEntry(entry: Stats | typeof FRESH): EntryKind {
  if (entry === FRESH || entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";

  return entry.isSymbolicLink() ? "link" : "other";
}

/**
 * Whether a regular file stands at `path` of the view, links followed: a missing path is none, as `isFileSync`
 * reads it; a file found is declared, anything else found is not.
 *
 * @throws {NodeJS.ErrnoException} a lookup that failed for any reason but absence (a missing name, or a name under a file)
 */
export function isFileAt(view: View, path: string): boolean {
  return foundAs(view, path, (entry) => entry !== FRESH && entry.stats.isFile());
}

// Whether what stands at `path` of the view, links followed, is an entry `keep` takes: one walk, the entry declared
// (`reached`) where it is; a missing name or a name under a file is none.
function foundAs(view: View, path: string, keep: (entry: Entry) => boolean): boolean {
  try {
    const placed = placedIn(view, path);
    if (!isStanding(placed)) throw stopped(placed, path);
    if (!keep(standingEntry(placed))) return false;

    noteReached(view, path, placed);
    return true;
  } catch (cause) {
    if (isMissingCode(cause)) return false;

    throw cause;
  }
}

/**
 * Whether a directory stands at `path` of the view, links followed: a missing path, or a file on the way, is none,
 * as `isDirectorySync` reads it; a directory found is declared, anything else found is not.
 *
 * @throws {NodeJS.ErrnoException} a lookup that failed for any reason but those
 */
export function isDirectoryAt(view: View, path: string): boolean {
  return foundAs(view, path, (entry) => entry === FRESH || entry.stats.isDirectory());
}

/** Whether anything stands at `path` of the view, links followed: a lookup that fails for any reason is nothing, as `existsSync` reads it. */
export function existsAt(view: View, path: string): boolean {
  try {
    statOf(view, path);

    return true;
  } catch {
    return false;
  }
}

/**
 * The bytes of the file at `path` of the view, links followed.
 *
 * @throws {NodeJS.ErrnoException} as `hostFileOf`
 */
export function readFileAt(view: View, path: string): Buffer {
  return Buffer.from(hostBytes(hostFileOf(view, path)));
}

/**
 * The text of the file at `path` of the view, decoded as node decodes a `utf8` read (a byte order mark kept).
 *
 * @throws {NodeJS.ErrnoException} as `hostFileOf`
 */
export function readTextAt(view: View, path: string): string {
  return readFileAt(view, path).toString("utf8");
}

/**
 * The entries of the directory at `path` of the view, links followed to the directory, each named and kinded (a
 * link among them not followed).
 *
 * @throws {NodeJS.ErrnoException} as `entriesOf`
 */
export function readdirAt(view: View, path: string): ListedEntry[] {
  return entriesOf(view, path).map((item) => ({ name: item.name, kind: kindOfEntry(item.entry) }));
}

/**
 * The paths under `root` of the view at any depth, relative to it with `/` between names, in order, of the
 * entries `keep` takes; a link is an entry of its own, never entered, as node's recursive listing has it.
 *
 * @throws {NodeJS.ErrnoException} as `entriesOf`
 */
export function pathsUnderAt(
  view: View,
  root: string,
  keep: (entry: ListedEntry & { readonly path: string }) => boolean,
): string[] {
  type Node = ListedEntry & { readonly path: string };
  const top: Node = { name: "", kind: "directory", path: root };
  const children = (node: Node): Node[] =>
    node.kind === "directory"
      ? readdirAt(view, node.path).map((entry) => ({ ...entry, path: join(node.path, entry.name) }))
      : [];

  return findAll(top, { getChildren: children, predicate: (node) => node !== top && keep(node) })
    .map((node) => relative(root, node.path).split(sep).join("/"))
    .sort();
}

// Whether `directory` of the view holds `marker`: a marker a permission hides, or one reached through a file, is
// no marker, as the host walk reads it; a marker found is declared, an entry of the wrong kind is not.
function marksAt(view: View, directory: string, marker: RepositoryMarker): boolean {
  try {
    return foundAs(
      view,
      join(directory, marker.name),
      (entry) => marker.directory !== true || entry === FRESH || entry.stats.isDirectory(),
    );
  } catch {
    return false;
  }
}

/**
 * The directories from the repository root down to `workspace` over the view, the root being the nearest of
 * `workspace` and its ancestors holding one of `markers`; `workspace` alone when none does. Each marker is looked
 * up through the view, so a fence's fresh entry holds no marker there.
 */
export function repositoryDirectoriesIn(
  view: View,
  workspace: string,
  markers: readonly RepositoryMarker[],
): string[] {
  const from = resolve(workspace);
  const climbed = ancestorDirectories(from);
  const at = climbed.findIndex((directory) =>
    markers.some((marker) => marksAt(view, directory, marker)),
  );

  return at === -1 ? [from] : climbed.slice(0, at + 1).reverse();
}

/**
 * The binds a launch declares from what `reads` reached over `view`, this host's view of the placement (the one the
 * launch's stage prepared, its home view told by the entries the plug-in lays): every entry of this host a read
 * reached outside the tree, from the host entry behind it at the spelling the read walked, which a fence shows
 * read-only where its fresh tree would hide it, so a run inside reads the same bytes the derive read. The one view
 * decides what is declared: a read the placement's view makes counts wherever it lands, a workspace link into a
 * home included (the fence lays the home's copy elsewhere, and the link still names this path); a home read runs
 * through the home view (`homeViewOf`), whose record is nobody's to declare, never told apart by a path's prefix.
 * Each read runs on its own; one the kernel refuses (a directory the process may not search) reaches nothing, and
 * the others still run.
 *
 * @throws {Error} what a read throws short of a denied lookup
 */
export function reachedBinds(view: View, reads: readonly ((view: View) => void)[]): Rebind[] {
  for (const read of reads) {
    try {
      read(view);
    } catch (cause) {
      if (!isDenied(cause)) throw cause;
    }
  }

  return [...view.reached.values()];
}
