// bubblewrap: a new network namespace with the filesystem bound through as it is, but for the entries made fresh:
// /dev, which bwrap remakes, and /tmp, covered with a tmpfs of the run's own, the trees the run needs under it
// bound back, so a harness spelling /tmp itself leaves nothing on the host. bwrap raises loopback inside the
// namespace itself. A container runtime that forbids the mount namespace bwrap needs fails the control with
// bwrap's own message, which the probe reports. A plan is rendered as flags in mount order: the tmpfs over the
// claim's entry, the trees bound back into it (a configured path read-only), the bundle read-only at its own path
// under the temp root, the tree at the claim; every mount point is made in a tmpfs or under the temp root, never
// elsewhere on this host, and the program is started from the bundle. `--cap-drop ALL` takes every capability from
// the program, a UID 0 caller's included, which bwrap would otherwise let it keep, so the cover stays.

import { uniq } from "es-toolkit";
import { rebased } from "../../../shared/fs.ts";
import { remadeTable, TEMP_ENTRY } from "../select/plan.ts";
import type {
  FailureKind,
  FenceBackend,
  FencedProgram,
  PlanMount,
  RootPlan,
} from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "bwrap";

function bound(mounts: readonly PlanMount[]): readonly string[] {
  return mounts.flatMap((mount) => [mount.readOnly ? "--ro-bind" : "--bind", mount.from, mount.at]);
}

function placing(plan: RootPlan, program: FencedProgram): readonly string[] {
  const { bundle } = program.mounts;

  return [
    ...bound(plan.rebind),
    "--ro-bind",
    bundle.from,
    bundle.at,
    "--bind",
    plan.tree,
    program.cwd,
  ];
}

function wrap(program: FencedProgram): readonly string[] {
  const { plan, mounts } = program;
  const script =
    plan === undefined
      ? program.script
      : rebased(program.script, mounts.bundle.from, mounts.bundle.at);
  // The claim's entry is covered first, the temp directory after it, once where the claim sits under it.
  const covered = plan === undefined ? [TEMP_ENTRY] : uniq([plan.entry, TEMP_ENTRY]);
  const rebound = plan === undefined ? bound(remadeTable(TOOL, mounts)) : placing(plan, program);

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
    ...covered.flatMap((entry) => ["--tmpfs", entry]),
    ...rebound,
    "--chdir",
    program.cwd,
    "--",
    ...hostCommand(script, program.args),
  ];
}

// How a control's exit reads under bwrap: bwrap exits 1 for a failure of its own setup, a namespace or a mount the
// kernel refused under these fixed flags, the one program it runs being the interpreter running verbatim; the
// control's own failures carry CONTROL_FAILED.
function exited(code: number): FailureKind {
  return code === 1 ? "refused" : "broken";
}

/** The bwrap backend. */
export const bwrap: FenceBackend = {
  name: "bwrap",
  tool: TOOL,
  absent: () => toolAbsent(TOOL),
  wrap,
  exited,
};
