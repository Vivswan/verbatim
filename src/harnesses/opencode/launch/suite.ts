// This harness's own members of the writer's suite: a history whose tool results run past the store's output limits
// (gaps/opencode.md `tool-output`), a failing shell command's past the line limit (the shell tool's own form, the
// exit notice its own item) and a read's past the byte limit (the form every other tool's result takes) beside a
// short one, so a build writes them through the plug-in, resumes the session live and derives the turn, and the
// three forms the writer stores are held to the harness's own replay of them. The sizes follow the limits measured
// at 2.7.0: 2000 lines, 50 KiB.
import type { SuiteMembers } from "../../../profile/probe/suite/records.ts";
import { agentStep, document, toolAction, userStep } from "../../../profile/probe/suite/util.ts";

const LONG_LINES = 2100;
const WIDE_BYTES = 60_000;

/** The log as a shell command prints it: one number per line, a newline after the last. */
const LONG_OUTPUT = `${Array.from({ length: LONG_LINES }, (_, index) => String(index + 1)).join("\n")}\n`;

/** One line past the byte limit, as a read of a minified file gives it. */
const WIDE_OUTPUT = `wide ${"x".repeat(WIDE_BYTES)}\n`;

/** The members, by name. */
export const SUITE: SuiteMembers = {
  "long-output": {
    trajectory: document("probe-long-output", [
      userStep("Show me the build log and the bundle."),
      agentStep("Printing the log.", [
        toolAction("call-1", "shell", { command: `seq 1 ${LONG_LINES}; exit 1` }, [
          { type: "text", text: LONG_OUTPUT },
          { type: "text", text: "Exit code: 1" },
        ]),
      ]),
      agentStep("Reading the bundle.", [
        toolAction("call-2", "read_file", { path: "bundle.min.js" }, WIDE_OUTPUT),
      ]),
      agentStep("Checking the count.", [
        toolAction("call-3", "shell", { command: "wc -l log.txt" }, `${LONG_LINES} log.txt\n`),
      ]),
      agentStep("The log has every line and the bundle is one long line."),
    ]),
    turn: { type: "user", text: "How many lines did the log have?" },
  },
};
