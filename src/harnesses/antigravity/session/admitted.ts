// The document as the walk admitted it, the one shape the writer and the derivation build from.
//
// Beside each step and action ride the record it retained from the read, typed (the walk refused one that is not
// the shape the reader wrote, NOT_A_RECORD), and its times as the store's instants (the walk refused a time the
// store's count does not give back). Beside the root ride the header's start the same way and what the writer
// keeps of the header's record (keptOf).
//
// The writer and the derivation take these typed and check neither again. What the walk verified rides beside the
// ATIF, never in it: the walk and the writer compare the step against what the reader gives back, so the step
// stays the document's own.

import type { Action, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { KeptHeader, ProtoTimestamp, StepMetadata, StoredStep } from "../harness/records.ts";

/** The two metadata timestamps the reader turns into text: a step's created_at and completed_at, a header's created_at. */
export type Instants = Pick<StepMetadata, "created_at" | "completed_at">;

/** An action with the record it retained from the read, typed: none where it carries none. */
export interface RecordedAction {
  readonly action: Action;
  readonly record: StoredStep | undefined;
}

/** A step with its retained record typed, and each of its actions the same way (none where the step has no actions). */
export interface RecordedStep {
  readonly step: Step;
  readonly record: StoredStep | undefined;
  readonly actions: readonly RecordedAction[];
}

/** An action as the walk admitted it: its record, and its start and end as the store's instants (`times`), from the RFC 3339 texts the walk held to the count. */
export interface AdmittedAction extends RecordedAction {
  readonly times: Instants;
}

/** A step as the walk admitted it: its record, its times as the store's instants, and its actions admitted the same way. */
export interface AdmittedStep extends RecordedStep {
  readonly times: Instants;
  readonly actions: readonly AdmittedAction[];
}

/** The root trajectory as the walk admitted it: the record as given, its steps admitted, the header's start as an instant, and what the writer keeps of the header's record (keptOf). */
export interface AdmittedTrajectory {
  readonly root: TrajectoryWithSteps;
  readonly steps: readonly AdmittedStep[];
  readonly start: ProtoTimestamp | undefined;
  readonly kept: KeptHeader;
}
