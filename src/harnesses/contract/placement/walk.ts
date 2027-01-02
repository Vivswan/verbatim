// The path walk the contract's placement view (./view.ts) reads the fence's table through: path_resolution(7) over
// a step lookup, a name's bytes carried whole, and a host directory's short spelling through /proc for a long path.
// This is the walk src/shared/fs.ts carried before the contract's zenfs view (../view/resolve.ts) replaced it; it
// stays beside its one reader until that view's re-cut of the placement view's backing removes it.

import { closeSync, constants, lstatSync, openSync, readlinkSync, type Stats } from "node:fs";
import { sep } from "node:path";
import { errorCode } from "../../../shared/paths.ts";

/** The kernel's limit on symlink hops in one path resolution, 40 on Linux, which every walk here mirrors. */
const MAX_LINK_HOPS = 40;
// A walk nobody halts, the default for the walks that place a path.
const NEVER_HALTED = (): boolean => false;
/** The kernel's limit on a pathname's bytes with its NUL; one component's is `NAME_MAX`. */
const PATH_MAX = 4096;
const NAME_MAX = 255;
// Linux's open flag for a path's descriptor alone, which node's constants lack: the generic value, shared by every
// architecture node builds for (alpha, parisc and sparc spell it otherwise). A directory opened with it is a short
// spelling of a long one through /proc, reachable with the directory's own permission bits.
const O_PATH = 0o10000000;
// The code unit a byte outside UTF-8 is carried as inside a path's text, plus the byte (`pathText`).
const ESCAPED_BYTE = 0xdc00;
// A name is bytes: a byte order mark opening one is three of them, kept, where a text decoder would drop it.
const FATAL_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * What one lookup of a name inside a directory finds, a link there not followed, as the filesystem a walk reads
 * reports it: a directory, a file (any entry that is neither a directory nor a link), nothing (a missing name), a
 * name the kernel can never open (too long), or a link with its target's text as written.
 */
export type StepEntry = "directory" | "file" | "missing" | "unopenable" | { readonly link: string };

/**
 * The lookup a walk makes of one name inside one directory, as the kernel makes it (path_resolution(7)): `dir` is
 * a real, absolute directory of the filesystem walked, `name` one component, `.` and `..` included, so a directory
 * the process may not search refuses the lookup. What fails for any reason but absence is thrown as it is.
 */
export type StepLookup = (dir: string, name: string) => StepEntry;

// Whether `unit`, a low surrogate at `index` of `text`, stands alone, not closing a pair: the escape of one byte.
function isEscapedByte(text: string, index: number): boolean {
  const unit = text.charCodeAt(index);
  if (unit < ESCAPED_BYTE + 0x80 || unit > ESCAPED_BYTE + 0xff) return false;

  const before = index === 0 ? 0 : text.charCodeAt(index - 1);

  return before < 0xd800 || before > 0xdbff;
}

/**
 * The bytes of a path's text, as the kernel is handed them: UTF-8, with a byte `pathText` escaped put back as it
 * was, so a name the walk read from a link or a directory reaches the kernel byte for byte.
 */
export function pathBytes(text: string): Buffer {
  const parts: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (!isEscapedByte(text, index)) continue;

    parts.push(
      Buffer.from(text.slice(start, index), "utf8"),
      Buffer.of(text.charCodeAt(index) - ESCAPED_BYTE),
    );
    start = index + 1;
  }
  if (start === 0) return Buffer.from(text, "utf8");

  parts.push(Buffer.from(text.slice(start), "utf8"));

  return Buffer.concat(parts);
}

// What a UTF-8 lead byte opens (the encoding's own table, overlongs and surrogates excluded): the sequence's
// length and the range its second byte may take; a byte that opens nothing has length 0.
function sequenceShape(lead: number): {
  readonly length: number;
  readonly low: number;
  readonly high: number;
} {
  if (lead >= 0xc2 && lead <= 0xdf) return { length: 2, low: 0x80, high: 0xbf };
  if (lead === 0xe0) return { length: 3, low: 0xa0, high: 0xbf };
  if (lead === 0xed) return { length: 3, low: 0x80, high: 0x9f };
  if (lead >= 0xe1 && lead <= 0xef) return { length: 3, low: 0x80, high: 0xbf };
  if (lead === 0xf0) return { length: 4, low: 0x90, high: 0xbf };
  if (lead === 0xf4) return { length: 4, low: 0x80, high: 0x8f };
  if (lead >= 0xf1 && lead <= 0xf3) return { length: 4, low: 0x80, high: 0xbf };

  return { length: 0, low: 0, high: 0 };
}

// The length of one UTF-8 sequence opening at `index` of `bytes`, or none where no sequence opens there.
function sequenceLength(bytes: Uint8Array, index: number): number {
  const lead = bytes[index] ?? 0;
  if (lead < 0x80) return 1;

  const { length, low, high } = sequenceShape(lead);
  if (length === 0 || index + length > bytes.length) return 0;
  const second = bytes[index + 1] ?? 0;
  if (second < low || second > high) return 0;
  for (let offset = 2; offset < length; offset += 1) {
    const byte = bytes[index + offset] ?? 0;
    if (byte < 0x80 || byte > 0xbf) return 0;
  }

  return length;
}

/**
 * The text of a path's bytes, as the walk carries them: UTF-8 decoded, and each byte outside it carried as one
 * low surrogate (`U+DC80` to `U+DCFF`), which `pathBytes` turns back into the byte, so no byte of a name is lost
 * between the kernel's two answers. `spelledPath` is the same text as node spells it.
 */
export function pathText(bytes: Uint8Array): string {
  try {
    return FATAL_DECODER.decode(bytes);
  } catch {
    let text = "";
    let index = 0;
    while (index < bytes.length) {
      const length = sequenceLength(bytes, index);
      if (length === 0) {
        text += String.fromCharCode(ESCAPED_BYTE + (bytes[index] ?? 0));
        index += 1;
      } else {
        text += FATAL_DECODER.decode(bytes.subarray(index, index + length));
        index += length;
      }
    }

    return text;
  }
}

/** A path's text as node spells it to a caller: its bytes decoded as UTF-8, a byte outside it the replacement character, which is what the harness's own file system hands back for such a name. */
export function spelledPath(text: string): string {
  return pathBytes(text).toString("utf8");
}

// Whether a name under `dir` fits the kernel's pathname limit when spelled whole.
function spellsUnder(dir: string): boolean {
  return pathBytes(dir).length + 1 + NAME_MAX < PATH_MAX;
}

/** An error as node reports one for `path`: its code, the syscall, and the path as node spells it. */
export function errnoError(code: string, syscall: string, path: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`${code}: ${syscall} '${spelledPath(path)}'`);
  error.code = code;
  error.syscall = syscall;
  error.path = path;

  return error;
}

/** A spelling of a host path the kernel takes whole: the path itself, or a descriptor's path under /proc, held open until disposed. */
interface HostAnchor extends Disposable {
  /** The spelling this process reads the path through. */
  readonly at: string;
}

/**
 * A spelling of the host directory `dir` short enough for a name under it: `dir` itself where that fits the
 * kernel's limit, else on Linux a descriptor's path under /proc, opened component by component so no spelling
 * handed to the kernel exceeds the limit (the kernel resolves a long canonical path by its own walk, never by its
 * length); elsewhere `dir` as it is. A name no anchor can spell (one past the component limit) is refused as the
 * kernel refuses it, never retried.
 *
 * @throws {Error} the open failed (a name the process may not search, ENAMETOOLONG for one the kernel cannot hold)
 */
function openHostAnchor(dir: string): HostAnchor {
  if (spellsUnder(dir) || process.platform !== "linux") {
    return { at: dir, [Symbol.dispose]: () => {} };
  }

  const names = dir.split(sep).filter((name) => name !== "");
  let fd: number | undefined;
  let anchor: string = sep;
  try {
    let index = 0;
    while (index < names.length) {
      const taken = namesFitting(anchor, names, index);
      if (taken.index === index) throw errnoError("ENAMETOOLONG", "open", dir);

      const opened = openSync(pathBytes(taken.path), O_PATH | constants.O_DIRECTORY);
      if (fd !== undefined) closeSync(fd);
      fd = opened;
      index = taken.index;
      anchor = `/proc/self/fd/${fd}`;
    }
  } catch (error) {
    if (fd !== undefined) closeSync(fd);

    throw error;
  }
  const held = fd;
  if (held === undefined) return { at: anchor, [Symbol.dispose]: () => {} };

  return { at: anchor, [Symbol.dispose]: () => closeSync(held) };
}

// The names of `names` from `index` on that spell under `anchor` with room for a name beneath, taken in order: the
// path they spell and the index of the first left.
function namesFitting(
  anchor: string,
  names: readonly string[],
  index: number,
): { readonly path: string; readonly index: number } {
  let path = anchor;
  let next = index;
  while (next < names.length && spellsUnder(joinName(path, names[next] ?? ""))) {
    path = joinName(path, names[next] ?? "");
    next += 1;
  }

  return { path, index: next };
}

/** `use` over a spelling of the host directory `dir` short enough for a name under it (`openHostAnchor`), the descriptor closed when `use` returns. */
export function withHostAnchor<A>(dir: string, use: (anchor: string) => A): A {
  using anchor = openHostAnchor(dir);

  return use(anchor.at);
}

// What the kernel reports at `path`, a link there not followed: its entry, nothing (a missing name, or one under a
// file), or a name it can never open.
function lstatEntry(path: Buffer): Stats | "missing" | "unopenable" {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? "missing";
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENAMETOOLONG") return "unopenable";
    if (code === "ENOTDIR") return "missing";

    throw error;
  }
}

/** Whether `name` is one component the kernel can never open, past its component limit. */
export function pastNameLimit(name: string): boolean {
  return pathBytes(name).length > NAME_MAX;
}

/**
 * What sits at `name` inside the host directory `dir`, the walk's own lookup over this host: the directory's search
 * permission is checked before the name's length, as the kernel checks them, so a name too long inside a directory
 * the process may not search is the kernel's EACCES, not its ENAMETOOLONG; a link's target is read byte for byte.
 */
export function hostStep(dir: string, name: string): StepEntry {
  return withHostAnchor(dir, (anchor) => {
    if (pastNameLimit(name)) {
      lstatEntry(pathBytes(joinName(anchor, ".")));

      return "unopenable";
    }

    const path = pathBytes(joinName(anchor, name));
    const entry = lstatEntry(path);
    if (typeof entry === "string") return entry;
    if (entry.isSymbolicLink())
      return { link: pathText(readlinkSync(path, { encoding: "buffer" })) };

    return entry.isDirectory() ? "directory" : "file";
  });
}

/**
 * What a walk finds: a directory, a file, or a link not followed at its end; a name of the path missing (under a
 * file too, when the walk could not tell); a name left after a file (`notdir`); a link whose own target is missing
 * or runs through a file (`dangling`); or a name the caller halted it before.
 */
export type WalkKind =
  "directory" | "file" | "symlink" | "missing" | "notdir" | "dangling" | "halted";

interface Walk {
  real: string;
  kind: WalkKind;
  hops: number;
  /** The real directory holding each link the walk passed, in order. */
  readonly holders: string[];
  /** The names still to walk in each open frame, the path's own first, then each link's target inside it. */
  readonly frames: number[];
  /** Whether the walk stops before reading a name at this real path, so a tree the caller refuses is never looked up. */
  readonly halt: (real: string) => boolean;
  /** What the walk reads each name through: this host, or a caller's view of it. */
  readonly lookup: StepLookup;
  /** Whether a link at the path's last name is followed (stat) or stands as itself (lstat). */
  readonly followFinal: boolean;
}

/** Why a walk ended with nothing: a loop of links past the kernel's hop limit, or a name it can never open. */
type WalkFailure = "loop" | "unopenable";

// The names of a path or a link's target as the kernel takes them: each `.`, `..` and plain name in order, empty
// names between separators dropped, and a trailing separator kept as an empty name, the assertion that what stands
// there is a directory (never a lookup of `.`).
function namesOf(text: string): { readonly absolute: boolean; readonly names: string[] } {
  const parts = text.split(sep);
  const names = parts.filter((part) => part !== "");
  if (names.length > 0 && parts.at(-1) === "") names.push("");

  return { absolute: parts[0] === "" && text.length > 0, names };
}

/** `name` under the directory `dir` as spelled, nothing normalized: a `.` or `..` stays for the kernel to walk. */
export function joinName(dir: string, name: string): string {
  return dir === sep ? `${sep}${name}` : `${dir}${sep}${name}`;
}

// A path's text the walk carries is split by its separator alone: node's own path functions re-encode a string,
// and a byte carried as a lone surrogate (`pathText`) would come back as the replacement character.

/** The directory holding the absolute `path`, the root its own. */
export function parentOf(path: string): string {
  const cut = path.lastIndexOf(sep);

  return cut <= 0 ? sep : path.slice(0, cut);
}

/** The last name of the absolute `path`, empty for the root. */
export function lastName(path: string): string {
  return path.slice(path.lastIndexOf(sep) + 1);
}

// A walk that cannot go on: at a file or a link not followed with names left (the kernel's ENOTDIR), or at a
// missing name; a name of a link's own target missing is the link dangling.
function stoppedShort(walk: Walk): void {
  if (walk.kind === "file" || walk.kind === "symlink") walk.kind = "notdir";
}

// One plain name looked up in the real directory the walk reached: an entry moves the walk onto it, a missing name
// places the walk there, and a link hands back its target's names to be walked next, from the root for an absolute
// target; a link at the path's last name stands as itself when the walk does not follow it. A name the kernel can
// never open, or a link past the hop limit, ends the walk with nothing; a name the caller halts at is not looked up.
function step(walk: Walk, name: string, last: boolean): readonly string[] | WalkFailure {
  const candidate = joinName(walk.real, name);
  if (walk.halt(candidate)) {
    walk.real = candidate;
    walk.kind = "halted";
    return [];
  }

  const entry = walk.lookup(walk.real, name);
  if (entry === "unopenable") return "unopenable";

  if (entry === "missing") {
    walk.real = candidate;
    walk.kind = walk.frames.length > 1 ? "dangling" : "missing";
    return [];
  }

  if (typeof entry === "object") return followed(walk, candidate, entry.link, last);

  walk.real = candidate;
  walk.kind = entry;

  return [];
}

// A link at `candidate` taken: at the path's last name, with the walk not following, it stands as itself; else its
// target's names come back to be walked next, from the root for an absolute target, an empty target dangling, and a
// link past the kernel's hop limit ending the walk with nothing.
function followed(
  walk: Walk,
  candidate: string,
  link: string,
  last: boolean,
): readonly string[] | WalkFailure {
  if (last && !walk.followFinal) {
    walk.real = candidate;
    walk.kind = "symlink";
    return [];
  }

  walk.hops += 1;
  if (walk.hops > MAX_LINK_HOPS) return "loop";
  if (link === "") {
    walk.real = candidate;
    walk.kind = "dangling";
    return [];
  }

  walk.holders.push(walk.real);
  const target = namesOf(link);
  if (target.absolute) walk.real = sep;

  return target.names;
}

// One name of the path applied to the walk: a trailing separator asserts a directory and looks nothing up; `.` and
// `..` are looked up inside the directory the walk is in, as the kernel looks them up, so a directory the process
// may not search ends the walk as the kernel's does, and `..` then leaves to the real parent; a plain name is
// stepped onto.
function advance(walk: Walk, name: string, last: boolean): readonly string[] | WalkFailure {
  if (name === "") return [];
  if (name === "." || name === "..") {
    const entry = walk.lookup(walk.real, name);
    if (entry === "unopenable") return "unopenable";
    if (entry === "missing") {
      walk.kind = walk.frames.length > 1 ? "dangling" : "missing";
      return [];
    }
    if (name === "..") walk.real = parentOf(walk.real);

    return [];
  }

  return step(walk, name, last);
}

// Whether a walk took every name, its frames all consumed; one stopped short has names left in a frame.
function completed(walk: Walk): boolean {
  return walk.frames.length === 1 && walk.frames[0] === 0;
}

// One name taken off the frame it belongs to, the frames emptied by it closed; a link's target opens a frame of its
// own over the rest.
function consume(walk: Walk, linked: readonly string[]): void {
  const top = walk.frames.length - 1;
  walk.frames[top] = (walk.frames[top] ?? 0) - 1;
  if (linked.length > 0) walk.frames.push(linked.length);
  while (walk.frames.length > 1 && walk.frames[walk.frames.length - 1] === 0) walk.frames.pop();
}

// Where the filesystem `lookup` reads would place `path`, walked from the real directory `start` one name at a
// time as the kernel walks it: a pathname past the kernel's limit is one it can never open; `.` and `..` are
// looked up where they stand; a trailing separator asserts a directory; a name after a file or a missing name ends
// the walk with names unwalked. Only the split on the separator is lexical. What the filesystem refuses for other
// reasons (permission, I/O) is thrown.
function walked(
  start: string,
  path: string,
  halt: (real: string) => boolean = NEVER_HALTED,
  lookup: StepLookup = hostStep,
  followFinal = true,
): Walk | WalkFailure {
  if (pathBytes(path).length >= PATH_MAX) return "unopenable";

  const { absolute, names } = namesOf(path);
  const walk: Walk = {
    real: absolute ? sep : start,
    kind: path === "" ? "missing" : "directory",
    hops: 0,
    holders: [],
    frames: [names.length],
    halt,
    lookup,
    followFinal,
  };

  for (let index = 0; index < names.length; index += 1) {
    if (walk.kind !== "directory") {
      stoppedShort(walk);
      return walk;
    }

    const linked = advance(walk, names[index] ?? "", index === names.length - 1);
    if (typeof linked === "string") return linked;

    consume(walk, linked);
    names.splice(index + 1, 0, ...linked);
  }

  return walk;
}

/** Where a walk of a whole path ended: the real path reached, what stands there, and whether every name was taken; or why it ended with nothing. */
export type WalkOutcome =
  | {
      readonly ok: true;
      readonly real: string;
      readonly kind: WalkKind;
      readonly completed: boolean;
    }
  | { readonly ok: false; readonly reason: WalkFailure };

/**
 * Where the filesystem `lookup` reads would place the absolute `path`, walked from the root as the kernel walks it
 * (path_resolution(7)): each name looked up inside the directory reached, `.` and `..` included, each link read
 * before it is followed and its target's names walked in turn, a link at the last name followed or, with
 * `followFinal` false, standing as itself; this host's own filesystem when no lookup is given. A caller's view of a
 * filesystem (a tree bound at another spelling, an entry made fresh) walks the same way through its own lookup.
 */
export function walkPath(
  path: string,
  lookup: StepLookup = hostStep,
  followFinal = true,
): WalkOutcome {
  const walk = walked(sep, path, NEVER_HALTED, lookup, followFinal);

  return typeof walk === "string"
    ? { ok: false, reason: walk }
    : { ok: true, real: walk.real, kind: walk.kind, completed: completed(walk) };
}
