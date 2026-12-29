// The ATIF v1.0 to v1.8 document: its shapes, the parser that holds a JSON value to them and refuses what breaks
// a v1 rule (naming the suite's v1 slug), and the archival timestamp normalizer, since v1 timestamps are looser
// than RFC 3339. The upgrade to v2 records lives in v1.ts.
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";
import { AtifError, type Finding, type RuleSlug, type StepSource } from "../document/records.ts";
import {
  floatLiteral,
  isNonNegativeNumber,
  type Mutable,
  parseJson,
  stripBom,
  utcMs,
} from "../document/util.ts";

const SCHEMA_VERSION = /^ATIF-v1\.([0-8])$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// The archival ISO 8601 forms v1 files carry: T or space, optional seconds and fraction, Z or an offset
// with or without its colon, or no offset at all.
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))?$/;
const SOURCES = new Set<string>(["system", "user", "agent"]);
const IMAGE_MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const AUDIO_MEDIA_TYPES = new Set([
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/webm",
  "audio/aiff",
]);
// The alternate spellings the v1.8 spec tells consumers to accept, each with its registered form.
const AUDIO_MEDIA_ALIASES: Record<string, string> = {
  "audio/mp3": "audio/mpeg",
  "audio/mpga": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-aac": "audio/aac",
  "audio/x-flac": "audio/flac",
  "audio/x-aiff": "audio/aiff",
};
const AGENT_ONLY_FIELDS = [
  "model_name",
  "reasoning_effort",
  "reasoning_content",
  "tool_calls",
  "metrics",
] as const;
const TRAJECTORY_FIELDS = [
  "schema_version",
  "session_id",
  "trajectory_id",
  "agent",
  "steps",
  "notes",
  "final_metrics",
  "continued_trajectory_ref",
  "extra",
  "subagent_trajectories",
];
const AGENT_FIELDS = ["name", "version", "model_name", "tool_definitions", "extra"];
const STEP_FIELDS = [
  "step_id",
  "timestamp",
  "source",
  "model_name",
  "reasoning_effort",
  "message",
  "reasoning_content",
  "tool_calls",
  "observation",
  "metrics",
  "is_copied_context",
  "llm_call_count",
  "extra",
];
const TOOL_CALL_FIELDS = ["tool_call_id", "function_name", "arguments", "extra"];
const RESULT_FIELDS = ["source_call_id", "content", "subagent_trajectory_ref", "extra"];
const PART_FIELDS = ["type", "text", "source"];
const IMAGE_SOURCE_FIELDS = ["media_type", "path"];
const AUDIO_SOURCE_FIELDS = ["media_type", "path", "duration_sec"];
const REF_FIELDS = ["trajectory_id", "session_id", "trajectory_path", "extra"];
const METRICS_FIELDS = [
  "prompt_tokens",
  "completion_tokens",
  "cached_tokens",
  "cost_usd",
  "prompt_token_ids",
  "completion_token_ids",
  "logprobs",
  "extra",
];
const FINAL_METRICS_FIELDS = [
  "total_prompt_tokens",
  "total_completion_tokens",
  "total_cached_tokens",
  "total_cost_usd",
  "total_steps",
  "extra",
];

/** A v1 media part's source file. */
export interface V1Source {
  readonly media_type: string;
  readonly path: string;
  readonly duration_sec?: number;
}

/** A v1 content part: text, or an image or audio file. */
export type V1Part =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image" | "audio"; readonly source: V1Source };

/** A v1 reference to a subagent trajectory: by id, by session, or by file path. */
export interface V1Ref {
  readonly trajectory_id?: string;
  readonly session_id?: string;
  readonly trajectory_path?: string;
  readonly extra?: JsonObject;
}

/** A v1 observation result. */
export interface V1Result {
  readonly source_call_id?: string;
  readonly content?: string | readonly V1Part[];
  readonly subagent_trajectory_ref?: readonly V1Ref[];
  readonly extra?: JsonObject;
}

/** A v1 tool call. */
export interface V1ToolCall {
  readonly tool_call_id: string;
  readonly function_name: string;
  readonly arguments: JsonObject;
  readonly extra?: JsonObject;
}

/** A v1 step's metrics. */
export interface V1Metrics {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly cached_tokens?: number;
  readonly cost_usd?: number;
  readonly prompt_token_ids?: readonly number[];
  readonly completion_token_ids?: readonly number[];
  readonly logprobs?: readonly number[];
  readonly extra?: JsonObject;
}

/** A v1 trajectory's rollup. */
export interface V1FinalMetrics {
  readonly total_prompt_tokens?: number;
  readonly total_completion_tokens?: number;
  readonly total_cached_tokens?: number;
  readonly total_cost_usd?: number;
  readonly total_steps?: number;
  readonly extra?: JsonObject;
}

/** A v1 step as parsed. */
export interface V1Step {
  readonly step_id: number;
  readonly timestamp?: string;
  readonly source: StepSource;
  readonly model_name?: string;
  readonly reasoning_effort?: string | number;
  readonly message: string | readonly V1Part[];
  readonly reasoning_content?: string;
  readonly tool_calls?: readonly V1ToolCall[];
  readonly observation?: readonly V1Result[];
  readonly metrics?: V1Metrics;
  readonly is_copied_context?: boolean;
  readonly llm_call_count?: number;
  readonly extra?: JsonObject;
}

/** A v1 agent block. */
export interface V1Agent {
  readonly name: string;
  readonly version: string;
  readonly model_name?: string;
  readonly tool_definitions?: readonly JsonObject[];
  readonly extra?: JsonObject;
}

/**
 * A v1 trajectory as parsed; `raw` keeps the document itself, so a continuation chain that resolves back to an
 * equal document is seen as a cycle.
 */
export interface V1Trajectory {
  readonly schema_version: string;
  readonly minor: number;
  readonly session_id?: string;
  readonly trajectory_id?: string;
  readonly agent: V1Agent;
  readonly steps: readonly V1Step[];
  readonly notes?: string;
  readonly final_metrics?: V1FinalMetrics;
  readonly continued_trajectory_ref?: string;
  readonly extra?: JsonObject;
  readonly subagent_trajectories?: readonly V1Trajectory[];
  readonly raw: JsonObject;
}

/** A v1 timestamp in RFC 3339 UTC, and whether the source carried no offset and was read as UTC. */
export interface NormalizedTimestamp {
  readonly value: string;
  readonly naive: boolean;
}

/** Throws the v1 refusal for `path`, naming the suite's rule slug. */
export function refuse(rule: RuleSlug, path: string, detail: string): never {
  throw new AtifError(rule, `${path}: ${detail}`);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function present(object: JsonObject, key: string): unknown {
  const value = object[key];

  return value === null ? undefined : value;
}

function expectObject(value: unknown, path: string, rule: RuleSlug): JsonObject {
  if (!isJsonObject(value)) refuse(rule, path, "is not a JSON object");

  return value;
}

function onlyFields(object: JsonObject, path: string, fields: readonly string[]): void {
  for (const key of Object.keys(object)) {
    if (!fields.includes(key))
      refuse("v1-invalid-trajectory", `${path}.${key}`, "is not an ATIF v1 field");
  }
}

function stringField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): string | undefined {
  const value = present(object, key);
  if (value !== undefined && typeof value !== "string")
    refuse(rule, `${path}.${key}`, "is not a string");

  return value;
}

function integerField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): number | undefined {
  const value = present(object, key);
  const spelledAsFloat = floatLiteral(object, key) !== undefined;
  if (value !== undefined && (!isInteger(value) || spelledAsFloat)) {
    refuse(rule, `${path}.${key}`, "is not an integer");
  }

  return value;
}

function numberField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): number | undefined {
  const value = present(object, key);
  if (value !== undefined && typeof value !== "number")
    refuse(rule, `${path}.${key}`, "is not a number");

  return value;
}

function booleanField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): boolean | undefined {
  const value = present(object, key);
  if (value !== undefined && typeof value !== "boolean")
    refuse(rule, `${path}.${key}`, "is not a boolean");

  return value;
}

function objectField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): JsonObject | undefined {
  const value = present(object, key);
  if (value !== undefined && !isJsonObject(value))
    refuse(rule, `${path}.${key}`, "is not an object");

  return value;
}

function arrayField(
  object: JsonObject,
  key: string,
  path: string,
  rule: RuleSlug,
): unknown[] | undefined {
  const value = present(object, key);
  if (value !== undefined && !Array.isArray(value))
    refuse(rule, `${path}.${key}`, "is not an array");

  return value;
}

function numberArrayField(
  object: JsonObject,
  key: string,
  path: string,
  kind: "integer" | "number",
): number[] | undefined {
  const values = arrayField(object, key, path, "v1-invalid-step");
  if (values === undefined) return undefined;

  return values.map((value, index) => {
    const integer = isInteger(value) && floatLiteral(values, String(index)) === undefined;
    const ok = kind === "integer" ? integer : typeof value === "number";
    if (!ok) refuse("v1-invalid-step", `${path}.${key}[${index}]`, `is not an ${kind}`);

    return value as number;
  });
}

function parseSource(value: unknown, path: string, kind: "image" | "audio"): V1Source {
  const object = expectObject(value, path, "v1-invalid-content-part");
  onlyFields(object, path, kind === "image" ? IMAGE_SOURCE_FIELDS : AUDIO_SOURCE_FIELDS);

  const rawType = stringField(object, "media_type", path, "v1-invalid-content-part");
  const location = stringField(object, "path", path, "v1-invalid-content-part");
  if (rawType === undefined) refuse("v1-invalid-content-part", `${path}.media_type`, "is required");
  if (location === undefined || location === "") {
    refuse("v1-invalid-content-part", `${path}.path`, "is required");
  }

  const lowered = rawType.trim().toLowerCase();
  const mediaType = kind === "audio" ? (AUDIO_MEDIA_ALIASES[lowered] ?? lowered) : rawType;
  const allowed = kind === "image" ? IMAGE_MEDIA_TYPES : AUDIO_MEDIA_TYPES;
  if (!allowed.has(mediaType)) {
    refuse(
      "v1-invalid-content-part",
      `${path}.media_type`,
      `"${rawType}" is not a v1 ${kind} media type`,
    );
  }

  const source: Mutable<V1Source> = { media_type: mediaType, path: location };
  const duration = numberField(object, "duration_sec", path, "v1-invalid-content-part");
  if (duration !== undefined && !isNonNegativeNumber(duration)) {
    refuse("v1-invalid-content-part", `${path}.duration_sec`, "is negative");
  }
  if (duration !== undefined) source.duration_sec = duration;

  return source;
}

function parsePart(value: unknown, path: string, minor: number): V1Part {
  const object = expectObject(value, path, "v1-invalid-content-part");
  onlyFields(object, path, PART_FIELDS);

  const type = stringField(object, "type", path, "v1-invalid-content-part");
  const text = stringField(object, "text", path, "v1-invalid-content-part");
  const source = present(object, "source");

  if (type === "text") {
    if (text === undefined)
      refuse("v1-invalid-content-part", `${path}.text`, "is required on a text part");
    if (source !== undefined) {
      refuse("v1-invalid-content-part", `${path}.source`, "is not allowed on a text part");
    }
    return { type, text };
  }

  if (type !== "image" && type !== "audio") {
    refuse("v1-invalid-content-part", `${path}.type`, `"${type}" is not text, image, or audio`);
  }
  if (type === "audio" && minor < 8) {
    refuse("v1-invalid-content-part", `${path}.type`, "audio parts arrived in ATIF-v1.8");
  }
  if (text !== undefined)
    refuse("v1-invalid-content-part", `${path}.text`, `is not allowed on a ${type} part`);
  if (source === undefined)
    refuse("v1-invalid-content-part", `${path}.source`, `is required on a ${type} part`);

  return { type, source: parseSource(source, `${path}.source`, type) };
}

function parseContent(value: unknown, path: string, minor: number): string | V1Part[] {
  if (typeof value === "string") return value;
  if (!Array.isArray(value))
    refuse("v1-invalid-step", path, "is neither a string nor a content array");

  return value.map((part, index) => parsePart(part, `${path}[${index}]`, minor));
}

function parseRef(value: unknown, path: string, minor: number): V1Ref {
  const object = expectObject(value, path, "v1-invalid-subagent-ref");
  onlyFields(object, path, REF_FIELDS);

  const ref: Mutable<V1Ref> = {};
  const trajectoryId = stringField(object, "trajectory_id", path, "v1-invalid-subagent-ref");
  const sessionId = stringField(object, "session_id", path, "v1-invalid-subagent-ref");
  const trajectoryPath = stringField(object, "trajectory_path", path, "v1-invalid-subagent-ref");
  const extra = objectField(object, "extra", path, "v1-invalid-subagent-ref");
  const named = (value: string | undefined): value is string => value !== undefined && value !== "";
  if (named(trajectoryId)) ref.trajectory_id = trajectoryId;
  if (sessionId !== undefined) ref.session_id = sessionId;
  if (named(trajectoryPath)) ref.trajectory_path = trajectoryPath;
  if (extra !== undefined) ref.extra = extra;

  const legacy = minor < 7 && named(sessionId);
  if (!named(trajectoryId) && !named(trajectoryPath) && !legacy) {
    refuse("v1-invalid-subagent-ref", path, "names neither trajectory_id nor trajectory_path");
  }

  return ref;
}

function parseResult(value: unknown, path: string, minor: number): V1Result {
  const object = expectObject(value, path, "v1-invalid-tool-or-observation");
  onlyFields(object, path, RESULT_FIELDS);

  const result: Mutable<V1Result> = {};
  const sourceCallId = stringField(
    object,
    "source_call_id",
    path,
    "v1-invalid-tool-or-observation",
  );
  const content = present(object, "content");
  const refs = arrayField(object, "subagent_trajectory_ref", path, "v1-invalid-subagent-ref");
  const extra = objectField(object, "extra", path, "v1-invalid-tool-or-observation");
  if (sourceCallId !== undefined) result.source_call_id = sourceCallId;
  if (content !== undefined) result.content = parseContent(content, `${path}.content`, minor);
  if (refs !== undefined) {
    result.subagent_trajectory_ref = refs.map((ref, index) =>
      parseRef(ref, `${path}.subagent_trajectory_ref[${index}]`, minor),
    );
  }
  if (extra !== undefined) result.extra = extra;

  return result;
}

function parseToolCall(value: unknown, path: string): V1ToolCall {
  const object = expectObject(value, path, "v1-invalid-tool-or-observation");
  onlyFields(object, path, TOOL_CALL_FIELDS);

  const toolCallId = stringField(object, "tool_call_id", path, "v1-invalid-tool-or-observation");
  const functionName = stringField(object, "function_name", path, "v1-invalid-tool-or-observation");
  const args = objectField(object, "arguments", path, "v1-invalid-tool-or-observation");
  const extra = objectField(object, "extra", path, "v1-invalid-tool-or-observation");
  if (toolCallId === undefined)
    refuse("v1-invalid-tool-or-observation", `${path}.tool_call_id`, "is required");
  if (functionName === undefined) {
    refuse("v1-invalid-tool-or-observation", `${path}.function_name`, "is required");
  }
  if (args === undefined)
    refuse("v1-invalid-tool-or-observation", `${path}.arguments`, "is required");

  const call: Mutable<V1ToolCall> = {
    tool_call_id: toolCallId,
    function_name: functionName,
    arguments: args,
  };
  if (extra !== undefined) call.extra = extra;

  return call;
}

function parseMetrics(value: unknown, path: string): V1Metrics {
  const object = expectObject(value, path, "v1-invalid-step");
  onlyFields(object, path, METRICS_FIELDS);

  const metrics: Mutable<V1Metrics> = {};
  const prompt = integerField(object, "prompt_tokens", path, "v1-invalid-step");
  const completion = integerField(object, "completion_tokens", path, "v1-invalid-step");
  const cached = integerField(object, "cached_tokens", path, "v1-invalid-step");
  const cost = numberField(object, "cost_usd", path, "v1-invalid-step");
  const promptIds = numberArrayField(object, "prompt_token_ids", path, "integer");
  const completionIds = numberArrayField(object, "completion_token_ids", path, "integer");
  const logprobs = numberArrayField(object, "logprobs", path, "number");
  const extra = objectField(object, "extra", path, "v1-invalid-step");
  if (prompt !== undefined) metrics.prompt_tokens = prompt;
  if (completion !== undefined) metrics.completion_tokens = completion;
  if (cached !== undefined) metrics.cached_tokens = cached;
  if (cost !== undefined) metrics.cost_usd = cost;
  if (promptIds !== undefined) metrics.prompt_token_ids = promptIds;
  if (completionIds !== undefined) metrics.completion_token_ids = completionIds;
  if (logprobs !== undefined) metrics.logprobs = logprobs;
  if (extra !== undefined) metrics.extra = extra;

  return metrics;
}

function parseFinalMetrics(value: unknown, path: string): V1FinalMetrics {
  const object = expectObject(value, path, "v1-invalid-trajectory");
  onlyFields(object, path, FINAL_METRICS_FIELDS);

  const metrics: Mutable<V1FinalMetrics> = {};
  const prompt = integerField(object, "total_prompt_tokens", path, "v1-invalid-trajectory");
  const completion = integerField(object, "total_completion_tokens", path, "v1-invalid-trajectory");
  const cached = integerField(object, "total_cached_tokens", path, "v1-invalid-trajectory");
  const cost = numberField(object, "total_cost_usd", path, "v1-invalid-trajectory");
  const steps = integerField(object, "total_steps", path, "v1-invalid-trajectory");
  const extra = objectField(object, "extra", path, "v1-invalid-trajectory");
  if (steps !== undefined && steps < 0)
    refuse("v1-invalid-trajectory", `${path}.total_steps`, "is negative");
  if (prompt !== undefined) metrics.total_prompt_tokens = prompt;
  if (completion !== undefined) metrics.total_completion_tokens = completion;
  if (cached !== undefined) metrics.total_cached_tokens = cached;
  if (cost !== undefined) metrics.total_cost_usd = cost;
  if (steps !== undefined) metrics.total_steps = steps;
  if (extra !== undefined) metrics.extra = extra;

  return metrics;
}

/** True when the calendar fields name a day that exists: no February 30, no month 13. */
function realDate(year: number, month: number, day: number): boolean {
  const probe = new Date(utcMs(year, month, day, 0, 0, 0));

  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * True when `value` is an archival ISO 8601 timestamp naming a real date, with a possible offset that leaves
 * the UTC year at four digits. A second of 60 is accepted only where RFC 3339 and the v2 schema's date-time
 * format accept it: at 23:59 UTC.
 */
function validTimestamp(value: string): boolean {
  const match = DATE_ONLY.exec(value) ?? DATE_TIME.exec(value);
  if (match === null) return false;

  const [year, month, day] = [match[1], match[2], match[3]].map(Number) as [number, number, number];
  const hour = Number(match[4] ?? "0");
  const minute = Number(match[5] ?? "0");
  const second = Number(match[6] ?? "0");
  const offsetHours = Number(match[10] ?? "0");
  const offsetMinutes = Number(match[11] ?? "0");
  const realTime =
    hour < 24 && minute < 60 && second <= 60 && offsetHours <= 23 && offsetMinutes <= 59;
  if (!realDate(year, month, day) || !realTime) return false;

  const sign = match[9] === "-" ? -1 : 1;
  const offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  const utc = new Date(utcMs(year, month, day, hour, minute, Math.min(second, 59)) - offsetMs);
  const fourDigitYear = utc.getUTCFullYear() >= 0 && utc.getUTCFullYear() <= 9999;
  const leapAtDayEnd = utc.getUTCHours() === 23 && utc.getUTCMinutes() === 59;
  return fourDigitYear && (second < 60 || leapAtDayEnd);
}

function parseStepDetails(object: JsonObject, path: string, step: Mutable<V1Step>): void {
  const timestamp = stringField(object, "timestamp", path, "v1-invalid-step");
  if (timestamp !== undefined && !validTimestamp(timestamp)) {
    refuse("v1-invalid-step", `${path}.timestamp`, `"${timestamp}" is not an ISO 8601 timestamp`);
  }

  const modelName = stringField(object, "model_name", path, "v1-invalid-step");
  const effort = present(object, "reasoning_effort");
  const reasoning = stringField(object, "reasoning_content", path, "v1-invalid-step");
  const copied = booleanField(object, "is_copied_context", path, "v1-invalid-step");
  const extra = objectField(object, "extra", path, "v1-invalid-step");
  if (effort !== undefined && typeof effort !== "string" && typeof effort !== "number") {
    refuse("v1-invalid-step", `${path}.reasoning_effort`, "is neither a string nor a number");
  }

  if (timestamp !== undefined) step.timestamp = timestamp;
  if (modelName !== undefined) step.model_name = modelName;
  if (effort !== undefined) step.reasoning_effort = effort;
  if (reasoning !== undefined) step.reasoning_content = reasoning;
  if (copied !== undefined) step.is_copied_context = copied;
  if (extra !== undefined) step.extra = extra;
}

/** The step fields that record what the turn did: its tool calls, what came back, and what it cost. */
function parseStepActivity(
  object: JsonObject,
  path: string,
  minor: number,
  step: Mutable<V1Step>,
): void {
  const toolCalls = arrayField(object, "tool_calls", path, "v1-invalid-tool-or-observation");
  if (toolCalls !== undefined) {
    step.tool_calls = toolCalls.map((call, index) =>
      parseToolCall(call, `${path}.tool_calls[${index}]`),
    );
  }

  const observation = objectField(object, "observation", path, "v1-invalid-tool-or-observation");
  if (observation !== undefined) {
    onlyFields(observation, `${path}.observation`, ["results"]);
    const results = arrayField(
      observation,
      "results",
      `${path}.observation`,
      "v1-invalid-tool-or-observation",
    );
    if (results === undefined) {
      refuse("v1-invalid-tool-or-observation", `${path}.observation.results`, "is required");
    }
    step.observation = results.map((result, index) =>
      parseResult(result, `${path}.observation.results[${index}]`, minor),
    );
  }

  const metrics = present(object, "metrics");
  if (metrics !== undefined) step.metrics = parseMetrics(metrics, `${path}.metrics`);

  const llmCalls = integerField(object, "llm_call_count", path, "v1-invalid-llm-call-count");
  if (llmCalls !== undefined) {
    if (llmCalls < 0) refuse("v1-invalid-llm-call-count", `${path}.llm_call_count`, "is negative");
    step.llm_call_count = llmCalls;
  }
}

function parseStep(value: unknown, path: string, minor: number): V1Step {
  const object = expectObject(value, path, "v1-invalid-step");
  onlyFields(object, path, STEP_FIELDS);

  const stepId = integerField(object, "step_id", path, "v1-invalid-step");
  const source = stringField(object, "source", path, "v1-invalid-step");
  const message = present(object, "message");
  if (stepId === undefined || stepId < 1) {
    refuse("v1-invalid-step", `${path}.step_id`, "is not an integer from 1");
  }
  if (source === undefined || !SOURCES.has(source)) {
    refuse("v1-invalid-step", `${path}.source`, `"${source}" is not system, user, or agent`);
  }
  if (message === undefined) refuse("v1-invalid-step", `${path}.message`, "is required");

  const step: Mutable<V1Step> = {
    step_id: stepId,
    source: source as StepSource,
    message: parseContent(message, `${path}.message`, minor),
  };
  parseStepDetails(object, path, step);
  parseStepActivity(object, path, minor, step);

  return step;
}

function checkStepRules(step: V1Step, path: string): void {
  if (step.source !== "agent") {
    const agentOnly = AGENT_ONLY_FIELDS.find((field) => step[field] !== undefined);
    if (agentOnly !== undefined) {
      refuse(
        "v1-invalid-step",
        `${path}.${agentOnly}`,
        `is only valid on an agent step, not a ${step.source} step`,
      );
    }
  }

  if (step.llm_call_count === 0 && step.source === "agent") {
    if (step.metrics !== undefined) {
      refuse("v1-invalid-llm-call-count", `${path}.metrics`, "is set with llm_call_count 0");
    }
    if (step.reasoning_content !== undefined) {
      refuse(
        "v1-invalid-llm-call-count",
        `${path}.reasoning_content`,
        "is set with llm_call_count 0",
      );
    }
  }

  const callIds = new Set((step.tool_calls ?? []).map((call) => call.tool_call_id));
  (step.observation ?? []).forEach((result, index) => {
    if (result.source_call_id === undefined || callIds.has(result.source_call_id)) return;
    refuse(
      "v1-invalid-tool-or-observation",
      `${path}.observation.results[${index}].source_call_id`,
      `"${result.source_call_id}" matches no tool_call_id of the step`,
    );
  });
}

function parseAgent(value: unknown, path: string): V1Agent {
  const object = expectObject(value, path, "v1-invalid-trajectory");
  onlyFields(object, path, AGENT_FIELDS);

  const name = stringField(object, "name", path, "v1-invalid-trajectory");
  const version = stringField(object, "version", path, "v1-invalid-trajectory");
  if (name === undefined || name === "")
    refuse("v1-invalid-trajectory", `${path}.name`, "is required");
  if (version === undefined) refuse("v1-invalid-trajectory", `${path}.version`, "is required");

  const agent: Mutable<V1Agent> = { name, version };
  const modelName = stringField(object, "model_name", path, "v1-invalid-trajectory");
  const tools = arrayField(object, "tool_definitions", path, "v1-invalid-trajectory");
  const extra = objectField(object, "extra", path, "v1-invalid-trajectory");
  if (modelName !== undefined) agent.model_name = modelName;
  if (tools !== undefined) {
    agent.tool_definitions = tools.map((tool, index) =>
      expectObject(tool, `${path}.tool_definitions[${index}]`, "v1-invalid-trajectory"),
    );
  }
  if (extra !== undefined) agent.extra = extra;

  return agent;
}

function checkSubagents(trajectory: V1Trajectory, path: string): void {
  const embedded = new Set<string>();
  (trajectory.subagent_trajectories ?? []).forEach((child, index) => {
    const childPath = `${path}.subagent_trajectories[${index}]`;
    if (child.trajectory_id === undefined || child.trajectory_id === "") {
      refuse(
        "v1-invalid-subagent-ref",
        `${childPath}.trajectory_id`,
        "is required on an embedded subagent",
      );
    }
    if (embedded.has(child.trajectory_id)) {
      refuse(
        "v1-invalid-subagent-ref",
        `${childPath}.trajectory_id`,
        `"${child.trajectory_id}" repeats`,
      );
    }
    embedded.add(child.trajectory_id);
  });

  trajectory.steps.forEach((step, stepIndex) => {
    (step.observation ?? []).forEach((result, resultIndex) => {
      (result.subagent_trajectory_ref ?? []).forEach((ref, refIndex) => {
        const unresolved =
          ref.trajectory_path === undefined &&
          ref.trajectory_id !== undefined &&
          !embedded.has(ref.trajectory_id);
        if (!unresolved) return;
        refuse(
          "v1-invalid-subagent-ref",
          `${path}.steps[${stepIndex}].observation.results[${resultIndex}].subagent_trajectory_ref[${refIndex}]`,
          `trajectory_id "${ref.trajectory_id}" is not among the embedded subagent_trajectories`,
        );
      });
    });
  });
}

/** The optional trajectory fields around the steps: notes, metrics, the continuation, and embedded subagents. */
function parseTrajectoryDetails(
  object: JsonObject,
  path: string,
  trajectory: Mutable<V1Trajectory>,
): void {
  const notes = stringField(object, "notes", path, "v1-invalid-trajectory");
  const ref = stringField(object, "continued_trajectory_ref", path, "v1-invalid-trajectory");
  const extra = objectField(object, "extra", path, "v1-invalid-trajectory");
  const finalMetrics = present(object, "final_metrics");
  const subagents = arrayField(object, "subagent_trajectories", path, "v1-invalid-subagent-ref");
  if (notes !== undefined) trajectory.notes = notes;
  if (ref !== undefined) trajectory.continued_trajectory_ref = ref;
  if (extra !== undefined) trajectory.extra = extra;
  if (finalMetrics !== undefined) {
    trajectory.final_metrics = parseFinalMetrics(finalMetrics, `${path}.final_metrics`);
  }
  if (subagents !== undefined) {
    trajectory.subagent_trajectories = subagents.map((child, index) =>
      parseTrajectory(child, `${path}.subagent_trajectories[${index}]`),
    );
  }
}

function parseTrajectory(value: unknown, path: string): V1Trajectory {
  const object = expectObject(value, path, "v1-invalid-trajectory");
  onlyFields(object, path, TRAJECTORY_FIELDS);

  const version = stringField(object, "schema_version", path, "v1-invalid-schema-version");
  const match = version === undefined ? null : SCHEMA_VERSION.exec(version);
  if (match === null) {
    refuse(
      "v1-invalid-schema-version",
      `${path}.schema_version`,
      `${JSON.stringify(version)} is not ATIF-v1.0 to ATIF-v1.8`,
    );
  }
  const minor = Number(match[1]);

  const sessionId = stringField(object, "session_id", path, "v1-invalid-session-id");
  const trajectoryId = stringField(object, "trajectory_id", path, "v1-invalid-session-id");
  if (minor <= 6 && (sessionId === undefined || sessionId === "")) {
    refuse("v1-invalid-session-id", `${path}.session_id`, `is required in ${version}`);
  }

  const steps = arrayField(object, "steps", path, "v1-invalid-step");
  if (steps === undefined || steps.length === 0) {
    refuse("v1-invalid-step", `${path}.steps`, "is required and non-empty");
  }

  const trajectory: Mutable<V1Trajectory> = {
    schema_version: version as string,
    minor,
    agent: parseAgent(present(object, "agent"), `${path}.agent`),
    steps: steps.map((step, index) => parseStep(step, `${path}.steps[${index}]`, minor)),
    raw: object,
  };
  trajectory.steps.forEach((step, index) => {
    if (step.step_id !== index + 1) {
      refuse(
        "v1-invalid-step",
        `${path}.steps[${index}].step_id`,
        `is ${step.step_id}, not ${index + 1}`,
      );
    }
    checkStepRules(step, `${path}.steps[${index}]`);
  });

  if (sessionId !== undefined && sessionId !== "") trajectory.session_id = sessionId;
  if (trajectoryId !== undefined && trajectoryId !== "") trajectory.trajectory_id = trajectoryId;
  parseTrajectoryDetails(object, path, trajectory);
  checkSubagents(trajectory, path);

  return trajectory;
}

/**
 * Parses the text of one ATIF v1.0 to v1.8 document. A UTF-8 byte order mark is stripped and recorded in
 * `warnings`, the one leniency a v1 reader shares with the v2 reader.
 *
 * @param label - how refusals name the document: "the document", or the path a parent named it by
 * @throws {AtifError} the JSON is malformed, or the document breaks a v1 rule
 */
export function parseV1Document(text: string, label: string, warnings: Finding[]): V1Trajectory {
  const body = stripBom(text);
  if (body.stripped) {
    warnings.push({
      rule: "reader-stripped-bom",
      message: `stripped a UTF-8 byte order mark from ${label}`,
    });
  }

  let value: unknown;
  try {
    value = parseJson(body.text);
  } catch (error) {
    if (error instanceof AtifError) throw error;
    const reason = messageOf(error);
    throw new AtifError("invalid-json", `${label}: ${reason}`);
  }

  return parseTrajectory(value, label);
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/**
 * A valid v1 timestamp as RFC 3339 UTC: a date alone or a naive date-time is read as UTC, an offset is folded
 * into UTC, and the fraction keeps its digits as written up to nine, the nanosecond precision the migration
 * reference keeps.
 */
export function normalizeV1Timestamp(raw: string): NormalizedTimestamp {
  const dateOnly = DATE_ONLY.exec(raw);
  if (dateOnly !== null) {
    return { value: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00Z`, naive: true };
  }

  const match = DATE_TIME.exec(raw) as RegExpExecArray;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second = "0",
    fraction,
    zulu,
    sign,
    offsetHours,
    offsetMinutes,
  ] = match;
  const leap = Number(second) === 60;
  const utc = utcMs(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    leap ? 59 : Number(second),
  );
  const offset =
    sign === undefined
      ? 0
      : (sign === "-" ? -1 : 1) * (Number(offsetHours) * 60 + Number(offsetMinutes)) * 60_000;
  const date = new Date(utc - offset);
  const seconds = leap ? "60" : pad(date.getUTCSeconds());
  const fractionSuffix =
    fraction === undefined || fraction === "" ? "" : `.${fraction.slice(0, 9)}`;
  const value = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${seconds}${fractionSuffix}Z`;

  return { value, naive: zulu === undefined && sign === undefined };
}
