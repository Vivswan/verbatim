// bubblewrap: a new network namespace with the filesystem bound through as it is. bwrap raises loopback inside
// the namespace itself. A container runtime that forbids the mount namespace bwrap needs fails the control with
// bwrap's own message, which the probe reports. A plan is rendered as flags in mount order: the tmpfs over the
// claim's entry, the needed trees bound back into it, the tree at the claim; every mount point is made in the
// tmpfs, never on this host. `--cap-drop ALL` takes every capability from the program, a UID 0 caller's included,
// which bwrap would otherwise let it keep, so the cover stays.

import type { FenceBackend, FencedProgram, RootPlan } from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "bwrap";

function placing(plan: RootPlan, cwd: string): readonly string[] {
  return [
    "--tmpfs",
    plan.entry,
    ...plan.rebind.flatMap((rebind) => ["--bind", rebind.from, rebind.at]),
    "--bind",
    plan.tree,
    cwd,
  ];
}

function wrap(program: FencedProgram): readonly string[] {
  return [
    TOOL,
    "--unshare-net",
    "--die-with-parent",
    "--cap-drop",
    "ALL",
    "--bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    ...(program.plan === undefined ? [] : placing(program.plan, program.cwd)),
    "--chdir",
    program.cwd,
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
