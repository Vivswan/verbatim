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
import { constants, lstatSync, readdirSync, realpathSync, type Stats, statSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { Effect } from "effect";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import {
  type HomePath,
  type HomeRoot,
  isDefaultLayout,
  type Placement,
  type PlacementRoot,
} from "../../harnesses/contract/records/records.ts";
import { isMissing, isUnreached, repositoryRoot, within } from "../../shared/fs.ts";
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

/** The roots a caller names for a request; the rest are made. */
export type GivenPlacement = Partial<Record<PlacementRoot, string>>;

/** One path laid from a plug-in's placement entry: the entry, and the path under it (empty for the entry itself). */
interface ReadEntry {
  readonly entry: HomePath;
  readonly laid: Laid;
}

/**
 * One tree being laid: the file system it is read from, the root it lays under, the directory it is, its real path,
 * the most entries it may hold, how many the walk has visited, where its entries go, and the tree-relative paths laid
 * already, which a later descent passes over unvisited.
 */
interface Tree {
  readonly fs: WalkFs;
  readonly root: PlacementRoot;
  readonly dir: string;
  readonly real: string;
  readonly bound: number;
  visited: number;
  readonly into: Laid[];
  readonly laidAlready: ReadonlySet<string>;
}

// A whole tree is laid in one descent: nothing is laid already.
const NOTHING_LAID: ReadonlySet<string> = new Set();

// One traversal for both readers: the fence lays a tree asynchronously ahead of a run, and a derive reads what the
// fence would lay synchronously before it reads anything of its own. The walk is written once over the file system
// it is given, each call an effect, and run by the reader (`Effect.runPromise`, `Effect.runSync`), which throws
// what failed it as the call threw it.

/** The file system a walk reads, the host's asynchronous calls or its synchronous ones: each an effect that fails with the call's own error. */
interface WalkFs {
  readonly lstat: (path: string) => Effect.Effect<Stats, NodeJS.ErrnoException>;
  readonly stat: (path: string) => Effect.Effect<Stats, NodeJS.ErrnoException>;
  readonly realpath: (path: string) => Effect.Effect<string, NodeJS.ErrnoException>;
  readonly readdir: (path: string) => Effect.Effect<Buffer[], NodeJS.ErrnoException>;
}

// A file system call's error, as the call threw it.
function asErrno(error: unknown): NodeJS.ErrnoException {
  return error as NodeJS.ErrnoException;
}

const ASYNC_FS: WalkFs = {
  lstat: (path) => Effect.tryPromise({ try: () => lstat(path), catch: asErrno }),
  stat: (path) => Effect.tryPromise({ try: () => stat(path), catch: asErrno }),
  realpath: (path) => Effect.tryPromise({ try: () => realpath(path), catch: asErrno }),
  readdir: (path) =>
    Effect.tryPromise({ try: () => readdir(path, { encoding: "buffer" }), catch: asErrno }),
};

// The real path is the kernel's (`realpathSync.native`): the library's resolver normalizes a link's text by name
// before it walks, so a `..` after a link in the text climbs the wrong directory; the asynchronous call is native.
const SYNC_FS: WalkFs = {
  lstat: (path) => Effect.try({ try: () => lstatSync(path), catch: asErrno }),
  stat: (path) => Effect.try({ try: () => statSync(path), catch: asErrno }),
  realpath: (path) => Effect.try({ try: () => realpathSync.native(path), catch: asErrno }),
  readdir: (path) =>
    Effect.try({ try: () => readdirSync(path, { encoding: "buffer" }), catch: asErrno }),
};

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

// The names a directory listed, as text: one outside UTF-8 has no text any path string carries (a decoded one
// would stat a path that is not there, or its twin spelled with the replacement character), so the listing is
// refused by that name's bytes before any entry is read, as src/shared/temp.ts refuses such a temp directory.
function utf8Names(dir: string, listed: readonly Buffer[]): string[] {
  const outside = listed.find((name) => !isUtf8(name));
  if (outside !== undefined) {
    throw new Error(
      `an entry of ${dir} is named outside UTF-8 (${outside.toString("hex")}), which no path string carries`,
    );
  }

  return listed.map((name) => name.toString()).sort();
}

// One more entry of `tree` visited, refused by its path past the bound.
function countEntry(tree: Tree, path: string): void {
  tree.visited += 1;
  if (tree.visited > tree.bound) {
    throw new Error(`${tree.dir} has more than ${tree.bound} entries: the walk stopped at ${path}`);
  }
}

// A directory that closes a cycle is refused by the link that reached it and the directory it leads back to.
function cycleError(level: Level): Error {
  return new Error(
    `${level.dir} is a symlink cycle: it leads back to ${level.real}, a directory above it`,
  );
}

// The text of a link laid at `at` that reaches `target`, both paths under one root: relative, since the root moves.
function linkTo(at: string, target: string): string {
  const text = posix.relative(posix.dirname(`/${at}`), `/${target}`);

  return text === "" ? "." : text;
}

// The regular file at `path`, which `info` describes, laid at `at` as a copy made when the tree is, with its
// permission bits, the owner's read and write bits among them, since the copy's owner is who reads it, a launcher
// rewrites a laid config, and the tree goes with the run. Nothing is read here, so no tree is copied before every
// tree is walked.
function laidCopy(root: PlacementRoot, path: string, at: string, info: Stats): LaidCopy {
  const mode = (info.mode & 0o777) | constants.S_IRUSR | constants.S_IWUSR;

  return { kind: "copy", root, path: at, from: path, mode };
}

// The real path at `path`, or nothing for a link that reaches no file or directory.
function realpathOrNothing(
  fs: WalkFs,
  path: string,
): Effect.Effect<string | undefined, NodeJS.ErrnoException> {
  return fs.realpath(path).pipe(Effect.catchIf(isUnreached, () => Effect.succeed(undefined)));
}

// The link at `path`, laid at `at`: the same link, relative, for a target in the tree, so a harness that tells a
// link from a file sees what the caller has; what it points at for a target outside, since the outside is not
// laid. One that reaches nothing, or reaches what is never laid (a socket, a fifo), lays nothing: nothing stands
// behind it to lay, and a laid link would carry a launcher's write out of the sandbox. The target is read through
// the link's own path, since the resolved one is a decoded string and a name need not be UTF-8; it serves identity.
function laidLink(tree: Tree, level: Level, path: string, at: string): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const target = yield* realpathOrNothing(tree.fs, path);
    if (target === undefined) return;

    const info = yield* tree.fs.stat(path);
    if (!info.isDirectory() && !info.isFile()) return;

    if (within(tree.real, target)) {
      const under = relative(tree.real, target).split(sep).join("/");
      tree.into.push({ kind: "link", root: tree.root, path: at, link: linkTo(at, under) });
      return;
    }

    if (info.isDirectory()) {
      yield* entriesUnder(tree, below(level, path, at, target));
      return;
    }
    tree.into.push(laidCopy(tree.root, path, at, info));
  });
}

// One entry of `level`, by name: passed over unvisited where it is laid already; else counted against the tree's
// bound and refused by its path past it, then laid by what its own lstat says stands there: a link by its target, a
// directory whole (its real path the level's plus its name, since it is no link), a file as a copy; anything else
// (a socket, a fifo) nothing.
function laidEntry(tree: Tree, level: Level, name: string): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const at = level.at === "" ? name : `${level.at}/${name}`;
    if (tree.laidAlready.has(at)) return;

    const path = join(level.dir, name);
    countEntry(tree, path);

    const info = yield* tree.fs.lstat(path);
    if (info.isSymbolicLink()) yield* laidLink(tree, level, path, at);
    else if (info.isDirectory()) {
      yield* entriesUnder(tree, below(level, path, at, join(level.real, name)));
    } else if (info.isFile()) tree.into.push(laidCopy(tree.root, path, at, info));
  });
}

// The entries of the directory at `level`, in name order (`utf8Names`); the directory itself when nothing under it
// is laid, since nothing else would make it, the root excepted, which whoever asked for the tree makes. A directory
// that closes a cycle is refused by the link that reached it and the directory it leads back to, before it is opened.
function entriesUnder(tree: Tree, level: Level): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    if (closesCycle(level)) return yield* Effect.fail(cycleError(level));

    const before = tree.into.length;
    for (const name of utf8Names(level.dir, yield* tree.fs.readdir(level.dir))) {
      yield* laidEntry(tree, level, name);
    }

    if (tree.into.length === before && level.at !== "") {
      tree.into.push({ kind: "directory", root: tree.root, path: level.at });
    }
  });
}

// Everything under `dir`, whose real path is `real`, laid under `root` by its path under `dir`, as `laidEntry` has
// each entry, no more than `bound` of them visited. An entry missing when it is read after a listing named it (at
// its stat or its own listing) is the tree changing under the run: refused by the path the error names, never
// passed over.
//
// fsPromises.cp and fs-extra's copy lay as they walk, with one dereference switch for every link.
// cp spells a link `b -> ../a` inside the tree as the source's absolute `a`, and fs-extra keeps an outside link
// pointing out of the laid tree.
function treeLaid(
  fs: WalkFs,
  root: PlacementRoot,
  dir: string,
  real: string,
  bound: number,
): Effect.Effect<Laid[], Error> {
  const tree: Tree = {
    fs,
    root,
    dir,
    real,
    bound,
    visited: 0,
    into: [],
    laidAlready: NOTHING_LAID,
  };

  return entriesUnder(tree, { dir, at: "", real, inside: [] }).pipe(
    Effect.catchIf(isMissing, (error) => Effect.fail(listedThenMissing(error, dir))),
    Effect.map(() => tree.into),
  );
}

async function treeUnder(
  root: PlacementRoot,
  dir: string,
  real: string,
  bound: number,
): Promise<Laid[]> {
  return Effect.runPromise(treeLaid(ASYNC_FS, root, dir, real, bound));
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
function entryLaid(
  fs: WalkFs,
  root: PlacementRoot,
  base: string,
  path: string,
  bound: number,
): Effect.Effect<Laid[], Error> {
  return Effect.gen(function* () {
    const target = join(base, path);
    const reached = yield* realpathOrNothing(fs, target);
    if (reached === undefined) return [];

    const info = yield* fs
      .stat(target)
      .pipe(Effect.catchIf(isMissing, (error) => Effect.fail(listedThenMissing(error, target))));
    if (info.isFile()) return [laidCopy(root, target, "", info)];
    if (!info.isDirectory()) return [];

    const laid = yield* treeLaid(fs, root, target, reached, bound);

    return laid.length === 0 ? [{ kind: "directory", root, path: "" }] : laid;
  });
}

async function readEntry(
  root: HomeRoot,
  base: string,
  path: string,
  bound: number,
): Promise<Laid[]> {
  return Effect.runPromise(entryLaid(ASYNC_FS, root, base, path, bound));
}

/** `readEntry` for a reader that cannot wait: a plug-in's listed path under `base`, laid as the fence lays it. */
export function readEntrySync(
  root: PlacementRoot,
  base: string,
  path: string,
  bound = LAID_ENTRY_BOUND,
): Laid[] {
  return Effect.runSync(entryLaid(SYNC_FS, root, base, path, bound));
}

// The tree-relative path a laid link at `at` points to, in the fence's own spelling; the tree's root is the empty path.
function linkedAt(at: string, link: string): string {
  const pointed = posix.normalize(posix.join(posix.dirname(at), link));

  return pointed === "." ? "" : pointed;
}

// Whether a tree-relative path lies under one laid already (the empty path is the whole tree).
function coveredBy(laid: ReadonlySet<string>, at: string): boolean {
  return [...laid].some((done) => done === "" || at === done || at.startsWith(`${done}/`));
}

/** One step of a reachable laying: the tree-relative path it laid, and the path the way goes on at where a link on the way redirected it. */
interface LaidStep {
  readonly done: string;
  readonly next?: string;
}

// What stands at a host path on the way to a laid entry: a link, another entry, or nothing (a path or a link on
// the way that reaches nothing).
function standingAt(
  fs: WalkFs,
  path: string,
): Effect.Effect<"link" | "entry" | undefined, NodeJS.ErrnoException> {
  return fs.lstat(path).pipe(
    Effect.map((info) => (info.isSymbolicLink() ? "link" : "entry")),
    Effect.catchIf(isUnreached, () => Effect.succeed(undefined)),
  );
}

// Lays the first `depth` names of a tree-relative path as the walker lays an entry of its directory (one laid
// already stands as it is). A link short of the whole path redirects the rest of the way through its laid text
// (the fence lays a link where it stands, and the harness reaches the rest through it); one laid as what it
// reaches holds the rest under it, and one laid nowhere leads nowhere.
function layPrefix(
  tree: Tree,
  names: readonly string[],
  depth: number,
): Effect.Effect<LaidStep, Error> {
  return Effect.gen(function* () {
    const done = names.slice(0, depth).join("/");
    const path = join(tree.real, ...names.slice(0, depth));
    const parent = dirname(path);
    const real = (yield* realpathOrNothing(tree.fs, parent)) ?? parent;
    const parentAt = posix.dirname(`/${done}`).slice(1);
    yield* laidEntry(tree, { dir: parent, at: parentAt, real, inside: [] }, basename(path));

    const link = tree.into.find((entry) => entry.path === done);
    if (depth === names.length || link?.kind !== "link") return { done };

    const rest = [linkedAt(done, link.link), ...names.slice(depth)].filter((name) => name !== "");
    return { done, next: rest.join("/") };
  });
}

// Lays what stands at the tree-relative `at`: the whole tree for the empty path; else the first link on the way to
// it, or the entry at `at` itself. Nothing where nothing stands there, as the fence lays nothing for a link's
// target that is gone.
function layAt(tree: Tree, at: string): Effect.Effect<LaidStep | undefined, Error> {
  return Effect.gen(function* () {
    if (at === "") {
      yield* entriesUnder(tree, { dir: tree.real, at: "", real: tree.real, inside: [] });
      return { done: "" };
    }

    const names = at.split("/");
    for (let depth = 1; depth <= names.length; depth += 1) {
      const standing = yield* standingAt(tree.fs, join(tree.real, ...names.slice(0, depth)));
      if (standing === undefined) return undefined;
      if (standing === "link" || depth === names.length)
        return yield* layPrefix(tree, names, depth);
    }

    return undefined;
  });
}

// The tree-relative paths a step's laid entries point past it: the way a link on the way redirected, then what each
// laid link points at, the redirecting link's own target excepted (the corner goes on through it, not into it).
function pointedPast(laid: readonly Laid[], step: LaidStep): string[] {
  const pointed = laid.flatMap((entry) =>
    entry.kind === "link" && !(step.next !== undefined && entry.path === step.done)
      ? [linkedAt(entry.path, entry.link)]
      : [],
  );

  return step.next === undefined ? pointed : [step.next, ...pointed];
}

// What a walk from `start` can reach of the tree, laid: `start` whole (through any link on the way), then whatever
// inside the tree a laid link points at and nothing laid yet, until no link points past what is laid. A descent
// passes over what is laid already (a descendant laid before an ancestor a link reached), so each entry is visited
// once and counted once, as the fence visits the tree; a link laid on the way covers nothing under its own path,
// which the harness reaches through the link, so a later path under it is redirected, never passed over.
function reachableLaid(
  fs: WalkFs,
  root: PlacementRoot,
  treeReal: string,
  start: string,
  bound: number,
): Effect.Effect<Laid[], Error> {
  return Effect.gen(function* () {
    const laid = new Set<string>();
    const covered = new Set<string>();
    const tree: Tree = {
      fs,
      root,
      dir: treeReal,
      real: treeReal,
      bound,
      visited: 0,
      into: [],
      laidAlready: laid,
    };
    const queue = [relative(treeReal, start).split(sep).join("/")];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      if (coveredBy(covered, at)) continue;

      const from = tree.into.length;
      const step = yield* layAt(tree, at);
      if (step === undefined) continue;

      laid.add(step.done);
      if (step.next === undefined) covered.add(step.done);
      queue.push(...pointedPast(tree.into.slice(from), step));
    }

    return tree.into;
  });
}

/**
 * What the fence lays of the tree at `treeReal` that a walk from `start`, a directory under it, can reach; every path
 * under the tree's root, as the fence lays the tree whole. For a reader that walks one corner of a tree the fence
 * lays whole and must not pay for the rest.
 */
export function laidReachableSync(
  root: PlacementRoot,
  treeReal: string,
  start: string,
  bound = LAID_ENTRY_BOUND,
): Laid[] {
  return Effect.runSync(reachableLaid(SYNC_FS, root, treeReal, start, bound));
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
