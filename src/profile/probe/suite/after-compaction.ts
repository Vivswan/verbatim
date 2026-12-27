// The long history after the harness compacted it, with one exchange on the summary, so the next turn's request
// is built on a compaction boundary.
import { LONG_STEPS } from "./long.ts";
import type { SuiteTrajectory } from "./records.ts";
import { agentStep, compactionStep, document, userStep } from "./util.ts";

const SUMMARY =
  "Summary: the user asked for the notes to be tidied; the agent read, edited, and checked them.";

/** The long history, compacted, then continued once. */
export const AFTER_COMPACTION: SuiteTrajectory = {
  name: "after-compaction",
  trajectory: document("probe-after-compaction", [
    ...LONG_STEPS,
    compactionStep(SUMMARY, 700),
    userStep("Continue."),
    agentStep("Continuing from the summary."),
  ]),
  turn: { type: "user", text: "What changed?" },
};
