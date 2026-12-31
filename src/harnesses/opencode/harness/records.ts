// The OpenCode store as the version this plug-in is verified at writes it: the three tables a session lives in,
// the JSON each row's `data` column carries, and the file layout under a home. One shape per record; a store
// whose tables differ is refused by name, never read by guess, and one whose tables agree reads whatever version
// its rows say.

import { isDeepStrictEqual } from "node:util";
import { FinishReason } from "@opencode/schema/llm";
import { Schema } from "effect";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import { markedContent, UnwritableDocumentError } from "../../../atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type ErrorInfo,
  type MediaPart,
  type Step,
  type StepMetrics,
  type TextPart,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../atif/document/records.ts";
import type { DialectName } from "../../../request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { underLimit } from "../../contract/harness/harness.ts";
import type { FieldKey } from "../../contract/walk/paths.ts";
import {
  type EncodingLimits,
  RECORD_KEYS,
  refuseLeaves,
  type UnsupportedField,
} from "../../contract/walk/walk.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The name this harness goes by in the registry and in the extension payloads. */
export const HARNESS_NAME = "opencode";

/** The OpenCode version these shapes were measured at, from verified-version.json, which the nightly's bump moves with the pin; a store with these tables reads whatever version its rows say, and a refusal names this one. */
export const OPENCODE_VERSION = verified.version;

// The ids the endpoint serves through its embedding, image, and decision routes, which no chat session takes.
const NOT_CHAT: readonly RegExp[] = [/text-embedding/, /gpt-image/, /-decisions(?![0-9a-z])/];

// The families whose ids the endpoint serves under Chat Completions alone (gemini, and the azure gpt-3 and gpt-4
// ids) and under Responses alone (gpt-5 and later, grok, mai); every other id takes the plug-in's own Messages entry.
const CHAT_FAMILY = /gemini|gpt-[34](?![0-9])/;
const RESPONSES_FAMILY = /gpt-[0-9]|grok|mai-/;

// 2.7.0 hides edit and write behind patch under a gpt- id that is not a gpt-4 or an oss one (tool/model-policy.ts).
const PATCH_FAMILY = /gpt-/;
const PATCH_EXEMPT = /oss|gpt-4/;

// The models whose bundled catalog entry declares pdf input: the `anthropic` row of the catalog the installed
// @opencode/core 2.7.0 ships (`models-dev/bundled`, the gzip-and-base64 text its `base` carries), every id with
// `pdf` among the input modalities. The config entry overlays that row, so such a model takes a pdf as
// a document block (anthropic-messages.ts); a model outside the catalog starts from the default capabilities, text
// and image (schema/model.ts), and gets the harness's error text for one. The list is data read off that catalog,
// pinned to it by records.test.ts, so a package bump surfaces drift. The catalog chunk is 0.85 MB of gzip text,
// and importing it would carry that into each bundle for twenty-one ids.
const CATALOG_PDF_INPUT: ReadonlySet<string> = new Set([
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-fable-5-2",
  "claude-fable-5-2-fast",
  "claude-haiku-4-5",
  "claude-haiku-4-5-20251001",
  "claude-haiku-5-5",
  "claude-opus-4-5",
  "claude-opus-4-5-20251101",
  "claude-opus-4-6",
  "claude-opus-4-7",
  "claude-opus-4-8",
  "claude-opus-5",
  "claude-opus-5-5",
  "claude-opus-5-5-fast",
  "claude-opus-5-6",
  "claude-opus-5-fast",
  "claude-sonnet-4-6",
  "claude-sonnet-5",
  "claude-sonnet-5-5",
  "claude-sonnet-5-6",
]);

/** The provider entries the launch pins a model under, one per dialect and named after it; the anthropic entry's catalog default speaks Messages, the two others name the @opencode/ai entrypoint that speaks their dialect. */
export const WIRES: Readonly<Record<DialectName, Omit<Wire, "editTool">>> = {
  anthropic: { dialect: "anthropic", provider: "anthropic" },
  "openai-responses": {
    dialect: "openai-responses",
    provider: "openai-responses",
    entrypoint: "@opencode/ai/providers/openai/responses",
  },
  "openai-chat": {
    dialect: "openai-chat",
    provider: "openai-chat",
    entrypoint: "@opencode/ai/providers/openai-compatible",
  },
};

/** The context limit the launch's config gives the model: the window the derivation's compaction rules measure against. */
export const CONTEXT_LIMIT = 100000;

/** The output limit the launch's config gives the model, and the `max_tokens` the harness asks for. */
export const OUTPUT_LIMIT = 4000;

/** The reply before a compaction, under the window as the live build ran it, so the harness compacts through its route alone. */
export const TOKENS_BEFORE_COMPACT = underLimit(95_000, CONTEXT_LIMIT);

/** The title of a session whose trajectory names none; an untitled one draws a title call that would take the turn's answer. */
export const SESSION_TITLE = "verbatim session";

/** The reasons a compaction row may carry: the harness's own on overflow, and the API route's; the writer refuses any other word. */
export const COMPACTION_REASONS = ["auto", "manual"] as const;

/** The finish words an assistant message may carry, the pinned package's own tuple; the harness refuses a message with any other on resume, and so does the writer. */
export const MESSAGE_FINISHES = FinishReason.literals;

/** The tool states a call sits in before it ran to an end (2.7.0); a call read in one is written back in it. */
export const UNFINISHED_STATES = ["streaming", "running"] as const;

/** The states a compaction row holds (2.7.0): running with the summary so far, completed, or failed with its error. */
export const COMPACTION_STATES = ["running", "completed", "failed"] as const;

/** The turn rows that carry their kind on the record, where an idle row is the list's own kind: the rows 2.7.0 stores on a resume under another model or another agent. */
export const SWITCH_ROW_TYPES = ["model-switched", "agent-switched"] as const;

/** Why an errored flag without an error has no row. */
export const FLAG_WITHOUT_ERROR =
  "the action is marked errored without error details; the store holds none to invent";

/** Why a false errored flag beside an error has no row. */
export const FLAG_FALSE_WITH_ERROR =
  "an errored flag of false beside an error; the store holds a failed call by its error and gives the flag back as true";

const NO_CODE =
  "the store's error carries a type, read back as the code; this record has none, and one invented would stand in";
const NO_MESSAGE =
  "the store's error carries a message, which the reader gives back; this record has none, and an empty one would stand in";
const NEITHER_SUMMARY_NOR_ERROR =
  "a compaction row holds a summary, or an error when it failed; this step has neither";

/** Why the root trajectory's parent link has no row. */
export const ROOT_WITH_PARENT =
  "the session the writer opens for the root names no parent, and this root names one outside the document; without the field the root writes as a session of its own";

/** The counts whose zero the store cannot tell from ATIF's absence: the reader gives them back as absent. */
export const ZERO_AS_ABSENT = [
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
  "cost_usd",
] as const;

/** The counts the store's columns hold, as ATIF names them: the four above, and the two every usage carries. */
export const METRIC_COLUMNS = [...ZERO_AS_ABSENT, "input_tokens", "output_tokens"] as const;

/** The prefix every message row id opens with; 2.7.0 brands the id so. */
export const MESSAGE_ID_PREFIX = "msg_";

/**
 * The session row's usage columns, which the harness adds up as its messages settle; a forked session starts them
 * at zero while it copies the settled messages with their usage (2.7.0 projector.ts), so they are no sum of the
 * steps and come back as read, moved only by what the steps' usage changed.
 */
export const SESSION_USAGE_COLUMNS = [
  "cost",
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
] as const;

/**
 * The key the trajectory record keeps the messages' usage under, summed as the rows read it in the session's six
 * usage columns, so the writer moves the columns by what a step's usage changed, a deleted step's included.
 */
export const MESSAGES_USAGE = "messages_usage";

/**
 * What the store's columns keep of a string: JSON text in UTF-8, so a string must be well formed to come back as
 * given; and of a time: an integer of milliseconds, in a time column and in a row's `time` fields alike.
 */
export const ENCODING: EncodingLimits = { strings: "wellFormed", times: "milliseconds" };

/**
 * The key a part's record carries in place of a row ordinal when the reader took the part from the assistant
 * row's own `content` (a row with no part rows, which 2.7.0 writes with part rows off and keeps from older stores):
 * the item's index in that list.
 */
export const INLINE_PART = "inline";

/** What a stored file's reference to the store's blob directory opens with; the lowercase hex SHA-256 follows (2.7.0). */
export const MEDIA_PREFIX = "media:";

/** A stored file's reference to the bytes in the store's blob directory, whole: the prefix and the hex hash. */
export const MEDIA_REF = new RegExp(`^${MEDIA_PREFIX}[0-9a-f]{64}$`);

/** The part kinds a user message's attachments become, by the mime's type; the store holds any mime. */
export const ATTACHMENT_TYPES = ["image", "audio", "video", "document"] as const;

/** The data directory under a home. */
export const DATA_DIR = [".local", "share", "opencode"] as const;

/** The database file in the data directory. */
export const DATABASE_FILE = "opencode.db";

/** The folder beside the database holding attachment bytes by their sha256 hex, which a media reference names (2.6.7). */
export const BLOBS_DIR = "blobs";

/** The columns of each table the plug-in touches, in the store's order; a table that differs is a shape not measured. */
export const TABLE_COLUMNS = {
  migration: ["id", "time_completed"],
  project: [
    "id",
    "worktree",
    "vcs",
    "name",
    "icon_url",
    "icon_url_override",
    "icon_color",
    "time_created",
    "time_updated",
    "time_initialized",
    "time_active",
    "time_archived",
    "sandboxes",
    "commands",
  ],
  session_v2: [
    "id",
    "project_id",
    "workspace_id",
    "parent_id",
    "fork_session_id",
    "fork_boundary",
    "slug",
    "directory",
    "path",
    "title",
    "version",
    "share_url",
    "summary_additions",
    "summary_deletions",
    "summary_files",
    "summary_diffs",
    "metadata",
    "cost",
    "tokens_input",
    "tokens_output",
    "tokens_reasoning",
    "tokens_cache_read",
    "tokens_cache_write",
    "revert",
    "permission",
    "agent",
    "model",
    "time_created",
    "time_updated",
    "time_busy",
    "time_idle",
    "time_viewed",
    "idle_outcome",
    "time_compacting",
    "time_archived",
    "time_suspended",
    "resume_attempts",
    "doorbell",
  ],
  session_message: ["id", "session_id", "type", "seq", "time_created", "time_updated", "data"],
  session_part: [
    "message_id",
    "session_id",
    "ordinal",
    "type",
    "call_id",
    "time_created",
    "time_updated",
    "data",
  ],
  event_sequence: ["aggregate_id", "seq", "owner_id"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** A table the plug-in reads or writes. */
export type Table = keyof typeof TABLE_COLUMNS;

/** The tool the harness edits files with under a model: `patch` under the gpt ids it gates, `edit` elsewhere. */
export type EditTool = "edit" | "patch";

/** How a model string runs through the harness: the dialect its provider entry speaks, that entry's id and entrypoint, and the tool the harness edits with under it. */
export interface Wire {
  readonly dialect: DialectName;
  readonly provider: string;
  readonly entrypoint?: string;
  readonly editTool: EditTool;
}

/** A `project` row: the workspace a session belongs to, keyed by a digest of its path. */
export interface ProjectRow {
  readonly id: string;
  readonly worktree: string;
  readonly vcs: string | null;
  readonly name: string | null;
  readonly icon_url: string | null;
  readonly icon_url_override: string | null;
  readonly icon_color: string | null;
  readonly time_created: number;
  readonly time_updated: number;
  readonly time_initialized: number | null;
  readonly time_active: number;
  readonly time_archived: number | null;
  readonly sandboxes: string;
  readonly commands: string | null;
}

/** A `session_v2` row; `model` is JSON `{id, providerID}` as text, the token columns add every model call's tokens. */
export interface SessionRow {
  readonly id: string;
  readonly project_id: string;
  readonly workspace_id: string | null;
  readonly parent_id: string | null;
  readonly fork_session_id: string | null;
  readonly fork_boundary: string | null;
  readonly slug: string;
  readonly directory: string;
  readonly path: string | null;
  readonly title: string | null;
  readonly version: string;
  readonly share_url: string | null;
  readonly summary_additions: number | null;
  readonly summary_deletions: number | null;
  readonly summary_files: number | null;
  readonly summary_diffs: string | null;
  readonly metadata: string | null;
  readonly cost: number;
  readonly tokens_input: number;
  readonly tokens_output: number;
  readonly tokens_reasoning: number;
  readonly tokens_cache_read: number;
  readonly tokens_cache_write: number;
  readonly revert: string | null;
  readonly permission: string | null;
  readonly agent: string | null;
  readonly model: string | null;
  readonly time_created: number;
  readonly time_updated: number;
  readonly time_busy: number | null;
  readonly time_idle: number | null;
  readonly time_viewed: number | null;
  readonly idle_outcome: string | null;
  readonly time_compacting: number | null;
  readonly time_archived: number | null;
  readonly time_suspended: number | null;
  readonly resume_attempts: number;
  readonly doorbell: number;
}

/** A switch row's kind, which its record carries as `type`. */
export type SwitchRowType = (typeof SWITCH_ROW_TYPES)[number];

/** Whether a stored row type is a switch row's. */
export const isSwitchRowType: (type: unknown) => type is SwitchRowType = Schema.is(
  Schema.Literals(SWITCH_ROW_TYPES),
);

/**
 * The message kinds a session holds that the reader maps: `idle` closes each turn, `compaction` records a summary
 * or its failure, and a switch row marks a resume under another model or another agent; the reader keeps the idle
 * and switch rows as turn rows on the step before them, a switch within one model refused as the kinds not read are.
 */
export type MessageType = "user" | "assistant" | "compaction" | "idle" | SwitchRowType;

/** A `session_message` row; `seq` orders messages and parts together from the session's event sequence. */
export interface MessageRow {
  readonly id: string;
  readonly session_id: string;
  readonly type: MessageType;
  readonly seq: number;
  readonly time_created: number;
  readonly time_updated: number;
  readonly data: string;
}

/** A `session_part` row; `call_id` is set on tool parts only and `ordinal` orders parts within a message. */
export interface PartRow {
  readonly message_id: string;
  readonly session_id: string;
  readonly ordinal: number;
  readonly type: string;
  readonly call_id: string | null;
  readonly time_created: number;
  readonly time_updated: number;
  readonly data: string;
}

/** The `event_sequence` row of a session: the last `seq` handed out; the next message takes the one after it. */
export interface EventSequenceRow {
  readonly aggregate_id: string;
  readonly seq: number;
  readonly owner_id: string | null;
}

/** Token counts as a message's `data` carries them; an object type, so a record can hold one as read. */
export type MessageTokens = {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: { readonly read: number; readonly write: number };
};

/** The model an assistant message ran on; `variant` only where the model's config names one. */
export interface MessageModel {
  readonly id: string;
  readonly providerID: string;
  readonly variant?: string;
}

// The keys every attachment entry carries besides its bytes: the mime, and the optional name, description, and
// mention (2.7.0 prompt.ts); the source is the prompt's own record of where the file came from.
interface UserFileOwn {
  readonly mime: string;
  readonly source: JsonObject;
  readonly name?: string;
  readonly description?: string;
  readonly mention?: JsonObject;
}

/**
 * An attachment on a user message as the store holds it (2.7.0, core stored.ts): its bytes inline as base64, or
 * a media reference (`uri`) to the store's blob directory in their place, one or the other.
 */
export type UserFile =
  (UserFileOwn & { readonly data: string }) | (UserFileOwn & { readonly uri: string });

/**
 * A user message's `data`: the text as typed and the attachments it came with, when any; the files, agents,
 * skills, and metadata are optional (2.7.0).
 */
export interface UserMessageData {
  readonly metadata?: JsonObject;
  readonly time: { readonly created: number };
  readonly text: string;
  readonly files?: readonly UserFile[];
  readonly agents?: readonly JsonValue[];
  readonly skills?: readonly JsonValue[];
}

/**
 * An assistant message's `data`; the later `time` marks are absent while the message streams, and the metadata,
 * credential, snapshot, native data, retry, finish, raw finish, cost, tokens, and error are each optional (2.7.0).
 */
export interface AssistantMessageData {
  readonly metadata?: JsonObject;
  readonly time: {
    readonly created: number;
    readonly firstToken?: number;
    readonly streamed?: number;
    readonly completed?: number;
  };
  readonly agent: string;
  readonly model: MessageModel;
  readonly credentialID?: string;
  readonly content: readonly JsonObject[];
  readonly snapshot?: JsonObject;
  readonly finish?: string;
  readonly rawFinish?: string;
  readonly native?: JsonObject;
  readonly cost?: number;
  readonly tokens?: MessageTokens;
  readonly error?: JsonObject;
  readonly retry?: JsonObject;
}

// What every compaction row carries: why it ran (`auto` on overflow, `manual` through the API), its time, and
// the metadata the harness keeps on any message.
interface CompactionBase {
  readonly metadata?: JsonObject;
  readonly time: { readonly created: number };
  readonly reason: string;
}

/**
 * A compaction message's `data` in one of the three states 2.7.0 holds (session-message.ts): running with the
 * summary received so far; completed with the summary, the model that wrote it, its credential and native replay
 * data, and what the call cost; failed with the error and the cost.
 */
export type CompactionMessageData =
  | (CompactionBase & { readonly status: "running"; readonly summary: string })
  | (CompactionBase & {
      readonly status: "completed";
      readonly summary: string;
      readonly model?: MessageModel;
      readonly credentialID?: string;
      readonly native?: JsonObject;
      readonly cost?: number;
      readonly tokens?: MessageTokens;
    })
  | (CompactionBase & {
      readonly status: "failed";
      readonly error: JsonObject;
      readonly cost?: number;
      readonly tokens?: MessageTokens;
    });

/** A text part's `data`: the text, and its native replay data where the provider gave some (2.7.0). */
export interface TextPartData {
  readonly type: "text";
  readonly text: string;
  readonly native?: JsonObject;
}

/** A file item in a call's result (2.7.0 tool.ts): the store admits it beside text; this plug-in has no part for it. */
export interface ToolFileResult {
  readonly type: "file";
  readonly mime: string;
  readonly uri: string;
  readonly name?: string;
}

/** One item of a call's result: a text, or a file. */
export type ToolResultItem = TextPartData | ToolFileResult;

/**
 * A tool part's state in one of the four 2.7.0 holds (session-message.ts): streaming with the input text received
 * so far (a string, not an object), running with its input, its metadata, and any extra data, completed with its
 * result items, and error with the error and any result beside it.
 */
export type ToolState =
  | { readonly status: "streaming"; readonly input: string }
  | {
      readonly status: "running";
      readonly input: JsonObject;
      readonly metadata: JsonObject;
      readonly data?: JsonValue;
    }
  | {
      readonly status: "completed";
      readonly input: JsonObject;
      readonly content: readonly ToolResultItem[];
      readonly metadata?: JsonObject;
    }
  | {
      readonly status: "error";
      readonly input: JsonObject;
      readonly error: { readonly type: string; readonly message: string };
      readonly content?: readonly ToolResultItem[];
      readonly metadata?: JsonObject;
    };

/** A tool part's `data`: the call and its result in one record; the executed flag and the native replay data are optional (2.7.0). */
export interface ToolPartData {
  readonly type: "tool";
  readonly id: string;
  readonly name: string;
  readonly executed?: boolean;
  readonly native?: JsonObject;
  readonly state: ToolState;
  readonly time: { readonly created: number; readonly ran?: number; readonly completed?: number };
}

/** The three step kinds the store has rows for. */
export type StepKind = "user" | "agent" | "compaction";

/** What a compaction step records, in the store's own status words. */
export type CompactionOutcome = (typeof COMPACTION_STATES)[number];

/** The error a failed call carries, in the store's words. */
export interface ToolError {
  readonly type: string;
  readonly message: string;
}

/** A call as the document has it: unanswered, answered with text, or failed, with any text it produced beside the error. */
export type ToolOutcome =
  | { readonly kind: "unanswered" }
  | { readonly kind: "completed"; readonly output: readonly TextPart[] }
  | { readonly kind: "failed"; readonly error: ToolError; readonly output?: readonly TextPart[] };

/** A message row id a trajectory's records name, with the path of the field naming it under the trajectory record. */
export interface RecordedMessageId {
  readonly id: string;
  readonly keys: readonly FieldKey[];
}

/** The error every refusal of this plug-in throws, for a document no drop makes writable: the harness, the field's path, and why. */
export function refusal(path: string, detail: string): UnwritableDocumentError {
  return new UnwritableDocumentError(detail, { harness: HARNESS_NAME, path });
}

/** What a classifier reports instead of a value: the field's path and why the store has no row for it. */
export class Refused {
  readonly path: string;
  readonly detail: string;

  constructor(path: string, detail: string) {
    this.path = path;
    this.detail = detail;
  }
}

function refused(path: string, detail: string): Refused {
  return new Refused(path, detail);
}

/** Whether a classifier reported a refusal. */
export function isRefused(value: unknown): value is Refused {
  return value instanceof Refused;
}

/**
 * The value, or the refusal thrown: the builders and the derivation meet a shape the writer's walk has refused only
 * as a defect, and the derivation refuses it by name.
 */
export function thrown<T>(result: T | Refused): T {
  if (isRefused(result)) throw refusal(result.path, result.detail);

  return result;
}

/** Why a marker naming an action its step does not carry has no row. */
export function absentAction(id: string): string {
  return `it names action ${id}, which the step does not carry`;
}

/** The status word the step's record kept from its row, whatever it is; nothing for a step from elsewhere, or one whose payload holds no record. */
export function recordedStatusOf(step: Step): unknown {
  const record = verbatimExtension("step", step)?.record;

  return isJsonObject(record) ? record.status : undefined;
}

/** The state a compaction step with a summary records: running while its record says so (the summary received so far), else completed. */
export function summaryOutcome(step: Step): CompactionOutcome {
  return recordedStatusOf(step) === "running" ? "running" : "completed";
}

/**
 * What a compaction step records: a summary and no error is a completed one, or a running one while its record
 * says so (the summary received so far); an error and no summary a failed one; a step with both is refused at its
 * error, and one with neither whole, since no row holds it (2.7.0).
 */
export function compactionOutcomeOf(step: Step, where: string): CompactionOutcome | Refused {
  const summary = step.compaction?.summary;
  if (summary !== undefined && step.error !== undefined) {
    return refused(
      `${where}.error`,
      "the step also carries a summary; the store holds a compaction's summary or its error, not both",
    );
  }
  if (summary === undefined && step.error === undefined) {
    return refused(where, NEITHER_SUMMARY_NOR_ERROR);
  }

  return summary === undefined ? "failed" : summaryOutcome(step);
}

/**
 * An error as the store's rows carry it, or why it has no row: the store's error carries a type (the code) and a
 * message, and the writer invents neither. `where` is the error's path.
 */
export function storedErrorOf(error: ErrorInfo, where: string): ToolError | Refused {
  const { code, message } = error;
  if (code === undefined) return refused(where, NO_CODE);
  if (message === undefined) return refused(where, NO_MESSAGE);

  return { type: code, message };
}

/**
 * An error as the store's rows carry it, for the rows and the derivation alike.
 *
 * @param where - the error's path in the document, named by the refusal
 * @throws {Error} the error has no code or no message, which the walk refuses before a row is built
 */
export function storedError(error: ErrorInfo, where: string): ToolError {
  return thrown(storedErrorOf(error, where));
}

/** Whether a part is an attachment a user message carries: a media part of any kind, since the store holds any mime. */
export function isAttachment(part: ContentPart): part is MediaPart {
  const kinds: readonly string[] = ATTACHMENT_TYPES;

  return kinds.includes(part.type);
}

/**
 * The part kind an attachment reads back as, by its mime's type (case-insensitive, RFC 2045): image, audio, and
 * video are their own, anything else a document; the writer stores the mime alone, so a part of another kind
 * would read back as this one.
 */
export function attachmentKindOf(mime: string): MediaPart["type"] {
  const type = (mime.split("/")[0] ?? "").toLowerCase();
  const found = ATTACHMENT_TYPES.find((kind) => kind === type);

  return found ?? "document";
}

/**
 * What tells one attachment from another to the writer and the walk: its bytes, its mime, and its name, an absent
 * name apart from an empty one; the record the reader keeps for an attachment is reused for this identity alone.
 */
export function attachmentIdentity(digest: unknown, mime: unknown, name: unknown): string {
  return JSON.stringify([digest ?? null, mime ?? null, typeof name === "string" ? name : null]);
}

/** A record the reader kept for an attachment, with its index in the row's list. */
export interface KeptFile {
  readonly record: JsonObject;
  readonly index: number;
}

/** A user step's attachment and the record it takes; none for one from elsewhere. */
export interface AttachmentPlacement {
  readonly part: MediaPart;
  readonly slot: number;
  readonly kept: KeptFile | undefined;
}

/**
 * Each attachment of a user step with the record it takes, the one resolution the walk, the writer, and the
 * derivation share: the attachments in content order, each given the first unused record of its identity (its
 * bytes' digest, which the reader keeps under `data`, its mime, and its name) in record order, so a deleted
 * neighbour's record stands in for none and an attachment from elsewhere takes none.
 */
export function attachmentPlacements(step: Step): AttachmentPlacement[] {
  const record = verbatimExtension("step", step)?.record;
  const files = Array.isArray(record?.files) ? record.files : [];
  const entries = files.flatMap((record, index): KeptFile[] =>
    isJsonObject(record) ? [{ record, index }] : [],
  );
  const queues = Map.groupBy(entries, ({ record: file }) =>
    attachmentIdentity(file.data, file.mime, file.name),
  );

  return (step.content ?? []).flatMap((part, slot): AttachmentPlacement[] => {
    if (!isAttachment(part)) return [];

    const { digest, media_type: mime, filename } = part.source;

    return [{ part, slot, kept: queues.get(attachmentIdentity(digest, mime, filename))?.shift() }];
  });
}

/** One content part of a step and what holds its record: a marker's action with its index, or the part itself. */
export type PartPlacement =
  | {
      readonly part: ContentPart;
      readonly slot: number;
      readonly action: Action;
      readonly call: number;
      readonly identity: JsonObject;
    }
  | {
      readonly part: ContentPart;
      readonly slot: number;
      readonly action?: undefined;
      readonly call?: undefined;
      readonly identity: JsonObject;
    };

/**
 * Each content part of a step with its holder, in content order, the one resolution the walk and the writer
 * share: a marker's holder is the action it names (the last of that id, as the marker rule reads them), a marker
 * naming none holds nothing, and the identity is the holder's record.
 */
export function partPlacements(step: Step): PartPlacement[] {
  const actions = step.actions ?? [];
  const calls = new Map(actions.map((action, index) => [action.action_id, index] as const));

  return markedContent(step).map((part, slot): PartPlacement => {
    const call = part.type === "action" ? calls.get(part.action_id) : undefined;
    const action = call === undefined ? undefined : actions[call];
    if (call === undefined || action === undefined) {
      return { part, slot, identity: partIdentityOf(part) };
    }

    return { part, slot, action, call, identity: partIdentityOf(action) };
  });
}

/** The row identity a part or an action carries under verbatim's namespace, empty when it carries none. */
export function partIdentityOf(part: ContentPart | Action): JsonObject {
  const payload = part.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  const record = isJsonObject(payload) ? payload.record : undefined;

  return isJsonObject(record) ? record : {};
}

/** The tool state an action's record kept as read (its status, input, result, error, and metadata), empty for a call from elsewhere. */
export function storedToolState(action: Action): JsonObject {
  const state = partIdentityOf(action).state;

  return isJsonObject(state) ? state : {};
}

/**
 * The unfinished state a stored tool state names, or nothing: streaming only with the input text received so far
 * (2.7.0 holds a streaming input as a string), running only with an input object and the metadata the state
 * requires (2.7.0 ToolStateRunning).
 */
export function unfinishedAs(state: JsonObject): (typeof UNFINISHED_STATES)[number] | undefined {
  if (state.status === "streaming")
    return typeof state.input === "string" ? "streaming" : undefined;
  if (state.status === "running") {
    return isJsonObject(state.input) && isJsonObject(state.metadata) ? "running" : undefined;
  }

  return undefined;
}

/**
 * What a compaction step records, for the derivation and the rows.
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} the step carries both a summary and an error, or neither, states the store never holds
 */
export function compactionOutcome(step: Step, where: string): CompactionOutcome {
  return thrown(compactionOutcomeOf(step, where));
}

function isTokens(value: unknown): value is MessageTokens {
  if (!isJsonObject(value) || !isJsonObject(value.cache)) return false;

  return [value.input, value.output, value.reasoning, value.cache.read, value.cache.write].every(
    (count) => typeof count === "number",
  );
}

/** The usage a message's record kept as read: its tokens and its cost, each only where the row carried one. */
export function recordedUsageOf(record: JsonObject): {
  readonly tokens: MessageTokens | undefined;
  readonly cost: number | undefined;
} {
  return {
    tokens: isTokens(record.tokens) ? record.tokens : undefined,
    cost: typeof record.cost === "number" ? record.cost : undefined,
  };
}

/**
 * A row's usage as ATIF metrics, by the ATIF specification's OpenCode formula (Cross-Provider Token Normalization):
 * the store's disjoint buckets add up to ATIF's inclusive input and output. The store's zero is ATIF's absence for
 * the counts it always writes, and a usage of zeros alone is no usage; the tokens and the cost are each optional on
 * a row (2.7.0), so a cost without tokens is a cost alone.
 */
export function metricsOf(
  tokens: MessageTokens | undefined,
  cost: number | undefined,
): StepMetrics | undefined {
  if (tokens === undefined && cost === undefined) return undefined;

  const columns: Readonly<Record<(typeof ZERO_AS_ABSENT)[number], number>> = {
    cache_read_tokens: tokens?.cache.read ?? 0,
    cache_write_tokens: tokens?.cache.write ?? 0,
    reasoning_tokens: tokens?.reasoning ?? 0,
    cost_usd: cost ?? 0,
  };
  const counted = ZERO_AS_ABSENT.flatMap((name) =>
    columns[name] === 0 ? [] : [[name, columns[name]] as const],
  );
  const counts =
    tokens === undefined
      ? {}
      : {
          input_tokens: tokens.input + tokens.cache.read + tokens.cache.write,
          output_tokens: tokens.output + tokens.reasoning,
        };
  if (counted.length === 0 && Object.values(counts).every((count) => count === 0)) {
    return undefined;
  }

  return { ...counts, ...Object.fromEntries(counted) };
}

/**
 * A step's metrics as a row's tokens, the inverse of `metricsOf`: ATIF's input covers the cache counts and its
 * output covers reasoning, so the store's input and output are what remains after them. The derive measures the
 * window by this reading too, so its count is the one the harness reads back from the row.
 */
export function tokensOf(step: Step): MessageTokens {
  const metrics = step.metrics ?? {};
  const read = metrics.cache_read_tokens ?? 0;
  const write = metrics.cache_write_tokens ?? 0;
  const reasoning = metrics.reasoning_tokens ?? 0;

  return {
    input: (metrics.input_tokens ?? 0) - read - write,
    output: (metrics.output_tokens ?? 0) - reasoning,
    reasoning,
    cache: { read, write },
  };
}

/**
 * The counts of a step's metrics the columns hold, an explicit zero of a count the store reads back as absent set
 * aside (the walk names it by its path): what a row's own usage must read as for the writer to put it back as read.
 */
export function carriedCounts(
  metrics: StepMetrics | undefined,
): Partial<Record<(typeof METRIC_COLUMNS)[number], number>> {
  const zeroAsAbsent: readonly string[] = ZERO_AS_ABSENT;

  return Object.fromEntries(
    METRIC_COLUMNS.flatMap((name) => {
      const count = metrics?.[name];

      return count === undefined || (count === 0 && zeroAsAbsent.includes(name))
        ? []
        : [[name, count] as const];
    }),
  );
}

// The metrics the usage a step's record kept reads as: none for a record with no usage, or with zeros alone.
function recordedMetricsOf(step: Step): StepMetrics | undefined {
  const read = recordedUsageOf(verbatimExtension("step", step)?.record ?? {});

  return metricsOf(read.tokens, read.cost);
}

/**
 * Whether a step's carried counts are what the usage its record kept reads as, so the row writes that usage back
 * as read (a cost without tokens) and only the keys with no column stand out; the walk and the writer judge it by
 * this one rule. A record whose usage reads as no metrics (none, or zeros alone) gives a step nothing to carry
 * as read, so its metrics are held to the columns like a fresh step's.
 */
export function metricsAsRecorded(step: Step): boolean {
  const usage = recordedMetricsOf(step);

  return usage !== undefined && isDeepStrictEqual(usage, carriedCounts(step.metrics));
}

/**
 * Whether a step's metrics are the usage its record kept: none beside a record that reads as none (no usage, or
 * zeros alone, which the row writes back as read), else the carried counts as the usage reads (metricsAsRecorded).
 */
export function usageAsRead(step: Step): boolean {
  const usage = recordedMetricsOf(step);

  return usage === undefined
    ? step.metrics === undefined
    : isDeepStrictEqual(usage, carriedCounts(step.metrics));
}

/** The message row id a record names, or nothing where the writer mints one (no id, or an empty one). */
export function recordedIdOf(record: JsonObject): string | undefined {
  return typeof record.id === "string" && record.id !== "" ? record.id : undefined;
}

// The id a record spells, the empty one included, since the walk holds every spelled id to the store's brand.
function spelledIdOf(record: JsonObject): string | undefined {
  return typeof record.id === "string" ? record.id : undefined;
}

/** An idle entry of a trajectory's records with its keys: a leading row of the header's or a trailing row of a step's. */
export interface IdleEntry {
  readonly record: JsonObject;
  readonly keys: readonly FieldKey[];
}

function idleEntries(records: unknown, keys: readonly FieldKey[]): IdleEntry[] {
  if (!Array.isArray(records)) return [];

  return records.flatMap((entry, index) =>
    isJsonObject(entry) ? [{ record: entry, keys: [...keys, index] }] : [],
  );
}

function idleIds(records: unknown, keys: readonly FieldKey[]): RecordedMessageId[] {
  return idleEntries(records, keys).flatMap(({ record, keys: at }) => {
    const id = spelledIdOf(record);

    return id === undefined ? [] : [{ id, keys: [...at, "id"] }];
  });
}

/**
 * Every idle entry the trajectory's records hold, with its keys from the trajectory: the header's leading rows,
 * then each step's trailing rows; the walk holds each to the rule the record schema cannot say.
 */
export function idleRecords(entry: TrajectoryWithSteps): IdleEntry[] {
  const header = verbatimExtension("trajectory", entry.trajectory)?.record;

  return [
    ...idleEntries(isJsonObject(header) ? header.leading_idle : undefined, [
      ...RECORD_KEYS,
      "leading_idle",
    ]),
    ...entry.steps.flatMap((step, index) =>
      idleEntries(verbatimExtension("step", step)?.record?.idle, [
        "steps",
        index,
        ...RECORD_KEYS,
        "idle",
      ]),
    ),
  ];
}

/**
 * Whether a model-switched row switches within one provider and model: the one switch 2.7.0 replays by its
 * variants (an effort note where the session resumes on that model and both variants are ones it knows, absent,
 * default, persistent or a named effort, else nothing; modelSwitched in runner/to-llm-message.ts), where a switch
 * of provider or model replays as nothing.
 */
export function switchesWithinModel(data: JsonObject): boolean {
  const { model, previous } = data;

  return (
    isJsonObject(model) &&
    isJsonObject(previous) &&
    model.providerID === previous.providerID &&
    model.id === previous.id
  );
}

/** Why a model-switched row within one provider and model is refused, after its subject (the message, the row). */
export const WITHIN_MODEL_SWITCH =
  `switches within one provider and model, which ${OPENCODE_VERSION} replays as a system message ` +
  "carrying an effort part where the session resumes on that model and both variants are ones it " +
  "knows; this plug-in has no step for the note";

/**
 * Every message row id the trajectory's records spell, an empty one included, in the order the writer inserts the
 * rows: the leading idle rows' from the trajectory record, then each step's own and its trailing idle rows'; the
 * store keys a row by it and brands it, so the walk refuses a repeated or unbranded one and the writer mints none
 * it would clash with.
 */
export function recordedMessageIds(entry: TrajectoryWithSteps): RecordedMessageId[] {
  const under = (keys: readonly FieldKey[]): FieldKey[] => [...keys, ...RECORD_KEYS];
  const header = verbatimExtension("trajectory", entry.trajectory)?.record;

  return [
    ...idleIds(isJsonObject(header) ? header.leading_idle : undefined, [
      ...under([]),
      "leading_idle",
    ]),
    ...entry.steps.flatMap((step, index) => {
      const own = verbatimExtension("step", step)?.record ?? {};
      const at = under(["steps", index]);
      const id = spelledIdOf(own);

      return [
        ...(id === undefined ? [] : [{ id, keys: [...at, "id"] }]),
        ...idleIds(own.idle, [...at, "idle"]),
      ];
    }),
  ];
}

/**
 * Which row a step becomes: a user message, an assistant message, or a compaction, the one kind a system step
 * may be; a system step without one has no row, so the step is refused whole, and a compaction on any other step
 * is refused by itself. `where` is the step's path.
 */
export function stepKindOf(step: Step, where: string): StepKind | Refused {
  if (step.source === "system") {
    if (step.compaction === undefined) {
      return refused(where, "a system step without a compaction has no row in this store");
    }

    return "compaction";
  }

  if (step.compaction !== undefined) {
    return refused(
      `${where}.compaction`,
      `only a system step may carry a compaction in this store; this one's source is ${step.source}`,
    );
  }

  return step.source;
}

/**
 * Which row a step becomes, for the derivation and the rows.
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} a system step without a compaction, or a user or agent step carrying one
 */
export function stepKind(step: Step, where: string): StepKind {
  return thrown(stepKindOf(step, where));
}

/**
 * The bytes of an attachment of any kind the store holds by mime (image, audio, video, document), from the blobs
 * under its digest, for the row to carry inline.
 *
 * @param where - the part's path in the document, named by the refusal
 * @throws {Error} the part names no blob the document carries, or names one that does not hash to its key
 */
export function attachmentBytes(part: MediaPart, blobs: Blobs, where: string): Uint8Array {
  const digest = part.source.digest;
  const bytes = digest === undefined ? undefined : blobs.get(digest);
  if (digest === undefined || bytes === undefined) {
    throw refusal(
      `${where}.source.digest`,
      "the document carries no blob under it to carry inline",
    );
  }

  if (sha256Urn(bytes) !== digest) {
    throw refusal(`${where}.source.digest`, "the blob under it does not hash to it");
  }

  return bytes;
}

// The dialect a model's family speaks, by the id alone; a string outside every family takes the plug-in's own entry.
function dialectOf(id: string): DialectName {
  if (id.includes("claude")) return "anthropic";
  if (CHAT_FAMILY.test(id)) return "openai-chat";
  if (RESPONSES_FAMILY.test(id)) return "openai-responses";

  return "anthropic";
}

/**
 * The wire a model string runs through. Measured on 2.6.7 and again on 2.7.0 with one fenced build per family, and the catalog row the
 * binary carries for the endpoint routes the same way: claude under Messages, gpt-5 and later, grok and mai under
 * Responses, gemini and the gpt-3 and gpt-4 ids under Chat Completions.
 *
 * @throws {Error} the string names an embedding, image, or decision model, which no chat route serves
 */
export function wireOf(model: string): Wire {
  const id = model.toLowerCase();
  if (NOT_CHAT.some((pattern) => pattern.test(id))) {
    throw new Error(
      `${JSON.stringify(model)} names no chat model: text-embedding-*, gpt-image-* and *-decisions ids are served through other routes, which no opencode session takes`,
    );
  }

  const editTool = PATCH_FAMILY.test(id) && !PATCH_EXEMPT.test(id) ? "patch" : "edit";

  return { ...WIRES[dialectOf(id)], editTool };
}

/** Whether a model takes a pdf attachment as a document block: one the catalog's `anthropic` row lists with pdf input, under the entry of that name. */
export function takesPdf(model: string): boolean {
  return wireOf(model).provider === WIRES.anthropic.provider && CATALOG_PDF_INPUT.has(model);
}

/**
 * The model a response's row names, as the writer spells it and the derive reads it: the step's name and provider
 * each where given, else the session's (the agent's as its row spells it), the family's provider where neither
 * names one; `holder` is the step's path. A variant only where the row's record (`record`, the step record's
 * `model`) kept one for this very model: the harness writes none of its own, and a model the step moved off takes
 * no stale variant along.
 *
 * @throws {Error} no name on the step nor the session, or an empty name or provider (modelSpelling)
 */
export function responseModel(
  step: Step,
  session: Pick<MessageModel, "id" | "providerID"> | undefined,
  holder: string,
  record?: unknown,
): MessageModel {
  const spelled = modelSpelling(
    step.model?.name ?? session?.id,
    step.model?.provider ?? session?.providerID,
    holder,
  );
  const kept = isJsonObject(record) ? record : {};
  const same = kept.id === spelled.id && kept.providerID === spelled.providerID;

  return {
    ...spelled,
    ...(same && typeof kept.variant === "string" ? { variant: kept.variant } : {}),
  };
}

/**
 * A model as the store spells it, under its family's provider where none is named; `holder` is the path of what
 * names the model (a step, the agent).
 *
 * @throws {Error} no name at all (the holder names no model, nor does the agent), or an empty name or provider:
 *   no model the rows spell, and the writer invents none
 */
export function modelSpelling(
  name: string | undefined,
  provider: string | undefined,
  holder: string,
): Pick<MessageModel, "id" | "providerID"> {
  if (name === undefined) {
    throw refusal(
      holder,
      "it names no model, nor does agent.model, and the store holds a model on every response row; name one on either",
    );
  }
  const providerID = provider ?? wireOf(name).provider;
  if (name === "" || providerID === "") {
    throw refusal(
      `${holder}.model`,
      `the store holds no model named ${JSON.stringify(name)} under provider ${JSON.stringify(providerID)}`,
    );
  }

  return { id: name, providerID };
}

// A result part that is not text has no row, so the part is refused by name.
function textOutput(action: Action, where: string): readonly TextPart[] | undefined {
  if (action.output === undefined) return undefined;

  return action.output.map((part, index) => {
    if (part.type !== "text") {
      throw refusal(
        `${where}.output[${index}]`,
        `the store holds text results only, not a result part of type ${JSON.stringify(part.type)}`,
      );
    }

    return { type: "text", text: part.text };
  });
}

/**
 * Classify an action for the store and the request alike.
 *
 * @param where - the action's path in the document, named by the refusal
 * @throws {Error} `errored` is set without `error`, `error` is set with `errored: false`, the error lacks a code
 *   or a message, or a result part is not text
 */
export function toolOutcome(action: Action, where: string): ToolOutcome {
  if (action.errored === true && action.error === undefined) {
    throw refusal(`${where}.errored`, FLAG_WITHOUT_ERROR);
  }

  if (action.errored === false && action.error !== undefined) {
    throw refusal(`${where}.errored`, FLAG_FALSE_WITH_ERROR);
  }

  const output = textOutput(action, where);
  if (action.error !== undefined) {
    const error = storedError(action.error, `${where}.error`);

    return output === undefined ? { kind: "failed", error } : { kind: "failed", error, output };
  }

  return output === undefined ? { kind: "unanswered" } : { kind: "completed", output };
}

/**
 * The actions of a step in the order its content names them, a call no part names after them (markedContent).
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} the content names an action the step does not carry
 */
export function namedActions(step: Step, where: string): Action[] {
  const actions = new Map((step.actions ?? []).map((action) => [action.action_id, action]));
  const named: Action[] = [];
  for (const [index, part] of markedContent(step).entries()) {
    if (part.type !== "action") continue;

    const action = actions.get(part.action_id);
    if (action === undefined) {
      throw refusal(`${where}.content[${index}]`, absentAction(part.action_id));
    }

    named.push(action);
  }

  return named;
}

/**
 * Why a scalar would come back from the store changed, or nothing: the shared encoding rule (refuseLeaves, the
 * one refuseEncoding names the trajectory's leaves by) on one value, so a record, a count, or a text it fails
 * goes whole on the same pass the trajectory's leaves are named on.
 */
export function uncarriedValue(value: unknown): string | undefined {
  const out: UnsupportedField[] = [];
  refuseLeaves(out, value, [], {
    skip: () => false,
    spell: () => "",
    limits: ENCODING,
    root: "payload",
  });

  return out[0]?.why;
}
