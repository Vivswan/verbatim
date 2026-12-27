// A container with no network, one backend per runtime so the pick settles each by its control: a docker whose
// daemon is down does not hide a podman that works. verbatim itself runs inside, from the package root mounted
// read-only at its own path, so the recorder it starts is inside too; the temp tree and the cache are mounted
// read-write at their own paths, so every path in the inner program's input holds inside. Each runtime maps the
// host user its own way, so the files the run writes stay the host user's. The image is never pulled by a run.

import type { FenceBackend, FencedProgram, FenceMounts } from "./records.ts";
import { toolAbsent } from "./util.ts";

const IMAGE = "node:24-slim";
const INTERPRETER = "node";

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

function backendOn(runtime: Runtime): FenceBackend {
  return {
    name: "container",
    tool: runtime.tool,
    absent: () => toolAbsent(runtime.tool),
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
      IMAGE,
      INTERPRETER,
      program.script,
      ...program.args,
    ],
  };
}

/** The container backends, docker then podman; `auto` and `--isolate container` try them in this order. */
export const containers: readonly FenceBackend[] = [backendOn(DOCKER), backendOn(PODMAN)];
