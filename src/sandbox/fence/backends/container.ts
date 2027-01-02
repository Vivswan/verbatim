// A container with no network, one backend per runtime so the pick settles each by its control: a docker whose
// daemon is down does not hide a podman that works.
//
// The program says what it must see (its `mounts`: the temp tree, the cache, the binary's own directories, each
// bound at its own path, read-only or read-write as asked; the launch's configured paths, each read-only at its
// spelling), bound as the plan's mount table orders them, so every path in the inner program's input holds inside
// and no two binds name one target.
//
// The bundle, the package root verbatim runs from, is bound read-only at its own path under the temp tree and the
// program is started from there, so the recorder it starts is inside too.
//
// Each runtime maps the host user its own way, so the files the run writes stay the host user's under a podman or a
// rootful docker without user namespace remapping; a rootless or remapping docker maps a numbered user into its
// subordinate range instead.
//
// The image is never pulled by a run: whatever fetches for a fenced run pulls it before the fence when the runtime's
// store lacks it, and a runtime without it is absent. The image is the container's root, so a plan is the workspace
// shown at the claim and the program started there: the runtime makes the mount point in that root, and nothing of
// the host's tree stands at the claim's ancestors.
//
// A caller's directory is shown through an overlay the daemon mounts as a local volume, since the runtime's own
// seccomp and capability set refuse every mount inside the container; its upper and work directory stand on this
// host under the plan's upper, made before the run and one upper per run, and the kernel makes the work directory
// root's with no permission bits, so the fence's own user cannot remove it: a root container bound to the upper
// removes both after the run.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "csv-stringify/sync";
import { execa, execaSync } from "execa";
import { messageOf } from "../../../shared/error.ts";
import { rebased } from "../../../shared/paths.ts";
import { firstLine } from "../../process/util.ts";
import { mountTable } from "../select/plan.ts";
import type {
  FailureKind,
  FenceBackend,
  FencedProgram,
  PlanWorkspace,
  RootPlan,
} from "../select/records.ts";
import { toolAbsent } from "../select/util.ts";

/** The image the container backends run, the full variant rather than slim: git must be inside for a harness's repository state to read as the host-side git slot does, and slim carries none; it must already be present, since the fence pulls nothing. */
export const CONTAINER_IMAGE = "node:24";

/** The directories the image's own programs sit in, its PATH; a host directory mounted over one would hide them, node among them. */
export const IMAGE_BIN_DIRS: ReadonlySet<string> = new Set([
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
]);

// What runs the script inside the image: the node its tag names.
const INTERPRETER = "node";

// A runtime command read by its exit code alone: nothing it prints is kept, and a non-zero exit is not thrown.
const EXIT_CODE_ONLY = { stdio: "ignore", reject: false } as const;
// A runtime command whose failure is read off its stderr, kept; a non-zero exit is not thrown.
const STDERR_KEPT = { stdio: ["ignore", "ignore", "pipe"], reject: false } as const;
// Under a plan's upper directory: where the daemon keeps the written files, and the kernel its work directory.
const UPPER_DIRS = { upper: "upper", work: "work" } as const;
// The overlay's own index directory would be root's too and is nothing the run needs.
const OVERLAY_OPTIONS = "index=off";
// The removal a root container runs over the upper; the image's coreutils.
const REMOVE = ["rm", "-rf"];

/** One container runtime: its tool, how the run's user is mapped, and how a volume is told to take nothing of the image at its target (docker's mount option; podman's local driver option). */
interface Runtime {
  readonly tool: string;
  readonly volumeFlags: readonly string[];
  userFlags(): readonly string[];
}

/** A plan's layered workspace: the lower, and the upper its two directories are made under. */
type Layered = Extract<PlanWorkspace, { kind: "overlay" }>;

const DOCKER: Runtime = {
  tool: "docker",
  volumeFlags: ["volume-nocopy"],
  userFlags: () => {
    const uid = process.getuid?.();
    const gid = process.getgid?.();

    return uid === undefined || gid === undefined ? [] : ["--user", `${uid}:${gid}`];
  },
};

const PODMAN: Runtime = {
  tool: "podman",
  volumeFlags: ["volume-opt=nocopy=true"],
  userFlags: () => ["--userns=keep-id"],
};

// The order `auto`, `--fence container`, and the fetch try the runtimes in.
const RUNTIMES: readonly Runtime[] = [DOCKER, PODMAN];

// A --mount value is one CSV record to the runtimes' readers, and a claim is a path the trajectory spells, so a
// field may hold a comma, a quote, or a line break: csv-stringify quotes such a field and doubles its quotes.
function bind(source: string, target: string, readOnly: boolean): readonly string[] {
  const fields = ["type=bind", `source=${source}`, `target=${target}`];
  if (readOnly) fields.push("readonly");

  return ["--mount", stringify([fields], { eof: false })];
}

// The table is the plan's own rebinds when the run has a plan (an image makes its whole root fresh, so every mount
// of the table is a rebind, a layered lower's read-only bind over its own path included), else the mount table of
// the program's mounts; the bundle is bound after it, at its own path under the temp tree.
function bindFlags(program: FencedProgram): readonly string[] {
  const { mounts, plan } = program;
  const table = plan === undefined ? mountTable(mounts) : plan.rebind;

  return [
    ...table.flatMap((mount) => bind(mount.from, mount.at, mount.readOnly)),
    ...bind(mounts.bundle.from, mounts.bundle.at, true),
  ];
}

// The caller's SHELL reaches the harness as under the other fences (the caller's account arrives in the input file);
// the image's own PATH and temp directory stay. `--env NAME=value` overrides a variable the image defines; the flag
// left out leaves the image's own standing.
function shellFlags(): readonly string[] {
  const shell = process.env.SHELL;

  return shell === undefined ? [] : ["--env", `SHELL=${shell}`];
}

// The paths the overlay's option string spells, in its order: the lower, the upper and the work directory under the
// plan's upper.
function optionPaths(workspace: Layered): readonly [lower: string, upper: string, work: string] {
  return [
    workspace.lower,
    join(workspace.upper, UPPER_DIRS.upper),
    join(workspace.upper, UPPER_DIRS.work),
  ];
}

// A path in the overlay's mount options as the kernel reads them: a colon separates lower directories and a comma
// the options, and a backslash escapes either, so each of the three is escaped.
function escaped(path: string): string {
  return path.replace(/[\\:,]/g, (char) => `\\${char}`);
}

// A caller's directory as the daemon's local volume of type overlay at the claim: the lower read-only under the
// written files and the work directory on this host, as one CSV field to the runtime's reader, and anonymous, so it
// goes with the container. The runtime copies what the image holds at the target into a new volume unless told
// not to, which would put the image's files above the lower at a claim the image populates.
function layered(runtime: Runtime, workspace: Layered, target: string): readonly string[] {
  const [lower, upper, work] = optionPaths(workspace).map(escaped);
  const options = [
    `lowerdir=${lower}`,
    `upperdir=${upper}`,
    `workdir=${work}`,
    OVERLAY_OPTIONS,
  ].join(",");
  const fields = [
    "type=volume",
    `target=${target}`,
    "volume-driver=local",
    ...runtime.volumeFlags,
    "volume-opt=type=overlay",
    "volume-opt=device=overlay",
    `volume-opt=o=${options}`,
  ];

  return ["--mount", stringify([fields], { eof: false })];
}

function shown(runtime: Runtime, workspace: PlanWorkspace, cwd: string): readonly string[] {
  if (workspace.kind === "bind") return bind(workspace.tree, cwd, false);

  return layered(runtime, workspace, cwd);
}

function placing(runtime: Runtime, plan: RootPlan | undefined, cwd: string): readonly string[] {
  return plan === undefined ? [] : shown(runtime, plan.workspace, cwd);
}

// The overlay's upper and work directories made under the plan's upper, which the daemon needs standing before it
// mounts; nothing for a plan that binds.
function prepare(plan: RootPlan): void {
  if (plan.workspace.kind !== "overlay") return;

  for (const name of Object.values(UPPER_DIRS)) {
    mkdirSync(join(plan.workspace.upper, name), { recursive: true });
  }
}

// What a run's overlay left under the plan's upper, removed as root inside the image, since the kernel made the
// work directory root's; a failure is named with the runtime's words, since the temp root's removal would then
// fail on it.
function release(runtime: Runtime, plan: RootPlan): void {
  if (plan.workspace.kind !== "overlay") return;

  const { upper } = plan.workspace;
  const argv = [
    "run",
    "--rm",
    "--pull=never",
    "--network",
    "none",
    ...bind(upper, upper, false),
    CONTAINER_IMAGE,
    ...REMOVE,
    ...Object.values(UPPER_DIRS).map((name) => join(upper, name)),
  ];
  const removed = execaSync(runtime.tool, argv, STDERR_KEPT);
  if (removed.exitCode === 0) return;

  // A runtime that could not start has no exit and no stderr: its failure is the spawn's own message.
  const exit = removed.exitCode === undefined ? "" : ` (exit ${removed.exitCode})`;
  const detail = firstLine(removed.stderr || messageOf(removed));
  throw new Error(
    `${runtime.tool} could not remove the overlay's upper under ${upper}${exit}${detail === "" ? "" : `: ${detail}`}`,
  );
}

// A runtime is present when its `info` succeeds, the one reading the probe and the fetch share; any non-zero exit
// reads as absent, since the runtimes document no number for it (docker's client stands on PATH without its daemon
// on many hosts and exits 1 there). Its stderr can carry a local path, so the reason states the exit alone.
/** Why the pick refuses the runtime `tool`, or nothing when it does not: off PATH, or `<tool> info` non-zero. */
export function runtimeAbsent(tool: string): string | undefined {
  const absent = toolAbsent(tool);
  if (absent !== undefined) return absent;

  const info = execaSync(tool, ["info"], EXIT_CODE_ONLY);
  if (info.exitCode === 0) return undefined;

  return `${tool} info exited ${info.exitCode ?? "none"}`;
}

// The image must be in the runtime's store already: the fence pulls nothing, so a runtime that cannot show it is
// not tried, and the fetch pulls. Any non-zero exit reads as lacking, since the runtimes document no number for
// it; the reason states the fact alone with the exit code, as above.
function imageAbsent(tool: string): string | undefined {
  const inspected = execaSync(tool, ["image", "inspect", CONTAINER_IMAGE], EXIT_CODE_ONLY);
  if (inspected.exitCode === 0) return undefined;

  return `image ${CONTAINER_IMAGE} not inspectable under ${tool} (exit ${inspected.exitCode ?? "none"})`;
}

// How a control's exit reads under a runtime: its 127 is the image lacking the interpreter; its 125, the runtime's
// own error, and 126 are nothing the kernel refused the control, so they are a defect to investigate.
function exited(code: number): FailureKind {
  return code === 127 ? "absent" : "broken";
}

function backendOn(runtime: Runtime): FenceBackend {
  return {
    name: "container",
    tool: runtime.tool,
    absent: () => runtimeAbsent(runtime.tool) ?? imageAbsent(runtime.tool),
    exited,
    prepare,
    release: (plan: RootPlan) => release(runtime, plan),
    wrap: (program: FencedProgram) => [
      runtime.tool,
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      ...runtime.userFlags(),
      ...shellFlags(),
      "--workdir",
      program.cwd,
      ...bindFlags(program),
      ...placing(runtime, program.plan, program.cwd),
      CONTAINER_IMAGE,
      INTERPRETER,
      rebased(program.script, program.mounts.bundle.from, program.mounts.bundle.at),
      ...program.args,
    ],
  };
}

/** The container backends, docker then podman; `auto` and `--fence container` try them in this order. */
export const containers: readonly FenceBackend[] = RUNTIMES.map(backendOn);

/**
 * The image the container backends run, in the store of the first runtime whose `info` succeeds, docker then
 * podman, the reading the probe settles a runtime by: used as it stands when `image inspect` shows it, pulled once
 * when it does not; what the fence never does, done before it by whatever fetches for a fenced run.
 *
 * @throws {Error} no runtime is present, each named with its reason, or the pull exited non-zero
 */
export async function fetchImage(notice: (line: string) => void): Promise<void> {
  const absences: string[] = [];
  for (const runtime of RUNTIMES) {
    const absent = runtimeAbsent(runtime.tool);
    if (absent !== undefined) {
      absences.push(absent);
      continue;
    }

    if (imageAbsent(runtime.tool) === undefined) return;

    notice(`pulling ${CONTAINER_IMAGE} with ${runtime.tool}`);
    const pulled = await execa(runtime.tool, ["pull", CONTAINER_IMAGE], EXIT_CODE_ONLY);
    if (pulled.exitCode !== 0) {
      throw new Error(
        `${runtime.tool} pull ${CONTAINER_IMAGE} exited ${pulled.exitCode ?? "none"}`,
      );
    }

    return;
  }

  throw new Error(`no container runtime to fetch ${CONTAINER_IMAGE} with: ${absences.join("; ")}`);
}
