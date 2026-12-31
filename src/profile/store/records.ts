// The profile of one harness version under one model string: what its probe showed when asked for that model, kept
// as one file in the cache and the only thing a conversion reads. A profile is exact or it is not. The two are
// different types, so one with an open gap cannot be served as exact. The cache paths are here because the file is
// named by the printed reference and the model string.
//
// env-paths is the library for per-platform cache directories, refused on one input: macOS with XDG_CACHE_HOME=/x set.
//   env-paths  -> ~/Library/Caches/verbatim-nodejs   XDG_CACHE_HOME unread on macOS, `-nodejs` appended
//   cacheRoot  -> /x/verbatim                         the documented root, XDG_CACHE_HOME first on every platform
// It also reads process.env and os.homedir() at its load, so no test can hand it an environment.

import { join, type PlatformPath, posix, win32 } from "node:path";
import { uniq } from "es-toolkit";
import { quote } from "shlex";
import { printHarnessRef } from "../../harnesses/contract/records/records.ts";
import type {
  HarnessId,
  Head,
  History,
  NamedSpan,
  Span,
  TextPart,
  Tool,
} from "../../request/records.ts";
import type { JsonKeys, JsonObject } from "../../shared/json.ts";
import type { SettingsProfile } from "../settings/read/records.ts";

const CACHE_DIR = "verbatim";
const PROFILES_DIR = "profiles";
const KEPT_DIR = "kept";
const BINARIES_DIR = "binaries";

// The characters a model string keeps in its file name; every other byte is percent-encoded, so a `/`, a `:`, a
// `[1m]`, or a capital reaches the disk as its own name, and two spellings never share a file on a case-insensitive disk.
const PLAIN = /[a-z0-9_-]/;

// The platform's own cache default, read after XDG_CACHE_HOME (PlatformCache).
const POSIX_CACHE: PlatformCache = { path: posix, variable: "HOME", under: [".cache"] };
const WINDOWS_CACHE: PlatformCache = { path: win32, variable: "LOCALAPPDATA", under: [] };

declare const CACHE_ROOT: unique symbol;

/** The model id the probe asks for when nothing names one, which the harness does not recognize: the default key of a harness version's profiles. */
export const PROBE_MODEL = "probe-model";

/** The exemplar kind the build stores the model's catalog entry under, where the plug-in's launch reads one (`Launch.catalog`). */
export const CATALOG_EXEMPLAR = "catalog";

/** The profile keys of the first turn's framing: where the build's rows and gaps say a text of it sits, and what the check holds to the grammar. */
export const FIRST_TURN_KEYS: JsonKeys = ["wrapping", "first_turn"];

/** The two digests a profile is built under, in the order a refusal names them. */
export const DIGEST_KINDS: readonly DigestKind[] = ["probe", "rules"];

// What each cause of staleness covers, as a refusal or a notice names what changed; the declared leaves are the grammar's and
// the launcher's alike.
const STALE_WORDS: Readonly<Record<StaleKind, string>> = {
  probe: "the probe suites, slot rules or declared leaves",
  rules: "the derive rules",
  shape: "the profile's shape",
};

/** An absolute cache root; `cacheRoot` is its only source, so no path function can be handed a relative one. */
export type CacheRoot = string & { readonly [CACHE_ROOT]: true };

/** A platform's own cache default, read after `XDG_CACHE_HOME`: its path grammar, the variable it reads, and the folders between that and the cache directory. */
interface PlatformCache {
  readonly path: PlatformPath;
  readonly variable: string;
  readonly under: readonly string[];
}

/**
 * A digest a profile is built under and serves derived under: `probe` over the probe suites, their trajectories,
 * the slot rules, and the leaves the plug-in declares, its grammar's and its launcher's (digest.ts, probeDigest);
 * `rules` over the sources the derived request follows (contract/harness/rules.ts).
 */
export type DigestKind = "probe" | "rules";

/** What makes a stored profile stale: a digest it was built under that moved, or its shape, which the current build does not read as a profile. */
export type StaleKind = DigestKind | "shape";

/** The digests a stored profile was built under that moved: one at least, in DIGEST_KINDS order. */
export type ChangedDigests = readonly [DigestKind, ...DigestKind[]];

/** Why a stored profile no longer stands: the digests that moved, or its shape alone, where the file is no profile the build reads. */
export type Staleness = ChangedDigests | readonly ["shape"];

/** The fence a profile was built inside; `none` means the real network was reachable. */
export type Fence = "bwrap" | "unshare" | "container" | "none";

/** A value the probe chose and later found in the prompt, or one a derive reads with no printed site (`worktree`); each has a rule that fills it at request time. */
export type SlotName =
  | "cwd"
  | "date"
  | "model"
  | "os"
  | "os-version"
  | "home"
  | "shell"
  | "git"
  | "git-user"
  | "worktree"
  | "project"
  | "token-budget"
  | "timezone"
  | "temp";

/**
 * Every slot's value for one request, by the rules and the caller's fixed ones (the CLI's `--date` and `--model`),
 * handed to the plug-in beside the profile it fills with them. A slot whose rule found no value (the shell with no
 * SHELL, git with no git on the host) is absent, and a fill that needs it refuses by its name.
 */
export type SlotValues = Partial<Record<SlotName, string>>;

/**
 * The slot values a live request printed: the ones read where the harness ran, and the ones the session's store
 * fixed for the turn (`Harness.session.pinned`), which the request prints where the prompt prints the slot while
 * the reading stands where the turn announces a change (a date notice on a later day). A body is read without
 * the announcement (`Harness.withoutNotices`), marked under both, and filled under the pinned values over the
 * read ones.
 */
export interface TurnValues {
  readonly read: Readonly<SlotValues>;
  readonly pinned: Readonly<SlotValues>;
}

/**
 * Where a harness prints a slot: `text` is the value as the harness spells it, `before` the text the harness prints
 * just before it, and `at` the wire leaf it fills with it, so the finder marks the value there and nowhere a word
 * happens to spell the same; `before` empty and `at` absent for a path, which the harness prints wherever it refers
 * to it.
 */
export interface SlotSite {
  /** What the harness prints just before the value; empty where the value opens the leaf, or is a path printed wherever it is referred to. */
  readonly before: string;

  /** The value as the harness spells it here. */
  readonly text: string;

  /** The wire leaf of a live body the harness fills with the value, spelled as `unstable_leaves` spell a path (an index as `*`); absent where it prints the value in any text. */
  readonly at?: string;

  /** The name of a spelling other than the canonical one (a path as its folder slug), which its marker carries as `{name:form}`; absent on the canonical spelling. */
  readonly form?: string;
}

/** The sites a harness prints a declared slot at: one at least, so a declared slot is never marked nowhere. */
export type SlotSites = readonly [SlotSite, ...SlotSite[]];

/** One run's text and a span of it. */
export interface VariedText {
  readonly text: string;
  readonly span: Span;
}

/**
 * One place two runs' texts disagree: the first run's text with the span the second did not reproduce, and the
 * second run's text with the span standing there; either span is empty where that run inserted or dropped text.
 */
export interface Variation {
  readonly first: VariedText;
  readonly second: VariedText;
}

/**
 * One wire leaf a rule declares the harness stamps its token into on every run: the leaf's pattern (an index as
 * `*`), the rule's kind, and the rule's grammar (its pattern with its flags, the rule's identity where two share a
 * kind). Read beside the leaves a build measured, listed by a build only where its runs disagreed there as any leaf
 * is, and owned by that rule alone. A stamped rule's leaf carries `token` too, the token its spans hold as its
 * pattern spells, so a moved token moves the probe digest.
 */
interface DeclaredLeaf {
  readonly path: string;
  readonly kind: string;
  readonly grammar: string;
  readonly token?: string;
}

/**
 * A message a harness adds to a request on its own timing, beside what the session's rows would have it send (a
 * listing announced again where a rescan lands before the request is assembled): the kind its GAPS.md unstable row
 * carries, the wire role it goes out under, the global pattern its whole text matches, or that the piece matches
 * where the harness joined it to the text of a message of that role, and the history it is added under, which a
 * comparison under the other history reads as the derive's difference (a resume reads the harness's rows). A
 * comparison lifts a live occurrence beyond the ones the derived request carries, the derive rendering the first
 * (an opening's listing); a kind it carries nowhere lifts nothing. The reading walks a body's `messages` list,
 * each item with `role` and `content`: the Messages and Chat wires.
 */
export interface UnstableMessage {
  readonly kind: string;
  readonly role: string;
  readonly pattern: RegExp;
  readonly history: History;
}

/**
 * A plug-in's grammar of what varies run to run: the token around a variation by its kind, nothing where no rule
 * holds, among the rules declaring the leaf at the wire path `at` where one is given and any does; `kinds` are
 * every kind its rules and its messages name, `leaves` the leaves its rules declare, `tokenOf` the token a stamped
 * rule's spans hold by the rule's kind (nothing for a kind no stamped rule names), `stampedLeaves` the leaves the
 * stamped rules declare, each once, where a comparison against a live request reads the derive's stamps and never
 * the grammar, and `messages` the messages the harness adds on its own timing, which a comparison lifts off the
 * live side where the other side lacks them.
 */
export interface UnstableNamer {
  (variation: Variation, at?: string): NamedSpan | undefined;
  readonly kinds: readonly string[];
  readonly leaves: readonly DeclaredLeaf[];
  readonly tokenOf: (kind: string) => RegExp | undefined;
  readonly stampedLeaves: readonly string[];
  readonly messages: readonly UnstableMessage[];
}

/** The system prompt as the probe saw it, each slot value replaced by its `{name}` marker. */
export interface Prompt {
  readonly text: string;
  readonly slots: readonly SlotName[];
  readonly unstable: readonly Span[];
}

/** The text a harness puts inside one block around a text that is not its own (a tool's result, the user's first text) before the model sees it. */
export interface TextFraming {
  readonly prefix: string;
  readonly suffix: string;
}

/** How a harness frames the user's first text in the first turn's message: the blocks beside the block holding it, and the text inside that block around it. */
export interface FirstTurnFraming {
  readonly blocks_before: readonly TextPart[];
  readonly text: TextFraming;
  readonly blocks_after: readonly TextPart[];
}

/** The fixed text a harness adds around the user's first text and around tool results, and its compaction prompt. */
export interface Wrapping {
  readonly first_turn: FirstTurnFraming;
  readonly tool_result: TextFraming;
  readonly compaction_prompt: string;
}

/** One record of each kind the harness stored during the probe, identity fields blanked, keyed by its kind name. */
export type Exemplars = Readonly<Record<string, JsonObject>>;

/**
 * One live request of the probe as the profile keeps it: its head, and its wire body, slot values replaced by
 * their markers throughout. The build captures it from the recorder log, and `deriveRequest` clones from it; a
 * wire leaf is named by its path from here (`body.messages[0].content`, `headers.anthropic-beta`, `query`). The
 * type is a JSON object's shape, so a walk over JSON values takes the record as it is. `turn` is the probe's
 * next-turn request, `compact` its compaction request (null where the harness made none), `process` the later
 * turn of one process, the continuous run's (null where the plug-in drives no process); `deriveRequest` clones
 * `turn` under the resumed history and `process` under the continuous one.
 */
export type LiveRequest = Head & {
  readonly body: JsonObject;
};

/** The probe's next-turn request and its compaction request; `compact` is null where the harness made no compaction request. */
export interface LiveRequests {
  readonly turn: LiveRequest;
  readonly compact: LiveRequest | null;
  /** A plug-in suite member's live request (`Harness.suite`) by the member's name, marked the same way, for a derive that composes from it. */
  readonly members: Readonly<Record<string, LiveRequest>>;
  /** The body the continuous derive clones from, the base suite's last user turn as one process sent it; null where no process ran. */
  readonly process: LiveRequest | null;
}

declare const MEMBER_NAME: unique symbol;

/** A suite member's name on the keys naming its live request, never empty; `memberNameOf` is its one source, which the schema's `propertyNames` and the plug-in census back at the maps. */
export type MemberName = string & { readonly [MEMBER_NAME]: true };

/**
 * `name` as a member's name, where it is one; `source` is what spelled it (a plug-in's suite, a diff entry's keys,
 * a profile's members map), which the refusal names.
 *
 * @throws {Error} the name is empty, which no suite declares and the profile's schema refuses
 */
export function memberNameOf(name: string, source: string): MemberName {
  if (name === "") throw new Error(`${source} names a member without a name`);

  return name as MemberName;
}

/** The keys under `request` naming one live request, and under `sessions` the session it continued: a fixed one's, or a member's by its name. */
export type RequestKeys =
  | readonly ["turn"]
  | readonly ["compact"]
  | readonly ["process"]
  | readonly ["members", MemberName];

/** The session each live request continued, `compact` and `process` null where there is no such request, a member's by its name. */
export interface RequestSessions {
  readonly turn: string;
  readonly compact: string | null;
  readonly process: string | null;
  readonly members: Readonly<Record<string, string>>;
}

/** A profile's live requests and the sessions they continued, as a derive clones them under one history. */
export interface ClonedRequests {
  readonly request: LiveRequests;
  readonly sessions: RequestSessions;
}

/**
 * `profile`'s live requests and their sessions as a derive clones them under `history`: as stored under the
 * resumed one; under the continuous one the process's later turn and the session it continued stand as the
 * turn's, `process` being the body that history clones.
 *
 * @throws {Error} the continuous history is asked of a profile holding no process body, built before the plug-in
 *   drove one process through the probe
 */
export function requestsUnder(profile: ClonedRequests, history: History): ClonedRequests {
  if (history !== "continuous") return profile;
  const { process } = profile.request;
  const session = profile.sessions.process;
  if (process === null || session === null) {
    throw new Error(
      "the profile holds no process body: it was built before the plug-in drove one process through the probe (GAPS continuous-history); rebuild it with profile build --rebuild",
    );
  }

  return {
    request: { ...profile.request, turn: process },
    sessions: { ...profile.sessions, turn: session },
  };
}

/** A call the harness made to the recorder besides the model turn. */
export interface SideCall {
  readonly method: string;
  readonly path: string;
}

/** A name the harness shows a model id under, read from its own listing: the label, and the id it stands for. */
export interface ModelLabel {
  readonly id: string;
  readonly label: string;
}

/** A wire leaf's path pattern from the live request's root: under its body, one of its headers, or the query, the grammar the schema's `leafPattern` spells. */
export type WireLeafPath = `body.${string}` | `headers.${string}` | "query";

/**
 * `path` as a wire leaf's path, where it is one.
 *
 * @throws {Error} the path stands under none of the three roots
 */
export function wireLeafPathOf(path: string): WireLeafPath {
  if (path === "query" || path.startsWith("body.") || path.startsWith("headers.")) {
    return path as WireLeafPath;
  }

  throw new Error(`${path} is no wire leaf: one stands under the body, a header, or the query`);
}

/** A wire leaf under one live request: the request's keys and the leaf's path pattern under it (`body.messages[*].content`). */
export interface WireLeaf {
  readonly request: RequestKeys;
  readonly leaf: WireLeafPath;
}

/** One row of GAPS.md: what kind of gap, and what the probe saw; it carries no wire leaf, which an undeclared-site row under unverified alone does. */
export interface Gap {
  readonly kind: string;
  readonly note: string;
  readonly wire?: undefined;
}

/** The kind of the unverified row a build adds where a name slot's value stands outside every declared site. */
export const UNDECLARED_SITE_KIND = "undeclared-site";

/** An undeclared-site row, under unverified alone: the kind and note, with the wire leaf typed where the site is one, which the check reads; the note spells it for the reader. */
export interface UndeclaredSiteGap {
  readonly kind: typeof UNDECLARED_SITE_KIND;
  readonly note: string;
  readonly wire?: WireLeaf;
}

/** An unverified row: a gap of any kind, or an undeclared-site row with its wire leaf. */
export type UnverifiedGap = Gap | UndeclaredSiteGap;

/** A wire leaf's key: the request's keys and the leaf, which two printed paths may share where a member's name holds a dot; nothing for a row without one. */
export function wireKey(gap: UnverifiedGap): string {
  return gap.wire === undefined ? "" : `${gap.wire.request.join(".")} ${gap.wire.leaf}`;
}

/** The history an open row decides: one of the two, or `both` where the shape does not enter (a writer's failure). */
export type OpenHistory = History | "both";

/** One open row: the gap, and the history it applies to, so the derive of one history is refused by its own rows alone. */
export interface OpenGap extends Gap {
  readonly history: OpenHistory;
}

/** One unstable row: the kind of token that varied, where (the prompt, or a turn's wire leaf), its span in the first run's text, and that text's excerpt. */
export interface UnstableRow {
  readonly kind: string;
  readonly where: string;
  readonly span: Span;
  readonly excerpt: string;
}

/**
 * The five gap lists, GAPS.md's own; `Open` is empty for an exact profile and non-empty for the rest, each row
 * naming the history it applies to. `settled` holds what the build dropped by design (the paths a writer refused
 * of a suite member) and never decides the shape.
 */
export interface Gaps<Open extends readonly OpenGap[] = readonly OpenGap[]> {
  readonly slots: readonly Gap[];
  readonly unstable: readonly UnstableRow[];
  readonly open: Open;
  readonly unverified: readonly UnverifiedGap[];
  readonly settled: readonly Gap[];
}

/** What names one profile: the harness version and the model string its build asked the harness for, as given, and the harness's provider identity the build ran under where the plug-in declares one; absent, the launcher's own. */
export interface ProfileKey {
  readonly harness: HarnessId;
  readonly model: string;
  readonly provider?: string;
}

/** What the probe established about a harness version under a model string, before the gaps decide which profile shape it is. */
export interface ProfileFields extends ProfileKey {
  readonly binary: string;
  readonly os: string;
  readonly built_at: string;
  readonly probe_digest: string;
  readonly rules_digest: string;
  readonly fence: Fence;
  readonly prompt: Prompt;
  readonly tools: readonly Tool[];
  readonly wrapping: Wrapping;
  readonly request: LiveRequests;
  readonly exemplars: Exemplars;
  readonly side_calls: readonly SideCall[];

  /**
   * The names the harness shows model ids under at this version, each with its id (`Launch.modelLabels`); a session
   * records the label, so a build or a request asked under one runs under its id, the profile stored there
   * (`modelUnder`). Empty for a harness that shows ids as they are.
   */
  readonly model_labels: readonly ModelLabel[];

  /**
   * The wire paths (an index as `*`) of the string and number leaves the two probe runs disagreed in under a token
   * the grammar names (a number by its decimal spelling, a creation time): `request --check` settles a difference
   * there by the grammar; `profile check` sets one aside whole unless `owned_leaves` has it. A leaf the plug-in's
   * rules declare is listed only where the runs disagreed there, as any leaf is: every comparison reads the
   * declaration from the plug-in beside these.
   */
  readonly unstable_leaves: readonly string[];

  /** The unstable leaves the grammar owned throughout (every difference between the two runs a token it names, no leaf under the pattern varying past it): `profile check` holds one to the grammar, the fixed text judged and the token set aside. */
  readonly owned_leaves: readonly string[];

  /** The session each live body continued: what the build masked where it measured the bodies, and `profile check` masks in each. */
  readonly sessions: RequestSessions;

  /** The harness's settings surface as the build measured it under this string, each key's effect on the request; null for a harness whose plug-in declares no settings surface. */
  readonly settings: SettingsProfile | null;
}

/** A profile whose derived request matched the live one byte for byte after slots; `open` is empty by type. */
export interface ExactProfile extends ProfileFields {
  readonly derived_exact: true;
  readonly gaps: Gaps<readonly []>;
}

/** A profile with at least one open gap; the derived request of a history its rows name is refused and `--live` is the way. */
export interface InexactProfile extends ProfileFields {
  readonly derived_exact: false;
  readonly gaps: Gaps<readonly [OpenGap, ...OpenGap[]]>;
}

/** The profile of one harness version under one model string. */
export type Profile = ExactProfile | InexactProfile;

/** Pair the probe's findings with its gaps; the open list picks the shape, so no caller sets `derived_exact`. */
export function profileOf(fields: ProfileFields, gaps: Gaps): Profile {
  const [first, ...rest] = gaps.open;
  if (first === undefined) {
    return { ...fields, derived_exact: true, gaps: { ...gaps, open: [] } };
  }

  return { ...fields, derived_exact: false, gaps: { ...gaps, open: [first, ...rest] } };
}

/** The kinds of a gap list, each once, in the list's order: what a line on a profile's open or settled gaps names. */
export function gapKinds(gaps: readonly UnverifiedGap[]): readonly string[] {
  return uniq(gaps.map((gap) => gap.kind));
}

/** The open rows that decide the derive of `history`: its own and the ones of both; empty where that derive is exact. */
export function openUnder(profile: Profile, history: History): readonly OpenGap[] {
  return profile.gaps.open.filter((gap) => gap.history === history || gap.history === "both");
}

/** A label the harness shows several ids under, which a session records alike, so no one id is the session's: the request asks for one by its id. */
export class AmbiguousLabelError extends Error {
  constructor(harness: HarnessId, label: string, ids: readonly string[]) {
    super(
      `${printHarnessRef(harness)} shows ${ids.length} ids under ${JSON.stringify(label)} (${ids.join(", ")}), and a session records the label alone; ask for one of them with --model`,
    );
    this.name = "AmbiguousLabelError";
  }
}

/**
 * The ids a string stands for by `labels`, the names the harness shows its ids under at one version (the plug-in's
 * listing at the build, the stored profiles' `model_labels` after): an id the harness lists stands for itself; a
 * label for the ids the harness shows it under, in the table's order; a string in no row for itself.
 */
export function idsUnder(
  labels: readonly ModelLabel[],
  model: string,
): readonly [string, ...string[]] {
  if (labels.some((entry) => entry.id === model)) return [model];

  const [first, ...rest] = uniq(
    labels.filter((entry) => entry.label === model).map((entry) => entry.id),
  );

  return first === undefined ? [model] : [first, ...rest];
}

/**
 * How a label the harness shows several ids under resolves: `run` refuses, since a build, a request or a check goes
 * under one id and a session records the label alone; `record` takes the first, since the ids' profiles record the
 * label alike and a writer runs nothing.
 */
export type LabelRule = "run" | "record";

/**
 * The model string a build or a read of the store asked under `model` goes by: the id it stands for (`idsUnder`),
 * since the harness records a label and sends the id, the first of several under `rule`. The build stores the
 * profile under what it gives; a read of the store under `run` asks it too, and one under `record` takes from
 * `idsUnder` the first id whose profile is stored.
 *
 * @throws {AmbiguousLabelError} under `run`, the harness shows several ids under the label
 */
export function modelUnder(
  harness: HarnessId,
  labels: readonly ModelLabel[],
  model: string,
  rule: LabelRule,
): string {
  const [first, ...rest] = idsUnder(labels, model);
  if (rest.length > 0 && rule === "run") {
    throw new AmbiguousLabelError(harness, model, [first, ...rest]);
  }

  return first;
}

/** The notice a label's resolution prints where it moved (`modelUnder` under `run`; the first stored id under `record`), once per operation: at the build, which stores the profile under `id`, and at a read of the store, which finds it there. */
export function labelNotice(harness: HarnessId, label: string, id: string): string {
  return `${printHarnessRef(harness)} shows ${id} under the name ${JSON.stringify(label)}, so the model is ${id}`;
}

/** An unstable row as a person reads it: its place, then the excerpt quoted; a span with no width is a place the other run put text, named alone. */
export function printUnstableRow(row: UnstableRow): string {
  if (row.span.start === row.span.end) return `an insertion at ${row.where}[${row.span.start}]`;

  return `${row.where}[${row.span.start}:${row.span.end}] ${JSON.stringify(row.excerpt)}`;
}

/** What changed since a profile was built, as a refusal or a notice says it: `the derive rules changed`, both kinds joined by `and`. */
export function changedClause(changed: Staleness): string {
  return `${[...changed].map((kind) => STALE_WORDS[kind]).join(" and ")} changed`;
}

/** `value` when it is an absolute path in `path`'s grammar, else nothing. XDG's rule for its variables, applied here to the platform's variable too. */
function absolutePath(path: PlatformPath, value: string | undefined): string | undefined {
  return value !== undefined && path.isAbsolute(value) ? value : undefined;
}

/**
 * The cache root: `$XDG_CACHE_HOME/verbatim` on every platform, else the platform's own default,
 * `$HOME/.cache/verbatim` on POSIX and `%LOCALAPPDATA%\verbatim` on Windows. XDG ignores an empty or relative
 * `XDG_CACHE_HOME`, and the platform's variable is read the same way, so the root is absolute or there is none. The
 * path grammar is `platform`'s, so a test pins one platform's root from another.
 *
 * @throws {Error} neither `XDG_CACHE_HOME` nor the platform's variable holds an absolute path
 */
export function cacheRoot(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): CacheRoot {
  const { path, variable, under } = platform === "win32" ? WINDOWS_CACHE : POSIX_CACHE;
  const configured = absolutePath(path, env.XDG_CACHE_HOME);
  if (configured !== undefined) return path.join(configured, CACHE_DIR) as CacheRoot;

  const base = absolutePath(path, env[variable]);
  if (base === undefined) {
    throw new Error(`no cache root: neither XDG_CACHE_HOME nor ${variable} is an absolute path`);
  }

  return path.join(base, ...under, CACHE_DIR) as CacheRoot;
}

/**
 * A model string as its file name: `[a-z0-9_-]` as it is, every other byte percent-encoded in UTF-8.
 *
 * encodeURIComponent keeps `A-Z` and `.!~*'()`, so `Opus` and `opus` would share one file on a case-folding disk.
 * filenamify replaces a reserved character with `!` and cuts to a default length of 100, so its name does not invert.
 */
export function modelFileName(model: string): string {
  let name = "";
  for (const byte of new TextEncoder().encode(model)) {
    const char = String.fromCharCode(byte);
    name +=
      byte < 0x80 && PLAIN.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }

  return name;
}

/**
 * The model string a file name spells: the canonical inverse of `modelFileName`, so a spelling the encoder never
 * writes (a capital, a percent-encoded plain letter) is no model file name.
 *
 * @throws {Error} the name is not one `modelFileName` wrote
 */
export function modelOfFileName(name: string): string {
  let model: string;
  try {
    model = decodeURIComponent(name);
  } catch {
    throw new Error(`${name} is not a model file name`);
  }
  if (modelFileName(model) !== name) throw new Error(`${name} is not a model file name`);

  return model;
}

// The provider follows the model in a file or folder name after this, which no encoded model or provider spells.
const PROVIDER_SEPARATOR = "@";

/** A key's file or folder name: the model's file name, then `@` and the provider's where the key has one. */
export function keyFileName(key: ProfileKey): string {
  const model = modelFileName(key.model);

  return key.provider === undefined
    ? model
    : `${model}${PROVIDER_SEPARATOR}${modelFileName(key.provider)}`;
}

/**
 * The key a file or folder name spells under a harness version: the canonical inverse of `keyFileName`.
 *
 * @throws {Error} the name is not one `keyFileName` wrote
 */
export function keyOfFileName(harness: HarnessId, name: string): ProfileKey {
  const at = name.indexOf(PROVIDER_SEPARATOR);
  const model = modelOfFileName(at === -1 ? name : name.slice(0, at));
  if (at === -1) return { harness, model };

  const provider = modelOfFileName(name.slice(at + 1));
  if (provider === "") throw new Error(`${name} is not a profile file name`);

  return { harness, model, provider };
}

/** The key a profile is stored and read under. */
export function profileKeyOf(profile: ProfileKey): ProfileKey {
  return {
    harness: profile.harness,
    model: profile.model,
    ...(profile.provider === undefined ? {} : { provider: profile.provider }),
  };
}

/** A model string as a listing or a label shows it: JSON-spelled, so one with a comma or a space reads as one entry. */
export function printModel(model: string): string {
  return JSON.stringify(model);
}

/** A key as a listing shows it under its version: the model JSON-spelled, then `under <provider>` where the key has one. */
export function printKeyModel(key: Pick<ProfileKey, "model" | "provider">): string {
  return key.provider === undefined
    ? printModel(key.model)
    : `${printModel(key.model)} under ${key.provider}`;
}

/** The reference, the model string and the provider as `profile build` takes them on a command line, each quoted for a shell. */
export function printProfileKey(key: ProfileKey): string {
  const provider = key.provider === undefined ? "" : ` --provider ${quote(key.provider)}`;

  return `${printHarnessRef(key.harness)} --model ${quote(key.model)}${provider}`;
}

/** The one file a conversion reads for a harness version under a model string and a provider. */
export function profilePath(root: CacheRoot, key: ProfileKey): string {
  return join(root, PROFILES_DIR, printHarnessRef(key.harness), `${keyFileName(key)}.json`);
}

/** Where `profile build --keep` leaves the probe's session files and requests of one build; the fetched binary stays in the binaries folder. */
export function keptDir(root: CacheRoot, key: ProfileKey): string {
  return join(root, KEPT_DIR, printHarnessRef(key.harness), keyFileName(key));
}

/** Where a version fetched for a build or a live run lives once fetched: the plug-in's folder, with the record that names the binary inside it. */
export function binaryDir(root: CacheRoot, harness: HarnessId): string {
  return join(root, BINARIES_DIR, printHarnessRef(harness));
}
