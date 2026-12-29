// No fence: the program runs on this host as it is, with the same temp home and quiet switches the fences give
// it and the real network reachable. The notice is printed by the pick that lands here, once per run.

import type { FenceBackend, FencedProgram } from "../select/records.ts";
import { hostCommand } from "../select/util.ts";

/** What the user sees when a run goes unfenced. */
export const NONE_NOTICE = "isolate: no fence; the run can reach the real network";

function wrap(program: FencedProgram): readonly string[] {
  return hostCommand(program.script, program.args);
}

/** The backend that fences nothing; its tool is the interpreter running verbatim. */
export const none: FenceBackend = {
  name: "none",
  tool: process.execPath,
  absent: () => undefined,
  wrap,
};
