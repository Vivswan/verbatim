// The differential's expectation of the codex walk, stated apart from the writer: the paths an edited document is
// refused by, rule by rule, from the ATIF shapes and the store's tables alone (GAPS `atif-fields`). write.test.ts
// edits every fixture every way the schema allows and holds the writer's refusal to this list.
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import type { Blobs } from "../../../../src/atif/blobs.ts";
import { dataUrlOf, isMediaType } from "../../../../src/atif/data-url.ts";
import { rootTrajectory } from "../../../../src/atif/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type MediaPart,
  type MediaSource,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/records.ts";
import { parseTimestamp, utcMs } from "../../../../src/atif/util.ts";
import type {
  ActionExtension,
  CompactionExtension,
  KeptItem,
  LineEnvelope,
  PartExtension,
  StepExtension,
  TrajectoryExtension,
} from "../../../../src/harnesses/codex/records.ts";
import extension from "../../../../src/harnesses/codex/session/extension.schema.json" with {
  type: "json",
};
import {
  attachedUsageLines,
  inputTexts,
  isCallKind,
  messageRole,
  planItems,
  planLines,
  slotTime,
  writesTurnContext,
} from "../../../../src/harnesses/codex/session/plan.ts";
import rollout from "../../../../src/harnesses/codex/session/rollout.schema.json" with {
  type: "json",
};
import { recordWritten } from "../../../../src/harnesses/codex/session/unsupported.ts";
import { blockKind } from "../../../../src/harnesses/codex/session/util.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  foldEmptied,
  refuseUnwrittenNamespace,
  type SessionDocument,
  type UnsupportedField,
  withoutFields,
} from "../../../../src/harnesses/records.ts";
import { isJsonObject } from "../../../../src/json.ts";
import { derivedMismatches, derivedOf } from "../../derived.ts";

export type AtifClass = "carried" | "refused" | "own" | "derived";

/**
 * Every field the census offers, classified: the paths the family edits, the required keys, and every leaf under
 * an edited object or list; the tests hold it to the schema, the projection, and GAPS.
 */
export const ATIF_FIELDS: Readonly<Record<string, AtifClass>> = {
  "step.event_ids": "refused",
  "step.original_trajectory_id": "refused",
  "step.original_trajectory_reason": "refused",
  "step.agent_name": "refused",
  "step.start_time": "carried",
  "step.end_time": "carried",
  "step.content": "carried",
  "step.actions": "carried",
  "step.citations": "refused",
  "step.error": "refused",
  "step.stop_reason": "refused",
  "step.modified_fields": "refused",
  "step.extensions": "refused",
  "step.metrics.input_tokens": "carried",
  "step.metrics.output_tokens": "carried",
  "step.metrics.cache_read_tokens": "carried",
  "step.metrics.cache_write_tokens": "carried",
  "step.metrics.reasoning_tokens": "carried",
  "step.metrics.response_id": "carried",
  "step.metrics.cost_usd": "refused",
  "step.metrics.cost_source": "refused",
  "step.metrics.retry_count": "refused",
  "step.metrics.time_to_first_token_ms": "refused",
  "step.metrics.duration_ms": "refused",
  "step.metrics.prompt_token_ids": "refused",
  "step.metrics.completion_token_ids": "refused",
  "step.metrics.logprobs": "refused",
  "step.metrics.granular": "refused",
  "step.metrics.extensions": "refused",
  "step.model.name": "carried",
  "step.model.provider": "refused",
  "step.model.version": "refused",
  "step.model.reasoning_effort": "refused",
  "step.model.reasoning_budget": "refused",
  "step.model.context_window_tokens": "refused",
  "step.model.supported_modalities": "refused",
  "step.model.parameters": "refused",
  "step.model.identifier": "refused",
  "step.model.extensions": "refused",
  "step.compaction.trigger": "refused",
  "step.compaction.boundary": "refused",
  "step.compaction.event_id_start": "refused",
  "step.compaction.event_id_end": "refused",
  "step.compaction.step_id_start": "refused",
  "step.compaction.step_id_end": "refused",
  "step.compaction.summary": "carried",
  "step.compaction.tokens_before": "refused",
  "step.compaction.tokens_after": "refused",
  "step.compaction.compaction_trajectory_id": "refused",
  "step.compaction.extensions": "refused",
  "action.event_ids": "refused",
  "action.type": "refused",
  "action.parent_action_id": "refused",
  "action.executor": "refused",
  "action.environment_name": "refused",
  "action.task_id": "refused",
  "action.task_detached": "refused",
  "action.errored": "derived",
  "action.error": "refused",
  "action.uri": "refused",
  "action.arguments": "carried",
  "action.approval": "refused",
  "action.output": "carried",
  "action.canonical": "refused",
  "action.model": "refused",
  "action.metrics": "refused",
  "action.start_time": "carried",
  "action.end_time": "carried",
  "action.modified_fields": "refused",
  "action.extensions": "refused",
  "trajectory.parent_trajectory_id": "refused",
  "trajectory.parent_reason": "refused",
  "trajectory.parent_event_id": "refused",
  "trajectory.parent_action_id": "refused",
  "trajectory.parent_step_id": "refused",
  "trajectory.parent_steps_excluded": "refused",
  "trajectory.ancestor_trajectory_ids": "own",
  "trajectory.child_trajectory_ids": "own",
  "trajectory.trajectory_depth": "own",
  "trajectory.version": "refused",
  "trajectory.title": "refused",
  "trajectory.principal": "refused",
  "trajectory.status": "derived",
  "trajectory.error": "refused",
  "trajectory.start_time": "carried",
  "trajectory.end_time": "own",
  "trajectory.environments": "refused",
  "trajectory.first_step_id": "own",
  "trajectory.final_metrics": "derived",
  "trajectory.tags": "refused",
  "trajectory.notes": "refused",
  "trajectory.modified_fields": "refused",
  "trajectory.extensions": "refused",
  "agent.version": "own",
  "agent.role": "refused",
  "agent.identifier": "refused",
  "agent.system_instructions": "carried",
  "agent.skills": "refused",
  "agent.mcp_servers": "refused",
  "agent.subagents": "refused",
  "agent.tools": "refused",
  "agent.modified_fields": "refused",
  "agent.extensions": "refused",
  "agent.model.name": "carried",
  "agent.model.provider": "carried",
  "agent.model.version": "refused",
  "agent.model.reasoning_effort": "refused",
  "agent.model.reasoning_budget": "refused",
  "agent.model.context_window_tokens": "refused",
  "agent.model.supported_modalities": "refused",
  "agent.model.parameters": "refused",
  "agent.model.identifier": "refused",
  "agent.model.extensions": "refused",
  // The required keys, carried or the store's own.
  "step.source": "carried",
  "action.action_id": "carried",
  "action.name": "carried",
  "agent.name": "own",
  // A part's leaves: under the content, the codex item's own; under an output, text and images alone.
  "step.content.type": "carried",
  "step.content.text": "carried",
  "step.content.reasoning.text": "carried",
  "step.content.reasoning.summarized": "carried",
  "step.content.reasoning.signature": "carried",
  "step.content.data": "refused",
  "step.content.source.digest": "carried",
  "step.content.source.uri": "carried",
  "step.content.source.media_type": "carried",
  "step.content.source.size_bytes": "own",
  "step.content.source.filename": "refused",
  "step.content.source.duration_sec": "refused",
  "step.content.action_id": "carried",
  "step.content.modified_fields": "refused",
  "step.content.extensions": "refused",
  "action.output.type": "carried",
  "action.output.text": "carried",
  "action.output.reasoning.text": "refused",
  "action.output.reasoning.summarized": "refused",
  "action.output.reasoning.signature": "refused",
  "action.output.data": "refused",
  "action.output.source.digest": "carried",
  "action.output.source.uri": "carried",
  "action.output.source.media_type": "carried",
  "action.output.source.size_bytes": "own",
  "action.output.source.filename": "refused",
  "action.output.source.duration_sec": "refused",
  "action.output.modified_fields": "refused",
  "action.output.extensions": "refused",
  // The leaves under a holder refused or derived whole take the holder's class.
  "step.citations.uri": "refused",
  "step.citations.title": "refused",
  "step.citations.cited_text": "refused",
  "step.citations.extensions": "refused",
  "step.error.code": "refused",
  "step.error.message": "refused",
  "step.error.extensions": "refused",
  "action.error.code": "refused",
  "action.error.message": "refused",
  "action.error.extensions": "refused",
  "action.approval.decision": "refused",
  "action.approval.authority": "refused",
  "action.approval.reason": "refused",
  "action.approval.reviewer": "refused",
  "action.approval.decision_time": "refused",
  "action.approval.extensions": "refused",
  "action.model.name": "refused",
  "action.model.provider": "refused",
  "action.model.version": "refused",
  "action.model.reasoning_effort": "refused",
  "action.model.reasoning_budget": "refused",
  "action.model.context_window_tokens": "refused",
  "action.model.supported_modalities": "refused",
  "action.model.parameters": "refused",
  "action.model.identifier": "refused",
  "action.model.extensions": "refused",
  "action.metrics.input_tokens": "refused",
  "action.metrics.output_tokens": "refused",
  "action.metrics.cache_read_tokens": "refused",
  "action.metrics.cache_write_tokens": "refused",
  "action.metrics.reasoning_tokens": "refused",
  "action.metrics.cost_usd": "refused",
  "action.metrics.cost_source": "refused",
  "action.metrics.retry_count": "refused",
  "action.metrics.time_to_first_token_ms": "refused",
  "action.metrics.duration_ms": "refused",
  "action.metrics.response_id": "refused",
  "action.metrics.prompt_token_ids": "refused",
  "action.metrics.completion_token_ids": "refused",
  "action.metrics.logprobs": "refused",
  "action.metrics.granular.model_name": "refused",
  "action.metrics.granular.modality": "refused",
  "action.metrics.granular.input_tokens": "refused",
  "action.metrics.granular.output_tokens": "refused",
  "action.metrics.granular.cache_read_tokens": "refused",
  "action.metrics.granular.cache_write_tokens": "refused",
  "action.metrics.granular.reasoning_tokens": "refused",
  "action.metrics.granular.cost_usd": "refused",
  "action.metrics.extensions": "refused",
  "trajectory.principal.identifier": "refused",
  "trajectory.principal.extensions": "refused",
  "trajectory.error.code": "refused",
  "trajectory.error.message": "refused",
  "trajectory.error.extensions": "refused",
  "trajectory.environments.name": "refused",
  "trajectory.environments.os": "refused",
  "trajectory.environments.os_version": "refused",
  "trajectory.environments.arch": "refused",
  "trajectory.environments.cwd": "refused",
  "trajectory.environments.shell": "refused",
  "trajectory.environments.identifier": "refused",
  "trajectory.environments.sandbox.type": "refused",
  "trajectory.environments.sandbox.image": "refused",
  "trajectory.environments.sandbox.network_restricted": "refused",
  "trajectory.environments.sandbox.filesystem_restricted": "refused",
  "trajectory.environments.sandbox.writable_roots": "refused",
  "trajectory.environments.sandbox.approval_mode": "refused",
  "trajectory.environments.sandbox.extensions": "refused",
  "trajectory.environments.vcs.system": "refused",
  "trajectory.environments.vcs.repo_uri": "refused",
  "trajectory.environments.vcs.root_dir": "refused",
  "trajectory.environments.vcs.branch": "refused",
  "trajectory.environments.vcs.commit": "refused",
  "trajectory.environments.vcs.dirty": "refused",
  "trajectory.environments.vcs.diff.digest": "refused",
  "trajectory.environments.vcs.diff.uri": "refused",
  "trajectory.environments.vcs.diff.media_type": "refused",
  "trajectory.environments.vcs.diff.size_bytes": "refused",
  "trajectory.environments.vcs.diff.filename": "refused",
  "trajectory.environments.vcs.extensions": "refused",
  "trajectory.environments.extensions": "refused",
  "trajectory.final_metrics.total_input_tokens": "derived",
  "trajectory.final_metrics.total_output_tokens": "derived",
  "trajectory.final_metrics.total_cache_read_tokens": "derived",
  "trajectory.final_metrics.total_cache_write_tokens": "derived",
  "trajectory.final_metrics.total_reasoning_tokens": "derived",
  "trajectory.final_metrics.total_cost_usd": "derived",
  "trajectory.final_metrics.cost_source": "derived",
  "trajectory.final_metrics.total_steps": "derived",
  "trajectory.final_metrics.total_llm_calls": "derived",
  "trajectory.final_metrics.total_duration_ms": "derived",
  "trajectory.final_metrics.granular.model_name": "derived",
  "trajectory.final_metrics.granular.modality": "derived",
  "trajectory.final_metrics.granular.input_tokens": "derived",
  "trajectory.final_metrics.granular.output_tokens": "derived",
  "trajectory.final_metrics.granular.cache_read_tokens": "derived",
  "trajectory.final_metrics.granular.cache_write_tokens": "derived",
  "trajectory.final_metrics.granular.reasoning_tokens": "derived",
  "trajectory.final_metrics.granular.cost_usd": "derived",
  "trajectory.final_metrics.extensions": "derived",
  "agent.skills.name": "refused",
  "agent.skills.description": "refused",
  "agent.skills.version": "refused",
  "agent.skills.uri": "refused",
  "agent.skills.identifier": "refused",
  "agent.skills.type": "refused",
  "agent.skills.source.digest": "refused",
  "agent.skills.source.uri": "refused",
  "agent.skills.source.media_type": "refused",
  "agent.skills.source.size_bytes": "refused",
  "agent.skills.source.filename": "refused",
  "agent.skills.extensions": "refused",
  "agent.mcp_servers.name": "refused",
  "agent.mcp_servers.transport": "refused",
  "agent.mcp_servers.uri": "refused",
  "agent.mcp_servers.command": "refused",
  "agent.mcp_servers.args": "refused",
  "agent.mcp_servers.version": "refused",
  "agent.mcp_servers.identifier": "refused",
  "agent.mcp_servers.tools": "refused",
  "agent.mcp_servers.extensions": "refused",
  "agent.subagents.name": "refused",
  "agent.subagents.description": "refused",
  "agent.subagents.model_name": "refused",
  "agent.subagents.system_instructions": "refused",
  "agent.subagents.allowed_tools": "refused",
  "agent.subagents.identifier": "refused",
  "agent.subagents.modified_fields": "refused",
  "agent.subagents.extensions": "refused",
  "agent.tools.name": "refused",
  "agent.tools.title": "refused",
  "agent.tools.description": "refused",
  "agent.tools.input_schema": "refused",
  "agent.tools.output_schema": "refused",
  "agent.tools.annotations": "refused",
  "agent.tools.executor": "refused",
  "agent.tools.mcp_server": "refused",
  "agent.tools.identifier": "refused",
  "agent.tools.extensions": "refused",
  "step.metrics.granular.model_name": "refused",
  "step.metrics.granular.modality": "refused",
  "step.metrics.granular.input_tokens": "refused",
  "step.metrics.granular.output_tokens": "refused",
  "step.metrics.granular.cache_read_tokens": "refused",
  "step.metrics.granular.cache_write_tokens": "refused",
  "step.metrics.granular.reasoning_tokens": "refused",
  "step.metrics.granular.cost_usd": "refused",
};

const BASE_INSTRUCTIONS = "base_instructions";
const PART_KEPT: Readonly<Record<string, readonly string[]>> = {
  text: ["type", "text", "extensions"],
  image: ["type", "source", "extensions"],
  reasoning: ["type", "reasoning", "extensions"],
  action: ["type", "action_id", "extensions"],
};
const IMAGE_SOURCE_KEPT = ["digest", "uri", "media_type", "size_bytes"];
const REASONING_KEPT = ["text", "summarized", "signature"];
const MODEL_KEPT = ["name", "extensions"];
const AGENT_MODEL_KEPT = ["name", "provider", "extensions"];
const EXIT_LINE = /^Process exited with code (?<code>-?\d+)$/m;
// Codex lists a rollout by its name's stamp, read as a calendar time: a retained name of that shape whose stamp
// is no calendar time (a 60th second, an impossible day) goes, and the writer names the file afresh.
const ROLLOUT_NAME =
  /^rollout-(?<stamp>\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;
const RESPONSE_ITEM_KINDS: readonly unknown[] = [
  "message",
  "reasoning",
  "function_call",
  "custom_tool_call",
];

type Owner = { readonly extensions?: Record<string, unknown> } | undefined;

// The retained records, held to the schema the reader's records are written to (extension.schema.json, with the
// rollout's own line and item shapes) and to what JSON gives back as given, since a record is read whole:
// another shape, or a leaf spelled otherwise anywhere in it, goes whole, and the holder is read as keeping none.
type RecordKind = "step" | "action" | "part" | "trajectory";
let compiled: Readonly<Record<RecordKind, ValidateFunction>> | undefined;

// The validators compile on the first record checked, as the writer's do.
function validators(): Readonly<Record<RecordKind, ValidateFunction>> {
  if (compiled !== undefined) return compiled;

  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    strictRequired: false,
    discriminator: true,
  });
  ajv.addSchema(rollout, "rollout");
  ajv.addSchema(extension, "extension");
  compiled = {
    step: ajv.compile({ $ref: "extension#/$defs/step" }),
    action: ajv.compile({ $ref: "extension#/$defs/action" }),
    part: ajv.compile({ $ref: "extension#/$defs/part" }),
    trajectory: ajv.compile({ $ref: "extension#/$defs/trajectory" }),
  };

  return compiled;
}

function recordShaped(kind: RecordKind, value: unknown): boolean {
  return validators()[kind](value) === true && spelledDeep(value);
}

// A path under `at` in the writer's grammar: the keys as fieldPath spells them (a key no identifier spells in
// brackets), bare at the root.
function spell(at: string, ...keys: readonly (string | number)[]): string {
  const tail = fieldPath(...keys);
  if (at === "") return tail;

  return tail.startsWith("[") ? `${at}${tail}` : `${at}.${tail}`;
}

// The extensions key is refused by namespace (otherNamespaces), never by its presence.
function refusedKeys(record: object | undefined, shape: string, at: string): string[] {
  return Object.keys(record ?? {})
    .filter((key) => key !== "extensions" && ATIF_FIELDS[`${shape}.${key}`] === "refused")
    .map((key) => spell(at, key));
}

function otherNamespaces(owner: Owner, at: string): string[] {
  return Object.keys(owner?.extensions ?? {})
    .filter((namespace) => namespace !== VERBATIM_EXTENSION_NAMESPACE)
    .map((namespace) => spell(at, "extensions", namespace));
}

function keysOutside(record: object, kept: readonly string[], at: string): string[] {
  return Object.keys(record)
    .filter((key) => !kept.includes(key))
    .map((key) => spell(at, key));
}

// A record goes whole when nothing of it would be carried: no key kept, an extensions map without verbatim's
// namespace, or no key at all.
function wholeWhenAllRefused(record: object, kept: readonly string[]): boolean {
  const own = (record as Owner)?.extensions?.[VERBATIM_EXTENSION_NAMESPACE] !== undefined;

  return Object.keys(record).every((key) => (key === "extensions" ? !own : !kept.includes(key)));
}

// What JSON read by Codex gives back as given: a finite number that is no negative zero and, when an integer,
// within 2^53 - 1; a string with no lone surrogate (the live probe showed Codex drop such a line); anything else.
function spelledLeaf(value: unknown): boolean {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) return false;

    return !Number.isInteger(value) || Number.isSafeInteger(value);
  }

  return typeof value !== "string" || value.isWellFormed();
}

// Every leaf and key of a value spelled as given.
function spelledDeep(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(spelledDeep);
  if (isJsonObject(value)) {
    return Object.entries(value).every(([key, inner]) => key.isWellFormed() && spelledDeep(inner));
  }

  return spelledLeaf(value);
}

// What a usage record carries of the metrics: an input and an output count, present and spelled as given (a
// negative zero JSON spells as 0); a record lacking one goes whole, since the record always writes both.
function metricsSurvive(metrics: NonNullable<Step["metrics"]>): boolean {
  const counted = (value: number | undefined) => value !== undefined && spelledLeaf(value);

  return counted(metrics.input_tokens) && counted(metrics.output_tokens);
}

// The record a holder keeps under verbatim's namespace when it is the shape, else nothing.
function recordOf<T>(owner: Owner, kind: RecordKind): T | undefined {
  const record = owner?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return record !== undefined && recordShaped(kind, record) ? (record as T) : undefined;
}

function recordPaths(owner: Owner, kind: RecordKind, at: string): string[] {
  const record = owner?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return record === undefined || recordShaped(kind, record)
    ? []
    : [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE)];
}

function keptItemsOf(step: Step): readonly KeptItem[] {
  const record = recordOf<StepExtension | CompactionExtension>(step, "step");

  return record === undefined || "compacted" in record ? [] : record.items;
}

// A step's record fits its kind: a compaction keeps its compacted line and nothing else; a usage record rides on
// a response's record alone; a person's or the harness's step keeps one message, or one additional_tools item on
// the harness's step with no content (the reader gives that item a bare step of the harness's); the model's its
// messages, reasoning, and calls.
function stepRecordFits(step: Step, record: StepExtension | CompactionExtension): boolean {
  const compaction = step.compaction !== undefined && step.source === "system";
  if (compaction !== "compacted" in record) return false;
  if ("compacted" in record) return true;
  if (step.source !== "agent" && record.usage !== undefined) return false;

  const kinds = record.items.map((kept) => kept.item.type);
  if (step.source === "agent") return kinds.every((kind) => RESPONSE_ITEM_KINDS.includes(kind));
  if (kinds.length !== 1) return false;
  if (kinds[0] === "message") return true;

  return kinds[0] === "additional_tools" && step.source === "system";
}

// A kept additional_tools item beside content the drops leave would be written beside a developer message and
// read back as a step of its own, so the record goes, judged on the surviving parts.
function toolsBesideContent(step: Step, survivors: readonly ContentPart[]): boolean {
  const items = keptItemsOf(step);

  return items.length === 1 && items[0]?.item.type === "additional_tools" && survivors.length > 0;
}

// A step without its verbatim record, as the rules read it once the record is refused whole.
function withoutRecord(step: Step): Step {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _gone, ...rest } = step.extensions ?? {};

  return { ...step, extensions: Object.keys(rest).length === 0 ? undefined : rest };
}

// A step as the rules read it: with its record when the reader wrote it and it fits the step's kind, else
// without, the record named whole.
function heldStep(step: Step, at: string): { readonly step: Step; readonly paths: string[] } {
  const own = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (own === undefined) return { step, paths: [] };

  const record = recordOf<StepExtension | CompactionExtension>(step, "step");
  if (record !== undefined && stepRecordFits(step, record)) return { step, paths: [] };

  return {
    step: withoutRecord(step),
    paths: [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE)],
  };
}

// How an image is carried, as the writer carries it, and the bytes the reader gives back with it: its blob's by
// digest, a base64 data URL's own, none by another URL; the type the reader gives back is the data URL's own
// (`image/*` when it names none) and `image/*` for any other URL.
function imageCarried(
  source: MediaSource,
  blobs: Blobs,
): { readonly by: "blob" | "data" | "url"; readonly media: string; readonly bytes?: Uint8Array } {
  if (source.digest !== undefined) {
    return { by: "blob", media: source.media_type, bytes: blobs.get(source.digest) };
  }

  const data = source.uri === undefined ? undefined : dataUrlOf(source.uri);
  if (data === undefined) return { by: "url", media: "image/*" };

  return { by: "data", media: data.media ?? "image/*", bytes: data.bytes };
}

// Whether a blob's media type comes back as given from the data URL the writer builds under it: RFC 2045's
// token/token, which the one decoder reads back from `data:<type>;base64,` as the same type and base64;
// parameters, a comma, a second slash, or a fragment mark come back changed, or not as a data URL.
function typeCarried(media_type: string): boolean {
  const back = dataUrlOf(`data:${media_type};base64,`);

  return isMediaType(media_type) && back?.base64 === true && back.media === media_type;
}

// An image by digest carries its blob: none in the document, the part goes; a type the data URL would not give
// back goes; a URL beside the digest goes; a size other than the blob's goes. By a data URL, the URL's own type
// (another, the part goes) and, when base64, its bytes' size (another goes; not base64, any size goes). By
// another URL alone: typed, the part goes; sized, the size goes. A source leaf JSON would spell otherwise takes
// the part, which cannot stand without it.
function expectedImagePaths(part: MediaPart, at: string, blobs: Blobs): string[] {
  const { uri, media_type, size_bytes, digest } = part.source;
  if (![media_type, digest, uri].every(spelledLeaf)) return [at];

  const carried = imageCarried(part.source, blobs);
  if (media_type !== carried.media) return [at];
  if (carried.by === "blob" && (carried.bytes === undefined || !typeCarried(media_type))) {
    return [at];
  }

  const out = [
    ...keysOutside(part, PART_KEPT.image ?? [], at),
    ...otherNamespaces(part, at),
    ...keysOutside(part.source, IMAGE_SOURCE_KEPT, `${at}.source`),
  ];
  if (carried.by === "blob" && uri !== undefined) out.push(`${at}.source.uri`);
  if (size_bytes !== undefined && size_bytes !== carried.bytes?.byteLength) {
    out.push(`${at}.source.size_bytes`);
  }

  return out;
}

// A reasoning part names its text (an item spells it by its lists; none would read back as an empty one) spelled
// as given, else goes whole; its signature spelled otherwise goes by path.
function expectedReasoningPaths(part: ContentPart & { type: "reasoning" }, at: string): string[] {
  const { text, signature, summarized } = part.reasoning;
  if (text === undefined || !spelledLeaf(text)) return [at];

  const out = [
    ...keysOutside(part, PART_KEPT.reasoning ?? [], at),
    ...otherNamespaces(part, at),
    ...keysOutside(part.reasoning, REASONING_KEPT, `${at}.reasoning`),
  ];
  if (summarized === false) out.push(`${at}.reasoning.summarized`);
  if (!spelledLeaf(signature)) out.push(`${at}.reasoning.signature`);

  return out;
}

function expectedPartPaths(
  part: ContentPart,
  step: Step,
  at: string,
  inOutput: boolean,
  blobs: Blobs,
): string[] {
  const own = partOwnPaths(part, step, at, inOutput, blobs);

  // A part refused whole names nothing under it, its record included.
  return survives(own, at) ? [...partRecordPaths(part, at, inOutput), ...own] : own;
}

// A part's record goes whole when it is not one the reader wrote: off the schema, any on an output part or an
// action marker (the reader keeps none there), or naming neither the item it came from nor the block it is on a
// content part. An item index naming no kept item of the part's kind (a message for a text or an image, a
// reasoning item for a reasoning part) goes by its path: the reader gives the part the item it is written into.
function partRecordPaths(part: ContentPart, at: string, inOutput: boolean): string[] {
  const record = recordOf<PartExtension>(part, "part");
  if (record === undefined) return recordPaths(part, "part", at);

  const empty = record.item === undefined && record.injected === undefined;

  return inOutput || part.type === "action" || empty
    ? [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE)]
    : [];
}

// A call's record names the kept call item it renders from; one naming another kind of item, or none, is not the
// reader's, and one naming an item an earlier call's record named would write the item twice; the record
// requires the index, so either goes whole.
function callRecordPaths(action: Action, step: Step, at: string): string[] {
  const index = recordOf<ActionExtension>(action, "action")?.item;
  if (index === undefined) return [];

  const kept = keptItemsOf(step);
  const actions = step.actions ?? [];
  const repeated = actions.slice(0, actions.indexOf(action)).some((own) => {
    const named = recordOf<ActionExtension>(own, "action")?.item;

    return named === index && isCallKind(kept[named]?.item.type);
  });

  return isCallKind(kept[index]?.item.type) && !repeated
    ? []
    : [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE)];
}

// A part's record less its index: the record without it, gone when the index was all of it.
function unindexed(part: ContentPart): ContentPart {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = part.extensions ?? {};
  const { item: _index, ...record } = (own ?? {}) as PartExtension;
  const kept =
    Object.keys(record).length === 0
      ? others
      : { ...others, [VERBATIM_EXTENSION_NAMESPACE]: record };

  return { ...part, extensions: Object.keys(kept).length === 0 ? undefined : kept } as ContentPart;
}

// The plan's assignments on a step's kept parts and standing calls, read again after each index that goes until
// they settle (GAPS `plan-assignments`): a part's index is its item's position in the plan, else it goes by its
// path; a kept item no slot expresses goes by its path, and every index naming a kept item after it goes first
// (the list shifts), a call's record whole.
function assignmentPaths(
  step: Step,
  parts: readonly ContentPart[],
  standing: readonly number[],
  at: string,
): { readonly paths: string[]; readonly whole: string[] } {
  const items = keptItemsOf(step);
  const actions = step.actions ?? [];
  const content = step.content ?? [];
  const origin = new Map<ContentPart, number>(parts.map((part) => [part, content.indexOf(part)]));
  const misplaced = new Set<number>();
  const shifted = new Set<number>();
  let current = [...parts];
  let calls = standing.map((j) => actions[j] as Action);
  for (;;) {
    const plan = planItems({ ...step, content: current, actions: calls });
    const fresh = new Set(misplacedIn(plan, items.length));
    const freshCalls = new Set<number>();
    const expressed = expressedIn(plan);
    const blocking = items.findIndex(
      (_item, k) => !expressed.has(k) && [...expressed].some((index) => index > k),
    );
    if (blocking !== -1) {
      for (const part of current) {
        const index = recordOf<PartExtension>(part, "part")?.item;
        if (index !== undefined && index > blocking) fresh.add(part);
      }
      for (const [j, call] of calls.entries()) {
        const index = recordOf<ActionExtension>(call, "action")?.item;
        if (index !== undefined && index > blocking) freshCalls.add(j);
      }
    }
    if (fresh.size === 0 && freshCalls.size === 0) {
      const record = (...keys: FieldKey[]) =>
        spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE, ...keys);
      const indexes = [...misplaced].map((index) =>
        spell(`${at}.content[${index}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE, "item"),
      );
      const whole = [...shifted].map((j) =>
        spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE),
      );
      // Every kept item unexpressed: the record goes whole (the emptied list would leave a record without
      // its items).
      if (items.length > 0 && expressed.size === 0) {
        return { paths: indexes, whole: [...whole, record()] };
      }

      return {
        paths: [
          ...indexes,
          ...items.flatMap((_item, k) => (expressed.has(k) ? [] : [record("items", k)])),
        ],
        whole,
      };
    }
    for (const part of fresh) misplaced.add(origin.get(part) ?? content.indexOf(part));
    for (const j of freshCalls) shifted.add(standing[j] as number);
    current = current.map((part) => {
      if (!fresh.has(part)) return part;

      const next = unindexed(part);
      origin.set(next, origin.get(part) ?? content.indexOf(part));

      return next;
    });
    calls = calls.map((call, j) => (freshCalls.has(j) ? unrecordedCall(call) : call));
  }
}

// A part without its verbatim record, as the rules read one whose record is not the reader's.
function withoutPartRecord(part: ContentPart): ContentPart {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _gone, ...rest } = part.extensions ?? {};

  return { ...part, extensions: Object.keys(rest).length === 0 ? undefined : rest } as ContentPart;
}

// An action without its verbatim record, as the writer renders a call whose record went.
function unrecordedCall(action: Action): Action {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _gone, ...rest } = action.extensions ?? {};

  return { ...action, extensions: Object.keys(rest).length === 0 ? undefined : rest };
}

// The parts of a plan whose index is not the position of the item the plan writes them into.
function misplacedIn(plan: ReturnType<typeof planItems>, kept: number): ContentPart[] {
  return plan.items.flatMap((slot, position) => {
    if (slot.kind !== "reasoning" && slot.kind !== "message") return [];

    const parts: ContentPart[] = slot.kind === "reasoning" ? [slot.part] : [];
    if (slot.kind === "message") parts.push(...slot.parts.map(({ part }) => part));

    // The index names the kept item the plan writes the part into, at the position the plan gives it; under an
    // item rendered anew it names no kept item, and stands where it is the position.
    return parts.filter((part) => {
      const index = recordOf<PartExtension>(part, "part")?.item;
      if (index === undefined) return false;

      const other = slot.kept === undefined ? index < kept : index !== slot.kept;

      return index !== position || other;
    });
  });
}

// The kept items a plan's slots express.
function expressedIn(plan: ReturnType<typeof planItems>): Set<number> {
  return new Set(
    plan.items.flatMap((slot) =>
      slot.kind !== "output" && slot.kept !== undefined ? [slot.kept] : [],
    ),
  );
}

// A part's paths by its kind and place: whole, or its keys outside the table and its namespaces.
function partOwnPaths(
  part: ContentPart,
  step: Step,
  at: string,
  inOutput: boolean,
  blobs: Blobs,
): string[] {
  if (part.type === "image") return expectedImagePaths(part, at, blobs);

  const kept = PART_KEPT[part.type];
  if (kept === undefined || (inOutput && part.type !== "text")) return [at];
  if (part.type === "text" && !spelledLeaf(part.text)) return [at];
  if (part.type === "reasoning" && step.source !== "agent") return [at];
  if (part.type === "reasoning") return expectedReasoningPaths(part, at);
  // A marker naming no call goes whole, nothing under it named.
  const named = part.type === "action" ? part.action_id : undefined;
  if (named !== undefined && !(step.actions ?? []).some((own) => own.action_id === named)) {
    return [at];
  }

  return [...keysOutside(part, kept, at), ...otherNamespaces(part, at)];
}

// A part survives its paths unless one of them is the part itself.
function survives(paths: readonly string[], at: string): boolean {
  return !paths.includes(at);
}

/** Whether the reader derives a failed call from these output parts: one text, with a non-zero exit line. */
export function outputFailed(parts: readonly ContentPart[] | undefined): boolean {
  const [only] = parts ?? [];
  const code =
    parts?.length === 1 && only?.type === "text"
      ? EXIT_LINE.exec(only.text)?.groups?.code
      : undefined;

  return code !== undefined && Number(code) !== 0;
}

// The output parts that survive the drop of the parts a tool output has no form for: the output the reader reads,
// and none when every part goes (the empty list left goes whole with them).
function survivingOutput(
  action: Action,
  step: Step,
  at: string,
  blobs: Blobs,
): readonly ContentPart[] {
  return (action.output ?? []).filter((part, m) =>
    survives(
      expectedPartPaths(part, step, `${at}.output[${m}]`, true, blobs),
      `${at}.output[${m}]`,
    ),
  );
}

// The flag is held to the output that survives: a true the output does not say goes, and a false always goes,
// since the reader gives the flag only where the output says the call failed.
function erroredPaths(action: Action, step: Step, at: string, blobs: Blobs): string[] {
  const parts = survivingOutput(action, step, at, blobs);
  const contradicts = action.errored === false || (action.errored === true && !outputFailed(parts));

  return contradicts ? [`${at}.errored`] : [];
}

// A call retained from a custom_tool_call item carries its input alone.
function retainedCustom(action: Action, step: Step): boolean {
  const index = recordOf<ActionExtension>(action, "action")?.item;
  const kept = index === undefined ? undefined : keptItemsOf(step)[index];

  return kept?.item.type === "custom_tool_call";
}

/** The calls of a response that go whole, by index, and the markers that go with them, by content position. */
interface CallFates {
  readonly calls: ReadonlyMap<number, string>;
  readonly markers: ReadonlySet<number>;
}

// The first marker of each call, in content order, with the call's index among the actions.
function firstMarkers(step: Step): { readonly position: number; readonly call: number }[] {
  const actions = step.actions ?? [];
  const seen = new Set<number>();

  return (step.content ?? []).flatMap((part, position) => {
    const call =
      part.type === "action"
        ? actions.findIndex((action) => action.action_id === part.action_id)
        : -1;
    if (call === -1 || seen.has(call)) return [];

    seen.add(call);

    return [{ position, call }];
  });
}

// A call goes whole with every marker naming it when its id or name JSON would spell otherwise (the item cannot
// stand without them), when its input is no string (a retained custom call), when no marker names it (the reader
// gives every call a marker), or when its first marker sits before an earlier call's (the reader places the calls
// in their markers' order).
function callFates(step: Step): CallFates {
  const actions = step.actions ?? [];
  const calls = new Map<number, string>();
  const whole = (action: Action): string | undefined => {
    if (![action.action_id, action.name].every(spelledLeaf)) return "spelling";

    return customInputGone(action, step) ? "custom input" : undefined;
  };
  const named = firstMarkers(step);
  let last = -1;
  for (const { call } of named) {
    const reason = whole(actions[call] as Action);
    if (reason !== undefined) calls.set(call, reason);
    else if (call < last) calls.set(call, "order");
    else last = call;
  }
  const marked = new Set(named.map((entry) => entry.call));
  for (const [call, action] of actions.entries()) {
    if (!marked.has(call)) calls.set(call, whole(action) ?? "unmarked");
  }
  const markers = new Set(
    (step.content ?? []).flatMap((part, position) => {
      const call =
        part.type === "action"
          ? actions.findIndex((action) => action.action_id === part.action_id)
          : -1;

      return calls.has(call) ? [position] : [];
    }),
  );

  return { calls, markers };
}

// A retained custom call whose input is no string, or one JSON would spell otherwise, goes whole, its marker
// with it.
function customInputGone(action: Action, step: Step): boolean {
  const input = action.arguments?.input;

  return retainedCustom(action, step) && (typeof input !== "string" || !spelledLeaf(input));
}

// The store tells two responses apart by the usage record or the output between them (GAPS `responses-apart`):
// an agent step that would write neither (no metrics that survive, no surviving call whose output survives),
// followed on the document the drops leave by another agent step (every agent step writes at least one item, an
// empty message when it has nothing else), goes whole.
function responsesApart(entry: Walked, next: Walked | undefined): boolean {
  const { step } = entry;
  if (step.source !== "agent" || next?.step.source !== "agent") return false;

  const counted = step.metrics !== undefined && metricsSurvive(step.metrics);

  return !counted && entry.answered.length === 0;
}

// A compaction with no summary, or one JSON would spell otherwise, goes whole: the compacted line holds its
// message, and an empty one would stand in.
function summaryless(step: Step): boolean {
  return (
    step.compaction !== undefined &&
    step.source === "system" &&
    (step.compaction.summary === undefined || !spelledLeaf(step.compaction.summary))
  );
}

// The source a step reads back with (GAPS `block-by-text`): the role it is written with, then for a user item
// without a retained source, whether every part is a block by its opening or the base text, which reads as the
// harness's. A step that would read back as the other side's goes whole.
const AGENTS_HEADING = "# AGENTS.md instructions";
const AGENTS_DIRECTORY_HEADING = "# AGENTS.md instructions for ";
const INSTRUCTIONS_TAG = "\n\n<INSTRUCTIONS>\n";
const BLOCK_OPENINGS = [
  "<skills_instructions>",
  "<permissions instructions>",
  AGENTS_HEADING,
  "<environment_context>",
];

// The heading line is bare (the removal notice's) or names the directory, and the INSTRUCTIONS tag follows it at
// once, as Codex renders them.
function isAgentsBlock(text: string): boolean {
  const [heading = ""] = text.split("\n", 1);
  const known = heading === AGENTS_HEADING || heading.startsWith(AGENTS_DIRECTORY_HEADING);

  return known && text.startsWith(`${heading}${INSTRUCTIONS_TAG}`);
}

function opensBlock(text: string, openings: readonly string[]): boolean {
  return openings.some((opening) =>
    opening === AGENTS_HEADING ? isAgentsBlock(text) : text.startsWith(opening),
  );
}

function keptMessageOf(step: Step): KeptItem | undefined {
  return keptItemsOf(step).find((own) => own.item.type === "message");
}

function sourceReadBack(
  step: Step,
  survivors: readonly ContentPart[],
  baseText: string | undefined,
): string {
  if (step.compaction !== undefined && step.source === "system") return "system";

  const role = messageRole({ ...step, content: survivors });
  if (role === "assistant") return "agent";
  if (role === "developer") return "system";
  if (keptMessageOf(step)?.line.metadata?.retained_source !== undefined) return "user";

  const inputs = inputTexts({ ...step, content: survivors });
  const injected =
    survivors.length > 0 &&
    survivors.every(
      (part) =>
        part.type === "text" &&
        inputs.has(part) &&
        (part.text === baseText || opensBlock(part.text, BLOCK_OPENINGS)),
    );

  return injected ? "system" : "user";
}

// The surviving parts that would read back as the base part without being it: an unmarked text the reader
// derives a mark from (derivable) that is the base text.
function baseByTextPaths(
  step: Step,
  survivors: readonly ContentPart[],
  baseText: string | undefined,
  at: string,
): string[] {
  if (step.source === "agent" || baseText === undefined) return [];

  const inputs = inputTexts({ ...step, content: survivors });

  return survivors.flatMap((part) =>
    part.type === "text" && !marked(part) && derivable(step, part, inputs) && part.text === baseText
      ? [`${at}.content[${(step.content ?? []).indexOf(part)}]`]
      : [],
  );
}

// The line a part is written on: its own item's, else the step's kept message's.
function lineOf(step: Step, part: ContentPart): LineEnvelope | undefined {
  const items = keptItemsOf(step);
  const own = recordOf<PartExtension>(part, "part")?.item;

  return own === undefined
    ? keptMessageOf(step)?.line
    : (items[own]?.line ?? keptMessageOf(step)?.line);
}

function injectedKindOf(part: ContentPart): string | undefined {
  return recordOf<PartExtension>(part, "part")?.injected?.kind;
}

function marked(part: ContentPart): boolean {
  return injectedKindOf(part) === BASE_INSTRUCTIONS;
}

// Whether the reader gives a part's mark back: on a text it derives a mark from (derivable), the base mark when
// the text is the base text the file carries, another block's when the text opens that block (production's
// blockKind).
function markGivenBack(
  step: Step,
  part: ContentPart,
  text: string | undefined,
  inputs: ReadonlySet<ContentPart>,
): boolean {
  const kind = injectedKindOf(part);
  if (kind === undefined || part.type !== "text" || !derivable(step, part, inputs)) return false;
  if (kind === BASE_INSTRUCTIONS) return part.text === text;

  return (
    blockKind({ assistant: false, retained: false, text: part.text, baseText: undefined }) === kind
  );
}

// A part as the drop of its mark leaves it: its record without the mark, gone when the mark was all of it.
function unmarked(part: ContentPart): ContentPart {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = part.extensions ?? {};
  const { injected: _mark, ...record } = (own ?? {}) as PartExtension;
  const kept =
    Object.keys(record).length === 0
      ? others
      : { ...others, [VERBATIM_EXTENSION_NAMESPACE]: record };

  return { ...part, extensions: Object.keys(kept).length === 0 ? undefined : kept } as ContentPart;
}

// Whether the reader derives a mark from a part's text: a text of a step that is not the model's, on a line
// retaining no source (the reader marks an assistant message and a retained line never), written as an
// input_text element (the plan's inputTexts; the reader derives nothing from an output_text).
function derivable(step: Step, part: ContentPart, inputs: ReadonlySet<ContentPart>): boolean {
  return (
    step.source !== "agent" &&
    part.type === "text" &&
    inputs.has(part) &&
    lineOf(step, part)?.metadata?.retained_source === undefined
  );
}

// The base part among the marked parts the writer can write as the base.
function basePartOf(survivors: readonly ContentPart[]): ContentPart | undefined {
  return survivors.find(marked);
}

// The base text the written file carries: the first surviving base part's text, else the mirror.
function writtenBaseText(
  root: TrajectoryWithSteps,
  survivors: readonly ContentPart[],
): string | undefined {
  const part = basePartOf(survivors);

  return part?.type === "text" ? part.text : root.trajectory.agent.system_instructions;
}

// The base step is the source of the base instructions: the first base part the drops leave. A mirror that
// contradicts it goes; with no base part left, the mirror is the source and stands.
function mirrorPaths(root: TrajectoryWithSteps, survivors: readonly ContentPart[]): string[] {
  const part = basePartOf(survivors);
  const mirror = root.trajectory.agent.system_instructions;

  return part?.type === "text" && mirror !== undefined && part.text !== mirror
    ? ["agent.system_instructions"]
    : [];
}

function customArgumentPaths(action: Action, step: Step, at: string): string[] {
  if (!retainedCustom(action, step)) return [];

  return Object.keys(action.arguments ?? {})
    .filter((key) => key !== "input")
    .map((key) => spell(at, "arguments", key));
}

// An action's paths: its refused keys and namespaces, its record not of the shape, an empty arguments object
// (the call item's text for none), an end with no output line to carry it (no output part survives), its custom
// arguments past the input, its flag against the surviving output, and its output parts' own.
function expectedActionPaths(action: Action, step: Step, at: string, blobs: Blobs): string[] {
  const empty =
    action.arguments !== undefined && Object.keys(action.arguments).length === 0
      ? [`${at}.arguments`]
      : [];
  const answered = answersCall(action, survivingOutput(action, step, at, blobs));
  const end = !answered && action.end_time !== undefined ? [`${at}.end_time`] : [];
  // The retained output item rides on the output line; with none to write it goes by its path.
  const recordOutput =
    !answered && recordOf<ActionExtension>(action, "action")?.output !== undefined
      ? [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "output")]
      : [];

  return [
    ...refusedKeys(action, "action", at),
    ...otherNamespaces(action, at),
    ...recordPaths(action, "action", at),
    ...callRecordPaths(action, step, at),
    ...customArgumentPaths(action, step, at),
    ...empty,
    ...end,
    ...recordOutput,
    ...erroredPaths(action, step, at, blobs),
    ...(action.output ?? []).flatMap((part, m) =>
      expectedPartPaths(part, step, `${at}.output[${m}]`, true, blobs),
    ),
  ];
}

// A response's model and metrics: the model whole without metrics that survive, when nothing in it has a field,
// or when its name JSON would spell otherwise, else its refused keys; the metrics whole when nothing in them
// would be carried (no kept key, or zero counts alone), else their refused keys and each zero cache or reasoning
// count.
function expectedResponsePaths(step: Step, at: string): string[] {
  const out: string[] = [];
  const counted = step.metrics !== undefined && metricsSurvive(step.metrics);
  if (step.model !== undefined && !counted) out.push(`${at}.model`);
  else if (step.model !== undefined && wholeWhenAllRefused(step.model, MODEL_KEPT)) {
    out.push(`${at}.model`);
  } else if (step.model !== undefined && !spelledLeaf(step.model.name)) {
    out.push(`${at}.model`);
  } else if (step.model !== undefined) {
    out.push(...refusedKeys(step.model, "step.model", `${at}.model`));
    out.push(...otherNamespaces(step.model, `${at}.model`));
  }
  // The retained usage record rides on the usage line; with none to write it goes by its path.
  if (!counted && recordOf<StepExtension>(step, "step")?.usage !== undefined) {
    out.push(spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE, "usage"));
  }
  if (step.metrics === undefined) return out;
  if (!counted) return [...out, `${at}.metrics`];

  out.push(...refusedKeys(step.metrics, "step.metrics", `${at}.metrics`));
  out.push(...otherNamespaces(step.metrics, `${at}.metrics`));
  for (const count of ["cache_read_tokens", "cache_write_tokens", "reasoning_tokens"] as const) {
    if (step.metrics[count] === 0) out.push(`${at}.metrics.${count}`);
  }

  return out;
}

// A person's or the harness's step: its actions with their markers, its model and metrics, refused whole.
function expectedTurnPaths(step: Step, at: string): string[] {
  const markers = (step.content ?? []).flatMap((part, j) =>
    part.type === "action" ? [`${at}.content[${j}]`] : [],
  );

  return [
    ...(step.actions === undefined ? [] : [`${at}.actions`, ...markers]),
    ...(["model", "metrics"] as const)
      .filter((key) => step[key] !== undefined)
      .map((key) => `${at}.${key}`),
  ];
}

/** A step's paths and the parts the drops leave, which the mirror rule is judged on. */
interface StepExpectation {
  readonly paths: string[];
  readonly survivors: ContentPart[];
  /** The surviving calls whose output survives, so the step writes an output line for each. */
  readonly answered: readonly Action[];
}

// The kept reasoning item a reasoning part renders from, when it names one.
function keptReasoningOf(step: Step, part: ContentPart): number | undefined {
  const index = part.type === "reasoning" ? recordOf<PartExtension>(part, "part")?.item : undefined;

  return index !== undefined && keptItemsOf(step)[index]?.item.type === "reasoning"
    ? index
    : undefined;
}

/** What expectedContentPaths has seen of a step's content: the calls marked and the kept items reasoning parts took. */
interface PartsSeen {
  readonly named: Set<string>;
  readonly reasoned: Set<number>;
}

// Whether a part goes whole before its own rules: every marker of a call that goes whole, a second marker for one
// call, a second reasoning part naming one kept item.
function partGone(
  step: Step,
  part: ContentPart,
  position: number,
  fates: CallFates,
  seen: PartsSeen,
): boolean {
  if (part.type === "action") return fates.markers.has(position) || seen.named.has(part.action_id);

  const kept = keptReasoningOf(step, part);

  return kept !== undefined && seen.reasoned.has(kept);
}

// A step's parts in order: a person's markers are named with its calls (none here); every other part goes whole
// by partGone or by its own rules, surviving unless named whole.
function expectedContentPaths(
  step: Step,
  at: string,
  fates: CallFates,
  callsGo: boolean,
  blobs: Blobs,
): Pick<StepExpectation, "paths" | "survivors"> {
  const paths: string[] = [];
  const survivors: ContentPart[] = [];
  const seen: PartsSeen = { named: new Set(), reasoned: new Set() };
  for (const [j, part] of (step.content ?? []).entries()) {
    const partAt = `${at}.content[${j}]`;
    if (part.type === "action" && callsGo) continue;
    if (partGone(step, part, j, fates, seen)) {
      paths.push(partAt);
      continue;
    }

    const partPaths = expectedPartPaths(part, step, partAt, false, blobs);
    paths.push(...partPaths);
    if (!survives(partPaths, partAt)) continue;

    survivors.push(part);
    if (part.type === "action") seen.named.add(part.action_id);
    const kept = keptReasoningOf(step, part);
    if (kept !== undefined) seen.reasoned.add(kept);
  }

  return { paths, survivors };
}

/** The lines a step writes, as its times fall on them: the own time of the first and the last, and how many. */
interface LineEnds {
  readonly first: string | undefined;
  readonly last: string | undefined;
  readonly count: number;
}

// The lines in the writer's order, as the plan has them: the items, the usage record when the metrics survive,
// then an output per surviving call whose output survives, each carrying its call's end.
function lineEnds(reduced: Step): LineEnds {
  const plan = planItems(reduced);
  const times = [
    ...plan.items.map(slotTime),
    ...(reduced.source === "agent" && reduced.metrics !== undefined ? [undefined] : []),
    ...plan.outputs.map(slotTime),
  ];

  return { first: times[0], last: times.at(-1), count: times.length };
}

// A line carries one time (GAPS `line-times`): the step's start is its first line's and its end its last line's,
// so a start differing from a first line's own time goes, an end differing from a last line's own time goes, and
// the end of a one-line step goes unless it is the time that line carries (its own, else the start).
function lineTimePaths(step: Step, ends: LineEnds, at: string): string[] {
  const out: string[] = [];
  const { start_time: start, end_time: end } = step;
  if (start !== undefined && ends.first !== undefined && ends.first !== start) {
    out.push(`${at}.start_time`);
  }
  if (end === undefined) return out;

  const carries = ends.count === 1 ? (ends.first ?? start ?? end) : (ends.last ?? end);
  if (carries !== end) out.push(`${at}.end_time`);

  return out;
}

// A checkpoint's paths: the step's own, every field beside the compaction, and the compaction's refused keys; its
// summary is the step's to lose (summaryless), its times are judged with the others (timePaths).
function expectedCheckpointPaths(step: Step, own: readonly string[], at: string): StepExpectation {
  const payload = recordOf<CompactionExtension>(step, "step")?.compacted.payload as
    | { replacement_history: readonly unknown[]; replacement_history_metadata?: readonly unknown[] }
    | undefined;
  const items = payload?.replacement_history.length ?? 0;
  const metadata = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "compacted", "payload"] as const;
  // Codex holds the history and its metadata to one length: an entry past the items goes by its path.
  const surplus = (payload?.replacement_history_metadata ?? []).flatMap((_entry, j) =>
    j < items ? [] : [spell(at, ...metadata, "replacement_history_metadata", j)],
  );

  return {
    paths: [
      ...own,
      ...(["content", "actions", "metrics", "model"] as const)
        .filter((key) => step[key] !== undefined)
        .map((key) => `${at}.${key}`),
      ...refusedKeys(step.compaction ?? {}, "step.compaction", `${at}.compaction`),
      ...otherNamespaces(step.compaction ?? {}, `${at}.compaction`),
      ...surplus,
    ],
    survivors: [],
    answered: [],
  };
}

// A response's calls: the list whole when every call goes, else each gone call whole and the rest by their rules;
// a person's calls are named whole by expectedTurnPaths, with nothing under them.
function expectedCallPaths(
  step: Step,
  at: string,
  fates: CallFates,
  callsGo: boolean,
  blobs: Blobs,
): string[] {
  if (callsGo) return [];

  const calls = step.actions ?? [];
  if (calls.length > 0 && fates.calls.size === calls.length) return [`${at}.actions`];

  return calls.flatMap((action, k) =>
    fates.calls.has(k)
      ? [`${at}.actions[${k}]`]
      : expectedActionPaths(action, step, `${at}.actions[${k}]`, blobs),
  );
}

// A compaction on a step that is not the harness's, and an empty content or actions list, which reads back as none.
function emptyListPaths(step: Step, at: string): string[] {
  return [
    ...(step.compaction === undefined ? [] : [`${at}.compaction`]),
    ...(step.content?.length === 0 ? [`${at}.content`] : []),
    ...(step.source === "agent" && step.actions?.length === 0 ? [`${at}.actions`] : []),
  ];
}

// The surviving calls whose output survives, so the step writes an output line for each.
function answeredCalls(step: Step, at: string, fates: CallFates, blobs: Blobs): Action[] {
  return (step.actions ?? []).filter(
    (action, k) =>
      !fates.calls.has(k) &&
      answersCall(action, survivingOutput(action, step, `${at}.actions[${k}]`, blobs)),
  );
}

// Whether a call writes an output line: its output as given is a list, empty (an output item with no parts, read
// back as the empty list) or with a part that survives.
function answersCall(action: Action, surviving: readonly ContentPart[]): boolean {
  return action.output !== undefined && (action.output.length === 0 || surviving.length > 0);
}

// A response's markers naming a call that goes whole go with it, and a second marker for one call goes; a
// person's markers and calls are named whole by expectedTurnPaths, with nothing under them. A list none of whose
// elements survive goes whole, as the empty list left would read back as none. The step's times are held to the
// lines the drops leave.
function expectedStepPaths(step: Step, at: string, blobs: Blobs): StepExpectation {
  const own = [...refusedKeys(step, "step", at), ...otherNamespaces(step, at)];
  if (step.compaction !== undefined && step.source === "system") {
    return expectedCheckpointPaths(step, own, at);
  }

  const callsGo = step.source !== "agent" && step.actions !== undefined;
  const fates: CallFates = callsGo ? { calls: new Map(), markers: new Set() } : callFates(step);
  const content = expectedContentPaths(step, at, fates, callsGo, blobs);
  const parts = step.content ?? [];
  const contentPaths =
    parts.length > 0 && content.survivors.length === 0 ? [`${at}.content`] : content.paths;
  const answered = callsGo ? [] : answeredCalls(step, at, fates, blobs);

  return {
    paths: [
      ...own,
      ...emptyListPaths(step, at),
      ...(step.source === "agent" ? expectedResponsePaths(step, at) : expectedTurnPaths(step, at)),
      ...contentPaths,
      ...expectedCallPaths(step, at, fates, callsGo, blobs),
    ],
    survivors: content.survivors,
    answered,
  };
}

// The index of the root's first rollout record under verbatim's namespace, the one the writer reads; -1 for none.
function keptRecordIndex(document: AtifTrajectory, rootId: string): number {
  return document.extensions.findIndex(
    (record) =>
      record.trajectory_id === rootId &&
      record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE &&
      record.extension.data.rollout !== undefined,
  );
}

// The document's own records: every extension on the header, and every extension record but the one the writer
// reads.
function expectedDocumentPaths(document: AtifTrajectory, rootId: string): string[] {
  const namespaces = Object.keys(document.meta.extensions ?? {});
  // An empty extensions map on the header is refused by its path, as everywhere (the shared law).
  const header =
    document.meta.extensions !== undefined && namespaces.length === 0
      ? ["meta.extensions"]
      : namespaces.map((namespace) => fieldPath("meta", "extensions", namespace));
  const read = keptRecordIndex(document, rootId);
  const records = document.extensions.flatMap((_record, index) =>
    index === read ? [] : [`extensions[${index}]`],
  );

  return [...header, ...records];
}

// The agent's model: whole when nothing in it has a field, when its name or provider JSON would spell otherwise
// (the turn contexts and session_meta cannot name it), or when the document writes no line that names it, else
// its refused keys.
function expectedAgentModelPaths(model: object | undefined, modelLine: boolean): string[] {
  if (model === undefined) return [];
  if (!modelLine || wholeWhenAllRefused(model, AGENT_MODEL_KEPT)) return ["agent.model"];

  const { name, provider } = model as { name?: unknown; provider?: unknown };
  if (![name, provider].every(spelledLeaf)) return ["agent.model"];

  return [
    ...refusedKeys(model, "agent.model", "agent.model"),
    ...otherNamespaces(model as Owner, "agent.model"),
  ];
}

// The file is named by the start's UTC day with a four-digit year: the trajectory's, else the first step's on the
// document the drops leave (`first`, the first surviving step); a start the name cannot spell, a text that is no
// date-time included, goes by its path.
function unnameableStart(root: TrajectoryWithSteps, first: number | undefined): string[] {
  const named = (text: string): boolean => {
    const parsed = parseTimestamp(text);
    if (parsed === undefined) return false;

    const year = new Date(parsed.seconds * 1000).getUTCFullYear();

    return year >= 0 && year <= 9999;
  };
  const own = root.trajectory.start_time;
  const ownGoes = own !== undefined && !named(own);
  const start = first === undefined ? undefined : root.steps[first]?.start_time;
  const firstGoes = (own === undefined || ownGoes) && start !== undefined && !named(start);

  return [...(ownGoes ? ["start_time"] : []), ...(firstGoes ? [`steps[${first}].start_time`] : [])];
}

// The kept rollout record, as the writer reads it: one of the reader's shape (the schema), else whole; a name
// whose stamp Codex cannot parse goes by its path.
function keptRecordPaths(document: AtifTrajectory, index: number): string[] {
  if (index === -1) return [];

  const data = keptRecordOf(document, index);
  if (data === undefined) return [`extensions[${index}]`];

  // The session_meta line is built anew, so metadata on the kept meta line has nowhere to go.
  const meta =
    "metadata" in data.rollout.meta
      ? [fieldPath("extensions", index, "extension", "data", "rollout", "meta", "metadata")]
      : [];

  return [...meta, ...keptNamePaths(document, index)];
}

// The base instructions the file carries are the trajectory's (the first base part left, else the mirror); with
// neither, the writer drops the kept record's, so they go by their path.
function keptBasePaths(
  document: AtifTrajectory,
  index: number,
  root: TrajectoryWithSteps,
  survivors: readonly ContentPart[],
): string[] {
  const data = index === -1 ? undefined : keptRecordOf(document, index);
  if (data?.rollout.meta.payload.base_instructions === undefined) return [];

  const part = basePartOf(survivors);
  const mirror = root.trajectory.agent.system_instructions;
  if (part?.type === "text" || (mirror !== undefined && spelledLeaf(mirror))) return [];

  const meta = ["extensions", index, "extension", "data", "rollout", "meta", "payload"] as const;

  return [fieldPath(...meta, "base_instructions")];
}

// The provider the file carries is the agent's model's: with none there once the paths so far are dropped, the
// writer drops the kept record's, so it goes by its path.
function keptProviderPaths(
  document: AtifTrajectory,
  index: number,
  root: TrajectoryWithSteps,
  paths: readonly string[],
): string[] {
  const data = index === -1 ? undefined : keptRecordOf(document, index);
  if (data?.rollout.meta.payload.model_provider === undefined) return [];

  const gone = underAny("agent.model.provider", paths) || paths.includes("agent.model.provider");
  if (!gone && root.trajectory.agent.model?.provider !== undefined) return [];

  const meta = ["extensions", index, "extension", "data", "rollout", "meta", "payload"] as const;

  return [fieldPath(...meta, "model_provider")];
}

// A kept usage record no turn context precedes in the plan has no turn to carry its ids: it goes by its path.
function usageBeforeTurnPaths(
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  body: ReturnType<typeof plannedBody>,
  paths: readonly string[],
): string[] {
  if (record === undefined) return [];

  const out: string[] = [];
  let turned = false;
  for (const line of body.plan.lines) {
    turned ||=
      line.kind === "turn_context" ||
      (line.kind === "context" && line.line.type === "turn_context");
    if (turned || line.kind !== "context" || line.line.type !== "token_usage_record") continue;

    const at = `extensions[${record.index}].extension.data.rollout.lines[${body.lines[line.index] ?? line.index}]`;
    if (!underAny(at, paths) && !paths.includes(at)) out.push(at);
  }

  return out;
}

// A kept turn context no item follows goes with the empty turn (the plan's): the line goes by its own path.
function removedLinePaths(
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  body: ReturnType<typeof plannedBody>,
  paths: readonly string[],
): string[] {
  if (record === undefined) return [];

  const placed = new Set(
    body.plan.lines.flatMap((line) =>
      line.kind === "context" ? [body.lines[line.index] ?? line.index] : [],
    ),
  );

  return record.data.rollout.lines.flatMap((line, j) => {
    const at = `extensions[${record.index}].extension.data.rollout.lines[${j}]`;

    return placed.has(j) ||
      underAny(at, paths) ||
      paths.includes(at) ||
      line.type !== "turn_context"
      ? []
      : [at];
  });
}

// The kept rollout record when it is the reader's shape.
function keptRecordOf(document: AtifTrajectory, index: number): TrajectoryExtension | undefined {
  const data = document.extensions[index]?.extension.data;

  return data !== undefined && recordShaped("trajectory", data)
    ? (data as unknown as TrajectoryExtension)
    : undefined;
}

function keptNamePaths(document: AtifTrajectory, index: number): string[] {
  const file = keptRecordOf(document, index)?.rollout.file;
  const stamp = file === undefined ? undefined : ROLLOUT_NAME.exec(file)?.groups?.stamp;
  if (stamp === undefined) return [];

  const parts = stamp.split(/[-T]/).map(Number);
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts;
  const at = new Date(utcMs(year, month, day, hour, minute, second));
  const same = [
    at.getUTCFullYear(),
    at.getUTCMonth() + 1,
    at.getUTCDate(),
    at.getUTCHours(),
    at.getUTCMinutes(),
    at.getUTCSeconds(),
  ].every((part, position) => part === parts[position]);

  return same ? [] : [fieldPath("extensions", index, "extension", "data", "rollout", "file")];
}

// The keys the rollout indexes, each written once: a kept item's id (a response_item line's) and a response's id
// (a usage record's, a compaction's, a kept usage line's); a second holder in document order goes by its path.
function underAny(path: string, named: readonly string[]): boolean {
  const keys = fieldKeys(path);

  return named.some((other) => {
    const prefix = fieldKeys(other);

    return prefix.length <= keys.length && prefix.every((key, i) => key === keys[i]);
  });
}

function duplicateIdPaths(
  steps: readonly Step[],
  kept: readonly number[],
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  named: string[],
): string[] {
  const out: string[] = [];
  const items = new Set<string>();
  const responses = new Set<string>();
  const once = (id: unknown, path: string, seen: Set<string>) => {
    if (typeof id !== "string" || id === "" || underAny(path, named)) return;
    if (seen.has(id)) out.push(path);
    seen.add(id);
  };
  for (const index of kept) {
    const step = steps[index] as Step;
    const at = `steps[${index}]`;
    const own = spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE);
    for (const [k, item] of keptItemsOf(step).entries()) {
      once(item.item.id, `${own}.items[${k}].item.id`, items);
    }
    for (const [j, action] of (step.actions ?? []).entries()) {
      const output = recordOf<ActionExtension>(action, "action")?.output;
      const record = spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE);
      once(output?.item.id, `${record}.output.item.id`, items);
    }
    once(step.metrics?.response_id, `${at}.metrics.response_id`, responses);
    const compacted = recordOf<CompactionExtension>(step, "step");
    if (compacted !== undefined && "compacted" in compacted) {
      once(compacted.compacted.payload.compaction_response_id, own, responses);
    }
  }
  for (const [j, line] of (record?.data.rollout.lines ?? []).entries()) {
    if (line.type !== "token_usage_record") continue;

    const path = `extensions[${record?.index}].extension.data.rollout.lines[${j}]`;
    once(line.payload.response_id, path, responses);
  }

  return out;
}

// Keys under which a value is the document's own data, read by no store, so an empty map there is a value, not an
// extensions map (the shared law's list).
const OPAQUE_KEYS: ReadonlySet<string> = new Set([
  "arguments",
  "data",
  "parameters",
  "input_schema",
  "output_schema",
  "annotations",
  "headers",
  "requested_schema",
]);

// An extensions key the store reads as one: under no opaque key, and not itself under an extensions map.
function interpreted(at: readonly (string | number)[]): boolean {
  return at.every(
    (key, index) =>
      !(typeof key === "string" && OPAQUE_KEYS.has(key)) &&
      !(key === "extensions" && index < at.length - 1),
  );
}

// What the file's JSON would give back changed, anywhere it is written and outside what is named already: a
// number that is not finite, a negative zero, an integer past 2^53 - 1, a string or key with a lone surrogate;
// and an empty extensions map, which no store carries and no reader gives back (the shared law).
function encodingPaths(
  value: unknown,
  at: readonly (string | number)[],
  named: string[],
): string[] {
  const path = fieldPath(...at);
  if (at.length > 0 && underAny(path, named)) return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => encodingPaths(item, [...at, index], named));
  }
  if (isJsonObject(value) && at.at(-1) === "extensions" && interpreted(at)) {
    if (Object.keys(value).length === 0) return [path];
  }
  if (isJsonObject(value)) {
    return Object.entries(value).flatMap(([key, inner]) =>
      key.isWellFormed() ? encodingPaths(inner, [...at, key], named) : [fieldPath(...at, key)],
    );
  }

  return spelledLeaf(value) ? [] : [path];
}

/**
 * A step as walked: as the rules read it, its paths, the parts the drops leave, the paths of those that would read
 * back as the base part, and whether it goes whole.
 */
interface Walked {
  readonly index: number;
  step: Step;
  readonly held: string[];
  paths: string[];
  survivors: ContentPart[];
  answered: readonly Action[];
  byText: string[];
  mismarked: string[];
  whole: boolean;
}

// The steps by their own rules: a compaction with no summary it can write goes whole; the rest are read with
// their records when the reader wrote them, then held to their kind's rules.
function walkSteps(root: TrajectoryWithSteps, blobs: Blobs): Walked[] {
  return root.steps.map((given, index) => {
    const at = `steps[${index}]`;
    if (summaryless(given)) {
      return {
        index,
        step: given,
        held: [],
        paths: [],
        survivors: [],
        answered: [],
        byText: [],
        mismarked: [],
        whole: true,
      };
    }

    const { step, paths } = heldStep(given, at);
    const own = expectedStepPaths(step, at, blobs);

    return {
      index,
      step,
      held: paths,
      paths: own.paths,
      survivors: own.survivors,
      answered: own.answered,
      byText: [],
      mismarked: [],
      whole: false,
    };
  });
}

// The injected marks the reader would not give back (markGivenBack), each by the mark's path, its part standing.
function mismarkedPaths(
  step: Step,
  survivors: readonly ContentPart[],
  text: string | undefined,
  at: string,
): string[] {
  const inputs = inputTexts({ ...step, content: survivors });

  return survivors.flatMap((part) => {
    const unwritable =
      injectedKindOf(part) !== undefined && !markGivenBack(step, part, text, inputs);

    return unwritable
      ? [
          spell(
            `${at}.content[${(step.content ?? []).indexOf(part)}]`,
            "extensions",
            VERBATIM_EXTENSION_NAMESPACE,
            "injected",
          ),
        ]
      : [];
  });
}

/** The marked base parts whose mark the reader derives (derivable), of the standing steps, in step order. */
function basePartsOf(entries: readonly Walked[]): ContentPart[] {
  return entries.flatMap((entry) => {
    if (entry.whole) return [];

    const inputs = inputTexts({ ...entry.step, content: entry.survivors });

    return entry.survivors.filter((part) => marked(part) && derivable(entry.step, part, inputs));
  });
}

// The parts of a step that would read back as the base part are noted, and whether its role and the text left
// would read back as the other side's.
function goesBySource(entry: Walked, text: string | undefined, note: boolean): boolean {
  const at = `steps[${entry.index}]`;
  const content = entry.step.content ?? [];
  const pathOf = (part: ContentPart) => `${at}.content[${content.indexOf(part)}]`;
  // A drop may re-pair the texts left with the kept elements, so the parts that read back as the base part are
  // taken until none is left; the marks are judged on what stands then.
  const byText: string[] = [];
  let left = entry.survivors;
  for (;;) {
    const more = baseByTextPaths(entry.step, left, text, at);
    if (more.length === 0) break;

    byText.push(...more);
    left = left.filter((part) => !more.includes(pathOf(part)));
  }
  const mismarked = mismarkedPaths(entry.step, left, text, at);
  if (note) {
    entry.byText = byText;
    entry.mismarked = mismarked;
  }
  // Each part as the drop of its mark leaves it, which is what the writer renders.
  const kept = left.map((part) => {
    const mark = spell(pathOf(part), "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected");

    return mismarked.includes(mark) ? unmarked(part) : part;
  });

  return sourceReadBack(entry.step, kept, text) !== entry.step.source;
}

// The base text, settled before any step is judged by it: the standing step carrying the first marked base part
// is judged by its own text; while it goes, the next such step is judged, and with none left the mirror is the text.
function settleBaseText(
  walked: Walked[],
  root: TrajectoryWithSteps,
): { readonly text: string | undefined; readonly marked: boolean } {
  let marked = false;
  for (;;) {
    const standing = walked.filter((entry) => !entry.whole);
    const parts = basePartsOf(standing);
    const text = writtenBaseText(root, parts);
    const part = basePartOf(parts);
    const entry = standing.find((own) => part !== undefined && own.survivors.includes(part));
    if (entry === undefined) return { text, marked };

    const next = standing
      .slice(standing.indexOf(entry) + 1)
      .find((own) => !goesBySource(own, text, false));
    if (goesBySource(entry, text, true)) entry.whole = true;
    else if (responsesApart(entry, next)) entry.whole = true;
    else return { text, marked };

    marked = true;
  }
}

// A kept additional_tools item beside content the drops leave (the parts that would read back as the base part
// among them gone) takes the step's record, and the step's rules run again without it.
function dropToolsRecord(entry: Walked, blobs: Blobs): boolean {
  const at = `steps[${entry.index}]`;
  const content = entry.step.content ?? [];
  const kept = entry.survivors.filter(
    (part) => !entry.byText.includes(`${at}.content[${content.indexOf(part)}]`),
  );
  if (!toolsBesideContent(entry.step, kept)) return false;

  entry.held.push(spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE));
  entry.step = withoutRecord(entry.step);
  const own = expectedStepPaths(entry.step, at, blobs);
  entry.paths = own.paths;
  entry.survivors = own.survivors;
  entry.answered = own.answered;

  return true;
}

// The base text is settled first; then a step whose role and the text left would read back as the other side's
// goes whole, a response the store could not tell from the next response left goes whole, and a kept
// additional_tools item beside content left takes its step's record; the marking runs until nothing goes.
function markWhole(walked: Walked[], root: TrajectoryWithSteps, blobs: Blobs): void {
  const standing = () => walked.filter((entry) => !entry.whole);
  // Mark the standing steps `goes` names whole; whether any went.
  const mark = (goes: (entry: Walked, index: number, left: Walked[]) => boolean) =>
    standing().reduce((went, entry, index, left) => {
      if (!goes(entry, index, left)) return went;

      entry.whole = true;

      return true;
    }, false);
  let gone = true;
  while (gone) {
    const settled = settleBaseText(walked, root);
    const bySource = mark((entry) => goesBySource(entry, settled.text, true));
    const byNext = mark((entry, index, left) => responsesApart(entry, left[index + 1]));
    const byRecord = standing().filter((entry) => dropToolsRecord(entry, blobs));
    gone = settled.marked || bySource || byNext || byRecord.length > 0;
  }
}

// The times a standing step's lines carry (GAPS `line-times`), judged on the document every other path leaves
// (`left`, whose steps are the kept ones in order), against the lines the plan gives it; a checkpoint's one line
// carries its start.
function timePaths(left: AtifTrajectory, kept: readonly number[]): string[] {
  const steps = rootTrajectory(left).steps;

  return kept.flatMap((position, index) => {
    const step = steps[index];
    if (step === undefined) return [];

    const checkpoint = step.compaction !== undefined && step.source === "system";
    const ends = checkpoint ? { first: undefined, last: undefined, count: 1 } : lineEnds(step);

    return lineTimePaths(step, ends, `steps[${position}]`);
  });
}

function unwrittenNamespacePaths(document: AtifTrajectory, paths: readonly string[]): string[] {
  const out: UnsupportedField[] = paths.map((path) => ({ path, why: "" }));
  const before = out.length;
  refuseUnwrittenNamespace(out, document, recordWritten(document));

  return out.slice(before).map((field) => field.path);
}

// The document the paths so far leave: less every path named, and the containers the drops empty with them.
function reduced(document: AtifTrajectory, paths: readonly string[]): AtifTrajectory {
  const folded = foldEmptied(
    document,
    paths.map((path) => ({ path, why: "" })),
  );

  return withoutFields(
    document,
    folded.map((field) => field.path),
  );
}

/** The plan of the body the paths so far leave, and the given index of each context line the plan reads. */
interface PlannedBody {
  readonly plan: ReturnType<typeof planLines>;
  readonly lines: readonly number[];
}

// The body as the writer would plan it for the document the paths so far leave: its steps beside the kept context
// lines left, each line's given index kept for the paths the plan names.
function plannedBody(
  document: AtifTrajectory,
  paths: readonly string[],
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  rootId: string,
): PlannedBody {
  const left = reduced(document, paths);
  // The surviving rollout record by its identity, as the writer finds it, wherever the drops moved it.
  const context = keptRecordOf(left, keptRecordIndex(left, rootId));
  const lines =
    record === undefined
      ? []
      : record.data.rollout.lines.flatMap((_line, j) =>
          underAny(`extensions[${record.index}].extension.data.rollout.lines[${j}]`, [...paths])
            ? []
            : [j],
        );

  return { plan: planLines(rootTrajectory(left).steps, context?.rollout.lines ?? []), lines };
}

// The kept context usage lines the reader would give to a response (the plan says which), by their given path.
function usageLinePaths(
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  body: PlannedBody,
): string[] {
  if (record === undefined) return [];

  return attachedUsageLines(body.plan).map(
    (index) =>
      `extensions[${record.index}].extension.data.rollout.lines[${body.lines[index] ?? index}]`,
  );
}

/** Every path the writer must refuse for the document, by the rules above, as the refusal folds them. */
export function expectedUnsupported(document: SessionDocument): string[] {
  const root = rootTrajectory(document.trajectory);
  const header = root.trajectory;
  const others = document.trajectory.trajectories.flatMap((entry, k) =>
    entry === root ? [] : [`trajectories[${k}]`],
  );
  const walked = walkSteps(root, document.blobs);
  markWhole(walked, root, document.blobs);
  const survivors = basePartsOf(walked);
  const kept: number[] = [];
  const stepPaths = walked.flatMap((entry, index) => {
    const at = `steps[${index}]`;
    if (entry.whole) return [at];

    kept.push(index);
    const { byText, mismarked } = entry;
    const content = entry.step.content ?? [];
    const pathOf = (part: ContentPart) => `${at}.content[${content.indexOf(part)}]`;
    const parts = entry.survivors
      .filter((part) => !byText.includes(pathOf(part)))
      .map((part) =>
        recordOf<PartExtension>(part, "part") === undefined ? withoutPartRecord(part) : part,
      )
      .map((part) =>
        mismarked.includes(
          spell(pathOf(part), "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected"),
        )
          ? unmarked(part)
          : part,
      );
    // The plan reads the parts and the calls as the rules hold them: a record not the reader's is none.
    const held = {
      ...entry.step,
      actions: (entry.step.actions ?? []).map((action, j) =>
        recordOf<ActionExtension>(action, "action") === undefined ||
        entry.paths.includes(
          spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE),
        )
          ? unrecordedCall(action)
          : action,
      ),
    };
    const standing = (held.actions ?? []).flatMap((_action, j) =>
      entry.paths.includes(`${at}.actions`) || entry.paths.includes(`${at}.actions[${j}]`)
        ? []
        : [j],
    );
    const assigned = assignmentPaths(held, parts, standing, at);
    const own = [...entry.held, ...entry.paths].filter((path) => !underAny(path, assigned.whole));
    const whole = byText.length > 0 && byText.length === entry.survivors.length;
    const named = whole ? [`${at}.content`] : byText;
    const kept2 = [...own, ...assigned.paths].filter((path) => !underAny(path, named));

    return [...kept2, ...named, ...assigned.whole, ...(whole ? [] : mismarked)];
  });
  const index = keptRecordIndex(document.trajectory, root.trajectory_id);
  const data = index === -1 ? undefined : keptRecordOf(document.trajectory, index);
  const record = data === undefined ? undefined : { index, data };
  const before = [
    ...refusedKeys(header, "trajectory", ""),
    ...otherNamespaces(header, ""),
    ...unnameableStart(root, kept[0]),
    ...refusedKeys(header.agent, "agent", "agent"),
    ...otherNamespaces(header.agent, "agent"),
    ...(spelledLeaf(header.agent.system_instructions) ? [] : ["agent.system_instructions"]),
    ...stepPaths,
    ...mirrorPaths(root, survivors),
    ...others,
    ...expectedDocumentPaths(document.trajectory, root.trajectory_id),
    ...keptRecordPaths(document.trajectory, index),
    ...keptBasePaths(document.trajectory, index, root, survivors),
  ];
  // The plan reads the document less every path so far, a record named for the id it carries included.
  const steps = walked.map((entry) => entry.step);
  const named = [...before, ...duplicateIdPaths(steps, kept, record, before)];
  const body = plannedBody(document.trajectory, named, record, root.trajectory_id);
  const paths = [
    ...named,
    ...expectedAgentModelPaths(header.agent.model, writesTurnContext(body.plan)),
  ];
  paths.push(...keptProviderPaths(document.trajectory, index, root, paths));
  paths.push(...usageLinePaths(record, body));
  paths.push(...usageBeforeTurnPaths(record, body, paths));
  paths.push(...removedLinePaths(record, body, paths));
  paths.push(
    ...encodingPaths(header, [], paths),
    ...root.steps.flatMap((step, position) => encodingPaths(step, ["steps", position], paths)),
    ...document.trajectory.extensions.flatMap((entry, position) =>
      encodingPaths(entry, ["extensions", position], paths),
    ),
  );
  paths.push(...unwrittenNamespacePaths(document.trajectory, paths));
  // A step's times are judged last, on the start and end the other paths leave it.
  paths.push(...timePaths(reduced(document.trajectory, paths), kept));
  // The file's derivation is judged on the document the drops leave, since a dropped stop reason moves it.
  const left = withoutFields(document.trajectory, paths);
  const all = [...paths, ...derivedMismatches(header, derivedOf(left, root.trajectory_id), "")];
  const folded = foldEmptied(
    document.trajectory,
    all.map((path) => ({ path, why: "" })),
  );

  return [...new Set(folded.map((field) => field.path))];
}
