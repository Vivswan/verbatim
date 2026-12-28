// Which trajectory a document is about and which model it names, by one rule for every reader: the root is the
// trajectory with no parent, and the model is the one its agent names, else the one its last step that names a
// model does.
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
 * The document's root trajectory: the one with no parent, else the first.
 *
 * @throws {Error} the document holds no trajectory
 */
export function rootTrajectory(document: AtifTrajectory): TrajectoryWithSteps {
  const root =
    document.trajectories.find((entry) => entry.trajectory.parent_trajectory_id === undefined) ??
    document.trajectories[0];
  if (root === undefined) throw new Error("the document holds no trajectory");

  return root;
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
