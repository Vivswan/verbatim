// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send.
// The reference grammar is here too, because a printed reference names the directory a profile is cached under.

import { join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { difference, omit, pick, trimEnd } from "es-toolkit";
import type { Blobs } from "../../atif/document/blobs.ts";
import { rootTrajectory, UnwritableDocumentError } from "../../atif/document/model.ts";
import {
  type AtifTrajectory,
  type Extensible,
  type ExtensionRecord,
  type Session,
  type SessionRecord,
  type Step,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../atif/document/records.ts";
import { compareTimestamps, isTimestamp, parseTimestamp } from "../../atif/document/util.ts";
import type { SchemaKind } from "../../atif/schema/position.ts";
import { hydrate } from "../../atif/v2/hydrate.ts";
import type { ProbeSuite } from "../../profile/probe/runner/records.ts";
import type {
  Exemplars,
  Profile,
  SlotName,
  SlotSites,
  SlotValues,
  UnstableNamer,
} from "../../profile/store/records.ts";
import type { DialectName, Request } from "../../request/records.ts";
import { messageOf } from "../../shared/error.ts";
import { within } from "../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";
import {
  atOrUnder,
  documentKeys,
  EXTENSIONS,
  type FieldKey,
  fieldPath,
  goneIds,
  HEADER,
  holds,
  isEmptyRecord,
  keysBeforeRemoval,
  META,
  pathOfKeys,
  pathUnder,
  type Removed,
  rootIndex,
  SESSION,
  SESSION_ID,
  SESSIONS,
  STEPS,
  schemaAt,
  strictlyUnder,
  stripFields,
  TRAJECTORIES,
  TRAJECTORY_ID,
  trajectoryKeys,
  valueAt,
} from "./paths.ts";

const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;

declare const BEFORE_COMPACT: unique symbol;

const MAX_PASSES = 100;
/** The reason every writer gives an extension under a namespace verbatim does not write. */
export const OTHER_NAMESPACE = "an extension under a namespace verbatim does not write";
const HEADER_EXTENSION = "no store writes an extension on the document header";
const DOCUMENT_RECORD = "an extension record the store does not read";
const OTHER_SESSION_RECORD =
  "a session record other than the root trajectory's; a store holds the root's session";
const OTHER_SESSION =
  "a session other than the root trajectory's; a store holds the root's session";
const SESSION_FIELD = "a session record's field the writer carries nowhere in the store";
const HARNESS_MARK = "harness";
const HARNESS_MARK_KEYS = ["name", "version"];

/**
 * The header fields the ATIF layer derives on every written file and every read root (the end from the steps,
 * the first step id, the lineage indices): every writer takes them as the store's own, neither refused nor read
 * back as given.
 */
export const OWN_HEADER = [
  "end_time",
  "first_step_id",
  "ancestor_trajectory_ids",
  "child_trajectory_ids",
  "trajectory_depth",
] as const;

/**
 * The header fields the ATIF layer fills from the steps on every file that declares none: a declared value equal
 * to what the next file would say passes, and one that differs is refused. For most stores that is the derivation,
 * since they keep no status or rollup of their own; a store whose kept record settles a status (an end event) gives
 * it to `refuseDerived` through its hook, and the declared value is held to that first.
 */
export const DERIVED_HEADER = ["status", "final_metrics"] as const;

/**
 * Every field of the session record, by what the file does with it: `file` for one the ATIF layer fills from the
 * trajectories that name the session on every file that declares none (their earliest start, their latest end,
 * the rollup of their native steps), held to that derivation as DERIVED_HEADER is, a time by its instant;
 * `store` for one no store has a place for unless its writer names it as carried. A field the Session interface
 * gains is classified here before anything compiles.
 */
const SESSION_FIELD_KINDS = {
  title: "store",
  principal: "store",
  start_time: "file",
  end_time: "file",
  final_metrics: "file",
  tags: "store",
  extensions: "store",
} as const satisfies Record<keyof Session, "file" | "store">;
/** The session record's fields the file derives, held to the derivation. */
export const SESSION_DERIVED = sessionFieldsOf("file");
/** The session record's fields a store carries only where its writer says so, refused by path otherwise. */
export const SESSION_STORE_FIELDS = sessionFieldsOf("store");

/** The keys from a holder to the record the reader kept on it: under verbatim's namespace, every store's one place for it. */
export const RECORD_KEYS: readonly FieldKey[] = [
  "extensions",
  VERBATIM_EXTENSION_NAMESPACE,
  "record",
];

const DERIVED =
  "the file derives it (a header's from its kept end state or its steps, a session's from the trajectories that name it), and this value differs from that derivation";

const ENCODED_NUMBER =
  "a number no store's encoding gives back as given: not finite, a negative zero, or an integer past 2^53 - 1";

const NOTHING_LEFT = "none of it would stand, so it goes whole";

/** Why an empty payload under a namespace is refused: a namespace holds a record or nothing, never a map with no key. */
export const EMPTY_NAMESPACE =
  "an empty payload under the namespace, which no reader gives back: a namespace holds a record or nothing";

/** Why a payload under a namespace that is no record is refused: a namespace holds a record or nothing. */
export const NON_RECORD_NAMESPACE =
  "a payload under the namespace that is no record, which no reader gives back: a namespace holds a record or nothing";

/** Why verbatim's payload is refused at a holder the reader writes nothing under: it would be dropped in silence. */
export const UNWRITTEN_NAMESPACE =
  "a payload under verbatim's namespace on a record the reader writes nothing under, which no write would keep";

/** Why an empty extensions map at the document's own records is refused: no store carries one, no reader gives one back. */
export const EMPTY_EXTENSIONS =
  "an empty extensions map, which no store carries and no reader gives back; a map with no namespace is absence";

const ENCODED_TEXT =
  "a string that is not well formed (a lone surrogate), which no encoding gives back as given";

/**
 * Why a trajectory id holding a lone surrogate is refused by a store that hashes it (uuid v5 to a session or
 * thread id when it is no UUID), keys a session by it, or spells it into a file name: none gives such an id back.
 * A store that mints an id in its place never asks.
 */
export const UNSPELLED_ID =
  "the id is not well formed (a lone surrogate), and the store hashes it or spells it as a name, neither of which gives it back";

// The fraction digits a store's count of a time keeps.
const COUNT_DIGITS: Readonly<Record<TimeCount, number>> = { milliseconds: 3, nanoseconds: 9 };

// The last year an RFC 3339 text spells, so the last a count's reader gives back as text.
const LAST_SPELLED_YEAR = 9999;

/**
 * The input tokens the recorder reports in the last reply before a compact step, held against the context limit
 * the plug-in's env configures by the one of `underLimit`, `pastLimit`, and `unlimited` that fits how the harness
 * compacts; no other source makes one, so a usage the harness would compact on inside the turn is unrepresentable.
 */
export type TokensBeforeCompact = number & { readonly [BEFORE_COMPACT]: true };

// The session record's fields of one kind in SESSION_FIELD_KINDS, by name.
type SessionFieldOf<K> = {
  [P in keyof typeof SESSION_FIELD_KINDS]: (typeof SESSION_FIELD_KINDS)[P] extends K ? P : never;
}[keyof typeof SESSION_FIELD_KINDS];

/** One of the session record's fields a store may carry. */
export type SessionStoreField = (typeof SESSION_STORE_FIELDS)[number];

/** A plug-in's walk: every field of the document its store has no place for, each by its path. */
export type Walk = (document: AtifTrajectory) => UnsupportedField[];

/**
 * A plug-in's walk over the document bound for `target`, with the blobs and the placement its rules read: one
 * raw pass, its paths as the walk spells them; `refusalOf` folds each pass (foldEmptied) and repeats it on the
 * document less what it named, so the writer's refusal is the passes' fixed point.
 */
export type SessionWalk = (document: SessionDocument, target: SessionTarget) => UnsupportedField[];

/** What a store counts a time in, where it keeps one as an epoch count: an integer column, a protobuf timestamp. */
export type TimeCount = "milliseconds" | "nanoseconds";

/**
 * What a store's encoding keeps of a string: JSON read back by a JavaScript parser keeps a lone surrogate as its
 * escape (`any`); a UTF-8 column, a protobuf string, or JSON read by another language does not (`wellFormed`).
 * And of a time: the RFC 3339 text as written (`text`), or an epoch count, which gives back no finer fraction, no
 * leap second, and no UTC year outside 0000 to 9999.
 */
export interface EncodingLimits {
  readonly strings: "any" | "wellFormed";
  readonly times: "text" | TimeCount;
}

/** How a leaf walk spells a field's keys as a path of the grammar. */
export type Spell = (keys: readonly FieldKey[]) => string;

/** Whether a leaf walk leaves a field alone: its path, or an ancestor's, is already named. */
export type Skip = (keys: readonly FieldKey[]) => boolean;

/**
 * Where a leaf walk starts: at the document's own records (`document`), where an empty extensions map is a value
 * no store carries; or at a retained record or another payload (`payload`), the store's own replay data, where
 * every value is data and only the encoding is judged.
 */
export type LeafRoot = "document" | "payload";

/** One leaf walk: what it passes over, how it spells a path, the store's encoding, and where it starts. */
export interface LeafWalk {
  readonly skip: Skip;
  readonly spell: Spell;
  readonly limits: EncodingLimits;
  readonly root: LeafRoot;
}

/** A field the store has no place for: its path in the grammar above, and why the store cannot carry it. */
export interface UnsupportedField {
  readonly path: string;
  readonly why: string;
}

// One reason of a fold: the keys under the folded field it was named at (none at the field itself), and why.
interface FoldReason {
  readonly at: readonly FieldKey[];
  readonly why: string;
}

// A field as the fold carries it: its keys, whether a container took its children's place, the reasons named at
// the field itself, and the reasons folded in from beneath it, kept apart so its own come first.
interface Folding {
  readonly keys: readonly FieldKey[];
  readonly whole: boolean;
  readonly own: readonly FoldReason[];
  readonly under: readonly FoldReason[];
}

/** A harness as the CLI names it, `<name>[@<version>]`; no version means the installed binary's version. */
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
 * config directory, or the home its default store hangs from), and the workspace it claims as its cwd.
 */
export interface SessionTarget {
  readonly home: string;
  readonly workspace: string;
}

/** The profiles under the model strings a store's writer names from the document it admitted, by string. */
export type RecordedProfiles = ReadonlyMap<string, Profile>;

/** The read of `RecordedProfiles` under the model strings a store's writer names, bound by the caller to its store and cache; a store composing no request index never asks. */
export type ProfilesUnder = (models: readonly string[]) => Promise<RecordedProfiles>;

/**
 * The three roots a run has: the session's home and workspace, and the OS home the harness reads by `HOME` (its
 * `~/...` paths). A harness whose default store hangs from `HOME` has one directory under both names; neither ever
 * stands in for the other.
 */
export interface Roots extends SessionTarget {
  readonly osHome: string;
}

/**
 * The roots, and `tree`, the directory on this host holding the workspace's files: the workspace itself, or the
 * laid tree a fenced run shows at the workspace, which the harness then has as its cwd. A derive reads the files
 * under `tree` and names them under `workspace`, as the harness does; a launcher, inside the fence, has them at
 * the workspace and takes the roots alone.
 */
export interface Placement extends Roots {
  readonly tree: string;
}

/** A root a placement lays files under: one of the two homes, or the workspace, whose files are the tree's. */
export type PlacementRoot = keyof Roots;

/** A path under one root of a placement, relative to it: a file, or a directory read whole. */
export interface PlacementPath {
  readonly root: PlacementRoot;
  readonly path: string;
}

/**
 * The path the harness names for `path`: one of the tree's files is named under the workspace, where the run shows
 * the tree; any other path as it is. A file under a home that sits inside the tree is the home's, not the tree's,
 * since the homes are laid apart from it.
 */
export function claimedPath(placement: Placement, path: string): string {
  const { tree, workspace } = placement;
  if (!within(tree, path)) return path;

  const homes = [placement.home, placement.osHome];
  if (homes.some((home) => home !== tree && within(tree, home) && within(home, path))) return path;

  const under = relative(tree, path);
  if (under === "") return workspace;

  return workspace.endsWith(sep) ? `${workspace}${under}` : `${workspace}${sep}${under}`;
}

/**
 * The path on this host holding what the harness names at `named`: one spelled under the workspace's recorded
 * spelling is the tree's (a trailing separator on the workspace changes nothing; a `..` in it is kept as spelled,
 * never collapsed ahead of the links the kernel would follow); any other path as it is, a path under a home that
 * sits inside the workspace included, since the homes are laid apart from the tree and named by their own paths.
 * The inverse of `claimedPath`.
 */
export function laidPath(placement: Placement, named: string): string {
  const { tree, workspace } = placement;
  const root = trimEnd(workspace, sep) || sep;
  if (!within(root, named)) return named;

  const homes = [placement.home, placement.osHome];
  if (homes.some((home) => home !== root && within(root, home) && within(home, named)))
    return named;

  const under = relative(root, named);

  return under === "" ? tree : join(tree, under);
}

/** A root a plug-in names a path under: one of the placement's two homes, never the workspace, which is laid whole. */
export type HomeRoot = "home" | "osHome";

/**
 * A path under one of the placement's homes, relative to it: a file, or a directory read whole; what a plug-in lists.
 * `at` is where the entry sits under its root in another placement, for the one kind of entry that moves with the
 * placement (a memory file under the workspace's slug); absent, the same path in every placement.
 */
export interface HomePath extends PlacementPath {
  readonly root: HomeRoot;
  at?(placement: Placement): string;
}

/**
 * One of a harness's built-in provider identities: its id as the harness's configuration and session store spell
 * it, and where the harness compacts under it: through a model turn the recorder answers (`local`), or through a
 * provider route the recorder does not serve (`remote`), so the probe passes the compact step over there and the
 * profile holds no compaction body.
 */
export interface HarnessProvider {
  readonly id: string;
  readonly compaction: "local" | "remote";
}

/**
 * What the harness's environment must point at: the recorder's URL and the model id to ask for, the id of the
 * thread the turn resumes, for a launcher whose configuration follows the thread's own record, and the provider
 * identity a thread not yet written starts under.
 */
export interface EnvInput extends Roots {
  readonly recorderUrl: string;
  readonly model: string;
  readonly sessionId: string;

  /** The harness's own provider identity the run goes under where the thread is not yet written, one of the plug-in's `providers`; absent, the launcher's own. */
  readonly provider?: string;
}

/** A session to continue with one more user text, through the binary named. */
export interface ResumeInput extends Roots {
  readonly binary: Binary;
  readonly sessionId: string;
  readonly text: string;
}

/** A session to compact, through the binary named. */
export interface CompactInput extends Roots {
  readonly binary: Binary;
  readonly sessionId: string;
}

/** What the session writer produced: the id the harness resumes by, and every file it wrote. */
export interface SessionFiles {
  readonly sessionId: string;
  readonly paths: readonly string[];
}

/**
 * How a harness is started: found or fetched at a version, its home placed under the OS home and seeded, its
 * environment set, then resumed or compacted. A `latest` reference is settled through `latest` into a version
 * before `fetch` is asked, which takes a version alone. The caller owns `into` and its removal, and `fetch` writes
 * the binary under it. The caller then passes the installed or the fetched binary to `resume` and `compact`.
 */
export interface Launch {
  /** The installed binary and the version it reports, or nothing when none is installed. */
  binary(): Promise<Binary | undefined>;

  /** The version the harness's distribution names as its latest (npm's tag, a vendor's manifest), read from where `fetch` fetches: what the reference `latest` means. */
  latest(): Promise<string>;

  /** The binary of `version` fetched under `into`. */
  fetch(version: string, into: string): Promise<Binary>;

  /** The harness home the harness lays out under an OS home when nothing else names one: its own default. */
  homeUnder(osHome: string): string;

  /** Whatever the harness needs in a home before its first run, fetched before the fence closes. */
  seed(home: string): Promise<void>;

  /** The environment that points the harness at the recorder and the model, and confines it to the placement's homes. */
  env(input: EnvInput): Promise<Record<string, string>>;

  /** Continues the session under `sessionId`, or starts one under that id when the home holds none. */
  resume(input: ResumeInput): Promise<void>;

  /** Compacts the session under `sessionId` the way the harness itself does. */
  compact(input: CompactInput): Promise<void>;

  /**
   * The input tokens the recorder reports in the last reply before a compact step, so that `compact` draws exactly
   * the harness's one compaction: `pastLimit` for a harness whose compaction fires on overflow at the next turn,
   * `underLimit` for one compacted through its own command or route under a limit `env` configures, `unlimited`
   * for one compacted through its own command with no limit configured.
   */
  readonly tokensBeforeCompact: TokensBeforeCompact;
}

/** A session as ATIF: the document, and the bytes its media parts name by digest. */
export interface SessionDocument {
  readonly trajectory: AtifTrajectory;
  readonly blobs: Blobs;

  /** The versions the store says its rows were written by, each once in the order first seen; none, or absent, for a store that stamps none. */
  readonly writtenBy?: readonly string[];
}

/**
 * The harness's session store. The core names a session by its id alone and never opens, parses, or tests a path
 * of the store: the plug-in mints the id in its own grammar, reads the session or says there is none yet, and
 * names the files that make one up.
 */
export interface SessionStore {
  /** A new session id in this store's grammar, which `resume` starts a session under. */
  mint(): string;

  /**
   * The id of the session a home means when none is named: what the harness resumes when told nothing.
   *
   * @throws {Error} the home holds no session, or the store's rule cannot pick one among several
   */
  pick(home: string): string;

  /**
   * The session under `home` with `id`, or `undefined` when the harness has not written it yet: no store, or no
   * session of that id in it. A store or a session that is there and cannot be read is a thrown error.
   */
  read(home: string, id: string): Promise<SessionDocument | undefined>;

  /** The files under `home` that hold the session with `id`, as they are now; none when it is not written yet. */
  files(home: string, id: string): readonly string[];

  /**
   * Lays a session file the harness itself wrote at `file` into `home`, where `read`, `pick`, and the harness's own
   * resume find it, with what belongs to the session beside the file (a folder of subagents, a brain mirror, a
   * database's sidecars and blobs); nothing already under `home` is overwritten.
   *
   * @throws {Error} the file is no session file this store lays, by its name or its first lines, or its place is taken
   */
  lay(file: string, home: string): Promise<void>;

  /** One pass of this store's walk: every field of the document it has no place for, by path, from which `write` builds its refusal. */
  walk: SessionWalk;

  /**
   * Admits the document for `write` under `target` with the profile's exemplars, or throws what `write` throws
   * before it creates anything: its refusal, every field at once, or the document no drop makes writable. `write`
   * runs it first, and `reduceSession` runs it alone, so a derived request learns the document as written with
   * nothing on disk.
   */
  admit(document: SessionDocument, profile: Profile, target: SessionTarget): void;

  /**
   * Writes the document as a session under `placement.home` claiming `placement.workspace`, cloning the profile's
   * exemplars, a writer that inspects the workspace's files reading them under `placement.tree`; `profilesUnder` reads the profile under each model string the store's records say a request went out
   * under, asked once the document is admitted, so a store composing the document's request index composes each
   * request under the string it records.
   */
  write(
    document: SessionDocument,
    profile: Profile,
    placement: Placement,
    profilesUnder: ProfilesUnder,
  ): Promise<SessionFiles>;

  /**
   * Reads the probe's own session files and returns one record of each kind the writer clones, identity fields
   * blanked. The build stores the result under `Profile.exemplars`.
   */
  exemplars(files: SessionFiles): Promise<Exemplars>;
}

/** What a slot rule reads: the workspace the session claims and the tree holding its files, the harness home and the OS home, the model, the day, the budget the harness reports, and the environment the harness starts from. */
export interface SlotInputs {
  readonly workspace: string;
  readonly tree: string;
  readonly home: string;
  readonly osHome: string;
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
  readonly note: string;
  value(inputs: SlotInputs): string | undefined;
}

/**
 * One harness plug-in; `name` is the CLI's name for it and its folder under `src/harnesses/`, `verifiedVersion` the
 * harness version its shapes were measured at, which a session it reads need not match.
 */
export interface Harness {
  readonly name: string;
  readonly verifiedVersion: string;
  readonly dialect: DialectName;
  readonly launch: Launch;
  readonly session: SessionStore;
  readonly probe: readonly ProbeSuite[];

  /**
   * The harness's built-in provider identities under which it sends another request shape than under the launcher's
   * own: a profile is built under each on first use, and a trajectory whose agent names one is served from that
   * profile. Absent where the harness sends one shape whatever the provider.
   */
  readonly providers?: readonly HarnessProvider[];

  /**
   * The slots this harness prints in a request: what the finder marks at the sites `slotSite` declares and a request
   * fills. A slot outside the list is marked nowhere, so a word of its prose that spells the value (`false` in a
   * tool's description) stays a word, and a profile that marks it is refused at fill; a name slot's value the build
   * finds outside the declared sites, listed or not, is reported as an `undeclared-site` row.
   */
  readonly slots: readonly SlotName[];

  /**
   * The paths under the placement's two homes this harness reads for a request, each a file or a directory read
   * whole: the names it knows by rule, and the files the home's own configuration names relative to itself, read
   * from the placement given. What a live run lays into the sandbox from a caller's homes (each entry at `at` of
   * the sandbox's placement, else at its own path) and what `deriveRequest` reads, so nothing else under a home is
   * ever opened. The workspace is the session's cwd and is laid whole.
   *
   * @throws {Error} the configuration names a relative path that walks out of its home, which the sandbox lays nothing of
   */
  placementPaths(placement: Placement): readonly HomePath[];

  /**
   * Where and how this harness prints a declared slot's canonical value: the text as it spells it (a date as
   * `Sun Dec 27 2026`, a git state as `yes`), what it prints just before it (`Is directory a git repo: `), or the
   * wire leaf it fills with it (`model`); a second spelling (a workspace as its folder slug) is one more site under
   * a `form`. The finder marks each spelling at its sites alone and the derive fills with it. A path slot's site may
   * be bare (empty `before`, no `at`), since a path is printed wherever it is referred to and the build's paths are
   * the sandbox's own; a name or word slot's bare site is refused, since a value equal to a literal the request
   * carries (a model string spelling a tag name or an item type) would mark the literal away.
   */
  slotSite(name: SlotName, value: string): SlotSites;

  /**
   * This harness's own reading of a declared slot whose value the shared rule (src/profile/measure/slots.ts) names
   * another way: the rule's note and value in place of the shared one's, the slot's kind kept. The note is the
   * reading's identity: the probe digest covers it and not the function, so a changed reader carries a changed note,
   * which rebuilds a stored profile on first use; a rule for a slot outside `slots` is refused there.
   */
  readonly slotRules?: Readonly<Partial<Record<SlotName, SlotValueRule>>>;

  /**
   * What varies in a prompt or message text where the two probe runs disagreed: the span of the first run's text
   * the harness's own grammar owns around the variation (the whole timestamp or id, where the word diff cut out a
   * fragment such as the seconds of a clock) and its kind in the words of this harness's GAPS.md unstable rows
   * (`session-id`, `message-id`, `timestamp`). Both runs' texts come with their spans, so text that grew inside a
   * token is told from text inserted beside one. `spanNamer` builds this from a rule list. Nothing for a variation
   * no grammar holds on both sides: in the cloned prompt that fails the build, since a variation no one can name is
   * a finding and not a profile row; in a wire leaf the derivation recomputes it is left to the comparison.
   */
  readonly unstableSpan: UnstableNamer;

  /**
   * The request the harness would send at `turn`. The placement files (an AGENTS.md or CLAUDE.md, memory, skills)
   * are read from `placement` by the plug-in's own rules, each from the root the harness reads it under; the sandbox
   * and the CLI pass those directories. `slots`
   * holds the values the caller fixes (the CLI's `--date` and `--model`); the plug-in fills every other slot by its
   * rule, and `date` defaults to today's local date when absent. The derive reads an image's bytes from
   * `document.blobs` by digest, since the wire carries them inline.
   */
  deriveRequest(
    document: SessionDocument,
    profile: Profile,
    turn: Turn,
    placement: Placement,
    slots: SlotValues,
  ): Request;
}

/**
 * Whether a placement is a default install's: the harness home at the plug-in's own place under the OS home, in any
 * spelling, where the harness runs with nothing naming its home.
 */
// The session record's fields SESSION_FIELD_KINDS puts under `kind`, in the table's order; a function declaration,
// so the two lists above read it before it is reached.
function sessionFieldsOf<K extends "file" | "store">(kind: K): readonly SessionFieldOf<K>[] {
  return Object.entries(SESSION_FIELD_KINDS).flatMap(([field, own]) =>
    own === kind ? [field as SessionFieldOf<K>] : [],
  );
}

export function isDefaultLayout(placement: Roots, homeUnder: (osHome: string) => string): boolean {
  return resolve(placement.home) === resolve(homeUnder(placement.osHome));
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

/**
 * The verified version as every refusal and notice names it, a reference the caller can name next: `the verified
 * version is <name>@<version>`. A caller who read it never opens GAPS.md for the version.
 */
export function verifiedClause(plugin: Pick<Harness, "name" | "verifiedVersion">): string {
  return `the verified version is ${printHarnessRef({ name: plugin.name, version: plugin.verifiedVersion })}`;
}

/** `verifiedClause` for a line about `version` when it is another than the verified one; nothing at the verified version, which the line names already. */
export function verifiedClauseFor(
  plugin: Pick<Harness, "name" | "verifiedVersion">,
  version: string,
): string | undefined {
  return version === plugin.verifiedVersion ? undefined : verifiedClause(plugin);
}

/**
 * The version a reference naming none means: the installed binary's.
 *
 * @throws {Error} no binary is installed, naming the `<name>@<version>` form to use instead and the verified version
 */
export function installedVersion(
  plugin: Pick<Harness, "name" | "verifiedVersion">,
  installed: Binary | undefined,
): string {
  if (installed === undefined) {
    throw new Error(
      `no installed ${plugin.name} binary; name a version as ${plugin.name}@<version>; ${verifiedClause(plugin)}`,
    );
  }

  return installed.version;
}

/**
 * The clause a store's refusal and the version notice end with: the version the store says the rows were written
 * by, where it says one, and the version the plug-in is verified at, always: `written by 1.2.0; this plug-in is
 * verified at 1.3.0`.
 */
export function verifiedAt(verified: string, writtenBy?: string): string {
  const clause = `this plug-in is verified at ${verified}`;

  return writtenBy === undefined ? clause : `written by ${writtenBy}; ${clause}`;
}

/**
 * The one line naming the versions a read session's store says but the plug-in's verified one, in the store's
 * order, or nothing when it says no other: `<name> session written by 1.2.0; this plug-in is verified at 1.3.0`.
 */
export function versionNotice(plugin: Harness, document: SessionDocument): string | undefined {
  const others = (document.writtenBy ?? []).filter((version) => version !== plugin.verifiedVersion);
  if (others.length === 0) return undefined;

  return `${plugin.name} session ${verifiedAt(plugin.verifiedVersion, others.join(", "))}`;
}

function wholeTokens(tokens: number): TokensBeforeCompact {
  if (!Number.isInteger(tokens) || tokens <= 0) {
    throw new Error(`a reply reports a positive whole number of input tokens, not ${tokens}`);
  }

  return tokens as TokensBeforeCompact;
}

/**
 * The reply before a compaction for a harness compacted through its own command or route under the context limit
 * its env configures: under the limit, so the harness does not compact inside the turn and `compact` draws the one
 * compaction.
 *
 * @throws {Error} `tokens` is at or past `limit`, or not a positive whole number
 */
export function underLimit(tokens: number, limit: number): TokensBeforeCompact {
  if (tokens >= limit) {
    throw new Error(
      `the reply before a compaction reports ${tokens} input tokens against a context limit of ${limit}; a harness compacted through its own command needs it under the limit, or it compacts inside the turn`,
    );
  }

  return wholeTokens(tokens);
}

/**
 * The reply before a compaction for a harness whose compaction fires on overflow at the next turn: past the limit
 * its env configures, so the compact turn's first call is the compaction.
 *
 * @throws {Error} `tokens` is at or under `limit`, or not a positive whole number
 */
export function pastLimit(tokens: number, limit: number): TokensBeforeCompact {
  if (tokens <= limit) {
    throw new Error(
      `the reply before a compaction reports ${tokens} input tokens against a context limit of ${limit}; a harness compacted on overflow needs it past the limit, or the compact turn draws no compaction`,
    );
  }

  return wholeTokens(tokens);
}

/**
 * The reply before a compaction for a harness compacted through its own command whose env configures no context
 * limit: any reply does.
 *
 * @throws {Error} `tokens` is not a positive whole number
 */
export function unlimited(tokens: number): TokensBeforeCompact {
  return wholeTokens(tokens);
}

// One entry per path: a path a writer names twice (two rules meeting at one part) carries both reasons, so a
// list that drops by path drops each once.
function byPath(fields: readonly UnsupportedField[]): UnsupportedField[] {
  const reasons = new Map<string, string[]>();
  for (const { path, why } of fields) {
    const own = reasons.get(path) ?? [];
    if (!own.includes(why)) own.push(why);
    reasons.set(path, own);
  }

  return [...reasons].map(([path, why]) => ({ path, why: why.join("; ") }));
}

/**
 * The refusal every writer gives before it creates anything: the harness, and every such field at once, one entry
 * per path with every reason the writer gave it.
 */
export class UnsupportedFieldsError extends Error {
  readonly harness: string;
  readonly fields: readonly UnsupportedField[];
  readonly of: string;

  constructor(harness: string, fields: readonly UnsupportedField[], of = "the trajectory") {
    const unique = byPath(fields);
    const count = unique.length === 1 ? "one field" : `${unique.length} fields`;
    super(
      [
        `${harness} has no place for ${count} of ${of}:`,
        ...unique.map((field) => `  ${field.path}: ${field.why}`),
      ].join("\n"),
    );
    this.name = "UnsupportedFieldsError";
    this.harness = harness;
    this.fields = unique;
    this.of = of;
  }

  /** Every refused path, in the order the writer named them. */
  get paths(): string[] {
    return this.fields.map((field) => field.path);
  }
}

/** Name a field the store has no place for, at `keys`, with the reason. */
export function refuseField(out: UnsupportedField[], keys: readonly FieldKey[], why: string): void {
  out.push({ path: fieldPath(...keys), why });
}

/** Name every key of `record` outside `kept`, each under `at`, with the one reason. */
export function refuseKeys(
  out: UnsupportedField[],
  record: object,
  kept: readonly string[],
  at: readonly FieldKey[],
  why: string,
): void {
  for (const key of difference(Object.keys(record), kept)) refuseField(out, [...at, key], why);
}

/** A record that may carry an `extensions` map: every ATIF record, and a plug-in's own view of one. */
export interface NamespaceOwner {
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/**
 * A plug-in's words for verbatim's namespace on a record: why a key past what the reader wrote there goes, and,
 * where the plug-in names them, why the payload goes whole where the reader writes nothing there (`unwritten`)
 * and where it is no record (`shapeless`); a case without a word is another rule's.
 */
export interface NamespaceWords {
  readonly key: string;
  readonly unwritten?: string;
  readonly shapeless?: string;
}

/**
 * Verbatim's namespace on a record holds what the reader wrote there and nothing else, since the writer reads the
 * written keys alone and the rest would vanish without a word: a key past `written` goes by its path; where the
 * reader writes nothing there the payload goes whole, and so does a payload that is no record, each by the
 * plug-in's word for it where it gives one.
 */
export function refuseNamespaceKeys(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  written: readonly string[],
  words: NamespaceWords,
): void {
  const extensions = owner.extensions;
  if (!isJsonObject(extensions) || !Object.hasOwn(extensions, VERBATIM_EXTENSION_NAMESPACE)) return;

  const payload = extensions[VERBATIM_EXTENSION_NAMESPACE];
  const here = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  if (words.unwritten !== undefined && written.length === 0) {
    refuseField(out, here, words.unwritten);
    return;
  }
  if (!isJsonObject(payload)) {
    if (words.shapeless !== undefined) refuseField(out, here, words.shapeless);
    return;
  }
  refuseKeys(out, payload, written, here, words.key);
}

/** A plug-in's words for a mark the reader writes with a value of its own: the mark off that value (`shape` for one that is no record, `value` otherwise) goes whole, a key past the value's by its path. */
export interface MarkWords {
  readonly value: string;
  readonly shape?: string;
  readonly key: string;
}

/** A mark's value as a record, with its path; nothing where the owner carries no such mark, or where the value is no record, which is refused whole. */
interface MarkValue {
  readonly value: JsonObject;
  readonly here: readonly FieldKey[];
}

function markValue(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  words: MarkWords,
): MarkValue | undefined {
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (!isJsonObject(payload) || !Object.hasOwn(payload, name)) return undefined;

  const value = payload[name];
  const here = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, name];
  if (!isJsonObject(value)) {
    refuseField(out, here, words.shape ?? words.value);
    return undefined;
  }

  return { value, here };
}

/**
 * A mark under verbatim's namespace that the reader writes with a value of its own (a header's harness, a block's
 * injected kind): the reader gives its own back either way, so a value naming the reader's keys with a key beside
 * goes by that key, and any other value whole.
 */
export function checkMark(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  own: JsonObject,
  words: MarkWords,
): void {
  const mark = markValue(out, owner, at, name, words);
  if (mark === undefined) return;

  if (Object.keys(own).some((key) => !isDeepStrictEqual(mark.value[key], own[key]))) {
    refuseField(out, mark.here, words.value);
    return;
  }
  refuseKeys(out, mark.value, Object.keys(own), mark.here, words.key);
}

/**
 * The header's harness mark as a reader whose store stamps its rows writes it: the plug-in's name and the version
 * the rows say, any string. Another name, or no version string, is no reader's record and goes whole; a key beside
 * the two goes by its path.
 */
export function checkHarnessMark(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  words: MarkWords,
): void {
  const mark = markValue(out, owner, at, HARNESS_MARK, words);
  if (mark === undefined) return;

  if (mark.value.name !== name || typeof mark.value.version !== "string") {
    refuseField(out, mark.here, words.value);
    return;
  }
  refuseKeys(out, mark.value, HARNESS_MARK_KEYS, mark.here, words.key);
}

/**
 * Whether nothing of `record` would be carried, so the record goes whole: every key outside `kept`, and an
 * extensions map without verbatim's own namespace, which is the one a writer keeps; an empty record, which no
 * store writes and no reader gives back.
 */
export function allRefused(record: object, kept: readonly string[]): boolean {
  const ownNamespace = (record as Extensible).extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return Object.keys(record).every((key) =>
    key === "extensions" ? ownNamespace === undefined : !kept.includes(key),
  );
}

/** Name every extension of `owner` under a namespace but verbatim's own, each under `at`. */
export function refuseNamespaces(
  out: UnsupportedField[],
  owner: Extensible,
  at: readonly FieldKey[],
): void {
  for (const namespace of Object.keys(owner.extensions ?? {})) {
    if (namespace !== VERBATIM_EXTENSION_NAMESPACE) {
      refuseField(out, [...at, "extensions", namespace], OTHER_NAMESPACE);
    }
  }
}

/**
 * The write failed after the refused fields were dropped: what was dropped, the failure as `cause`, and the message
 * the caller reads, the cause's own or, for a second refusal, the writer's defect spelled out.
 */
export class WriteAfterDropError extends Error {
  readonly dropped: readonly UnsupportedField[];

  constructor(dropped: readonly UnsupportedField[], cause: unknown, message: string) {
    super(message, { cause });
    this.name = "WriteAfterDropError";
    this.dropped = dropped;
  }
}

/**
 * The fields a write dropped before an error, read off the error: WriteAfterDropError carries its own, `withDropped`
 * puts them on any other error raised after the drop, and an error carrying none gives none.
 */
export function droppedBefore(error: unknown): readonly UnsupportedField[] {
  return error instanceof Error && "dropped" in error && Array.isArray(error.dropped)
    ? (error.dropped as readonly UnsupportedField[])
    : [];
}

/**
 * The error with the fields a write dropped before it on it, as WriteAfterDropError carries its own, so a caller
 * lists the drop before the failure: an Error carrying none yet takes them; one that already does, a value that is
 * no Error, and an empty drop leave it as given.
 */
export function withDropped(error: unknown, dropped: readonly UnsupportedField[]): unknown {
  if (dropped.length === 0 || !(error instanceof Error) || "dropped" in error) return error;

  return Object.assign(error, { dropped });
}

/**
 * What the store makes of the document less its writer's refusal: the document as the store writes it, the fields
 * dropped, and the element each list lost, which `keysBeforeRemoval` reads a path on the document as written back
 * through.
 */
export interface Reduced {
  readonly document: SessionDocument;
  readonly dropped: readonly UnsupportedField[];
  readonly removed: Removed;
}

/** What a write less the writer's refusal came to: the reduction, and the files written. */
export interface DroppedWrite extends Reduced {
  readonly written: SessionFiles;
}

/** A reduction and what the attempt on its document gave: nothing for an admission, the files for a write. */
interface Attempted<T> extends Reduced {
  readonly outcome: T;
}

// The document as the store takes it whole: nothing dropped, nothing removed.
function whole(document: SessionDocument): Reduced {
  return { document, dropped: [], removed: new Map() };
}

/**
 * `attempt` on the document whole, else less exactly the paths its refusal named, the one drop `to` and `request`
 * take with `--drop-unsupported` and the build shares; the store's admission and its write refuse alike, so either
 * is the attempt.
 *
 * @throws {Error} the writer's defect: a refusal naming a path the document does not hold, before any drop
 * @throws {WriteAfterDropError} the attempt less the dropped fields failed, a second refusal as the writer's defect
 * @throws whatever else the first attempt throws, as it throws it
 */
async function lessRefused<T>(
  plugin: Pick<Harness, "name">,
  document: SessionDocument,
  attempt: (document: SessionDocument) => Promise<T>,
): Promise<Attempted<T>> {
  let refusal: UnsupportedFieldsError;
  try {
    return { ...whole(document), outcome: await attempt(document) };
  } catch (error) {
    if (!(error instanceof UnsupportedFieldsError)) throw error;
    refusal = error;
  }

  const absent = refusal.paths.filter(
    (path) => !holds(document.trajectory, documentKeys(document.trajectory, path)),
  );
  if (absent.length > 0) {
    throw new Error(
      `the ${plugin.name} writer refused ${absent.join(", ")}, which the document does not hold, a defect of that writer`,
    );
  }

  const { document: trajectory, removed } = stripFields(document.trajectory, refusal.paths);
  const reduced = { ...document, trajectory };
  try {
    return { document: reduced, dropped: refusal.fields, removed, outcome: await attempt(reduced) };
  } catch (error) {
    const message =
      error instanceof UnsupportedFieldsError
        ? `the ${plugin.name} writer refused again after dropping what it named, which is a defect of that writer: ${error.paths.join(", ")}`
        : messageOf(error);
    throw new WriteAfterDropError(refusal.fields, error, message);
  }
}

/**
 * The document as `to` would write it under the same profile, nothing written: the store's admission, or with `drop`
 * the fields it refused dropped first through the one drop `writeSession` takes, so a derived `request` reads the
 * document the written session would hold and refuses, drops, and names an unwritable document as `to` does.
 *
 * @throws {UnsupportedFieldsError} the store refused and dropping was not asked for
 * @throws {UnwritableDocumentError} no drop makes the document writable for the store
 * @throws as `writeLessRefused` otherwise
 */
export async function reduceSession(
  plugin: Pick<Harness, "name" | "session">,
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
  drop: boolean,
): Promise<Reduced> {
  const admit = async (reduced: SessionDocument) => plugin.session.admit(reduced, profile, target);
  if (!drop) {
    await admit(document);

    return whole(document);
  }

  const { outcome: _admitted, ...reduced } = await lessRefused(plugin, document, admit);

  return reduced;
}

/**
 * Write the document through the store less what its writer refuses: whole when the writer takes it, else less
 * exactly the paths the refusal named, through the one drop.
 *
 * @throws as `lessRefused`
 */
export async function writeLessRefused(
  plugin: Pick<Harness, "name" | "session">,
  document: SessionDocument,
  profile: Profile,
  placement: Placement,
  profilesUnder: ProfilesUnder,
): Promise<DroppedWrite> {
  const { outcome: written, ...reduced } = await lessRefused(plugin, document, (reduced) =>
    plugin.session.write(reduced, profile, placement, profilesUnder),
  );

  return { ...reduced, written };
}

/**
 * The session written as `to` writes it, the one rule `to` and `request` share: the writer's own refusal, or with
 * `drop` the fields it refused dropped first, through `writeLessRefused`.
 *
 * @throws {UnsupportedFieldsError} the writer refused and dropping was not asked for; nothing is written
 * @throws as `writeLessRefused` otherwise
 */
export async function writeSession(
  plugin: Pick<Harness, "name" | "session">,
  document: SessionDocument,
  profile: Profile,
  placement: Placement,
  profilesUnder: ProfilesUnder,
  drop: boolean,
): Promise<DroppedWrite> {
  if (drop) return writeLessRefused(plugin, document, profile, placement, profilesUnder);

  const written = await plugin.session.write(document, profile, placement, profilesUnder);

  return { ...whole(document), written };
}

// The document as the ATIF layer derives it from the steps and the lineage alone: each header less the layer's own
// and derived fields (a declared start_time stays, as hydrate keeps one on every write and the rollup's duration
// counts from it), each session record less its derived fields, hydrated. Every record the store keeps comes back
// in the root's session, so each child is read in it here, whatever session it named.
function derivedDocument(document: AtifTrajectory): AtifTrajectory {
  const filled = [...OWN_HEADER, ...DERIVED_HEADER];
  const root = rootTrajectory(document);

  return hydrate({
    ...document,
    sessions: document.sessions.map((record) => ({
      ...record,
      session: omit(record.session, SESSION_DERIVED),
    })),
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      session_id: root.session_id,
      trajectory: omit(entry.trajectory, filled),
    })),
  });
}

// Whether a declared value is the derived one: a time by its instant (a respelled equal instant is no other
// value), anything else as given.
function derivedAlike(declared: unknown, derived: unknown): boolean {
  const times =
    typeof declared === "string" &&
    typeof derived === "string" &&
    isTimestamp(declared) &&
    isTimestamp(derived);

  return times ? compareTimestamps(declared, derived) === 0 : isDeepStrictEqual(declared, derived);
}

/** Name the field at `keys` whole for `why`, taking out of `out` whatever was named at or beneath it: one judgment per holder. */
export function refuseWhole(out: UnsupportedField[], keys: readonly FieldKey[], why: string): void {
  const kept = out.filter((field) => !pathUnder(field.path, keys));
  out.splice(0, out.length, ...kept);
  refuseField(out, keys, why);
}

// Name a field whole, by its grammar keys, and take out of `out` what the earlier rules named beneath it, so no
// path sits under another; both spellings are read through the document (documentKeys), so a path a writer spelled
// with the root's explicit `trajectories[k]` folds under the root's bare name all the same.
function refuseAbove(
  out: UnsupportedField[],
  document: AtifTrajectory,
  ancestor: readonly FieldKey[],
  why: string,
): void {
  const wanted = documentKeys(document, fieldPath(...ancestor));
  for (let i = out.length - 1; i >= 0; i--) {
    if (strictlyUnder(documentKeys(document, (out[i] as UnsupportedField).path), wanted))
      out.splice(i, 1);
  }
  refuseField(out, ancestor, why);
}

/**
 * What a store itself gives back of one trajectory's derived fields: `steps`, its steps as the written file reads
 * them back (a dropped stop reason filled with the store's own, its lines' times), which every derivation then
 * counts from; `header`, the fields its kept record settles or its writer chooses: a `start_time` the writer puts
 * on the file, which the derivation counts from, and a status from an end event, which a declared value is held
 * to before the derivation.
 */
export interface StoreView {
  readonly steps?: readonly Step[];
  readonly header?: Partial<Pick<Trajectory, (typeof DERIVED_HEADER)[number] | "start_time">>;
}

/** A store's view of each trajectory the document keeps, read once per trajectory; the default views the document as given. */
export type StoreViewOf = (entry: TrajectoryWithSteps) => StoreView;

/**
 * Name each derived field a record declares with a value other than the file would derive once the fields `out`
 * already names are dropped: a trajectory header's status and rollup (DERIVED_HEADER), a session record's times
 * and rollup (SESSION_DERIVED, from the trajectories that name the session). A drop that takes a stop reason or a
 * step moves the derivation, so a writer calls this last and names the consequence in the same pass. A record
 * refused whole is not looked at. A field named whole takes with it what the earlier rules named beneath it (a
 * leaf of its extensions, say), so nothing in `out` sits under another path.
 */
export function refuseDerived(
  out: UnsupportedField[],
  document: AtifTrajectory,
  viewOf: StoreViewOf = () => ({}),
): void {
  const { document: kept, removed } = stripFields(
    document,
    out.map((field) => field.path),
  );
  // Each kept record's place on the document as given, the records dropped whole counted back in.
  const before = keysBeforeRemoval(removed);
  // The document as the file gives it back: each trajectory's steps and start as the store views them, so the
  // session's start and every rollup count from what the file will hold.
  const views = kept.trajectories.map((entry) => viewOf(entry));
  const readBack = {
    ...kept,
    trajectories: kept.trajectories.map((entry, index) => ({
      ...entry,
      trajectory: { ...entry.trajectory, ...pick(views[index]?.header ?? {}, ["start_time"]) },
      steps: views[index]?.steps ?? entry.steps,
    })),
  };
  const derived = derivedDocument(readBack);
  for (const [index, entry] of kept.trajectories.entries()) {
    const [, given] = before([TRAJECTORIES, index]);
    const expected = { ...derived.trajectories[index]?.trajectory, ...views[index]?.header };
    refuseDerivedFields(out, document, trajectoryKeys(document, given as number), {
      declared: entry.trajectory,
      expected,
      keys: DERIVED_HEADER,
    });
  }
  for (const [index, record] of kept.sessions.entries()) {
    refuseDerivedFields(out, document, [...before([SESSIONS, index]), SESSION], {
      declared: record.session,
      expected: derived.sessions[index]?.session ?? {},
      keys: SESSION_DERIVED,
    });
  }
}

/** One record's derived fields: each `keys` member `declared` carries with another value than `expected` holds, named whole under `at`. */
function refuseDerivedFields<K extends string>(
  out: UnsupportedField[],
  document: AtifTrajectory,
  at: readonly FieldKey[],
  record: {
    readonly declared: Partial<Record<K, unknown>>;
    readonly expected: Partial<Record<K, unknown>>;
    readonly keys: readonly K[];
  },
): void {
  for (const key of record.keys) {
    const declared = record.declared[key];
    if (declared !== undefined && !derivedAlike(declared, record.expected[key])) {
      refuseAbove(out, document, [...at, key], DERIVED);
    }
  }
}

/**
 * What a plug-in's reader gives back of the document's own records: the extension records it keeps (none by
 * default), and the session record's fields its store has a column for (none by default).
 */
export interface DocumentRecordsKept {
  readonly extension?: (record: ExtensionRecord) => boolean;
  readonly session?: readonly SessionStoreField[];
}

/**
 * The session record a store holds: the first naming the root trajectory's session, wherever it sits.
 *
 * @returns the record, or undefined when the root names no session or no record names the root's
 */
export function storeSession(document: AtifTrajectory): SessionRecord | undefined {
  const root = rootTrajectory(document).session_id;
  if (root === undefined) return undefined;

  return document.sessions.find((record) => record.session_id === root);
}

// The session records: on the store's each of SESSION_STORE_FIELDS the store has no column for goes by path, an
// empty extensions map by the shared rule; every other record goes whole.
function refuseSessionRecords(
  out: UnsupportedField[],
  document: AtifTrajectory,
  carried: readonly SessionStoreField[],
): void {
  const kept = storeSession(document);
  for (const [index, record] of document.sessions.entries()) {
    if (record !== kept) {
      refuseField(out, [SESSIONS, index], OTHER_SESSION_RECORD);
      continue;
    }
    for (const key of SESSION_STORE_FIELDS) {
      const value = record.session[key];
      if (value === undefined || carried.includes(key)) continue;
      const empty = key === EXTENSIONS && isEmptyRecord(value);
      refuseField(out, [SESSIONS, index, SESSION, key], empty ? EMPTY_EXTENSIONS : SESSION_FIELD);
    }
  }
}

// A trajectory record naming a session other than the root's: the id goes by its path, unless the record is
// already named whole (the one-pass law); a record the store keeps comes back in the root's session.
function refuseOtherSessions(out: UnsupportedField[], document: AtifTrajectory): void {
  const root = rootTrajectory(document);
  const skip = skipNamed(out, document);
  for (const [index, entry] of document.trajectories.entries()) {
    const other =
      entry !== root && entry.session_id !== undefined && entry.session_id !== root.session_id;
    if (other && !skip([TRAJECTORIES, index, SESSION_ID])) {
      refuseField(out, [TRAJECTORIES, index, SESSION_ID], OTHER_SESSION);
    }
  }
}

/**
 * Name the document's own records no store carries: every extension on the header; every session record but the
 * root trajectory's, whole (a store holds the root's session), and on the root's each of SESSION_STORE_FIELDS the
 * store has no column for (an empty extensions map by the shared rule); a trajectory record's session other than
 * the root's, by its id; and each extension record but the ones `kept.extension` names.
 */
export function refuseDocumentRecords(
  out: UnsupportedField[],
  document: AtifTrajectory,
  kept: DocumentRecordsKept = {},
): void {
  if (isEmptyRecord(document.meta.extensions))
    refuseField(out, [META, EXTENSIONS], EMPTY_EXTENSIONS);
  for (const namespace of Object.keys(document.meta.extensions ?? {})) {
    refuseField(out, [META, EXTENSIONS, namespace], HEADER_EXTENSION);
  }
  refuseSessionRecords(out, document, kept.session ?? []);
  refuseOtherSessions(out, document);
  const keeps = kept.extension ?? (() => false);
  for (const [index, record] of document.extensions.entries()) {
    if (!keeps(record)) refuseField(out, [EXTENSIONS, index], DOCUMENT_RECORD);
  }
}

/**
 * Whether a number comes back from JSON and from an integer column as given: finite, no negative zero, and an
 * integer within the range both keep exactly (a fraction is kept as JSON spells it). The one exact-number rule.
 */
export function encodable(value: number): boolean {
  if (!Number.isFinite(value) || Object.is(value, -0)) return false;

  return !Number.isInteger(value) || Number.isSafeInteger(value);
}

// The RFC 3339 grammar is the read boundary's (checkTimestamp in src/atif/schema/validate.ts, ajv-formats then the
// stricter regex); this judges only what the count cannot give back, by the digits as written, which a Date
// library parses to the millisecond and so cannot judge finer. The one exact-time rule, beside `encodable`.
function counted(text: string, count: TimeCount): boolean {
  const parsed = parseTimestamp(text);
  if (parsed === undefined || parsed.leap) return false;
  if (/[1-9]/.test(parsed.fraction.slice(COUNT_DIGITS[count]))) return false;

  const year = new Date(parsed.seconds * 1000).getUTCFullYear();

  return year >= 0 && year <= LAST_SPELLED_YEAR;
}

function encodedTime(count: TimeCount): string {
  return `a time the store's count of ${count} does not give back as given: a finer fraction, a leap second, a UTC year outside 0000 to 9999, or no RFC 3339 date-time`;
}

function refuseLeaf(
  out: UnsupportedField[],
  value: unknown,
  keys: readonly FieldKey[],
  walk: LeafWalk,
  timed: boolean,
): void {
  const { spell, limits } = walk;
  if (typeof value === "number" && !encodable(value)) {
    out.push({ path: spell(keys), why: ENCODED_NUMBER });
  } else if (
    typeof value === "string" &&
    limits.strings === "wellFormed" &&
    !value.isWellFormed()
  ) {
    out.push({ path: spell(keys), why: ENCODED_TEXT });
  } else if (
    typeof value === "string" &&
    timed &&
    limits.times !== "text" &&
    !counted(value, limits.times)
  ) {
    out.push({ path: spell(keys), why: encodedTime(limits.times) });
  }
}

// What the schema types at `keys` under a document root, by position; nothing under a payload root, whose keys
// are the store's own.
function kindAt(keys: readonly FieldKey[], root: LeafRoot): SchemaKind | undefined {
  return root === "document" ? schemaAt(keys) : undefined;
}

// Whether `keys` name a header field the ATIF layer derives on every read (OWN_HEADER), which no store encodes.
function ownHeaderAt(keys: readonly FieldKey[]): boolean {
  const [first, index, section, key, ...rest] = keys;

  return (
    first === TRAJECTORIES &&
    typeof index === "number" &&
    section === HEADER &&
    typeof key === "string" &&
    rest.length === 0 &&
    (OWN_HEADER as readonly string[]).includes(key)
  );
}

// A payload under a namespace of such a map that is no record, or an empty one, named by the namespace's path
// unless already named; undefined where the payload is a record with a key, which the walk goes on into. Every
// namespace is judged, not verbatim's alone: no reader gives such a payload back under any namespace at the
// document's own records (foreign namespaces a writer does not carry are named whole before this walk runs).
function namespaceFault(payload: unknown): string | undefined {
  if (!isJsonObject(payload)) return NON_RECORD_NAMESPACE;

  return isEmptyRecord(payload) ? EMPTY_NAMESPACE : undefined;
}

// The entries of a list or a record, each walked on its own through `refuseLeaves` below; under an extensions
// map of the document's own records a payload that is no record with a key is named instead of walked.
function refuseEntries(
  out: UnsupportedField[],
  value: readonly unknown[] | Record<string, unknown>,
  keys: readonly FieldKey[],
  walk: LeafWalk,
  extensions: boolean,
): void {
  const entries: Iterable<[FieldKey, unknown]> = Array.isArray(value)
    ? value.entries()
    : Object.entries(value);
  for (const [key, inner] of entries) {
    const at = [...keys, key];
    const fault = extensions ? namespaceFault(inner) : undefined;
    if (fault === undefined) refuseLeaves(out, inner, at, walk);
    else if (!walk.skip(at)) out.push({ path: walk.spell(at), why: fault });
  }
}

// Whether a value's own key would be given back as given: an index, or a key the store's strings can spell.
function spelledKey(key: FieldKey | undefined, limits: EncodingLimits): boolean {
  return typeof key !== "string" || limits.strings !== "wellFormed" || key.isWellFormed();
}

/**
 * Name every leaf under `value` the store's encoding would not give back as given (the rule of `refuseEncoding`),
 * at `keys` spelled and passed over as `walk` says, the empty extensions map named under a document root alone; a
 * plug-in walks a retained payload with it under the payload root.
 */
export function refuseLeaves(
  out: UnsupportedField[],
  value: unknown,
  keys: readonly FieldKey[],
  walk: LeafWalk,
): void {
  const { skip, spell, limits, root } = walk;
  if (skip(keys)) return;
  // An extensions map here is where an empty map or an empty namespace payload is a value no reader gives back; a
  // time field is one the store encodes, the header's own fields aside, which every writer derives on read.
  const kind = kindAt(keys, root);
  const extensions = kind === "namespaces";
  const timed = kind === "timestamp" && !ownHeaderAt(keys);
  if (!spelledKey(keys.at(-1), limits)) {
    out.push({ path: spell(keys), why: ENCODED_TEXT });
  } else if (extensions && isEmptyRecord(value)) {
    out.push({ path: spell(keys), why: EMPTY_EXTENSIONS });
  } else if (Array.isArray(value) || isJsonObject(value)) {
    refuseEntries(out, value, keys, walk, extensions);
  } else {
    refuseLeaf(out, value, keys, walk, timed);
  }
}

/**
 * Every holder of the document's own records under `value` that carries verbatim's namespace, by the holder's keys
 * from the document's root (`keys` being `value`'s own): a record the schema gives an extensions map; a payload the
 * schema types as free JSON is the store's own data, with no holder in it.
 */
export function verbatimHolders(
  value: unknown,
  keys: readonly FieldKey[],
): (readonly FieldKey[])[] {
  if (schemaAt(keys) === "free") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => verbatimHolders(item, [...keys, index]));
  }
  if (!isJsonObject(value)) return [];

  const map = value[EXTENSIONS];
  const namespaces = schemaAt([...keys, EXTENSIONS]) === "namespaces";
  const marked = isJsonObject(map) && Object.hasOwn(map, VERBATIM_EXTENSION_NAMESPACE);
  const own = namespaces && marked ? [keys] : [];

  return [
    ...own,
    ...Object.entries(value).flatMap(([key, inner]) =>
      namespaces && key === EXTENSIONS ? [] : verbatimHolders(inner, [...keys, key]),
    ),
  ];
}

/**
 * Name, at the namespace's path, verbatim's own payload on every holder of the document's own records where
 * `written` says the plug-in's reader writes nothing under the namespace (given the holder's keys, from
 * `trajectories` down), since a write would drop it in silence; where the reader writes a record, the plug-in's
 * record check holds the payload instead. Nothing is named under a path `out` already names.
 */
export function refuseUnwrittenNamespace(
  out: UnsupportedField[],
  document: AtifTrajectory,
  written: (holder: readonly FieldKey[]) => boolean,
): void {
  const skip = skipNamed(out, document);
  for (const [index, entry] of document.trajectories.entries()) {
    const holders = [
      ...verbatimHolders(entry.trajectory, [TRAJECTORIES, index, HEADER]),
      ...verbatimHolders(entry.steps, [TRAJECTORIES, index, STEPS]),
    ];
    for (const holder of holders) {
      const at = [...holder, EXTENSIONS, VERBATIM_EXTENSION_NAMESPACE];
      if (!written(holder) && !skip(at)) {
        out.push({ path: pathOfKeys(document, at), why: UNWRITTEN_NAMESPACE });
      }
    }
  }
}

/** Whether keys (the document's own, `trajectories[k]` first) are at or under a path `out` already names, so a later rule names nothing twice or beneath. */
export function skipNamed(out: readonly UnsupportedField[], document: AtifTrajectory): Skip {
  const named = out.map((field) => documentKeys(document, field.path));

  return (keys) => named.some((prefix) => atOrUnder(keys, prefix));
}

/**
 * Name, by path, every leaf of the trajectory and extension records, and of a session record's fields, whose value
 * the store's encoding would not give back as given: a number that is not finite, a negative zero, or an integer
 * past 2^53 - 1; where the store keeps strings well formed alone, a string or key with a lone surrogate; and where
 * it counts a time, a time field the count would not give back as given (the header's own fields aside, which
 * every reader derives). Nothing is named under a path `out` already names, so a writer calls this after its own
 * rules (a retained record's own validation first) and the one-pass law holds; the document header and a session
 * record's own id are identity and not walked.
 */
export function refuseEncoding(
  out: UnsupportedField[],
  document: AtifTrajectory,
  limits: EncodingLimits,
): void {
  const skip = skipNamed(out, document);
  const spell = (keys: readonly FieldKey[]) => pathOfKeys(document, keys);
  const walk: LeafWalk = { skip, spell, limits, root: "document" };
  for (const [index, entry] of document.trajectories.entries()) {
    refuseLeaves(out, entry.trajectory, [TRAJECTORIES, index, HEADER], walk);
    refuseLeaves(out, entry.steps, [TRAJECTORIES, index, STEPS], walk);
  }
  for (const [index, record] of document.sessions.entries()) {
    refuseLeaves(out, record.session, [SESSIONS, index, SESSION], walk);
  }
  for (const [index, record] of document.extensions.entries()) {
    refuseLeaves(out, record, [EXTENSIONS, index], walk);
  }
}

/**
 * The positions among `carried` whose trajectory id is not well-formed UTF-16 (`String.prototype.isWellFormed`),
 * for a store that keys a child by its id to refuse whole with `UNSPELLED_ID` where its order meets them (a store
 * judging a child at the name it mints passes none); the root's such id, which no drop removes, is the writer's
 * own error at its path.
 *
 * @throws {UnwritableDocumentError} the root trajectory's id is not well formed, or the document holds no trajectory
 */
export function unspelledIds(
  document: AtifTrajectory,
  harness: string,
  carried: Iterable<number> = [],
): ReadonlySet<number> {
  const root = rootIndex(document);
  const unspelled = (index: number): boolean =>
    document.trajectories[index]?.trajectory_id.isWellFormed() === false;
  if (unspelled(root)) {
    throw new UnwritableDocumentError(UNSPELLED_ID, {
      harness,
      path: pathOfKeys(document, [TRAJECTORIES, root, TRAJECTORY_ID]),
    });
  }

  return new Set([...carried].filter(unspelled));
}

// A container the pass's drops would leave empty: a list or record under a step or a header (never the step, the
// header, or a record list itself) whose every element or own key the pass names.
function emptiedBy(
  document: AtifTrajectory,
  parent: readonly FieldKey[],
  named: ReadonlySet<string>,
): boolean {
  const record = parent[2] === STEPS ? 4 : 3;
  if (parent[0] !== TRAJECTORIES || parent.length <= record) return false;

  const holder = valueAt(document, parent);
  const children: FieldKey[] = [];
  if (Array.isArray(holder)) children.push(...holder.keys());
  else if (isJsonObject(holder)) children.push(...Object.keys(holder));

  return (
    children.length > 0 && children.every((child) => named.has(JSON.stringify([...parent, child])))
  );
}

// The fields with each container `named` would leave empty taking its children's place, once: the children's
// reasons move under the container by their keys, a container named on its own keeps its own reasons first, and
// one entry stands per container however many children fold into it or how deep the fold goes.
function foldedOnce(document: AtifTrajectory, fields: readonly Folding[]): Folding[] {
  const named = new Set(fields.map((field) => JSON.stringify(field.keys)));
  const merged = new Map<string, Folding>();
  const put = (entry: Folding) => {
    const key = JSON.stringify(entry.keys);
    const had = merged.get(key);
    merged.set(
      key,
      had === undefined
        ? entry
        : {
            keys: had.keys,
            whole: had.whole || entry.whole,
            own: [...had.own, ...entry.own],
            under: [...had.under, ...entry.under],
          },
    );
  };
  let folded = false;
  for (const field of fields) {
    const parent = field.keys.slice(0, -1);
    if (!emptiedBy(document, parent, named)) {
      put(field);
      continue;
    }

    folded = true;
    const last = field.keys.at(-1) as FieldKey;
    const beneath = (reason: FoldReason): FoldReason => ({
      at: [last, ...reason.at],
      why: reason.why,
    });
    put({
      keys: parent,
      whole: !named.has(JSON.stringify(parent)),
      own: [],
      under: [...field.own.map(beneath), ...field.under.map(beneath)],
    });
  }

  const out = [...merged.values()];

  return folded ? foldedOnce(document, out) : out;
}

/**
 * The fields with every container the drops would leave empty named in its children's place: the only part of a
 * content, the last call of a list, the one key of an arguments record go as the container whole, with each
 * child's reason folded in by its place under it, once, since no reader gives an empty container back. One rule
 * for every walk, applied to each pass of `refusalOf` and to the one-pass assertion of the differentials.
 */
export function foldEmptied(
  document: AtifTrajectory,
  fields: readonly UnsupportedField[],
): UnsupportedField[] {
  const folded = foldedOnce(
    document,
    fields.map((field) => ({
      keys: documentKeys(document, field.path),
      whole: false,
      own: [{ at: [], why: field.why }],
      under: [],
    })),
  );

  return folded.flatMap((field) => {
    const path = pathOfKeys(document, field.keys);
    // Own reasons first, then the folded ones nearest first, siblings as the pass named them.
    const reasons = [
      ...field.own.map((reason) => ({ path, why: reason.why })),
      ...field.under
        .toSorted((a, b) => a.at.length - b.at.length)
        .map((reason) => ({ path, why: `${fieldPath(...reason.at)}: ${reason.why}` })),
    ];

    return field.whole ? [{ path, why: NOTHING_LEFT }, ...reasons] : reasons;
  });
}

/**
 * The fields with none under another: a field under a record refused whole goes with the record, and says so in
 * the record's reason; an extension record of a trajectory refused whole goes with the trajectory, since the drop
 * takes it, unless a surviving record carries the same id.
 */
export function withoutDescendants(
  document: AtifTrajectory,
  fields: readonly UnsupportedField[],
): UnsupportedField[] {
  const keyed = fields.map((field) => ({ field, keys: documentKeys(document, field.path) }));
  const gone = goneIds(
    document,
    keyed.map((entry) => entry.keys),
  );
  // A record whose link the union names apart stays when its trajectory goes, so it is no descendant.
  const unlinked = new Set(
    keyed.flatMap(({ keys }) =>
      keys[0] === EXTENSIONS && keys.length === 3 && keys[2] === "trajectory_id" ? [keys[1]] : [],
    ),
  );
  const under = (keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean => {
    if (strictlyUnder(keys, ancestor)) return true;
    if (ancestor.length !== 2 || ancestor[0] !== TRAJECTORIES || keys[0] !== EXTENSIONS)
      return false;

    const index = keys[1] as number;
    const id = document.extensions[index]?.trajectory_id;

    return (
      id !== undefined &&
      gone.has(id) &&
      !unlinked.has(index) &&
      document.trajectories[ancestor[1] as number]?.trajectory_id === id
    );
  };
  const top = keyed
    .filter(({ keys }) => !keyed.some((other) => under(keys, other.keys)))
    .map(({ field, keys }) => {
      const below = keyed.filter((other) => under(other.keys, keys));
      const first = Math.min(
        ...[field, ...below.map((other) => other.field)].map((one) => fields.indexOf(one)),
      );

      return { field, keys, below, first };
    })
    .toSorted((a, b) => a.first - b.first);

  return top.flatMap(({ field, keys, below }) => [
    field,
    ...below.map((other) => {
      // A header field under a record refused whole is spelled as the grammar does, without the record's key; an
      // extension record under its trajectory keeps its own path.
      const relative = strictlyUnder(other.keys, keys) ? other.keys.slice(keys.length) : other.keys;
      const header = keys.length === 2 && keys[0] === TRAJECTORIES && relative[0] === HEADER;

      return {
        path: field.path,
        why: `${fieldPath(...(header ? relative.slice(1) : relative))}: ${other.field.why}`,
      };
    }),
  ]);
}

/**
 * The refusal a writer gives, or nothing when the store carries the whole document: `walk` run on the document,
 * then on the document less what it named, until a walk names nothing, so one refusal names every field the
 * drops would meet. Every path is spelled on the document as given, and none under a record refused whole. A
 * walk that names a field the document does not hold is a defect of that walk, and a plain error here.
 */
export function refusalOf(
  harness: string,
  document: AtifTrajectory,
  walk: Walk,
): UnsupportedFieldsError | undefined {
  const named: UnsupportedField[] = [];
  let current = document;
  let before = (keys: readonly FieldKey[]): FieldKey[] => [...keys];
  let passes = 0;
  for (let found = walk(current); found.length > 0; found = walk(current)) {
    const keyed = found.map((field) => documentKeys(current, field.path));
    const missing = found.find((_field, index) => !holds(current, keyed[index] as FieldKey[]));
    if (missing !== undefined) {
      throw new Error(
        `the ${harness} writer named ${missing.path}, which the document does not hold: ${missing.why}`,
      );
    }
    // Every pass drops a field the document holds, so the walk settles; a bound stands against a drop that did not.
    passes += 1;
    if (passes > MAX_PASSES) {
      throw new Error(`the ${harness} writer's walk did not settle in ${MAX_PASSES} passes`);
    }

    found = foldEmptied(current, found);
    const onDocument = found.map((field) => before(documentKeys(current, field.path)));
    named.push(
      ...found.map((field, index) => ({
        ...field,
        path: pathOfKeys(document, onDocument[index] as FieldKey[]),
      })),
    );
    const next = stripFields(
      current,
      found.map((field) => field.path),
    );
    const earlier = before;
    const translate = keysBeforeRemoval(next.removed);
    before = (keys) => earlier(translate(keys));
    current = next.document;
  }

  return named.length === 0
    ? undefined
    : new UnsupportedFieldsError(harness, withoutDescendants(document, named));
}

/**
 * Admit the document bound for `target` by the store's walk alone, run to its fixed point on the document with its
 * blobs: the admission a writer with no rule past its walk opens with.
 *
 * @throws {UnsupportedFieldsError} the walk named a field, every one at once by its path
 * @throws whatever the walk throws, a document no drop makes writable included
 */
export function admitByWalk(
  harness: string,
  walk: SessionWalk,
  document: SessionDocument,
  target: SessionTarget,
): void {
  const refusal = refusalOf(harness, document.trajectory, (reduced) =>
    walk({ ...document, trajectory: reduced }, target),
  );
  if (refusal !== undefined) throw refusal;
}
