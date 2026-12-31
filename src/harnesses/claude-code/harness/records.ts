// The Claude Code session store, its shapes as the version this plug-in is verified at writes them; a file of
// another version is read through the same shapes. A session is one NDJSON file of
// rows; the chain rows link by `parentUuid` and carry the transcript, the side rows are the harness's own
// bookkeeping between them. Every row keeps keys this file does not name, so each shape is open-ended.

import { join } from "node:path";
import type { Scope } from "../../../profile/settings/read/records.ts";
import { memberNameOf } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import {
  type HomePath,
  isDefaultLayout,
  type Placement,
  type PlacementPath,
} from "../../contract/records/records.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The harness's name in the CLI and the registry. */
export const HARNESS_NAME = "claude-code";

/** The version these shapes were measured at, from verified-version.json, which the nightly's bump moves with the pin; a row of another version is held to them, and a refusal names both. */
export const STORE_VERSION = verified.version;

/** The locale the harness collates listed names under: English, which Node resolves the fence's C.UTF-8 to; the caller's own locale would reorder them (Turkish puts `Issue` before `init`), so every listing sorts with it. */
const LISTING_LOCALE = "en";

/** The mark the reader gives a text the harness wrote in the user's voice: a compaction's summary, or any other. */
export const COMPACT_SUMMARY_KIND = "compact_summary";
export const META_KIND = "meta";
/** The turn row kind of a notice (a system row beside the boundary), which the writer restores as read. */
export const NOTICE_KIND = "notice";
/** The model string of a response the harness made up itself: an API error's row, an interrupt's. */
export const SYNTHETIC_MODEL = "<synthetic>";

/** The provider the reader names on the agent's model: the Messages API every measured session went to; the store records none, so a session through another gateway reads the same. */
export const ANTHROPIC_PROVIDER = "anthropic";
/** The mark the reader gives the text of the harness's own response row, and that row's turn kind, which the writer restores as read. */
export const SYNTHETIC_KIND = "synthetic";
/** The side row the harness writes after each prompt, naming the row it stood at by `leafUuid` (store/chain.ts reads the file's last). */
export const LAST_PROMPT_KIND = "last-prompt";
/** The exemplar kind of a sidechain's meta file. */
export const SUBAGENT_META_KIND = "subagent-meta";
/** The plug-in's suite member whose live body the profile keeps under `request.members`: a resume with tool search off, every tool inline. */
export const INLINE_TOOLS_MEMBER = memberNameOf("inline-tools", "the claude-code suite");

/** The variable the harness reads its config directory from; sessions live under it. */
export const CONFIG_DIR_VARIABLE = "CLAUDE_CONFIG_DIR";

/** The config directory under the user home when the variable is not set. */
const DEFAULT_CONFIG_DIR = ".claude";

/** The config file whose `userID` is the request's `device_id`. */
const CONFIG_FILE = ".claude.json";

/** The user settings file under the config directory, the one settings file a request reads outside the workspace. */
export const SETTINGS_FILE = "settings.json";

/** The directory under the workspace holding the project and local settings files. */
const WORKSPACE_SETTINGS_DIR = ".claude";

/** The local settings file beside the project's under the workspace's settings directory: one project, the user alone. */
const LOCAL_SETTINGS_FILE = "settings.local.json";

/** The key a settings file keeps the harness's environment variables under (the settings reference's `env`). */
export const ENV_KEY = "env";

/** The settings file of each scope under a placement root: the user's under the config directory, the project's and the local one under the workspace's settings directory. */
export const SETTINGS_FILES: Readonly<Record<Scope, PlacementPath>> = {
  user: { root: "home", path: SETTINGS_FILE },
  project: { root: "workspace", path: join(WORKSPACE_SETTINGS_DIR, SETTINGS_FILE) },
  local: { root: "workspace", path: join(WORKSPACE_SETTINGS_DIR, LOCAL_SETTINGS_FILE) },
};

/** The directory under the config dir that holds one folder per workspace. */
export const PROJECTS_DIR = "projects";

/** The directory beside a session file, under a folder named by the session, that holds its sidechains. */
export const SUBAGENTS_DIR = "subagents";

/** The directory under the config directory holding the task stores, one folder per session id. */
export const TASKS_DIR = "tasks";

/** The suffix of a session file and of a sidechain's transcript. */
export const SESSION_SUFFIX = ".jsonl";

/** What a sidechain's transcript is named by when no record names it: this prefix, its trajectory id, the suffix. */
export const SUBAGENT_FILE_PREFIX = "agent-";

/** The suffix of the file beside a sidechain transcript that describes the agent. */
export const SUBAGENT_META_SUFFIX = ".meta.json";

/** A session transcript's file suffix, the main file or a sidechain, as the store names them. */
export const SESSION_FILE_SUFFIX = /\.jsonl(\.record)?$/;

/** The row kinds that carry the transcript and link by `parentUuid`. */
export const CHAIN_KINDS = ["user", "assistant", "system", "attachment"] as const;

/**
 * The row kinds the harness writes between chain rows: its request index, usage, and queue bookkeeping, and the
 * session's own state (its titles and agent name, the cwd it moved to, its worktree, its PR, its permission mode,
 * the file history behind a rewind), each carried as read.
 */
export const SIDE_KINDS = [
  "agent-name",
  "ai-title",
  "api-request",
  "api-request-shape",
  "api-request-blob",
  "api-request-route",
  "atis-latch",
  "call-started",
  "cost-state",
  "custom-title",
  "file-history-delta",
  "file-history-snapshot",
  LAST_PROMPT_KIND,
  "mode",
  "permission-mode",
  "pr-link",
  "queue-operation",
  "relocated",
  "tools-used",
  "worktree-state",
] as const;

/** The system row subtype that marks a compaction. */
export const COMPACT_BOUNDARY = "compact_boundary";

/**
 * The system row subtypes beside the boundary: notices the harness shows beside the transcript, each a chain row.
 * Four carry a `content` text (away_summary, informational, local_command, scheduled_task_fire), of which the local
 * command's alone goes to the model as the user's (fenced resumes of hand-authored rows at 2.1.358: the other three
 * sent nothing); the other three subtypes carry none, as the schema holds them.
 */
export const NOTICE_SUBTYPES = [
  "api_error",
  "away_summary",
  "informational",
  "local_command",
  "scheduled_task_fire",
  "stop_hook_summary",
  "turn_duration",
] as const;

/** The one notice whose text the harness sends as the user's on resume (GAPS `notice`). */
export const SENT_NOTICE_SUBTYPE = "local_command" satisfies NoticeSubtype;

// The link every chain row carries to the row before it.
const CHAIN_LINKS: readonly ReferenceField[] = [{ path: "parentUuid", target: "row" }];

/** The one field of a result row that names the assistant row holding its call. */
export const RESULT_SOURCE_FIELD = "sourceToolAssistantUUID";

/** The one field of a tool result block that names its call. */
export const RESULT_CALL_FIELD = "tool_use_id";

/**
 * Every field of an assistant row the 2.1.353 store writes, classified. A row rendered for a block no recorded row
 * stood for takes the response's first row's response and identity fields and nothing else, so a field this roster
 * does not name, a call's or a new one, reaches no new row.
 */
export const ASSISTANT_ROW_FIELDS = {
  type: "response",
  message: "response",
  requestRef: "response",
  requestedModel: "response",
  promptCacheRequested: "response",
  effort: "response",
  perTurnEffort: "response",
  madeBy: "response",
  userType: "response",
  entrypoint: "response",
  version: "response",
  gitBranch: "response",
  uuid: "identity",
  parentUuid: "identity",
  timestamp: "identity",
  apiBlockIndex: "identity",
  isSidechain: "identity",
  sessionId: "identity",
  cwd: "identity",
  agentId: "identity",
  toolInputStreamMs: "call",
} as const satisfies Readonly<Record<string, AssistantFieldKind>>;

/**
 * The fields of every row kind that name another row, request, or call and are repaired by the writer and read by
 * the checker, the one table of them; a field carried as written is left out and says so. Tool input, text, and
 * every other payload are opaque, whatever keys they carry.
 */
export const ROW_REFERENCES: Readonly<Record<ChainKind | SideKind, readonly ReferenceField[]>> = {
  user: [...CHAIN_LINKS, { path: RESULT_SOURCE_FIELD, target: "row" }],
  assistant: [...CHAIN_LINKS, { path: "requestRef", target: "request" }],
  attachment: CHAIN_LINKS,
  system: [
    ...CHAIN_LINKS,
    { path: "logicalParentUuid", target: "row" },
    { path: "compactMetadata.preservedMessages.uuids", target: "row", list: true, before: true },
    { path: "compactMetadata.preservedMessages.allUuids", target: "row", list: true, before: true },
    { path: "compactMetadata.preservedMessages.anchorUuid", target: "row" },
    { path: "compactMetadata.preservedSegment.headUuid", target: "row", before: true },
    { path: "compactMetadata.preservedSegment.anchorUuid", target: "row" },
    { path: "compactMetadata.preservedSegment.tailUuid", target: "row", before: true },
  ],
  [LAST_PROMPT_KIND]: [{ path: "leafUuid", target: "row" }],
  "call-started": [
    { path: "promptUuid", target: "row" },
    { path: "lastRowUuid", target: "row" },
    { path: "toolUseId", target: "call" },
  ],
  "api-request": [{ path: "base", target: "request" }],
  "api-request-shape": [],
  "api-request-blob": [],
  "api-request-route": [],
  "atis-latch": [],
  "cost-state": [],
  mode: [],
  "queue-operation": [],
  "tools-used": [],
  "agent-name": [],
  "ai-title": [],
  "custom-title": [],
  // The file history's `messageId` fields are carried as written, never repaired; each named a chain row where
  // measured (GAPS `state-rows`).
  "file-history-delta": [],
  "file-history-snapshot": [],
  "permission-mode": [],
  "pr-link": [],
  relocated: [],
  "worktree-state": [],
};

/** A row kind that links by `parentUuid`. */
export type ChainKind = (typeof CHAIN_KINDS)[number];

/** A row kind written between chain rows. */
export type SideKind = (typeof SIDE_KINDS)[number];

/** Any row: the keys below are the ones read, the rest ride along. */
export interface StoreRow {
  readonly [key: string]: unknown;
  readonly type: string;
}

/** What every chain row carries. */
interface ChainFields extends StoreRow {
  readonly uuid: string;
  readonly parentUuid: string | null;
  readonly isSidechain: boolean;
  readonly timestamp: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly version: string;
  readonly gitBranch: string;
  readonly userType: string;
  readonly entrypoint: string;
  readonly agentId?: string;
}

/** A content block of the Messages API: text, thinking, tool_use, tool_result, image; the keys depend on `type`. */
export interface Block {
  readonly [key: string]: unknown;
  readonly type: string;
}

/** A user message: the user's text as a string, or blocks (a tool result, an image, a text). */
interface UserMessage {
  readonly role: "user";
  readonly content: string | readonly Block[];
}

/** The user's turn, a tool's result, or text the harness wrote in the user's voice (`isMeta`, `isCompactSummary`). */
export interface UserRow extends ChainFields {
  readonly type: "user";
  readonly message: UserMessage;
  readonly isMeta?: boolean;
  readonly isCompactSummary?: boolean;
  readonly toolUseResult?: JsonValue;
}

/** The Messages API response object, as the harness stores it: one block of its content per row in the measured store, several under a write path no probe drives (GAPS `several-block-row`). */
interface AssistantMessage {
  readonly [key: string]: unknown;
  readonly id: string;
  readonly type: "message";
  readonly role: "assistant";
  readonly model: string;
  readonly content: readonly Block[];
  readonly stop_reason: string | null;
  readonly usage: JsonObject;
}

/**
 * The blocks of one model response a row holds, one in the measured store; rows sharing `message.id` are one
 * response, ordered by `apiBlockIndex`. A response the harness made up itself (model `<synthetic>`, closing a
 * turn it could not answer) has one block and no index, and an API error's carries `isApiErrorMessage`.
 */
export interface AssistantRow extends ChainFields {
  readonly type: "assistant";
  readonly message: AssistantMessage;
  readonly apiBlockIndex?: number;
  readonly isApiErrorMessage?: boolean;
}

/** How a field of an assistant row relates to its response: the response's, the row's own identity, or the call's. */
export type AssistantFieldKind = "response" | "identity" | "call";

/** What a compaction replaced and what it cost. */
interface CompactMetadata {
  readonly [key: string]: unknown;
  readonly trigger: string;
  readonly preTokens: number;
  readonly postTokens: number;
}

/** The compaction boundary: a new chain root whose `logicalParentUuid` points at the row it follows. */
interface BoundaryRow extends ChainFields {
  readonly type: "system";
  readonly subtype: typeof COMPACT_BOUNDARY;
  readonly content: string;
  readonly compactMetadata: CompactMetadata;
}

/** A system row subtype beside the boundary. */
export type NoticeSubtype = (typeof NOTICE_SUBTYPES)[number];

/**
 * A notice in the chain: a hook summary, a turn's duration, an API error, a fired schedule, an away summary, a
 * local command, or a note; its text, where it has one, stays in the row.
 */
interface NoticeRow extends ChainFields {
  readonly type: "system";
  readonly subtype: NoticeSubtype;
  readonly content?: string;
}

/** A system row: the compaction boundary, or a notice. */
export type SystemRow = BoundaryRow | NoticeRow;

/** Which message a rendered attachment joins: the user's, the system turn, or none when it is not sent. */
export type RenderedRole = "user" | "system" | null;

/** The attachment's own fields; `type` names its kind (environment, date, instructions, skill_listing, ...). */
export interface Attachment {
  readonly [key: string]: unknown;
  readonly type: string;
}

/** One rendered fragment: a message's content, as a string or as blocks; a record keeps its form alone. */
export interface RenderedFragment {
  readonly content: string | readonly Block[];
}

/** A block the harness injected into the conversation; `rendered` holds the fragments it sent, when it sent any. */
export interface AttachmentRow extends ChainFields {
  readonly type: "attachment";
  readonly attachment: Attachment;
  readonly rendered?: readonly RenderedFragment[];
  readonly renderedRole?: RenderedRole;
}

/** Where a cache breakpoint sat in the sent request, as a path into its body. */
interface CacheControlPath {
  readonly path: readonly (string | number)[];
  readonly value: JsonObject;
}

/**
 * One request the harness sent: its parameters, the shape it used, and the messages as hashes. `params.model` is
 * the string the request went out under, the key its profile is stored by; `tail` names the last messages; `base`
 * and `keep` say which earlier request supplied the ones before them.
 */
export interface ApiRequestRow extends StoreRow {
  readonly type: "api-request";
  readonly id: string;
  readonly timestamp: string;
  readonly shapeHash: string;
  readonly params: JsonObject & { readonly model: string };
  readonly cacheControl: readonly CacheControlPath[];
  readonly base?: string;
  readonly keep: number;
  readonly tail: readonly string[];
}

/** The system blocks and tools a request used, stored once per distinct `shapeHash`. */
export interface ApiRequestShapeRow extends StoreRow {
  readonly type: "api-request-shape";
  readonly shapeHash: string;
  readonly shape: {
    readonly system: readonly Block[];
    readonly tools: readonly JsonObject[];
  };
}

/** A sent message no chain row holds verbatim, stored once by its hash; its content a string or blocks, as the API takes either. */
export interface ApiRequestBlobRow extends StoreRow {
  readonly type: "api-request-blob";
  readonly hash: string;
  readonly message: {
    readonly role: string;
    readonly content: string | readonly Block[];
  };
}

/** A bookkeeping row whose fields this plug-in carries but does not read. */
interface BookkeepingRow extends StoreRow {
  readonly type: Exclude<SideKind, "api-request" | "api-request-shape" | "api-request-blob">;
}

/** A row that links by `parentUuid`. */
export type ChainRow = UserRow | AssistantRow | SystemRow | AttachmentRow;

/** A row written between chain rows. */
type SideRow = ApiRequestRow | ApiRequestShapeRow | ApiRequestBlobRow | BookkeepingRow;

/** Any row of a session file. */
export type Row = ChainRow | SideRow;

/**
 * The keys the reader writes under verbatim's namespace, by the record they sit on; the walk refuses any other by
 * path. A step's `tail` is no record: it names the result row whose blocks after its results the step was read
 * from, while that row's record sits on the first result.
 */
export const NAMESPACE_KEYS = {
  step: ["record", "tail"],
  action: ["record"],
  trajectory: ["harness", "record"],
  part: ["extras", "injected"],
} as const;

/** One of the keys the reader writes under verbatim's namespace on a record of kind `K`. */
export type NamespaceKey<K extends keyof typeof NAMESPACE_KEYS> =
  (typeof NAMESPACE_KEYS)[K][number];

/**
 * The file beside a sidechain transcript: the agent's type and model, and the call that spawned it where the file
 * names one. The one discriminant is `toolUseId`: a linked meta names a call, and an unlinked one (an in-process
 * teammate's, a forked skill's; GAPS `unlinked-sidechain`) has no key for it.
 */
export type SubagentMeta = LinkedMeta | UnlinkedMeta;

/** The meta that names the call that spawned the sidechain, as the file and a retained meta both do. */
interface LinkedMeta {
  /** The agent's type, description, model, and whatever else the harness wrote beside the call. */
  readonly [key: string]: unknown;

  /** The call that spawned the sidechain. */
  readonly toolUseId: string;
}

/** The meta that names no call: the teammate's or the forked skill's keys, carried as read. */
interface UnlinkedMeta {
  /** The agent's type, model, and whatever else the harness wrote. */
  readonly [key: string]: unknown;

  /** Never present: a key here is the linked shape, and one of another type is refused on read. */
  readonly toolUseId?: undefined;
}

/** What a turn's `tail` holds: the uuid of the result row the turn was read from, after its results. */
export interface RowTail {
  readonly row: string;
}

/** One harness row behind a step or action: the row minus the content the step carries, where it sat, and what led it. */
export interface RowEntry {
  readonly line: number;
  readonly before: readonly StoreRow[];
  readonly row: StoreRow;
  /**
   * The hash of the content the record left out, on a row whose other fields restate it (a result's
   * `toolUseResult`); the writer keeps those fields only while the content hashes the same.
   */
  readonly digest?: string;
}

/** The harness's own rows behind one step or action, kept so the writer puts them back in file order. */
export interface RowRecord {
  readonly entries: readonly RowEntry[];
}

/** What the trajectory's extension holds besides the harness: the file the rows came from and what trailed them. */
export interface TrajectoryRecord {
  readonly file: string;
  readonly after: readonly StoreRow[];
  readonly meta?: SubagentMeta;
}

/** The order the harness lists names in: English collation, the letters compared before their case, so `alpha` precedes `Beta` and `init` precedes `Issue` (fenced at 2.1.358: `alpha`, `Beta`, `Gamma`). */
export function compareListedNames(a: string, b: string): number {
  return a.localeCompare(b, LISTING_LOCALE);
}

/** The config directory the binary uses under a user home when nothing names one. */
export function homeUnder(userHome: string): string {
  return join(userHome, DEFAULT_CONFIG_DIR);
}

/**
 * Where the config file sits: beside the default config directory, under the user home, or inside a config directory
 * the variable names, as measured with HOME apart.
 */
export function configFileOf(placement: Placement): HomePath {
  return isDefaultLayout(placement, homeUnder)
    ? { root: "userHome", path: CONFIG_FILE }
    : { root: "home", path: CONFIG_FILE };
}

/** Whether a row kind links by `parentUuid`. */
export function isChainKind(type: string): type is ChainKind {
  return (CHAIN_KINDS as readonly string[]).includes(type);
}

/** Whether a row links by `parentUuid`. */
export function isChainRow(row: Row): row is ChainRow {
  return isChainKind(row.type);
}

/**
 * Whether an assistant row is the harness's own, text no model wrote: an API error's row, flagged, or any row under
 * the synthetic model (an interrupt's; an older API error's, which carried no flag).
 */
export function isSyntheticRow(row: StoreRow): boolean {
  if (row.type !== "assistant") return false;

  return (
    row.isApiErrorMessage === true ||
    (isJsonObject(row.message) && row.message.model === SYNTHETIC_MODEL)
  );
}

/** Whether a row kind is one the harness writes between chain rows. */
export function isSideKind(type: string): type is SideKind {
  return (SIDE_KINDS as readonly string[]).includes(type);
}

/** The reference fields of a row kind; a kind outside the store has none. */
export function referencesOf(type: string): readonly ReferenceField[] {
  return isChainKind(type) || isSideKind(type) ? ROW_REFERENCES[type] : [];
}

/** What a reference names: a chain row by uuid, a request row by id, or a tool call by its block id. */
type ReferenceTarget = "row" | "request" | "call";

/** One field of a row kind that carries a reference, by its dotted path; `list` where it holds several. */
export interface ReferenceField {
  readonly path: string;
  readonly target: ReferenceTarget;
  readonly list?: boolean;
  /** A boundary names rows it preserved from before itself. */
  readonly before?: boolean;
}
