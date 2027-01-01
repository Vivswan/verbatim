// The trajectory graph of an in-memory document, as hydrate and the reader walk it: entries by id and file
// order, the children of each, the ids whose parent chain cycles, the ancestor chain of each anchored in the file,
// and the step index of a trajectory (event ids and action ids to the step carrying them, the prefix a Delta child
// inherits included), computed as the spec's reference implementation computes them, with one difference: an id
// declared both in the inherited prefix and in the child's own steps resolves to the earliest step here, where the
// reference keeps the child's own, so a grandchild cutting the prefix shorter still finds the prefix's.
//
// The cycle the reader names is this reader's own: the first in file order, as the closed path from the id the
// chain re-enters.

import type * as Arr from "effect/Array";
// The module path, not the package root, for the reason src/atif/document/util.ts gives at its imports.
import * as Graph from "effect/Graph";
import { stepIdAt } from "./model.ts";
import type { Step, TrajectoryWithSteps } from "./records.ts";
import { cyclePath, type IdGraph, idGraph } from "./util.ts";

/**
 * The trajectory graph of a document: entries by id, file order, children, the ids whose parent chain cycles, the
 * first such cycle in file order as its closed path, `[root, ..., parent]` per trajectory where the chain anchors
 * in the file, the hydrated copies as they are produced, so a child reads the derived fields of its parent, and
 * each copy's step index once folded.
 */
export interface Lineage {
  readonly byId: ReadonlyMap<string, TrajectoryWithSteps>;
  readonly order: ReadonlyMap<string, number>;
  readonly children: ReadonlyMap<string, readonly TrajectoryWithSteps[]>;
  readonly cyclic: ReadonlySet<string>;
  readonly cycle: Arr.NonEmptyReadonlyArray<string> | undefined;
  readonly ancestors: () => ReadonlyMap<string, readonly string[]>;
  readonly hydrated: Map<string, TrajectoryWithSteps>;
  readonly indices: Map<TrajectoryWithSteps, StepIndex>;
}

/** A step's ordered event lists: its own event_ids first, then each action's, in the step's order. */
export type EventLists = readonly (readonly string[])[];

/**
 * The step ids a trajectory has, its event ids and action ids to the step id carrying them (the earliest step to
 * carry an id keeps it, the inherited Delta prefix's before the trajectory's own), and each step's event lists.
 */
export interface StepIndex {
  readonly steps: Set<number>;
  readonly events: Map<string, number>;
  readonly lists: Map<number, EventLists>;
  readonly actions: Map<string, number>;
}

/** The parent graph of the file's trajectories: a node per id in file order, an edge from each to its in-file parent. */
function parentGraph(byId: ReadonlyMap<string, TrajectoryWithSteps>): IdGraph {
  const edges = [...byId].flatMap(([id, entry]) => {
    const parent = entry.trajectory.parent_trajectory_id;

    return parent !== undefined && byId.has(parent) ? [[id, parent] as const] : [];
  });

  return idGraph(byId.keys(), edges);
}

// A parent chain ends at a node with no parent edge (a root, or the child of a parent outside the file), so the ids
// whose chain cycles are the ones no walk back from such an end reaches.
function cyclicIds(parents: IdGraph): ReadonlySet<string> {
  const ends = [...Graph.indices(Graph.externals(parents, { direction: "outgoing" }))];
  const ending = Graph.values(Graph.bfs(parents, { start: ends, direction: "incoming" }));

  return new Set(Graph.values(Graph.nodes(parents))).difference(new Set(ending));
}

/** Where a climb from one id stops: the ids passed, and the chain the top one hangs from, or none to hang from. */
interface Climb {
  readonly path: string[];
  readonly base: readonly string[] | undefined;
}

// Up from `start` to the first id whose chain is known (its chain plus itself is the base), a root (an empty
// base), or an external parent's child (its declared ancestors, or none).
function climb(
  byId: ReadonlyMap<string, TrajectoryWithSteps>,
  chains: ReadonlyMap<string, readonly string[]>,
  start: string,
): Climb {
  const path: string[] = [];
  let current: string = start;
  for (;;) {
    const known = chains.get(current);
    if (known !== undefined) return { path, base: [...known, current] };

    path.push(current);
    const trajectory = byId.get(current)?.trajectory;
    const parent: string | undefined = trajectory?.parent_trajectory_id;
    if (parent === undefined) return { path, base: [] };
    if (!byId.has(parent)) return { path, base: trajectory?.ancestor_trajectory_ids };

    current = parent;
  }
}

// Each id's chain, found by climbing to a known chain, a root, or an external parent and filling down, so a deep
// tree never recurses.
function ancestorChains(
  byId: ReadonlyMap<string, TrajectoryWithSteps>,
  cyclic: ReadonlySet<string>,
): Map<string, readonly string[]> {
  const chains = new Map<string, readonly string[]>();

  for (const start of byId.keys()) {
    if (cyclic.has(start) || chains.has(start)) continue;

    const { path, base } = climb(byId, chains, start);
    let chain = base;
    for (let index = path.length - 1; index >= 0 && chain !== undefined; index -= 1) {
      const id = path[index] as string;
      chains.set(id, chain);
      chain = [...chain, id];
    }
  }

  return chains;
}

export function buildLineage(trajectories: readonly TrajectoryWithSteps[]): Lineage {
  const byId = new Map<string, TrajectoryWithSteps>();
  const order = new Map<string, number>();
  const children = new Map<string, TrajectoryWithSteps[]>();

  for (const entry of trajectories) {
    if (byId.has(entry.trajectory_id)) continue;
    order.set(entry.trajectory_id, byId.size);
    byId.set(entry.trajectory_id, entry);

    const parent = entry.trajectory.parent_trajectory_id;
    if (parent === undefined) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(entry);
    children.set(parent, siblings);
  }

  const parents = parentGraph(byId);
  const cyclic = cyclicIds(parents);
  // The chains are hydration's alone, and a deep tree's are large, so they are built on the first ask.
  let chains: Map<string, readonly string[]> | undefined;

  return {
    byId,
    order,
    children,
    cyclic,
    cycle: cyclePath(parents),
    ancestors: () => (chains ??= ancestorChains(byId, cyclic)),
    hydrated: new Map(),
    indices: new Map(),
  };
}

/** A trajectory as hydrated once it has been, so a child reads the derived fields of its parent. */
export function current(lineage: Lineage, id: string): TrajectoryWithSteps | undefined {
  return lineage.hydrated.get(id) ?? lineage.byId.get(id);
}

/** Records the ids one step carries; the first step to carry an id keeps it. */
function indexStep(step: Step, stepId: number, index: StepIndex): void {
  index.steps.add(stepId);
  const lists: EventLists = [
    step.event_ids ?? [],
    ...(step.actions ?? []).map((action) => action.event_ids ?? []),
  ];
  index.lists.set(stepId, lists);
  for (const eventId of lists.flat()) {
    if (!index.events.has(eventId)) index.events.set(eventId, stepId);
  }
  for (const action of step.actions ?? []) {
    if (!index.actions.has(action.action_id)) index.actions.set(action.action_id, stepId);
  }
}

/** The in-file parent of a Delta child, when it is one and its lineage does not cycle. */
function deltaParent(
  lineage: Lineage,
  entry: TrajectoryWithSteps,
): TrajectoryWithSteps | undefined {
  const parent = entry.trajectory.parent_trajectory_id;
  if (entry.trajectory.parent_steps_excluded !== true || parent === undefined) return undefined;
  if (lineage.cyclic.has(parent)) return undefined;

  return current(lineage, parent);
}

/** Where a Delta child's own steps begin, so the inherited prefix is everything the parent has before it. */
export function prefixEnd(entry: TrajectoryWithSteps): number {
  if (entry.steps.length > 0 || entry.trajectory.first_step_id !== undefined) {
    return (entry.trajectory.first_step_id ?? 1) - 1;
  }

  return entry.trajectory.parent_step_id ?? 0;
}

/** The index of `entry`'s own steps: their ids, and their event ids and action ids to the step carrying them. */
function ownIndex(entry: TrajectoryWithSteps): StepIndex {
  const index: StepIndex = {
    steps: new Set(),
    events: new Map(),
    lists: new Map(),
    actions: new Map(),
  };
  entry.steps.forEach((step, position) => {
    indexStep(step, stepIdAt(entry, position), index);
  });

  return index;
}

// An inherited binding at or before the prefix end replaces the child's own later one, so a grandchild cutting the
// prefix shorter still finds it.
function takeEarlier(
  own: Map<string, number>,
  inherited: ReadonlyMap<string, number>,
  end: number,
): void {
  for (const [id, stepId] of inherited) {
    const current = own.get(id);
    if (stepId <= end && (current === undefined || stepId < current)) own.set(id, stepId);
  }
}

// What a Delta child inherits from its parent's index: the steps up to its prefix end, their event lists, and
// their ids.
function takeInherited(index: StepIndex, inherited: StepIndex, end: number): void {
  for (const stepId of inherited.steps) {
    if (stepId <= end) index.steps.add(stepId);
  }
  for (const [stepId, lists] of inherited.lists) {
    if (stepId <= end && !index.lists.has(stepId)) index.lists.set(stepId, lists);
  }
  takeEarlier(index.events, inherited.events, end);
  takeEarlier(index.actions, inherited.actions, end);
}

/**
 * The step index of `entry`: its own steps, plus the prefix a Delta child inherits from its parent chain, each
 * link cut at that child's prefix end. The chain is folded from its top down and each link's index kept on the
 * lineage, so a chain of any depth never recurses and is folded once however many children read it.
 */
export function stepIndex(lineage: Lineage, entry: TrajectoryWithSteps): StepIndex {
  const cached = lineage.indices.get(entry);
  if (cached !== undefined) return cached;

  const chain = [entry];
  const seen = new Set([entry.trajectory_id]);
  let parent = deltaParent(lineage, entry);
  while (parent !== undefined && !lineage.indices.has(parent) && !seen.has(parent.trajectory_id)) {
    chain.push(parent);
    seen.add(parent.trajectory_id);
    parent = deltaParent(lineage, parent);
  }

  let inherited = parent === undefined ? undefined : lineage.indices.get(parent);
  for (const link of chain.toReversed()) {
    const index = ownIndex(link);
    if (inherited !== undefined) takeInherited(index, inherited, prefixEnd(link));
    lineage.indices.set(link, index);
    inherited = index;
  }

  return inherited as StepIndex;
}
