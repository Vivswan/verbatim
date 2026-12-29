// The long history: a file read, a shell command, a file edit, a failing tool, and a two-tool turn, so every tool
// result shape the writer must reproduce is in one session.
import type { Step } from "../../../atif/document/records.ts";
import type { SuiteTrajectory } from "./records.ts";
import { agentStep, document, toolAction, userStep } from "./util.ts";

/** The steps of the long history, shared with the trajectory that compacts them. */
export const LONG_STEPS: readonly Step[] = [
  userStep("Look at the notes and tidy them."),
  agentStep("Reading the notes.", [
    toolAction("call-1", "read_file", { path: "notes.txt" }, "alpha\nbeta\n"),
  ]),
  agentStep("Listing the workspace.", [
    toolAction("call-2", "run_shell", { command: "ls" }, "notes.txt\n"),
  ]),
  agentStep("Tidying.", [
    toolAction(
      "call-3",
      "edit_file",
      { path: "notes.txt", old: "beta", new: "beta\ngamma" },
      "edited notes.txt",
    ),
  ]),
  agentStep("Checking the draft.", [
    toolAction("call-4", "read_file", { path: "draft.txt" }, "No such file: draft.txt", {
      code: "ENOENT",
      message: "No such file: draft.txt",
    }),
  ]),
  agentStep("Two checks at once.", [
    toolAction("call-5", "read_file", { path: "notes.txt" }, "alpha\nbeta\ngamma\n"),
    toolAction("call-6", "run_shell", { command: "wc -l notes.txt" }, "3 notes.txt\n"),
  ]),
  agentStep("The notes are tidy."),
];

/** The long history. */
export const LONG: SuiteTrajectory = {
  name: "long",
  trajectory: document("probe-long", LONG_STEPS),
  turn: { type: "user", text: "Now summarize them." },
};
