// The placement a request runs in: three roots, the harness home, the user home the harness reads `~/...` paths by,
// and the workspace, each the caller's when named and a temp directory otherwise, the workspace claiming the path
// the session claims; what a live run lays from it into the sandbox; and where the sandbox lays the harness home.
//
// Under the homes, the plug-in's listed paths alone are read, and what a link under the workspace or a listed path
// points at, so nothing else under the caller's home is ever opened.
//
// A workspace inside a repository is refused:
// the fence lays the workspace's tree alone, and a derive on this host would read the repository above it.
//
// Each
// tree is walked whole before a file of it is copied, and no further than a declared count of entries, so a cwd
// recorded at a home directory refuses by name instead of walking until a caller's timeout.
import { isUtf8 } from "node:buffer";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { join, posix, relative, resolve, sep } from "node:path";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import {
  type HomePath,
  type HomeRoot,
  isDefaultLayout,
  type Placement,
  type PlacementRoot,
} from "../../harnesses/contract/records/records.ts";
import { errorCode, isMissing, repositoryRoot, within } from "../../shared/fs.ts";
import { tempRoot } from "../../shared/temp.ts";
import type { HomeLayout, Laid, LaidCopy } from "./records.ts";
import { listedThenMissing } from "./util.ts";

const ROOT_NAMES: Readonly<Record<PlacementRoot, string>> = {
  home: "harness home",
  userHome: "user home",
  workspace: "workspace",
};

/** The most directory entries one laid tree may hold, the workspace or a listed home path: a checkout with its node_modules is tens of thousands, a home directory hundreds of thousands. */
const LAID_ENTRY_BOUND = 100_000;

// The errors by which a link reaches nothing: no target, a file where a directory was needed, a loop of links.
const UNREACHED = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** The roots a caller names for a request; the rest are made. */
export type GivenPlacement = Partial<Record<PlacementRoot, string>>;

/** One path laid from a plug-in's placement entry: the entry, and the path under it (empty for the entry itself). */
interface ReadEntry {
  readonly entry: HomePath;
  readonly laid: Laid;
}

/** One tree being laid: the root it lays under, the directory it is, its real path, the most entries it may hold, how many the walk has visited, and where its entries go. */
interface Tree {
  readonly root: PlacementRoot;
  readonly dir: string;
  readonly real: string;
  readonly bound: number;
  visited: number;
  readonly into: Laid[];
}

/** One directory on the walk's descent: its path as walked, through links, the path it lays under, its real path, and the real path of every directory above it on the descent. */
interface Level {
  readonly dir: string;
  readonly at: string;
  readonly real: string;
  readonly inside: readonly string[];
}

// Whether entering the directory at `level` leads the walk back into its own descent: its real path is, or holds, a
// directory above it. Every path here is canonical, so the test is by prefix, and it runs before the directory is
// opened.
function closesCycle(level: Level): boolean {
  return level.inside.some((inside) => within(level.real, inside));
}

// The directory `dir` entered from `level`: its path as walked, the path it lays under, its real path, and the
// descent grown by the level left.
function below(level: Level, dir: string, at: string, real: string): Level {
  return { dir, at, real, inside: [...level.inside, level.real] };
}

// The text of a link laid at `at` that reaches `target`, both paths under one root: relative, since the root moves.
function linkTo(at: string, target: string): string {
  const text = posix.relative(posix.dirname(`/${at}`), `/${target}`);

  return text === "" ? "." : text;
}

// The real path at `path`, or nothing for a link that reaches no file or directory.
async function realpathOrNothing(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = errorCode(error);
    if (code !== undefined && UNREACHED.has(code)) {
      return undefined;
    }

    throw error;
  }
}

// The regular file at `path`, which `info` describes, laid at `at` as a copy made when the tree is, with its
// permission bits, the owner's read and write bits among them, since the copy's owner is who reads it, a launcher
// rewrites a laid config, and the tree goes with the run. Nothing is read here, so no tree is copied before every
// tree is walked.
function laidCopy(root: PlacementRoot, path: string, at: string, info: Stats): LaidCopy {
  const mode = (info.mode & 0o777) | constants.S_IRUSR | constants.S_IWUSR;

  return { kind: "copy", root, path: at, from: path, mode };
}

// The link at `path`, laid at `at`: the same link, relative, for a target in the tree, so a harness that tells a
// link from a file sees what the caller has; what it points at for a target outside, since the outside is not
// laid. One that reaches nothing, or reaches what is never laid (a socket, a fifo), lays nothing: nothing stands
// behind it to lay, and a laid link would carry a launcher's write out of the sandbox. The target is read through
// the link's own path, since the resolved one is a decoded string and a name need not be UTF-8; it serves identity.
async function laidLink(tree: Tree, level: Level, path: string, at: string): Promise<void> {
  const target = await realpathOrNothing(path);
  if (target === undefined) return;

  const info = await stat(path);
  if (!info.isDirectory() && !info.isFile()) return;

  if (within(tree.real, target)) {
    const under = relative(tree.real, target).split(sep).join("/");
    tree.into.push({ kind: "link", root: tree.root, path: at, link: linkTo(at, under) });
    return;
  }

  if (info.isDirectory()) return entriesUnder(tree, below(level, path, at, target));
  tree.into.push(laidCopy(tree.root, path, at, info));
}

// One entry of `level`, by name: counted against the tree's bound and refused by its path past it, then laid by
// what its own lstat says stands there: a link by its target, a directory whole (its real path the level's plus its
// name, since it is no link), a file as a copy; anything else (a socket, a fifo) nothing.
async function laidEntry(tree: Tree, level: Level, name: string): Promise<void> {
  const path = join(level.dir, name);
  tree.visited += 1;
  if (tree.visited > tree.bound) {
    throw new Error(`${tree.dir} has more than ${tree.bound} entries: the walk stopped at ${path}`);
  }

  const at = level.at === "" ? name : `${level.at}/${name}`;
  const info = await lstat(path);
  if (info.isSymbolicLink()) return laidLink(tree, level, path, at);
  if (info.isDirectory()) return entriesUnder(tree, below(level, path, at, join(level.real, name)));
  if (info.isFile()) tree.into.push(laidCopy(tree.root, path, at, info));
}

// The names the directory `dir` lists, in code unit order, so a layout reads the same on every file system. A name
// outside UTF-8 has no text any path string carries (a decoded one would stat a path that is not there, or its twin
// spelled with the replacement character), so the listing is refused by that name's bytes before any entry is
// read, as src/shared/temp.ts refuses such a temp directory.
async function namesUnder(dir: string): Promise<string[]> {
  const listed = await readdir(dir, { encoding: "buffer" });
  const outside = listed.find((name) => !isUtf8(name));
  if (outside !== undefined) {
    throw new Error(
      `an entry of ${dir} is named outside UTF-8 (${outside.toString("hex")}), which no path string carries`,
    );
  }

  return listed.map((name) => name.toString()).sort();
}

// The entries of the directory at `level`, in name order; the directory itself when nothing under it is laid,
// since nothing else would make it, the root excepted, which whoever asked for the tree makes. A directory that
// closes a cycle is refused by the link that reached it and the directory it leads back to, before it is opened.
async function entriesUnder(tree: Tree, level: Level): Promise<void> {
  if (closesCycle(level)) {
    throw new Error(
      `${level.dir} is a symlink cycle: it leads back to ${level.real}, a directory above it`,
    );
  }

  const before = tree.into.length;
  for (const name of await namesUnder(level.dir)) {
    await laidEntry(tree, level, name);
  }

  if (tree.into.length === before && level.at !== "") {
    tree.into.push({ kind: "directory", root: tree.root, path: level.at });
  }
}

// Everything under `dir`, whose real path is `real`, laid under `root` by its path under `dir`, as `laidEntry` has
// each entry, no more than `bound` of them visited. An entry missing when it is read after a listing named it (at
// its stat or its own listing) is the tree changing under the run: refused by the path the error names, never
// passed over.
//
// fsPromises.cp and fs-extra's copy lay as they walk, with one dereference switch for every link.
// cp spells a link `b -> ../a` inside the tree as the source's absolute `a`, and fs-extra keeps an outside link
// pointing out of the laid tree.
async function treeUnder(
  root: PlacementRoot,
  dir: string,
  real: string,
  bound: number,
): Promise<Laid[]> {
  const tree: Tree = { root, dir, real, bound, visited: 0, into: [] };
  try {
    await entriesUnder(tree, { dir, at: "", real, inside: [] });
  } catch (error) {
    if (isMissing(error)) throw listedThenMissing(error, dir);

    throw error;
  }

  return tree.into;
}

// What stands at a path: its stat, or nothing when the path or one of its parents is missing.
async function statOrNothing(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

// A plug-in's listed path, read through its links, since it names a file or a directory and is no entry of a tree:
// a directory whole, or itself when nothing under it is laid; a file as a copy; one that reaches nothing (missing,
// or a link on the way that resolves to nothing), and anything else, nothing; one gone between its resolution and
// its stat is refused as a tree that changed. Each is laid at the entry's path, the empty path here.
async function readEntry(
  root: HomeRoot,
  base: string,
  path: string,
  bound: number,
): Promise<Laid[]> {
  const target = join(base, path);
  const reached = await realpathOrNothing(target);
  if (reached === undefined) return [];

  let info: Stats;
  try {
    info = await stat(target);
  } catch (error) {
    if (isMissing(error)) throw listedThenMissing(error, target);

    throw error;
  }
  if (info.isFile()) return [laidCopy(root, target, "", info)];
  if (!info.isDirectory()) return [];

  const laid = await treeUnder(root, target, reached, bound);
  if (laid.length === 0) return [{ kind: "directory", root, path: "" }];

  return laid;
}

// A caller's directory is read as it is: one that is missing or not a directory is refused by its root's name.
async function checkGiven(root: PlacementRoot, dir: string): Promise<void> {
  const info = await statOrNothing(dir);
  if (info === undefined) throw new Error(`the ${ROOT_NAMES[root]} ${dir} does not exist`);
  if (!info.isDirectory()) throw new Error(`the ${ROOT_NAMES[root]} ${dir} is not a directory`);
}

// A derive on this host finds a repository above the tree (a project id's origin, an instruction walk's root) where
// a fenced run, which has the tree alone, finds none, so the two would differ by construction: a tree inside a
// repository, by the markers the plug-in's own walks stop at, is refused before either reads it.
function checkRepository(plugin: Plugin, tree: string): void {
  const root = repositoryRoot(tree, plugin.repositoryMarkers);
  if (root === undefined || root === tree) return;

  throw new Error(
    `the workspace ${tree} is inside the repository at ${root}, which the fence does not carry: name a workspace that is a repository or stands in none`,
  );
}

/**
 * Where the sandbox lays a caller's harness home: the default layout when it is the plug-in's own place under the
 * caller's user home, so the binary runs as a default install does, else apart from the user home's default tree.
 */
export function layoutOf(plugin: Plugin, placement: Placement): HomeLayout {
  return isDefaultLayout(placement, plugin.launch.homeUnder) ? "default" : "apart";
}

/**
 * What a live run lays from a caller's placement, as a function of the sandbox's: the workspace whole, and under
 * the homes only the paths the plug-in lists, each at the entry's `at` of the sandbox's placement, else at its own
 * path. A file is the path it is copied from and its mode, copied when the sandbox's tree is made, so no tree is
 * copied before every tree is walked, and none further than `bound` entries, the module's own when none is named.
 *
 * @throws {Error} the plug-in refuses a path the caller's configuration names, a tree holds more than `bound`
 *   entries, an entry is named outside UTF-8, a link out of a tree leads the walk back to a directory above it, or
 *   an entry is gone when it is read after a listing named it
 */
export async function placementLayout(
  plugin: Plugin,
  source: Placement,
  bound: number = LAID_ENTRY_BOUND,
): Promise<(destination: Placement) => Laid[]> {
  const workspace = await treeUnder("workspace", source.tree, await realpath(source.tree), bound);
  const read: ReadEntry[] = [];
  for (const entry of plugin.placementPaths(source)) {
    for (const laid of await readEntry(entry.root, source[entry.root], entry.path, bound)) {
      read.push({ entry, laid });
    }
  }

  return (destination) => {
    const entries = read.map(({ entry, laid }): Laid => {
      const at = entry.at?.(destination) ?? entry.path;

      return { ...laid, path: laid.path === "" ? at : `${at}/${laid.path}` };
    });

    return [...workspace, ...entries];
  };
}

/**
 * A placement for a request, every root resolved to an absolute path: each root the caller named, read as it is;
 * for the rest, an empty temp user home or workspace that goes when disposed, and the harness home where the plug-in
 * lays it under the user home. The tree is the caller's directory or the temp one; the workspace is `claim` as
 * spelled when the session claims a path of its own (the trajectory's recorded cwd), else the tree. Only a
 * directory under the temp root is made; the plug-in's default under a caller's user home is read as it is. The temp
 * root's removal is registered the moment it exists, so a failure while laying it out leaves nothing.
 *
 * @throws {Error} a directory the caller named is missing or not a directory, or the workspace is inside a repository
 */
export async function placementOf(
  plugin: Plugin,
  given: GivenPlacement,
  claim?: string,
): Promise<Placement & AsyncDisposable> {
  for (const root of Object.keys(ROOT_NAMES) as PlacementRoot[]) {
    const dir = given[root];
    if (dir !== undefined) await checkGiven(root, dir);
  }

  await using stack = new AsyncDisposableStack();
  const scratch =
    given.userHome === undefined || given.workspace === undefined
      ? stack.use(tempRoot("verbatim-request-")).path
      : undefined;
  const dirs = await rootsOf(plugin, given, scratch, claim);
  checkRepository(plugin, dirs.tree);

  const kept = stack.move();

  return { ...dirs, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// The roots: each as given, resolved, else under the scratch and made there. The tree is the real path of the
// directory as spelled (a `..` after a link is walked as the kernel walks it), so a path a derive canonicalizes
// under it (a skill root, say) is still named under the workspace; the claim keeps the spelling the session claims.
async function rootsOf(
  plugin: Plugin,
  given: GivenPlacement,
  scratch: string | undefined,
  claim: string | undefined,
): Promise<Placement> {
  const under = (name: string): string => join(scratch ?? "", name);
  const userHome = resolve(given.userHome ?? under("user-home"));
  const home = resolve(given.home ?? plugin.launch.homeUnder(userHome));
  const workspace = given.workspace ?? under("workspace");
  for (const dir of [userHome, home, resolve(workspace)]) {
    if (scratch !== undefined && within(scratch, dir)) await mkdir(dir, { recursive: true });
  }
  const tree = await realpath(workspace);

  return { userHome, home, workspace: claim ?? tree, tree };
}
