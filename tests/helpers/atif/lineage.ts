// A Delta grandchild through an empty Delta child, hand-authored: the child's parent step comes from hydration, and
// the rule that the grandchild's omitted steps are supplied reads it, so the writer's first pass and a reader
// judging the document as given both depend on the derived lineage.
import type {
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import { ATIF_SCHEMA_VERSION } from "../../../src/atif/document/records.ts";

function delta(
  id: string,
  parent: string,
  steps: readonly Step[],
  firstStepId?: number,
): TrajectoryWithSteps {
  return {
    type: "trajectory",
    trajectory_id: id,
    trajectory: {
      parent_trajectory_id: parent,
      parent_reason: "subagent",
      parent_action_id: "call-1",
      parent_steps_excluded: true,
      ...(firstStepId === undefined ? {} : { first_step_id: firstStepId }),
      agent: { name: "helper-agent" },
    },
    steps,
  };
}

/** A root whose second step calls `call-1`, an empty Delta child under that call, and a Delta grandchild starting at step 3. */
export function deltaGrandchild(): AtifTrajectory {
  const root: TrajectoryWithSteps = {
    type: "trajectory",
    trajectory_id: "root",
    trajectory: { agent: { name: "example-agent" } },
    steps: [
      { source: "user", content: [{ type: "text", text: "Check the log." }] },
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-1" }],
        actions: [{ action_id: "call-1", name: "helper", arguments: {} }],
      },
    ],
  };
  const step: Step = { source: "agent", content: [{ type: "text", text: "Checked." }] };

  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [root, delta("child", "root", []), delta("grandchild", "child", [step], 3)],
    extensions: [],
  };
}
