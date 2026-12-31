// Which trajectory a document is about, which model it names, what a step is numbered, and where a call no part
// names sits, by one rule for every reader: the root is the first trajectory whose parent is absent or not in the
// document, the model is the one its agent names, else the one its last step that names a model does, a step's id
// is the trajectory's first step id plus the step's index, and a call no part of its step's content names has its
// marker after the content, in the calls' order.
import { differenceBy } from "es-toolkit";
import type {
  Action,
  ActionPart,
  AtifTrajectory,
  ContentPart,
  Step,
  TrajectoryWithSteps,
} from "./records.ts";

/**
 * A document no drop would make writable, or gives no request for: no trajectory, a root without steps or with an
 * id a store cannot key, no model to name, a part a derivation does not render. A writer raises it before creating
 * anything, a derive before building a request; the CLI exits as for a refusal, since the input is at fault, not
 * the invocation.
 *
 * The harness, the path and the reason are fields, so a boundary that renumbered the document spells it again on
 * the caller's.
 */
export class UnwritableDocumentError extends Error {
  readonly harness: string | undefined;
  readonly path: string | undefined;
  readonly why: string;

  constructor(why: string, at: { readonly harness?: string; readonly path?: string } = {}) {
    super(`${at.harness ?? "verbatim"} cannot write ${at.path ?? "the document"}: ${why}`);
    this.name = "UnwritableDocumentError";
    this.harness = at.harness;
    this.path = at.path;
    this.why = why;
  }
}

/**
 * The document's root trajectory: the first whose parent is absent or names no trajectory of the document (a
 * continuation whose parent sits elsewhere is the root, its subagents not), else the first, since every parent
 * present is a cycle no reader produces.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory
 */
export function rootTrajectory(document: AtifTrajectory): TrajectoryWithSteps {
  const [first] = document.trajectories;
  if (first === undefined) throw new UnwritableDocumentError("the document holds no trajectory");

  if (first.trajectory.parent_trajectory_id === undefined) return first;

  const ids = new Set(document.trajectories.map((entry) => entry.trajectory_id));
  const root = document.trajectories.find((entry) => {
    const parent = entry.trajectory.parent_trajectory_id;

    return parent === undefined || !ids.has(parent);
  });

  return root ?? first;
}

// A name the schema admits that names nothing.
function modelNamed(name: string | undefined): string | undefined {
  return name === "" ? undefined : name;
}

/**
 * The model the root trajectory names: its agent's, else that of the last step that names one; an empty name,
 * which the schema admits, names none.
 *
 * @returns undefined when neither names a model
 */
export function modelOf(document: AtifTrajectory): string | undefined {
  const root = rootTrajectory(document);
  const fromAgent = modelNamed(root.trajectory.agent.model?.name);
  if (fromAgent !== undefined) return fromAgent;

  return modelNamed(
    root.steps.findLast((step) => modelNamed(step.model?.name) !== undefined)?.model?.name,
  );
}

/** The wire step id of the step at `index`: `first_step_id`, 1 where none is declared, plus the index. */
export function stepIdAt(entry: TrajectoryWithSteps, index: number): number {
  return (entry.trajectory.first_step_id ?? 1) + index;
}

/**
 * The markers ATIF appends to a step's content for the calls no part of it names, one per such call in the calls'
 * order (the v2.0 spec's rule for a standalone action declaration: its marker is appended to `Step.content`). Every
 * writer lays such a call out there, and every reader gives its marker back there.
 */
export function appendedMarkers(step: Step): ActionPart[] {
  return unmarkedActions(step).map((action) => ({
    type: "action" as const,
    action_id: action.action_id,
  }));
}

/** The calls no part of the step's content names, in the calls' order: those whose markers ATIF appends. */
export function unmarkedActions<A extends Action>(step: {
  readonly content?: readonly ContentPart[];
  readonly actions?: readonly A[];
}): A[] {
  const markers = (step.content ?? []).filter((part) => part.type === "action");

  return differenceBy(step.actions ?? [], markers, (item) => item.action_id);
}

/** A step's content with every call named: the parts as given, then the markers ATIF appends (appendedMarkers). */
export function markedContent(step: Step): ContentPart[] {
  return [...(step.content ?? []), ...appendedMarkers(step)];
}

/** The step as a reader gives it back: its content with every call named (markedContent); the step itself when every call is. */
export function markedStep(step: Step): Step {
  const appended = appendedMarkers(step);

  return appended.length === 0
    ? step
    : { ...step, content: [...(step.content ?? []), ...appended] };
}
