// The conversation store's record shapes as the agy version this plug-in is verified at writes them: a step as the
// SQLite `steps` table holds it and its payload as the recovered `.proto` decodes it, with the names the reader,
// the writer, and the exemplars share.

import { resolve } from "node:path";
import type { JsonObject } from "../../../shared/json.ts";
import type { Roots } from "../../contract/records/records.ts";
import verified from "./verified-version.json" with { type: "json" };

/** The input tokens the probe's reply reports before a compaction: the count agy's context bound is measured to. */
export const PROBE_INPUT_TOKENS = 95_000;

/** The CLI's name for this plug-in and its folder name. */
export const HARNESS_NAME = "antigravity";

/** The agy version these shapes were measured at, from verified-version.json, which the nightly's bump moves with the pin; the store carries no version stamp, so a database with these tables reads whichever agy wrote it. */
export const STORE_VERSION = verified.version;

/** The conversation directory under a home, as agy lays it out; `HOME` is the only knob that moves it. */
export const STORE_DIR = ".gemini/antigravity-cli";

/** The step types the probe produced, by the enum names the `.proto` gives them. */
export const STEP_TYPE = {
  userInput: "CORTEX_STEP_TYPE_USER_INPUT",
  plannerResponse: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
  generic: "CORTEX_STEP_TYPE_GENERIC",
  systemMessage: "CORTEX_STEP_TYPE_SYSTEM_MESSAGE",
  errorMessage: "CORTEX_STEP_TYPE_ERROR_MESSAGE",
  checkpoint: "CORTEX_STEP_TYPE_CHECKPOINT",
} as const;

/** A step type this plug-in renders from ATIF; every other type is kept only as the record it was read from. */
export type StepKind = (typeof STEP_TYPE)[keyof typeof STEP_TYPE];

/** The exemplar kind of each rendered step type, which is also the payload field its body sits under. */
export const KIND_OF_TYPE: Readonly<Record<StepKind, string>> = {
  [STEP_TYPE.userInput]: "user_input",
  [STEP_TYPE.plannerResponse]: "planner_response",
  [STEP_TYPE.generic]: "generic",
  [STEP_TYPE.systemMessage]: "system_message",
  [STEP_TYPE.errorMessage]: "error_message",
  [STEP_TYPE.checkpoint]: "checkpoint",
};

/** The exemplar keys the writer clones from a profile: one per rendered step kind, and the trajectory metadata. */
export const EXEMPLAR = {
  trajectoryMetadata: "trajectory_metadata",
  userInput: KIND_OF_TYPE[STEP_TYPE.userInput],
  plannerResponse: KIND_OF_TYPE[STEP_TYPE.plannerResponse],
  generic: KIND_OF_TYPE[STEP_TYPE.generic],
  systemMessage: KIND_OF_TYPE[STEP_TYPE.systemMessage],
  errorMessage: KIND_OF_TYPE[STEP_TYPE.errorMessage],
  checkpoint: KIND_OF_TYPE[STEP_TYPE.checkpoint],
} as const;

/** The text agy injected as a system message, not typed by the user. */
export const INJECTED_SYSTEM_MESSAGE = "system_message";

/** The turn that compacts a conversation, as the user types it and the launcher sends it. */
export const COMPACT_TURN = "/compact";

/** How many user requests agy's checkpoint captures, measured on 1.6.5 and 1.6.6 with thirteen before a compaction. */
const CAPTURED_REQUESTS = 10;

/** The id grammar a conversation database is named by: one path segment of plain characters. */
export const CONVERSATION_ID_GRAMMAR = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A UUID as agy spells its ids, as a pattern source for the writer's whole-string test and the derive's text search. */
export const UUID_SOURCE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** The step statuses the probes produced; `canceled` is a call agy was stopped in, a background task's among them, and `running` one still running when it stopped, which its resume rewrites to canceled (`unanswered-call`). */
export const STEP_STATUS = {
  done: "CORTEX_STEP_STATUS_DONE",
  error: "CORTEX_STEP_STATUS_ERROR",
  canceled: "CORTEX_STEP_STATUS_CANCELED",
  running: "CORTEX_STEP_STATUS_RUNNING",
} as const;

/** Who produced a step, by the enum names the `.proto` gives them. */
export const STEP_SOURCE = {
  user: "CORTEX_STEP_SOURCE_USER_EXPLICIT",
  model: "CORTEX_STEP_SOURCE_MODEL",
  system: "CORTEX_STEP_SOURCE_SYSTEM",
} as const;

/** The trajectory type and source agy writes for a CLI conversation. */
export const TRAJECTORY_META = { trajectory_type: 4, source: 17 } as const;

/** The protobuf enum the wire spells a model by; its zero name is dropped on the wire. */
export const MODEL_ENUM = "exa.codeium_common_pb.Model";

/** An id agy shows under a catalog label, the configured name its store carries and its settings blocks print. */
export interface LabeledModel {
  readonly id: string;
  readonly label: string;
}

/** The ids agy labels, with the label its settings blocks print, measured in the fence (GAPS `model-labels`); the first id under a label is the one a run asks for under the label alone. */
export const LABELED_MODELS: readonly LabeledModel[] = [
  { id: "gemini-4-neon", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon (Medium)" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro" },
  { id: "gemini-3.1-pro-low", label: "Gemini 3.1 Pro" },
  { id: "gemini-3.1-pro", label: "Gemini 3.1 Pro" },
  { id: "gemini-4-argon", label: "Gemini 4 Argon (Medium)" },
  { id: "gemini-helium", label: "Gemini Helium (High)" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Medium)" },
  { id: "gemini-3.7-flash", label: "Gemini 3.7 Flash (Medium)" },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
  { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash" },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
];

/** The enums a stored step's type and status name, the two the store writes into its row's columns as well. */
export const STEP_TYPE_ENUM = "exa.cortex_pb.CortexStepType";
export const STEP_STATUS_ENUM = "exa.cortex_pb.CortexStepStatus";

/** The blob columns of a `steps` row beside its payload and metadata, spelled as base64 in a record. */
export const BLOB_COLUMNS = [
  "error_details",
  "permissions",
  "task_details",
  "render_info",
] as const;

/** The four tables beside the steps, in the store's order; `gen_metadata` alone has a size column. */
export const SIDE_TABLES = [
  "gen_metadata",
  "executor_metadata",
  "parent_references",
  "battle_mode_infos",
] as const;
export const SIZED_TABLE = "gen_metadata";

/** The side tables of a conversation written from nowhere: a trajectory from elsewhere, or one started empty. */
export const NO_TABLES: SideTables = {
  gen_metadata: [],
  executor_metadata: [],
  parent_references: [],
  battle_mode_infos: [],
};

/** A `google.protobuf.Timestamp` as the decoder renders it: seconds as a decimal string, nanos as a number. */
export interface ProtoTimestamp {
  readonly seconds?: string;
  readonly nanos?: number;
}

/** A tool call as agy stores it, with the arguments still JSON text; each field absent where the call carried none, the id and the name too, since the wire drops an empty string. */
export interface StoredToolCall {
  readonly id?: string;
  readonly name?: string;
  readonly arguments_json?: string;
}

/** A stored tool call the reader turns into an action: one holding the id and the name an action needs. */
export type ActionCall = StoredToolCall & { readonly id: string; readonly name: string };

/** The five counts of agy's usage this plug-in maps, under agy's field names: decimal strings as the codec decodes a uint64, numbers in hand; the input is what remains after the cache (GAPS `token-counts`). */
export interface UsageCounts<Value> {
  readonly input_tokens?: Value;
  readonly output_tokens?: Value;
  readonly cache_read_tokens?: Value;
  readonly cache_write_tokens?: Value;
  readonly thinking_output_tokens?: Value;
}

/** What the model call behind a step cost; the counts are uint64 and so arrive as decimal strings. */
export interface ModelUsage extends UsageCounts<string> {
  readonly model?: string;
  readonly response_id?: string;
}

/** Which trajectory and conversation a step belongs to, as agy stamps every step. */
export interface SourceStepInfo {
  readonly trajectory_id?: string;
  readonly step_index?: number;
  readonly cascade_id?: string;
  readonly metadata_index?: number;
}

/** The step's envelope: when, by whom, which tool call it answers, and what the model call cost. */
export interface StepMetadata {
  readonly created_at?: ProtoTimestamp;
  readonly completed_at?: ProtoTimestamp;
  readonly source?: string;
  readonly tool_call?: StoredToolCall;
  readonly model_usage?: ModelUsage;
  readonly model_info?: JsonObject;
  readonly source_trajectory_step_info?: SourceStepInfo;
}

/** The user's text, the media and review comments attached to it, and the configuration snapshot agy takes with it. */
export interface UserInput {
  readonly user_response?: string;
  readonly items?: readonly JsonObject[];
  readonly media?: readonly JsonObject[];
  readonly artifact_comments?: readonly JsonObject[];
  readonly file_diff_comments?: readonly JsonObject[];
  readonly file_comments?: readonly JsonObject[];
  readonly user_config?: JsonObject;
  readonly last_user_config?: JsonObject;
}

/** The model's reply: its text, its thinking with the provider's signature over it, and the tool calls it made. */
export interface PlannerResponse {
  readonly response?: string;
  readonly thinking?: string;
  readonly thinking_signature?: string;
  readonly message_id?: string;
  readonly tool_calls?: readonly StoredToolCall[];
  readonly stop_reason?: string;
}

/** The background task a command still running became: its id, `<conversation>/task-<row>`, and the log it writes. */
export interface TaskDetails {
  readonly id?: string;
  readonly log_uri?: string;
}

/** A tool's run: its arguments as agy stringified them, and its result text. */
export interface GenericStep {
  readonly args?: Readonly<Record<string, string>>;
  readonly result?: { readonly result?: string };
}

/** A message agy injects on its own behalf; `message` is the text the model sees. */
export interface SystemMessage {
  readonly message?: string;
}

/** Why a step failed. */
export interface ErrorDetails {
  readonly short_error?: string;
  readonly full_error?: string;
  readonly user_error_message?: string;
  readonly model_error_message?: string;
  readonly error_code?: number;
}

/** An error agy reports as a step of its own. */
export interface ErrorMessage {
  readonly error?: ErrorDetails;
}

/** One request a checkpoint captured: its text and the media attached to it, as the store's CapturedUserRequest. */
export interface CapturedRequest {
  readonly text?: string;
  readonly media?: readonly JsonObject[];
}

/** A compaction: the summary the model wrote and the user requests it stood for. */
export interface Checkpoint {
  readonly session_summary?: string;
  readonly included_step_index_end?: number;
  readonly captured_user_requests?: readonly CapturedRequest[];
}

/**
 * A `gemini_coder.Step` as the decoder renders it: `step` names the one body field set, and `type` and `status`
 * are absent where the stored value is the enum's zero, which no step this plug-in reads has.
 */
export interface DecodedStep {
  readonly type?: string;
  readonly status?: string;
  readonly metadata?: StepMetadata;
  readonly error?: ErrorDetails;
  readonly step?: string;
  readonly user_input?: UserInput;
  readonly planner_response?: PlannerResponse;
  readonly generic?: GenericStep;
  readonly system_message?: SystemMessage;
  readonly error_message?: ErrorMessage;
  readonly checkpoint?: Checkpoint;
  readonly task_details?: TaskDetails;
}

/** A stored step's payload once the store has seen its type and status. */
export interface StepPayload extends DecodedStep {
  readonly type: string;
  readonly status: string;
}

/**
 * One `exa.cortex_pb.CortexWorkspaceMetadata` entry, the proto's deprecated spelling of a workspace beside
 * `workspace_uris`: the first entry's folder URI is the first URI's twin, the conversation's workspace, which the
 * writer sets from the placement; the rest of the entry, and every later entry, rides as read.
 */
export interface WorkspaceEntry {
  readonly workspace_folder_absolute_uri?: string;
  readonly git_root_absolute_uri?: string;
  readonly repository?: JsonObject;
  readonly branch_name?: string;
}

/** The decoded `exa.cortex_pb.CortexTrajectoryMetadata`: where the conversation ran and when it began. */
export interface TrajectoryMetadata {
  readonly workspaces?: readonly WorkspaceEntry[];
  readonly created_at?: ProtoTimestamp;
  readonly root_conversation_id?: string;
  readonly workspace_uris?: readonly string[];
  readonly project_id?: string;
}

/** The `trajectory_meta` row. */
export interface TrajectoryRow {
  readonly trajectory_id: string;
  readonly cascade_id: string;
  readonly trajectory_type: number;
  readonly source: number;
}

/** The columns of a `steps` row besides its payload, the blobs as base64 so the record is JSON. */
export interface StepColumns {
  readonly idx: number;
  readonly step_format: number;
  readonly has_subtrajectory: number;
  readonly error_details?: string;
  readonly permissions?: string;
  readonly task_details?: string;
  readonly render_info?: string;
}

/** One stored step: its row's columns and its decoded payload. */
export interface StoredStep {
  readonly columns: StepColumns;
  readonly payload: StepPayload;
}

/** A row of one of the tables beside the steps, its blob as base64; what the sized and the unsized tables' rows share. */
export interface SideRow {
  readonly idx: number;
  readonly data?: string;
}

/** A row of one of the three unsized tables, which have no size column. */
export interface UnsizedRow extends SideRow {
  readonly size?: never;
}

/** A `gen_metadata` row: its `size` column, the blob's byte count, is never null. */
export interface SizedRow extends SideRow {
  readonly size: number;
}

/** A `gen_metadata` row decoded: the rows of the steps one model call produced, the model it ran on, its usage. */
export interface GeneratorMetadata {
  readonly step_indices?: readonly number[];
  readonly chat_model?: {
    readonly model?: string;
    readonly response_model?: string;
    readonly model_display_name?: string;
    readonly usage?: ModelUsage;
  };
}

/**
 * The configured model names (`model_display_name`) the generator rows give: one per stored step's row they name,
 * and every one they give a placeholder enum, in row order (GAPS `model-name`).
 */
export interface StepNames {
  readonly byRow: ReadonlyMap<number, string>;
  readonly byPlaceholder: ReadonlyMap<string, readonly string[]>;
}

/** The four tables beside the steps, kept as read but for `gen_metadata`'s step indices, which follow the written rows; the reader and the derive decode `gen_metadata` for the model names. */
export interface SideTables {
  readonly gen_metadata: readonly SizedRow[];
  readonly executor_metadata: readonly UnsizedRow[];
  readonly parent_references: readonly UnsizedRow[];
  readonly battle_mode_infos: readonly UnsizedRow[];
}

/**
 * What the writer keeps of the header's record, decoded once: the record itself while the header is unchanged
 * since read, else none (GAPS `header-fields`), with the side tables the written conversation starts from and their
 * generator rows decoded; and the names those rows gave the steps at read, which decide whether a step is kept as
 * read whether or not the header changed.
 */
export interface KeptHeader {
  readonly retained: ConversationHeader | undefined;
  readonly names: StepNames;
  readonly tables: SideTables;
  readonly generations: readonly (GeneratorMetadata | undefined)[];
}

/** One conversation as the store holds it. */
export interface Conversation {
  readonly trajectory: TrajectoryRow;
  readonly metadata: TrajectoryMetadata;
  readonly tables: SideTables;
  readonly steps: readonly StoredStep[];
}

/** A conversation's header, what the reader retains of it on the trajectory record: everything but the steps. */
export type ConversationHeader = Omit<Conversation, "steps">;

/** The ATIF action id of the `ordinal`-th call stored under one id, the first keeping the id itself. */
export function repeatedCallId(id: string, ordinal: number): string {
  return `${id}#${ordinal}`;
}

/**
 * The entry a checkpoint captures of a user request: its text and, from a kept record, the media attached to it;
 * none for a bare `/compact` with nothing attached (measured on 1.6.6; 1.6.5 captured it). The 1.6.6 release note
 * keeps a bare turn with media or review comments attached; the comments have no field on the entry. Unmeasured in
 * the fence, where headless `-p` attaches nothing.
 */
export function capturedEntryOf(
  text: string,
  record: StoredStep | undefined,
): CapturedRequest | undefined {
  const input = record?.payload.user_input;
  const attached =
    input?.media !== undefined ||
    input?.artifact_comments !== undefined ||
    input?.file_diff_comments !== undefined ||
    input?.file_comments !== undefined;
  if (text === COMPACT_TURN && !attached) return undefined;

  return input?.media === undefined ? { text } : { text, media: input.media };
}

/** The requests a checkpoint captures and its context summary lists: the previous checkpoint's entries as stored, then the entries since it, the last ten (measured on 1.6.5 and 1.6.6 with thirteen requests). */
export function capturedRequests(
  previous: readonly CapturedRequest[],
  since: readonly CapturedRequest[],
): CapturedRequest[] {
  return [...previous, ...since].slice(-CAPTURED_REQUESTS);
}

/**
 * The text agy runs a user turn as its compact command by: the turn trimmed where that is `/compact` alone or with
 * trailing text, nothing for any other turn (measured on 1.6.5 and 1.6.6: ` /compact ` compacts as the bare turn,
 * stored trimmed; `/compact keep it short` compacts with the text in the turn's place).
 */
export function compactCommandOf(text: string): string | undefined {
  const trimmed = text.trim();

  return trimmed === COMPACT_TURN || trimmed.startsWith(`${COMPACT_TURN} `) ? trimmed : undefined;
}

/**
 * The one home agy has: it keeps its store and its app data under HOME alone, so a placement names one directory as
 * the harness home and the user home, in any spelling, and one that names two is for a run agy cannot make. The
 * directory comes back resolved, as agy prints it and as the slots render it.
 *
 * @throws {Error} the harness home is not the user home
 */
export function homeOf(placement: Roots): string {
  const home = resolve(placement.home);
  if (home !== resolve(placement.userHome)) {
    throw new Error(
      `${HARNESS_NAME} keeps its store and app data under HOME alone, so the harness home must be the user home; got ${placement.home} and ${placement.userHome}`,
    );
  }

  return home;
}

/** The model string a run asks agy for: the first id under a measured label, else the string as given. */
export function modelIdOf(model: string): string {
  return LABELED_MODELS.find((entry) => entry.label === model)?.id ?? model;
}

/** The name agy prints for a model string: its label where agy gives one, else the string. */
export function modelDisplayOf(model: string): string {
  return LABELED_MODELS.find((entry) => entry.id === model)?.label ?? model;
}
