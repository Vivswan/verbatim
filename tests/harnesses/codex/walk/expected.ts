// The differential's expectation of the codex walk, stated apart from the writer: the paths an edited document is
// refused by, rule by rule, from the ATIF shapes and the store's tables alone (GAPS `atif-fields`). differential.test.ts
// edits every fixture every way the schema allows and holds the writer's refusal to this list.
import { isDeepStrictEqual } from "node:util";
import { frequencies } from "@thi.ng/transducers";
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { omit, pick } from "es-toolkit";
import type { Blobs } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type EnvironmentDefinition,
  type MediaPart,
  type MediaSource,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { instantOf, parseTimestamp, utcMs } from "../../../../src/atif/document/util.ts";
import { hydrate } from "../../../../src/atif/v2/hydrate.ts";
import type {
  ActionExtension,
  CompactionExtension,
  KeptItem,
  LineEnvelope,
  PartExtension,
  SessionMetaLine,
  StepExtension,
  TrajectoryExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import extension from "../../../../src/harnesses/codex/store/extension.schema.json" with {
  type: "json",
};
import {
  attachedUsageLines,
  type ItemPart,
  type ItemSlot,
  inputTexts,
  isCallKind,
  type MessagePart,
  messageRole,
  planItems,
  planLines,
  planSlots,
  type StepSlots,
  slotTime,
  writesTurnContext,
} from "../../../../src/harnesses/codex/store/plan.ts";
import rollout from "../../../../src/harnesses/codex/store/rollout.schema.json" with {
  type: "json",
};
import { spelledId, threadIdOf, uuidSpelled } from "../../../../src/harnesses/codex/store/util.ts";
import { admittedStep } from "../../../../src/harnesses/codex/walk/steps.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { schemaAt, withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  DERIVED_HEADER,
  foldEmptied,
  SESSION_DERIVED,
} from "../../../../src/harnesses/contract/walk/walk.ts";
import { compact } from "../../../../src/request/util.ts";
import { dataUrlOf, isMediaType } from "../../../../src/shared/data-url.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  isJsonObject,
  type JsonObject,
} from "../../../../src/shared/json.ts";
import {
  derivedMismatches,
  derivedOf,
  derivedSessionOf,
  givenSessionIndex,
  sessionFieldPaths,
  sessionMismatches,
} from "../../../helpers/contract/derived.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import {
  keptRecordIndex,
  outputFailed,
  PROFILE,
  WORKSPACE,
  withHome,
} from "../harness/fixtures.ts";
import {
  pairStands,
  turnedByCompaction,
  type UsageBefore,
  usageBeforeCompactions,
} from "./pairs.ts";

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
  "step.stop_reason": "carried",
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
  "trajectory.error": "carried",
  "trajectory.start_time": "carried",
  "trajectory.end_time": "own",
  "trajectory.environments": "own",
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
  "trajectory.error.code": "carried",
  "trajectory.error.message": "carried",
  "trajectory.error.extensions": "refused",
  "trajectory.environments.name": "refused",
  "trajectory.environments.os": "refused",
  "trajectory.environments.os_version": "refused",
  "trajectory.environments.arch": "refused",
  "trajectory.environments.cwd": "own",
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
// Codex finds a thread's rollout by the thread id in its file name, a reverted thread's `_<rollout id>` suffix
// behind it, and lists it by the name's stamp, read as a calendar time: a retained name off that form, with a
// stamp that is no calendar time (a 60th second, an impossible day), or naming a thread that is neither the
// trajectory's nor the recorded one goes, and the writer names the file afresh. Codex resumes the thread at its
// newest name (the stamp, then the rollout id), so a name not after the file its history continues from goes too.
const ROLLOUT_NAME =
  /^rollout-(?<stamp>\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-(?<id>[^_./]+)(?:_(?<rollout>[^_./]+))?\.jsonl(?<zst>\.zst)?$/;
const RESPONSE_ITEM_KINDS: readonly unknown[] = [
  "message",
  "reasoning",
  "function_call",
  "custom_tool_call",
  "local_shell_call",
  "web_search_call",
  "tool_search_call",
  "tool_search_output",
  "image_generation_call",
  "compaction",
  "context_compaction",
];
// The harness-side item kinds the reader gives a bare step of the harness's, kept whole with no content.
const BARE_KINDS: readonly unknown[] = [
  "additional_tools",
  "configuration_update",
  "agent_message",
];
// The action name a call kind without a tool name reads as: the Responses tool type the item spells.
const CALL_NAME_BY_KIND: Readonly<Record<string, string>> = {
  local_shell_call: "local_shell",
  web_search_call: "web_search",
};
// How each call pairs with an output and each output with a call, as Codex's `PairKey` keys them (the records'
// ITEM_KINDS `pairs`, stated apart).
const PAIR_BY_KIND: Readonly<Record<string, "function" | "custom" | "search">> = {
  function_call: "function",
  local_shell_call: "function",
  custom_tool_call: "custom",
  tool_search_call: "search",
  function_call_output: "function",
  custom_tool_call_output: "custom",
  tool_search_output: "search",
};

// The retained records, held to the schema the reader's records are written to (extension.schema.json, with the
// rollout's own line and item shapes) and to what JSON gives back as given, since a record is read whole:
// another shape, or a leaf spelled otherwise anywhere in it, goes whole, and the holder is read as keeping none.
type RecordKind = "step" | "action" | "part" | "trajectory";
// The action definitions a rendered local shell or web search action is held to, beside the record kinds.
type ValidatedKind = RecordKind | "local_shell_call" | "web_search_call";

// Ajv over the reader's two schemas.
const AJV = new Ajv2020({
  allErrors: false,
  strict: true,
  strictRequired: false,
  discriminator: true,
})
  .addSchema(rollout, "rollout")
  .addSchema(extension, "extension");
// The validators over this fixed roster, compiled once at load.
const VALIDATORS: Readonly<Record<ValidatedKind, ValidateFunction>> = {
  step: AJV.compile({ $ref: "extension#/$defs/step" }),
  action: AJV.compile({ $ref: "extension#/$defs/action" }),
  part: AJV.compile({ $ref: "extension#/$defs/part" }),
  trajectory: AJV.compile({ $ref: "extension#/$defs/trajectory" }),
  local_shell_call: AJV.compile({ $ref: "rollout#/$defs/localShellAction" }),
  web_search_call: AJV.compile({ $ref: "rollout#/$defs/webSearchAction" }),
};

// What answers a call item, or what an output answers: the pairing and a string call id, none otherwise.
function pairKeyOf(item: JsonObject): { kind: string; id: string } | undefined {
  const kind = PAIR_BY_KIND[String(item.type)];

  return kind !== undefined && typeof item.call_id === "string"
    ? { kind, id: item.call_id }
    : undefined;
}

type Owner = { readonly extensions?: Record<string, unknown> } | undefined;

/** A validator's verdict over one value, its errors taken at the call: Ajv keeps a call's errors on the function until its next call, so nothing reads them from the function later. */
interface Verdict {
  readonly valid: boolean;
  readonly errors: readonly ErrorObject[];
}

function shaped(kind: ValidatedKind, value: unknown): Verdict {
  const validate = VALIDATORS[kind];
  const valid = validate(value) === true;

  return { valid, errors: validate.errors ?? [] };
}

function recordShaped(kind: RecordKind, value: unknown): boolean {
  return shaped(kind, value).valid && spelledDeep(value);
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

// The thread's one environment is the workspace the fixture is written for (the cwd it resumes under): an empty
// list, a second entry, a key no line has, and a cwd other than WORKSPACE go by their paths, its extensions by
// namespace.
function environmentPaths(environments: readonly EnvironmentDefinition[] | undefined): string[] {
  if (environments === undefined) return [];
  if (environments.length === 0) return ["environments"];

  return environments.flatMap((environment, index) => {
    const at = spell("", "environments", index);
    if (index > 0) return [at];

    return [
      ...keysOutside(environment, ["cwd", "extensions"], at),
      ...otherNamespaces(environment, at),
      ...(environment.cwd !== undefined && environment.cwd !== WORKSPACE ? [spell(at, "cwd")] : []),
    ];
  });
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

// A timestamp Codex could have stamped on a rollout line: an RFC 3339 date-time (the repository's parser, a leap
// second included) whose UTC year the file name's four digits spell, at or after the instant its resume reads
// back (1969-09-26T12:49:58.772Z; a count before 2020 is taken as seconds).
function stamped(text: string): boolean {
  const parsed = parseTimestamp(text);
  const instant = instantOf(text);
  if (parsed === undefined || instant === undefined) return false;

  const year = new Date(parsed.seconds * 1000).getUTCFullYear();

  return year >= 0 && year <= 9999 && instant >= -8334601228;
}

// A step's record fits its kind: a compaction keeps its compacted line and nothing else; a usage record rides on
// a response's record alone; a person's or the harness's step keeps one message, or one harness item (BARE_KINDS)
// on the harness's step with no content (the reader gives that item a bare step of the harness's); the model's
// its messages, reasoning, calls, and the kinds carried with no part.
// Every line it keeps is one Codex stamped (the reader read it from Codex's own file).
function stepRecordFits(step: Step, record: StepExtension | CompactionExtension): boolean {
  const compaction = step.compaction !== undefined && step.source === "system";
  if (compaction !== "compacted" in record) return false;
  if ("compacted" in record) return stamped(record.compacted.line.timestamp);
  if (step.source !== "agent" && record.usage !== undefined) return false;
  const lines = [
    ...record.items.map((kept) => kept.line),
    ...(record.usage ? [record.usage.line] : []),
  ];
  if (lines.some((line) => !stamped(line.timestamp))) return false;

  const kinds = record.items.map((kept) => kept.item.type);
  if (step.source === "agent") {
    return (
      kinds.every((kind) => RESPONSE_ITEM_KINDS.includes(kind)) &&
      !record.items.some(({ item }, k) => unpairedSearchOutput(record.items, item, k))
    );
  }
  if (kinds.length !== 1) return false;
  if (kinds[0] === "message") return true;

  return BARE_KINDS.includes(kinds[0]) && step.source === "system";
}

// A tool search output the harness ran (not the provider's server execution) is paired with its call by a call
// id an earlier tool search call of the step carries, as Codex pairs them; one with a call id and no such call
// the reader refuses, so a record holding one is not the reader's.
function pairedSearchOutput(items: readonly KeptItem[], k: number): boolean {
  const item = items[k]?.item;
  if (item?.type !== "tool_search_output" || item.execution === "server") return false;

  const key = pairKeyOf(item);

  return (
    key !== undefined &&
    items.slice(0, k).some((own) => {
      const call = pairKeyOf(own.item);

      return own.item.type === "tool_search_call" && call?.id === key.id;
    })
  );
}

function unpairedSearchOutput(items: readonly KeptItem[], item: JsonObject, k: number): boolean {
  if (item.type !== "tool_search_output" || item.execution === "server") return false;

  return pairKeyOf(item) !== undefined && !pairedSearchOutput(items, k);
}

// A kept harness item (BARE_KINDS) beside content the drops leave would be written beside a developer message and
// read back as a step of its own, so the record goes, judged on the surviving parts.
function bareBesideContent(step: Step, survivors: readonly ContentPart[]): boolean {
  const items = keptItemsOf(step);

  return items.length === 1 && BARE_KINDS.includes(items[0]?.item.type) && survivors.length > 0;
}

// A step without its verbatim record, as the rules read it once the record is refused whole.
function withoutRecord(step: Step): Step {
  const rest =
    step.extensions === undefined ? {} : omit(step.extensions, [VERBATIM_EXTENSION_NAMESPACE]);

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

// A call's record stands where it names the kept call item it renders from, its retained output is what Codex
// pairs with the call (of its pairing, under its call id; a call Codex pairs nothing with pairs with no output,
// which the arguments rules name by path), and its output line is one Codex stamped; a record not the reader's
// goes whole, as does one naming an item an earlier standing record named, which would write the item twice.
function callRecordPaths(action: Action, step: Step, at: string): string[] {
  const index = recordOf<ActionExtension>(action, "action")?.item;
  if (index === undefined) return [];

  const kept = keptItemsOf(step);
  const actions = step.actions ?? [];
  const stands = (own: Action): number | undefined => {
    const record = recordOf<ActionExtension>(own, "action");
    const call = record === undefined ? undefined : kept[record.item]?.item;
    if (record === undefined || call === undefined || !isCallKind(call.type)) return undefined;

    const output = record.output;
    const key = pairKeyOf(call);
    const answer = output === undefined ? undefined : pairKeyOf(output.item);
    const pairs =
      output === undefined ||
      key === undefined ||
      (answer !== undefined && answer.kind === key.kind && answer.id === key.id);
    if (!pairs || (output !== undefined && !stamped(output.line.timestamp))) return undefined;

    return record.item;
  };
  const repeated = actions.slice(0, actions.indexOf(action)).some((own) => stands(own) === index);

  return stands(action) !== undefined && !repeated
    ? []
    : [spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE)];
}

// A part's record less its index: the record without it, gone when the index was all of it.
function unindexed(part: ContentPart): ContentPart {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = part.extensions ?? {};
  const record = omit((own ?? {}) as PartExtension, ["item"]);
  const kept =
    Object.keys(record).length === 0
      ? others
      : { ...others, [VERBATIM_EXTENSION_NAMESPACE]: record };

  return { ...part, extensions: Object.keys(kept).length === 0 ? undefined : kept } as ContentPart;
}

// The plan's assignments on a step's kept parts and standing calls, read again after each index that goes until
// they settle (GAPS `atif-fields`): a part's index is its item's position in the plan, else it goes by its
// path; a kept item no slot expresses goes by its path, and every index naming a kept item after it goes first
// (the list shifts), a call's record whole.

function assignmentPaths(
  step: Step,
  judged: readonly (readonly [ContentPart, number])[],
  standing: readonly number[],
  at: string,
): Assigned {
  const items = keptItemsOf(step);
  const actions = step.actions ?? [];
  const content = step.content ?? [];
  const parts = judged.map(([part]) => part);
  const origin = new Map<ContentPart, number>(judged);
  const misplaced = new Set<number>();
  const shifted = new Set<number>();
  let current = [...parts];
  let calls = standing.map((j) => actions[j] as Action);
  for (;;) {
    const slots = planSlots({
      ...step,
      content: itemParts({ ...step, actions: calls }, current),
      actions: calls,
    });
    const expressed = expressedIn(slots);
    const { fresh, freshCalls } = goingNext(slots, items.length, current, calls, expressed);
    if (fresh.size === 0 && freshCalls.size === 0) {
      return settledAssignments(at, items.length, expressed, misplaced, shifted);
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

// What goes on one reading of the plan (the smallest set): the first misplaced index alone, and, behind a kept
// item left unexpressed before an expressed one, every index and call record naming an item past it (the shift).
function goingNext(
  slots: StepSlots<Action, MessagePart>,
  kept: number,
  current: readonly ContentPart[],
  calls: readonly Action[],
  expressed: ReadonlySet<number>,
): { readonly fresh: Set<ContentPart>; readonly freshCalls: Set<number> } {
  const fresh = new Set(misplacedIn(slots.items, kept).slice(0, 1));
  const freshCalls = new Set<number>();
  const blocking = Array.from({ length: kept }, (_item, k) => k).find(
    (k) => !expressed.has(k) && [...expressed].some((index) => index > k),
  );
  if (blocking === undefined) return { fresh, freshCalls };

  for (const part of current) {
    const index = recordOf<PartExtension>(part, "part")?.item;
    if (index !== undefined && index > blocking) fresh.add(part);
  }
  for (const [j, call] of calls.entries()) {
    const index = recordOf<ActionExtension>(call, "action")?.item;
    if (index !== undefined && index > blocking) freshCalls.add(j);
  }

  return { fresh, freshCalls };
}

/** What the assignments name: the paths, the records taken whole, and the calls whose record the shift took. */
interface Assigned {
  readonly paths: string[];
  readonly whole: string[];
  readonly shifted: number[];
}

// The paths once the plan settles: each misplaced index, each shifted call's record whole, and each kept item no
// slot expresses by its path; every kept item unexpressed, the record goes whole (the emptied list would leave a
// record without its items).
function settledAssignments(
  at: string,
  kept: number,
  expressed: ReadonlySet<number>,
  misplaced: ReadonlySet<number>,
  shifted: ReadonlySet<number>,
): Assigned {
  const record = (...keys: FieldKey[]) =>
    spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE, ...keys);
  const indexes = [...misplaced].map((index) =>
    spell(`${at}.content[${index}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE, "item"),
  );
  const whole = [...shifted].map((j) =>
    spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE),
  );
  const own = { shifted: [...shifted] };
  if (kept > 0 && expressed.size === 0) {
    return { ...own, paths: indexes, whole: [...whole, record()] };
  }

  const unexpressed = Array.from({ length: kept }, (_item, k) => k).filter(
    (k) => !expressed.has(k),
  );

  return { ...own, paths: [...indexes, ...unexpressed.map((k) => record("items", k))], whole };
}

// A part without its verbatim record, as the rules read one whose record is not the reader's.
function withoutPartRecord(part: ContentPart): ContentPart {
  const rest =
    part.extensions === undefined ? {} : omit(part.extensions, [VERBATIM_EXTENSION_NAMESPACE]);

  return { ...part, extensions: Object.keys(rest).length === 0 ? undefined : rest } as ContentPart;
}

// An action without its verbatim record, as the writer renders a call whose record went.
function unrecordedCall(action: Action): Action {
  const rest =
    action.extensions === undefined ? {} : omit(action.extensions, [VERBATIM_EXTENSION_NAMESPACE]);

  return { ...action, extensions: Object.keys(rest).length === 0 ? undefined : rest };
}

// The parts of a plan whose index is not the position of the item the plan writes them into.
function misplacedIn(items: readonly ItemSlot<Action, MessagePart>[], kept: number): ContentPart[] {
  return items.flatMap((slot, position) => {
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

// The kept items a plan's slots express, a carried output among the outputs included.
function expressedIn(slots: StepSlots<Action, MessagePart>): Set<number> {
  return new Set(
    [...slots.items, ...slots.carried].flatMap((slot) =>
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

// The flag on a call whose output is none: a true has no failure to say it, a false is no mark either.
function erroredFlagPaths(action: Action, at: string): string[] {
  return action.errored === undefined ? [] : [`${at}.errored`];
}

// The kept call item an action renders from, when it names one.
function retainedItem(action: Action, step: Step): KeptItem | undefined {
  const index = recordOf<ActionExtension>(action, "action")?.item;

  return index === undefined ? undefined : keptItemsOf(step)[index];
}

// The kind of the kept call item an action renders from, when it names one.
function retainedKind(action: Action, step: Step): unknown {
  return retainedItem(action, step)?.item.type;
}

// Whether every key and leaf of a value is spelled as JSON gives it back.
function spelledThroughout(value: unknown): boolean {
  if (isJsonObject(value)) {
    return Object.entries(value).every(
      ([key, inner]) => spelledLeaf(key) && spelledThroughout(inner),
    );
  }
  if (Array.isArray(value)) return value.every(spelledThroughout);

  return spelledLeaf(value);
}

// Whether a rendered action object is one Codex reads by the item kind's own definition, and every leaf is
// spelled as JSON gives it back (the writer's actionFault).
function actionFits(kind: "local_shell_call" | "web_search_call", action: unknown): boolean {
  return shaped(kind, action).valid && spelledThroughout(action);
}

// Why a retained call's output has no line of its own kind: a web search has no output item, and a local shell
// call Codex wrote with a null call_id pairs with none.
function outputUnwritable(action: Action, step: Step): boolean {
  const kept = retainedItem(action, step)?.item;

  return (
    kept?.type === "web_search_call" || (kept?.type === "local_shell_call" && kept.call_id === null)
  );
}

// A call retained from a custom_tool_call item carries its input alone.
function retainedCustom(action: Action, step: Step): boolean {
  return retainedKind(action, step) === "custom_tool_call";
}

// A call retained from a web_search_call item: no output item, an action naming its type or none.
function retainedWebSearch(action: Action, step: Step): boolean {
  return retainedKind(action, step) === "web_search_call";
}

// Whether a retained call's written item id is another holder's (IdCensus): an edited id any retained holder or
// a second edited action carries, or an unedited one another retained holder carries first in document order.
function writtenIdTaken(action: Action, kept: JsonObject, holder: string, ids: IdCensus): boolean {
  if (!idFromAction(kept)) return false;

  const id = action.action_id;
  if (id !== kept.id) return (ids.retained.get(id) ?? 0) > 0 || (ids.edited.get(id) ?? 0) > 1;

  return (ids.retained.get(id) ?? 0) > 1 && ids.first.get(id) !== holder;
}

// A retained local shell or web search call goes whole under another name than its kind's (no field holds a
// name), under an action id another holder of the document carries where the id is written from the action (a
// retained id, or a second edited action's), and a local shell call under arguments that are no exec action
// Codex reads, since the item cannot stand without one.
function kindCallGone(
  action: Action,
  step: Step,
  position: number,
  ids: IdCensus,
): string | undefined {
  const kind = retainedKind(action, step);
  const kept = retainedItem(action, step)?.item;
  if (kept === undefined || (kind !== "local_shell_call" && kind !== "web_search_call")) {
    return undefined;
  }
  if (action.name !== CALL_NAME_BY_KIND[kind]) return "fixed name";

  const index = recordOf<ActionExtension>(action, "action")?.item;
  if (writtenIdTaken(action, kept, `${position}:${index}`, ids)) return "duplicate id";

  return kind === "local_shell_call" && !actionFits(kind, action.arguments)
    ? "exec action"
    : undefined;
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
// stand without them), when a retained-call rule takes it (a retained custom call with no string input, a
// retained local shell or web search call under another name, a taken id or no exec action; `retainedRules`
// turns these off for the shift's reading), or when it sits out of the order the reader gives the calls back in:
// the markers' calls in content order, then the calls no part names, which the writer lays after the content.
function callFates(step: Step, position: number, ids: IdCensus, retainedRules = true): CallFates {
  const actions = step.actions ?? [];
  const calls = new Map<number, string>();
  const whole = (action: Action): string | undefined => {
    if (![action.action_id, action.name].every(spelledLeaf)) return "spelling";
    if (retainedRules && customInputGone(action, step)) return "custom input";

    return retainedRules ? kindCallGone(action, step, position, ids) : undefined;
  };
  const named = firstMarkers(step).map((entry) => entry.call);
  const marked = new Set(named);
  const unmarked = actions.flatMap((_action, call) => (marked.has(call) ? [] : [call]));
  let last = -1;
  for (const call of [...named, ...unmarked]) {
    const reason = whole(actions[call] as Action);
    if (reason !== undefined) calls.set(call, reason);
    else if (call < last) calls.set(call, "order");
    else last = call;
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
  // The output of a tool search the harness ran, paired with its call, ends the response as a call's output does.
  const items = keptItemsOf(step);
  const searched = items.some((_kept, k) => pairedSearchOutput(items, k));

  return !counted && entry.answered.length === 0 && !searched;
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
// The opening of each block the reader derives a mark from, by the mark's kind (the reader's own table).
const OPENING_OF: Readonly<Record<string, string>> = {
  skills_instructions: "<skills_instructions>",
  permissions_instructions: "<permissions instructions>",
  tools: "<tools>",
  agents_md: AGENTS_HEADING,
  environment_context: "<environment_context>",
  multi_agent_role: "<multi_agent_role>",
  multi_agent_mode: "<multi_agent_mode>",
};
const BLOCK_OPENINGS = Object.values(OPENING_OF);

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

// Whether a text opens the block `kind` names, as the reader reads one: its opening, the AGENTS.md block by its
// whole heading form.
function opensAs(text: string, kind: string): boolean {
  const opening = OPENING_OF[kind];
  if (opening === undefined) return false;

  return opening === AGENTS_HEADING ? isAgentsBlock(text) : text.startsWith(opening);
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

  const inputs = inputTexts({ ...step, content: itemParts(step, survivors) });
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
  left: readonly (readonly [ContentPart, number])[],
  baseText: string | undefined,
  at: string,
): string[] {
  if (step.source === "agent" || baseText === undefined) return [];

  const inputs = inputTexts({
    ...step,
    content: itemParts(
      step,
      left.map(([part]) => part),
    ),
  });

  return left.flatMap(([part, index]) =>
    part.type === "text" && !marked(part) && derivable(step, part, inputs) && part.text === baseText
      ? [`${at}.content[${index}]`]
      : [],
  );
}

// The survivors with the content position each stands at: they stand in content order, and a part is judged by
// its position, never by identity (an edit may place one part object twice).
function survivorPositions(
  content: readonly ContentPart[],
  survivors: readonly ContentPart[],
): (readonly [ContentPart, number])[] {
  let next = 0;

  return content.flatMap((part, index): (readonly [ContentPart, number])[] => {
    if (survivors[next] !== part) return [];

    next += 1;

    return [[part, index]];
  });
}

// The parts as the plan takes them (ItemPart): each marker with the action it names among the step's, as the walk
// pairs them; the plan reads no image's bytes, so an image stands as given. A part the plan has no item for
// never reaches here, since the part rules named it first.
function itemParts(step: Step, parts: readonly ContentPart[]): ItemPart<Action, MessagePart>[] {
  return parts.map((part) => {
    if (part.type === "data")
      throw new Error("a data part has no item, which the rules name first");
    if (part.type !== "action") return part;

    const action = (step.actions ?? []).find((own) => own.action_id === part.action_id);
    if (action === undefined) throw new Error(`a marker names no action: ${part.action_id}`);

    return { ...part, action };
  });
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
// the text is the base text the file carries, another block's when the text opens that block (opensAs).
function markGivenBack(
  step: Step,
  part: ContentPart,
  text: string | undefined,
  inputs: ReadonlySet<ContentPart>,
): boolean {
  const kind = injectedKindOf(part);
  if (kind === undefined || part.type !== "text" || !derivable(step, part, inputs)) return false;
  if (kind === BASE_INSTRUCTIONS) return part.text === text;

  return opensAs(part.text, kind);
}

// A part as the drop of its mark leaves it: its record without the mark, gone when the mark was all of it.
function unmarked(part: ContentPart): ContentPart {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = part.extensions ?? {};
  const record = omit((own ?? {}) as PartExtension, ["injected"]);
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

// The keys of a local shell call's action the reader reads into the arguments, and a web search's by its type
// (the records' LOCAL_SHELL_ACTION_KEYS and WEB_SEARCH_KEYS_BY_TYPE).
const LOCAL_SHELL_KEYS = ["type", "command", "timeout_ms", "working_directory", "env", "user"];
const WEB_SEARCH_KEYS: Readonly<Record<string, readonly string[]>> = {
  search: ["type", "query", "queries"],
  open_page: ["type", "url"],
  find_in_page: ["type", "url", "pattern"],
};

// The argument keys a retained call kind carries: a custom call its input, a local shell call its exec keys, a
// web search the keys of its action's variant (its type alone past the three); none for another kind.
function declaredArgumentKeys(action: Action, step: Step): readonly string[] | undefined {
  const kind = retainedKind(action, step);
  if (kind === "custom_tool_call") return ["input"];
  if (kind === "local_shell_call") return LOCAL_SHELL_KEYS;
  if (kind !== "web_search_call") return undefined;

  return WEB_SEARCH_KEYS[String(action.arguments?.type)] ?? ["type"];
}

// The arguments a kept call kind can carry: the keys it declares, each other key going by its path; a web
// search's as the action Codex reads, or none; and an output where the kind writes one (outputUnwritable).
function kindArgumentPaths(action: Action, step: Step, at: string): string[] {
  const declared = declaredArgumentKeys(action, step);
  if (declared === undefined) return [];

  const undeclared = Object.keys(action.arguments ?? {})
    .filter((key) => !declared.includes(key))
    .map((key) => spell(at, "arguments", key));
  const unfit =
    retainedWebSearch(action, step) &&
    action.arguments !== undefined &&
    !actionFits("web_search_call", action.arguments);
  const output = outputUnwritable(action, step) && action.output !== undefined;

  return [
    ...undeclared,
    ...(unfit ? [`${at}.arguments`] : []),
    ...(output ? [`${at}.output`] : []),
  ];
}

// An action's paths: its refused keys and namespaces, its record not of the shape, an empty arguments object
// (the call item's text for none), an end with no output line to carry it (no output part survives), its custom
// arguments past the input, its flag against the surviving output, and its output parts' own.
function expectedActionPaths(action: Action, step: Step, at: string, blobs: Blobs): string[] {
  const empty =
    action.arguments !== undefined && Object.keys(action.arguments).length === 0
      ? [`${at}.arguments`]
      : [];
  // An output the kind cannot write goes whole (kindArgumentPaths), its parts not judged, and nothing answers
  // the call.
  const outputStands = !outputUnwritable(action, step);
  const answered = outputStands && answersCall(action, survivingOutput(action, step, at, blobs));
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
    ...kindArgumentPaths(action, step, at),
    ...empty,
    ...end,
    ...recordOutput,
    ...(outputStands ? erroredPaths(action, step, at, blobs) : erroredFlagPaths(action, at)),
    ...(outputStands ? (action.output ?? []) : []).flatMap((part, m) =>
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

// A person's or the harness's step: its actions with their markers, its model, metrics, and stop reason, refused whole.
function expectedTurnPaths(step: Step, at: string): string[] {
  const markers = (step.content ?? []).flatMap((part, j) =>
    part.type === "action" ? [`${at}.content[${j}]`] : [],
  );

  return [
    ...(step.actions === undefined ? [] : [`${at}.actions`, ...markers]),
    ...(["model", "metrics", "stop_reason"] as const)
      .filter((key) => step[key] !== undefined)
      .map((key) => `${at}.${key}`),
  ];
}

// The words the writer spells on a response's last item, the model's own statement of the boundary: ATIF's words
// the table pairs with a Responses item status (completed on a message, completed on a call as `tools`, incomplete
// with its reason as `max_tokens` or `refused`), and an item status given as the word (in_progress, incomplete)
// where it reads back as itself; `completed` on a call reads back as `tools`, and no status spells `tools` on a
// message.
const SPELLED_ON_MESSAGE: readonly string[] = [
  "completed",
  "max_tokens",
  "refused",
  "in_progress",
  "incomplete",
];
const SPELLED_ON_CALL: readonly string[] = [
  "tools",
  "max_tokens",
  "refused",
  "in_progress",
  "incomplete",
];

// A response's stop reason, judged like its times on the document the other paths leave: the last item the plan
// writes carries no status (a reasoning item), or the word is none the writer spells on that item.
function stopReasonPaths(left: AtifTrajectory, kept: readonly number[], blobs: Blobs): string[] {
  const steps = rootTrajectory(left).steps;

  return kept.flatMap((position, index) => {
    const step = steps[index];
    if (step?.source !== "agent" || step.stop_reason === undefined) return [];

    const last = planItems(admittedStep(step, blobs)).items.at(-1);
    let spelled: readonly string[] = [];
    if (last?.kind === "call") spelled = SPELLED_ON_CALL;
    else if (last?.kind === "message") spelled = SPELLED_ON_MESSAGE;

    return spelled.includes(step.stop_reason) ? [] : [`steps[${position}].stop_reason`];
  });
}

// The written file read back, the way `to` writes the document the other paths leave and `from` reads it: the
// headers the next file would say, the status and error from the kept end event or the derivation, the rollups
// counted over the steps as the file gives them back. A measurement, never a prediction, so the walk's own
// reading is held to the real file. A document the writer cannot take at all (no model to name) measures nothing.
async function readBackDocument(
  left: AtifTrajectory,
  blobs: Blobs,
): Promise<AtifTrajectory | undefined> {
  const root = rootTrajectory(left);
  // The header's and the session records' derived fields go before the write: the writer judges them, and the
  // model judges them apart (derivedMismatches, sessionMismatches) once it knows what the file gives back.
  const bare = {
    ...left,
    sessions: left.sessions.map((record) => ({
      ...record,
      session: omit(record.session, SESSION_DERIVED),
    })),
    trajectories: left.trajectories.map((entry) =>
      entry === root
        ? { ...entry, trajectory: omit(entry.trajectory, [...DERIVED_HEADER, "error"]) }
        : entry,
    ),
  };

  return withHome(async (home) => {
    try {
      const files = await write({ trajectory: bare, blobs }, PROFILE, placedAt(home, WORKSPACE));
      const back = await read(files.paths[0] as string);

      return hydrate(back.trajectory);
    } catch (error) {
      if (error instanceof UnwritableDocumentError) return undefined;
      throw error;
    }
  });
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
function lineEnds(reduced: Step, blobs: Blobs): LineEnds {
  const plan = planItems(admittedStep(reduced, blobs));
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
      ...(["content", "actions", "metrics", "stop_reason", "model"] as const)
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
function expectedStepPaths(
  step: Step,
  position: number,
  blobs: Blobs,
  ids: IdCensus,
): StepExpectation {
  const at = `steps[${position}]`;
  const own = [...refusedKeys(step, "step", at), ...otherNamespaces(step, at)];
  if (step.compaction !== undefined && step.source === "system") {
    return expectedCheckpointPaths(step, own, at);
  }

  const callsGo = step.source !== "agent" && step.actions !== undefined;
  const fates: CallFates = callsGo
    ? { calls: new Map(), markers: new Set() }
    : callFates(step, position, ids);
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

// The document's own records: every extension on the header, and every extension record but the one the writer
// reads.
function expectedDocumentPaths(document: AtifTrajectory, rootId: string): string[] {
  const namespaces = Object.keys(document.meta.extensions ?? {});
  // An empty extensions map on the header is refused by its path, as everywhere (the shared law).
  const header =
    document.meta.extensions !== undefined && namespaces.length === 0
      ? ["meta.extensions"]
      : namespaces.map((namespace) => fieldPath("meta", "extensions", namespace));
  // The session records: the root's fields no field of the rollout holds, every other record whole.
  const sessions = sessionFieldPaths(document);
  const read = keptRecordIndex(document, rootId);
  const records = document.extensions.flatMap((_record, index) =>
    index === read ? [] : [`extensions[${index}]`],
  );

  return [...header, ...sessions, ...records];
}

// The agent's model: whole when nothing in it has a field; its name when the document writes no line that names
// it (session_meta carries the provider alone); its provider when it is empty; and its refused keys. A key the
// encoding would not give back is the leaf walk's (encodingPaths), as in the walk.
function expectedAgentModelPaths(model: object | undefined, modelLine: boolean): string[] {
  if (model === undefined) return [];
  if (wholeWhenAllRefused(model, AGENT_MODEL_KEPT)) return ["agent.model"];

  const { name, provider } = model as { name?: unknown; provider?: unknown };

  return [
    ...(!modelLine && name !== undefined ? ["agent.model.name"] : []),
    ...(provider === "" ? ["agent.model.provider"] : []),
    ...refusedKeys(model, "agent.model", "agent.model"),
    ...otherNamespaces(model as Owner, "agent.model"),
  ];
}

// The candidates for a step's first line's time in the writer's order, each with where it comes from: the first
// item's own time (a call's action start, the action by id), the step's start, an end alone (a one-line step's);
// a kept line's own stands (the walk refused a record with a line Codex could not have stamped), and the write
// instant always names the file, so the list ends there.
function startCandidates(
  step: Step,
  blobs: Blobs,
): { readonly time: string; readonly field: string; readonly action?: string }[] {
  const checkpoint = step.compaction !== undefined && step.source === "system";
  const first = checkpoint ? undefined : planItems(admittedStep(step, blobs)).items[0];
  const out: { time: string; field: string; action?: string }[] = [];
  if (first?.kind === "call" && first.action.start_time !== undefined) {
    out.push({
      time: first.action.start_time,
      field: "start_time",
      action: first.action.action_id,
    });
  }
  if (step.start_time !== undefined) out.push({ time: step.start_time, field: "start_time" });
  const count = checkpoint ? 1 : lineEnds(step, blobs).count;
  if (count === 1 && step.end_time !== undefined) {
    out.push({ time: step.end_time, field: "end_time" });
  }

  return out;
}

// The thread's start is the trajectory's, else the first surviving step's first line's time, the first of its
// candidates that stands (`left`, the document the drops leave, whose first step sits at `first` on the document
// given, `root`): the file is named by its UTC day with a four-digit year, and Codex reads it back on resume,
// which fails before 1969-09-26T12:49:58.772Z (a count before 2020 read as seconds); a start that fails either, a
// text that is no date-time included, goes by its path, and every candidate before the one that stands by its
// own field, an action's at its place on the document given.
function unnameableStart(
  root: TrajectoryWithSteps,
  left: TrajectoryWithSteps,
  first: number | undefined,
  blobs: Blobs,
): string[] {
  const own = root.trajectory.start_time;
  const ownGoes = own !== undefined && !stamped(own);
  const paths = ownGoes ? ["start_time"] : [];
  const step = left.steps[0];
  const given = first === undefined ? undefined : root.steps[first];
  if ((own === undefined || ownGoes) && step !== undefined && first !== undefined) {
    for (const candidate of startCandidates(step, blobs)) {
      if (stamped(candidate.time)) break;

      const at =
        candidate.action === undefined
          ? candidate.field
          : `actions[${(given?.actions ?? []).findIndex((action) => action.action_id === candidate.action)}].${candidate.field}`;
      paths.push(`steps[${first}].${at}`);
    }
  }

  return paths;
}

// A name's two ids as Codex parses them (any UUID spelling, either case), the rollout's the thread's where the
// name carries one id; nothing for a name off the grammar.
function namedIds(
  name: string,
): { readonly threadId: string; readonly rolloutId: string } | undefined {
  const groups = ROLLOUT_NAME.exec(name)?.groups;
  const threadId = groups?.id === undefined ? undefined : uuidSpelled(groups.id);
  const rolloutId = groups?.rollout === undefined ? threadId : uuidSpelled(groups.rollout);
  if (threadId === undefined || rolloutId === undefined) return undefined;

  return { threadId, rolloutId };
}

// The rollout id a kept name carries once under the trajectory's thread id as the segment at `position`: its own
// under the thread it was recorded for, the thread's where the name carries one id, and under a renamed thread the
// thread's id counted up by the position, as the writer derives it so a copy shares no rollout id with its original
// and keeps its files' order under one second.
function renamedRolloutId(
  document: AtifTrajectory,
  file: string,
  position: number,
): string | undefined {
  const ids = namedIds(file);
  if (ids === undefined) return undefined;

  const thread = threadIdOf(rootTrajectory(document).trajectory_id);
  if (ids.rolloutId === ids.threadId) return thread;

  return ids.threadId === thread ? ids.rolloutId : countedUp(thread, position);
}

// A UUID counted up by `position` as a 128-bit number, spelled back in the hyphenated form: the model's own count,
// so the writer's successor id is checked and not restated.
function countedUp(uuid: string, position: number): string {
  const hex = (BigInt(`0x${uuid.replaceAll("-", "")}`) + BigInt(position))
    .toString(16)
    .padStart(32, "0")
    .slice(-32);

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

// Whether a lineage's headers are as the reader gives them: every one the leaf's thread (a fork's base is not
// followed), every one paginated (the one mode Codex follows a base under), and each ordinal past the one before
// it, as a successor takes the first ordinal not retained.
function headersAgree(headers: readonly SessionMetaLine[]): boolean {
  const thread = uuidSpelled(headers.at(-1)?.payload.id ?? "");

  return headers.every(
    (header, k) =>
      uuidSpelled(header.payload.id) === thread &&
      header.payload.history_mode === "paginated" &&
      (k === 0 || header.ordinal > (headers[k - 1]?.ordinal ?? 0)),
  );
}

// Why the kept lineage is none the reader wrote: a history_base with no ancestors or ancestors under none, a
// header of the lineage not paginated (the one mode Codex follows a base under), an ancestor's name the writer
// does not keep (keptNameFaulty), not after the file before it, or carrying a rollout id already named.
function lineageWhole(document: AtifTrajectory, data: TrajectoryExtension): boolean {
  const { ancestors, meta } = data.rollout;
  const headers = [...(ancestors ?? []).map((ancestor) => ancestor.meta), meta];
  // The oldest header names no base and every later one names one, as the reader gives them.
  if (headers.some((header, k) => (header.payload.history_base === undefined) !== (k === 0))) {
    return true;
  }
  if (ancestors === undefined) return false;
  if (!headersAgree(headers)) return true;

  const seen: string[] = [];
  let previous: string | undefined;
  for (const [k, ancestor] of ancestors.entries()) {
    if (keptNameFaulty(document, data, ancestor.file)) return true;
    if (previous !== undefined && !namedAfter(document, previous, k - 1, ancestor.file, k)) {
      return true;
    }

    const id = renamedRolloutId(document, ancestor.file, k);
    if (id !== undefined && seen.includes(id)) return true;
    if (id !== undefined) seen.push(id);
    previous = ancestor.file;
  }

  return false;
}

// The kept rollout record, as the writer reads it: one of the reader's shape (the schema, the lineage as the
// reader gives it), else whole; a name whose stamp Codex cannot parse goes by its path.
function keptRecordPaths(document: AtifTrajectory, index: number): string[] {
  if (index === -1) return [];

  const data = keptRecordOf(document, index);
  if (data === undefined || lineageWhole(document, data)) return [`extensions[${index}]`];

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
  if (data === undefined) return [];

  const part = basePartOf(survivors);
  const mirror = root.trajectory.agent.system_instructions;
  if (part?.type === "text" || (mirror !== undefined && spelledLeaf(mirror))) return [];

  return headerFieldPaths(data, index, "base_instructions");
}

// The path of `field` on each header of the kept lineage that carries it, the leaf's then each ancestor's: the
// writer settles every header's provider and base instructions from the trajectory alike.
function headerFieldPaths(data: TrajectoryExtension, index: number, field: string): string[] {
  const rollout: readonly (string | number)[] = [
    "extensions",
    index,
    "extension",
    "data",
    "rollout",
  ];
  const headers: (readonly [SessionMetaLine, readonly (string | number)[]])[] = [
    [data.rollout.meta, [...rollout, "meta"]],
    ...(data.rollout.ancestors ?? []).map(
      (ancestor, k) => [ancestor.meta, [...rollout, "ancestors", k, "meta"]] as const,
    ),
  ];

  return headers.flatMap(([header, keys]) =>
    (header.payload as unknown as Record<string, unknown>)[field] === undefined
      ? []
      : [fieldPath(...keys, "payload", field)],
  );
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
  if (data === undefined) return [];

  const gone = underAny("agent.model.provider", paths) || paths.includes("agent.model.provider");
  if (!gone && root.trajectory.agent.model?.provider !== undefined) return [];

  return headerFieldPaths(data, index, "model_provider");
}

// A usage record carries the ids of the turn active at its place: a kept context usage line that no turn context
// precedes in the plan (the empty turns gone) goes by its path, unless a compaction's own turn context gives it
// its ids (turnedByCompaction); a kept step's own always has one (the plan opens a turn before a counted step
// outside every turn, and displaces a step whose first kept line the lines before it passed).
function usageBeforeTurnPaths(
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  body: ReturnType<typeof plannedBody>,
  paths: readonly string[],
): string[] {
  if (record === undefined) return [];

  const out: string[] = [];
  const byCompaction = turnedByCompaction(body, compactionIdOf);
  let turned = false;
  for (const line of body.plan.lines) {
    turned ||=
      line.kind === "turn_context" ||
      (line.kind === "context" && line.line.type === "turn_context");
    if (turned || line.kind !== "context" || line.line.type !== "token_usage_record") continue;

    const j = body.lines[line.index] ?? line.index;
    if (byCompaction.has(j)) continue;

    const at = `extensions[${record.index}].extension.data.rollout.lines[${j}]`;
    if (!underAny(at, paths)) out.push(at);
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

// Whether a retained name is one the writer does not keep: off the grammar, a compressed file's, naming a thread
// that is neither the trajectory's nor the recorded one, or stamped with no calendar time.
function keptNameFaulty(
  document: AtifTrajectory,
  kept: TrajectoryExtension,
  file: string,
): boolean {
  const groups = ROLLOUT_NAME.exec(file)?.groups;
  const ids = namedIds(file);
  if (groups?.stamp === undefined || groups.zst !== undefined || ids === undefined) return true;

  const threads = [
    threadIdOf(rootTrajectory(document).trajectory_id),
    uuidSpelled(kept.rollout.meta.payload.id),
  ];
  if (!threads.includes(ids.threadId)) return true;

  const parts = groups.stamp.split(/[-T]/).map(Number);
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

  return !same;
}

// Whether `file`, the segment at `at`, sorts after `before`, the segment at `beforeAt`, as Codex orders a thread's
// rollouts once written: the stamp, then the rollout id each carries under the trajectory's thread (renamedRolloutId).
function namedAfter(
  document: AtifTrajectory,
  before: string,
  beforeAt: number,
  file: string,
  at: number,
): boolean {
  const key = (name: string, position: number): string => {
    const groups = ROLLOUT_NAME.exec(name)?.groups ?? {};

    return `${groups.stamp ?? ""} ${renamedRolloutId(document, name, position) ?? ""}`;
  };

  return key(before, beforeAt) < key(file, at);
}

function keptNamePaths(document: AtifTrajectory, index: number): string[] {
  const kept = keptRecordOf(document, index);
  const file = kept?.rollout.file;
  if (kept === undefined || file === undefined) return [];

  const path = fieldPath("extensions", index, "extension", "data", "rollout", "file");
  if (keptNameFaulty(document, kept, file)) return [path];

  const ancestors = kept.rollout.ancestors ?? [];
  const before = ancestors.at(-1)?.file;
  const at = ancestors.length;
  if (before !== undefined && !namedAfter(document, before, at - 1, file, at)) return [path];

  const id = renamedRolloutId(document, file, at);
  const taken = ancestors.some(
    (ancestor, k) => renamedRolloutId(document, ancestor.file, k) === id,
  );

  return taken ? [path] : [];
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

// The id of the summary a kept compaction keeps: its history's last item while that item's text is the step's
// summary (the builder renders a fresh one otherwise, under an id of its own).
function keptSummaryIdOf(step: Step, compacted: CompactionExtension): string | undefined {
  const last = compacted.compacted.payload.replacement_history.at(-1) as JsonObject | undefined;
  const text = Array.isArray(last?.content) ? (last.content[0] as JsonObject)?.text : undefined;

  const id = text === (step.compaction?.summary ?? "") ? last?.id : undefined;

  return typeof id === "string" ? id : undefined;
}

// The kept call items whose collision the census settled (one an edited action writes, one another retained
// holder carries first): the step rules take their calls whole, so the id check passes them over.
function settledByCensus(step: Step, position: number, ids: IdCensus): ReadonlySet<number> {
  const items = rawKeptItems(step);
  const settled = new Set(editedIds(step, items).keys());
  for (const [k, item] of items.entries()) {
    if (item === undefined || !idFromAction(item) || typeof item.id !== "string") continue;
    if ((ids.retained.get(item.id) ?? 0) > 1 && ids.first.get(item.id) !== `${position}:${k}`) {
      settled.add(k);
    }
  }

  return settled;
}

/**
 * The ids a document's holders claim while the duplicate check runs, the step (by position) whose own claim each
 * response id is, the paths named before the check ran, and the usage record written last before each kept
 * compaction that carries its id (by the compaction's position).
 */
interface Claims {
  readonly out: string[];
  readonly items: Set<string>;
  readonly responses: Set<string>;
  readonly holders: Map<string, number>;
  readonly pairedLines: Set<number>;
  readonly named: readonly string[];
  readonly ids: IdCensus;
  readonly usageBefore: ReadonlyMap<number, UsageBefore>;
}

// A kept compaction's response id, read from the record the model reads (recordOf); none without one.
function compactionIdOf(step: Step): string | undefined {
  const compacted = recordOf<CompactionExtension>(step, "step");

  return compacted !== undefined && "compacted" in compacted
    ? compacted.compacted.payload.compaction_response_id
    : undefined;
}

// A holder claims its ids together: the first taken names the holder, which then claims none of them. True
// when the claims registered.
function claim(
  claims: Claims,
  path: string,
  ids: readonly (readonly [unknown, Set<string>])[],
): boolean {
  if (underAny(path, claims.named)) return false;
  const spelled = ids.filter((entry): entry is readonly [string, Set<string>] =>
    spelledId(entry[0]),
  );
  if (spelled.some(([id, seen]) => seen.has(id))) {
    claims.out.push(path);
    return false;
  }
  for (const [id, seen] of spelled) seen.add(id);

  return true;
}

// One step's claims: each kept item's written id (its markers going with a call taken), each output's, the
// response's, and a compaction's two.
function claimStepIds(claims: Claims, step: Step, position: number): void {
  const { items, responses } = claims;
  const at = `steps[${position}]`;
  const once = (id: unknown, path: string, seen: Set<string>) => claim(claims, path, [[id, seen]]);
  const own = spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE);
  const settled = settledByCensus(step, position, claims.ids);
  for (const [k, { item }] of keptItemsOf(step).entries()) {
    if (!settled.has(k)) once(item.id, `${own}.items[${k}].item.id`, items);
  }
  for (const [j, action] of (step.actions ?? []).entries()) {
    const output = recordOf<ActionExtension>(action, "action")?.output;
    const record = spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE);
    once(output?.item.id, `${record}.output.item.id`, items);
  }
  const responseId = step.metrics?.response_id;
  const claimed = once(responseId, `${at}.metrics.response_id`, responses);
  if (claimed && spelledId(responseId)) claims.holders.set(responseId, position);
  const compacted = recordOf<CompactionExtension>(step, "step");
  if (compacted !== undefined && "compacted" in compacted) {
    const id = compacted.compacted.payload.compaction_response_id;
    const before = claims.usageBefore.get(position);
    const paired = pairStands(claims, before, id);
    const registered = claim(claims, own, [
      [paired ? undefined : id, responses],
      [keptSummaryIdOf(step, compacted), items],
    ]);
    if (registered && paired && before?.kind === "context") {
      responses.add(id);
      claims.pairedLines.add(before.line);
    }
  }
}

function duplicateIdPaths(
  steps: readonly Step[],
  kept: readonly number[],
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  named: string[],
  usageBefore: ReadonlyMap<number, UsageBefore>,
): string[] {
  const claims: Claims = {
    out: [],
    items: new Set(),
    responses: new Set(),
    holders: new Map(),
    pairedLines: new Set(),
    named,
    ids: idCensusOf({ steps } as TrajectoryWithSteps),
    usageBefore,
  };
  for (const position of kept) claimStepIds(claims, steps[position] as Step, position);
  for (const [j, line] of (record?.data.rollout.lines ?? []).entries()) {
    if (line.type !== "token_usage_record" || claims.pairedLines.has(j)) continue;

    const path = `extensions[${record?.index}].extension.data.rollout.lines[${j}]`;
    claim(claims, path, [[line.payload.response_id, claims.responses]]);
  }

  return claims.out;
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
  if (isJsonObject(value) && schemaAt(at) === "namespaces") {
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
/** The item ids the document writes (the walk's IdCensus): the retained ids as read, and how many actions write each id the reader did not read. */
interface IdCensus {
  readonly retained: ReadonlyMap<string, number>;
  readonly first: ReadonlyMap<string, string>;
  readonly edited: ReadonlyMap<string, number>;
}

// Whether a kept call item writes its id from the action's: a web search, or a local shell call written with a
// null call_id.
function idFromAction(item: JsonObject): boolean {
  return (
    item.type === "web_search_call" || (item.type === "local_shell_call" && item.call_id === null)
  );
}

// The kept items of a step's record as given, before any record is held to its shape: an entry that is no kept
// item reads as none at its place.
function rawKeptItems(step: Step): readonly (JsonObject | undefined)[] {
  const record = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as { items?: unknown } | undefined;
  const items = Array.isArray(record?.items) ? record.items : [];

  return items.map((kept: unknown) =>
    isJsonObject(kept) && isJsonObject(kept.item) ? kept.item : undefined,
  );
}

// The id a kept compaction's summary entry carries, read as given.
function rawSummaryId(step: Step): unknown {
  const record = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as
    | { compacted?: { payload?: unknown } }
    | undefined;
  const payload = record?.compacted?.payload;
  const history = isJsonObject(payload) ? payload.replacement_history : undefined;
  const last = Array.isArray(history) ? history.at(-1) : undefined;

  return isJsonObject(last) ? last.id : undefined;
}

// The kept call items of a step whose written id is an action's the reader did not read, by item index, with the
// id each writes.
function editedIds(step: Step, items: readonly (JsonObject | undefined)[]): Map<number, string> {
  const edited = new Map<number, string>();
  for (const action of step.actions ?? []) {
    const record = action.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as
      | { item?: unknown }
      | undefined;
    const item = typeof record?.item === "number" ? items[record.item] : undefined;
    if (item !== undefined && idFromAction(item) && action.action_id !== item.id) {
      edited.set(record?.item as number, action.action_id);
    }
  }

  return edited;
}

// The ids the holders carry as given, each with its holder key, in document order: a kept item's (less one an
// edited action writes over), a compaction summary's, an output's.
function retainedIds(root: TrajectoryWithSteps): { id: string; holder: string }[] {
  return root.steps.flatMap((step, position) => {
    const items = rawKeptItems(step);
    const edited = editedIds(step, items);
    const own = items.map((item, k) => ({
      id: edited.has(k) ? undefined : item?.id,
      holder: `${position}:${k}`,
    }));
    const outputs = (step.actions ?? []).map((action, j) => {
      const record = action.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as
        | { output?: unknown }
        | undefined;
      const output = isJsonObject(record?.output) ? record.output.item : undefined;

      return {
        id: isJsonObject(output) ? output.id : undefined,
        holder: `${position}:output:${j}`,
      };
    });
    const summary = { id: rawSummaryId(step), holder: `${position}:summary` };

    return [...own, summary, ...outputs].flatMap(({ id, holder }) =>
      spelledId(id) ? [{ id, holder }] : [],
    );
  });
}

// How many holders carry each id as given and which carries it first, and the ids the edited actions write.
function idCensusOf(root: TrajectoryWithSteps): IdCensus {
  const held = retainedIds(root);
  const first = new Map<string, string>();
  for (const { id, holder } of held) {
    if (!first.has(id)) first.set(id, holder);
  }
  const edited = root.steps.flatMap((step) => [...editedIds(step, rawKeptItems(step)).values()]);

  return { retained: frequencies(held.map(({ id }) => id)), first, edited: frequencies(edited) };
}

interface Walked {
  readonly index: number;
  readonly ids: IdCensus;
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
  const ids = idCensusOf(root);

  return root.steps.map((given, index) => {
    const at = `steps[${index}]`;
    if (summaryless(given)) {
      return {
        index,
        ids,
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
    const own = expectedStepPaths(step, index, blobs, ids);

    return {
      index,
      ids,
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

/** The marked base parts whose mark the reader derives (derivable), of the standing steps, in step order. */
function basePartsOf(entries: readonly Walked[]): ContentPart[] {
  return entries.flatMap((entry) => {
    if (entry.whole) return [];

    const inputs = inputTexts({ ...entry.step, content: itemParts(entry.step, entry.survivors) });

    return entry.survivors.filter((part) => marked(part) && derivable(entry.step, part, inputs));
  });
}

function mismarkedPaths(
  step: Step,
  left: readonly (readonly [ContentPart, number])[],
  text: string | undefined,
  at: string,
): string[] {
  const inputs = inputTexts({
    ...step,
    content: itemParts(
      step,
      left.map(([part]) => part),
    ),
  });

  return left.flatMap(([part, index]) =>
    injectedKindOf(part) !== undefined && !markGivenBack(step, part, text, inputs)
      ? [spell(`${at}.content[${index}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected")]
      : [],
  );
}

// The parts of a step that would read back as the base part are noted, and whether its role and the text left
// would read back as the other side's.
function goesBySource(entry: Walked, text: string | undefined, note: boolean): boolean {
  const at = `steps[${entry.index}]`;
  const content = entry.step.content ?? [];
  const pathAt = (index: number) => `${at}.content[${index}]`;
  // A drop may re-pair the texts left with the kept elements, so the parts that read back as the base part are
  // taken until none is left; the marks are judged on what stands then, each part by its position.
  const byText: string[] = [];
  let left = survivorPositions(content, entry.survivors);
  for (;;) {
    const more = baseByTextPaths(entry.step, left, text, at);
    if (more.length === 0) break;

    byText.push(...more);
    left = left.filter(([, index]) => !more.includes(pathAt(index)));
  }
  const mismarked = mismarkedPaths(entry.step, left, text, at);
  if (note) {
    entry.byText = byText;
    entry.mismarked = mismarked;
  }
  // Each part as the drop of its mark leaves it, which is what the writer renders.
  const kept = left.map(([part, index]) => {
    const mark = spell(pathAt(index), "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected");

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

// A kept bare item beside content the drops leave (the parts that would read back as the base part
// among them gone) takes the step's record, and the step's rules run again without it.
function dropBareRecord(entry: Walked, blobs: Blobs): boolean {
  const at = `steps[${entry.index}]`;
  const content = entry.step.content ?? [];
  const kept = entry.survivors.filter(
    (part) => !entry.byText.includes(`${at}.content[${content.indexOf(part)}]`),
  );
  if (!bareBesideContent(entry.step, kept)) return false;

  entry.held.push(spell(at, "extensions", VERBATIM_EXTENSION_NAMESPACE));
  entry.step = withoutRecord(entry.step);
  const own = expectedStepPaths(entry.step, entry.index, blobs, entry.ids);
  entry.paths = own.paths;
  entry.survivors = own.survivors;
  entry.answered = own.answered;

  return true;
}

// A kept call the assignments shift (its index names an item past one left unexpressed) loses its record: the
// call is read as fresh, a function_call carrying its arguments whole, and the step's paths are read again. The
// shift is a fixed point over the retained-call rules: the calls they alone took are settled in order, each read with
// the earlier ones gone and itself and the later ones standing, so it shifts or is gone; with every one settled,
// the calls past their items shift.
function dropShiftedRecords(entry: Walked, blobs: Blobs): boolean {
  const at = `steps[${entry.index}]`;
  const retained =
    entry.step.source === "agent"
      ? [...retainedRuleCalls(entry.step, entry.index, entry.ids)].toSorted((a, b) => a - b)
      : [];
  const shifted = retained
    .map((_call, k) => k)
    .concat(retained.length)
    .map((k) => entryAssignments(entry, new Set(retained.slice(k))).shifted)
    .find((own) => own.length > 0);
  if (shifted === undefined) return false;

  for (const j of shifted) {
    entry.held.push(spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE));
  }
  entry.step = {
    ...entry.step,
    actions: (entry.step.actions ?? []).map((action, j) =>
      shifted.includes(j) ? unrecordedCall(action) : action,
    ),
  };
  const own = expectedStepPaths(entry.step, entry.index, blobs, entry.ids);
  entry.paths = own.paths;
  entry.survivors = own.survivors;
  entry.answered = own.answered;

  return true;
}

// The base text is settled first; then a step whose role and the text left would read back as the other side's
// goes whole; the record drops run to their fixed point, since a call shifts only once an earlier call's going
// leaves its item unexpressed, and a kept bare item beside content left takes its step's record; then a response
// the store could not tell from the next response left goes whole; the marking runs until nothing goes.
function markWhole(walked: Walked[], root: TrajectoryWithSteps, blobs: Blobs): void {
  const standing = () => walked.filter((entry) => !entry.whole);
  // Mark the standing steps `goes` names whole; whether any went.
  const mark = (goes: (entry: Walked, index: number, left: Walked[]) => boolean) =>
    standing().reduce((went, entry, index, left) => {
      if (!goes(entry, index, left)) return went;

      entry.whole = true;

      return true;
    }, false);
  // Drop each standing step's records until no reading of it drops one (a step's drops read that step alone);
  // whether any went.
  const dropRecords = (): boolean => {
    let went = false;
    for (const entry of standing()) {
      while (dropBareRecord(entry, blobs) || dropShiftedRecords(entry, blobs)) went = true;
    }

    return went;
  };
  let gone = true;
  while (gone) {
    const settled = settleBaseText(walked, root);
    const bySource = mark((entry) => goesBySource(entry, settled.text, true));
    const byRecord = dropRecords();
    const byNext = mark((entry, index, left) => responsesApart(entry, left[index + 1]));
    gone = settled.marked || bySource || byRecord || byNext;
  }
}

// The times a standing step's lines carry (GAPS `line-times`), judged on the document every other path leaves
// (`left`, whose steps are the kept ones in order), against the lines the plan gives it; a checkpoint's one line
// carries its start.
function timePaths(left: AtifTrajectory, kept: readonly number[], blobs: Blobs): string[] {
  const steps = rootTrajectory(left).steps;

  return kept.flatMap((position, index) => {
    const step = steps[index];
    if (step === undefined) return [];

    const checkpoint = step.compaction !== undefined && step.source === "system";
    const ends = checkpoint
      ? { first: undefined, last: undefined, count: 1 }
      : lineEnds(step, blobs);

    return lineTimePaths(step, ends, `steps[${position}]`);
  });
}

// The holders the reader writes a record under verbatim's namespace on (production's recordWritten, declared here
// in the same words): a step, an action, and a content part that is no action marker.
function writesRecordAt(document: AtifTrajectory, holder: readonly FieldKey[]): boolean {
  const [, index, section, position, list, member] = holder;
  if (section !== "steps" || typeof index !== "number" || typeof position !== "number")
    return false;
  if (holder.length === 4) return true;
  if (holder.length !== 6 || typeof member !== "number") return false;
  if (list === "actions") return true;

  const part = document.trajectories[index]?.steps[position]?.content?.[member];

  return list === "content" && part !== undefined && part.type !== "action";
}

// Every holder under `value` that carries verbatim's namespace, by its keys from the document root and read by
// schema position: free JSON (a tool's arguments, a data payload) is not entered, and a map of namespaces is the
// holder's mark, not a holder.
function namespaceHolders(value: unknown, keys: readonly FieldKey[]): (readonly FieldKey[])[] {
  if (schemaAt(keys) === "free") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => namespaceHolders(item, [...keys, index]));
  }
  if (!isJsonObject(value)) return [];

  const map = value.extensions;
  const namespaces = schemaAt([...keys, "extensions"]) === "namespaces";
  const marked = isJsonObject(map) && Object.hasOwn(map, VERBATIM_EXTENSION_NAMESPACE);
  const own = namespaces && marked ? [keys] : [];

  return [
    ...own,
    ...Object.entries(value).flatMap(([key, inner]) =>
      namespaces && key === "extensions" ? [] : namespaceHolders(inner, [...keys, key]),
    ),
  ];
}

// Verbatim's payload at every holder the reader writes nothing on, by the namespace's path (the shared rule,
// refuseUnwrittenNamespace): the header and its parts, a marker, an output part, and every holder of another
// trajectory; none at or under a path already named.
function unwrittenNamespacePaths(document: AtifTrajectory, paths: readonly string[]): string[] {
  const named = paths.map((path) => fieldKeys(path));
  const underNamed = (keys: readonly FieldKey[]) =>
    named.some(
      (prefix) => prefix.length <= keys.length && prefix.every((key, i) => key === keys[i]),
    );
  const root = rootTrajectory(document);

  return document.trajectories.flatMap((entry, index) => {
    const at = entry === root ? "" : `trajectories[${index}]`;
    const holders = [
      ...namespaceHolders(entry.trajectory, ["trajectories", index, "trajectory"]),
      ...namespaceHolders(entry.steps, ["trajectories", index, "steps"]),
    ];

    return holders.flatMap((holder) => {
      if (writesRecordAt(document, holder)) return [];

      const [, , section, ...rest] = holder;
      const inside = section === "steps" ? ["steps", ...rest] : rest;
      const path = spell(at, ...inside, "extensions", VERBATIM_EXTENSION_NAMESPACE);

      return underNamed(fieldKeys(path)) ? [] : [path];
    });
  });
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
  /** The steps the plan was made from; the plan's step index is theirs. */
  readonly steps: readonly Step[];
  readonly lines: readonly number[];
}

// The body as the writer would plan it for the document the paths so far leave: its steps beside the kept context
// lines left, each line's given index kept for the paths the plan names.
function plannedBody(
  document: AtifTrajectory,
  paths: readonly string[],
  record: { readonly index: number; readonly data: TrajectoryExtension } | undefined,
  rootId: string,
  blobs: Blobs,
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

  const headers = [
    ...(context?.rollout.ancestors ?? []).map((ancestor) => ancestor.meta),
    context?.rollout.meta,
  ]
    .slice(1)
    .flatMap((header) => (header === undefined ? [] : [header.ordinal]));

  const { steps } = rootTrajectory(left);

  return {
    plan: planLines(
      steps.map((step) => admittedStep(step, blobs)),
      context?.rollout.lines ?? [],
      headers,
    ),
    steps,
    lines,
  };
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

// The calls the retained-call rules alone take whole: gone with them judged, standing without.
function retainedRuleCalls(step: Step, position: number, ids: IdCensus): Set<number> {
  return new Set(callFates(step, position, ids).calls.keys()).difference(
    callFates(step, position, ids, false).calls,
  );
}

// A standing step's assignments (assignmentPaths), judged on the parts the paths leave (the survivors less those
// that go by text, a part without the reader's record without it, the mismarked as their marks' drop leaves
// them) and the calls that stand (the plan reads a call whose record went, or is not the reader's, as fresh).
// A call the retained-call rules alone took stands with its marker while it is in `unsettled` (the shift reads it
// before those rules, since a shifted call renders as a fresh function_call that carries its arguments whole),
// and is gone otherwise.
function entryAssignments(entry: Walked, unsettled: ReadonlySet<number>): Assigned {
  const at = `steps[${entry.index}]`;
  const { byText, mismarked } = entry;
  const content = entry.step.content ?? [];
  const actions = entry.step.actions ?? [];
  const callOf = (part: ContentPart) =>
    part.type === "action"
      ? actions.findIndex((action) => action.action_id === part.action_id)
      : -1;
  // Judged by position, never by identity (an edit may place one part object twice): the survivors stand in
  // content order, each taken at the position it stands at, a copy per position so the plan tells them apart.
  let next = 0;
  const judged = content.flatMap((part, index): [ContentPart, number][] => {
    const pathOf = `${at}.content[${index}]`;
    if (entry.survivors[next] !== part) {
      return unsettled.has(callOf(part)) ? [[{ ...part }, index]] : [];
    }

    next += 1;
    if (byText.includes(pathOf)) return [];

    const own =
      recordOf<PartExtension>(part, "part") === undefined ? withoutPartRecord(part) : { ...part };
    const judgedPart = mismarked.includes(
      spell(pathOf, "extensions", VERBATIM_EXTENSION_NAMESPACE, "injected"),
    )
      ? unmarked(own)
      : own;

    return [[judgedPart, index]];
  });
  const held = {
    ...entry.step,
    actions: actions.map((action, j) =>
      recordOf<ActionExtension>(action, "action") === undefined ||
      entry.paths.includes(spell(`${at}.actions[${j}]`, "extensions", VERBATIM_EXTENSION_NAMESPACE))
        ? unrecordedCall(action)
        : action,
    ),
  };
  const byRules = (j: number) =>
    entry.paths.includes(`${at}.actions`) || entry.paths.includes(`${at}.actions[${j}]`);
  const standing = actions.flatMap((_action, j) => (unsettled.has(j) || !byRules(j) ? [j] : []));

  return assignmentPaths(held, judged, standing, at);
}

// One judgment per holder: a path under another the list names goes with it.
function foldUnder(paths: readonly string[]): string[] {
  return paths.filter((path) => {
    const keys = fieldKeys(path);

    return !paths.some((other) => {
      const prefix = fieldKeys(other);

      return prefix.length < keys.length && prefix.every((key, i) => key === keys[i]);
    });
  });
}

/** Every path the writer must refuse for the document, by the rules above, as the refusal folds them. */
export async function expectedUnsupported(document: SessionDocument): Promise<string[]> {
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
    const assigned = entryAssignments(entry, new Set());
    // One judgment per holder: a path under one the step named whole (a shifted record under the call gone
    // whole for its marker's order) goes with it.
    const own = foldUnder([...entry.held, ...entry.paths]).filter(
      (path) => !underAny(path, assigned.whole),
    );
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
    ...environmentPaths(header.environments),
    ...refusedKeys(header.error, "trajectory.error", "error"),
    ...otherNamespaces(header.error, "error"),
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
  // A compaction's pair with the usage record before it is read off the written order, planned before the ids.
  const steps = walked.map((entry) => entry.step);
  const pairing = plannedBody(
    document.trajectory,
    foldUnder(before),
    record,
    root.trajectory_id,
    document.blobs,
  );
  const usageBefore = usageBeforeCompactions(pairing, kept, compactionIdOf);
  // The plan reads the document less every path so far, a record named for the id it carries included.
  const named = foldUnder([
    ...before,
    ...duplicateIdPaths(steps, kept, record, before, usageBefore),
  ]);
  const body = plannedBody(document.trajectory, named, record, root.trajectory_id, document.blobs);
  const paths = [
    ...named,
    ...expectedAgentModelPaths(header.agent.model, writesTurnContext(body.plan)),
  ];
  paths.push(...usageLinePaths(record, body));
  paths.push(...usageBeforeTurnPaths(record, body, paths));
  paths.push(...removedLinePaths(record, body, paths));
  paths.push(
    ...encodingPaths(header, [], paths),
    ...root.steps.flatMap((step, position) => encodingPaths(step, ["steps", position], paths)),
    ...document.trajectory.sessions.flatMap((record, position) =>
      encodingPaths(record.session, ["sessions", position, "session"], paths),
    ),
    ...document.trajectory.extensions.flatMap((entry, position) =>
      encodingPaths(entry, ["extensions", position], paths),
    ),
  );
  // After the encoding, as the walk runs it, so a provider the encoding named counts as gone.
  paths.push(...keptProviderPaths(document.trajectory, index, root, paths));
  paths.push(...unwrittenNamespacePaths(document.trajectory, paths));
  // A step's times and stop reason are judged last, on the step the other paths leave it.
  const settled = reduced(document.trajectory, paths);
  // The thread's start is judged before the times, on the first step those drops leave, as the writer lays it, so
  // the times judged against a refused start stand.
  paths.push(...unnameableStart(root, rootTrajectory(settled), kept[0], document.blobs));
  const timed = reduced(document.trajectory, paths);
  paths.push(
    ...timePaths(timed, kept, document.blobs),
    ...stopReasonPaths(timed, kept, document.blobs),
  );
  // The run's status and error are what the written file gives back, measured on the document the drops leave;
  // the rollup is the file's derivation on it, since a dropped stop reason moves it.
  const left = reduced(document.trajectory, paths);
  const back = await readBackDocument(left, document.blobs);
  const backRoot = back?.trajectories[0]?.trajectory;
  const error =
    header.error === undefined
      ? undefined
      : compact({ code: header.error.code, message: header.error.message });
  if (error !== undefined && !isDeepStrictEqual(error, backRoot?.error)) paths.push("error");
  const derived =
    backRoot === undefined
      ? derivedOf(left, root.trajectory_id)
      : { ...derivedOf(left, root.trajectory_id), ...pick(backRoot, DERIVED_HEADER) };
  const all = [
    ...foldUnder(paths),
    ...derivedMismatches(header, derived, ""),
    ...left.sessions.flatMap((record, index) =>
      sessionMismatches(
        record,
        back?.sessions[0]?.session ?? derivedSessionOf(left, index),
        givenSessionIndex(document.trajectory, record),
      ),
    ),
  ];
  const folded = foldEmptied(
    document.trajectory,
    all.map((path) => ({ path, why: "" })),
  );

  return [...new Set(folded.map((field) => field.path))];
}
