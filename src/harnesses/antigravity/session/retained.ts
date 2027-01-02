// What a step retained from the read: its store record under verbatim's namespace, the records of the actions that
// ran, and whether the reader, given them under the names the generator rows gave at read, would produce this very
// step; the writer keeps such a step's records as read (its name stamped in where the written rows would not give
// it), and its walk refuses a changed step of a kind the reader never renders. The header likewise: its record,
// and whether the reader would produce this very header from it.

import { Array as Arr, Result } from "effect";
import { omit, sortBy } from "es-toolkit";
import { markedStep } from "../../../atif/document/model.ts";
import type { Action, Step, Trajectory } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { textOf } from "../../../atif/document/util.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { type FieldKey, isJsonObject } from "../../../shared/json.ts";
import { DERIVED_HEADER, OWN_HEADER } from "../../contract/walk/walk.ts";
import {
  type CapturedRequest,
  type ConversationHeader,
  type KeptHeader,
  NO_TABLES,
  type SideTables,
  STEP_TYPE,
  type StepNames,
  type StoredStep,
  type TrajectoryMetadata,
  type TrajectoryRow,
} from "../harness/records.ts";
import { firstDifference } from "../store/difference.ts";
import type { RecordedStep } from "./admitted.ts";
import {
  generationsOf,
  type Placing,
  placingOf,
  stepNamesOf,
  stepsOfPlaced,
  trajectoryHeader,
  type WholeOutput,
} from "./read.ts";
import { cutOf, cutOutput, ran } from "./util.ts";

/** Where the read-back comparison places the one step it compares. */
const STEP_POSITION: readonly FieldKey[] = ["steps", 0];

/** Whether a value is a store record: a payload and its columns. */
function isStoredStep(value: unknown): value is StoredStep {
  return isJsonObject(value) && isJsonObject(value.payload) && isJsonObject(value.columns);
}

/**
 * The store record a step or an action retained from the read, when it carries one, read off the raw document:
 * the walk's accessor (recordFaults judges the shape, the lifts read it past the drop); every reader after the
 * walk takes the typed `record` (admitted.ts).
 */
export function storedRecord(owner: Step | Action): StoredStep | undefined {
  const record = verbatimExtension("step", owner)?.record;

  return isStoredStep(record) ? record : undefined;
}

/** Whose a retained record is: the step's own (`OWN`), or the action's at the index. */
export const OWN = "own";
export type Owner = typeof OWN | number;

/** A record a step retained from the read, and whose it is. */
export interface Held {
  readonly owner: Owner;
  readonly record: StoredStep;
}

/**
 * The records a step and its actions retained from the read, each marked whose it is, in the order the store
 * held them (the step's own first, then the actions' by their rows, an action that did not run included); none
 * where the step's own record is gone or an action that ran has none, since the reader then reads none of them.
 * A tool step read as a step of its own holds its record itself, and its actions' records are none of the
 * reader's.
 */
export function heldOf(step: RecordedStep): readonly [Held, ...Held[]] | undefined {
  const own = step.record;
  if (own === undefined) return undefined;
  if (own.payload.type === STEP_TYPE.generic) return [{ owner: OWN, record: own }];

  const results: Held[] = [];
  for (const [index, { action, record }] of step.actions.entries()) {
    if (record !== undefined) results.push({ owner: index, record });
    else if (ran(action)) return undefined;
  }

  // Two records on one row keep the actions' order, the tie broken by owner rather than left to the sort.
  return [
    { owner: OWN, record: own },
    ...sortBy(results, [(held) => held.record.columns.idx, (held) => held.owner]),
  ];
}

/** The records a step retained from the read, in the reader's order (`heldOf`), when the reader reads them. */
function retainedOf(step: RecordedStep): readonly [StoredStep, ...StoredStep[]] | undefined {
  const held = heldOf(step);
  if (held === undefined) return undefined;

  const [first, ...rest] = held;

  return [first.record, ...rest.map((entry) => entry.record)];
}

/** The requests a checkpoint's record lists as captured, as stored and in order: none where no record is of the checkpoint type, nothing where the record's body is absent or empty. */
export function capturedOf(
  records: readonly StoredStep[] | undefined,
): readonly CapturedRequest[] | undefined {
  const record = records?.find((entry) => entry.payload.type === STEP_TYPE.checkpoint);

  return record === undefined
    ? undefined
    : (record.payload.checkpoint?.captured_user_requests ?? []);
}

/** A step kept as read: its retained records in the reader's order, and the reader's placing of them. */
export interface Kept {
  readonly records: readonly [StoredStep, ...StoredStep[]];
  readonly placing: Placing;

  /** The whole text behind each retained preview whose action carries it (read back from the file beside the store), by record: what the writer puts beside the new store (GAPS `output-cut`). */
  readonly whole: ReadonlyMap<StoredStep, string>;
}

// The whole text the reader gives back for a retained result holding agy's preview (GAPS `output-cut`): the action's
// own text where the preview is agy's cut of it under the record's own file URI (the writer's cut, `cutOutput`),
// so a step read whole from the file beside the store is unchanged, each such text kept in `whole` by its record;
// nothing where the action carries the preview itself (read with no file beside it) or another text, which the
// record's preview then differs from.
function wholeOutputOf(step: RecordedStep, whole: Map<StoredStep, string>): WholeOutput {
  return (record) => {
    const stored = record.payload.generic?.result?.result ?? "";
    const cut = cutOf(stored);
    if (cut === undefined) return undefined;

    const action =
      step.record === record
        ? step.actions[0]
        : step.actions.find((entry) => entry.record === record);
    const text = textOf(action?.action.output);
    if (action === undefined || text === stored || cutOutput(text, cut.uri) !== stored) {
      return undefined;
    }

    whole.set(record, text);
    return text;
  };
}

/**
 * The retained records, with the reader's placing of them, when the step is unchanged since read: the reader,
 * given them and the names the generator rows gave their rows at read (`keptHeaderOf`, whether or not the writer
 * keeps the rows), produces this very step, times by instant and extensions aside as the read-back compares, a
 * preview's whole text as the action's own where the preview is its cut; none where it would refuse them.
 */
export function unchangedSinceRead(step: RecordedStep, names: StepNames): Kept | undefined {
  const records = retainedOf(step);
  if (records === undefined) return undefined;
  // A record the reader refuses where it places it (a call without an id or a name) produces no step at all.
  const placing = placingOf(records);
  if (Result.isFailure(placing)) return undefined;

  const whole = new Map<StoredStep, string>();
  const [produced, ...rest] = stepsOfPlaced(placing.success.all, names, wholeOutputOf(step, whole));
  if (rest.length > 0) return undefined;

  return firstDifference(markedStep(step.step), produced, STEP_POSITION) === undefined
    ? { records, placing: placing.success, whole }
    : undefined;
}

/**
 * The header's content: the agent is the harness identity, the environments the placement, and the own and derived
 * header fields the ATIF layer's, all the writer's to set; everything else is the document's.
 */
export function contentOf(header: Trajectory): Omit<Trajectory, "agent" | "environments"> {
  return omit(header, ["agent", "environments", ...OWN_HEADER, ...DERIVED_HEADER]);
}

/**
 * Unchanged since read: the reader, given the retained record, produces this very header in the fields the header
 * owns, times by instant and extensions aside as the read-back compares; the agent and the environments are the
 * writer's, so a change there changes nothing the record holds.
 */
export function unchangedHeader(header: Trajectory, record: ConversationHeader): boolean {
  const produced = contentOf(trajectoryHeader(record, "trajectory.extensions"));

  return firstDifference(contentOf(header), produced, []) === undefined;
}

/** The header the reader retained on the trajectory record, when it holds all three of its parts. */
function trajectoryRecord(header: Trajectory): ConversationHeader | undefined {
  const record = verbatimExtension("trajectory", header)?.record;
  if (!isJsonObject(record) || !isJsonObject(record.trajectory)) return undefined;
  if (!isJsonObject(record.metadata) || !isJsonObject(record.tables)) return undefined;

  return {
    trajectory: record.trajectory as unknown as TrajectoryRow,
    metadata: record.metadata as unknown as TrajectoryMetadata,
    tables: record.tables as unknown as SideTables,
  };
}

/**
 * What the writer keeps of the header's record, its generator rows decoded once: the record itself while the header
 * is unchanged since read, with its tables and their decoded rows (none otherwise, so a kept step's name is then
 * stamped into its record); and the names the record's rows gave the steps at read, which judge a step's retention
 * as the reader produced it whether or not the writer keeps the rows.
 *
 * @throws {Error} a generator row does not decode, named by its index
 */
export function keptHeaderOf(header: Trajectory): KeptHeader {
  const record = trajectoryRecord(header);
  const generations = generationsOf(record?.tables.gen_metadata ?? []);
  const names = stepNamesOf(generations);
  if (record === undefined || !unchangedHeader(header, record)) {
    return { retained: undefined, names, tables: NO_TABLES, generations: [] };
  }

  return { retained: record, names, tables: record.tables, generations };
}

/**
 * An action of a written step with the id the store holds its call under and the result step the writer writes for
 * it: on a step kept as read, the call's stored id and the record the reader pairs with it (`retained`; a tool
 * step read as a step of its own is its one action's, under the action's own id); on a step written anew, the
 * action's own id and a result rendered where the action ran (`rendered`); or none (`unanswered`).
 */
export type WrittenResult =
  | { readonly kind: "unanswered"; readonly action: Action; readonly id: string }
  | { readonly kind: "rendered"; readonly action: Action; readonly id: string }
  | {
      readonly kind: "retained";
      readonly action: Action;
      readonly id: string;
      readonly record: StoredStep;
    };

// What the reader pairs with a kept step's actions, read off its placing: the first record is the reply, whose
// answered calls hold their stored ids and results, position for position with the actions the reader made of
// them, or a tool step read as a step of its own, its one action's result itself.
function pairedResults(actions: readonly Action[], kept: Kept): WrittenResult[] {
  const { head } = kept.placing;
  if (head.kind === "orphan") {
    return actions.map((action) => ({
      kind: "retained",
      action,
      id: action.action_id,
      record: head.step,
    }));
  }
  if (head.kind !== "reply") {
    return actions.map((action) => ({ kind: "unanswered", action, id: action.action_id }));
  }

  return Arr.zip(actions, head.answered).map(([action, { call, result }]) =>
    result === undefined
      ? { kind: "unanswered", action, id: call.id }
      : { kind: "retained", action, id: call.id, record: result },
  );
}

/**
 * The actions of a written step with the result steps the writer writes for them, by position: on a step kept as
 * read (`kept`), what the reader's placing pairs with each; on a step written anew, a result where the action ran.
 */
export function writtenResultsOf(step: RecordedStep, kept: Kept | undefined): WrittenResult[] {
  const actions = step.actions.map((entry) => entry.action);
  if (kept !== undefined) return pairedResults(actions, kept);

  return actions.map((action) => ({
    kind: ran(action) ? "rendered" : "unanswered",
    action,
    id: action.action_id,
  }));
}

/** The profile's exemplar of a record kind, when the profile holds one in the store's record shape. */
export function exemplarRecord(profile: Profile, kind: string): StoredStep | undefined {
  const record = profile.exemplars[kind];

  return isStoredStep(record) ? record : undefined;
}
