// Phase 3 hydration: the derived fields a trajectories document carries on the wire, computed from the steps and
// the in-file lineage as the spec's reference implementation computes them. Structure (lineage indices, step
// ranges) is always derived; status, times, and rollups fill in where absent, or replace what is declared when
// `recompute` is set. Idempotent, so a document read from a hydrated file writes back unchanged.

import { isJsonObject } from "../../shared/json.ts";
import type {
  AtifTrajectory,
  FinalMetrics,
  GranularTokenUsage,
  Session,
  SessionRecord,
  Step,
  StepMetrics,
  Timestamp,
  Trajectory,
  TrajectoryWithSteps,
} from "../document/records.ts";
import { V1_EXTENSION_NAMESPACE } from "../document/records.ts";
import { compareTimestamps, elapsedMs, isTimestamp, type Mutable } from "../document/util.ts";

const FAILED_STOP_REASONS = new Set(["max_tokens", "errored", "timed_out", "refused"]);
const TOKEN_FIELDS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;
const MAX_DELTA_DEPTH = 64;

/** How hydrate fills a document. */
export interface HydrateOptions {
  /** Replace declared status, times, and rollups with derived ones where something can be derived. */
  readonly recompute?: boolean;
}

/**
 * The trajectory graph of a document: entries by id, file order, children, the ids whose parent chain cycles,
 * `[root, ..., parent]` per trajectory where the chain anchors in the file, and the hydrated copies as they are
 * produced, so a child reads the derived fields of its parent.
 */
interface Lineage {
  readonly byId: ReadonlyMap<string, TrajectoryWithSteps>;
  readonly order: ReadonlyMap<string, number>;
  readonly children: ReadonlyMap<string, readonly TrajectoryWithSteps[]>;
  readonly cyclic: ReadonlySet<string>;
  readonly ancestors: ReadonlyMap<string, readonly string[]>;
  readonly hydrated: Map<string, TrajectoryWithSteps>;
}

/** Event ids and action ids to the step id that carries them, the inherited Delta prefix included. */
interface StepIndex {
  readonly events: Map<string, number>;
  readonly actions: Map<string, number>;
}

interface ChildPosition {
  readonly id: string;
  readonly start: Timestamp | undefined;
  readonly order: number;
}

type LineageFields = Pick<
  Mutable<Trajectory>,
  "ancestor_trajectory_ids" | "trajectory_depth" | "parent_step_id" | "child_trajectory_ids"
>;

type CostFields = Pick<Mutable<FinalMetrics>, "total_cost_usd" | "cost_source">;

function stepIdAt(entry: TrajectoryWithSteps, index: number): number {
  return (entry.trajectory.first_step_id ?? 1) + index;
}

/** The earliest (or latest) of the timestamps, returned as written; one that is not RFC 3339 is passed over. */
function extreme(
  times: readonly (Timestamp | undefined)[],
  pick: "min" | "max",
): Timestamp | undefined {
  let best: Timestamp | undefined;

  for (const time of times) {
    if (time === undefined || !isTimestamp(time)) continue;
    const order = best === undefined ? undefined : compareTimestamps(time, best);
    const better = order === undefined || (pick === "min" ? order < 0 : order > 0);
    if (better) best = time;
  }

  return best;
}

function deriveStatus(steps: readonly Step[]): string {
  const stop = steps.at(-1)?.stop_reason;
  if (stop === "completed" || stop === "cancelled" || stop === "context_limit") return stop;
  if (stop !== undefined && FAILED_STOP_REASONS.has(stop)) return "failed";

  return "running";
}

function deriveStart(steps: readonly Step[]): Timestamp | undefined {
  return extreme(
    steps.map((step) => step.start_time),
    "min",
  );
}

function deriveEnd(steps: readonly Step[]): Timestamp | undefined {
  const times = steps.flatMap((step) => [
    step.start_time,
    step.end_time,
    ...(step.actions ?? []).flatMap((action) => [action.start_time, action.end_time]),
  ]);

  return extreme(times, "max");
}

// A v1 step says how many inferences it was; otherwise metrics, model content, or a stop reason mean one.
function ownLlmCalls(step: Step): number {
  const v1 = step.extensions?.[V1_EXTENSION_NAMESPACE];
  const declared = isJsonObject(v1) ? v1.llm_call_count : undefined;
  if (typeof declared === "number" && Number.isInteger(declared) && declared >= 0) return declared;

  if (step.metrics !== undefined) return 1;
  if (step.source !== "agent") return 0;

  const hasModelContent = (step.content ?? []).some((part) => part.type !== "action");
  return hasModelContent || step.stop_reason !== undefined ? 1 : 0;
}

function tokenTotals(
  entries: readonly (StepMetrics | GranularTokenUsage)[],
  prefix: "" | "total_",
): Record<string, number> {
  const totals = TOKEN_FIELDS.flatMap((field) => {
    const values = entries.map((entry) => entry[field]).filter((value) => value !== undefined);
    if (values.length === 0) return [];

    return [[`${prefix}${field}`, values.reduce((sum, value) => sum + value, 0)] as const];
  });

  return Object.fromEntries(totals);
}

function granularRollup(metricsList: readonly StepMetrics[]): GranularTokenUsage[] {
  const buckets = new Map<string, GranularTokenUsage[]>();

  for (const metrics of metricsList) {
    for (const item of metrics.granular ?? []) {
      const key = JSON.stringify([item.model_name, item.modality]);
      const bucket = buckets.get(key) ?? [];
      bucket.push(item);
      buckets.set(key, bucket);
    }
  }

  return [...buckets.values()].map((items) => {
    const first = items[0] as GranularTokenUsage;
    const names: Mutable<GranularTokenUsage> = {};
    if (first.model_name !== undefined) names.model_name = first.model_name;
    if (first.modality !== undefined) names.modality = first.modality;
    const rolled: Mutable<GranularTokenUsage> = { ...names, ...tokenTotals(items, "") };

    const costs = items.map((item) => item.cost_usd).filter((cost) => cost !== undefined);
    if (costs.length === items.length) rolled.cost_usd = costs.reduce((sum, cost) => sum + cost, 0);

    return rolled;
  });
}

// Cost is all or nothing: one unmetered inference or one entry without a cost leaves the total out.
function costRollup(metricsList: readonly StepMetrics[], unmeteredLlmStep: boolean): CostFields {
  const costs = metricsList.map((metrics) => metrics.cost_usd).filter((cost) => cost !== undefined);
  if (unmeteredLlmStep || costs.length !== metricsList.length) return {};

  const fields: CostFields = { total_cost_usd: costs.reduce((sum, cost) => sum + cost, 0) };
  const sources = new Set(metricsList.map((metrics) => metrics.cost_source));
  const [only] = sources;
  if (sources.size === 1 && only !== undefined) fields.cost_source = only;

  return fields;
}

function durationMs(start: Timestamp | undefined, end: Timestamp | undefined): number | undefined {
  return start === undefined || end === undefined ? undefined : elapsedMs(start, end);
}

/** The rollup over `steps` and their actions' internal calls; absent when none of them carries metrics. */
function finalMetrics(
  steps: readonly Step[],
  start: Timestamp | undefined,
  end: Timestamp | undefined,
): FinalMetrics | undefined {
  const metricsList: StepMetrics[] = [];
  let unmeteredLlmStep = false;
  let llmCalls = 0;

  for (const step of steps) {
    const own = ownLlmCalls(step);
    if (step.metrics !== undefined) metricsList.push(step.metrics);
    else if (own > 0) unmeteredLlmStep = true;

    const metered = (step.actions ?? []).filter((action) => action.metrics !== undefined);
    for (const action of metered) metricsList.push(action.metrics as StepMetrics);
    llmCalls += own + metered.length;
  }

  if (metricsList.length === 0) return undefined;

  const rolled: Mutable<FinalMetrics> = {
    total_steps: steps.length,
    total_llm_calls: llmCalls,
    ...tokenTotals(metricsList, "total_"),
    ...costRollup(metricsList, unmeteredLlmStep),
  };
  const duration = durationMs(start, end);
  if (duration !== undefined) rolled.total_duration_ms = duration;
  const granular = granularRollup(metricsList);
  if (granular.length > 0) rolled.granular = granular;

  return rolled;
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

function buildLineage(trajectories: readonly TrajectoryWithSteps[]): Lineage {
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
function current(lineage: Lineage, id: string): TrajectoryWithSteps | undefined {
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

function stepIndex(lineage: Lineage, entry: TrajectoryWithSteps, depth: number): StepIndex {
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

function resolveParentStepId(lineage: Lineage, entry: TrajectoryWithSteps): number | undefined {
  const { parent_trajectory_id, parent_event_id, parent_action_id } = entry.trajectory;
  const parent =
    parent_trajectory_id === undefined ? undefined : current(lineage, parent_trajectory_id);
  if (parent === undefined || (parent_event_id === undefined && parent_action_id === undefined)) {
    return undefined;
  }

  const index = stepIndex(lineage, parent, 0);
  const byEvent = parent_event_id === undefined ? undefined : index.events.get(parent_event_id);
  if (byEvent !== undefined) return byEvent;

  return parent_action_id === undefined ? undefined : index.actions.get(parent_action_id);
}

/** Steps with their compaction's step range filled from the event ids it names, where the file resolves them. */
function resolveCompactionRanges(lineage: Lineage, entry: TrajectoryWithSteps): readonly Step[] {
  const unresolved = entry.steps.some(
    (step) =>
      step.compaction?.event_id_start !== undefined || step.compaction?.event_id_end !== undefined,
  );
  if (!unresolved) return entry.steps;

  const events = stepIndex(lineage, entry, 0).events;

  return entry.steps.map((step) => {
    if (step.compaction === undefined) return step;
    const compaction: Mutable<typeof step.compaction> = { ...step.compaction };
    const start =
      compaction.event_id_start === undefined ? undefined : events.get(compaction.event_id_start);
    const end =
      compaction.event_id_end === undefined ? undefined : events.get(compaction.event_id_end);
    if (start !== undefined) compaction.step_id_start = start;
    if (end !== undefined) compaction.step_id_end = end;

    return { ...step, compaction };
  });
}

/** The start a child is ordered by: the one its own hydration keeps, so the order holds from one run to the next. */
function effectiveStart(entry: TrajectoryWithSteps, recompute: boolean): Timestamp | undefined {
  const declared = entry.trajectory.start_time;
  const derived = deriveStart(entry.steps);
  const time = recompute ? (derived ?? declared) : (declared ?? derived);

  return time === undefined || !isTimestamp(time) ? undefined : time;
}

/** Chronological, then by position in the file for ties and for children without a start. */
function compareChildren(a: ChildPosition, b: ChildPosition): number {
  if (a.start !== undefined && b.start !== undefined) {
    const order = compareTimestamps(a.start, b.start) ?? 0;
    if (order !== 0) return order;
  }
  if (a.start === undefined && b.start !== undefined) return 1;
  if (a.start !== undefined && b.start === undefined) return -1;

  return a.order - b.order;
}

/** In-file children in chronological order, then declared children the file does not hold, as declared. */
function childIds(lineage: Lineage, entry: TrajectoryWithSteps, recompute: boolean): string[] {
  const id = entry.trajectory_id;
  const inFile = (lineage.children.get(id) ?? [])
    .filter((child) => child.trajectory_id !== id && !lineage.cyclic.has(child.trajectory_id))
    .map(
      (child): ChildPosition => ({
        id: child.trajectory_id,
        start: effectiveStart(child, recompute),
        order: lineage.order.get(child.trajectory_id) ?? 0,
      }),
    )
    .sort(compareChildren)
    .map((child) => child.id);
  const external = (entry.trajectory.child_trajectory_ids ?? []).filter(
    (child, position, all) =>
      child !== id && !lineage.byId.has(child) && all.indexOf(child) === position,
  );

  return [...inFile, ...external];
}

/** The lineage indices of `entry` the file can settle; a cyclic chain keeps what the document declares. */
function lineageFields(
  entry: TrajectoryWithSteps,
  lineage: Lineage,
  recompute: boolean,
): LineageFields {
  const id = entry.trajectory_id;
  const declared = entry.trajectory;
  if (lineage.cyclic.has(id)) return {};

  const fields: LineageFields = {};
  const parent = declared.parent_trajectory_id;
  const ancestors = lineage.ancestors.get(id);
  if (ancestors !== undefined && (parent === undefined || lineage.byId.has(parent))) {
    fields.ancestor_trajectory_ids = ancestors;
    fields.trajectory_depth = ancestors.length;
  }

  const parentStepId = resolveParentStepId(lineage, entry);
  if (parentStepId !== undefined) fields.parent_step_id = parentStepId;

  const children = childIds(lineage, entry, recompute);
  if (children.length > 0) fields.child_trajectory_ids = children;

  return fields;
}

function hydrateTrajectory(
  entry: TrajectoryWithSteps,
  lineage: Lineage,
  recompute: boolean,
): TrajectoryWithSteps {
  const trajectory: Mutable<Trajectory> = {
    ...entry.trajectory,
    ...lineageFields(entry, lineage, recompute),
  };
  const steps = resolveCompactionRanges(lineage, entry);

  if (recompute || trajectory.status === undefined) trajectory.status = deriveStatus(steps);
  const start = deriveStart(steps);
  if (start !== undefined && (recompute || trajectory.start_time === undefined)) {
    trajectory.start_time = start;
  }
  const end = deriveEnd(steps);
  if (end !== undefined && (recompute || trajectory.end_time === undefined)) {
    trajectory.end_time = end;
  }
  if (recompute || trajectory.final_metrics === undefined) {
    trajectory.final_metrics =
      finalMetrics(steps, trajectory.start_time, trajectory.end_time) ?? trajectory.final_metrics;
  }

  return { ...entry, trajectory, steps };
}

/** Hydrates the in-file parent first, so what `entry` inherits through it is already derived. */
function hydrateAfterParent(
  entry: TrajectoryWithSteps,
  lineage: Lineage,
  recompute: boolean,
): void {
  if (lineage.hydrated.has(entry.trajectory_id)) return;

  const parentId = entry.trajectory.parent_trajectory_id;
  const parent = parentId === undefined ? undefined : lineage.byId.get(parentId);
  if (parent !== undefined && !lineage.cyclic.has(entry.trajectory_id)) {
    hydrateAfterParent(parent, lineage, recompute);
  }
  lineage.hydrated.set(entry.trajectory_id, hydrateTrajectory(entry, lineage, recompute));
}

function hydrateSession(
  record: SessionRecord,
  trajectories: readonly TrajectoryWithSteps[],
  recompute: boolean,
): SessionRecord {
  const own = trajectories.filter((entry) => entry.session_id === record.session_id);
  const session: Mutable<Session> = { ...record.session };
  const nativeSteps = own.flatMap((entry) =>
    entry.steps.filter((step) => step.original_trajectory_id === undefined),
  );

  const start = extreme(
    own.map((entry) => entry.trajectory.start_time),
    "min",
  );
  if (start !== undefined && (recompute || session.start_time === undefined)) {
    session.start_time = start;
  }
  const end = extreme(
    own.map((entry) => entry.trajectory.end_time),
    "max",
  );
  if (end !== undefined && (recompute || session.end_time === undefined)) session.end_time = end;
  if (recompute || session.final_metrics === undefined) {
    session.final_metrics =
      finalMetrics(nativeSteps, session.start_time, session.end_time) ?? session.final_metrics;
  }

  return { ...record, session };
}

/**
 * Fills the derived fields of a document: lineage indices, compaction step ranges, status, start and end times,
 * and the metrics rollups of every trajectory and session.
 *
 * @returns a new document; the input is not touched
 */
export function hydrate(document: AtifTrajectory, options: HydrateOptions = {}): AtifTrajectory {
  const recompute = options.recompute === true;
  const lineage = buildLineage(document.trajectories);
  for (const entry of document.trajectories) hydrateAfterParent(entry, lineage, recompute);
  const trajectories = document.trajectories.map(
    (entry) => lineage.hydrated.get(entry.trajectory_id) as TrajectoryWithSteps,
  );

  return {
    ...document,
    sessions: document.sessions.map((record) => hydrateSession(record, trajectories, recompute)),
    trajectories,
  };
}
