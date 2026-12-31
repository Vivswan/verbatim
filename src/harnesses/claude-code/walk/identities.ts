// The keys the store indexes, each written once: within a file a response's id and a row's uuid, across the
// session the sidechains' transcripts and the meta files beside them, counted over what the walk's other rules
// leave standing. A duplicate is refused by its path: a response id by the field, a record by the record (the
// step then writes fresh rows, the sidechain under its own id), a sidechain left with no transcript to write whole.

import { munkres } from "munkres";
import type { Blobs } from "../../../atif/document/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { type FieldKey, fieldPath, trajectoryKeys, withoutFields } from "../../contract/paths.ts";
import {
  foldEmptied,
  refuseField,
  refuseWhole,
  type UnsupportedField,
} from "../../contract/walk.ts";
import {
  isChainKind,
  type RowRecord,
  SESSION_FILE_SUFFIX,
  type StoreRow,
} from "../harness/records.ts";
import {
  chainUuidsOf,
  type ResultPlan,
  type RowGroup,
  recordKeys,
  recordOfTrajectory,
  sidechainDestination,
  sideRowsOf,
} from "../store/retained.ts";

type Out = UnsupportedField[];

/** Every leaf the shared encoding check names on the document as given, by its path. */
export type Faults = ReadonlyMap<string, string>;

/**
 * What one walk carries beside the document: the bytes its media parts name, the encoding's findings, and for
 * the file under judgment the uuids its rows have taken and the sidechain's id its rows carry (none on the main
 * trajectory).
 */
export interface Walk {
  readonly blobs: Blobs;
  readonly faults: Faults;
  readonly uuids: FileUuids;
  readonly agentId: string | undefined;
  /** The plan of each response's results (resultPlan) by the step's path, kept for the header check after the steps. */
  readonly plans: Map<string, ResultPlan>;
  /** The records decided gone before the walk, by path, with why (the carried-answers rule, walk.ts): each is refused where the walk first reads it, so every rule after sees it gone. */
  readonly verdicts: ReadonlyMap<string, string>;
}

// Why a second response under one id goes by its field.
const DUPLICATE_RESPONSE =
  "the reader folds rows into one response by this id, and another response of the file already carries it; without it the writer mints one";

/** Why a record whose rows take uuids the file already writes goes whole. */
export const DUPLICATE_ROWS =
  "its rows' uuids are rows another record of the file writes, and the store indexes rows by uuid; without the record the step writes fresh rows";

// Why a sidechain's record goes when its transcript is another's.
const DUPLICATE_FILE =
  "another sidechain writes the same transcript, or the meta file beside it, under the session folder; without the record the sidechain writes under its own id";

// Why a second trajectory under one id goes whole.
const DUPLICATE_ID =
  "another trajectory of the document carries its id, which names the sidechain's transcript; ATIF holds ids unique, so this one goes whole";

// Why a sidechain with no transcript left to it goes whole.
const YIELDED_NO_DESTINATION =
  "another sidechain writes the same transcript under the session folder, and its own id names no transcript free for it; the sidechain has no file";

// The order a sidechain prefers its landings in, which breaks ties member by member in document order.
const PREFERENCE: Readonly<Record<Landing, bigint>> = { recorded: 0n, fresh: 1n, nowhere: 2n };

/** The judgment of a step refused whole (StepJudgment). */
export const REFUSED_STEP: StepJudgment = { kind: "refused" };

// The uuids a record's rows take in the file: each entry's own row and the chain rows riding before it.
function rowUuidsOf(record: RowRecord): string[] {
  return chainUuidsOf(record.entries.flatMap(({ before, row }) => [...before, row]));
}

/** Whether `trajectory` is a sidechain of `main`, the session. */
export function isSidechainOf(main: TrajectoryWithSteps, trajectory: TrajectoryWithSteps): boolean {
  return trajectory !== main && trajectory.trajectory.parent_trajectory_id === main.trajectory_id;
}

/** Whether a path, or a trajectory record under either of its spellings, is among the refused. */
export interface Refused {
  readonly gone: (keys: readonly FieldKey[]) => boolean;
  readonly recordGone: (index: number, at: readonly FieldKey[]) => boolean;
}

export function refusedOf(out: Out): Refused {
  const refused = new Set(out.map((field) => field.path));
  const gone = (keys: readonly FieldKey[]): boolean => refused.has(fieldPath(...keys));

  return {
    gone,
    recordGone: (index, at) => (at.length > 0 && gone(at)) || gone(["trajectories", index]),
  };
}

/**
 * Where a result row stands for a turn's tail: `held` by a settled record of this file and still open, with the
 * row as recorded and the time it is written at; `past` once any step settled after it or a turn took its tail;
 * `behind` while open, once a turn took the tail of a row after it in the file.
 */
export interface ResultStanding {
  readonly standing: "held" | "past" | "behind";
  readonly row: StoreRow;
  readonly end: string | undefined;
}

/** A result row a record claims, held until the step settles: its call, its line in the file, and, once the step's plan placed it, the time the row is written at and its rank among the step's result rows. */
interface HeldResult {
  readonly uuid: string;
  readonly row: StoreRow;
  readonly call: string;
  readonly line: number;
  end: string | undefined;
  rank: number | undefined;
}

/** A settled result row: as recorded, the time it is written at, its line, and its rank among its response's result rows. */
interface SettledResult extends Omit<ResultStanding, "standing"> {
  readonly line: number;
  readonly rank: number | undefined;
}

/**
 * What the walk settles a step by, one of: refused whole; a standing tail, written into the result row it names; a
 * notice going back to a line among the step before's rows (noticePlace); any other standing step, with the rows it
 * writes as the writer groups them (stepGroups), which open a span of their own.
 */
export type StepJudgment =
  | { readonly kind: "refused" }
  | { readonly kind: "tail"; readonly row: string }
  | { readonly kind: "notice"; readonly line: number }
  | { readonly kind: "rows"; readonly groups: readonly RowGroup[] };

/**
 * The span of rows a notice may go back among (emittedGroups), with the cursors that belong to it: the rows of the
 * last standing step that emitted any, the result rows among them still open for a tail, and the highest rank and
 * the highest line among the rows tails took. A step that emits rows replaces the span whole, so no cursor outlives
 * the span it was set in.
 */
interface Span {
  readonly groups: readonly RowGroup[];
  readonly open: Set<string>;
  closedTo: number;
  tailedTo: number;
}

function spanOf(groups: readonly RowGroup[], open: Iterable<string>): Span {
  return {
    groups,
    open: new Set(open),
    closedTo: Number.NEGATIVE_INFINITY,
    tailedTo: Number.NEGATIVE_INFINITY,
  };
}

/**
 * One file's rows as the walk follows the writer: the uuids the rows take, claimed record by record as the walk
 * reaches each (a step's claims hold once the step stands, since a step refused whole writes no row); the result
 * rows settled; and the span (Span). A standing response opens its result rows in a span of its own; a standing
 * tail closes its row, leaving every open row before it behind; a notice going back to a line closes the open rows
 * at or before it; any other standing step opens a span of its own, closing them all.
 */
export class FileUuids {
  readonly #taken = new Set<string>();
  readonly #results = new Map<string, SettledResult>();
  #span = spanOf([], []);
  #held: string[] = [];
  #heldResults: HeldResult[] = [];

  /** The rows of the last standing step that emitted any, as the writer groups them: where a notice may go back. */
  get span(): readonly RowGroup[] {
    return this.#span.groups;
  }

  /** Whether a turn before this step took the tail of a result row of the span past `line`, which a notice going back to `line` would then stand ahead of. */
  tailTakenAfter(line: number): boolean {
    return line < this.#span.tailedTo;
  }

  /** Whether the record's rows, the chain rows off the chain riding before each included, take uuids no row of the file has, holding them for the step under judgment; `result` is the call whose record it is. */
  claim(record: RowRecord, result?: Action): boolean {
    const uuids = rowUuidsOf(record);
    const free = uuids.every(
      (uuid, index) =>
        !this.#taken.has(uuid) && !this.#held.includes(uuid) && uuids.indexOf(uuid) === index,
    );
    if (!free) return false;

    this.#held.push(...uuids);
    if (result !== undefined) {
      for (const { row, line } of record.entries) {
        if (typeof row.uuid === "string") {
          this.#heldResults.push({
            uuid: row.uuid,
            row,
            call: result.action_id,
            line,
            end: undefined,
            rank: undefined,
          });
        }
      }
    }

    return true;
  }

  /** Gives back the claim of a record the step's plan refused after it was claimed, so its rows are held for nothing. */
  release(record: RowRecord): void {
    const uuids = new Set(rowUuidsOf(record));
    this.#held = this.#held.filter((uuid) => !uuids.has(uuid));
    this.#heldResults = this.#heldResults.filter(({ uuid }) => !uuids.has(uuid));
  }

  /** Takes the uuids of the chain rows among `rows`, the ones the trajectory's record trails the file with, so a step's record claiming one goes whole; the indices of the rows repeating a uuid already taken come back. */
  take(rows: readonly StoreRow[]): number[] {
    const repeated: number[] = [];
    for (const [index, row] of rows.entries()) {
      if (!isChainKind(row.type) || typeof row.uuid !== "string") continue;

      if (this.#taken.has(row.uuid)) repeated.push(index);
      else this.#taken.add(row.uuid);
    }

    return repeated;
  }

  /** Places the step's held result rows as the writer will (its plan): the time each is written at, and its rank among the step's result rows in the file. */
  place(plan: ResultPlan): void {
    for (const held of this.#heldResults) {
      const rank = plan.results.findIndex(({ action }) => action.action_id === held.call);
      held.end = plan.times.get(held.call);
      held.rank = rank === -1 ? undefined : rank;
    }
  }

  /** Settles the step by its judgment: its claims stand with it, or go with a step refused whole. */
  settle(judgment: StepJudgment): void {
    if (judgment.kind !== "refused") {
      for (const uuid of this.#held) this.#taken.add(uuid);
      this.#stand(judgment);
    }
    this.#held = [];
    this.#heldResults = [];
  }

  // A standing step moves the open rows and the span (the class doc).
  #stand(judgment: Exclude<StepJudgment, { kind: "refused" }>): void {
    const span = this.#span;
    switch (judgment.kind) {
      case "rows": {
        for (const { uuid, row, end, line, rank } of this.#heldResults) {
          this.#results.set(uuid, { row, end, line, rank });
        }
        this.#span = spanOf(
          judgment.groups,
          this.#heldResults.map(({ uuid }) => uuid),
        );
        return;
      }
      case "tail": {
        const closing = this.#results.get(judgment.row);
        if (closing === undefined || !span.open.delete(judgment.row)) return;

        span.closedTo = Math.max(span.closedTo, closing.rank ?? Number.NEGATIVE_INFINITY);
        span.tailedTo = Math.max(span.tailedTo, closing.line);
        return;
      }
      case "notice": {
        for (const uuid of span.open) {
          if ((this.#results.get(uuid)?.line ?? Number.NEGATIVE_INFINITY) <= judgment.line) {
            span.open.delete(uuid);
          }
        }
        return;
      }
    }
  }

  /** Where the result row `uuid` stands for a turn's tail, or nothing when no settled result record holds it. */
  resultStanding(uuid: string): ResultStanding | undefined {
    const held = this.#results.get(uuid);
    if (held === undefined) return undefined;

    const { rank, line: _line, ...row } = held;
    if (!this.#span.open.has(uuid)) return { ...row, standing: "past" };

    const behind = rank !== undefined && rank < this.#span.closedTo;

    return { ...row, standing: behind ? "behind" : "held" };
  }
}

/**
 * The document with the refused fields taken out, and each trajectory the drops leave beside its reduced form, by
 * which every rule judging the file as the writer emits it reads the rows the writer will write.
 */
export function reducedOf(
  document: AtifTrajectory,
  out: Out,
): ReadonlyMap<TrajectoryWithSteps, TrajectoryWithSteps> {
  const { recordGone } = refusedOf(out);
  const left = withoutFields(
    document,
    foldEmptied(document, out).map((field) => field.path),
  );
  // The drops keep the surviving trajectories in order, so the k-th survivor here is the k-th record left there.
  const survivors = document.trajectories.filter(
    (_trajectory, index) => !recordGone(index, trajectoryKeys(document, index)),
  );

  return new Map(
    survivors.flatMap((trajectory, position) => {
      const reduced = left.trajectories[position];

      return reduced === undefined ? [] : [[trajectory, reduced] as const];
    }),
  );
}

// The response ids the rows off the chain carry, as the drops leave them: a step's response under one of them
// would fold with that row on the read back.
function carriedResponseIds(reduced: TrajectoryWithSteps | undefined): Set<string> {
  const ids = new Set<string>();
  for (const row of reduced === undefined ? [] : sideRowsOf(reduced)) {
    const message = isJsonObject(row.message) ? row.message : {};
    if (row.type === "assistant" && typeof message.id === "string") ids.add(message.id);
  }

  return ids;
}

// A response's id, which the reader folds rows by: refused where another response of the file carries it, a row
// off the chain included, counted over the steps the drops leave.
function checkResponseIds(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  gone: Refused["gone"],
  reduced: TrajectoryWithSteps | undefined,
): void {
  const responses = carriedResponseIds(reduced);
  for (const [position, step] of trajectory.steps.entries()) {
    const stepAt = [...at, "steps", position];
    const idAt = [...stepAt, "metrics", "response_id"];
    if (gone(stepAt) || gone([...stepAt, "metrics"]) || gone(idAt)) continue;

    const id = idOf(step);
    if (id === undefined) continue;
    if (responses.has(id)) refuseField(out, idAt, DUPLICATE_RESPONSE);
    responses.add(id);
  }
}

function idOf(step: Step): string | undefined {
  return step.source === "agent" ? step.metrics?.response_id : undefined;
}

/** A sidechain's transcript as the writer would place it: by its record while that stands, under its own id else. */
export interface Destination {
  readonly at: readonly FieldKey[];
  readonly recorded: string | undefined;
  readonly fresh: string | undefined;
}

/** Where one sidechain lands: its record's path, its own id's transcript (the record then goes), or nowhere. */
export type Landing = "recorded" | "fresh" | "nowhere";

/** An assignment of a colliding set: a landing per member, with how many go nowhere and how many records go. */
export interface Assignment {
  readonly landings: readonly Landing[];
  readonly cost: readonly [nowhere: number, records: number];
}

/** A cost table over a colliding set, and the cost of a landing a member may not take, above every assignment. */
interface CostTable {
  readonly costs: readonly (readonly bigint[])[];
  readonly forbidden: bigint;
}

// Two transcripts are one file when their paths agree past the transcript suffix, since the meta file beside each
// is named by that stem.
function stemOf(path: string): string {
  return path.replace(SESSION_FILE_SUFFIX, "");
}

// The landings a sidechain may take, as it prefers them: its record's path while one stands, its own id's
// transcript where that is another file, and nowhere only for a recorded sidechain. A fresh sidechain has only its
// own transcript, which no other id names, so it never goes.
function landingsOf(sidechain: Destination): Landing[] {
  const { recorded, fresh } = sidechain;
  if (recorded === undefined) return ["fresh"];

  const moves = fresh !== undefined && stemOf(fresh) !== stemOf(recorded);

  return moves ? ["recorded", "fresh", "nowhere"] : ["recorded", "nowhere"];
}

function stemAt(sidechain: Destination, landing: Landing): string | undefined {
  if (landing === "recorded") return stemOf(sidechain.recorded as string);
  if (landing === "fresh") return stemOf(sidechain.fresh as string);

  return undefined;
}

// The stems a sidechain may land on, by which colliding sets are formed.
function stemsOf(sidechain: Destination): string[] {
  return landingsOf(sidechain).flatMap((landing) => {
    const stem = stemAt(sidechain, landing);

    return stem === undefined ? [] : [stem];
  });
}

// How much a landing adds to an assignment's cost: a sidechain nowhere, a record dropped for its own transcript.
function costAfter(
  cost: Assignment["cost"],
  member: Destination,
  landing: Landing,
): Assignment["cost"] {
  return [
    cost[0] + (landing === "nowhere" ? 1 : 0),
    cost[1] + (landing === "fresh" && member.recorded !== undefined ? 1 : 0),
  ];
}

// One scalar per landing, each weight above every sum of the next, so the cheapest assignment is the one the
// rulings pick; a row per member, a column per stem the set may land on and one nowhere column per member.
//   a sidechain nowhere   (n+1) * 3^n
//   a record dropped      3^n
//   member i's landing    3^(n-1-i), its record 0, its own transcript 1, nowhere 2
function costTable(members: readonly Destination[], stems: readonly string[]): CostTable {
  const count = members.length;
  const record = 3n ** BigInt(count);
  const nowhere = BigInt(count + 1) * record;
  const forbidden = BigInt(count + 1) * nowhere;
  const costs = members.map((member, index) => {
    const row = new Array<bigint>(stems.length + count).fill(forbidden);
    const preference = 3n ** BigInt(count - 1 - index);
    for (const landing of landingsOf(member)) {
      const stem = stemAt(member, landing);
      const [goesNowhere, dropsRecord] = costAfter([0, 0], member, landing);
      row[stem === undefined ? stems.length + index : stems.indexOf(stem)] =
        BigInt(goesNowhere) * nowhere +
        BigInt(dropsRecord) * record +
        PREFERENCE[landing] * preference;
    }

    return row;
  });

  return { costs, forbidden };
}

// The landing a member took by the stem of its column: its record's while that is the stem, its own transcript
// else, nowhere for a nowhere column.
function landingAt(member: Destination, stem: string | undefined): Landing {
  if (stem === undefined) return "nowhere";

  return member.recorded !== undefined && stemOf(member.recorded) === stem ? "recorded" : "fresh";
}

/**
 * The assignment of a colliding set that keeps every sidechain where one does, drops the fewest records among
 * those, and on a tie keeps the earlier sidechain's record: the cheapest assignment of members to stems under the
 * scalar cost `costTable` spells, which munkres finds exactly in polynomial time, so a set of any size settles.
 *
 * @param members the colliding sidechains in document order, each naming its record's stem and its own id's stem
 * @returns a landing per member in that order, with how many land nowhere and how many records go
 * @throws {Error} two fresh sidechains share one transcript, which only one id names
 */
export function assigned(members: readonly Destination[]): Assignment {
  const stems = [...new Set(members.flatMap(stemsOf))];
  const { costs, forbidden } = costTable(members, stems);
  const columnOf = new Map(munkres(costs));
  const landings: Landing[] = [];
  let cost: Assignment["cost"] = [0, 0];
  for (const [index, member] of members.entries()) {
    const column = columnOf.get(index);
    const cell = column === undefined ? undefined : costs[index]?.[column];
    if (column === undefined || cell === undefined) {
      throw new Error(
        "the assignment left a sidechain out, which rows no more than columns rules out",
      );
    }
    if (cell >= forbidden) {
      throw new Error("two fresh sidechains share one transcript, which only one id names");
    }

    const landing = landingAt(member, stems[column]);
    landings.push(landing);
    cost = costAfter(cost, member, landing);
  }

  return { landings, cost };
}

// The sidechains grouped into colliding sets: two are one set when a stem either may land on is one both may, so
// a sidechain alone in its set lands on its record's path with nothing to settle.
function collidingSets(sidechains: readonly Destination[]): Destination[][] {
  const owner = sidechains.map((_sidechain, index) => index);
  const root = (index: number): number =>
    owner[index] === index ? index : root(owner[index] as number);
  const byStem = new Map<string, number>();
  for (const [index, sidechain] of sidechains.entries()) {
    for (const stem of stemsOf(sidechain)) {
      const first = byStem.get(stem);
      if (first === undefined) byStem.set(stem, index);
      else owner[root(index)] = root(first);
    }
  }
  const sets = new Map<number, Destination[]>();
  for (const [index, sidechain] of sidechains.entries()) {
    const set = sets.get(root(index)) ?? [];
    set.push(sidechain);
    sets.set(root(index), set);
  }

  return [...sets.values()];
}

// Every sidechain's transcript is one file of the session folder, and the meta file beside it one too, resolved as
// the writer resolves them: each colliding set takes the assignment `assigned` picks, a record that lands on its
// own id's transcript going (the sidechain then writes fresh), a sidechain landing nowhere going whole with what
// the walk named under it.
function checkDestinations(out: Out, sidechains: readonly Destination[]): void {
  for (const members of collidingSets(sidechains)) {
    const { landings } = assigned(members);
    for (const [index, member] of members.entries()) {
      const landing = landings[index];
      if (landing === "fresh" && member.recorded !== undefined) {
        refuseField(out, recordKeys(member.at), DUPLICATE_FILE);
      } else if (landing === "nowhere") {
        refuseWhole(out, member.at, YIELDED_NO_DESTINATION);
      }
    }
  }
}

// The keys the store indexes, each written once: within a file its responses, across the session the trajectory
// ids (a second trajectory under one id goes whole) and the sidechains' transcripts. A duplicate is refused by its
// path.
export function checkIdentities(
  out: Out,
  document: AtifTrajectory,
  main: TrajectoryWithSteps,
): void {
  const { gone, recordGone } = refusedOf(out);
  const reduced = reducedOf(document, out);
  const ids = new Set([main.trajectory_id]);
  const sidechains: Destination[] = [];
  for (const [index, trajectory] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    if (recordGone(index, at) || (trajectory !== main && !isSidechainOf(main, trajectory))) {
      continue;
    }
    if (trajectory !== main && ids.has(trajectory.trajectory_id)) {
      refuseWhole(out, at, DUPLICATE_ID);
      continue;
    }

    ids.add(trajectory.trajectory_id);
    checkResponseIds(out, trajectory, at, gone, reduced.get(trajectory));
    if (trajectory === main) continue;

    const record = gone(recordKeys(at)) ? undefined : recordOfTrajectory(trajectory.trajectory);
    sidechains.push({
      at,
      recorded: record === undefined ? undefined : sidechainDestination(trajectory, record),
      fresh: sidechainDestination(trajectory, undefined),
    });
  }
  checkDestinations(out, sidechains);
}
