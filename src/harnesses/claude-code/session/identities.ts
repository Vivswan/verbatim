// The keys the store indexes, each written once: within a file a response's id and a row's uuid, across the
// session the sidechains' transcripts and the meta files beside them, counted over what the walk's other rules
// leave standing. A duplicate is refused by its path: a response id by the field, a record by the record (the
// step then writes fresh rows, the sidechain under its own id), a sidechain left with no transcript to write whole.

import { munkres } from "munkres";
import type { AtifTrajectory, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import {
  type FieldKey,
  fieldPath,
  refuseField,
  trajectoryKeys,
  type UnsupportedField,
} from "../../contract/records.ts";
import { type RowRecord, SESSION_FILE_SUFFIX } from "../harness/records.ts";
import { recordKeys, recordOfTrajectory, sidechainDestination } from "./retained.ts";

type Out = UnsupportedField[];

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

/** Whether `trajectory` is a sidechain of `main`, the session. */
export function isSidechainOf(main: TrajectoryWithSteps, trajectory: TrajectoryWithSteps): boolean {
  return trajectory !== main && trajectory.trajectory.parent_trajectory_id === main.trajectory_id;
}

/** Whether `path` names the field at `keys` or one under it. */
export function underPath(path: string, keys: readonly FieldKey[]): boolean {
  const prefix = fieldPath(...keys);

  return path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);
}

/** Refuses the record at `keys` whole for `why`, taking whatever the walk named under it out of `out`. */
export function refuseWhole(out: Out, keys: readonly FieldKey[], why: string): void {
  const kept = out.filter((field) => !underPath(field.path, keys));
  out.splice(0, out.length, ...kept);
  refuseField(out, keys, why);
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
 * The uuids one file's rows take, claimed record by record as the walk reaches each; a step's claims hold once
 * the step stands, since a step refused whole writes no row.
 */
export class FileUuids {
  readonly #taken = new Set<string>();
  #held: string[] = [];

  /** Whether the record's rows take uuids no row of the file has, holding them for the step under judgment. */
  claim(record: RowRecord): boolean {
    const uuids = record.entries.flatMap(({ row }) =>
      typeof row.uuid === "string" ? [row.uuid] : [],
    );
    const free = uuids.every(
      (uuid, index) =>
        !this.#taken.has(uuid) && !this.#held.includes(uuid) && uuids.indexOf(uuid) === index,
    );
    if (free) this.#held.push(...uuids);

    return free;
  }

  /** Settles the step judged: its claims stand with it, or go with a step refused whole. */
  settle(stands: boolean): void {
    if (stands) {
      for (const uuid of this.#held) this.#taken.add(uuid);
    }
    this.#held = [];
  }
}

// A response's id, which the reader folds rows by: refused where another response of the file carries it,
// counted over the steps the drops leave.
function checkResponseIds(
  out: Out,
  trajectory: TrajectoryWithSteps,
  at: readonly FieldKey[],
  gone: Refused["gone"],
): void {
  const responses = new Set<string>();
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
    checkResponseIds(out, trajectory, at, gone);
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
