// The tree a harness sees over a placement, read as the kernel reads it. The view is one mount table over a base,
// read through the kernel's own walk (./walk.ts). A sandbox's placement carries the table the fence applied
// (the plan's blanked entry and its binds, or an image's blank root and its mounts, with the tree at the claim), so
// a derive there reads what the fenced harness reads by construction. This host's own placement has the degenerate
// table: the host as it is, with the tree bound at the claim's own name under where the kernel puts its parent, or
// no bind at all where the tree already stands there. Every name is looked up inside its directory as the kernel
// looks it up, a bind's own place answering before any link there is read and a name above a bind standing as a
// directory; a host path is spelled to the kernel through a short anchor, so what the harness reaches through a
// short spelling is never lost to the length of its real one, and a name is carried byte for byte between the
// kernel's answers (a link's target, a directory's entry). What a read reaches on this host outside the tree and
// every bind is kept on the view, so a launch can declare it for the fence to show where it stands.

import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  type Stats,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, resolve, sep } from "node:path";
import { errorCode, rebased, within } from "../../../shared/paths.ts";
import type { Placement, PlacementMounts, Rebind } from "../records/records.ts";
import {
  errnoError,
  hostStep,
  joinName,
  lastName,
  parentOf,
  pastNameLimit,
  pathBytes,
  pathText,
  type StepEntry,
  type StepLookup,
  type WalkKind,
  type WalkOutcome,
  walkPath,
  withHostAnchor,
} from "./walk.ts";

// The codes a place of the view cannot be settled under: a missing name, a denied one, a loop, a name too long.
const UNRESOLVED = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);
const CHUNK = 64 * 1024;
// A directory the fence makes fresh: a name above a bind where the base shows nothing, or something else.
export const FRESH = Symbol("a directory the fence makes fresh");
/** The tree the harness sees over a placement: the claim, the project root the harness's resolve gives it over this tree, the user home its global paths hang from, and the mounts (the binds canonical on their host side, the longest spelling first). */
export interface View {
  readonly claim: string;
  readonly project: string;
  readonly userHome: string;
  readonly mounts: PlacementMounts;
}

/** Where a path of the view stands: a host path to read; a directory above a bind, backed by the host's directory there, or fresh where the host has none; or nothing, under the blanked base. */
type Place =
  | { readonly kind: "host"; readonly host: string }
  | { readonly kind: "overlay"; readonly hostDir: string }
  | { readonly kind: "fresh" }
  | { readonly kind: "missing" };

/** What stands at a path of the view: the host's entry and where it was read, or a fresh directory. */
export type Entry = { readonly stats: Stats; readonly host: string } | typeof FRESH;

/** One entry of a directory of the view: its name as the walk carries it (`pathText`) and what stands there, a link not followed. */
export interface Listed {
  readonly name: string;
  readonly entry: Stats | typeof FRESH;
}

/** The roots a view is read at: the claimed workspace, the tree holding its files, the user home, and a sandbox placement's mounts. */
export type ViewRoots = Pick<Placement, "workspace" | "tree" | "userHome" | "mounts">;

// A path of the view resolved: its real path and what stands there.
export interface Resolved {
  readonly real: string;
  readonly kind: WalkKind;
}

// The claim as the harness spells its working directory: absolute and normalized, as the fence's plan requires it
// (a `..`, a repeated separator or a trailing one would make the tree's files stand at another spelling).
function normalizedClaim(workspace: string): string {
  if (!isAbsolute(workspace) || resolve(workspace) !== workspace) {
    throw new Error(
      `the workspace ${workspace} is not a normalized absolute path, which the fence refuses too: name the workspace as the harness spells its working directory`,
    );
  }

  return workspace;
}

export function isMissingCode(cause: unknown): boolean {
  const code = errorCode(cause);

  return code === "ENOENT" || code === "ENOTDIR";
}

export function isUnresolved(cause: unknown): boolean {
  const code = errorCode(cause);

  return code !== undefined && UNRESOLVED.has(code);
}

// The host's own lookups of a path's last name, spelled through a short anchor of its directory, each name handed
// to the kernel byte for byte.
function hostLstat(host: string): Stats {
  if (host === sep) return lstatSync(sep);

  return withHostAnchor(parentOf(host), (anchor) =>
    lstatSync(pathBytes(joinName(anchor, lastName(host)))),
  );
}

// The entries of the host directory `host`, each name byte for byte with what stands there (a link not followed),
// looked up under one anchor; one gone between the listing and its lookup is none.
function hostEntries(host: string): Listed[] {
  return withHostAnchor(host, (anchor) =>
    readdirSync(pathBytes(anchor), { encoding: "buffer" }).flatMap((name) => {
      const entry = lstatSync(pathBytes(joinName(anchor, pathText(name))), {
        throwIfNoEntry: false,
      });

      return entry === undefined ? [] : [{ name: pathText(name), entry }];
    }),
  );
}

function hostOpen(host: string): number {
  return withHostAnchor(parentOf(host), (anchor) =>
    openSync(pathBytes(joinName(anchor, lastName(host))), "r"),
  );
}

export function hostBytes(host: string): Uint8Array {
  return withHostAnchor(parentOf(host), (anchor) =>
    readFileSync(pathBytes(joinName(anchor, lastName(host)))),
  );
}

// Where the kernel puts the host `path`, every link followed: its real path, else nothing where the walk ends
// short (a missing name, a dangling link, a loop, a name too long) or the kernel refuses it (`isUnresolved`).
export function hostRealOf(path: string): Extract<WalkOutcome, { ok: true }> | undefined {
  try {
    const outcome = walkPath(path);

    return outcome.ok &&
      outcome.completed &&
      outcome.kind !== "missing" &&
      outcome.kind !== "dangling"
      ? outcome
      : undefined;
  } catch (cause) {
    if (isUnresolved(cause)) return undefined;

    throw cause;
  }
}

// The binds, one per spelling, the later one standing where two name one (as the fence mounts the later over the
// earlier), the longest spelling first so a path finds the nearest; each host side canonical through the kernel, a
// host the kernel cannot settle (a launch's view of a claim that stands nowhere here) its own spelling.
function bindsOf(binds: readonly Rebind[]): Rebind[] {
  const byAt = new Map<string, Rebind>();
  for (const { at, from } of binds) byAt.set(at, { at, from: canonicalOf(from) });

  return [...byAt.values()].sort((a, b) => b.at.length - a.at.length);
}

function canonicalOf(path: string): string {
  return hostRealOf(path)?.real ?? resolve(path);
}

// Where the kernel puts the directory `dir` on this host: its names walked as far as they lead to directories, each
// link on the way followed, and the rest kept as spelled from where the walk stopped (a missing name, a file, a
// loop, a denied directory), as a fence makes that rest fresh.
function hostParentAt(dir: string): string {
  const names = dir.split(sep).filter((name) => name !== "");
  let real: string = sep;
  for (const [index, name] of names.entries()) {
    let outcome: ReturnType<typeof walkPath>;
    try {
      outcome = walkPath(joinName(real, name));
    } catch (cause) {
      if (isUnresolved(cause)) return [real, ...names.slice(index)].join(sep).replace(/^\/\//, sep);

      throw cause;
    }
    if (!outcome.ok || !outcome.completed || outcome.kind !== "directory") {
      return [real, ...names.slice(index)].join(sep).replace(/^\/\//, sep);
    }
    real = outcome.real;
  }

  return real;
}

// A name above a bind, where the base's directory stands behind it when the base has one there (a link to one
// included), else fresh: the fence makes the way down to a mount, and a missing name, a file, a loop or a denied
// directory on it on this host does not stand in the way.
function overlayOrFresh(host: string): Place {
  const real = hostRealOf(host);

  return real?.kind === "directory" ? { kind: "overlay", hostDir: real.real } : { kind: "fresh" };
}

function bindAt(view: View, path: string): Rebind | undefined {
  return view.mounts.binds.find((bind) => bind.at === path);
}

// Where the real `path` of the view stands: a bind answers for its own place and everything under it; above a bind
// the name is a directory; under the blanked base nothing else stands; the rest is this host.
function placeOf(view: View, path: string): Place {
  const { binds } = view.mounts;
  const above = binds.some((bind) => bind.at !== path && within(path, bind.at));
  const bind = binds.find((bind) => within(bind.at, path));
  if (bind !== undefined) {
    const host = rebased(path, bind.at, bind.from);

    return path === bind.at || !above ? { kind: "host", host } : overlayOrFresh(host);
  }

  const blanked =
    view.mounts.base === "image" || view.mounts.fresh.some((entry) => within(entry, path));
  if (above) return blanked ? { kind: "fresh" } : overlayOrFresh(path);

  return blanked ? { kind: "missing" } : { kind: "host", host: path };
}

// What the host holds at a bind's host side, as the fence mounts it: the entry its spelling leads to, every link
// followed, or nothing where this host has none (a launch's view of a claim that stands nowhere here).
function hostMounted(from: string): Stats | undefined {
  try {
    return withHostAnchor(parentOf(from), (anchor) =>
      statSync(pathBytes(joinName(anchor, lastName(from))), { throwIfNoEntry: false }),
    );
  } catch (cause) {
    if (isMissingCode(cause)) return undefined;

    throw cause;
  }
}

// What stands at a bind's own place: what the host holds at its host side, or a fresh directory where it has none.
function bindEntry(bind: Rebind): StepEntry {
  if (bind.from === sep) return "directory";

  const mounted = hostMounted(bind.from);

  return mounted === undefined || mounted.isDirectory() ? "directory" : "file";
}

// A `.` or `..` looked up inside the directory `dir` of the view where it stands: on the host where this host
// holds the directory (a bind's host side, or the host's directory behind a name above a bind, so a `..` out of a
// mount or through an overlaid directory checks that directory's own search bit), a fresh directory answering as one.
function dotStep(view: View, dir: string, name: string): StepEntry {
  const parent = placeOf(view, dir);
  if (parent.kind === "missing") return "missing";
  const parentHost = hostDirectoryOf(parent);

  return parentHost === undefined ? "directory" : hostStep(parentHost, name);
}

// A plain `name` looked up inside the directory `dir` of the view. Under a directory this host holds (a host
// directory, or the host's directory behind a name above a bind) that the table answers for (a bind's place, a
// fresh name, a blanked one) the host directory is looked up first, so one the process may not search refuses the
// name as the kernel would; under a directory the fence makes fresh a name past the component limit is one its
// tmpfs can never open; then the name's place answers: a bind's own entry at its place, the host's lookup inside
// the host directory elsewhere, which checks the search bit before the length itself.
function nameStep(view: View, dir: string, name: string): StepEntry {
  const parent = placeOf(view, dir);
  const candidate = joinName(dir, name);
  const bind = bindAt(view, candidate);
  const place = placeOf(view, candidate);
  const parentHost = hostDirectoryOf(parent);
  if (parentHost !== undefined && (bind !== undefined || place.kind !== "host")) {
    hostStep(parentHost, ".");
  }
  if (parentHost === undefined && pastNameLimit(name)) return "unopenable";
  if (place.kind === "missing") return "missing";
  if (place.kind !== "host") return "directory";
  if (bind !== undefined) return bindEntry(bind);
  if (parent.kind === "host") return hostStep(parent.host, name);
  if (parent.kind === "overlay") return hostStep(parent.hostDir, name);

  return hostStep(parentOf(place.host), lastName(place.host));
}

// The directory this host holds at a place of the view: a host directory, or the one behind a name above a bind;
// none where the fence makes the directory fresh or nothing stands.
function hostDirectoryOf(place: Place): string | undefined {
  if (place.kind === "host") return place.host;

  return place.kind === "overlay" ? place.hostDir : undefined;
}

// The view as the kernel walk reads it, one name inside one directory at a time.
function stepOf(view: View): StepLookup {
  return (dir: string, name: string): StepEntry =>
    name === "." || name === ".." ? dotStep(view, dir, name) : nameStep(view, dir, name);
}

/** Where a path of the view resolves: the real path reached and what stands there. */
// The `path` of the view as the kernel resolves it there, every link followed name by name, a link at the last
// name followed or, with `followFinal` false, standing as itself; a name left under a file is the kernel's ENOTDIR,
// which the harness's utilities fail on, a missing name its ENOENT, which they fall back on.
export function resolveIn(view: View, path: string, followFinal = true): Resolved {
  const outcome = walkPath(path, stepOf(view), followFinal);
  if (!outcome.ok) {
    throw errnoError(outcome.reason === "loop" ? "ELOOP" : "ENAMETOOLONG", "realpath", path);
  }
  if (outcome.kind === "notdir") throw errnoError("ENOTDIR", "realpath", path);
  if (!outcome.completed || outcome.kind === "missing" || outcome.kind === "dangling") {
    throw errnoError("ENOENT", "realpath", path);
  }

  return { real: outcome.real, kind: outcome.kind };
}

// The `path` of the view resolved, else as spelled where the kernel cannot settle it.
export function resolvedOf(view: View, path: string): string {
  try {
    return resolveIn(view, path).real;
  } catch (cause) {
    if (isUnresolved(cause)) return resolve(path);

    throw cause;
  }
}

// What stands at the real `path` of the view, a link there not followed.
export function entryAt(view: View, path: string): Entry {
  const place = placeOf(view, path);
  if (place.kind === "fresh") return FRESH;
  if (place.kind === "missing") throw errnoError("ENOENT", "lstat", path);

  const host = place.kind === "overlay" ? place.hostDir : place.host;
  try {
    return { stats: hostLstat(host), host };
  } catch (cause) {
    if (isMissingCode(cause) && place.kind === "overlay") return FRESH;

    throw cause;
  }
}

// What stands at the `path` of the view, links followed.
export function statOf(view: View, path: string): Entry {
  return entryAt(view, resolveIn(view, path).real);
}

// What stands at a bind's own place for a listing: what the host holds at its host side, or fresh where it has none.
function bindListed(bind: Rebind): Stats | typeof FRESH {
  return hostMounted(bind.from) ?? FRESH;
}

// The host's entries where the view shows a directory at `place`: a host directory's own, a directory above a
// bind the host's where it has one, else none.
function baseEntriesOf(place: Place): Listed[] {
  if (place.kind === "host") return hostEntries(place.host);
  if (place.kind !== "overlay") return [];

  try {
    return hostEntries(place.hostDir);
  } catch (cause) {
    if (isMissingCode(cause)) return [];

    throw cause;
  }
}

// The way down from `real` to each bind under it, over the host's entries: a bind's own entry stands for its name,
// and a fresh directory for a name on the way where the host has no directory, as the fence mounts them.
function withBindsUnder(view: View, real: string, byName: Map<string, Listed>): void {
  for (const bind of view.mounts.binds) {
    if (bind.at === real || !within(real, bind.at)) continue;

    const rest = real === sep ? bind.at.slice(1) : bind.at.slice(real.length + 1);
    const name = rest.split(sep)[0] ?? "";
    if (rest === name) {
      byName.set(name, { name, entry: bindListed(bind) });
      continue;
    }

    const current = byName.get(name)?.entry;
    if (current === undefined || current === FRESH || !current.isDirectory()) {
      byName.set(name, { name, entry: FRESH });
    }
  }
}

// The entries of the real directory `real` of the view: the host's where the view shows them, and under it the way
// down to each bind.
export function listedAt(view: View, real: string): Listed[] {
  const place = placeOf(view, real);
  if (place.kind === "missing") throw errnoError("ENOENT", "scandir", real);

  const byName = new Map<string, Listed>(baseEntriesOf(place).map((item) => [item.name, item]));
  withBindsUnder(view, real, byName);

  return [...byName.values()];
}

export function entriesOf(view: View, path: string): Listed[] {
  return listedAt(view, resolveIn(view, path).real);
}

// The host side of the file at `path` of the view, its links followed; a directory is refused as the kernel refuses
// reading one.
export function hostFileOf(view: View, path: string): string {
  const found = entryAt(view, resolveIn(view, path).real);
  if (found === FRESH || found.stats.isDirectory()) throw errnoError("EISDIR", "read", path);

  return found.host;
}

// The bytes of the file at `host` from `offset`, read until the end or `limit` bytes, whatever its size says (a
// file the kernel sizes at zero may still give bytes, which the harness's driver reads the same way).
export function bytesOf(host: string, offset: number, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const fd = hostOpen(host);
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

// Whether this host holds the directory `from` at `at` itself, not through a link there.
function holdsDirectly(at: string, from: string): boolean {
  try {
    return hostLstat(at).isDirectory() && hostRealOf(at)?.real === from;
  } catch (cause) {
    if (isUnresolved(cause)) return false;

    throw cause;
  }
}

// The mounts of a placement on this host: the host as it is, with the tree bound at the claim's own name under
// where the kernel puts its parent (a link at the claim's name covered by the bind, never followed onto its
// target), and no bind at all where the tree is the claim as it stands or the host holds it there itself.
function callerMounts(claim: string, tree: string): PlacementMounts {
  if (resolve(tree) === claim) return { base: "host", fresh: [], binds: [] };

  const at = joinName(hostParentAt(dirname(claim)), basename(claim));
  const from = canonicalOf(tree);

  return {
    base: "host",
    fresh: [],
    binds: at === from || holdsDirectly(at, from) ? [] : [{ at, from }],
  };
}

/** The roots a view is made of: the claimed workspace, the tree behind it, the user home, and a sandbox's mounts. */
// The view of a placement before the project root is known (the claim stands for it): a sandbox's placement
// carries the fence's own table, its bind at the claim read from the placement's tree, which a check hands over as
// the turn's own snapshot of the laid tree (a tree that is the claim's own directory stands there too, against the
// fresh entry above it); this host's placement has the host as it is with the tree at the claim.
export function viewOf(placement: ViewRoots): View {
  const claim = normalizedClaim(placement.workspace);
  const userHome = resolve(placement.userHome);
  const mounts = placement.mounts ?? callerMounts(claim, placement.tree);
  const binds =
    placement.mounts === undefined
      ? mounts.binds
      : [...mounts.binds.filter((bind) => bind.at !== claim), { at: claim, from: placement.tree }];

  return { claim, project: claim, userHome, mounts: { ...mounts, binds: bindsOf(binds) } };
}
