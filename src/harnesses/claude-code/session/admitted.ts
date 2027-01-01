// The document as the walk admitted it, the one shape the rows and the derivation build from.
//
// Beside each step ride what the walk settled of it: the row kind it writes as (a response, a compaction's
// boundary, or a turn row), a response's model and its blocks with every call's result content (the parts' bytes
// and calls resolved), a compaction's boundary fields, a turn's row mapping with its content and an attachment's
// fragments filled; beside each sidechain the transcript it writes under the session folder. The rows and the
// derivation take these typed and check none again. What the walk verified rides beside the ATIF, never in it.

import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Block, RowRecord } from "../harness/records.ts";
import type { ResultGroup, ResultPlan, TurnRow } from "../store/retained.ts";

/** What a step's parts write as: a bare string for one text part without extras, blocks otherwise (contentOfParts). */
export type AdmittedContent = string | readonly Block[];

/** A result group of a response's plan with the call's result content as the walk admitted it. */
export interface AdmittedResult extends ResultGroup {
  readonly content: AdmittedContent;
}

/** A response's result plan (ResultPlan) with each result group's content as the walk admitted it, the one ordered list of the response's results. */
export interface AdmittedPlan extends Omit<ResultPlan, "results"> {
  readonly results: readonly AdmittedResult[];
}

/** A response as the walk admitted it: its record, the model its rows name, its blocks in the rows' order (responseBlocks), and its result plan with every result's content. */
export interface AdmittedResponse {
  readonly kind: "response";
  readonly step: Step;
  readonly record: RowRecord | undefined;
  readonly model: string;
  readonly blocks: readonly Block[];
  readonly plan: AdmittedPlan;
}

/** A compaction step as the walk admitted it: the boundary row's three fields, with the summary where the step carries one. */
export interface AdmittedCompaction {
  readonly kind: "compaction";
  readonly step: Step;
  readonly trigger: string;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly summary: string | undefined;
}

/**
 * A turn as the walk admitted it: its record, the result row it was read from as a tail (none for a turn with
 * rows of its own), the row it maps to (turnRowOf), its content, and an attachment row's fragments each filled
 * with its parts' content (none where the row keeps no fragments).
 */
export interface AdmittedTurn {
  readonly kind: "turn";
  readonly step: Step;
  readonly record: RowRecord | undefined;
  readonly tail: string | undefined;
  readonly row: TurnRow;
  readonly content: AdmittedContent;
  readonly fragments: readonly AdmittedContent[] | undefined;
}

/** A step as the walk admitted it, by the rows it writes. */
export type AdmittedStep = AdmittedResponse | AdmittedCompaction | AdmittedTurn;

/** A trajectory as the walk admitted it: the record as given, and its steps admitted. */
export interface AdmittedTrajectory {
  readonly entry: TrajectoryWithSteps;
  readonly steps: readonly AdmittedStep[];
}

/** A sidechain as the walk admitted it, with the transcript it writes under the session folder (sidechainDestination). */
export interface AdmittedSidechain extends AdmittedTrajectory {
  readonly destination: string;
}

/** The document as the walk admitted it: the session's trajectory and its sidechains, in document order. */
export interface AdmittedDocument {
  readonly main: AdmittedTrajectory;
  readonly sidechains: readonly AdmittedSidechain[];
}
