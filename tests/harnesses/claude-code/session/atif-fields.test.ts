// GAPS `atif-fields` under claude-code lists, per shape, what the ATIF schema offers and the store's rows do not
// carry. The census (ATIF_FIELDS in edit-anything.ts) puts every field the schema offers in exactly one class:
// carried by a case of the walk, refused under its shape's or the part bullet, the store's own on read back, or
// derived by the file; the page is held to the census both ways, and the filled bullet names the carried fields the
// store fills where the document names none: carried fields, and a sidechain's two links.
import { expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { type FieldKey, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { atifFieldsBullets, nameDifferences, ownNameOf } from "../../../helpers/repo/gaps_rows.ts";
import { atifFields, censusOf, placementFaults } from "../../contract/atif-schema.ts";
import {
  ATIF_FIELDS,
  type AtifClass,
  carriedHeaderOf,
  cases,
  exposedOf,
  foldedPaths,
  isUnderAny,
  type Mutation,
  ruleRefusals,
} from "./edit-anything.ts";

// The GAPS `atif-fields` bullet each classification prefix is refused under.
const SHAPE_BULLETS: Readonly<Record<string, string>> = {
  "step.": "on a step:",
  "action.": "on an action:",
  "step.metrics.": "on metrics:",
  "step.compaction.": "on a compaction:",
  "trajectory.": "on a trajectory:",
  "agent.": "on the agent:",
  "step.model.": "on a step's model:",
  "agent.model.": "on the agent's model:",
};

// The header fields carriedHeaderOf holds, in its order: each one's classification key and the keys the walk
// refuses it under. A sidechain's links, which linksOf holds, are classified by the session's rule (refused) and
// count for no carrying here.
const HEADER_FIELDS = [
  ["trajectory.start_time", "start_time"],
  ["agent.model.name", "agent", "model"],
] as const;

function shapeOf(path: string): [prefix: string, leaf: string] {
  const [prefix = ""] = Object.keys(SHAPE_BULLETS)
    .filter((candidate) => path.startsWith(candidate))
    .toSorted((a, b) => b.length - a.length);

  return [prefix, path.slice(prefix.length)];
}

function isHolder(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function keyOf(holder: Record<string, unknown>, key: string): FieldKey {
  return Array.isArray(holder) ? Number(key) : key;
}

// The leaf keys at which `after` differs from `before`; a holder present on one side alone is named with its
// leaves, since the edit is of the holder (a call taken away) and of each field under it (the call's end).
function changedLeaves(
  before: unknown,
  after: unknown,
  at: readonly FieldKey[] = [],
): FieldKey[][] {
  if (isDeepStrictEqual(before, after)) return [];
  if (isHolder(before) && isHolder(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];

    return keys.flatMap((key) =>
      changedLeaves(before[key], after[key], [...at, keyOf(after, key)]),
    );
  }

  const holder = isHolder(after) ? after : before;
  if (!isHolder(holder)) return [[...at]];

  return [
    [...at],
    ...Object.keys(holder).flatMap((key) =>
      changedLeaves(undefined, holder[key], [...at, keyOf(holder, key)]),
    ),
  ];
}

// The classification key of a leaf of the exposed steps (`[trajectory, step, field, ...]`): a part's leaf under
// the content or the output holding it; a call added or taken away whole is the step's actions.
function stepFieldOf(keys: readonly FieldKey[]): string | undefined {
  const [, , field, ...more] = keys;
  if (field === undefined) return undefined;
  if (field === "content") return partFieldOf("step.content", more);
  if (field === "actions") {
    const [, actionField, ...below] = more;
    if (actionField === undefined) return "step.actions";

    return actionField === "output"
      ? partFieldOf("action.output", below)
      : `action.${String(actionField)}`;
  }
  if (field === "metrics" || field === "model" || field === "compaction") {
    const [sub] = more;

    return sub === undefined ? undefined : `step.${field}.${String(sub)}`;
  }

  return `step.${String(field)}`;
}

// A part's field under the list holding it, the part's index dropped (`step.content.source.digest`); the list
// itself for a part added or taken away whole.
function partFieldOf(holder: string, keys: readonly FieldKey[]): string {
  const [, ...leaf] = keys;

  return [holder, ...leaf.map(String)].join(".");
}

// The classification keys one case edits and drives through to(from()): a leaf its mutation changes in what the
// read back is held to (the exposed steps, the carried header), outside what the write refuses for it.
function carriedByCase(mutation: Mutation, base: SessionDocument): string[] {
  const applied = mutation.apply(base);
  const refused = foldedPaths(
    applied.trajectory,
    ruleRefusals(applied, mutation.unsupported ?? []),
  );
  // A path stands when the write refuses neither it, a path over it, nor one under it (a holder added whole
  // with a leaf refused is no carried edit of the holder).
  const stands = (k: FieldKey, ...rest: FieldKey[]): boolean => {
    const path = fieldPath(...(k === 0 ? [] : ["trajectories", k]), ...rest);

    return !isUnderAny(path, refused) && !refused.some((root) => isUnderAny(root, [path]));
  };
  const steps = changedLeaves(exposedOf(base), exposedOf(applied)).flatMap((keys) => {
    const [k = 0, i = 0, ...rest] = keys;
    const field = stepFieldOf(keys);

    return field !== undefined && stands(k, "steps", i, ...rest) ? [field] : [];
  });
  const header = changedLeaves(carriedHeaderOf(base), carriedHeaderOf(applied)).flatMap(
    ([k = 0, index]) => {
      const [field, ...own] = HEADER_FIELDS[Number(index)] ?? [];

      return field !== undefined && stands(k, ...own) ? [field] : [];
    },
  );

  return [...steps, ...header];
}

function carriedByCases(): Set<string> {
  return new Set(
    cases.flatMap(({ mutation, base }) =>
      mutation.refusal === undefined ? carriedByCase(mutation, base) : [],
    ),
  );
}

const OWN_BULLET = "the store's own on read back:";
const FILLED_BULLET = "the store's own where the document names none:";
const DERIVED_BULLET = "derived by the file:";
const PART_BULLET = "on a part:";
// The carried holders whose leaves are a part's fields, each classified on its own under the part bullet.
const PART_HOLDERS = ["step.content", "action.output"];
// The two links a sidechain's reader derives where the document names none (subagent; the step holding its parent
// call): carried at that value and refused at another, which the census, by name, classes refused.
const SIDECHAIN_FILLED = ["trajectory.parent_reason", "trajectory.parent_step_id"];
// The fields the store fills where the document names none, as the expectations in edit-anything.ts take them from
// the reading (withOwn, carriedHeaderWithOwn, and the media cases' blob sizes), record-scoped as the filled bullet
// names them: carried fields, and the sidechain's two links.
const FILLED_FIELDS = [
  "trajectory.start_time",
  "trajectory.agent.model.name",
  "step.model.name",
  "step.metrics.input_tokens",
  "step.metrics.output_tokens",
  "step.metrics.response_id",
  "step.start_time",
  "step.end_time",
  "step.action.end_time",
  "step.part.source.size_bytes",
  "step.action.part.source.size_bytes",
  ...SIDECHAIN_FILLED,
];

// The GAPS bullet a field is refused under, and its name there: a part's leaf by its path past the holder, any
// other field by its shape's bullet and the path past the shape prefix.
function refusedNameOf(path: string): [opening: string, name: string] {
  const holder = PART_HOLDERS.find((candidate) => path.startsWith(`${candidate}.`));
  if (holder !== undefined) return [PART_BULLET, path.slice(holder.length + 1)];

  const [prefix, leaf] = shapeOf(path);

  return [SHAPE_BULLETS[prefix] ?? "", leaf];
}

// The census of every field the schema offers against the lists: carried by the cases, refused under its bullet,
// derived or own by the bullet naming it record-scoped; a leaf under a holder in one list but carried takes the
// holder's place.
function censusFor(
  bullets: Map<string, string[]>,
  carried: ReadonlySet<string>,
): [string, readonly string[]][] {
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];

  return censusOf(atifFields(), (path) => {
    const [opening, name] = refusedNameOf(path);
    const scoped = ownNameOf(path);

    return [
      ...(carried.has(path) ? ["carried"] : []),
      ...(namesIn(opening).includes(name) ? ["refused"] : []),
      ...(namesIn(DERIVED_BULLET).includes(scoped) ? ["derived"] : []),
      ...(namesIn(OWN_BULLET).includes(scoped) ? ["own"] : []),
    ];
  });
}

// Every field the ATIF schema offers (the editable paths, the required keys, and the leaves under them) sits in
// exactly one place: carried, an edit of it driven through to(from()) by a case of edit-anything.ts and read back;
// refused,
// named under its shape's or the part bullet; derived by the file; or the store's own, never carried. The filled
// bullet names the fields the store answers for where the document names none: carried fields, and a sidechain's
// two links, classed refused since another value is refused. ATIF_FIELDS says the same of every field, and no
// bullet names a field the schema has not.
test("every ATIF field is carried by a case, refused in GAPS atif-fields, derived, or the store's own, in exactly one place ATIF_FIELDS agrees with", () => {
  const bullets = atifFieldsBullets("claude-code");
  const census = censusFor(bullets, carriedByCases());
  expect(placementFaults(census)).toEqual([]);
  expect(Object.fromEntries(census.map(([path, [place]]) => [path, place]))).toEqual(ATIF_FIELDS);

  const fields = atifFields();
  const direct = fields.filter((field) => field.holder === undefined).map((field) => field.path);
  const ofKind = (kind: AtifClass, paths: readonly string[]): string[] =>
    paths.filter((path) => ATIF_FIELDS[path] === kind);
  for (const [prefix, opening] of Object.entries(SHAPE_BULLETS)) {
    const ours = ofKind("refused", direct)
      .filter((path) => shapeOf(path)[0] === prefix)
      .map((path) => shapeOf(path)[1]);
    expect([opening, nameDifferences(bullets, opening, ours)]).toEqual([
      opening,
      { missing: [], stale: [] },
    ]);
  }
  const partLeaves = fields
    .filter((field) => PART_HOLDERS.includes(field.holder ?? ""))
    .map((field) => field.path);
  const partNames = [
    ...new Set(ofKind("refused", partLeaves).map((path) => refusedNameOf(path)[1])),
  ];
  expect(nameDifferences(bullets, PART_BULLET, partNames)).toEqual({ missing: [], stale: [] });
  expect(
    nameDifferences(bullets, DERIVED_BULLET, ofKind("derived", direct).map(ownNameOf)),
  ).toEqual({
    missing: [],
    stale: [],
  });
  expect(nameDifferences(bullets, OWN_BULLET, ofKind("own", direct).map(ownNameOf))).toEqual({
    missing: [],
    stale: [],
  });
  const carriedNames = new Set(ofKind("carried", Object.keys(ATIF_FIELDS)).map(ownNameOf));
  expect(nameDifferences(bullets, FILLED_BULLET, FILLED_FIELDS)).toEqual({
    missing: [],
    stale: [],
  });
  expect(
    FILLED_FIELDS.filter((name) => !SIDECHAIN_FILLED.includes(name) && !carriedNames.has(name)),
  ).toEqual([]);
  expect(SIDECHAIN_FILLED.filter((name) => ATIF_FIELDS[name] !== "refused")).toEqual([]);
});

// The census goes red through the same path on the lists it guards: a refused field taken out of its bullet is in
// no list, and one named under the own bullet besides is in two.
test("the census names a field in no list and one in two lists", () => {
  const bullets = atifFieldsBullets("claude-code");
  const bent = new Map(bullets);
  bent.set(
    "on a step:",
    (bullets.get("on a step:") ?? []).filter((name) => name !== "agent_name"),
  );
  bent.set(OWN_BULLET, [
    ...(bullets.get(OWN_BULLET) ?? []),
    ownNameOf("step.original_trajectory_id"),
  ]);

  expect(placementFaults(censusFor(bent, carriedByCases()))).toEqual([
    "step.original_trajectory_id: in 2 lists (refused, own)",
    "step.agent_name: in no list",
  ]);
  const unfilled = new Map(bullets);
  unfilled.set(
    FILLED_BULLET,
    (bullets.get(FILLED_BULLET) ?? []).filter(
      (name) => name !== "step.action.part.source.size_bytes",
    ),
  );
  expect(nameDifferences(unfilled, FILLED_BULLET, FILLED_FIELDS)).toEqual({
    missing: ["step.action.part.source.size_bytes"],
    stale: [],
  });
  const overfilled = new Map(bullets);
  overfilled.set(FILLED_BULLET, [...(bullets.get(FILLED_BULLET) ?? []), "trajectory.title"]);
  expect(nameDifferences(overfilled, FILLED_BULLET, FILLED_FIELDS)).toEqual({
    missing: [],
    stale: ["trajectory.title"],
  });
});
