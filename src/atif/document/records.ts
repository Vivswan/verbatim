// The ATIF v2.0 record shapes as the spec's JSON Schema declares them, the in-memory document every other stage
// of verbatim passes around, and the refusal and warning shapes the read boundary reports with.
//
// Two wire fields stay out of the in-memory shapes because the step array is their source of truth: a step's
// step_id is first_step_id plus its index, and a trajectory's step_count is its step array's length.

import type { JsonObject } from "../../shared/json.ts";

/** The reverse-DNS namespace verbatim writes harness extras under; verbatim reserves it, no reader here fills it. */
export const VERBATIM_EXTENSION_NAMESPACE = "com.github.vivswan.verbatim";

/** The namespace the spec's own v1 migration keeps v1.x leftovers under. */
export const V1_EXTENSION_NAMESPACE = "com.harborframework.v1";

/** The one wire version this module reads and writes. */
export const ATIF_SCHEMA_VERSION = "ATIF-v2.0";

/** Reverse-DNS domain or RFC 3986 URI keys, each mapping to one extension payload. */
export type Extensions = Record<string, JsonObject>;

/** An RFC 3339 timestamp with an explicit offset, kept as written: the spec asks writers for UTC `Z` as a SHOULD. */
export type Timestamp = string;

/** `urn:sha256:` followed by 64 lowercase hex digits of the payload bytes. */
export type Sha256Urn = `urn:sha256:${string}`;

/** Who produced a step. */
export type StepSource = "system" | "user" | "agent";

/** Which plane ran an action. */
export type ActionExecutor = "client" | "environment" | "provider" | "external";

/** The media kinds a content part can carry. */
export type MediaPartType = "image" | "audio" | "video" | "document";

/** Which end of a value a truncation kept. */
export type TruncationStrategy = "head" | "tail" | "head_tail";

/**
 * The conformance registry's slugs this module names in a refusal or a warning, plus five of verbatim's own
 * the registry does not cover: `unsafe-archive-entry` and `blob-digest-mismatch` for the archive layer,
 * `migration-unpromoted-non-integer` for a v1 value an integer field cannot take, `invalid-manifest` for a header
 * manifest that is no preview of the body records, and `unresolved-parent-action` for an action nested under none.
 */
export type RuleSlug =
  | "blob-digest-mismatch"
  | "chronology-inversion"
  | "duplicate-action-id"
  | "duplicate-record-id"
  | "integer-out-of-range"
  | "invalid-canonical-action"
  | "invalid-content-part"
  | "invalid-document-framing"
  | "invalid-envelope-id"
  | "invalid-environment-name"
  | "invalid-json"
  | "invalid-meta-header"
  | "invalid-record-type"
  | "invalid-schema-version"
  | "invalid-sha256-urn"
  | "invalid-manifest"
  | "lineage-cycle"
  | "migration-continuation-cycle"
  | "migration-naive-timestamp"
  | "migration-unpromoted-metric-alias"
  | "migration-unpromoted-non-integer"
  | "migration-unresolved-external-ref"
  | "missing-delta-parent"
  | "non-contiguous-step-id"
  | "non-inclusive-tokens"
  | "reader-stripped-bom"
  | "schema-violation"
  | "session-after-trajectory"
  | "step-before-trajectory"
  | "step-count-mismatch"
  | "unknown-enum-value"
  | "unknown-field"
  | "unresolved-action-ref"
  | "unresolved-parent-action"
  | "unsafe-archive-entry"
  | "v1-invalid-content-part"
  | "v1-invalid-llm-call-count"
  | "v1-invalid-schema-version"
  | "v1-invalid-session-id"
  | "v1-invalid-step"
  | "v1-invalid-subagent-ref"
  | "v1-invalid-tool-or-observation"
  | "v1-invalid-trajectory";

/** A warning the reader attaches to a document it still accepts. */
export interface Finding {
  readonly rule: RuleSlug;
  readonly message: string;
  readonly line?: number;
}

/** What every reader returns: the document, and the findings the spec grades WARNING or INFO. */
export interface AtifReadResult {
  readonly document: AtifTrajectory;
  readonly warnings: readonly Finding[];
}

/**
 * A document spelled as ATIF v2.0 NDJSON: its lines, each with its newline, iterable more than once since the writer
 * spells them again on every pass, and their UTF-8 size, which an archive entry is sized by.
 */
export interface AtifText extends Iterable<string> {
  readonly byteLength: number;
}

/** A document's lines as an archive entry takes them: each with its newline, given once or again, and their UTF-8 size. */
export type SizedLines = (Iterable<string> | AsyncIterable<string>) & {
  readonly byteLength: number;
};

/** Anything that carries namespaced extensions. */
export interface Extensible {
  readonly extensions?: Extensions;
}

/** Who a session was run for. */
export interface Principal extends Extensible {
  readonly identifier?: string;
}

/** Why a trajectory ended in an error. */
export interface ErrorInfo extends Extensible {
  readonly code?: string;
  readonly message?: string;
}

/** Bytes stored out of line, by digest or URI. */
export interface BlobReference {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
  readonly media_type: string;
  readonly size_bytes?: number;
  readonly filename?: string;
}

/** A media part's bytes, with a duration for audio and video. */
export interface MediaSource extends BlobReference {
  readonly duration_sec?: number;
}

/** How a value was shortened, and where the whole of it went. */
export interface TruncationInfo extends Extensible {
  readonly original_bytes?: number;
  readonly strategy?: TruncationStrategy;
  readonly blob?: BlobReference;
}

/** What was removed from a value, and why. */
export interface RedactionInfo extends Extensible {
  readonly strategy?: string;
  readonly reason?: string;
  readonly code?: string;
  readonly count?: number;
}

/** The truncation and redactions applied to one field. */
export interface FieldModification extends Extensible {
  readonly truncation?: TruncationInfo;
  readonly redactions?: readonly RedactionInfo[];
}

/** Keyed by the modified field's local path on the owning object, `text` or `arguments.api_key` for instance. */
export type ModifiedFields = Record<string, FieldModification>;

/** Anything whose fields may have been truncated or redacted. */
export interface Modifiable extends Extensible {
  readonly modified_fields?: ModifiedFields;
}

/** A reasoning block: its text, whether it is a summary, and the provider's signature. */
export interface ReasoningContent {
  readonly text?: string;
  readonly summarized?: boolean;
  readonly signature?: string;
}

/** A text block. */
export interface TextPart extends Modifiable {
  readonly type: "text";
  readonly text: string;
}

/** A reasoning block. */
export interface ReasoningPart extends Modifiable {
  readonly type: "reasoning";
  readonly reasoning: ReasoningContent;
}

/** A structured block. */
export interface DataPart extends Modifiable {
  readonly type: "data";
  readonly data: JsonObject;
}

/** An image, audio, video, or document block. */
export interface MediaPart extends Modifiable {
  readonly type: MediaPartType;
  readonly source: MediaSource;
}

/** An invocation marker inside `Step.content`, pointing at an entry of the same step's `actions`. */
export interface ActionPart extends Modifiable {
  readonly type: "action";
  readonly action_id: string;
}

/** The parts an action's output can hold: every kind but an action marker. */
export type OutputContentPart = TextPart | ReasoningPart | DataPart | MediaPart;

/** One part of a step's content. */
export type ContentPart = OutputContentPart | ActionPart;

/** A source a step cites. */
export interface Citation extends Extensible {
  readonly uri?: string;
  readonly title?: string;
  readonly cited_text?: string;
}

/** What a compaction step replaced: the range by event or step id, the summary, and the token counts. */
export interface CompactionInfo extends Extensible {
  readonly trigger?: string;
  readonly boundary?: string;
  readonly event_id_start?: string;
  readonly event_id_end?: string;
  readonly step_id_start?: number;
  readonly step_id_end?: number;
  readonly summary?: string;
  readonly tokens_before?: number;
  readonly tokens_after?: number;
  readonly compaction_trajectory_id?: string;
}

/** Token counts for one model and modality within a step or a rollup. */
export interface GranularTokenUsage {
  readonly model_name?: string;
  readonly modality?: string;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_tokens?: number;
  readonly cache_write_tokens?: number;
  readonly reasoning_tokens?: number;
  readonly cost_usd?: number;
}

/** Token counts are inclusive: input covers the cache counts, output covers reasoning. */
export interface StepMetrics extends Extensible {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_tokens?: number;
  readonly cache_write_tokens?: number;
  readonly reasoning_tokens?: number;
  readonly cost_usd?: number;
  readonly cost_source?: string;
  readonly retry_count?: number;
  readonly time_to_first_token_ms?: number;
  readonly duration_ms?: number;
  readonly response_id?: string;
  readonly prompt_token_ids?: readonly number[];
  readonly completion_token_ids?: readonly number[];
  readonly logprobs?: readonly number[];
  readonly granular?: readonly GranularTokenUsage[];
}

/** The rollup over a trajectory or a session; the token totals are inclusive like StepMetrics. */
export interface FinalMetrics extends Extensible {
  readonly total_input_tokens?: number;
  readonly total_output_tokens?: number;
  readonly total_cache_read_tokens?: number;
  readonly total_cache_write_tokens?: number;
  readonly total_reasoning_tokens?: number;
  readonly total_cost_usd?: number;
  readonly cost_source?: string;
  readonly total_steps?: number;
  readonly total_llm_calls?: number;
  readonly total_duration_ms?: number;
  readonly granular?: readonly GranularTokenUsage[];
}

/** The model an agent or a step ran on. */
export interface ModelMetadata extends Extensible {
  readonly name?: string;
  readonly provider?: string;
  readonly version?: string;
  readonly reasoning_effort?: string;
  readonly reasoning_budget?: number;
  readonly context_window_tokens?: number;
  readonly supported_modalities?: readonly string[];
  readonly parameters?: JsonObject;
  readonly identifier?: string;
}

/** A skill the agent had available. */
export interface SkillDefinition extends Extensible {
  readonly name: string;
  readonly description?: string;
  readonly version?: string;
  readonly uri?: string;
  readonly identifier?: string;
  readonly type?: string;
  readonly source?: BlobReference;
}

/** An MCP server the agent was connected to. */
export interface McpServerDefinition extends Extensible {
  readonly name: string;
  readonly transport?: string;
  readonly uri?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly version?: string;
  readonly identifier?: string;
  readonly tools?: readonly string[];
}

/** A subagent the agent could delegate to. */
export interface SubagentDefinition extends Modifiable {
  readonly name: string;
  readonly description?: string;
  readonly model_name?: string;
  readonly system_instructions?: string;
  readonly allowed_tools?: readonly string[];
  readonly identifier?: string;
}

/** The MCP Tool shape: `input_schema` and `output_schema` are JSON Schemas. */
export interface ToolDefinition extends Extensible {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly input_schema?: JsonObject;
  readonly output_schema?: JsonObject;
  readonly annotations?: JsonObject;
  readonly executor?: ActionExecutor;
  readonly mcp_server?: string;
  readonly identifier?: string;
}

/** The agent that produced a trajectory: its identity, its model, and what it had available. */
export interface AgentMetadata extends Modifiable {
  readonly name: string;
  readonly version?: string;
  readonly role?: string;
  readonly identifier?: string;
  readonly model?: ModelMetadata;
  readonly system_instructions?: string;
  readonly skills?: readonly SkillDefinition[];
  readonly mcp_servers?: readonly McpServerDefinition[];
  readonly subagents?: readonly SubagentDefinition[];
  readonly tools?: readonly ToolDefinition[];
}

/** The sandbox an environment ran in. */
export interface SandboxMetadata extends Extensible {
  readonly type?: string;
  readonly image?: string;
  readonly network_restricted?: boolean;
  readonly filesystem_restricted?: boolean;
  readonly writable_roots?: readonly string[];
  readonly approval_mode?: string;
}

/** The version control state of an environment's working tree. */
export interface VcsMetadata extends Extensible {
  readonly system?: string;
  readonly repo_uri?: string;
  readonly root_dir?: string;
  readonly branch?: string;
  readonly commit?: string;
  readonly dirty?: boolean;
  readonly diff?: BlobReference;
}

/** `name` is required on every entry once a trajectory declares more than one environment. */
export interface EnvironmentDefinition extends Extensible {
  readonly name?: string;
  readonly os?: string;
  readonly os_version?: string;
  readonly arch?: string;
  readonly cwd?: string;
  readonly shell?: string;
  readonly identifier?: string;
  readonly sandbox?: SandboxMetadata;
  readonly vcs?: VcsMetadata;
}

/** The decision on an action that needed approval. */
export interface ApprovalInfo extends Extensible {
  readonly decision: "approved" | "rejected" | "timeout";
  readonly authority: "user" | "agent" | "policy";
  readonly reason?: string;
  readonly reviewer?: string;
  readonly decision_time?: Timestamp;
}

/** The `subagent` variant: the delegated trajectory and what it cost. */
export interface CanonicalSubagent {
  readonly trajectory_id?: string;
  readonly uri?: string;
  readonly agent_name?: string;
  readonly agent_identifier?: string;
  readonly prompt?: string;
  readonly usage?: FinalMetrics;
}

/** The `multi` variant: several canonical actions in one. */
export interface CanonicalMultiAction {
  readonly actions: readonly CanonicalAction[];
}

/** The MCP server and tool behind an action. */
export interface CanonicalMcpProvenance {
  readonly server_name: string;
  readonly tool_name: string;
  readonly server_identifier?: string;
}

/**
 * Every canonical variant with its payload. The two the v1 migration builds are typed; the schema validates the
 * shape of the rest.
 */
export interface CanonicalVariants {
  readonly multi: CanonicalMultiAction;
  readonly subagent: CanonicalSubagent;
  readonly message_send: JsonObject;
  readonly message_read: JsonObject;
  readonly elicitation: JsonObject;
  readonly timer: JsonObject;
  readonly synthetic_context: JsonObject;
  readonly task_status: JsonObject;
  readonly task_list: JsonObject;
  readonly task_stop: JsonObject;
  readonly shell_command: JsonObject;
  readonly shell_send_input: JsonObject;
  readonly script_exec: JsonObject;
  readonly file_read: JsonObject;
  readonly file_write: JsonObject;
  readonly file_search: JsonObject;
  readonly file_list: JsonObject;
  readonly file_move: JsonObject;
  readonly file_delete: JsonObject;
  readonly search: JsonObject;
  readonly web_fetch: JsonObject;
  readonly skill_activate: JsonObject;
  readonly skill_reference: JsonObject;
  readonly skill_script: JsonObject;
  readonly generate_media: JsonObject;
  readonly extension: JsonObject;
  readonly resource_discovery: JsonObject;
}

/** The name of a canonical variant. */
export type CanonicalVariant = keyof CanonicalVariants;

/**
 * What every canonical action carries besides its variant: a reason, and MCP provenance, which is orthogonal
 * to the variant and alone makes an `mcp_tool` action.
 */
export interface CanonicalActionBase extends Extensible {
  readonly reason?: string;
  readonly mcp?: CanonicalMcpProvenance;
}

/** The semantic overlay of an action: `type` names the one populated variant, or `mcp_tool` when only `mcp` is set. */
export type CanonicalAction =
  | {
      [K in CanonicalVariant]: CanonicalActionBase & { readonly type: K } & {
        readonly [P in K]: CanonicalVariants[P];
      };
    }[CanonicalVariant]
  | (CanonicalActionBase & { readonly type: "mcp_tool"; readonly mcp: CanonicalMcpProvenance });

/** `action_id` is unique within its trajectory; `name` is the raw tool name the harness used. */
export interface Action extends Modifiable {
  readonly action_id: string;
  readonly event_ids?: readonly string[];
  readonly type?: string;
  readonly parent_action_id?: string;
  readonly executor?: ActionExecutor;
  readonly environment_name?: string;
  readonly task_id?: string;
  readonly task_detached?: boolean;
  readonly errored?: boolean;
  readonly error?: ErrorInfo;
  readonly name: string;
  readonly uri?: string;
  readonly arguments?: JsonObject;
  readonly approval?: ApprovalInfo;
  readonly output?: readonly OutputContentPart[];
  readonly canonical?: CanonicalAction;
  readonly model?: ModelMetadata;
  readonly metrics?: StepMetrics;
  readonly start_time?: Timestamp;
  readonly end_time?: Timestamp;
}

/** One turn: a user message, a system instruction or compaction, or one agent inference with its actions. */
export interface Step extends Modifiable {
  readonly event_ids?: readonly string[];
  readonly original_trajectory_id?: string;
  readonly original_trajectory_reason?: string;
  readonly source: StepSource;
  readonly agent_name?: string;
  readonly start_time?: Timestamp;
  readonly end_time?: Timestamp;
  readonly model?: ModelMetadata;
  readonly compaction?: CompactionInfo;
  readonly content?: readonly ContentPart[];
  readonly actions?: readonly Action[];
  readonly citations?: readonly Citation[];
  readonly error?: ErrorInfo;
  readonly stop_reason?: string;
  readonly metrics?: StepMetrics;
}

/** One linear execution path; `first_step_id` is 1 unless the trajectory is a Delta Mode child. */
export interface Trajectory extends Modifiable {
  readonly parent_trajectory_id?: string;
  readonly parent_reason?: string;
  readonly parent_event_id?: string;
  readonly parent_action_id?: string;
  readonly parent_step_id?: number;
  readonly parent_steps_excluded?: boolean;
  readonly ancestor_trajectory_ids?: readonly string[];
  readonly child_trajectory_ids?: readonly string[];
  readonly trajectory_depth?: number;
  readonly version?: string;
  readonly title?: string;
  readonly principal?: Principal;
  readonly status?: string;
  readonly error?: ErrorInfo;
  readonly start_time?: Timestamp;
  readonly end_time?: Timestamp;
  readonly agent: AgentMetadata;
  readonly environments?: readonly EnvironmentDefinition[];
  readonly first_step_id?: number;
  readonly final_metrics?: FinalMetrics;
  readonly tags?: readonly string[];
  readonly notes?: string;
}

/** A session: the run one or more trajectories belong to. */
export interface Session extends Extensible {
  readonly title?: string;
  readonly principal?: Principal;
  readonly start_time?: Timestamp;
  readonly end_time?: Timestamp;
  readonly final_metrics?: FinalMetrics;
  readonly tags?: readonly string[];
}

/** An extension record's body: a namespace and its data. */
export interface ExtensionPayload {
  readonly namespace: string;
  readonly data: JsonObject;
}

/** The document header without its manifest. */
export interface DocumentMeta extends Extensible {
  readonly schema_version: typeof ATIF_SCHEMA_VERSION;
  readonly document_type: "trajectories";
  readonly create_time?: Timestamp;
}

/** A session line. */
export interface SessionRecord {
  readonly type: "session";
  readonly session_id: string;
  readonly session: Session;
}

/** An extension line, attached to a session, a trajectory, or the document. */
export interface ExtensionRecord {
  readonly type: "extension";
  readonly session_id?: string;
  readonly trajectory_id?: string;
  readonly extension: ExtensionPayload;
}

/** A trajectory record with its steps in order; the wire step ids follow from `trajectory.first_step_id`. */
export interface TrajectoryWithSteps {
  readonly type: "trajectory";
  readonly session_id?: string;
  readonly trajectory_id: string;
  readonly trajectory: Trajectory;
  readonly steps: readonly Step[];
}

/**
 * One trajectory of a document as a reader streams it: its ids, where its step numbering starts (the header's
 * `first_step_id`, 1 where the header declares none), and its steps as the reader completes them, the header given
 * back when the steps end, since a reader knows a trajectory's end, model, and rollup only then.
 */
export interface StreamedTrajectory {
  readonly session_id?: string;
  readonly trajectory_id: string;
  readonly first_step_id?: number;
  readonly steps: AsyncGenerator<Step, Trajectory>;
}

/** What a reader knows of a document only after its last row: the meta, the extension records, and the bytes its media parts name by digest. */
export interface StreamTail {
  readonly meta: DocumentMeta;
  readonly extensions: readonly ExtensionRecord[];
  readonly blobs: ReadonlyMap<Sha256Urn, Uint8Array>;
}

/**
 * A trajectories document as a reader streams it: the sessions, known up front, then each trajectory with its
 * steps as they complete, and the tail once the last ends. A consumer draws a trajectory's steps whole before it
 * asks for the next: a reader may need them for the trajectories that follow (a sidechain's parent link). The
 * writer spells one to a file holding no step, so a document larger than the heap writes.
 */
export interface AtifStream {
  readonly sessions: readonly SessionRecord[];
  readonly trajectories: AsyncGenerator<StreamedTrajectory, StreamTail>;
}

/** The in-memory trajectories document: what every reader produces and every writer consumes. */
export interface AtifTrajectory {
  readonly meta: DocumentMeta;
  readonly sessions: readonly SessionRecord[];
  readonly trajectories: readonly TrajectoryWithSteps[];
  readonly extensions: readonly ExtensionRecord[];
}

/** A trajectory as the manifest previews it: every field of the record optional, the agent's included. */
export interface ManifestTrajectory extends Partial<Omit<Trajectory, "agent">> {
  readonly step_count?: number;
  readonly agent?: Partial<AgentMetadata>;
}

/**
 * The fields of a trajectory record the writer's manifest previews, beside the agent's name and its model's name:
 * the one list the writer builds a preview from and a check of its document holds a record to.
 */
export const MANIFEST_TRAJECTORY_FIELDS = [
  "parent_trajectory_id",
  "parent_reason",
  "parent_step_id",
  "parent_steps_excluded",
  "status",
  "start_time",
  "end_time",
  "step_count",
  "first_step_id",
] as const satisfies readonly (keyof ManifestTrajectory)[];

/** A trajectory entry of the manifest. */
export interface ManifestTrajectoryRecord {
  readonly type: "trajectory";
  readonly session_id?: string;
  readonly trajectory_id: string;
  readonly trajectory: ManifestTrajectory;
}

/** The manifest on the meta line: previews of the sessions and trajectories that follow. */
export interface DocumentManifest {
  readonly sessions?: readonly SessionRecord[];
  readonly trajectories?: readonly ManifestTrajectoryRecord[];
}

/** The first line: the header and its manifest. */
export interface MetaRecord {
  readonly type: "meta";
  readonly meta: DocumentMeta & { readonly manifest?: DocumentManifest };
}

/** A trajectory line; `step_count` is the number of step lines that follow for it. */
export interface TrajectoryRecord {
  readonly type: "trajectory";
  readonly session_id?: string;
  readonly trajectory_id: string;
  readonly trajectory: Trajectory & { readonly step_count?: number };
}

/** A step line; `step_id` numbers it within its trajectory. */
export interface StepRecord {
  readonly type: "step";
  readonly session_id?: string;
  readonly trajectory_id: string;
  readonly step: Step & { readonly step_id: number };
}

/** One NDJSON line of a trajectories document. */
export type AtifRecord =
  MetaRecord | SessionRecord | TrajectoryRecord | StepRecord | ExtensionRecord;

/** On a trajectory: which harness produced it. */
export interface VerbatimTrajectoryExtension extends JsonObject {
  readonly harness: { readonly name: string; readonly version: string };
}

/** On a step or an action: the identity fields of the harness's own record, so `to` can write them back. */
export interface VerbatimRecordExtension extends JsonObject {
  readonly record: JsonObject;
}

/** On a content part: a block the harness injected rather than the user: a system reminder, a date, an environment. */
export interface VerbatimInjectedExtension extends JsonObject {
  readonly injected: { readonly kind: string };
}

/** Verbatim's extension payload per kind of owner. */
export interface VerbatimExtensions {
  readonly trajectory: VerbatimTrajectoryExtension;
  readonly step: VerbatimRecordExtension;
  readonly action: VerbatimRecordExtension;
  readonly part: VerbatimInjectedExtension;
}

/**
 * The payload under verbatim's namespace on `owner`, typed by the kind of record it sits on. The payload is
 * returned as stored, unvalidated: no reader in this module checks it, and a caller that acts on it validates
 * the fields it needs first.
 *
 * @returns the payload, or undefined when the owner carries none
 */
export function verbatimExtension<K extends keyof VerbatimExtensions>(
  kind: K,
  owner: Extensible,
): VerbatimExtensions[K] | undefined {
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (payload === undefined) return undefined;

  return payload as VerbatimExtensions[typeof kind];
}

/** A refusal at the read or write boundary: the rule broken, the detail, and the NDJSON line when one applies. */
export class AtifError extends Error {
  readonly rule: RuleSlug;
  readonly detail: string;
  readonly line: number | undefined;

  constructor(rule: RuleSlug, detail: string, line?: number) {
    super(line === undefined ? `${detail} [${rule}]` : `line ${line}: ${detail} [${rule}]`);
    this.name = "AtifError";
    this.rule = rule;
    this.detail = detail;
    this.line = line;
  }
}
