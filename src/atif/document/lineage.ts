// The trajectory graph of an in-memory document, as hydrate and the reader walk it: entries by id and file
// order, the children of each, the ids whose parent chain cycles, the ancestor chain of each anchored in the file,
// and the step index of a trajectory (event ids and action ids to the step carrying them, the prefix a Delta child
// inherits included), computed as the spec's reference implementation computes them.

import { stepIdAt } from "./model.ts";
import type { Step, TrajectoryWithSteps } from "./records.ts";

const MAX_DELTA_DEPTH = 64;

/**
 * The trajectory graph of a document: entries by id, file order, children, the ids whose parent chain cycles,
 * `[root, ..., parent]` per trajectory where the chain anchors in the file, and the hydrated copies as they are
 * produced, so a child reads the derived fields of its parent.
 */
export interface Lineage {
  readonly byId: ReadonlyMap<string, TrajectoryWithSteps>;
  readonly order: ReadonlyMap<string, number>;
  readonly children: ReadonlyMap<string, readonly TrajectoryWithSteps[]>;
  readonly cyclic: ReadonlySet<string>;
  readonly ancestors: ReadonlyMap<string, readonly string[]>;
  readonly hydrated: Map<string, TrajectoryWithSteps>;
}

/** Event ids and action ids to the step id that carries them, the inherited Delta prefix included. */
export interface StepIndex {
  readonly events: Map<string, number>;
  readonly actions: Map<string, number>;
}

function cyclicIds(byId: ReadonlyMap<string, TrajectoryWithSteps>): Set<string> {
  const cyclic = new Set<string>();
  const settled = new Set<string>();

  for (const start of byId.keys()) {
    const path: string[] = [];
    let current: string | undefined = start;

    while (current !== undefined && !settled.has(current) && !path.includes(current)) {
      path.push(current);
      const parent: string | undefined = byId.get(current)?.trajectory.parent_trajectory_id;
      current = parent !== undefined && byId.has(parent) ? parent : undefined;
    }

    const inCycle = current !== undefined && (path.includes(current) || cyclic.has(current));
    for (const id of path) {
      settled.add(id);
      if (inCycle) cyclic.add(id);
    }
  }

  return cyclic;
}

function ancestorChains(
  byId: ReadonlyMap<string, TrajectoryWithSteps>,
  cyclic: ReadonlySet<string>,
): Map<string, readonly string[]> {
  const chains = new Map<string, readonly string[]>();
  const chainOf = (id: string): readonly string[] | undefined => {
    const known = chains.get(id);
    if (known !== undefined) return known;

    const trajectory = byId.get(id)?.trajectory;
    const parent = trajectory?.parent_trajectory_id;
    let chain: readonly string[] | undefined;
    if (parent === undefined) chain = [];
    else if (byId.has(parent)) {
      const above = chainOf(parent);
      chain = above === undefined ? undefined : [...above, parent];
    } else chain = trajectory?.ancestor_trajectory_ids;

    if (chain !== undefined) chains.set(id, chain);
    return chain;
  };

  for (const id of byId.keys()) {
    if (!cyclic.has(id)) chainOf(id);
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

  const cyclic = cyclicIds(byId);

  return {
    byId,
    order,
    children,
    cyclic,
    ancestors: ancestorChains(byId, cyclic),
    hydrated: new Map(),
  };
}

/** A trajectory as hydrated once it has been, so a child reads the derived fields of its parent. */
export function current(lineage: Lineage, id: string): TrajectoryWithSteps | undefined {
  return lineage.hydrated.get(id) ?? lineage.byId.get(id);
}

/** Records the ids one step carries; the first step to carry an id keeps it. */
function indexStep(step: Step, stepId: number, index: StepIndex): void {
  const eventIds = [
    ...(step.event_ids ?? []),
    ...(step.actions ?? []).flatMap((action) => action.event_ids ?? []),
  ];
  for (const eventId of eventIds) {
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
function prefixEnd(entry: TrajectoryWithSteps): number {
  if (entry.steps.length > 0 || entry.trajectory.first_step_id !== undefined) {
    return (entry.trajectory.first_step_id ?? 1) - 1;
  }

  return entry.trajectory.parent_step_id ?? 0;
}

export function stepIndex(lineage: Lineage, entry: TrajectoryWithSteps, depth: number): StepIndex {
  const index: StepIndex = { events: new Map(), actions: new Map() };
  entry.steps.forEach((step, position) => {
    indexStep(step, stepIdAt(entry, position), index);
  });

  const parent = deltaParent(lineage, entry);
  if (parent === undefined || depth >= MAX_DELTA_DEPTH) return index;

  const inherited = stepIndex(lineage, parent, depth + 1);
  const end = prefixEnd(entry);
  for (const [eventId, stepId] of inherited.events) {
    if (stepId <= end && !index.events.has(eventId)) index.events.set(eventId, stepId);
  }
  for (const [actionId, stepId] of inherited.actions) {
    if (stepId <= end && !index.actions.has(actionId)) index.actions.set(actionId, stepId);
  }

  return index;
}
