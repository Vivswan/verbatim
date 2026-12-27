// The smallest session: one exchange, so the next turn is the second user turn with nothing else around it.
import type { SuiteTrajectory } from "./records.ts";
import { agentStep, document, userStep } from "./util.ts";

/** One user turn and one model reply. */
export const FRESH: SuiteTrajectory = {
  name: "fresh",
  trajectory: document("probe-fresh", [userStep("Say hello."), agentStep("Hello.")]),
  turn: { type: "user", text: "Say it again." },
};
