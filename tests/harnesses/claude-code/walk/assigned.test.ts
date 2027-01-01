// The destination assignment of a colliding set was an exhaustive search over the landings, exponential in the
// set's size, and is now a cheapest assignment under a scalar cost that spells the same rulings: every sidechain
// kept where one can be, then the fewest records dropped, ties by document order. The search stays here as the
// model, so the two must agree on every colliding set the search still finishes, hand-built and generated, and
// the assignment must finish a set the search cannot. A disagreement is a ruling moved.
import { expect, setDefaultTimeout, test } from "bun:test";
import seedrandom from "seedrandom";
import { SESSION_FILE_SUFFIX } from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  type Assignment,
  assigned,
  type Destination,
  type Landing,
} from "../../../../src/harnesses/claude-code/walk/identities.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// The regression case's size, a set the search would not finish; the solver proves the class, not this bound.
const MANY = 30;

// The margin in milliseconds, far above the under-a-millisecond the assignment takes.
const CAP_MS = 1000;

// How many generated sets of each size the agreement runs over.
const SEEDS = 40;

// The sizes the search still finishes in a moment.
const SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** What a call came to: its assignment, or the message it refused with. */
type Outcome = { readonly value: Assignment } | { readonly error: string };

// The model: the search as it stood, rule for rule.
function stemOf(path: string): string {
  return path.replace(SESSION_FILE_SUFFIX, "");
}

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

function lower(a: Assignment["cost"], b: Assignment["cost"]): boolean {
  return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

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

interface Search {
  readonly members: readonly Destination[];
  readonly taken: Set<string>;
  readonly landings: Landing[];
  best: Assignment | undefined;
}

function searchFrom(search: Search, index: number, cost: Assignment["cost"]): void {
  if (search.best !== undefined && !lower(cost, search.best.cost)) return;
  if (index === search.members.length) {
    search.best = { landings: [...search.landings], cost };
    return;
  }

  const member = search.members[index] as Destination;
  for (const landing of landingsOf(member)) {
    const stem = stemAt(member, landing);
    if (stem !== undefined && search.taken.has(stem)) continue;

    if (stem !== undefined) search.taken.add(stem);
    search.landings.push(landing);
    searchFrom(search, index + 1, costAfter(cost, member, landing));
    search.landings.pop();
    if (stem !== undefined) search.taken.delete(stem);
  }
}

/** The model's answer: the first assignment at the least cost, in preference order, member by member. */
function searched(members: readonly Destination[]): Assignment {
  const search: Search = { members, taken: new Set(), landings: [], best: undefined };
  searchFrom(search, 0, [0, 0]);
  if (search.best === undefined) {
    throw new Error("two fresh sidechains share one transcript, which only one id names");
  }

  return search.best;
}

// A transcript under the session folder by its stem number, as the record spells it or as a fresh id would.
function transcript(stem: number, recorded = false): string {
  return `subagents/agent-s${stem}.jsonl${recorded ? ".record" : ""}`;
}

function member(
  index: number,
  recorded: number | undefined,
  fresh: number | undefined,
): Destination {
  return {
    at: ["trajectories", index + 1],
    recorded: recorded === undefined ? undefined : transcript(recorded, true),
    fresh: fresh === undefined ? undefined : transcript(fresh),
  };
}

// A set of `size` sidechains over few stems, so most collide: a recorded path for three in four, its own id's
// transcript for most, and no own transcript (an id with a path separator) for some recorded ones.
function generated(seed: number, size: number): Destination[] {
  const random = seedrandom(String(seed));
  const stems = Math.max(1, Math.ceil(size / 2));
  const pick = (): number => Math.floor(random() * stems);

  return Array.from({ length: size }, (_item, index) => {
    const recorded = random() < 0.75 ? pick() : undefined;
    const fresh = recorded !== undefined && random() < 0.15 ? undefined : pick();

    return member(index, recorded, fresh);
  });
}

// Each link's record on one stem and its own transcript on the next, with a fresh sidechain on the first stem: the
// fresh one takes stem 0, so every link yields its record in turn, nobody nowhere, `size` records gone.
function chain(size: number): Destination[] {
  return [
    ...Array.from({ length: size }, (_item, index) => member(index, index, index + 1)),
    member(size, undefined, 0),
  ];
}

// Two members per stem around a ring of `stems`. The first half is recorded on its stem and may move to the next.
// The second half is recorded on the same stems with no own transcript (an id with a path separator). So at least
// half the set lands nowhere, and exactly half do in an optimum. The search branches on this shape the most: every
// record is kept or dropped before the first nowhere. The ids are distinct, so the walk reaches the set as the
// writer would.
function ring(stems: number): Destination[] {
  return Array.from({ length: 2 * stems }, (_item, index) =>
    index < stems
      ? member(index, index, (index + 1) % stems)
      : member(index, index - stems, undefined),
  );
}

function outcomeOf(call: () => Assignment): Outcome {
  try {
    return { value: call() };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

test.each(SIZES)(
  "generated colliding sets of %i agree with the search, refusals included, over every seed",
  (size) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const members = generated(seed, size);

      expect(outcomeOf(() => assigned(members))).toEqual(outcomeOf(() => searched(members)));
    }
  },
);

test.each([
  ["a chain of eight", chain(8)],
  ["a ring of three stems", ring(3)],
  ["a ring of five stems", ring(5)],
  [
    "two fresh sidechains on one transcript, which both refuse",
    [member(0, undefined, 0), member(1, undefined, 0)],
  ],
  [
    "a record yielding to a fresh id and landing on another's record, which yields in turn to its own transcript",
    [member(0, 1, 0), member(1, undefined, 1), member(2, 0, 2)],
  ],
  ["an empty set", []],
])("%s: the assignment is the search's", (_name, members) => {
  expect(outcomeOf(() => assigned(members))).toEqual(outcomeOf(() => searched(members)));
});

test("a chain of eight yields every link in turn: no record kept, nobody nowhere", () => {
  const { landings, cost } = assigned(chain(8));

  expect(cost).toEqual([0, 8]);
  expect(landings).toEqual(Array.from({ length: 9 }, () => "fresh" as const));
});

test(`a colliding set of ${MANY} settles within ${CAP_MS} ms, the regression case: the first fifteen keep their records, the rest go nowhere, the ring's one cheapest answer`, () => {
  const members = ring(MANY / 2);
  const started = performance.now();

  const { landings, cost } = assigned(members);
  const elapsed = performance.now() - started;

  expect(cost).toEqual([MANY / 2, 0]);
  expect(landings).toEqual([
    ...Array.from({ length: MANY / 2 }, () => "recorded" as const),
    ...Array.from({ length: MANY / 2 }, () => "nowhere" as const),
  ]);
  expect(elapsed).toBeLessThan(CAP_MS);
});
