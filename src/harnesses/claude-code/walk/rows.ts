// The claude-code walk over the rows a step's retained records restore: a record held to the shape the reader wrote
// and to the file's uuids (retained, claimed), the row a step maps to and the mark it gives back, a notice's and a
// tail's place among the rows before, and the plan of a response's result rows. Nothing is named under a record
// refused whole.

import { setInUnsafe } from "@thi.ng/paths";
import { takeWhile, uniq } from "es-toolkit";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type {
  Action,
  ContentPart,
  Extensible,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE, verbatimExtension } from "../../../atif/document/records.ts";
import { type FieldKey, fieldKeys, fieldPath, isJsonObject } from "../../../shared/json.ts";
import { movedSession, type SessionDocument } from "../../contract/records/records.ts";
import { strictlyUnder } from "../../contract/walk/paths.ts";
import {
  allRefused,
  heldRecord,
  refuseField,
  refuseWhole,
  type SweepNamespace,
} from "../../contract/walk/walk.ts";
import {
  COMPACT_SUMMARY_KIND,
  META_KIND,
  type RowEntry,
  type RowRecord,
  type RowTail,
  type StoreRow,
  SYNTHETIC_KIND,
  type TrajectoryRecord,
} from "../harness/records.ts";
import {
  type AnsweredCall,
  callIdsOf,
  isNoticeStep,
  noticePlace,
  type RecordKind,
  type ResultConflict,
  type ResultPlan,
  recordAsListed,
  recordedBlocksOf,
  recordFault,
  recordKeys,
  resultPlan,
  rowKindOf,
  stepGroups,
  TAIL_RECORD,
  trajectoryRecordFault,
  turnRowOf,
} from "../store/retained.ts";
import { type Fault, faultOf, faultText } from "../store/schema.ts";
import type { Faults, Walk } from "./identities.ts";
import { DUPLICATE_ROWS, type ResultStanding } from "./identities.ts";
import { injectedLeft } from "./parts.ts";
import {
  BOUNDARY_COUNTS,
  BOUNDARY_FIELDS,
  ENVIRONMENT_ATTACHMENT,
  KEPT,
  NAMESPACE,
  NAMESPACE_KEY,
  NOTICE_BEHIND,
  type Out,
  RECORD_ENCODING,
  RECORDED_USAGE,
  RESULT_BLOCK,
  RESULT_LATE,
  RESULT_LINE,
  RESULT_PLACED,
  RESULT_SHARED_END,
  RESULT_STRAY,
  RESULT_UNHELD,
  SUMMARY_ROW_UNWRITTEN,
  TAIL_BEHIND,
  TAIL_EMPTY,
  TAIL_NOT_TURN,
  TAIL_OFF_SHAPE,
  TAIL_PAST,
  TAIL_SOURCE,
  TAIL_TIME,
  TAIL_UNHELD,
  TAIL_WITH_RECORD,
  USAGE_COUNTS,
  WRITTEN_HOLDERS,
} from "./reasons.ts";

export function recordKindOf(step: Step): RecordKind {
  if (step.source === "agent") return "response";
  if (step.source === "user") return "person";

  return step.compaction === undefined ? "harness" : "compaction";
}

// Whether the reader writes verbatim's namespace at a holder (its keys from `trajectories` down), so a payload
// anywhere else is the shared rule's to refuse at the namespace.
export const writesNamespace: SweepNamespace = (holder) => {
  const shape = holder
    .slice(2)
    .map((key) => (typeof key === "number" ? "#" : key))
    .join(".");

  return WRITTEN_HOLDERS.has(shape);
};

// A key under verbatim's namespace past the ones the reader writes there has no row to go to (the shared rule);
// an empty payload is the shared leaf walk's to name.
export const NAMESPACE_WORDS = { key: NAMESPACE_KEY };

// Why a retained record at `recordAt` goes whole: a fault in its shape, else a leaf of its own the encoding would
// change, named here so the leaf check never names one under a record that stands.
function recordRefusal(
  fault: Fault | undefined,
  recordAt: readonly FieldKey[],
  faults: Faults,
): string | undefined {
  if (fault !== undefined) {
    return `the retained record is not the shape the reader wrote (${faultText(fault)})`;
  }

  for (const [path, why] of faults) {
    const keys = fieldKeys(path);
    if (strictlyUnder(keys, recordAt)) {
      return `${RECORD_ENCODING} (${fieldPath(...keys.slice(recordAt.length))}: ${why})`;
    }
  }

  return undefined;
}

// A step's or a call's retained record as the writer may trust it: the record as read, or nothing once it was
// refused whole (decided gone before the walk, out of shape, or failing the rule `also` holds it to), the step
// then written fresh from the ATIF. The holder stands as given either way (the shared rule's strip `none`).
export function retained(
  out: Out,
  owner: Extensible,
  kind: RecordKind,
  at: readonly FieldKey[],
  walk: Walk,
  also?: (record: RowRecord) => string | undefined,
): RowRecord | undefined {
  const { faults, agentId } = walk;
  const judged = heldRecord(out, owner, at, {
    at: "record",
    present: "defined",
    strip: "none",
    held: (record) => {
      const fault =
        walk.verdicts.get(fieldPath(...recordKeys(at))) ??
        recordRefusal(recordFault(kind, record, agentId), recordKeys(at), faults) ??
        also?.(record as RowRecord);

      return fault === undefined
        ? { kind: "record", record: record as RowRecord }
        : { kind: "fault", fault };
    },
  });

  return judged.kind === "standing" ? judged.record : undefined;
}

// A record whose rows the file will write claims their uuids; one under uuids the file already has goes whole,
// taking what the rules before named under it, its rows then written fresh. A record whose rows are never written (an unanswered call's) claims nothing.
export function claimed(
  out: Out,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  walk: Walk,
  result?: Action,
): RowRecord | undefined {
  if (record === undefined || walk.uuids.claim(record, result)) return record;

  refuseWhole(out, recordKeys(at), DUPLICATE_ROWS);

  return undefined;
}

// A compaction naming no summary writes its boundary row alone, so a retained summary entry (the row the reader
// read the summary from, with the rows before it) goes by its path, and the record kept is the boundary's entry,
// the one whose uuid the file will take.
export function withoutUnwrittenSummary(
  out: Out,
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
): RowRecord | undefined {
  const summaryless = step.source === "system" && step.compaction?.summary === undefined;
  if (record === undefined || step.compaction === undefined || !summaryless) return record;
  if (record.entries.length < 2) return record;

  refuseField(out, [...recordKeys(at), "entries", 1], SUMMARY_ROW_UNWRITTEN);

  return { ...record, entries: record.entries.slice(0, 1) };
}

// A trajectory's retained record as the writer may trust it, or nothing once it was refused whole.
export function retainedOfTrajectory(
  out: Out,
  header: Trajectory,
  at: readonly FieldKey[],
  sidechain: boolean,
  walk: Pick<Walk, "faults" | "verdicts">,
): TrajectoryRecord | undefined {
  const judged = heldRecord(out, header, at, {
    at: "record",
    present: "defined",
    strip: "none",
    held: (record) => {
      const fault =
        walk.verdicts.get(fieldPath(...recordKeys(at))) ??
        recordRefusal(trajectoryRecordFault(record, sidechain), recordKeys(at), walk.faults);

      return fault === undefined
        ? { kind: "record", record: record as TrajectoryRecord }
        : { kind: "fault", fault };
    },
  });

  return judged.kind === "standing" ? judged.record : undefined;
}

// A result's content is blocks like a message's, less calls: a marker read out of a tool_result goes whole. The
// flag and the end ride on the result row, which a call without an output never writes, and the flag only when it
// says the call errored.
// A recorded result row sits past the row holding each call it answers, its own and every later block's among the
// step's answered calls (a block whose call is gone leaves the row), or the writer's layout by line would put an
// answer before its question; the record goes whole and the results are written after every recorded row. A call
// the step's retained rows no longer hold (renamed) anchors no line while the rows around it keep theirs, so the
// record goes the same way, and the session written reads; with no retained response at all the writer sits the
// response ahead of its results.
export function resultLineFault(
  action: Action,
  result: RowRecord,
  response: RowRecord | undefined,
  answered: ReadonlySet<string>,
): string | undefined {
  const entry = result.entries[0];
  if (response === undefined || entry === undefined) return undefined;

  // The head run alone: a result past a block of another kind is the plan's to refuse (RESULT_LATE).
  const held = takeWhile(
    recordedBlocksOf(entry.row).slice(1),
    (block) => block.type === RESULT_BLOCK,
  ).flatMap((block) =>
    typeof block.tool_use_id === "string" && answered.has(block.tool_use_id)
      ? [block.tool_use_id]
      : [],
  );
  for (const id of [action.action_id, ...held]) {
    const call = response.entries.find((row) => callIdsOf(row.row).includes(id));
    if (call === undefined) return RESULT_UNHELD;
    if (entry.line <= call.line) return RESULT_LINE;
  }

  return undefined;
}

/** Whether a value at `at` stands as given: present, and one the shared encoding check did not name. */
export function held<T>(value: T | undefined, at: readonly FieldKey[], faults: Faults): value is T {
  return value !== undefined && !faults.has(fieldPath(...at));
}

// The encoding faults among `keys` under `at`, spelled under the record as the shared fold spells a field under
// one refused whole.
export function encodingReasons(
  at: readonly FieldKey[],
  keys: readonly string[],
  faults: Faults,
  prefix = "",
): string[] {
  return keys.flatMap((key) => {
    const why = faults.get(fieldPath(...at, key));

    return why === undefined ? [] : [`${prefix}${key}: ${why}`];
  });
}

// A recorded response row always writes its input and output tokens, so a recorded step whose metrics would
// carry neither has no row; a fresh step renders its usage from the exemplar.
function recordedUsageMissing(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): boolean {
  if (record === undefined) return false;

  const { metrics } = step;

  return (
    metrics === undefined ||
    allRefused(metrics, KEPT.metrics) ||
    !USAGE_COUNTS.every((count) => held(metrics[count], [...at, "metrics", count], faults))
  );
}

// Why a step has no row at all, before anything under it is looked at: a boundary short of what its row writes, or
// a recorded response without the usage its row writes; a count the encoding would change counts as short, its
// fault spelled under the step. Nothing when the step has a row.
export function wholeStepRefusal(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): string[] {
  const { compaction } = step;
  const boundaryShort =
    step.source === "system" &&
    compaction !== undefined &&
    (compaction.trigger === undefined ||
      !BOUNDARY_COUNTS.every((count) =>
        held(compaction[count], [...at, "compaction", count], faults),
      ));
  if (boundaryShort) {
    return [
      BOUNDARY_FIELDS,
      ...encodingReasons([...at, "compaction"], BOUNDARY_COUNTS, faults, "compaction."),
    ];
  }
  if (step.source === "agent" && recordedUsageMissing(step, record, at, faults)) {
    return [
      RECORDED_USAGE,
      ...encodingReasons([...at, "metrics"], USAGE_COUNTS, faults, "metrics."),
    ];
  }

  return [];
}

// The mark a step's row gives its text parts back where the row is no attachment (whose kind is the mark): the
// kind of the row the step maps to (turnRowOf) where the reader writes that kind as a mark (a compact summary's,
// the harness's own response's), else meta for any other row of the harness's; a person's or the model's row none.
export function carriedMark(step: Step, record: RowRecord | undefined): string | undefined {
  if (step.source !== "system") return undefined;

  const { kind } = turnRowOf(step, record?.entries[0], injectedLeft(step));

  return kind === COMPACT_SUMMARY_KIND || kind === SYNTHETIC_KIND ? kind : META_KIND;
}

// The row a system step restores, decided as the writer decides it (turnRowOf): a compaction writes its boundary
// rows, and otherwise the attachment row it was read from, unless the text left is marked a compact summary or
// meta, which are user rows.
export function attachmentRowOf(step: Step, record: RowRecord | undefined): StoreRow | undefined {
  if (step.source !== "system" || step.compaction !== undefined) return undefined;

  const mapped = turnRowOf(step, record?.entries[0], injectedLeft(step));

  return mapped.kind === "attachment" ? mapped.entry.row : undefined;
}

/** Where a step's record keeps an environment attachment's working directory: the entry's index and the directory. */
interface AttachmentDirectory {
  readonly entry: number;
  readonly workingDirectory: string;
}

// The environment attachments a step's record keeps, the record held to the store's shape first (recordFault), so
// a record of another shape (a foreign harness's, a malformed one) is left to the walk, which refuses it by path.
function attachmentDirectories(step: Step, agentId: string | undefined): AttachmentDirectory[] {
  const record = recordAsListed("step", step);
  if (record === undefined || recordFault(recordKindOf(step), record, agentId) !== undefined)
    return [];

  return record.entries.flatMap((entry, index) => {
    const attachment = isJsonObject(entry.row.attachment) ? entry.row.attachment : undefined;
    const snapshot = isJsonObject(attachment?.snapshot) ? attachment.snapshot : undefined;

    return attachment?.type === ENVIRONMENT_ATTACHMENT &&
      typeof snapshot?.workingDirectory === "string"
      ? [{ entry: index, workingDirectory: snapshot.workingDirectory }]
      : [];
  });
}

// The step with every environment attachment's snapshot respelled through `spelled`, each on its own, in the
// document's own listing order (recordAsListed); as given where it keeps none.
function respelledStep(
  step: Step,
  agentId: string | undefined,
  spelled: (directory: string, agentId: string | undefined) => string,
): Step {
  const places = new Map(
    attachmentDirectories(step, agentId).map((place) => [
      place.entry,
      spelled(place.workingDirectory, agentId),
    ]),
  );
  const record = recordAsListed("step", step);
  if (record === undefined || places.size === 0) return step;

  const entries = record.entries.map((entry, index) => {
    const to = places.get(index);

    return to === undefined
      ? entry
      : setInUnsafe(entry, ["row", "attachment", "snapshot", "workingDirectory"], to);
  });

  return setInUnsafe(
    step,
    ["extensions", VERBATIM_EXTENSION_NAMESPACE, "record", "entries"],
    entries,
  );
}

// The step with every environment attachment's snapshot naming `to`.
function movedStep(step: Step, agentId: string | undefined, to: string): Step {
  return respelledStep(step, agentId, () => to);
}

/**
 * The document with every environment attachment's working directory respelled through `spelled`, each in place
 * and on its own, the agent's id beside it (none for the root), the session never judged as a whole (the plug-in's
 * `respell`, the unnamed write's).
 */
export function respelledRecords(
  document: SessionDocument,
  spelled: (directory: string, agentId: string | undefined) => string,
): SessionDocument {
  const { trajectory } = document;
  const root = rootTrajectory(trajectory);

  return {
    ...document,
    trajectory: {
      ...trajectory,
      trajectories: trajectory.trajectories.map((record) => ({
        ...record,
        steps: record.steps.map((step) =>
          respelledStep(step, record === root ? undefined : record.trajectory_id, spelled),
        ),
      })),
    },
  };
}

/**
 * The document as Claude Code would have recorded it at `to` in place of `from` (the plug-in's `relocate`): every
 * environment attachment's snapshot names `to` as its working directory, the row the reader takes the session's
 * cwd from before the rows' own. The attachments and `from` naming more than one directory between them is a
 * session that moved while it ran, which no measurement covers, so it is refused by name (movedSession).
 *
 * @throws {Error} the attachments and `from` name more than one working directory
 */
export function relocatedRecords(
  document: SessionDocument,
  from: string | undefined,
  to: string,
): SessionDocument {
  const { trajectory } = document;
  const root = rootTrajectory(trajectory);
  const agentIdOf = (record: TrajectoryWithSteps) =>
    record === root ? undefined : record.trajectory_id;
  const recorded = uniq([
    ...(from === undefined ? [] : [from]),
    ...trajectory.trajectories.flatMap((record) =>
      record.steps.flatMap((step) =>
        attachmentDirectories(step, agentIdOf(record)).map((place) => place.workingDirectory),
      ),
    ),
  ]);
  if (recorded.length > 1) throw new Error(movedSession(recorded));

  return {
    ...document,
    trajectory: {
      ...trajectory,
      trajectories: trajectory.trajectories.map((record) => ({
        ...record,
        steps: record.steps.map((step) => movedStep(step, agentIdOf(record), to)),
      })),
    },
  };
}

// A person's or the harness's record restores its row where the row is of the kind the step maps to (turnRowOf);
// of another kind (a user step over an attachment row, the harness's text marked meta over one, a meta row marked
// a summary) the writer would restore neither it nor the rows before it, so the record goes whole and the step
// writes fresh. A person's compaction goes by its path in the same pass, so the row is judged beside it. The
// shape held the record to its one entry.
export function rowReplaced(step: Step, record: RowRecord): string | undefined {
  const held = recordKindOf(step);
  if (held === "response" || held === "compaction") return undefined;

  const entry = record.entries[0] as RowEntry;
  const mapped = turnRowOf(step, entry, injectedLeft(step)).kind;
  const kind = rowKindOf(entry.row);
  if (kind === mapped) return undefined;

  return `the step maps to a ${mapped} row, not the ${kind ?? entry.row.type} row retained, which the writer would not restore; the record goes with the rows before it, and the step writes fresh`;
}

// The plan of a response's results over what stands, kept by the step's path for the header check after the steps.
export function planned(
  walk: Walk,
  step: Step,
  at: readonly FieldKey[],
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
  answered: readonly AnsweredCall[],
): ResultPlan {
  const plan = resultPlan(parts, record, answered, step.start_time);
  walk.plans.set(fieldPath(...at), plan);

  return plan;
}

// What the plan of the results (resultPlan) refuses goes by its path: a record the rows cannot carry, whole, its
// claim on its rows given back so the results write fresh and no tail stands on the row; and a held result's end
// apart from the time its row is written at, since the row carries one time, its holder's.
export function refuseSharedRows(
  out: Out,
  actions: readonly Action[],
  answered: readonly AnsweredCall[],
  plan: ResultPlan,
  at: readonly FieldKey[],
  walk: Walk,
): void {
  const reasons: Readonly<Record<ResultConflict, string>> = {
    placed: RESULT_PLACED,
    stray: RESULT_STRAY,
    late: RESULT_LATE,
  };
  for (const [index, action] of actions.entries()) {
    const conflict = plan.refused.get(action.action_id);
    if (conflict !== undefined) {
      refuseField(out, recordKeys([...at, "actions", index]), reasons[conflict]);
      const record = answered.find((call) => call.action.action_id === action.action_id);
      if (record !== undefined) walk.uuids.release({ entries: record.entries });
    }

    const place = plan.places.get(action.action_id);
    const shared = place !== undefined && place.holder !== action.action_id;
    if (
      shared &&
      action.end_time !== undefined &&
      action.end_time !== plan.times.get(action.action_id)
    ) {
      refuseField(out, [...at, "actions", index, "end_time"], RESULT_SHARED_END);
    }
  }
}

// A turn read from the blocks after a result row's results names that row as its tail: the row takes the turn's
// blocks back on write, and a boundary preserving the row preserves the turn. The tail stands on a turn with no
// record of its own that reads as the row gives it (its marks, its time, blocks to carry), naming a result row
// still open: a record before it holds the row and no step settled since but the tails of the row's siblings;
// otherwise it goes by its path and the turn writes fresh. The row comes back when it stands, since the turn's
// content is then judged as the row's blocks after its results (checkTurnContent).
export function checkTail(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
): ResultStanding | undefined {
  const payload = verbatimExtension("step", step);
  if (payload?.tail === undefined) return undefined;

  const judged = tailJudged(step, payload.record, payload.tail, walk);
  if (typeof judged !== "string") return judged;

  refuseField(out, [...at, "extensions", NAMESPACE, "tail"], judged);

  return undefined;
}

// The row a tail stands on, or why it goes by its path.
function tailJudged(
  step: Step,
  record: unknown,
  tail: unknown,
  walk: Walk,
): ResultStanding | string {
  if (step.source === "agent" || step.compaction !== undefined) return TAIL_NOT_TURN;
  if (record !== undefined) return TAIL_WITH_RECORD;

  const fault = faultOf(TAIL_RECORD, tail);
  if (fault !== undefined) return `${TAIL_OFF_SHAPE} (${faultText(fault)})`;

  const { row } = tail as RowTail;
  const held = walk.uuids.resultStanding(row);
  if (held === undefined) return TAIL_UNHELD;
  if (held.standing === "past") return TAIL_PAST;
  if (held.standing === "behind") return TAIL_BEHIND;
  if (step.source !== (rowKindOf(held.row) === "user" ? "user" : "system")) return TAIL_SOURCE;
  if (step.start_time !== undefined && step.start_time !== held.end) return TAIL_TIME;
  if ((step.content ?? []).length === 0) return TAIL_EMPTY;

  return held;
}

// The mark a result row gives a tail's texts back: its own kind where the harness wrote it, none for the person's.
export function markOfRow(row: StoreRow): string | undefined {
  const kind = rowKindOf(row);

  return kind === META_KIND || kind === COMPACT_SUMMARY_KIND ? kind : undefined;
}

// Where a notice goes back among the step before's rows (noticePlace over the span the file keeps), with the record
// that places it: the line, or none for any other step. A notice whose line sits before a result row whose tail a
// turn before it took would be carried back ahead of that turn, so its record goes by its path, its claim given
// back, and the notice writes fresh at the end like any turn.
export function noticePlaced(
  out: Out,
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  walk: Walk,
): { readonly record: RowRecord | undefined; readonly noticeAt: number | undefined } {
  if (record === undefined || !isNoticeStep(step, record)) return { record, noticeAt: undefined };

  const groups = stepGroups(step, { record, tailed: false });
  const line = groups[0]?.line;
  if (line === undefined || noticePlace(step, record, groups, walk.uuids.span) === -1) {
    return { record, noticeAt: undefined };
  }
  if (!walk.uuids.tailTakenAfter(line)) return { record, noticeAt: line };

  refuseField(out, recordKeys(at), NOTICE_BEHIND);
  walk.uuids.release(record);

  return { record: undefined, noticeAt: undefined };
}
