// The ATIF v1.0 to v1.8 document: its shape as a JSON Schema the reader holds a document to through ajv, the rules
// the schema cannot say (the archival timestamp grammar, the minor-version gates, step and subagent agreement), and
// the typed document built from what passed, each step's archival timestamp read once as RFC 3339 UTC.
//
// Each refusal names the suite's v1 slug at the field, spelled in the shared field grammar. The upgrade to v2
// records lives in read.ts.
import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import type { DataValidationCxt } from "ajv/dist/types/index.js";
import { isNull, omitBy } from "es-toolkit";
import { visit as visitNodes } from "neotraverse/safe";
import stripBom from "strip-bom";
import { checkKeyword } from "../../shared/ajv.ts";
import { isJsonObject, type JsonObject, type JsonValue, spelledField } from "../../shared/json.ts";
import { AtifError, type Finding, type RuleSlug, type StepSource } from "../document/records.ts";
import { floatLiteral, type Mutable, parseJson, parseTimestamp } from "../document/util.ts";

const SCHEMA_VERSION = /^ATIF-v1\.([0-8])$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// The archival ISO 8601 forms v1 files carry: T or space, optional seconds and fraction, Z or an offset
// with or without its colon, or no offset at all.
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))?$/;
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
// The suite's v1 rules by the record or field whose faults they name.
const RULE = {
  trajectory: "v1-invalid-trajectory",
  step: "v1-invalid-step",
  tool: "v1-invalid-tool-or-observation",
  part: "v1-invalid-content-part",
  ref: "v1-invalid-subagent-ref",
  version: "v1-invalid-schema-version",
  session: "v1-invalid-session-id",
  calls: "v1-invalid-llm-call-count",
} as const satisfies Record<string, RuleSlug>;
// The keyword a node names its rule with; a fault under a node without one takes the nearest rule above it.
const RULE_KEYWORD = "rule-slug";
// The v1 document as the spec lists it, every field beyond the list refused and a null on an optional field read
// as absent. `rule-integer` holds a number to an integer spelling and `rule-media-type` a source to its part's
// registered media types; a part's branches put the type first, then the payload its type wants.
const V1_SCHEMA: JsonObject = {
  $id: "verbatim:atif-v1",
  $ref: "#/$defs/Trajectory",
  $defs: {
    Trajectory: {
      type: "object",
      [RULE_KEYWORD]: RULE.trajectory,
      additionalProperties: false,
      required: ["schema_version", "agent", "steps"],
      properties: {
        schema_version: {
          type: "string",
          pattern: SCHEMA_VERSION.source,
          [RULE_KEYWORD]: RULE.version,
        },
        session_id: { type: ["string", "null"], [RULE_KEYWORD]: RULE.session },
        trajectory_id: { type: ["string", "null"], [RULE_KEYWORD]: RULE.session },
        agent: { $ref: "#/$defs/Agent" },
        steps: {
          type: "array",
          minItems: 1,
          items: { $ref: "#/$defs/Step" },
          [RULE_KEYWORD]: RULE.step,
        },
        notes: { type: ["string", "null"] },
        final_metrics: { $ref: "#/$defs/FinalMetrics" },
        continued_trajectory_ref: { type: ["string", "null"] },
        extra: { type: ["object", "null"] },
        subagent_trajectories: {
          type: ["array", "null"],
          items: { $ref: "#/$defs/Trajectory" },
          [RULE_KEYWORD]: RULE.ref,
        },
      },
    },
    Agent: {
      type: "object",
      [RULE_KEYWORD]: RULE.trajectory,
      additionalProperties: false,
      required: ["name", "version"],
      properties: {
        name: { type: "string", minLength: 1 },
        version: { type: "string" },
        model_name: { type: ["string", "null"] },
        tool_definitions: { type: ["array", "null"], items: { type: "object" } },
        extra: { type: ["object", "null"] },
      },
    },
    Step: {
      type: "object",
      [RULE_KEYWORD]: RULE.step,
      additionalProperties: false,
      required: ["step_id", "source", "message"],
      properties: {
        step_id: { type: "integer", minimum: 1, "rule-integer": true },
        timestamp: { type: ["string", "null"] },
        source: { enum: ["system", "user", "agent"] },
        model_name: { type: ["string", "null"] },
        reasoning_effort: { type: ["string", "number", "null"] },
        message: { type: ["string", "array"], items: { $ref: "#/$defs/Part" } },
        reasoning_content: { type: ["string", "null"] },
        tool_calls: {
          type: ["array", "null"],
          items: { $ref: "#/$defs/ToolCall" },
          [RULE_KEYWORD]: RULE.tool,
        },
        observation: { $ref: "#/$defs/Observation" },
        metrics: { $ref: "#/$defs/Metrics" },
        is_copied_context: { type: ["boolean", "null"] },
        llm_call_count: {
          type: ["integer", "null"],
          minimum: 0,
          "rule-integer": true,
          [RULE_KEYWORD]: RULE.calls,
        },
        extra: { type: ["object", "null"] },
      },
    },
    ToolCall: {
      type: "object",
      [RULE_KEYWORD]: RULE.tool,
      additionalProperties: false,
      required: ["tool_call_id", "function_name", "arguments"],
      properties: {
        tool_call_id: { type: "string" },
        function_name: { type: "string" },
        arguments: { type: "object" },
        extra: { type: ["object", "null"] },
      },
    },
    Observation: {
      type: ["object", "null"],
      [RULE_KEYWORD]: RULE.tool,
      additionalProperties: false,
      required: ["results"],
      properties: { results: { type: "array", items: { $ref: "#/$defs/Result" } } },
    },
    Result: {
      type: "object",
      [RULE_KEYWORD]: RULE.tool,
      additionalProperties: false,
      properties: {
        source_call_id: { type: ["string", "null"] },
        content: {
          type: ["string", "array", "null"],
          items: { $ref: "#/$defs/Part" },
          [RULE_KEYWORD]: RULE.step,
        },
        subagent_trajectory_ref: {
          type: ["array", "null"],
          items: { $ref: "#/$defs/Ref" },
          [RULE_KEYWORD]: RULE.ref,
        },
        extra: { type: ["object", "null"] },
      },
    },
    Ref: {
      type: "object",
      [RULE_KEYWORD]: RULE.ref,
      additionalProperties: false,
      properties: {
        trajectory_id: { type: ["string", "null"] },
        session_id: { type: ["string", "null"] },
        trajectory_path: { type: ["string", "null"] },
        extra: { type: ["object", "null"] },
      },
    },
    Part: {
      type: "object",
      [RULE_KEYWORD]: RULE.part,
      additionalProperties: false,
      properties: {
        type: { type: "string" },
        text: { type: ["string", "null"] },
        source: { type: ["object", "null"] },
      },
      allOf: [
        { required: ["type"], properties: { type: { enum: ["text", "image", "audio"] } } },
        {
          if: { properties: { type: { const: "text" } } },
          then: {
            required: ["text"],
            properties: { text: { type: "string" }, source: { type: "null" } },
          },
          else: {
            required: ["source"],
            properties: { text: { type: "null" } },
            if: { properties: { type: { const: "image" } } },
            then: { properties: { source: { $ref: "#/$defs/ImageSource" } } },
            else: { properties: { source: { $ref: "#/$defs/AudioSource" } } },
          },
        },
      ],
    },
    ImageSource: {
      type: "object",
      [RULE_KEYWORD]: RULE.part,
      additionalProperties: false,
      required: ["media_type", "path"],
      properties: {
        media_type: { type: "string", "rule-media-type": "image" },
        path: { type: "string", minLength: 1 },
      },
    },
    AudioSource: {
      type: "object",
      [RULE_KEYWORD]: RULE.part,
      additionalProperties: false,
      required: ["media_type", "path"],
      properties: {
        media_type: { type: "string", "rule-media-type": "audio" },
        path: { type: "string", minLength: 1 },
        duration_sec: { type: ["number", "null"], minimum: 0 },
      },
    },
    Metrics: {
      type: ["object", "null"],
      [RULE_KEYWORD]: RULE.step,
      additionalProperties: false,
      properties: {
        prompt_tokens: { type: ["integer", "null"], "rule-integer": true },
        completion_tokens: { type: ["integer", "null"], "rule-integer": true },
        cached_tokens: { type: ["integer", "null"], "rule-integer": true },
        cost_usd: { type: ["number", "null"] },
        prompt_token_ids: {
          type: ["array", "null"],
          items: { type: "integer", "rule-integer": true },
        },
        completion_token_ids: {
          type: ["array", "null"],
          items: { type: "integer", "rule-integer": true },
        },
        logprobs: { type: ["array", "null"], items: { type: "number" } },
        extra: { type: ["object", "null"] },
      },
    },
    FinalMetrics: {
      type: ["object", "null"],
      [RULE_KEYWORD]: RULE.trajectory,
      additionalProperties: false,
      properties: {
        total_prompt_tokens: { type: ["integer", "null"], "rule-integer": true },
        total_completion_tokens: { type: ["integer", "null"], "rule-integer": true },
        total_cached_tokens: { type: ["integer", "null"], "rule-integer": true },
        total_cost_usd: { type: ["number", "null"] },
        total_steps: { type: ["integer", "null"], minimum: 0, "rule-integer": true },
        extra: { type: ["object", "null"] },
      },
    },
  },
};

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

/** A v1 step's timestamp: as written, in RFC 3339 UTC, and whether it carried no offset and was read as UTC. */
export interface V1Timestamp {
  readonly raw: string;
  readonly value: string;
  readonly naive: boolean;
}

/** A v1 step as parsed. */
export interface V1Step {
  readonly step_id: number;
  readonly timestamp?: V1Timestamp;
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

/** Throws the v1 refusal for `path`, naming the suite's rule slug. */
export function refuse(rule: RuleSlug, path: string, detail: string): never {
  throw new AtifError(rule, `${path}: ${detail}`);
}

function named(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** A source's media type as v1 registers it: an audio type lowered with its alias replaced, an image type as written. */
function registeredMediaType(kind: JsonValue, raw: string): string {
  if (kind !== "audio") return raw;

  const lowered = raw.trim().toLowerCase();

  return AUDIO_MEDIA_ALIASES[lowered] ?? lowered;
}

function integerSpelling(
  _value: number,
  _keyword: JsonValue,
  cxt: DataValidationCxt,
): Partial<ErrorObject> | undefined {
  const literal = floatLiteral(cxt.parentData, String(cxt.parentDataProperty));

  return literal === undefined ? undefined : { message: "is not an integer" };
}

function mediaTypeOfKind(value: string, kind: JsonValue): Partial<ErrorObject> | undefined {
  const allowed = kind === "audio" ? AUDIO_MEDIA_TYPES : IMAGE_MEDIA_TYPES;
  if (allowed.has(registeredMediaType(kind, value))) return undefined;

  return { message: `"${value}" is not a v1 ${String(kind)} media type` };
}

// The validator, compiled at load and below the checks its keywords name. A fault carries the schema node it
// sits under (verbose), which names its rule; a field's types are listed as the spec lists them (union types).
const validateV1: ValidateFunction<JsonObject> = new Ajv2020({
  strict: true,
  allowUnionTypes: true,
  allErrors: false,
  verbose: true,
})
  .addKeyword({ keyword: RULE_KEYWORD, schemaType: "string" })
  .addKeyword(checkKeyword("rule-integer", "integer", "boolean", integerSpelling))
  .addKeyword(checkKeyword("rule-media-type", "string", "string", mediaTypeOfKind))
  .compile<JsonObject>(V1_SCHEMA);

/** The rule named at `target` or the nearest node above it in the schema; a document earns one refusal, so the schema is walked to it each time. */
function ruleAround(target: object): RuleSlug | undefined {
  const found = visitNodes(V1_SCHEMA).find((node) => node.value === target);
  for (let node = found; node !== undefined; node = node.parent) {
    const named = isJsonObject(node.value) ? node.value[RULE_KEYWORD] : undefined;
    const rule = Object.values(RULE).find((candidate) => candidate === named);
    if (rule !== undefined) return rule;
  }

  return undefined;
}

/**
 * Refuses the document for the first fault the schema found: the rule named at or above the fault's node (a
 * missing property's own node first), the field in the shared field grammar, and what the schema says.
 */
function refuseSchemaFault(error: ErrorObject, document: JsonObject, label: string): never {
  const field = spelledField(error, document);
  // A dot comes only before a bare name, as the grammar spells a path; a quoted key opens with its bracket.
  const where = field.startsWith("[") ? `${label}${field}` : `${label}.${field}`;
  const extra = error.params.additionalProperty;
  if (typeof extra === "string") refuse(RULE.trajectory, where, "is not an ATIF v1 field");

  const missing = error.params.missingProperty;
  const properties: unknown = error.parentSchema?.properties;
  let at: object | undefined = error.parentSchema;
  if (typeof missing === "string" && isJsonObject(properties)) {
    const declared = properties[missing];
    if (isJsonObject(declared)) at = declared;
  }
  const rule = (at === undefined ? undefined : ruleAround(at)) ?? RULE.trajectory;
  if (typeof missing === "string") refuse(rule, where, "is required");

  refuse(rule, where, error.message ?? "does not match the v1 schema");
}

/**
 * An archival form respelled as RFC 3339 for the shared parser: a date alone is midnight, omitted seconds `00`,
 * a comma fraction a point, an offset with its colon, and no offset `Z`; nothing for a text outside the grammar.
 */
function respelled(raw: string): { readonly text: string; readonly naive: boolean } | undefined {
  if (DATE_ONLY.test(raw)) return { text: `${raw}T00:00:00Z`, naive: true };

  const match = DATE_TIME.exec(raw);
  if (match === null) return undefined;

  const [, year, month, day, hour, minute, second = "00", fraction, zulu, sign, hours, minutes] =
    match;
  const offset = sign === undefined ? "Z" : `${sign}${hours}:${minutes}`;
  const text = `${year}-${month}-${day}T${hour}:${minute}:${second}${fraction === undefined ? "" : `.${fraction}`}${offset}`;

  return { text, naive: zulu === undefined && sign === undefined };
}

/**
 * A v1 timestamp through the shared RFC 3339 parser, which holds the calendar and the offset, plus the two archival
 * rules it does not: a second of 60 at 23:59 UTC alone (where RFC 3339 and the v2 schema take it) and a UTC year of
 * four digits. The UTC spelling keeps the fraction to nine digits, the precision the migration reference keeps.
 *
 * date-fns' parseISO is no fit: it reads a naive time as local, refuses second 60, and keeps milliseconds.
 */
function readTimestamp(raw: string): V1Timestamp | undefined {
  const text = respelled(raw);
  const parsed = text === undefined ? undefined : parseTimestamp(text.text);
  if (text === undefined || parsed === undefined) return undefined;

  const utc = new Date(parsed.seconds * 1000);
  const fourDigitYear = utc.getUTCFullYear() >= 0 && utc.getUTCFullYear() <= 9999;
  const leapAtDayEnd = utc.getUTCHours() === 23 && utc.getUTCMinutes() === 59;
  if (!fourDigitYear || (parsed.leap && !leapAtDayEnd)) return undefined;

  const iso = utc.toISOString();
  const second = parsed.leap ? "60" : iso.slice(17, 19);
  const fraction = parsed.fraction === "" ? "" : `.${parsed.fraction.slice(0, 9)}`;

  return { raw, value: `${iso.slice(0, 17)}${second}${fraction}Z`, naive: text.naive };
}

/**
 * A record the schema admitted, as the type it was held to, without the nulls v1 reads as absent. The one place
 * the schema's guarantee becomes a type; every builder below narrows from here.
 */
function kept<T extends object>(object: JsonObject): Mutable<T> {
  return omitBy(object, isNull) as unknown as Mutable<T>;
}

/** A value the schema held to an object; anything else is a fault of the schema above, not of the document. */
function objectOf(value: JsonValue | undefined): JsonObject {
  if (!isJsonObject(value))
    throw new Error(`the v1 schema admitted ${JSON.stringify(value)} as an object`);

  return value;
}

/** A list the schema held to objects; absent or null is an empty list. */
function objectsOf(list: JsonValue | undefined): JsonObject[] {
  return Array.isArray(list) ? list.map(objectOf) : [];
}

function sourceOf(object: JsonObject, kind: "image" | "audio"): V1Source {
  const source = kept<V1Source>(object);
  source.media_type = registeredMediaType(kind, source.media_type);

  return source;
}

function partOf(object: JsonObject, path: string, minor: number): V1Part {
  const part = kept<
    { type: "text"; text: string } | { type: "image" | "audio"; source: JsonObject }
  >(object);
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "audio" && minor < 8) {
    refuse(RULE.part, `${path}.type`, "audio parts arrived in ATIF-v1.8");
  }

  return { type: part.type, source: sourceOf(part.source, part.type) };
}

function contentOf(value: JsonValue | undefined, path: string, minor: number): string | V1Part[] {
  if (typeof value === "string") return value;

  return objectsOf(value).map((part, index) => partOf(part, `${path}[${index}]`, minor));
}

function refOf(object: JsonObject, path: string, minor: number): V1Ref {
  const {
    trajectory_id: trajectoryId,
    session_id: sessionId,
    trajectory_path: trajectoryPath,
    extra,
  } = kept<V1Ref>(object);
  const ref: Mutable<V1Ref> = {};
  if (named(trajectoryId)) ref.trajectory_id = trajectoryId;
  if (sessionId !== undefined) ref.session_id = sessionId;
  if (named(trajectoryPath)) ref.trajectory_path = trajectoryPath;
  if (extra !== undefined) ref.extra = extra;

  const legacy = minor < 7 && named(sessionId);
  if (ref.trajectory_id === undefined && ref.trajectory_path === undefined && !legacy) {
    refuse(RULE.ref, path, "names neither trajectory_id nor trajectory_path");
  }

  return ref;
}

function resultOf(object: JsonObject, path: string, minor: number): V1Result {
  const { content, subagent_trajectory_ref: refs, ...rest } = object;
  const result = kept<V1Result>(rest);
  if (content !== undefined && content !== null) {
    result.content = contentOf(content, `${path}.content`, minor);
  }
  if (refs !== undefined && refs !== null) {
    result.subagent_trajectory_ref = objectsOf(refs).map((ref, index) =>
      refOf(ref, `${path}.subagent_trajectory_ref[${index}]`, minor),
    );
  }

  return result;
}

function stepOf(object: JsonObject, path: string, minor: number): V1Step {
  const { message, timestamp, tool_calls: calls, observation, metrics, ...rest } = object;
  const step: Mutable<V1Step> = {
    ...kept<Omit<V1Step, "message" | "timestamp" | "tool_calls" | "observation" | "metrics">>(rest),
    message: contentOf(message, `${path}.message`, minor),
  };
  if (typeof timestamp === "string") {
    const time = readTimestamp(timestamp);
    if (time === undefined) {
      refuse(RULE.step, `${path}.timestamp`, `"${timestamp}" is not an ISO 8601 timestamp`);
    }
    step.timestamp = time;
  }
  if (calls !== undefined && calls !== null) {
    step.tool_calls = objectsOf(calls).map((call) => kept<V1ToolCall>(call));
  }
  if (isJsonObject(observation)) {
    step.observation = objectsOf(observation.results).map((result, index) =>
      resultOf(result, `${path}.observation.results[${index}]`, minor),
    );
  }
  if (isJsonObject(metrics)) step.metrics = kept<V1Metrics>(metrics);

  return step;
}

function checkStepRules(step: V1Step, path: string): void {
  if (step.source !== "agent") {
    const agentOnly = AGENT_ONLY_FIELDS.find((field) => step[field] !== undefined);
    if (agentOnly !== undefined) {
      refuse(
        RULE.step,
        `${path}.${agentOnly}`,
        `is only valid on an agent step, not a ${step.source} step`,
      );
    }
  }

  if (step.llm_call_count === 0 && step.source === "agent") {
    if (step.metrics !== undefined) {
      refuse(RULE.calls, `${path}.metrics`, "is set with llm_call_count 0");
    }
    if (step.reasoning_content !== undefined) {
      refuse(RULE.calls, `${path}.reasoning_content`, "is set with llm_call_count 0");
    }
  }

  const callIds = new Set((step.tool_calls ?? []).map((call) => call.tool_call_id));
  (step.observation ?? []).forEach((result, index) => {
    if (result.source_call_id === undefined || callIds.has(result.source_call_id)) return;
    refuse(
      RULE.tool,
      `${path}.observation.results[${index}].source_call_id`,
      `"${result.source_call_id}" matches no tool_call_id of the step`,
    );
  });
}

function checkSubagents(trajectory: V1Trajectory, path: string): void {
  const embedded = new Set<string>();
  (trajectory.subagent_trajectories ?? []).forEach((child, index) => {
    const childPath = `${path}.subagent_trajectories[${index}]`;
    if (child.trajectory_id === undefined || child.trajectory_id === "") {
      refuse(RULE.ref, `${childPath}.trajectory_id`, "is required on an embedded subagent");
    }
    if (embedded.has(child.trajectory_id)) {
      refuse(RULE.ref, `${childPath}.trajectory_id`, `"${child.trajectory_id}" repeats`);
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
          RULE.ref,
          `${path}.steps[${stepIndex}].observation.results[${resultIndex}].subagent_trajectory_ref[${refIndex}]`,
          `trajectory_id "${ref.trajectory_id}" is not among the embedded subagent_trajectories`,
        );
      });
    });
  });
}

/** The typed trajectory from a document the schema admitted, with the rules the schema cannot say applied. */
function trajectoryOf(object: JsonObject, path: string): V1Trajectory {
  const {
    agent,
    steps,
    final_metrics: finalMetrics,
    subagent_trajectories: subagents,
    session_id: sessionId,
    trajectory_id: trajectoryId,
    ...rest
  } = object;
  const header =
    kept<Pick<V1Trajectory, "schema_version" | "notes" | "continued_trajectory_ref" | "extra">>(
      rest,
    );
  // The pattern above admits one trailing digit, the minor.
  const minor = Number(header.schema_version.slice(-1));
  if (minor <= 6 && (typeof sessionId !== "string" || sessionId === "")) {
    refuse(RULE.session, `${path}.session_id`, `is required in ${header.schema_version}`);
  }

  const trajectory: Mutable<V1Trajectory> = {
    ...header,
    minor,
    agent: kept<V1Agent>(objectOf(agent)),
    steps: objectsOf(steps).map((step, index) => stepOf(step, `${path}.steps[${index}]`, minor)),
    raw: object,
  };
  trajectory.steps.forEach((step, index) => {
    if (step.step_id !== index + 1) {
      refuse(RULE.step, `${path}.steps[${index}].step_id`, `is ${step.step_id}, not ${index + 1}`);
    }
    checkStepRules(step, `${path}.steps[${index}]`);
  });

  if (typeof sessionId === "string" && sessionId !== "") trajectory.session_id = sessionId;
  if (typeof trajectoryId === "string" && trajectoryId !== "")
    trajectory.trajectory_id = trajectoryId;
  if (isJsonObject(finalMetrics)) trajectory.final_metrics = kept<V1FinalMetrics>(finalMetrics);
  if (subagents !== undefined && subagents !== null) {
    trajectory.subagent_trajectories = objectsOf(subagents).map((child, index) =>
      trajectoryOf(child, `${path}.subagent_trajectories[${index}]`),
    );
  }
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
  if (body !== text) {
    warnings.push({
      rule: "reader-stripped-bom",
      message: `stripped a UTF-8 byte order mark from ${label}`,
    });
  }

  const document = parseJson(body, { label });
  if (!isJsonObject(document)) refuse(RULE.trajectory, label, "is not a JSON object");
  if (!validateV1(document)) {
    const errors = validateV1.errors ?? [];
    const fault = errors.find((error) => error.keyword !== "if") ?? errors[0];
    if (fault !== undefined) refuseSchemaFault(fault, document, label);
    refuse(RULE.trajectory, label, "does not match the v1 schema");
  }

  return trajectoryOf(document, label);
}
