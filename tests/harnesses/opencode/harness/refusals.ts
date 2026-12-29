// The action shapes the store cannot hold: for each, the path under its step and the words the writer and the
// derivation both refuse it by, in the one grammar (the root's paths bare). One table, exercised on both paths, so a
// shape that slips past one of them while the other refuses it shows up.
//
// The edited step is the second of the root trajectory: one action, named by its second part.
import { expect } from "bun:test";
import { setIn } from "@thi.ng/paths";
import type { Action, AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import {
  type SessionDocument,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/records.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { WORKSPACE } from "./foreign.ts";
import { PROFILE } from "./store.ts";

/**
 * One refusal: how to derive the offending step from a sound agent step, the path under it, and why; where the
 * writer names other paths than the derivation (a call whose result has no text goes whole with its marker, and
 * the step's one call takes its list, the derivation refusing the part), `writer` lists them.
 */
export interface Refusal {
  readonly name: string;
  readonly edit: (step: Step) => Step;
  readonly path: string;
  readonly why: string;
  readonly writer?: readonly string[];
}

function withActions(step: Step, edit: (action: Action) => Action): Step {
  return { ...step, actions: (step.actions ?? []).map(edit) };
}

/** The shapes refused by path on write and on derive; `step` is an agent step with at least one named action. */
export const ACTION_REFUSALS: readonly Refusal[] = [
  {
    name: "errored without error details",
    edit: (step) => withActions(step, (action) => ({ ...action, errored: true })),
    path: "actions[0].errored",
    why: "the action is marked errored without error details; the store holds none to invent",
  },
  {
    name: "error details with errored false",
    edit: (step) =>
      withActions(step, (action) => ({
        ...action,
        errored: false,
        error: { code: "tool.execution", message: "boom" },
      })),
    path: "actions[0].errored",
    why: "an errored flag of false beside an error; the store holds a failed call by its error and gives the flag back as true",
  },
  {
    name: "a non-text result part",
    edit: (step) =>
      withActions(step, (action) => ({ ...action, output: [{ type: "data", data: { a: 1 } }] })),
    path: "actions[0].output[0]",
    why: 'the store holds text results only, not a result part of type "data"',
    writer: ["actions", "content[1]"],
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
    path: "actions[0].output[0]",
    why: 'the store holds text results only, not a result part of type "data"',
    writer: ["actions[0].output"],
  },
  {
    name: "an action the content never names",
    edit: (step) => ({
      ...step,
      actions: [
        ...(step.actions ?? []),
        { action_id: "call_unnamed", name: "glob", arguments: { pattern: "*" } },
      ],
    }),
    path: "actions[1]",
    why: "it has no part in the step's content; the store places a call by its part, so an unnamed call has no position",
  },
  {
    name: "a content part naming an action the step lacks",
    edit: (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "call_absent" }],
    }),
    path: "content[2]",
    why: "it names action call_absent, which the step does not carry",
  },
];

/**
 * The root naming a parent, refused on write and on derive at its bare path, by one reason: the edit of the
 * document, the field, and why.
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
  why: "the session the writer opens for the root names no parent, and this root names one outside the document; without the field the root writes as a session of its own",
};

// The error a write throws, or nothing.
export async function refusalOf(document: SessionDocument, home: string): Promise<unknown> {
  return write(document, PROFILE, { home, workspace: WORKSPACE }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

// The paths of a typed refusal, which `error` must be.
export function refusedPaths(error: unknown): string[] {
  expect(error).toBeInstanceOf(UnsupportedFieldsError);

  return (error as UnsupportedFieldsError).paths;
}
