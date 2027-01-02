// A trajectory's steps as the store holds them: a step unchanged since the reader produced it is written from
// the record it retained, identity restamped, so everything agy stored survives; a step that changed is rendered
// from the ATIF alone, with the exemplar of its kind supplying what agy needs beside the text, so nothing removed
// in ATIF lingers. The generator rows beside them name the steps' rows, so their indices follow the kept records
// to their written rows. The writer builds the conversation from these; the walk renders the same way to see what
// the reader would give back, before anything is written.

import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { markedStep } from "../../../atif/document/model.ts";
import type { Action, Step } from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { textOf } from "../../../atif/document/util.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { enumNameOf } from "../harness/end-state.ts";
import type {
  ActionCall,
  Conversation,
  GeneratorMetadata,
  KeptHeader,
  ModelUsage,
  SideTables,
  StepKind,
  StepNames,
  StepPayload,
  StoredStep,
} from "../harness/records.ts";
import {
  type CapturedRequest,
  capturedEntryOf,
  capturedRequests,
  KIND_OF_TYPE,
  MODEL_ENUM,
  STEP_SOURCE,
  STEP_STATUS,
  STEP_TYPE,
} from "../harness/records.ts";
import {
  enumNumber,
  GENERATOR_METADATA,
  hasEnumValue,
  STEP,
  TRAJECTORY_METADATA,
} from "../store/schema.ts";
import type { AdmittedAction, AdmittedStep, RecordedStep } from "./admitted.ts";
import { outputPath } from "./locate.ts";
import { modelNameOf, stepNamesOf, type WholeOutput } from "./read.ts";
import { capturedOf, type Kept, unchangedSinceRead } from "./retained.ts";
import { blobToBase64, cutOutput, goMarshaled, ran, reasoningOf, tokensOf } from "./util.ts";

/** The tool whose result agy keeps as a preview past `OUTPUT_LIMIT`, the whole text in the brain's file (GAPS `output-cut`). */
const RUN_COMMAND = "run_command";

/** What a rendering read for its places alone (the walk's read-back) stamps: any identity and home, since the comparison sets the stamps aside and reads a preview's whole text back from the files the rendering names. */
export const RENDERING_IDENTITY: Identity = {
  conversationId: "00000000-0000-4000-8000-000000000000",
  trajectoryId: "00000000-0000-4000-8000-000000000001",
  home: "/",
};

/** Decoded protobuf fields under construction. */
type Fields = Record<string, unknown>;

/** The ids the writer stamps every step with, the conversation's and the trajectory's, and the home a preview's file path names under. */
export interface Identity {
  readonly conversationId: string;
  readonly trajectoryId: string;
  readonly home: string;
}

/** A file the writer puts beside the conversation: the whole text of a `run_command` result kept as a preview at `row`, the preview spelled under the writer's identity (rendered anew, or retained and restamped). */
interface OutputFile {
  readonly row: number;
  readonly text: string;
}

/** The profile's blanked exemplar of a step kind, or none, which leaves a bare record. */
export type ExemplarOf = (kind: string) => StoredStep | undefined;

/** Where a trajectory's step sits in the written conversation: its first written row, the records it is written as, and its retained records when kept as read. */
export interface WrittenPlace {
  readonly first: number;
  readonly records: readonly StoredStep[];
  readonly retained: Kept | undefined;
}

/** The stored steps a trajectory's steps become, where each step sits among them, the side tables beside them with the generator rows' step indices moved to the written rows, those rows decoded, and the files the previews among them name. */
export interface StoredSteps {
  readonly steps: StoredStep[];
  readonly places: readonly WrittenPlace[];
  readonly tables: SideTables;
  readonly generations: readonly (GeneratorMetadata | undefined)[];
  readonly files: readonly OutputFile[];
}

/** The side tables with their generator rows renumbered, those rows decoded, and the names they give the written rows. */
interface Renumbered {
  readonly tables: SideTables;
  readonly generations: readonly (GeneratorMetadata | undefined)[];
  readonly names: StepNames;
}

/** One record on its way to the store: the record, and the model name of the step it belongs to where it is the step's own. */
interface Outgoing {
  readonly record: StoredStep;
  readonly name: string | undefined;
}

/** A stored step as this module renders it: the envelope, the metadata, one body under its field name, and the file a preview in the body names. */
interface Built {
  readonly type: StepKind;
  readonly status: string;
  readonly metadata: Fields;
  readonly body: Fields;
  readonly error?: Fields;
  readonly file?: OutputFile;
}

/** Where a result record is written: under the identity, at its row. */
interface ResultSite {
  readonly identity: Identity;
  readonly row: number;
}

// A call without arguments stays without the JSON text; `{}` is kept as `{}`; the text is spelled as agy's own
// store holds it.
function toolCallOf(action: Action): ActionCall {
  const call: Mutable<ActionCall> = { id: action.action_id, name: action.name };
  if (action.arguments !== undefined) call.arguments_json = goMarshaled(action.arguments);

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

// agy names its models by an enum, whose zero the wire drops; a name outside it, and the zero's own name, are kept
// as the model info's free-text name, so each comes back as written.
function modelFields(step: Step): Fields {
  const name = step.model?.name;
  if (name === undefined) return {};

  return hasEnumValue(MODEL_ENUM, name) && enumNumber(MODEL_ENUM, name) !== 0
    ? { model_usage: { model: name } }
    : { model_info: { model_name: name } };
}

// The counts are uint64 on agy's wire, so they travel as decimal strings.
function usageOf(step: Step): ModelUsage | undefined {
  const counts = Object.entries(tokensOf(step.metrics)).map(
    ([stored, value]) => [stored, String(value)] as const,
  );
  const id = step.metrics?.response_id;
  const usage: Fields = {
    ...Object.fromEntries(counts),
    ...(id === undefined ? {} : { response_id: id }),
  };

  return Object.keys(usage).length === 0 ? undefined : (usage as ModelUsage);
}

// The metadata every model-produced step carries: its times (the instants the walk parsed), its source, its
// model, and its usage.
function modelMetadata(admitted: AdmittedStep, source: string): Fields {
  const metadata: Fields = { ...admitted.times, source, ...modelFields(admitted.step) };
  const usage = usageOf(admitted.step);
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
function userBuilt(admitted: AdmittedStep, lastConfig: JsonObject | undefined): Built {
  const { step } = admitted;
  const items = (step.content ?? []).flatMap((part) =>
    part.type === "text" ? [{ text: part.text }] : [],
  );
  const body: Fields = { user_response: textOf(step.content) };
  if (items.length > 0) body.items = items;
  if (lastConfig !== undefined) body.last_user_config = lastConfig;

  return {
    type: STEP_TYPE.userInput,
    status: STEP_STATUS.done,
    metadata: modelMetadata(admitted, STEP_SOURCE.user),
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

function plannerBuilt(admitted: AdmittedStep): Built {
  const { step } = admitted;
  const body: Fields = { response: textOf(step.content), ...signatureFields(step) };
  const thinking = reasoningOf(step.content);
  if (thinking !== undefined) body.thinking = thinking;
  const calls = (step.actions ?? []).map(toolCallOf);
  if (calls.length > 0) body.tool_calls = calls;
  // agy stamps the provider's response id on the step's message id as well.
  if (step.metrics?.response_id !== undefined) body.message_id = step.metrics.response_id;
  if (step.stop_reason !== undefined)
    body.stop_reason = enumNameOf(step.stop_reason, calls.length > 0);

  return {
    type: STEP_TYPE.plannerResponse,
    status: STEP_STATUS.done,
    metadata: modelMetadata(admitted, STEP_SOURCE.model),
    body,
    ...stepError(step),
  };
}

/** The file URL agy spells a result's output file under `site` with: the path as `outputPath` lays it. */
function outputUri(site: ResultSite): string {
  return pathToFileURL(outputPath(site.identity.home, site.identity.conversationId, site.row)).href;
}

// A `run_command` result past the limit is stored as agy's preview naming the file that holds the whole text, which
// the writer puts there (`output-cut`); within the limit, and under every other tool, the text stands as given.
function resultBody(action: Action, text: string, site: ResultSite): Pick<Built, "body" | "file"> {
  const uri = action.name === RUN_COMMAND && action.errored !== true ? outputUri(site) : undefined;
  const cut = uri === undefined ? undefined : cutOutput(text, uri);
  if (cut === undefined) return { body: { result: { result: text } } };

  return {
    body: { result: { result: cut, full_output_uri: uri } },
    file: { row: site.row, text },
  };
}

function resultBuilt(admitted: AdmittedAction, site: ResultSite): Built {
  const { action, times } = admitted;
  const errored = action.errored === true;
  const result: Pick<Built, "body" | "file"> =
    action.output === undefined ? { body: {} } : resultBody(action, textOf(action.output), site);
  const built: Built = {
    type: STEP_TYPE.generic,
    status: errored ? STEP_STATUS.error : STEP_STATUS.done,
    metadata: {
      ...times,
      source: STEP_SOURCE.model,
      tool_call: toolCallOf(action),
    },
    body: { args: argumentStrings(action), ...result.body },
    ...(result.file === undefined ? {} : { file: result.file }),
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

// A compaction step is agy's checkpoint: the summary, the user requests it captured, and its place as agy 1.6.5
// stamps it (the ordinal and the previous checkpoint's row, a zero dropped as the wire drops it).
function checkpointBuilt(
  admitted: AdmittedStep,
  captured: readonly CapturedRequest[],
  place: CheckpointPlace,
): Built {
  const { step } = admitted;
  const body: Fields = {
    session_summary: step.compaction?.summary ?? "",
    captured_user_requests: captured,
    included_step_index_end: place.row,
    render_latest_checkpoint: true,
  };
  if (place.ordinal > 0) body.checkpoint_index = place.ordinal;
  if (place.previousRow > 0) body.included_step_index_start = place.previousRow;

  return {
    type: STEP_TYPE.checkpoint,
    status: STEP_STATUS.done,
    metadata: modelMetadata(admitted, STEP_SOURCE.system),
    body,
    ...stepError(step),
  };
}

function systemBuilt(admitted: AdmittedStep): Built {
  const { step } = admitted;
  const metadata = modelMetadata(admitted, STEP_SOURCE.system);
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
  admitted: AdmittedStep,
  captured: readonly CapturedRequest[],
  place: CheckpointPlace,
  lastConfig: JsonObject | undefined,
): Built {
  const { step } = admitted;
  if (step.source === "user") return userBuilt(admitted, lastConfig);
  if (step.source === "agent") return plannerBuilt(admitted);
  if (step.compaction !== undefined) return checkpointBuilt(admitted, captured, place);

  return systemBuilt(admitted);
}

// A changed step is rendered from the ATIF, whole: a model step with the results of the actions that ran, each at
// the row after the step's own, so a tool step read as a step of its own and then edited becomes a model step and
// its result; a changed step of a kind the reader never renders was refused by the walk.
function renderedBuilt(
  admitted: AdmittedStep,
  captured: readonly CapturedRequest[],
  place: CheckpointPlace,
  lastConfig: JsonObject | undefined,
  identity: Identity,
): Built[] {
  return [
    builtOf(admitted, captured, place, lastConfig),
    ...answeredActions(admitted).map((entry, offset) =>
      resultBuilt(entry, { identity, row: place.row + 1 + offset }),
    ),
  ];
}

// The files a kept step's records name: each retained preview whose whole text the retention matched (`Kept.whole`),
// at the record's written row; a preview read with no file beside it names none.
function retainedFiles(kept: Kept, row: number): OutputFile[] {
  return kept.records.flatMap((record, offset) => {
    const text = kept.whole.get(record);

    return text === undefined ? [] : [{ row: row + offset, text }];
  });
}

// A kept step's records as written: a retained preview whose whole text the retention matched is spelled anew under
// the written home, id and row, as agy would spell it there, `full_output_uri` with it, the rest of the record as
// read (the writer restamps it as it restamps the record's identity, `step-identity`); one read with no file beside
// it stays as read.
function restampedRecords(
  kept: Kept,
  row: number,
  identity: Identity,
): readonly [StoredStep, ...StoredStep[]] {
  const [first, ...rest] = kept.records;
  const restamped = (record: StoredStep, offset: number): StoredStep => {
    const text = kept.whole.get(record);
    if (text === undefined) return record;

    const uri = outputUri({ identity, row: row + offset });
    const preview = cutOutput(text, uri);
    // The retention matched the text to a preview, so it runs past the limit and cuts under any URI.
    if (preview === undefined)
      throw new Error(`row ${row + offset}: the kept preview's whole text is within the limit`);
    const result = { ...record.payload.generic?.result, result: preview, full_output_uri: uri };
    const payload: Fields = { ...record.payload, generic: { ...record.payload.generic, result } };

    return { ...record, payload: payload as unknown as StepPayload };
  };

  return [restamped(first, 0), ...rest.map((record, index) => restamped(record, index + 1))];
}

/** The whole text behind each preview among the stored records, by row: what the reader gives back once the files stand beside the store (the writer's read-back, the walk's). */
export function wholeOutputsOf(stored: StoredSteps): WholeOutput {
  const texts = new Map(stored.files.map((file) => [file.row, file.text]));

  return (record) => texts.get(record.columns.idx);
}

// The actions a step rendered anew renders a result for, in their order: a model step's that ran.
function answeredActions(step: AdmittedStep): readonly AdmittedAction[] {
  return step.step.source === "agent" ? step.actions.filter((entry) => ran(entry.action)) : [];
}

// The read rows of a step rendered anew, position for position with the records `renderedBuilt` renders: its
// own record's first, then each answered action's, none where the record is gone, so the ones after stay at
// theirs.
function renderedRows(step: AdmittedStep): readonly (number | undefined)[] {
  return [
    step.record?.columns.idx,
    ...answeredActions(step).map((entry) => entry.record?.columns.idx),
  ];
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

// The generator rows name the steps' rows, which the reader takes a step's model name from and the derive its
// context measure. A step's read rows move to its written rows (`placed`, a rendered step's through
// `renderedRows`), so a conversation written back places each generation as before; a read row with no written
// row behind it (a result the edit removed) goes, a row with the same indices is written byte for byte.
function renumbered(
  tables: SideTables,
  generations: readonly (GeneratorMetadata | undefined)[],
  rows: ReadonlyMap<number, readonly number[]>,
): Renumbered {
  const moved = generations.map((generation) => {
    if (generation === undefined) return undefined;

    const indices = (generation.step_indices ?? []).flatMap((read) => rows.get(read) ?? []);

    return { ...generation, step_indices: indices };
  });
  const gen_metadata = tables.gen_metadata.map((row, position) => {
    const generation = moved[position];
    const before = generations[position]?.step_indices ?? [];
    if (generation === undefined || isDeepStrictEqual(generation.step_indices, before)) return row;

    const bytes = GENERATOR_METADATA.encode(generation);

    return { ...row, data: blobToBase64(bytes), size: bytes.length };
  });

  return { tables: { ...tables, gen_metadata }, generations: moved, names: stepNamesOf(moved) };
}

// A step's own record reads back under the written rows; where they would not give the step its name (a changed
// header drops them, GAPS `header-fields`; a row names a rendered placeholder), or would leave it unnamed, the
// name goes into the record's model info, where the renderer puts a name outside agy's enum.
function withModelName(record: StoredStep, name: string | undefined, names: StepNames): StoredStep {
  if (name === undefined) return record;

  const read = modelNameOf(record, names);
  if (read.kind === "named" && read.name === name) return record;

  const metadata = record.payload.metadata ?? {};
  const info = isJsonObject(metadata.model_info) ? metadata.model_info : {};
  const payload: Fields = {
    ...record.payload,
    metadata: { ...metadata, model_info: { ...info, model_name: name } },
  };

  return { ...record, payload: payload as unknown as StepPayload };
}

// A step a model call stands behind: one the writer renders anew (every rendered model step is a planner
// response), or a planner response kept as read. A tool step read as a step of its own, or a step of a kind the
// reader never renders, kept as read, is written back as agy's own record.
function behindModelCall(step: RecordedStep, names: StepNames): boolean {
  const { record } = step;
  if (record === undefined || unchangedSinceRead(step, names) === undefined) return true;

  return record.payload.type === STEP_TYPE.plannerResponse;
}

/** The steps as the read-back compares them against the reader's: each marked (markedStep), the agent's model on the model steps naming none (`withAgentModel`). */
export function comparedSteps(
  steps: readonly RecordedStep[],
  model: string | undefined,
  names: StepNames,
): Step[] {
  return withAgentModel(steps, model, names).map((entry) => markedStep(entry.step));
}

/**
 * The model steps as the writer names them: each of the model's steps naming no model given the agent's name, the
 * one a document from elsewhere carries on the agent alone; a step naming its own keeps it, and a kept step no
 * model call stands behind stays agy's own. The reader lifts the last named back to the agent (read.ts
 * `agentModelOf`).
 */
export function withAgentModel(
  steps: readonly AdmittedStep[],
  model: string | undefined,
  names: StepNames,
): AdmittedStep[];
export function withAgentModel(
  steps: readonly RecordedStep[],
  model: string | undefined,
  names: StepNames,
): RecordedStep[];
export function withAgentModel(
  steps: readonly RecordedStep[],
  model: string | undefined,
  names: StepNames,
): RecordedStep[] {
  return steps.map((entry) =>
    model !== undefined &&
    entry.step.source === "agent" &&
    entry.step.model === undefined &&
    behindModelCall(entry, names)
      ? { ...entry, step: { ...entry.step, model: { name: model } } }
      : entry,
  );
}

// A step's records on their way to the store, from `row`: its read rows move to its written rows position for
// position, into `rows` (a kept step's records from their own rows, a rendered one's from the rows its actions'
// records still hold, each at the position its result renders at); the step's name is its own record's, and the
// records after it are its results, which carry none.
function placed(
  admitted: AdmittedStep,
  records: readonly StoredStep[],
  retained: readonly StoredStep[] | undefined,
  row: number,
  rows: Map<number, number[]>,
): Outgoing[] {
  const read = retained?.map((record) => record.columns.idx) ?? renderedRows(admitted);

  return records.map((record, offset) => {
    const from = read[offset];
    if (from !== undefined) rows.set(from, [...(rows.get(from) ?? []), row + offset]);

    return { record, name: offset === 0 ? admitted.step.model?.name : undefined };
  });
}

/** What one step is rendered under: its checkpoint place, the requests a checkpoint lists, a later user step's last config, the identity, and the exemplars. */
interface Rendering {
  readonly place: CheckpointPlace;
  readonly listed: readonly CapturedRequest[];
  readonly lastConfig: JsonObject | undefined;
  readonly identity: Identity;
  readonly exemplarOf: ExemplarOf;
}

/** One step's records as the writer places them: retained as read, or rendered anew, with the files their previews name. */
interface PlacedRecords {
  readonly records: readonly StoredStep[];
  readonly retained: Kept | undefined;
  readonly files: readonly OutputFile[];
}

// A step unchanged since read (judged on the step as given, under `names`; its records then take the agent's name
// by the stamp) keeps its retained records; any other is rendered from the ATIF (`own`, the agent's name on it)
// with the exemplar of its kind.
function placedRecords(
  admitted: AdmittedStep,
  own: AdmittedStep,
  names: StepNames,
  rendering: Rendering,
): PlacedRecords {
  const retained = unchangedSinceRead(admitted, names);
  if (retained !== undefined) {
    return {
      records: restampedRecords(retained, rendering.place.row, rendering.identity),
      retained,
      files: retainedFiles(retained, rendering.place.row),
    };
  }

  const { place, listed, lastConfig, identity, exemplarOf } = rendering;
  const builtSteps = renderedBuilt(own, listed, place, lastConfig, identity);

  return {
    records: builtSteps.map((built) => rendered(built, exemplarOf)),
    retained: undefined,
    files: builtSteps.flatMap((built) => (built.file === undefined ? [] : [built.file])),
  };
}

/**
 * The stored steps a trajectory's steps become, the one placement the writer and the derive share: a step
 * unchanged since read (under the names the generator rows gave at read, `kept.names`) as its retained records,
 * any other rendered from the ATIF with the exemplar of its kind, each stamped with its place and the identity;
 * `kept.tables` with the generator rows renumbered to the written rows; each step's own name, or the agent's
 * (`agentModel`) on a model step naming none, stamped into its record where those rows would not give it; and the
 * files the previews among the records name, each with the whole text the writer puts there.
 */
export function storedStepsOf(
  steps: readonly AdmittedStep[],
  exemplarOf: ExemplarOf,
  identity: Identity,
  kept: KeptHeader,
  agentModel: string | undefined,
): StoredSteps {
  const outgoing: Outgoing[] = [];
  const placed_: {
    readonly first: number;
    readonly count: number;
    readonly retained: Kept | undefined;
  }[] = [];
  const rows = new Map<number, number[]>();
  // The last checkpoint's captured requests (as its record lists them where it is kept) and the user requests
  // since, each its text and a kept record's media (a rendered user step carries none).
  let captured: readonly CapturedRequest[] = [];
  const since: CapturedRequest[] = [];
  let seenUser = false;
  const userConfig = exemplarOf(KIND_OF_TYPE[STEP_TYPE.userInput])?.payload.user_input?.user_config;
  let checkpoints = 0;
  let lastCheckpointRow = 0;
  const files: OutputFile[] = [];
  const named = withAgentModel(steps, agentModel, kept.names);
  for (const [index, admitted] of steps.entries()) {
    const { step } = admitted;
    const place = { row: outgoing.length, ordinal: checkpoints, previousRow: lastCheckpointRow };
    const lastConfig = step.source === "user" && seenUser ? userConfig : undefined;
    const listed = step.compaction === undefined ? [] : capturedRequests(captured, since);
    const own = named[index] as AdmittedStep;
    const held = placedRecords(admitted, own, kept.names, {
      place,
      listed,
      lastConfig,
      identity,
      exemplarOf,
    });
    const { records, retained } = held;
    files.push(...held.files);
    outgoing.push(...placed(own, records, retained?.records, place.row, rows));
    placed_.push({ first: place.row, count: records.length, retained });
    if (step.source === "user") {
      const entry = capturedEntryOf(textOf(step.content), retained?.records[0]);
      if (entry !== undefined) since.push(entry);
      seenUser = true;
    }
    if (step.compaction !== undefined) {
      captured = capturedOf(records) ?? [];
      since.length = 0;
      checkpoints += 1;
      lastCheckpointRow = place.row;
    }
  }
  const written = renumbered(kept.tables, kept.generations, rows);
  const stored = outgoing.map(({ record, name }, idx) =>
    withModelName(stamped(record, idx, identity), name, written.names),
  );
  const places = placed_.map(({ first, count, retained }) => ({
    first,
    records: stored.slice(first, first + count),
    retained,
  }));

  return { steps: stored, places, tables: written.tables, generations: written.generations, files };
}
