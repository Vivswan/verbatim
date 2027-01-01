// GAPS `atif-fields` under antigravity lists, per shape and per object the store keeps in part, what the ATIF
// schema offers and the store's tables do not carry. Held both ways to the schema and to the tables, so a field
// ATIF gains, or one the tables drop or take in, shows on the page the day it moves; and every field the schema
// offers is in exactly one of the four classes (carried, refused, the store's own, derived by the file), each list
// its own, so a field in two shows as two.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { CARRIED, KNOWN, WRITERS_OWN } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import { DERIVED_HEADER } from "../../../../src/harnesses/contract/walk/walk.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  atifFieldsBullets,
  DERIVED_BULLET,
  nameDifferences,
  OWN_BULLET,
  ownNameOf,
} from "../../../helpers/repo/gaps_rows.ts";
import { atifFields, atifPaths, censusOf, placementFaults } from "../../census/atif-schema.ts";
import { FIXTURES, fixtureDb, withScratch } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

type Kind = keyof typeof CARRIED;

/** The shapes the schema offers paths under: the walk's table of each, and the bullet listing what falls outside it. */
const SHAPES: readonly (readonly [prefix: string, kind: Kind, opening: string])[] = [
  ["step", "step", "on a step:"],
  ["action", "action", "on an action:"],
  ["step.metrics", "metrics", "on metrics:"],
  ["step.compaction", "compaction", "on a compaction:"],
  ["trajectory", "trajectory", "on a trajectory:"],
  ["agent", "agent", "on the agent:"],
  ["step.model", "model", "on a step's model:"],
  ["agent.model", "model", "on the agent's model:"],
];

/**
 * The objects and lists the census opens under a path the writer keeps: the leaves it carries under each (a part's
 * by the part kinds the store keeps, a tool output's text alone, an error's code and message), and the bullet
 * listing the rest; an environment is the writer's own, its leaves refused but the cwd.
 */
const HOLDERS: readonly (readonly [holder: string, carried: readonly string[], opening: string])[] =
  [
    [
      "step.content",
      [
        ...CARRIED.text,
        ...CARRIED.marker,
        ...CARRIED.reasoningContent.map((key) => `reasoning.${key}`),
      ],
      "on a part:",
    ],
    ["action.output", CARRIED.text, "in a tool output:"],
    ["step.error", CARRIED.error, "on an error:"],
    ["action.error", CARRIED.error, "on an error:"],
    ["trajectory.environments", [], "on an environment:"],
  ];

/** The writer's own fields and the file's derivations, as classification keys. */
const OWN = [
  ...WRITERS_OWN.trajectory.map((key) => `trajectory.${key}`),
  ...WRITERS_OWN.agent.map((key) => `agent.${key}`),
  ...WRITERS_OWN.environment.map((key) => `trajectory.environments.${key}`),
];
const DERIVED = DERIVED_HEADER.map((key) => `trajectory.${key}`);

type AtifClass = "carried" | "refused" | "own" | "derived";
const CLASSES: readonly AtifClass[] = ["carried", "refused", "own", "derived"];

/** The four classes as sets of classification keys: three from the walk's tables, the refused from the page. */
type Lists = Readonly<Record<AtifClass, ReadonlySet<string>>>;

function shapeOf(path: string) {
  return SHAPES.find(
    ([prefix]) => path.startsWith(`${prefix}.`) && !path.slice(prefix.length + 1).includes("."),
  );
}

// An `extensions` key is kept for verbatim's namespace alone, so the page lists it among the refused.
function refusedLeaves(prefix: string, kept: readonly string[]): string[] {
  return atifPaths()
    .filter(
      ({ path }) => path.startsWith(`${prefix}.`) && !path.slice(prefix.length + 1).includes("."),
    )
    .map(({ path }) => path.slice(prefix.length + 1))
    .filter((leaf) => leaf === "extensions" || !kept.includes(leaf));
}

// The leaves the census opens under a holder, less what the writer carries or answers for.
function refusedUnder(holder: string, carried: readonly string[]): string[] {
  return atifFields()
    .filter((field) => field.holder === holder)
    .map((field) => field.path.slice(holder.length + 1))
    .filter((leaf) => !carried.includes(leaf) && !OWN.includes(`${holder}.${leaf}`));
}

// A field under an object no table keeps a part of is refused whole at the object, which the page says in words
// under the object's shape, since no leaf of the object is a path the schema offers that shape; none today, and an
// object a table takes in part without a shape of its own fails here.
function wholeObjects(): string[] {
  return atifPaths().flatMap(({ path }) => {
    if (shapeOf(path) !== undefined) return [];

    const object = path.slice(0, path.lastIndexOf("."));
    const holder = shapeOf(object);
    if (holder === undefined) throw new Error(`no shape holds ${path}`);
    const kept: readonly string[] = KNOWN[holder[1]];
    if (kept.includes(object.slice(holder[0].length + 1)))
      throw new Error(`${object} is kept in part without a shape of its own`);

    return [path];
  });
}

function listsOf(bullets: Map<string, string[]>): Lists {
  const named = (prefix: string, opening: string) =>
    (bullets.get(opening) ?? []).map((leaf) => `${prefix}.${leaf}`);

  return {
    carried: new Set([
      ...SHAPES.flatMap(([prefix, kind]) => CARRIED[kind].map((leaf) => `${prefix}.${leaf}`)),
      ...HOLDERS.flatMap(([holder, carried]) => carried.map((leaf) => `${holder}.${leaf}`)),
    ]),
    refused: new Set([
      ...SHAPES.flatMap(([prefix, , opening]) => named(prefix, opening)),
      ...HOLDERS.flatMap(([holder, , opening]) => named(holder, opening)),
      ...wholeObjects(),
    ]),
    own: new Set(OWN),
    derived: new Set(DERIVED),
  };
}

// The classes a field falls in, each list asked on its own; a leaf under a holder refused, own, or derived whole
// takes the holder's class in the census (censusOf).
function classesOf(path: string, lists: Lists): AtifClass[] {
  return CLASSES.filter((name) => lists[name].has(path));
}

function census(lists: Lists): [string, readonly string[]][] {
  return censusOf(atifFields(), (path) => classesOf(path, lists));
}

// The leaf keys of one record, as the census paths spell them under `prefix`.
function keysUnder(prefix: string, record: unknown): string[] {
  return isJsonObject(record) ? Object.keys(record).map((key) => `${prefix}.${key}`) : [];
}

// The leaf keys present on a step, its parts, and its actions with their errors and outputs.
function stepPaths(step: Step): string[] {
  return [
    ...keysUnder("step", step),
    ...keysUnder("step.metrics", step.metrics),
    ...keysUnder("step.model", step.model),
    ...keysUnder("step.compaction", step.compaction),
    ...keysUnder("step.error", step.error),
    ...(step.content ?? []).flatMap((part) => [
      ...keysUnder("step.content", part),
      ...(part.type === "reasoning" ? keysUnder("step.content.reasoning", part.reasoning) : []),
    ]),
    ...(step.actions ?? []).flatMap((action) => [
      ...keysUnder("action", action),
      ...keysUnder("action.error", action.error),
      ...(action.output ?? []).flatMap((part) => keysUnder("action.output", part)),
    ]),
  ];
}

// Every leaf key present in a document, per shape and per opened object, as the census paths spell them.
function presentPaths(document: AtifTrajectory): Set<string> {
  return new Set(
    document.trajectories.flatMap((entry) => [
      ...keysUnder("trajectory", entry.trajectory),
      ...keysUnder("agent", entry.trajectory.agent),
      ...keysUnder("agent.model", entry.trajectory.agent.model),
      ...entry.steps.flatMap(stepPaths),
    ]),
  );
}

test("GAPS atif-fields names exactly the schema paths the store's tables leave out, per shape and per object kept in part, the writer's own, and the file's derivations", () => {
  const bullets = atifFieldsBullets("antigravity");
  for (const [prefix, kind, opening] of SHAPES) {
    const { missing, stale } = nameDifferences(
      bullets,
      opening,
      refusedLeaves(prefix, KNOWN[kind]),
    );

    expect([opening, missing, stale]).toEqual([opening, [], []]);
  }
  // Two holders may share a bullet (a step's and an action's error), which then names the union of their leaves.
  const openings = new Map<string, string[]>();
  for (const [holder, carried, opening] of HOLDERS) {
    const leaves = new Set([...(openings.get(opening) ?? []), ...refusedUnder(holder, carried)]);
    openings.set(opening, [...leaves]);
  }
  for (const [opening, leaves] of openings) {
    expect([opening, nameDifferences(bullets, opening, leaves)]).toEqual([
      opening,
      { missing: [], stale: [] },
    ]);
  }
  expect(nameDifferences(bullets, OWN_BULLET, OWN.map(ownNameOf))).toEqual({
    missing: [],
    stale: [],
  });
  expect(nameDifferences(bullets, DERIVED_BULLET, DERIVED)).toEqual({ missing: [], stale: [] });
});

// The presence check establishes that each carried field is in a fixture the differential edits, not an edit per
// field; the differential's cases establish the edits.
// Builds the conversation database for the census.
test(
  "every field the ATIF schema offers is in exactly one antigravity class, and every carried field is in a fixture the differential edits",
  async () => {
    const classified = census(listsOf(atifFieldsBullets("antigravity")));
    expect(placementFaults(classified)).toEqual([]);

    await withScratch(async (dir) => {
      const shapes = join(dir, "shapes.db");
      buildFixture(join(FIXTURES, "conversation-shapes.json"), shapes);
      const present = new Set<string>();
      for (const path of [fixtureDb(dir), shapes]) {
        for (const field of presentPaths((await readTrajectory(path)).trajectory))
          present.add(field);
      }
      const carried = classified.flatMap(([path, classes]) =>
        classes[0] === "carried" ? [path] : [],
      );
      expect(carried.filter((path) => !present.has(path))).toEqual([]);
    });
  },
  STORE_CAP,
);

// The census's own control: a field struck from every list and a carried field put among the writer's own go red
// through the same assertion, so a passing census says each field is in one list and not two.
test("the census goes red for a field in no list and for a field in two", () => {
  const lists = listsOf(atifFieldsBullets("antigravity"));
  const doctored: Lists = {
    ...lists,
    refused: new Set([...lists.refused].filter((path) => path !== "step.agent_name")),
    own: new Set([...lists.own, "step.start_time"]),
  };
  expect(placementFaults(census(doctored)).toSorted()).toEqual([
    "step.agent_name: in no list",
    "step.start_time: in 2 lists (carried, own)",
  ]);
});
