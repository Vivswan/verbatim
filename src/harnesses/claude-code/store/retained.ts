// What the writer takes on trust from a retained record once the walk let it through, held to the shape the
// reader wrote (record.schema.json, the deepest reported field out of shape named) and then to what only code can judge
// across rows: a sidechain's rows carry its id, a response's rows one block index each, a compaction's summary
// row after its boundary. A sidechain's transcript path is resolved here for the walk and the writer alike.

import { posix } from "node:path";
import type {
  Action,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { FieldKey } from "../../contract/paths.ts";
import { RECORD_KEYS } from "../../contract/records.ts";
import {
  COMPACT_SUMMARY_KIND,
  META_KIND,
  type RowEntry,
  type RowRecord,
  SESSION_FILE_SUFFIX,
  SESSION_SUFFIX,
  type StoreRow,
  SUBAGENT_FILE_PREFIX,
  SUBAGENTS_DIR,
  type TrajectoryRecord,
} from "../harness/records.ts";
import { faultOf } from "./schema.ts";

/** The record kinds a step or an action carries, by the rows the writer restores from them. */
export type RecordKind = "response" | "compaction" | "person" | "harness" | "result";

// The schema definition each record kind is held to; a person's and the harness's step keep any chain row.
const RECORD_SHAPES: Readonly<Record<RecordKind, string>> = {
  response: "responseRecord",
  compaction: "compactionRecord",
  person: "personRecord",
  harness: "personRecord",
  result: "resultRecord",
};
const TRAJECTORY_RECORD = "trajectoryRecord";

/** The row kinds a step that is not a response or a compaction writes as. */
export type TurnRowKind = "user" | "meta" | "compact_summary" | "attachment";

/** The row a turn step maps to: a turn row of a kind, or the recorded attachment row it was read from. */
export type TurnRow =
  | { readonly kind: Exclude<TurnRowKind, "attachment"> }
  | { readonly kind: "attachment"; readonly entry: RowEntry };

/** The kind a retained row is as a turn row, or nothing for a row no turn step writes. */
export function rowKindOf(row: StoreRow): TurnRowKind | undefined {
  if (row.type === "attachment") return "attachment";
  if (row.type !== "user") return undefined;
  if (row.isCompactSummary === true) return COMPACT_SUMMARY_KIND;

  return row.isMeta === true ? META_KIND : "user";
}

/**
 * The row a turn step maps to, as the writer restores it: a person's step a user row; the harness's its summary
 * row where `injected` (the mark its texts carry) says compact summary, else the attachment row `entry` holds,
 * unless the mark says meta, else a user row marked meta, as for a step from elsewhere this store has no row for.
 */
export function turnRowOf(
  step: Step,
  entry: RowEntry | undefined,
  injected: string | undefined,
): TurnRow {
  if (step.source !== "system") return { kind: "user" };
  if (injected === COMPACT_SUMMARY_KIND) return { kind: COMPACT_SUMMARY_KIND };
  if (entry !== undefined && entry.row.type === "attachment" && injected !== META_KIND) {
    return { kind: "attachment", entry };
  }

  return { kind: META_KIND };
}
const PART_RECORD = "partRecord";
const ROOT = "/session";

/** The deepest reported field of a record out of shape, as `entries[0].row.uuid: must be string`, or nothing when it fits. */
export type Fault = string | undefined;

/** The rows a step was read from, as its extension record holds them. */
export function recordOf(step: Step): RowRecord | undefined {
  return inLineOrder(verbatimExtension("step", step)?.record as RowRecord | undefined);
}

/** The result row a call's answer was read from, as its extension record holds it. */
export function recordOfAction(action: Action): RowRecord | undefined {
  return inLineOrder(verbatimExtension("action", action)?.record as RowRecord | undefined);
}

// A record's entries in the order their rows stand in the file, whatever order the document lists them in: every
// reader of a record sees file order here, so none orders a record's entries itself (a writer of another make
// listed a response's rows last first, and the rows rendered from them changed places with the call's result).
function inLineOrder(record: RowRecord | undefined): RowRecord | undefined {
  if (record === undefined) return undefined;

  return { ...record, entries: record.entries.toSorted((a, b) => a.line - b.line) };
}

/** The file a trajectory was read from, with the rows that trailed it, as its extension record holds them. */
export function recordOfTrajectory(header: Trajectory): TrajectoryRecord | undefined {
  return verbatimExtension("trajectory", header)?.record as TrajectoryRecord | undefined;
}

/** The keys of the record under a step, an action, or a trajectory at `at`. */
export function recordKeys(at: readonly FieldKey[]): FieldKey[] {
  return [...at, ...RECORD_KEYS];
}

// The rows of a sidechain carry its id where they carry one: the reader names the trajectory by the first that
// does. A response's rows each stand for one block index. A compaction's summary row follows its boundary row.
function acrossRows(record: RowRecord, kind: RecordKind, agentId: string | undefined): Fault {
  const foreign = record.entries.findIndex(
    ({ row }) => agentId !== undefined && row.agentId !== undefined && row.agentId !== agentId,
  );
  if (foreign !== -1)
    return `entries[${foreign}].row.agentId: ${agentId}, the sidechain's id, or absent`;
  if (kind === "response") {
    const indices = record.entries.map(({ row }) => Number(row.apiBlockIndex ?? 0));
    if (new Set(indices).size !== indices.length) return "entries: one row per block index";
  }
  const [boundary, summary] = record.entries;
  if (kind === "compaction" && summary !== undefined && summary.line <= (boundary?.line ?? 0)) {
    return "entries[1].line: past the boundary row's line";
  }

  return undefined;
}

/**
 * The deepest reported field of a step's or an action's retained record out of the shape the reader wrote for a record of
 * `kind`, or nothing when the writer may restore it; `agentId` is the sidechain's id its rows carry, none on the
 * main trajectory.
 */
export function recordFault(kind: RecordKind, record: unknown, agentId: string | undefined): Fault {
  return faultOf(RECORD_SHAPES[kind], record) ?? acrossRows(record as RowRecord, kind, agentId);
}

/** The deepest reported field of a part's retained payload (its block's extras, its injected kind) out of shape, or nothing. */
export function partRecordFault(payload: unknown): Fault {
  return faultOf(PART_RECORD, payload);
}

// A transcript path under the session folder, as the reader finds one: inside subagents/, with a transcript
// suffix, and not leaving the folder; nothing otherwise.
function transcriptUnder(relative: string): string | undefined {
  const resolved = posix.resolve(ROOT, relative);
  const inside =
    resolved.startsWith(`${ROOT}/${SUBAGENTS_DIR}/`) && SESSION_FILE_SUFFIX.test(resolved);

  return inside ? resolved.slice(ROOT.length + 1) : undefined;
}

/**
 * Where a sidechain's transcript goes under the session's folder: its record's file past the first segment (the
 * folder's old name), else `subagents/agent-<trajectory id>.jsonl`; nothing when that path leaves the folder,
 * sits outside subagents/, or lacks a transcript suffix, which the reader would never find or the meta file
 * would overwrite, and nothing for a fresh sidechain whose id carries a path separator, since its file is named
 * by the id. The walk judges uniqueness by this and the writer writes to it.
 */
export function sidechainDestination(
  trajectory: TrajectoryWithSteps,
  record: TrajectoryRecord | undefined,
): string | undefined {
  if (record !== undefined) return transcriptUnder(record.file.split("/").slice(1).join("/"));
  if (trajectory.trajectory_id.includes("/")) return undefined;

  return transcriptUnder(
    posix.join(
      SUBAGENTS_DIR,
      `${SUBAGENT_FILE_PREFIX}${trajectory.trajectory_id}${SESSION_SUFFIX}`,
    ),
  );
}

/**
 * The deepest reported field of a trajectory's retained record out of shape, or nothing: the file it came from (a transcript
 * under the session folder, for a sidechain), the rows that trailed it, and its meta where it has one.
 */
export function trajectoryRecordFault(record: unknown, sidechain: boolean): Fault {
  const fault = faultOf(TRAJECTORY_RECORD, record);
  if (fault !== undefined) return fault;

  const { file } = record as TrajectoryRecord;
  if (sidechain && transcriptUnder(file.split("/").slice(1).join("/")) === undefined) {
    return `file: a transcript under the session folder's ${SUBAGENTS_DIR}/, with a transcript suffix`;
  }

  return undefined;
}
