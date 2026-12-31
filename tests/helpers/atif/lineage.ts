// A Delta grandchild through an empty Delta child, hand-authored: the child's parent step comes from hydration, and
// the rule that the grandchild's omitted steps are supplied reads it, so the writer's first pass and a reader
// judging the document as given both depend on the derived lineage.
// twoTrajectories is the contract tests' plain pair: a root with two steps and a subagent child listed before it,
// with its own extension record and no session record; the path tests lean on that order.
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

/** A hand-written document: a root with two steps and a subagent child with its own extension record. */
export function twoTrajectories(): AtifTrajectory {
  const child: TrajectoryWithSteps = {
    type: "trajectory",
    trajectory_id: "child",
    trajectory: { parent_trajectory_id: "root", agent: { name: "worker" } },
    steps: [{ source: "user", content: [{ type: "text", text: "go" }], citations: [{ uri: "u" }] }],
  };
  const root: TrajectoryWithSteps = {
    type: "trajectory",
    trajectory_id: "root",
    trajectory: {
      status: "running",
      agent: { name: "a", version: "1", model: { name: "m", provider: "p" } },
      extensions: { "com.example.one": { x: 1 }, "com.github.vivswan.verbatim": { harness: {} } },
    },
    steps: [
      {
        source: "agent",
        content: [
          { type: "text", text: "hi", extensions: { "com.example.two": { y: 2 } } },
          { type: "data", data: { k: "v" } },
          { type: "text", text: "bye" },
        ],
        metrics: { cost_usd: 1 },
        stop_reason: "end_turn",
      },
      { source: "user", content: [{ type: "text", text: "ok" }] },
    ],
  };

  return {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    // The child first, so a bare path must find the root by its rule, not by position.
    trajectories: [child, root],
    extensions: [
      {
        type: "extension",
        trajectory_id: "child",
        extension: { namespace: "com.example", data: {} },
      },
      {
        type: "extension",
        trajectory_id: "root",
        extension: { namespace: "com.example", data: {} },
      },
    ],
  };
}
