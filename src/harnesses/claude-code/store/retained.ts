// What the writer takes on trust from a retained record once the walk let it through, held to the shape the
// reader wrote (record.schema.json, the deepest reported field out of shape named) and then to what only code can judge
// across rows: a sidechain's rows carry its id, a response's rows one block index each, a compaction's summary
// row after its boundary. A sidechain's transcript path is resolved here for the walk and the writer alike, and so
// is where a step's rows go in the file (resultPlanOf, noticePlace, emittedGroups).

import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sortBy } from "es-toolkit";
import { markedContent } from "../../../atif/document/model.ts";
import type {
  Action,
  ContentPart,
  Step,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { type FieldKey, fieldPath, isJsonObject } from "../../../shared/json.ts";
import { RECORD_KEYS } from "../../contract/walk/walk.ts";
import {
  type Block,
  COMPACT_BOUNDARY,
  COMPACT_SUMMARY_KIND,
  isChainKind,
  isSyntheticRow,
  META_KIND,
  NOTICE_KIND,
  type RowEntry,
  type RowRecord,
  type RowTail,
  SENT_NOTICE_SUBTYPE,
  SESSION_FILE_SUFFIX,
  SESSION_SUFFIX,
  type StoreRow,
  SUBAGENT_FILE_PREFIX,
  SUBAGENTS_DIR,
  SYNTHETIC_KIND,
  type TrajectoryRecord,
} from "../harness/records.ts";
import { blockIdentities, headResultsOf, identityBlocksOf } from "./parts.ts";
import { type Fault, faultOf } from "./schema.ts";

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

/** The schema definition a turn's `tail` is held to: `{ row: <uuid> }`, the result row the turn was read from. */
export const TAIL_RECORD = "rowTail";
// The root a sidechain's transcript path is resolved under, so a path leaving the session folder shows.
const ROOT = "/session";

/** The row kinds a step that is not a response or a compaction writes as. */
export type TurnRowKind =
  "user" | "meta" | "compact_summary" | "attachment" | "notice" | "synthetic";

/** The turn row kinds a step restores from the row it was read from alone, never from an exemplar: an attachment, a notice, the harness's own response. */
export type RestoredKind = "attachment" | "notice" | "synthetic";

/** The row a turn step maps to: a turn row of a kind, or the recorded row of a kind restored as read. */
export type TurnRow =
  | { readonly kind: Exclude<TurnRowKind, RestoredKind> }
  | { readonly kind: RestoredKind; readonly entry: RowEntry };

/** The kind a retained row is as a turn row, or nothing for a row no turn step writes (a response's, a boundary). */
export function rowKindOf(row: StoreRow): TurnRowKind | undefined {
  if (row.type === "attachment") return "attachment";
  if (row.type === "system") return row.subtype === COMPACT_BOUNDARY ? undefined : NOTICE_KIND;
  if (row.type === "assistant") return isSyntheticRow(row) ? SYNTHETIC_KIND : undefined;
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
 * The text a notice step writes into its row: the step's one text part where it has one, else the row's own string
 * (the part dropped); none for a notice whose row carries no text.
 */
export function noticeText(step: Step, record: RowRecord | undefined): string | undefined {
  const own = record?.entries[0]?.row.content;
  if (typeof own !== "string") return undefined;

  const [only] = step.content ?? [];

  return step.content?.length === 1 && only?.type === "text" ? only.text : own;
}

/**
 * The text a notice step sends as the user's: its row's text for the one subtype the harness sends (a local
 * command's output, SENT_NOTICE_SUBTYPE); none for any other notice, whose text stays on its row alone.
 */
export function sentNoticeText(step: Step, record: RowRecord | undefined): string | undefined {
  return record?.entries[0]?.row.subtype === SENT_NOTICE_SUBTYPE
    ? noticeText(step, record)
    : undefined;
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

/** A result's run, with the call it answers and, for a call whose own record stands, the calls its row holds in the row's order (itself first); none for a held or a fresh result. */
export interface ResultGroup extends RowGroup {
  readonly action: Action;
  readonly holds: readonly string[];
}

/** How an answered call's result writes and composes: the call whose record row holds it (its own, or another's), that row's line, the block's rank in the row, and the block the record kept for it. */
export interface ResultPlace {
  readonly holder: string;
  readonly line: number;
  readonly rank: number;
  readonly template: Block;
}

/** Why a result record cannot stand: a later result block of its row names a call the step's rows place already (`placed`), names no call or none answered (`stray`), or stands past a block of another kind, where the reader refuses the row (`late`). */
export type ResultConflict = "placed" | "stray" | "late";

/**
 * The one plan every reader of a response's results shares (GAPS `several-block-result-row`), one algorithm for
 * the writer, the composer and the walk: the writer lays the rows out by it, the composer orders the results and
 * takes their blocks from it, and the walk reads the ends, the shared rows and a tail's start by it. `refused`
 * names the records the rows cannot carry, by call id; the rest of the plan is over the records left, as the
 * writer writes once those records go.
 */
export interface ResultPlan {
  readonly refused: ReadonlyMap<string, ResultConflict>;
  /** Whether the recorded rows are restored in place (restoredInPlace); else the first group holds every rendered row. */
  readonly restored: boolean;
  readonly response: readonly RowGroup[];
  /** The results' runs in the file's order, as the writer lays them out: by line, a tie by the row's order and then by call order. */
  readonly results: readonly ResultGroup[];
  /** Each answered call's place in a recorded result row, by call id; a result no record holds has none and writes a row of its own. */
  readonly places: ReadonlyMap<string, ResultPlace>;
  /** The time each answered call's result is written at and read back with, by call id (resultTimes). */
  readonly times: ReadonlyMap<string, string | undefined>;
}

/** The blocks a recorded row's message holds, as the record keeps them. */
export function recordedBlocksOf(row: StoreRow): Block[] {
  const message = isJsonObject(row.message) ? row.message : {};

  return Array.isArray(message.content) ? (message.content as Block[]) : [];
}

/** The calls a response row makes, by the ids of its `tool_use` blocks (one in the measured store, several under GAPS `several-block-row`); none for a row of another kind. */
export function callIdsOf(row: StoreRow): string[] {
  if (row.type !== "assistant") return [];

  return recordedBlocksOf(row).flatMap((block) =>
    block.type === "tool_use" && typeof block.id === "string" ? [block.id] : [],
  );
}

/** The results a result row holds, its head run of `tool_result` blocks (headResultsOf); none for a row of another kind. */
export function resultBlocksOf(row: StoreRow): Block[] {
  if (row.type !== "user") return [];

  const message = isJsonObject(row.message) ? row.message : {};

  return headResultsOf(Array.isArray(message.content) ? (message.content as Block[]) : []);
}

/** The calls a result row answers, by the `tool_use_id` of each of its results (resultBlocksOf); none for a row of another kind. */
export function resultIdsOf(row: StoreRow): string[] {
  return resultBlocksOf(row).flatMap((block) =>
    typeof block.tool_use_id === "string" ? [block.tool_use_id] : [],
  );
}

/** The uuids of the chain rows among `rows`, the ones the store indexes a file by. */
export function chainUuidsOf(rows: readonly StoreRow[]): string[] {
  return rows.flatMap((row) =>
    isChainKind(row.type) && typeof row.uuid === "string" ? [row.uuid] : [],
  );
}

/**
 * The plan of a response's results (ResultPlan) over `answered`, the step's answered calls in their order with the
 * result row entries each one's record holds, `parts` and `record` what the response's own rows will hold, and
 * `start` the step's start, or none where unknown.
 */
export function resultPlan(
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
  answered: readonly AnsweredCall[],
  start: string | undefined,
): ResultPlan {
  const { refused, places, rows } = resultPlaces(answered);
  const standing = answered.map((call) =>
    refused.has(call.action.action_id) ? { action: call.action, entries: [] } : call,
  );
  const groups = responseGroups(parts, record, standing, places, rows);

  return { refused, ...groups, places, times: resultTimes(start, groups.results, places) };
}

/** A response step's plan (resultPlan) from the step's own parts, record, answered calls, and start. */
export function resultPlanOf(step: Step): ResultPlan {
  const answered = (step.actions ?? [])
    .filter((action) => action.output !== undefined)
    .map((action) => ({ action, entries: recordOfAction(action)?.entries ?? [] }));

  return resultPlan(markedContent(step), recordOf(step), answered, step.start_time);
}

// Each call's place among the recorded rows, the calls each standing row holds in its order, and the records the
// rows cannot carry. A call's own record holds its result first, whatever id its first block names (the writer
// sets it); each later `tool_result` block of a row names the call it holds. A record's own faults go first (a
// block naming no call or none answered, one past a block of another kind, one naming a call a block before it
// in the row names), each refusing the record whole and placing nothing; then, in call order, a record whose later
// block names a call another standing record owns, or a standing record before it placed, is refused the same,
// since the writer would write the row without the block or over the other.
function resultPlaces(answered: readonly AnsweredCall[]): {
  readonly refused: Map<string, ResultConflict>;
  readonly places: Map<string, ResultPlace>;
  readonly rows: Map<string, readonly string[]>;
} {
  const outputs = new Set(answered.map(({ action }) => action.action_id));
  const scanned = answered.flatMap(({ action, entries }) =>
    entries[0] === undefined
      ? []
      : [{ action, entry: entries[0], ...laterPlaces(action, entries[0], outputs) }],
  );
  const refused = new Map(
    scanned.flatMap(({ action, conflict }) =>
      conflict === undefined ? [] : [[action.action_id, conflict] as const],
    ),
  );
  const standing = scanned.filter(({ action }) => !refused.has(action.action_id));
  const owned = new Set(standing.map(({ action }) => action.action_id));
  const places = new Map<string, ResultPlace>();
  const rows = new Map<string, readonly string[]>();
  for (const { action, own } of standing) {
    if ([...own.keys()].some((call) => owned.has(call) || places.has(call))) {
      refused.set(action.action_id, "placed");
      continue;
    }

    for (const [call, place] of own) places.set(call, place);
    rows.set(action.action_id, [action.action_id, ...own.keys()]);
  }
  for (const { action, entry } of standing) {
    const [first] = recordedBlocksOf(entry.row);
    if (refused.has(action.action_id) || first === undefined) continue;

    places.set(action.action_id, {
      holder: action.action_id,
      line: entry.line,
      rank: 0,
      template: first,
    });
  }

  return { refused, places, rows };
}

// The places a record's later result blocks give the calls they name, or the record's own conflict instead: a block
// naming no call, or a call with no output of the step, is stray; one past a block of another kind is late, since
// the reader refuses such a row; one naming the record's own call, or a call a block before it in the row names,
// is placed.
function laterPlaces(
  action: Action,
  entry: RowEntry,
  outputs: ReadonlySet<string>,
): { readonly conflict: ResultConflict | undefined; readonly own: Map<string, ResultPlace> } {
  const own = new Map<string, ResultPlace>();
  let conflict: ResultConflict | undefined;
  let pastResults = false;
  for (const [rank, block] of recordedBlocksOf(entry.row).entries()) {
    if (block.type !== "tool_result") {
      pastResults = true;
      continue;
    }
    if (rank === 0) continue;

    const call = typeof block.tool_use_id === "string" ? block.tool_use_id : undefined;
    const fault = pastResults ? "late" : conflictOf(call, action.action_id, outputs, own);
    if (fault !== undefined) conflict ??= fault;
    else if (call !== undefined) {
      own.set(call, { holder: action.action_id, line: entry.line, rank, template: block });
    }
  }

  return { conflict, own };
}

// A later result block's own fault, by the call it names: none or none answered is stray; the row's own call, or
// one a block before it placed, is placed; else none.
function conflictOf(
  call: string | undefined,
  holder: string,
  outputs: ReadonlySet<string>,
  own: ReadonlyMap<string, ResultPlace>,
): ResultConflict | undefined {
  if (call === undefined || !outputs.has(call)) return "stray";

  return call === holder || own.has(call) ? "placed" : undefined;
}

// The time each answered call's result is written at and read back with, by call id, over `results` in their
// order: a result in another call's row takes that row's time, its holder's; any other its own end, else the time
// of the result before it, else `start`.
function resultTimes(
  start: string | undefined,
  results: readonly ResultGroup[],
  places: ReadonlyMap<string, ResultPlace>,
): Map<string, string | undefined> {
  const times = new Map<string, string | undefined>();
  let time = start;
  for (const { action } of results) {
    const holder = places.get(action.action_id)?.holder;
    const shared = holder !== undefined && holder !== action.action_id;
    time = shared ? times.get(holder) : (action.end_time ?? time);
    times.set(action.action_id, time);
  }

  return times;
}

// A response's rows as the writer groups them, in the order it builds them (the file's order is settled by
// inFileOrder, ties in that order): a recorded row is a group at its line, its side rows ahead of it, whether the
// row is restored there or the response is rendered into the first; a response with no rows of its own sits at
// the first of its results' lines; a result at its recorded row's line, one another call's record row holds at
// that row's line in the row's order (`places`), one without a row at the last line the response's rows and
// recorded results reach, after a recorded result at that line only by call order. The writer, the side-row order
// the header is read by (sideRowsOf), the order results go to the model in, and the end the walk reads back share
// this one grouping (noticePlace lands the same in each); `parts` and `answered` are what the rows will hold.
function responseGroups(
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
  answered: readonly AnsweredCall[],
  places: ReadonlyMap<string, ResultPlace>,
  rows: ReadonlyMap<string, readonly string[]>,
): Pick<ResultPlan, "restored" | "response" | "results"> {
  const resultLines = answered.flatMap(({ entries }) => entries.map((entry) => entry.line));
  const lines = [...(record?.entries ?? []).map((entry) => entry.line), ...resultLines];
  const anchor = lines.length === 0 ? undefined : Math.max(...lines);
  // A result sits at its row's place in the row's order; a result in a row of its own keeps its call order.
  const orderOf = (id: string): number =>
    answered.findIndex(({ action }) => action.action_id === id);
  const results = sortBy(
    answered.map(({ action, entries }, index) => {
      const own = places.get(action.action_id);

      return {
        action,
        entries,
        holds: rows.get(action.action_id) ?? [],
        line: entries[0]?.line ?? own?.line ?? anchor,
        order: own === undefined ? index : orderOf(own.holder),
        rank: own?.rank ?? 0,
      };
    }),
    [(group) => group.line ?? Number.POSITIVE_INFINITY, "order", "rank"],
  ).map(({ order: _order, rank: _rank, ...group }) => group);

  return {
    restored: restoredInPlace(parts, record),
    response:
      record === undefined
        ? [{ line: resultLines.length === 0 ? undefined : Math.min(...resultLines), entries: [] }]
        : record.entries.map((entry) => ({ line: entry.line, entries: [entry] })),
    results,
  };
}

/** What a step's rows are grouped from: a response's plan, or a turn's or a compaction's record and whether a standing tail writes the turn into its row; the writer reads them off the step, the walk gives what it judged. */
export type StepRows =
  | { readonly plan: ResultPlan }
  | { readonly record: RowRecord | undefined; readonly tailed: boolean };

/**
 * A step's rows as the writer emits them, in file order, the one emission rule the writer, the header's side-row
 * order (sideRowsOf) and the walk share: a response's by its plan; a turn's or a compaction's recorded rows one
 * group each; a fresh one (no record) one group without a line, the row the writer adds at the end; a turn a
 * standing tail writes into its row none.
 */
export function stepGroups(step: Step, rows: StepRows = rowsOf(step)): RowGroup[] {
  if ("plan" in rows) return inFileOrder([...rows.plan.response, ...rows.plan.results]);
  if (rows.tailed) return [];
  if (rows.record === undefined) return [{ line: undefined, entries: [] }];

  return inFileOrder(rows.record.entries.map((entry) => ({ line: entry.line, entries: [entry] })));
}

// What a step's rows are grouped from, read off the step as given.
function rowsOf(step: Step): StepRows {
  return step.source === "agent"
    ? { plan: resultPlanOf(step) }
    : { record: recordOf(step), tailed: tailOf(step) !== undefined };
}

/**
 * The steps' groups in the order the writer emits them: each step's after the step before's, a notice's back
 * among the step before's where its line puts it (noticePlace), as `placedBack` gives them for the groups they
 * then follow (every group emitted before the place, side-only and empty groups included). `steps` are the
 * steps with whatever rides beside each (the walk's admitted step, or the step alone).
 */
export function emittedGroups<
  S extends { readonly step: Step },
  T extends { readonly line?: number },
>(
  steps: readonly S[],
  groupsOf: (step: S, index: number) => T[],
  placedBack: (step: S, groups: T[], before: readonly T[]) => T[],
): T[] {
  const emitted: T[] = [];
  // Where the step before's groups begin, so a notice can go back among them.
  let start = 0;
  for (const [index, entry] of steps.entries()) {
    const groups = groupsOf(entry, index);
    const within = noticePlace(entry.step, recordOf(entry.step), groups, emitted.slice(start));
    if (within === -1) {
      // A step emitting no row (a tail's turn, written into its row) leaves the step before's span open.
      if (groups.length > 0) start = emitted.length;
      emitted.push(...groups);
    } else {
      const place = start + within;
      emitted.splice(place, 0, ...placedBack(entry, groups, emitted.slice(0, place)));
    }
  }

  return emitted;
}

/**
 * Every row the trajectory's records carry beside the steps' own, in the order the writer emits them: the steps'
 * groups as the writer lays them out (stepGroups, a notice's back among the step before's, emittedGroups), each
 * group's carried rows ahead of it; then the rows that trailed the file. `planAt` is the plan a walk kept for the
 * step at an index, where one holds them; the composer, holding none, builds each.
 */
export function sideRowsOf(
  trajectory: TrajectoryWithSteps,
  planAt: (index: number) => ResultPlan | undefined = () => undefined,
): StoreRow[] {
  const emitted = emittedGroups(
    trajectory.steps.map((step) => ({ step })),
    ({ step }, index) => {
      const plan = planAt(index);

      return stepGroups(step, plan === undefined ? undefined : { plan });
    },
    (_step, groups) => groups,
  );

  return [
    ...emitted.flatMap((group) => group.entries.flatMap((entry) => entry.before)),
    ...(recordOfTrajectory(trajectory.trajectory)?.after ?? []),
  ];
}

/**
 * The row a turn step maps to, as the writer restores it: a person's step a user row; the harness's its summary
 * row where `injected` (the mark its texts carry) says compact summary, else the notice row or the harness's own
 * response row `entry` holds, else the attachment row `entry` holds unless the mark says meta, else a user row
 * marked meta, as for a step from elsewhere this store has no row for.
 */
export function turnRowOf(
  step: Step,
  entry: RowEntry | undefined,
  injected: string | undefined,
): TurnRow {
  if (step.source !== "system") return { kind: "user" };
  if (injected === COMPACT_SUMMARY_KIND) return { kind: COMPACT_SUMMARY_KIND };

  const kind = entry === undefined ? undefined : rowKindOf(entry.row);
  if (entry !== undefined && (kind === NOTICE_KIND || kind === SYNTHETIC_KIND)) {
    return { kind, entry };
  }
  if (entry !== undefined && kind === "attachment" && injected !== META_KIND) {
    return { kind: "attachment", entry };
  }

  return { kind: META_KIND };
}

/** The rows a step was read from, as its extension record holds them. */
export function recordOf(step: Step): RowRecord | undefined {
  return inLineOrder(verbatimExtension("step", step)?.record as RowRecord | undefined);
}

/** A step's or a call's record with its entries as the document lists them, by which a path names an entry; every reader of the rows takes `recordOf` or `recordOfAction`, in file order. */
export function recordAsListed(
  kind: "step" | "action",
  owner: Step | Action,
): RowRecord | undefined {
  return verbatimExtension(kind, owner)?.record as RowRecord | undefined;
}

/** The result row a turn was read from, after its results, by its uuid, as its `tail` names it in the shape the schema holds it to; none for a turn with rows of its own. */
export function tailOf(step: Step): string | undefined {
  const tail = verbatimExtension("step", step)?.tail;
  if (faultOf(TAIL_RECORD, tail) !== undefined) return undefined;

  return (tail as unknown as RowTail).row;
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
function acrossRows(
  record: RowRecord,
  kind: RecordKind,
  agentId: string | undefined,
): Fault | undefined {
  const foreign = record.entries.findIndex(
    ({ row }) => agentId !== undefined && row.agentId !== undefined && row.agentId !== agentId,
  );
  if (foreign !== -1) {
    return {
      field: fieldPath("entries", foreign, "row", "agentId"),
      said: `${agentId}, the sidechain's id, or absent`,
    };
  }
  if (kind === "response") {
    const indices = record.entries.map(({ row }) => Number(row.apiBlockIndex ?? 0));
    if (new Set(indices).size !== indices.length) {
      return { field: "entries", said: "one row per block index" };
    }
  }
  const [boundary, summary] = record.entries;
  if (kind === "compaction" && summary !== undefined && summary.line <= (boundary?.line ?? 0)) {
    return { field: fieldPath("entries", 1, "line"), said: "past the boundary row's line" };
  }

  return undefined;
}

/**
 * The deepest reported field of a step's or an action's retained record out of the shape the reader wrote for a record of
 * `kind`, or nothing when the writer may restore it; `agentId` is the sidechain's id its rows carry, none on the
 * main trajectory.
 */
export function recordFault(
  kind: RecordKind,
  record: unknown,
  agentId: string | undefined,
): Fault | undefined {
  return faultOf(RECORD_SHAPES[kind], record) ?? acrossRows(record as RowRecord, kind, agentId);
}

/** The deepest reported field of a part's retained payload (its block's extras, its injected kind) out of shape, or nothing. */
export function partRecordFault(payload: unknown): Fault | undefined {
  return faultOf(PART_RECORD, payload);
}

// A transcript path under the session folder, as the reader finds one: well formed (the disk spells a lone
// surrogate as U+FFFD, so two names apart only there would be one file), inside subagents/, with a transcript
// suffix, and not leaving the folder; nothing otherwise. The name is judged as given, before a resolver spells it.
function transcriptUnder(relative: string): string | undefined {
  if (!relative.isWellFormed()) return undefined;

  const resolved = posix.resolve(ROOT, relative);
  const inside =
    resolved.startsWith(`${ROOT}/${SUBAGENTS_DIR}/`) && SESSION_FILE_SUFFIX.test(resolved);

  return inside ? resolved.slice(ROOT.length + 1) : undefined;
}

/** Why a fresh sidechain's id, which names its file, names no transcript: a path separator, or a lone surrogate. */
export type FreshNameFault = "separator" | "unspelled";

/** The fault in `id` as a fresh sidechain's file name (`subagents/agent-<id>.jsonl`), or nothing when it names one. */
export function freshNameFault(id: string): FreshNameFault | undefined {
  if (id.includes("/")) return "separator";

  return id.isWellFormed() ? undefined : "unspelled";
}

/**
 * Where a sidechain's transcript goes under the session's folder: its record's file past the first segment (the
 * folder's old name), else `subagents/agent-<trajectory id>.jsonl`; nothing when that path leaves the folder,
 * sits outside subagents/, lacks a transcript suffix, or is not well formed, which the reader would never find or
 * the meta file would overwrite, and nothing for a fresh sidechain whose id has a fault as a name
 * (freshNameFault). The walk judges uniqueness by this and the writer writes to it.
 */
export function sidechainDestination(
  trajectory: TrajectoryWithSteps,
  record: TrajectoryRecord | undefined,
): string | undefined {
  if (record !== undefined) return transcriptUnder(record.file.split("/").slice(1).join("/"));
  if (freshNameFault(trajectory.trajectory_id) !== undefined) return undefined;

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
export function trajectoryRecordFault(record: unknown, sidechain: boolean): Fault | undefined {
  const fault = faultOf(TRAJECTORY_RECORD, record);
  if (fault !== undefined) return fault;

  const { file } = record as TrajectoryRecord;
  if (sidechain && transcriptUnder(file.split("/").slice(1).join("/")) === undefined) {
    return {
      field: "file",
      said: `a transcript under the session folder's ${SUBAGENTS_DIR}/, with a transcript suffix and a well-formed name`,
    };
  }

  return undefined;
}
