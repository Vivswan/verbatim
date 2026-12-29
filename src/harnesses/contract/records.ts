// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send.
// The reference grammar is here too, because the profile file name is a printed reference.

import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Blobs } from "../../atif/document/blobs.ts";
import { rootTrajectory } from "../../atif/document/model.ts";
import {
  type AtifTrajectory,
  type Extensible,
  type ExtensionRecord,
  type Trajectory,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../atif/document/records.ts";
import {
  DOCUMENT,
  type SchemaKind,
  TRAJECTORY_RECORD,
  typedAt,
} from "../../atif/schema/position.ts";
import { hydrate } from "../../atif/v2/hydrate.ts";
import type { ProbeSuite } from "../../profile/probe/runner/records.ts";
import type {
  Exemplars,
  Profile,
  SlotName,
  SlotSite,
  SlotValues,
  UnstableNamer,
} from "../../profile/store/records.ts";
import type { DialectName, Request } from "../../request/records.ts";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";

const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;
declare const BEFORE_COMPACT: unique symbol;

// A path into the document names a field from the root trajectory record down: a key per `.`, an index per `[n]`,
// a key no identifier spells (an extension namespace) per `["..."]` in JSON; another trajectory record whole, or a
// field of it, under `trajectories[k]`. Every writer spells a refusal in this one grammar and `withoutFields` reads it
// back, so what one names the other drops.
const PATH_TOKEN =
  /^(?:(?<first>[A-Za-z_][A-Za-z0-9_]*)|\.(?<key>[A-Za-z_][A-Za-z0-9_]*)|\[(?<index>0|[1-9]\d*)\]|\[(?<quoted>"(?:[^"\\]|\\.)*")\])/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const META = "meta";
const SESSIONS = "sessions";
const TRAJECTORIES = "trajectories";
const HEADER = "trajectory";
const STEPS = "steps";
const TRAJECTORY_ID = "trajectory_id";
const SESSION_ID = "session_id";
const MAX_PASSES = 100;
const EXTENSIONS = "extensions";

/** The reason every writer gives an extension under a namespace verbatim does not write. */
export const OTHER_NAMESPACE = "an extension under a namespace verbatim does not write";
const HEADER_EXTENSION = "no store writes an extension on the document header";
const DOCUMENT_RECORD = "an extension record the store does not read";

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
 * to that derivation says nothing a store lacks, so every writer passes it, and one that differs is refused, since
 * no store keeps a status or a rollup of its own and the next file would say the derivation instead.
 */
export const DERIVED_HEADER = ["status", "final_metrics"] as const;
/** The keys from a holder to the record the reader kept on it: under verbatim's namespace, every store's one place for it. */
export const RECORD_KEYS: readonly FieldKey[] = [
  "extensions",
  VERBATIM_EXTENSION_NAMESPACE,
  "record",
];
const DERIVED = "the file derives it from the steps, and this value differs from that derivation";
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
 * The input tokens the recorder reports in the last reply before a compact step, held against the context limit
 * the plug-in's env configures by the one of `underLimit`, `pastLimit`, and `unlimited` that fits how the harness
 * compacts; no other source makes one, so a usage the harness would compact on inside the turn is unrepresentable.
 */
export type TokensBeforeCompact = number & { readonly [BEFORE_COMPACT]: true };

/** One key of a field path: a property name, or an index into a list. */
export type FieldKey = string | number;

/** A plug-in's walk: every field of the document its store has no place for, each by its path. */
export type Walk = (document: AtifTrajectory) => UnsupportedField[];

/**
 * A plug-in's walk over the document bound for `target`, with the blobs and the placement its rules read: one
 * raw pass, its paths as the walk spells them; `refusalOf` folds each pass (foldEmptied) and repeats it on the
 * document less what it named, so the writer's refusal is the passes' fixed point.
 */
export type SessionWalk = (document: SessionDocument, target: SessionTarget) => UnsupportedField[];

/**
 * What a store's encoding keeps of a string: JSON read back by a JavaScript parser keeps a lone surrogate as its
 * escape (`any`); a UTF-8 column, a protobuf string, or JSON read by another language does not (`wellFormed`).
 */
export interface EncodingLimits {
  readonly strings: "any" | "wellFormed";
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

/** The element each list lost in a strip: the list's keys, JSON-spelled, to the indices on the document given. */
export type Removed = ReadonlyMap<string, ReadonlySet<number>>;

/** A document less some fields, and what each of its lists lost, as `keysBefore` reads a path on it back. */
export interface Stripped {
  readonly document: AtifTrajectory;
  readonly removed: Removed;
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

/**
 * The three roots a run has: the session's home and workspace, and the OS home the harness reads by `HOME` (its
 * `~/...` paths). A harness whose default store hangs from `HOME` has one directory under both names; neither ever
 * stands in for the other.
 */
export interface Placement extends SessionTarget {
  readonly osHome: string;
}

/** A path under one root of a placement, relative to it: a file, or a directory read whole. */
export interface PlacementPath {
  readonly root: keyof Placement;
  readonly path: string;
}

/** A root a plug-in names a path under: one of the placement's two homes, never the workspace, which is laid whole. */
export type HomeRoot = "home" | "osHome";

/** A path under one of the placement's homes, relative to it: a file, or a directory read whole; what a plug-in lists. */
export interface HomePath extends PlacementPath {
  readonly root: HomeRoot;
}

/** What the harness's environment must point at: the recorder's URL and the model id to ask for. */
export interface EnvInput extends Placement {
  readonly recorderUrl: string;
  readonly model: string;
}

/** A session to continue with one more user text, through the binary named. */
export interface ResumeInput extends Placement {
  readonly binary: Binary;
  readonly sessionId: string;
  readonly text: string;
}

/** A session to compact, through the binary named. */
export interface CompactInput extends Placement {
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

  /** One pass of this store's walk: every field of the document it has no place for, by path, from which `write` builds its refusal. */
  walk: SessionWalk;

  /** Writes the document as a session under `target.home` claiming `target.workspace`, cloning the profile's exemplars. */
  write(document: SessionDocument, profile: Profile, target: SessionTarget): Promise<SessionFiles>;

  /**
   * Reads the probe's own session files and returns one record of each kind the writer clones, identity fields
   * blanked. The build stores the result under `Profile.exemplars`.
   */
  exemplars(files: SessionFiles): Promise<Exemplars>;
}

/** One harness plug-in; `name` is the CLI's name for it and its folder under `src/harnesses/`. */
export interface Harness {
  readonly name: string;
  readonly dialect: DialectName;
  readonly launch: Launch;
  readonly session: SessionStore;
  readonly probe: readonly ProbeSuite[];

  /**
   * The paths under the placement's two homes this harness reads for a request, each a file or a directory read
   * whole: what a live run lays into the sandbox from a caller's homes and what `deriveRequest` reads, so nothing
   * else under a home is ever opened. The workspace is the session's cwd and is laid whole.
   */
  placementPaths(placement: Placement): readonly HomePath[];

  /**
   * Where and how this harness prints a slot's canonical value: the text as it spells it (a date as
   * `Sun Dec 27 2026`, a git state as `yes`) and what it prints just before it (`Is directory a git repo: `),
   * empty for a path it prints in many places; a second spelling (a workspace as its folder slug) is one more site
   * under a `form`; none for a slot this harness never prints, which the finder then never searches for, so a word
   * of its prose that spells the value (`bash` in a tool's description) stays a word. The finder marks each spelling
   * at its site alone and the derive fills with it; with no `slotSite`, the value itself is searched for and filled
   * wherever it stands as a whole word.
   */
  slotSite?(name: SlotName, value: string): readonly SlotSite[];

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
export function isDefaultLayout(
  placement: Placement,
  homeUnder: (osHome: string) => string,
): boolean {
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
 * The version a reference naming none means: the installed binary's.
 *
 * @throws {Error} no binary is installed, naming the `<name>@<version>` form to use instead
 */
export function installedVersion(ref: HarnessRef, installed: Binary | undefined): string {
  if (installed === undefined) {
    throw new Error(`no installed ${ref.name} binary; name a version as ${ref.name}@<version>`);
  }

  return installed.version;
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

  constructor(harness: string, fields: readonly UnsupportedField[]) {
    const unique = byPath(fields);
    const count = unique.length === 1 ? "one field" : `${unique.length} fields`;
    super(
      [
        `${harness} has no place for ${count} of the trajectory:`,
        ...unique.map((field) => `  ${field.path}: ${field.why}`),
      ].join("\n"),
    );
    this.name = "UnsupportedFieldsError";
    this.harness = harness;
    this.fields = unique;
  }

  /** Every refused path, in the order the writer named them. */
  get paths(): string[] {
    return this.fields.map((field) => field.path);
  }
}

/** Spell a path from its keys, the inverse of `fieldKeys`. */
export function fieldPath(...keys: readonly FieldKey[]): string {
  return keys
    .map((key, index) => {
      if (typeof key === "number") return `[${key}]`;
      if (!IDENTIFIER.test(key)) return `[${JSON.stringify(key)}]`;

      return index === 0 ? key : `.${key}`;
    })
    .join("");
}

// The key one token of a path spells: a bare or dotted name, an index, or a JSON string in brackets; a quoted
// token the JSON grammar refuses (a bad escape, a raw control character) is no key.
function keyOfToken(groups: Record<string, string | undefined>): FieldKey | undefined {
  const name = groups.first ?? groups.key;
  if (name !== undefined) return name;
  if (groups.index !== undefined) return Number(groups.index);

  try {
    return JSON.parse(groups.quoted ?? '""') as string;
  } catch {
    return undefined;
  }
}

/**
 * The keys of a path in the grammar.
 *
 * @throws {Error} the text is not a path in the grammar
 */
export function fieldKeys(path: string): FieldKey[] {
  const keys: FieldKey[] = [];
  let rest = path;
  while (rest !== "") {
    const match = PATH_TOKEN.exec(rest);
    // A bare name opens a path and nowhere else; after the first token a name needs its dot.
    const opening = rest === path;
    const misplaced = opening
      ? match?.groups?.key !== undefined
      : match?.groups?.first !== undefined;
    const key = match?.groups === undefined || misplaced ? undefined : keyOfToken(match.groups);
    if (match === null || key === undefined) {
      throw new Error(`malformed field path ${JSON.stringify(path)}`);
    }

    keys.push(key);
    rest = rest.slice(match[0].length);
  }

  if (keys.length === 0) throw new Error("an empty field path");

  return keys;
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
  for (const key of Object.keys(record)) {
    if (!kept.includes(key)) refuseField(out, [...at, key], why);
  }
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
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (!isJsonObject(payload) || !Object.hasOwn(payload, name)) return;

  const value = payload[name];
  const here = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, name];
  if (!isJsonObject(value)) {
    refuseField(out, here, words.shape ?? words.value);
    return;
  }
  if (Object.keys(own).some((key) => !isDeepStrictEqual(value[key], own[key]))) {
    refuseField(out, here, words.value);
    return;
  }
  refuseKeys(out, value, Object.keys(own), here, words.key);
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

/** The root trajectory's index (rootTrajectory), which the grammar leaves bare and every walk starts from. */
export function rootIndex(document: AtifTrajectory): number {
  return document.trajectories.indexOf(rootTrajectory(document));
}

/** The keys that put a path under trajectory record `index`: none for the root, which the grammar leaves bare. */
export function trajectoryKeys(document: AtifTrajectory, index: number): FieldKey[] {
  return index === rootIndex(document) ? [] : [TRAJECTORIES, index];
}

// Where a path's keys sit: on the document itself (`meta`, `sessions[i]`, `extensions[i]`), or in a trajectory
// record, `trajectories[k]` or the root's by default, with the keys inside it; there `steps` names the steps,
// `trajectory_id` and `session_id` the record's own ids, `trajectory` after an explicit `trajectories[k]` the header
// outright (the document's own keys), and any other first key a field of the header, as the grammar reads it.
function placeOf(
  keys: readonly FieldKey[],
): readonly [record: number | undefined, inside: readonly FieldKey[]] | undefined {
  const [first, second] = keys;
  const byIndex = typeof second === "number";
  if (first === META || ((first === SESSIONS || first === EXTENSIONS) && byIndex)) return undefined;

  const record = first === TRAJECTORIES && typeof second === "number" ? second : undefined;
  const inside = record === undefined ? keys : keys.slice(2);
  const [section] = inside;
  const named =
    section === STEPS ||
    section === TRAJECTORY_ID ||
    section === SESSION_ID ||
    (section === HEADER && record !== undefined);

  return [record, section === undefined || named ? inside : [HEADER, ...inside]];
}

/**
 * The keys a path names on the document: the header (`meta`), a session or extension record by its index, else a
 * trajectory record, bare for the root and under `trajectories[k]` otherwise; inside the record, `steps` names
 * its steps, `trajectory_id` and `session_id` its own ids, and every other key a field of its header
 * (`extensions["ns"]` the root's map, `extensions[i]` a document record).
 *
 * @throws {Error} the text is not a path in the grammar
 */
export function documentKeys(document: AtifTrajectory, path: string): FieldKey[] {
  const keys = fieldKeys(path);
  const place = placeOf(keys);
  if (place === undefined) return keys;

  const [record, inside] = place;

  return [TRAJECTORIES, record ?? rootIndex(document), ...inside];
}

/**
 * What the ATIF schema types at `keys`, read by position: the document's keys or the grammar's keys of a root
 * trajectory alike, since the grammar leaves `trajectories[k]` and the header's own key implicit and no header
 * field spells them.
 */
export function schemaAt(keys: readonly FieldKey[]): SchemaKind {
  const place = placeOf(keys);

  return place === undefined ? typedAt(DOCUMENT, keys) : typedAt(TRAJECTORY_RECORD, place[1]);
}

// A map with no keys; a list with no elements is not one (the document's `extensions` stays, emptied).
function isEmptyRecord(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

// A deeper path before its ancestor, and a later index before an earlier one, so no drop moves a path still to
// come; siblings of different names take any fixed order.
function laterFirst(a: readonly FieldKey[], b: readonly FieldKey[]): number {
  for (const [index, key] of a.entries()) {
    const other = b[index];
    if (other === undefined) return -1;
    if (key === other) continue;
    if (typeof key === "number" && typeof other === "number") return other - key;

    return String(other).localeCompare(String(key));
  }

  return b.length - a.length;
}

// The holder without `key`: a list without the element at that index, a record without that key.
function without(holder: unknown, key: FieldKey): unknown {
  if (Array.isArray(holder)) return holder.filter((_item, index) => index !== key);
  if (typeof holder !== "object" || holder === null) return holder;

  const { [key]: _gone, ...rest } = holder as Record<string, unknown>;

  return rest;
}

// Whether the document holds a field at `keys` in the shape the grammar means: an index into a list, a key an
// object owns (one holding undefined included, which a walker would meet again); a string index into a list or a
// list's own property names nothing, since `without` could not remove it.
function holds(document: AtifTrajectory, keys: readonly FieldKey[]): boolean {
  let value: unknown = document;
  for (const key of keys) {
    if (Array.isArray(value)) {
      if (typeof key !== "number" || key >= value.length) return false;
      value = value[key];
    } else if (isJsonObject(value) && typeof key === "string" && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return false;
    }
  }

  return true;
}

// The record indices among `keyed` that name a trajectory record whole.
function wholeRecords(keyed: readonly (readonly FieldKey[])[]): Set<number> {
  return new Set(
    keyed.flatMap((keys) =>
      keys[0] === TRAJECTORIES && keys.length === 2 ? [keys[1] as number] : [],
    ),
  );
}

// The ids whose extension records go with the records `keyed` drops whole: an id a surviving record still
// carries keeps them, since the link is by id.
function goneIds(document: AtifTrajectory, keyed: readonly (readonly FieldKey[])[]): Set<string> {
  const whole = wholeRecords(keyed);
  const kept = new Set(
    document.trajectories.flatMap((entry, index) =>
      whole.has(index) ? [] : [entry.trajectory_id],
    ),
  );

  return new Set(
    document.trajectories.flatMap((entry, index) =>
      whole.has(index) && !kept.has(entry.trajectory_id) ? [entry.trajectory_id] : [],
    ),
  );
}

// The value at `keys`, read over own properties alone, so a key the prototype would answer for names nothing.
function valueAt(document: unknown, keys: readonly FieldKey[]): unknown {
  let value = document;
  for (const key of keys) {
    if (Array.isArray(value) && typeof key === "number") value = value[key];
    else if (isJsonObject(value) && typeof key === "string" && Object.hasOwn(value, key)) {
      value = value[key];
    } else return undefined;
  }

  return value;
}

// The value with the holder at `keys` replaced by `update(holder)`: copied the way down over own properties (a
// computed key defines an own property, so `__proto__` and its kin are data like any other), the rest shared.
function updated(
  value: unknown,
  keys: readonly FieldKey[],
  update: (holder: unknown) => unknown,
): unknown {
  const [key, ...rest] = keys;
  if (key === undefined) return update(value);
  if (Array.isArray(value) && typeof key === "number") {
    return value.map((item, index) => (index === key ? updated(item, rest, update) : item));
  }
  if (isJsonObject(value) && typeof key === "string") {
    return { ...value, [key]: updated(value[key], rest, update) };
  }

  return value;
}

// The document without the field at `keys`, copied the way down and the rest shared; a path that names nothing
// drops nothing, and an extensions map (the schema's, by position) the drop emptied goes with it, since no reader
// writes an empty one.
function dropped(document: AtifTrajectory, keys: readonly FieldKey[]): AtifTrajectory {
  const key = keys.at(-1);
  if (key === undefined || !holds(document, keys)) return document;

  const parent = keys.slice(0, -1);
  const out = updated(document, parent, (holder) => without(holder, key)) as AtifTrajectory;
  const emptied = schemaAt(parent) === "namespaces" && isEmptyRecord(valueAt(out, parent));

  return emptied ? dropped(out, parent) : out;
}

// Each path's keys, one entry per field however the path spells it (bare or under the root's `trajectories[k]`).
function keysOfPaths(document: AtifTrajectory, paths: readonly string[]): FieldKey[][] {
  const byKeys = new Map(
    paths.map((path) => {
      const keys = documentKeys(document, path);

      return [JSON.stringify(keys), keys];
    }),
  );

  return [...byKeys.values()];
}

/**
 * The document without the fields at `paths`, each spelled as a writer's refusal spells it, and the element each
 * list lost by its index on `document`: an element named outright, a trajectory record whole, and the extension
 * records of a record gone, judged on the stripped list (a record whose link went in the same pass stays). A field
 * named twice drops once, a path that names nothing drops nothing, and an `extensions` map left empty goes.
 *
 * @throws {Error} a path is not in the grammar
 */
export function stripFields(document: AtifTrajectory, paths: readonly string[]): Stripped {
  const keyed = keysOfPaths(document, paths);
  const removed = new Map<string, Set<number>>();
  const remove = (list: readonly FieldKey[], index: number) => {
    const key = JSON.stringify(list);
    removed.set(key, (removed.get(key) ?? new Set()).add(index));
  };
  for (const keys of keyed) {
    const index = keys.at(-1);
    if (typeof index === "number" && holds(document, keys)) remove(keys.slice(0, -1), index);
  }
  const reduced = keyed.toSorted(laterFirst).reduce(dropped, document);
  const gone = goneIds(document, keyed);
  const explicit = removed.get(JSON.stringify([EXTENSIONS])) ?? new Set<number>();
  const given = document.extensions.flatMap((_record, index) =>
    explicit.has(index) ? [] : [index],
  );
  const extensions = reduced.extensions.filter((record, index) => {
    const kept = record.trajectory_id === undefined || !gone.has(record.trajectory_id);
    if (!kept) remove([EXTENSIONS], given[index] as number);

    return kept;
  });

  return { document: { ...reduced, extensions }, removed };
}

/**
 * The document `stripFields` leaves, the one given when `paths` is empty.
 *
 * @throws {Error} a path is not in the grammar
 */
export function withoutFields(document: AtifTrajectory, paths: readonly string[]): AtifTrajectory {
  return paths.length === 0 ? document : stripFields(document, paths).document;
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
 * What a write less the writer's refusal came to: the files, the document as written, the fields dropped, and the
 * element each list lost, which `keysBefore` reads a path on the document as written back through.
 */
export interface DroppedWrite {
  readonly written: SessionFiles;
  readonly document: SessionDocument;
  readonly dropped: readonly UnsupportedField[];
  readonly removed: Removed;
}

// The write as the writer takes it, whole: nothing dropped, nothing removed.
async function writeWhole(
  plugin: Pick<Harness, "session">,
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<DroppedWrite> {
  const written = await plugin.session.write(document, profile, target);

  return { written, document, dropped: [], removed: new Map() };
}

/**
 * Write the document through the store less what its writer refuses: whole when the writer takes it, else less
 * exactly the paths the refusal named, the one drop `to` and `request` take with `--drop-unsupported` and the build
 * shares.
 *
 * @throws {Error} the writer's defect: a refusal naming a path the document does not hold, before any drop
 * @throws {WriteAfterDropError} the write less the dropped fields failed, a second refusal as the writer's defect
 * @throws whatever else the first write throws, as it throws it
 */
export async function writeLessRefused(
  plugin: Pick<Harness, "name" | "session">,
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<DroppedWrite> {
  let refusal: UnsupportedFieldsError;
  try {
    return await writeWhole(plugin, document, profile, target);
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
    const written = await plugin.session.write(reduced, profile, target);

    return { written, document: reduced, dropped: refusal.fields, removed };
  } catch (error) {
    const message =
      error instanceof UnsupportedFieldsError
        ? `the ${plugin.name} writer refused again after dropping what it named, which is a defect of that writer: ${error.paths.join(", ")}`
        : messageOf(error);
    throw new WriteAfterDropError(refusal.fields, error, message);
  }
}

/**
 * The session written as `to` writes it, the one rule `to` and `request` share: the writer's own refusal, or with
 * `drop` the fields it refused dropped first, through `writeLessRefused`.
 *
 * @throws {UnsupportedFieldsError} the writer refused and dropping was not asked for; nothing is written
 * @throws as `writeLessRefused` otherwise
 */
export function writeSession(
  plugin: Pick<Harness, "name" | "session">,
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
  drop: boolean,
): Promise<DroppedWrite> {
  return drop
    ? writeLessRefused(plugin, document, profile, target)
    : writeWhole(plugin, document, profile, target);
}

// Each trajectory record's header as the ATIF layer derives it from the steps and the lineage alone, by index; a
// declared start_time stays, as hydrate keeps one on every write and the rollup's duration counts from it.
function derivedHeaders(document: AtifTrajectory): readonly Trajectory[] {
  const filled: readonly string[] = [...OWN_HEADER, ...DERIVED_HEADER];
  const bare = {
    ...document,
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      trajectory: Object.fromEntries(
        Object.entries(entry.trajectory).filter(([key]) => !filled.includes(key)),
      ) as unknown as Trajectory,
    })),
  };

  return hydrate(bare).trajectories.map((entry) => entry.trajectory);
}

/** Whether `keys` sit strictly under `ancestor`. */
export function strictlyUnder(keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean {
  return ancestor.length < keys.length && ancestor.every((key, index) => key === keys[index]);
}

/** Whether `keys` are `ancestor` or sit under it: the one prefix test every rule over named paths uses. */
export function atOrUnder(keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean {
  return ancestor.length <= keys.length && ancestor.every((key, index) => key === keys[index]);
}

/** Whether a path of the grammar names `ancestor` (keys, or a path) or a field under it. */
export function pathUnder(path: string, ancestor: string | readonly FieldKey[]): boolean {
  return atOrUnder(fieldKeys(path), typeof ancestor === "string" ? fieldKeys(ancestor) : ancestor);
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
 * Name each derived header field a record declares with a value other than the file would derive once the fields
 * `out` already names are dropped: a drop that takes a stop reason or a step moves the derivation, so a writer
 * calls this last and names the consequence in the same pass. A record refused whole is not looked at. A field
 * named whole takes with it what the earlier rules named beneath it (a leaf of its extensions, say), so nothing in
 * `out` sits under another path.
 */
export function refuseDerived(out: UnsupportedField[], document: AtifTrajectory): void {
  const paths = out.map((field) => field.path);
  const kept = withoutFields(document, paths);
  const derived = derivedHeaders(kept);
  // Each kept record's place on the document as given: the records dropped whole are the ones missing between.
  const whole = wholeRecords(keysOfPaths(document, paths));
  const given = document.trajectories.flatMap((_entry, index) => (whole.has(index) ? [] : [index]));
  for (const [index, entry] of kept.trajectories.entries()) {
    const at = trajectoryKeys(document, given[index] as number);
    for (const key of DERIVED_HEADER) {
      const declared = entry.trajectory[key];
      if (declared !== undefined && !isDeepStrictEqual(declared, derived[index]?.[key])) {
        refuseAbove(out, document, [...at, key], DERIVED);
      }
    }
  }
}

/**
 * Name the document-level records no store carries: every extension on the header, and each extension record
 * but the ones `kept` names (none, for a store that reads none).
 */
export function refuseDocumentRecords(
  out: UnsupportedField[],
  document: AtifTrajectory,
  kept: (record: ExtensionRecord) => boolean = () => false,
): void {
  if (isEmptyRecord(document.meta.extensions))
    refuseField(out, [META, EXTENSIONS], EMPTY_EXTENSIONS);
  for (const namespace of Object.keys(document.meta.extensions ?? {})) {
    refuseField(out, [META, EXTENSIONS, namespace], HEADER_EXTENSION);
  }
  for (const [index, record] of document.extensions.entries()) {
    if (!kept(record)) refuseField(out, [EXTENSIONS, index], DOCUMENT_RECORD);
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

function refuseLeaf(
  out: UnsupportedField[],
  value: unknown,
  keys: readonly FieldKey[],
  spell: Spell,
  limits: EncodingLimits,
): void {
  if (typeof value === "number" && !encodable(value)) {
    out.push({ path: spell(keys), why: ENCODED_NUMBER });
  } else if (
    typeof value === "string" &&
    limits.strings === "wellFormed" &&
    !value.isWellFormed()
  ) {
    out.push({ path: spell(keys), why: ENCODED_TEXT });
  }
}

// Whether `keys` name an extensions map of the document's own records under a document root, where an empty map
// or an empty namespace payload is a value no reader gives back; the schema says which key is one, by position.
function extensionsAt(keys: readonly FieldKey[], root: LeafRoot): boolean {
  return root === "document" && schemaAt(keys) === "namespaces";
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
  const extensions = extensionsAt(keys, root);
  if (!spelledKey(keys.at(-1), limits)) {
    out.push({ path: spell(keys), why: ENCODED_TEXT });
  } else if (extensions && isEmptyRecord(value)) {
    out.push({ path: spell(keys), why: EMPTY_EXTENSIONS });
  } else if (Array.isArray(value) || isJsonObject(value)) {
    refuseEntries(out, value, keys, walk, extensions);
  } else {
    refuseLeaf(out, value, keys, spell, limits);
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

// The grammar's spelling of a path's keys, the inverse of `documentKeys` on the same document: the header's own key
// stays implicit; the steps and the record's ids keep theirs.
function pathOfKeys(document: AtifTrajectory, keys: readonly FieldKey[]): string {
  const [first, index, section, ...rest] = keys;
  if (first !== TRAJECTORIES || typeof index !== "number" || section === undefined) {
    return fieldPath(...keys);
  }

  const at = trajectoryKeys(document, index);

  return section === HEADER ? fieldPath(...at, ...rest) : fieldPath(...at, section, ...rest);
}

/** Whether keys (the document's own, `trajectories[k]` first) are at or under a path `out` already names, so a later rule names nothing twice or beneath. */
export function skipNamed(out: readonly UnsupportedField[], document: AtifTrajectory): Skip {
  const named = out.map((field) => documentKeys(document, field.path));

  return (keys) => named.some((prefix) => atOrUnder(keys, prefix));
}

/**
 * Name, by path, every leaf of the trajectory and extension records whose value the store's encoding would not
 * give back as given: a number that is not finite, a negative zero, or an integer past 2^53 - 1, and, where the
 * store keeps strings well formed alone, a string or key with a lone surrogate. Nothing is named under a path
 * `out` already names, so a writer calls this after its own rules (a retained record's own validation first) and
 * the one-pass law holds; the document header and the session records are identity and not walked.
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
  for (const [index, record] of document.extensions.entries()) {
    refuseLeaves(out, record, [EXTENSIONS, index], walk);
  }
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
 * The keys on the document before `removed` left it of a path on the document after, as a function prepared once
 * for every path read through one removal: each index counts the elements the list kept before it, so every
 * element removed at or before its place moves it one on. `removed` maps a list's keys, JSON-spelled, to the
 * indices dropped from it.
 */
export function keysBeforeRemoval(removed: Removed): (keys: readonly FieldKey[]) => FieldKey[] {
  const ascending = new Map(
    [...removed].map(([list, lost]) => [list, [...lost].toSorted((a, b) => a - b)]),
  );

  return (keys) => {
    const before: FieldKey[] = [];
    for (const key of keys) {
      if (typeof key !== "number") {
        before.push(key);
        continue;
      }

      let index = key;
      for (const gone of ascending.get(JSON.stringify(before)) ?? []) {
        if (gone > index) break;
        index += 1;
      }
      before.push(index);
    }

    return before;
  };
}

/** `keysBeforeRemoval` for one path. */
export function keysBefore(removed: Removed, keys: readonly FieldKey[]): FieldKey[] {
  return keysBeforeRemoval(removed)(keys);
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
