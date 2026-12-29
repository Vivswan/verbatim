// Which trajectory a document is about, which model it names, and what a step is numbered, by one rule for every
// reader: the root is the first trajectory whose parent is absent or not in the document, the model is the one its
// agent names, else the one its last step that names a model does, and a step's id is the trajectory's first step
// id plus the step's index.
import type { AtifTrajectory, TrajectoryWithSteps } from "./records.ts";

/**
 * Every schema definition that owns a `model` property, classified: resolved ones feed `modelOf`, in the order it
 * reads them; excluded ones name a model for something other than the trajectory (an action's own, an event
 * record's, a canonical media generation's). A definition the schema gains fails the owners test until listed.
 */
export const MODEL_OWNERS = {
  AgentMetadataProperties: "resolved",
  Step: "resolved",
  Action: "excluded",
  ActionEvent: "excluded",
  StepEvent: "excluded",
  CanonicalGenerateMediaProps: "excluded",
} as const satisfies Record<string, "resolved" | "excluded">;

/**
 * A document no drop would make writable: one holding no trajectory, a root without steps, a root whose id a store
 * cannot key, a rollout with no model to name. Raised before anything is built, naming the harness and the path
 * where there is one and the reason; the CLI exits as it does for a refusal, since the input is at fault, not the
 * invocation.
 */
export class UnwritableDocumentError extends Error {
  constructor(why: string, at: { readonly harness?: string; readonly path?: string } = {}) {
    super(`${at.harness ?? "verbatim"} cannot write ${at.path ?? "the document"}: ${why}`);
    this.name = "UnwritableDocumentError";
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

/**
 * The model the root trajectory names: its agent's, else that of the last step that names one.
 *
 * @returns undefined when neither names a model
 */
export function modelOf(document: AtifTrajectory): string | undefined {
  const root = rootTrajectory(document);
  const fromAgent = root.trajectory.agent.model?.name;
  if (fromAgent !== undefined) return fromAgent;

  return root.steps.findLast((step) => step.model?.name !== undefined)?.model?.name;
}

/** The wire step id of the step at `index`: `first_step_id`, 1 where none is declared, plus the index. */
export function stepIdAt(entry: TrajectoryWithSteps, index: number): number {
  return (entry.trajectory.first_step_id ?? 1) + index;
}
