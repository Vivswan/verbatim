// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send. The nouns it is spelled in are records.ts's, which names no plug-in back.

import { uniqBy } from "es-toolkit";
import {
  type RootModel,
  type RootProvider,
  UnwritableDocumentError,
} from "../../../atif/document/model.ts";
import type { ProbeSuite } from "../../../profile/probe/runner/records.ts";
import type { SuiteMembers } from "../../../profile/probe/suite/records.ts";
import type { FetchText, PageCandidate } from "../../../profile/settings/measure/schema.ts";
import type { Scope, SettingsSource } from "../../../profile/settings/read/records.ts";
import type {
  Exemplars,
  Gap,
  LiveRequest,
  ModelLabel,
  Profile,
  SlotName,
  SlotSites,
  SlotValues,
  TurnValues,
  UnstableNamer,
} from "../../../profile/store/records.ts";
import type {
  DialectName,
  HarnessId,
  History,
  KeyHeader,
  Request,
  ResultOrders,
} from "../../../request/records.ts";
import { messageOf } from "../../../shared/error.ts";
import type { RepositoryMarker } from "../../../shared/fs.ts";
import type { JsonObject } from "../../../shared/json.ts";
import {
  type Binary,
  type Endpoint,
  type HarnessRef,
  type HomePath,
  INSTALLED,
  LATEST,
  type Owned,
  type Placement,
  type PlacementPath,
  printHarnessRef,
  type Rebind,
  type Roots,
  type SessionDocument,
  type SessionFiles,
  type SessionStream,
  type SessionTarget,
  type SlotValueRule,
  type Turn,
} from "../records/records.ts";
import { documentKeys, holds, type Removed, stripFields } from "../walk/paths.ts";
import { admit, type UnsupportedField, UnsupportedFieldsError } from "../walk/walk.ts";
import { type Line, withinLine } from "./behavior.ts";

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
 * document less what it named, so the writer's refusal is the passes' fixed point. `model` is the request's model
 * as the request settled it, where the walk runs for one: a store whose rows take a provider from the request's
 * spelling resolves a record naming none under it; none under a build, where the document's own stands.
 */
export type SessionWalk = (
  document: SessionDocument,
  target: SessionTarget,
  model?: RequestModel,
) => UnsupportedField[];

/** What a run of the sandbox's binary left: its exit code and what it printed; the sandbox's record of a command run extends it with the fence facts. */
export interface CommandOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * What a plug-in's listing runs with, the label listing and the catalog read alike: the binary as found or fetched,
 * the launcher's own variables for a run in the sandbox (its `env` at a loopback endpoint nothing answers, since a
 * listing asks for no reply), and the sandbox's binary run inside the fence.
 */
export interface ListingInput {
  readonly binary: Binary;

  readonly variables: Readonly<Record<string, string>>;

  /** The sandbox's binary run once inside the fence with `args`, bounded by `timeout` milliseconds, under the plug-in's variables `own` laid over the sandbox's environment (none by default): its exit code and what it printed. */
  command(
    args: readonly string[],
    timeout: number,
    own?: Readonly<Record<string, string>>,
  ): Promise<CommandOutput>;
}

/** The profiles under the model strings a plug-in names for a document, by string: a store's writer's from the document it admitted, a derive's from `Harness.namedModels`. */
export type RecordedProfiles = ReadonlyMap<string, Profile>;

/**
 * The read of `RecordedProfiles` under the model strings a plug-in names, bound by the caller to its store and
 * cache; a store composing no request index, or a derive composing under the request's own string alone (the asked
 * string, or the id a label resolved to), never asks.
 */
export type ProfilesUnder = (models: readonly string[]) => Promise<RecordedProfiles>;

/**
 * The profiles a request is derived from: `own`, built under the string the request runs under (the asked string,
 * or the id a label resolved to, the model slot's value), its slots marked; `named`, by
 * string, one under each other string `Harness.namedModels` gave for the document, read before the derive runs and
 * held to its own exactness where the derive composes from it. The build hands none, so a derive composing under
 * a named string refuses by name there, into that member's gap. `entry` is the provider entry the request runs
 * under as the plug-in's `underProviders` resolved it, the one the launch pins: a plug-in whose session may run
 * under an entry the caller configured compiles under it where the document's root names another (a resume under
 * another model); none where the request resolved none, the build included.
 */
export interface RequestProfiles {
  readonly own: Profile;
  readonly named: RecordedProfiles;
  readonly entry?: string;
}

/**
 * One of a harness's built-in provider identities: its id as the harness's configuration and session store spell
 * it, and where the harness compacts under it: through a model turn the recorder answers (`local`), or through a
 * provider route the recorder does not serve (`remote`), so the probe passes the compact step over there and the
 * profile holds no compaction body.
 */
interface HarnessProvider {
  readonly id: string;
  readonly compaction: "local" | "remote";
}

/** A compaction that fires on overflow: the reported total it fires past, a harness's auto-compact token limit. */
interface ThresholdWindow {
  readonly kind: "threshold";
  readonly tokens: number;
}

/** A compaction under the model's window: its input capacity and the output one reply may carry, a harness's model limits. */
interface CapacityWindow {
  readonly kind: "capacity";
  readonly context: number;
  readonly output: number;
}

/** The window the probe has a harness configure, so its own compaction fires where `tokensBeforeCompact` says; the kind is the one the harness's compaction has a knob for. */
export type ProbeWindow = ThresholdWindow | CapacityWindow;

/**
 * A fenced run as its launcher first sees it: the roots, the sandbox's temp and runtime directories, for a harness
 * whose scratch or socket follows a variable of its own, and the environment the run starts from before the
 * launcher's own variables, the fence's base over this machine with the account and zone selected for the run
 * (sandbox/process/environment.ts harnessEnvironment), which a configuration the launcher reads is read under.
 */
export interface RunStart extends Roots {
  /** The sandbox's temp directory, which a harness whose scratch follows a variable of its own names there. */
  readonly tempDir: string;

  /** The sandbox's short runtime directory, which a harness whose socket follows a variable of its own names there. */
  readonly runtimeDir: string;

  /** The environment the harness process starts from, the launcher's own variables not yet laid over it. */
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * What the harness's environment must point at: the run's start (RunStart), the endpoint and the model to ask for,
 * the id of the thread the turn resumes, for a launcher whose configuration follows the thread's own record, the
 * provider identity a thread not yet written starts under, and the probe's window when the run is a probe.
 */
export interface EnvInput extends RunStart {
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
type ContinuousRun = (input: ContinuousInput) => Promise<ContinuousProcess>;

/**
 * Whether `deriveRequest` composes the continuous history apart from the resumed one. Derived, the plug-in gives
 * the `run` that measures it (the probe drives one process through every user turn, and the build holds the derive
 * to that process's own later requests; a plug-in cannot claim the history without the process) and `history`, the
 * one its derive composes a document under: the asked one for steps the harness never wrote, the resumed one for a
 * session it wrote, whose rows record how it met every step, so the core gates by that one. Not derived, `why`
 * names what the plug-in has not measured, and the core refuses that history by it before the derive is asked.
 */
type ContinuousHistory =
  | {
      readonly derived: true;
      readonly run: ContinuousRun;
      history(document: SessionDocument, asked: History): History;
    }
  | { readonly derived: false; readonly why: string };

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

  /**
   * The digest of what `fetch` writes for `version` as it stands now, for a plug-in whose version pins none of it
   * (the template plug-in's shipped program, which every version runs); the cache keeps it in the fetched folder's
   * record and fetches again when it moved (src/profile/store/binaries.ts). `undefined` where the version pins the
   * bytes as the plug-in takes it (a registry's tarball, a vendor's release).
   */
  readonly fetchDigest: ((version: string) => Promise<string>) | undefined;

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

  /**
   * The absolute paths the home's configuration names outside the workspace (an additional working directory, a
   * compaction prompt file), each from the real place the kernel walks to and at its spelling, or from the laid
   * tree's copy where this host's links carry it into the workspace: the one field read, no schema over the rest
   * of the file, nothing where nothing stands. A fence shows each to the live run read-only at that spelling
   * wherever its own fresh tree would hide it (the container's root everywhere, the claim's top-level entry under
   * bwrap and unshare, bwrap's fresh /dev). A path named relative to a home is `placementPaths` to lay, not this.
   *
   * @throws {Error} the configuration file cannot be read as the harness reads it, where the harness itself stops
   */
  configuredPaths(placement: Placement): readonly Rebind[];

  /**
   * The names the harness shows model ids under at this version, read from the binary's own listing inside the
   * fence and stored as the profile's `model_labels`. A session records the label, so a build asked under one
   * resolves it to its id through this table before its runs and stores the profile under the id (`modelUnder`),
   * and a read of the store under either string resolves it the same way through the version's stored table and
   * derives or launches under the id. Absent on a harness that shows ids as they are.
   *
   * @throws {Error} the listing failed, or the binary spells nothing to ask it about
   */
  modelLabels?(input: ListingInput): Promise<readonly ModelLabel[]>;

  /**
   * The harness's own reading of `model` from the catalog its binary prints inside the fence through the listing's
   * `command` (the sandbox's binary under the plug-in's arguments, no recorder), stored by the build as the
   * profile's `catalog` exemplar: what a derive composing a request under another model reads of that model (its
   * reasoning levels and their default). A string the catalog does not list gets an exemplar naming it with no
   * levels, which the derive reads as the binary treats such a string; the member is absent on a harness whose
   * binary prints no catalog, and its profiles carry no such exemplar.
   *
   * @throws {Error} the command failed, or printed no catalog
   */
  catalog?(input: ListingInput, model: string): Promise<JsonObject>;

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

  /**
   * Whether the harness holds a compaction's reply to its summary template and asks once more with a nudge when the
   * reply misses it, so a live compaction outside a suite gets the probe's template-filling reply second; false
   * where the harness takes the first reply, so a later call of the turn gets the recorder's done turn.
   */
  readonly compactionAsksAgain: boolean;

  /** The headers `env` can have the harness send its key under, at least one: both where it spells a knob for each, the bearer token alone where it spells one. */
  readonly keyHeaders: readonly [KeyHeader, ...KeyHeader[]];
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
   * The session under `home` with `id` as a stream, or `undefined` when the harness has not written it yet: no
   * store, or no session of that id in it. A store or a session that is there and cannot be read is a thrown
   * error, at the read or as the stream is drawn.
   */
  read(home: string, id: string): Promise<SessionStream | undefined>;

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
   * The document as the harness would have recorded it at `to` in place of `from`, the cwd its trajectories
   * record (which the caller has moved already; none where they record none): the rows the store keeps the
   * session's cwd in beyond the trajectories' environments; absent where the store keeps it nowhere else. `to`
   * runs it for a claim the caller names (claimedSession), on the document before the walk judges it, so a record
   * the store cannot read is left for the walk to refuse by path.
   *
   * @throws {Error} the rows say the session moved while it ran, which no measurement covers
   */
  relocate?(document: SessionDocument, from: string | undefined, to: string): SessionDocument;

  /**
   * The document with its root under the provider the session runs under, as the plug-in's launcher would launch
   * it, and that provider with its source (ResolvedSession): the launcher decides, the contract substitutes
   * nothing. Every trajectory the walk would write is resolved as the writer resolves it under `target`; a root
   * lending no provider takes the request's `model` on its agent, under the provider it resolves to.
   *
   * `target.tree`, where the caller knows it, is the directory its workspace is laid in, so a project file the
   * harness would load over the launch's pin is refused there.
   *
   * @throws {UnsupportedFieldsError} the store's refusal, whole, where its walk names the root's agent model or the
   *   record lending the root its provider and nothing dropped it: no provider is read off such a record
   * @throws {UnwritableDocumentError} a model naming no provider that no entry lists, or the root's provider is
   *   one the launcher cannot launch under; the document's own model as `refusedProvider` says; the walk's own
   *   on the document as given
   * @throws {Error} the caller's `model` as `refusedProvider` says
   */
  underProviders?(
    document: SessionDocument,
    target: SessionTarget & { readonly tree?: string },
    model?: RequestModel,
  ): ResolvedSession;

  /**
   * The slot values the session's store under `home` fixes for the next turn of `id`, which the harness prints
   * where the prompt prints the slot in place of the turn's own reading: a value it took when the session began
   * and keeps printing (a date line that shows the day the session's instructions were first read), while the
   * reading stands where the turn announces the change. A build reads a turn's live request without the
   * announcement (`Harness.withoutNotices`) and marks it under these beside the values read where the harness
   * ran; the derive of that turn still gets the turn's own reading. None for a store that fixes nothing, a session
   * it does not hold, or a plug-in without one.
   */
  pinned?(home: string, id: string): SlotValues;

  /**
   * Admits the document for `write` under `target` with the profile's exemplars, or throws what `write` throws
   * before it creates anything: its refusal, every field at once, or the document no drop makes writable. `write`
   * runs it first, and `reduceSession` runs it alone, so a derived request learns the document as written with
   * nothing on disk. `model` is the request's model as the walk takes it (SessionWalk).
   */
  admit(
    document: SessionDocument,
    profile: Profile,
    target: SessionTarget,
    model?: RequestModel,
  ): void;

  /**
   * Writes the document as a session under `placement.home` claiming `placement.workspace`, cloning the profile's
   * exemplars, a writer that inspects the workspace's files reading them under `placement.tree`; `profilesUnder` reads the profile under each model string the store's records say a request went out
   * under, asked once the document is admitted, so a store composing the document's request index composes each
   * request under the string it records. `model` is the request's model as the walk takes it (SessionWalk).
   */
  write(
    document: SessionDocument,
    profile: Profile,
    placement: Placement,
    profilesUnder: ProfilesUnder,
    model?: RequestModel,
  ): Promise<SessionFiles>;

  /**
   * Reads the probe's own session files and returns one record of each kind the writer clones, identity fields
   * blanked. `home` is the harness home the files were written under, standing still, for what a plug-in measures of it beside the files. The build stores the result under `Profile.exemplars`.
   */
  exemplars(files: SessionFiles, home: string): Promise<Exemplars>;
}

/**
 * One harness plug-in; `name` is the CLI's name for it and its folder under `src/harnesses/`, and `lines.current`
 * the harness version its shapes were measured at, which a session it reads need not match.
 */
/** The harness's own prose that spells a name slot's value as a word of its text, by slot: global patterns whose matches the build's census passes over. */
export type SlotProse = Readonly<Partial<Record<SlotName, readonly RegExp[]>>>;

/** What a live request was captured under: the model string and the provider identity the build runs under, and the turn's kind. */
export interface CapturedUnder {
  readonly model: string;
  readonly provider?: string;
  readonly kind: Turn["type"];
}

/**
 * The model a request runs under, settled once on the document as given, before any drop, and carried whole
 * through the provider resolution (`underProviders`, `profileProvider`). `given` is the caller's argument, refused
 * as given. `document` is the document's own name with the record that spelled it and the field's path
 * (rootModelName), in the document's own coordinates, refused at that path, which a reduction's removal map leaves as is.
 */
export type RequestModel =
  | { readonly source: "given"; readonly name: string }
  | ({ readonly source: "document" } & RootModel);
/** The vendor's published settings surface as the build read it: the sources with their digests, the schema document with every `$ref` dereferenced, and the keys the vendor's pages name beside it, each with a sub-schema drawn from the page. */
export interface PublishedSettings {
  readonly sources: readonly [SettingsSource, ...SettingsSource[]];
  readonly schema: JsonObject;
  readonly pages: readonly PageCandidate[];
}

/** The binary's own word on a laid settings file, read off a run's stderr: whether the file did not load or an entry was skipped, and the line saying so; the run laid one candidate, so the line is that candidate's whatever key it names. */
export interface SettingsRejection {
  readonly kind: "rejected" | "skipped";
  readonly report: string;
}

/**
 * How a harness's settings surface is measured and read: where the vendor publishes it, where the harness reads
 * its files, how a settings object is written, how the binary's own report is read, and how a probe turn is driven
 * so that report reaches stderr. Nothing here names a key or a value: the build measures them.
 */
export interface SettingsSpec {
  /** The published surface, fetched through `fetchText`. */
  published(fetchText: FetchText): Promise<PublishedSettings>;

  /** The settings file of each scope, under a placement root. */
  readonly files: Readonly<Record<Scope, PlacementPath>>;

  /** A settings object as the file's text. */
  encode(settings: JsonObject): string;

  /** The keys the binary reports on a run's stderr as not loaded or skipped; none for an empty report. */
  rejections(stderr: string): readonly SettingsRejection[];

  /** A name the binary's bytes carry whatever the version (its own settings file's name): the positive control of the byte scan, which refuses when it is absent. */
  readonly marker: string;

  /** The file whose bytes the scan reads for `binary`: a plug-in whose launcher runs a program beside it names the program; absent, the binary's own path. */
  scanned?(binary: Binary): string;

  /** One more user turn on the session, driven so the harness's own settings report reaches stderr (a text output mode where a json one keeps it); the request it sends is the same. */
  report(input: ResumeInput): Promise<void>;
}

/**
 * Where the root's provider came from, which every refusal of it takes its class and its coordinates from
 * (`refusedProvider`): the document's own record naming it (`record`, at its path on this document, which a
 * reduction's remapping reads back), or the request's settled model put on a root that lent none (`model`, refused
 * as the request settled it).
 */
export type RootSource =
  | { readonly kind: "record"; readonly record: RootProvider }
  | { readonly kind: "model"; readonly model: RequestModel };

/** The root's provider as `underProviders` settled it, with its source. */
export interface SettledRoot {
  readonly provider: string;
  readonly source: RootSource;
}

/**
 * A document resolved under its providers (`underProviders`): the provider-resolved view the derive reads (the
 * store writes the document as given and resolves its records itself), the root's provider with its source, none
 * where the root names none, and the string the request runs under as the plug-in reads the request's `model`,
 * the profile key's model: what follows the provider where the plug-in's reference grammar puts one before it,
 * the model's name otherwise, none where the request names none.
 */
export interface ResolvedSession {
  readonly document: SessionDocument;
  readonly root: SettledRoot | undefined;
  readonly model: string | undefined;
}

/** The root's provider as the document's own record names it (rootModelProvider), none where none does. */
export function recordedRoot(record: RootProvider | undefined): SettledRoot | undefined {
  return record === undefined
    ? undefined
    : { provider: record.provider, source: { kind: "record", record } };
}

/**
 * The refusal of the request's settled model, `fault` what is wrong with its spelling: a usage error naming the
 * argument where the caller gave it, else the document's own at the field that spelled it, in the document's own
 * coordinates (`original`), which a reduction's remapping leaves as is.
 */
export function refusedRequested(harness: string, model: RequestModel, fault: string): Error {
  const spelled = JSON.stringify(model.name);
  if (model.source === "given")
    return new Error(`the model ${spelled} given for the request ${fault}`);

  return new UnwritableDocumentError(`${spelled} ${fault}`, {
    harness,
    path: model.path,
    original: true,
  });
}

/**
 * The refusal of the root's provider or its entry, `why` the fault in its own words, from the root's source: at the
 * document's own record on this document; the request's model as `refusedRequested` refuses it, the argument a
 * usage error, the document's own at its record's provider in the document's own coordinates.
 */
export function refusedProvider(harness: string, source: RootSource, why: string): Error {
  if (source.kind === "record") {
    return new UnwritableDocumentError(why, { harness, path: source.record.path });
  }

  const { model } = source;
  if (model.source === "given") {
    return refusedRequested(harness, model, `resolves to no entry a request derives under: ${why}`);
  }

  return new UnwritableDocumentError(why, {
    harness,
    path: `${model.holder}.provider`,
    original: true,
  });
}

export interface Harness {
  readonly name: string;

  /** The harness versions its readers accept, `current` the verified version, with every behavior keyed on them. */
  readonly lines: Line;
  readonly launch: Launch;
  readonly session: SessionStore;

  /**
   * What marks the repository root this harness's own walks stop at above its cwd (its project resolve, its
   * instruction walk): a placement whose tree sits inside such a repository is refused, since a fenced run has the
   * tree alone where the harness here would read the repository. The `.git` entry for most; one that reads another
   * marker (a `.hg` directory, a `.jj` directory) names it too.
   */
  readonly repositoryMarkers: readonly RepositoryMarker[];

  /**
   * The wire the harness speaks under `model` and `provider`, the launcher's own where none is named: one name for
   * most harnesses, the provider entry's where the harness picks its wire by the entry; `run` is the fenced run
   * whose user home such a harness reads the configuration an entry of the caller's own is defined in, under the
   * environment the run starts from, the catalog's entries needing none.
   */
  dialect(model: string, provider?: string, run?: RunStart): DialectName;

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
   * The identity the launcher's own entry goes by in a store that names a provider on every session: a run naming
   * none is written and launched under it, and a trajectory naming it reads the profile under the model alone, as a
   * command naming it does. Absent where the launcher's own needs no identity in the store.
   */
  readonly ownProvider?: string;

  /**
   * The identity whose profile serves the document's root provider, as `underProviders` settled it (`root`, with
   * its source): the launcher's own or a declared one, for a harness where a session may run under an entry the
   * caller configured, which no profile is built under but whose wire a catalog identity's profile stands for.
   *
   * `model` is the request's settled model (RequestModel), none where the document names none. A settled name
   * that is no reference, or a selection its entry serves no request from, is refused as the caller's argument, or
   * at the record that spelled it. Absent where every provider a session names is an identity of the plug-in's own.
   *
   * @throws as `refusedProvider`, from the root's source: no identity's profile serves the root's entry
   */
  profileProvider?(root: SettledRoot, target: SessionTarget, model?: RequestModel): string;

  /**
   * What the plug-in says about `placement` before a request runs under it, one line each: what the harness reads
   * there and drops under a warning of its own (a malformed project configuration file), which the caller hears as
   * the harness's user would, since the derive reads as the harness reads and refuses nothing for it. Absent where
   * the plug-in has nothing to say about a placement; what refuses a placement is thrown where it is read, not said.
   *
   * @throws {Error} what the derive refuses about the placement (a project configuration setting a key the derive
   *   does not read), by its own message
   */
  placementNotices?(placement: Placement): readonly string[];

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
   * ever opened. The workspace is the session's cwd, which the fence shows as it stands, never laid.
   *
   * @throws {Error} the configuration names a relative path that walks out of its home, which the sandbox lays nothing of
   */
  placementPaths(placement: Placement): readonly HomePath[];

  /**
   * The wire paths whose content an owner other than the derive decides under a live comparison, by class and owner:
   * the home's, where a caller's home differs from the probe home in its tools or settings-driven fields, which `verify`
   * counts by class and never as drift; the launcher's, a token its own run changes against the session's, which
   * every comparison sets aside by class and never as drift.
   *
   * A home path is declared only where the home's content
   * has a leaf of its own; a leaf shared with the prompt is not, so a prompt drift there still fails.
   */
  readonly owned: readonly Owned[];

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
   * another way: the rule's note, value, and remedy where it has one, in place of the shared one's, the slot's kind
   * kept. The note is the reading's identity: the probe digest covers it and not the function, so a changed reader
   * carries a changed note, which rebuilds a stored profile on first use; a rule for a slot outside `slots` is
   * refused there.
   */
  readonly slotRules?: Readonly<Partial<Record<SlotName, SlotValueRule>>>;

  /**
   * The prose of this harness that spells a name slot's value as a word of its own text (a system prompt's listing
   * of model ids, a tool's description naming UTC), by slot, each a global pattern: no site, so nothing is marked or
   * filled there and the derive clones it, and the build's census passes over each match in place of an
   * `undeclared-site` row. A sentence that moves past its pattern is reported again. The probe digest covers it.
   */
  readonly slotProse?: SlotProse;

  /**
   * A live request as this harness sends it while its reading of every slot is the value its store pinned
   * (`session.pinned`): the notice it printed because a reading in `values.read` differs from `values.pinned` (a
   * date notice) lifted from the body in each form its compilers lay a text update, a message holding nothing else
   * gone with it, and a head field a provider derives from the body (an initiator) recomputed over the lifted body
   * under `under.kind`. A build reads every live request through it, so a profile built across midnight is the
   * profile built inside a day and its two runs compare alike; the derive renders the notice from the session. The
   * request as it is where nothing differs; absent on a plug-in whose store pins nothing.
   */
  withoutNotices?(live: LiveRequest, values: TurnValues, under: CapturedUnder): LiveRequest;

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

  /** This harness's settings surface, where the profile carries one: how the build measures it and the derive reads a user's files against it. Absent for a harness whose settings no profile measures. */
  readonly settings?: SettingsSpec;

  /**
   * The model strings, beside the one the request is derived under, whose profiles `deriveRequest` composes from
   * for `turn` on this document in `placement`: a thread resumed under another model names the one its last turn
   * ran under where the harness composes a request under it before the turn (a compaction under the previous
   * model, decided on the turn's kind, the home's settings, and the thread's count). The request path reads each
   * into `RequestProfiles.named` before the derive runs, since the derive is synchronous and starts no fenced
   * build, which a missing profile needs; the build reads none, and the derive's refusal by name is that member's
   * gap. A plug-in composing under the request's own string alone names none. A request composed under a named string is
   * held to that profile's exactness for the member it composes, and refuses by name where it is inexact.
   */
  namedModels(
    document: SessionDocument,
    profile: Profile,
    turn: Turn,
    placement: Placement,
    slots: SlotValues,
  ): readonly string[];

  /**
   * The request the harness would send at `turn`. The placement files (an AGENTS.md or CLAUDE.md, memory, skills)
   * are read from `placement` by the plug-in's own rules, each from the root the harness reads it under; the sandbox
   * and the CLI pass those directories. The derive starts nothing the placement configures: no hook, MCP server, or
   * plug-in it names runs, and where the request would depend on one's output the plug-in refuses with
   * `ExternalRunError`, naming the file and key, while the documents beside it stay read; `--live` leaves it to the
   * harness. The template plug-in's hooks file (gaps/example.md, its `external-runs` row) is the shape every
   * plug-in follows: a census of what the placement names (`externalRuns`), its first entry refused, and the live
   * run starting it under the fence selected (`none` included). The programs a derive runs are a plug-in's
   * project id's root-commit and hg readings, pinned to the repository's host places. `profiles.own` arrives as built, its slots marked: the plug-in fills what
   * it clones (`fillProfile`, with its own `slotSite`) and cuts the structure it regenerates in the marked text,
   * where no value can spell a boundary, filling the pieces around it (`fillText`, `fillSpliced`); `profiles.named`
   * holds the profile under each other string `namedModels` gave, which a request composed under that string
   * clones from the same way. `slots` holds every value for the request, the rules' answers for the placement with
   * the caller's fixed ones over them (the CLI's `--date` and `--model`). The derive reads an image's bytes from
   * `document.blobs` by digest, since the wire carries them inline. `history` says how the harness met the steps
   * that carry none of its rows; a plug-in whose `continuousHistory` is not derived is handed `resumed` alone.
   */
  deriveRequest(
    document: SessionDocument,
    profiles: RequestProfiles,
    turn: Turn,
    placement: Placement,
    slots: SlotValues,
    history: History,
    resultOrders?: ResultOrders,
  ): Request;
}

/**
 * The verified version as every refusal and notice names it, a reference the caller can name next: `the verified
 * version is <name>@<version>`, `verified` the plug-in's name at its line's current version. A caller who read it
 * never opens GAPS.md for the version.
 */
export function verifiedClause(verified: Required<HarnessRef>): string {
  return `the verified version is ${printHarnessRef(verified)}`;
}

/** `verifiedClause` for a line about `version` when it is another than the verified one; nothing at the verified version, which the line names already. */
export function verifiedClauseFor(
  verified: Required<HarnessRef>,
  version: string,
): string | undefined {
  return version === verified.version ? undefined : verifiedClause(verified);
}

/** The version a reference means, and the binary on PATH where the reference takes it from there; nothing where the version comes from the cache. */
export interface SettledVersion {
  readonly version: string;
  readonly binary: Binary | undefined;
}

/**
 * A named version with the binary on PATH where it reports that version, else none, the cache's to fetch; a binary
 * that fails its probe is none too, since the version is fetched or stored either way. The step `settleVersion` ends
 * on for `@<version>`, and the one `latest` takes once settled to a version.
 */
export async function versionOnPath(plugin: Harness, version: string): Promise<SettledVersion> {
  let binary: Binary | undefined;
  try {
    binary = await plugin.launch.binary();
  } catch {
    binary = undefined;
  }

  return { version, binary: binary?.version === version ? binary : undefined };
}

/**
 * The version a reference means, with the binary on PATH where the reference takes it from there: a bare name is
 * the plug-in's verified version and never the binary on PATH, which stays unread; `@installed` is that binary at
 * the version it reports; `@<version>` is as given, the binary on PATH when it reports that version. A version with
 * no binary here is the cache's, fetched on the first need.
 *
 * @throws {Error} `@installed` with no binary on PATH (the refusal names the verified version), the probe's own
 *   failure under `@installed` as it raised it, or `@latest`, which only `profile build` settles
 */
export async function settleVersion(plugin: Harness, ref: HarnessRef): Promise<SettledVersion> {
  if (ref.version === undefined) return { version: plugin.lines.current, binary: undefined };

  const verified = printHarnessRef({ name: plugin.name, version: plugin.lines.current });
  if (ref.version === LATEST) {
    throw new Error(
      `@latest is settled by profile build; run \`verbatim profile build ${plugin.name}@latest\`, then name the version it prints; the verified version is ${verified}`,
    );
  }

  if (ref.version === INSTALLED) {
    const binary = await plugin.launch.binary();
    if (binary === undefined) {
      throw new Error(
        `no installed ${plugin.name} binary on PATH; ${plugin.name} alone is the verified version ${verified}`,
      );
    }

    return { version: binary.version, binary };
  }

  return versionOnPath(plugin, ref.version);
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
 * The one line naming the versions a read session's store says (`writtenBy`) outside the plug-in's line, in the
 * store's order, or nothing when every one is inside it: `<name> session written by 1.4.0; this plug-in is verified
 * at 1.3.0`. Inside the line a version takes its own rule and needs no word; above the current the store is newer
 * than the verified version, and below the floor the plug-in read what no behavior refused.
 */
export function versionNotice(
  plugin: Harness,
  writtenBy: readonly string[] | undefined,
): string | undefined {
  const others = (writtenBy ?? []).filter((version) => !withinLine(plugin.lines, version));
  if (others.length === 0) return undefined;

  return `${plugin.name} session ${verifiedAt(plugin.lines.current, others.join(", "))}`;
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
 * the caller reads, the cause's own or, for a second refusal, the writer's defect spelled out. A document no drop
 * makes writable is never this error: that refusal surfaces as itself, the dropped fields on it.
 */
export class WriteAfterDropError extends Error {
  readonly dropped: readonly UnsupportedField[];

  constructor(dropped: readonly UnsupportedField[], cause: unknown, message: string) {
    super(message, { cause });
    this.name = "WriteAfterDropError";
    this.dropped = dropped;
  }
}

/** What a harness would start outside the process for a request: a hook, an MCP server, or a plug-in. */
export type ExternalRunKind = "hook" | "server" | "plug-in";

/** What every run carries: the file naming it, what that entry can contribute to the request, in the plug-in's words, and the GAPS row that measured or sourced that. */
interface NamedRun {
  readonly file: string;
  readonly effect: string;
  readonly row: string;
}

/**
 * One thing the harness would start outside the process, as a placement names it: a hook or an MCP server under
 * the key the file names it by; a plug-in under its key where a table names it, or by its manifest file alone.
 */
export type ExternalRun =
  | (NamedRun & { readonly kind: "hook" | "server"; readonly key: string })
  | (NamedRun & { readonly kind: "plug-in"; readonly key?: string });

const RUN_NOUNS: Readonly<Record<ExternalRunKind, string>> = {
  hook: "hook",
  server: "MCP server",
  "plug-in": "plug-in",
};

/**
 * The request depends on the output of something the harness would start outside the process, which the derive
 * never runs: refused where the placement is read, before anything is composed, the file and key named and
 * `--live` pointed at, which leaves it to the harness, `without` the flags a live run cannot take (the CLI names
 * them). The refusal fires on the entry's presence, so it never says the harness starts it.
 */
export class ExternalRunError extends Error {
  readonly run: ExternalRun;

  constructor(run: ExternalRun, without: readonly string[] = []) {
    const named = run.key === undefined ? run.file : `${run.file} sets ${run.key}`;
    const left = without.length === 0 ? "" : `, without ${without.join(" and ")}`;
    super(
      `${named}, ${run.effect}; the derive starts no ${RUN_NOUNS[run.kind]} outside the process (GAPS ${run.row}); run with --live${left}, which leaves it to the harness`,
    );
    this.name = "ExternalRunError";
    this.run = run;
  }
}

/**
 * The profile's derivation of the history asked for is inexact, so the derived request would be off; no request
 * is built. `live` or `requestCheck` reads the real binary instead. The message names each open kind with the note
 * of the first gap that opened it, the cause a reader acts on (a derive's refusal says why it refused), and, at a
 * version other than the one the plug-in is verified at, the verified version, where the derive is measured.
 * `under` is the model the profile was read under where it is another than the request's own: the one whose
 * profile the derive composes a request the harness sends before the turn from.
 */
export class InexactProfileError extends Error {
  /** The history whose rows are open: the one the derive ran under, which a session the harness wrote settles whatever was asked. */
  readonly history: History;

  constructor(
    harness: HarnessId,
    verified: string,
    history: History,
    open: readonly Gap[],
    under?: string,
  ) {
    const firsts = uniqBy(open, (gap) => gap.kind);
    const kinds = firsts.map((gap) => gap.kind);
    const causes = firsts.map((gap) => `${gap.kind}: ${gap.note}`);
    const clause = verifiedClauseFor({ name: harness.name, version: verified }, harness.version);
    const ref = `${printHarnessRef(harness)}${under === undefined ? "" : ` (the profile of ${under})`}`;
    super(
      `the derived request under the ${history} history is off for ${ref}: open gaps ${kinds.join(", ")} (${causes.join("; ")})${clause === undefined ? "" : `; ${clause}`}`,
    );
    this.name = "InexactProfileError";
    this.history = history;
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
 * dropped, and the element each list lost, which `removalOf` reads a path on the document as written back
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
 * @throws {UnwritableDocumentError} no drop makes the document writable: the attempt less the dropped fields refused it whole, the dropped fields on the error
 * @throws {WriteAfterDropError} the attempt less the dropped fields failed otherwise, a second refusal by fields as the writer's defect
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
    if (error instanceof UnwritableDocumentError) throw withDropped(error, refusal.fields);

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
  model?: RequestModel,
): Promise<Reduced> {
  const admit = async (reduced: SessionDocument) =>
    plugin.session.admit(reduced, profile, target, model);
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
  model?: RequestModel,
): Promise<DroppedWrite> {
  const { outcome: written, ...reduced } = await lessRefused(plugin, document, (reduced) =>
    plugin.session.write(reduced, profile, placement, profilesUnder, model),
  );

  return { ...reduced, written };
}

/** What a caller asks of a write: whether the writer's refusal is dropped through the one drop, and the request's model as settled (SessionWalk), the document's own under `to`, where no caller overrides it. */
export interface WriteAsk {
  readonly drop: boolean;
  readonly model?: RequestModel;
}

/**
 * The session written as `to` writes it, the one rule `to` and `request` share: the writer's own refusal, or with
 * `ask.drop` the fields it refused dropped first, through `writeLessRefused`.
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
  ask: WriteAsk,
): Promise<DroppedWrite> {
  const { drop, model } = ask;
  if (drop) return writeLessRefused(plugin, document, profile, placement, profilesUnder, model);

  const written = await plugin.session.write(document, profile, placement, profilesUnder, model);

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
  admit(harness, document.trajectory, (reduced) => ({
    fields: walk({ ...document, trajectory: reduced }, target),
    settle: () => undefined,
  }));
}
