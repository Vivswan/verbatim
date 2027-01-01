// Codex's rollout store as the verified codex-cli writes it, a rollout of another version read through the same
// shapes: one JSONL file per thread under `sessions/YYYY/MM/DD/`, one more per revert, each later one naming the
// retained prefix of the one before it; every line `{timestamp, ordinal, type, payload}` (the ordinal under a
// paginated history_mode alone), and a response_item
// line carrying a Responses API item verbatim plus the thread's own `metadata`. The named keys are the ones a
// conversion reads; the harness adds more by configuration (git state, reasoning effort, collaboration mode), and
// the reader carries a line whole.

import type { Trajectory } from "../../../atif/document/records.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import type { EncodingLimits } from "../../contract/walk/walk.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The CLI's name for this plug-in and its folder name. */
export const HARNESS_NAME = "codex";

/** The codex-cli version these shapes were measured at, from verified-version.json, which the nightly's bump moves with the pin; a rollout of another version is held to them, and a refusal names both. */
export const CODEX_VERSION = verified.version;

/** The provider name the launcher writes into config.toml and the writer into a fresh session_meta. */
export const MODEL_PROVIDER = "verbatim";

/** The multi-agent runtimes Codex reads (`MultiAgentVersion`, protocol.rs), a closed set on the header, a turn context and a compaction checkpoint alike. */
export const MULTI_AGENT_RUNTIMES = ["disabled", "v1", "v2", "v3"] as const;

/** One of the multi-agent runtimes, as a header, a turn context or a compaction checkpoint names it. */
export type MultiAgentRuntime = (typeof MULTI_AGENT_RUNTIMES)[number];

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
type HistoryMode = "legacy" | typeof PAGINATED;

/** Where a thread's base instructions came from, as Codex's `BaseInstructionsProvenance` serializes it. */
export type BaseInstructionsProvenance =
  { readonly type: "custom" } | { readonly type: "model"; readonly model: string };

/** The base instructions the thread started with: the text, and where it came from when the writer said. */
export interface BaseInstructions {
  readonly text: string;
  readonly provenance?: BaseInstructionsProvenance;
}

/** A sub-agent's source as the pinned `SubAgentSource` serializes it: a plain variant, a spawn with its parent thread and depth, or another named source. */
type SubAgentSource =
  | string
  | {
      readonly thread_spawn: {
        readonly parent_thread_id: string;
        readonly depth: number;
      } & JsonObject;
    }
  | { readonly other: string };

/** The thread's source as the pinned `SessionSource` serializes it: a plain string, or the tagged object of a custom, internal, or sub-agent source. */
type SessionSource =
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
 * Codex's own recorder always writes `model_provider`; the writer leaves it out for a trajectory naming no provider.
 */
interface SessionMeta {
  readonly id: string;
  readonly session_id: string;
  readonly forked_from_id?: string;
  readonly forked_from_ordinal_exclusive?: number;
  readonly multi_agent_version?: MultiAgentRuntime | null;
  readonly parent_thread_id?: string;
  readonly timestamp: string;
  readonly cwd: string;
  readonly runtime_workspace_roots: readonly string[];
  readonly originator: string;
  readonly cli_version: string;
  readonly source: SessionSource;
  readonly thread_source?: string;
  readonly model_provider?: string;
  readonly history_mode?: HistoryMode;
  readonly history_base?: HistoryPosition;
  readonly account_scoped: boolean;
  readonly context_window?: JsonObject;
  readonly base_instructions?: BaseInstructions;
}

/** The approval flows a turn allows one by one, as the pinned `GranularApprovalConfig` serializes them; the two the struct defaults on read are written all the same. */
interface GranularApprovalConfig {
  readonly sandbox_approval: boolean;
  readonly rules: boolean;
  readonly skill_approval?: boolean;
  readonly request_permissions?: boolean;
  readonly mcp_elicitations: boolean;
}

/** The turn's policy for requesting approvals (a sandbox escalation, a rule, a skill, the permissions tool, an MCP elicitation), as the pinned `AskForApproval` serializes it: a plain variant, or the granular flows under their tag. */
type ApprovalPolicy =
  "untrusted" | "on-request" | "never" | { readonly granular: GranularApprovalConfig };

/** The settings one turn ran under, written before the turn's first item. */
interface TurnContext {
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

  /** The collaboration mode the turn ran in, absent on the local CLI's own turns; a resume reads one as an active mode (`active_collaboration_mode`, step_settings.rs). */
  readonly collaboration_mode?: JsonValue;

  /** The multi-agent runtime the turn ran under, which a resume restores (`resume_multi_agent_version`); absent or null where the writer recorded none. */
  readonly multi_agent_version?: MultiAgentRuntime | null;
}

/** The key of the metadata Codex attaches to a message item it stored, describing the content as it was. */
export const PASSTHROUGH_KEY = "internal_chat_message_metadata_passthrough";

/**
 * The harness's view of the injected context, full or as a delta; kept whole, and folded by the derivation, a full
 * snapshot replacing and a partial one overlaying, into the world the next turn's blocks are compared against.
 */
interface WorldState {
  readonly full: boolean;
  readonly state: JsonObject;
}

/** A text the user side sent, inside a `message` item. */
interface InputTextPart {
  readonly type: "input_text";
  readonly text: string;
}

/** A text the model sent, inside a `message` item. */
interface OutputTextPart {
  readonly type: "output_text";
  readonly text: string;
}

/** An image by data URL or URL, inside a `message` item or a tool's output list. */
interface InputImagePart {
  readonly type: "input_image";
  readonly image_url: string;
  readonly detail?: string;
}

/** One part of a `message` item's content. */
export type MessageContentPart = InputTextPart | OutputTextPart | InputImagePart;

/** The roles a `message` item carries; `developer` is the harness, `user` the person, `assistant` the model. */
export type MessageRole = "developer" | "user" | "assistant";

/** What the harness attaches to an item it authored; opaque to the model and carried whole. */
type Passthrough = JsonObject;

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
interface FunctionCallItem extends ItemBase {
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
interface CustomToolCallItem extends ItemBase {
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
interface ReasoningSummaryPart {
  readonly type: "summary_text";
  readonly text: string;
}

/** One raw reasoning text of a reasoning item, present only when the provider returns it; the serializer writes a plain `text` element beside the `reasoning_text` kind. */
interface ReasoningTextPart {
  readonly type: "reasoning_text" | "text";
  readonly text: string;
}

/**
 * The model's reasoning: its summary, its text when given, and the provider's encrypted form. The serializer
 * writes `content` three ways (`should_serialize_reasoning_content` in `protocol/src/models.rs`): `null` for
 * none, nothing for a list without a `reasoning_text` element, the list otherwise; the reader takes all three.
 */
export interface ReasoningItem extends ItemBase {
  readonly type: "reasoning";
  readonly summary: readonly ReasoningSummaryPart[];
  readonly content?: readonly ReasoningTextPart[] | null;
  /** Written `null` when the provider gave none (`Option<String>` with no skip on the reasoning variant). */
  readonly encrypted_content?: string | null;
}

/** The exec action of a local shell call, as `LocalShellExecAction` serializes it: every option written, `null` when unset. */
interface LocalShellAction {
  readonly type: "exec";
  readonly command: readonly string[];
  readonly timeout_ms?: number | null;
  readonly working_directory?: string | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly user?: string | null;
}

/**
 * The model's call of the local shell tool. Its `call_id` is written `null` when the provider gave none, and
 * its output, when one exists, is a `function_call_output` under that id (`normalize.rs`: a local shell call
 * uses a function output); the 0.180.0 tool router makes no tool call of it, so the item stands as recorded.
 */
interface LocalShellCallItem extends ItemBase {
  readonly type: "local_shell_call";
  readonly call_id: string | null;
  readonly status: LocalShellStatus;
  readonly action: LocalShellAction;
  readonly encrypted_content?: string;
}

/** The status of a local shell call, the one field of the item Codex requires an enum for (`LocalShellStatus`). */
type LocalShellStatus = "completed" | "in_progress" | "incomplete";

/** The three web search actions `WebSearchAction` names at the tag, each option written only when set; the reader reads an action into the arguments on these keys (WEB_SEARCH_KEYS_BY_TYPE), a type past the three on its `type` alone. */
export type KnownWebSearchAction =
  | { readonly type: "search"; readonly query?: string; readonly queries?: readonly string[] }
  | { readonly type: "open_page"; readonly url?: string }
  | { readonly type: "find_in_page"; readonly url?: string; readonly pattern?: string };

/** The model's web search, a Responses item with no output item of its own: the result reaches the model inside the response. Its `action` is the wire object as written, a `KnownWebSearchAction` where the type is one the tag names. */
interface WebSearchCallItem extends ItemBase {
  readonly type: "web_search_call";
  readonly status?: string;
  readonly action?: JsonObject;
  readonly encrypted_content?: string;
}

/** The model's search for a deferred tool, which Codex answers with a `tool_search_output` under the call id. */
interface ToolSearchCallItem extends ItemBase {
  readonly type: "tool_search_call";
  readonly call_id: string | null;
  readonly status?: string;
  readonly execution: string;
  readonly arguments: JsonValue;
  readonly encrypted_content?: string;
}

/** The tools a tool search found, as Codex declares them to the model (`Vec<serde_json::Value>`: any JSON value each). */
export interface ToolSearchOutputItem extends ItemBase {
  readonly type: "tool_search_output";
  readonly call_id: string | null;
  readonly status: string;
  readonly execution: string;
  readonly tools: readonly JsonValue[];
}

/** The model's image generation: the image as base64 in `result`, its format not in the item. */
interface ImageGenerationCallItem extends ItemBase {
  readonly type: "image_generation_call";
  readonly status: string;
  readonly revised_prompt?: string;
  readonly result: string;
  readonly encrypted_content?: string;
}

/** The model's encrypted compaction output (the remote compaction route; `compaction_summary` is its serde alias on read). */
interface CompactionItem extends ItemBase {
  readonly type: "compaction";
  readonly encrypted_content: string;
}

/** The model's encrypted context compaction output. */
interface ContextCompactionItem extends ItemBase {
  readonly type: "context_compaction";
  readonly encrypted_content?: string;
}

/** One part of an agent message: a text, or the provider's encrypted form. */
type AgentMessagePart =
  | { readonly type: "input_text"; readonly text: string }
  | { readonly type: "encrypted_content"; readonly encrypted_content: string };

/** A message from one agent to another (the multi-agent route), written into the recipient's history. */
export interface AgentMessageItem extends ItemBase {
  readonly type: "agent_message";
  readonly author: string;
  readonly recipient: string;
  readonly content: readonly AgentMessagePart[];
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

/**
 * A Responses API item as the rollout stores it: the sixteen kinds `rollout/src/policy.rs` persists at the
 * pinned version (`should_persist_response_item`); `compaction_trigger` and the serializer's catch-all are
 * never written, so they have no shape here.
 */
export type ResponseItem =
  | MessageItem
  | FunctionCallItem
  | FunctionCallOutputItem
  | CustomToolCallItem
  | CustomToolCallOutputItem
  | ReasoningItem
  | AdditionalToolsItem
  | LocalShellCallItem
  | WebSearchCallItem
  | ToolSearchCallItem
  | ToolSearchOutputItem
  | ImageGenerationCallItem
  | CompactionItem
  | ContextCompactionItem
  | ConfigurationUpdateItem
  | AgentMessageItem;

/** The model's call kinds the reader makes an action of: the two tool shapes, the local shell, and the web search. */
export type CallItem =
  FunctionCallItem | CustomToolCallItem | LocalShellCallItem | WebSearchCallItem;

/** The pairing of a call with its output, as `PairKey` in `normalize.rs` keys it: a function output answers a function call or a local shell call, a custom output a custom call, a search output a tool search call. */
export type PairKind = "function" | "custom" | "search";

/** The field an action's id is read from. */
export type ActionIdField = "call_id" | "id";

/**
 * How the reader and the writer treat one item kind, the one table they share (ITEM_KINDS): a `message` is a step
 * by its role; a `control` of the harness's is a bare step; a `response` item joins the model's open response (a
 * new one after an output or a usage record) and becomes a reasoning `part`, an `action` (named by the first of
 * its `actionId` fields holding a string, as the tool's name or the `actionName` the kind spells), or an item
 * `carried` with no part; an `output` answers the call of its pairing.
 */
export type ItemKindRule =
  | { readonly side: "message"; readonly form?: undefined; readonly pairs?: undefined }
  | { readonly side: "control"; readonly form?: undefined; readonly pairs?: undefined }
  | { readonly side: "response"; readonly form: "part"; readonly pairs?: undefined }
  | { readonly side: "response"; readonly form: "carried"; readonly pairs?: PairKind }
  | ActionRule
  | { readonly side: "output"; readonly form?: undefined; readonly pairs: PairKind };

/** The rule of a kind the reader makes an action of (ItemKindRule): the fields its action id is read from and, for a kind no field names, the action's name. */
export interface ActionRule {
  readonly side: "response";
  readonly form: "action";
  readonly pairs?: PairKind;
  readonly actionId: readonly ActionIdField[];
  readonly actionName?: string;
}

/** Every item kind the pinned Codex persists, with how it reads and writes; the compiler holds the table to the kinds `ResponseItem` names. */
export const ITEM_KINDS: Readonly<Record<ResponseItem["type"], ItemKindRule>> = {
  message: { side: "message" },
  reasoning: { side: "response", form: "part" },
  function_call: { side: "response", form: "action", pairs: "function", actionId: ["call_id"] },
  custom_tool_call: { side: "response", form: "action", pairs: "custom", actionId: ["call_id"] },
  local_shell_call: {
    side: "response",
    form: "action",
    pairs: "function",
    actionId: ["call_id", "id"],
    actionName: "local_shell",
  },
  web_search_call: { side: "response", form: "action", actionId: ["id"], actionName: "web_search" },
  tool_search_call: { side: "response", form: "carried", pairs: "search" },
  image_generation_call: { side: "response", form: "carried" },
  compaction: { side: "response", form: "carried" },
  context_compaction: { side: "response", form: "carried" },
  function_call_output: { side: "output", pairs: "function" },
  custom_tool_call_output: { side: "output", pairs: "custom" },
  tool_search_output: { side: "output", pairs: "search" },
  additional_tools: { side: "control" },
  configuration_update: { side: "control" },
  agent_message: { side: "control" },
};

/** The output item kind that answers through each pairing, read off the output rules of ITEM_KINDS (each pairing has one). */
export const OUTPUT_KIND_BY_PAIR: Readonly<Record<PairKind, ResponseItem["type"]>> =
  Object.fromEntries(
    Object.entries(ITEM_KINDS).flatMap(([type, rule]) =>
      rule.side === "output" ? [[rule.pairs, type]] : [],
    ),
  ) as Readonly<Record<PairKind, ResponseItem["type"]>>;

/** The keys of a local shell call's action the reader reads into the ATIF arguments, as `LocalShellExecAction` declares them; a key past them stays in the kept item and comes back with it. */
export const LOCAL_SHELL_ACTION_KEYS: readonly string[] = [
  "type",
  "command",
  "timeout_ms",
  "working_directory",
  "env",
  "user",
];

/** The keys of a web search's action the reader reads into the ATIF arguments, by the action's type as `WebSearchAction` declares each variant; a type past the three carries its type alone. */
export const WEB_SEARCH_KEYS_BY_TYPE: Readonly<
  Record<KnownWebSearchAction["type"], readonly string[]>
> = {
  search: ["type", "query", "queries"],
  open_page: ["type", "url"],
  find_in_page: ["type", "url", "pattern"],
};

/**
 * The thread's bookkeeping on a response_item line: its place in the history, who authored it, and for an item
 * a person or the model wrote, the retained record it came from; a block the harness wrote has none.
 * `harness_authored_configuration` is set on an effort update Codex recorded itself
 * (`record_reasoning_effort_override`; `is_api_message` replays one with it alone); `fallback_token_limit_override`
 * is the token budget an output was recorded under, which the replay cuts it to again
 * (`history_truncation_token_limit` in history/src/lib.rs), unless `tool_audio_budget_applied` says the budget was
 * applied with the audio still inline (`record_item_with_metadata` then truncates it no further).
 */
export interface ResponseItemMetadata {
  readonly history_sequence?: number;
  readonly sampled_through_sequence?: number;
  readonly client_authored?: boolean;
  readonly retained_source?: JsonObject;
  readonly user_input_order?: number;
  readonly realtime_session_end_input?: boolean;
  readonly fallback_token_limit_override?: number;
  readonly tool_audio_budget_applied?: boolean;
  readonly delivered_assistant_message?: string;
  readonly harness_authored_configuration?: boolean;
  readonly inherited_user_message?: boolean;
}

/** An event the harness showed its UI, kept in the rollout; `type` names the kind, the rest is the kind's own. */
interface EventMsg {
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
interface TokenUsageRecord {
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
  readonly replacement_history_metadata?: readonly ResponseItemMetadata[];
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
interface EventMsgLine extends LineBase {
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

/** The block an incremental window moves its model or base instructions with (`model.rs`, `ModelInstructions`), outside those kinds the same way. */
export const MODEL_INSTRUCTIONS_KIND = "model_instructions";

/** A block the harness wrote into the conversation, named by the text it opens with; `tools` is the deferred namespaces block of the Responses Lite route. */
export type InjectedKind =
  | "base_instructions"
  | "developer_instructions"
  | "skills_instructions"
  | "selected_skills"
  | "permissions_instructions"
  | "tools"
  | "agents_md"
  | "environment_context"
  | "multi_agent_role"
  | "multi_agent_mode";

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
interface AncestorRollout {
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
