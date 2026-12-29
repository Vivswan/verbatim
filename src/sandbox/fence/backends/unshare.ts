// util-linux unshare: a user namespace owning a new network namespace, no mount namespace, so it works where a
// container runtime forbids bwrap. Loopback starts down in a new namespace and is raised with `ip` before the
// program runs; `--keep-caps` keeps the namespace's capabilities across that exec, which `--map-current-user`
// alone would drop.

import type { FenceBackend, FencedProgram } from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "unshare";
const LOOPBACK_TOOL = "ip";
const RAISE_LOOPBACK_THEN_EXEC = 'ip link set lo up && exec "$0" "$@"';

function absent(): string | undefined {
  return toolAbsent(TOOL) ?? toolAbsent(LOOPBACK_TOOL);
}

function wrap(program: FencedProgram): readonly string[] {
  return [
    TOOL,
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "sh",
    "-c",
    RAISE_LOOPBACK_THEN_EXEC,
    ...hostCommand(program.script, program.args),
  ];
}

/** The unshare backend. */
export const unshare: FenceBackend = {
  name: "unshare",
  tool: TOOL,
  absent,
  wrap,
};
