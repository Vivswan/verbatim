// A container with no network, one backend per runtime so the pick settles each by its control: a docker whose
// daemon is down does not hide a podman that works. verbatim itself runs inside, from the package root mounted
// read-only at its own path, so the recorder it starts is inside too; the temp tree and the cache are mounted
// read-write at their own paths, so every path in the inner program's input holds inside. Each runtime maps the
// host user its own way, so the files the run writes stay the host user's. The image is never pulled by a run: it
// is fetched before the fence, by the profile's prefetch or the end-to-end job, and a runtime without it is absent.

import { execa, execaSync } from "execa";
import type { FenceBackend, FencedProgram, FenceMounts } from "../select/records.ts";
import { toolAbsent } from "../select/util.ts";

/** The image the container backends run; it must already be present, since the fence pulls nothing. */
export const CONTAINER_IMAGE = "node:24-slim";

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

function bindFlags(mounts: FenceMounts): readonly string[] {
  const bind = (path: string, readOnly: boolean): readonly string[] => [
    "--mount",
    `type=bind,source=${path},target=${path}${readOnly ? ",readonly" : ""}`,
  ];

  return [
    ...mounts.writable.flatMap((path) => bind(path, false)),
    ...mounts.readOnly.flatMap((path) => bind(path, true)),
  ];
}

// The image must be in the runtime's store already: the fence pulls nothing, so a runtime that cannot show it is
// not tried. A failed inspection does not tell a missing image from a stopped daemon, and its stderr can carry a
// local path, so the reason states the fact alone with the exit code.
function imageAbsent(tool: string): string | undefined {
  const inspected = execaSync(tool, ["image", "inspect", CONTAINER_IMAGE], EXIT_CODE_ONLY);
  if (inspected.exitCode === 0) return undefined;

  return `image ${CONTAINER_IMAGE} not inspectable under ${tool} (exit ${inspected.exitCode ?? "none"})`;
}

function backendOn(runtime: Runtime): FenceBackend {
  return {
    name: "container",
    tool: runtime.tool,
    absent: () => toolAbsent(runtime.tool) ?? imageAbsent(runtime.tool),
    wrap: (program: FencedProgram) => [
      runtime.tool,
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      ...runtime.userFlags(),
      "--workdir",
      program.cwd,
      ...bindFlags(program.mounts()),
      CONTAINER_IMAGE,
      INTERPRETER,
      program.script,
      ...program.args,
    ],
  };
}

/** The container backends, docker then podman; `auto` and `--isolate container` try them in this order. */
export const containers: readonly FenceBackend[] = [backendOn(DOCKER), backendOn(PODMAN)];

/**
 * Pull the image the container backends run, through the first runtime on PATH, docker then podman; what the
 * fence never does, done before it by whatever fetches for a fenced run.
 *
 * @throws {Error} neither runtime is on PATH, or the pull exited non-zero
 */
export async function pullImage(notice: (line: string) => void): Promise<void> {
  const runtime = [DOCKER, PODMAN].find((candidate) => toolAbsent(candidate.tool) === undefined);
  if (runtime === undefined) {
    throw new Error(`no container runtime on PATH to pull ${CONTAINER_IMAGE} with: docker, podman`);
  }

  notice(`pulling ${CONTAINER_IMAGE} with ${runtime.tool}`);
  const pulled = await execa(runtime.tool, ["pull", CONTAINER_IMAGE], EXIT_CODE_ONLY);
  if (pulled.exitCode !== 0) {
    throw new Error(`${runtime.tool} pull ${CONTAINER_IMAGE} exited ${pulled.exitCode ?? "none"}`);
  }
}
