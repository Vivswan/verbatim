// What a step retained from the read: its store record under verbatim's namespace, the records of the actions that
// ran, and whether the reader, given them under the names the generator rows gave at read, would produce this very
// step; the writer keeps such a step's records as read (its name stamped in where the written rows would not give
// it), and its walk refuses a changed step of a kind the reader never renders. The header likewise: its record,
// and whether the reader would produce this very header from it.

import { omit } from "es-toolkit";
import { markedStep } from "../../../atif/document/model.ts";
import type { Action, Step, Trajectory } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { FieldKey } from "../../contract/paths.ts";
import { DERIVED_HEADER, OWN_HEADER } from "../../contract/records.ts";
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
import { generationsOf, stepNamesOf, stepsOf, trajectoryHeader } from "./read.ts";
import { ran } from "./util.ts";

/** Where the read-back comparison places the one step it compares. */
const STEP_POSITION: readonly FieldKey[] = ["steps", 0];

/** Whether a value is a store record: a payload and its columns. */
export function isStoredStep(value: unknown): value is StoredStep {
  return isJsonObject(value) && isJsonObject(value.payload) && isJsonObject(value.columns);
}

/** The store record a step or an action retained from the read, when it carries one. */
export function storedRecord(owner: Step | Action): StoredStep | undefined {
  const record = verbatimExtension("step", owner)?.record;

  return isStoredStep(record) ? record : undefined;
}

/**
 * The records a step and the actions that ran retained from the read, when every one of them has one, in the
 * order the store held them; a tool step read as a step of its own holds its record itself.
 */
export function retainedOf(step: Step): StoredStep[] | undefined {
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

/** The requests a checkpoint's record lists as captured, as stored and in order: none where no record is of the checkpoint type, nothing where the record's body is absent or empty. */
export function capturedOf(
  records: readonly StoredStep[] | undefined,
): readonly CapturedRequest[] | undefined {
  const record = records?.find((entry) => entry.payload.type === STEP_TYPE.checkpoint);

  return record === undefined
    ? undefined
    : (record.payload.checkpoint?.captured_user_requests ?? []);
}

/**
 * The read rows of the records a step holds, by the position the writer writes them at: its own record's at the
 * first (none where the own record is gone, so the results stay at theirs), then its actions' in store order. The
 * writer moves them to the step's written rows position for position, kept or rendered anew, and the derive
 * places each generation by the same move.
 */
export function readRowsOf(step: Step): readonly (number | undefined)[] {
  const results = (step.actions ?? []).flatMap((action) => storedRecord(action) ?? []);
  results.sort((a, b) => a.columns.idx - b.columns.idx);

  return [storedRecord(step)?.columns.idx, ...results.map((record) => record.columns.idx)];
}

/**
 * The retained records when the step is unchanged since read: the reader, given them and the names the generator
 * rows gave their rows at read (`keptHeaderOf`, whether or not the writer keeps the rows), produces this very
 * step, times by instant and extensions aside as the read-back compares.
 */
export function unchangedSinceRead(step: Step, names: StepNames): StoredStep[] | undefined {
  const records = retainedOf(step);
  if (records === undefined) return undefined;

  const [produced, ...rest] = stepsOf(records, names);
  if (rest.length > 0) return undefined;

  return firstDifference(markedStep(step), produced, STEP_POSITION) === undefined
    ? records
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
export function trajectoryRecord(header: Trajectory): ConversationHeader | undefined {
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
 * The record the written step holds as the action's result: on a step kept as read (`records` its retained ones),
 * the action's own, or the step's one record where a tool step was read as a step of its own; none on a step
 * written anew.
 */
export function resultRecordOf(
  action: Action,
  records: readonly StoredStep[] | undefined,
): StoredStep | undefined {
  const own = records?.[0];
  if (own?.payload.type === STEP_TYPE.generic) return own;

  return own === undefined ? undefined : storedRecord(action);
}

/**
 * Whether the writer writes a result step for the action: on a step kept as read, where the written step holds a
 * record for it; on a step written anew, where the action ran.
 */
export function writesResultStep(
  action: Action,
  records: readonly StoredStep[] | undefined,
): boolean {
  return records === undefined ? ran(action) : resultRecordOf(action, records) !== undefined;
}

/** The profile's exemplar of a record kind, when the profile holds one in the store's record shape. */
export function exemplarRecord(profile: Profile, kind: string): StoredStep | undefined {
  const record = profile.exemplars[kind];

  return isStoredStep(record) ? record : undefined;
}
