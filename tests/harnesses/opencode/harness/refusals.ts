// The action shapes the store cannot hold: for each, the paths under its step that the writer and the derivation
// both refuse it at, in the one grammar (the root's paths bare). One table, exercised on both paths, so a shape
// that slips past one of them while the other refuses it shows up; the derivation admits the document by the
// writer's walk, so the two name the same paths.
//
// The edited step is the second of the root trajectory: one action, named by its second part.
import { expect } from "bun:test";
import { setIn } from "@thi.ng/paths";
import { attempt } from "es-toolkit";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type Step,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { OWN_PROVIDER } from "../../../../src/harnesses/opencode/harness/provider.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { WORKSPACE } from "./foreign.ts";
import { PROFILE } from "./store.ts";

/**
 * One refusal: how to derive the offending step from a sound agent step, and the paths under it the walk names
 * (a call whose result has no text goes whole with its marker, and the step's one call takes its list).
 */
export interface Refusal {
  readonly name: string;
  readonly edit: (step: Step) => Step;
  readonly paths: readonly string[];
}

function withActions(step: Step, edit: (action: Action) => Action): Step {
  return { ...step, actions: (step.actions ?? []).map(edit) };
}

/** The shapes refused by path on write and on derive; `step` is an agent step with at least one named action. */
export const ACTION_REFUSALS: readonly Refusal[] = [
  {
    name: "errored without error details",
    edit: (step) => withActions(step, (action) => ({ ...action, errored: true })),
    paths: ["actions[0].errored"],
  },
  {
    name: "error details with errored false",
    edit: (step) =>
      withActions(step, (action) => ({
        ...action,
        errored: false,
        error: { code: "tool.execution", message: "boom" },
      })),
    paths: ["actions[0].errored"],
  },
  {
    name: "a non-text result part",
    edit: (step) =>
      withActions(step, (action) => ({ ...action, output: [{ type: "data", data: { a: 1 } }] })),
    paths: ["actions", "content[1]"],
  },
  {
    name: "a non-text result part on a failed call",
    edit: (step) =>
      withActions(step, (action) => ({
        ...action,
        errored: true,
        error: { code: "tool.execution", message: "boom" },
        output: [{ type: "data", data: { a: 1 } }],
      })),
    paths: ["actions[0].output"],
  },
  {
    name: "a content part naming an action the step lacks",
    edit: (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "call_absent" }],
    }),
    paths: ["content[2]"],
  },
];

/**
 * The root naming a parent, refused on write and on derive at its bare path: the edit of the document and the
 * field.
 */
export const PARENTED_ROOT = {
  edit: (trajectory: AtifTrajectory): AtifTrajectory => {
    if (trajectory.trajectories.length === 0) throw new Error("the document has no trajectory");

    return setIn(
      trajectory,
      ["trajectories", 0, "trajectory", "parent_trajectory_id"],
      "ses_elsewhere",
    );
  },
  path: "parent_trajectory_id",
};

/**
 * A document the store carries whole but for `between`: a user step, an agent step, the steps of `between`, then a
 * completed compaction the history ends on. A compaction turn on it is refused by the derivation, which names the
 * compaction's step by its path, so a step the store drops before it moves the compaction's place on the written
 * document, and the refusal a caller reads must name the caller's own.
 */
export function endedDocument(between: readonly Step[]): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "probe-ended",
        trajectory: {
          agent: {
            name: "verbatim-probe",
            version: "0",
            model: { name: PROFILE.model, provider: OWN_PROVIDER },
          },
        },
        steps: [
          {
            source: "user",
            start_time: "2026-01-02T10:00:00.000Z",
            content: [{ type: "text", text: "One." }],
          },
          {
            source: "agent",
            start_time: "2026-01-02T10:00:01.000Z",
            content: [{ type: "text", text: "Two." }],
            stop_reason: "completed",
          },
          ...between,
          {
            source: "system",
            start_time: "2026-01-02T10:00:09.000Z",
            compaction: { trigger: "auto", summary: "## Objective\n- x" },
          },
        ],
      },
    ],
    extensions: [],
  };
}

// The error a write throws, or nothing.
export async function refusalOf(document: SessionDocument, home: string): Promise<unknown> {
  return write(document, PROFILE, placedAt(home, WORKSPACE)).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

// The paths of a typed refusal, which `error` must be.
export function refusedPaths(error: unknown): string[] {
  expect(error).toBeInstanceOf(UnsupportedFieldsError);

  return (error as UnsupportedFieldsError).paths;
}

/** `run` refuses `path` through the shared unwritable class: the one value it throws, read by its class and the path it names. */
export function expectUnwritable(run: () => unknown, path: string): void {
  const [refusal] = attempt(run);
  expect(refusal).toBeInstanceOf(UnwritableDocumentError);
  expect(refusal).toMatchObject({ path });
}

/** `run` refuses `paths` through the walk's typed refusal: the one value it throws, read by its class and the paths it names, in any order. */
export function expectRefused(run: () => unknown, paths: readonly string[]): void {
  const [refusal] = attempt(run);
  expect(refusedPaths(refusal).toSorted()).toEqual([...paths].toSorted());
}
