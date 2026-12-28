// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send.
// The reference grammar is here too, because the profile file name is a printed reference.

import { resolve } from "node:path";
import type { Blobs } from "../atif/blobs.ts";
import type { AtifTrajectory } from "../atif/records.ts";
import type { ProbeSuite } from "../profile/probe/records.ts";
import type {
  Exemplars,
  NamedSpan,
  Profile,
  SlotName,
  SlotSite,
  SlotValues,
  Variation,
} from "../profile/records.ts";
import type { DialectName, Request } from "../request/records.ts";

const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;
declare const BEFORE_COMPACT: unique symbol;

/**
 * The input tokens the recorder reports in the last reply before a compact step, held against the context limit
 * the plug-in's env configures by the one of `underLimit`, `pastLimit`, and `unlimited` that fits how the harness
 * compacts; no other source makes one, so a usage the harness would compact on inside the turn is unrepresentable.
 */
export type TokensBeforeCompact = number & { readonly [BEFORE_COMPACT]: true };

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
  readonly path: string;
  readonly version: string;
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

/** A path under one root of a placement, relative to it: a file, or a directory read whole. */
export interface PlacementPath {
  readonly root: keyof Placement;
  readonly path: string;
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
 * How a harness is started: found or fetched, its home placed under the OS home and seeded, its environment set,
 * then resumed or compacted. The caller owns `into` and its removal, and `fetch` writes the binary under it. The
 * caller then passes the installed or the fetched binary to `resume` and `compact`.
 */
export interface Launch {
  /** The installed binary and the version it reports, or nothing when none is installed. */
  binary(): Promise<Binary | undefined>;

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
  placementPaths(placement: Placement): readonly PlacementPath[];

  /**
   * Where and how this harness prints a slot's canonical value: the text as it spells it (a date as
   * `Sun Dec 27 2026`, a git state as `yes`) and what it prints just before it (`Is directory a git repo: `),
   * empty for a path it prints in many places; `undefined` for a slot this harness never prints, which the finder
   * then never searches for, so a word of its prose that spells the value (`bash` in a tool's description) stays a
   * word. The finder marks the spelling at its site alone and the derive fills with it; with no `slotSite`, the
   * value itself is searched for and filled wherever it stands as a whole word.
   */
  slotSite?(name: SlotName, value: string): SlotSite | undefined;

  /**
   * What varies in a prompt or message text where the two probe runs disagreed: the span of the first run's text
   * the harness's own grammar owns around the variation (the whole timestamp or id, where the word diff cut out a
   * fragment such as the seconds of a clock) and its kind in the words of this harness's GAPS.md unstable rows
   * (`session-id`, `message-id`, `timestamp`). Both runs' texts come with their spans, so text that grew inside a
   * token is told from text inserted beside one. `spanNamer` builds this from a rule list. The plug-in throws by
   * name for a variation no grammar holds on both sides, which fails the build, since a variation no one can name
   * is a finding and not a profile row.
   */
  unstableSpan(variation: Variation): NamedSpan;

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
