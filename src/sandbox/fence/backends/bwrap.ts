// bubblewrap: a new network namespace with the filesystem bound through as it is. bwrap raises loopback inside
// the namespace itself. A container runtime that forbids the mount namespace bwrap needs fails the control with
// bwrap's own message, which the probe reports.

import type { FenceBackend, FencedProgram } from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "bwrap";

function wrap(program: FencedProgram): readonly string[] {
  return [
    TOOL,
    "--unshare-net",
    "--die-with-parent",
    "--bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--",
    ...hostCommand(program.script, program.args),
  ];
}

/** The bwrap backend. */
export const bwrap: FenceBackend = {
  name: "bwrap",
  tool: TOOL,
  absent: () => toolAbsent(TOOL),
  wrap,
};
