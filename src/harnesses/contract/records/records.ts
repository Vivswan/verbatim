// The contract's nouns: what every side names a harness and a run by before a plug-in is involved. A harness as the
// CLI references it and the binary a reference resolves to; the roots a run has and the paths under them; the turn
// it takes; a session as ATIF, and the files it was written to; what a slot's value rule reads. Nothing here names a
// plug-in or a profile, so the profile's, the probe's, and the sandbox's records import it with no edge back.
// The reference grammar is here because a printed reference names the directory a profile is cached under.

import { isAbsolute, join, resolve, sep } from "node:path";
import type { Blobs } from "../../../atif/document/blobs.ts";
import type {
  AtifTrajectory,
  SessionRecord,
  StreamedTrajectory,
  StreamTail,
} from "../../../atif/document/records.ts";
import type { Credential } from "../../../request/records.ts";

// parse-package-name 1.0.0 is not this grammar: a bare name is latest there, and a scope or a path passes.
const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;

/** The version word naming the binary on PATH, whatever version it reports: `<name>@installed`. */
export const INSTALLED = "installed";

/** The version word naming the newest release, which `profile build` alone settles: `<name>@latest`. */
export const LATEST = "latest";

/** A harness as the CLI names it, `<name>[@<version>]`: no version means the verified version, `installed` the binary on PATH. */
export interface HarnessRef {
  readonly name: string;
  readonly version?: string;
}

/** Text the user sends to continue a session. */
export interface UserTurn {
  readonly type: "user";
  readonly text: string;
}

/** The harness's own compaction of the session so far. */
export interface Compaction {
  readonly type: "compact";
}

/** What the next request is for: a user turn, or a compaction. */
export type Turn = UserTurn | Compaction;

/** A harness binary on disk and the version it reports. */
export interface Binary {
  /** Where it is, as found on PATH or as fetched. */
  readonly path: string;

  /** The version it reports. */
  readonly version: string;

  /** The directory it reads its own files from, when the plug-in knows the layout; a fence mounts it whole. */
  readonly root?: string;
}

/**
 * Where a session sits: the harness home it is written under, laid out so the harness's own resume finds it (its
 * config directory, or the home its default store hangs from), the user home the harness reads by `HOME` (its
 * `~/...` paths, its configuration among them), and the workspace it claims as its cwd. A harness whose default
 * store hangs from `HOME` has one directory under both homes; neither ever stands in for the other.
 */
export interface SessionTarget {
  readonly home: string;
  readonly userHome: string;
  readonly workspace: string;
}

/** The three roots a run has, under the name a run's roots go by: the session target itself. */
export type Roots = SessionTarget;

/**
 * The roots, and `tree`, the directory on this host holding the workspace's files: the workspace itself, or the
 * caller's directory a fenced run binds at the workspace, which the harness then has as its cwd. A derive reads the files
 * under `tree` and names them under `workspace`, as the harness does; a launcher, inside the fence, has them at
 * the workspace and takes the roots alone.
 */
export interface Placement extends Roots {
  readonly tree: string;

  /** For a sandbox's placement, the mounts the fence applies for it, which a derive there reads through; absent on this host's own placement and under a fence that binds nothing (`none`). */
  readonly mounts?: PlacementMounts;

  /**
   * For a build's derive of a turn over the session as the harness held it before the turn: a copy of the harness
   * home taken then, whose store a plug-in that reads its store at derive time reads in place of `home`'s, the home
   * itself keeping its identity and its paths; absent for a request, whose live side writes a fresh session.
   */
  readonly store?: string;
}

/** A tree bound at a path inside a fence: the directory or file it is read from on this host (its real path, or a spelling the kernel takes for it), and the path it stands at. */
export interface Rebind {
  readonly from: string;
  readonly at: string;
}

/** A fence's filesystem over this host: the entries it makes fresh (the claimed workspace's top-level entry, the host entries the backend remakes), and the binds applied over it, the fence's own and the laid tree at the claimed workspace. */
interface HostMounts {
  readonly base: "host";
  readonly fresh: readonly string[];
  readonly binds: readonly Rebind[];
}

/** A fence's filesystem over an image of its own: a blank root showing the binds alone, the fence's own and the workspace's tree at the claimed workspace. */
interface ImageMounts {
  readonly base: "image";
  readonly binds: readonly Rebind[];
}

/** The filesystem a fence shows a run: over this host, or over an image of its own. */
export type PlacementMounts = HostMounts | ImageMounts;

/** A root a placement lays files under: one of the two homes, or the workspace, whose files are the tree's. */
export type PlacementRoot = keyof Roots;

/** A path under one root of a placement, relative to it: a file, or a directory read whole. */
export interface PlacementPath {
  readonly root: PlacementRoot;
  readonly path: string;
}

/**
 * The path the harness names for a placement path's file: the workspace's under the workspace as the session spells
 * it, where the run shows the tree; a home's under that home. The root the file was read under decides, never where
 * its path also sits, since a tree that is the OS home, or a home inside the tree, holds two roots' files under one path.
 */
export function claimedPath(placement: Placement, file: PlacementPath): string {
  if (file.root !== "workspace") return join(placement[file.root], file.path);

  return spelledUnder(placement.workspace, file.path);
}

/** `path` under `base` as the harness spells it: the base as given (a claim, normalized once where the placement is built), one separator between, the base alone for an empty path. */
export function spelledUnder(base: string, path: string): string {
  if (path === "") return base;

  return base.endsWith(sep) ? `${base}${path}` : `${base}${sep}${path}`;
}

/** The refusal `to` gives a named claim on a session that recorded more than one cwd: relocating one is unmeasured. */
export function movedSession(cwds: readonly string[]): string {
  return `the session moved between ${cwds.join(" and ")} while it ran: relocating a moved session is unmeasured, so --workspace cannot place it`;
}

/** Why `workspace` cannot be a claim, or nothing: a relative spelling, or a `..` segment, which is the kernel's to resolve after the links on the way. */
export function claimFault(workspace: string): string | undefined {
  if (!isAbsolute(workspace) || workspace.split(sep).includes("..")) {
    return `${workspace} is not a normalized absolute path: a \`..\` in it is the kernel's to resolve after the links on the way, so name the workspace as the harness spells its working directory`;
  }

  return undefined;
}

/**
 * The claim as the harness spells its working directory, settled once where a placement is built (node's `resolve`:
 * a repeated or trailing separator and a `.` segment spelled away), so every reader of `workspace` sees one
 * spelling; a relative one, or one with a `..` in it, refuses (`claimFault`).
 *
 * @throws {Error} `workspace` is relative or holds a `..` segment
 */
export function normalizedClaim(workspace: string): string {
  const fault = claimFault(workspace);
  if (fault !== undefined) throw new Error(`the workspace ${fault}`);

  return resolve(workspace);
}

/** A root a plug-in names a path under: one of the placement's two homes, never the workspace, which the fence shows as it stands. */
export type HomeRoot = "home" | "userHome";

/**
 * What a derive reads a path of a placement as, the kinds a caller lays there: an instruction file, the file a
 * directory is read for where its instruction file is absent, a folder of rules, a folder of skills, a hooks file,
 * a settings file, the memory file, a folder of agents, and any other configuration the derive reads, a folder of
 * plug-ins included.
 */
export type ReadingKind =
  | "instruction file"
  | "instruction fallback"
  | "rule root"
  | "skill root"
  | "hook file"
  | "settings file"
  | "memory file"
  | "agent folder"
  | "config file";

/**
 * A path a derive reads, a file or a directory read whole, with what it reads it as: relative to the root it is
 * read under, or absolute where a configuration or a walk names a location of its own (an ancestor's instruction
 * file, a prompt file a setting points at, a personal folder a repository config names).
 */
export interface ReadPath {
  readonly path: string;
  readonly kind: ReadingKind;
}

/**
 * A path under one of the placement's homes, relative to it: a file, or a directory read whole; what a plug-in lists.
 * `at` is where the entry sits under its root in another placement, for the one kind of entry that moves with the
 * placement (a memory file under the slug of the placement's project root); absent, the same path in every placement.
 */
export interface HomePath extends PlacementPath, ReadPath {
  readonly root: HomeRoot;
  at?(placement: Placement): string;
}

/**
 * What a plug-in's derive reads for a request under a placement, in the plug-in's own two lists: what the fence
 * lays from the homes (`placementPaths`), and what it reads beyond them (`unlaid`: the workspace's files, relative
 * to the workspace, and the locations its walks and the placement's configuration name, absolute), each read from
 * the placement given, its configuration read once for both.
 */
export interface ReadPaths {
  readonly laid: readonly HomePath[];
  readonly unlaid: readonly ReadPath[];
}

/**
 * Where a reading lies: under the workspace a request claims or under the user home (the plug-in's default layout
 * puts the harness home there), its path relative to that directory (`.` for the directory itself); or elsewhere, a
 * location the derive reads outside both (an ancestor's instruction file, a file a configuration names), its path
 * absolute. A path the derive reads in two roles is two readings, one per kind.
 */
export type ReadingHome = "workspace" | "user" | "elsewhere";

/** One path a harness's derive reads for a request, by where it lies, with what it reads it as: what a caller laying a placement holds a leftover file against. */
export interface Reading extends ReadPath {
  readonly home: ReadingHome;
}

/** One extra request header the harness sends on every call, as given; a repeated name is one entry per value. */
export type Header = readonly [name: string, value: string];

/**
 * The provider the harness is pointed at: its base URL in the harness dialect's own convention (where `/v1/messages`
 * hangs for the Anthropic dialect, where `/responses` and `/chat/completions` hang for the OpenAI ones; the
 * recorder's origin with the dialect's `base`, or a real provider's as given, path included), the key with the
 * header it goes under, and the extra headers in the list form `Headers` takes. The key reaches the harness through
 * its own knob for that header and is printed by no line.
 */
export interface Endpoint extends Credential {
  readonly url: string;
  readonly headers: readonly Header[];
}

/** What the session writer produced: the id the harness resumes by, and every file it wrote. */
export interface SessionFiles {
  readonly sessionId: string;
  readonly paths: readonly string[];
}

/** A session as ATIF: the document, and the bytes its media parts name by digest. */
export interface SessionDocument {
  readonly trajectory: AtifTrajectory;
  readonly blobs: Blobs;

  /** The versions the store says its rows were written by, each once in the order first seen; none, or absent, for a store that stamps none. */
  readonly writtenBy?: readonly string[];
}

/** What a store knows of a session only after its last row: the document's tail (StreamTail), and the versions its rows say they were written by. */
export interface SessionTail extends StreamTail {
  /** The versions the store says its rows were written by, each once in the order first seen; none, or absent, for a store that stamps none. */
  readonly writtenBy?: readonly string[];
}

/**
 * A session as a store reads it, trajectory by trajectory (AtifStream with the store's tail): the sessions, known
 * up front, then each trajectory with its steps as the store completes them, and the tail once the last ends. The
 * whole document is the fold of one (stream.ts); a store that completes trajectories one at a time streams a
 * session larger than the heap to a file, a store that reads its files whole offers the one-shot stream (streamOf),
 * and every other operation reads the fold.
 */
export interface SessionStream {
  readonly sessions: readonly SessionRecord[];
  readonly trajectories: AsyncGenerator<StreamedTrajectory, SessionTail>;
}

/** What a slot rule reads: the workspace the session claims and the tree holding its files, the harness home and the user home, the model, the day, the budget the harness reports, and the environment the harness starts from. */
export interface SlotInputs {
  readonly workspace: string;
  readonly tree: string;
  readonly home: string;
  readonly userHome: string;

  /** The temp directory the harness has: the sandbox's own inside the fence, the OS temp directory for a derived request. */
  readonly temp: string;

  readonly model: string;

  /** The day as `YYYY-MM-DD`. */
  readonly date: string;

  /** The context budget the harness tells the model, in tokens; absent where the harness states none. */
  readonly tokenBudget?: number;

  /** The environment the harness starts from: the caller's for a derived request, the fence's for a live run. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** A slot's value rule: what the slot stands for, and its value where a request is made, or none where the harness prints none. */
export interface SlotValueRule {
  /** What the slot stands for, quoted by a refusal and kept in a profile as the slot's description. */
  readonly note: string;

  /** The action a caller can take when the rule finds no value. */
  readonly remedy?: string;

  /** The slot's value where a request is made, or none where the harness prints none. */
  value(inputs: SlotInputs): string | undefined;
}

/**
 * A kind of wire content a home owns: the tool definitions (`tools`) and a prompt's listing of them (`listing`), the
 * instruction files (`instructions`), the memory file (`memory`), the skills and agents listings, and a field a
 * settings file drives (`settings`). GAPS.md's `home-owned` row names a harness's declared kinds in these words.
 */
export type HomeOwnedKind =
  "tools" | "listing" | "instructions" | "memory" | "skills" | "agents" | "settings";

/**
 * A kind of wire leaf the launcher's own run decides under a live comparison: the entrypoint a headless flag sets
 * (`entrypoint`). GAPS.md's `launcher-owned` row names a harness's declared kinds in these words.
 */
export type LauncherOwnedKind = "entrypoint";

/**
 * One class of wire content the home owns: its kind, and the wire paths it sits at, each a pattern in the grammar
 * the profile's `unstable_leaves` use, named from the live request's root (`body.tools[*].description`, an index as
 * `*`) and covering the path and everything under it, so `body.tools` covers the list whole and every tool's fields.
 */
export interface HomeOwned {
  readonly owner: "home";
  readonly kind: HomeOwnedKind;
  readonly paths: readonly string[];
}

/**
 * One class of wire leaf the launcher's own run decides under a live comparison: its kind, the string leaves it sits
 * at, each a pattern in the same grammar naming the leaf itself, and the global pattern of the token the launcher's
 * run changes there (`"cc_entrypoint":"<value>"`). A difference held inside that token on both sides is the
 * launcher's; one past it is drift.
 */
export interface LauncherOwned {
  readonly owner: "launcher";
  readonly kind: LauncherOwnedKind;
  readonly paths: readonly string[];
  readonly pattern: RegExp;
}

/** One class of wire content an owner other than the derive decides under a live comparison, by that owner. */
export type Owned = HomeOwned | LauncherOwned;

/**
 * Whether a placement is a default install's: the harness home at the plug-in's own place under the user home, in any
 * spelling, where the harness runs with nothing naming its home.
 */
export function isDefaultLayout(
  placement: Roots,
  homeUnder: (userHome: string) => string,
): boolean {
  return resolve(placement.home) === resolve(homeUnder(placement.userHome));
}

/**
 * Parse a reference in the CLI grammar.
 *
 * @throws {Error} the text is not `<name>[@<version>]`
 */
export function parseHarnessRef(text: string): HarnessRef {
  const groups = REF_GRAMMAR.exec(text)?.groups;
  if (groups?.name === undefined) {
    throw new Error(
      `malformed harness reference ${JSON.stringify(text)}; expected <name>[@<version>]`,
    );
  }

  return groups.version === undefined
    ? { name: groups.name }
    : { name: groups.name, version: groups.version };
}

/** Print a reference in the CLI grammar, the inverse of `parseHarnessRef`. */
export function printHarnessRef(ref: HarnessRef): string {
  return ref.version === undefined ? ref.name : `${ref.name}@${ref.version}`;
}
