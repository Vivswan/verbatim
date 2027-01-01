// util-linux unshare: a user namespace owning a new network namespace, and no mount namespace unless a plan asks
// for one, so it works where a container runtime forbids bwrap. Loopback starts down in a new namespace and is
// raised with `ip` before the program runs; `--keep-caps` keeps the namespace's capabilities across that exec,
// which `--map-current-user` alone would drop.
//
// A plan opens the mount namespace too, with the host's propagation left as it is: the kernel makes the mounts of
// a namespace a user namespace owns slaves of the host's, so nothing made here reaches the host. The prelude binds
// the host's root at the scratch and enters it before any tmpfs, so every source it binds after that is read
// through the stage. A tmpfs covers the claim's entry, then one the host's /tmp, the run's own trees under them
// among the rebinds, so a harness spelling /tmp itself leaves nothing on the host; the bundle is the last of the
// counted triples, read-only at its own path under the temp root, and the program is started from it. A stage
// still reachable once the cwd has moved onto the claim is detached and removed, or the run stops; one under a
// covered entry (the temp root's own, under /tmp as a rule) is reachable by no path inside (umount addresses a
// mount by its path, the cwd's included, so it cannot be detached either) and stays attached unseen, its copy under
// the rebound root an empty directory the run leaves. Without a plan no mount namespace opens, and the temp
// variables alone point the harness at the sandbox's temp directory. The harness starts inside a nested user
// namespace that keeps the uid and loopback and holds no capability over these mounts, so it cannot lift the cover.

import { rebased } from "../../../shared/fs.ts";
import { TEMP_ENTRY } from "../select/plan.ts";
import {
  CONTROL_FAILED,
  type FailureKind,
  type FenceBackend,
  type FencedProgram,
  type RootPlan,
} from "../select/records.ts";
import { hostCommand, toolAbsent } from "../select/util.ts";

const TOOL = "unshare";
const LOOPBACK_TOOL = "ip";
const NAMESPACES = ["--user", "--map-current-user", "--keep-caps", "--net"];
const MOUNT_NAMESPACE = ["--mount", "--propagation", "unchanged"];
// Loopback raised, then the program; ip's failure is the control's own, never a refusal of the fence's.
const RAISE_LOOPBACK_THEN_EXEC = `ip link set lo up || exit ${CONTROL_FAILED}; exec "$0" "$@"`;
// The programs the prelude runs beyond sh's builtins, each looked up before any step, so a missing one exits 127
// by name and no mount is attempted without the means to undo it.
const PRELUDE_PROGRAMS = [
  "mkdir",
  "dirname",
  "rmdir",
  "mount",
  "umount",
  "mountpoint",
  "ip",
  "unshare",
];

/**
 * The prelude a plan runs: the entry, the tree, the claim, the scratch, the temp directory to cover (empty where the
 * entry is it), then the counted rebinds as source, path, and mode triples (`ro` or `rw`), each taken off the
 * front, then the program. While the mounts are made the programs are found through the stage, by PATH's
 * directories spelled relative to it: the tmpfs over /tmp hides a PATH directory under it (the unit launcher's
 * scratch bin) until its own rebind, and the host's PATH is back before the cwd moves onto the claim. A read-only
 * one is bound with
 * util-linux's `ro=recursive` (since 2.39, through the kernel's mount API), so a mount nested under the source is
 * read-only too, then remounted read-only plain: a util-linux before 2.39 skips the argument whole and the old
 * syscall ignores it, so the plain remount is what holds the top on every version. A mount point already standing
 * (a configured file under a tree bound before it) is left as it is, never truncated. Its exit names the step that
 * failed: 127 a program it could not find, 32 a mount the kernel refused (util-linux's mount failure, the one
 * status passed through), the nested unshare's own 1, and `CONTROL_FAILED` for anything else, a step of its own
 * included.
 */
export const PLACE_THEN_EXEC = [
  "entry=$1 tree=$2 at=$3 stage=$4 temp=$5 n=$6",
  "shift 6",
  `for p in ${PRELUDE_PROGRAMS.join(" ")}; do command -v "$p" >/dev/null || { echo "$p: not found" >&2; exit 127; }; done`,
  `mnt() { mount "$@" && return 0; [ "$?" -eq 32 ] && exit 32; exit ${CONTROL_FAILED}; }`,
  `mkdir -p "$stage" || exit ${CONTROL_FAILED}`,
  'mnt --rbind / "$stage"',
  `cd "$stage" || exit ${CONTROL_FAILED}`,
  'host=$PATH; staged=; IFS=:; for d in $PATH; do if [ -z "$staged" ]; then staged=.$d; else staged="$staged:.$d"; fi; done; unset IFS; PATH=$staged',
  'mnt -t tmpfs tmpfs "$entry"',
  '[ -z "$temp" ] || mnt -t tmpfs tmpfs "$temp"',
  "k=0",
  'while [ "$k" -lt "$n" ]; do',
  "  src=$1 dst=$2 mode=$3",
  "  shift 3",
  `  if [ -d ".$src" ]; then mkdir -p "$dst"; else mkdir -p "$(dirname "$dst")" && { [ -e "$dst" ] || : > "$dst"; }; fi || exit ${CONTROL_FAILED}`,
  '  if [ "$mode" = ro ]; then mnt --rbind -o ro=recursive ".$src" "$dst"; mnt -o remount,bind,ro "$dst"; else mnt --rbind ".$src" "$dst"; fi',
  "  k=$((k + 1))",
  "done",
  `mkdir -p "$at" || exit ${CONTROL_FAILED}`,
  'mnt --rbind ".$tree" "$at"',
  "PATH=$host",
  `cd "$at" || exit ${CONTROL_FAILED}`,
  'mountpoint -q "$stage"; m=$?',
  `if [ "$m" -eq 0 ]; then umount -l "$stage" && rmdir "$stage" || exit ${CONTROL_FAILED}; elif [ "$m" -ne 32 ]; then exit ${CONTROL_FAILED}; fi`,
  `ip link set lo up || exit ${CONTROL_FAILED}`,
  'exec unshare --user --map-current-user "$0" "$@"',
].join("\n");

function absent(): string | undefined {
  return toolAbsent(TOOL) ?? toolAbsent(LOOPBACK_TOOL);
}

function placing(plan: RootPlan, program: FencedProgram): readonly string[] {
  const { bundle } = program.mounts;
  const bound = [...plan.rebind, { ...bundle, readOnly: true }];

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
    plan.entry === TEMP_ENTRY ? "" : TEMP_ENTRY,
    String(bound.length),
    ...bound.flatMap((mount) => [mount.from, mount.at, mount.readOnly ? "ro" : "rw"]),
    rebased(program.script, bundle.from, bundle.at),
    ...program.args,
  ];
}

// How a control's exit reads under unshare: unshare's own failure, a namespace, a propagation, or a uid map the
// kernel refused, is 1, and util-linux's mount failure 32, the one status the prelude passes through; sh's 127 is
// a program it could not find, which the prelude names; every other failure, ip's and umount's included, is the
// prelude's or the control's own, CONTROL_FAILED.
function exited(code: number): FailureKind {
  if (code === 127) return "absent";
  if (code === 1 || code === 32) return "refused";

  return "broken";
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
  exited,
};
