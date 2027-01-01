// Where the kernel would place a path in a view, path_resolution(7) over a mount table: @zenfs/core's resolver walks
// the names, one lookup at a time, over backends this module mounts for the view (this host read through lstat; the
// laid tree at the claim, as the placement lays it; an in-memory directory at each claim ancestor the fence makes
// fresh). The backends answer zenfs and record every lookup and link text; what zenfs's walk cannot say by itself
// (the frames of open links, the directories entered and left, the halt, the layer and host path behind a name, a
// trailing separator or `.` over a file, the search permission a dot name needs) is read back from that record,
// never from a second walk of the file system. Each rule added over zenfs names its input beside it. zenfs's two
// walk settings are set once, and zenfs is imported by its modules' own paths, never its entry, which hangs a
// global on `globalThis`; its polyfills module, which those modules import, fills in the standard built-ins it
// finds missing (`??=`) and touches no present one.
import * as nodeFs from "node:fs";
import {
  accessSync,
  constants,
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { PassthroughFS } from "@zenfs/core/backends/passthrough.js";
import { bindContext, boundContexts } from "@zenfs/core/context.js";
import type { BoundContext } from "@zenfs/core/internal/contexts.js";
import { FileSystem } from "@zenfs/core/internal/filesystem.js";
import type { InodeLike } from "@zenfs/core/internal/inode.js";
import { _setVFSConfig } from "@zenfs/core/vfs/config.js";
import { caches } from "@zenfs/core/vfs/vcache.js";
import { up } from "empathic/walk";
import { uniq } from "es-toolkit";
import { directoryStandsAt, rebased, within } from "../../../shared/fs.ts";

/** The kernel's limit on symlink hops in one path resolution, 40 on Linux, where the record's reading ends. */
const MAX_LINK_HOPS = 40;
// A walk nobody halts, the default for the walks that place a path.
const NEVER_HALTED = (): boolean => false;
// The codes zenfs's walk ends with that the record answers for; any other (EACCES, EIO) is this host's refusal, thrown.
const RECORDED_ENDS: ReadonlySet<string> = new Set([
  "EHALT",
  "ELOOP",
  "ENOENT",
  "ENOTDIR",
  "EUNREAD",
]);
// zenfs's mode bits for the synthetic directories of the fresh region and the laid root: a directory searched by all.
const DIRECTORY_MODE = constants.S_IFDIR | 0o755;

// zenfs's walk settings for this module, set once: every name looked up on its way (no first try of the whole
// path, which would hand a spelling with links inside to the kernel whole), and no access check of zenfs's own
// (this host's lstat refuses with the kernel's EACCES; zenfs's would refuse by mode bits where the kernel lets a
// capable user through).
_setVFSConfig({ checkAccess: false, resolveFullWalk: true });

/**
 * A place in a view: its path as the view spells it, the layer holding it (this host's, a directory the fence makes
 * fresh, or the laid tree the fence shows at the workspace), and the host path backing it (the path itself on the
 * host, its place under the laid tree); a directory the fence makes fresh has no host path, nothing on this host
 * standing for it.
 */
type Place = {
  readonly path: string;
} & (
  | { readonly layer: "host" | "laid"; readonly hostPath: string }
  | { readonly layer: "fresh"; readonly hostPath?: undefined }
);

/** A link a walk read: its place, and the text the walk followed (as written on this host; as the placement lays a link in the tree). */
type Link = Place & { readonly target: string };

/** What no walk opens: a loop of links, an empty path, a NUL byte. */
type UnopenableCode = "ELOOP" | "ENOENT" | "EINVAL";

// What one name holds in a view, as a backend answered zenfs and recorded it: a directory, a file, a link, nothing,
// or a halt met inside the laid tree's own host walk of a link (its input: a link in the tree whose text leads under
// the refused path).
type Entry =
  | (Place & { readonly kind: "directory" | "file" | "missing" })
  | (Link & { readonly kind: "symlink" })
  | (Place & { readonly kind: "halted"; readonly at: string; readonly after: readonly string[] });

/** Whether a walk stops before reading the name at this view path, so a tree the caller refuses is never looked up. */
export type Halt = (path: string) => boolean;

/** The kernel's code for a walk that stopped short: nothing at a name, a name under a file, a trailing separator over one. */
type StopCode = "ENOENT" | "ENOTDIR";

interface Walked {
  /** The links the walk read on its way, in order. */
  readonly links: readonly Link[];
  /** The directories the walk entered on its way, in order, one a `..` left included; not the root, nor the directory a relative walk starts in. */
  readonly passed: readonly Place[];
  /** The links a `..` took the walk out of, in order: each had landed the walk in the directory the `..` left. */
  readonly departed: readonly Link[];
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

/**
 * A mount namespace as a walk reads it: this host's (`HOST_VIEW`), or a fenced run's (`fencedView`), each a table
 * of backends zenfs's resolver walks over, at the view paths they stand at.
 */
export interface View {
  /** The backends by mount point, the root's first. */
  readonly mounts: Readonly<Record<string, FileSystem>>;
}

// One resolution in progress, which the backends record into: the caller's halt, what each looked-up view path
// held (the latest answer), the directories whose lookup stood (the parents a lookup may have), and what the laid
// tree's own host walk of a link found when it was halted.
interface Resolution {
  readonly halt: Halt;
  readonly entries: Map<string, Entry>;
  readonly confirmed: Set<string>;
  readonly laidLinks: Map<string, [Entry, Stats | undefined]>;
  /** This host's own refusal of a lookup (EACCES, EIO), kept as the file system threw it, where zenfs rethrows by code alone. */
  refused?: Error;
}

let current: Resolution | undefined;

// An error zenfs's walk carries out to this module, by code: the halt (EHALT), a lookup refused so that zenfs walks
// the names of a link's text one at a time instead of handing the whole text to one lstat (EUNREAD).
function carriedOut(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: ${path}`), { code, path });
}

// An inode as zenfs reads one: this host's lstat, or a synthetic directory.
function inodeOf(stats: Stats | undefined): InodeLike {
  if (stats === undefined) {
    return {
      ino: 0n,
      size: 4096,
      mode: DIRECTORY_MODE,
      nlink: 1,
      uid: 0,
      gid: 0,
      rdev: 0,
      atimeMs: 0,
      mtimeMs: 0,
      ctimeMs: 0,
      birthtimeMs: 0,
    };
  }

  return {
    ino: BigInt(stats.ino),
    size: stats.size,
    mode: stats.mode,
    nlink: stats.nlink,
    uid: stats.uid,
    gid: stats.gid,
    rdev: stats.rdev,
    atimeMs: stats.atimeMs,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    birthtimeMs: stats.birthtimeMs,
  };
}

// The place alone of an entry: its path, layer and host path, without what stands there.
function placeOf(place: Place): Place {
  return place.layer === "fresh"
    ? { path: place.path, layer: "fresh" }
    : { path: place.path, layer: place.layer, hostPath: place.hostPath };
}

// A backend's answer to zenfs for one lookup, recorded first: the entry's inode (a link's sized to the text zenfs
// will read, which a laid link respells), or the throw zenfs's walk reads (ENOENT for nothing there; the carried-out
// codes for the rest). A lookup outside a resolution (zenfs's own check of the root when a context is bound) is
// answered and not recorded.
function answered(entry: Entry, stats: Stats | undefined): InodeLike {
  current?.entries.set(entry.path, entry);
  switch (entry.kind) {
    case "directory":
      current?.confirmed.add(entry.path);
      return inodeOf(stats);
    case "file":
      return inodeOf(stats);
    case "symlink":
      // The inode's size is what zenfs reads of the text: a host link's own, a laid link's respelled.
      return { ...inodeOf(stats), size: Buffer.byteLength(entry.target) };
    case "missing":
      throw carriedOut("ENOENT", entry.path);
    case "halted":
      throw carriedOut("EHALT", entry.at);
  }
}

// What a lookup may not do in a resolution: read under a path the caller halts at (recorded as the halt), or look a
// name up under a directory no lookup of this resolution has stood in yet, which is zenfs handing a link's whole
// text to one lstat (its input: `home/link -> a/dirlink/b`, where the kernel would walk `dirlink` unseen); refused,
// zenfs walks the text's names one at a time.
function admitted(path: string): void {
  if (current === undefined) return;
  if (current.halt(path)) throw carriedOut("EHALT", path);
  if (path !== sep && !current.confirmed.has(dirname(path))) throw carriedOut("EUNREAD", path);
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

// What this host holds at `hostPath`, read without following a link there, placed at `path` in `layer`, a link
// with its text; what the file system refuses (permission, I/O) is thrown, and kept for the resolution's own throw
// (its input: a prompt file under a directory this user cannot search, refused with the kernel's words).
function hostLookup(
  path: string,
  layer: "host" | "laid",
  hostPath: string,
): [Entry, Stats | undefined] {
  let stats: Stats | undefined;
  try {
    stats = lstatSync(hostPath, { throwIfNoEntry: false });
  } catch (error) {
    // A copy, since zenfs rewrites the error it is thrown (its message and syscall) before this module sees it again.
    const { message, code, errno, syscall, path: refusedPath } = error as NodeJS.ErrnoException;
    if (current !== undefined) {
      current.refused ??= Object.assign(new Error(message), {
        code,
        errno,
        syscall,
        path: refusedPath,
      });
    }
    throw error;
  }
  if (stats === undefined) return [{ path, layer, hostPath, kind: "missing" }, undefined];
  if (stats.isSymbolicLink()) {
    return [{ path, layer, hostPath, kind: "symlink", target: readlinkSync(hostPath) }, stats];
  }
  if (stats.isDirectory()) return [{ path, layer, hostPath, kind: "directory" }, stats];

  return [{ path, layer, hostPath, kind: "file" }, stats];
}

// The bytes zenfs asked of a link's text, copied out.
function copied(text: Buffer, buffer: Uint8Array, start: number, end: number): number {
  const slice = text.subarray(start, end);
  buffer.set(slice);

  return slice.length;
}

// A backend over this host that zenfs walks for one view, mounted at `viewRoot`.
abstract class Backend extends PassthroughFS {
  readonly viewRoot: string;

  protected constructor(viewRoot: string) {
    super(nodeFs as never, sep);
    this.viewRoot = viewRoot;
  }

  /** The view path of a path zenfs spells from this backend's root. */
  protected viewPath(path: string): string {
    if (this.viewRoot === sep) return path;

    return path === sep ? this.viewRoot : `${this.viewRoot}${path}`;
  }

  override path(path: string): string {
    return path;
  }

  override async stat(path: string): Promise<InodeLike> {
    return this.statSync(path);
  }

  override async read(
    path: string,
    buffer: Uint8Array,
    start: number,
    end: number,
  ): Promise<number> {
    return this.readSync(path, buffer, start, end);
  }
}

// This host as the kernel walks it, mounted at `viewRoot` (the root, or a directory the fence shows as this host's
// over another layer) and backed by the host directory `backing` (the root itself; a home laid apart's real
// directory, so the mount root is that directory whatever link this host holds at its spelling, its input:
// `work/home -> real` under a claim `work`, whose `real` the laid tree holds too): every name under it read where
// it stands, a link as a link.
class HostBackend extends Backend {
  private readonly backing: string;

  constructor(viewRoot: string = sep, backing: string = viewRoot) {
    super(viewRoot);
    this.backing = backing;
  }

  private hostPath(at: string): string {
    return rebased(at, this.viewRoot, this.backing);
  }

  override statSync(path: string): InodeLike {
    const at = this.viewPath(path);
    admitted(at);
    if (at === this.viewRoot) return answered(...hostLookup(at, "host", this.backing));

    return answered(...hostLookup(at, "host", this.hostPath(at)));
  }

  override readSync(path: string, buffer: Uint8Array, start: number, end: number): number {
    const at = this.viewPath(path);
    const entry = current?.entries.get(at);
    const target = entry?.kind === "symlink" ? entry.target : readlinkSync(this.hostPath(at));

    return copied(Buffer.from(target), buffer, start, end);
  }
}

// The directories the fence makes fresh, from `viewRoot` down to the parent of each of `targets`: above the claim,
// from the first ancestor that is no directory this user may search down to the claim's parent; under it, from the
// first directory the tree lacks down to a home laid apart. Each holds the next names toward the targets alone,
// anything else under it is missing there (its input: `session/other` beside a claim `session/project`, where
// `session` is a host link to `actual`; the host's `actual/other` is never reached).
class FreshBackend extends FileSystem {
  readonly viewRoot: string;
  private readonly chain: ReadonlySet<string>;

  constructor(viewRoot: string, targets: readonly string[]) {
    super(0x66726573, "fresh");
    this.viewRoot = viewRoot;
    this.chain = new Set(targets.flatMap((target) => up(dirname(target), { last: viewRoot })));
  }

  private viewPath(path: string): string {
    return path === sep ? this.viewRoot : `${this.viewRoot}${path}`;
  }

  statSync(path: string): InodeLike {
    const at = this.viewPath(path);
    admitted(at);
    const kind = this.chain.has(at) ? "directory" : "missing";

    return answered({ path: at, layer: "fresh", kind }, undefined);
  }

  async stat(path: string): Promise<InodeLike> {
    return this.statSync(path);
  }

  readdirSync(path: string): string[] {
    const at = this.viewPath(path);

    return [...this.chain]
      .filter((dir) => dirname(dir) === at)
      .map((dir) => dir.slice(at.length + 1));
  }

  async readdir(path: string): Promise<string[]> {
    return this.readdirSync(path);
  }

  readSync(): number {
    return 0;
  }

  async read(): Promise<number> {
    return 0;
  }

  // Nothing is ever written in a fresh directory through this module.
  renameSync(): void {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async rename(): Promise<void> {
    this.renameSync();
  }

  touchSync(): void {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async touch(): Promise<void> {
    this.touchSync();
  }

  createFileSync(): InodeLike {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async createFile(): Promise<InodeLike> {
    return this.createFileSync();
  }

  unlinkSync(): void {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async unlink(): Promise<void> {
    this.unlinkSync();
  }

  rmdirSync(): void {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async rmdir(): Promise<void> {
    this.rmdirSync();
  }

  mkdirSync(): InodeLike {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async mkdir(): Promise<InodeLike> {
    return this.mkdirSync();
  }

  linkSync(): void {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async link(): Promise<void> {
    this.linkSync();
  }

  syncSync(): void {}

  async sync(): Promise<void> {}

  writeSync(): number {
    throw carriedOut("EROFS", this.viewRoot);
  }

  async write(): Promise<number> {
    return this.writeSync();
  }
}

/** The real path of `path`, or `path` as spelled where nothing stands to resolve. */
export function realOrSpelled(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

// The laid tree the fence shows at the claim, read as the placement lays it: the claim itself a directory whatever
// this host holds there (never this host's directory at the claim, which may be absent, a link, or closed to this
// user); a link by `laidLink`.
class LaidBackend extends Backend {
  /** The tree at its real path, as the placement reads it, so a tree named through a link adds no hop of its own. */
  readonly tree: string;

  constructor(claim: string, tree: string) {
    super(claim);
    this.tree = realOrSpelled(tree);
  }

  private laid(path: string): Place {
    return { path, layer: "laid", hostPath: rebased(path, this.viewRoot, this.tree) };
  }

  override statSync(path: string): InodeLike {
    const at = this.viewPath(path);
    admitted(at);
    if (at === this.viewRoot) return answered({ ...this.laid(at), kind: "directory" }, undefined);

    const [entry, stats] = hostLookup(at, "laid", rebased(at, this.viewRoot, this.tree));
    if (entry.kind === "symlink") return answered(...this.laidLink(entry, stats));
    // The placement lays a directory, a regular file or a link alone (placement.ts's `laidEntry`): a socket, a
    // fifo or a device in the tree stands nowhere in the fence.
    if (entry.kind === "file" && stats?.isFile() === false) {
      return answered({ ...this.laid(at), kind: "missing" }, undefined);
    }

    return answered(entry, stats);
  }

  // A link in the tree as the placement lays it (placement.ts's laidLink): the link's own host path walked whole
  // with the resolution's halt. One reaching a directory or a regular file inside the tree is the same link, spelled
  // to its target's place in the view; one reaching either outside is the copy of what it reaches, at the link's place
  // (its input: `tree/up -> ../beside`, a directory laid at `work/up`, whose `..` is `work`); one whose walk meets
  // the halt is the halt, with the names the walk left (its input: `tree/sub/halting -> ../../closed/x` under a halt
  // at `closed`, never re-read from the claim's coordinates); one reaching nothing, a loop, or what is never laid (a
  // socket, a fifo, a device; its input: `AGENTS.md -> /dev/null`) is nothing laid. Read once per link in a
  // resolution.
  private laidLink(
    link: Entry & { readonly kind: "symlink" },
    stats: Stats | undefined,
  ): [Entry, Stats | undefined] {
    const known = current?.laidLinks.get(link.path);
    if (known !== undefined) return known;

    const place = this.laid(link.path);
    const backing = rebased(link.path, this.viewRoot, this.tree);
    const reached = walkedApart(HOST_VIEW, backing, current?.halt ?? NEVER_HALTED);
    const laid = ((): [Entry, Stats | undefined] => {
      if (reached.kind === "halted") {
        return [{ ...place, kind: "halted", at: reached.path, after: reached.rest }, undefined];
      }
      if (!isStanding(reached)) return [{ ...place, kind: "missing" }, undefined];
      const info = lstatSync(reached.path);
      if (!info.isDirectory() && !info.isFile()) return [{ ...place, kind: "missing" }, undefined];
      if (within(this.tree, reached.path)) {
        // Relative from the link's own directory, the one shape the placement lays (its `linkTo`).
        const at = rebased(reached.path, this.tree, this.viewRoot);
        const target = relative(dirname(link.path), at) || ".";

        return [{ ...place, kind: "symlink", target }, stats];
      }

      return [{ path: link.path, layer: "laid", hostPath: reached.path, kind: reached.kind }, info];
    })();
    current?.laidLinks.set(link.path, laid);

    return laid;
  }

  override readSync(path: string, buffer: Uint8Array, start: number, end: number): number {
    const at = this.viewPath(path);
    const entry = current?.entries.get(at);
    if (entry?.kind !== "symlink") return 0;

    return copied(Buffer.from(entry.target), buffer, start, end);
  }
}

/** This host as the kernel walks it: every name read where it stands. */
export const HOST_VIEW: View = { mounts: { [sep]: new HostBackend() } };

// Whether a directory this user may search stands at `path` on this host, no link followed: what the fence keeps
// when it makes the claim's ancestors (a link, a file, nothing, or a directory closed to this user is replaced by a
// fresh directory).
function searchableDirectoryAt(path: string): boolean {
  try {
    return (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false) && searchable(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EACCES") return false;

    throw error;
  }
}

/**
 * A fenced run's view of this host, the claim of `workspace` (read normalized, as the fence claims it) showing the
 * laid `tree` there: a path under the workspace is the tree's at the same place, the workspace itself the tree
 * (never this host's directory there, which may be absent, a link, or closed to this user), a link in the tree read
 * as the placement lays it; every path outside the claim's chain is this host's. `fresh`, where given, is the entry
 * the fence remakes whole for a claimed run (the claim's top-level entry, plan.ts): under it this host's directories
 * stand nowhere, the claim's chain, the claim and the directories of `apart` under it alone, so a link from
 * elsewhere into it dangles as it does inside the fence; without it, an ancestor of the workspace is this host's
 * where a directory this user may search stands under host-backed ancestors (its other entries the host's), else
 * one made fresh, holding the claim's next name alone: the plan's own reading of this host when it decides what to
 * bind. A directory of `apart` that stands on this host (a home the placement lays apart from the tree, records.ts's
 * `laidPath`), strictly under the workspace or under `fresh`, is this host's at its own path, the tree never standing
 * for it, one under another of them served by that one; where the tree holds no directory of its own on the way to
 * one under the workspace (nothing, a file, a link), the rest of the way is made fresh, holding the next names alone.
 */
export function fencedView(
  workspace: string,
  tree: string,
  apart: readonly string[] = [],
  fresh?: string,
): View {
  const claim = resolve(workspace);
  const entry = fresh === undefined ? undefined : resolve(fresh);
  // The root is no entry to remake: the fence remakes an entry under it.
  const remade =
    entry !== undefined && entry !== sep && entry !== claim && within(entry, claim)
      ? entry
      : undefined;
  const homes = apartUnder(claim, realOrSpelled(tree), apart, remade);
  if (claim === sep) return { mounts: { [sep]: new LaidBackend(sep, tree), ...homes } };

  // The chain starts at the remade entry, or above it where an ancestor of the entry itself stands nowhere this
  // user may search (its input: a remade entry under a directory this host lacks).
  const ancestors = up(dirname(claim)).toReversed().slice(1);
  const unsearchable = ancestors.find((ancestor) => !searchableDirectoryAt(ancestor));
  const chain =
    remade !== undefined && unsearchable !== undefined && within(unsearchable, remade)
      ? unsearchable
      : (remade ?? unsearchable);
  const targets = [
    claim,
    ...Object.keys(homes).filter((home) => remade !== undefined && !within(claim, home)),
  ];

  return {
    mounts: {
      [sep]: new HostBackend(),
      ...(chain === undefined ? {} : { [chain]: new FreshBackend(chain, targets) }),
      [claim]: new LaidBackend(claim, tree),
      ...homes,
    },
  };
}

// The mounts of the directories laid apart, over the tree at `laid`: this host at each that stands on this host,
// strictly under the claim or under the entry the fence remakes (`remade`), under no other of them and holding no
// claim (one above the claim is no mount, the fence's fresh chain standing there, its input: a workspace claimed
// under the user home); one fresh chain per first directory the tree lacks on the way to one under the claim (its
// input: two homes under one `people` the tree lacks, whose chains share that one mount); one under the remade
// entry alone reaches through the entry's own chain.
function apartUnder(
  claim: string,
  laid: string,
  apart: readonly string[],
  remade: string | undefined,
): Record<string, FileSystem> {
  const standing = uniq(apart.map((directory) => resolve(directory))).filter(
    (directory) =>
      !within(directory, claim) &&
      (within(claim, directory) || (remade !== undefined && within(remade, directory))) &&
      directoryStandsAt(directory),
  );
  const outermost = standing.filter(
    (directory) => !standing.some((other) => other !== directory && within(other, directory)),
  );
  const gaps = new Map<string, string[]>();
  for (const directory of outermost.filter((directory) => within(claim, directory))) {
    const gap = up(dirname(directory), { last: claim })
      .toReversed()
      .slice(1)
      .find(
        (ancestor) =>
          lstatSync(rebased(ancestor, claim, laid), { throwIfNoEntry: false })?.isDirectory() !==
          true,
      );
    if (gap !== undefined) gaps.set(gap, [...(gaps.get(gap) ?? []), directory]);
  }

  return Object.fromEntries([
    ...[...gaps].map(([gap, targets]) => [gap, new FreshBackend(gap, targets)] as const),
    ...outermost.map(
      (directory) => [directory, new HostBackend(directory, realOrSpelled(directory))] as const,
    ),
  ]);
}

/**
 * The names the directory at the absolute `path` holds in `view`, as a listing inside the fence reads them: the
 * entries of the layer standing there (none for a directory the fence makes fresh; of the laid tree's, the
 * directories, regular files and links, the kinds the placement lays, a socket or a fifo no name there) and the
 * next name toward each mount below it (the claim under a fresh or host-backed ancestor, a directory of `apart`
 * under the claim), each once, unordered; nothing where no directory stands at `path`. A link is named by its own
 * name, unfollowed: what stands behind it is a lookup's to say, so nothing behind a name is asked before a caller
 * asks (its input: an excluded link into a directory closed to this user, which must refuse nothing), and a
 * dangling link or one to a device is a name here and nothing at its lookup.
 *
 * @throws {Error} as `resolvePath`, or the file system refuses the listing
 */
export function namesIn(path: string, view: View): string[] | undefined {
  const placed = resolvePath(path, view);
  if (placed.kind !== "directory") return undefined;

  const own =
    placed.layer === "fresh"
      ? []
      : readdirSync(placed.hostPath, { withFileTypes: true })
          .filter(
            (entry) =>
              placed.layer === "host" ||
              entry.isDirectory() ||
              entry.isFile() ||
              entry.isSymbolicLink(),
          )
          .map((entry) => entry.name);
  const toward = Object.keys(view.mounts)
    .filter((mount) => mount !== placed.path && within(placed.path, mount))
    .map((mount) => relative(placed.path, mount).split(sep)[0] ?? "");

  return [...new Set([...own, ...toward])].filter((name) => name !== "");
}

// The names of `path` as the kernel takes them: the empty name before an absolute path's root and one between two
// separators nothing, a trailing separator one empty name, which asks a directory of what stands before it.
function namesOf(path: string): string[] {
  const names = path.split(sep).filter((name) => name !== "");

  return path.length > 1 && path.endsWith(sep) ? [...names, ""] : names;
}

// The names still to take in one frame of the reading: the path's own, or a link's target's, opened by that link,
// with the links whose own text ended in that link, which land wherever it leads.
interface Frame {
  left: number;
  readonly link: Link | undefined;
  readonly carried: readonly Link[];
}

// The record read back, name by name: where the reading stands and what stands there, the directories from the
// root down to the one it stands in (the parent a `..` names, in the view's own coordinates), the names still to
// take (a link's target's spliced ahead of the rest), the frames those names belong to, the links read, the
// directories entered and left.
interface Reading {
  here: Place & { readonly kind: "directory" | "file" };
  readonly dirs: Place[];
  readonly names: string[];
  readonly frames: Frame[];
  readonly links: Link[];
  readonly passed: Place[];
  /** Beside each directory of `dirs`, the links that landed the reading in it, kept while the reading is below it. */
  readonly landings: Link[][];
  readonly departed: Link[];
  readonly entries: ReadonlyMap<string, Entry>;
  readonly halt: Halt;
}

// The name at the front of the reading taken off its frame, the frames it empties closed; the path's own stays
// open. The links of the closed frames, each with the links it carried, have landed the reading where it stands.
function take(reading: Reading): Link[] {
  reading.names.shift();
  const top = reading.frames.at(-1);
  if (top !== undefined) top.left -= 1;
  const closed: Link[] = [];
  while (reading.frames.length > 1 && reading.frames.at(-1)?.left === 0) {
    const frame = reading.frames.pop();
    if (frame?.link !== undefined) closed.push(frame.link, ...frame.carried);
  }

  return closed;
}

// What a reading carries out: its links, the directories it entered and left upward, the names it left.
function carried(reading: Reading): Walked {
  return {
    links: reading.links,
    passed: reading.passed,
    departed: reading.departed,
    rest: reading.names,
  };
}

// A walk stopped short at `place`: a name of a link's target, while a link's frame is open, is that link dangling;
// a name of the path's own is the path missing (its input: `gone-link -> work/gone` dangling beside
// `docs-link/missing` missing, both ENOENT to zenfs and the kernel).
function stopped(reading: Reading, place: Place, code: StopCode): ResolvedPath {
  const link = reading.frames.length > 1 ? reading.frames.at(-1)?.link : undefined;

  return link === undefined
    ? { ...placeOf(place), kind: "missing", code, ...carried(reading) }
    : { ...placeOf(place), kind: "dangling", code, link, ...carried(reading) };
}

// The reading moved to the directory at the top of `dirs`.
function stand(reading: Reading): void {
  reading.here = { ...(reading.dirs.at(-1) ?? reading.here), kind: "directory" };
}

// The reading moved down into `place`, landed there by `links`.
function descend(reading: Reading, place: Place, links: readonly Link[]): void {
  reading.dirs.push(place);
  reading.landings.push([...links]);
  stand(reading);
}

// The reading moved up to the parent, in the view's coordinates; the root is its own parent. The links that landed
// it in the directory left are the ones a `..` departs from.
function climb(reading: Reading): void {
  reading.departed.push(...(reading.landings.at(-1) ?? []));
  if (reading.dirs.length > 1) {
    reading.dirs.pop();
    reading.landings.pop();
  }
  stand(reading);
}

// The reading moved back to the root, for an absolute link target.
function restart(reading: Reading): void {
  reading.dirs.splice(1);
  reading.landings.splice(1);
  stand(reading);
}

// The links whose frames closed at the reading's present directory landed it there.
function landedHere(reading: Reading, links: readonly Link[]): void {
  reading.landings.at(-1)?.push(...links);
}

// A link read: its target's names opened as a frame of their own, read from the root for an absolute target and
// from the link's directory for a relative one; a link past the kernel's hop limit ends the reading, one with no
// text dangles.
function follow(reading: Reading, link: Link): ResolvedPath | undefined {
  reading.links.push(link);
  if (reading.links.length > MAX_LINK_HOPS) {
    take(reading);

    return { path: link.path, kind: "unopenable", code: "ELOOP", ...carried(reading) };
  }
  if (link.target === "") {
    reading.names.shift();

    return { ...placeOf(link), kind: "dangling", code: "ENOENT", link, ...carried(reading) };
  }

  // A link that was the last name of another's text carries that other to wherever it leads itself; a text of
  // the root alone lands them all at the root at once.
  const outer = take(reading);
  const names = namesOf(link.target);
  if (link.target.startsWith(sep)) restart(reading);
  if (names.length > 0) reading.frames.push({ left: names.length, link, carried: outer });
  else landedHere(reading, [link, ...outer]);
  reading.names.unshift(...names);

  return undefined;
}

// `.` or `..` taken where the reading stands: a lookup in that directory, which the kernel refuses where this user
// may not search it (EACCES, thrown as the access check throws it), where zenfs moves on without one (its input:
// `closed/..` under a mode-000 `closed`); a directory the fence makes fresh is searched by all.
function searched(here: Place): void {
  if (here.layer === "fresh") return;
  if (!searchable(here.hostPath)) accessSync(here.hostPath, constants.X_OK);
}

// A dot name taken where the reading stands, a directory: `.` looks it up there, `..` moves to the parent in the
// view's coordinates. The reading's end when the parent is a path the caller halts at.
function dotted(reading: Reading, name: string): ResolvedPath | undefined {
  searched(reading.here);
  // A `..` departs from every link that landed the reading in the directory it leaves, whenever it landed there
  // (its input: `mid/../marker`, `mid/./../marker`, `mid/child/../../marker` alike, where `mid` leads to
  // `deep/target`); a climb taken before a link is followed departs from nothing (`../deep/target/../target/inner`).
  const closed = take(reading);
  if (name === "..") climb(reading);
  landedHere(reading, closed);

  return reading.halt(reading.here.path)
    ? { path: reading.here.path, kind: "halted", ...carried(reading) }
    : undefined;
}

// What the record holds for a name zenfs's walk looked up; a name it never looked up is a walk this module cannot
// read back, thrown by name.
function recorded(reading: Reading, path: string): Entry {
  const entry = reading.entries.get(path);
  if (entry === undefined) throw carriedOut("EUNREAD", path);

  return entry;
}

// One name of the reading taken: an empty name asks a directory of where the reading stands (its input: `file/`,
// ENOTDIR, where zenfs drops the separator); a dot name is looked up there (`dotted`); another name is halted
// before it is read, or read from the record and the reading moved onto what stands there, a link's target opened
// ahead. The reading's end when the name ends it.
function step(reading: Reading): ResolvedPath | undefined {
  const name = reading.names[0] ?? "";
  if (reading.here.kind === "file") return stopped(reading, reading.here, "ENOTDIR");
  if (name === "") {
    landedHere(reading, take(reading));

    return undefined;
  }
  if (name === "." || name === "..") return dotted(reading, name);

  const path = reading.here.path === sep ? `${sep}${name}` : `${reading.here.path}${sep}${name}`;
  if (reading.halt(path)) {
    reading.names.shift();

    return { path, kind: "halted", ...carried(reading) };
  }
  const entry = recorded(reading, path);
  switch (entry.kind) {
    case "missing":
      reading.names.shift();

      return stopped(reading, entry, "ENOENT");
    case "halted":
      reading.names.shift();

      return {
        path: entry.at,
        kind: "halted",
        ...carried(reading),
        rest: [...entry.after, ...reading.names],
      };
    case "symlink":
      return follow(reading, { ...placeOf(entry), target: entry.target });
    default: {
      const closed = take(reading);
      if (entry.kind === "directory") {
        descend(reading, placeOf(entry), closed);
        reading.passed.push(placeOf(entry));
      } else {
        reading.here = { ...placeOf(entry), kind: entry.kind };
      }

      return undefined;
    }
  }
}

// The record of zenfs's walk read back as the kernel takes the names, from the root for an absolute path and from
// the directory `trail` ends in for a relative one (`trail` being that directory's places from the root down): each
// name taken from the record in the order the kernel reads them, a link's target ahead of the names after it, `..`
// the parent in the view's own coordinates, the reading ended at the first name it cannot take.
function readBack(
  entries: ReadonlyMap<string, Entry>,
  root: Place,
  trail: readonly Place[],
  path: string,
  halt: Halt,
): ResolvedPath {
  const names = namesOf(path);
  const dirs = path.startsWith(sep) ? [root] : [...trail];
  const reading: Reading = {
    here: { ...(dirs.at(-1) ?? root), kind: "directory" },
    dirs,
    names,
    frames: [{ left: names.length, link: undefined, carried: [] }],
    links: [],
    passed: [],
    landings: dirs.map(() => []),
    departed: [],
    entries,
    halt,
  };
  if (halt(reading.here.path)) {
    return { path: reading.here.path, kind: "halted", ...carried(reading) };
  }

  while (reading.names.length > 0) {
    const end = step(reading);
    if (end !== undefined) return end;
  }

  return { ...reading.here, ...carried(reading) };
}

// Why the kernel refuses a pathname whole, before any name of it is read: empty, or a NUL byte (which node refuses
// for it); nothing for one it reads.
function refusedWhole(path: string): UnopenableCode | undefined {
  if (path === "") return "ENOENT";

  return path.includes("\0") ? "EINVAL" : undefined;
}

// The root place of a view: the laid tree's where the claim is the root, else this host's.
function rootOf(view: View): Place {
  const root = view.mounts[sep];

  return root instanceof LaidBackend
    ? { path: sep, layer: "laid", hostPath: root.tree }
    : { path: sep, layer: "host", hostPath: sep };
}

// A context of zenfs's bound to the view's mount table for one resolution, and let go after it with the caches
// zenfs keeps per backend, so a resolution leaves nothing behind, one the binding itself ends included (its input: a
// halt that refuses the root, which zenfs meets as it binds the context, before any name).
function bound<T>(view: View, body: (context: BoundContext) => T): T {
  let context: BoundContext | undefined;
  try {
    context = bindContext({ mounts: view.mounts });

    return body(context);
  } finally {
    if (context !== undefined) boundContexts.delete(context.id);
    for (const backend of Object.values(view.mounts)) caches.delete(backend.uuid);
  }
}

// zenfs's walk of `spelled` over the view, the whole pathname refused first as the kernel refuses it, then the
// record read back; zenfs's own end is what the record says (the codes it carries out), and any other end is this
// host's refusal, thrown. A standing answer and zenfs's must name one path.
function walkedApart(
  view: View,
  spelled: string,
  halt: Halt,
  trail: readonly Place[] = [],
): ResolvedPath {
  const whole = refusedWhole(spelled);
  if (whole !== undefined) {
    return {
      path: spelled,
      kind: "unopenable",
      code: whole,
      links: [],
      passed: [],
      departed: [],
      rest: [],
    };
  }

  const root = rootOf(view);
  const outer = current;
  // The root alone stands confirmed at the start: zenfs walks every name from it, a relative spelling's start
  // directory included, so a link's whole text is never handed to one lookup under a directory the walk has not
  // entered (its input: an absolute spelling outside the root whose link leads into it, read by `realInside`).
  const resolution: Resolution = {
    halt,
    entries: new Map(),
    confirmed: new Set([sep]),
    laidLinks: new Map(),
  };
  current = resolution;
  let ended: string | undefined;
  try {
    ended = bound(view, (context) =>
      context.fs.realpathSync(
        spelled.startsWith(sep) ? spelled : `${trail.at(-1)?.path ?? sep}/${spelled}`,
      ),
    );
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    const own = resolution.refused ?? error;
    if (code === "EACCES") return refusedSearch(own, resolution, root, trail, spelled, halt);
    if (code === undefined || !RECORDED_ENDS.has(code)) throw own;
  } finally {
    current = outer;
  }
  const read = readBack(resolution.entries, root, trail, spelled, halt);
  if (isStanding(read) && ended !== undefined && ended !== read.path) {
    throw new Error(`the walk of ${spelled} ended at ${ended}, its record at ${read.path}`);
  }

  return read;
}

// zenfs's walk refused by this host's EACCES: the record read back first, since the kernel refuses a `..` out of a
// directory this user cannot search before it reads anything after it, where zenfs reads on and is refused later
// (its input: `closed1/../closed2/x`, EACCES at `closed1` for the kernel, at `closed2` for zenfs); the record's own
// refusal is the answer, else zenfs's, which is the kernel's for a name looked up under a closed directory.
function refusedSearch(
  error: unknown,
  resolution: Resolution,
  root: Place,
  trail: readonly Place[],
  spelled: string,
  halt: Halt,
): never {
  try {
    readBack(resolution.entries, root, trail, spelled, halt);
  } catch (read) {
    if ((read as NodeJS.ErrnoException).code === "EACCES") throw read;
  }

  throw error;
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
  return walkedApart(view, path, halt);
}

// Whether a walk took every name: one that stopped short, was halted, or met a name no walk opens did not.
function complete(placed: ResolvedPath): boolean {
  return placed.kind !== "halted" && placed.kind !== "unopenable" && placed.rest.length === 0;
}

// The places of `directory` and every directory above it on this host, the root first, where a walk started in it
// finds the parent a `..` names.
function hostTrail(directory: string): Place[] {
  return up(directory)
    .toReversed()
    .map((path) => ({ path, layer: "host", hostPath: path }));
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
 * missing one, a loop of links, and a path with a NUL byte are all nothing.
 */
export function realInside(root: string, path: string): string | undefined {
  const realRoot = realpathSync.native(root);
  const placed = walkedApart(HOST_VIEW, path, NEVER_HALTED, hostTrail(realRoot));

  return complete(placed) && placed.path !== realRoot && within(realRoot, placed.path)
    ? placed.path
    : undefined;
}
