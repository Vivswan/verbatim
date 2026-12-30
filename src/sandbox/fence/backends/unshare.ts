// util-linux unshare: a user namespace owning a new network namespace, and no mount namespace unless a plan asks
// for one, so it works where a container runtime forbids bwrap. Loopback starts down in a new namespace and is
// raised with `ip` before the program runs; `--keep-caps` keeps the namespace's capabilities across that exec,
// which `--map-current-user` alone would drop.
//
// A plan opens the mount namespace too, with the host's propagation left as it is: the kernel makes the mounts of
// a namespace a user namespace owns slaves of the host's, so nothing made here reaches the host. The prelude binds
// the host's root at the scratch and enters it before the tmpfs covers the claim's entry, so every source it binds
// after that is read through the stage. A stage still reachable once the cwd has moved onto the claim is detached
// and removed, or the run stops; one a claim under the temp root's own entry covered with the tmpfs is reachable by
// no path inside (umount addresses a mount by its path, the cwd's included, so it cannot be detached either) and
// stays attached unseen, its copy under the rebound root an empty directory the run leaves. The harness starts
// inside a nested user namespace that keeps the uid and loopback and holds no capability over these mounts, so it
// cannot lift the cover.

import type { FenceBackend, FencedProgram, RootPlan } from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "unshare";
const LOOPBACK_TOOL = "ip";
const NAMESPACES = ["--user", "--map-current-user", "--keep-caps", "--net"];
const MOUNT_NAMESPACE = ["--mount", "--propagation", "unchanged"];
const RAISE_LOOPBACK_THEN_EXEC = 'ip link set lo up && exec "$0" "$@"';

/** The prelude a plan runs: the entry, the tree, the claim, the scratch, then the counted rebinds as source and path pairs, each taken off the front, then the program. */
export const PLACE_THEN_EXEC = [
  "entry=$1 tree=$2 at=$3 stage=$4 n=$5",
  "shift 5",
  'mkdir -p "$stage" && mount --rbind / "$stage" && cd "$stage" && mount -t tmpfs tmpfs "$entry" || exit 1',
  "k=0",
  'while [ "$k" -lt "$n" ]; do',
  "  src=$1 dst=$2",
  "  shift 2",
  '  if [ -d ".$src" ]; then mkdir -p "$dst"; else mkdir -p "$(dirname "$dst")" && : > "$dst"; fi || exit 1',
  '  mount --rbind ".$src" "$dst" || exit 1',
  "  k=$((k + 1))",
  "done",
  'mkdir -p "$at" && mount --rbind ".$tree" "$at" && cd "$at" || exit 1',
  'if mountpoint -q "$stage"; then umount -l "$stage" && rmdir "$stage" || exit 1; fi',
  'ip link set lo up && exec unshare --user --map-current-user "$0" "$@"',
].join("\n");

function absent(): string | undefined {
  return toolAbsent(TOOL) ?? toolAbsent(LOOPBACK_TOOL);
}

function placing(plan: RootPlan, program: FencedProgram): readonly string[] {
  return [
    TOOL,
    ...NAMESPACES,
    ...MOUNT_NAMESPACE,
    "sh",
    "-c",
    PLACE_THEN_EXEC,
    process.execPath,
    plan.entry,
    plan.tree,
    program.cwd,
    plan.scratch,
    String(plan.rebind.length),
    ...plan.rebind.flatMap((rebind) => [rebind.from, rebind.at]),
    program.script,
    ...program.args,
  ];
}

function wrap(program: FencedProgram): readonly string[] {
  if (program.plan !== undefined) return placing(program.plan, program);

  return [
    TOOL,
    ...NAMESPACES,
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
