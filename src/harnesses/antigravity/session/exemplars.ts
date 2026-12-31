// One record of each kind the writer clones, taken from the plug-in's own probe conversation with its identity
// blanked: the step kinds by their decoded payloads, and the trajectory metadata. The build stores them under
// `Profile.exemplars`; a trajectory from another harness is written from them, so what agy needs beside the text
// (its configuration snapshot on a user step, its source metadata on the trajectory) comes from agy itself.

import { omit, omitBy, uniqBy } from "es-toolkit";
import type { Exemplars } from "../../../profile/store/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records/records.ts";
import type { StepKind, StepPayload, StoredStep, TrajectoryMetadata } from "../harness/records.ts";
import { EXEMPLAR, KIND_OF_TYPE } from "../harness/records.ts";
import { readConversation } from "../store/store.ts";

// What names the probe run rather than the kind: times, ids, and the text and calls the writer sets itself.
const BLANKED_METADATA = [
  "created_at",
  "viewable_at",
  "finished_generating_at",
  "last_completed_chunk_at",
  "started_at",
  "completed_at",
  "tool_call",
  "model_usage",
  "execution_id",
  "model_api_content_id",
  "internal_metadata",
  "source_trajectory_step_info",
];
const BLANKED_BODY: Readonly<Record<string, readonly string[]>> = {
  user_input: ["user_response", "items", "client_message_id"],
  planner_response: [
    "response",
    "modified_response",
    "thinking",
    "raw_thinking",
    "thinking_signature",
    "message_id",
    "provider_assigned_message_id",
    "tool_calls",
    "stop_reason",
  ],
  generic: ["args", "result"],
  system_message: ["message", "agent_message", "render_info"],
  error_message: ["error", "effect"],
  checkpoint: [
    "session_summary",
    "checkpoint_index",
    "included_step_index_start",
    "included_step_index_end",
    "captured_user_requests",
    "accumulated_sections",
    "summary_prompt_content_id",
    "summary_content_id",
  ],
};
const BLANKED_TRAJECTORY = ["created_at", "root_conversation_id", "initialization_state_id"];

function blankedPayload(payload: StepPayload): StepPayload {
  const blanked: Record<string, unknown> = { ...omit(payload, ["error", "step"]) };
  if (payload.metadata !== undefined) {
    blanked.metadata = omitBy(payload.metadata, (_value, key) => BLANKED_METADATA.includes(key));
  }
  const body = payload.step;
  const held =
    body === undefined ? undefined : (payload as unknown as Record<string, unknown>)[body];
  const blankedBody =
    body !== undefined && typeof held === "object" && held !== null
      ? { [body]: omitBy(held, (_value, key) => (BLANKED_BODY[body] ?? []).includes(key)) }
      : {};

  return { ...blanked, ...blankedBody } as unknown as StepPayload;
}

function blankedStep(step: StoredStep): JsonObject {
  return {
    columns: { ...step.columns, idx: 0 },
    payload: blankedPayload(step.payload),
  } as unknown as JsonObject;
}

function blankedTrajectory(metadata: TrajectoryMetadata): JsonObject {
  const blanked: Record<string, unknown> = {
    ...omitBy(metadata, (_value, key) => BLANKED_TRAJECTORY.includes(key)),
  };
  if (Array.isArray(metadata.workspaces)) {
    blanked.workspaces = [{ workspace_folder_absolute_uri: "file://{cwd}", repository: {} }];
  }
  blanked.workspace_uris = ["file://{cwd}"];

  return blanked as JsonObject;
}

/**
 * The exemplars of a probe conversation: the first step of each kind, and the trajectory metadata, identity
 * blanked.
 *
 * @throws {Error} the conversation is not a store with the tables this plug-in is verified at
 */
export async function exemplars(files: SessionFiles): Promise<Exemplars> {
  const [path] = files.paths;
  if (path === undefined) throw new Error(`conversation ${files.sessionId} has no database path`);

  const conversation = readConversation(path);
  const kinds = conversation.steps.flatMap((step) => {
    const kind = KIND_OF_TYPE[step.payload.type as StepKind];

    return kind === undefined ? [] : [{ kind, step }];
  });
  const first = uniqBy(kinds, ({ kind }) => kind).map(({ kind, step }) => [
    kind,
    blankedStep(step),
  ]);

  return Object.fromEntries([
    [EXEMPLAR.trajectoryMetadata, blankedTrajectory(conversation.metadata)],
    ...first,
  ]);
}
