// A trajectory's steps as the store holds them: a step unchanged since the reader produced it is written from
// the record it retained, identity restamped, so everything agy stored survives; a step that changed is rendered
// from the ATIF alone, with the exemplar of its kind supplying what agy needs beside the text, so nothing removed
// in ATIF lingers. The writer builds the conversation from these; the walk renders the same way to see what the
// reader would give back, before anything is written.

import type { Action, Step } from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type {
  Conversation,
  ModelUsage,
  StepKind,
  StepPayload,
  StoredStep,
  StoredToolCall,
} from "../harness/records.ts";
import {
  KIND_OF_TYPE,
  MODEL_ENUM,
  STEP_SOURCE,
  STEP_STATUS,
  STEP_TYPE,
} from "../harness/records.ts";
import { hasEnumValue, STEP, TRAJECTORY_METADATA } from "../store/schema.ts";
import { unchangedSinceRead } from "./retained.ts";
import { isoToTimestamp, ran, reasoningOf, textOf } from "./util.ts";

/** ATIF's token counts and the usage fields agy keeps them in. */
const USAGE_FIELDS = [
  ["input_tokens", "input_tokens"],
  ["output_tokens", "output_tokens"],
  ["cache_read_tokens", "cache_read_tokens"],
  ["cache_write_tokens", "cache_write_tokens"],
  ["reasoning_tokens", "thinking_output_tokens"],
] as const;

// agy's checkpoint captures the last ten user requests, measured on 1.6.5 with thirteen before a compaction.
const CAPTURED_REQUESTS = 10;

/** Decoded protobuf fields under construction. */
type Fields = Record<string, unknown>;

/** The ids the writer stamps every step with: the conversation's and the trajectory's. */
export interface Identity {
  readonly conversationId: string;
  readonly trajectoryId: string;
}

/** The profile's blanked exemplar of a step kind, or none, which leaves a bare record. */
export type ExemplarOf = (kind: string) => StoredStep | undefined;

/** A stored step as this module renders it: the envelope, the metadata, and one body under its field name. */
interface Built {
  readonly type: StepKind;
  readonly status: string;
  readonly metadata: Fields;
  readonly body: Fields;
  readonly error?: Fields;
}

function timesOf(owner: { readonly start_time?: string; readonly end_time?: string }): Fields {
  const times: Fields = {};
  if (owner.start_time !== undefined) times.created_at = isoToTimestamp(owner.start_time);
  if (owner.end_time !== undefined) times.completed_at = isoToTimestamp(owner.end_time);

  return times;
}

// A call without arguments stays without the JSON text; `{}` is kept as `{}`.
function toolCallOf(action: Action): StoredToolCall {
  const call: Mutable<StoredToolCall> = { id: action.action_id, name: action.name };
  if (action.arguments !== undefined) call.arguments_json = JSON.stringify(action.arguments);

  return call;
}

// agy keeps a tool's arguments as strings: text as is, anything else as its JSON.
function argumentStrings(action: Action): Record<string, string> {
  return Object.fromEntries(
    Object.entries(action.arguments ?? {}).map(
      ([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)] as const,
    ),
  );
}

// agy names its models by an enum; a name outside it is kept as the model info's free-text name.
function modelFields(step: Step): Fields {
  const name = step.model?.name;
  if (name === undefined) return {};

  return hasEnumValue(MODEL_ENUM, name)
    ? { model_usage: { model: name } }
    : { model_info: { model_name: name } };
}

// The counts are uint64 on agy's wire, so they travel as decimal strings.
function usageOf(step: Step): ModelUsage | undefined {
  const counts = USAGE_FIELDS.flatMap(([field, stored]) => {
    const value = step.metrics?.[field];

    return value === undefined ? [] : [[stored, String(value)] as const];
  });
  const id = step.metrics?.response_id;
  const usage: Fields = {
    ...Object.fromEntries(counts),
    ...(id === undefined ? {} : { response_id: id }),
  };

  return Object.keys(usage).length === 0 ? undefined : (usage as ModelUsage);
}

// The metadata every model-produced step carries: its times, its source, its model, and its usage.
function modelMetadata(step: Step, source: string): Fields {
  const metadata: Fields = { ...timesOf(step), source, ...modelFields(step) };
  const usage = usageOf(step);
  if (usage !== undefined) {
    metadata.model_usage = { ...(metadata.model_usage as Fields | undefined), ...usage };
  }

  return metadata;
}

function errorFields(error: { readonly code?: string; readonly message?: string }): Fields {
  const fields: Fields = {};
  if (error.message !== undefined) {
    fields.short_error = error.message;
    fields.full_error = error.message;
  }
  if (error.code !== undefined) fields.error_code = Number(error.code);

  return fields;
}

// A step's own error sits on the stored step itself, whatever its kind; an error step holds it in its body.
function stepError(step: Step): { readonly error?: Fields } {
  return step.error === undefined ? {} : { error: errorFields(step.error) };
}

// Each text part is one of agy's text items; the response text is their join.
// agy renders a user step's settings change from its `user_config` against its `last_user_config`, `from None`
// where the last is absent (measured on 1.6.5: a written step after a checkpoint rendered the block); the exemplar is
// a first step with no last, so every user step after the first gets the exemplar's config as its last.
function userBuilt(step: Step, lastConfig: JsonObject | undefined): Built {
  const items = (step.content ?? []).flatMap((part) =>
    part.type === "text" ? [{ text: part.text }] : [],
  );
  const body: Fields = { user_response: textOf(step.content) };
  if (items.length > 0) body.items = items;
  if (lastConfig !== undefined) body.last_user_config = lastConfig;

  return {
    type: STEP_TYPE.userInput,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.user),
    body,
    ...stepError(step),
  };
}

// The store holds one signature per step: the first reasoning part's.
function signatureFields(step: Step): Fields {
  const signed = (step.content ?? []).find(
    (part) => part.type === "reasoning" && part.reasoning.signature !== undefined,
  );
  if (signed?.type !== "reasoning" || signed.reasoning.signature === undefined) return {};

  return { thinking_signature: signed.reasoning.signature };
}

function plannerBuilt(step: Step): Built {
  const body: Fields = { response: textOf(step.content), ...signatureFields(step) };
  const thinking = reasoningOf(step.content);
  if (thinking !== undefined) body.thinking = thinking;
  const calls = (step.actions ?? []).map(toolCallOf);
  if (calls.length > 0) body.tool_calls = calls;
  // agy stamps the provider's response id on the step's message id as well.
  if (step.metrics?.response_id !== undefined) body.message_id = step.metrics.response_id;
  if (step.stop_reason !== undefined) body.stop_reason = step.stop_reason;

  return {
    type: STEP_TYPE.plannerResponse,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.model),
    body,
    ...stepError(step),
  };
}

function resultBuilt(action: Action): Built {
  const errored = action.errored === true;
  const body: Fields = { args: argumentStrings(action) };
  if (action.output !== undefined) body.result = { result: textOf(action.output) };
  const built: Built = {
    type: STEP_TYPE.generic,
    status: errored ? STEP_STATUS.error : STEP_STATUS.done,
    metadata: {
      ...timesOf(action),
      source: STEP_SOURCE.model,
      tool_call: toolCallOf(action),
    },
    body,
  };
  if (!errored) return built;

  return { ...built, error: errorFields(action.error ?? {}) };
}

/** Where a checkpoint sits: its row, its ordinal among the checkpoints, and the row of the one before it. */
interface CheckpointPlace {
  readonly row: number;
  readonly ordinal: number;
  readonly previousRow: number;
}

// A compaction step is agy's checkpoint: the summary, the last ten user requests it stood for, and its place as
// agy 1.6.5 stamps it (the ordinal and the previous checkpoint's row, a zero dropped as the wire drops it).
function checkpointBuilt(step: Step, requests: readonly string[], place: CheckpointPlace): Built {
  const body: Fields = {
    session_summary: step.compaction?.summary ?? "",
    captured_user_requests: requests.slice(-CAPTURED_REQUESTS).map((text) => ({ text })),
    included_step_index_end: place.row,
    render_latest_checkpoint: true,
  };
  if (place.ordinal > 0) body.checkpoint_index = place.ordinal;
  if (place.previousRow > 0) body.included_step_index_start = place.previousRow;

  return {
    type: STEP_TYPE.checkpoint,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.system),
    body,
    ...stepError(step),
  };
}

function systemBuilt(step: Step): Built {
  const metadata = modelMetadata(step, STEP_SOURCE.system);
  if (step.error === undefined) {
    return {
      type: STEP_TYPE.systemMessage,
      status: STEP_STATUS.done,
      metadata,
      body: { message: textOf(step.content) },
    };
  }

  return {
    type: STEP_TYPE.errorMessage,
    status: STEP_STATUS.done,
    metadata,
    body: { error: errorFields(step.error) },
  };
}

function builtOf(
  step: Step,
  requests: readonly string[],
  place: CheckpointPlace,
  lastConfig: JsonObject | undefined,
): Built {
  if (step.source === "user") return userBuilt(step, lastConfig);
  if (step.source === "agent") return plannerBuilt(step);
  if (step.compaction !== undefined) return checkpointBuilt(step, requests, place);

  return systemBuilt(step);
}

// A changed step is rendered from the ATIF, whole: a model step with the results of the actions that ran, so a
// tool step read as a step of its own and then edited becomes a model step and its result; a changed step of a
// kind the reader never renders was refused by the walk.
function renderedBuilt(
  step: Step,
  requests: readonly string[],
  place: CheckpointPlace,
  lastConfig: JsonObject | undefined,
): Built[] {
  const actions = step.source === "agent" ? (step.actions ?? []) : [];
  const results = actions.flatMap((action) => (ran(action) ? [resultBuilt(action)] : []));

  return [builtOf(step, requests, place, lastConfig), ...results];
}

// The exemplar of the kind supplies what the step does not say, one level deep in each of the three sections;
// the kind names the body field too.
function rendered(built: Built, exemplarOf: ExemplarOf): StoredStep {
  const kind = KIND_OF_TYPE[built.type];
  const base = exemplarOf(kind) ?? {
    columns: { idx: 0, step_format: 0, has_subtrajectory: 0 },
    payload: { type: built.type, status: built.status },
  };
  const baseBody = (base.payload as unknown as Fields)[kind];
  const payload: Fields = {
    ...base.payload,
    type: built.type,
    status: built.status,
    metadata: { ...base.payload.metadata, ...built.metadata },
    [kind]: { ...(isJsonObject(baseBody) ? baseBody : {}), ...built.body },
  };
  if (built.error !== undefined) payload.error = built.error;

  return { columns: base.columns, payload: payload as unknown as StepPayload };
}

// The identity keeps what agy stamped beside the three ids (a `metadata_index` on some of its own steps).
function stamped(step: StoredStep, idx: number, identity: Identity): StoredStep {
  const info = step.payload.metadata?.source_trajectory_step_info;
  const payload: Fields = {
    ...step.payload,
    metadata: {
      ...step.payload.metadata,
      source_trajectory_step_info: {
        ...(isJsonObject(info) ? info : {}),
        trajectory_id: identity.trajectoryId,
        step_index: idx,
        cascade_id: identity.conversationId,
      },
    },
  };

  return { columns: { ...step.columns, idx }, payload: payload as unknown as StepPayload };
}

/**
 * The stored steps as the store would hand them back: every payload through its codec, which drops what proto3
 * does not send; a step's type and status are named enums the wire keeps as given.
 */
export function wiredSteps(steps: readonly StoredStep[]): StoredStep[] {
  return steps.map((record) => {
    const { type, status } = record.payload;

    return {
      columns: record.columns,
      payload: { ...STEP.decode(STEP.encode(record.payload)), type, status },
    };
  });
}

/** The conversation as the store would hand it back: its metadata and every step through their codecs. */
export function throughWire(conversation: Conversation): Conversation {
  return {
    ...conversation,
    metadata: TRAJECTORY_METADATA.decode(TRAJECTORY_METADATA.encode(conversation.metadata)),
    steps: wiredSteps(conversation.steps),
  };
}

/**
 * The stored steps a trajectory's steps become: a step unchanged since read as its retained records, any other
 * rendered from the ATIF with the exemplar of its kind, each stamped with its place and the identity.
 */
export function storedStepsOf(
  steps: readonly Step[],
  exemplarOf: ExemplarOf,
  identity: Identity,
): StoredStep[] {
  const stored: StoredStep[] = [];
  const requests: string[] = [];
  const userConfig = exemplarOf(KIND_OF_TYPE[STEP_TYPE.userInput])?.payload.user_input?.user_config;
  let checkpoints = 0;
  let lastCheckpointRow = 0;
  for (const step of steps) {
    const place = { row: stored.length, ordinal: checkpoints, previousRow: lastCheckpointRow };
    const lastConfig = step.source === "user" && requests.length > 0 ? userConfig : undefined;
    const records =
      unchangedSinceRead(step) ??
      renderedBuilt(step, requests, place, lastConfig).map((built) => rendered(built, exemplarOf));
    stored.push(
      ...records.map((record, offset) => stamped(record, stored.length + offset, identity)),
    );
    if (step.source === "user") requests.push(textOf(step.content));
    if (step.compaction !== undefined) {
      checkpoints += 1;
      lastCheckpointRow = place.row;
    }
  }

  return stored;
}
