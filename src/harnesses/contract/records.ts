// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send.
// The reference grammar is here too, because a printed reference names the directory a profile is cached under.

import { join, relative, resolve, sep } from "node:path";
import { trimEnd } from "es-toolkit";
import type { Blobs } from "../../atif/document/blobs.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import type { ProbeSuite } from "../../profile/probe/runner/records.ts";
import type { SuiteMembers } from "../../profile/probe/suite/records.ts";
import type {
  Exemplars,
  Profile,
  SlotName,
  SlotSites,
  SlotValues,
  UnstableNamer,
} from "../../profile/store/records.ts";
import type {
  Credential,
  DialectName,
  History,
  KeyHeader,
  Request,
} from "../../request/records.ts";
import { messageOf } from "../../shared/error.ts";
import { within } from "../../shared/fs.ts";
import { documentKeys, holds, type Removed, stripFields } from "./paths.ts";
import { refusalOf, type UnsupportedField, UnsupportedFieldsError } from "./walk.ts";

const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;

declare const BEFORE_COMPACT: unique symbol;

/**
 * The input tokens the recorder reports in the last reply before a compact step, held against the context limit
 * the plug-in's env configures by the one of `underLimit`, `pastLimit`, and `unlimited` that fits how the harness
 * compacts; no other source makes one, so a usage the harness would compact on inside the turn is unrepresentable.
 */
export type TokensBeforeCompact = number & { readonly [BEFORE_COMPACT]: true };

/**
 * A plug-in's walk over the document bound for `target`, with the blobs and the placement its rules read: one
 * raw pass, its paths as the walk spells them; `refusalOf` folds each pass (foldEmptied) and repeats it on the
 * document less what it named, so the writer's refusal is the passes' fixed point.
 */
export type SessionWalk = (document: SessionDocument, target: SessionTarget) => UnsupportedField[];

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
 * The three roots a run has: the session's home and workspace, and the user home the harness reads by `HOME` (its
 * `~/...` paths). A harness whose default store hangs from `HOME` has one directory under both names; neither ever
 * stands in for the other.
 */
export interface Roots extends SessionTarget {
  readonly userHome: string;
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

  const homes = [placement.home, placement.userHome];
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

  const homes = [placement.home, placement.userHome];
  if (homes.some((home) => home !== root && within(root, home) && within(home, named)))
    return named;

  const under = relative(root, named);

  return under === "" ? tree : join(tree, under);
}

/** A root a plug-in names a path under: one of the placement's two homes, never the workspace, which is laid whole. */
export type HomeRoot = "home" | "userHome";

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

/** A compaction that fires on overflow: the reported total it fires past, a harness's auto-compact token limit. */
export interface ThresholdWindow {
  readonly kind: "threshold";
  readonly tokens: number;
}

/** A compaction under the model's window: its input capacity and the output one reply may carry, a harness's model limits. */
export interface CapacityWindow {
  readonly kind: "capacity";
  readonly context: number;
  readonly output: number;
}

/** The window the probe has a harness configure, so its own compaction fires where `tokensBeforeCompact` says; the kind is the one the harness's compaction has a knob for. */
export type ProbeWindow = ThresholdWindow | CapacityWindow;

/**
 * What the harness's environment must point at: the endpoint and the model to ask for, the id of the thread the
 * turn resumes, for a launcher whose configuration follows the thread's own record, the provider identity a thread
 * not yet written starts under, the probe's window when the run is a probe, and the sandbox's temp and runtime
 * directories, for a harness whose scratch or socket follows a variable of its own.
 */
export interface EnvInput extends Roots {
  /** The provider the harness is pointed at, its base URL in the harness dialect's convention. */
  readonly endpoint: Endpoint;

  /** The model id to ask for. */
  readonly model: string;

  /** The id of the thread the turn resumes, for a launcher whose configuration follows the thread's own record. */
  readonly sessionId: string;

  /** The harness's own provider identity the run goes under where the thread is not yet written, one of the plug-in's `providers`; absent, the launcher's own. */
  readonly provider?: string;

  /** The probe's compaction window; `undefined` leaves the harness its own limits, as a field run against a real provider does. */
  readonly window: ProbeWindow | undefined;

  /** The sandbox's temp directory, which a harness whose scratch follows a variable of its own names there. */
  readonly tempDir: string;

  /** The sandbox's short runtime directory, which a harness whose socket follows a variable of its own names there. */
  readonly runtimeDir: string;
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

/** A session to drive as one process from its first turn, through the binary named, under `sessionId`. */
export interface ContinuousInput extends Roots {
  readonly binary: Binary;
  readonly sessionId: string;
}

/**
 * One harness process a person types every turn of a session into: `turn` hands it the next text and resolves once
 * the harness has answered it (its model calls made, its rows written); `close` ends its input and resolves once it
 * exited on its own with 0, and rejects where it had to end the harness or the exit was other than 0; `kill` ends
 * it at once for a caller whose own work failed, and never rejects.
 */
export interface ContinuousProcess {
  turn(text: string): Promise<void>;
  close(): Promise<void>;
  kill(): Promise<void>;
}

/** Starts one harness process on a session that holds nothing yet, as a person opens it. */
export type ContinuousRun = (input: ContinuousInput) => Promise<ContinuousProcess>;

/**
 * Whether `deriveRequest` composes the continuous history apart from the resumed one. Derived, the plug-in gives
 * the `run` that measures it (the probe drives one process through every user turn, and the build holds the derive
 * to that process's own later requests; a plug-in cannot claim the history without the process) and `history`, the
 * one its derive composes a document under: the asked one for steps the harness never wrote, the resumed one for a
 * session it wrote, whose rows record how it met every step, so the core gates by that one. Not derived, `why`
 * names what the plug-in has not measured, and the core refuses that history by it before the derive is asked.
 */
export type ContinuousHistory =
  | {
      readonly derived: true;
      readonly run: ContinuousRun;
      history(document: SessionDocument, asked: History): History;
    }
  | { readonly derived: false; readonly why: string };

/** What the session writer produced: the id the harness resumes by, and every file it wrote. */
export interface SessionFiles {
  readonly sessionId: string;
  readonly paths: readonly string[];
}

/**
 * How a harness is started: found or fetched at a version, its home placed under the user home and seeded, its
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

  /** The harness home the harness lays out under an user home when nothing else names one: its own default. */
  homeUnder(userHome: string): string;

  /** Whatever the harness needs in a home before its first run, fetched before the fence closes. */
  seed(home: string): Promise<void>;

  /**
   * The URL the harness's endpoint knob takes for the dialect's base URL `base` under `model` (the model's family
   * picks the dialect where the harness picks its provider by the model): `base` itself when the binary appends the
   * dialect's route to it, else what makes the binary's own appending land there.
   */
  providerBase(base: string, model: string): string;

  /** The environment that points the harness at the endpoint and the model, configures the probe's window when given one, and confines it to the placement's homes. */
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

  /** The window `env` configures for a probe so `compact` draws exactly one compaction; `undefined` for a plug-in that configures no window and compacts through the harness's own command. */
  readonly probeWindow: ProbeWindow | undefined;

  /** The headers `env` can have the harness send its key under, at least one: both where it spells a knob for each, the bearer token alone where it spells one. */
  readonly keyHeaders: readonly [KeyHeader, ...KeyHeader[]];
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
  readonly note: string;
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
 * One class of wire content the home owns: its kind, and the wire paths it sits at, each a pattern in the grammar
 * the profile's `unstable_leaves` use, named from the live request's root (`body.tools[*].description`, an index as
 * `*`) and covering the path and everything under it, so `body.tools` covers the list whole and every tool's fields.
 */
export interface HomeOwned {
  readonly kind: HomeOwnedKind;
  readonly paths: readonly string[];
}

/**
 * One harness plug-in; `name` is the CLI's name for it and its folder under `src/harnesses/`, `verifiedVersion` the
 * harness version its shapes were measured at, which a session it reads need not match.
 */
export interface Harness {
  readonly name: string;
  readonly verifiedVersion: string;
  readonly launch: Launch;
  readonly session: SessionStore;

  /** The wire the harness speaks under `model`: one name for most harnesses, the model's family's where the harness picks its provider by the model. */
  dialect(model: string): DialectName;

  /** The suites the binary is driven through under `model`: one list for most harnesses, the family's where a tool the suite calls follows the model. */
  probe(model: string): readonly ProbeSuite[];

  /**
   * The harness's built-in provider identities under which it sends another request shape than under the launcher's
   * own: a profile is built under each on first use, and a trajectory whose agent names one is served from that
   * profile. Absent where the harness sends one shape whatever the provider.
   */
  readonly providers?: readonly HarnessProvider[];

  /**
   * This harness's own members of the writer's suite, by name: written through it and resumed live by a build after
   * the shared budget's, sessions in its own row shapes, which no other store carries. The profile keeps each one's
   * live request under `request.members` by the member's name, for a derive that composes from it.
   */
  readonly suite?: SuiteMembers;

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
   * The wire paths whose content the home owns, by class: where a real home's tools or settings-driven fields
   * differ from the probe home's, which `verify` counts by class and never as drift. A path is declared only where
   * the home's content has a leaf of its own; a leaf shared with the prompt is not, so a prompt drift there still
   * fails.
   */
  readonly homeOwned: readonly HomeOwned[];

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

  /** How this plug-in meets the continuous history; a plug-in that derives it alone is ever asked for it. */
  readonly continuousHistory: ContinuousHistory;

  /**
   * The request the harness would send at `turn`. The placement files (an AGENTS.md or CLAUDE.md, memory, skills)
   * are read from `placement` by the plug-in's own rules, each from the root the harness reads it under; the sandbox
   * and the CLI pass those directories. `profile` arrives filled for the request, and `slots` holds the values it
   * was filled with, every slot resolved for the request: the rules' answers for the placement (the git state among
   * them) with the caller's fixed ones over them (the CLI's `--date` and `--model`), as the CLI, the build, and the
   * test helpers pass them; the plug-in reads the answers it renders by. The derive reads an image's bytes from
   * `document.blobs` by digest, since the wire carries them inline. `history` says how the harness met the steps
   * that carry none of its rows; a plug-in whose `continuousHistory` is not derived is handed `resumed` alone.
   */
  deriveRequest(
    document: SessionDocument,
    profile: Profile,
    turn: Turn,
    placement: Placement,
    slots: SlotValues,
    history: History,
  ): Request;
}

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
