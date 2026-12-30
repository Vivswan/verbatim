// The conversation store into ATIF v2. Every stored step becomes one ATIF step, except a tool step, which becomes
// the output of the action it answers on the model step before it; a tool step answering no such call becomes a
// model step of its own holding that one action, and a checkpoint becomes a compaction step. Nothing is dropped:
// each step's decoded payload and row columns ride under verbatim's namespace on the ATIF step or action it
// became, the text agy injected on its own behalf is marked `injected`, and the trajectory keeps the store's own
// identity rows and side tables.

import { fileURLToPath } from "node:url";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  ErrorInfo,
  Extensions,
  ReasoningContent,
  Step,
  StepMetrics,
  StepSource,
  TextPart,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import {
  ATIF_SCHEMA_VERSION,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, parsedObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records.ts";
import { verifiedAt } from "../../contract/records.ts";
import type {
  Conversation,
  ConversationHeader,
  ErrorDetails,
  StepPayload,
  StoredStep,
  StoredToolCall,
} from "../harness/records.ts";
import {
  HARNESS_NAME,
  INJECTED_SYSTEM_MESSAGE,
  repeatedCallId,
  STEP_SOURCE,
  STEP_STATUS,
  STEP_TYPE,
  STORE_VERSION,
  type TrajectoryMetadata,
} from "../harness/records.ts";
import { readConversation } from "../store/store.ts";
import { locate } from "./locate.ts";
import { timestampToIso } from "./util.ts";

const SOURCE_OF: Readonly<Record<string, StepSource>> = {
  [STEP_SOURCE.user]: "user",
  [STEP_SOURCE.model]: "agent",
  [STEP_SOURCE.system]: "system",
};

interface Timed {
  readonly start_time?: string;
  readonly end_time?: string;
}

// A stored step is JSON as decoded; the extension's type says so.
function recordOf(step: StoredStep): Extensions {
  return { [VERBATIM_EXTENSION_NAMESPACE]: { record: step as unknown as JsonObject } };
}

// The conversation's own start, its field named where the timestamp is outside its second.
function startOf(created_at: NonNullable<TrajectoryMetadata["created_at"]>): string {
  try {
    return timestampToIso(created_at);
  } catch (error) {
    throw new Error(`the trajectory metadata's created_at: ${messageOf(error)}`, { cause: error });
  }
}

// A timestamp outside its second refuses naming the step it sits on; the conversion's clause adds the version.
function timesOf(step: StoredStep): Timed {
  const timed: Mutable<Timed> = {};
  const { created_at, completed_at } = step.payload.metadata ?? {};
  try {
    if (created_at !== undefined) timed.start_time = timestampToIso(created_at);
    if (completed_at !== undefined) timed.end_time = timestampToIso(completed_at);
  } catch (error) {
    throw new Error(`step ${step.columns.idx}: ${messageOf(error)}`, { cause: error });
  }

  return timed;
}

function textPart(text: string): TextPart {
  return { type: "text", text };
}

function errorOf(payload: StepPayload): ErrorDetails | undefined {
  return payload.error ?? payload.error_message?.error;
}

function errorInfo(payload: StepPayload): ErrorInfo | undefined {
  const error = errorOf(payload);
  if (error === undefined) return undefined;

  const info: Mutable<ErrorInfo> = {};
  const message = error.full_error ?? error.short_error ?? error.model_error_message;
  if (error.error_code !== undefined) info.code = String(error.error_code);
  if (message !== undefined) info.message = message;

  return Object.keys(info).length === 0 ? undefined : info;
}

function actionOf(call: StoredToolCall, result: StoredStep | undefined): Action {
  const action: Mutable<Action> = { action_id: call.id, name: call.name };
  // agy keeps the arguments as JSON text; `{}` stays an empty object, and a call without the text carries none.
  const parsed = call.arguments_json === undefined ? undefined : parsedObject(call.arguments_json);
  if (parsed !== undefined) action.arguments = parsed;
  if (result === undefined) return action;

  const answered: Mutable<Action> = { ...action, ...timesOf(result) };
  // proto3 drops an empty string, so an answered call's empty output is a result with no text.
  const outcome = result.payload.generic?.result;
  if (outcome !== undefined) answered.output = [textPart(outcome.result ?? "")];
  if (result.payload.status === STEP_STATUS.error) {
    answered.errored = true;
    const error = errorInfo(result.payload);
    if (error !== undefined) answered.error = error;
  }
  answered.extensions = recordOf(result);

  return answered;
}

// ATIF's input covers the cache reads and writes; agy keeps the input left after them (GAPS `token-counts`), so the
// three add up, the sum standing wherever any of them does. agy's output covers its thinking as ATIF's covers the
// reasoning, so those pass as they are.
function metricsOf(payload: StepPayload): StepMetrics | undefined {
  const usage = payload.metadata?.model_usage;
  if (usage === undefined) return undefined;

  const metrics: Mutable<StepMetrics> = {};
  const inputs = [usage.input_tokens, usage.cache_read_tokens, usage.cache_write_tokens].flatMap(
    (count) => (count === undefined ? [] : [Number(count)]),
  );
  if (inputs.length > 0) metrics.input_tokens = inputs.reduce((sum, count) => sum + count, 0);
  if (usage.output_tokens !== undefined) metrics.output_tokens = Number(usage.output_tokens);
  if (usage.cache_read_tokens !== undefined) {
    metrics.cache_read_tokens = Number(usage.cache_read_tokens);
  }
  if (usage.cache_write_tokens !== undefined) {
    metrics.cache_write_tokens = Number(usage.cache_write_tokens);
  }
  if (usage.thinking_output_tokens !== undefined) {
    metrics.reasoning_tokens = Number(usage.thinking_output_tokens);
  }
  if (usage.response_id !== undefined) metrics.response_id = usage.response_id;

  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

// The model name and usage of the call behind a step, where the step has one.
function modelFields(step: StoredStep): Pick<Step, "model" | "metrics"> {
  const fields: Mutable<Pick<Step, "model" | "metrics">> = {};
  const { model_info, model_usage } = step.payload.metadata ?? {};
  const model =
    (isJsonObject(model_info) ? model_info.model_name : undefined) ?? model_usage?.model;
  if (typeof model === "string") fields.model = { name: model };
  const metrics = metricsOf(step.payload);
  if (metrics !== undefined) fields.metrics = metrics;

  return fields;
}

// What every stored step gives its ATIF step besides its body: times, model and usage, the step's own error, and
// its record.
function envelopeOf(step: StoredStep, source: StepSource): Mutable<Step> {
  const atif: Mutable<Step> = { source, ...timesOf(step), ...modelFields(step) };
  if (step.payload.type !== STEP_TYPE.errorMessage && step.payload.type !== STEP_TYPE.generic) {
    const error = errorInfo(step.payload);
    if (error !== undefined) atif.error = error;
  }
  atif.extensions = recordOf(step);

  return atif;
}

function agentStep(step: StoredStep, content: ContentPart[], actions: readonly Action[]): Step {
  for (const action of actions) content.push({ type: "action", action_id: action.action_id });

  const atif = envelopeOf(step, "agent");
  if (content.length > 0) atif.content = content;
  if (actions.length > 0) atif.actions = [...actions];
  const stop = step.payload.planner_response?.stop_reason;
  if (stop !== undefined) atif.stop_reason = stop;

  return atif;
}

// agy 1.6.5 stores two calls the model sent under one id as given and replays the first alone; ATIF holds one
// action per id, so the repeat is named by its ordinal, its result taken by position among the calls sharing the id.
function plannerStep(step: StoredStep, results: ReadonlyMap<string, StoredStep[]>): Step {
  const response = step.payload.planner_response ?? {};
  const content: ContentPart[] = [];
  const reasoning: Mutable<ReasoningContent> = {};
  if (response.thinking !== undefined && response.thinking !== "") {
    reasoning.text = response.thinking;
  }
  if (response.thinking_signature !== undefined && response.thinking_signature !== "") {
    reasoning.signature = response.thinking_signature;
  }
  if (Object.keys(reasoning).length > 0) content.push({ type: "reasoning", reasoning });
  if (response.response !== undefined && response.response !== "") {
    content.push(textPart(response.response));
  }
  const queues = new Map([...results].map(([id, list]) => [id, [...list]]));
  const seen = new Map<string, number>();
  const actions = (response.tool_calls ?? []).map((call) => {
    const ordinal = (seen.get(call.id) ?? 0) + 1;
    seen.set(call.id, ordinal);
    const action = actionOf(call, queues.get(call.id)?.shift());

    return ordinal === 1 ? action : { ...action, action_id: repeatedCallId(call.id, ordinal) };
  });

  return agentStep(step, content, actions);
}

// A tool step with no call before it to answer: a model step holding the one action it names, the step's own
// record on the step, so that it writes back as the one tool step it was.
function orphanToolStep(step: StoredStep): Step {
  const call = step.payload.metadata?.tool_call;
  if (call === undefined) return { ...agentStep(step, [], []), extensions: recordOf(step) };

  const { extensions: _onAction, ...action } = actionOf(call, step);

  return { ...agentStep(step, [], [action]), extensions: recordOf(step) };
}

// The user's text parts are agy's text items while any of them says something; a store whose items say nothing (a
// slash command is an item of its own beside an empty text chunk) keeps the one response text, as agy's own list
// of the user's requests does.
function userStep(step: StoredStep): Step {
  const input = step.payload.user_input ?? {};
  const items = (input.items ?? []).flatMap((item) =>
    typeof item.text === "string" ? [textPart(item.text)] : [],
  );
  const response = input.user_response ?? "";
  const content =
    items.every((item) => item.text === "") && response !== "" ? [textPart(response)] : items;
  const atif = envelopeOf(step, "user");
  if (content.length > 0) atif.content = content;

  return atif;
}

function systemMessageStep(step: StoredStep): Step {
  const message = step.payload.system_message?.message ?? "";
  const atif = envelopeOf(step, "system");
  if (message !== "") {
    atif.content = [
      {
        type: "text",
        text: message,
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: INJECTED_SYSTEM_MESSAGE } },
        },
      },
    ];
  }

  return atif;
}

function errorMessageStep(step: StoredStep): Step {
  const atif = envelopeOf(step, "system");
  const error = errorInfo(step.payload);
  if (error !== undefined) atif.error = error;

  return atif;
}

// agy's checkpoint is the model's summary of everything before it; the `/compact` user step before it is the
// trigger, so the compaction carries only the summary.
function checkpointStep(step: StoredStep): Step {
  const summary = step.payload.checkpoint?.session_summary ?? "";
  const atif = envelopeOf(step, "system");
  atif.compaction = summary === "" ? {} : { summary };

  return atif;
}

// A step of a type the probe never produced keeps its record, its envelope, and the source its metadata names.
function opaqueStep(step: StoredStep): Step {
  return envelopeOf(step, SOURCE_OF[step.payload.metadata?.source ?? ""] ?? "system");
}

// The tool steps right after a model step answer its calls, matched by the id agy stamps on them; an id takes as
// many results as it has calls, and a result beyond that ends the window and stays a step of its own.
function resultsAfter(
  steps: readonly StoredStep[],
  index: number,
  calls: readonly StoredToolCall[],
): { readonly results: ReadonlyMap<string, StoredStep[]>; readonly consumed: number } {
  const wanted = new Map<string, number>();
  for (const call of calls) wanted.set(call.id, (wanted.get(call.id) ?? 0) + 1);
  const results = new Map<string, StoredStep[]>();
  let consumed = 0;
  for (let next = index + 1; next < steps.length; next += 1) {
    const step = steps[next] as StoredStep;
    const id = step.payload.metadata?.tool_call?.id;
    if (step.payload.type !== STEP_TYPE.generic || id === undefined) break;

    const list = results.get(id) ?? [];
    if (list.length >= (wanted.get(id) ?? 0)) break;

    list.push(step);
    results.set(id, list);
    consumed += 1;
  }

  return { results, consumed };
}

/** The ATIF steps of a stored step sequence, in order; a tool step folds into the call before it that it answers. */
export function stepsOf(steps: readonly StoredStep[]): Step[] {
  const atif: Step[] = [];
  let index = 0;
  while (index < steps.length) {
    const step = steps[index] as StoredStep;
    switch (step.payload.type) {
      case STEP_TYPE.userInput:
        atif.push(userStep(step));
        break;
      case STEP_TYPE.plannerResponse: {
        const calls = step.payload.planner_response?.tool_calls ?? [];
        const { results, consumed } = resultsAfter(steps, index, calls);
        atif.push(plannerStep(step, results));
        index += consumed;
        break;
      }
      case STEP_TYPE.generic:
        atif.push(orphanToolStep(step));
        break;
      case STEP_TYPE.systemMessage:
        atif.push(systemMessageStep(step));
        break;
      case STEP_TYPE.errorMessage:
        atif.push(errorMessageStep(step));
        break;
      case STEP_TYPE.checkpoint:
        atif.push(checkpointStep(step));
        break;
      default:
        atif.push(opaqueStep(step));
    }
    index += 1;
  }

  return atif;
}

function workspaceOf(uri: string, path: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    throw new Error(
      `${path}: the conversation's workspace URI ${JSON.stringify(uri)} is not a file URL`,
    );
  }
}

/** The trajectory header the store gives: the harness identity, its start, its workspace, and its record. */
export function trajectoryHeader(conversation: ConversationHeader, path: string): Trajectory {
  const { trajectory, metadata, tables } = conversation;
  const workspace = metadata.workspace_uris?.[0];
  const environments = workspace === undefined ? [] : [{ cwd: workspaceOf(workspace, path) }];
  const start =
    metadata.created_at === undefined ? {} : { start_time: startOf(metadata.created_at) };

  return {
    agent: { name: HARNESS_NAME, version: STORE_VERSION },
    ...start,
    environments,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        harness: { name: HARNESS_NAME, version: STORE_VERSION },
        record: { trajectory: { ...trajectory }, metadata, tables } as unknown as JsonObject,
      },
    },
  };
}

function trajectoryOf(conversation: Conversation, path: string): TrajectoryWithSteps {
  return {
    type: "trajectory",
    session_id: conversation.trajectory.cascade_id,
    trajectory_id: conversation.trajectory.trajectory_id,
    trajectory: trajectoryHeader(conversation, path),
    steps: stepsOf(conversation.steps),
  };
}

// A decoded value the conversion cannot take (a timestamp outside its second, named by its step or field; a
// workspace that is no file URL, named by the database) refuses at the conversion with the verified version.
function convertedTrajectory(conversation: Conversation, path: string): TrajectoryWithSteps {
  try {
    return trajectoryOf(conversation, path);
  } catch (error) {
    throw new Error(`${messageOf(error)}; ${verifiedAt(STORE_VERSION)}`, { cause: error });
  }
}

/**
 * Read one conversation database into an ATIF document: one session, named by the conversation id, holding one
 * trajectory, named by agy's trajectory id. agy's store holds no media bytes, so the blobs are empty.
 *
 * @throws {Error} the file is not a conversation store with the tables this plug-in is verified at
 */
export async function readTrajectory(path: string): Promise<SessionDocument> {
  const conversation = readConversation(path);
  const trajectory = convertedTrajectory(conversation, path);
  const document: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    // The session record declares nothing the file derives (its times and rollup), and the store has no field
    // of its own for it.
    sessions: [{ type: "session", session_id: conversation.trajectory.cascade_id, session: {} }],
    trajectories: [trajectory],
    extensions: [],
  };

  return { trajectory: document, blobs: new Map() };
}

/**
 * The conversation under `home` with `id` as one document, or nothing when its database is not written yet.
 *
 * @throws {Error} the id is not one plain path segment, or the database is not a store with the tables this
 *   plug-in is verified at
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const path = locate(home, id);

  return isPresent(path) ? readTrajectory(path) : undefined;
}
