// The placement a request runs in: three roots, the harness home, the user home the harness reads `~/...` paths by,
// and the workspace, each the caller's when named and a temp directory otherwise, the workspace claiming the path
// the session claims; what a live run lays from it into the sandbox; and where the sandbox lays the harness home.
// Under the homes, the plug-in's listed paths alone are read, and what a link under the workspace or a listed path
// points at, so nothing else under a caller's real home is ever opened. A workspace inside a repository is refused:
// the fence lays the workspace's tree alone, and a derive on this host would read the repository above it.
import { constants, type Dirent, type Stats } from "node:fs";
import { mkdir, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, posix, relative, resolve, sep } from "node:path";
import {
  type HomePath,
  type HomeRoot,
  isDefaultLayout,
  type Placement,
  type PlacementRoot,
  type Harness as Plugin,
} from "../../harnesses/contract/records.ts";
import { isMissing, repositoryRoot, within } from "../../shared/fs.ts";
import { tempRoot } from "../../shared/temp.ts";
import type { HomeLayout, Laid, LaidFile } from "./records.ts";

const ROOT_NAMES: Readonly<Record<PlacementRoot, string>> = {
  home: "harness home",
  userHome: "user home",
  workspace: "workspace",
};

// The errors by which a link reaches nothing: no target, a file where a directory was needed, a loop of links.
const UNREACHED = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** The roots a caller names for a request; the rest are made. */
export type GivenPlacement = Partial<Record<PlacementRoot, string>>;

/** One path laid from a plug-in's placement entry: the entry, and the path under it (empty for the entry itself). */
interface ReadEntry {
  readonly entry: HomePath;
  readonly laid: Laid;
}

/** One tree being laid: the root it lays under, its real root, the real path of every directory the walk is in, and where its entries go. */
interface Walk {
  readonly root: PlacementRoot;
  readonly real: string;
  readonly inside: readonly string[];
  readonly into: Laid[];
}

/** One directory on the walk's descent: its path as walked, through links, the path it lays under, and its real path. */
interface Level {
  readonly dir: string;
  readonly at: string;
  readonly real: string;
}

// Name order by code unit, so a layout reads the same on every file system.
function byName(a: Dirent, b: Dirent): number {
  if (a.name === b.name) return 0;

  return a.name < b.name ? -1 : 1;
}

// Whether entering the directory at `real` leads the walk back into its own descent: it is, or holds, a directory the
// walk is inside. Every path here is canonical, so the test is by prefix, and it runs before the directory is opened.
function closesCycle(walk: Walk, real: string): boolean {
  return walk.inside.some((inside) => within(real, inside));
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
    if (error instanceof Error && "code" in error && UNREACHED.has(String(error.code))) {
      return undefined;
    }

    throw error;
  }
}

// The regular file at `path`, which `info` describes, laid at `at`: its bytes and its permission bits, the owner's
// read and write bits among them, since the copy's owner is who reads it, a launcher rewrites a laid config, and
// the tree goes with the run.
async function laidFile(
  root: PlacementRoot,
  path: string,
  at: string,
  info: Stats,
): Promise<LaidFile> {
  const mode = (info.mode & 0o777) | constants.S_IRUSR | constants.S_IWUSR;

  return { kind: "file", root, path: at, bytes: await readFile(path), mode };
}

// The link at `path`, laid at `at`: the same link, relative, for a target in the tree, so a harness that tells a
// link from a file sees what the caller has; what it points at for a target outside, since the outside is not
// laid. One that reaches nothing, or reaches what is never laid (a socket, a fifo), lays nothing: nothing stands
// behind it to lay, and a laid link would carry a launcher's write out of the sandbox. The target is read through
// the link's own path, since the resolved one is a decoded string and a name need not be UTF-8; it serves identity.
async function laidLink(walk: Walk, path: string, at: string): Promise<void> {
  const target = await realpathOrNothing(path);
  if (target === undefined) return;

  const info = await stat(path);
  if (!info.isDirectory() && !info.isFile()) return;

  if (within(walk.real, target)) {
    const under = relative(walk.real, target).split(sep).join("/");
    walk.into.push({ kind: "link", root: walk.root, path: at, link: linkTo(at, under) });
    return;
  }

  if (info.isDirectory()) return entriesUnder(walk, { dir: path, at, real: target });
  walk.into.push(await laidFile(walk.root, path, at, info));
}

// What `entry` of `level` lays: a link by its target, a directory whole (its real path the level's plus its name,
// since it is no link), a file as it is; anything else (a socket, a fifo) nothing.
async function laidEntry(walk: Walk, level: Level, entry: Dirent): Promise<void> {
  const path = join(level.dir, entry.name);
  const at = level.at === "" ? entry.name : `${level.at}/${entry.name}`;
  if (entry.isSymbolicLink()) return laidLink(walk, path, at);
  if (entry.isDirectory()) {
    return entriesUnder(walk, { dir: path, at, real: join(level.real, entry.name) });
  }
  if (entry.isFile()) walk.into.push(await laidFile(walk.root, path, at, await stat(path)));
}

// The entries of the directory at `level`, in name order; the directory itself when nothing under it is laid,
// since nothing else would make it, the root excepted, which whoever asked for the tree makes. A directory that
// closes a cycle is refused by the path that reached it, before it is opened.
async function entriesUnder(walk: Walk, level: Level): Promise<void> {
  if (closesCycle(walk, level.real)) {
    throw new Error(`${level.dir} is a symlink cycle: it leads back into a directory above it`);
  }

  const below: Walk = { ...walk, inside: [...walk.inside, level.real] };
  const before = walk.into.length;
  for (const entry of (await readdir(level.dir, { withFileTypes: true })).sort(byName)) {
    await laidEntry(below, level, entry);
  }

  if (walk.into.length === before && level.at !== "") {
    walk.into.push({ kind: "directory", root: walk.root, path: level.at });
  }
}

// Everything under `dir`, whose real path is `real`, laid under `root` by its path under `dir`, as `laidEntry` has
// each entry.
async function treeUnder(root: PlacementRoot, dir: string, real: string): Promise<Laid[]> {
  const into: Laid[] = [];
  await entriesUnder({ root, real, inside: [], into }, { dir, at: "", real });

  return into;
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
// a directory whole, or itself when nothing under it is laid; a file as it is; one that reaches nothing (missing,
// or a link on the way that resolves to nothing), and anything else, nothing. Each is laid at the entry's path,
// the empty path here.
async function readEntry(root: HomeRoot, base: string, path: string): Promise<Laid[]> {
  const target = join(base, path);
  const reached = await realpathOrNothing(target);
  if (reached === undefined) return [];

  const info = await stat(target);
  if (info.isFile()) return [await laidFile(root, target, "", info)];
  if (!info.isDirectory()) return [];

  const laid = await treeUnder(root, target, reached);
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
// repository is refused before either reads it.
function checkRepository(tree: string): void {
  const root = repositoryRoot(tree);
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
 * the homes only the paths the plug-in lists for the caller's placement (the names it knows and the files the
 * caller's own configuration names), each read there and laid at the entry's `at` of the sandbox's placement, else
 * at its own path, where the laid configuration names it by the same text. A file is its bytes and mode, a link to
 * a path in the same tree the same link, a link out of it what it points at, an empty directory itself; a missing
 * path lays nothing, and nothing else under a home is opened but what such a link points at.
 *
 * @throws {Error} the plug-in refuses a path the caller's configuration names, or links lead a tree back into itself
 */
export async function placementLayout(
  plugin: Plugin,
  source: Placement,
): Promise<(destination: Placement) => Laid[]> {
  const workspace = await treeUnder("workspace", source.tree, await realpath(source.tree));
  const read: ReadEntry[] = [];
  for (const entry of plugin.placementPaths(source)) {
    for (const laid of await readEntry(entry.root, source[entry.root], entry.path)) {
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
  checkRepository(dirs.tree);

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
