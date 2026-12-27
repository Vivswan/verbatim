// A turn that delegated to a subagent, whose own trajectory is in the document, so the subagent record shape is in
// the budget.
import type { SuiteTrajectory } from "./records.ts";
import { agentStep, childTrajectory, document, toolAction, userStep } from "./util.ts";

const ROOT = "probe-with-subagent";
const WORKER = "probe-with-subagent-worker";

/** A delegation and the worker's two steps. */
export const WITH_SUBAGENT: SuiteTrajectory = {
  name: "with-subagent",
  trajectory: document(
    ROOT,
    [
      userStep("Research the question."),
      agentStep("Delegating.", [
        {
          ...toolAction("spawn-1", "spawn_subagent", { task: "research" }, "The answer is 42."),
          canonical: {
            type: "subagent",
            subagent: { trajectory_id: WORKER, agent_name: "researcher" },
          },
        },
      ]),
      agentStep("The answer is 42."),
    ],
    [
      childTrajectory(WORKER, { id: ROOT, stepId: 2, actionId: "spawn-1", at: 3 }, "researcher", [
        userStep("research"),
        agentStep("The answer is 42."),
      ]),
    ],
  ),
  turn: { type: "user", text: "What was the source?" },
};
