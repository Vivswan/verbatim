// A tool result that is an image, carried inline as a data URI, so the image part of a tool result is in the budget.
import type { SuiteTrajectory } from "./records.ts";
import { agentStep, document, toolAction, userStep } from "./util.ts";

const DOT_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** A read whose result is a one-pixel image. */
export const WITH_IMAGE: SuiteTrajectory = {
  name: "with-image",
  trajectory: document("probe-with-image", [
    userStep("What is in dot.png?"),
    agentStep("Looking at it.", [
      toolAction("call-1", "read_file", { path: "dot.png" }, [
        { type: "image", source: { uri: DOT_PNG, media_type: "image/png" } },
      ]),
    ]),
    agentStep("A single dot."),
  ]),
  turn: { type: "user", text: "Describe its color." },
};
