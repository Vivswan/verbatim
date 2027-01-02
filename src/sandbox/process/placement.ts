// The placement a request runs in: three roots, the harness home, the user home the harness reads `~/...` paths by,
// and the workspace, each the caller's when named and a temp directory otherwise, the workspace claiming the path
// the session claims; what a live run lays from it into the sandbox; and where the sandbox lays the harness home.
// The workspace is never walked or copied: the fence shows the caller's directory at the claim, whatever it holds.
//
// Under the homes, the plug-in's listed paths alone are read, and what a link under a listed path points at, so
// nothing else under a caller's real home is ever opened.
//
// A workspace inside a repository is refused: the fence shows the workspace's tree alone, and a derive on this host
// would read the repository above it.
import { isUtf8 } from "node:buffer";
import { constants, lstatSync, readdirSync, realpathSync, type Stats, statSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { join, posix, relative, resolve, sep } from "node:path";
import { Effect } from "effect";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import {
  type HomePath,
  type HomeRoot,
  isDefaultLayout,
  normalizedClaim,
  type Placement,
  type PlacementRoot,
  type Roots,
} from "../../harnesses/contract/records/records.ts";
import { repositoryRoot, resolvedDirectory } from "../../shared/fs.ts";
import { isMissing, isUnreached, within } from "../../shared/paths.ts";
import { tempRoot } from "../../shared/temp.ts";
import type { HomeLaid, HomeLayout, LaidCopy } from "./records.ts";
import { listedThenMissing } from "./util.ts";

const ROOT_NAMES: Readonly<Record<PlacementRoot, string>> = {
  home: "harness home",
  userHome: "user home",
  workspace: "workspace",
};

/** The roots a caller names for a request; the rest are made. */
export type GivenPlacement = Partial<Record<PlacementRoot, string>>;

/** One path laid from a plug-in's placement entry: the entry, and the path under it (empty for the entry itself). */
interface ReadEntry {
  readonly entry: HomePath;
  readonly laid: HomeLaid;
}

/** One tree being laid: the file system it is read from, the home root it lays under, its real path, and where its entries go. */
interface Tree {
  readonly fs: WalkFs;
  readonly root: HomeRoot;
  readonly real: string;
  readonly into: HomeLaid[];
}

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
function laidCopy(root: HomeRoot, path: string, at: string, info: Stats): LaidCopy & HomeLaid {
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

// One entry of `level`, by name, laid by what its own lstat says stands there: a link by its target, a directory
// whole (its real path the level's plus its name, since it is no link), a file as a copy; anything else (a socket,
// a fifo) nothing.
function laidEntry(tree: Tree, level: Level, name: string): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const at = level.at === "" ? name : `${level.at}/${name}`;
    const path = join(level.dir, name);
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
// each entry. An entry missing when it is read after a listing named it (at its stat or its own listing) is the
// tree changing under the run: refused by the path the error names, never passed over.
//
// fsPromises.cp and fs-extra's copy lay as they walk, with one dereference switch for every link. With cp's
// default `verbatimSymlinks: false`, cp spells a link `b -> ../a` inside the tree as the source's absolute `a`
// (`verbatimSymlinks: true` keeps the link text verbatim, and `dereference: true` dereferences inside links
// too), and fs-extra keeps an outside link pointing out of the laid tree; neither option gives the walk's
// per-target policy.
function treeLaid(
  fs: WalkFs,
  root: HomeRoot,
  dir: string,
  real: string,
): Effect.Effect<HomeLaid[], Error> {
  const tree: Tree = { fs, root, real, into: [] };

  return entriesUnder(tree, { dir, at: "", real, inside: [] }).pipe(
    Effect.catchIf(isMissing, (error) => Effect.fail(listedThenMissing(error, dir))),
    Effect.map(() => tree.into),
  );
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
  root: HomeRoot,
  base: string,
  path: string,
): Effect.Effect<HomeLaid[], Error> {
  return Effect.gen(function* () {
    const target = join(base, path);
    const reached = yield* realpathOrNothing(fs, target);
    if (reached === undefined) return [];

    const info = yield* fs
      .stat(target)
      .pipe(Effect.catchIf(isMissing, (error) => Effect.fail(listedThenMissing(error, target))));
    if (info.isFile()) return [laidCopy(root, target, "", info)];
    if (!info.isDirectory()) return [];

    const laid = yield* treeLaid(fs, root, target, reached);

    return laid.length === 0 ? [{ kind: "directory", root, path: "" }] : laid;
  });
}

async function readEntry(root: HomeRoot, base: string, path: string): Promise<HomeLaid[]> {
  return Effect.runPromise(entryLaid(ASYNC_FS, root, base, path));
}

/** `readEntry` for a reader that cannot wait: a plug-in's listed path under `base`, laid as the fence lays it. */
export function readEntrySync(root: HomeRoot, base: string, path: string): HomeLaid[] {
  return Effect.runSync(entryLaid(SYNC_FS, root, base, path));
}

// A caller's directory is read as it is: one that is missing or not a directory is refused by its root's name.
async function checkGiven(root: PlacementRoot, dir: string): Promise<void> {
  const info = await statOrNothing(dir);
  if (info === undefined) throw new Error(`the ${ROOT_NAMES[root]} ${dir} does not exist`);
  if (!info.isDirectory()) throw new Error(`the ${ROOT_NAMES[root]} ${dir} is not a directory`);
}

/**
 * Refuses a tree inside a repository, by the markers the plug-in's own walks stop at: a derive on this host finds
 * the repository above the tree (a project id's origin, an instruction walk's root) where a fenced run, which has
 * the tree alone, finds none, so the two would differ by construction, and neither reads it.
 *
 * @throws {Error} the tree sits inside a repository whose root is above it
 */
export function checkRepository(plugin: Plugin, tree: string): void {
  const root = repositoryRoot(tree, plugin.repositoryMarkers);
  if (root === undefined || root === tree) return;

  throw new Error(
    `the workspace ${tree} is inside the repository at ${root}, which the fence does not carry: name a workspace that is a repository or stands in none`,
  );
}

/**
 * Where the sandbox lays a caller's harness home: the default layout when it is the plug-in's own place under the
 * caller's user home (`homeUnder`, the plug-in's rule), so the binary runs as a default install does, else apart
 * from the user home's default tree.
 */
export function layoutOf(placement: Roots, homeUnder: (userHome: string) => string): HomeLayout {
  return isDefaultLayout(placement, homeUnder) ? "default" : "apart";
}

/**
 * What a live run lays from a caller's placement, as a function of the sandbox's: under the homes, the paths the
 * plug-in lists for the caller's placement (the names it knows and the files the caller's own configuration
 * names), each read there and laid at the entry's `at` of the sandbox's placement, else at its own path, where the
 * laid configuration names it by the same text. A file is the path it is copied from and its mode, copied when the
 * sandbox's tree is made, so no tree is copied before every tree is walked; a link to a path in the same tree is
 * the same link, a link out of it what it points at, an empty directory itself; a missing path lays nothing, and
 * nothing else under a home is opened but what such a link points at. The layout never walks or copies the
 * workspace: the fence shows the caller's directory itself where the harness has it, and what a plug-in lists from
 * it (a repository's configuration a derive reads) is a listed path like any other.
 *
 * @throws {Error} the plug-in refuses a path the caller's configuration names, an entry is named outside UTF-8, a
 *   link out of a tree leads the walk back to a directory above it, or an entry is gone when it is read after a
 *   listing named it
 */
export async function placementLayout(
  plugin: Plugin,
  source: Placement,
): Promise<(destination: Placement) => HomeLaid[]> {
  const read: ReadEntry[] = [];
  for (const entry of plugin.placementPaths(source)) {
    for (const laid of await readEntry(entry.root, source[entry.root], entry.path)) {
      read.push({ entry, laid });
    }
  }

  return (destination) =>
    read.map(({ entry, laid }): HomeLaid => {
      const at = entry.at?.(destination) ?? entry.path;

      return { ...laid, path: laid.path === "" ? at : `${at}/${laid.path}` };
    });
}

/** A caller's homes as the `named` form takes them: the harness home, the user home, or both. */
export type NamedHomes =
  | { readonly home: string; readonly userHome?: string }
  | { readonly home?: undefined; readonly userHome: string };

/**
 * What an operation asks the placement's resolver for, by the shape of its homes, which no call site decides.
 * `directory`: a tree it binds or lays at the claim (`request`): the roots the caller named (`given`, each resolved
 * as the kernel resolves it, the rest made empty under a temp root), a workspace inside a repository refused, and
 * the claim where the session records one (the trajectory's recorded cwd), else the tree. The other two lay no
 * tree, the claim itself read as it stands. `owned`: a harness home the operation made itself or is about to make
 * (the one `to` makes, a laid target's), taken as it stands, with the user home named, resolved, or that home.
 * `named`: a caller's homes (a field resume over the caller's), each resolved as every named root is, the harness
 * home unnamed the plug-in's default under the user home, the user home unnamed an empty temp one that goes when
 * disposed.
 */
export type PlacementAsk =
  | { readonly kind: "directory"; readonly given: GivenPlacement; readonly claim?: string }
  | {
      readonly kind: "owned";
      readonly claim: string;
      readonly home: string;
      readonly userHome?: string;
    }
  | ({ readonly kind: "named"; readonly claim: string } & NamedHomes);

/**
 * The placement an operation runs in, resolved once for every stage of it (the provider's resolution, the
 * admission, the writer, the derive, the launch): each root the caller named as the kernel resolves it
 * (`resolvedDirectory`, so a home spelled through a link and a `..` is the directory the spelling reaches, for
 * every operation alike), a harness home an operation made itself taken as it stands; for the rest, under
 * `directory` and `named`, an empty temp user home, and under `directory` an empty temp workspace, that go when
 * disposed, and the harness home where the plug-in lays it under the user home, read as it is. The claim is
 * absolute and normalized once here (`normalizedClaim`), so every reader of the record sees one spelling. The tree
 * is the directory named or made, as the kernel resolves it, or, under `owned` and `named`, the claim itself. Only a
 * directory under the temp root is made; its removal is registered the moment it exists, so a failure while laying
 * it out leaves nothing.
 *
 * @throws {Error} a directory the caller named is missing, not a directory or outside UTF-8 once resolved; under
 *   `directory`, the workspace is inside a repository
 */
export async function placementOf(
  plugin: Plugin,
  ask: PlacementAsk,
): Promise<Placement & AsyncDisposable> {
  const named = await resolvedRoots(givenOf(ask));
  if (ask.kind === "owned") {
    return { ...ownedRoots(ask, named), [Symbol.asyncDispose]: async () => {} };
  }

  await using stack = new AsyncDisposableStack();
  const scratch =
    named.userHome === undefined || (ask.kind === "directory" && named.workspace === undefined)
      ? stack.use(tempRoot("verbatim-request-")).path
      : undefined;
  const dirs =
    ask.kind === "directory"
      ? await rootsOf(plugin, named, scratch, ask.claim)
      : await namedRoots(plugin, named, scratch, ask.claim);

  const kept = stack.move();

  return { ...dirs, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

// The roots an ask names, which the resolver checks and resolves: the directory form's, the user home beside an
// owned harness home, a caller's homes under `named`.
function givenOf(ask: PlacementAsk): GivenPlacement {
  if (ask.kind === "directory") return ask.given;

  const { userHome } = ask;
  const home = ask.kind === "named" ? ask.home : undefined;

  return {
    ...(home === undefined ? {} : { home }),
    ...(userHome === undefined ? {} : { userHome }),
  };
}

// Each named root checked as a directory this host has and resolved as the kernel resolves it.
async function resolvedRoots(given: GivenPlacement): Promise<GivenPlacement> {
  const resolved: [PlacementRoot, string][] = [];
  for (const root of Object.keys(ROOT_NAMES) as PlacementRoot[]) {
    const dir = given[root];
    if (dir === undefined) continue;

    await checkGiven(root, dir);
    resolved.push([
      root,
      resolvedDirectory(dir, `name a ${ROOT_NAMES[root]} whose resolved path is UTF-8`),
    ]);
  }

  return Object.fromEntries(resolved);
}

// The roots of the owned form: the claim, normalized, is the workspace and the tree; the harness home as spelled,
// the user home resolved, or that home.
function ownedRoots(
  ask: Extract<PlacementAsk, { readonly kind: "owned" }>,
  named: GivenPlacement,
): Placement {
  const workspace = normalizedClaim(ask.claim);
  const home = resolve(ask.home);

  return { userHome: named.userHome ?? home, home, workspace, tree: workspace };
}

// The homes of an ask that owns no harness home: each as named, else under the scratch and made there, the harness
// home the plug-in's default under the user home where unnamed, made where that user home is the scratch one.
async function homesOf(
  plugin: Plugin,
  named: GivenPlacement,
  scratch: string | undefined,
): Promise<Pick<Placement, "userHome" | "home">> {
  const userHome = named.userHome ?? join(scratch ?? "", "user-home");
  const home = resolve(named.home ?? plugin.launch.homeUnder(userHome));
  for (const dir of [userHome, home]) {
    if (scratch !== undefined && within(scratch, dir)) await mkdir(dir, { recursive: true });
  }

  return { userHome, home };
}

// The roots of the named form: the homes (`homesOf`), and the claim, normalized, as the workspace and the tree.
async function namedRoots(
  plugin: Plugin,
  named: GivenPlacement,
  scratch: string | undefined,
  claim: string,
): Promise<Placement> {
  const workspace = normalizedClaim(claim);

  return { ...(await homesOf(plugin, named, scratch)), workspace, tree: workspace };
}

// The roots of the directory form: the homes (`homesOf`) and the tree, as named, else under the scratch and made
// there. The tree is the real path of the directory as spelled (a `..` after a link is walked as the kernel walks
// it), so a path a derive canonicalizes under it (a skill root, say) is still named under the workspace, and one
// inside a repository is refused (`checkRepository`); the claim keeps the spelling the session claims, normalized
// once here (`normalizedClaim`), so every reader of the record sees one spelling.
async function rootsOf(
  plugin: Plugin,
  named: GivenPlacement,
  scratch: string | undefined,
  claim: string | undefined,
): Promise<Placement> {
  const homes = await homesOf(plugin, named, scratch);
  const workspace = named.workspace ?? join(scratch ?? "", "workspace");
  if (scratch !== undefined && within(scratch, workspace))
    await mkdir(workspace, { recursive: true });
  const real = await realpath(workspace);
  checkRepository(plugin, real);

  return { ...homes, workspace: claim === undefined ? real : normalizedClaim(claim), tree: real };
}
