// What agy's store has no home for, by path, found over the whole document before anything is built. The
// tables name what the store does carry; GAPS `atif-fields` lists the rest. Every path named is one the CLI can
// drop, and no path is named under a record refused whole.
//
// Refused: a key the reader never exposes; a value a field cannot hold (a zero or unsafe count, a cache count no
// input covers, an error code outside 32 bits, a stop reason outside agy's enum or at its zero, a second, empty,
// or non-base64 signature, an empty string the wire drops, a time the wire does not keep to the nanosecond).
//
// Refused too: a part with no home or out of the place the reader gives it; a call out of the calls' order; an
// empty list; an extension under a namespace verbatim does not write; a compaction on a person's or the model's
// step; content on a checkpoint or an error step; calls or a stop reason off the model's step; a second workspace.
//
// Refused as well: a retained record that is not the shape the reader wrote (record-schema.ts), whose generator
// rows the reader cannot decode, or that the wire would not give back; a value no encoding gives back as given
// (the shared leaf check); a trajectory record past the conversation's own.
//
// Last, each step the drops leave is rendered as the writer would render it, under the names the kept generator
// rows give, and read back through the wire; a field the reader would not give back as given is refused by its
// path, so the writer's own read-back has nothing left to find. The pass that names nothing settles the
// trajectory as admitted (session/admitted.ts).

import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe } from "@thi.ng/paths";
import { Array as Arr, Option, Result } from "effect";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  ErrorInfo,
  ModelMetadata,
  Step,
  StepMetrics,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { Mutable } from "../../../atif/document/util.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { SessionWalk } from "../../contract/harness/harness.ts";
import {
  documentKeys,
  type FieldKey,
  fieldPath,
  pathOfKeys,
  pathUnder,
  removalOf,
  rootIndex,
  stripFields,
  trajectoryKeys,
} from "../../contract/walk/paths.ts";
import {
  allRefused,
  DERIVED_HEADER,
  foldEmptied,
  type HeldRecord,
  heldRecord,
  type KnownRecordRule,
  knownRecord,
  type LeafWalk,
  NON_RECORD_NAMESPACE,
  OWN_HEADER,
  RECORD_KEYS,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseLeaves,
  refuseReadBack,
  refuseWhole,
  skipNamed,
  UNWRITTEN_NAMESPACE,
  type UnsupportedField,
  type WalkResult,
  withoutFolded,
} from "../../contract/walk/walk.ts";

import { enumNameOf, stopReasonOf } from "../harness/end-state.ts";
import {
  type ConversationHeader,
  HARNESS_NAME,
  INJECTED_SYSTEM_MESSAGE,
  type KeptHeader,
  KIND_OF_TYPE,
  MODEL_ENUM,
  SIDE_TABLES,
  SIZED_TABLE,
  type SideRow,
  STEP_TYPE,
  STORE_VERSION,
  type StepNames,
  type StoredStep,
  type TrajectoryMetadata,
} from "../harness/records.ts";
import type {
  AdmittedStep,
  AdmittedTrajectory,
  Instants,
  RecordedStep,
} from "../session/admitted.ts";
import {
  agentModelOf,
  generationsOf,
  modelNameOf,
  placementsOf,
  stepNamesOf,
  stepsOf,
  unresolvedWords,
} from "../session/read.ts";
import {
  comparedSteps,
  RENDERING_IDENTITY,
  storedStepsOf,
  wiredSteps,
  withAgentModel,
} from "../session/render.ts";
import {
  type Held,
  heldOf,
  keptHeaderOf,
  OWN,
  type Owner,
  storedRecord,
  unchangedHeader,
  unchangedSinceRead,
  writtenResultsOf,
} from "../session/retained.ts";
import { isoToTimestamp, timestampToIso } from "../session/util.ts";
import { differences } from "../store/difference.ts";
import { checkRecord } from "../store/record-schema.ts";
import { enumNumber, hasEnumValue, STEP, TRAJECTORY_METADATA } from "../store/schema.ts";

/** The enum a stop reason must name. */
const STOP_REASON_ENUM = "exa.codeium_common_pb.StopReason";

/** A text that spells a decimal. */
const DIGITS = /^\d+$/;

/**
 * The leaf check's limits for agy: numbers, and a time to the nanosecond of the protobuf timestamp it becomes
 * (`timestampToIso` gives the years 0000 to 9999 back); not strings, since a lone surrogate travels where the wire
 * carries a string raw and survives where it carries escaped JSON (the arguments past their first level), which
 * the rules below tell apart.
 */
const ENCODING = { strings: "any", times: "nanoseconds" } as const;

/** What the reader has rendered of the model's step so far: nothing, the thinking, the text, the markers. */
const THINKING_STAGE = 1;
const TEXT_STAGE = 2;
const MARKER_STAGE = 3;

/** The largest error code the wire keeps. */
const UINT32_MAX = 4294967295;

/** The two metadata timestamps the reader turns into text: a step's created_at and completed_at, a header's created_at. */
const INSTANT_FIELDS: readonly (keyof Instants)[] = ["created_at", "completed_at"];

// The reason each rule gives, in the words the refusal carries.
const NO_HOME = "agy's store has no home for it";
const ONE_CONVERSATION = "a conversation is one trajectory; the root is it";
const ONE_ENVIRONMENT = "agy records one workspace, the conversation's";
const NOT_CHECKPOINT = "a checkpoint is agy's own step, never a person's or the model's";
const CHECKPOINT_CONTENT =
  "a compaction step carries no content; agy's checkpoint holds only the summary";
const ERROR_CONTENT = "an error step carries no content; agy's error message holds only the error";
const MODEL_ONLY = "only the model's step carries it";
const NOT_ERRORED = "the store holds a failed call's error alone, and the action is not errored";
const EMPTY_SIGNATURE = "agy drops an empty signature on the wire";
const ONE_REASONING = "agy holds one thinking per step, and an earlier reasoning part is it";
const NOT_BASE64 = "agy keeps the signature as bytes, spelled here as canonical base64";
const ZERO_ENUM = "the enum's zero name, which agy's wire drops";
const ALL_REFUSED = "none of its keys has a home, so the record goes whole";
const NOTHING_LEFT = "nothing of it would come back, so the record goes whole";
const UNCOVERED_CACHE =
  "agy's input is what remains after the cache counts, which ATIF's input covers; with no input, or one below them, nothing agy stores gives these back, so the metrics go whole";
const PERSON_PART = "a person's step holds text alone; agy renders nothing else of it";
const FALSE_FLAG = "agy's wire drops a false errored flag, so it does not come back";
const NO_MODEL_NAME =
  "agy names a model by its name alone, and this one would have none the wire keeps";
const OTHER_MODEL_STEP =
  "agy's reader gives the agent the last model step's name, and that step names another";
const NO_MODEL_STEP =
  "agy's reader gives the agent the last model step's name, and no model step stands";
const EMPTY_TEXT = "agy drops an empty reasoning text on the wire";
const EMPTY_STRING = "agy's wire drops an empty string, so it would not come back";
const PAST_MARKS = "agy's reader writes only its own keys here, so this one would not come back";
const OWN_MARK =
  "agy's reader writes this mark itself, and its value would stand in for the one given";
const MARK_WORDS = {
  key: PAST_MARKS,
  unwritten: UNWRITTEN_NAMESPACE,
  shapeless: NON_RECORD_NAMESPACE,
};
const OWN_MARK_WORDS = { value: OWN_MARK, key: PAST_MARKS };
const EMPTY_PART = "agy's wire drops an empty text, so the part would not come back";
const EMPTY_LIST = "agy's reader gives no empty list, so it would come back as none";
const ONE_TEXT =
  "agy's response is one text, after its thinking and before its calls; this one would not come back in its place";
const THINKING_FIRST =
  "agy holds its thinking before the response text; a reasoning part after it would not come back in its place";
const ONE_MESSAGE = "agy's system message is one text; a second would not come back";
const NO_ACTION = "names no action of its step";
const SECOND_MARKER = "a second marker for one call; agy's reader gives each call one";
const MARKER_ORDER =
  "agy's reader places the calls' markers in the calls' order, a call no part names after the content; this call and its marker sit out of it";
const FOREIGN_KIND_CHANGED =
  "a step of a kind agy's reader never renders is kept as read or not at all; this one changed";
const OUTPUT_WHOLE =
  "agy's tool output holds one text; none or more than one does not come back as given, so the output goes whole";
const EMPTY_CALL =
  "agy's wire drops an empty string and has no bytes for a lone surrogate, so a call with no id or name to keep would not come back; it goes with its marker";
const NOT_UTF8 =
  "agy's wire carries text as UTF-8, which has no bytes for a lone surrogate, so the text would not come back";
const NOT_A_RECORD = "no record agy's store gave back";
const EMPTIED_RECORD =
  "no record agy's reader wrote: a message in it is emptied of every key, which the reader never gives back, and the step renders anew, so the writer would replace the record in silence";
const EMPTIED_HEADER_RECORD =
  "no record agy's reader wrote: a message in it is emptied of every key, which the reader never gives back, and the header renders anew from the exemplar, so the writer would replace the record in silence";
const WORKSPACE_TWIN =
  "agy spells the workspace twice, as the first workspace URI (the cwd the reader gives back; none where the list is absent) and as the first entry's folder URI, both set from the placement on write, " +
  "so a URI here that is not the first workspace URI would go in silence";
const READ_BACK =
  "agy's reader would not give it back as given: the wire or the reader's rendering drops or reshapes it";
const RETAINED_RESULT =
  "a tool step kept as read right after the model's step names a call the document leaves unanswered, so agy's reader would give it as that call's answer";

/** The counts ATIF's input covers, which agy's input is what remains after. */
const CACHE_COUNTS = ["cache_read_tokens", "cache_write_tokens"] as const;

/** ATIF's token counts, each a uint64 on agy's wire. */
const COUNTS = ["input_tokens", "output_tokens", ...CACHE_COUNTS, "reasoning_tokens"] as const;

/**
 * The fields the writer takes from the document, per record kind: each has a home in agy's tables, and comes back
 * as given; the agent's model on every model step naming none, the last of which the reader lifts back.
 */
export const CARRIED = {
  trajectory: ["start_time"],
  agent: ["model"],
  environment: [],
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
  ],
  text: ["type", "text"],
  reasoning: ["type", "reasoning"],
  reasoningContent: ["text", "signature"],
  marker: ["type", "action_id"],
  model: ["name"],
  metrics: [...COUNTS, "response_id"],
  error: ["code", "message"],
  compaction: ["summary"],
} as const satisfies Record<string, readonly string[]>;

/**
 * The header fields the writer answers for itself, so they are the store's on read back whatever the document
 * says: the file's own (OWN_HEADER), the harness identity (the agent's name and version), and the placement (the
 * environments and the one environment's cwd).
 */
export const WRITERS_OWN = {
  trajectory: [...OWN_HEADER, "environments"],
  agent: ["name", "version"],
  environment: ["cwd"],
} as const satisfies Record<string, readonly string[]>;

/**
 * The keys the walk accepts, per record kind: the carried, the writer's own, the file's derivations, the agent
 * record that holds the identity, and `extensions`, which means verbatim's namespace alone.
 */
export const KNOWN = {
  trajectory: [
    ...CARRIED.trajectory,
    "agent",
    ...WRITERS_OWN.trajectory,
    ...DERIVED_HEADER,
    "extensions",
  ],
  agent: [...CARRIED.agent, ...WRITERS_OWN.agent, "extensions"],
  environment: [...CARRIED.environment, ...WRITERS_OWN.environment, "extensions"],
  step: [...CARRIED.step, "extensions"],
  action: [...CARRIED.action, "extensions"],
  text: [...CARRIED.text, "extensions"],
  reasoning: [...CARRIED.reasoning, "extensions"],
  reasoningContent: [...CARRIED.reasoningContent],
  marker: [...CARRIED.marker, "extensions"],
  model: [...CARRIED.model, "extensions"],
  metrics: [...CARRIED.metrics, "extensions"],
  error: [...CARRIED.error, "extensions"],
  compaction: [...CARRIED.compaction, "extensions"],
} as const satisfies Record<string, readonly string[]>;

/**
 * What the reader writes under verbatim's namespace on the records it marks: each key, with the reader's one
 * value where it has one (a record is the record's own, validated apart). Every other record it leaves unmarked.
 */
const READER_MARKS = {
  record: { record: undefined },
  header: { harness: { name: HARNESS_NAME, version: STORE_VERSION }, record: undefined },
  harnessText: { injected: { kind: INJECTED_SYSTEM_MESSAGE } },
  none: {},
} as const satisfies Record<string, Readonly<Record<string, JsonValue | undefined>>>;

// The retained record key as agy's reader writes it: a record there when the key's value is defined, and a faulty
// one set aside by removing the key alone, so the owner reads as the drop leaves it.
const RECORD_RULE = { at: "record", present: "defined", strip: "key" } as const;

type Count = (typeof COUNTS)[number];

type Out = UnsupportedField[];

// What the reader has rendered of the model's step so far (nothing, the thinking, the text, the markers), the
// parts that survive, the calls a marker names, and the calls that go, each with its reason.
interface Rendering {
  stage: number;
  kept: number;
  readonly named: Set<number>;
  readonly gone: Map<number, string>;
  /** The calls with no id or no name the wire keeps: each goes with its marker. */
  readonly empty: ReadonlySet<number>;
}

/** A step as the walk's own drops leave it, its records typed, and its place on the document given. */
interface Surviving {
  readonly step: RecordedStep;
  readonly index: number;
  readonly position: number;
}

// The document as the drop of some fields leaves it, the drops folded as refusalOf folds them before it drops (a
// container the drops would empty goes whole), and the two readings back through the list elements they took,
// prepared once (removalOf): of a list element's index and of a path on the reduced document, both on the document
// given.
interface Reduced {
  readonly document: AtifTrajectory;
  readonly folded: UnsupportedField[];
  readonly indexBefore: (list: readonly FieldKey[], index: number) => number;
  readonly pathBefore: (path: string) => string;
}

/** One pass of the walk: the fields it refuses, and the root trajectory as admitted on the document the drops so far leave (session/admitted.ts), which the pass that names none hands the writer and the derivation (the contract's admit). */
export type Admission = WalkResult<AdmittedTrajectory>;

// A text the wire carries whole: its UTF-8 has no bytes for a lone surrogate, which the decode refuses.
function wellFormed(text: string): boolean {
  return text.isWellFormed();
}

// What a value gives back through its codec: nothing to say when it comes back as it is, the first fault else.
function wireDefect(back: () => unknown, given: unknown): string | undefined {
  try {
    return isDeepStrictEqual(back(), given)
      ? undefined
      : "the wire would not give it back as it is";
  } catch (error) {
    return `the wire takes no such record: ${messageOf(error)}`;
  }
}

// A record's times, which the reader turns into text: each names an instant RFC 3339 spells, or the reader throws.
function timestampsDefect(metadata: Instants | undefined): string | undefined {
  for (const key of INSTANT_FIELDS) {
    const value = metadata?.[key];
    if (value === undefined) continue;

    try {
      timestampToIso(value);
    } catch (error) {
      return `${key} is no instant agy keeps: ${messageOf(error)}`;
    }
  }

  return undefined;
}

// A step record past the schema the writer may trust on its own: times the reader can spell, a payload the wire
// gives back as it is (a value the codec coerces or drops, a zero the wire omits), and a model name the generator
// rows leave the reader to give; its calls are judged where the reader places it among the step's records.
function storedStepDefect(stored: StoredStep, names: StepNames): string | undefined {
  const { payload } = stored;
  const { type, status } = payload;
  const model = modelNameOf(stored, names);
  if (model.kind === "unresolved") return unresolvedWords(model);

  return (
    timestampsDefect(payload.metadata) ??
    wireDefect(() => ({ ...STEP.decode(STEP.encode(payload)), type, status }), payload)
  );
}

// The header's metadata the writer may trust: times the reader can spell, the wire giving it back as it is, and a
// first workspace URI the reader can place.
function metadataDefect(metadata: TrajectoryMetadata): string | undefined {
  const defect =
    timestampsDefect(metadata) ??
    wireDefect(() => TRAJECTORY_METADATA.decode(TRAJECTORY_METADATA.encode(metadata)), metadata);
  if (defect !== undefined) return defect;

  const [workspace] = metadata.workspace_uris ?? [];
  if (workspace === undefined) return undefined;

  try {
    fileURLToPath(workspace);

    return undefined;
  } catch {
    return "the first workspace URI is no file URL";
  }
}

// The rows of one side table as the reader gives them: one per index, since the index is the table's key, and
// in index order, since that is the order it reads them in.
function sideRowsDefect(
  table: string,
  rows: readonly { readonly idx: number }[],
): string | undefined {
  for (const [position, row] of rows.entries()) {
    const previous = rows[position - 1];
    if (previous === undefined) continue;
    if (previous.idx === row.idx) return `${table} holds two rows under the index ${row.idx}`;
    if (previous.idx > row.idx) return `${table} holds its rows out of index order`;
  }

  return undefined;
}

// The generator rows the reader decodes for the model names: one it cannot decode is no row the reader gave back.
function generatorRowsDefect(rows: readonly SideRow[]): string | undefined {
  try {
    generationsOf(rows);

    return undefined;
  } catch (error) {
    return messageOf(error);
  }
}

// A header record the writer may trust: the shape the reader wrote (the schema), metadata the wire gives back
// with times the reader can spell and a workspace it can place, side tables as the reader orders them, and
// generator rows it decodes.
function checkedHeader(record: unknown): Result.Result<ConversationHeader, string> {
  return Result.flatMap(checkRecord("header", record), (header) => {
    const { metadata, tables } = header;
    const defect =
      metadataDefect(metadata) ??
      SIDE_TABLES.map((table) => sideRowsDefect(table, tables[table])).find(
        (found) => found !== undefined,
      ) ??
      generatorRowsDefect(tables[SIZED_TABLE]);

    return defect === undefined ? Result.succeed(header) : Result.fail(defect);
  });
}

// Whether a record holds a message emptied of every key, which agy's reader never gives back (a message holds its
// fields or is absent): on a step the writer renders anew such a record is no longer the reader's.
function emptiedMessage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(emptiedMessage);
  if (!isJsonObject(value)) return false;

  return Object.keys(value).length === 0 || Object.values(value).some(emptiedMessage);
}

// A retained record held to the schema (checkRecord, which types it) and then, typed, to what the writer judges on
// it alone (storedStepDefect): the record as every reader after the walk takes it, or why it is not one the store
// gave back; its calls are judged where the reader places it among the step's records (placementRefusals).
function checkedStep(record: unknown, names: StepNames): Result.Result<StoredStep, string> {
  const checked = Result.flatMap(checkRecord("step", record), (stored) => {
    const defect = storedStepDefect(stored, names);

    return defect === undefined ? Result.succeed(stored) : Result.fail(defect);
  });

  return Result.mapError(checked, (defect) => `${NOT_A_RECORD}: ${defect}`);
}

// The step with every retained record the store could not take back set aside (the contract's heldRecord under
// RECORD_RULE) and the rest typed by the one check (checkedStep, admitted.ts), so the rules, and the writer after
// them, see the step the drop leaves: rendered from the ATIF. The records' refusals are returned, not named yet,
// since a record under an owner the rules refuse whole goes with the owner.
function recordFaults(
  step: Step,
  at: readonly FieldKey[],
  names: StepNames,
): { step: RecordedStep; faults: Out } {
  const faults: Out = [];
  const held = (record: unknown): HeldRecord<StoredStep> => {
    const checked = checkedStep(record, names);

    return Result.isSuccess(checked)
      ? { kind: "record", record: checked.success }
      : { kind: "fault", fault: checked.failure };
  };
  const own = heldRecord(faults, step, at, { ...RECORD_RULE, held });
  const actions = (own.holder.actions ?? []).map((action, index) =>
    heldRecord(faults, action, [...at, "actions", index], { ...RECORD_RULE, held }),
  );
  const kept =
    own.holder.actions === undefined
      ? own.holder
      : { ...own.holder, actions: actions.map((entry) => entry.holder) };

  return {
    step: {
      step: kept,
      record: own.kind === "standing" ? own.record : undefined,
      actions: actions.map((entry) => ({
        action: entry.holder,
        record: entry.kind === "standing" ? entry.record : undefined,
      })),
    },
    faults,
  };
}

// The record an owner of the reduced document retains, typed: none where it carries none. One it carries is the
// shape the reader wrote, since recordFaults named the others and the drop took them: the walk's own invariant.
function recordOf(kind: "step" | "action", owner: Step | Action): StoredStep | undefined {
  const record = storedRecord(owner);
  if (record === undefined && verbatimExtension(kind, owner)?.record !== undefined) {
    throw new Error(
      "a retained record stands past the drop that is not the shape the reader wrote",
    );
  }

  return record;
}

// A step of the reduced document with its records typed (recordOf), for the rules judged on the steps the drops leave.
function recordedStep(step: Step): RecordedStep {
  return {
    step,
    record: recordOf("step", step),
    actions: (step.actions ?? []).map((action) => ({ action, record: recordOf("action", action) })),
  };
}

// An owner's times as the store's instants, which the writer and the derivation reuse: the shared leaf check
// refused a text the store's count does not give back (ENCODING), so past the drop the parse holds, the walk's
// own invariant.
function instantsOf(owner: { readonly start_time?: string; readonly end_time?: string }): Instants {
  const times: Mutable<Instants> = {};
  if (owner.start_time !== undefined) times.created_at = isoToTimestamp(owner.start_time);
  if (owner.end_time !== undefined) times.completed_at = isoToTimestamp(owner.end_time);

  return times;
}

// A step of the reduced document, its records typed, as the walk admitted it: its times as instants beside
// (admitted.ts); the walk's own reading of the steps the drops leave (readBackRefusals), which the pass that names
// nothing hands the readers.
function admittedStep(recorded: RecordedStep): AdmittedStep {
  return {
    ...recorded,
    times: instantsOf(recorded.step),
    actions: recorded.actions.map((entry) => ({ ...entry, times: instantsOf(entry.action) })),
  };
}

// The contract's rule for a record kind the reader knows: its kept keys, under verbatim's namespace the keys the
// marks table names, and each mark with the reader's own value (the header's harness, a system text's injected
// kind) held to it exactly.
function knownRule(
  kept: readonly string[],
  marks: Readonly<Record<string, JsonValue | undefined>>,
): KnownRecordRule {
  return {
    kept,
    noField: NO_HOME,
    namespace: { written: Object.keys(marks), words: MARK_WORDS },
    marks: Object.entries(marks).flatMap(([name, value]) =>
      isJsonObject(value) ? [{ kind: "own" as const, name, value, words: OWN_MARK_WORDS }] : [],
    ),
  };
}

// The first of a step's held records whose calls the reader refuses where it places them, with the refusal.
function firstRefused(
  held: readonly Held[],
): Option.Option<{ readonly held: Held; readonly defect: string }> {
  return Result.match(placementsOf(held.map((entry) => entry.record)), {
    onFailure: (refused) =>
      Option.map(Arr.get(held, refused.position), (entry) => ({
        held: entry,
        defect: refused.defect,
      })),
    onSuccess: () => Option.none(),
  });
}

// The keys of the retained record `owner` holds under a step: the step's own, or the action's at the index.
function recordKeysOf(owner: Owner): FieldKey[] {
  return owner === OWN ? [...RECORD_KEYS] : ["actions", owner, ...RECORD_KEYS];
}

// The step without the retained record of `owner`, as the drop of it leaves the records the reader reads (heldOf).
function withoutRecordOf(step: RecordedStep, owner: Owner): RecordedStep {
  if (owner === OWN) return { ...step, record: undefined };

  return {
    ...step,
    actions: step.actions.map((entry, index) =>
      index === owner ? { ...entry, record: undefined } : entry,
    ),
  };
}

// The reader's refusals among the records a step holds, by owner: the first refused record goes, and the records
// the reader reads without it (heldOf: none once the step's own record or a run action's is gone) are placed
// again, since a result the refused one kept out of a reply's window pairs once it is gone; what is left places
// with no refusal, as the reader will read it.
function placementFaults(step: RecordedStep): Map<Owner, string> {
  const faults = new Map<Owner, string>();
  let left = step;
  let refused = firstRefused(heldOf(left) ?? []);
  while (Option.isSome(refused)) {
    const { held, defect } = refused.value;
    faults.set(held.owner, defect);
    left = withoutRecordOf(left, held.owner);
    refused = firstRefused(heldOf(left) ?? []);
  }

  return faults;
}

// agy keeps the arguments as JSON text, and their top-level keys and string values besides as the strings of its
// args map, which go on the wire raw, where a lone surrogate has no bytes; a string deeper down travels as escaped
// JSON and comes back as given, and a number anywhere is the shared leaf check's.
function knownArguments(out: Out, args: JsonObject | undefined, at: readonly FieldKey[]): void {
  for (const [key, value] of Object.entries(args ?? {})) {
    const malformed = !wellFormed(key) || (typeof value === "string" && !wellFormed(value));
    if (malformed) refuseField(out, [...at, key], NOT_UTF8);
  }
}

// Whether a kept cache count has no kept input at or above the cache sum: agy's input is what remains after the
// cache (tokensOf), so none, or a negative one, would come back changed.
function uncoveredCache(metrics: StepMetrics, kept: (field: Count) => boolean): boolean {
  const cached = CACHE_COUNTS.filter(kept);
  if (cached.length === 0) return false;
  if (!kept("input_tokens")) return true;

  const sum = cached.reduce((total, field) => total + (metrics[field] ?? 0), 0);

  return (metrics.input_tokens ?? 0) < sum;
}

// agy's wire drops a zero count, which would read back as none, and keeps a count as a decimal, which a JSON
// number past the safe integers cannot spell exactly. A count the wire keeps is a positive whole number, and a
// response id one that is not empty; metrics with neither left go whole, and so do metrics whose kept cache
// counts no kept input covers.
function knownMetrics(out: Out, step: Step, at: readonly FieldKey[]): void {
  const { metrics } = step;
  if (metrics === undefined) return;

  const unkept = COUNTS.filter((field) => {
    const value = metrics[field];

    return value !== undefined && (!Number.isSafeInteger(value) || value <= 0);
  });
  const kept = (field: Count): boolean => metrics[field] !== undefined && !unkept.includes(field);
  const countLeft = COUNTS.some(kept);
  const id = metrics.response_id;
  const idLeft = id !== undefined && id !== "" && wellFormed(id);
  if (allRefused(metrics, KNOWN.metrics) || !(countLeft || idLeft)) {
    refuseField(out, at, allRefused(metrics, KNOWN.metrics) ? ALL_REFUSED : NOTHING_LEFT);
    return;
  }
  if (uncoveredCache(metrics, kept)) {
    refuseField(out, at, UNCOVERED_CACHE);
    return;
  }

  knownRecord(out, metrics, at, knownRule(KNOWN.metrics, READER_MARKS.none));
  for (const field of unkept) {
    const value = metrics[field];
    refuseField(
      out,
      [...at, field],
      `${Object.is(value, -0) ? "-0" : value} cannot be stored; agy's wire keeps only a positive whole count`,
    );
  }
  if (id === "") refuseField(out, [...at, "response_id"], EMPTY_STRING);
  else if (id !== undefined && !wellFormed(id)) refuseField(out, [...at, "response_id"], NOT_UTF8);
}

// A code the wire spells: a decimal from 1 to UINT32_MAX, spelled plainly.
function codeKept(code: string | undefined): boolean {
  if (code === undefined || !DIGITS.test(code)) return false;

  const value = Number(code);

  return String(value) === code && value >= 1 && value <= UINT32_MAX;
}

// Whether anything of an error would come back: a message that is not empty, or a code the wire spells.
function errorLeft(error: ErrorInfo): boolean {
  const { message } = error;
  const messageKept = message !== undefined && message !== "" && wellFormed(message);

  return !allRefused(error, KNOWN.error) && (messageKept || codeKept(error.code));
}

// An error keeps a message that is not empty and a code the wire spells; one with neither left goes whole.
function knownError(out: Out, error: ErrorInfo, at: readonly FieldKey[]): void {
  if (!errorLeft(error)) {
    refuseField(out, at, NOTHING_LEFT);
    return;
  }

  knownRecord(out, error, at, knownRule(KNOWN.error, READER_MARKS.none));
  if (error.message === "") refuseField(out, [...at, "message"], EMPTY_STRING);
  else if (error.message !== undefined && !wellFormed(error.message)) {
    refuseField(out, [...at, "message"], NOT_UTF8);
  }
  if (error.code !== undefined && !codeKept(error.code)) {
    refuseField(
      out,
      [...at, "code"],
      `${JSON.stringify(error.code)} is not a code agy's wire keeps: a decimal from 1 to ${UINT32_MAX}, spelled plainly`,
    );
  }
}

// A text part's keys; false when the text would not come back: empty, which the wire drops on the model's and the
// harness's step, or one the wire's UTF-8 cannot carry.
function knownText(
  out: Out,
  part: ContentPart & { readonly type: "text" },
  at: readonly FieldKey[],
  emptyKept: boolean,
  marks: Readonly<Record<string, JsonValue | undefined>>,
): boolean {
  if (part.text === "" && !emptyKept) {
    refuseField(out, at, EMPTY_PART);
    return false;
  }
  if (!wellFormed(part.text)) {
    refuseField(out, at, NOT_UTF8);
    return false;
  }

  knownRecord(out, part, at, knownRule(KNOWN.text, marks));

  return true;
}

// The one reasoning part's signature is kept when it is not empty and spells canonical base64.
function signatureRefusal(signature: string | undefined): string | undefined {
  if (signature === undefined) return undefined;
  if (signature === "") return EMPTY_SIGNATURE;

  return Buffer.from(signature, "base64").toString("base64") === signature ? undefined : NOT_BASE64;
}

// A reasoning part keeps a text that is not empty and a signature the wire keeps; one with neither goes whole.
function knownReasoning(
  out: Out,
  part: ContentPart & { readonly type: "reasoning" },
  at: readonly FieldKey[],
  signatureRefusal: string | undefined,
): boolean {
  const { text, signature } = part.reasoning;
  const textKept = text !== undefined && text !== "" && wellFormed(text);
  const signatureStays = signature !== undefined && signatureRefusal === undefined;
  if (!textKept && !signatureStays) {
    refuseField(out, at, NOTHING_LEFT);
    return false;
  }

  knownRecord(out, part, at, {
    ...knownRule(KNOWN.reasoning, READER_MARKS.none),
    nested: [{ key: "reasoning", kept: KNOWN.reasoningContent }],
  });
  if (text === "") refuseField(out, [...at, "reasoning", "text"], EMPTY_TEXT);
  else if (text !== undefined && !wellFormed(text)) {
    refuseField(out, [...at, "reasoning", "text"], NOT_UTF8);
  }
  if (signatureRefusal !== undefined) {
    refuseField(out, [...at, "reasoning", "signature"], signatureRefusal);
  }

  return true;
}

function knownAction(out: Out, action: Action, at: readonly FieldKey[]): void {
  knownRecord(out, action, at, knownRule(KNOWN.action, READER_MARKS.record));
  knownArguments(out, action.arguments, [...at, "arguments"]);
  if (action.errored === false) refuseField(out, [...at, "errored"], FALSE_FLAG);
  if (action.error !== undefined && action.errored !== true) {
    refuseField(out, [...at, "error"], `action ${action.action_id}: ${NOT_ERRORED}`);
  } else if (action.error !== undefined) {
    knownError(out, action.error, [...at, "error"]);
  }
  const output = action.output ?? [];
  const texts = output.filter((part) => part.type === "text" && wellFormed(part.text)).length;
  const outputGoes = action.output !== undefined && texts !== 1;
  if (outputGoes) refuseField(out, [...at, "output"], OUTPUT_WHOLE);
  for (const [index, part] of outputGoes ? [] : output.entries()) {
    const here = [...at, "output", index];
    if (part.type === "text") knownText(out, part, here, true, READER_MARKS.none);
    else refuseField(out, here, OUTPUT_WHOLE);
  }
}

// What the step's kind allows: a checkpoint (a system step whose compaction stands) is agy's own step and holds
// the summary alone; the harness's step with an error that stays holds the error alone; calls and a stop reason
// sit on the model's step alone. A compaction on another step is refused by itself, and the step held to its own
// kind's rules besides.
function knownKind(out: Out, step: Step, at: readonly FieldKey[], checkpoint: boolean): boolean {
  const content = step.content?.length ?? 0;
  if (step.compaction !== undefined && step.source !== "system") {
    refuseField(out, [...at, "compaction"], NOT_CHECKPOINT);
  }
  let contentGoes = false;
  if (checkpoint && content > 0) {
    refuseField(out, [...at, "content"], CHECKPOINT_CONTENT);
    contentGoes = true;
  }
  // The error message step holds the error alone; an error that goes whole leaves a system message with its text.
  const errorStays = step.error !== undefined && errorLeft(step.error);
  if (!checkpoint && step.source === "system" && errorStays && content > 0) {
    refuseField(out, [...at, "content"], ERROR_CONTENT);
    contentGoes = true;
  }
  if (step.source === "agent") return contentGoes;

  for (const key of ["actions", "stop_reason"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], MODEL_ONLY);
  }

  return contentGoes;
}

// A model, a step's or the agent's, is named by its name alone: one with no name, an empty one, or the enum's
// zero, or a record with nothing else carried, goes whole.
function knownModel(out: Out, model: ModelMetadata | undefined, at: readonly FieldKey[]): void {
  if (model === undefined) return;

  const { name } = model;
  const zero =
    name !== undefined && hasEnumValue(MODEL_ENUM, name) && enumNumber(MODEL_ENUM, name) === 0;
  if (allRefused(model, KNOWN.model)) {
    refuseField(out, at, ALL_REFUSED);
    return;
  }
  if (name === undefined || name === "" || zero || !wellFormed(name)) {
    refuseField(out, at, NO_MODEL_NAME);
    return;
  }

  knownRecord(out, model, at, knownRule(KNOWN.model, READER_MARKS.none));
}

// A stop reason the end-state table spells as a name of agy's enum (harness/end-state.ts), not at its zero, which
// the wire drops, and not a word that reads back as another: an enum name given as the word, or `tools` on a step
// whose calls all go (`call`, whether any call the content's rule left stands).
function knownStopReason(out: Out, step: Step, at: readonly FieldKey[], call: boolean): void {
  if (step.source !== "agent" || step.stop_reason === undefined) return;

  const name = enumNameOf(step.stop_reason, call);
  if (!hasEnumValue(STOP_REASON_ENUM, name)) {
    refuseField(
      out,
      [...at, "stop_reason"],
      `${JSON.stringify(step.stop_reason)} is not one of agy's stop reasons, nor a word the end-state table spells with one`,
    );
  } else if (enumNumber(STOP_REASON_ENUM, name) === 0) {
    refuseField(out, [...at, "stop_reason"], ZERO_ENUM);
  } else if (stopReasonOf(name, call) !== step.stop_reason) {
    refuseReadBack(
      out,
      [...at, "stop_reason"],
      stopReasonOf(name, call),
      (word) =>
        `would read back as ${JSON.stringify(word)}: agy's ${name} on a step ${call ? "with" : "without"} calls reads as that`,
    );
  }
}

function renderedReasoning(
  out: Out,
  part: ContentPart & { readonly type: "reasoning" },
  at: readonly FieldKey[],
  rendering: Rendering,
): void {
  if (rendering.stage > 0) {
    refuseField(out, at, rendering.stage === THINKING_STAGE ? ONE_REASONING : THINKING_FIRST);
  } else if (knownReasoning(out, part, at, signatureRefusal(part.reasoning.signature))) {
    rendering.kept += 1;
    rendering.stage = THINKING_STAGE;
  }
}

function renderedText(
  out: Out,
  part: ContentPart & { readonly type: "text" },
  at: readonly FieldKey[],
  rendering: Rendering,
): void {
  if (rendering.stage > THINKING_STAGE) {
    refuseField(out, at, ONE_TEXT);
  } else if (knownText(out, part, at, false, READER_MARKS.none)) {
    rendering.kept += 1;
    rendering.stage = TEXT_STAGE;
  }
}

// A marker naming no call, or a second for one call, goes; one naming a call the wire would drop, or a call
// before the last named, goes with its call, since the reader places the markers in the calls' order. The first
// call of the id is the one, since the file's own parser admits no action id twice within a trajectory.
function renderedMarker(
  out: Out,
  part: ContentPart & { readonly type: "action" },
  at: readonly FieldKey[],
  actions: readonly Action[],
  rendering: Rendering,
): void {
  const call = actions.findIndex((action) => action.action_id === part.action_id);
  if (call === -1) {
    refuseField(out, at, NO_ACTION);
  } else if (rendering.empty.has(call)) {
    refuseField(out, at, EMPTY_CALL);
    rendering.gone.set(call, EMPTY_CALL);
  } else if (rendering.named.has(call)) {
    refuseField(out, at, SECOND_MARKER);
  } else if (call < Math.max(-1, ...rendering.named)) {
    refuseField(out, at, MARKER_ORDER);
    rendering.gone.set(call, MARKER_ORDER);
  } else {
    knownRecord(out, part, at, knownRule(KNOWN.marker, READER_MARKS.none));
    rendering.named.add(call);
    rendering.kept += 1;
    rendering.stage = MARKER_STAGE;
  }
}

// The calls with no id or no name the wire keeps: an empty string it drops, a lone surrogate it cannot carry.
function emptyCalls(actions: readonly Action[]): Set<number> {
  const kept = (text: string) => text !== "" && wellFormed(text);

  return new Set(
    actions.flatMap((action, index) =>
      kept(action.action_id) && kept(action.name) ? [] : [index],
    ),
  );
}

// Every call no marker took takes its place after the content, in the calls' order, where agy's reader gives its
// marker back: one the wire would drop for what it is goes, and one listed before a call a marker named goes as
// out of order.
function placeUnmarked(rendering: Rendering, actions: readonly Action[]): void {
  for (const index of actions.keys()) {
    if (rendering.named.has(index) || rendering.gone.has(index)) continue;

    if (rendering.empty.has(index)) {
      rendering.gone.set(index, EMPTY_CALL);
    } else if (index < Math.max(-1, ...rendering.named)) {
      rendering.gone.set(index, MARKER_ORDER);
    } else {
      rendering.named.add(index);
    }
  }
}

// The model's step as the reader renders it: its thinking, then its one response text, then one marker per call
// in the calls' order. A part out of that place is refused where it stands, the first in document order taking
// the place; a call no marker names stands after the content, and one with no id or name for the wire to keep
// goes.
function knownResponse(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
): { readonly kept: number; readonly gone: Map<number, string> } {
  const actions = step.actions ?? [];
  const empty = emptyCalls(actions);
  const rendering: Rendering = { stage: 0, kept: 0, named: new Set(), gone: new Map(), empty };
  for (const [index, part] of (step.content ?? []).entries()) {
    const here = [...at, index];
    if (part.type === "reasoning") renderedReasoning(out, part, here, rendering);
    else if (part.type === "text") renderedText(out, part, here, rendering);
    else if (part.type === "action") renderedMarker(out, part, here, actions, rendering);
    else refuseField(out, here, `agy's store has no home for a ${part.type} part here`);
  }
  placeUnmarked(rendering, actions);

  return { kept: rendering.kept, gone: rendering.gone };
}

// A person's step renders text alone, every text it holds, an empty one too; the harness's message is one text,
// and not an empty one.
function knownPersonContent(out: Out, step: Step, at: readonly FieldKey[]): number {
  let kept = 0;
  for (const [index, part] of (step.content ?? []).entries()) {
    const here = [...at, index];
    if (part.type !== "text") {
      refuseField(out, here, PERSON_PART);
    } else if (step.source === "system" && kept > 0) {
      refuseField(out, here, ONE_MESSAGE);
    } else if (
      knownText(
        out,
        part,
        here,
        step.source === "user",
        step.source === "system" ? READER_MARKS.harnessText : READER_MARKS.none,
      )
    ) {
      kept += 1;
    }
  }

  return kept;
}

// The content as the reader gives it back: the parts in the places it renders, the rest refused where they stand;
// content given empty, or none of whose parts would survive, goes whole. The calls the content's rule takes
// along are returned by index, each with its reason, for the step to name beside its actions.
function knownContent(out: Out, step: Step, at: readonly FieldKey[]): Map<number, string> {
  const own: Out = [];
  const content = [...at, "content"];
  const { kept, gone } =
    step.source === "agent"
      ? knownResponse(own, step, content)
      : { kept: knownPersonContent(own, step, content), gone: new Map<number, string>() };
  const parts = step.content ?? [];
  if (step.content !== undefined && parts.length === 0) {
    refuseField(out, content, EMPTY_LIST);
  } else if (parts.length > 0 && kept === 0) {
    refuseField(out, content, NOTHING_LEFT);
  } else {
    out.push(...own);
  }

  return gone;
}

// The model's calls: none, or none left once the content's rule took its callers, goes whole; else each call the
// content named goes with the reason it gave, and the rest are held to the action's rules.
function knownActions(
  out: Out,
  actions: readonly Action[],
  gone: ReadonlyMap<number, string>,
  at: readonly FieldKey[],
): void {
  if (actions.length === 0 || gone.size === actions.length) {
    refuseField(out, [...at, "actions"], actions.length === 0 ? EMPTY_LIST : NOTHING_LEFT);
    return;
  }

  for (const [index, action] of actions.entries()) {
    const why = gone.get(index);
    if (why === undefined) knownAction(out, action, [...at, "actions", index]);
    else refuseField(out, [...at, "actions", index], why);
  }
}

// A step's own rules, the ones its fields answer for, judged on the step less the retained records the store
// could not take back; a record's refusal is named only when no rule refused its owner whole. A step kept of a
// kind the reader never renders stays as read or goes whole: changed since read, or with anything named on it.
function knownStep(
  out: Out,
  given: Step,
  at: readonly FieldKey[],
  document: AtifTrajectory,
  names: StepNames,
): void {
  const { step: recorded, faults } = recordFaults(given, at, names);
  const own = recorded.record;
  const foreign = own !== undefined && !(own.payload.type in KIND_OF_TYPE);
  const unchanged = unchangedSinceRead(recorded, names) !== undefined;
  const fields: Out = [];
  if (!foreign || unchanged) stepRules(fields, recorded.step, at, document);
  if (foreign && (fields.length > 0 || !unchanged)) {
    refuseField(out, at, FOREIGN_KIND_CHANGED);
    return;
  }

  out.push(...fields);
  const owners = fields.map((field) => field.path);
  out.push(...faults.filter((fault) => !owners.some((owner) => pathUnder(fault.path, owner))));
}

// A system step's compaction under agy's checkpoint rules (the summary alone, not empty, spelled; its extensions
// go by namespace, since the checkpoint writes none back), and whether the drop of what they and the shared leaf
// check name under it (an empty extensions map among its leaves) leaves any of it, asked of the shared fold: a
// compaction whose every key goes takes the checkpoint with it, so the step is judged as the plain system step the
// drop leaves, its text kept; one with no key is the reader's own for an empty summary, and stands.
function checkpointStands(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  document: AtifTrajectory,
): boolean {
  if (step.compaction === undefined || step.source !== "system") return false;

  const under = [...at, "compaction"];
  knownRecord(out, step.compaction, under, knownRule(KNOWN.compaction, READER_MARKS.none));
  const { summary } = step.compaction;
  if (summary === "") refuseField(out, [...under, "summary"], EMPTY_STRING);
  else if (summary !== undefined && !wellFormed(summary)) {
    refuseField(out, [...under, "summary"], NOT_UTF8);
  }
  const whole = fieldPath(...under);
  const keys = documentKeys(document, whole);
  const spell = (leaf: readonly FieldKey[]) => fieldPath(...under, ...leaf.slice(keys.length));
  const skip = (leaf: readonly FieldKey[]) =>
    out.some((field) => pathUnder(spell(leaf), field.path));
  const leaves: Out = [];
  refuseLeaves(leaves, step.compaction, keys, { skip, spell, limits: ENCODING, root: "document" });

  return !foldEmptied(document, [...out, ...leaves]).some((field) => field.path === whole);
}

function stepRules(out: Out, step: Step, at: readonly FieldKey[], document: AtifTrajectory): void {
  knownRecord(out, step, at, knownRule(KNOWN.step, READER_MARKS.record));
  const compaction: Out = [];
  const contentGoes = knownKind(out, step, at, checkpointStands(compaction, step, at, document));
  const callsGo = step.source !== "agent" && step.actions !== undefined;
  const gone = contentGoes ? new Map<number, string>() : knownContent(out, step, at);
  if (!callsGo && step.actions !== undefined) knownActions(out, step.actions, gone, at);
  knownModel(out, step.model, [...at, "model"]);
  knownMetrics(out, step, [...at, "metrics"]);
  if (step.error !== undefined) knownError(out, step.error, [...at, "error"]);
  // The calls the step writes once the content's rule took its callers: what the planner's stop reason reads by.
  knownStopReason(out, step, at, (step.actions?.length ?? 0) > gone.size);
  out.push(...compaction);
}

// The tool step a step read as one of its own is written back as, when kept as read: the reader gives it as a
// step of its own again, never as the model's step that folds results.
function keptGeneric(step: RecordedStep, names: StepNames): StoredStep | undefined {
  const { record } = step;

  return record?.payload.type === STEP_TYPE.generic && unchangedSinceRead(step, names) !== undefined
    ? record
    : undefined;
}

// The document as the drop of `fields` leaves it (Reduced), so a rule judging what is left sees the very list the
// writer will.
function reducedBy(document: AtifTrajectory, fields: readonly UnsupportedField[]): Reduced {
  const folded = foldEmptied(document, fields);
  const stripped = stripFields(
    document,
    folded.map((field) => field.path),
  );

  const removal = removalOf(stripped.removed);

  return {
    document: stripped.document,
    folded,
    indexBefore: removal.indexBefore,
    pathBefore: removal.pathBefore(document, stripped.document),
  };
}

// What the writer keeps of the header's record, read off the header as the refusals so far leave it: the names
// the rows gave at read judge every step's retention, and the tables are the written conversation's (none once the
// header changed or its record went, so a kept step's name is stamped into its record).
function keptOf(
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  out: readonly UnsupportedField[],
): KeptHeader {
  const left = withoutFolded(document, out).trajectories[rootIndex(document)]?.trajectory;

  return keptHeaderOf(left ?? root.trajectory);
}

// The agent's model name as the drops `out` names leave it: what the writer puts on the model steps naming none.
// The root is found on the reduced document, since a child listed before it goes whole and shifts the array.
function agentModelLeft(
  document: AtifTrajectory,
  out: readonly UnsupportedField[],
): string | undefined {
  return rootTrajectory(withoutFolded(document, out)).trajectory.agent.model?.name;
}

// The root's steps as the drops leave them (`reduced`), each with its place on the document given (`index`, read
// back through the steps the drops took) and on the reduced one (`position`): the fields named gone, the steps
// refused whole gone, so the rule that looks past a step sees the list the writer will.
function survivingSteps(
  document: AtifTrajectory,
  at: readonly FieldKey[],
  reduced: Reduced,
): Surviving[] {
  const list = documentKeys(document, fieldPath(...at, "steps"));

  return rootTrajectory(reduced.document).steps.map((step, position) => ({
    step: recordedStep(step),
    index: reduced.indexBefore(list, position),
    position,
  }));
}

// The calls a step as written leaves without a result step: kept as read, the calls the written step holds no
// record for (a record is written back as it was, whatever the call produced); rendered, the calls that left no
// trace of running.
function unansweredIds(step: RecordedStep, names: StepNames): Set<string> {
  return new Set(
    writtenResultsOf(step, unchangedSinceRead(step, names)).flatMap((result) =>
      result.kind === "unanswered" ? [result.id] : [],
    ),
  );
}

// The reader folds the tool steps right after the model's step into the calls they answer, as many per call id
// as the step has calls, and stops at the first it cannot. A tool step kept as read, standing there in the written
// list and naming a call the written step leaves without a result, would come back as that call's answer; it goes
// whole, and a refused copy frees no place, since its drop moves the next copy up, so every consecutive one goes.
function absorbedCopies(surviving: readonly Surviving[], names: StepNames): Set<number> {
  const absorbed = new Set<number>();
  for (const [position, { step }] of surviving.entries()) {
    if (step.step.source !== "agent" || keptGeneric(step, names) !== undefined) continue;

    const wanted = unansweredIds(step, names);
    for (let next = position + 1; next < surviving.length; next += 1) {
      const entry = surviving[next] as Surviving;
      const id = keptGeneric(entry.step, names)?.payload.metadata?.tool_call?.id;
      if (id === undefined || !wanted.has(id)) break;

      absorbed.add(entry.index);
    }
  }

  return absorbed;
}

// The step's fields among `fields` whose path sits under the step at `position`.
function underStep(
  fields: readonly UnsupportedField[],
  at: readonly FieldKey[],
  position: number,
): UnsupportedField[] {
  const owner = fieldPath(...at, "steps", position);

  return fields.filter((field) => pathUnder(field.path, owner));
}

// A pass over each surviving step as the drops so far leave it (`judged`), naming fields under the step by the
// step's own keys on the document given (`spell`: a place under the reduced step, spelled back through the drops);
// what the pass names under a folded drop is left out.
function overSurviving(
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  judged: readonly Out[],
  judge: (step: RecordedStep, spell: (keys: readonly FieldKey[]) => string) => Out,
): Out[] {
  const reduced = reducedBy(document, judged.flat());
  const out: Out[] = root.steps.map(() => []);
  for (const { step, index, position } of survivingSteps(document, at, reduced)) {
    const fields = judge(step, (keys) =>
      reduced.pathBefore(fieldPath(...at, "steps", position, ...keys)),
    );
    out[index] = fields.filter(
      (field) => !reduced.folded.some((named) => pathUnder(field.path, named.path)),
    );
  }

  return out;
}

// The records a step the writer would render anew still holds, judged on the step as the pass's other drops leave
// it (a step changed only by a field those drops take is kept as read once they are in): one holding a message
// emptied of every key is named, since the fresh render would replace it in silence; a step unchanged since read
// writes its records back as given.
function emptiedRecords(
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  judged: readonly Out[],
  names: StepNames,
): Out[] {
  return overSurviving(document, root, at, judged, (step, spell) => {
    if (unchangedSinceRead(step, names) !== undefined) return [];

    const fields: Out = [];
    if (emptiedMessage(step.record)) {
      fields.push({ path: spell(RECORD_KEYS), why: EMPTIED_RECORD });
    }
    for (const [position, action] of step.actions.entries()) {
      if (!emptiedMessage(action.record)) continue;

      fields.push({ path: spell(["actions", position, ...RECORD_KEYS]), why: EMPTIED_RECORD });
    }

    return fields;
  });
}

// The records each surviving step holds, placed as the reader places them (heldOf: the records it reads, in its
// order) once the pass's other drops are in, an action the rules refused or a record emptied among them, so a
// result a drop leaves standing alone is named in the same pass.
function placementRefusals(
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  judged: readonly Out[],
): Out[] {
  return overSurviving(document, root, at, judged, (step, spell) => {
    const fields: Out = [];
    for (const [owner, defect] of placementFaults(step)) {
      fields.push({ path: spell(recordKeysOf(owner)), why: `${NOT_A_RECORD}: ${defect}` });
    }

    return fields;
  });
}

// Each surviving step, as reduced, rendered beside the kept header and read back through the wire under the
// names the written generator rows give: a field the reader would not give back is refused by its path, spelled
// on the document given (reduced.pathBefore); nothing is named under a drop of the step's own, and a container
// that would not come back subsumes whatever is named beneath it.
//
// A whole step the reader folds away, or a field it adds, is the step whole, the agent's model on a model step
// naming none aside, which the writer puts there. No edit that passes the rules reaches here today. Returns the
// surviving steps as admitted (admitted.ts), read off the document the drops leave.
function readBackRefusals(
  out: Out,
  document: AtifTrajectory,
  at: readonly FieldKey[],
  own: readonly Out[],
  kept: KeptHeader,
): AdmittedStep[] {
  const agentModel = agentModelLeft(document, out);
  const reduced = reducedBy(document, own.flat());
  const surviving = survivingSteps(document, at, reduced);
  const steps = surviving.map((entry) => admittedStep(entry.step));
  const stored = storedStepsOf(steps, () => undefined, RENDERING_IDENTITY, kept, agentModel);
  const produced = stepsOf(wiredSteps(stored.steps), stepNamesOf(stored.generations));
  const extra: Out = [];
  const given = comparedSteps(steps, agentModel, kept.names);
  for (const difference of differences(given, produced, ["steps"])) {
    const index = difference[1];
    const entry = typeof index === "number" ? surviving[index] : undefined;
    if (entry === undefined) continue;

    const under = difference.slice(2);
    const held = under.length > 0 && getInUnsafe(entry.step.step, under) !== undefined;
    const target = reduced.pathBefore(
      fieldPath(...at, "steps", entry.position, ...(held ? under : [])),
    );
    if (reduced.folded.some((field) => pathUnder(target, field.path))) continue;

    extra.push({ path: target, why: READ_BACK });
  }
  const subsumed = (field: UnsupportedField) =>
    extra.some((added) => field.path !== added.path && pathUnder(field.path, added.path));
  out.splice(
    0,
    out.length,
    ...out.filter((field) => !subsumed(field)),
    ...extra.filter((field) => !subsumed(field)),
  );

  return steps;
}

// The reader gives the agent the name of the last model step naming one (read.ts `agentModelOf`), and the writer
// puts the agent's name on every model step naming none, so the agent's model comes back as given unless the last
// model step the drops leave names another model of its own, or no model step stands: whole then, since no field
// of agy's holds a conversation's own model. Judged last, on the steps every other drop leaves.
function agentModelRefusal(
  out: Out,
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  names: StepNames,
): void {
  const model = root.trajectory.agent.model?.name;
  const path = fieldPath(...at, "agent", "model");
  if (model === undefined) return;
  if (out.some((field) => pathUnder(path, field.path))) return;

  const left = rootTrajectory(withoutFolded(document, out));
  const named = withAgentModel(left.steps.map(recordedStep), model, names);
  const back = agentModelOf(named.map((entry) => entry.step))?.name;
  if (back === model) return;

  refuseWhole(
    out,
    [...at, "agent", "model"],
    back === undefined ? NO_MODEL_STEP : OTHER_MODEL_STEP,
  );
}

function knownHeader(out: Out, header: Trajectory, at: readonly FieldKey[]): void {
  knownRecord(out, header, at, knownRule(KNOWN.trajectory, READER_MARKS.header));
  knownRecord(out, header.agent, [...at, "agent"], knownRule(KNOWN.agent, READER_MARKS.none));
  knownModel(out, header.agent.model, [...at, "agent", "model"]);
  for (const [index, environment] of (header.environments ?? []).entries()) {
    if (index > 0) {
      refuseField(out, [...at, "environments", index], ONE_ENVIRONMENT);
      continue;
    }

    knownRecord(
      out,
      environment,
      [...at, "environments", index],
      knownRule(KNOWN.environment, READER_MARKS.none),
    );
  }
}

// Each step's own refusals, the rules' and then the leaf check's (what no encoding gives back, under nothing the
// rules or the document's refusals named); a copy the model's step before it would absorb then goes whole in their
// place, judged on the steps every one of those drops leaves, so nothing is named under it. The leaves outside
// the steps (the header's, an extension record's) are returned apart.
function stepRefusals(
  header: Out,
  others: Out,
  document: AtifTrajectory,
  root: TrajectoryWithSteps,
  at: readonly FieldKey[],
  names: StepNames,
): { readonly own: Out[]; readonly leaves: Out } {
  const rules = root.steps.map((step, position) => {
    const fields: Out = [];
    knownStep(fields, step, [...at, "steps", position], document, names);

    return fields;
  });
  const encoded: Out = [...header, ...rules.flat(), ...others];
  const named = encoded.length;
  refuseEncoding(encoded, document, ENCODING);
  const leaves = encoded.slice(named);
  const judged = rules.map((fields, position) => [...fields, ...underStep(leaves, at, position)]);
  const emptied = emptiedRecords(document, root, at, judged, names);
  const decided = judged.map((fields, position) => [...fields, ...(emptied[position] ?? [])]);
  const placed = placementRefusals(document, root, at, decided);
  const settled = decided.map((fields, position) => [...fields, ...(placed[position] ?? [])]);
  const absorbed = absorbedCopies(
    survivingSteps(document, at, reducedBy(document, settled.flat())),
    names,
  );
  const whole = (position: number): Out => [
    { path: fieldPath(...at, "steps", position), why: RETAINED_RESULT },
  ];

  return {
    own: settled.map((fields, position) => (absorbed.has(position) ? whole(position) : fields)),
    leaves: leaves.filter((leaf) => !pathUnder(leaf.path, fieldPath(...at, "steps"))),
  };
}

// The reader reads the first workspace URI alone and the writer sets both spellings, so the first entry's folder
// URI is held to the first URI, its twin. An absent URI is filled from the placement, nothing of the document lost.
// A later entry is written as given, so its URI is nobody's twin and stands.
function workspaceTwinRefusal(
  out: Out,
  metadata: TrajectoryMetadata,
  at: readonly FieldKey[],
): void {
  const first = metadata.workspace_uris?.[0];
  const uri = metadata.workspaces?.[0]?.workspace_folder_absolute_uri;
  if (uri === undefined || uri === first) return;

  refuseField(
    out,
    [...at, ...RECORD_KEYS, "metadata", "workspaces", 0, "workspace_folder_absolute_uri"],
    WORKSPACE_TWIN,
  );
}

// The header's start is judged with its rules and before its record is, by the shared leaf check that would otherwise
// judge it last: a start the count would not give back goes by its path, and the record is held to the header less
// it, never refused whole for a start the drop takes. The end is the file's own, which the check passes over.
function headerStart(out: Out, document: AtifTrajectory, header: Trajectory): void {
  if (header.start_time === undefined) return;

  const walk: LeafWalk = {
    skip: skipNamed(out, document),
    spell: (keys) => pathOfKeys(document, keys),
    limits: ENCODING,
    root: "document",
  };
  refuseLeaves(out, header.start_time, documentKeys(document, "start_time"), walk);
}

// The header's record, as the check typed it, is judged on the header as its own drops leave it, and not at all
// once a drop took it. Unchanged since read, the record is written back, so its first workspace entry is held to
// the first URI (the entry stays, filled on write). Changed, the record renders anew, and one holding an emptied
// message is named.
function headerRecordRefusals(
  out: Out,
  document: AtifTrajectory,
  at: readonly FieldKey[],
  header: ConversationHeader | undefined,
): void {
  const left = withoutFolded(document, out).trajectories[rootIndex(document)]?.trajectory;
  const kept = left === undefined ? undefined : verbatimExtension("trajectory", left)?.record;
  if (left === undefined || kept === undefined || header === undefined) return;

  if (!unchangedHeader(left, header)) {
    if (emptiedMessage(kept)) refuseField(out, [...at, ...RECORD_KEYS], EMPTIED_HEADER_RECORD);
    return;
  }

  workspaceTwinRefusal(out, header.metadata, at);
}

/**
 * One pass of the walk: every field of the document agy's store has no home for, in document order (the root
 * trajectory's header, its steps with their parts and actions, and every other trajectory record whole), and the
 * root trajectory as admitted when it names none.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory
 */
export function admission(document: AtifTrajectory): Admission {
  const out: Out = [];
  const root = rootTrajectory(document);
  const at = trajectoryKeys(document, rootIndex(document));
  const record = verbatimExtension("trajectory", root.trajectory)?.record;
  const checked = record === undefined ? undefined : checkedHeader(record);
  if (checked !== undefined && Result.isFailure(checked)) {
    refuseField(out, [...at, ...RECORD_KEYS], `${NOT_A_RECORD}: ${checked.failure}`);
  }
  knownHeader(out, root.trajectory, at);
  headerStart(out, document, root.trajectory);
  // A faulty record is gone from the header by now, so what follows judges a record the reader could have written.
  headerRecordRefusals(
    out,
    document,
    at,
    checked === undefined ? undefined : Result.getOrUndefined(checked),
  );
  const kept = keptOf(document, root, out);
  const others: Out = [];
  const rootAt = rootIndex(document);
  for (const index of document.trajectories.keys()) {
    if (index !== rootAt) refuseField(others, ["trajectories", index], ONE_CONVERSATION);
  }
  refuseDocumentRecords(others, document);
  const { own, leaves } = stepRefusals(out, others, document, root, at, kept.names);
  out.push(...own.flat(), ...others, ...leaves);
  // The steps as read back are the root's own on a pass that names nothing, admitted once.
  const steps = readBackRefusals(out, document, at, own, kept);
  agentModelRefusal(out, document, root, at, kept.names);
  refuseDerived(out, document);
  // The header's start as the drops leave it, an instant (admitted.ts): a start the leaf check refused is gone, so
  // the parse holds on every pass.
  const left = withoutFolded(document, out).trajectories[rootIndex(document)]?.trajectory;
  const start = left?.start_time === undefined ? undefined : isoToTimestamp(left.start_time);

  return { fields: out, settled: { root, steps, start, kept } };
}

/** Every field of the document agy's store has no home for, in document order: the pass's refusals alone. */
export function unsupportedFields(document: AtifTrajectory): UnsupportedField[] {
  return admission(document).fields;
}

/** The store's walk: this plug-in's rules over the document (its blobs ride on the parts, its placement is one home). */
export const walk: SessionWalk = (document) => unsupportedFields(document.trajectory);
