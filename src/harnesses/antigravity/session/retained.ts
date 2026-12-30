// What a step retained from the read: its store record under verbatim's namespace, the records of the actions that
// ran, and whether the reader, given them, would produce this very step; the writer keeps such a step byte for
// byte, and its walk refuses a changed step of a kind the reader never renders. The header likewise: its record,
// and whether the reader would produce this very header from it.

import type { Action, Step, Trajectory } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { FieldKey } from "../../contract/paths.ts";
import { DERIVED_HEADER, OWN_HEADER } from "../../contract/records.ts";
import { type ConversationHeader, STEP_TYPE, type StoredStep } from "../harness/records.ts";
import { firstDifference } from "../store/difference.ts";
import { stepsOf, trajectoryHeader } from "./read.ts";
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

/**
 * The retained records when the step is unchanged since read: the reader, given them, produces this very step,
 * times by instant and extensions aside as the read-back compares.
 */
export function unchangedSinceRead(step: Step): StoredStep[] | undefined {
  const records = retainedOf(step);
  if (records === undefined) return undefined;

  const [produced, ...rest] = stepsOf(records);
  if (rest.length > 0) return undefined;

  return firstDifference(step, produced, STEP_POSITION) === undefined ? records : undefined;
}

/**
 * The header's content: the agent is the harness identity, the environments the placement, and the own and derived
 * header fields the ATIF layer's, all the writer's to set; everything else is the document's.
 */
export function contentOf(header: Trajectory): Omit<Trajectory, "agent" | "environments"> {
  const { agent: _harness, environments: _placement, ...content } = header;
  const layers: readonly string[] = [...OWN_HEADER, ...DERIVED_HEADER];

  return Object.fromEntries(
    Object.entries(content).filter(([key]) => !layers.includes(key)),
  ) as Omit<Trajectory, "agent" | "environments">;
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
