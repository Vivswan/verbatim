// The root plan: how a fence shows the laid tree at the path a run claims, decided once from paths alone and rendered
// by each backend in its own words. The claim's top-level entry is made fresh inside the fence, so every ancestor of
// the claim is new and no mount point is ever made on this host; what the run needs under that entry is bound back
// at its own path; the tree is bound at the claim. The bundle, the package root verbatim runs from, is no needed
// tree: a backend binds it from the mounts at a path of its own under the temp root. A claim the plan cannot hold
// is refused with the reason.

import { realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { maxBy, memoize, partition, sortBy, uniq, uniqBy } from "es-toolkit";
import which from "which";
import type { Fence } from "../../../profile/store/records.ts";
import { linkHolders, rebased, walkedPath, within } from "../../../shared/fs.ts";
import {
  BINDINGS,
  type Binding,
  type FenceMounts,
  type PlanMount,
  type Rebind,
  type RootPlan,
} from "./records.ts";

// What a harness launcher finds its interpreter by: `env node` through PATH, as an npm shim does.
const LAUNCHER_INTERPRETER = "node";

const STAGE_DIR = "stage";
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
/** Why no plan holds a mount at the root of an entry the fence remakes, a configured or searched path spelled or carried there: a bind there would stand over the fresh entry whole, the host's view in place of the fence's. */
export const AT_FRESH_ROOT = "is the root of an entry the fence makes fresh";
/** The control characters, C0 and C1, and the line separators: a NUL cannot reach a spawn, and no cwd a harness prints on one line holds the rest. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what is refused
export const CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

/** What a fence makes fresh, where every path the run needs is bound back: the whole root of an image of its own, or, over the host's tree, the claim's top-level entry and the host entries the backend remakes, listed. */
export type Fresh = "root" | readonly string[];

// The host entries a fence over the host's tree remakes besides the claim's: bwrap mounts a new /dev (`--dev`),
// so nothing of the host's stands under it inside (its `--proc` binds the host's procfs through, the pid namespace
// being the host's); unshare's prelude leaves the host's root as it is. An image's fence has the whole root fresh.
const REMADE: Readonly<Record<Fence, readonly string[]>> = {
  bwrap: ["/dev"],
  unshare: [],
  container: [],
  none: [],
};

/**
 * What a plan is made from: the claim, the laid tree, the temp root it sits under, the trees the run needs where
 * they are, written (`needed`) and read (`readOnly`), a claim over or under one refused, what a launcher's lookup
 * passes through, each bound read-only from its real place at the path the lookup names, the paths the launch's
 * configuration names, each from its real place at its spelling, read-only, and what the fence makes fresh; a
 * searched or configured path is kept unless the claim holds it or it holds the claim, where the laid tree stands
 * in its place.
 */
export interface PlanInput {
  readonly at: string;
  readonly tree: string;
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

// The real place a host path reaches, through the shared walk, or nothing where it reaches no directory or file.
function realAt(path: string): string | undefined {
  const placed = walkedPath(path, () => false);

  return placed !== undefined && (placed.kind === "directory" || placed.kind === "file")
    ? placed.real
    : undefined;
}

// The real places one plan reads, each path walked once: a tree's source, a configured spelling's place, a shown
// path's. `planFor` and `mountTable` each make one over `realAt` and pass it down.
type RealAt = (path: string) => string | undefined;

// A tree at its own path as a mount. Its source is the real place the path reaches on this host, read through the
// plan's one reader. A tree spelled through a link (an npm launcher's optional package at the link pnpm lays) is
// then a mount like a configured spelling. A path nothing stands at keeps its spelling as its source.
function ownTree(path: string, readOnly: boolean, real: RealAt): PlanMount {
  return { from: real(path) ?? path, at: path, readOnly };
}

// Whether a spelling reaches its place through a link on its path on this host: the real place it reaches differs
// from it. A spelling nothing stands at on this host reaches nothing through a link.
function throughLink(mount: PlanMount, real: RealAt): boolean {
  const place = real(mount.at);

  return place !== undefined && place !== mount.at;
}

// Whether `other` stands above `mount`'s path.
function holds(other: PlanMount, mount: PlanMount): boolean {
  return other.at !== mount.at && within(other.at, mount.at);
}

// The nearest mount above `mount`'s path, the deepest of those holding it; the one whose tree the kernel inside
// the fence reaches the path through.
function nearestHolder(mounts: readonly PlanMount[], mount: PlanMount): PlanMount | undefined {
  return maxBy(
    mounts.filter((other) => holds(other, mount)),
    (other) => other.at.length,
  );
}

// Whether the nearest tree holding `mount` shows its source at its path already: the tree's own source reaching the
// same real place at that relative path, in the same mode, so a bind of its own would be made inside that tree for
// nothing. A tree of the other mode shows a different view, and the mount stays (a writable cache under a read-only
// home, a read-only path under the writable cache); a tree further up never decides, the nearest one standing
// between.
function shownBy(cover: PlanMount, mount: PlanMount, real: RealAt): boolean {
  if (cover.readOnly !== mount.readOnly) return false;

  return real(rebased(mount.at, cover.at, cover.from)) === mount.from;
}

// Each path once, the writable mount winning where two name one path, since the run writes through it (picked off
// a writable-first copy, the given order kept otherwise), none at the root.
function eachPathOnce(mounts: readonly PlanMount[]): PlanMount[] {
  const winners = new Set(onceAt(partition(mounts, (mount) => !mount.readOnly).flat()));

  return mounts.filter((mount) => winners.has(mount));
}

// Rebinds at their normalized path, less those the claim holds or that hold the claim: the laid tree stands in
// their place.
function apartFrom<T extends Rebind>(claim: string | undefined, rebinds: readonly T[]): T[] {
  const normalized = rebinds.map((rebind) => ({ ...rebind, at: resolve(rebind.at) }));
  if (claim === undefined) return normalized;

  return normalized.filter((rebind) => !within(claim, rebind.at) && !within(rebind.at, claim));
}

function depth(mount: PlanMount): number {
  return mount.at.split(sep).length;
}

// A spelling that reaches its place through a link is bound at that place, its source, where a carrier holds the
// spelling. The carrier shows the link as this host has it, so the spelling is no mount destination: bwrap refuses
// a link, mkdir trips on a dangling one. A tree bound at the spelling would resolve the `..` links inside it
// against the spelling. So the mount stands at its real place, which the spelling reaches through the carrier's
// link; the prelude makes the directories to it. A carrier is a mount standing at its real place, where the kernel
// inside the fence meets this host's links. A mount kept at a spelling through a link (a PATH link under no bound
// tree) is a directory inside and carries nothing. A spelling the fence does not make is carried by the host's own
// tree, bound through, so it moves too; its real place under the fresh entry is then bound, where the tmpfs would
// hide it. A moved mount may come to carry another spelling, so the moves
// repeat until none is left; the count of mounts bounds the passes. One moved to the root, or into the claim's way,
// stands nowhere and carries nothing.
function offLinks(
  mounts: readonly PlanMount[],
  claim: string | undefined,
  real: RealAt,
  made: (at: string) => boolean,
): readonly PlanMount[] {
  let current = mounts;
  for (let pass = 0; pass <= mounts.length; pass += 1) {
    const carriers = current.filter((mount) => !throughLink(mount, real));
    const carried = (mount: PlanMount): boolean =>
      !made(mount.at) || carriers.some((other) => holds(other, mount));
    const moved = current.map((mount) =>
      throughLink(mount, real) && carried(mount) ? { ...mount, at: mount.from } : mount,
    );
    const next = apartFrom(claim, moved).filter((mount) => mount.at !== sep);
    if (isDeepStrictEqual(next, current)) return next;

    current = next;
  }

  return current;
}

// The mounts as they will stand, in mount order: the trees given and each configured path's source at its
// spelling, less those the claim holds or that hold the claim; each path once, the writable mount winning; a
// spelling through a link moved to its real place where a bound tree carries the link; a configured spelling the
// fence makes that reaches its place through a link no tree carries is the refusal, by its path whatever list
// named it, since nothing inside would reach it and a tree bound there would misroute its own links; a mount the
// nearest tree holding it shows left out; ancestors first, since a mount made over a path covers every earlier
// mount under it. Links inside a bound tree are shown as this host has them, never followed.
function standing(
  claim: string | undefined,
  trees: readonly PlanMount[],
  configured: readonly Rebind[],
  made: (at: string) => boolean,
  real: RealAt,
): Standing {
  const binds = apartFrom(claim, configured).map((rebind) => mount(rebind, true));
  const spelled = new Set(binds.map((bind) => bind.at));
  const moved = offLinks(eachPathOnce([...trees, ...binds]), claim, real, made);
  const unreachable = moved.find(
    (each) => spelled.has(each.at) && made(each.at) && throughLink(each, real),
  );
  if (unreachable !== undefined) return { refused: `${unreachable.at} ${LINK_OUTSIDE}` };

  const table = eachPathOnce(moved);
  const shown = table.filter((each) => {
    const nearest = nearestHolder(table, each);

    return nearest === undefined || !shownBy(nearest, each, real);
  });

  return { mounts: sortBy(shown, [depth]) };
}

/**
 * The mounts a fence binding into an image of its own makes, in mount order: the trees at their own place,
 * written and read, and each configured path's source read-only at its spelling (every source its real place; a
 * spelling through a link at that place where a bound tree carries the link), less a path the claim holds or that
 * holds the claim; each path once, the writable mount winning at one path; a mount the nearest tree holding it
 * shows left out; ancestors first.
 *
 * @throws {Error} a configured spelling is a link no tree the fence shows carries; a run with a claim met the
 *   plan's refusal first, so this is a run without one
 */
export function mountTable(
  mounts: Omit<FenceMounts, "bundle">,
  claim: string | undefined,
): PlanMount[] {
  const real: RealAt = memoize(realAt);
  const trees = [
    ...mounts.writable.map((path) => ownTree(path, false, real)),
    ...mounts.readOnly.map((path) => ownTree(path, true, real)),
  ];
  const table = standing(claim, trees, mounts.configured, () => true, real);
  if ("refused" in table) throw new Error(table.refused);

  return table.mounts;
}

/**
 * The trees a run through `fence` needs where they are, written and read, the directories its launcher searches,
 * the configured paths it shows, each once, and what it makes fresh. A fence binding over the host's tree needs
 * its mounts, the interpreter running verbatim (written, as the needed trees are bound), what PATH finds, and the
 * configured paths under a fresh entry; one binding into an image of its own needs its mounts alone, which it
 * binds itself (`mountTable`), its PATH being the image's, and makes the whole root fresh. The root holds every
 * claim and is never rebound, so it is no tree here, whatever named it (a link at the top of the host, a merged
 * `/bin`, has it for its holder).
 */
export function treesFor(fence: Fence, mounts: Omit<FenceMounts, "bundle">): Trees {
  const binding: Binding = BINDINGS[fence];
  const readOnly = once(mounts.readOnly);
  const configured = onceAt(mounts.configured);
  if (binding !== "host") {
    return { needed: once(mounts.writable), readOnly, searched: [], configured, fresh: "root" };
  }

  return {
    needed: once([...mounts.writable, realpathSync(process.execPath)]),
    readOnly,
    searched: onceAt(searchedTrees()),
    configured,
    fresh: REMADE[fence],
  };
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
 * The configured paths a run with no claim binds under `fence`, the ones under the entries it remakes, read-only at
 * their spelling from their real place: a run with a plan has them in its rebinds, one without binds these alone,
 * the host's tree showing the rest. The same judgment as the plan's, by the same rules.
 *
 * @throws {Error} a configured spelling under a remade entry reaches its place through a link no tree carries, or a
 *   mount would stand at the root of a remade entry
 */
export function remadeTable(fence: Fence, configured: readonly Rebind[]): PlanMount[] {
  const made = (path: string): boolean => REMADE[fence].some((remade) => within(remade, path));
  const table = standing(undefined, [], configured, made, memoize(realAt));
  if ("refused" in table) throw new Error(table.refused);
  const atRoot = atFreshRoot(table.mounts, REMADE[fence]);
  if (atRoot !== undefined) throw new Error(atRoot.refused);

  return table.mounts.filter((mount) => made(mount.at));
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

/**
 * The plan for `at`, or the refusal: a control character, a relative or unnormalized spelling (a `..` would walk
 * out of the fresh entry into the host's tree), the root, a system entry, a claim over or under a tree the run
 * needs, written or read, a mount standing at the root of an entry the fence remakes once its link is followed, or a
 * configured spelling
 * the fence makes that reaches its place through a link no tree the fence shows carries. A searched or configured path the claim holds, or that holds the claim, is left out:
 * the laid tree stands at the claim (an `npm run` puts the project's own `node_modules/.bin` on PATH; a configured
 * directory under the workspace is the tree's). Every mount's source is its real place; a spelling through a link
 * stands at that place where a bound tree carries the link; a mount the nearest tree holding it shows binds
 * nothing. Every path is read normalized, so a trailing separator hides nothing.
 */
export function planFor(input: PlanInput): RootPlan | PlanRefusal {
  const { at, tree, root } = input;
  if (at.search(CONTROL_CHARACTER) !== -1) return { refused: "it holds a control character" };
  if (!isAbsolute(at)) return { refused: "it is not an absolute path" };
  if (resolve(at) !== at) return { refused: "it is not a normalized path" };
  if (at === sep) return { refused: "it is the root" };

  const name = at.split(sep)[1] ?? "";
  const entry = `${sep}${name}`;
  if (SYSTEM_ENTRIES.has(name) || LIB_ENTRY.test(name)) {
    return { refused: `its top-level entry ${entry} is one the host's root provides` };
  }

  const real: RealAt = memoize(realAt);
  const own = [
    ...once(input.needed.map((path) => resolve(path))).map((path) => ownTree(path, false, real)),
    ...once(input.readOnly.map((path) => resolve(path))).map((path) => ownTree(path, true, real)),
  ];
  const overlap = overlapping(at, own);
  if (overlap !== undefined) return overlap;

  // A lookup reads, so a searched tree is read-only, and one a read-only configured tree shows needs no mount.
  const trees = [...own, ...apartFrom(at, input.searched).map((rebind) => mount(rebind, true))];
  const { fresh } = input;
  const made = (path: string): boolean =>
    fresh === "root" || [entry, ...fresh].some((remade) => within(remade, path));
  const table = standing(at, trees, input.configured, made, real);
  if ("refused" in table) return table;
  const atRoot = fresh === "root" ? undefined : atFreshRoot(table.mounts, fresh);
  if (atRoot !== undefined) return atRoot;

  return {
    tree,
    entry,
    rebind: table.mounts.filter((each) => made(each.at)),
    scratch: join(root, STAGE_DIR),
  };
}
