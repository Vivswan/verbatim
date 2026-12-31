// A container with no network, one backend per runtime so the pick and the pull settle each by its control: a
// docker whose daemon is down does not hide a podman that works.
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
// The image is never pulled by a run: it is fetched before the fence, by the profile build or the release gate, and
// a runtime without it is absent.
// The image is the container's root, so a plan is the tree bound at the claim and the program started there: the
// runtime makes the mount point in that root, and nothing of the host's tree stands at the claim's ancestors.

import { stringify } from "csv-stringify/sync";
import { execa, execaSync } from "execa";
import { rebased } from "../../../shared/fs.ts";
import { mountTable } from "../select/plan.ts";
import type { FailureKind, FenceBackend, FencedProgram, RootPlan } from "../select/records.ts";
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

interface Runtime {
  readonly tool: string;
  userFlags(): readonly string[];
}

const DOCKER: Runtime = {
  tool: "docker",
  userFlags: () => {
    const uid = process.getuid?.();
    const gid = process.getgid?.();

    return uid === undefined || gid === undefined ? [] : ["--user", `${uid}:${gid}`];
  },
};

const PODMAN: Runtime = {
  tool: "podman",
  userFlags: () => ["--userns=keep-id"],
};

// The order `auto`, `--fence container`, and the pull try the runtimes in.
const RUNTIMES: readonly Runtime[] = [DOCKER, PODMAN];

// A --mount value is one CSV record to the runtimes' readers, and a claim is a path the trajectory spells, so a
// field may hold a comma, a quote, or a line break: csv-stringify quotes such a field and doubles its quotes.
function bind(source: string, target: string, readOnly: boolean): readonly string[] {
  const fields = ["type=bind", `source=${source}`, `target=${target}`];
  if (readOnly) fields.push("readonly");

  return ["--mount", stringify([fields], { eof: false })];
}

// The program's cwd is the claim when it has a plan, which a configured path must not cover or sit under; the
// bundle is bound after the table, at its own path under the temp tree.
function bindFlags(program: FencedProgram): readonly string[] {
  const { mounts } = program;
  const claim =
    program.plan === undefined ? undefined : { at: program.cwd, tree: program.plan.tree };

  return [
    ...mountTable(mounts, claim).flatMap((mount) => bind(mount.from, mount.at, mount.readOnly)),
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

function placing(plan: RootPlan | undefined, cwd: string): readonly string[] {
  return plan === undefined ? [] : bind(plan.tree, cwd, false);
}

// A runtime is present when its `info` succeeds, the one reading the probe and the pull share. docker's client
// stands on PATH without its daemon on many hosts and exits 1 there. Its stderr can carry a local path, so the
// reason states the exit alone.
/** Why the pick refuses the runtime `tool`, or nothing when it does not: off PATH, or `<tool> info` non-zero. */
export function runtimeAbsent(tool: string): string | undefined {
  const absent = toolAbsent(tool);
  if (absent !== undefined) return absent;

  const info = execaSync(tool, ["info"], EXIT_CODE_ONLY);
  if (info.exitCode === 0) return undefined;

  return `${tool} info exited ${info.exitCode ?? "none"}`;
}

// The image must be in the runtime's store already: the fence pulls nothing, so a runtime that cannot show it is
// not tried. The reason states the fact alone with the exit code, as above.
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
      ...placing(program.plan, program.cwd),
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
 * Pull the image the container backends run, through the first runtime whose `info` succeeds, docker then podman,
 * the reading the probe settles a runtime by; what the fence never does, done before it by whatever fetches for a
 * fenced run.
 *
 * @throws {Error} no runtime is present, each named with its reason, or the pull exited non-zero
 */
export async function pullImage(notice: (line: string) => void): Promise<void> {
  const absences: string[] = [];
  for (const runtime of RUNTIMES) {
    const absent = runtimeAbsent(runtime.tool);
    if (absent !== undefined) {
      absences.push(absent);
      continue;
    }

    notice(`pulling ${CONTAINER_IMAGE} with ${runtime.tool}`);
    const pulled = await execa(runtime.tool, ["pull", CONTAINER_IMAGE], EXIT_CODE_ONLY);
    if (pulled.exitCode !== 0) {
      throw new Error(
        `${runtime.tool} pull ${CONTAINER_IMAGE} exited ${pulled.exitCode ?? "none"}`,
      );
    }

    return;
  }

  throw new Error(`no container runtime to pull ${CONTAINER_IMAGE} with: ${absences.join("; ")}`);
}
