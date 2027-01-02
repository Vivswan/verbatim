// The plug-in's own member of the writer's suite: a `run_command` result past the bytes agy keeps whole, which the
// writer stores as agy's preview with the whole text in the brain's file beside the conversation (GAPS
// `output-cut`). A build writes it, resumes it live, and derives it, so the derive's tool message is held to what
// agy replays from such a store; the preview itself is held to agy's own cut by the fenced e2e proof, since agy
// replays a stored text as it stands, cut or not.

import type { SuiteMembers } from "../../../profile/probe/suite/records.ts";
import { agentStep, document, toolAction, userStep } from "../../../profile/probe/suite/util.ts";

/** The member's name, under which the profile keeps its live request. */
export const LONG_OUTPUT_MEMBER = "long-output";

// The numbered lines `seq -w` printed, padded to the last number's width, enough of them to run past the limit
// whatever the notice's length (launch/suite.test.ts holds the member's result there).
const LINES = 3000;
const WIDTH = String(LINES).length;
const LISTING = Array.from({ length: LINES }, (_, line) => String(line + 1).padStart(WIDTH, "0"));

// The result text as agy's command tool spells one: the exit line, then the output, here `LINES` numbered lines.
const LONG_OUTPUT = `Command exited with code 0.\n\nCommand output:\n${LISTING.join("\n")}\n`;

/** The members, by name. */
export const suite: SuiteMembers = {
  [LONG_OUTPUT_MEMBER]: {
    trajectory: document("probe-long-output", [
      userStep("Number the lines of the listing."),
      agentStep("Numbering them.", [
        toolAction(
          "call-1",
          "run_command",
          {
            CommandLine: `seq -w 1 ${LINES}`,
            toolSummary: "number the lines",
            WaitMsBeforeAsync: 0,
          },
          LONG_OUTPUT,
        ),
      ]),
      agentStep("The listing is numbered."),
    ]),
    turn: { type: "user", text: "How many lines were there?" },
  },
};
