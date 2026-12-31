// The image pull is the one network step a container-fenced run needs and the fence itself never takes: a pull
// through the wrong runtime, a pull that did not run the pull command, a failed pull passed over, or a missing
// runtime reported vaguely would each leave the fenced run to fail later with the image absent.
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "bun:test";
import { chmodSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTAINER_IMAGE,
  containers,
  pullImage,
} from "../../../../src/sandbox/fence/backends/container.ts";
import type { RootPlan } from "../../../../src/sandbox/fence/select/records.ts";

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
const BUNDLE = { from: "/opt/verbatim", at: "/tmp/s/package" };
const MOUNTS = {
  writable: ["/tmp/s"],
  readOnly: ["/opt/harness"],
  configured: [{ from: "/srv/data/other", at: "/home/example/other" }],
  bundle: BUNDLE,
};
const PLAN: RootPlan = {
  tree: "/tmp/s/workspace",
  entry: "/home",
  rebind: [],
  scratch: "/tmp/s/stage",
};
const DOCKER = containers.find((backend) => backend.tool === "docker");
const USER =
  process.getuid === undefined || process.getgid === undefined
    ? []
    : ["--user", `${process.getuid()}:${process.getgid()}`];

// The image is the container's root, so a plan needs no fresh entry and no rebinds there: the tree bound at the
// claim and the program started in it are all that changes. A configured path is bound from its real place at its
// spelling, read-only, claim or none, since nothing of the host shows in the image but what is bound; the bundle
// stands at its own path with or without a plan, and the program is started from it. The caller's SHELL reaches
// the harness as under every fence, that variable alone: the image keeps its own PATH and temp directory.
test("docker runs the program in the image with every mount at its own path, each configured path and the bundle read-only, the caller's SHELL passed, the program started from the bundle; with a plan, the tree is bound at the cwd too", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  vi.stubEnv("SHELL", "/bin/example-shell");
  onTestFinished(() => vi.unstubAllEnvs());
  const run = [
    "docker",
    "run",
    "--rm",
    "--pull=never",
    "--network",
    "none",
    ...USER,
    "--env",
    "SHELL=/bin/example-shell",
  ];
  const mounts = [
    "--mount",
    "type=bind,source=/tmp/s,target=/tmp/s",
    "--mount",
    "type=bind,source=/opt/harness,target=/opt/harness,readonly",
    "--mount",
    "type=bind,source=/srv/data/other,target=/home/example/other,readonly",
    "--mount",
    "type=bind,source=/opt/verbatim,target=/tmp/s/package,readonly",
  ];
  const program = ["node", "/tmp/s/package/src/sandbox/process/inside.ts", ...ARGS];

  expect(
    DOCKER.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  ).toEqual([...run, "--workdir", "/tmp/s/workspace", ...mounts, CONTAINER_IMAGE, ...program]);
  expect(
    DOCKER.wrap({
      script: SCRIPT,
      args: ARGS,
      cwd: "/home/example/project",
      plan: PLAN,
      mounts: MOUNTS,
    }),
  ).toEqual([
    ...run,
    "--workdir",
    "/home/example/project",
    ...mounts,
    "--mount",
    "type=bind,source=/tmp/s/workspace,target=/home/example/project",
    CONTAINER_IMAGE,
    ...program,
  ]);

  delete process.env.SHELL;
  expect(
    DOCKER.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  ).not.toContain("--env");
});

// The runtimes refuse two binds at one target and would overlay the laid tree with the host's under the claim, so
// the container's binds go through the plan's mount table: a configured path that is the claim or under it is left
// out, and one equal to a mount at its own place is that mount, read-only.
test("the container binds through the mount table: a configured path at the claim or under it is left out, one equal to a mount at its own place is one read-only bind", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const argv = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/home/example/project",
    plan: PLAN,
    mounts: {
      writable: ["/tmp/s"],
      readOnly: ["/opt/harness"],
      configured: [
        { from: "/home/example/project", at: "/home/example/project" },
        { from: "/srv/sub", at: "/home/example/project/sub" },
        { from: "/opt/harness", at: "/opt/harness" },
        { from: "/srv/data/other", at: "/home/example/other" },
      ],
      bundle: BUNDLE,
    },
  });

  expect(argv.filter((_value, index) => argv[index - 1] === "--mount")).toEqual([
    "type=bind,source=/tmp/s,target=/tmp/s",
    "type=bind,source=/opt/harness,target=/opt/harness,readonly",
    "type=bind,source=/srv/data/other,target=/home/example/other,readonly",
    "type=bind,source=/opt/verbatim,target=/tmp/s/package,readonly",
    "type=bind,source=/tmp/s/workspace,target=/home/example/project",
  ]);
});

// A --mount value is one CSV record to the runtimes, so a claim spelled with a comma or a quote is one field only
// when quoted; unquoted, the runtime reads the rest as another option and refuses the mount.
test("a mount field holding a comma or a quote is quoted as one CSV field, its quotes doubled", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const argv = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: '/home/example/project,archive "a"',
    plan: PLAN,
    mounts: { writable: [], readOnly: [], configured: [], bundle: BUNDLE },
  });

  expect(argv).toContain(
    'type=bind,source=/tmp/s/workspace,"target=/home/example/project,archive ""a"""',
  );
  // A host mount path may hold a line break (a temp directory's), which the plan never sees: quoted as well.
  const broken = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/tmp/s\nspace/workspace",
    mounts: { writable: ["/tmp/s\nspace"], readOnly: [], configured: [], bundle: BUNDLE },
  });
  expect(broken).toContain('type=bind,"source=/tmp/s\nspace","target=/tmp/s\nspace"');
});

// A runtime that writes its arguments to a log and exits as its name says; PATH is the stub directory alone, so
// a real runtime on this machine is never the one found. The scripts run through their absolute shebang.
function stub(dir: string, tool: string, exit: number): void {
  const script = `#!/bin/sh\necho "$*" >> "${join(dir, `${tool}.log`)}"\nexit ${exit}\n`;
  writeFileSync(join(dir, tool), script);
  chmodSync(join(dir, tool), 0o755);
}

let path: string | undefined;

beforeEach(() => {
  path = process.env.PATH;
});

afterEach(() => {
  process.env.PATH = path;
});

test("the first runtime on PATH pulls the image, docker before podman, and says so", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "docker", 0);
  stub(bin.path, "podman", 0);
  process.env.PATH = bin.path;
  const notices: string[] = [];

  await pullImage((line) => notices.push(line));

  expect(readFileSync(join(bin.path, "docker.log"), "utf8")).toBe(`pull ${CONTAINER_IMAGE}\n`);
  expect(() => readFileSync(join(bin.path, "podman.log"))).toThrow();
  expect(notices).toEqual([`pulling ${CONTAINER_IMAGE} with docker`]);
});

test("podman pulls when docker is not on PATH", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "podman", 0);
  process.env.PATH = bin.path;

  await pullImage(() => {});

  expect(readFileSync(join(bin.path, "podman.log"), "utf8")).toBe(`pull ${CONTAINER_IMAGE}\n`);
});

test("a pull that exits non-zero is refused with the tool and the exit code", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stub(bin.path, "docker", 3);
  process.env.PATH = bin.path;

  await expect(pullImage(() => {})).rejects.toThrow(`docker pull ${CONTAINER_IMAGE} exited 3`);
});

test("no runtime on PATH is refused naming both", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  process.env.PATH = bin.path;

  await expect(pullImage(() => {})).rejects.toThrow(
    `no container runtime on PATH to pull ${CONTAINER_IMAGE} with: docker, podman`,
  );
});
