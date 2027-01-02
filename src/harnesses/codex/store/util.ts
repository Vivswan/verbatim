// What the store, session, request and launch modules share: the verbatim extension of any holder, the thread id a trajectory id becomes,
// the one reading of an image URL, the one reading of a command output's exit line, the rollout file name taken
// apart and the files a store holds, and where a thread's rollout goes (the block rule is harness/blocks.ts, the
// base instructions session/assignments.ts).

import { type Dirent, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Order, Predicate, Schema } from "effect";
import { apply as applyMergePatch } from "json-merge-patch";
import { visit } from "neotraverse/safe";
import { v5, validate } from "uuid";
import { UUID } from "uuidv7";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import type { Sha256Urn, Step } from "../../../atif/document/records.ts";
import {
  type ExtensionRecord,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { instantOf, parseTimestamp } from "../../../atif/document/util.ts";
import { dataUrlOf, isMediaType } from "../../../shared/data-url.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { ancestorDirectories, isMissing, within } from "../../../shared/paths.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { encodable } from "../../contract/walk/walk.ts";
import {
  type ActionIdField,
  type ActionRule,
  type AdditionalToolsItem,
  type AgentMessageItem,
  ARCHIVED_SESSIONS_DIR,
  type CallItem,
  type ConfigurationUpdateItem,
  type ContextLine,
  ITEM_KINDS,
  type ItemKindRule,
  type KnownWebSearchAction,
  LOCAL_SHELL_ACTION_KEYS,
  type PairKind,
  type ResponseItem,
  ROLLOUT_FILE_NAME,
  SESSIONS_DIR,
  type SessionMetaLine,
  type TokenUsage,
  type TrajectoryExtension,
  WEB_SEARCH_KEYS_BY_TYPE,
} from "../harness/records.ts";

const EXIT_CODE_LINE = /^Process exited with code (?<code>-?\d+)$/m;
const UNKNOWN_IMAGE_TYPE = "image/*";
const BASE64_HEAD = ";base64,";

// The namespace of the thread a non-UUID trajectory id becomes, shared by the writer and the derivation.
const THREAD_NAMESPACE = "9b1e4a2c-7d3f-5e8a-9c6b-2f1d0e3a4b5c";

// The last year the rollout file name's four digits spell.
const LAST_NAMED_YEAR = 9999;

// The file name's stamp, `YYYY-MM-DDThh-mm-ss`: the day's length before the `T`, and the whole.
const STAMP_DATE_LENGTH = 10;
const STAMP_LENGTH = 19;

// The suffix Codex's compression worker adds to a rollout's name (`COMPRESSED_SUFFIX` in compression.rs).
const ZST_SUFFIX = ".zst";

// A UUID's hex digits without its hyphens.
const UUID_HEX_LENGTH = 32;

// A UUID's width, which a successor's count wraps at.
const UUID_BITS = 128;

// Codex's parser (uuid-rs `parse_str`) takes a thread id in four spellings, hyphenated, 32 hex digits, `urn:uuid:`
// and braced, the hex in either case, and matches the URN prefix's lower-case bytes alone; uuidv7's parser takes
// the same four and the prefix in any case, so that prefix is held here. The rollout schema's `uuid` admits the
// same four. The `uuid` library's validate and parse take the hyphenated form alone, so it cannot read them.
const URN_PREFIX = "urn:uuid:";

/** Whether a stored item is a control of the harness's (a `control` in ITEM_KINDS), which the reader gives a bare step: the tools declaration, the reasoning effort update, an agent message. */
export function isBareItem(
  item: ResponseItem,
): item is AdditionalToolsItem | ConfigurationUpdateItem | AgentMessageItem {
  return kindOf(item.type)?.side === "control";
}

/** The holder's data under the verbatim namespace, typed as the caller knows it; absent when it kept none. */
export function extensionOf<T>(holder: {
  readonly extensions?: Record<string, unknown>;
}): T | undefined {
  return holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as T | undefined;
}

/**
 * Whether a leaf comes back from the file as given: a number finite, no negative zero, and an integer within the
 * range JSON keeps exactly; a string well formed. The same rule the shared encoding check applies to every leaf;
 * the walk applies it first to the leaves a record cannot stand without, so the record goes whole in one pass.
 */
export function isSpelled(value: unknown): boolean {
  if (typeof value === "number") return encodable(value);

  return typeof value !== "string" || value.isWellFormed();
}

/** Whether a value is an id the rollout indexes by: a non-empty string (the walk claims no other, and no other pairs). */
export const spelledId: (value: unknown) => value is string = Schema.is(Schema.NonEmptyString);

/**
 * The hyphenated lower-case spelling of a UUID Codex's parser would take in any of its four forms, the one every
 * thread id is compared and written in; nothing for a value that is no such text.
 */
export function uuidSpelled(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.toLowerCase().startsWith(URN_PREFIX) && !value.startsWith(URN_PREFIX)) return undefined;

  try {
    return UUID.parse(value).toString();
  } catch {
    return undefined;
  }
}

/**
 * The thread id a trajectory is written under and derived for: its own id, lower-cased, when that is a UUID the
 * library accepts as a namespace (RFC 9562 version and variant, either case), else the v5 UUID minted from it.
 */
export function threadIdOf(trajectoryId: string): string {
  return validate(trajectoryId) ? trajectoryId.toLowerCase() : v5(trajectoryId, THREAD_NAMESPACE);
}

/**
 * Whether a command's output text says the process exited with a non-zero code, which is the one mark of a failed
 * call the rollout has: the reader sets `errored` from it, and the writer carries no other.
 */
export function exitedNonZero(output: string): boolean {
  const code = EXIT_CODE_LINE.exec(output)?.groups?.code;

  return code !== undefined && Number(code) !== 0;
}

/** The rule ITEM_KINDS gives an item type, none for a type the plug-in has no shape for. */
export function kindOf(type: unknown): ItemKindRule | undefined {
  return typeof type === "string" && Object.hasOwn(ITEM_KINDS, type)
    ? (ITEM_KINDS as Readonly<Record<string, ItemKindRule>>)[type]
    : undefined;
}

/** The rule of an item type the reader makes an action of (ITEM_KINDS), none for another type. */
export function actionRuleOf(type: unknown): ActionRule | undefined {
  const rule = kindOf(type);

  return rule?.form === "action" ? rule : undefined;
}

/** Whether an item type is a call's: a response item of the `action` form, whose output, where one exists, the action carries. */
export function isCallKind(type: unknown): type is CallItem["type"] {
  return actionRuleOf(type) !== undefined;
}

/** The field a call item's action id is read from (ITEM_KINDS `actionId`): the first that holds a string, none when none does. */
export function actionIdField(item: JsonObject): ActionIdField | undefined {
  return actionRuleOf(item.type)?.actionId.find((field) => typeof item[field] === "string");
}

/** The id a call item's action takes, the one rule the reader and the writer share: the value of the field actionIdField names. */
export function callIdOf(item: JsonObject): string | undefined {
  const field = actionIdField(item);

  return field === undefined ? undefined : (item[field] as string);
}

/** Whether a kept call item writes its id from the action's: the reader named the action by the item's own id. */
export function idWrittenFromAction(item: JsonObject): boolean {
  return actionIdField(item) === "id";
}

/** The key an output pairs with its call by, as Codex's `PairKey` has it: the pair kind and the call id. */
export interface PairKey {
  readonly kind: PairKind;
  readonly id: string;
}

/** What answers a call item, as `call_key` in `normalize.rs` keys it: its pair kind under its `call_id` when that is a string; none for a kind nothing answers or a call Codex wrote with a null call id. */
export function pairKeyOf(item: JsonObject): PairKey | undefined {
  const rule = kindOf(item.type);
  const kind = rule?.side === "message" || rule?.side === "control" ? undefined : rule?.pairs;

  return kind !== undefined && typeof item.call_id === "string"
    ? { kind, id: item.call_id }
    : undefined;
}

/** Whether an output of a pairing answers a call the reader reads as an ATIF action (ITEM_KINDS): a function or custom output does, a search output answers a carried call. */
export function pairAnswersAction(pairs: PairKind): boolean {
  return Object.values(ITEM_KINDS).some(
    (rule) => rule.side === "response" && rule.form === "action" && rule.pairs === pairs,
  );
}

/**
 * What the reader makes of a search output among the items of the response before it (`before`, the ones the
 * stream or the record has placed so far), the one classifier the reader, the planner and the writer share:
 * `carried` when the provider ran it (`execution` server, which `orphan_outputs` in `normalize.rs` leaves alone)
 * or no call id pairs it, one more item of the response; `paired` when a tool search call before it carries its
 * call id (`PairKey::Search`), the response's end as a call's output is; `unmatched` when its call id names no
 * such call, which the reader refuses. None for another kind.
 */
export function searchOutputReading(
  item: JsonObject,
  before: readonly { readonly item: JsonObject }[],
): "carried" | "paired" | "unmatched" | undefined {
  const rule = kindOf(item.type);
  if (rule?.side !== "output" || rule.pairs !== "search") return undefined;

  const key = item.execution === "server" ? undefined : pairKeyOf(item);
  if (key === undefined) return "carried";

  const called = before.some((own) => {
    const call = pairKeyOf(own.item);

    return (
      kindOf(own.item.type)?.side === "response" && call?.kind === "search" && call.id === key.id
    );
  });

  return called ? "paired" : "unmatched";
}

/** The kinds whose action object the reader reads into the arguments on declared keys alone. */
export type ActionKind = "local_shell_call" | "web_search_call";

/**
 * The keys of a call item's action the reader reads into the ATIF arguments, the one rule the reader and the
 * writer share: a local shell call's exec keys; a web search's by its action's type, the type alone for one the
 * pinned source does not name.
 */
export function actionKeysOf(kind: ActionKind, action: JsonObject): readonly string[] {
  if (kind === "local_shell_call") return LOCAL_SHELL_ACTION_KEYS;

  return WEB_SEARCH_KEYS_BY_TYPE[action.type as KnownWebSearchAction["type"]] ?? ["type"];
}

/**
 * Every key any variant of a call kind's action declares: what the writer takes out of a kept action before the
 * arguments render it anew, so a key one variant declares never rides into another as a retained extra.
 */
export function declaredActionKeys(kind: ActionKind): readonly string[] {
  if (kind === "local_shell_call") return LOCAL_SHELL_ACTION_KEYS;

  return [...new Set(Object.values(WEB_SEARCH_KEYS_BY_TYPE).flat())];
}

/**
 * How the item carries an image source, the one rule the writer and its walk share: by its blob when it names a
 * digest, else by the data URL it gives, else by its URL alone; `media` is the type the reader would give back
 * (`image/*` for a URL that names none).
 */
export type ImageCarriage =
  | { readonly by: "blob"; readonly digest: Sha256Urn }
  | { readonly by: "data"; readonly media: string; readonly bytes: Uint8Array | undefined }
  | { readonly by: "url"; readonly media: string };

/** The carriage of an image source. */
export function imageCarriage(source: {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
}): ImageCarriage {
  if (source.digest !== undefined) return { by: "blob", digest: source.digest };
  if (source.uri === undefined) return { by: "url", media: UNKNOWN_IMAGE_TYPE };

  const parsed = dataUrlOf(source.uri);
  if (parsed === undefined) return { by: "url", media: UNKNOWN_IMAGE_TYPE };

  return { by: "data", media: parsed.media ?? UNKNOWN_IMAGE_TYPE, bytes: parsed.bytes };
}

/** An image's source as the reader has it: a base64 data URL by its bytes' digest, any other URL as a reference. */
export interface ImageSource {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
  readonly media_type: string;
  readonly bytes?: Uint8Array;
}

/** The data URL an image by digest is written as: its media type as given, then its bytes in base64. */
export function blobDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType}${BASE64_HEAD}${Buffer.from(bytes).toString("base64")}`;
}

/**
 * Whether an image by digest would read back under its media type: a media type as RFC 2045 spells one, which
 * the data URL it is written as, read by the one decoder, gives back as given with the bytes as base64. A type
 * with parameters, a comma, a second slash, or a fragment mark comes back changed, or not as a data URL at all.
 */
export function mediaTypeCarried(mediaType: string): boolean {
  const back = dataUrlOf(blobDataUrl(mediaType, new Uint8Array()));

  return isMediaType(mediaType) && back?.base64 === true && back.media === mediaType;
}

/** The one reading of an image URL into a source: a base64 data URL's bytes come with it, by their digest. */
export function imageSourceOf(url: string): ImageSource {
  const parsed = dataUrlOf(url);
  const media_type = parsed?.media ?? UNKNOWN_IMAGE_TYPE;
  if (parsed?.bytes === undefined) return { uri: url, media_type };

  return { digest: sha256Urn(parsed.bytes), media_type, bytes: parsed.bytes };
}

/**
 * The UTC day and clock of an RFC 3339 date-time as the rollout file name spells them: the offset taken off and
 * the Date's own UTC rendering cut at the day and the clock (a leap second as the 59th the instant holds, since
 * Codex's name parser takes no 60th); nothing when the UTC year is outside the four digits the name spells, the
 * years the rendering spells in four digits too.
 *
 * date-fns's format and formatISO render the process zone (under TZ=America/New_York, 03:00Z on a January day is
 * 22:00 the day before).
 */
export function rolloutStamp(
  text: string,
): { readonly date: string; readonly clock: string } | undefined {
  const parsed = parseTimestamp(text);
  if (parsed === undefined) return undefined;

  const at = new Date(parsed.seconds * 1000);
  const year = at.getUTCFullYear();
  if (year < 0 || year > LAST_NAMED_YEAR) return undefined;

  const iso = at.toISOString();

  return {
    date: iso.slice(0, STAMP_DATE_LENGTH),
    clock: iso.slice(STAMP_DATE_LENGTH + 1, STAMP_LENGTH),
  };
}

/**
 * The earliest start Codex resumes, in milliseconds since the epoch: it reads a thread's start back in milliseconds
 * and takes a count before 2020 as seconds (`epoch_millis_to_datetime` in its state crate), so the smallest count
 * whose thousandfold its calendar still holds (measured: 1969-09-26T12:49:58.772Z resumes, one millisecond earlier
 * fails).
 */
export const EARLIEST_RESUMED_START_MS = -8334601228;

/** Whether Codex could have stamped `text` on a rollout line: the file name spells its UTC day (rolloutStamp) and resume reads it back (EARLIEST_RESUMED_START_MS on). */
export function stampedByCodex(text: string): boolean {
  const instant = instantOf(text);

  return (
    instant !== undefined &&
    instant >= EARLIEST_RESUMED_START_MS &&
    rolloutStamp(text) !== undefined
  );
}

// Codex parses the stamp as a calendar time (rollout_file_name.rs) and lists no file named otherwise: the
// repository's RFC 3339 parser refuses the same stamps once the clock is spelled its way, a leap second apart,
// which it names and Codex's parser takes no 60th of.
function isUnlistableStamp(stamp: string): boolean {
  const clock = stamp.slice(STAMP_DATE_LENGTH + 1).replaceAll("-", ":");
  const parsed = parseTimestamp(`${stamp.slice(0, STAMP_DATE_LENGTH)}T${clock}Z`);

  return parsed === undefined || parsed.leap;
}

/**
 * A rollout file name taken apart: its stamp, the thread's id, the rollout's own (the thread's where the name
 * carries one id), and whether the file is a compressed one (`.jsonl.zst`), which this plug-in does not read.
 */
export interface RolloutName {
  readonly stamp: string;
  readonly threadId: string;
  readonly rolloutId: string;
  readonly compressed: boolean;
}

/** A rollout file under a store root: its name taken apart, and its path. */
export interface RolloutFile extends RolloutName {
  readonly path: string;
}

/**
 * The name taken apart, its ids in the hyphenated lower-case spelling whatever spelling Codex's parser took them
 * in (`ThreadId::from_string` takes the four UUID forms, either case); nothing for a name off the grammar.
 */
export function parseRolloutName(name: string): RolloutName | undefined {
  const groups = ROLLOUT_FILE_NAME.exec(name)?.groups;
  if (groups?.stamp === undefined || groups.id === undefined) return undefined;

  const threadId = uuidSpelled(groups.id);
  const rolloutId = groups.rollout === undefined ? threadId : uuidSpelled(groups.rollout);
  if (threadId === undefined || rolloutId === undefined) return undefined;

  return { stamp: groups.stamp, threadId, rolloutId, compressed: groups.zst !== undefined };
}

/** The name as Codex renders one (`RolloutFileName::render`): the rollout id after an underscore only where it is not the thread's. */
export function renderRolloutName(name: RolloutName): string {
  const suffix = name.rolloutId === name.threadId ? "" : `_${name.rolloutId}`;

  return `rollout-${name.stamp}-${name.threadId}${suffix}.jsonl${name.compressed ? ZST_SUFFIX : ""}`;
}

/**
 * Codex's order of a thread's rollouts, the one it resumes last (`find_thread_path_by_id_from_filenames` in
 * list.rs): the name's stamp, then the rollout id, a UUIDv7 that tells two files of one second apart, both in the
 * code-unit order a lower-case hyphenated UUID shares with its bytes.
 */
export const compareRollouts: Order.Order<RolloutName> = Order.Struct({
  stamp: Order.String,
  rolloutId: Order.String,
});

// The found files in Codex's order, then by path, for a listing that reads the same way twice.
const BY_ROLLOUT_THEN_PATH: Order.Order<RolloutFile> = Order.combine(
  compareRollouts,
  Order.mapInput(Order.String, (file: RolloutFile) => file.path),
);

/** How far a store root is read: its whole tree (a home's day folders), or the one directory. */
export type RootDepth = "tree" | "directory";

/** Where a lineage's files are looked for: the roots, and how deep. */
export interface LineageRoots {
  readonly roots: readonly string[];
  readonly depth: RootDepth;
}

// A walk of its own, not the shared `pathsUnder`: a root that is not there holds none where pathsUnder throws,
// the `directory` depth reads one level where it reads the tree, and the order is Codex's where it sorts paths.
function entriesUnder(root: string, depth: RootDepth): Dirent[] {
  try {
    return readdirSync(root, { recursive: depth === "tree", withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }
}

/**
 * Every rollout file under `roots` in Codex's order, a root that is not there holding none: a file symlink is
 * passed over, as Codex's scan passes it (`existing_regular_rollout_path` in rollout_lineage.rs), so is a name whose
 * stamp Codex cannot parse (it lists none), and so is a compressed file beside its own plain one
 * (`should_skip_compressed_sibling` in compression.rs).
 *
 * @throws {Error} a root is there and cannot be read
 */
export function rolloutsUnder(roots: readonly string[], depth: RootDepth): RolloutFile[] {
  const found: RolloutFile[] = [];
  for (const root of roots) {
    for (const entry of entriesUnder(root, depth)) {
      const name = parseRolloutName(entry.name);
      if (entry.isFile() && name !== undefined && !isUnlistableStamp(name.stamp)) {
        found.push({ ...name, path: join(entry.parentPath, entry.name) });
      }
    }
  }

  const plain = new Set(found.filter((file) => !file.compressed).map((file) => file.path));

  return found
    .filter((file) => !file.compressed || !plain.has(file.path.slice(0, -ZST_SUFFIX.length)))
    .toSorted(BY_ROLLOUT_THEN_PATH);
}

/**
 * Where a rollout's history base is looked up: the `sessions` and `archived_sessions` trees of the home the
 * file sits in (the nearest directory above it named as either, as Codex keeps a lineage inside one home), else
 * the file's own directory alone, for a pair laid side by side outside any home.
 */
export function lineageRootsOf(path: string): LineageRoots {
  const file = resolve(path);
  const store = ancestorDirectories(dirname(file)).find((dir) =>
    [SESSIONS_DIR, ARCHIVED_SESSIONS_DIR].includes(basename(dir)),
  );
  if (store === undefined) return { roots: [dirname(file)], depth: "directory" };

  const home = dirname(store);

  return { roots: [join(home, SESSIONS_DIR), join(home, ARCHIVED_SESSIONS_DIR)], depth: "tree" };
}

// What the home holds that this write cannot stand beside, refused by the file's name before anything is written
// (a file at a path to be written is this thread's own earlier write, overwritten as a single file is): Codex finds
// a base by the rollout id in any file name of the home, sessions and archived alike
// (`find_rollout_path_by_rollout_id`), and resumes a thread at its newest active file by name, archived storage
// read on a miss alone (`thread_rollout_resolver.rs`), so a later active file of this thread would keep another
// history active.
export function checkHomeHolds(home: string, id: string, laid: readonly RolloutFile[]): void {
  const own = new Map(laid.map((file) => [file.rolloutId, file.path]));
  const newest = laid.at(-1);
  const active = join(home, SESSIONS_DIR);
  for (const file of rolloutsUnder([active, join(home, ARCHIVED_SESSIONS_DIR)], "tree")) {
    if (own.get(file.rolloutId) === file.path) continue;
    if (own.has(file.rolloutId)) {
      throw new Error(
        `${home} holds ${file.path}, whose rollout id ${file.rolloutId} this thread's ${own.get(file.rolloutId)} would carry too, so Codex could read either as a base; move or remove it first`,
      );
    }

    const outranks =
      file.threadId === id && newest !== undefined && compareRollouts(file, newest) >= 0;
    if (outranks && within(active, file.path)) {
      throw new Error(
        `${home} holds ${file.path}, which Codex would resume over this thread's ${newest.path} by its name, so the written history would not be the thread's; move or remove it first`,
      );
    }
  }
}

/** The event Codex takes a resumed thread's settings from, and the line kind it rides in. */
export const THREAD_SETTINGS_APPLIED = "thread_settings_applied";
const EVENT_MSG = "event_msg";

/** A line as every reading of a settings event needs it: its kind and its payload, a kept line or the one the writer lays. */
export interface KindedLine {
  readonly type: string;
  readonly payload: unknown;
}

// The enums `ThreadSettingsSnapshot` types its plain fields with (protocol.rs and config_types.rs at the tag):
// `ApprovalsReviewer` with its serde alias, `ReasoningSummaryConfig`, and `Personality` (friendly and pragmatic move
// nothing in the request, measured; none strips a section of the instructions, which no fenced run measured).
const APPROVALS_REVIEWER = Schema.Literals(["user", "auto_review", "guardian_subagent"]);
export const SUMMARY_LEVELS = ["auto", "concise", "detailed", "none"] as const;
export const PERSONALITY = Schema.Literals(["none", "friendly", "pragmatic"]);
// `AbsolutePathBuf` as Codex deserializes it with no base guard: an absolute path; a relative or empty one fails the
// line (whether a guard higher in the resume stack admits one is unverified).
const ABSOLUTE = Schema.makeFilter((value: string) => isAbsolute(value), {
  expected: "an absolute path",
});
const AbsolutePath = Schema.String.check(ABSOLUTE);
// A structure read to its presence alone: serde fails a required field that is missing or null.
const Present = Schema.Unknown.check(
  Schema.makeFilter(Predicate.isNotNullish, { expected: "a value" }),
);
const Optional = Schema.optionalKey;

/**
 * `ThreadSettingsSnapshot` as serde decodes a `thread_settings_applied` line's settings (protocol.rs at the tag),
 * the one reading every reader shares: the launcher's provider, the resume's cwd, and the writer's acceptance once
 * its fill stands. The plain fields are typed; `approval_policy`, `permission_profile` and `collaboration_mode` are
 * read to their presence; a key past these passes as serde passes it.
 */
const THREAD_SETTINGS_SNAPSHOT = Schema.Struct({
  model: Schema.String,
  model_provider_id: Schema.String,
  approval_policy: Present,
  approvals_reviewer: APPROVALS_REVIEWER,
  requested_approvals_reviewer: Optional(Schema.NullOr(APPROVALS_REVIEWER)),
  permission_profile: Present,
  cwd: AbsolutePath,
  runtime_workspace_roots: Optional(Schema.NullOr(Schema.Array(AbsolutePath))),
  spawn_environment_ids: Optional(Schema.NullOr(Schema.Array(Schema.String))),
  service_tier: Optional(Schema.NullOr(Schema.String)),
  reasoning_effort: Optional(Schema.NullOr(Schema.NonEmptyString)),
  reasoning_summary: Optional(Schema.NullOr(Schema.Literals(SUMMARY_LEVELS))),
  personality: Optional(Schema.NullOr(PERSONALITY)),
  collaboration_mode: Present,
  disabled_plugin_ids: Optional(Schema.Array(Schema.String)),
});

/** A settings snapshot as the schema decodes it, the plain fields typed and the structures unknown past their presence. */
export type ThreadSettingsSnapshot = Schema.Schema.Type<typeof THREAD_SETTINGS_SNAPSHOT>;

// Whether `settings` decodes as a `ThreadSettingsSnapshot` (THREAD_SETTINGS_SNAPSHOT); settingsOf reads a line by it.
const decodesAsSettings: (settings: unknown) => settings is ThreadSettingsSnapshot =
  Schema.is(THREAD_SETTINGS_SNAPSHOT);

/**
 * A path as `AbsolutePathBuf`'s deserialize absolutizes an absolute one (`absolutize.rs`: `.` dropped, `..` popped,
 * the separators collapsed, no trailing one), which `resolve` spells the same way; a relative one, which the
 * snapshot schema refuses and a header carries as spelled (`PathBuf`), is left as it is.
 */
export function absolutized(path: string): string {
  return isAbsolute(path) ? resolve(path) : path;
}

/**
 * The decodable settings a `thread_settings_applied` line carries, whatever thread the event names; none for
 * another line or one Codex skips: a snapshot that does not decode, or a `thread_id` present and no UUID
 * (`Option<ThreadId>`, absent or null allowed). The one reading of the event: the launcher's provider, the
 * resume's cwd and record, and the writer's acceptance (session/snapshot.ts) all take the line through it.
 */
export function settingsOf(line: KindedLine): ThreadSettingsSnapshot | undefined {
  if (line.type !== EVENT_MSG || !isJsonObject(line.payload)) return undefined;
  if (line.payload.type !== THREAD_SETTINGS_APPLIED) return undefined;

  const { thread_id, thread_settings } = line.payload;
  if (Predicate.isNotNullish(thread_id) && uuidSpelled(thread_id) === undefined) return undefined;

  return decodesAsSettings(thread_settings) ? thread_settings : undefined;
}

/**
 * The provider a thread resumes under, read from one rollout file as Codex's startup backfill reads it
 * (`metadata.rs` in the rollout crate backfills the files in path order, `extract.rs` in the state crate reads
 * each): the header's `model_provider`, displaced by the `model_provider_id` of each later
 * `thread_settings_applied` event whose snapshot decodes, whatever thread the event names; nothing where no line
 * names one. Measured on 0.179.0 in the fence: another thread's later event decides, and a lineage's newest file
 * alone decides, its base's event unread (GAPS `model-provider`). The launcher reads this; the derivation reads the
 * provider as written (`writtenProvider`, `recordsProvider` over the leaf lines); the reader gives the launcher's
 * own name under a header naming none back as none (`namedProvider`, read.ts).
 */
export function providerOf(
  meta: { readonly model_provider?: string },
  lines: readonly KindedLine[],
): string | undefined {
  let provider = meta.model_provider;
  for (const line of lines) {
    const named = settingsOf(line)?.model_provider_id;
    if (typeof named === "string") provider = named;
  }

  // An empty provider is one the backfill replaces with the config's default (`extract.rs`), so none is named.
  return provider === "" ? undefined : provider;
}

/** A rollout name with the UTC day its stamp names (`YYYY-MM-DD`), the directory it sits under in a sessions tree. */
export interface DatedName extends RolloutName {
  readonly day: string;
}

/** A retained rollout name the writer keeps, under the thread's id, with its rollout id. */
export interface KeptName extends DatedName {
  readonly kind: "kept";
}

/** What a retained rollout name is to the writer: the name kept under the thread's id, or why the writer does not keep it. */
export type KeptNameFate =
  KeptName | { readonly kind: "off-grammar" | "unlistable-stamp" | "other-thread" | "compressed" };

/**
 * What the writer makes of a retained rollout name for thread `id`, recorded under `recordedId`, as the segment
 * at `position` of its lineage (0 the oldest): the name under `id` while it is of the grammar (a reverted
 * rollout's `<thread id>_<rollout id>` form kept with its rollout id), its stamp one Codex lists, and its thread
 * id this thread's or the recorded thread's, the recorded id read in any spelling Codex parses; else why it has
 * no place. Codex finds a thread's rollout by the thread id in its file name and a lineage's base by the rollout
 * id in any name of the home (list.rs at the tag), so a successor renamed under another thread takes the rollout
 * id successorRolloutId gives it: a copy shares no rollout id with its original, keeps its files' order under
 * one second, and two copies of one document name alike.
 */
export function keptNameFate(
  name: string,
  id: string,
  recordedId: string,
  position: number,
): KeptNameFate {
  const parsed = parseRolloutName(name);
  if (parsed === undefined) return { kind: "off-grammar" };
  if (parsed.compressed) return { kind: "compressed" };
  if (isUnlistableStamp(parsed.stamp)) return { kind: "unlistable-stamp" };
  if (parsed.threadId !== id && parsed.threadId !== uuidSpelled(recordedId)) {
    return { kind: "other-thread" };
  }

  const renamed = parsed.threadId !== id;
  const successor = parsed.rolloutId !== parsed.threadId;
  const own: RolloutName = {
    ...parsed,
    threadId: id,
    rolloutId: rolloutIdUnder(parsed.rolloutId, id, { renamed, successor, position }),
  };

  return { ...own, kind: "kept", day: parsed.stamp.slice(0, STAMP_DATE_LENGTH) };
}

// The rollout id a kept name carries under thread `id`: the thread's for the thread's own file, the kept one
// for a successor of the thread it was recorded for, successorRolloutId for a successor under a renamed thread.
function rolloutIdUnder(
  rolloutId: string,
  id: string,
  at: { readonly renamed: boolean; readonly successor: boolean; readonly position: number },
): string {
  if (!at.successor) return id;

  return at.renamed ? successorRolloutId(id, at.position) : rolloutId;
}

/**
 * The rollout id a lineage's successor at `position` (1 the first after the oldest) takes under a thread it is
 * copied to: the thread's id counted up by the position, as a 128-bit number spelled back as a UUID. It sorts
 * after the thread's own id and after every earlier successor's, so Codex ranks a copy's same-second files as
 * the original's. A thread whose id is another's counted up shares it, which checkHomeHolds refuses by the
 * file's name.
 */
function successorRolloutId(threadId: string, position: number): string {
  const counted = BigInt(`0x${UUID.parse(threadId).toHex()}`) + BigInt(position);
  const hex = BigInt.asUintN(UUID_BITS, counted).toString(16).padStart(UUID_HEX_LENGTH, "0");

  return UUID.parse(hex).toString();
}

/**
 * A fresh name for a file of thread `id`, stamped at `startTime` as Codex stamps one (its UTC second), with
 * `rolloutId` where the file is not the thread's original (a successor in a lineage).
 *
 * @throws {Error} `startTime` is not a timestamp
 */
export function freshRolloutName(id: string, startTime: string, rolloutId: string = id): DatedName {
  const at = rolloutStamp(startTime);
  if (at === undefined) {
    throw new Error(
      `"${startTime}" names no UTC day the rollout file name spells, which the walk refuses first`,
    );
  }

  return {
    stamp: `${at.date}T${at.clock.replaceAll(":", "-")}`,
    threadId: id,
    rolloutId,
    compressed: false,
    day: at.date,
  };
}

/** The file of a dated name under `home`: in the sessions tree, under its day's directories, rendered as Codex renders a name. */
export function rolloutPath(home: string, name: DatedName): string {
  return join(home, SESSIONS_DIR, ...name.day.split("-"), renderRolloutName(name));
}

/** One segment of a kept lineage as the writer sees it: its header line, and its file name as read where the walk kept one. */
export interface KeptSegment {
  readonly header: SessionMetaLine;
  readonly file: string | undefined;
}

/** The segments of a kept rollout's lineage, oldest first: its ancestors, then the rollout itself; none for no kept record. */
export function keptSegments(kept: TrajectoryExtension | undefined): KeptSegment[] {
  if (kept === undefined) return [];

  const ancestors = (kept.rollout.ancestors ?? []).map((ancestor) => ({
    header: ancestor.meta,
    file: ancestor.file,
  }));

  return [...ancestors, { header: kept.rollout.meta, file: kept.rollout.file }];
}

/**
 * The kept lines of a lineage's newest segment, the file Codex's startup backfill reads a provider from: every kept
 * line of a one-file thread, else the lines after the leaf header's ordinal, since a successor's header takes the
 * first ordinal its base did not retain.
 */
export function leafLines(kept: TrajectoryExtension): readonly ContextLine[] {
  const { meta, lines, ancestors } = kept.rollout;

  return ancestors === undefined ? lines : lines.filter((line) => line.ordinal > meta.ordinal);
}

/** The kept ordinals of the headers after the first, one per later segment, which the plan places as kept lines. */
export function laterHeaderOrdinals(kept: TrajectoryExtension | undefined): number[] {
  return keptSegments(kept)
    .slice(1)
    .map((segment) => segment.header.ordinal);
}

/** Whether `record` is the one the writer reads: the trajectory's own under verbatim's namespace, naming a rollout. */
export function isKeptRecord(record: ExtensionRecord, id: string): boolean {
  const data = record.extension.data as Partial<TrajectoryExtension>;

  return (
    record.trajectory_id === id &&
    record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE &&
    data.rollout !== undefined
  );
}

/** The rollout a document kept for the trajectory `id`, when it was read from one. */
export function keptExtension(
  document: SessionDocument,
  id: string,
): TrajectoryExtension | undefined {
  const record = document.trajectory.extensions.find((entry) => isKeptRecord(entry, id));

  return record?.extension.data as TrajectoryExtension | undefined;
}

/** A step's metrics as a usage record's counts; `total_tokens` is the input and output counts summed, as Codex sums them. */
export function usageOf(step: Step): TokenUsage {
  const metrics = step.metrics ?? {};

  return {
    input_tokens: metrics.input_tokens ?? 0,
    cached_input_tokens: metrics.cache_read_tokens ?? 0,
    cache_write_input_tokens: metrics.cache_write_tokens ?? 0,
    output_tokens: metrics.output_tokens ?? 0,
    reasoning_output_tokens: metrics.reasoning_tokens ?? 0,
    total_tokens: (metrics.input_tokens ?? 0) + (metrics.output_tokens ?? 0),
  };
}

/**
 * The world a rollout's `world_state` lines fold to, in their order, as Codex reconstructs it on resume
 * (`rollout_reconstruction.rs`): a full line replaces what came before, a partial one is a JSON merge patch over
 * it (RFC 7386, `apply_merge_patch_value`: objects merge key by key, a null removes a key), and a patch before any
 * full line is dropped; none without a full line among them.
 */
export function foldWorld(lines: readonly ContextLine[]): JsonObject | undefined {
  let world: JsonObject | undefined;
  for (const line of lines) {
    if (line.type !== "world_state") continue;

    const state = structuredClone(line.payload.state);
    if (line.payload.full) world = state;
    else if (world !== undefined) {
      refuseUnpatchable(state);
      world = applyMergePatch(world, state) as JsonObject;
    }
  }

  return world;
}

// The members json-merge-patch 1.0.2 refuses to merge, its guard against prototype pollution.
const UNPATCHABLE_KEYS = ["constructor", "prototype", "__proto__"];

// A patch naming such a member is refused by the key rather than folded wrong: the library hands the target back
// at that member, the members before it applied and the rest dropped, where RFC 7386 and Codex apply them all.
function refuseUnpatchable(patch: JsonValue): void {
  for (const node of visit(patch)) {
    if (typeof node.key === "string" && UNPATCHABLE_KEYS.includes(node.key)) {
      throw new Error(
        `the stored world's patch names the key ${JSON.stringify(node.key)}, which the merge-patch library cannot represent; use --live`,
      );
    }
    // A list in a patch replaces the target whole (RFC 7386), so a key inside one is never merged nor judged.
    if (!isJsonObject(node.value)) node.skip();
  }
}

// Unicode's White_Space property, what Rust's str::trim trims; JavaScript's trim takes U+FEFF too and leaves U+0085.
const LEADING_WHITE_SPACE = /^\p{White_Space}+/u;
const TRAILING_WHITE_SPACE = /\p{White_Space}+$/u;

/** `text` without its leading White_Space, as `str::trim_start` leaves it. */
export function trimLeadingWhiteSpace(text: string): string {
  return text.replace(LEADING_WHITE_SPACE, "");
}

/** `text` without its trailing White_Space, as `str::trim_end` leaves it. */
export function trimTrailingWhiteSpace(text: string): string {
  return text.replace(TRAILING_WHITE_SPACE, "");
}

/** `text` without White_Space at either end, as `str::trim` leaves it. */
export function trimWhiteSpace(text: string): string {
  return trimTrailingWhiteSpace(trimLeadingWhiteSpace(text));
}

/**
 * The entries Codex loads on resume (`load_from_rollout_path`, thread-store model_context.rs): under a paginated
 * header the newest checkpoint and every entry after it (`ModelContextScan`, rollout model_context.rs, which stops
 * at a compaction carrying a replacement history and a window number, as every written one does), under a legacy
 * header every entry; every entry where no checkpoint stands. The token count, the settings records, the turn
 * contexts and the compaction snapshots a resume reads come from these alone.
 */
export function loadedOnResume<T>(
  entries: readonly T[],
  isCheckpoint: (entry: T) => boolean,
  paginated: boolean,
): readonly T[] {
  if (!paginated) return entries;

  const newest = entries.findLastIndex(isCheckpoint);

  return newest < 0 ? entries : entries.slice(newest);
}
