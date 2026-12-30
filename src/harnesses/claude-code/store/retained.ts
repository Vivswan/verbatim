// What the writer takes on trust from a retained record once the walk let it through, held to the shape the
// reader wrote (record.schema.json, the deepest reported field out of shape named) and then to what only code can judge
// across rows: a sidechain's rows carry its id, a response's rows one block index each, a compaction's summary
// row after its boundary. A sidechain's transcript path is resolved here for the walk and the writer alike, and so
// is where a step's rows go in the file (agentGroups, noticePlace, emittedGroups).

import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  Action,
  ContentPart,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { FieldKey } from "../../contract/paths.ts";
import { RECORD_KEYS } from "../../contract/records.ts";
import {
  type Block,
  COMPACT_BOUNDARY,
  COMPACT_SUMMARY_KIND,
  META_KIND,
  NOTICE_KIND,
  type RowEntry,
  type RowRecord,
  SESSION_FILE_SUFFIX,
  SESSION_SUFFIX,
  type StoreRow,
  SUBAGENT_FILE_PREFIX,
  SUBAGENTS_DIR,
  type TrajectoryRecord,
} from "../harness/records.ts";
import { blockIdentities, identityBlocksOf } from "./parts.ts";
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
const PART_RECORD = "partRecord";
// The root a sidechain's transcript path is resolved under, so a path leaving the session folder shows.
const ROOT = "/session";

/** The row kinds a step that is not a response or a compaction writes as. */
export type TurnRowKind = "user" | "meta" | "compact_summary" | "attachment" | "notice";

/** The row a turn step maps to: a turn row of a kind, or the recorded attachment or notice row it was read from. */
export type TurnRow =
  | { readonly kind: Exclude<TurnRowKind, "attachment" | "notice"> }
  | { readonly kind: "attachment" | "notice"; readonly entry: RowEntry };

/** The kind a retained row is as a turn row, or nothing for a row no turn step writes (a response's, a boundary). */
export function rowKindOf(row: StoreRow): TurnRowKind | undefined {
  if (row.type === "attachment") return "attachment";
  if (row.type === "system") return row.subtype === COMPACT_BOUNDARY ? undefined : NOTICE_KIND;
  if (row.type !== "user") return undefined;
  if (row.isCompactSummary === true) return COMPACT_SUMMARY_KIND;

  return row.isMeta === true ? META_KIND : "user";
}

/**
 * Whether `step` is a notice the writer restores as read: a system step with no compaction whose retained record
 * (held to the shape first) holds a notice row.
 */
export function isNoticeStep(step: Step, record: RowRecord | undefined): boolean {
  const row = record?.entries[0]?.row;

  return (
    step.source === "system" &&
    step.compaction === undefined &&
    row !== undefined &&
    rowKindOf(row) === NOTICE_KIND
  );
}

/**
 * The text a notice step writes into its row and sends as the user's: the step's one text part where it has one,
 * else the row's own string (the part dropped); none for a notice whose row carries no text.
 */
export function noticeText(step: Step, record: RowRecord | undefined): string | undefined {
  const own = record?.entries[0]?.row.content;
  if (typeof own !== "string") return undefined;

  const [only] = step.content ?? [];

  return step.content?.length === 1 && only?.type === "text" ? only.text : own;
}

/**
 * Where a notice step's rows go back among the rows of the step before it: the reader folds a response's results
 * and a compaction's summary into their step, so a notice the file held among those rows reads as the step after;
 * its recorded line, strictly inside the step before's span of lines, puts it back where the file had it (the index
 * among `previous`), and -1 anywhere else, so a notice an edit moved stays where it was moved.
 */
export function noticePlace(
  step: Step,
  record: RowRecord | undefined,
  groups: readonly { readonly line?: number }[],
  previous: readonly { readonly line?: number }[],
): number {
  const line = groups[0]?.line;
  if (groups.length !== 1 || line === undefined || !isNoticeStep(step, record)) return -1;

  const lines = previous.flatMap((kept) => (kept.line === undefined ? [] : [kept.line]));
  if (lines.length === 0 || line <= Math.min(...lines) || line >= Math.max(...lines)) return -1;

  return previous.findIndex((kept) => (kept.line ?? -1) > line);
}

/** `groups` in the order of the file: by line, one without a line last, ties in the order given. */
export function inFileOrder<T extends { readonly line?: number }>(groups: readonly T[]): T[] {
  return groups.toSorted((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
}

/** A recorded row of a response: its position among the response's blocks, and the identity of the block it held. */
export interface RecordedBlock {
  readonly entry: RowEntry;
  readonly position: number;
  readonly identity: string;
}

function blockOf(row: StoreRow): Block {
  const message = isJsonObject(row.message) ? row.message : {};
  const [block] = Array.isArray(message.content) ? (message.content as Block[]) : [];

  return block ?? { type: "" };
}

/**
 * The reader keeps blocks in `apiBlockIndex` order as a dense list, so a recorded row's position is its rank by
 * that index. A row's record carries the identity of every block it held (one in the measured store); the match
 * goes by the first block's kind and, for a call, its id, so a row of several blocks (GAPS `several-block-row`)
 * stands for its first alone and its unchanged response is rendered one row per block. The list keeps the file's
 * order. The one ranking the restoration decision (restoredInPlace) and the writer's rows go by.
 */
export function recordedBlocks(record: RowRecord): RecordedBlock[] {
  const ordered = record.entries.toSorted(
    (a, b) => Number(a.row.apiBlockIndex ?? 0) - Number(b.row.apiBlockIndex ?? 0),
  );
  const identities = blockIdentities(ordered.map((entry) => blockOf(entry.row)));
  const ranked = new Map(
    ordered.map((entry, position) => [
      entry,
      { entry, position, identity: identities[position] ?? "" },
    ]),
  );

  return record.entries.flatMap((entry) => ranked.get(entry) ?? []);
}

/**
 * Whether a response's recorded rows are restored in place: as many as the step's blocks (`parts`, each its own
 * block), with the same identities in the same order; the writer renders the response otherwise, and the walk
 * reads the end back by the same rule.
 */
export function restoredInPlace(
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
): boolean {
  if (record === undefined) return false;

  const live = blockIdentities(identityBlocksOf(parts));
  const recorded = recordedBlocks(record)
    .toSorted((a, b) => a.position - b.position)
    .map((block) => block.identity);

  return isDeepStrictEqual(live, recorded);
}

/** A run of rows the writer emits at one place in the file: `line` places it, and the side rows of `entries` go ahead of it. */
export interface RowGroup {
  readonly line: number | undefined;
  readonly entries: readonly RowEntry[];
}

/** An answered call as the grouping places its result: the action, and the result row entries its retained record holds (none for a fresh result). */
export interface AnsweredCall {
  readonly action: Action;
  readonly entries: readonly RowEntry[];
}

/** A result's run, with the call it answers. */
export interface ResultGroup extends RowGroup {
  readonly action: Action;
}

/** A response step's runs: its own rows, restored one per recorded row or rendered into the first, and one per answered call. */
export interface AgentGroups {
  /** Whether the recorded rows are restored in place (restoredInPlace); else the first group holds every rendered row. */
  readonly restored: boolean;
  readonly response: readonly RowGroup[];
  readonly results: readonly ResultGroup[];
}

/**
 * A response's rows as the writer groups them, in the order it builds them (the file's order is settled by
 * inFileOrder, ties in that order): a recorded row is a group at its line, its side rows ahead of it, whether the
 * row is restored there or the response is rendered into the first; a response with no rows of its own sits at
 * the first of its results' lines; a result at its recorded row's line, one without a row at the last line the
 * response's rows and recorded results reach, after a recorded result at that line only by call order. The writer,
 * the side-row order the header is read by (sideRowsOf), the order results go to the model in, and the end the walk
 * reads back share this one grouping, so a notice placed back among the groups (noticePlace) lands the same in
 * each. `parts` and `answered` are what the rows will hold: the step's own, or what the walk's drops leave.
 */
export function responseGroups(
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
  answered: readonly AnsweredCall[],
): AgentGroups {
  const resultLines = answered.flatMap(({ entries }) => entries.map((entry) => entry.line));
  const lines = [...(record?.entries ?? []).map((entry) => entry.line), ...resultLines];
  const anchor = lines.length === 0 ? undefined : Math.max(...lines);

  return {
    restored: restoredInPlace(parts, record),
    response:
      record === undefined
        ? [{ line: resultLines.length === 0 ? undefined : Math.min(...resultLines), entries: [] }]
        : record.entries.map((entry) => ({ line: entry.line, entries: [entry] })),
    results: answered.map(({ action, entries }) => ({
      action,
      entries,
      line: entries[0]?.line ?? anchor,
    })),
  };
}

/** A response step's rows as the writer groups them (responseGroups), from the step's own parts, record, and answered calls. */
export function agentGroups(step: Step): AgentGroups {
  const answered = (step.actions ?? [])
    .filter((action) => action.output !== undefined)
    .map((action) => ({ action, entries: recordOfAction(action)?.entries ?? [] }));

  return responseGroups(step.content ?? [], recordOf(step), answered);
}

/**
 * Any step's rows as the writer groups them, in file order: a response's by agentGroups, any other step's recorded
 * rows one group each (a compaction's boundary row and its summary row, a turn's one row).
 */
export function stepGroups(step: Step): RowGroup[] {
  if (step.source === "agent") {
    const { response, results } = agentGroups(step);

    return inFileOrder([...response, ...results]);
  }

  return inFileOrder(
    (recordOf(step)?.entries ?? []).map((entry) => ({ line: entry.line, entries: [entry] })),
  );
}

/**
 * The steps' groups in the order the writer emits them: each step's after the step before's, a notice's back
 * among the step before's where its line puts it (noticePlace), as `placedBack` gives them for the groups they
 * then follow (every group emitted before the place, side-only and empty groups included).
 */
export function emittedGroups<T extends { readonly line?: number }>(
  steps: readonly Step[],
  groupsOf: (step: Step) => T[],
  placedBack: (step: Step, groups: T[], before: readonly T[]) => T[],
): T[] {
  const emitted: T[] = [];
  // Where the step before's groups begin, so a notice can go back among them.
  let start = 0;
  for (const step of steps) {
    const groups = groupsOf(step);
    const within = noticePlace(step, recordOf(step), groups, emitted.slice(start));
    if (within === -1) {
      start = emitted.length;
      emitted.push(...groups);
    } else {
      const place = start + within;
      emitted.splice(place, 0, ...placedBack(step, groups, emitted.slice(0, place)));
    }
  }

  return emitted;
}

/**
 * The row a turn step maps to, as the writer restores it: a person's step a user row; the harness's its summary
 * row where `injected` (the mark its texts carry) says compact summary, else the notice row `entry` holds, else
 * the attachment row `entry` holds unless the mark says meta, else a user row marked meta, as for a step from
 * elsewhere this store has no row for.
 */
export function turnRowOf(
  step: Step,
  entry: RowEntry | undefined,
  injected: string | undefined,
): TurnRow {
  if (step.source !== "system") return { kind: "user" };
  if (injected === COMPACT_SUMMARY_KIND) return { kind: COMPACT_SUMMARY_KIND };
  if (entry !== undefined && rowKindOf(entry.row) === NOTICE_KIND) {
    return { kind: NOTICE_KIND, entry };
  }
  if (entry !== undefined && entry.row.type === "attachment" && injected !== META_KIND) {
    return { kind: "attachment", entry };
  }

  return { kind: META_KIND };
}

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
