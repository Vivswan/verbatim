// The conversation store into ATIF v2. Every stored step becomes one ATIF step, except a tool step, which becomes
// the output of the action it answers on the model step before it; a tool step answering no such call becomes a
// model step of its own holding that one action, and a checkpoint becomes a compaction step. Nothing is dropped:
// each step's decoded payload and row columns ride under verbatim's namespace on the ATIF step or action it
// became, the text agy injected on its own behalf is marked `injected`, and the trajectory keeps the store's own
// identity rows and side tables. A step's model name comes from the generator rows, decoded once per read, and the
// agent's model is the last model step's, since the store has no field for a conversation's own. A result stored as
// agy's preview of a long output gives back the whole text from the file beside the store, where it stands.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Array as Arr, Result } from "effect";
import { base64 } from "rfc4648";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  ErrorInfo,
  Extensions,
  ModelMetadata,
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
import { verifiedAt } from "../../contract/harness/harness.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { stopReasonOf } from "../harness/end-state.ts";
import type {
  ActionCall,
  Conversation,
  ConversationHeader,
  ErrorDetails,
  GeneratorMetadata,
  SideRow,
  StepNames,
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
import { GENERATOR_METADATA } from "../store/schema.ts";
import { readConversation } from "../store/store.ts";
import { locate, outputBeside } from "./locate.ts";
import { cutOf, timestampToIso } from "./util.ts";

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

// The call an action is made of (the wire drops an empty id or name, and an action needs both), or its defect by
// its place in the payload, the id first, since the reader pairs a result with its call by it.
function actionCallAt(call: StoredToolCall, place: string): Result.Result<ActionCall, string> {
  const { id, name } = call;
  if (id === undefined)
    return Result.fail(`${place} has no id, by which the reader pairs a result with it`);
  if (name === undefined) return Result.fail(`${place} has no name`);

  return Result.succeed({ ...call, id, name });
}

// The calls of a reply as actions are made of them, or the first call's defect by its place.
function replyCalls(step: StoredStep): Result.Result<ActionCall[], string> {
  return Result.all(
    (step.payload.planner_response?.tool_calls ?? []).map((call, position) =>
      actionCallAt(call, `planner_response.tool_calls[${position}]`),
    ),
  );
}

// The reader's refusal of a stored step, by its row and the defect's place in its payload.
function refusalOf(step: StoredStep, defect: string): Error {
  return new Error(`step ${step.columns.idx}: ${defect}`);
}

/**
 * The whole text behind a result record holding agy's preview of a long output (GAPS `output-cut`), or nothing,
 * which leaves the preview as the output: the file beside the store for a read, the text about to be written there
 * for a write's read-back, the action's own for a kept step judged unchanged.
 */
export type WholeOutput = (record: StoredStep) => string | undefined;

function actionOf(call: ActionCall, result: StoredStep | undefined, whole: WholeOutput): Action {
  const action: Mutable<Action> = { action_id: call.id, name: call.name };
  // agy keeps the arguments as JSON text; `{}` stays an empty object, and a call without the text carries none.
  const parsed = call.arguments_json === undefined ? undefined : parsedObject(call.arguments_json);
  if (parsed !== undefined) action.arguments = parsed;
  if (result === undefined) return action;

  const answered: Mutable<Action> = { ...action, ...timesOf(result) };
  // proto3 drops an empty string, so an answered call's empty output is a result with no text.
  const outcome = result.payload.generic?.result;
  if (outcome !== undefined) answered.output = [textPart(whole(result) ?? outcome.result ?? "")];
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

// A generator row the reader cannot decode is no row agy wrote: the derive reads the model names and the context
// measure from the rows, so it is refused by its index (the conversion adds the verified version), never read as
// naming nothing.
function decodedGeneration(row: SideRow): GeneratorMetadata | undefined {
  if (typeof row.data !== "string") return undefined;

  try {
    return GENERATOR_METADATA.decode(base64.parse(row.data));
  } catch (error) {
    throw new Error(
      `gen_metadata row ${row.idx} does not decode as agy's CortexStepGeneratorMetadata: ${messageOf(error)}`,
    );
  }
}

/**
 * The `gen_metadata` rows decoded, one entry per row in row order, a row without a blob `undefined`.
 *
 * @throws {Error} a row's blob does not decode as agy's generator metadata, named by the row's index
 */
export function generationsOf(
  rows: readonly SideRow[],
): readonly (GeneratorMetadata | undefined)[] {
  return rows.map(decodedGeneration);
}

/** The configured names the generator rows give, by the rows of the steps each names and by the placeholder each names; a row naming no model gives none. */
export function stepNamesOf(generations: readonly (GeneratorMetadata | undefined)[]): StepNames {
  const byRow = new Map<number, string>();
  const byPlaceholder = new Map<string, string[]>();
  for (const generation of generations) {
    const { step_indices, chat_model } = generation ?? {};
    const name = chat_model?.model_display_name;
    if (name === undefined) continue;

    for (const row of step_indices ?? []) byRow.set(row, name);
    const placeholder = chat_model?.model;
    if (placeholder === undefined) continue;

    const given = byPlaceholder.get(placeholder) ?? [];
    if (!given.includes(name)) byPlaceholder.set(placeholder, [...given, name]);
  }

  return { byRow, byPlaceholder };
}

/**
 * A stored step's model name under the names the generator rows give (GAPS `model-name`): resolved to a name, or to
 * none where the step has no model; or unresolved, where no row names the step's row and the rows give its
 * placeholder two or more configured names.
 */
export type ModelName =
  | { readonly kind: "named"; readonly name: string | undefined }
  | {
      readonly kind: "unresolved";
      readonly placeholder: string;
      readonly names: readonly string[];
    };

/** The words a refusal gives an unresolved name: the placeholder, how many names the rows give it, and which. */
export function unresolvedWords(model: ModelName & { readonly kind: "unresolved" }): string {
  const names = model.names.map((name) => JSON.stringify(name)).join(", ");

  return `no generator row names its row, and the rows give its placeholder ${model.placeholder} ${model.names.length} configured names (${names})`;
}

// agy keeps a placeholder enum on the step and the configured name in the generator rows, which resolve the
// placeholder and nothing else: a step without one has no model, whatever row names its row. A checkpoint's
// summary call leaves no row, and a name agy does not recognize takes a placeholder by its spelling, which two
// names may share.
//   model_info.model_name        -> a name outside the enum, kept there by the writer
//   the row's model_display_name -> the configured name, by the step's row
//   the placeholder's name       -> the one configured name the rows give the step's placeholder
//   model_usage.model            -> the placeholder, where the rows give it no name
export function modelNameOf(step: StoredStep, names: StepNames): ModelName {
  const { model_info, model_usage } = step.payload.metadata ?? {};
  const own = isJsonObject(model_info) ? model_info.model_name : undefined;
  if (typeof own === "string") return { kind: "named", name: own };

  const placeholder = model_usage?.model;
  if (placeholder === undefined) return { kind: "named", name: undefined };

  const byRow = names.byRow.get(step.columns.idx);
  if (byRow !== undefined) return { kind: "named", name: byRow };

  const given = names.byPlaceholder.get(placeholder);
  if (given === undefined) return { kind: "named", name: placeholder };
  if (given.length === 1) return { kind: "named", name: given[0] };

  return { kind: "unresolved", placeholder, names: given };
}

// The model name of the call behind a step, where the step has one, and the call's usage; a step the rows leave
// unresolved refuses the read rather than guess between the names.
function modelFields(step: StoredStep, names: StepNames): Pick<Step, "model" | "metrics"> {
  const fields: Mutable<Pick<Step, "model" | "metrics">> = {};
  const model = modelNameOf(step, names);
  if (model.kind === "unresolved") {
    throw new Error(`step ${step.columns.idx}: ${unresolvedWords(model)}`);
  }
  if (model.name !== undefined) fields.model = { name: model.name };
  const metrics = metricsOf(step.payload);
  if (metrics !== undefined) fields.metrics = metrics;

  return fields;
}

// What every stored step gives its ATIF step besides its body: times, model and usage, the step's own error, and
// its record.
function envelopeOf(step: StoredStep, source: StepSource, names: StepNames): Mutable<Step> {
  const atif: Mutable<Step> = { source, ...timesOf(step), ...modelFields(step, names) };
  if (step.payload.type !== STEP_TYPE.errorMessage && step.payload.type !== STEP_TYPE.generic) {
    const error = errorInfo(step.payload);
    if (error !== undefined) atif.error = error;
  }
  atif.extensions = recordOf(step);

  return atif;
}

function agentStep(
  step: StoredStep,
  content: ContentPart[],
  actions: readonly Action[],
  names: StepNames,
): Step {
  for (const action of actions) content.push({ type: "action", action_id: action.action_id });

  const atif = envelopeOf(step, "agent", names);
  if (content.length > 0) atif.content = content;
  if (actions.length > 0) atif.actions = [...actions];
  const stop = stopReasonOf(step.payload.planner_response?.stop_reason, actions.length > 0);
  if (stop !== undefined) atif.stop_reason = stop;

  return atif;
}

// agy 1.6.5 stores two calls the model sent under one id as given and replays the first alone; ATIF holds one
// action per id, so the repeat is named by its ordinal, its result taken by position among the calls sharing the id.
function plannerStep(
  step: StoredStep,
  answered: readonly AnsweredCall[],
  names: StepNames,
  whole: WholeOutput,
): Step {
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
  const actions = answered.map(({ call, ordinal, result }) => {
    const action = actionOf(call, result, whole);

    return ordinal === 1 ? action : { ...action, action_id: repeatedCallId(call.id, ordinal) };
  });

  return agentStep(step, content, actions, names);
}

// A tool step with no call before it to answer: a model step holding the one action it names, the step's own
// record on the step, so that it writes back as the one tool step it was.
function orphanToolStep(
  step: StoredStep,
  call: ActionCall | undefined,
  names: StepNames,
  whole: WholeOutput,
): Step {
  if (call === undefined) return { ...agentStep(step, [], [], names), extensions: recordOf(step) };

  const { extensions: _onAction, ...action } = actionOf(call, step, whole);

  return { ...agentStep(step, [], [action], names), extensions: recordOf(step) };
}

// The user's text parts are agy's text items while every item is one and any says something; a slash command is
// an item of its own beside a text chunk holding what followed it (` keep it short`, or nothing), and the response
// holds the whole turn, which the request prints and the checkpoint captures (measured on 1.6.5 and 1.6.6), so a
// step with such an item, or whose items say nothing, keeps the one response text.
function userStep(step: StoredStep, names: StepNames): Step {
  const input = step.payload.user_input ?? {};
  const list = input.items ?? [];
  const items = list.flatMap((item) =>
    typeof item.text === "string" ? [textPart(item.text)] : [],
  );
  const response = input.user_response ?? "";
  const whole =
    list.some((item) => item.chunk !== "text") || items.every((item) => item.text === "");
  const content = whole && response !== "" ? [textPart(response)] : items;
  const atif = envelopeOf(step, "user", names);
  if (content.length > 0) atif.content = content;

  return atif;
}

function systemMessageStep(step: StoredStep, names: StepNames): Step {
  const message = step.payload.system_message?.message ?? "";
  const atif = envelopeOf(step, "system", names);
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

function errorMessageStep(step: StoredStep, names: StepNames): Step {
  const atif = envelopeOf(step, "system", names);
  const error = errorInfo(step.payload);
  if (error !== undefined) atif.error = error;

  return atif;
}

// agy's checkpoint is the model's summary of everything before it; the `/compact` user step before it is the
// trigger, so the compaction carries only the summary.
function checkpointStep(step: StoredStep, names: StepNames): Step {
  const summary = step.payload.checkpoint?.session_summary ?? "";
  const atif = envelopeOf(step, "system", names);
  atif.compaction = summary === "" ? {} : { summary };

  return atif;
}

// A step of a type the probe never produced keeps its record, its envelope, and the source its metadata names.
function opaqueStep(step: StoredStep, names: StepNames): Step {
  return envelopeOf(step, SOURCE_OF[step.payload.metadata?.source ?? ""] ?? "system", names);
}

/** A call of a reply, its ordinal among the reply's calls under its id, and the result that answered it, when one did. */
interface AnsweredCall {
  readonly call: ActionCall;
  readonly ordinal: number;
  readonly result: StoredStep | undefined;
}

/**
 * How the reader reads one record of a stored sequence: a reply, whose calls the tool steps right after it answer;
 * a result, folded into the reply before it; a tool step of its own, made of its own call when it has one; or a
 * step read on its own.
 */
export type Placement =
  | {
      readonly kind: "reply";
      readonly step: StoredStep;
      readonly answered: readonly AnsweredCall[];
    }
  | { readonly kind: "result"; readonly step: StoredStep }
  | { readonly kind: "orphan"; readonly step: StoredStep; readonly call: ActionCall | undefined }
  | { readonly kind: "plain"; readonly step: StoredStep };

/** A record read in its own right: any placement but a result's, which the reply before it reads. */
type Placed = Exclude<Placement, { readonly kind: "result" }>;

/** A placing with records in it: its first record, read in its own right, and every record's placement in order. */
export interface Placing {
  readonly head: Placed;
  readonly all: readonly [Placed, ...Placement[]];
}

/** The record the reader refuses placing a sequence, by its position in it, with the defect by its place in the payload. */
export interface Refused {
  readonly position: number;
  readonly step: StoredStep;
  readonly defect: string;
}

// The tool steps right after a reply answer its calls, matched by the id agy stamps on them: each takes the first
// call under its id not yet answered (two calls under one id take two results, by position), and a result with no
// such call ends the window and stays a step of its own.
function answersAfter(
  steps: readonly StoredStep[],
  index: number,
  calls: readonly ActionCall[],
): AnsweredCall[] {
  const unanswered = new Map<string, number[]>();
  const slots = calls.map((call, position) => {
    const queue = unanswered.get(call.id) ?? [];
    queue.push(position);
    unanswered.set(call.id, queue);

    return { call, ordinal: queue.length };
  });
  const results = new Map<number, StoredStep>();
  for (let next = index + 1; next < steps.length; next += 1) {
    const step = steps[next];
    if (step?.payload.type !== STEP_TYPE.generic) break;

    const id = step.payload.metadata?.tool_call?.id;
    if (id === undefined) break;

    const position = unanswered.get(id)?.shift();
    if (position === undefined) break;

    results.set(position, step);
  }

  return slots.map((slot, position) => ({ ...slot, result: results.get(position) }));
}

// How the reader reads the record at `position` of a sequence, a reply's window read with it, or the first call
// without an id or a name among what it reads of it, by its place.
function placementOf(
  steps: readonly StoredStep[],
  position: number,
  step: StoredStep,
): Result.Result<Placed, string> {
  switch (step.payload.type) {
    case STEP_TYPE.plannerResponse:
      return Result.map(
        replyCalls(step),
        (calls): Placed => ({
          kind: "reply",
          step,
          answered: answersAfter(steps, position, calls),
        }),
      );
    case STEP_TYPE.generic: {
      const own = step.payload.metadata?.tool_call;
      if (own === undefined) return Result.succeed({ kind: "orphan", step, call: undefined });

      return Result.map(
        actionCallAt(own, "metadata.tool_call"),
        (call): Placed => ({ kind: "orphan", step, call }),
      );
    }
    default:
      return Result.succeed({ kind: "plain", step });
  }
}

// How many records a reply's window took: one per call answered; none for any other record.
function foldedAfter(placed: Placed): number {
  return placed.kind === "reply"
    ? Arr.countBy(placed.answered, (slot) => slot.result !== undefined)
    : 0;
}

// The placing of a sequence from `start` on, `folded` records of it the window before `start` took, or the first
// record refused.
function placementsFrom(
  steps: readonly StoredStep[],
  start: number,
  folded: number,
): Result.Result<Placement[], Refused> {
  const placements: Placement[] = [];
  let left = folded;
  for (let position = start; position < steps.length; position += 1) {
    const step = steps[position];
    if (step === undefined) break;

    if (left > 0) {
      placements.push({ kind: "result", step });
      left -= 1;
      continue;
    }

    const placed = placementOf(steps, position, step);
    if (Result.isFailure(placed)) return Result.fail({ position, step, defect: placed.failure });

    placements.push(placed.success);
    left = foldedAfter(placed.success);
  }

  return Result.succeed(placements);
}

/**
 * The reader's placing of each record of a stored sequence, by position, or the first record it refuses: the one
 * reading `stepsOf` renders and the writer's walk judges each retained record under, so neither gives a tool
 * step a role the other does not.
 */
export function placementsOf(steps: readonly StoredStep[]): Result.Result<Placement[], Refused> {
  return placementsFrom(steps, 0, 0);
}

/** The placing of a sequence with records in it (`placementsOf`): its first record is read in its own right, never as a result. */
export function placingOf(
  steps: readonly [StoredStep, ...StoredStep[]],
): Result.Result<Placing, Refused> {
  const [first] = steps;
  const head = placementOf(steps, 0, first);
  if (Result.isFailure(head))
    return Result.fail({ position: 0, step: first, defect: head.failure });

  return Result.map(placementsFrom(steps, 1, foldedAfter(head.success)), (rest) => ({
    head: head.success,
    all: [head.success, ...rest],
  }));
}

// A step read on its own, by its type: the user's, a system message, an error, a checkpoint, or one of a type
// the probe never produced, kept opaque.
function plainStep(step: StoredStep, names: StepNames): Step {
  switch (step.payload.type) {
    case STEP_TYPE.userInput:
      return userStep(step, names);
    case STEP_TYPE.systemMessage:
      return systemMessageStep(step, names);
    case STEP_TYPE.errorMessage:
      return errorMessageStep(step, names);
    case STEP_TYPE.checkpoint:
      return checkpointStep(step, names);
    default:
      return opaqueStep(step, names);
  }
}

// The ATIF step a placed record renders as: none for a result, which its reply renders.
function placedStep(placed: Placement, names: StepNames, whole: WholeOutput): Step[] {
  switch (placed.kind) {
    case "reply":
      return [plannerStep(placed.step, placed.answered, names, whole)];
    case "result":
      return [];
    case "orphan":
      return [orphanToolStep(placed.step, placed.call, names, whole)];
    case "plain":
      return [plainStep(placed.step, names)];
  }
}

/** The ATIF steps a placing renders as, in order (`placementsOf`, then `stepsOf`), a result's whole text read through `whole`. */
export function stepsOfPlaced(
  placed: readonly Placement[],
  names: StepNames,
  whole: WholeOutput,
): Step[] {
  return placed.flatMap((entry) => placedStep(entry, names, whole));
}

/**
 * The ATIF steps of a stored step sequence, in order, each named by the model its row's generator row gives
 * (`stepNamesOf`); a tool step folds into the call before it that it answers (`placementsOf`), its whole text read
 * through `whole` where the record holds a preview.
 *
 * @throws {Error} a call the reader reads as an action has no id or no name, by the step's row and the call's place
 */
export function stepsOf(
  steps: readonly StoredStep[],
  names: StepNames,
  whole: WholeOutput,
): Step[] {
  const placed = Result.getOrThrowWith(placementsOf(steps), (refused) =>
    refusalOf(refused.step, refused.defect),
  );

  return stepsOfPlaced(placed, names, whole);
}

// The whole text a read gives back for a result stored as agy's preview: the brain's file by the record's row, where
// the mirror stands beside the database `path`; a store without it gives the preview (GAPS `output-cut`).
function wholeOutputsBeside(path: string, id: string): WholeOutput {
  return (record) => {
    if (cutOf(record.payload.generic?.result?.result ?? "") === undefined) return undefined;

    const file = outputBeside(path, id, record.columns.idx);

    return file !== undefined && isPresent(file) ? readFileSync(file, "utf8") : undefined;
  };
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

/**
 * The agent's model as the store gives it: the name of the last model step naming one, where one stands (a tool
 * step read as a step of its own names none). agy's store has no field for a conversation's own model, so the
 * writer puts the agent's name on every model step naming none, and a document naming it on the agent alone reads
 * back the same (GAPS `atif-fields`).
 */
export function agentModelOf(steps: readonly Step[]): ModelMetadata | undefined {
  const last = steps.findLast((step) => step.source === "agent" && step.model !== undefined);
  const name = last?.model?.name;

  return name === undefined ? undefined : { name };
}

function trajectoryOf(conversation: Conversation, path: string): TrajectoryWithSteps {
  const header = trajectoryHeader(conversation, path);
  const steps = stepsOf(
    conversation.steps,
    stepNamesOf(generationsOf(conversation.tables.gen_metadata)),
    wholeOutputsBeside(path, conversation.trajectory.cascade_id),
  );
  const model = agentModelOf(steps);

  return {
    type: "trajectory",
    session_id: conversation.trajectory.cascade_id,
    trajectory_id: conversation.trajectory.trajectory_id,
    trajectory: model === undefined ? header : { ...header, agent: { ...header.agent, model } },
    steps,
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
