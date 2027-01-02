// util-linux unshare: a user namespace owning a new network namespace, and no mount namespace unless a plan asks
// for one, so it works where a container runtime forbids bwrap. Loopback starts down in a new namespace and is
// raised with `ip` before the program runs; `--keep-caps` keeps the namespace's capabilities across that exec,
// which `--map-current-user` alone would drop.
//
// A plan opens the mount namespace too, with the host's propagation left as it is: the kernel makes the mounts of
// a namespace a user namespace owns slaves of the host's, so nothing made here reaches the host. The prelude
// (`PLACE_THEN_EXEC`) stages the host's root, covers the claim's entry and the host's /tmp (the run's own trees
// under them among the rebinds, so a harness spelling /tmp itself leaves nothing on the host), binds the trees
// back, shows the workspace at the claim, moves onto it and lets the stage go, each step's own constraint stated
// beside it below; the bundle is the last of its counted triples, read-only at its own path under the temp root,
// and the program is started from it, inside a nested user namespace that keeps the uid and loopback and holds no
// capability over these mounts, so it cannot lift them. Without a plan no mount namespace opens, and the temp
// variables alone point the harness at the sandbox's temp directory.

import { rebased } from "../../../shared/paths.ts";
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
const PRELUDE_PROGRAMS = ["mkdir", "dirname", "rmdir", "mount", "umount", "ip", "unshare"];
// The overlay's directories under the tmpfs the prelude mounts at the plan's upper.
const OVERLAY_LOWER = "lower";
const OVERLAY_UPPER = "upper";
const OVERLAY_WORK = "work";

// The prelude's steps, each a run of sh lines; the cwd and the PATH each runs under are stated above it.

// The arguments taken off the front, and every program looked up before any step, so a missing one exits 127 by
// name and no mount is attempted without the means to undo it. The cwd is the caller's, PATH the host's.
const PRELUDE_LOOKUP = [
  "entry=$1 shown=$2 tree=$3 at=$4 stage=$5 upper=$6 temp=$7 n=$8",
  "shift 8",
  `for p in ${PRELUDE_PROGRAMS.join(" ")}; do command -v "$p" >/dev/null || { echo "$p: not found" >&2; exit 127; }; done`,
  `mnt() { mount "$@" && return 0; [ "$?" -eq 32 ] && exit 32; exit ${CONTROL_FAILED}; }`,
];
// The host's root bound at the stage and entered. From here, while the stage is the cwd, PATH is the host's PATH
// made relative to it, so the prelude's own programs are read through the staged root whatever the covers below
// hide (measured: a PATH of one directory under the claim's entry lost mkdir to the entry's cover before its
// rebind; the tmpfs over /tmp hides a PATH directory under it, the unit launcher's scratch bin, until its own
// rebind). The entries are split on the colon with pathname expansion off, so a glob in one stays a glob, and a
// relative entry is dropped: it names a directory by the caller's cwd, which the stage is not.
const PRELUDE_STAGE = [
  `mkdir -p "$stage" || exit ${CONTROL_FAILED}`,
  'mnt --rbind / "$stage"',
  `cd "$stage" || exit ${CONTROL_FAILED}`,
  "host_path=$PATH host_ifs=$IFS staged=",
  'set -f; IFS=:; for d in $PATH; do case "$d" in /*) if [ -z "$staged" ]; then staged=".$d"; else staged="$staged:.$d"; fi;; esac; done; IFS=$host_ifs; set +f',
  "PATH=$staged",
];
// The tmpfs over the claim's entry, then one over the host's /tmp (none where the entry is it), then the counted
// rebinds, each source read through the stage (`.$src`) and bound at its own path (a layered lower's read-only bind
// over its own path included, so no cover below breaks its source; the run's own trees under /tmp among them). A
// read-only one is bound with util-linux's `ro=recursive` (since 2.39, through the kernel's mount API),
// so a mount nested under the source is read-only too, then remounted read-only plain: a util-linux before 2.39
// skips the argument whole and the old syscall ignores it, so the plain remount holds the top on every version. A
// mount point already standing (a configured file under a tree bound before it) is left as it is, never truncated.
// The cwd is the stage.
const PRELUDE_REBINDS = [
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
];
// The workspace shown at the claim: a bound tree rebound there from the stage; a layered one as an overlay whose
// tmpfs at the plan's upper under the stage holds the lower rebound read-only (through the stage, while that is the
// cwd, since a claim under the temp directory's entry has covered the stage's absolute path), the upper and the
// work directory under fixed names, the overlay mounted from inside that tmpfs (a physical cd, since the shell's
// logical one would walk the covered path) with the options naming the three relative, so no path enters them (a
// colon or a comma there is a separator); `userxattr` keeps the whiteouts a removal needs in a namespace that owns
// no trusted attributes, as every measured configuration needed it (the kernel's page calls it useful, not
// required). The cwd is the stage, then the upper's tmpfs for the overlay mount, where the stage is no longer the
// cwd and PATH is the host's again (the rebinds stand by then, so its directories are reachable).
const PRELUDE_SHOW = [
  `mkdir -p "$at" || exit ${CONTROL_FAILED}`,
  'if [ "$shown" = overlay ]; then',
  `  mkdir -p ".$upper" || exit ${CONTROL_FAILED}`,
  '  mnt -t tmpfs tmpfs ".$upper"',
  `  mkdir ".$upper/${OVERLAY_LOWER}" ".$upper/${OVERLAY_UPPER}" ".$upper/${OVERLAY_WORK}" || exit ${CONTROL_FAILED}`,
  `  mnt --rbind -o ro ".$tree" ".$upper/${OVERLAY_LOWER}"`,
  `  cd -P ".$upper" || exit ${CONTROL_FAILED}`,
  "  PATH=$host_path",
  `  mnt -t overlay overlay -o lowerdir=${OVERLAY_LOWER},upperdir=${OVERLAY_UPPER},workdir=${OVERLAY_WORK},userxattr "$at"`,
  "else",
  '  mnt --rbind ".$tree" "$at"',
  "fi",
];
// The cwd moves onto the claim with the host's PATH, and the stage goes: detached and removed when it stands outside
// every covered entry, left attached unseen when a cover hides it (the claim's entry, or the temp directory's,
// under which the scratch sits as a rule), its path then an empty directory in the rebound root which no umount
// reaches (util-linux's mountpoint would still read it as a mount point off the mount table's target string, so
// the plan's geometry decides, not a probe); the stage's detach takes the overlay's tmpfs out of every path's
// reach while the overlay holds it.
const PRELUDE_LEAVE = [
  "PATH=$host_path",
  `cd "$at" || exit ${CONTROL_FAILED}`,
  'hidden=; case "$stage" in "$entry"/*) hidden=1;; esac; [ -z "$temp" ] || case "$stage" in "$temp"/*) hidden=1;; esac',
  `if [ -z "$hidden" ]; then umount -l "$stage" && rmdir "$stage" || exit ${CONTROL_FAILED}; fi`,
];
// Loopback raised, then the program under a nested user namespace that holds no capability over these mounts.
const PRELUDE_RUN = [
  `ip link set lo up || exit ${CONTROL_FAILED}`,
  'exec unshare --user --map-current-user "$0" "$@"',
];

/**
 * The prelude a plan runs, the steps above in order. Its arguments: the entry, how the workspace is shown (`bind`
 * or `overlay`), its directory on this host, the claim, the scratch, the plan's upper, the temp directory to cover
 * (empty where the entry is it), then the counted rebinds as source, path, and mode triples (`ro` or `rw`), each
 * taken off the front, then the program. Its exit names the
 * step that failed: 127 a program it could not find, 32 a mount the kernel refused (util-linux's mount failure, the
 * one status passed through), the nested unshare's own 1, and `CONTROL_FAILED` for anything else, a step of its
 * own included.
 */
export const PLACE_THEN_EXEC = [
  ...PRELUDE_LOOKUP,
  ...PRELUDE_STAGE,
  ...PRELUDE_REBINDS,
  ...PRELUDE_SHOW,
  ...PRELUDE_LEAVE,
  ...PRELUDE_RUN,
].join("\n");

function absent(): string | undefined {
  return toolAbsent(TOOL) ?? toolAbsent(LOOPBACK_TOOL);
}

// The plan's workspace as the prelude's three arguments: how it is shown, its directory on this host, and the
// plan's upper, which a bind leaves unused (the scratch stands in).
function shownArguments(plan: RootPlan): readonly [shown: string, tree: string, upper: string] {
  const { workspace } = plan;
  if (workspace.kind === "bind") return [workspace.kind, workspace.tree, plan.scratch];

  return [workspace.kind, workspace.lower, workspace.upper];
}

function placing(plan: RootPlan, program: FencedProgram): readonly string[] {
  const { bundle } = program.mounts;
  const bound = [...plan.rebind, { ...bundle, readOnly: true }];
  const [shown, tree, upper] = shownArguments(plan);

  return [
    TOOL,
    ...NAMESPACES,
    ...MOUNT_NAMESPACE,
    "sh",
    "-c",
    PLACE_THEN_EXEC,
    process.execPath,
    plan.entry,
    shown,
    tree,
    program.cwd,
    plan.scratch,
    upper,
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
  prepare: () => {},
  release: () => {},
};
