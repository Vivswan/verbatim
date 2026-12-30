// Codex's rollout store as the verified codex-cli writes it, a rollout of another version read through the same
// shapes: one JSONL file per thread under `sessions/YYYY/MM/DD/`, one more per revert, each later one naming the
// retained prefix of the one before it; every line `{timestamp, ordinal, type, payload}` (the ordinal under a
// paginated history_mode alone), and a response_item
// line carrying a Responses API item verbatim plus the thread's own `metadata`. The named keys are the ones a
// conversion reads; the harness adds more by configuration (git state, reasoning effort, collaboration mode), and
// the reader carries a line whole.

import type { Trajectory } from "../../../atif/document/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type { EncodingLimits } from "../../contract/records.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The CLI's name for this plug-in and its folder name. */
export const HARNESS_NAME = "codex";

/** The codex-cli version these shapes were measured at, from verified-version.json, which the nightly's bump moves with the pin; a rollout of another version is held to them, and a refusal names both. */
export const CODEX_VERSION = verified.version;

/** The provider name the launcher writes into config.toml and the writer into a fresh session_meta. */
export const MODEL_PROVIDER = "verbatim";
/** Codex's built-in provider id, which keeps its own request shape (`is_openai` in `client.rs`). */
export const OPENAI_PROVIDER = "openai";

// Codex reads the rollout in Rust, whose JSON refuses a lone surrogate, and keeps a line's timestamp as the text written.
export const ENCODING: EncodingLimits = { strings: "wellFormed", times: "text" };

/** The text of the resumed turn that stands for a compaction: Codex compacts only at the start of a turn, so `compact` is one more turn under this text. */
export const COMPACTION_TURN_TEXT = "Continue.";

/** The auto-compact limit the launcher's config.toml sets; a home with no config.toml of its own derives at it. */
export const AUTO_COMPACT_TOKEN_LIMIT = 20000;

/** The directory under `CODEX_HOME` that holds the rollouts, one subtree per day. */
export const SESSIONS_DIR = "sessions";

/** The directory under `CODEX_HOME` an archived thread's rollouts move to, one flat directory (`ThreadListLayout::Flat`). */
export const ARCHIVED_SESSIONS_DIR = "archived_sessions";

/**
 * The rollout file name (`rollout_file_name.rs`, `compression.rs`): a local-time stamp, the thread's UUID, on a
 * rollout `thread/revert` wrote an underscore and the rollout's own UUID (without one the rollout id is the thread
 * id), and on a rollout Codex compressed a `.zst` suffix, which this plug-in names and does not read. The two
 * ids are any text without an underscore here, held to the UUID spellings Codex's parser takes where the name
 * is taken apart (store/util.ts).
 */
export const ROLLOUT_FILE_NAME =
  /^rollout-(?<stamp>\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-(?<id>[^_./]+)(?:_(?<rollout>[^_./]+))?\.jsonl(?<zst>\.zst)?$/;

/** The one `history_mode` under which Codex numbers lines and follows a `history_base` (`ordinal.rs`, `model_context.rs`). */
export const PAGINATED = "paginated";

/**
 * The provider a written thread resumes under, one value for the writer and the derivation: the trajectory's
 * agent provider, else the launcher's own name. The writer puts the trajectory's provider on the header when it
 * names one and this value on every settings event, since Codex resumes under the newest file's header displaced
 * by each later settings event, any thread's (`providerOf`, measured), and the config's provider where no line
 * names one (`extract.rs` in the state crate).
 */
export function writtenProvider(trajectory: Pick<Trajectory, "agent">): string {
  return trajectory.agent.model?.provider ?? MODEL_PROVIDER;
}

/** The two history modes Codex's `ThreadHistoryMode` spells; a header naming none is legacy, its default. */
export type HistoryMode = "legacy" | typeof PAGINATED;

/** Where a thread's base instructions came from, as Codex's `BaseInstructionsProvenance` serializes it. */
export type BaseInstructionsProvenance =
  { readonly type: "custom" } | { readonly type: "model"; readonly model: string };

/** The base instructions the thread started with: the text, and where it came from when the writer said. */
export interface BaseInstructions {
  readonly text: string;
  readonly provenance?: BaseInstructionsProvenance;
}

/** A sub-agent's source as the pinned `SubAgentSource` serializes it: a plain variant, a spawn with its parent thread and depth, or another named source. */
export type SubAgentSource =
  | string
  | {
      readonly thread_spawn: {
        readonly parent_thread_id: string;
        readonly depth: number;
      } & JsonObject;
    }
  | { readonly other: string };

/** The thread's source as the pinned `SessionSource` serializes it: a plain string, or the tagged object of a custom, internal, or sub-agent source. */
export type SessionSource =
  | string
  | { readonly custom: string }
  | { readonly internal: string }
  | { readonly subagent: SubAgentSource };

/**
 * Where a rollout's history continues from, as Codex's `HistoryPosition` serializes it: the rollout id of the
 * retained file (named `thread_id` since the struct predates `thread/revert`; an original rollout's is its thread
 * id), the first ordinal not retained, and the byte count of the retained lines, the header's included.
 */
export interface HistoryPosition {
  readonly thread_id: string;
  readonly end_ordinal_exclusive: number;
  readonly end_byte_offset: number;
}

/**
 * The first line of every rollout: the thread's identity, its cwd, and the binary that wrote it. A thread Codex
 * started on its ordinary route records its base instructions here alone, rebuilding the developer item on each
 * request where the text it sends is non-empty (an incremental-tools window records a fragment item too, GAPS `seed`); a
 * thread started from a seeded line records them nowhere, Codex sending its prompt on each turn without storing it.
 */
export interface SessionMeta {
  readonly id: string;
  readonly session_id: string;
  readonly timestamp: string;
  readonly cwd: string;
  readonly runtime_workspace_roots: readonly string[];
  readonly originator: string;
  readonly cli_version: string;
  readonly source: SessionSource;
  readonly thread_source: string;
  readonly model_provider: string;
  readonly history_mode?: HistoryMode;
  readonly history_base?: HistoryPosition;
  readonly account_scoped: boolean;
  readonly context_window?: JsonObject;
  readonly base_instructions?: BaseInstructions;
}

/** The approval flows a turn allows one by one, as the pinned `GranularApprovalConfig` serializes them; the two the struct defaults on read are written all the same. */
export interface GranularApprovalConfig {
  readonly sandbox_approval: boolean;
  readonly rules: boolean;
  readonly skill_approval?: boolean;
  readonly request_permissions?: boolean;
  readonly mcp_elicitations: boolean;
}

/** The turn's policy for requesting approvals (a sandbox escalation, a rule, a skill, the permissions tool, an MCP elicitation), as the pinned `AskForApproval` serializes it: a plain variant, or the granular flows under their tag. */
export type ApprovalPolicy =
  "untrusted" | "on-request" | "never" | { readonly granular: GranularApprovalConfig };

/** The settings one turn ran under, written before the turn's first item. */
export interface TurnContext {
  readonly turn_id: string;
  readonly root_turn_id: string;
  readonly cwd: string;
  readonly model: string;
  readonly approval_policy: ApprovalPolicy;
  readonly sandbox_policy: JsonObject;
  readonly permission_profile: JsonObject;
  readonly summary: string;
  /** The compaction compatibility hash of the model the turn ran under (`comp_hash`), absent where its catalog entry names none. */
  readonly comp_hash?: string | null;
}

/** The key of the metadata Codex attaches to a message item it stored, describing the content as it was. */
export const PASSTHROUGH_KEY = "internal_chat_message_metadata_passthrough";

/**
 * The harness's view of the injected context, full or as a delta; kept whole, and folded by the derivation, a full
 * snapshot replacing and a partial one overlaying, into the world the next turn's blocks are compared against.
 */
export interface WorldState {
  readonly full: boolean;
  readonly state: JsonObject;
}

/** A text the user side sent, inside a `message` item. */
export interface InputTextPart {
  readonly type: "input_text";
  readonly text: string;
}

/** A text the model sent, inside a `message` item. */
export interface OutputTextPart {
  readonly type: "output_text";
  readonly text: string;
}

/** An image by data URL or URL, inside a `message` item or a tool's output list. */
export interface InputImagePart {
  readonly type: "input_image";
  readonly image_url: string;
  readonly detail?: string;
}

/** One part of a `message` item's content. */
export type MessageContentPart = InputTextPart | OutputTextPart | InputImagePart;

/** The roles a `message` item carries; `developer` is the harness, `user` the person, `assistant` the model. */
export type MessageRole = "developer" | "user" | "assistant";

/** What the harness attaches to an item it authored; opaque to the model and carried whole. */
export type Passthrough = JsonObject;

/** The keys every stored item may carry besides its own. */
interface ItemBase {
  readonly id?: string;
  readonly internal_chat_message_metadata_passthrough?: Passthrough;
}

/** A message from the harness, the user, or the model. */
export interface MessageItem extends ItemBase {
  readonly type: "message";
  readonly role: MessageRole;
  readonly status?: string;
  readonly content: readonly MessageContentPart[];
}

/** The model's call of a function tool, arguments as the JSON text the model wrote. */
export interface FunctionCallItem extends ItemBase {
  readonly type: "function_call";
  readonly call_id: string;
  readonly name: string;
  readonly arguments: string;
  readonly status?: string;
}

/** What a function call returned: a text, or a list of parts when the tool returned an image. */
export interface FunctionCallOutputItem extends ItemBase {
  readonly type: "function_call_output";
  readonly call_id: string;
  readonly output: string | readonly MessageContentPart[];
}

/** The model's call of a freeform tool, its input as the raw text the model wrote. */
export interface CustomToolCallItem extends ItemBase {
  readonly type: "custom_tool_call";
  readonly call_id: string;
  readonly name: string;
  readonly input: string;
  readonly status?: string;
}

/** What a freeform tool returned. */
export interface CustomToolCallOutputItem extends ItemBase {
  readonly type: "custom_tool_call_output";
  readonly call_id: string;
  readonly output: string | readonly MessageContentPart[];
}

/** One summary paragraph of a reasoning item. */
export interface ReasoningSummaryPart {
  readonly type: "summary_text";
  readonly text: string;
}

/** One raw reasoning text of a reasoning item, present only when the provider returns it; the serializer writes a plain `text` element beside the `reasoning_text` kind. */
export interface ReasoningTextPart {
  readonly type: "reasoning_text" | "text";
  readonly text: string;
}

/** The model's reasoning: its summary, its text when given, and the provider's encrypted form. */
export interface ReasoningItem extends ItemBase {
  readonly type: "reasoning";
  readonly summary: readonly ReasoningSummaryPart[];
  readonly content?: readonly ReasoningTextPart[];
  readonly encrypted_content?: string;
}

/**
 * The tools declared to the model inside the input (the Responses Lite route): the namespaces and their tools as
 * Codex serializes them, persisted at a window's first turn and sent as history after it.
 */
export interface AdditionalToolsItem extends ItemBase {
  readonly type: "additional_tools";
  readonly role: "developer";
  readonly tools: readonly JsonObject[];
}

/**
 * The reasoning effort a turn ran under, recorded at the start of every turn under the built-in `openai` provider
 * for a model that takes effort updates (`record_reasoning_effort_override`); the launcher's own provider records
 * none and filters a stored one out of the request.
 */
export interface ConfigurationUpdateItem {
  readonly type: "configuration_update";
  readonly reasoning: { readonly effort: string };
}

/** A Responses API item as the rollout stores it. */
export type ResponseItem =
  | MessageItem
  | FunctionCallItem
  | FunctionCallOutputItem
  | CustomToolCallItem
  | CustomToolCallOutputItem
  | ReasoningItem
  | AdditionalToolsItem
  | ConfigurationUpdateItem;

/**
 * The thread's bookkeeping on a response_item line: its place in the history, who authored it, and for an item
 * a person or the model wrote, the retained record it came from; a block the harness wrote has none.
 */
export interface ResponseItemMetadata {
  readonly history_sequence?: number;
  readonly sampled_through_sequence?: number;
  readonly client_authored?: boolean;
  readonly retained_source?: JsonObject;
  readonly user_input_order?: number;
  /** Set on an effort update Codex recorded itself (`record_reasoning_effort_override`); `is_api_message` replays one with it alone. */
  readonly harness_authored_configuration?: boolean;
}

/** An event the harness showed its UI, kept in the rollout; `type` names the kind, the rest is the kind's own. */
export interface EventMsg {
  readonly type: string;
}

/** Token counts in Codex's names; `total_tokens` is the sum of input and output. */
export interface TokenUsage {
  readonly input_tokens: number;
  readonly cached_input_tokens: number;
  readonly cache_write_input_tokens: number;
  readonly output_tokens: number;
  readonly reasoning_output_tokens: number;
  readonly total_tokens: number;
}

/** The usage one model response reported, with the turn's and the thread's running totals. */
export interface TokenUsageRecord {
  readonly thread_id: string;
  readonly turn_id: string;
  readonly session_id: string;
  readonly root_turn_id: string;
  readonly response_id: string;
  readonly model?: string;
  readonly usage: TokenUsage;
  readonly turn_token_usage: TokenUsage;
  readonly thread_token_usage: TokenUsage;
}

/**
 * What a compaction left: the summary message the next turn opens with, the items that replace the history
 * (the harness's blocks, the person's messages, then the summary), and the context window it moved to.
 */
export interface Compacted {
  readonly message: string;
  readonly replacement_history: readonly ResponseItem[];
  /** One metadata entry per replacement item, where the line has them (a Codex that wrote none has none). */
  readonly replacement_history_metadata?: readonly JsonObject[];
  readonly compaction_response_id: string;
  readonly window_id: string;
  readonly previous_window_id: string;
  readonly first_window_id: string;
  readonly window_number: number;
}

/** What every rollout line carries: when it was written, and its place in the run of lines. */
interface LineBase {
  /** When the line was written, as the text Codex wrote. */
  readonly timestamp: string;

  /** The line's place: the ordinal Codex numbers a paginated rollout's lines with (`ordinal.rs`), else the place after the line before it, which the reader gives a legacy-mode line (store/rollout.ts); written under a paginated header alone. */
  readonly ordinal: number;
}

/** The first line of the file. */
export interface SessionMetaLine extends LineBase {
  readonly type: "session_meta";
  readonly payload: SessionMeta;
}

/** The settings of the turn that follows. */
export interface TurnContextLine extends LineBase {
  readonly type: "turn_context";
  readonly payload: TurnContext;
}

/** The injected context as the harness tracked it. */
export interface WorldStateLine extends LineBase {
  readonly type: "world_state";
  readonly payload: WorldState;
}

/** One item of the conversation, with the thread's bookkeeping beside it. */
export interface ResponseItemLine extends LineBase {
  readonly type: "response_item";
  readonly payload: ResponseItem;
  /** Absent when the harness had none: the serializer skips a `None` (rollout_payload.rs, `skip_serializing_if`). */
  readonly metadata?: ResponseItemMetadata;
}

/** One UI event. */
export interface EventMsgLine extends LineBase {
  readonly type: "event_msg";
  readonly payload: EventMsg;
}

/** One response's usage. */
export interface TokenUsageLine extends LineBase {
  readonly type: "token_usage_record";
  readonly payload: TokenUsageRecord;
}

/** The history replaced by a summary. */
export interface CompactedLine extends LineBase {
  readonly type: "compacted";
  readonly payload: Compacted;
}

/** Any line of a rollout. */
export type RolloutLine =
  | SessionMetaLine
  | TurnContextLine
  | WorldStateLine
  | ResponseItemLine
  | EventMsgLine
  | TokenUsageLine
  | CompactedLine;

/** The kind of the command sessions block (`command_sessions.rs`), which a retained fragment draws anew on resume. */
export const COMMAND_SESSIONS_KIND = "command_sessions";

/** The block an ordinary window announces another model with (`model.rs`, `ModelSwitchInstructions`), outside the injected kinds whose passthrough the built-in provider's profile measured. */
export const MODEL_SWITCH_KIND = "model_switch";

/** A block the harness wrote into the conversation, named by the text it opens with; `tools` is the deferred namespaces block of the Responses Lite route. */
export type InjectedKind =
  | "base_instructions"
  | "developer_instructions"
  | "skills_instructions"
  | "selected_skills"
  | "permissions_instructions"
  | "tools"
  | "agents_md"
  | "environment_context";

/** A response_item line without its item: when it was written, its place, and the thread's bookkeeping. */
export interface LineEnvelope {
  readonly timestamp: string;
  readonly ordinal: number;
  readonly metadata?: ResponseItemMetadata;
}

/**
 * A stored item as a step keeps it: its envelope and the item whole, as read. The writer renders the step's
 * parts and compares them with it: while they match, the kept bytes go back as they were; once they differ, the
 * step renders from its parts with the item's identity alone.
 */
export interface KeptItem {
  readonly line: LineEnvelope;
  readonly item: JsonObject;
}

/** The usage record a response wrote, kept on its step: its line's place and the record whole, as read. */
export interface KeptUsage {
  readonly line: { readonly timestamp: string; readonly ordinal: number };
  readonly payload: TokenUsageRecord;
}

/**
 * What a step keeps under the verbatim namespace: its items in file order, indexed by its parts and actions, and
 * the usage record that gave an agent step its metrics and model.
 */
export interface StepExtension {
  readonly items: readonly KeptItem[];
  readonly usage?: KeptUsage;
}

/**
 * What a content part keeps: its item's index in the step (absent on an action's output parts, which belong to
 * the action's output item) and the block kind when the harness wrote it. The part's own keys past its content
 * live in the kept item and come back with it while the part is unchanged.
 */
export interface PartExtension {
  readonly item?: number;
  readonly injected?: { readonly kind: InjectedKind };
}

/** What an action keeps: its call item's index in the step, and its output item whole. */
export interface ActionExtension {
  readonly item: number;
  readonly output?: KeptItem;
}

/** What a compaction step keeps: its line's place and the payload whole, as read. */
export interface CompactionExtension {
  readonly compacted: {
    readonly line: { readonly timestamp: string; readonly ordinal: number };
    readonly payload: Compacted;
  };
}

/** A rollout line that is neither an item nor a compaction; these ride on the trajectory in file order. */
export type ContextLine = TurnContextLine | WorldStateLine | EventMsgLine | TokenUsageLine;

/** A rollout the thread's history continues from: its file name, which its successor's `history_base` names by the rollout id, and its first line. */
export interface AncestorRollout {
  readonly file: string;
  readonly meta: SessionMetaLine;
}

/**
 * What the trajectory keeps: which harness wrote the file, its name, its first line, every context line of the
 * lineage in file order, and the rollouts the history continues from. The ordinals of the kept lines run on
 * across the lineage (a successor's header takes the first ordinal not retained), which is how the writer tells
 * each file's lines apart.
 */
export interface TrajectoryExtension {
  readonly harness: { readonly name: string; readonly version: string };
  readonly rollout: {
    /** The file's name as read; absent once the walk dropped one the writer does not keep (GAPS `rollout-file`). */
    readonly file?: string;
    readonly meta: SessionMetaLine;
    readonly lines: readonly ContextLine[];
    /** The rollouts the history continues from, oldest first; absent for a rollout with no `history_base`. */
    readonly ancestors?: readonly AncestorRollout[];
  };
}

/** A line after the first: an item, a compaction, or a context line. */
export type BodyLine = ContextLine | ResponseItemLine | CompactedLine;

/** A rollout as read: its session_meta line, then every other line in file order. */
export interface Rollout {
  readonly path: string;
  readonly meta: SessionMetaLine;
  readonly lines: readonly BodyLine[];
}
