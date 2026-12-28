// The plug-in contract a harness folder fills and the registry lists. `launch` runs the binary, `session` converts
// its store, `probe` is the suites the binary is driven through, `dialect` the wire it speaks, and `deriveRequest`
// the request it would send.
// The reference grammar is here too, because the profile file name is a printed reference.

import type { Blobs } from "../atif/blobs.ts";
import type { AtifTrajectory } from "../atif/records.ts";
import type { ProbeSuite } from "../profile/probe/records.ts";
import type { Exemplars, Profile, SlotName, SlotValues } from "../profile/records.ts";
import type { DialectName, Request } from "../request/records.ts";

const REF_GRAMMAR =
  /^(?<name>[a-z][a-z0-9-]*)(?:@(?<version>[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*))?$/;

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

/** The temp home and workspace a run happens in. */
export interface Placement {
  readonly home: string;
  readonly workspace: string;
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
 * How a harness is started: found or fetched, its home seeded, its environment set, then resumed or compacted. The
 * caller owns `into` and its removal, and `fetch` writes the binary under it. The caller then passes the installed or
 * the fetched binary to `resume` and `compact`.
 */
export interface Launch {
  binary(): Promise<Binary | undefined>;
  fetch(version: string, into: string): Promise<Binary>;
  seed(home: string): Promise<void>;
  env(input: EnvInput): Promise<Record<string, string>>;

  /** Continues the session under `sessionId`, or starts one under that id when the home holds none. */
  resume(input: ResumeInput): Promise<void>;

  compact(input: CompactInput): Promise<void>;
}

/** A session as ATIF: the document, and the bytes its media parts name by digest. */
export interface SessionDocument {
  readonly trajectory: AtifTrajectory;
  readonly blobs: Blobs;
}

/** The harness's session store: where a session lives under a home, and the conversion each way. */
export interface SessionStore {
  locate(home: string, id?: string): string;
  read(path: string): Promise<SessionDocument>;
  write(document: SessionDocument, profile: Profile, target: Placement): Promise<SessionFiles>;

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
   * A slot's canonical value as this harness writes it into its prompt (a date as `Sun Dec 27 2026`, a git state
   * as `yes`); the value itself when absent. The slot finder searches for this rendering and the derive fills with it.
   */
  slotText?(name: SlotName, value: string): string;
  /**
   * The request the harness would send at `turn`. The placement files (an AGENTS.md or CLAUDE.md, memory, skills)
   * are read from `placement` by the plug-in's own rules; the sandbox and the CLI pass those directories. `slots`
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
