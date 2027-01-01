// No fence: the program runs on this host as it is, with the same temp home and quiet switches the fences give
// it and the real network reachable. The notice is printed by the pick that lands here, once per run. It binds
// nothing, so it shows no tree at another path; a plan handed to it is a caller's defect, refused loudly.

import type { FenceBackend, FencedProgram } from "../select/records.ts";
import { hostCommand } from "../select/util.ts";

/** What the user sees when a run goes unfenced. */
export const NONE_NOTICE = "fence: none; the run can reach the real network";

/** Why none shows no tree at a claim. */
export const NONE_UNPLACED = "the none fence runs in the host's tree as it is";

function wrap(program: FencedProgram): readonly string[] {
  if (program.plan !== undefined) throw new Error("the none fence places nothing");

  return hostCommand(program.script, program.args);
}

/** The backend that fences nothing; its tool is the interpreter running verbatim, and no control is run under it, so no exit is ever read. */
export const none: FenceBackend = {
  name: "none",
  tool: process.execPath,
  absent: () => undefined,
  wrap,
  exited: () => "broken",
  prepare: () => {},
  release: () => {},
};
