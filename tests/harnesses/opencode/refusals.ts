// The action shapes the store cannot hold, each with the path and the words both the writer and the derivation
// refuse it by. One table, exercised on both paths, so a shape that slips past one of them while the other
// refuses it shows up. The edited step is the second of the root trajectory: one action, named by its second part.
import type { Action, Step } from "../../../src/atif/records.ts";
import { HARNESS_NAME } from "../../../src/harnesses/opencode/records.ts";

const STEP = `${HARNESS_NAME} refuses trajectories[0].steps[1]`;

/** One refusal: how to derive the offending step from a sound agent step, and the message both paths give. */
export interface Refusal {
  readonly name: string;
  readonly edit: (step: Step) => Step;
  readonly says: string;
}

function withActions(step: Step, edit: (action: Action) => Action): Step {
  return { ...step, actions: (step.actions ?? []).map(edit) };
}

/** The shapes refused by name on write and on derive; `step` is an agent step with at least one named action. */
export const ACTION_REFUSALS: readonly Refusal[] = [
  {
    name: "errored without error details",
    edit: (step) => withActions(step, (action) => ({ ...action, errored: true })),
    says: `${STEP}.actions[0].errored: the action is marked errored without error details`,
  },
  {
    name: "error details with errored false",
    edit: (step) =>
      withActions(step, (action) => ({
        ...action,
        errored: false,
        error: { code: "tool.execution", message: "boom" },
      })),
    says: `${STEP}.actions[0].errored: the action carries error details with errored false`,
  },
  {
    name: "a non-text result part",
    edit: (step) =>
      withActions(step, (action) => ({ ...action, output: [{ type: "data", data: { a: 1 } }] })),
    says: `${STEP}.actions[0].output[0].type: the store holds text results only, not a result part of type "data"`,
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
    says: `${STEP}.actions[0].output[0].type: the store holds text results only, not a result part of type "data"`,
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
    says: `${STEP}.actions[1]: it has no part in the step's content`,
  },
  {
    name: "a content part naming an action the step lacks",
    edit: (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "call_absent" }],
    }),
    says: `${STEP}.content[2].action_id: it names action call_absent, which the step does not carry`,
  },
];
