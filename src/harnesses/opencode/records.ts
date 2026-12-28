// The OpenCode store at the one version this plug-in reads and writes: the three tables a session lives in, the
// JSON each row's `data` column carries, and the file layout under a home. One shape per record; a store whose
// tables differ is refused by name, never read by guess.

import { type Blobs, sha256Urn } from "../../atif/blobs.ts";
import {
  type Action,
  type ContentPart,
  type MediaPart,
  type Step,
  type TextPart,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../atif/records.ts";
import { isJsonObject, type JsonObject } from "../../json.ts";
import { underLimit } from "../records.ts";

/** The name this harness goes by in the registry and in the extension payloads. */
export const HARNESS_NAME = "opencode";

/** The OpenCode version whose store these shapes describe. */
export const OPENCODE_VERSION = "2.6.7";

/** The provider entry the plug-in's config pins every model under; a trajectory naming no provider gets it. */
export const PROVIDER_ID = "anthropic";

/**
 * The context limit the launch's config gives the model. The derivation counts a reply past the limit less the
 * output budget as overflowing: a bound the probe measured, not the docs' window less buffer (GAPS.md `overflow-bound`).
 */
export const CONTEXT_LIMIT = 100000;

/** The output limit the launch's config gives the model, and the `max_tokens` the harness asks for. */
export const OUTPUT_LIMIT = 4000;

/** The reply before a compaction, under the window as the live build ran it, so the harness compacts through its route alone. */
export const TOKENS_BEFORE_COMPACT = underLimit(95_000, CONTEXT_LIMIT);

/** The title of a session whose trajectory names none; an untitled one draws a title call that would take the turn's answer. */
export const SESSION_TITLE = "verbatim session";

/** The reasons a compaction row may carry: the harness's own on overflow, and the API route's. */
export const COMPACTION_REASONS = ["auto", "manual"] as const;

/** A compaction trigger to the store's reason: its own words, ATIF's `limit` and `manual`, the build suite's `compaction`. */
const REASON_OF_TRIGGER: ReadonlyMap<string, CompactionReason> = new Map([
  ["auto", "auto"],
  ["manual", "manual"],
  ["limit", "auto"],
  ["compaction", "auto"],
]);

/** The finish words an assistant message may carry; the harness refuses a message with any other on resume. */
export const MESSAGE_FINISHES = [
  "stop",
  "length",
  "tool-calls",
  "content-filter",
  "error",
  "unknown",
] as const;

/** A stop reason to the store's finish: its own words, the reasons ATIF's schema lists, and Anthropic's raw reasons. */
const FINISH_OF_STOP_REASON: ReadonlyMap<string, MessageFinish> = new Map([
  ...MESSAGE_FINISHES.map((finish): [string, MessageFinish] => [finish, finish]),
  ["completed", "stop"],
  ["tools", "tool-calls"],
  ["max_tokens", "length"],
  ["context_limit", "length"],
  ["errored", "error"],
  ["refused", "content-filter"],
  ["end_turn", "stop"],
  ["tool_use", "tool-calls"],
  ["stop_sequence", "stop"],
  ["refusal", "content-filter"],
]);

/** The data directory under a home. */
export const DATA_DIR = [".local", "share", "opencode"] as const;

/** The database file in the data directory. */
export const DATABASE_FILE = "opencode.db";

/** The sidecar suffixes a WAL-mode database keeps beside the file; a live writer's rows sit in the first. */
export const DATABASE_SIDECARS = ["-wal", "-shm"] as const;

/** The columns of each table the plug-in touches, in the store's order; a table that differs is another version. */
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

/** One of the compaction reasons. */
export type CompactionReason = (typeof COMPACTION_REASONS)[number];

/** One of the finish words. */
export type MessageFinish = (typeof MESSAGE_FINISHES)[number];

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

/** The message kinds a session holds; `idle` closes each turn and `compaction` records a summary or its failure. */
export type MessageType = "user" | "assistant" | "compaction" | "idle";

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

/** Token counts as a message's `data` carries them. */
export interface MessageTokens {
  readonly input: number;
  readonly output: number;
  readonly reasoning: number;
  readonly cache: { readonly read: number; readonly write: number };
}

/** The model an assistant message ran on; `variant` only where the model's config names one. */
export interface MessageModel {
  readonly id: string;
  readonly providerID: string;
  readonly variant?: string;
}

/** An attachment on a user message, its bytes inline as base64. */
export interface UserFile {
  readonly data: string;
  readonly mime: string;
  readonly source: { readonly type: "inline" };
  readonly name: string;
}

/** A user message's `data`: the text as typed and the attachments it came with. */
export interface UserMessageData {
  readonly time: { readonly created: number };
  readonly text: string;
  readonly files: readonly UserFile[];
}

/** An assistant message's `data`; the later `time` marks are absent while the message streams. */
export interface AssistantMessageData {
  readonly time: {
    readonly created: number;
    readonly firstToken?: number;
    readonly streamed?: number;
    readonly completed?: number;
  };
  readonly agent: string;
  readonly model: MessageModel;
  readonly content: readonly JsonObject[];
  readonly finish?: string;
  readonly rawFinish?: string;
  readonly cost: number;
  readonly tokens: MessageTokens;
  readonly error?: JsonObject;
}

/**
 * A compaction message's `data`: the summary when it took, the error when it did not, why it ran (`auto` on
 * overflow, `manual` through the API), and what the summary call cost. `keepID` names the message the summary
 * replaces history up to.
 */
export interface CompactionMessageData {
  readonly metadata?: { readonly keepID: string };
  readonly time: { readonly created: number };
  readonly status: string;
  readonly reason: string;
  readonly model?: { readonly id: string; readonly providerID: string };
  readonly summary?: string;
  readonly error?: JsonObject;
  readonly cost: number;
  readonly tokens: MessageTokens;
}

/** An idle message's `data`: how the turn ended. */
export interface IdleMessageData {
  readonly time: { readonly created: number };
  readonly outcome: string;
  readonly error?: JsonObject;
}

/** A text part's `data`. */
export interface TextPartData {
  readonly type: "text";
  readonly text: string;
}

/** A tool part's state: the call's input, and its content or its error once it ran. */
export interface ToolState {
  readonly status: string;
  readonly input: JsonObject;
  readonly content?: readonly TextPartData[];
  readonly metadata?: JsonObject;
  readonly error?: { readonly type: string; readonly message: string };
}

/** A tool part's `data`: the call and its result in one record. */
export interface ToolPartData {
  readonly type: "tool";
  readonly id: string;
  readonly name: string;
  readonly executed: boolean;
  readonly state: ToolState;
  readonly time: { readonly created: number; readonly ran?: number; readonly completed?: number };
}

/** The three step kinds the store has rows for. */
export type StepKind = "user" | "agent" | "compaction";

/** The error a failed call carries, in the store's words. */
export interface ToolError {
  readonly type: string;
  readonly message: string;
}

/** A call as the store can hold it: unanswered, answered with text, or failed, with any text it produced beside the error. */
export type ToolOutcome =
  | { readonly kind: "pending" }
  | { readonly kind: "completed"; readonly output: readonly TextPart[] }
  | { readonly kind: "failed"; readonly error: ToolError; readonly output?: readonly TextPart[] };

/** The error every refusal of this plug-in throws: the harness, the field's path, and why. */
export function refusal(path: string, detail: string): Error {
  return new Error(`${HARNESS_NAME} refuses ${path}: ${detail}`);
}

/**
 * What a compaction step records: a summary and no error is a completed one, no summary is a failed one.
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} the step carries both a summary and an error, a state the store never holds
 */
export function compactionOutcome(step: Step, where: string): "completed" | "failed" {
  const summary = step.compaction?.summary;
  if (summary !== undefined && step.error !== undefined) {
    throw refusal(
      `${where}.error`,
      "the step also carries a summary; the store holds a compaction's summary or its error, not both",
    );
  }

  return summary === undefined ? "failed" : "completed";
}

/**
 * The finish an assistant message carries for a step's stop reason.
 *
 * @param where - the stop reason's path in the document, which the refusal names
 * @throws {Error} the reason has no finish in the store
 */
export function finishOf(stopReason: string, where: string): MessageFinish {
  const finish = FINISH_OF_STOP_REASON.get(stopReason);
  if (finish === undefined) {
    throw refusal(
      where,
      `stop reason ${JSON.stringify(stopReason)} has no finish in the store, which holds ${MESSAGE_FINISHES.join(", ")}`,
    );
  }

  return finish;
}

/**
 * The reason a compaction row carries for a step's trigger.
 *
 * @param where - the trigger's path in the document, which the refusal names
 * @throws {Error} the trigger has no reason in the store
 */
export function reasonOf(trigger: string, where: string): CompactionReason {
  const reason = REASON_OF_TRIGGER.get(trigger);
  if (reason === undefined) {
    throw refusal(
      where,
      `compaction trigger ${JSON.stringify(trigger)} has no reason in the store, which holds ${COMPACTION_REASONS.join(", ")}`,
    );
  }

  return reason;
}

/**
 * Which row a step becomes: a user message, an assistant message, or a compaction, the one kind a system step
 * may be.
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} a system step without a compaction, or a user or agent step carrying one
 */
export function stepKind(step: Step, where: string): StepKind {
  if (step.source === "system") {
    if (step.compaction === undefined) {
      throw refusal(
        `${where}.source`,
        "a system step without a compaction has no row in this store",
      );
    }

    return "compaction";
  }

  if (step.compaction !== undefined) {
    throw refusal(
      `${where}.compaction`,
      `only a system step may carry a compaction in this store; this one's source is ${step.source}`,
    );
  }

  return step.source;
}

/**
 * The bytes of an image attachment, from the blobs under its digest.
 *
 * @param where - the part's path in the document, named by the refusal
 * @throws {Error} the part names no blob the document carries, or names one that does not hash to its key
 */
export function imageBytes(part: MediaPart, blobs: Blobs, where: string): Uint8Array {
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

/** The row identity a text or data part carries under verbatim's namespace, empty when it carries none. */
export function partIdentityOf(part: ContentPart): JsonObject {
  const payload = part.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  const record = isJsonObject(payload) ? payload.record : undefined;

  return isJsonObject(record) ? record : {};
}

function textOutput(action: Action, where: string): readonly TextPart[] | undefined {
  if (action.output === undefined) return undefined;

  return action.output.map((part, index) => {
    if (part.type !== "text") {
      throw refusal(
        `${where}.output[${index}].type`,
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
 * @throws {Error} `errored` is set without `error`, `error` is set with `errored: false`, or a result part is not text
 */
export function toolOutcome(action: Action, where: string): ToolOutcome {
  if (action.errored === true && action.error === undefined) {
    throw refusal(
      `${where}.errored`,
      "the action is marked errored without error details; the store holds none to invent",
    );
  }

  if (action.errored === false && action.error !== undefined) {
    throw refusal(
      `${where}.errored`,
      "the action carries error details with errored false; the store has no such state",
    );
  }

  const output = textOutput(action, where);
  if (action.error !== undefined) {
    const error = {
      type: action.error.code ?? "tool.execution",
      message: action.error.message ?? "",
    };

    return output === undefined ? { kind: "failed", error } : { kind: "failed", error, output };
  }

  return output === undefined ? { kind: "pending" } : { kind: "completed", output };
}

/**
 * The actions of a step in the order its content names them.
 *
 * @param where - the step's path in the document, named by the refusal
 * @throws {Error} the content names an action the step does not carry, or the step carries one the content never
 *   names, which the store could place only by guess
 */
export function namedActions(step: Step, where: string): Action[] {
  const actions = new Map((step.actions ?? []).map((action) => [action.action_id, action]));
  const named: Action[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    if (part.type !== "action") continue;

    const action = actions.get(part.action_id);
    if (action === undefined) {
      throw refusal(
        `${where}.content[${index}].action_id`,
        `it names action ${part.action_id}, which the step does not carry`,
      );
    }

    named.push(action);
  }

  const unnamed = (step.actions ?? []).findIndex((action) => !named.includes(action));
  if (unnamed !== -1) {
    throw refusal(
      `${where}.actions[${unnamed}]`,
      "it has no part in the step's content; the store places a call by its part, so an unnamed call has no position",
    );
  }

  return named;
}
