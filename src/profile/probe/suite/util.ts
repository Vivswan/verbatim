// The builders every suite trajectory is written with: steps whose times run one second apart, tool actions with
// their outputs, and the document around them, so each trajectory file reads as the exchange it describes.

import { setIn } from "@thi.ng/paths";
import type {
  Action,
  AtifTrajectory,
  ErrorInfo,
  OutputContentPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { ATIF_SCHEMA_VERSION } from "../../../atif/document/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { PROBE_MODEL } from "../../store/records.ts";

const START_MS = Date.UTC(2026, 0, 2, 10, 0, 0);
const SECOND_MS = 1000;

/** The agent every suite trajectory names; a build renames the model to the one it runs under (`underModel`). */
export const PROBE_AGENT = {
  name: "verbatim-probe",
  version: "0",
  model: { name: PROBE_MODEL },
} as const;

/** The document with every trajectory's agent naming `model`, and `provider` where one is given: what a build writes, so the written session names the model and the provider the build runs the harness under. */
export function underModel(
  document: AtifTrajectory,
  model: string,
  provider?: string,
): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((trajectory) => {
      const renamed = setIn(trajectory, ["trajectory", "agent", "model", "name"], model);

      return provider === undefined
        ? renamed
        : setIn(renamed, ["trajectory", "agent", "model", "provider"], provider);
    }),
  };
}

/** The timestamp of step `index`, counted from the suite's fixed start. */
export function at(index: number): string {
  return new Date(START_MS + index * SECOND_MS).toISOString();
}

/** A user step with one text part. */
export function userStep(text: string): Step {
  return { source: "user", content: [{ type: "text", text }] };
}

/** An agent step: its text, then one marker per action, with the usage a step reports. */
export function agentStep(text: string, actions: readonly Action[] = []): Step {
  const markers = actions.map(
    (action) => ({ type: "action", action_id: action.action_id }) as const,
  );

  return {
    source: "agent",
    content: [{ type: "text", text }, ...markers],
    ...(actions.length > 0 ? { actions: [...actions] } : {}),
    stop_reason: actions.length === 0 ? "completed" : "tool_use",
    metrics: { input_tokens: 100, output_tokens: 10 },
  };
}

/** A tool action with its output; `error` makes it a failing tool. */
export function toolAction(
  actionId: string,
  name: string,
  args: JsonObject,
  output: string | readonly OutputContentPart[],
  error?: ErrorInfo,
): Action {
  return {
    action_id: actionId,
    name,
    arguments: args,
    output: typeof output === "string" ? [{ type: "text", text: output }] : [...output],
    ...(error === undefined ? {} : { errored: true, error }),
  };
}

/** A compaction step: the harness replaced the history so far with `summary`. */
export function compactionStep(summary: string, tokensBefore: number): Step {
  return {
    source: "system",
    compaction: {
      trigger: "compaction",
      boundary: "replace",
      summary,
      tokens_before: tokensBefore,
    },
    content: [{ type: "text", text: "Context compacted." }],
  };
}

function timed(steps: readonly Step[], from: number): Step[] {
  return steps.map((step, index) => ({
    ...step,
    start_time: at(from + index),
    end_time: at(from + index),
  }));
}

/** A child trajectory spawned by one action of its parent, its times after the parent's steps. */
export function childTrajectory(
  id: string,
  parent: {
    readonly id: string;
    readonly stepId: number;
    readonly actionId: string;
    readonly at: number;
  },
  agentName: string,
  steps: readonly Step[],
): TrajectoryWithSteps {
  return {
    type: "trajectory",
    trajectory_id: id,
    trajectory: {
      parent_trajectory_id: parent.id,
      parent_reason: "subagent",
      parent_step_id: parent.stepId,
      parent_action_id: parent.actionId,
      agent: { ...PROBE_AGENT, name: agentName },
    },
    steps: timed(steps, parent.at),
  };
}

/** The document around a root trajectory's steps and its children; the status and the rollups are the file's to derive. */
export function document(
  id: string,
  steps: readonly Step[],
  children: readonly TrajectoryWithSteps[] = [],
): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: id,
        trajectory: { agent: PROBE_AGENT },
        steps: timed(steps, 0),
      },
      ...children,
    ],
    extensions: [],
  };
}
