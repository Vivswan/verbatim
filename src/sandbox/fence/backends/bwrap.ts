// bubblewrap: a new network namespace with the filesystem bound through as it is. bwrap raises loopback inside
// the namespace itself. A container runtime that forbids the mount namespace bwrap needs fails the control with
// bwrap's own message, which the probe reports. A plan is rendered as flags in mount order: the tmpfs over the
// claim's entry, the trees bound back into it (a configured path read-only), the bundle read-only at its own path
// under the temp root, the tree at the claim; every mount point is made in the tmpfs or under the temp root, never
// elsewhere on this host, and the program is started from the bundle. `--cap-drop ALL` takes every capability from
// the program, a UID 0 caller's included, which bwrap would otherwise let it keep, so the cover stays.

import { rebased } from "../../../shared/fs.ts";
import { remadeTable } from "../select/plan.ts";
import type { FailureKind, FenceBackend, FencedProgram, RootPlan } from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "bwrap";

function placing(plan: RootPlan, program: FencedProgram): readonly string[] {
  const { bundle } = program.mounts;

  return [
    "--tmpfs",
    plan.entry,
    ...plan.rebind.flatMap((mount) => [
      mount.readOnly ? "--ro-bind" : "--bind",
      mount.from,
      mount.at,
    ]),
    "--ro-bind",
    bundle.from,
    bundle.at,
    "--bind",
    plan.tree,
    program.cwd,
  ];
}

// With no plan the host's tree stands as it is but for the fresh /dev, so a configured path under it is bound there.
function remade(program: FencedProgram): readonly string[] {
  return remadeTable(TOOL, program.mounts.configured).flatMap((mount) => [
    "--ro-bind",
    mount.from,
    mount.at,
  ]);
}

function wrap(program: FencedProgram): readonly string[] {
  const { plan, mounts } = program;
  const script =
    plan === undefined
      ? program.script
      : rebased(program.script, mounts.bundle.from, mounts.bundle.at);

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
    ...(plan === undefined ? remade(program) : placing(plan, program)),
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
