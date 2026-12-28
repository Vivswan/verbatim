// ATIF v2 into the conversation store. A step unchanged since the reader produced it is written from the record it
// retained, identity restamped, so everything agy stored survives; a step that changed is rendered from the ATIF
// alone, with the profile's blanked exemplar of its kind supplying what agy needs beside the text, so nothing
// removed in ATIF lingers. Every refusal names a path from the trajectory: a key the store has no home for, a
// value a field cannot hold, and the first field of the whole conversation that the reader, given every emitted
// record back from the wire, does not hand back as the document gave it; so nothing a conversion loses passes.

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  Action,
  ContentPart,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/records.ts";
import { verbatimExtension } from "../../../atif/records.ts";
import type { Mutable } from "../../../atif/util.ts";
import { messageOf } from "../../../error.ts";
import { isJsonObject } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import type { SessionDocument, SessionFiles, SessionTarget } from "../../records.ts";
import type {
  Conversation,
  ModelUsage,
  ProtoTimestamp,
  SideTables,
  StepKind,
  StepPayload,
  StoredStep,
  StoredToolCall,
  TrajectoryMetadata,
  TrajectoryRow,
} from "../records.ts";
import {
  EXEMPLAR,
  KIND_OF_TYPE,
  STEP_SOURCE,
  STEP_STATUS,
  STEP_TYPE,
  TRAJECTORY_META,
  UUID_SOURCE,
} from "../records.ts";
import { firstDifference } from "./difference.ts";
import { locate } from "./locate.ts";
import { stepsOf, trajectoryHeader } from "./read.ts";
import { hasEnumValue, STEP, TRAJECTORY_METADATA } from "./schema.ts";
import { writeConversation } from "./store.ts";
import { isoToTimestamp, ran, reasoningOf, textOf } from "./util.ts";

/** The project agy files a CLI conversation under when the metadata names none. */
const DEFAULT_PROJECT = "default-cli-project";

/** A whole string that is a UUID, the only id the writer keeps as given. */
const UUID = new RegExp(`^${UUID_SOURCE}$`, "i");

/** The enum a stop reason must name. */
const STOP_REASON_ENUM = "exa.codeium_common_pb.StopReason";

/** The enum a model name is kept under; a name outside it goes to the free-text model info. */
const MODEL_ENUM = "exa.codeium_common_pb.Model";

/** A text that spells a decimal. */
const DIGITS = /^\d+$/;

/** The largest error code the wire keeps. */
const UINT32_MAX = 4294967295;

/** The position a step is compared under, so the free-JSON positions of the difference table apply to it. */
const STEP_POSITION = "steps.0";

/** The side tables of a conversation written from nowhere. */
const NO_TABLES: SideTables = {
  gen_metadata: [],
  executor_metadata: [],
  parent_references: [],
  battle_mode_infos: [],
};

/**
 * The keys the store has a home for, per record kind: what the reader exposes and nothing more, so a key outside
 * them would be dropped on write; it is refused by its path instead.
 */
const KNOWN = {
  trajectory: ["agent", "start_time", "environments", "extensions"],
  agent: ["name", "version"],
  environment: ["cwd"],
  step: [
    "source",
    "start_time",
    "end_time",
    "content",
    "actions",
    "model",
    "metrics",
    "error",
    "stop_reason",
    "compaction",
    "extensions",
  ],
  action: [
    "action_id",
    "name",
    "arguments",
    "output",
    "errored",
    "error",
    "start_time",
    "end_time",
    "extensions",
  ],
  text: ["type", "text", "extensions"],
  reasoning: ["type", "reasoning", "extensions"],
  reasoningContent: ["text", "signature"],
  marker: ["type", "action_id", "extensions"],
  model: ["name"],
  metrics: [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "response_id",
  ],
  error: ["code", "message"],
  compaction: ["summary"],
} as const satisfies Record<string, readonly string[]>;

/** ATIF's token counts and the usage fields agy keeps them in. */
const USAGE_FIELDS = [
  ["input_tokens", "input_tokens"],
  ["output_tokens", "output_tokens"],
  ["cache_read_tokens", "cache_read_tokens"],
  ["cache_write_tokens", "cache_write_tokens"],
  ["reasoning_tokens", "thinking_output_tokens"],
] as const;

/** Decoded protobuf fields under construction. */
type Fields = Record<string, unknown>;

interface Identity {
  readonly conversationId: string;
  readonly trajectoryId: string;
}

/** A stored step as this module renders it: the envelope, the metadata, and one body under its field name. */
interface Built {
  readonly type: StepKind;
  readonly status: string;
  readonly metadata: Fields;
  readonly body: Fields;
  readonly error?: Fields;
}

function refuse(path: string, detail: string): never {
  throw new Error(`${path}: ${detail}`);
}

function isStoredStep(value: unknown): value is StoredStep {
  return isJsonObject(value) && isJsonObject(value.payload) && isJsonObject(value.columns);
}

function storedRecord(owner: Step | Action): StoredStep | undefined {
  const record = verbatimExtension("step", owner)?.record;

  return isStoredStep(record) ? record : undefined;
}

function exemplar(profile: Profile, kind: string): StoredStep | undefined {
  const record = profile.exemplars[kind];

  return isStoredStep(record) ? record : undefined;
}

function knownKeys(record: object, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) refuse(`${path}.${key}`, "agy's store has no home for it");
  }
}

// A step's content holds text, reasoning, and action markers; an action's output holds text alone.
function knownPart(part: ContentPart, path: string, inOutput: boolean): void {
  if (part.type === "text") {
    knownKeys(part, KNOWN.text, path);
  } else if (part.type === "action" && !inOutput) {
    knownKeys(part, KNOWN.marker, path);
  } else if (part.type === "reasoning" && !inOutput) {
    knownKeys(part, KNOWN.reasoning, path);
    knownKeys(part.reasoning, KNOWN.reasoningContent, `${path}.reasoning`);
  } else {
    refuse(`${path}.type`, `agy's store has no home for a ${part.type} part here`);
  }
}

function knownAction(action: Action, path: string): void {
  knownKeys(action, KNOWN.action, path);
  for (const [index, part] of (action.output ?? []).entries()) {
    knownPart(part, `${path}.output.${index}`, true);
  }
  if (action.error !== undefined) knownKeys(action.error, KNOWN.error, `${path}.error`);
}

// Every key of the step, and of what hangs off it, is one the store carries.
function knownStep(step: Step, path: string): void {
  knownKeys(step, KNOWN.step, path);
  for (const [index, part] of (step.content ?? []).entries()) {
    knownPart(part, `${path}.content.${index}`, false);
  }
  for (const [index, action] of (step.actions ?? []).entries()) {
    knownAction(action, `${path}.actions.${index}`);
  }
  if (step.model !== undefined) knownKeys(step.model, KNOWN.model, `${path}.model`);
  if (step.metrics !== undefined) knownKeys(step.metrics, KNOWN.metrics, `${path}.metrics`);
  if (step.error !== undefined) knownKeys(step.error, KNOWN.error, `${path}.error`);
  if (step.compaction !== undefined) {
    knownKeys(step.compaction, KNOWN.compaction, `${path}.compaction`);
  }
}

function knownHeader(header: Trajectory): void {
  knownKeys(header, KNOWN.trajectory, "trajectory");
  knownKeys(header.agent, KNOWN.agent, "trajectory.agent");
  for (const [index, environment] of (header.environments ?? []).entries()) {
    knownKeys(environment, KNOWN.environment, `trajectory.environments.${index}`);
  }
}

function timestampOf(path: string, text: string): ProtoTimestamp {
  try {
    return isoToTimestamp(text);
  } catch (error) {
    return refuse(path, messageOf(error));
  }
}

function timesOf(
  owner: { readonly start_time?: string; readonly end_time?: string },
  path: string,
): Fields {
  const times: Fields = {};
  if (owner.start_time !== undefined) {
    times.created_at = timestampOf(`${path}.start_time`, owner.start_time);
  }
  if (owner.end_time !== undefined) {
    times.completed_at = timestampOf(`${path}.end_time`, owner.end_time);
  }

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

// agy's wire drops a zero count, which would read back as none, and keeps a count as a decimal, which a JSON
// number past the safe integers cannot spell exactly; such a count is refused.
function count(path: string, value: number | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    refuse(path, `${value} cannot be stored; agy's wire keeps only a positive whole count`);
  }

  return String(value);
}

function usageOf(step: Step, path: string): ModelUsage | undefined {
  const counts = USAGE_FIELDS.flatMap(([field, stored]) => {
    const value = count(`${path}.metrics.${field}`, step.metrics?.[field]);

    return value === undefined ? [] : [[stored, value] as const];
  });
  const usage: Fields = Object.fromEntries(counts);
  if (step.metrics?.response_id !== undefined) usage.response_id = step.metrics.response_id;

  return Object.keys(usage).length === 0 ? undefined : (usage as ModelUsage);
}

// The metadata every model-produced step carries: its times, its source, its model, and its usage.
function modelMetadata(step: Step, source: string, path: string): Fields {
  const metadata: Fields = { ...timesOf(step, path), source, ...modelFields(step) };
  const usage = usageOf(step, path);
  if (usage !== undefined) {
    metadata.model_usage = { ...(metadata.model_usage as Fields | undefined), ...usage };
  }

  return metadata;
}

function errorFields(
  error: { readonly code?: string; readonly message?: string },
  path: string,
): Fields {
  const fields: Fields = {};
  if (error.message !== undefined) {
    fields.short_error = error.message;
    fields.full_error = error.message;
  }
  if (error.code !== undefined) {
    const code = Number(error.code);
    const canonical = DIGITS.test(error.code) && String(code) === error.code;
    if (!canonical || code < 1 || code > UINT32_MAX) {
      refuse(
        `${path}.code`,
        `${JSON.stringify(error.code)} is not a code agy's wire keeps: a decimal from 1 to ${UINT32_MAX}, spelled plainly`,
      );
    }
    fields.error_code = code;
  }

  return fields;
}

// A step's own error sits on the stored step itself, whatever its kind; an error step holds it in its body.
function stepError(step: Step, path: string): { readonly error?: Fields } {
  return step.error === undefined ? {} : { error: errorFields(step.error, `${path}.error`) };
}

function notCompaction(step: Step, path: string, kind: string): void {
  if (step.compaction !== undefined) {
    refuse(
      `${path}.compaction`,
      `a ${kind} step cannot be a compaction; agy's checkpoint is a step of its own`,
    );
  }
}

// Each text part is one of agy's text items; the response text is their join.
function userBuilt(step: Step, path: string): Built {
  notCompaction(step, path, "user");
  const items = (step.content ?? []).flatMap((part) =>
    part.type === "text" ? [{ text: part.text }] : [],
  );
  const body: Fields = { user_response: textOf(step.content) };
  if (items.length > 0) body.items = items;

  return {
    type: STEP_TYPE.userInput,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.user, path),
    body,
    ...stepError(step, path),
  };
}

// The store holds one signature per step: the first reasoning part's, as bytes spelled in canonical base64; a
// second signed part has no field to go to.
function signatureFields(step: Step, path: string): Fields {
  const fields: Fields = {};
  for (const [index, part] of (step.content ?? []).entries()) {
    if (part.type !== "reasoning" || part.reasoning.signature === undefined) continue;

    const at = `${path}.content.${index}.reasoning.signature`;
    if (fields.thinking_signature !== undefined) {
      refuse(at, "agy keeps one signature per step, and an earlier part carries it");
    }
    const { signature } = part.reasoning;
    if (Buffer.from(signature, "base64").toString("base64") !== signature) {
      refuse(at, "agy keeps the signature as bytes, spelled here as canonical base64");
    }
    fields.thinking_signature = signature;
  }

  return fields;
}

function plannerBuilt(step: Step, path: string): Built {
  notCompaction(step, path, "model");
  const body: Fields = { response: textOf(step.content), ...signatureFields(step, path) };
  const thinking = reasoningOf(step.content);
  if (thinking !== undefined) body.thinking = thinking;
  const calls = (step.actions ?? []).map(toolCallOf);
  if (calls.length > 0) body.tool_calls = calls;
  // agy stamps the provider's response id on the step's message id as well.
  if (step.metrics?.response_id !== undefined) body.message_id = step.metrics.response_id;
  if (step.stop_reason !== undefined) {
    if (!hasEnumValue(STOP_REASON_ENUM, step.stop_reason)) {
      refuse(
        `${path}.stop_reason`,
        `${JSON.stringify(step.stop_reason)} is not one of agy's stop reasons`,
      );
    }
    body.stop_reason = step.stop_reason;
  }

  return {
    type: STEP_TYPE.plannerResponse,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.model, path),
    body,
    ...stepError(step, path),
  };
}

function resultBuilt(action: Action, path: string): Built {
  if (action.error !== undefined && action.errored !== true) {
    refuse(`${path}.errored`, `action ${action.action_id} carries an error but is not errored`);
  }

  const errored = action.errored === true;
  const body: Fields = { args: argumentStrings(action) };
  if (action.output !== undefined) body.result = { result: textOf(action.output) };
  const built: Built = {
    type: STEP_TYPE.generic,
    status: errored ? STEP_STATUS.error : STEP_STATUS.done,
    metadata: {
      ...timesOf(action, path),
      source: STEP_SOURCE.model,
      tool_call: toolCallOf(action),
    },
    body,
  };
  if (!errored) return built;

  return { ...built, error: errorFields(action.error ?? {}, `${path}.error`) };
}

// A compaction step is agy's checkpoint: the summary, and the user requests before it that it stood for.
function checkpointBuilt(step: Step, requests: readonly string[], path: string): Built {
  if (textOf(step.content) !== "") {
    refuse(
      `${path}.content`,
      "a compaction step carries no text; agy's checkpoint holds only the summary",
    );
  }

  return {
    type: STEP_TYPE.checkpoint,
    status: STEP_STATUS.done,
    metadata: modelMetadata(step, STEP_SOURCE.system, path),
    body: {
      session_summary: step.compaction?.summary ?? "",
      captured_user_requests: requests.map((text) => ({ text })),
      render_latest_checkpoint: true,
    },
    ...stepError(step, path),
  };
}

function systemBuilt(step: Step, path: string): Built {
  const metadata = modelMetadata(step, STEP_SOURCE.system, path);
  if (step.error === undefined) {
    return {
      type: STEP_TYPE.systemMessage,
      status: STEP_STATUS.done,
      metadata,
      body: { message: textOf(step.content) },
    };
  }
  if (textOf(step.content) !== "") {
    refuse(
      `${path}.content`,
      "an error step carries no text; agy's error message holds only the error",
    );
  }

  return {
    type: STEP_TYPE.errorMessage,
    status: STEP_STATUS.done,
    metadata,
    body: { error: errorFields(step.error, `${path}.error`) },
  };
}

function builtOf(step: Step, requests: readonly string[], path: string): Built {
  if (step.source === "user") return userBuilt(step, path);
  if (step.source === "agent") return plannerBuilt(step, path);
  if (step.compaction !== undefined) return checkpointBuilt(step, requests, path);

  return systemBuilt(step, path);
}

// The records a step and the actions that ran retained from the read, when every one of them has one, in the
// order the store held them; a tool step read as a step of its own holds its record itself.
function retainedOf(step: Step): StoredStep[] | undefined {
  const own = storedRecord(step);
  if (own === undefined) return undefined;
  if (own.payload.type === STEP_TYPE.generic) return [own];

  const results: StoredStep[] = [];
  for (const action of step.actions ?? []) {
    const record = storedRecord(action);
    if (record !== undefined) results.push(record);
    else if (ran(action)) return undefined;
  }
  results.sort((a, b) => a.columns.idx - b.columns.idx);

  return [own, ...results];
}

// Unchanged since read: the reader, given the retained records, produces this very step, times by instant and
// extensions aside as the read-back compares.
function unchangedSinceRead(step: Step): StoredStep[] | undefined {
  const records = retainedOf(step);
  if (records === undefined) return undefined;

  const [produced, ...rest] = stepsOf(records);
  if (rest.length > 0) return undefined;

  return firstDifference(step, produced, STEP_POSITION) === undefined ? records : undefined;
}

// A changed step is rendered from the ATIF, whole: a model step with the results of the actions that ran, so a
// tool step read as a step of its own and then edited becomes a model step and its result; a step of a kind the
// reader never renders cannot be.
function renderedBuilt(step: Step, requests: readonly string[], path: string): Built[] {
  const own = storedRecord(step);
  if (own !== undefined && !(own.payload.type in KIND_OF_TYPE)) {
    refuse(
      path,
      `a step of kind ${own.payload.type} changed since it was read, and agy has no ATIF shape for it`,
    );
  }

  const actions = step.source === "agent" ? (step.actions ?? []) : [];
  const results = actions.flatMap((action, index) =>
    ran(action) ? [resultBuilt(action, `${path}.actions.${index}`)] : [],
  );

  return [builtOf(step, requests, path), ...results];
}

// The exemplar of the kind supplies what the step does not say, one level deep in each of the three sections;
// the kind names the body field too.
function rendered(built: Built, profile: Profile): StoredStep {
  const kind = KIND_OF_TYPE[built.type];
  const base = exemplar(profile, kind) ?? {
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

function stamped(step: StoredStep, idx: number, identity: Identity): StoredStep {
  const payload: Fields = {
    ...step.payload,
    metadata: {
      ...step.payload.metadata,
      source_trajectory_step_info: {
        trajectory_id: identity.trajectoryId,
        step_index: idx,
        cascade_id: identity.conversationId,
      },
    },
  };

  return { columns: { ...step.columns, idx }, payload: payload as unknown as StepPayload };
}

// The conversation as the store would hand it back: every payload and the metadata through their codecs, which
// drop what proto3 does not send; a step's type and status are named enums the wire keeps as given.
function throughWire(conversation: Conversation): Conversation {
  return {
    trajectory: conversation.trajectory,
    metadata: TRAJECTORY_METADATA.decode(TRAJECTORY_METADATA.encode(conversation.metadata)),
    tables: conversation.tables,
    steps: conversation.steps.map((record) => {
      const { type, status } = record.payload;

      return {
        columns: record.columns,
        payload: { ...STEP.decode(STEP.encode(record.payload)), type, status },
      };
    }),
  };
}

// The header's content: the agent is the harness identity and the environments the placement, both the
// writer's to set; everything else is the document's.
function contentOf(header: Trajectory): Omit<Trajectory, "agent" | "environments"> {
  const { agent: _harness, environments: _placement, ...content } = header;

  return content;
}

// What the reader makes of the whole conversation, back from the wire, is the trajectory as given: the header's
// content and every step, extensions aside and times by instant. The first field that is not is refused by its
// path, so a loss shows whichever conversion makes it and whichever step boundary it crosses.
function verified(trajectory: TrajectoryWithSteps, conversation: Conversation): void {
  const wired = throughWire(conversation);
  const produced = {
    trajectory: contentOf(trajectoryHeader(wired, "trajectory")),
    steps: stepsOf(wired.steps),
  };
  const given = { trajectory: contentOf(trajectory.trajectory), steps: trajectory.steps };
  const difference = firstDifference(given, produced, "");
  if (difference !== undefined) {
    refuse(
      difference,
      "does not come back from agy's store as given; the wire drops or reshapes it",
    );
  }
}

function storedStepsOf(steps: readonly Step[], profile: Profile, identity: Identity): StoredStep[] {
  const stored: StoredStep[] = [];
  const requests: string[] = [];
  for (const [index, step] of steps.entries()) {
    const path = `steps.${index}`;
    knownStep(step, path);
    const records =
      unchangedSinceRead(step) ??
      renderedBuilt(step, requests, path).map((built) => rendered(built, profile));
    stored.push(
      ...records.map((record, offset) => stamped(record, stored.length + offset, identity)),
    );
    if (step.source === "user") requests.push(textOf(step.content));
  }

  return stored;
}

/**
 * The conversation id a document's session goes by, as the writer names it: its session id, else its trajectory id,
 * whichever is a UUID; none when neither is, and the writer mints one.
 */
export function conversationIdOf(trajectory: TrajectoryWithSteps): string | undefined {
  const session = trajectory.session_id ?? "";
  if (UUID.test(session)) return session;

  return UUID.test(trajectory.trajectory_id) ? trajectory.trajectory_id : undefined;
}

function identityOf(trajectory: TrajectoryWithSteps): Identity {
  return {
    conversationId: conversationIdOf(trajectory) ?? crypto.randomUUID(),
    trajectoryId: UUID.test(trajectory.trajectory_id)
      ? trajectory.trajectory_id
      : crypto.randomUUID(),
  };
}

// The conversation the reader retained on the header, when it holds all three of its parts.
function trajectoryRecord(header: Trajectory): Conversation | undefined {
  const record = verbatimExtension("trajectory", header)?.record;
  if (!isJsonObject(record) || !isJsonObject(record.trajectory)) return undefined;
  if (!isJsonObject(record.metadata) || !isJsonObject(record.tables)) return undefined;

  return {
    trajectory: record.trajectory as unknown as TrajectoryRow,
    metadata: record.metadata as unknown as TrajectoryMetadata,
    tables: record.tables as unknown as SideTables,
    steps: [],
  };
}

// Unchanged since read: the reader, given the retained record, produces this very header in the fields the header
// owns, times by instant and extensions aside as the read-back compares; the agent and the environments are the
// writer's, so a change there changes nothing the record holds.
function unchangedHeader(header: Trajectory, record: Conversation): boolean {
  const produced = contentOf(trajectoryHeader(record, "trajectory.extensions"));

  return firstDifference(contentOf(header), produced, "") === undefined;
}

// agy records its workspace as a canonical file URL, with no trailing separator however the placement spells it.
function workspaceUri(target: SessionTarget): string {
  return pathToFileURL(resolve(target.workspace)).href;
}

// The trajectory row and metadata written. The identity is the writer's: trajectory_id, cascade_id, and
// root_conversation_id. The placement is the writer's: the first workspace URI, and the first workspace entry's
// folder URI. The start is derived: created_at from the ATIF start, or none. Every other field is the retained
// header's while the header is unchanged since read (trajectory_type, source, project_id, source_metadata,
// interaction_mode, further workspace URIs and entries, whatever else agy keeps), else the exemplar's, under
// agy's CLI trajectory type and source, with the default project where the exemplar names none.
function rowOf(retained: TrajectoryRow | undefined, identity: Identity): TrajectoryRow {
  return {
    ...(retained ?? TRAJECTORY_META),
    trajectory_id: identity.trajectoryId,
    cascade_id: identity.conversationId,
  };
}

function metadataOf(
  header: Trajectory,
  base: TrajectoryMetadata,
  identity: Identity,
  target: SessionTarget,
): TrajectoryMetadata {
  const workspace = workspaceUri(target);
  const { created_at: _retained, ...own } = base;
  const metadata: Fields = {
    ...own,
    root_conversation_id: identity.conversationId,
    workspace_uris: [workspace, ...(base.workspace_uris ?? []).slice(1)],
  };
  if (base.workspaces !== undefined) {
    const [first, ...more] = base.workspaces;
    metadata.workspaces = [{ ...first, workspace_folder_absolute_uri: workspace }, ...more];
  }
  if (header.start_time !== undefined) {
    metadata.created_at = timestampOf("trajectory.start_time", header.start_time);
  }

  return metadata as TrajectoryMetadata;
}

/**
 * Start a conversation under `id` with no steps yet, so that agy's resume of that id is its first turn; agy itself
 * refuses a resume of an id it never saw.
 *
 * @returns the database path
 * @throws {Error} the conversation already exists
 */
export function startConversation(id: string, target: SessionTarget): string {
  const path = locate(target.home, id);
  mkdirSync(dirname(path), { recursive: true });
  writeConversation(path, {
    trajectory: { trajectory_id: crypto.randomUUID(), cascade_id: id, ...TRAJECTORY_META },
    metadata: {
      created_at: isoToTimestamp(new Date().toISOString()),
      root_conversation_id: id,
      workspace_uris: [workspaceUri(target)],
      project_id: DEFAULT_PROJECT,
    },
    tables: NO_TABLES,
    steps: [],
  });

  return path;
}

/**
 * Write one ATIF trajectory as a new conversation under the target home, named by `conversationIdOf`, keeping its
 * trajectory id where it is a UUID and its metadata and side tables where its header is unchanged since they were read.
 *
 * @returns the conversation id agy resumes by, and the database path
 * @throws {Error} the document holds no trajectory or more than one, a field the store has no home for is
 *   present, the conversation read back would not be the document as given, or the conversation already exists
 */
export async function writeTrajectory(
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<SessionFiles> {
  const { trajectories } = document.trajectory;
  const [trajectory, ...rest] = trajectories;
  if (trajectory === undefined || rest.length > 0) {
    throw new Error(
      `antigravity writes one trajectory per conversation; the document has ${trajectories.length}`,
    );
  }

  const header = trajectory.trajectory;
  knownHeader(header);
  const identity = identityOf(trajectory);
  const record = trajectoryRecord(header);
  const retained = record !== undefined && unchangedHeader(header, record) ? record : undefined;
  const base: TrajectoryMetadata = retained?.metadata ?? {
    project_id: DEFAULT_PROJECT,
    ...(profile.exemplars[EXEMPLAR.trajectoryMetadata] as TrajectoryMetadata | undefined),
  };
  const conversation: Conversation = {
    trajectory: rowOf(retained?.trajectory, identity),
    metadata: metadataOf(header, base, identity, target),
    tables: retained?.tables ?? NO_TABLES,
    steps: storedStepsOf(trajectory.steps, profile, identity),
  };
  verified(trajectory, conversation);

  const path = locate(target.home, identity.conversationId);
  mkdirSync(dirname(path), { recursive: true });
  writeConversation(path, conversation);

  return { sessionId: identity.conversationId, paths: [path] };
}

/** A new conversation id: a UUID, the grammar the store's cascade and trajectory ids carry. */
export function mint(): string {
  return randomUUID();
}
