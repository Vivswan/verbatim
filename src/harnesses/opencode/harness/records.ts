// The OpenCode store as the version this plug-in is verified at writes it: the three tables a session lives in,
// the JSON each row's `data` column carries, and the file layout under a home. One shape per record; a store
// whose tables differ is refused by name, never read by guess, and one whose tables agree reads whatever version
// its rows say.

import { isDeepStrictEqual } from "node:util";
import { modelTools } from "@opencode/core/tool/model-policy";
import { Selection } from "@opencode/schema/config/model";
import { FinishReason } from "@opencode/schema/llm";
import { type Model, Ref } from "@opencode/schema/model";
import { ToolStateRunning, ToolStateStreaming } from "@opencode/schema/session-message";
import { TokenUsage } from "@opencode/schema/token-usage";
import { Schema } from "effect";
import { attempt } from "es-toolkit";
import { markedContent, UnwritableDocumentError } from "../../../atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type ErrorInfo,
  type MediaPart,
  type Step,
  type StepMetrics,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../atif/document/records.ts";
import {
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../../shared/json.ts";
import { type RequestModel, refusedRequested, underLimit } from "../../contract/harness/harness.ts";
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

/** The context limit the launch's config gives the model: the window the derivation's compaction rules measure against. */
export const CONTEXT_LIMIT = 100000;

/** The output limit the launch's config gives the model, and the `max_tokens` the harness asks for. */
export const OUTPUT_LIMIT = 4000;

/** The reply before a compaction, under the window as the live build ran it, so the harness compacts through its route alone. */
export const TOKENS_BEFORE_COMPACT = underLimit(95_000, CONTEXT_LIMIT);

/** The title of a session whose trajectory names none; an untitled one draws a title call that would take the turn's answer. */
export const SESSION_TITLE = "verbatim session";

// A model reference as the harness spells one, `<provider>/<id>[#variant]` (schema/model.ts Ref.parse).
const MODEL_SEPARATOR = "/";

/** The variant name the resolver reads as none (model-resolver.ts withVariant), the one the store fills on a session column naming none (session/info.ts fromRow). */
export const DEFAULT_VARIANT = "default";

// What every refusal of a model string that is no reference tail says of the spelling.
const NO_REFERENCE = "is no model reference the harness reads: an id, then at most one #variant";

// What every refusal of a request's model string that is no reference says of the spelling.
const NO_REQUEST_REFERENCE =
  "is no model reference the harness reads: <provider>/<id>[#variant], the provider before the first /, or <id>[#variant] alone under the session's provider";

/** How a request names the provider it runs under, the harness's own model reference: what every refusal of a provider's resolution points at. */
export const PROVIDER_SPELLING =
  "on the record's provider, or for a request as --model <provider>/<id>[#variant], as opencode spells a model reference";

/** What a provider that is no provider id is refused as, after the spelling (isProviderId). */
export const NO_PROVIDER_ID = "is no provider id the harness reads: one without / or #";

/** Whether a text is a provider id the harness reads (config/model.ts ProviderID, the selection's): one without `/` or `#`, which a reference is split at, and not empty. */
export const isProviderId: (text: string) => boolean = Schema.is(Selection.to.fields.providerID);

/** The reasons a compaction row may carry: the harness's own on overflow, and the API route's; the writer refuses any other word. */
export const COMPACTION_REASONS = ["auto", "manual"] as const;

/** The finish words an assistant message may carry, the pinned package's own tuple; the harness refuses a message with any other on resume, and so does the writer. */
export const MESSAGE_FINISHES = FinishReason.literals;

/** The tool states a call sits in before it ran to an end (2.7.0); a call read in one is written back in it. */
export const UNFINISHED_STATES = ["streaming", "running"] as const;

// The two unfinished states by the schema's own shapes (session-message.ts ToolStateStreaming, ToolStateRunning).
const isStreaming = Schema.is(ToolStateStreaming);
const isRunning = Schema.is(ToolStateRunning);

// A message's usage by the schema's own shape (token-usage.ts Info): the five counts, each finite.
const isTokens = Schema.is(TokenUsage.Info);

// What the harness settles an unfinished call to on resume (runner/llm.ts settleStaleToolCalls).

/** The settled error's message, the tool's name after it. */
const INTERRUPTED = "Tool execution interrupted";

/** The tool whose settled message names its child session too. */
const SUBAGENT_TOOL = "subagent";

/** The error type of a settlement's abort, a call's and a response's alike. */
export const ABORTED_TYPE = "aborted";

/** The states a compaction row holds (2.7.0): running with the summary so far, completed, or failed with its error. */
const COMPACTION_STATES = ["running", "completed", "failed"] as const;

/**
 * The turn rows that carry their kind on the record, where an idle row is the list's own kind: the switch rows 2.7.0
 * stores on a resume under another model or another agent, and the notice it stores before a turn whose instruction
 * sources changed since the last (session/instruction-state.ts commit: the day, the environment, an agent's text).
 */
const KINDED_TURN_ROW_TYPES = ["model-switched", "agent-switched", "system"] as const;

/** The instruction source whose notice the derive predicts: the day, re-read before every turn (instructions/builtins.ts). */
export const DATE_SOURCE = "core/date";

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
const ATTACHMENT_TYPES = ["image", "audio", "video", "document"] as const;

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
  instruction_state: [
    "session_id",
    "epoch_start",
    "through_seq",
    "initial_values",
    "current_values",
  ],
  instruction_blob: ["hash", "value"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** A table the plug-in reads or writes. */
export type Table = keyof typeof TABLE_COLUMNS;

/** The tool the harness edits files with under a model: `patch` under the gpt ids it gates, `edit` elsewhere. */
export type EditTool = "edit" | "patch";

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

/** A kinded turn row's kind, which its record carries as `type`. */
export type KindedTurnRowType = (typeof KINDED_TURN_ROW_TYPES)[number];

/** Whether a stored row type is a kinded turn row's: a switch row's or the instruction notice's. */
export const isKindedTurnRowType: (type: unknown) => type is KindedTurnRowType = Schema.is(
  Schema.Literals(KINDED_TURN_ROW_TYPES),
);

/**
 * The message kinds a session holds that the reader maps: `idle` closes each turn, `compaction` records a summary
 * or its failure, a switch row marks a resume under another model, another variant of it, or another agent, and a
 * `system` row is the notice of an instruction source that changed between turns; the reader keeps the idle, switch
 * and notice rows as turn rows on the step before them, every one among them.
 */
export type MessageType = "user" | "assistant" | "compaction" | "idle" | KindedTurnRowType;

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

/**
 * A session's `instruction_state` row (2.7.0): the epoch the system prompt's instruction sections render from, by the
 * sequence it started at, the sequence the values are current through, and each source's value by its blob hash at
 * the epoch's start and now; a completed compaction starts a new epoch at the current values (advanceEpoch).
 */
export interface InstructionStateRow {
  readonly session_id: string;
  readonly epoch_start: number;
  readonly through_seq: number;
  readonly initial_values: string;
  readonly current_values: string;
}

/** An `instruction_blob` row: one source's value, as JSON, under its hash. */
export interface InstructionBlobRow {
  readonly hash: string;
  readonly value: string;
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

/** A model reference as the harness keeps one: on an assistant message, on the session row, in a `<provider>/<id>[#variant]` string (schema/model.ts Ref); `variant` only where one is named. */
export interface MessageModel {
  readonly id: string;
  readonly providerID: string;
  readonly variant?: string;
}

/** A model spelling with the path of the field it came from, the name that spelled it or the record that stands whole, so a refusal of the spelling names that field and never picks a path of its own. */
export interface SpelledModel {
  readonly model: MessageModel;
  readonly path: string;
}

/**
 * The agent's model as the walk admitted it (AdmittedSession.model), with the path of the record naming it:
 * `agent`, or a child's `trajectories[k].agent`. A response naming no model inherits it; one naming its model alone
 * borrows its provider; each refusal names that record's own field.
 */
export interface AdmittedAgentModel {
  readonly model: MessageModel;
  readonly holder: string;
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
interface ToolFileResult {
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
type ToolState =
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

/** Why a marker naming an action its step does not carry has no row. */
export function absentAction(id: string): string {
  return `it names action ${id}, which the step does not carry`;
}

/** The status word the step's record kept from its row, whatever it is; nothing for a step from elsewhere, or one whose payload holds no record. */
function recordedStatusOf(step: Step): unknown {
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
function attachmentIdentity(digest: unknown, mime: unknown, name: unknown): string {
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
  if (isStreaming(state)) return "streaming";
  if (isRunning(state)) return "running";

  return undefined;
}

/**
 * Whether the store holds a response with no completion time, which the harness settles on resume before it replays
 * anything (runner/llm.ts drain): each unfinished call fails with the abort naming the tool, then the row with the
 * abort `Step interrupted`, whatever it held (write.ts settledRow).
 *
 * The writer takes the completion time from the step's end time. The settlement reaches the rows at or after the
 * latest completed compaction, which the caller judges.
 */
export function incompleteResponse(step: Step): boolean {
  return step.source === "agent" && step.end_time === undefined;
}

/** The error the harness settles an unfinished call to on resume (runner/llm.ts settleStaleToolCalls): the abort naming the tool, a subagent's naming the child session its running metadata holds, where it names one. */
export function interruptedError(
  name: string,
  metadata: unknown,
): { readonly type: string; readonly message: string } {
  const sessionId = isJsonObject(metadata) ? metadata.sessionID : undefined;
  const child =
    name === SUBAGENT_TOOL && typeof sessionId === "string" && sessionId !== ""
      ? ` (sessionID: ${sessionId})`
      : "";

  return { type: ABORTED_TYPE, message: `${INTERRUPTED}: ${name}${child}` };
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
function carriedCounts(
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
interface IdleEntry {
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
 * The tool the harness edits files with under a model, the vendor's own policy (tool/model-policy.ts modelTools):
 * `patch` where it hides `edit` and `write` under the id, `edit` elsewhere. The id is given as the model's `id` and
 * `modelID` both, the two the policy reads; a configured `modelID` alias is unread.
 */
export function editToolOf(model: string): EditTool {
  const { hidden } = modelTools({
    model: { id: model, modelID: model } as Model.Info,
    websearch: false,
    fullCodeMode: false,
  });

  return hidden.has("edit") ? "patch" : "edit";
}

/**
 * The name a model row spells; `holder` is the path of what names the model (a step, the agent).
 *
 * @throws {Error} no name at all (the holder names no model, nor does the agent), or an empty one: no model the
 *   rows spell, and the writer invents none
 */
function modelName(name: string | undefined, holder: string): string {
  if (name === undefined) {
    throw refusal(
      holder,
      "it names no model, nor does agent.model, and the store holds a model on every response row; name one on either",
    );
  }
  if (name === "") throw refusal(`${holder}.model`, 'the store holds no model named ""');

  return name;
}

/** The `<provider>/<model>[#variant]` reference a provider and a model string spell, the form the harness reads a model reference from (schema/model.ts Ref.parse): the launch's pin and every resolution share the one spelling. */
export function referenceOf(provider: string, model: string): string {
  return `${provider}${MODEL_SEPARATOR}${model}`;
}

/** The request's model as the harness reads a `--model`: the provider it names, where the caller's spelling holds a `/`, and the model string past it, `<id>[#variant]`. */
export interface RequestSpelling {
  readonly provider: string | undefined;
  readonly model: string;
}

/**
 * The request's model as the harness reads a `--model` (schema/model.ts Ref.parse): a caller's spelling holding a
 * `/` names the provider before the first one and the model string past it, the entry the request runs under
 * whatever the records name, as a resume under another model; a spelling without one, and the document's own
 * name, is the model string alone under the session's provider, its `#variant` read where the selection is made
 * (selectionOf).
 *
 * @throws {Error} a caller's spelling holding a `/` that is no reference (an empty provider or id, a `#` in the
 *   provider, an empty or a second variant), as the request's usage error (refusedRequested)
 */
export function requestSpelling(model: RequestModel): RequestSpelling {
  const at = model.name.indexOf(MODEL_SEPARATOR);
  if (model.source !== "given" || at < 0) return { provider: undefined, model: model.name };

  const [, reference] = attempt(() => Ref.parse(model.name));
  if (reference === null) throw refusedRequested(HARNESS_NAME, model, NO_REQUEST_REFERENCE);

  return { provider: reference.providerID, model: model.name.slice(at + 1) };
}

/** The provider the request's model names (requestSpelling), none where it names none or the request names no model. */
export function spelledProvider(model: RequestModel | undefined): string | undefined {
  return model === undefined ? undefined : requestSpelling(model).provider;
}

/** The refusal of a model string that is no reference tail (Ref.parse), at the name of the record `holder` that spells it. */
export function notReference(holder: string, model: string): UnwritableDocumentError {
  return refusal(`${holder}.name`, `${JSON.stringify(model)} ${NO_REFERENCE}`);
}

/** The refusal of the request's settled model that is no reference (the contract's refusedRequested): a caller's under the request's grammar, the document's own as a reference tail. */
export function notReferenceRequested(model: RequestModel): Error {
  return refusedRequested(
    HARNESS_NAME,
    model,
    model.source === "given" ? NO_REQUEST_REFERENCE : NO_REFERENCE,
  );
}

/** The refusal of the request's settled model as a selection the `provider` entry serves no request from (a variant the row lacks, a model typed outside chat or disabled), `why` the resolution's own words (the contract's refusedRequested). */
export function unservedRequested(model: RequestModel, provider: string, why: string): Error {
  return refusedRequested(
    HARNESS_NAME,
    model,
    `is no selection the ${provider} entry serves: ${why}`,
  );
}

/** The refusal of a provider that is no provider id (isProviderId), at `path`. */
function notProviderId(path: string, provider: string): UnwritableDocumentError {
  return refusal(path, `${JSON.stringify(provider)} ${NO_PROVIDER_ID}`);
}

/** A variant as the resolver applies one (model-resolver.ts withVariant; session.ts switchModel compares the same way): `default` names none. */
export function namedVariant(variant: string | undefined): string | undefined {
  return variant === DEFAULT_VARIANT ? undefined : variant;
}

/** Whether two references name one model as the harness compares them before storing a switch (session.ts switchModel): the provider, the id, and the variant with `default` reading as none. */
export function sameReference(left: MessageModel, right: MessageModel): boolean {
  return (
    left.providerID === right.providerID &&
    left.id === right.id &&
    namedVariant(left.variant) === namedVariant(right.variant)
  );
}

/**
 * A model as the store spells it: the name under the provider named, read as the harness reads a reference's tail
 * (schema/model.ts Ref.parse), so a `#variant` suffix lands on `variant` and the bare id on `id`, the row's key; the writer
 * resolves a document naming no provider before any row is spelled (withProvider), so none is resolved here.
 * `holder` is the path of the record the name came from, `providerHolder` that of the provider's, the same record
 * unless a step borrowed the agent's provider.
 *
 * @throws {Error} as `modelName`; no provider, or an empty one; a name that is no reference tail
 */
export function modelSpelling(
  name: string | undefined,
  provider: string | undefined,
  holder: string,
  providerHolder: string = holder,
): MessageModel {
  const spelled = modelName(name, holder);
  if (provider === undefined) {
    throw refusal(
      `${holder}.model.provider`,
      "it names no provider, nor does agent.model, and the store holds every model under one; name the provider the session runs under",
    );
  }
  if (provider === "") {
    throw refusal(
      `${holder}.model`,
      `the store holds no model named ${JSON.stringify(spelled)} under provider ""`,
    );
  }
  if (!isProviderId(provider)) throw notProviderId(`${providerHolder}.model.provider`, provider);

  try {
    return Ref.parse(referenceOf(provider, spelled));
  } catch {
    throw notReference(`${holder}.model`, spelled);
  }
}

/**
 * The model a response's row names, as the writer spells it and the derive reads it, with the field it came from;
 * `holder` is the step's path, `agent` the agent's model as the walk admitted it with the record naming it. A step
 * naming no model inherits the agent's reference whole, variant included, as the harness stamps every response
 * with the session's. A step naming its model takes the name's own variant, else the one the row's record
 * (`record`, the step record's `model`) kept for this very model, the record then the field: the harness writes
 * none of its own, and a model the step moved off takes no stale variant along. A step naming its model alone
 * borrows the agent's provider. Each refusal names the record the field came from.
 *
 * @throws {Error} no name on the step nor the agent, or an empty name or provider (modelSpelling)
 */
export function responseModel(
  step: Step,
  agent: AdmittedAgentModel | undefined,
  holder: string,
  record?: unknown,
): SpelledModel {
  const name = step.model?.name;
  const provider = step.model?.provider;
  const inherited = name === undefined ? agent : undefined;
  // Each field's holder: the step, or the agent's record where the step borrowed the field from it.
  const nameHolder = inherited?.holder ?? holder;
  const providerHolder = provider === undefined && agent !== undefined ? agent.holder : holder;
  const spelled = modelSpelling(
    name ?? agent?.model.id,
    provider ?? agent?.model.providerID,
    nameHolder,
    providerHolder,
  );
  const named = `${nameHolder}.model.name`;
  const model =
    inherited?.model.variant === undefined
      ? spelled
      : { ...spelled, variant: inherited.model.variant };
  if (model.variant !== undefined) return { model, path: named };

  const kept = isJsonObject(record) ? record : {};
  const same = kept.id === model.id && kept.providerID === model.providerID;
  if (!same || typeof kept.variant !== "string") return { model, path: named };

  return {
    model: { ...model, variant: kept.variant },
    path: `${holder}.${fieldPath(...RECORD_KEYS, "model")}`,
  };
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

/** The harness home under a user home: the user home itself, since the store and the config both hang from HOME through the XDG directories. */
export function homeUnder(userHome: string): string {
  return userHome;
}
