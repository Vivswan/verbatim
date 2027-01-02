// The root plan: how a fence shows the workspace at the path a run claims (the sandbox's own tree bound there, or
// a caller's directory as the read-only lower of an overlay whose upper takes the run's writes), decided once from
// paths alone and rendered by each backend in its own words. The claim's top-level entry is made fresh inside the
// fence, so every ancestor of the claim is new and no mount point is ever made on this host; what the run needs
// under that entry is bound back at its own path; a layered lower stands read-only at its own path too. The bundle,
// the package root verbatim runs from, is no needed tree: a backend binds it from the mounts at a path of its own
// under the temp root. A claim the plan cannot hold is refused with the reason.

import { realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compact, maxBy, memoize, partition, sortBy, uniq, uniqBy } from "es-toolkit";
import which from "which";
import type { PlacementMounts, Rebind } from "../../../harnesses/contract/records/records.ts";
import {
  fencedView,
  HOST_VIEW,
  isStanding,
  linkHolders,
  resolvePath,
} from "../../../harnesses/contract/view/resolve.ts";
import type { Fence } from "../../../profile/store/records.ts";
import { rebased, within } from "../../../shared/paths.ts";
import {
  BINDINGS,
  type Binding,
  type FenceMounts,
  type PlanMount,
  type PlanWorkspace,
  type RootPlan,
} from "./records.ts";

// What a harness launcher finds its interpreter by: `env node` through PATH, as an npm shim does.
const LAUNCHER_INTERPRETER = "node";

const STAGE_DIR = "stage";
/** Under the temp root, the directory a run's overlay upper and work directory are made in, for the fence whose runtime mounts the overlay from this host. */
const UPPER_DIR = "overlay";
// The entries of the host's root a fresh tmpfs would hide the system behind: the programs and libraries the fence's
// own tools and the interpreter need, the configuration, and the kernel's views.
const SYSTEM_ENTRIES: ReadonlySet<string> = new Set([
  "bin",
  "sbin",
  "etc",
  "proc",
  "dev",
  "sys",
  "run",
  "usr",
]);
const LIB_ENTRY = /^lib(32|64|x32)?$/;
/** Why no plan holds a configured spelling: one reaching its place through a link no tree the fence shows carries. */
export const LINK_OUTSIDE = "is a link outside every tree the fence shows";
/**
 * Why no plan holds a link under an entry the fence makes that leads into the claim or to a directory above it:
 * nothing carries it inside, a bind of its target would stand the host's tree over the shown one, and only the
 * fence's whole mount table could say what stands there; refused until that view reads it.
 */
export const CROSSES_CLAIM =
  "is a link under an entry the fence makes into the claim or a directory above it, which nothing carries";
/** Why no plan holds a mount at the root of an entry the fence remakes, a configured or searched path spelled or carried there: a bind there would stand over the fresh entry whole, the host's view in place of the fence's. */
export const AT_FRESH_ROOT = "is the root of an entry the fence makes fresh";
/** The control characters, C0 and C1, and the line separators: a NUL cannot reach a spawn, and no cwd a harness prints on one line holds the rest. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what is refused
const CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

/** What a fence makes fresh, where every path the run needs is bound back: the whole root of an image of its own, or, over the host's tree, the claim's top-level entry and the entries the fence makes fresh besides it (`freshEntries`), listed. */
type Fresh = "root" | readonly string[];

// The entries a fence's tool remakes on its own, which no bind may cover: bwrap's `--dev` makes a new /dev, the
// device nodes and links it lays there all that stands under it inside (its `--proc` binds the host's procfs
// through, the pid namespace being the host's); unshare's prelude leaves the host's root as it is; a container's
// runtime mounts its own /dev, /proc and /sys over the image's, the rest of the root fresh whole.
const REMADE: Readonly<Record<Fence, readonly string[]>> = {
  bwrap: ["/dev"],
  unshare: [],
  container: ["/dev", "/proc", "/sys"],
  none: [],
};

/** The host's temp directory, which a fence holding a mount namespace covers with a tmpfs and binds the run's own trees back under, so a harness that spells it itself leaves nothing on the host. */
export const TEMP_ENTRY = "/tmp";

// When a fence holds a mount namespace, so the temp directory is covered: bwrap always, unshare only while it shows
// a claim (its mount namespace opens with the plan alone), a container never (the image's /tmp is its own).
const TEMP_COVERED: Readonly<Record<Fence, "always" | "placed" | "never">> = {
  bwrap: "always",
  unshare: "placed",
  container: "never",
  none: "never",
};

/** The workspace a plan is asked to show at the claim: the sandbox's own tree, bound, or a caller's directory as the lower of an overlay; the plan puts the upper under the temp root. */
export type PlannedWorkspace =
  | { readonly kind: "bind"; readonly tree: string }
  | { readonly kind: "overlay"; readonly lower: string };

/**
 * What a plan is made from: the claim, the workspace to show there, the temp root it sits under, the trees the run
 * needs where they are, written (`needed`) and read (`readOnly`), a claim over or under one refused, what a
 * launcher's lookup passes through, each bound read-only from its real place at the path the lookup names, the
 * paths the launch's configuration names, each from its real place at its spelling, read-only, and what the fence
 * makes fresh; a searched or configured path is kept unless the claim holds it or it holds the claim, where the
 * workspace stands in its place.
 */
export interface PlanInput {
  readonly at: string;
  readonly workspace: PlannedWorkspace;
  readonly root: string;
  readonly needed: readonly string[];
  readonly readOnly: readonly string[];
  readonly searched: readonly Rebind[];
  readonly configured: readonly Rebind[];
  readonly fresh: Fresh;
}

/** The trees a fence's run needs where they are, written and read, what its launcher's lookup passes through, the launch's configured paths it shows, and what it makes fresh. */
export interface Trees {
  readonly needed: string[];
  readonly readOnly: string[];
  readonly searched: Rebind[];
  readonly configured: Rebind[];
  readonly fresh: Fresh;
}

/** A claim no plan holds, and why. */
export interface PlanRefusal {
  readonly refused: string;
}

/** The mounts as they will stand, or the configured spelling no tree the fence shows carries, as the refusal spells it. */
type Standing = { readonly mounts: PlanMount[] } | PlanRefusal;

/** The mounts once the links are followed, or the link the fence cannot show, as the refusal spells it. */
type Moved = { readonly mounts: readonly PlanMount[] } | PlanRefusal;

/** A planned workspace as the plan carries it, with the directory it shows at the claim (the tree it binds, or the lower it layers) and the lower alone where it layers one, normalized once. */
interface Planned {
  readonly workspace: PlanWorkspace;
  readonly tree: string;
  readonly lower: string | undefined;
}

// A PATH entry as a rebind: the real directory it is, as the kernel walks it, bound at the entry's own spelling
// (a link's absolute text would be walked from the fresh root inside the fence and reach nothing there); nothing
// where no directory stands (an entry under a file, one that cannot be read).
function searchedDirectory(entry: string): Rebind | undefined {
  try {
    const from = realpathSync.native(entry);

    return statSync(from).isDirectory() ? { from, at: resolve(entry) } : undefined;
  } catch {
    return undefined;
  }
}

function itself(path: string): Rebind {
  return { from: path, at: path };
}

function mount(rebind: Rebind, readOnly: boolean): PlanMount {
  return { ...rebind, readOnly };
}

// What a launcher's lookup passes through: each PATH entry, and for the node the real directories hold, the
// directories its links pass through and its real path, both as the kernel walks them. A harness launcher looks
// its interpreter up through PATH (an npm shim's `env node`), so all of that stays where the launcher looks. A node
// whose link reaches nothing brings no tree.
function searchedTrees(): Rebind[] {
  const directories = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .flatMap((entry) => searchedDirectory(entry) ?? []);
  const node = which.sync(LAUNCHER_INTERPRETER, {
    nothrow: true,
    path: directories.map((directory) => directory.from).join(delimiter),
  });
  if (node === null) return directories;

  try {
    return [...directories, ...linkHolders(node).map(itself), itself(realpathSync.native(node))];
  } catch {
    return directories;
  }
}

function once(paths: readonly string[]): string[] {
  return uniq(paths).filter((path) => path !== sep);
}

// Rebinds by their path, the first at each path kept, none at the root.
function onceAt<T extends Rebind>(rebinds: readonly T[]): T[] {
  return uniqBy(rebinds, (rebind) => rebind.at).filter((rebind) => rebind.at !== sep);
}

/** A run's claim as the plan reads it: the path the workspace is claimed at, and the tree the fence shows there. */
interface Claimed {
  readonly at: string;
  readonly tree: string;
}

// The one reader of this host a plan makes, each path walked once, as the fence's kernel would walk it: over the
// fenced view of the claim (`fencedView`), where the claim's ancestors are directories whatever this host holds
// there and the tree stands at the claim, so a walk never enters this host's directory there (absent, a link, or
// closed to this user). `real` is the place a path reaches, as the fence spells it: a host path, a directory the
// fence makes above the claim, or a place under the claim, where a walk ending short in the tree still names
// the claim's place (the tree a plan is made for may not stand yet); nothing where it reaches no directory or file.
// `links` is the links on its way, `passed` the host directories it entered, `departed` the links a `..` took the way
// out of.
// `planFor`, `mountTable` and `remadeTable` each make one.
interface Host {
  readonly real: (path: string) => string | undefined;
  readonly links: (path: string) => readonly string[];
  readonly passed: (path: string) => readonly string[];
  readonly departed: (path: string) => readonly string[];
}

function host(claim: Claimed | undefined): Host {
  const view = claim === undefined ? HOST_VIEW : fencedView(claim.at, claim.tree);
  const placed = memoize((path: string) => resolvePath(path, view));
  const real = (path: string): string | undefined => {
    const walk = placed(path);
    if (isStanding(walk)) return walk.path;

    return (walk.kind === "missing" || walk.kind === "dangling") && walk.layer === "tree"
      ? walk.path
      : undefined;
  };

  return {
    real,
    links: (path) => placed(path).links.map((link) => link.path),
    passed: (path) =>
      placed(path)
        .passed.filter((place) => place.layer === "host")
        .map((place) => place.path),
    departed: (path) => placed(path).departed.map((link) => link.path),
  };
}

// A tree at its own path as a mount. Its source is the real place the path reaches on this host, read through the
// plan's one reader. A tree spelled through a link (an npm launcher's optional package at the link pnpm lays) is
// then a mount like a configured spelling. A path nothing stands at keeps its spelling as its source.
function ownTree(path: string, readOnly: boolean, host: Host): PlanMount {
  return { from: host.real(path) ?? path, at: path, readOnly };
}

// Whether a spelling reaches its place through a link on its path on this host: the real place it reaches differs
// from it. A spelling nothing stands at on this host reaches nothing through a link.
function throughLink(mount: PlanMount, host: Host): boolean {
  const place = host.real(mount.at);

  return place !== undefined && place !== mount.at;
}

// Whether `other` stands above the path `at`.
function holds(other: PlanMount, at: string): boolean {
  return other.at !== at && within(other.at, at);
}

// The nearest mount above `mount`'s path, the deepest of those holding it; the one whose tree the kernel inside
// the fence reaches the path through.
function nearestHolder(mounts: readonly PlanMount[], mount: PlanMount): PlanMount | undefined {
  return maxBy(
    mounts.filter((other) => holds(other, mount.at)),
    (other) => other.at.length,
  );
}

// Whether the nearest tree holding `mount` shows its source at its path already: the tree's own source reaching the
// same real place at that relative path, in the same mode, so a bind of its own would be made inside that tree for
// nothing. A tree of the other mode shows a different view, and the mount stays (a writable cache under a read-only
// home, a read-only path under the writable cache); a tree further up never decides, the nearest one standing
// between.
function shownBy(cover: PlanMount, mount: PlanMount, host: Host): boolean {
  if (cover.readOnly !== mount.readOnly) return false;

  return host.real(rebased(mount.at, cover.at, cover.from)) === mount.from;
}

// Each path once, the writable mount winning where two name one path, since the run writes through it (picked off
// a writable-first copy, the given order kept otherwise), none at the root.
function eachPathOnce(mounts: readonly PlanMount[]): PlanMount[] {
  const winners = new Set(onceAt(partition(mounts, (mount) => !mount.readOnly).flat()));

  return mounts.filter((mount) => winners.has(mount));
}

// Rebinds at their normalized path, less those the claim holds or that hold the claim: the tree shown at the claim
// stands in their place.
function apartFrom<T extends Rebind>(claim: string | undefined, rebinds: readonly T[]): T[] {
  const normalized = rebinds.map((rebind) => ({ ...rebind, at: resolve(rebind.at) }));
  if (claim === undefined) return normalized;

  return normalized.filter((rebind) => !within(claim, rebind.at) && !within(rebind.at, claim));
}

function depth(mount: PlanMount): number {
  return mount.at.split(sep).length;
}

// A spelling that reaches its place through a link is bound at that place, its source, where a carrier holds the
// spelling: the carrier shows the link as this host has it (the spelling is no mount destination: bwrap refuses a
// link, mkdir trips on a dangling one, a tree bound there would resolve its `..` links against the spelling), and
// the prelude makes the directories to the real place. A carrier is a mount standing at its real place, where the
// kernel inside the fence meets this host's links; a mount kept at a spelling through a link (a PATH link under no
// bound tree) is a directory inside and carries nothing; a spelling the fence does not make is carried by the
// host's own tree, bound through, so it moves too, its real place under the fresh entry then bound where the tmpfs
// would hide it. The hops (`offLinks`' own comment) and the fence's roots are read there. A moved mount may come
// to carry another spelling, so the moves repeat until none is left, the growing list bounding the passes. One
// moved to the root, or into the claim's way, stands nowhere and carries nothing.
function offLinks(
  mounts: readonly PlanMount[],
  claim: Claimed | undefined,
  host: Host,
  made: (at: string) => boolean,
  roots: readonly string[],
): Moved {
  let current = mounts;
  // The passes end at a fixed point; each productive one moves a mount to a real place, where it rests, or adds a
  // hop's mount, so the growing list bounds them.
  for (let pass = 0; pass <= current.length; pass += 1) {
    const carriers = current.filter((mount) => !throughLink(mount, host));
    // A path under the claim is the shown tree's, which the fence binds whole: carried, never a hop (its input: a
    // link inside the workspace, `a/l -> ../b`, on a carried link's way with a `..` after it).
    const carried = (at: string): boolean =>
      !made(at) ||
      (claim !== undefined && within(claim.at, at)) ||
      carriers.some((other) => holds(other, at));
    let refused: string | undefined;
    const moved = current.flatMap((mount) => {
      if (!throughLink(mount, host) || !carried(mount.at)) return [mount];

      // A hop: a link on the way that the fence makes and nothing carries would be missing inside, so what it
      // reaches is bound at its path, as the host's link before it expects; so is a host directory the way enters
      // and leaves (one before a `..`); the directories above the spelling, the place reached and each link are the
      // prelude's to make, and the fence's own roots are never hops. A hop's bind is a directory, whose `..` is
      // the hop's parent where this host's link has its target's: a way that leaves the target by `..` reaches
      // nowhere inside, and the hop is refused, unless both parents are one. The mount itself moves to the place
      // its spelling reaches; a hop leading into the claim's way is left to `standing`, which refuses it.
      const place = host.real(mount.at) ?? mount.at;
      const links = host.links(mount.at);
      const passed = host
        .passed(mount.at)
        .filter((dir) => ![mount.at, place, ...links].some((below) => within(dir, below)));
      const hops = uniq([...links, ...passed]).filter(
        (hop) => made(hop) && !carried(hop) && !roots.includes(hop),
      );
      const departed = host.departed(mount.at);
      const left = hops.find(
        (hop) => departed.includes(hop) && dirname(hop) !== dirname(host.real(hop) ?? hop),
      );
      if (left !== undefined) refused ??= `${left} ${LINK_OUTSIDE}`;

      return [
        { ...mount, at: place },
        ...hops.map((hop) => ({ from: host.real(hop) ?? hop, at: hop, readOnly: mount.readOnly })),
      ];
    });
    if (refused !== undefined) return { refused };
    const next = apartFrom(claim?.at, moved).filter((mount) => mount.at !== sep);
    if (isDeepStrictEqual(next, current)) return { mounts: next };

    current = next;
  }

  return { mounts: current };
}

// The mounts as they will stand, in mount order: the trees given and each configured path's source at its
// spelling, less those the claim holds or that hold the claim; each path once, the writable mount winning; a
// spelling through a link moved to its real place where a bound tree carries the link; a configured spelling the
// fence makes that reaches its place through a link no tree carries is the refusal, by its path whatever list
// named it, since nothing inside would reach it and a tree bound there would misroute its own links; a mount the
// nearest tree holding it shows left out; ancestors first, since a mount made over a path covers every earlier
// mount under it. Links inside a bound tree are shown as this host has them, never followed.
function standing(
  claim: Claimed | undefined,
  trees: readonly PlanMount[],
  configured: readonly Rebind[],
  made: (at: string) => boolean,
  roots: readonly string[],
  host: Host,
): Standing {
  const binds = apartFrom(claim?.at, configured).map((rebind) => mount(rebind, true));
  const spelled = new Set(binds.map((bind) => bind.at));
  const off = offLinks(eachPathOnce([...trees, ...binds]), claim, host, made, roots);
  if ("refused" in off) return off;
  const moved = off.mounts;
  const unreachable = moved.find(
    (each) => spelled.has(each.at) && made(each.at) && throughLink(each, host),
  );
  if (unreachable !== undefined) return { refused: `${unreachable.at} ${LINK_OUTSIDE}` };
  // A mount whose source is the claim's inside, or a directory above the claim (one the fence makes, or the host's,
  // which holds the host's copy of the workspace), would stand the wrong tree at its path.
  const crossing = moved.find(
    (each) =>
      claim !== undefined &&
      each.at !== each.from &&
      (within(claim.at, each.from) || within(each.from, claim.at)),
  );
  if (crossing !== undefined) return { refused: `${crossing.at} ${CROSSES_CLAIM}` };

  const table = eachPathOnce(moved);
  const shown = table.filter((each) => {
    const nearest = nearestHolder(table, each);

    return nearest === undefined || !shownBy(nearest, each, host);
  });

  return { mounts: sortBy(shown, [depth]) };
}

/**
 * The mounts a fence binding into an image of its own makes for a run with no claim, in mount order: the trees at
 * their own place, written and read, and each configured path's source read-only at its spelling (every source its
 * real place; a spelling through a link at that place where a bound tree carries the link); each path once, the
 * writable mount winning; a mount the nearest tree holding it shows left out; ancestors first. A mount at the
 * runtime's own /dev, /proc or /sys is the refusal, thrown. A run with a claim binds its plan's rebinds, the same
 * table judged with the claim.
 *
 * @throws {Error} a configured spelling is a link no tree the fence shows carries, or a mount would stand at the
 *   runtime's own entry
 */
export function mountTable(mounts: Omit<FenceMounts, "bundle">): PlanMount[] {
  const seen = host(undefined);
  const trees = [
    ...mounts.writable.map((path) => ownTree(path, false, seen)),
    ...mounts.readOnly.map((path) => ownTree(path, true, seen)),
  ];
  const table = standing(undefined, trees, mounts.configured, () => true, REMADE.container, seen);
  if ("refused" in table) throw new Error(table.refused);
  const atRoot = atFreshRoot(table.mounts, REMADE.container);
  if (atRoot !== undefined) throw new Error(atRoot.refused);

  return table.mounts;
}

/**
 * The entries `fence` makes fresh besides a claim's, which every path the run needs under them is bound back into:
 * what its tool remakes, and the host's temp directory where it holds a mount namespace, always under bwrap and
 * under unshare only while it shows a claim (`placed`).
 */
function freshEntries(fence: Fence, placed: boolean): string[] {
  const cover = TEMP_COVERED[fence];
  const covers = cover === "always" || (cover === "placed" && placed);

  return covers ? [...REMADE[fence], TEMP_ENTRY] : [...REMADE[fence]];
}

/**
 * The trees a run through `fence` needs where they are, written and read, the directories its launcher searches,
 * the configured paths it shows, each once, and what it makes fresh with a claim shown. A fence binding over the
 * host's tree needs its mounts, the interpreter running verbatim (read), what PATH finds, and the configured paths
 * under a fresh entry; one binding into an image of its own needs its mounts alone, which it binds itself
 * (`mountTable`), its PATH being the image's, and makes the whole root fresh. The root holds every claim and is
 * never rebound, so it is no tree here, whatever named it (a link at the top of the host, a merged `/bin`, has it
 * for its holder).
 */
export function treesFor(fence: Fence, mounts: Omit<FenceMounts, "bundle">): Trees {
  const binding: Binding = BINDINGS[fence];
  const needed = once(mounts.writable);
  const configured = onceAt(mounts.configured);
  if (binding !== "host") {
    return { needed, readOnly: once(mounts.readOnly), searched: [], configured, fresh: "root" };
  }

  return {
    needed,
    readOnly: once([...mounts.readOnly, realpathSync(process.execPath)]),
    searched: onceAt(searchedTrees()),
    configured,
    fresh: freshEntries(fence, true),
  };
}

// The run's own trees as mounts at their own paths, written then read, each once; the searched trees follow them
// in the caller, read-only, less those a claim holds or that hold it.
function ownMounts(trees: Pick<PlanInput, "needed" | "readOnly">, seen: Host): PlanMount[] {
  return [
    ...once(trees.needed.map((path) => resolve(path))).map((path) => ownTree(path, false, seen)),
    ...once(trees.readOnly.map((path) => resolve(path))).map((path) => ownTree(path, true, seen)),
  ];
}

// The refusal of a mount standing at the root of one of the entries the fence remakes, read where the mounts stand
// once the links are followed: a configured spelling there, or one whose link the host's tree carried there.
function atFreshRoot(
  mounts: readonly PlanMount[],
  roots: readonly string[],
): PlanRefusal | undefined {
  const at = mounts.map((mount) => mount.at).find((path) => roots.includes(path));

  return at === undefined ? undefined : { refused: `${at} ${AT_FRESH_ROOT}` };
}

/**
 * The mounts a run with no claim binds under `fence`, the ones under the entries it makes fresh then: the trees it
 * needs where they are, the bundle among them (with no plan the program runs from the bundle's own path), what its
 * launcher's lookup passes through, and the configured paths read-only at their spelling from their real place. A
 * run with a plan has them in its rebinds, one without binds these alone, the host's tree showing the rest. The
 * same judgment as the plan's, by the same rules.
 *
 * @throws {Error} a configured spelling under a fresh entry reaches its place through a link no tree carries, or a
 *   mount would stand at the root of a fresh entry
 */
export function remadeTable(fence: Fence, mounts: FenceMounts): PlanMount[] {
  const fresh = freshEntries(fence, false);
  const made = (path: string): boolean => fresh.some((entry) => within(entry, path));
  const seen = host(undefined);
  const trees = treesFor(fence, { ...mounts, readOnly: [...mounts.readOnly, mounts.bundle.from] });
  const own = [
    ...ownMounts(trees, seen),
    ...apartFrom(undefined, trees.searched).map((rebind) => mount(rebind, true)),
  ];
  const table = standing(undefined, own, trees.configured, made, fresh, seen);
  if ("refused" in table) throw new Error(table.refused);
  const atRoot = atFreshRoot(table.mounts, fresh);
  if (atRoot !== undefined) throw new Error(atRoot.refused);

  return table.mounts.filter((each) => made(each.at));
}

/** The directory on this host a plan shows at the claim: the tree it binds, or the lower it layers. */
export function shownTree(workspace: PlanWorkspace): string {
  return workspace.kind === "bind" ? workspace.tree : workspace.lower;
}

/** The workspace to plan: `directory` on this host, bound at the claim or layered there as `kind` says. */
export function shownAs(kind: PlanWorkspace["kind"], directory: string): PlannedWorkspace {
  return kind === "bind" ? { kind, tree: directory } : { kind, lower: directory };
}

/** A plan's workspace with its upper under `upper`, for the fence that keeps one upper per run; a bound workspace as it is. */
export function withUpper(plan: RootPlan, upper: string): RootPlan {
  if (plan.workspace.kind === "bind") return plan;

  return { ...plan, workspace: { ...plan.workspace, upper } };
}

/** Text as a one-line notice spells it: a control character (one a plan refuses in a claim, one a host path may hold) shown as its `\\u` escape. */
export function onOneLine(text: string): string {
  return text.replace(
    CONTROL_CHARACTER,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// The refusal of a claim over or under one of the run's own trees, read at the tree's spelling and at its real
// place: a tree reaching the claim's inside through a link would otherwise be dropped on its way to its real place,
// one reaching an ancestor rebound over the claim.
function overlapping(at: string, own: readonly PlanMount[]): PlanRefusal | undefined {
  for (const tree of own) {
    for (const place of uniq([tree.at, tree.from])) {
      if (within(at, place)) return { refused: `it covers ${tree.at}` };
      if (within(place, at)) return { refused: `it is inside ${tree.at}` };
    }
  }

  return undefined;
}

// Why a layered `lower` has no plan: the run writes it through no path, so a tree the run writes (the temp root,
// the cache) cannot stand at or inside it, at its spelling or at its real place; and the root as a workspace would
// hold the claim's entry, which the plan makes fresh. Nothing when neither holds.
function lowerRefusal(
  lower: string | undefined,
  entry: string,
  own: readonly PlanMount[],
): PlanRefusal | undefined {
  if (lower === undefined) return undefined;
  if (lower !== entry && within(lower, entry)) {
    return { refused: `the workspace ${lower} holds the claim's entry ${entry}` };
  }
  const written = own.find(
    (tree) => !tree.readOnly && (within(lower, tree.at) || within(lower, tree.from)),
  );

  return written === undefined
    ? undefined
    : { refused: `the workspace ${lower} holds ${written.at}, which the run writes` };
}

// The rebinds of a plan over `table`: the mounts under the entries the fence makes fresh, and a layered lower's
// read-only mount over its own path wherever the fence would otherwise show it writable. The table may have left
// the lower out as shown by a tree above it, but only a tree the fence binds shows anything: a parent outside the
// fresh entry is the host's, writable, so the lower's own bind stands unless a bound read-only tree above it shows
// its place; ancestors first.
function rebindsOf(
  table: readonly PlanMount[],
  lower: PlanMount | undefined,
  made: (at: string) => boolean,
  host: Host,
): PlanMount[] {
  const remade = table.filter((each) => made(each.at));
  if (lower === undefined || remade.some((each) => each.at === lower.at)) return remade;

  const holder = nearestHolder(remade, lower);
  if (holder !== undefined && shownBy(holder, lower, host)) return remade;

  return sortBy([...remade, lower], [depth]);
}

// The plan's workspace from the one asked for: a bound tree as given; a layered lower at the directory its
// normalized spelling reaches on this host (`real`), since the fence mounts that directory, so a lower given through
// a link is refused, bound and layered by its real place; with the run's upper under the root.
function plannedOf(
  workspace: PlannedWorkspace,
  root: string,
  real: (path: string) => string,
): Planned {
  if (workspace.kind === "bind") return { workspace, tree: workspace.tree, lower: undefined };

  const lower = real(resolve(workspace.lower));

  return {
    workspace: { kind: "overlay", lower, upper: join(root, UPPER_DIR) },
    tree: lower,
    lower,
  };
}

// The refusal of a claim's spelling before anything is read: a control character, a relative or unnormalized
// spelling, the root, or a top-level entry the host's root provides.
function claimRefusal(at: string): PlanRefusal | undefined {
  if (at.search(CONTROL_CHARACTER) !== -1) return { refused: "it holds a control character" };
  if (!isAbsolute(at)) return { refused: "it is not an absolute path" };
  if (resolve(at) !== at) return { refused: "it is not a normalized path" };
  if (at === sep) return { refused: "it is the root" };

  const name = at.split(sep)[1] ?? "";
  if (SYSTEM_ENTRIES.has(name) || LIB_ENTRY.test(name)) {
    return { refused: `its top-level entry ${sep}${name} is one the host's root provides` };
  }

  return undefined;
}

/**
 * The plan for `at`, or the refusal: a control character, a relative or unnormalized spelling (a `..` would walk
 * out of the fresh entry into the host's tree), the root, a system entry, a claim over or under a tree the run
 * needs, a layered lower holding the claim's entry or a tree the run writes (the run writes the lower through no
 * path), a mount standing at the root of an entry the fence remakes once its link is followed, or a configured
 * spelling the fence makes that reaches its place through a link no tree the fence shows carries. A searched or
 * configured path the claim holds, or that holds the claim, is left out, the workspace standing at the claim (an
 * `npm run` puts the project's own `node_modules/.bin` on PATH). A layered lower is a read-only tree at its own
 * path, bound there under the fresh entry and outside it alike, so the fence never shows it writable (a configured
 * file or a PATH entry inside it reads through that bind). Every mount's source is its real place; a spelling
 * through a link stands at that place where a bound tree carries the link; a mount the nearest tree holding it
 * shows binds nothing. Every path is read normalized, so a trailing separator hides nothing.
 */
export function planFor(input: PlanInput): RootPlan | PlanRefusal {
  const { at, root } = input;
  const refused = claimRefusal(at);
  if (refused !== undefined) return refused;

  const entry = `${sep}${at.split(sep)[1] ?? ""}`;
  // A layered lower is the directory its spelling reaches on this host, read before the claim's view exists: that
  // view shows the lower at the claim, so a lower under the claim's own path would read through it as its parent
  // (its input: a recorded cwd `/x/recorded` and a workspace `/x/recorded/clones/project`).
  const onHost = host(undefined);
  const planned = plannedOf(input.workspace, root, (path) => onHost.real(path) ?? path);
  const { tree, lower } = planned;
  const seen = host({ at, tree });
  const own = ownMounts(input, seen);
  const overlap = overlapping(at, own) ?? lowerRefusal(lower, entry, own);
  if (overlap !== undefined) return overlap;

  // A lookup reads, so a searched tree is read-only, and one a read-only configured tree shows needs no mount; the
  // layered lower is a read-only tree at its own path, so a mount inside it that it shows already binds nothing. A
  // lower the claim holds, or that holds the claim, is the workspace's own place and is bound nowhere else, so it
  // is no tree and carries no link (its input: a configured link under such a lower, outside the claim, refused as
  // under a bound tree rather than rewritten to a target the fenced harness finds missing at the link's place).
  const layered =
    lower === undefined || within(at, lower) || within(lower, at)
      ? undefined
      : ownTree(lower, true, seen);
  const searched = apartFrom(at, input.searched).map((rebind) => mount(rebind, true));
  const trees = compact([...own, layered, ...searched]);
  const { fresh } = input;
  // An image binding makes the whole root fresh and its runtime remakes the container's own entries; the roots
  // nothing may stand over, and no hop may be, are those entries, as `mountTable` has them.
  const remade = fresh === "root" ? REMADE.container : fresh;
  const roots = fresh === "root" ? [sep, ...remade] : [entry, ...remade];
  const made = (path: string): boolean => roots.some((root) => within(root, path));
  const table = standing({ at, tree }, trees, input.configured, made, roots, seen);
  if ("refused" in table) return table;
  const atRoot = atFreshRoot(table.mounts, remade);
  if (atRoot !== undefined) return atRoot;

  return {
    workspace: planned.workspace,
    entry,
    rebind: rebindsOf(table.mounts, layered, made, seen),
    scratch: join(root, STAGE_DIR),
  };
}

// A plan's mount as a placement's bind: its source and its place.
function asRebind(mount: PlanMount): Rebind {
  return { from: mount.from, at: mount.at };
}

/**
 * The filesystem a fence shows a run at `claim`, as a derive at the sandbox's placement reads it: under a fence that
 * binds over this host, the entries it makes fresh (the plan's entry when a run claimed a path, and what the fence
 * makes fresh besides it, `freshEntries`) and the binds over them (the plan's rebinds, a layered lower's read-only
 * bind over its own path among them, the bundle at its own path, and the workspace's directory at the claim, the
 * tree it binds or the lower it layers, which a derive reads where the run's writes never land; with no plan the
 * trees under the fresh entries alone, `remadeTable`, the program running from the bundle's own place); under one
 * that binds into an image, the image blank with the table it binds (the plan's rebinds, its whole table, or
 * `mountTable` with no plan), the bundle and the workspace; under `none`, nothing (a claim under it was refused,
 * and the host stands as it is).
 *
 * @throws {Error} the mount table refuses a configured spelling (`mountTable`, `remadeTable`), which the pick met first
 */
export function placementMounts(
  fence: Fence,
  claim: string,
  plan: RootPlan | undefined,
  mounts: FenceMounts,
): PlacementMounts | undefined {
  const binding = BINDINGS[fence];
  if (binding === "none") return undefined;

  const shown: Rebind[] =
    plan === undefined ? [] : [{ from: shownTree(plan.workspace), at: claim }];
  const bundle: Rebind = { from: mounts.bundle.from, at: mounts.bundle.at };
  if (binding === "image") {
    const table = plan === undefined ? mountTable(mounts) : plan.rebind;

    return { base: "image", binds: [...table.map(asRebind), bundle, ...shown] };
  }
  if (plan === undefined) {
    return {
      base: "host",
      fresh: freshEntries(fence, false),
      binds: remadeTable(fence, mounts).map(asRebind),
    };
  }

  return {
    base: "host",
    fresh: uniq([plan.entry, ...freshEntries(fence, true)]),
    binds: [...plan.rebind.map(asRebind), bundle, ...shown],
  };
}
